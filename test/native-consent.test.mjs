import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { codexPromptHandler } from "../src/codex/native-requests.mjs";
import { createNativePrompts } from "../src/runtime/native-prompts.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { claudeArguments } from "../src/claude/cli-client.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";

const owner = { chat_type: "p2p", sender_id: "owner", chat_id: "dm" };
function fixture(deliver) {
  const outgoing = [], replies = [], unsupported = [], phases = [];
  const prompts = createNativePrompts({ owner: e => e.sender_id === "owner",
    sendMarkdown: deliver || (async (_, text) => outgoing.push(text)) });
  const client = new AppServerClient({ tool: { command: "mock" }, sandbox: "workspace-write" });
  client.write = m => replies.push(m);
  const attach = (thread, valid = () => true) => client.bindRequests(thread, codexPromptHandler(prompts, {
    valid, event: owner, waiting: phase => phases.push(phase), onUnsupported: s => unsupported.push(s),
  }));
  const token = i => outgoing[i].match(/\/approve (\w+)/)[1];
  function answer(i, value = "", event = owner, verb = "/approve") {
    const command = parseCommand(verb + " " + token(i) + (value ? " " + value : ""));
    return prompts.answer(event, command);
  }
  const request = (id, method, params = {}) => client.handleMessage({ id, method, params: {
    threadId: "t", turnId: "turn", itemId: "item", ...params,
  } });
  return { client, request, attach, token, answer, replies, unsupported, outgoing, phases };
}
const cmd = "item/commandExecution/requestApproval";
test("H96-03 approval and denial receipts match their own single-use request and actual lifetime", async () => {
  const messages = [];
  const prompts = createNativePrompts({ owner: () => true, sendMarkdown: async (_, m) => messages.push(m) });
  const ask = timeoutMs => prompts.ask({ event: owner, title: "test", details: {}, timeoutMs });
  const one = ask(60_000), two = ask(31 * 60_000);
  await tick();
  const [first, second] = messages.map(m => m.match(/\/approve (\w+)/)[1]);
  assert.match(messages[0], /最长有效 1 分钟/);
  assert.match(messages[1], /最长有效 30 分钟/);
  assert.ok(messages[0].includes(first.slice(-6)));
  assert.ok(messages[1].includes(second.slice(-6)));
  const no = prompts.answer(owner, { name: "/deny", rest: second });
  const yes = prompts.answer(owner, { name: "/approve", rest: first });
  assert.ok(no.includes("拒绝") && no.includes(second.slice(-6)) && !no.includes(second));
  assert.ok(yes.includes("允许") && yes.includes(first.slice(-6)) && !yes.includes(first));
  assert.deepEqual(await Promise.all([one, two]), [true, false]);
  assert.match(prompts.answer(owner, { name: "/approve", rest: second }), /过期/);
});

test("native consent: simultaneous fork prompts, origin, only one answer and no approval by a synthetic event", async () => {
  const f = fixture();
  const end = f.attach("t");
  f.attach("sibling");
  f.request(1, cmd, { command: "echo test", availableDecisions: ["accept", "decline"] });
  f.request(2, "item/permissions/requestApproval", { threadId: "sibling", permissions: { network: { enabled: true } } });
  await tick();
  assert.equal(f.replies.length, 0);
  assert.notEqual(f.token(0), f.token(1));
  for (const change of [{ sender_id: "another" }, { chat_id: "other" }, { chat_type: "group" }, { synthetic: true }]) {
    assert.match(f.answer(0, "", { ...owner, ...change }), /过期/);
  }
  f.answer(1);
  f.answer(0, "", owner, "/deny");
  assert.match(f.answer(1), /过期/);
  await tick();
  assert.deepEqual(f.replies, [
    { id: 2, result: { permissions: { network: { enabled: true } }, scope: "turn" } },
    { id: 1, result: { decision: "decline" } },
  ]);
  assert.deepEqual(f.phases, [true, true, false, false]);
  end();
  assert.equal(f.client.pendingPrompts.size, 0);
  assert.equal(parseCommand("/approve my-own-skill"), null);
});
test("native consent: revoked, resolved and ended prompts cannot affect another turn", async () => {
  for (const mode of ["resolved", "completed", "released", "closed"]) {
    const f = fixture();
    const end = f.attach("t");
    f.request(9, cmd);
    await tick();
    if (mode === "resolved") f.client.handleMessage({ method: "serverRequest/resolved", params: { threadId: "t", requestId: 9 } });
    if (mode === "completed") f.client.handleMessage({ method: "turn/completed", params: { threadId: "t", turn: { id: "turn" } } });
    if (mode === "released") end();
    if (mode === "closed") f.client.rejectAll(new Error("exit"));
    assert.match(f.answer(0), /过期/);
    await tick();
    assert.equal(f.replies.length, 0);
    assert.equal(f.client.pendingPrompts.size, 0);
    assert.deepEqual(f.phases, [true, false]);
  }
});
test("plan questions expire with their original native request and never authorize a command", async () => {
  const f = fixture();
  const deferred = Promise.withResolvers();
  let live;
  f.client.denyServerRequests = true;
  f.client.bindPlanQuestions("t", (_, signal) => { live = signal; return deferred.promise; });
  f.request(1, "item/tool/requestUserInput", { questions: [{ id: "q", question: "A?" }] });
  await tick();
  assert.equal(live.aborted, false);
  f.request(2, cmd);
  f.client.handleMessage({ method: "serverRequest/resolved", params: { threadId: "t", requestId: 1 } });
  assert.equal(live.aborted, true);
  deferred.resolve({ q: { answers: ["A"] } });
  await tick();
  assert.equal(f.replies.length, 1);
  assert.equal(f.replies[0].id, 2);
  assert.ok(f.replies[0].error);
});

test("native consent: unbound grants, delivery failures and persistent-only offers never grant", async () => {
  for (const send of [async () => false, async () => { throw new Error("fixture"); }]) {
    const f = fixture(send);
    f.request(1, cmd);
    f.attach("t");
    f.request(2, "item/fileChange/requestApproval");
    f.request(3, cmd, { availableDecisions: ["acceptForSession", "decline"] });
    await tick();
    assert.equal(f.replies.length, 3);
    assert.ok(f.replies.every(r => r.error || r.result.decision === "decline"));
    assert.equal(f.unsupported.length, 1);
    assert.equal(f.client.pendingPrompts.size, 0);
  }
});
test("native consent: multi-question text and MCP input retain content, secret fields stay local", async () => {
  const f = fixture(); f.attach("t");
  f.request(1, "item/tool/requestUserInput", { questions: [{ id: "a", question: "第一个" }, { id: "b", question: "第二个" }] });
  await tick();
  f.answer(0, "  字面输入\n  ");
  await tick();
  f.answer(1, "第二条");
  await tick();
  assert.deepEqual({ ...f.replies[0].result.answers }, { a: { answers: ["  字面输入\n  "] }, b: { answers: ["第二条"] } });
  f.request(2, "mcpServer/elicitation/request", { mode: "form", requestedSchema: { properties: { key: { type: "string" } }, required: ["key"] } });
  await tick();
  assert.match(f.answer(2, "{}"), /格式/);
  f.answer(2, '{"key":"内容"}');
  await tick();
  assert.deepEqual(f.replies[1].result.content, { key: "内容" });
  f.request(3, "item/tool/requestUserInput", { questions: [{ id: "x", question: "do not publish", isSecret: true }] });
  f.request(4, "mcpServer/elicitation/request", { mode: "url", url: "https://example.invalid/?token=do-not-share" });
  f.request(5, cmd, { command: "echo " + "界".repeat(6000) + " endmarker", api_key: "do-not-share", authorization: "do-not-share" });
  await tick();
  assert.equal(f.outgoing.length, 4);
  assert.match(f.outgoing[3], /endmarker/);
  assert.doesNotMatch(f.outgoing.join(""), /do-not-share|do not publish/);
  f.answer(3);
  await tick();
  assert.equal(f.replies.at(-1).result.decision, "accept");
});
test("native consent: inherit settings unless supplied, no reassertion on turn, six Claude modes", () => {
  const pass = v => v;
  for (const config of [{}, { codexSandbox: "read-only", codexApprovalPolicy: "on-request" }]) {
    const protocol = createAppServerProtocol({ config, applySessionThreadOverrides: pass, applySessionTurnOverrides: pass });
    for (const p of [protocol.startParams({}), protocol.resumeParams({ codexThreadId: "t" })]) {
      assert.equal(p.approvalPolicy, config.codexApprovalPolicy);
      assert.equal(p.sandbox, config.codexSandbox);
    }
    const turn = protocol.turnParams("t", {}, "hello", {});
    assert.ok(!("approvalPolicy" in turn) && !("sandboxPolicy" in turn));
  }
  for (const mode of ["", "manual", "acceptEdits", "auto", "plan", "bypassPermissions", "dontAsk"]) {
    const args = claudeArguments({ sessionId: "11111111-1111-4111-8111-111111111111", model: "x", permissionMode: mode });
    assert.equal(args.includes("--permission-mode"), Boolean(mode));
    if (mode) assert.equal(args[args.indexOf("--permission-mode") + 1], mode);
    assert.equal(args.includes("--dangerously-skip-permissions"), mode === "bypassPermissions");
    assert.equal(args.includes("--allowedTools"), false);
  }
});
test("ACP cancels exactly the revoked host request, with no later grant on the Feishu ticket", async () => {
  const writes = [], tokens = [];
  const prompts = createNativePrompts({ owner: () => true, sendMarkdown: async (_, m) => tokens.push(m.match(/\/approve (\w+)/)[1]) });
  const cli = new AntigravityAcpClient({ onPermission: ({ signal }) => prompts.ask({ event: owner, signal, title: "tool", details: {} }) });
  cli.sessionId = "s";
  cli.write = x => writes.push([x.id, x.result.outcome]);
  const ask = id => cli.handleRequest({ method: "session/request_permission", id,
    params: { sessionId: "s", options: [{ kind: "allow_once", optionId: "once" }, { kind: "reject_once", optionId: "no" }] } });
  const first = ask(7), other = ask("7");
  await tick();
  assert.equal(tokens.length, 2);
  cli.processMessage({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: 7 } });
  assert.match(prompts.answer(owner, { name: "/approve", rest: tokens[0] }), /过期/);
  assert.match(prompts.answer(owner, { name: "/approve", rest: tokens[1] }), /已允许/);
  await Promise.all([first, other]);
  assert.equal(writes.length, 2);
  assert.deepEqual(new Map(writes), new Map([[7, { outcome: "cancelled" }], ["7", { outcome: "selected", optionId: "once" }]]));
  assert.equal(cli.permissions.size, 0);
});

test("ACP rejects missing ownership or ambiguous option IDs and cancels pending permissions on interrupt", async () => {
  const results = [], notices = [];
  let seen;
  const cli = new AntigravityAcpClient({ onPermission: ({ signal }) => { seen = signal; return new Promise(() => {}); },
    onEvent: event => notices.push(event.type) });
  cli.sessionId = "s";
  cli.write = x => { if (x.id) results.push(x.result.outcome); };
  const once = { kind: "allow_once", optionId: "one" };
  const ask = (sessionId, options) => cli.handleRequest({ method: "session/request_permission", id: "m", params: { sessionId, options } });
  await ask(undefined, [once]);
  await ask("s", [once, { kind: "allow_always", optionId: "one" }]);
  await ask("s", [once, { kind: "allow_once", optionId: "other" }]);
  assert.equal(seen, undefined);
  assert.deepEqual(notices, ["permission_unavailable", "permission_unavailable"]);
  const turn = ask("s", [once, { kind: "reject_once", optionId: "reject" }]);
  await tick();
  assert.equal(seen.aborted, false);
  cli.interrupt();
  await turn;
  assert.equal(seen.aborted, true);
  assert.deepEqual(results, Array(4).fill({ outcome: "cancelled" }));
});

test("native consent: ACP accepts only the explicitly selected once option and the bound session", async () => {
  const writes = []; let asks = 0;
  const cli = new AntigravityAcpClient({ permissionMode: "always-proceed", onPermission: async () => ++asks > 0 });
  cli.sessionId = "s"; cli.write = x => writes.push(x.result.outcome);
  const forever = { kind: "allow_always", optionId: "always" };
  const once = { kind: "allow_once", optionId: "once" };
  for (const [sessionId, options] of [["s", [forever]], ["other", [once]], ["s", [once, forever]]]) {
    await cli.handleRequest({ method: "session/request_permission", id: 1, params: { sessionId, options } });
  }
  assert.equal(asks, 1);
  assert.deepEqual(writes, [{ outcome: "cancelled" }, { outcome: "cancelled" }, { outcome: "selected", optionId: "once" }]);
});

test("H92-04 simultaneous plan bindings answer their own questions under denial without crossing into approval", async () => {
  const f = fixture();
  f.client.denyServerRequests = true;
  const calls = [];
  const bind = thread => f.client.bindPlanQuestions(thread, async ([question]) => {
    calls.push(thread);
    return { [question.id]: { answers: [thread] } };
  });
  const release = bind("t");
  bind("sibling");
  const ask = (id, threadId, extra) => f.request(id, "item/tool/requestUserInput", {
    threadId, questions: [{ id: "a", question: "选项", ...extra }],
  });
  ask(1, "t");
  ask(2, "sibling");
  ask(3, "t", { isSecret: true });
  f.request(4, cmd);
  await tick();
  release();
  ask(5, "t");
  await tick();
  const replies = new Map(f.replies.map(v => [v.id, v]));
  assert.deepEqual(calls, ["t", "sibling"]);
  assert.deepEqual(replies.get(1).result.answers.a.answers, ["t"]);
  assert.deepEqual(replies.get(2).result.answers.a.answers, ["sibling"]);
  assert.deepEqual(replies.get(3).result, { answers: {} });
  assert.ok(replies.get(4).error && replies.get(5).error);
  assert.equal(f.client.pendingPrompts.size, 0);
});
