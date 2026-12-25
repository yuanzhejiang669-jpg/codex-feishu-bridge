import assert from "node:assert/strict";
import test from "node:test";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";
import { createSideSteps } from "../src/feishu/cards/side-steps.mjs";
import { appServerToolStatus } from "../src/runtime/run-activity.mjs";
import { acpSelection, claudeSelection, selectionReceipt } from "../src/runtime/native-selection.mjs";
import { stopNotice } from "../src/runtime/native-outcome.mjs";
import { promptPreview } from "../src/runtime/native-prompts.mjs";
import { errorText } from "../src/logging/errors.mjs";
import { registerSecret } from "../src/logging/secret-values.mjs";

test("partial and refused replies have accurate labels, with complete output still available", () => {
  for (const reason of ["max_tokens", "max_turn_requests", "refusal"]) {
    const { cards, state } = fixture();
    state.inputStage = reason === "refusal" ? "refused" : "accepted";
    state.meta.stopNotice = stopNotice(reason);
    cards.ensureRunDone(state, "first part of reply");
    const rendered = cards.renderRunCard(state);
    assert.match(rendered.header.title.content, reason === "refusal" ? /拒绝/ : /部分/);
    assert.match(JSON.stringify(rendered), /first part of reply/);
  }
});

test("unknown credentials stay out of diagnostic and consent payloads without mutating native inputs", () => {
  const details = { access_token: "NO_LEAK", meta: { token: "NO_LEAK", clientSecret: "NO_LEAK" },
    header: "Authorization: Basic NO_LEAK", url: "https://user:NO_LEAK@host/path?token=NO_LEAK_123",
    bytes: "-----BEGIN OPENSSH PRIVATE KEY-----\nNO_LEAK\n-----END OPENSSH PRIVATE KEY-----", memo: "keep here" };
  const original = JSON.stringify(details);
  for (const printed of [promptPreview(details), errorText(Object.assign(new Error("failed"), { data: details }))]) {
    assert.match(printed, /keep here/);
    assert.doesNotMatch(printed, /NO_LEAK/);
  }
  assert.equal(JSON.stringify(details), original);
});

test("model receipts label settings separately from CLI observations and omit secrets and group details", () => {
  const settings = { model: "alias", reasoning: "max", serviceTier: "priority" };
  const notice = selectionReceipt(settings, { model: "alias", effort: "max" },
    { model: "v12", reasoningEffort: "medium" }, "线程默认");
  assert.match(notice, /选择.*priority.*传入 alias.*max.*线程默认回报 v12.*medium.*服务端实际参数未确认/);
  const hidden = selectionReceipt({ model: "https://test?token=DO_NOT_SHOW" },
    { model: "sk-abcdefghijklmnoprstuvwxyz" }, { serviceTier: "<b>tag</b>" }, "测试");
  assert.doesNotMatch(hidden, /DO_NOT_SHOW|abcdefghijkl|<b>/);
  const claude = claudeSelection(settings, { model: "alias", effort: "max",
    environment: { CLAUDE_CODE_EFFORT_LEVEL: "sensitive-flag" } }, { model: "resolved" });
  assert.match(claude, /启动参数.*max.*CLI 初始化回报 resolved.*优先级由 CLI 决定/);
  assert.doesNotMatch(claude, /sensitive-flag/);
  const acp = acpSelection(settings, { selection: { acknowledged: { effort: "max" } }, configOptions: [{ currentValue: "stale" }] });
  assert.match(acp, /设置已受理.*max.*未确认/);
  assert.doesNotMatch(acp, /stale|回报/);
  const { cards, state } = fixture(false, true);
  state.event = { chat_type: "p2p", chat_id: "owner" };
  state.meta.selection = notice;
  cards.ensureRunDone(state, "Only this answer");
  assert.match(JSON.stringify(cards.renderRunCard(state)), /线程默认回报/);
  state.event.chat_type = "group";
  assert.doesNotMatch(JSON.stringify(cards.renderRunCard(state)), /线程默认回报/);
  assert.equal(state.userContent, "test");
});

function fixture(debugCards = false, owner = false) {
  const cards = createRunCardRenderer({
    CONFIG: { debugCards, showFinalSteps: true }, effectiveSessionSettings: () => ({}), isOwnerDm: () => owner,
    formatDuration: String, formatTime: String, formatNumber: String,
    resultTextFromState: s => s.blocks.filter(b => b.kind === "text").map(b => b.content).join(""),
    clearSessionFailure() {},
  });
  const state = cards.createRunState({ id: "a" }, {}, "test");
  const send = (method, item, params = {}) => cards.reduceAppServerEvent(state, { method, params: { item, turnId: "turn", ...params } });
  return { cards, state, send };
}

test("terminal evidence wins over a misleading success flag, a bare start never signals success", () => {
  for (const item of [{ error: { message: "error" } }, { result: { isError: true } }, { success: false },
    { failure: { type: "usageLimitExceeded" } }, { exit_code: 1 }, { exitCode: -1 }]) {
    assert.equal(appServerToolStatus({ ...item, status: "completed" }, { completed: true }), "error");
  }
  for (const status of ["in_progress", "running", "Pending", "newNativeStage"]) {
    assert.equal(appServerToolStatus({ status }), "running");
    assert.equal(appServerToolStatus({ status }, { completed: true }), "unconfirmed");
  }
  assert.equal(appServerToolStatus({ type: "subAgentActivity", kind: "interrupted" }), "cancelled");
  assert.equal(appServerToolStatus({ type: "subAgentActivity", kind: "started" }), "running");
});

test("mixed parallel events and late deltas don't reopen a tool or finish a turn", () => {
  const { state, send } = fixture();
  const a = { id: "a", type: "commandExecution", command: "echo test", status: "inProgress" };
  const b = { id: "b", type: "mcpToolCall", server: "office", tool: "preview" };
  for (const item of [a, a, b]) send("item/started", item);
  send("item/completed", { id: "b", type: b.type, result: { isError: true } });
  assert.equal(send("item/started", b), false);
  assert.equal(send("item/commandExecution/outputDelta", null, { itemId: "b", delta: "late" }), false);
  assert.equal(state.blocks[1].tool.name, "office.preview");
  assert.deepEqual(state.blocks.map(b => b.tool.status), ["running", "error"]);
  send("item/completed", { ...a, status: "cancelled" });
  assert.equal(state.blocks[0].tool.status, "cancelled");
  assert.equal(state.terminal, "running");
  assert.equal(send("item/completed", { type: "functionCallOutput", id: "o", output: "secret" }), false);
  assert.equal(state.blocks.length, 2);
});

test("side projection keeps concurrent failures and unknown or cancelled outcomes separate", () => {
  const steps = createSideSteps({ showFinalSteps: true });
  const item = { type: "commandExecution", command: "echo never-echo-this" };
  for (const id of ["1", "2", "3", "4"]) steps.record({ ...item, id }, false);
  for (const [j, status] of ["completed", "failed", "cancelled", "future"].entries()) {
    assert(steps.hasRunning());
    steps.record({ ...item, status, id: String(j + 1) }, true);
  }
  assert.equal(steps.hasRunning(), false);
  const rendered = JSON.stringify(steps.decorate({ body: { elements: [] } }, true));
  assert.match(rendered, /完成 1 个，失败 1 个，未确认 1 个，取消 1 个/);
  assert.doesNotMatch(rendered, /never-echo-this|步骤已完成/);
});

test("debug and normal cards both protect registered or recognizable credentials and reasoning", () => {
  registerSecret("fake-local-value-85881");
  for (const debug of [true, false]) {
    const { cards, state } = fixture(debug);
    const send = (type, item) => cards.reduceCodexJsonEvent(state, { type, item });
    const a = { type: "tool", id: "1", name: "Read", input: { file_path: "fake-local-value-85881" } };
    send("item.started", a);
    send("item.started", a);
    send("item.completed", { ...a, status: "failed", output: "token: UNSAFE_DATA" });
    send("item.completed", { type: "reasoning", text: "HIDDEN_REASON" });
    assert.equal(state.blocks.length, 1);
    assert.equal(state.blocks[0].tool.input.file_path, "fake-local-value-85881");
    const rendered = JSON.stringify(cards.renderToolGroup([state.blocks[0].tool], false));
    assert.match(rendered, /失败/);
    assert.doesNotMatch(rendered, /UNSAFE_DATA|fake-local-value|HIDDEN_REASON/);
  }
});

test("Codex preserves partial answers and the reported model route, hiding native blocked content", () => {
  const { cards, state, send } = fixture();
  const message = (id, phase, text, moderation) => send("item/completed", { id, type: "agentMessage", phase, text, moderation });
  message("n", "commentary", "progress");
  message("1", "partial_answer", "A");
  send("item/agentMessage/delta", null, { itemId: "2", delta: "B" });
  message("2", "final_answer", "B");
  message("2", "final_answer", "B");
  send("item/agentMessage/delta", null, { itemId: "2", delta: "B" });
  assert.equal(state.blocks[0].content, "A\n\nB");
  send("model/rerouted", null, { fromModel: "from", toModel: "to" });
  assert.match(state.meta.modelReroute, /from.*to/);
  message("3", "final_answer", "hidden-body", { moderated: true, display: { mode: "block" } });
  assert.doesNotMatch(JSON.stringify(state.blocks), /hidden-body/);
  assert.equal(cards.reduceAppServerEvent(state, { method: "item/completed",
    params: { turnId: "new", item: { id: "4", type: "agentMessage", phase: "final_answer", text: "next" } } }), true);
  assert.equal(state.blocks[0].content, "next");
});

test("H94-03 quiet normal receipts preserve real differences, incomplete echoes and diagnostic opt-in", () => {
  const model = "gpt-6.3-astra", reasoning = "persistent", serviceTier = "standard";
  const settings = { model, reasoning, serviceTier };
  const sent = { model, effort: reasoning, serviceTier };
  const echo = { model, reasoningEffort: reasoning };
  const snapshot = JSON.stringify([settings, sent, echo]);
  const receipt = (a, b, debug = false) => selectionReceipt(settings, a, b, "线程默认", "回合受理，传入", "", debug);
  assert.equal(receipt(sent, echo), "");
  assert.equal(receipt(sent, null), "");
  assert.match(receipt(sent, echo, true), /回合受理，传入.*persistent.*standard.*线程默认回报.*未确认/);
  for (const patch of [{ model: "other" }, { effort: "lower" }, { serviceTier: "other" }]) {
    assert.match(receipt({ ...sent, ...patch }, echo), /选择 .*回合受理/);
    assert.match(receipt(sent, { ...echo, ...patch }), /线程默认回报/);
  }
  assert.match(receipt({ ...sent, serviceTier: "" }, echo), /选择 .*standard/);
  assert.equal(JSON.stringify([settings, sent, echo]), snapshot);
  assert.equal(claudeSelection({ model, reasoning }, { model, effort: reasoning }, { model }), "");
  assert.equal(acpSelection({ model }, { selection: { observed: { model } } }), "");
  assert.equal(acpSelection({ model, reasoning }, { selection: { acknowledged: { effort: reasoning }, observed: { model } } }), "");
  assert.match(acpSelection({ model }, { selection: { observed: { model: "another" } } }), /另|回报 another/);
  const { cards, state } = fixture(false, true);
  state.event = { chat_type: "p2p", chat_id: "owner" };
  state.meta.selection = receipt(sent, echo);
  state.meta.nativePolicy = "权限变化提醒";
  cards.ensureRunDone(state, "正文");
  const view = JSON.stringify(cards.renderRunCard(state));
  assert.doesNotMatch(view, /回合受理，传入|线程默认回报|服务端实际参数未确认/);
  assert.match(view, /权限变化提醒/);
  assert.match(view, /正文/);
});
