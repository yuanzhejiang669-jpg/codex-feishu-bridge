import { recordNativeProgress } from "../src/runtime/native-progress.mjs";
import test from "node:test";
import { runPlanTurn } from "../src/runtime/native-plan.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { isAttachmentOnlyEvent } from "../src/attachments/intake.mjs";
import { extractCardContent, parseEventCommand } from "../src/feishu/card-content.mjs";
import { ClaudeCliClient } from "../src/claude/cli-client.mjs";
import { formatRecentHistory } from "../src/codex/prompt.mjs";
import { parseTaskSubmit, taskForm, confirmGoalCard } from "../src/feishu/cards/task-controls.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { parseCronAdd } from "../src/runtime/cron-jobs.mjs";
import { prependProviderHandoff } from "../src/providers/context-handoff.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { recentText, sideHistoryText, sidePrompt } from "../src/commands/task-context.mjs";
import { classifyCodexFailure, inputReceipt } from "../src/logging/errors.mjs";
import { mayClipAntigravityInput } from "../src/antigravity/prompt-size.mjs";

const sample = " \t@owner   secret: demo\r\n\tcookie: example\n\n  " + "\x60\x60\x60js\n\t  const url = 'https://example.invalid/a?x=1&y=%2F';\n\x60\x60\x60\n"
  + "<file key=\"literal\"/> [Image: img_example]\n🧩 e\u0301 token: 示例 \r\n    ";
const longText = sample + "  中文🧩\tX\n".repeat(7200) + sample;
const event = { chat_id: "oc_demo", chat_type: "p2p", message_id: "om_input", sender_id: "ou_demo", message_type: "text" };
const synthetic = { source: "card", chatType: "p2p", anchor: { messageId: "om_input", chatId: "oc_demo" }, senderOpenId: "ou_demo" };
function equalText(actual, expected) {
  assert.equal(typeof actual, "string");
  assert.equal(actual.length, expected.length);
  assert.ok(actual === expected, "code units must match, including line endings");
}

test("H84-10 only an explicit goal/set rejection reports the native limit, never an ambiguous timeout", () => {
  const error = Object.assign(new Error("goal objective must be at most 4000 characters"),
    { method: "thread/goal/set", code: -32600 });
  const failure = classifyCodexFailure(error);
  assert.equal(failure.kind, "goal_limit");
  assert.match(failure.message, /CLI.*4000.*未生效/);
  assert.match(failure.suggestion, /普通消息/);
  error.code = "APP_SERVER_REQUEST_TIMEOUT";
  assert.notEqual(classifyCodexFailure(error).kind, "goal_limit");
  assert.match(inputReceipt("sending", error), /尚未确认/);
  assert.equal(parseEventCommand(buildSyntheticEvent({ ...synthetic, literal: true, sessionGuard: "bound", text: "/stop" }), parseCommand), null);
});

test("H84-11 receipt status uses protocol evidence without guessing refusals from user or model wording", () => {
  assert.match(inputReceipt("local", new Error("technical sample HTTP 401")), /飞桥.*未发送/);
  assert.match(inputReceipt("sending", { code: -32602 }), /原生 CLI.*收到/);
  assert.match(inputReceipt("sending", { code: "ANTIGRAVITY_RPC_ERROR" }), /原生 CLI/);
  assert.match(inputReceipt("sending", { code: "ETIMEDOUT" }), /尚未确认/);
  assert.match(inputReceipt("accepted", { statusCode: 403 }), /已收到.*上游 API.*拒绝.*403/);
  assert.match(inputReceipt("accepted", new Error("HTTP 503")), /上游 API.*503/);
  assert.match(inputReceipt("accepted", new Error("独立请求未完成", { cause: { message: "HTTP 403" } })), /上游 API.*403/);
  assert.match(inputReceipt("accepted", new Error("I refuse to discuss this")), /已受理/);
  assert.doesNotMatch(inputReceipt("accepted", new Error("I refuse to discuss this")), /模型明确拒绝/);
  assert.match(inputReceipt("refused"), /收到.*模型明确拒绝/);
  assert.match(inputReceipt("delivery", new Error("code 230025")), /飞书.*大小/);
  assert.match(inputReceipt("delivery", new Error("code 230022")), /飞书平台拒绝/);
  assert.match(inputReceipt("delivery", { code: 230025 }), /飞书.*大小/);
  assert.match(inputReceipt("delivery", new Error("timeout")), /飞书未确认/);
});

test("H84-11 Antigravity signals native byte risk and keeps the question before long background without removing either", () => {
  assert.equal(mayClipAntigravityInput("x".repeat(191985)), false);
  assert.equal(mayClipAntigravityInput("x".repeat(191986)), true);
  const text = "中".repeat(65000) + "end-of-file";
  const question = "  这段配置的结尾是什么？\n  ";
  const exchange = { question: "first", answer: text };
  const prompt = sidePrompt("btw", question, { engine: "antigravity" });
  const previous = sideHistoryText([exchange]);
  assert.equal(prompt, question);
  assert.deepEqual(JSON.parse(previous), { previousSideExchanges: [exchange] });
  const input = [{ type: "text", text: prompt }, { type: "text", text: previous }];
  assert.ok(mayClipAntigravityInput(input));
  const joined = input.map(item => item.text).join("");
  assert.ok(joined.includes(text) && joined.startsWith(question + "\n\n"));
  assert.equal(sideHistoryText([]), "");
  const near = [{ type: "text", text: "x".repeat(191982) }, { type: "image", data: "x".repeat(191986) }];
  assert.equal(mayClipAntigravityInput([...near, { type: "text", text: "中" }]), false);
  assert.equal(mayClipAntigravityInput([...near, { type: "text", text: "中!" }]), true);
});

for (const engine of ["codex", "claude", "antigravity"]) {
  test("H84-09 " + engine + " raw text, post, command separators, queue and native inputs remain lossless", () => {
    const mgr = createAttachmentManager({ CONFIG: { engine } });
    const protocol = createAppServerProtocol({ config: {}, userTextFromContent: mgr.userTextFromContent,
      applySessionTurnOverrides: p => p });
    for (const text of [sample, longText, "@owner /delete 3", "@scope/pkg \n  /help", "  /status", "\uFEFF\n x \t"]) {
      const message = { ...event, content: JSON.stringify({ text }) };
      assert.equal(parseEventCommand(message, mgr.parseCommand), null);
      const raw = mgr.userTextFromContent(message.content, "text");
      equalText(raw, text);
      assert.deepEqual(mgr.imageKeysFromContent(message.content, "text"), []);
      assert.deepEqual(mgr.fileEntriesFromContent(message.content, "text"), []);
      assert.deepEqual(mgr.imageKeysFromContent(JSON.stringify({ content: [[{ tag: "text", text }]] }), "post"), []);
      equalText(mgr.userTextFromContent(JSON.stringify({ content: [[{ tag: "text", text }]] }), "post"), text);
      const params = engine === "codex" ? protocol.turnParams("thread1", message, raw, {}).input
        : engine === "claude" ? claudeContent(raw) : antigravityContent(raw);
      equalText(params[0].text, text);
      if (engine === "codex") equalText(protocol.steerParams("thread1", "turn1", message, raw).input[0].text, text);
      equalText(JSON.parse(buildSyntheticEvent({ ...synthetic, text }).content).text, text);
    }
    for (const command of ["/btw", "/side", "/plan", "/steer", ...(engine === "codex" ? ["/goal"] : [])]) {
      for (const delimiter of [" ", "\n", "\r\n"]) {
        const value = command + delimiter + longText;
        equalText(parseCommand(value, { engine }).rest, longText);
        equalText(mgr.parseCommand(JSON.stringify({ text: value })).rest, longText);
      }
    }
    const rich = JSON.stringify({ title: "", content: [[{ tag: "text", text: "  A" }], [], [{ tag: "code_block", text: "\tB \n" }]] });
    equalText(mgr.userTextFromContent(rich, "post"), "  A\n\n\tB \n");
    const post = { ...event, message_type: "post", content: JSON.stringify({
      content: [[{ tag: "img", image_key: "img_file" }, { tag: "text", text: "\n  \t" }]] }) };
    // Whitespace survives extraction, but cannot submit a batch of attachments.
    assert.equal(isAttachmentOnlyEvent(post, mgr), true);
    equalText(mgr.userTextFromContent(post.content, "post"), "\n  \t");
    for (const text of ["[File: file_user_text]", "<file key=\"file_literal\"/>", "  {\"image_key\":\"demo\"}  "]) {
      equalText(mgr.userTextFromContent(text, "text"), text);
    }
  });

  test("H84-09 " + engine + " side questions and primary plan updates keep literal user input", async () => {
    for (const inherited of [false, true]) {
      assert.equal(sidePrompt("btw", longText, { engine }, { engine, inherited }), longText);
    }
    const rt = { createRunState: () => ({}), async runCodex(event, session, state, update, { nativePlan }) {
      assert.equal(JSON.parse(event.content).text, longText);
      assert.equal(nativePlan.prompt, longText);
      assert.equal(nativePlan.inheritedPrompt, undefined);
      return { text: "ok", planCursor: { id: "native" } };
    } };
    for (const cursor of [undefined, { id: "native", revision: 1 }]) {
      const request = { prompt: longText, signal: new AbortController().signal, isCurrent: () => true };
      await runPlanTurn(rt, {}, { engine, messages: [{ content: sample }] }, request, cursor, id => assert.equal(id, "native"));
    }
  });
}

test("H84-09 queued lookup checks recall and edits without flattening unedited text, code or posts", async () => {
  for (const type of ["text", "post"]) {
    const raw = { ...event, message_type: type, content: JSON.stringify(type === "text" ? { text: longText }
      : { content: [[{ tag: "code_block", text: longText }]] }) };
    const msg = { msg_type: type, content: "flattened", sender: { id: event.sender_id, union_id: "on_verified" } };
    const mgr = createAttachmentManager({ runLark: async () => ({ code: 0, stdout: JSON.stringify({ data: { messages: [msg] } }) }) });
    const queued = await mgr.enrichEvent(raw);
    assert.equal(queued.sender_union_id, "on_verified");
    equalText(mgr.userTextFromContent(queued.content, type), longText);
    msg.updated = true;
    assert.equal((await mgr.enrichEvent(raw)).content, "flattened");
    msg.recalled = true;
    assert.equal((await mgr.enrichEvent(raw)).recalled, true);
  }
  equalText(extractCardContent({ elements: [{ tag: "markdown", content: longText }] }).text, longText);
  equalText(recentText({ messages: [{ role: "user", content: longText }] }), "user: " + longText);
  equalText(formatRecentHistory({ history: [{ role: "user", text: longText }] }), "User: " + longText);
});

test("H84-11 Claude retains a structured refusal even if only the stream or assistant supplies it", async () => {
  for (const response of [
    { type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "refusal" } } },
    { type: "assistant", message: { stop_reason: "refusal", content: [] } },
  ]) {
    for (const child of [false, true]) {
      const cli = new ClaudeCliClient({ keepAlive: true });
      cli.turnActive = true;
      await cli.handleEvent({ ...response, parent_tool_use_id: child ? "nested" : null });
      await cli.handleEvent({ type: "result", result: "stop_reason: refusal" });
      assert.equal(cli.result.stop_reason, child ? undefined : "refusal");
    }
  }
});

test("H84-11 Feishu delivery errors never count as successful answers or trigger an engine retry", async () => {
  const source = fs.readFileSync(new URL("../codex-feishu-bridge.mjs", import.meta.url), "utf8");
  const start = source.indexOf("  let deliveringReply = false;");
  const end = source.indexOf("\n}", start);
  assert.ok(start > 0 && end > start);
  for (const mode of ["fallback", "overflow", "reminder"]) {
    const stats = { answered: 0, failed: 0 };
    const notices = [];
    let calls = 0, hooks = 0;
    const context = {
      prepared: {}, session: {}, event: {}, userContent: sample, tasks: null, cardState: {}, CONFIG: {}, ENGINE_LABEL: "test",
      card: mode === "overflow" ? { closed: true } : null, latestCardState: { cardOverflowText: "tail" },
      messageId: event.message_id, chatId: event.chat_id, stats, stoppedJobs: new Set(), finalCardFlushOk: true,
      bridgeRuntime: { interactionFeatures: { onRunAnswered() { hooks++; } } }, codexRunner: {},
      activeRunRecorded: false, queueViews: new Map(), heartbeatTimer: null, cardOpenAbandoned: false,
      runCodex: async () => { calls++; return { text: "answer" }; }, formatAnswer: r => r.text,
      isOwnerDm: () => true, suggestLocalTitle() {}, markRunError(_state, error) { throw error; },
      recordNativeProgress, appendHistory() {}, updateCard() {}, awaitCardOpenBounded() {}, inputReceipt, errorText: e => e.message, log() {},
      async sendMarkdown() { if (mode !== "reminder") throw new Error("Feishu code 230025"); },
      async sendText(chat, text) { notices.push(text); },
      async maybeSendThreadHealthReminder() { throw new Error("reminder failed"); },
    };
    await vm.runInNewContext("(async () => {\n" + source.slice(start, end) + "\n})()", context);
    assert.equal(calls, 1);
    assert.equal(stats.answered, mode === "reminder" ? 1 : 0);
    assert.equal(stats.failed, 1 - stats.answered);
    assert.equal(hooks, stats.answered);
    if (stats.failed) assert.match(notices[0], /引擎已返回.*飞书.*大小/);
  }
});

test("H84-13 Claude slash dispatch receives the literal command last, after handoff, file metadata and image blocks", () => {
  const file = { type: "file", fileName: "sheet.xlsx", path: path.resolve("sheet.xlsx") };
  const image = { type: "image", path: path.resolve("apps/desktop/src/renderer/icon.png") };
  const goal = "/goal " + sample;
  const blocks = claudeContent(goal, [image, file], { nativeCommand: true, context: "previous" });
  assert.deepEqual(blocks.map(b => b.type), ["text", "text", "image", "text"]);
  equalText(blocks.at(-1).text, goal);
  assert.ok(blocks[1].text.includes("sheet.xlsx"));
  assert.equal(blocks[2].source.data, fs.readFileSync(image.path).toString("base64"));
  equalText(claudeContent(sample, [image])[0].text, sample);
});

test("H84-09 card forms support multiline and never truncate accepted input or silently lose oversized confirmations", () => {
  const token = "0123456789abcdef";
  assert.equal(parseTaskSubmit({ ...event, operator_id: event.sender_id, chat_type: "group",
    action_name: "cfb_task_" + token, form_value: { text: sample } }), null);
  for (const kind of ["goal", "btw", "steer", "follow", "plan", "adjust", "answer"]) {
    const card = taskForm(kind, token, "", event);
    assert.ok(JSON.stringify(card).includes("长文本可直接发到底部聊天框（不限字数）"));
    const form = card.body.elements.find(e => e.tag === "form");
    assert.equal(form.elements[0].input_type, "multiline_text");
    for (const text of [sample, longText]) {
      const action = parseTaskSubmit({ ...event, operator_id: event.sender_id, action_name: "cfb_task_" + token,
        form_value: { text } });
      equalText(action.input, text);
    }
  }
  const view = JSON.stringify(confirmGoalCard(event, token, longText));
  assert.match(view, /首尾空白/);
  assert.ok(Buffer.byteLength(view) < 28000);
  assert.match(view, /预览/);
  assert.match(view, /完整|全文/);
});

test("H84-09 prompt cache, retry and all cron forms preserve a single syntax delimiter", t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-raw-input-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const runtime = { CONFIG: { stateDir, engine: "codex", features: {} }, log() {} };
  const ctl = createInteractionFeatures(runtime);
  t.after(() => ctl.dispose());
  ctl.rememberRunPrompt("om_input", "oc_demo", longText);
  equalText(ctl.getRetryInput("om_input", "oc_demo").text, longText);
  for (const schedule of ["每天 09:00", "工作日 09:01", "每周三 10:30", "每 15 分钟", "明天 11:11", "2099-01-02 08:00"]) {
    const command = parseCommand("/cron add " + schedule + " " + longText);
    const row = parseCronAdd(command.rest.slice(4));
    assert.ok(!row.error, row.error);
    equalText(row.prompt, longText);
    equalText(JSON.parse(buildSyntheticEvent({ ...synthetic, source: "cron", text: row.prompt }).content).text, longText);
  }
  for (const extra of [{ source: "cron" }, { retryRunMessageId: "om_original" }]) {
    const item = buildSyntheticEvent({ ...synthetic, ...extra, text: "/delete 1" });
    assert.equal(parseEventCommand(item, parseCommand), null);
  }
  const handoff = prependProviderHandoff(longText, { text: "previous", sourceProvider: "A", targetProvider: "B" });
  assert.ok(handoff.endsWith(longText));
});

test("H84-09 multiple confirmed text attachments keep all original files without copying them into prompts", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-input-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = createSideMaterials({ CONFIG: {} }, Date.now);
  const files = ["first.txt", "settings.toml", ".env.local"].map((fileName, i) => {
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, longText + i);
    return { type: "file", messageId: "m" + i, path: file, fileName };
  });
  const selected = await manager.checked(files);
  const prompt = sidePrompt("btw", "test", { engine: "codex" },
    { notes: [{ name: "a.md", text: longText }] });
  assert.ok(!prompt.includes(longText));
  const protocol = createAppServerProtocol(createAttachmentManager({ CONFIG: {} }));
  const blocks = protocol.inputItems({ attachments: selected }, prompt);
  assert.equal(blocks.length, 2);
  equalText(blocks[0].text, prompt);
  assert.ok(blocks.every(b => !b.text.includes(longText)));
  for (let i = 0; i < files.length; i++) {
    equalText(fs.readFileSync(selected[i].path, "utf8"), longText + i);
    assert.equal(blocks[1].text.split(selected[i].path).length, 2);
  }
});
