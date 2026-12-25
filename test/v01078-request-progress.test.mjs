import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { createRequestProgress } from "../src/commands/request-progress.mjs";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { sessionStamp } from "../src/commands/task-context.mjs";

const owner = { chat_id: "oc_user", chat_type: "p2p", sender_id: "ou_owner", message_id: "om_input" };
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function clock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  return async ms => { t.mock.timers.tick(ms); await turn(); };
}

function setup(t, engine = "codex") {
  const tick = clock(t);
  const session = { id: "aa112233", engine, messages: [{ role: "user", content: "PRIVATE_HISTORY" }] };
  const calls = [], logs = [], runs = new Set(), result = deferred(), notices = [], requests = [];
  const askSide = async (_, req) => {
    requests.push(req);
    req.signal.addEventListener("abort", () => result.reject(new Error("stopped")), { once: true });
    req.onProgress?.("waiting");
    return result.promise;
  };
  const runtime = {
    CONFIG: { engine, features: { cardButtons: true } },
    getSession: () => session, isOwnerDm: (chat, e) => e.sender_id === owner.sender_id,
    effectiveSessionSettings: () => ({ model: "fixture-model", provider: "openai" }),
    recordChatScope: () => ({}), recordActiveRunSafely: run => runs.add(run.messageId),
    clearActiveRunSafely: id => runs.delete(id),
    sendText: async (_, text) => notices.push(text), sendMarkdown: async (_, text) => notices.push(text),
    log: (_, name, data) => logs.push({ name, data }),
    askSide, claudeBridge: { askSide }, antigravityBridge: { askSide },
    larkJsonWithData: async (args, data) => {
      const id = args[1] === "POST" ? "om_card_" + calls.length : args[2].split("/").pop();
      const card = JSON.parse(data.content);
      calls.push({ method: args[1], id, title: card.header.title.content, body: JSON.stringify(card.body), card });
      return { code: 0, data: { message_id: id } };
    },
  };
  mockPlanRunner(runtime);
  const tasks = createTaskInteractions(runtime);
  t.after(() => tasks.dispose());
  const run = (name = "/btw", rest = "PRIVATE_PROMPT") => tasks.handleCommand(owner, { name, rest });
  return { tick, session, calls, logs, runs, result, notices, requests, runtime, tasks, run };
}

for (const [engine, cause, hint] of [
  ["codex", { codexErrorInfo: "contextWindowExceeded" }, /上下文/],
  ["claude", { message: "HTTP 401" }, /身份验证/],
  ["antigravity", { message: "429" }, /过于频繁/],
  ["codex", { message: "unsupported image format" }, /附件/],
  ["codex", { message: "unusual response" }, /未收到可识别/],
]) test("H83-03 " + engine + " safe single failure card " + hint, async t => {
  const f = setup(t, engine);
  const work = f.run();
  await turn();
  f.requests[0].onProgress("PRIVATE_STAGE");
  f.result.reject(new Error("PRIVATE_ERROR", { cause: { ...cause, additionalDetails: "PRIVATE_TOKEN" } }));
  await work;
  const final = f.calls.at(-1);
  assert.equal(final.id, f.calls[0].id);
  assert.equal(final.card.header.template, "red");
  assert.match(final.title, /临时插问未完成/);
  assert.match(final.body, hint);
  assert.match(final.body, /等待模型响应/);
  const failed = f.logs.filter(x => x.name === "side request failed");
  assert.equal(failed.length, 1);
  assert.ok(final.body.includes(failed[0].data.ref));
  assert.doesNotMatch(JSON.stringify([f.calls, f.logs, f.notices]), /PRIVATE_|请查看本次回复/);
  assert.equal(f.notices.length + f.runs.size, 0);
  assert.equal(f.requests.length, 1);
});

test("H83-03 delayed status write cannot overwrite a failure or hold the explanation", async t => {
  const f = setup(t), slow = deferred(), send = f.runtime.larkJsonWithData;
  f.runtime.larkJsonWithData = async (args, data) => {
    if (args[1] === "PATCH" && data.content.includes("cancel_side")) await slow.promise;
    return send(args, data);
  };
  const work = f.run("/plan");
  await turn();
  await f.tick(1500);
  f.result.reject(new Error("ECONNRESET"));
  await turn();
  assert.match(f.notices[0], /连接中断/);
  slow.resolve();
  await work;
  assert.match(f.calls.at(-1).title, /生成计划未完成/);
  assert.doesNotMatch(f.calls.at(-1).body, /cancel_side|请查看本次回复/);
  assert.equal(f.notices.length, 1);
  assert.equal(f.runs.size, 0);
});

test("H83-03 recap and timeout each finish once and never auto-replay", async t => {
  const f = setup(t);
  f.runtime.CONFIG.codexIdleTimeoutMs = 180000;
  const work = f.run("/recap");
  await turn();
  await f.tick(181000);
  await work;
  assert.equal(f.requests.length, 1);
  assert.equal(f.runs.size, 0);
  assert.match(JSON.stringify([f.calls, f.notices]), /超时/);
  assert.doesNotMatch(JSON.stringify([f.calls, f.notices]), /请查看本次回复/);
});

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H78-01 private question reports real phases, coalesces and never copies model output", async t => {
    const f = setup(t, engine);
    const running = f.run();
    await turn();
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].body, /已收到/);
    assert.match(f.calls[0].body, /cancel_side/);
    await f.tick(1500);
    assert.match(f.calls.at(-1).body, /等待模型响应/);
    const update = f.requests[0].onProgress;
    for (let n = 0; n < 5000; n++) update(n % 2 ? "working" : "generating");
    update("PRIVATE_RAW_TRACE");
    await f.tick(1499);
    assert.equal(f.calls.length, 2);
    update("searching");
    await f.tick(1);
    assert.match(f.calls.at(-1).body, /正在搜索网页/);
    await f.tick(20000);
    assert.match(f.calls.at(-1).body, /20 秒没有新进展/);
    update("generating");
    await f.tick(1500);
    assert.match(f.calls.at(-1).body, /正在生成回复/);
    assert.doesNotMatch(f.calls.at(-1).body, /没有新进展/);
    assert.ok(f.calls.every(c => c.id === "om_card_0" && c.body.includes("cancel_side")));
    assert.doesNotMatch(JSON.stringify([f.calls, f.logs]), /PRIVATE_/);
    f.result.resolve("最终答案");
    await running;
    assert.equal(f.calls.at(-1).title, "临时插问");
    assert.match(f.calls.at(-1).body, /最终答案/);
    assert.doesNotMatch(f.calls.at(-1).body, /cancel_side/);
    const count = f.calls.length;
    update("reading");
    await f.tick(90000);
    assert.equal(f.calls.length, count);
    assert.equal(f.runs.size, 0);
    assert.equal(f.requests.length, 1);
    assert.equal(f.logs.filter(x => x.name === "first progress delivered").length, 1);
  });
}

for (const [name, rest, label] of [["/review", "", "正在审查代码"], ["/diff", "explain", "正在解释变化"]]) {
  test("H78-01 " + label + " includes a timer and hides the patch until a validated result", async t => {
    const f = setup(t);
    const state = { event: owner, session: f.session };
    f.tasks.prepareRun(state);
    state.captureChange("diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+PRIVATE_CHANGE\n");
    state.terminal = "done";
    f.tasks.finishRun(state);
    const work = f.run(name, rest);
    await turn();
    await f.tick(1500);
    assert.equal(f.calls.at(-1).title, label);
    assert.match(f.calls.at(-1).body, /等待模型响应/);
    assert.doesNotMatch(JSON.stringify(f.calls), /PRIVATE_CHANGE/);
    f.result.resolve("检查结束");
    await work;
    assert.match(f.calls.at(-1).body, /检查结束/);
  });
}

test("H78-01 planning waits for a choice and resumes after the owner responds", async t => {
  const f = setup(t);
  const waiting = f.run("/plan");
  await turn();
  const question = f.requests[0].onQuestion([{ id: "one", question: "目标？", options: [{ label: "A" }] }]);
  await turn();
  const token = f.calls.at(-1).body.match(/cfb_task_([a-f0-9]{16})/)?.[1];
  assert.ok(token);
  await f.tick(20000);
  assert.match(f.calls.at(-1).body, /等你在问题卡片上作答/);
  assert.doesNotMatch(f.calls.at(-1).body, /没有新进展/);
  await f.run("/plan", "answer " + token + " A");
  assert.deepEqual((await question).one.answers, ["A"]);
  await f.tick(1500);
  assert.match(f.calls.at(-1).body, /继续规划/);
  f.result.resolve("最终方案");
  await waiting;
  assert.match(f.calls.at(-1).body, /确认执行/);
});

test("H78-01 only matching Codex side turn events can describe tools and output", async () => {
  const stages = [];
  const event = (method, type, more = {}) => ({ method,
    params: { threadId: "child", turnId: "side", item: { type, text: "omitted" }, delta: "PRIVATE", ...more } });
  const notifications = [
    event("item/started", "fileChange", { threadId: "original" }),
    event("item/started", "fileChange", { turnId: "wrong" }),
    event("item/started", "webSearch"),
    event("item/completed", "webSearch"),
    event("item/started", "commandExecution"),
    event("item/commandExecution/outputDelta"),
    event("item/completed", null, { item: { type: "commandExecution", status: "failed" } }),
    event("item/reasoning/summaryTextDelta"),
    event("item/agentMessage/delta"),
    event("item/completed", "agentMessage"),
    event("turn/completed", null, { turn: { status: "completed", id: "side" } }),
  ];
  const client = {
    async request(method) {
      if (method === "thread/start") return { modelProvider: "local", thread: { id: "child", ephemeral: true },
        sandbox: { type: "dangerFullAccess" }, approvalPolicy: "never" };
      return { turn: { id: "side" } };
    },
    async nextNotification() { assert.ok(notifications.length); return notifications.shift(); },
  };
  assert.equal(await askCodexSide(client, { provider: "local", kind: "btw", native: true, prompt: "Q",
    inheritTools: true, onProgress: v => stages.push(v) }), "omitted");
  assert.deepEqual(stages, ["connecting", "waiting", "searching", "toolDone", "command", "command", "toolFailed",
    "working", "generating", "generating"]);
});

for (const name of ["/btw", "/plan", "/recap"]) {
  test("H85-04 " + name + " drains a racing progress PATCH and replaces the original waiting card", async t => {
    const f = setup(t), slow = deferred(), send = f.runtime.larkJsonWithData;
    const recalls = [];
    f.runtime.recallMessage = async msg => { recalls.push(msg); return true; };
    f.runtime.larkJsonWithData = async (args, data) => {
      if (args[1] === "PATCH" && data.content.includes("cancel_side")) await slow.promise;
      return send(args, data);
    };
    const work = f.run(name);
    await turn();
    await f.tick(1500);
    f.result.resolve("同一张卡片");
    await turn();
    await f.tick(850);
    assert.equal(f.calls.length, 1);
    slow.resolve();
    await work;
    await f.tick(60000);
    assert.deepEqual(f.calls.map(c => c.method), ["POST", "PATCH", "PATCH"]);
    assert.equal(new Set(f.calls.map(c => c.id)).size, 1);
    assert.match(f.calls.at(-1).body, /同一张卡片/);
    assert.deepEqual(recalls, []);
  });
  test("H78-02 " + name + " final answer bypasses an in-flight status write without an out-of-order patch", async t => {
    const f = setup(t);
    const recalled = [];
    f.runtime.recallMessage = async id => { recalled.push(id); return true; };
    const slow = deferred();
    const send = f.runtime.larkJsonWithData;
    f.runtime.larkJsonWithData = async (args, data) => {
      if (args[1] === "PATCH" && data.content.includes("cancel_side")) await slow.promise;
      return send(args, data);
    };
    const waiting = f.run(name);
    await turn();
    await f.tick(1500);
    f.result.resolve("独立结果");
    await turn();
    assert.equal(f.calls.length, 1);
    await f.tick(1500);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].method, "POST");
    assert.notEqual(f.calls[1].id, f.calls[0].id);
    assert.match(f.calls[1].body, /独立结果/);
    assert.equal(f.runs.size, 1);
    assert.deepEqual(recalled, []);
    slow.resolve();
    await waiting;
    assert.equal(f.calls.at(-1).id, f.calls[0].id);
    assert.deepEqual(recalled, [f.calls[0].id]);
    assert.equal(f.calls.some(c => c.title === "独立请求"), false);
    assert.equal(f.calls.filter(c => c.body.includes("独立结果")).length, 1);
    assert.equal(f.runs.size, 0);
  });
}

test("H78-02 no extra card calls on a quick answer", async t => {
  const f = setup(t);
  f.result.resolve("回答");
  await f.run();
  assert.deepEqual(f.calls.map(c => c.method), ["POST", "PATCH"]);
  await f.tick(120000);
  assert.equal(f.calls.length, 2);
});

test("H78-02 a brief last delta cannot race the terminal card", async t => {
  const f = setup(t);
  const work = f.run();
  await turn();
  await f.tick(1500);
  await f.tick(4000);
  f.requests[0].onProgress("generating");
  await f.tick(240);
  f.result.resolve("完整答案");
  await work;
  await f.tick(5000);
  assert.deepEqual(f.calls.map(c => c.method), ["POST", "PATCH", "PATCH"]);
  assert.match(f.calls.at(-1).body, /完整答案/);
});

test("H78-02 a late first POST cannot hold a finished answer hostage or steal its follow-up button", async t => {
  const f = setup(t);
  const recalled = [];
  f.runtime.recallMessage = async id => { recalled.push(id); return true; };
  const slow = deferred();
  const send = f.runtime.larkJsonWithData;
  f.runtime.larkJsonWithData = async (args, data) => {
    if (args[1] === "POST" && data.content.includes("cancel_side")) await slow.promise;
    return send(args, data);
  };
  const work = f.run();
  await turn();
  await f.tick(2000);
  f.result.resolve("已完成");
  await turn();
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].body, /follow_btw/);
  slow.resolve();
  await work;
  assert.equal(f.calls.length, 2);
  assert.notEqual(f.calls[0].id, f.calls.at(-1).id);
  assert.deepEqual(recalled, [f.calls[1].id]);
});

test("H85-04 fallback retires only this request's waiting card, with one safe downgrade on recall failure", async t => {
  const f = setup(t), send = f.runtime.larkJsonWithData;
  let rejected = false;
  const recalls = [];
  f.runtime.recallMessage = async id => { recalls.push(id); return false; };
  f.runtime.larkJsonWithData = async (args, data) => {
    if (!rejected && args[1] === "PATCH") { rejected = true; return { ok: false }; }
    return send(args, data);
  };
  f.result.resolve("收到结果");
  await f.run();
  assert.deepEqual(recalls, [f.calls[0].id]);
  assert.deepEqual(f.calls.map(c => c.method), ["POST", "POST", "PATCH"]);
  assert.match(f.calls[1].body, /收到结果/);
  assert.equal(f.calls[2].id, f.calls[0].id);
  assert.doesNotMatch(f.calls[2].body, /cancel_side|请求已结束，请查看本次回复/);
  assert.equal(f.runs.size, 0);
});

test("H78-04 fresh session normalization keeps empty strings equivalent and rejects real changes", () => {
  const base = { id: "original", engine: "codex", messages: [], codexThreadId: "", claudeSessionId: "" };
  const normalized = { ...base, initialGoal: "", codexWorkspace: "", claudeWorkspace: "",
    antigravitySessionId: "", antigravityWorkspace: "" };
  for (const progress of [false, true]) {
    const hash = (s, accountAlias = "fixture") => sessionStamp(s, { provider: "original", accountAlias }, { progress });
    assert.equal(hash(base), hash(normalized));
    assert.notEqual(hash(base), hash(normalized, "other"));
    for (const key of ["id", "engine", "codexThreadId", "claudeSessionId", "antigravitySessionId",
      "codexWorkspace", "claudeWorkspace", "antigravityWorkspace", ...(progress ? ["initialGoal"] : [])]) {
      assert.notEqual(hash(base), hash({ ...normalized, [key]: "changed" }), key);
    }
  }
});

test("H78-02 failed progress, abort, session change and disposal stop refreshes", async t => {
  for (const mode of ["failure", "cancel", "switch", "dispose"]) {
    await t.test(mode, async child => {
      const f = setup(child);
      const send = f.runtime.larkJsonWithData;
      let attempts = 0;
      f.runtime.larkJsonWithData = async (args, data) => {
        if (mode === "failure" && args[1] === "PATCH" && data.content.includes("cancel_side")) {
          attempts++; throw new Error("private");
        }
        return send(args, data);
      };
      const work = f.run();
      await turn();
      if (mode === "switch") f.session.id = "another";
      if (mode === "cancel") await f.run("/btw", "cancel");
      if (mode === "dispose") f.tasks.dispose();
      await f.tick(1500);
      await f.tick(15000);
      await f.tick(30000);
      if (mode === "failure") assert.equal(attempts, 2);
      f.result.resolve("私有答案");
      await work;
      assert.equal(f.calls.some(c => c.body.includes("私有答案")), mode === "failure");
      assert.equal(f.runs.size, 0);
      const count = f.calls.length;
      await f.tick(120000);
      assert.equal(f.calls.length, count);
    });
  }
});

test("H78-03 slow notices stay out of fast commands, owner-only, close even on a late send", async t => {
  const f = setup(t);
  for (const name of ["fork", "usage", "materials", "git", "download", "/model", "/list", "/switch",
    "/sessions", "/context", "/status", "/provider", "/steer", "/effort", "/compact"]) {
    const finish = f.tasks.watchCommand(owner, name);
    await f.tick(2499);
    finish();
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.tasks.watchCommand(owner, "/stop"), undefined);
  assert.equal(f.tasks.watchCommand({ ...owner, sender_id: "other" }, "/steer"), undefined);
  assert.equal(f.tasks.watchCommand({ ...owner, chat_type: "group" }, "usage"), undefined);
  const slow = deferred(), send = f.runtime.larkJsonWithData;
  f.runtime.larkJsonWithData = async (...args) => { await slow.promise; return send(...args); };
  const close = f.tasks.watchCommand(owner, "/model", "refresh");
  await f.tick(2500);
  close();
  slow.resolve();
  await turn();
  assert.deepEqual(f.calls.map(c => c.method), ["POST", "PATCH"]);
  assert.match(f.calls[0].title, /读取模型列表/);
  assert.doesNotMatch(f.calls[0].body, /cancel_side/);
  assert.match(f.calls[1].title, /等待结束/);
});

test("H78-03 delay only when the quota call is still in progress", async t => {
  const f = setup(t);
  const pending = f.run("/usage", "");
  await f.tick(2500);
  assert.match(f.calls.at(-1).title, /查询状态和额度/);
  f.result.resolve(null);
  await pending;
  await turn();
  assert.equal(f.notices.length, 1);
  assert.match(f.calls.at(-1).title, /等待结束/);
});

test("H78-03 disposal stops even an unreturned command and a fast operation cannot leave a stale notice", async t => {
  const f = setup(t);
  const early = f.tasks.watchCommand(owner, "/steer");
  const other = f.tasks.watchCommand(owner, "/list");
  early();
  await f.tick(2500);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].title, /会话列表/);
  f.tasks.dispose();
  other();
  await f.tick(90000);
  assert.equal(f.calls.length, 2);
  assert.match(f.calls.at(-1).title, /等待结束/);
});

test("H78-02 a heartbeat never overlaps another or renders after stop", async t => {
  const tick = clock(t), lock = deferred();
  let attempts = 0;
  const p = createRequestProgress({ engine: "claude", kind: "btw", active: () => true, now: Date.now,
    render: async () => { attempts++; await lock.promise; return true; }, log() {} });
  await tick(10000);
  await tick(60000);
  assert.equal(attempts, 1);
  p.stop();
  lock.resolve();
  await p.drain();
  await tick(60000);
  assert.equal(attempts, 1);
});

test("H85-04 failed replacement POST and text do not recall an undelivered answer or rerun the model", async t => {
  const f = setup(t), send = f.runtime.larkJsonWithData;
  const recalls = [];
  let rejected = false;
  f.runtime.recallMessage = async id => { recalls.push(id); return true; };
  f.runtime.larkJsonWithData = async (args, data) => {
    if (data.content.includes("无法投递的结果")) {
      rejected ||= args[1] === "POST";
      return { ok: false };
    }
    return send(args, data);
  };
  f.runtime.sendMarkdown = async () => { throw new Error("delivery failed"); };
  f.result.resolve("无法投递的结果");
  await f.run();
  assert.ok(rejected);
  assert.deepEqual(recalls, []);
  assert.equal(f.requests.length, 1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].id, f.calls[0].id);
  assert.match(f.calls[1].title, /未完成/);
  assert.equal(f.runs.size, 0);
});

test("H85-04 even a duplicate result receipt cannot retract the new answer", async t => {
  const f = setup(t), send = f.runtime.larkJsonWithData;
  const recalls = [];
  f.runtime.recallMessage = async id => { recalls.push(id); return true; };
  f.runtime.larkJsonWithData = async (args, data) => {
    if (args[1] === "PATCH") return { ok: false };
    const reply = await send(args, data);
    reply.data.message_id = f.calls[0].id;
    return reply;
  };
  f.result.resolve("保留唯一答案");
  await f.run();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(recalls, []);
  assert.equal(f.requests.length, 1);
});
