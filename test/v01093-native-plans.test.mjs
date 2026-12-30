import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as tick } from "node:timers/promises";
import { environment } from "../scripts/native-smoke-fixtures.mjs";
import { antigravityArguments } from "../src/antigravity/acp-client.mjs";
import { planFixture } from "../scripts/native-plan-fixture.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { isPlanExecution, planBinding, planError } from "../src/runtime/native-plan.mjs";
import { sessionStamp } from "../src/commands/task-context.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";

const literal = "  策划 🧩\r\n  第一行\n\t不改动原文   ";
const changed = "  结论提前，不要重发旧图片。\t";
const noop = () => {};

function fixture(t, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-h93-"));
  const env = environment(path.join(root, "env"));
  const cwd = path.join(root, "ws");
  fs.mkdirSync(cwd);
  const f = planFixture({ root, cwd, env, engine: "codex", bin: "fixture", model: "native-model", ...options });
  t.after(async () => {
    await f.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return Object.assign(f, { root, cwd, env });
}

function codex(t, overrides = {}) {
  const events = [], wire = [], turns = [], flags = {};
  const id = "native-1";
  const client = {
    child: { pid: 321 }, drainNotifications: () => 0, stderrText: () => "", stop: noop,
    bindRequests(thread, handler) {
      assert.equal(thread, id);
      this.prompt = handler;
      return () => { this.prompt = null; };
    },
    async request(method, params) {
      wire.push({ method, params });
      if (method === "thread/start" || method === "thread/resume") {
        this.lastThreadModel = { id, model: "native-model", reasoningEffort: "high" };
        if (flags.resumeError) throw flags.resumeError;
        return { thread: { id } };
      }
      if (method === "thread/turns/list") {
        assert.deepEqual(params, { threadId: id, limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
        return { data: [flags.last || { id: "turn-" + turns.length, status: "completed" }] };
      }
      if (method === "turn/interrupt") {
        flags.interrupt?.resolve(params);
        return {};
      }
      if (method !== "turn/start") assert.fail(method);
      turns.push(params);
      const turnId = "turn-" + turns.length, turn = { id: turnId, status: "completed" };
      if (flags.error) throw flags.error;
      const add = (method, data) => events.push({ method, params: { threadId: id, turnId, ...data } });
      if (flags.setup) events.push(async () => {
        const later = events.splice(0);
        await flags.setup(this, add, turnId);
        events.push(...later);
      });
      if (params.collaborationMode?.mode === "plan" && !flags.noProposal) {
        add("item/completed", { item: { type: "plan", text: "PLAN_" + turnId } });
      } else add("item/completed", { item: { type: "agentMessage", id: "msg", text: "TEXT_" + turnId } });
      add("turn/completed", { turn });
      return { turn };
    },
    async nextNotification() {
      const next = events.shift();
      if (typeof next === "function") { await next(); return this.nextNotification(); }
      return next;
    },
  };
  const f = fixture(t, { client, overrides });
  return Object.assign(f, { flags, wire, turns, client });
}

async function confirmed(f) {
  const token = f.token();
  assert.ok(token, (f.errors[0]?.stack || JSON.stringify(f.cards.at(-1)))?.slice(0, 720));
  await Promise.all([f.command("/plan confirm " + token), f.command("/plan confirm " + token)]);
  assert.equal(f.queue.length, 1);
  return f.queue.shift();
}

for (const sandbox of ["read-only", "workspace-write", "danger-full-access"]) {
  test("H93-01 Codex primary plan keeps actual thread policy " + sandbox, async t => {
    const f = codex(t, { codexSandbox: sandbox });
    f.session.messages.push({ role: "assistant", content: "history must not be replayed" });
    await f.command("/plan " + literal);
    const first = f.token();
    assert.ok(first);
    await f.command("/plan adjust " + changed);
    await f.command("/plan confirm " + first);
    assert.equal(f.queue.length, 0);
    const e = await confirmed(f);
    assert.equal(JSON.parse(e.content).text, "确认执行");
    assert.ok(!JSON.stringify(e).includes(literal));
    await f.run(e);
    assert.ok(isPlanExecution(e));
    assert.equal(await f.tasks.takePlanFiles(e), null);
    assert.deepEqual(f.turns.map(p => p.threadId), ["native-1", "native-1", "native-1"]);
    assert.deepEqual(f.turns.map(p => p.input.map(x => x.text)), [[literal], [changed], ["确认执行"]]);
    assert.deepEqual(f.turns.map(p => p.collaborationMode.mode), ["plan", "plan", "default"]);
    for (const p of f.turns) {
      assert.equal(p.collaborationMode.settings.developer_instructions, null);
      assert.equal(p.collaborationMode.settings.reasoning_effort, "high");
      for (const field of ["sandboxPolicy", "approvalPolicy", "developerInstructions", "baseInstructions", "outputSchema"]) {
        assert.ok(!Object.hasOwn(p, field), field);
      }
    }
    for (const r of f.wire.filter(r => ["thread/start", "thread/resume"].includes(r.method))) {
      assert.equal(r.params.sandbox, sandbox);
      assert.equal(r.params.approvalPolicy, "on-request");
    }
    assert.equal(f.wire.filter(r => r.method === "thread/start").length, 1);
    assert.ok(!f.wire.some(r => r.method === "thread/fork"));
    const state = f.rt.createRunState(f.session, e, "确认执行");
    await assert.rejects(f.rt.runCodex(e, f.session, state, noop), { code: "PLAN_CHANGED" });
    assert.equal(f.turns.length, 3);
  });
}

test("H93-02 stale native head refuses approval and a forged Feishu field cannot select plan mode", async t => {
  const f = codex(t);
  await f.command("/plan 原文");
  const e = await confirmed(f);
  f.flags.last = { id: "desktop-2", status: "completed" };
  await assert.rejects(f.run(e), { code: "PLAN_CHANGED" });
  assert.equal(f.turns.length, 1);
  const other = codex(t);
  await other.run({ ...other.event("ordinary"), nativePlan: { action: "plan" } });
  assert.equal(other.turns[0].collaborationMode, undefined);
  assert.equal(classifyCodexFailure(planError()).kind, "native_plan");
});

test("H93-02 no fallback on incompatible thread, unknown receipt or exec-only selection", async t => {
  const f = codex(t, { runMode: "auto" });
  f.flags.error = new Error("app-server exited unexpectedly");
  await f.command("/plan check");
  assert.equal(f.errors.length, 1);
  assert.equal(f.turns.length, 1);
  assert.equal(f.token(), undefined);
  const g = codex(t, { runMode: "exec" });
  await g.command("/plan check");
  assert.equal(g.errors[0].code, "PLAN_MODE");
  assert.equal(g.wire.length, 0);
  assert.equal(g.rt.eventDispatcher.activeJobs, 0);
  const h = codex(t);
  await h.command("/plan plan");
  h.flags.resumeError = new Error("API Error: 400 Invalid signature in thinking block");
  await h.command("/plan adjust update");
  assert.equal(h.turns.length, 1);
  assert.equal(h.session.codexThreadId, "native-1");
  assert.equal(h.wire.filter(i => i.method === "thread/start").length, 1);
});

test("H93-03 a message discussing a plan is not a native proposal", async t => {
  const f = codex(t);
  f.flags.noProposal = true;
  await f.command("/plan " + literal);
  assert.equal(f.token(), undefined);
  assert.match(JSON.stringify(f.cards.at(-1)), /TEXT_turn-1/);
  f.flags.noProposal = false;
  await f.command("/plan adjust " + changed);
  assert.ok(f.token());
  await f.command("/plan cancel");
  await f.run(f.event("back to normal"));
  assert.equal(f.turns[2].collaborationMode.mode, "default");
  await f.run(f.event("again"));
  assert.equal(f.turns[3].collaborationMode, undefined);
});

test("H93-04 an incoming plan cannot supersede an active writer or a pending turn", async () => {
  const gate = Promise.withResolvers(), called = [];
  const d = createEventDispatcher({ maxConcurrent: 1, chatIdOf: e => e.chat_id, messageIdOf: e => e.message_id,
    handleEvent: async e => { called.push(e.message_id); await gate.promise; } });
  const event = { chat_id: "a", message_id: "planning" };
  const release = d.reserveTurn(event);
  assert.equal(typeof release, "function");
  assert.equal(d.reserveTurn(event), null);
  d.enqueue({ ...event, message_id: "queued" });
  assert.deepEqual(called, []);
  assert.equal(d.pendingCount, 1);
  release(); release();
  assert.deepEqual(called, ["queued"]);
  assert.equal(d.activeJobs, 1);
  assert.equal(d.reserveTurn(event), null);
  gate.resolve();
  await tick();
  assert.equal(d.activeJobs, 0);
});

test("H93-04 an initial id transition cannot change a user selection or a workspace", () => {
  const old = { id: "s", engine: "codex", messages: [] };
  const selected = { provider: "A" };
  const stamp = (s, progress = true) => sessionStamp(s, selected, { progress });
  const state = planBinding({ CONFIG: { engine: "codex", workspace: "here" } }, old, stamp);
  const current = { ...old, codexThreadId: "x" };
  assert.throws(() => state.bind("x", { ...current, codexWorkspace: "wrong" }), { code: "PLAN_CHANGED" });
  state.bind("x", current);
  assert.throws(() => state.bind("y", { ...current, codexThreadId: "y" }), { code: "PLAN_CHANGED" });
  selected.provider = "B";
  assert.equal(state.matches(current), false);
});

async function until(read) {
  for (let n = 0; n < 500; n++) {
    const value = read();
    if (value) return value;
    await tick();
  }
  assert.fail("native request did not arrive");
}

test("H93-05 owner question and tool approval use separate, one-use native responses", async t => {
  const f = codex(t);
  const replies = [];
  f.flags.setup = async (client, add, turnId) => {
    const send = (method, params) => client.prompt({ method, params: { threadId: "native-1", turnId, ...params } },
      new AbortController().signal);
    replies.push(await send("item/tool/requestUserInput", { questions: [{ id: "q", question: "页数" }] }));
    replies.push(await send("item/commandExecution/requestApproval", { command: "echo test", availableDecisions: ["accept", "decline"] }));
  };
  const draft = f.command("/plan " + literal);
  const key = await until(() => JSON.stringify(f.cards.at(-1) || "").match(/"action":"input_cancel","arg":"(\w+)"/)?.[1]);
  await f.command("/plan answer " + key + "   6 页 \t");
  const token = await until(() => f.replies.join(" ").match(/\/approve (\w+)/)?.[1]);
  const allow = { name: "/approve", rest: token };
  assert.match(f.rt.answerCodexPrompt({ ...f.event(""), sender_id: "wrong" }, allow), /过期|不属于/);
  assert.match(f.rt.answerCodexPrompt(f.event(""), allow), /已允许/);
  await draft;
  assert.equal(f.errors.length, 0);
  assert.match(f.rt.answerCodexPrompt(f.event(""), allow), /过期/);
  assert.deepEqual(replies[0].answers.q.answers, ["  6 页 \t"]);
  assert.deepEqual(replies[1], { decision: "accept" });
  assert.equal(f.turns.length, 1);
  assert.equal(f.turns[0].input[0].text, literal);
});

test("H93-05 cancelled Codex plan interrupts only the acknowledged turn and releases its writer", async t => {
  const f = codex(t);
  const active = Promise.withResolvers();
  f.flags.interrupt = Promise.withResolvers();
  f.flags.setup = () => { active.resolve(); return f.flags.interrupt.promise; };
  const pending = f.command("/plan active");
  await active.promise;
  assert.ok(f.rt.eventDispatcher.isChatBusy("oc_fixture"));
  await f.command("/plan cancel");
  assert.deepEqual(await f.flags.interrupt.promise, { threadId: "native-1", turnId: "turn-1" });
  await pending;
  assert.equal(f.rt.eventDispatcher.activeJobs, 0);
  assert.equal(f.token(), undefined);
  assert.equal(f.turns.length, 1);
});

test("H93-06 missing primary interface cannot redirect a plan through askSide", async t => {
  const f = codex(t);
  f.rt.runCodex = null;
  f.rt.askSide = () => assert.fail("attempted isolated replay");
  await f.command("/plan just plan");
  assert.match(f.replies.join(" "), /未连接原生主会话/);
  assert.equal(f.wire.length, 0);
});

test("H93-06 a plan is bound to roles, identity, original material and a specific visible action", async t => {
  for (const change of ["account", "capability", "action", "owner", "file"]) {
    const f = codex(t);
    const file = path.join(f.cwd, "file.pdf");
    fs.writeFileSync(file, "%PDF-1.7\nSENTINEL_NOT_FOR_PROMPT");
    const media = { type: "file", fileName: "file.pdf", path: file };
    await f.command("/plan " + literal, [media]);
    assert.ok(!JSON.stringify(f.turns[0]).includes("SENTINEL_NOT_FOR_PROMPT"));
    const e = await confirmed(f);
    if (change === "account") f.selection.accountAlias = "someone-else";
    if (change === "capability") f.selection.reasoning = "another-effort";
    if (change === "file") fs.appendFileSync(file, "changed");
    if (change === "action") e.content = JSON.stringify({ text: "a different operation" });
    if (change === "owner") e.sender_id = "someone-else";
    assert.equal(await f.tasks.takePlanFiles(e), null, change);
    assert.equal(isPlanExecution(e), false);
    assert.equal(f.turns.length, 1);
  }
});

test("H93-07 tool failure, parallel progress and hidden output remain isolated on the plan card", async t => {
  const f = codex(t);
  f.flags.setup = (client, add) => {
    for (const id of ["A", "B"]) add("item/started", { item: { type: "dynamicToolCall", id, tool: "lookup" + id } });
    add("item/reasoning/textDelta", { delta: "private-internal" });
    for (const id of ["A", "B"]) add("item/completed", {
      item: { type: "dynamicToolCall", id, tool: "lookup" + id, success: id === "A", output: "raw-private-result" },
    });
  };
  await f.command("/plan with tools");
  assert.equal(f.errors.length, 0);
  const view = JSON.stringify(f.cards.at(-1));
  assert.match(view, /lookupA/);
  assert.match(view, /lookupB/);
  assert.match(view, /失败|未完成/);
  assert.doesNotMatch(view, /private-internal|raw-private-result/);
  assert.ok(f.token());
});

function streaming(t, engine, permissionMode, run, options = {}) {
  const clients = [], sent = [], opens = [];
  const f = fixture(t, { engine, permissionMode, ...options, createClient(opts) {
    const c = { ...opts, cwd: opts.cwd, runtime: { modes: { currentModeId: opts.permissionMode } },
      sessionId: opts.sessionId || "acp-1", closed: false, interrupt() { c.stopped = true; },
      async close() { c.closed = true; }, async enterPlanMode() { return "default"; },
      async openSession(p) {
        opens.push(p);
        return { sessionId: c.sessionId, modes: c.runtime.modes, models: { availableModels: [] } };
      },
      async runTurn(input, callbacks) {
        Object.assign(c, callbacks);
        sent.push(input);
        c.onSession?.(c.sessionId);
        c.onEvent?.({ type: "initialized", sessionId: c.sessionId, permissionMode: c.permissionMode || "plan" });
        if (run) return run(c, input, sent.length);
        return { result: "PLAN_CC", stop_reason: "end_turn" };
      },
      async prompt(input) {
        sent.push(input);
        if (run) return run(c, input, sent.length);
        return { text: "PLAN_ACP", stopReason: "end_turn" };
      },
    };
    clients.push(c);
    return c;
  } });
  return Object.assign(f, { clients, sent, opens });
}

for (const [engine, mode] of [["claude", "manual"], ["claude", "acceptEdits"], ["antigravity", "default"], ["antigravity", "always-proceed"]]) {
  test("H93-08 " + engine + " uses one primary plan and restores explicit mode " + mode, async t => {
    const f = streaming(t, engine, mode);
    await f.command("/plan " + literal);
    await f.command("/plan adjust " + changed);
    await f.run(await confirmed(f));
    assert.deepEqual(f.sent.map(items => items.map(item => item.text)), [[literal], [changed], ["确认执行"]]);
    assert.deepEqual(f.clients.map(c => c.permissionMode), ["plan", mode]);
    assert.equal(f.clients[0].cwd, f.cwd);
    assert.equal(f.clients[0].tools, undefined);
    assert.ok(!f.clients[0].disableMcp);
    assert.ok(!f.clients[0].sideReader);
    if (engine === "claude") {
      assert.equal(f.clients[0].sessionId, f.clients.at(-1).sessionId);
      assert.equal(f.clients.at(-1).resume, true);
    } else {
      assert.deepEqual(f.opens.map(o => o.mode), ["plan", mode]);
      assert.equal(f.opens[1].sessionId, "acp-1");
    }
  });
}

test("H104-01 explicit owner plan access keeps ACP in plan, remains separate from execution and is revocable", async t => {
  const f = streaming(t, "antigravity", "always-proceed");
  const mode = rest => f.bridge.handleCommand(f.event(""), { name: "/mode", rest });
  const skip = c => antigravityArguments(c).includes("--dangerously-skip-permissions");
  await mode("always-proceed");
  assert.match(f.replies.at(-1), /先做计划.*未授权/);
  await f.command("/plan " + literal);
  assert.ok(f.token());
  assert.equal(skip(f.clients[0]), false);
  await mode("always-proceed --include-plans");
  assert.match(f.replies.at(-1), /先做计划.*已单独授权/);
  await mode("always-proceed");
  await mode("");
  assert.match(f.replies.at(-1), /先做计划.*已单独授权/);
  await f.command("/plan " + literal);
  await f.command("/plan adjust " + changed);
  const plan = f.clients.at(-1);
  assert.equal(plan.permissionMode, "plan");
  assert.equal(skip(plan), true);
  assert.equal(skip({ ...plan, sideReader: true }), false);
  assert.equal(skip({ ...plan, ownerPlanExecution: "true" }), false);
  assert.equal(f.opens.at(-1).mode, "plan");
  assert.match(JSON.stringify(f.cards), /确认方案前也可能执行命令/);
  await f.run(await confirmed(f));
  assert.notEqual(f.clients.at(-1), plan);
  assert.equal(f.opens.at(-1).mode, "always-proceed");
  assert.equal(skip(f.clients.at(-1)), true);
  assert.deepEqual(f.sent.map(items => items.map(item => item.text)), [[literal], [literal], [changed], ["确认执行"]]);
  await mode("always-proceed --exclude-plans");
  assert.equal(f.bridge.settings(f.session).ownerPlanExecution, undefined);
  await f.command("/plan third");
  assert.equal(skip(f.clients.at(-1)), false);
  await mode("always-proceed --include-plans");
  await mode("default");
  await mode("always-proceed");
  assert.equal(f.bridge.settings(f.session).ownerPlanExecution, undefined);
});

test("H104-01 a revoked plan grant cannot submit an old draft or survive an owner decision", async t => {
  const f = streaming(t, "antigravity", "always-proceed");
  const mode = rest => f.bridge.handleCommand(f.event(""), { name: "/mode", rest });
  await mode("always-proceed --include-plans");
  await f.command("/plan original");
  const previous = f.token();
  assert.ok(previous);
  await mode("always-proceed --exclude-plans");
  await f.command("/plan confirm " + previous);
  assert.equal(f.queue.length, 0);
  await f.command("/plan updated");
  assert.equal(f.clients.at(-1).ownerPlanExecution, false);
  assert.equal(f.clients.at(-1).permissionMode, "plan");
});

test("H104-01 an extra native request during explicitly granted planning still waits for the owner", async t => {
  const decisions = [];
  const f = streaming(t, "antigravity", "default", async c => {
    assert.equal(c.ownerPlanExecution, true);
    decisions.push(await c.onPermission({ sessionId: c.sessionId, signal: AbortSignal.timeout(5000),
      toolCall: { name: "run_command", kind: "execute", toolCallId: "sample" },
      options: [{ kind: "allow_once", optionId: "one" }, { kind: "reject_once", optionId: "deny" }] }));
    return { text: "after decision", stopReason: "end_turn" };
  });
  await f.bridge.handleCommand(f.event(""), { name: "/mode", rest: "always-proceed --include-plans" });
  const draft = f.command("/plan prepare");
  const token = await until(() => f.replies.join(" ").match(/\/approve (\w+)/)?.[1]);
  assert.match(f.replies.join(" "), /先做计划.*仅对本次调用有效/);
  assert.deepEqual(decisions, []);
  await f.bridge.handleCommand(f.event(""), { name: "/deny", rest: token });
  await draft;
  assert.deepEqual(decisions, [false]);
  assert.equal(f.queue.length, 0);
});

test("H93-08 owner's persistent plan mode is not an execution grant", async t => {
  for (const engine of ["claude", "antigravity"]) {
    const f = streaming(t, engine, "plan");
    await f.command("/plan stay");
    assert.equal(f.errors.length, 0);
    if (f.token()) await f.command("/plan confirm " + f.token());
    assert.equal(f.queue.length, 0);
    assert.deepEqual(f.clients.map(c => c.permissionMode), ["plan"]);
  }
});

test("H93-09 ACP pending question is answered on the same client and has no synthesized user block", async t => {
  const f = streaming(t, "antigravity", "default", async (_c, _input, i) => i === 1
    ? { stopReason: "end_turn", text: "哪一页", awaitingAnswer: true }
    : { stopReason: "end_turn", text: "PLAN_ACP" });
  const draft = f.command("/plan " + literal);
  const key = await until(() => JSON.stringify(f.cards.at(-1) || "").match(/"action":"input_cancel","arg":"(\w+)"/)?.[1]);
  await f.command("/plan answer " + key + "   A  ");
  await draft;
  assert.equal(f.clients.length, 1);
  assert.equal(f.opens.length, 1);
  assert.deepEqual(f.sent.map(p => p.map(x => x.text)), [[literal], ["  A  "]]);
  assert.ok(f.token());
});

test("H93-09 contradictory ACP mode cannot create a usable card", async t => {
  const f = streaming(t, "antigravity", "default", async c => {
    c.onEvent({ type: "current_mode_update", update: { currentModeId: "default" } });
    return { stopReason: "end_turn", text: "do not approve me" };
  });
  await f.command("/plan plan");
  assert.equal(f.sent.length, 1);
  assert.equal(f.clients[0].stopped, true);
  assert.equal(f.errors[0].code, "PLAN_MODE");
  assert.equal(f.token(), undefined);
});

test("H93-10 CLI exit request needs a distinct owner's decision and cannot generate another execution ticket", async t => {
  const decisions = [];
  const f = streaming(t, "claude", "manual", async c => {
    const request = { toolName: "ExitPlanMode", input: { plan: "fixture plan" }, id: "native-approval",
      sessionId: c.sessionId, signal: new AbortController().signal };
    decisions.push(await c.onPermission(request));
    return { result: "result after consent", stop_reason: "end_turn" };
  });
  const draft = f.command("/plan prepare");
  const token = await until(() => f.replies.join(" ").match(/\/approve (\w+)/)?.[1]);
  assert.equal(decisions.length, 0);
  assert.match(f.replies.join(" "), /允许后可能立即执行/);
  await f.bridge.handleCommand(f.event(""), { name: "/approve", rest: token });
  await draft;
  assert.deepEqual(decisions, [true]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.token(), undefined);
  assert.match(JSON.stringify(f.cards.at(-1)), /不会再次提交执行/);
});

function writeAcpSummary(client, sql) {
  const dir = path.join(client.geminiDir, client.appDataDir);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "conversation_summaries.db"));
  try { db.exec(sql); } finally { db.close(); }
}

function pendingAcpSummary(client) {
  writeAcpSummary(client, "CREATE TABLE conversation_summaries (conversation_id TEXT, status TEXT, not_fully_idle INTEGER, " +
    "step_count INTEGER, last_modified_time TEXT);" +
    "INSERT INTO conversation_summaries VALUES ('acp-1','CASCADE_RUN_STATUS_RUNNING',1,3,'2026-12-26');");
}

const idleSummary = "UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE', not_fully_idle=0";

for (const after of ["idle", "tool", "event", "unknown", "running"]) {
  test("Antigravity confirm waits for the same idle plan without releasing ongoing work: " + after, async t => {
    let timer;
    const f = streaming(t, "antigravity", "default", async c => {
      pendingAcpSummary(c);
      c.hasPendingTools = () => after === "tool";
      if (after !== "running") timer = setTimeout(() => {
        if (after === "event") c.onEvent({ type: "tool_call", update: { toolCallId: "still-live" } });
        writeAcpSummary(c, after === "unknown" ? "DELETE FROM conversation_summaries" : idleSummary);
      }, 40);
      return { text: "settling", stopReason: "end_turn" };
    });
    try {
      await f.command("/plan original");
      assert.equal(f.errors.length, 0, f.errors[0]?.message);
      assert.ok(f.token());
      if (after === "idle") {
        assert.equal(f.bridge.hasBackground("oc_fixture"), false);
        assert.equal(f.bridge.hasWarm("oc_fixture"), true);
        await confirmed(f);
      } else {
        assert.equal(f.bridge.hasBackground("oc_fixture"), true);
        await f.command("/plan confirm " + f.token());
        assert.equal(f.queue.length, 0);
        assert.equal(f.clients[0].closed, false);
        assert.ok(f.token());
      }
      assert.equal(f.sent.length, 1);
    } finally { clearTimeout(timer); }
  });
}

test("Parked Antigravity plan retains selected-file protection and waits for an actual permission response", async t => {
  const f = streaming(t, "antigravity", "default", async c => {
    c.hasPendingTools = () => true;
    return { text: "plan", stopReason: "end_turn" };
  }, { overrides: { antigravityBackgroundPollMs: 25 } });
  await f.command("/plan original");
  assert.ok(f.token());
  const c = f.clients[0];
  const request = (file, signal) => c.onPermission({
    sessionId: c.sessionId, signal,
    toolCall: { name: "read_file", kind: "read", toolCallId: "after", rawInput: { Path: file } },
    options: [{ kind: "allow_once", optionId: "one" }, { kind: "reject_once", optionId: "deny" }],
  });
  const other = path.join(f.cwd, ".codex-feishu-attachments", "unselected.pdf");
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(other, "other");
  assert.equal(await request(other, AbortSignal.timeout(500)), false);
  assert.equal(f.replies.length, 0);
  const owner = new AbortController();
  const decision = request(path.join(f.cwd, "regular.txt"), owner.signal);
  c.hasPendingTools = () => false;
  try {
    await new Promise(resolve => setTimeout(resolve, 160));
    assert.ok(f.replies.some(msg => msg.includes("/approve") && msg.includes("先做计划")));
    assert.equal(f.bridge.hasBackground("oc_fixture"), true);
    assert.equal(f.queue.length, 0);
  } finally { owner.abort(); }
  assert.equal(await decision, false);
});

test("A just-finished cold ACP turn can enter plan mode once its summary is idle", async t => {
  let timer;
  const f = streaming(t, "antigravity", "default", async (c, input, n) => {
    if (n === 1) {
      pendingAcpSummary(c);
      timer = setTimeout(() => writeAcpSummary(c, idleSummary), 40);
    }
    return { text: "response", stopReason: "end_turn" };
  }, { warm: false });
  try {
    await f.run(f.event("first"));
    await f.command("/plan next");
    assert.equal(f.errors.length, 0, f.errors[0]?.message);
    assert.ok(f.token(), f.replies.at(-1));
    assert.equal(f.sent.length, 2);
    assert.deepEqual(f.opens.map(o => o.mode), ["default", "plan"]);
    assert.equal(f.opens[1].sessionId, "acp-1");
  } finally { clearTimeout(timer); }
});
