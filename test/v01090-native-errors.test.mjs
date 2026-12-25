import test from "node:test";
import assert from "node:assert/strict";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { createSideSteps } from "../src/feishu/cards/side-steps.mjs";
import { classifyCodexFailure, inputReceipt, shouldWaitForNativeRetry, codexTurnFailure } from "../src/logging/errors.mjs";
import { sideFailure, sideNotice } from "../src/commands/side-failure.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";

const model = "gemini-4-neon";
const selection = { model, effort: "xhigh" };
const available = {
  configOptions: [{ id: "model", currentValue: model, options: [{ value: model }] },
    { id: "thought_level", currentValue: "high", options: ["high", "xhigh"] }],
  models: { currentModelId: model + "-high", availableModels: [{ modelId: model + "-high" }, { modelId: model + "-xhigh" }] },
};
const unavailable = { configOptions: [], models: { availableModels: [] } };
test("H90-05 native retry follows willRetry even for capacity, HTTP errors or unknown reasons", () => {
  const renderer = createRunCardRenderer({ CONFIG: {}, effectiveSessionSettings: () => ({}), updateSessionFailure: () => {} });
  for (const [message, kind] of [["Selected model is at capacity. Please try a different model.", "capacity"],
    ["HTTP 503", "upstream_http"], ["unclassified", "unknown"]]) {
    const params = { error: { message }, willRetry: true };
    const failure = classifyCodexFailure(params);
    assert.equal(failure.kind, kind);
    assert.equal(failure.recoverable, false, "do not authorize a bridge restart");
    assert.equal(shouldWaitForNativeRetry(failure, true), true);
    for (const state of [false, null, undefined, "true"]) assert.equal(shouldWaitForNativeRetry(failure, state), false);
    const view = renderer.createRunState({ id: "s" }, {}, "test");
    renderer.reduceAppServerEvent(view, { method: "error", params });
    assert.notEqual(view.terminal, "error");
    assert.equal(view.footer, "reconnecting");
  }
  assert.equal(classifyCodexFailure({ error: { codexErrorInfo: "serverOverloaded" } }).kind, "capacity");
  assert.equal(sideFailure(new Error("Selected model is at capacity.")), "capacity");
});
test("H90-05 failed or interrupted native turns without a separate error never complete as success", () => {
  assert.equal(codexTurnFailure({ status: "completed" }), null);
  assert.equal(codexTurnFailure({ status: "failed", error: { message: "HTTP 503" } }).kind, "upstream_http");
  assert.equal(codexTurnFailure({ status: "interrupted" }).kind, "turn_interrupted");
  assert.equal(codexTurnFailure({ status: "failed" }).kind, "turn_failed");
});
test("ACP fork errors retain their stage without leaking diagnostics or overriding HTTP errors", () => {
  for (const [extra, kind, side] of [
    [{}, "fork_failed", "fork_failed"], [{ statusCode: 403 }, "provider_denied", "denied"],
    [{ statusCode: 401 }, "auth", "auth"], [{ statusCode: 503 }, "upstream_http", "service"],
  ]) {
    const err = Object.assign(new Error("failed to fork trajectory: PRIVATE_ID"), {
      code: "ANTIGRAVITY_RPC_ERROR", engine: "antigravity", ...extra,
    });
    const record = classifyCodexFailure(err);
    assert.equal(record.kind, kind);
    assert.equal(record.recoverable, false);
    assert.equal(sideFailure(err), side);
    if (!extra.statusCode) assert.equal(record.detail, "");
    assert.doesNotMatch(sideNotice(side, "restoring", "diagnostic"), /PRIVATE_ID/);
  }
});

test("H90-06 native errors distinguish engine, unavailable channel, quota, auth and permission", () => {
  for (const [engine, message, kind, side] of [
    ["codex", "The 'test' model is not supported when using Codex with a ChatGPT account.", "model_unavailable", "model"],
    ["codex", "workspace routing discovery failed", "workspace_routing", "workspace"],
    ["codex", "This chat uses one, but your current provider is two.", "model_provider_mismatch", "model"],
    ["claude", "API Error: 400 unknown provider for model claude-test", "model_unavailable", "model"],
    ["claude", "API Error: Request rejected (429) · Usage credits are required for this model.", "quota", "quota"],
    ["claude", "Failed to authenticate: OAuth token expired", "auth", "auth"],
    ["claude", "API Error: 429 Too Many Requests", "rate_limit", "rate"],
    ["antigravity", "PERMISSION_DENIED (code 403)", "provider_denied", "denied"],
    ["antigravity", "RESOURCE_EXHAUSTED (code 429)", "rate_limit", "rate"],
    ["antigravity", "Unknown model ID: gemini-x", "model_unavailable", "model"],
    ["antigravity", "error fetching available models: EOF", "network", "network"],
  ]) {
    const err = Object.assign(new Error(message), { engine });
    const classified = classifyCodexFailure(err);
    assert.equal(classified.kind, kind, message);
    assert.equal(sideFailure(err), side, message);
    if (engine !== "codex") assert.doesNotMatch([classified.message,classified.label,classified.suggestion].join(" "), /Codex/);
  }
  assert.match(inputReceipt("accepted", new Error("API Error: Request rejected (429)")), /HTTP 429/);
  assert.equal(classifyCodexFailure(Object.assign(new Error("upstream failed"), { statusCode: 403 })).kind, "provider_denied");
});
test("H90-04 a restricted Codex host rejects grants but can refresh the configured account", async () => {
  const output = [];
  const client = new AppServerClient({ tool: { command: "fixture" }, sandbox: "workspace-write",
    refreshAccountTokens: async () => ({ accessToken: "test" }) });
  client.write = msg => output.push(msg);
  for (const method of ["item/fileChange/requestApproval", "item/commandExecution/requestApproval",
    "item/permissions/requestApproval", "applyPatchApproval", "execCommandApproval"]) {
    client.respondToServerRequest({ method, id: method, params: {} });
    assert.ok(output.at(-1)?.error);
  }
  client.denyServerRequests = true;
  client.respondToServerRequest({ method: "account/chatgptAuthTokens/refresh", id: "refresh", params: {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(output.at(-1)?.result?.accessToken, "test");
});
function fixture(catalogs, failure = "Unknown model ID: " + model) {
  const client = new AntigravityAcpClient();
  const calls = [];
  client.initialized = true;
  client.runtime = { agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {} } } };
  client.request = async (method, args) => {
    calls.push([method, args]);
    if (/^session\/(fork|new|resume|load)$/.test(method)) {
      return { sessionId: "child", ...catalogs.shift() };
    }
    if (method === "session/set_model" && failure) {
      throw Object.assign(new Error(failure), { code: "ANTIGRAVITY_RPC_ERROR" });
    }
    if (method === "session/prompt") return { stopReason: "end_turn" };
    return {};
  };
  return { client, calls, methods: () => calls.map(([m]) => m) };
}

for (const source of [{}, { sessionId: "child" }, { forkFrom: "parent" }]) {
  test("H90-01 ACP refreshes an unavailable catalog once on the same id before prompt " + JSON.stringify(source), async () => {
    const { client, calls, methods } = fixture([unavailable, available]);
    const opened = await client.openSession({ ...selection, ...source });
    assert.equal(opened.sessionId, "child");
    assert.equal(methods().includes("session/prompt"), false);
    await client.prompt([{ type: "text", text: "once" }]);
    assert.equal(methods().filter(m => m === "session/prompt").length, 1);
    assert.equal(methods().filter(m => m === "session/fork").length, source.forkFrom ? 1 : 0);
    assert.ok(calls.slice(1).every(([, args]) => args.sessionId === "child"));
    assert.deepEqual(calls.at(-2), ["session/set_config_option", { sessionId: "child", configId: "thought_level", value: "xhigh" }]);
  });
}
test("H90-01 failed catalog refresh stays pre-submit and distinct from a stale id", async () => {
  for (const [catalogs, expected, count] of [
    [[unavailable, unavailable], "model_catalog", 1],
    [[available], "model_unavailable", 0],
  ]) {
    const { client, methods } = fixture(catalogs);
    await assert.rejects(client.openSession({ model: "gone" }), err => {
      assert.equal(classifyCodexFailure(err).kind, expected);
      assert.equal(sideFailure(err), expected === "model_catalog" ? "catalog" : "model");
      assert.match(inputReceipt("local", err), /未发送/);
      return true;
    });
    assert.equal(methods().filter(m => m === "session/resume").length, count);
    assert.ok(!methods().includes("session/prompt"));
  }
});
test("H90-01 flat ids use exactly the advertised effort, split settings keep their native identifiers", async () => {
  const { client, calls } = fixture([{ models: available.models }], "");
  await client.openSession(selection);
  assert.deepEqual(calls.slice(1), [["session/set_model", { sessionId: "child", modelId: model + "-xhigh" }]]);
  const alt = fixture([{ ...available, configOptions: [
    { id: "provider-model", category: "model", currentValue: "other", options: [{ id: model }] },
    { id: "reasoning_effort", currentValue: "high", options: ["high", "xhigh"] },
  ] }]);
  await alt.client.openSession(selection);
  assert.deepEqual(alt.calls.slice(1).map(([, p]) => [p.configId, p.value]), [["provider-model", model], ["reasoning_effort", "xhigh"]]);
});
test("H90-01 no automatic session replay on real permission or quota failures", async () => {
  for (const failure of ["UNAUTHENTICATED (code 401)", "HTTP 403 forbidden", "HTTP 429 quota exceeded"]) {
    const { client, methods } = fixture([{}], failure);
    await assert.rejects(client.openSession(selection), err => err.message === failure);
    assert.deepEqual(methods(), ["session/new", "session/set_model"]);
  }
});

test("H90-01 model refresh cannot change the native target or retry after cancellation", async () => {
  for (const scenario of ["redirect", "stopped", "no-resume"]) {
    const { client, methods } = fixture([unavailable, { ...available, sessionId: "unexpected-id" }]);
    if (scenario === "no-resume") client.runtime.agentCapabilities = {};
    if (scenario === "stopped") client.onEvent = () => { client.stopped = true; };
    await assert.rejects(client.openSession(selection));
    assert.equal(client.sessionId, "child");
    assert.equal(methods().includes("session/resume"), scenario === "redirect");
    assert.ok(!methods().includes("session/prompt"));
  }
});

test("H90-02 ACP rejects cross-session, replay and late permission events before invoking any approval handler", async () => {
  for (const permissionMode of ["default", "always-proceed"]) {
    const client = new AntigravityAcpClient({ permissionMode, onPermission: () => assert.fail("unexpected approval") });
    client.sessionId = "new";
    const replies = [];
    client.write = msg => replies.push(msg.result.outcome.outcome);
    const ask = sessionId => client.handleRequest({ id: 3, method: "session/request_permission",
      params: { sessionId, options: [{ kind: "allow_once", optionId: "yes" }] } });
    await ask("previous");
    client.replaying = true;
    await ask("new");
    client.replaying = false;
    client.stopped = true;
    await ask("new");
    assert.deepEqual(replies, ["cancelled", "cancelled", "cancelled"]);
  }
});
test("H90-03 terminal tool panels distinguish failed, unconfirmed and successful results", () => {
  for (const [status, title] of [["failed", /失败 1/], ["inProgress", /未确认 1/], ["completed", /1 个步骤已完成/]]) {
    const steps = createSideSteps({});
    steps.record({ id: "t", type: "dynamicToolCall", tool: "run_command", status }, status !== "inProgress");
    const text = JSON.stringify(steps.decorate({ body: { elements: [] } }, true));
    assert.match(text, title);
    if (status !== "completed") assert.doesNotMatch(text, /个步骤已完成/);
  }
  assert.doesNotMatch(sideNotice("denied", "工具未完成，等待模型继续", "123"), /等待模型继续/);
});
test("H90-04 Codex turn never overrides the thread's configured sandbox with full access", () => {
  for (const sandbox of ["workspace-write", "read-only", "danger-full-access"]) {
    const protocol = createAppServerProtocol({ config: { codexSandbox: sandbox }, applySessionTurnOverrides: p => p,
      applySessionThreadOverrides: p => p });
    assert.equal(protocol.startParams({}).sandbox, sandbox);
    assert.equal(protocol.resumeParams({ codexThreadId: "t" }).sandbox, sandbox);
    assert.equal(protocol.turnParams("t", {}, "test", {}).sandboxPolicy, undefined);
    assert.equal(protocol.steerParams("t", "r", {}, "steer").sandboxPolicy, undefined);
  }
});
test("H90-04 server approval ids cannot satisfy an outbound request or expand the effective thread sandbox", async () => {
  const client = new AppServerClient({ tool: { command: "fixture" }, sandbox: "danger-full-access" });
  const messages = [];
  client.write = msg => messages.push(msg);
  const start = client.request("thread/start", { sandbox: "workspace-write" }, 1000);
  const id = messages[0].id;
  client.handleMessage({ id, method: "item/tool/requestUserInput", params: {} });
  assert.ok(client.pending.has(id));
  client.handleMessage({ id, result: { thread: { id: "limited" }, sandbox: { type: "readOnly" } } });
  assert.equal((await start).thread.id, "limited");
  client.handleMessage({ id: 1, method: "item/permissions/requestApproval", params: { threadId: "limited" } });
  assert.ok(messages.at(-1).error);
  const resume = client.request("thread/resume", { threadId: "limited", sandbox: "read-only" }, 1000);
  client.handleMessage({ id: messages.at(-1).id, result: { thread: { id: "limited" }, sandbox: { type: "dangerFullAccess" } } });
  await assert.rejects(resume, /权限超出/);
  client.handleMessage({ id: 2, method: "item/fileChange/requestApproval", params: { threadId: "limited" } });
  assert.ok(messages.at(-1).error);
});

test("H90-04 workspace-write side thread respects the sandbox, rejects extra grants and never escalates on turn/start", async () => {
  const calls = [];
  const client = { request: async (method, params) => {
    calls.push([method, params]);
    if (method === "turn/start") return { turn: { id: "r" } };
    return { thread: { id: "t", ephemeral: true }, approvalPolicy: "never", model: "m", modelProvider: "p", sandbox: { type: "workspaceWrite" } };
  }, nextNotification: async () => ({ method: "turn/completed", params: { threadId: "t", turn: { id: "r", status: "completed" } } }) };
  await askCodexSide(client, { native: true, kind: "btw", inheritTools: true, sandbox: "workspace-write",
    model: "m", provider: "p", prompt: "q" });
  assert.equal(calls[0][1].sandbox, "workspace-write");
  assert.equal(calls[1][1].sandboxPolicy, undefined);
  assert.equal(client.denyServerRequests, true);
  client.sideThread = { thread: { id: "t", ephemeral: true }, approvalPolicy: "never", model: "m", modelProvider: "p",
    sandbox: { type: "readOnly", networkAccess: false } };
  let notice = "";
  const request = { native: true, kind: "btw", inheritTools: true, sandbox: "workspace-write",
    model: "m", provider: "p", prompt: "q", onRestriction: text => { notice = text; } };
  await askCodexSide(client, request);
  assert.match(notice, /只读沙箱/);
  assert.equal(calls.at(-1)[1].sandboxPolicy, undefined);
  const count = calls.length;
  for (const policy of [{ type: "dangerFullAccess" }, { type: "readOnly", networkAccess: true }]) {
    client.sideThread.sandbox = policy;
    await assert.rejects(askCodexSide(client, request), /环境或来源/);
  }
  assert.equal(calls.length, count);
});

test("H94-04 ACP serializes only same-profile parent copies and never blocks unrelated prompts", async () => {
  const sent = [];
  function instance(home) {
    const c = new AntigravityAcpClient({ geminiDir: home });
    c.write = msg => sent.push([c, msg]);
    return c;
  }
  const a = instance("same"), b = instance("same"), c = instance("elsewhere");
  const rpc = (client, id) => client.request("session/fork", { sessionId: id });
  const finish = ([client, message]) => client.processMessage({ id: message.id, result: { sessionId: "ok" } });
  const one = rpc(a, "parent"), two = rpc(b, "parent"), other = rpc(c, "parent");
  const third = rpc(b, "sibling"), input = a.request("session/prompt", { sessionId: "running" });
  assert.deepEqual(sent.map(([, msg]) => msg.params.sessionId), ["parent", "parent", "sibling", "running"]);
  for (const pair of sent.slice(1)) finish(pair);
  await Promise.all([other, third, input]);
  assert.equal(sent.length, 4, "the second parent copy is still waiting");
  finish(sent[0]);
  await one;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 5);
  assert.equal(sent.at(-1)[0], b);
  finish(sent[4]);
  await two;
});

test("H94-04 ACP a cancelled waiter cannot pass a pending fork and a failed copy is never retried", async () => {
  const sent = [];
  function instance() {
    const c = new AntigravityAcpClient({ geminiDir: "isolated" });
    c.write = msg => sent.push([c, msg]);
    return c;
  }
  const a = instance(), b = instance(), c = instance();
  const fork = client => client.request("session/fork", { sessionId: "busy" });
  const active = fork(a), stopped = fork(b), next = fork(c);
  b.interrupt();
  await assert.rejects(stopped, { code: "USER_STOP" });
  assert.equal(sent.length, 1);
  a.processMessage({ id: sent[0][1].id, error: { code: -32603, message: "failed to fork trajectory" } });
  await assert.rejects(active, e => sideFailure(e) === "fork_failed" && e.rpcCode === -32603);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 2);
  assert.equal(sent[1][0], c);
  c.processMessage({ id: sent[1][1].id, result: { sessionId: "branch" } });
  assert.deepEqual(await next, { sessionId: "branch" });
  const prompt = a.request("session/prompt", { sessionId: "busy" });
  a.processMessage({ id: sent[2][1].id, error: { code: -32603, message: "failed to fork trajectory" } });
  await assert.rejects(prompt, { code: "ANTIGRAVITY_RPC_ERROR" });
});
