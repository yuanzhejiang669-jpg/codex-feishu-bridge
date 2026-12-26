import test from "node:test";
import assert from "node:assert/strict";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";
import { setImmediate as nextFrame } from "node:timers/promises";

function fixture({ card = false, acquireError = false, openError = false } = {}) {
  const threadId = "thread", session = { id: "one" };
  const statuses = [], registered = new Map(), events = [], answers = [];
  const activeGoalRuns = new Map(), activeCodexJobs = new Map();
  const releasing = Promise.withResolvers(), release = Promise.withResolvers();
  const objective = "check";
  let goal = { threadId, objective, status: "active" };
  const client = {
    child: { pid: 110 },
    async request(method) {
      if (method === "thread/start") return { thread: { id: threadId } };
      if (method === "thread/goal/set" || method === "thread/goal/get") return { goal };
      throw new Error(method);
    },
    async nextNotification() {
      const event = events.shift();
      if (!event) throw new Error("ran out of notifications");
      if (event.commit) goal = event.params.goal || null;
      return event;
    },
  };
  const deps = {
    CONFIG: { workspace: process.cwd(), codexCli: { command: "codex" }, useCards: card, disableMcp: true },
    log() {}, stats: { answered: 0, failed: 0 }, saveSessions() {}, recordFailureStats() {},
    findCodexProvider: () => ({}), effectiveSessionSettings: () => ({ provider: "test" }),
    codexProviderConfig: { readCodexConfigText: () => "" }, appServerStartParams: () => ({ modelProvider: "test" }),
    activeCodexJobs, activeGoalRuns, stoppedJobs: new Set(),
    userTextFromContent: () => objective, createRunState: () => ({ meta: {}, blocks: [], terminal: "running" }),
    goalMarkdown: () => "goal", appendHistory: (_, role, content) => { if (role === "assistant") answers.push(content); },
    sendMarkdown: async () => { if (openError) throw new Error("delivery failed"); },
    updateSessionGoal: (s, current) => { statuses.push(current?.status); s.lastGoal = current; },
    reduceAppServerEvent: (state, event) => {
      if (event.method === "item/completed") state.blocks.push({ kind: "text", content: event.params.item.text });
      return true;
    },
    ensureRunDone: state => { state.terminal = "done"; }, markRunError: state => { state.terminal = "error"; },
    recordActiveRunSafely: record => { registered.set(record.messageId, record); return true; },
    clearActiveRunSafely: key => registered.delete(key), touchActiveRunSafely() {},
    renderRunCard: () => ({}), ManagedCard: { open: async () => {
      assert.equal(registered.size, 1);
      return { cardId: "card", update() {}, async flush() {}, close() {} };
    } },
    appServerPool: { async acquire() {
      assert.equal(registered.size, 1);
      if (acquireError) throw new Error("lease failed");
      return { client, ensureInitialized: async () => ({ result: {} }),
        async release() { releasing.resolve(); await release.promise; } };
    } },
  };
  const runner = createCodexRunner(deps);
  return { registered, activeGoalRuns, activeCodexJobs, statuses, answers, releasing, release, deps, client, events,
    start: () => runner.startGoalRun("chat", { message_id: "msg" }, session, { objective, status: "active" }),
    add(method, extra = {}, commit = false) { events.push({ method, params: { threadId, ...extra }, commit }); } };
}

for (const card of [false, true]) test("H83-01 stale resume snapshot cannot end a live goal, card=" + card, { timeout: 4000 }, async () => {
  const f = fixture({ card });
  f.add("thread/goal/cleared");
  f.add("thread/goal/updated", { goal: { status: "paused", objective: "earlier" } });
  f.add("thread/goal/updated", { goal: { status: "active", objective: "check" } });
  f.add("turn/started", { turn: { id: "current" } });
  f.add("error", { threadId: "other", error: { message: "wrong thread" } });
  f.add("item/completed", { threadId: "other", item: { text: "unrelated" } });
  f.add("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  f.add("turn/completed", { turn: { id: "older" } });
  f.add("item/completed", { item: { text: "verified" } });
  f.add("turn/completed", { turn: { id: "current" } });
  const { run } = await f.start();
  await f.releasing.promise;
  assert.equal(f.registered.size, 1);
  assert.equal(f.registered.get("msg").cardId, card ? "card" : undefined);
  f.release.resolve();
  await run.promise;
  assert.deepEqual(f.answers, ["verified"]);
  assert.ok(f.statuses.every(s => s === "active" || s === "complete"));
  assert.equal(f.statuses.at(-1), "complete");
  assert.equal(f.registered.size + f.activeGoalRuns.size + f.activeCodexJobs.size, 0);
  assert.equal(f.deps.stats.failed, 0);
});

test("H83-01 a confirmed clear releases the goal", async () => {
  const f = fixture();
  f.add("thread/goal/cleared", {}, true);
  f.release.resolve();
  const { run } = await f.start();
  await run.promise;
  assert.match(f.answers[0], /已清除/);
  assert.equal(f.registered.size, 0);
});

for (const queuedAt of ["thread/goal/set", "thread/goal/get"]) {
  test("H84-03 terminal status cannot overtake queued turn output during " + queuedAt, { timeout: 4000 }, async () => {
    const f = fixture({ card: true });
    const client = new AppServerClient({ tool: { command: "fixture" } });
    client.child = { pid: 110 };
    const acquire = f.deps.appServerPool.acquire;
    f.deps.appServerPool.acquire = async () => ({ ...await acquire(), client });
    const threadId = "thread";
    const goal = { threadId, objective: "test", status: "active" };
    const complete = { ...goal, status: "complete" };
    const notify = (method, params) => client.handleMessage({ method, params: { threadId, ...params } });
    let queued = false;
    client.write = ({ id, method }) => {
      if (method === "thread/start") {
        notify("thread/goal/cleared");
        return client.handleMessage({ id, result: { thread: { id: threadId } } });
      }
      if (method === queuedAt && !queued) {
        queued = true;
        notify("turn/started", { turn: { id: "a" } });
        notify("thread/goal/updated", { goal: complete });
        notify("item/completed", { turnId: "a", item: { text: "real final answer" } });
        notify("turn/completed", { turn: { id: "a", status: "completed" } });
      }
      client.handleMessage({ id, result: { goal: method === "thread/goal/get" ? complete : goal } });
    };
    f.release.resolve();
    const { run } = await f.start();
    await run.promise;
    assert.deepEqual(f.answers, ["real final answer"]);
    assert.equal(client.notifications.length, 0);
    assert.equal(f.registered.size, 0);
  });
}

test("H84-03 disconnected active goal is not reported as successfully answered", async () => {
  const f = fixture({ card: true });
  f.client.nextNotification = async () => { f.client.closed = true; return null; };
  f.release.resolve();
  const { run } = await f.start();
  await run.promise;
  assert.equal(run.state.terminal, "error");
  assert.equal(f.deps.stats.answered, 0);
  assert.equal(f.deps.stats.failed, 1);
  assert.equal(f.registered.size, 0);
  assert.deepEqual(f.answers, []);
});

test("H84-17 disconnect with a deferred file steer reports the unsubmitted entry without replay", async () => {
  const f = fixture({ card: true });
  const notices = [];
  f.deps.sendMarkdown = async (_, text, tag) => notices.push({ text, tag });
  const runner = createCodexRunner(f.deps);
  f.client.nextNotification = async () => {
    const run = f.activeGoalRuns.get("chat");
    run.pendingSteers.push({ event: { message_id: "om_gap", attachments: [{ path: "private.txt" }] } });
    f.client.closed = true;
    return null;
  };
  f.release.resolve();
  const { run } = await runner.startGoalRun("chat", { message_id: "om_start" }, { id: "one" },
    { objective: "example", status: "active" });
  await run.promise;
  assert.equal(run.pendingSteers.length, 0);
  const unsent = notices.filter(n => n.tag === "goal-steer-unsent");
  assert.equal(unsent.length, 1);
  assert.match(unsent[0].text, /1 条补充要求未提交.*1 份附件.*重发/);
  assert.doesNotMatch(unsent[0].text, /private.txt/);
});

test("H84-11 automatic goal steering retries only after an explicit no-active-turn rejection", async () => {
  const raw = "  @owner token: 演示\n    code \t\r\n".repeat(450);
  for (const [code, message, retry] of [
    ["APP_SERVER_REQUEST_TIMEOUT", "turn/steer timeout", false],
    ["EPIPE", "no active turn to steer", false],
    [-32600, "invalid input", false],
    [-32600, "no active turn to steer", true],
  ]) {
    const f = fixture();
    const requests = [], sent = [], history = [];
    const params = (_thread, event, text) => ({ text });
    const runner = createCodexRunner({ ...f.deps,
      appServerTurnParams: params, appServerSteerParams: (thread, _turn, event, text) => params(thread, event, text),
      sendMarkdown: async (_chat, text) => sent.push(text), appendHistory: (_, role, text) => history.push(text) });
    const run = { chatId: "chat", session: {}, state: { goalSteerCount: 0 }, threadId: "t", currentTurnId: "turn",
      turnActive: true, client: { async request(method, payload) {
        assert.equal(payload.text, raw);
        requests.push(method);
        if (method === "turn/steer") throw Object.assign(new Error(message), { code, method });
        return { turn: { id: "next" } };
      } } };
    await runner.submitGoalSteer(run, { event: { message_id: "msg" }, userContent: raw });
    assert.deepEqual(requests, retry ? ["turn/steer", "turn/start"] : ["turn/steer"]);
    assert.deepEqual(history, retry ? [raw] : []);
    assert.equal(run.state.goalSteerCount, Number(retry));
    if (!retry) assert.match(sent.join("\n"), typeof code === "number" ? /原生 CLI/ : /尚未确认/);
  }
});

test("H84-11 goal delivery failure keeps native completion separate from Feishu rejection", async () => {
  const f = fixture();
  const sent = [];
  const runner = createCodexRunner({ ...f.deps,
    sendMarkdown: async (_, text, key) => { if (key === "goal-done") throw new Error("Feishu code 230022"); },
    sendText: async (_, text) => sent.push(text) });
  f.add("item/completed", { item: { text: "verified" } });
  f.add("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  f.release.resolve();
  const { run } = await runner.startGoalRun("chat", { message_id: "msg" }, { id: "one" }, { status: "active", objective: "check" });
  await run.promise;
  assert.deepEqual(f.answers, ["verified"]);
  assert.equal(run.state.terminal, "done");
  assert.equal(f.deps.stats.answered, 0);
  assert.equal(f.deps.stats.failed, 1);
  assert.match(sent.join("\n"), /引擎已返回.*飞书平台拒绝/);
  assert.equal(f.registered.size, 0);
});

test("H84-04 a failed final PUT after an in-flight progress PUT sends exactly one text fallback", async () => {
  const f = fixture({ card: true });
  const Card = createManagedCardClass({ cardThrottleMs: 400 });
  const card = new Card("card", "message");
  const gate = Promise.withResolvers(), flushing = Promise.withResolvers(), writes = [], sent = [];
  f.deps.ManagedCard.open = async () => card;
  f.deps.renderRunCard = state => state.terminal;
  const flush = card.flush.bind(card);
  card.flush = view => {
    if (view === "done") flushing.resolve();
    return flush(view);
  };
  card.putCard = async view => {
    writes.push(view);
    if (view === "done") throw new Error("Feishu HTTP 200 code 300308: Server Internal Error");
    await gate.promise;
  };
  // The fixture already bound sendMarkdown, so create the runner with the delivery spy.
  const runner = createCodexRunner({ ...f.deps, sendMarkdown: async (_, text, key) => sent.push({ text, key }) });
  f.add("turn/started", { turn: { id: "one" } });
  f.add("item/completed", { item: { text: "final body" } });
  f.add("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  f.add("turn/completed", { turn: { id: "one" } });
  f.release.resolve();
  const { run } = await runner.startGoalRun("chat", { message_id: "msg" }, { id: "one" }, { status: "active", objective: "check" });
  await flushing.promise;
  gate.resolve();
  await run.promise;
  assert.deepEqual(writes, ["running", "done"]);
  assert.equal(card.lastFlushOk, false);
  assert.equal(run.finalCardFlushOk, false);
  assert.deepEqual(sent.map(m => m.key), ["goal-done"]);
  assert.match(sent[0].text, /final body/);
});

test("H83-01 failed card fallback or lease rejects readiness and frees the run", { timeout: 3000 }, async () => {
  for (const opt of [{ openError: true }, { card: true, acquireError: true }]) {
    const f = fixture(opt);
    await assert.rejects(f.start(), /delivery failed|lease failed/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.registered.size + f.activeGoalRuns.size + f.activeCodexJobs.size, 0);
  }
});

test("H84-05 the same progress event preserves owner text while keeping group protection", () => {
  const f = fixture({ card: true });
  const api = createRunCardRenderer(f.deps);
  const step = "cookie: 配置字段说明";
  for (const chat_type of ["p2p", "group"]) {
    const state = api.createRunState({ id: "s" }, { chat_type }, "goal");
    state.goalMode = true;
    const update = text => api.reduceAppServerEvent(state, {
      method: "turn/plan/updated", params: { plan: [{ status: "inProgress", step: text }] },
    });
    update(step);
    if (chat_type === "p2p") assert.equal(state.goalPlan.current, step);
    else assert.ok(!state.goalPlan.current.includes("cookie"));
    update("整理变更");
    assert.equal(state.goalPlan.current, "整理变更");
  }
});

test("H83-02 real goal renderer keeps stages, progress, tools and elapsed time until the last turn", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1800000000000 });
  const f = fixture({ card: true });
  const frames = [], closed = [];
  Object.assign(f.deps.CONFIG, { cardHeartbeatMs: 8000, engine: "codex", showFinalSteps: true });
  Object.assign(f.deps, {
    formatDuration: ms => Math.round(ms / 1000) + "s", formatNumber: String, goalStatusLabel: String,
    clearSessionFailure() {}, updateSessionThreadStatus() {}, updateSessionTokenUsage() {}, formatTime: String,
  });
  Object.assign(f.deps, createRunCardRenderer(f.deps));
  f.deps.ManagedCard.open = async () => ({
    cardId: "live", update: view => frames.push(view), flush: async view => { frames.push(view); return true; },
    close() { closed.push(true); this.closed = true; },
  });
  const next = f.client.nextNotification.bind(f.client);
  let input;
  f.client.nextNotification = async () => {
    if (!f.events.length) { input = Promise.withResolvers(); await input.promise; }
    return next();
  };
  const emit = async (...args) => { f.add(...args); input.resolve(); await nextFrame(); };
  const view = () => JSON.stringify(frames.at(-1));
  const { run } = await f.start();
  await nextFrame();
  await emit("thread/goal/cleared");
  await emit("turn/started", { turn: { id: "first" } });
  await emit("turn/plan/updated", { plan: [{ status: "completed" }, { status: "inProgress", step: "核对打包结果" }] });
  assert.match(view(), /计划进度 1\/2.*核对打包结果/);
  const tool = { id: "cmd", type: "commandExecution", command: "npm run check", status: "inProgress" };
  await emit("item/started", { item: tool });
  assert.match(view(), /当前工具/);
  assert.match(view(), /npm run check/);
  await emit("item/commandExecution/outputDelta", { itemId: "cmd", delta: "chunk" });
  const count = frames.length, eventTime = run.state.activity.lastProgressAt;
  t.mock.timers.tick(4000);
  assert.equal(frames.length, count);
  t.mock.timers.tick(4000);
  assert.equal(frames.length, count + 1);
  assert.equal(run.state.activity.lastProgressAt, eventTime);
  assert.match(view(), /任务总时长：8秒/);
  assert.equal(f.registered.size, 1);
  await emit("item/completed", { item: { ...tool, status: "completed", exitCode: 0 } });
  assert.match(view(), /执行完成/);
  await emit("turn/completed", { turn: { id: "first" } });
  assert.match(view(), /等待目标继续推进/);
  await emit("turn/started", { turn: { id: "second" } });
  assert.match(view(), /本次第 2 轮/);
  assert.doesNotMatch(view(), /核对打包结果/);
  await emit("item/agentMessage/delta", { turnId: "first", delta: "stale" });
  assert.doesNotMatch(view(), /stale/);
  await emit("item/agentMessage/delta", { turnId: "second", delta: "长".repeat(14000) });
  assert.match(view(), /当前阶段/);
  assert.ok(Buffer.byteLength(view()) <= 28000);
  await emit("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  assert.match(frames.at(-1).header.title.content, /正在收尾/);
  assert.equal(closed.length, 0);
  await emit("item/completed", { item: { type: "agentMessage", text: "最终结果" } });
  f.release.resolve();
  await emit("turn/completed", { turn: { id: "second" } });
  await run.promise;
  assert.equal(closed.length, 1);
  assert.ok(frames.slice(0, -1).every(frame => frame.config.streaming_mode));
  assert.equal(frames.at(-1).config.streaming_mode, false);
  assert.match(view(), /最终结果/);
  assert.equal(f.registered.size, 0);
  const finished = frames.length;
  t.mock.timers.tick(30000);
  assert.equal(frames.length, finished);
});

test("P1-10 goal history storage and progress card failures cannot interrupt a confirmed goal or steer", async () => {
  const f = fixture({ card: true });
  const output = [], requests = [];
  const runner = createCodexRunner({ ...f.deps,
    appendHistory() { throw new Error("disk busy"); },
    renderRunCard() { throw new Error("card failed"); },
    appServerSteerParams: () => ({ input: [] }),
    sendMarkdown: async (_, text, key) => { if (key === "goal-done") output.push(text); } });
  const client = { async request(method) { requests.push(method); return { turnId: "turn" }; } };
  const steer = { event: { message_id: "msg" }, userContent: "extra" };
  const target = { chatId: "chat", session: {}, state: { goalSteerCount: 0, meta: {} }, threadId: "t",
    currentTurnId: "turn", turnActive: true, client };
  await runner.submitGoalSteer(target, steer);
  assert.equal(steer.outcome, "accepted");
  assert.deepEqual(requests, ["turn/steer"]);
  assert.match(target.state.meta.persistenceWarning, /未能保存/);
  f.add("item/completed", { item: { text: "verified" } });
  f.add("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  f.release.resolve();
  const { run } = await runner.startGoalRun("chat", { message_id: "msg" }, { id: "one" }, { status: "active", objective: "check" });
  await run.promise;
  assert.equal(run.state.terminal, "done");
  assert.match(run.state.meta.persistenceWarning, /未能保存/);
  assert.equal(output.length, 1);
  assert.match(output[0], /verified/);
  assert.equal(f.deps.stats.answered, 1);
  assert.equal(f.registered.size, 0);
});

test("P1-12 unknown goal delivery preserves one retrievable result without another answer", async () => {
  const f = fixture({ card: true });
  const sent = [], kept = [];
  const runner = createCodexRunner({ ...f.deps,
    ManagedCard: { open: async () => ({ cardId: "card", update() {}, async flush() { return false; },
      lastFlushUnconfirmed: true, close() {} }) },
    interactionFeatures: { tasks: { prepareRun() {}, finishRun() {}, keepResult: (_event, _session, text) => { kept.push(text); return "ticket"; } } },
    sendMarkdown: async (_, text) => sent.push(text),
    sendText: async (_, text) => sent.push(text) });
  f.add("item/completed", { item: { text: "verified" } });
  f.add("thread/goal/updated", { goal: { status: "complete", objective: "check" } }, true);
  f.release.resolve();
  const { run } = await runner.startGoalRun("chat", { message_id: "msg", chat_id: "chat" }, { id: "one" }, { status: "active", objective: "check" });
  await run.promise;
  assert.deepEqual(kept, ["verified"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /status result ticket/);
  assert.equal(run.state.terminal, "done");
  assert.equal(f.registered.size, 0);
});
