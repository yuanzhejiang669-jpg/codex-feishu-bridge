import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { setGoalWithFiles } from "../src/codex/goal-input.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { codexPrimary } from "./fixtures/plan-runner.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";
import { pdf, workbook } from "./fixtures/native-documents.mjs";
import { documentText } from "./fixtures/legacy-doc-reader/document-text.mjs";
import { sidePrompt } from "../src/commands/task-context.mjs";
import { parseCommand } from "../src/commands/parser.mjs";

const photo = fs.readFileSync(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const actor = { chat_id: "oc_one", sender_id: "ou_owner", chat_type: "p2p" };
const raw = "  @owner\r\n    token: sample\n  ";
const names = ["report.docx", "sheet.xlsx", "slides.pptx", "paper.pdf", "config.txt", "code.py", "voice.wav", "clip.mp4"];
function fixture(t, engine = "codex", paper = pdf()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-84-media-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resources = new Map([
    ["report.docx", zipSync({ "word/document.xml": strToU8("<w:document><w:p><w:t>  DOCX_中文 &amp;</w:t><w:tab/><w:t>token: tech</w:t></w:p></w:document>") })],
    ["slides.pptx", zipSync({ "ppt/slides/slide1.xml": strToU8("<p:sld><a:p><a:t>PPTX_MARKER</a:t></a:p></p:sld>") })],
    ["sheet.xlsx", zipSync({ "xl/sharedStrings.xml": strToU8("<sst><si><t>XLSX_MARKER</t></si></sst>"),
      "xl/worksheets/sheet1.xml": strToU8('<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>3+4</f><v>7</v></c></row></worksheet>') })],
    ["paper.pdf", paper], ["config.txt", raw], ["code.py", "# hello\r\n\tprint('example')\n"], ["photo.png", photo],
  ]);
  const settings = { provider: "test", model: "demo" };
  const session = { id: "s", engine, messages: [] };
  const calls = [], messages = [], selected = [], cards = [];
  const send = async (_, text) => { messages.push(text); };
  const runtime = { CONFIG: { workspace: dir, stateDir: dir, engine, features: { cardButtons: true },
      attachmentRelDir: "uploads", maxFileAttachmentBytes: 5e6, maxMediaAttachmentBytes: 5e6 },
    activeCodexJobs: new Map(), activeGoalRuns: new Map(), getSession: () => session, recordChatScope: () => ({}),
    effectiveSessionSettings: () => settings, isOwnerDm: (chat, e) => chat === actor.chat_id && e?.sender_id === actor.sender_id && e.chat_type === "p2p",
    log() {}, safeFilePart: s => s, sendText: send, sendMarkdown: send,
    syncChatSessionsWithCodex: async () => {}, activeGoalRunForChat: () => null, refreshGoalRunForNativeState: async () => null,
    startGoalRun: async (_, event, s, patch) => { selected.push({ event, patch }); return { goal: patch }; },
    attachmentIntake: { isAttachmentOnlyEvent: e => ["file", "image", "audio", "media", "video"].includes(e.message_type) },
    pendingAttachmentStore: createPendingAttachmentStore(), larkJsonWithData: async (_, data) => {
      cards.push(JSON.parse(data.content)); return { data: { message_id: "om_response" + cards.length } };
    },
    async runLark(args) {
      const key = args[args.indexOf("--file-key") + 1];
      calls.push(key);
      const file = path.join(dir, args[args.indexOf("--output") + 1]);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, resources.get(key.slice(5)) || (key.startsWith("img_") ? photo : "media sample"));
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: file, size_bytes: fs.statSync(file).size } }) };
    } };
  const mgr = createAttachmentManager(runtime);
  Object.assign(runtime, mgr);
  const protocol = createAppServerProtocol({ ...mgr, config: runtime.CONFIG, applySessionTurnOverrides: p => p });
  const tasks = createTaskInteractions(runtime);
  runtime.interactionFeatures = { tasks };
  t.after(() => tasks.dispose());
  const router = createCommandRouter(runtime);
  const rich = (id, text = "") => ({ ...actor, message_id: id, message_type: "post", enqueueSeq: 20,
    content: JSON.stringify({ content: [[...(text ? [{ tag: "text", text }] : []),
      ...names.map(file_name => ({ tag: file_name.endsWith(".wav") ? "audio" : file_name.endsWith(".mp4") ? "video" : "file",
        file_name, file_key: "file_" + file_name })), { tag: "img", image_key: "img_v3_main" }]] }) });
  return { dir, runtime, session, mgr, protocol, tasks, router, calls, selected, messages, rich, cards };
}

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H84-16 rich upload preserves every reference, leaves document contents to the native entry point", async t => {
    const f = fixture(t, engine);
    const files = await f.tasks.checkedFiles(await f.mgr.downloadAllAttachments(f.rich("om_mixed")));
    assert.equal(f.calls.length, 9);
    assert.deepEqual(files.map(file => file.type), ["file", "file", "file", "file", "file", "file", "audio", "video", "image"]);
    const event = { attachments: files };
    const prompt = sidePrompt("btw", "check files", f.session);
    let receipt;
    const opts = { toolFree: engine === "claude", onAttachments: s => { receipt = s; },
      promptCapabilities: { image: true, embeddedContext: true } };
    const blocks = engine === "codex" ? f.protocol.inputItems(event, prompt, opts) :
      engine === "claude" ? claudeContent(prompt, files, opts) : antigravityContent(prompt, files, opts);
    const text = blocks.filter(b => b.type === "text").map(b => b.text).join("\n");
    for (const marker of ["DOCX_中文", "XLSX_MARKER", "B1 =3+4 7", "PPTX_MARKER", "PDF_MARKER", raw, "print('example')"]) {
      assert.equal(text.includes(marker), false, marker);
    }
    assert.match(receipt, engine === "antigravity" ? /原生引用，ACP 传路径/ : /仅路径/);
    assert.doesNotMatch(receipt, /已提取|文字和路径|已读取/);
    if (engine === "claude") assert.match(receipt, /Claude 插问没有文件读取工具/);
    const sentPdf = blocks.find(b => b.source?.media_type === "application/pdf" || b.resource?.mimeType === "application/pdf");
    if (engine === "codex") assert.equal(sentPdf, undefined);
    else assert.deepEqual(Buffer.from(sentPdf?.source?.data ?? sentPdf?.resource?.blob, "base64"), pdf());
    assert.ok(blocks.some(b => b.type === "image" || b.type === "localImage"));
    for (const name of names) assert.ok(JSON.stringify(blocks).includes(name), name);
  });
}

test("H89-01 opposite charts with identical text layers remain distinct as original PDFs", async t => {
  const up = pdf("0 0 1 RG 4 w 30 100 m 245 260 l S");
  const down = pdf("1 0 0 RG 4 w 30 260 m 245 100 l S");
  assert.notDeepEqual(up, down);
  // Negative control only. The old worker and its libraries are never shipped.
  const result = await Promise.all([up, down].map(b => documentText(b, ".pdf")));
  assert.equal(result[0]?.text, "PDF_MARKER");
  assert.equal(result[1]?.text, result[0].text);
  assert.match((await documentText(workbook("SHEET_MARKER"), ".xlsx")).text, /SHEET_MARKER/);
  const files = [];
  for (const [i, buffer] of [up, down].entries()) {
    const f = fixture(t, "claude", buffer);
    const e = f.rich("om_chart_" + i);
    e.content = JSON.stringify({ content: [[{ tag: "file", file_key: "file_paper.pdf", file_name: "paper.pdf" }]] });
    const [file] = await f.mgr.downloadAllAttachments(e);
    assert.deepEqual(fs.readFileSync(file.path), buffer);
    files.push(file);
  }
  for (const adapter of [claudeContent, antigravityContent]) {
    const blocks = adapter("compare", files, { promptCapabilities: { embeddedContext: true } });
    assert.deepEqual(blocks.filter(b => b.type === "resource" || b.type === "document")
      .map(b => Buffer.from(b.source?.data || b.resource.blob, "base64")), [up, down]);
    assert.ok(blocks.every(b => !b.text?.includes("PDF_MARKER")));
  }
});

test("H84-16 BOM, source names and unknown binary input stay untouched at the original path", async t => {
  const f = fixture(t);
  const code = "\t @owner\r\n    secret: example\n  文字🧩\n";
  const entries = [
    ["build.ps1", Buffer.from("\ufeff" + code, "utf16le")], ["tool.cpp", Buffer.from(code)],
    ["Dockerfile", Buffer.from(code)], ["src.unknown", Buffer.from(code)],
    ["binary.txt", Buffer.from([77, 0, 80])], ["bad.txt", Buffer.from([255, 254, 49])],
  ];
  const files = entries.map(([fileName, bytes], index) => {
    const file = path.join(f.dir, fileName);
    fs.writeFileSync(file, bytes);
    return { fileName, path: file, type: "file", messageId: "om_source_" + index };
  });
  const checked = await f.tasks.checkedFiles(files);
  const blocks = f.protocol.inputItems({ attachments: checked }, "check");
  assert.equal(blocks[0].text, "check");
  assert.equal(blocks.length, 2);
  for (const [i, file] of checked.entries()) {
    assert.ok(blocks[1].text.includes(file.path));
    assert.deepEqual(fs.readFileSync(file.path), entries[i][1]);
  }
  assert.ok(blocks.every(block => !block.text?.includes("secret: example")));
});

test("H84-12 flat posts keep literal markup, fences and whitespace while claiming only genuine resource lines in order", async t => {
  const f = fixture(t);
  const text = "/goal " + raw + "\r\nDiscuss img_literal <video>text</video>\r\n" +
    "~~~example\r\n[Image: img_decoy]\r\n<file key=\"file_test\"/>\r\n~~~\r\n  end  \n\t";
  const post = [text, "[File: file_plain]", "[Image: img_one]",
    '<video cover_image_key="img_cover" key="file_video" name="clip.mp4" duration="1s"/>',
    "[Audio: file_audio]", '<file key="file_paper" name="paper.pdf"/>'].join("\r\n");
  for (const content of [post, JSON.stringify({ content: post })]) {
    const e = { ...actor, message_id: "om_flat", message_type: "post", content };
    assert.equal(f.mgr.userTextFromContent(content, "post"), text);
    const command = f.mgr.parseCommand(content, e);
    assert.equal(command.rest, text.slice(6));
    await f.mgr.prepareCommandAttachments(e, command);
    assert.deepEqual(e.attachments.map(a => a.fileKey), ["file_plain", "img_one", "file_video", "file_audio", "file_paper"]);
    assert.deepEqual(e.attachments.map(a => a.type), ["file", "image", "video", "audio", "file"]);
  }
  assert.equal(f.mgr.userTextFromContent("  \t example \n\n", "post"), "  \t example \n\n");
});

test("H84-12 direct /goal consumes prior uploads through status queries and downloads its own rich files only once", async t => {
  const f = fixture(t);
  const earlier = { ...actor, message_id: "om_first", message_type: "file", enqueueSeq: 1,
    content: JSON.stringify({ file_key: "file_a", file_name: "earlier.txt" }) };
  f.tasks.takeChatInput(earlier, null);
  f.runtime.pendingAttachmentStore.add(actor.chat_id, await f.mgr.downloadAllAttachments(earlier));
  for (const text of ["/status", "/model", "/usage", "/list", "/context", "/actions", "/queue files", "/goal status", "/cron list", "/resume"]) {
    const msg = { ...actor, message_id: "om_query", message_type: "text", content: JSON.stringify({ text }) };
    f.tasks.takeChatInput(msg, parseCommand(text));
  }
  const e = f.rich("om_now", "/goal " + raw);
  const command = f.mgr.parseCommand(e.content, e);
  f.tasks.takeChatInput(e, command);
  await f.mgr.prepareCommandAttachments(e, command);
  assert.equal(e.attachments.length, 9);
  await f.router.handleCommand(e, command);
  assert.equal(f.selected.length, 1, f.messages.join("\n"));
  assert.equal(f.selected[0].patch.objective, raw);
  assert.equal(f.selected[0].event.attachments.length, 10);
  assert.equal(f.selected[0].event.attachments[0].fileName, "earlier.txt");
  assert.equal(f.calls.length, 10);
  assert.deepEqual(f.runtime.pendingAttachmentStore.cleanup(actor.chat_id), []);
});

test("H84-12 direct /goal and /steer do not impose the interactive card list limit", async t => {
  const f = fixture(t);
  for (const id of ["om_first", "om_second"]) {
    const e = f.rich(id);
    f.runtime.attachmentIntake.isAttachmentOnlyEvent = item => item === e;
    f.tasks.takeChatInput(e, null);
    f.runtime.pendingAttachmentStore.add(actor.chat_id, await f.mgr.downloadAllAttachments(e));
  }
  const e = { ...actor, message_id: "om_new", message_type: "text", content: JSON.stringify({ text: "/goal demo" }) };
  f.tasks.takeChatInput(e, parseCommand("/goal demo"));
  await f.router.handleCommand(e, parseCommand("/goal demo"));
  const files = f.selected[0].event.attachments;
  assert.equal(files.length, 18);
  await f.tasks.beforeSteer(e, files);
  assert.equal(e.attachments.length, 18);
  assert.ok(e.attachments.every(item => item.sideStamp));
});

test("H84-12 inline files on an unsupported confirmation are named as unsent and never execute", async t => {
  const f = fixture(t);
  for (const name of ["/plan confirm abc", "/goal resume"]) {
    const event = f.rich("om_preview", name);
    await f.router.handleCommand(event, parseCommand(name));
    assert.match(f.messages.at(-1), /附件没有提交.*没有执行/);
  }
  assert.equal(f.calls.length + f.selected.length, 0);
});

for (const fault of ["none", "steer", "paused", "missing", "turn", "activate"]) {
  test("H84-13 goal waits for native file receipt and never reruns an uncertain submission: " + fault, async t => {
    const f = fixture(t);
    const event = f.rich("om_100", raw);
    event.attachments = await f.tasks.checkedFiles(await f.mgr.downloadAllAttachments(event));
    const calls = [];
    let checks = 0;
    const run = { threadId: "t", session: f.session, turnActive: fault === "steer", currentTurnId: "running", client: {
      async request(method, params) {
        calls.push([method, params]);
        if (params.status === "paused" && fault === "paused") throw Object.assign(new Error("invalid"), { code: -32600 });
        if ((params.input && fault === "turn") || (params.status === "active" && fault === "activate")) throw new Error("timeout");
        if (method === "turn/start") return { turn: { id: "opened" } };
        if (method === "turn/steer") return { turnId: "running" };
        return { goal: { objective: raw, status: params.status } };
      },
    } };
    const result = setGoalWithFiles(run, { objective: raw, status: "active" }, event, {
      validate: files => { if (++checks === 2 && fault === "missing") throw new Error("recalled"); return f.tasks.checkedFiles(files); },
      ensureLive() {}, turnParams: f.protocol.turnParams, steerParams: f.protocol.steerParams,
    });
    if (fault === "paused") await assert.rejects(result, { code: -32600 });
    else if (["missing", "turn", "activate"].includes(fault)) await assert.rejects(result, { code: "GOAL_INPUT_INCOMPLETE" });
    else assert.equal((await result).goal.status, "active");
    assert.equal(calls[0][1].objective, raw);
    assert.equal(calls[0][1].status, "paused");
    if (["missing", "paused"].includes(fault)) return assert.equal(calls.length, 1);
    assert.equal(calls.length, fault === "turn" ? 2 : 3);
    const [method, params] = calls[1];
    assert.equal(method, fault === "steer" ? "turn/steer" : "turn/start");
    assert.equal(params.sandboxPolicy, undefined);
    assert.equal(params.input[0].text, raw);
    assert.ok(params.input.some(x => x.type === "localImage"));
    for (const file of event.attachments) assert.ok(params.input[1].text.includes(file.path));
    if (fault !== "turn") assert.equal(calls[2][1].status, "active");
  });
}

test("H84-16 demoted images retain their path, a visible notice and the complete request", async t => {
  const f = fixture(t);
  const event = f.rich("om_unsupported");
  const manager = createSideMaterials(f.runtime, Date.now);
  const image = { type: "image", path: path.join(f.dir, "picture.unsupported"), messageId: event.message_id };
  fs.writeFileSync(image.path, "unsupported");
  const files = await manager.collect({ ...event, message_type: "text", content: "text" }, null, [image]);
  assert.equal(files.length, 1);
  let notice;
  claudeContent(raw, files, { toolFree: true, onAttachments: label => { notice = label; } });
  assert.match(notice, /仅路径.*\nClaude 插问没有文件读取工具/);
  for (const blocks of [claudeContent(raw, files), antigravityContent(raw, files), f.protocol.inputItems({ attachments: files }, raw)]) {
    assert.ok(JSON.stringify(blocks).includes("picture.unsupported"));
    assert.ok(blocks.some(b => b.text?.includes(raw)));
  }
});

test("H84-17 gap between Codex goal turns queues /steer to the exact live goal without a duplicate turn", async t => {
  const f = fixture(t);
  const event = f.rich("om_steer", "/steer " + raw);
  const command = f.mgr.parseCommand(event.content, event);
  await f.mgr.prepareCommandAttachments(event, command);
  const sent = [];
  const client = { request: async (method, params) => {
    sent.push({ method, params });
    return { turn: { id: "turn2" } };
  } };
  const job = { client, threadId: "t", mode: "app-server-goal", turnId: "", messageId: "om_original" };
  f.runtime.activeCodexJobs.set(actor.chat_id, job);
  const run = { ...job, chatId: actor.chat_id, state: { goalSteerCount: 0 }, session: f.session,
    goal: { status: "active" }, pendingSteers: [], clearGeneration: 0 };
  f.runtime.activeGoalRuns.set(actor.chat_id, run);
  Object.assign(f.runtime, { ENGINE_LABEL: "Codex", appServerTurnParams: f.protocol.turnParams,
    stoppedJobs: new Set(), appendHistory() {}, isActiveTurnRaceError: () => false });
  const runner = createCodexRunner(f.runtime);
  f.runtime.queueGoalSteer = runner.queueGoalSteer;
  await f.router.handleSteerCommand(event, command.rest, event.message_id);
  assert.equal(sent.length, 1, f.messages.join("\n"));
  assert.equal(sent[0].method, "turn/start");
  assert.ok(sent[0].params.input[0].text.startsWith(raw));
  assert.ok(sent[0].params.input.some(x => x.type === "localImage"));
  assert.equal(run.state.goalSteerCount, 1);
  assert.equal(run.pendingSteers.length, 0);
});

test("H84-16 a read-only parser command during Codex planning is not mistaken for a file edit", async t => {
  const f = fixture(t), messages = [
    { method: "item/started", params: { threadId: "s", turnId: "t", item: { type: "commandExecution" } } },
    { method: "item/completed", params: { threadId: "s", turnId: "t", item: { type: "plan", text: "read result" } } },
    { method: "turn/completed", params: { threadId: "s", turn: { id: "t", status: "completed" } } },
  ];
  const client = { nextNotification: async () => messages.shift(), request: async (method, params) => {
    if (method === "thread/start") {
      assert.equal(params.sandbox, "read-only");
      assert.notEqual(params.config.features?.shell_tool, false);
      assert.deepEqual(params.config.mcp_servers, {});
      assert.notEqual(params.ephemeral, true);
      return { thread: { id: "s" }, modelProvider: "fixture", model: "m", approvalPolicy: "on-request", sandbox: { type: "readOnly" } };
    }
    assert.equal(params.sandboxPolicy, undefined, "inherit the native thread sandbox");
    assert.equal(params.input[0].text, raw);
    assert.ok(params.input[1].text.includes("paper.pdf"));
    return { turn: { id: "t" } };
  } };
  const paper = path.join(f.dir, "paper.pdf");
  fs.writeFileSync(paper, "%PDF-1.7\nfixture");
  const result = await codexPrimary(t, client, { model: "m", prompt: raw, overrides: { disableMcp: true },
    attachments: [{ type: "file", path: paper }] });
  assert.equal(result, "read result");
  assert.equal(client.denyServerRequests, undefined, "no extra Bridge approval block");
});

test("H84-14 retry rejects a replacement even when its length matches", async t => {
  const f = fixture(t);
  const controller = createInteractionFeatures(f.runtime);
  t.after(() => controller.dispose());
  const file = path.join(f.dir, "file.txt");
  fs.writeFileSync(file, "first");
  controller.rememberRunPrompt("om_1", actor.chat_id, raw, [{ messageId: "om_file", path: file, receivedAt: Date.now(), sizeBytes: 5 }]);
  assert.ok(controller.getRetryInput("om_1", actor.chat_id));
  fs.renameSync(file, file + ".old");
  fs.writeFileSync(file, "other");
  assert.equal(controller.getRetryInput("om_1", actor.chat_id), null);
});
