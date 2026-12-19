import test from "node:test";
import assert from "node:assert/strict";
import { createCodexRunner } from "../src/codex/runner.mjs";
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

test("H83-01 failed card fallback or lease rejects readiness and frees the run", { timeout: 3000 }, async () => {
  for (const opt of [{ openError: true }, { card: true, acquireError: true }]) {
    const f = fixture(opt);
    await assert.rejects(f.start(), /delivery failed|lease failed/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.registered.size + f.activeGoalRuns.size + f.activeCodexJobs.size, 0);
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
