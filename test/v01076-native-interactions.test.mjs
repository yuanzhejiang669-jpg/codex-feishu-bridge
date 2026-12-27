import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setImmediate as tick } from "node:timers/promises";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { sidePrompt, taskHelp } from "../src/commands/task-context.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";

const engines = ["codex", "claude", "antigravity"];
const owner = { chat_id: "oc_owner", sender_id: "ou_self", chat_type: "p2p", message_id: "om_owner" };
const local = fileURLToPath(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const getButton = (card, name) => card.body.elements.flatMap(el => el.columns || [])
  .flatMap(col => col.elements).find(btn => btn.text?.content === name)?.behaviors?.[0]?.value;

function fixture(t, engine = "codex") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-plan-"));
  const file = path.join(dir, "资料.txt");
  fs.writeFileSync(file, "fixture text\napi_key=secret_hidden");
  let n = 0, now = Date.now();
  const session = { id: "abcde001", engine, messages: [{ role: "user", content: "原会话" }] };
  const f = { session, dir, file, cards: [], requests: [], sent: [], enqueued: [], recalled: new Set(),
    settings: { provider: "original", model: "same", reasoning: "high" },
    advance: minutes => { now += minutes * 60000; } };
  f.event = (message_type, body) => ({ ...owner, event_id: "ev_" + ++n, message_id: "om_" + n,
    message_type, content: JSON.stringify(body), enqueueSeq: n });
  const askSide = async (s, options) => { f.requests.push(options); return "独立结果 " + f.requests.length; };
  const send = async (_, text) => f.sent.push(text);
  const rt = f.runtime = {
    CONFIG: { engine, features: { cardButtons: true } }, recordChatScope: () => ({}),
    log: (level, tag, data) => { if (tag === "side result delivered") f.metric = data; },
    isOwnerDm: (chat, e) => chat === owner.chat_id && e.sender_id === owner.sender_id && e.chat_type === "p2p",
    getSession: () => session, effectiveSessionSettings: () => f.settings, activeCodexJobs: new Map(),
    isMessageRecalled: id => f.recalled.has(id), pendingAttachmentStore: createPendingAttachmentStore(),
    attachmentIntake: { isAttachmentOnlyEvent: e => ["file", "image"].includes(e.message_type) },
    userTextFromContent: content => JSON.parse(content).text || "", sendMarkdown: send, sendText: send,
    askSide, claudeBridge: { askSide }, antigravityBridge: { askSide },
    async downloadAllAttachments(e) {
      const image = e.message_type !== "file";
      return [{ type: image ? "image" : "file", messageId: e.message_id, path: image ? local : file,
        fileName: image ? "icon.png" : "资料.txt", fileKey: "not_a_callback", receivedAt: now }];
    },
    async larkJsonWithData(args, data) {
      assert.ok(Buffer.byteLength(data.content) < 28000);
      f.cards.push(JSON.parse(data.content));
      return { code: 0, data: { message_id: "om_result_" + ++n } };
    },
  };
  mockPlanRunner(rt);
  const tasks = f.tasks = createTaskInteractions(rt, {
    now: () => now, sendAnchor: async () => ({ messageId: "om_anchor_" + ++n, chatId: owner.chat_id }),
    enqueueSynthetic: opts => f.enqueued.push(opts),
  });
  t.after(() => { tasks.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  f.latest = () => f.cards.at(-1);
  f.action = (action, arg, extra) => tasks.handleCard({ action, arg, chatType: "p2p", chatId: owner.chat_id,
    operatorOpenId: owner.sender_id, runMessageId: "om_running", eventId: "ev_click_" + ++n, ...extra });
  f.click = async (value, extra = {}) => {
    const event = { action_tag: "button", action_value: value, operator_id: owner.sender_id, chat_id: owner.chat_id,
      message_id: "om_card_" + ++n, event_id: "evt_" + n, ...extra };
    const parsed = parseRunButtonAction(event);
    assert.ok(parsed);
    await tasks.handleCard(parsed);
  };
  f.upload = type => f.event(type, { [type + "_key"]: "sample" });
  f.receive = async e => {
    const consume = tasks.takeChatInput(e, null);
    assert.equal(typeof consume, "function");
    await consume();
  };
  f.text = text => f.receive(f.event("text", { text }));
  f.command = async (text, extra = {}) => {
    const event = { ...f.event("text", { text }), ...extra };
    const command = parseCommand(text, { engine });
    tasks.takeChatInput(event, command);
    await tasks.handleCommand(event, command);
  };
  return f;
}

for (const engine of engines) {
  test(engine + " H76-01 side questions preserve the main run, account and continuation rules", async t => {
    const f = fixture(t, engine);
    f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_running" });
    await f.action("ask_btw");
    const guide = JSON.stringify(f.latest());
    assert.match(guide, /长文本可直接发到底部聊天框（不限字数）/);
    assert.match(guide, /1000/);
    assert.equal(guide.includes("不联网"), engine === "claude");
    await f.receive(f.upload("file"));
    await f.receive(f.event("post", { image_key: "img_inline", text: "解释一下" }));
    assert.equal(f.requests[0].attachments.length, 2);
    assert.ok(f.requests[0].attachments.some(x => x.path === f.file));
    assert.equal(fs.readFileSync(f.file, "utf8"), "fixture text\napi_key=secret_hidden");
    for (const prompt of [f.requests[0].prompt, f.requests[0].inheritedPrompt]) {
      assert.match(prompt, /解释一下/);
      assert.doesNotMatch(prompt, /fixture text|secret_hidden/);
    }
    assert.doesNotMatch(f.requests[0].inheritedPrompt, /原会话/);
    assert.equal(f.requests[0].ownerEvent.sender_id, owner.sender_id);
    assert.equal(f.requests[0].inheritedPrompt, "解释一下");
    assert.doesNotMatch(f.requests[0].prompt, /可用的联网搜索|默认只读|委派|不要调用工具|禁止写文件/);
    const follow = getButton(f.latest(), "继续插问");
    assert.ok(follow);
    if (follow) {
      assert.doesNotMatch(JSON.stringify(follow), /fixture text|secret_hidden|解释一下|not_a_callback/);
      await f.click(follow);
      await f.text("第二点呢");
      assert.equal(f.requests[1].prompt, "第二点呢");
      const context = JSON.parse(f.requests[1].sideContext);
      assert.equal(context.previousSideExchanges.length, 1);
      assert.equal(context.previousSideExchanges[0].question, "解释一下");
      assert.match(context.previousSideExchanges[0].answer, /独立结果 1/);
      assert.doesNotMatch(f.requests[1].sideContext, /fixture text|secret_hidden/);
      assert.deepEqual(f.requests[1].attachments, f.requests[0].attachments);
      assert.doesNotMatch(f.requests[1].prompt, /fixture text|secret_hidden/);
      await f.command("/side 下一题");
      assert.equal(f.requests.at(-1).attachments.length, 0);
      assert.equal(f.requests.at(-1).prompt, "下一题");
      assert.equal(f.requests.at(-1).sideContext.includes("第二点呢"), engine === "claude");
      await f.command("/btw clear");
      await f.click(follow);
      assert.match(f.sent.at(-1), /过期/);
    }
    assert.equal(f.session.messages.length, 1);
    assert.equal(f.runtime.activeCodexJobs.size, 1);
    assert.deepEqual(f.enqueued, []);
  });

  test(engine + " H76-02 plan, adjust, confirm, and consume the same attachments only once", async t => {
    const f = fixture(t, engine);
    await f.action("ask_plan");
    await f.receive(f.upload("file"));
    await f.text("做汇报");
    const first = getButton(f.latest(), "确认执行");
    assert.ok(first);
    await f.click(getButton(f.latest(), "调整方案"));
    await f.receive(f.upload("image"));
    await f.text("改成三页");
    assert.deepEqual(f.requests.map(r => r.attachments.map(a => a.type)), [["file"], ["image"]]);
    assert.deepEqual(f.requests.at(-1).selectedFiles.map(a => a.type), ["file", "image"]);
    assert.equal(f.requests.at(-1).prompt, "改成三页");
    assert.match(JSON.stringify(f.latest()), /2 份附件/);
    const ok = getButton(f.latest(), "确认执行");
    assert.ok(ok);
    await f.click(first);
    assert.equal(f.enqueued.length, 0);
    await Promise.all([f.click(ok), f.click(ok)]);
    assert.equal(f.enqueued.length, 1);
    const task = buildSyntheticEvent(f.enqueued[0]);
    assert.doesNotMatch(JSON.stringify(task), /资料.txt|not_a_callback/);
    assert.equal(JSON.parse(task.content).text, "确认执行");
    assert.equal(await f.tasks.takePlanFiles({ ...task, chat_id: "oc_other" }), null);
    assert.equal(await f.tasks.takePlanFiles({ ...task, sender_id: "ou_other" }), null);
    assert.equal(await f.tasks.takePlanFiles({ ...task, sessionGuard: "other" }), null);
    assert.deepEqual(await f.tasks.takePlanFiles(task), []);
    assert.equal(await f.tasks.takePlanFiles(task), null);
  });

  test(engine + " H76-03 steer reserves an upload even when a single-line form wins the race", async t => {
    const f = fixture(t, engine);
    f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_running" });
    await f.action("ask_steer");
    const key = getButton(f.latest(), "取消输入").arg;
    const staged = f.receive(f.upload("image"));
    await f.action("task_input", key, { input: "按图修改" });
    await staged;
    assert.equal(f.enqueued.length, 1);
    assert.equal(f.enqueued[0].steerAttachments[0].path, local);
    assert.equal(f.enqueued[0].targetRunMessageId, "om_running");
    assert.equal(f.requests.length, 0);
    assert.equal(f.tasks.takeChatInput(f.event("text", { text: "普通消息" }), null), undefined);
  });
}

function attachmentHarness(t, engine = "codex") {
  const f = fixture(t, engine);
  const delivered = [], byMessage = new Map();
  f.runtime.larkJsonWithData = async (args, data) => {
    const method = args[1];
    const message = method === "POST" ? "om_card_" + (delivered.length + 1) : args[2].split("/").at(-1);
    const view = JSON.parse(data.content);
    const row = { method, message, view };
    delivered.push(row);
    if (f.block) await f.block(row);
    assert.ok(Buffer.byteLength(data.content) < 28000);
    if (f.failed?.(row)) return { code: 400 };
    byMessage.set(message, view);
    f.cards.push(view);
    return { code: 0, data: { message_id: message } };
  };
  f.delivered = delivered;
  f.waitForCard = async predicate => {
    for (let i = 0; i < 200; i++) {
      if (f.cards.some(predicate)) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("timed out waiting for the expected attachment state");
  };
  f.receipt = () => {
    const pair = [...byMessage].reverse().find(([, v]) => JSON.stringify(v).includes('"file_drop"'));
    assert.ok(pair, "active attachment list");
    const [message, view] = pair;
    const drops = view.body.elements.flatMap(el => el.columns || []).flatMap(c => c.elements)
      .map(el => el.behaviors?.[0]?.value).filter(v => v?.action === "file_drop");
    return { message, view, drops, drop: (i, extra) => f.click(drops[i], { message_id: message, ...extra }) };
  };
  f.submit = async (card, text) => {
    const button = card.body.elements.find(e => e.tag === "form").elements.find(e => e.tag === "button");
    await f.click(undefined, { action_name: button.name, form_value: { text } });
  };
  return f;
}

for (const engine of engines) {
  test(engine + " H84-12 goal owns uploads before/after opening, rechecks selection and delivers once", async t => {
    const f = attachmentHarness(t, engine);
    const before = f.upload("image");
    assert.equal(f.tasks.takeChatInput(before, null), undefined);
    f.runtime.pendingAttachmentStore.add(owner.chat_id, await f.runtime.downloadAllAttachments(before));
    await f.action("ask_goal");
    const form = f.latest();
    const files = ["report.pdf", "results.docx", "sheet.xlsx", "slides.pptx", "demo.mjs", "sound.mp3", "clip.mp4", "data.zip"];
    const paths = files.map(name => path.join(f.dir, name));
    for (const file of paths) fs.writeFileSync(file, "test resource");
    f.runtime.downloadAllAttachments = async e => files.map((fileName, i) => ({
      fileName, path: paths[i], messageId: e.message_id, receivedAt: Date.now(),
      type: fileName.endsWith(".mp3") ? "audio" : fileName.endsWith(".mp4") ? "video" : "file",
    }));
    await f.receive(f.upload("file"));
    await tick();
    assert.equal(f.runtime.pendingAttachmentStore.cleanup(owner.chat_id).length, 0);
    const list = f.receipt();
    assert.match(list.view.header.title.content, /持续执行.*9 份/);
    assert.doesNotMatch(JSON.stringify(list.view), /普通聊天/);
    await f.click(getButton(list.view, "下一页"), { message_id: list.message });
    await tick();
    assert.match(JSON.stringify(f.receipt().view), /slides.pptx/);
    await f.receipt().drop(0);
    await tick();
    const goal = "  @owner 目标\r\n    token: 示例\n   ";
    await f.submit(form, goal);
    assert.equal(f.enqueued.length, 0);
    const preview = f.cards.findLast(v => getButton(v, "开始执行"));
    assert.match(JSON.stringify(preview), /8 份附件/);
    assert.doesNotMatch(JSON.stringify(preview), /slides\.pptx|not_a_callback/);
    const ok = getButton(preview, "开始执行");
    await Promise.all([f.click(ok), f.click(ok)]);
    assert.equal(f.enqueued.length, 1);
    const queued = buildSyntheticEvent(f.enqueued[0]);
    assert.equal(JSON.parse(queued.content).text, "/goal " + goal);
    assert.doesNotMatch(JSON.stringify(queued), /report\.pdf|icon\.png/);
    assert.equal(await f.tasks.takePlanFiles({ ...queued, sender_id: "ou_other" }), null);
    const selected = await f.tasks.takePlanFiles(queued);
    assert.deepEqual(selected.map(x => x.path), [local, ...paths.filter((_, i) => i !== 3)]);
    assert.equal(await f.tasks.takePlanFiles(queued), null);
    assert.ok(paths.every(file => fs.existsSync(file)));
  });

  test(engine + " H84-12 no file falls through to ordinary intake during goal confirmation", async t => {
    const f = fixture(t, engine);
    await f.action("ask_goal");
    await f.text("检查选择");
    const preview = f.cards.findLast(v => getButton(v, "开始执行"));
    for (const type of ["image", "file", "media", "audio", "video"]) {
      await f.receive(f.upload(type));
      assert.match(f.sent.at(-1), /没有加入目标.*普通暂存/);
    }
    await f.receive(f.event("post", { image_key: "img_mixed", text: "later" }));
    assert.equal(f.enqueued.length, 0);
    await f.click(getButton(preview, "开始执行"));
    assert.equal(f.enqueued.length, 1);
    assert.ok(!f.enqueued[0].planInputId);
    assert.equal(f.runtime.pendingAttachmentStore.cleanup(owner.chat_id).length, 0);
  });

  test(engine + " H84-12 a slow goal post owns the slot until confirmation, including cancellation", async t => {
    for (const cancel of [false, true]) {
      const f = fixture(t, engine);
      const started = Promise.withResolvers(), done = Promise.withResolvers();
      const download = f.runtime.downloadAllAttachments;
      f.runtime.downloadAllAttachments = async event => {
        started.resolve();
        await done.promise;
        return download(event);
      };
      await f.action("ask_goal");
      const discard = getButton(f.latest(), "取消输入");
      const submit = f.receive(f.event("post", { image_key: "first", text: "完整的要求" }));
      await started.promise;
      await f.receive(f.upload("image"));
      await f.receive({ ...f.upload("media"), message_type: undefined, msg_type: "media" });
      assert.equal(f.sent.filter(text => text.includes("本条没有追加")).length, 2);
      if (cancel) await f.click(discard);
      done.resolve();
      await submit;
      const preview = f.cards.findLast(c => getButton(c, "开始执行"));
      assert.equal(Boolean(preview), !cancel);
      if (!cancel) assert.match(JSON.stringify(preview), /1 份附件/);
      assert.equal(f.enqueued.length, 0);
    }
  });

  test(engine + " H84-12 goal removes only the checked batch and rejects recalled files at confirmation", async t => {
    const f = attachmentHarness(t, engine);
    await f.action("ask_goal");
    await f.receive(f.upload("file"));
    await tick();
    const old = f.receipt(), clear = getButton(old.view, "移除全部（1 份）");
    await f.receive(f.upload("image"));
    await tick();
    await f.click(clear, { message_id: old.message });
    assert.equal(f.receipt().drops.length, 2);
    await f.click(getButton(f.receipt().view, "移除全部（2 份）"), { message_id: old.message });
    await tick();
    const current = f.upload("file");
    await f.receive(current);
    await tick();
    assert.equal(f.receipt().drops.length, 1);
    await f.text("检查附件");
    const preview = f.cards.findLast(v => getButton(v, "开始执行"));
    f.recalled.add(current.message_id);
    await f.click(getButton(preview, "开始执行"));
    assert.equal(f.enqueued.length, 0);
    assert.match(f.sent.at(-1), /附件.*未/);
    assert.ok(fs.existsSync(f.file));
    assert.equal(f.runtime.pendingAttachmentStore.cleanup(owner.chat_id).length, 0);
  });

  for (const chatAnswer of [true, false]) {
    test(engine + " H84-14 native plan answers carry selected files into revision and execution, chat=" + chatAnswer, async t => {
      const f = attachmentHarness(t, engine);
      const service = engine === "codex" ? f.runtime : f.runtime[engine + "Bridge"];
      const answer = "  six pages\r\n    token: example\n   ";
      service.askSide = async (_, options) => {
        f.requests.push(options);
        if (f.requests.length > 1) return "revised with attachment";
        const response = await options.onQuestion([{ id: "pages", question: "how many?" }]);
        assert.deepEqual(response.pages.answers, [answer]);
        return "prior draft";
      };
      const draft = f.command("/plan prepare");
      await f.waitForCard(v => v.header.title.content.includes("需要你选择"));
      const question = f.latest();
      const key = getButton(question, "取消规划").arg;
      await f.receive(f.upload("file"));
      await f.receive(f.upload("image"));
      await tick();
      await f.receipt().drop(0);
      if (chatAnswer) await f.text(answer);
      else await f.command("/plan answer " + key + " " + answer);
      await draft;
      assert.equal(f.requests.length, 2);
      assert.equal(f.requests[1].prompt, "");
      assert.equal(f.requests[1].cursor.revision, 1);
      assert.deepEqual(f.requests[1].attachments.map(a => a.path), [local]);
      assert.equal(f.enqueued.length, 0);
      const last = f.cards.findLast(v => getButton(v, "确认执行"));
      await f.click(getButton(last, "确认执行"));
      assert.equal(f.enqueued.length, 1);
      assert.equal(f.enqueued[0].text, "确认执行");
      const approved = await f.tasks.takePlanFiles(buildSyntheticEvent(f.enqueued[0]));
      assert.deepEqual(approved, []);
      assert.equal(f.runtime.pendingAttachmentStore.cleanup(owner.chat_id).length, 0);
    });
  }

  test(engine + " H77-01 receipt preserves draft, removes by id and carries exactly the selected files to execution", async t => {
    const f = attachmentHarness(t, engine);
    await f.action("ask_plan");
    const form = f.latest();
    const a = f.upload("file"), b = f.upload("file");
    await f.receive(a);
    await tick();
    const first = f.receipt();
    await f.receive(b);
    await tick();
    const list = f.receipt();
    assert.equal(first.message, list.message);
    assert.match(JSON.stringify(list.view), /已接收 2 份附件/);
    assert.doesNotMatch(JSON.stringify(list.drops), /资料\.txt|not_a_callback|\.png|om_\d+"/);
    assert.equal(f.delivered.filter(x => x.method === "POST").length, 2);
    assert.ok(!f.delivered.some(x => x.method === "PATCH" && x.message === "om_card_1"));
    await first.drop(0);
    await tick();
    assert.equal(f.receipt().drops[0].arg, list.drops[1].arg);
    await first.drop(0);
    assert.match(f.sent.at(-1), /已移除/);
    await f.submit(form, "请依据这份资料规划汇报");
    assert.deepEqual(f.requests[0].attachments.map(x => x.messageId), [b.message_id]);
    assert.ok(fs.existsSync(f.file));
    const plan = f.latest();
    assert.match(JSON.stringify(plan), /含 1 份附件/);
    assert.match(JSON.stringify(plan), /资料\.txt/);
    await list.drop(1);
    await f.click(getButton(plan, "确认执行"));
    assert.equal(f.enqueued.length, 1);
    assert.deepEqual(await f.tasks.takePlanFiles(buildSyntheticEvent(f.enqueued[0])), []);
    assert.deepEqual(f.requests.flatMap(r => r.attachments.map(a => a.messageId)), [b.message_id]);
  });

  test(engine + " H77-01 pre-upload, adjust and remove inherited files without modifying the original", async t => {
    const f = attachmentHarness(t, engine);
    const e = f.upload("file");
    f.tasks.takeChatInput(e, null);
    f.runtime.pendingAttachmentStore.add(owner.chat_id, await f.runtime.downloadAllAttachments(e));
    await f.action("ask_plan");
    await f.waitForCard(v => JSON.stringify(v).includes("file_drop"));
    assert.equal(f.receipt().drops.length, 1);
    await f.text("按附件制定计划");
    await f.click(getButton(f.latest(), "调整方案"));
    await f.waitForCard(v => JSON.stringify(v).includes("沿用") && JSON.stringify(v).includes('"file_drop"'));
    assert.match(JSON.stringify(f.receipt().view), /沿用/);
    await f.receipt().drop(0);
    await f.receive(f.upload("image"));
    await f.text("只按新发的图调整");
    assert.deepEqual(f.requests.map(r => r.attachments.map(x => x.type)), [["file"], ["image"]]);
    assert.doesNotMatch(JSON.stringify(f.latest()), /资料\.txt/);
  });

  test(engine + " H77-02 removal requires the original owner, chat, receipt, active input and channel", async t => {
    const f = attachmentHarness(t, engine);
    await f.action("ask_btw");
    await f.receive(f.upload("file"));
    await tick();
    const list = f.receipt();
    await list.drop(0, { operator_id: "ou_other" });
    await list.drop(0, { message_id: "om_other" });
    await f.action("file_drop", list.drops[0].arg, { chatId: "other", cardMessageId: list.message });
    f.settings.provider = "elsewhere";
    await list.drop(0);
    f.settings.provider = "original";
    await f.text("读附件");
    assert.equal(f.requests[0].attachments.length, 1);
    await f.click(getButton(f.latest(), "继续插问"));
    await f.receive(f.upload("image"));
    await tick();
    await f.receipt().drop(0);
    await f.text("再看图片");
    assert.deepEqual(f.requests.at(-1).attachments.map(x => x.type), ["image"]);
    await f.action("ask_btw");
    await f.receive(f.upload("image"));
    await tick();
    await list.drop(0);
    await f.text("只看这次的图");
    assert.deepEqual(f.requests.at(-1).attachments.map(x => x.type), ["image"]);
  });
}

test("H77-02 paging and removal use opaque, stable ids, with no resource key or active markup", async t => {
  const f = attachmentHarness(t);
  const initial = f.runtime.downloadAllAttachments;
  f.runtime.downloadAllAttachments = async e => {
    const [file] = await initial(e);
    return Array.from({ length: 12 }, (_, index) => ({ ...file, fileName: [
      "../private/article.txt", "C:\\private\\\u202etest.doc", "not_a_callback.png", "password=privatesecret",
      "论".repeat(120) + ".pdf", "x\n<at id=all>hi.txt",
    ][index] || "摘录" + index + ".md" }));
  };
  await f.action("ask_plan");
  await f.receive(f.upload("file"));
  await tick();
  const first = f.receipt();
  const body = JSON.stringify(first.view);
  assert.match(body, /password=privatesecret/);
  // A random callback id can legitimately contain the four hex digits
  // 202e. Reject the control character (raw or escaped) in every field,
  // and check its plain digits in the rendered data independently of ids.
  assert.doesNotMatch(body, /private[\\/]|not_a_callback|\\u202e|\u202e/i);
  assert.doesNotMatch(body.replace(/"arg":"[a-f0-9]{16}(?:\.(?:[a-f0-9]{16}|\d+))?"/g, ""), /202e/i);
  assert.equal(first.drops.length, 4);
  assert.match(body, /第 1 \/ 3 页/);
  await f.click(getButton(first.view, "下一页"), { message_id: first.message });
  await tick();
  const second = f.receipt();
  assert.match(JSON.stringify(second.view), /第 2 \/ 3 页/);
  assert.match(JSON.stringify(second.view), /…\.pdf/);
  const hostile = second.view.body.elements.flatMap(r => r.columns || []).flatMap(c => c.elements)
    .find(e => e.text?.content?.includes("<at"));
  assert.equal(hostile.text.tag, "plain_text");
  await second.drop(0);
  await f.text("整理提纲");
  assert.equal(f.requests[0].attachments.length, 11);
  assert.ok(!f.requests[0].attachments.some(a => a.fileName.endsWith(".pdf")));
  for (const arg of ["", "file.pdf", "a".repeat(16), "a".repeat(16) + ".1", first.drops[0].arg + ".."]) {
    assert.equal(parseRunButtonAction({ action_tag: "button", action_value: { ...first.drops[0], arg },
      chat_id: owner.chat_id, message_id: first.message, operator_id: owner.sender_id }), null);
  }
});

test("H77-02 a removed slow upload cannot come back, and a recalled one is not sent", async t => {
  const f = attachmentHarness(t);
  const initial = f.runtime.downloadAllAttachments;
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  f.runtime.downloadAllAttachments = async e => {
    if (e.message_type === "image") await gate;
    return initial(e);
  };
  await f.action("ask_plan");
  const first = f.receive(f.upload("image"));
  const next = f.upload("file");
  await f.receive(next);
  await tick();
  const list = f.receipt();
  assert.match(JSON.stringify(list.view), /接收中/);
  await list.drop(0);
  finish();
  await first;
  await tick();
  assert.equal(f.receipt().drops.length, 1);
  f.recalled.add(next.message_id);
  f.tasks.attachmentRecalled(owner.chat_id, next.message_id);
  await tick();
  assert.match(JSON.stringify(f.receipt().view), /已撤回/);
  await f.text("分析");
  assert.equal(f.requests.length, 0);
  assert.equal(f.enqueued.length, 0);
  assert.match(f.sent.at(-1), /撤回/);
});

test("H77-03 a failed file can be removed, a broken PATCH gets one fresh card and the stale one cannot remove", async t => {
  const f = attachmentHarness(t);
  const initial = f.runtime.downloadAllAttachments;
  f.runtime.downloadAllAttachments = async e => e.message_type === "image" ? [] : initial(e);
  await f.action("ask_btw");
  await f.receive(f.upload("image"));
  await tick();
  const old = f.receipt();
  assert.match(JSON.stringify(old.view), /接收失败/);
  f.failed = row => row.method === "PATCH" && row.message === old.message;
  await f.receive(f.upload("file"));
  await tick();
  const latest = f.receipt();
  assert.notEqual(latest.message, old.message);
  await old.drop(0);
  assert.match(f.sent.at(-1), /失效/);
  await latest.drop(0);
  await f.text("请解释");
  assert.deepEqual(f.requests.at(-1).attachments.map(x => x.type), ["file"]);
  assert.equal(f.requests.length, 1);
});

test("H77-03 a delayed receipt never holds the model, reopens a form or overwrites a result", async t => {
  const f = attachmentHarness(t);
  await f.action("ask_plan");
  const form = f.latest();
  let finish;
  const delay = new Promise(resolve => { finish = resolve; });
  f.block = ({ view }) => view.header.title.content.includes("已接收") ? delay : undefined;
  await f.receive(f.upload("image"));
  await f.receive(f.upload("file"));
  await f.submit(form, "根据资料制定计划");
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].attachments.length, 2);
  assert.match(JSON.stringify(f.latest()), /计划待确认/);
  finish();
  await tick();
  const firstReceipt = f.delivered.find(({ view }) => view.header.title.content.includes("已接收"));
  const updates = f.delivered.filter(r => r.message === firstReceipt.message);
  assert.deepEqual(updates.map(r => r.method), ["POST", "PATCH"]);
  assert.equal(updates.at(-1).view.header.title.content, "附件清单已关闭");
  assert.doesNotMatch(JSON.stringify(updates.at(-1)), /file_drop/);
  assert.ok(f.delivered.filter(r => r.view.header.title.content.includes("计划待确认")).every(r => r.message !== firstReceipt.message));
});

test("H77-03 plain form does not create a list and attached steer removes only the selected file", async t => {
  const f = attachmentHarness(t);
  await f.action("ask_btw");
  await f.text("解释术语");
  assert.equal(f.delivered.filter(r => r.view.header.title.content.includes("附件")).length, 0);
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_running" });
  await f.action("ask_steer");
  await f.receive(f.upload("file"));
  await f.receive(f.upload("image"));
  await tick();
  await f.receipt().drop(0);
  await f.text("只按图修改");
  assert.deepEqual(f.enqueued[0].steerAttachments.map(x => x.type), ["image"]);
  assert.equal(f.enqueued[0].targetRunMessageId, "om_running");
});

test("H84-12 slash subcommand lookalikes, draft queries and rich form openers keep their attachments", async t => {
  const f = fixture(t);
  for (const text of ["/btw answer my question", "/side confirm this", "/btw clear cache?", "/plan clear cache"]) {
    const file = f.upload("file");
    f.tasks.takeChatInput(file, null);
    f.runtime.pendingAttachmentStore.add(owner.chat_id, await f.runtime.downloadAllAttachments(file));
    await f.command(text);
    assert.deepEqual(f.requests.at(-1).attachments.map(a => a.messageId), [file.message_id]);
    assert.ok(f.requests.at(-1).prompt.includes(text.split(" ").slice(1).join(" ")));
  }
  const before = f.upload("image");
  f.tasks.takeChatInput(before, null);
  f.runtime.pendingAttachmentStore.add(owner.chat_id, await f.runtime.downloadAllAttachments(before));
  await f.command("/plan full");
  await f.command("/plan");
  await f.command("/plan adjust", { message_type: "post", content: JSON.stringify({ text: "/plan adjust", image_key: "extra" }) });
  await f.text("修订");
  assert.equal(f.requests.at(-1).selectedFiles.length, 3);
  assert.equal(f.requests.at(-1).attachments.length, 2);
  assert.equal(f.runtime.pendingAttachmentStore.cleanup(owner.chat_id).length, 0);
});

test("H76-02 slash requests consume only the immediately preceding private uploads", async t => {
  const f = fixture(t);
  const store = f.runtime.pendingAttachmentStore;
  const old = f.upload("image"), next = f.upload("file");
  store.add(owner.chat_id, await f.runtime.downloadAllAttachments(old));
  f.tasks.takeChatInput(next, null);
  const handle = store.beginDownload(owner.chat_id, { messageId: next.message_id, enqueueSeq: next.enqueueSeq });
  const pending = f.command("/plan 请阅读");
  assert.equal(f.requests.length, 0);
  store.add(owner.chat_id, await f.runtime.downloadAllAttachments(next));
  handle.finish();
  await pending;
  assert.equal(f.requests[0].attachments[0].messageId, next.message_id);
  assert.deepEqual(store.take(owner.chat_id).map(x => x.messageId), [old.message_id]);
  await f.command("/btw 另一题");
  assert.deepEqual(f.requests.at(-1).attachments, []);
});

test("H76-02 cancel, file loss, recall and replacement never confirm a partial plan", async t => {
  for (const failure of ["cancel", "recalled", "missing", "replacement", "after-submit"]) {
    const f = fixture(t);
    await f.action("ask_plan");
    const e = f.upload("file");
    await f.receive(e);
    if (failure === "cancel") {
      await f.click(getButton(f.latest(), "取消输入"));
      assert.equal(f.tasks.takeChatInput(f.event("text", { text: "新任务" }), null), undefined);
    } else {
      await f.command("/plan 请分析");
      assert.equal(f.requests[0].attachments.length, 1);
      if (failure === "replacement") fs.writeFileSync(f.file, "changed");
      if (failure === "recalled") f.recalled.add(e.message_id);
      if (failure === "missing") fs.unlinkSync(f.file);
      await f.click(getButton(f.latest(), "确认执行"));
      if (failure === "after-submit") {
        f.recalled.add(e.message_id);
        assert.equal(await f.tasks.takePlanFiles(buildSyntheticEvent(f.enqueued[0])), null);
        continue;
      }
      assert.match(f.sent.at(-1), /撤回|失效/);
    }
    assert.equal(f.enqueued.length, 0);
  }
});

test("H76-02 cancel after uploading before opening a card never sends that file to the next question", async t => {
  const f = fixture(t);
  const upload = f.upload("file");
  const store = f.runtime.pendingAttachmentStore;
  f.tasks.takeChatInput(upload, null);
  store.add(owner.chat_id, await f.runtime.downloadAllAttachments(upload));
  await f.action("ask_plan");
  await f.click(getButton(f.latest(), "取消输入"));
  assert.deepEqual(await store.withAttachmentLock(owner.chat_id, () => store.take(owner.chat_id)), []);
  assert.equal(f.requests.length, 0);
});

test("H76-03 stale questions and cross-owner or cross-channel continuations fail closed", async t => {
  const f = fixture(t);
  await f.command("/btw example");
  const button = getButton(f.latest(), "继续插问");
  await f.click(button, { operator_id: "ou_other" });
  assert.equal(f.cards.length, 2);
  await f.click(button);
  f.settings.provider = "new";
  await f.text("不该发出");
  assert.equal(f.requests.length, 1);
  assert.match(f.sent.at(-1), /过期/);
  f.settings.provider = "original";
  f.advance(31);
  await f.click(button);
  assert.match(f.sent.at(-1), /过期/);
  const before = f.cards.length;
  await f.command("/btw question", { chat_type: "group" });
  assert.equal(f.cards.length, before);
});

test("H76-03 attachment validation rejects non-files, forged upload identifiers and incomplete batches", async t => {
  const f = fixture(t);
  const materials = createSideMaterials(f.runtime, Date.now);
  await assert.rejects(materials.checked([{ messageId: "om_bad", path: f.dir }]), /撤回/);
  await assert.rejects(materials.checked([{ messageId: "om_bad", path: "relative" }]), /撤回/);
  assert.deepEqual(await materials.collect({ ...owner, sideUploadIds: ["om_x"] }), []);
  await f.action("ask_btw");
  f.runtime.downloadAllAttachments = async e => { e.attachmentFailures = [{}]; return []; };
  await f.receive(f.upload("file"));
  await f.text("能读吗");
  assert.equal(f.requests.length, 0);
  assert.match(f.sent.at(-1), /失效|不完整/);
});

test("H76-04 engine-specific guidance distinguishes a question from steering and planning", () => {
  for (const engine of engines) {
    const help = taskHelp(engine);
    for (const token of ["/btw", "/side", "/plan", "/fork", "/branch", "/steer", "/resume", "/diff", "/actions"]) assert.ok(help.includes(token));
    assert.equal(help.includes("不联网"), engine === "claude");
    assert.ok(help.includes("/btw clear"));
    for (const kind of ["review", "explain", "recap"]) {
      assert.equal(sidePrompt(kind, "input", { engine }), {
        review: "代码审查\ninput", explain: "通俗解释\ninput", recap: "回顾进度",
      }[kind]);
    }
  }
});

test("H76-04 result card starts before process exit and the active marker survives until cleanup", async t => {
  const f = fixture(t);
  let close, active = false;
  const cleanup = new Promise(resolve => { close = resolve; });
  f.runtime.recordActiveRunSafely = () => (active = true);
  f.runtime.clearActiveRunSafely = () => { active = false; };
  f.runtime.askSide = async (_, { onResult, onSearch }) => {
    onSearch();
    onResult("validated-final");
    await cleanup;
    return "validated-final";
  };
  const pending = f.command("/btw private text");
  await tick();
  try {
    assert.equal(active, true);
    assert.match(JSON.stringify(f.latest()), /validated-final/);
    assert.match(JSON.stringify(f.latest()), /已调用网页搜索/);
    assert.deepEqual(f.metric, { engine: "codex", kind: "btw", via: "patch",
      sideResultWaitMs: 0, sideResultPutMs: 0, sideResultAckMs: 0 });
  } finally { close(); }
  await pending;
  assert.equal(active, false);
  assert.equal(f.cards.length, 2);
});

test("H76-03 a queue ticket survives the same job receiving its first native id only", async t => {
  for (const change of ["first", "other job", "other account", "other workspace", "other id", "rebind"]) {
    const f = fixture(t, "antigravity");
    const rt = f.runtime, session = f.session;
    rt.CONFIG.workspace = f.dir;
    const job = { sessionId: session.id, messageId: "om_running" };
    rt.activeCodexJobs.set(owner.chat_id, job);
    if (change === "rebind") session.antigravitySessionId = "original";
    const waiting = [{ enqueueSeq: 7 }, { enqueueSeq: 8 }];
    rt.eventDispatcher = {
      waitingForChat: () => waiting,
      removeWaiting: (_, seq) => {
        assert.equal(seq, 7);
        waiting.shift();
        return true;
      },
    };
    // Queue controls take the dispatcher when the controller is constructed.
    const tasks = createTaskInteractions(rt);
    t.after(() => tasks.dispose());
    await tasks.queue.display(owner);
    const drop = getButton(f.latest(), "移除");
    session.antigravitySessionId = "new";
    session.antigravityWorkspace = change === "other workspace" ? path.dirname(f.dir) : f.dir;
    job.threadId = change === "other id" ? "unrelated" : "new";
    if (change === "other job") rt.activeCodexJobs.set(owner.chat_id, { ...job });
    if (change === "other account") f.settings.accountAlias = "different";
    await tasks.handleCard({ action: drop.action, arg: drop.arg, chatId: owner.chat_id, chatType: "p2p",
      operatorOpenId: owner.sender_id, runMessageId: owner.message_id });
    assert.equal(waiting.length, change === "first" ? 1 : 2, change);
  }
});

test("H76-03 a steer form opened before the original job receives its native id can submit once", async t => {
  const f = fixture(t, "codex");
  const job = { sessionId: f.session.id, messageId: "om_running" };
  f.runtime.activeCodexJobs.set(owner.chat_id, job);
  await f.action("ask_steer");
  await f.receive(f.upload("file"));
  f.session.codexThreadId = job.threadId = "native";
  await f.receive(f.event("text", { text: "原任务用本文件" }));
  assert.equal(f.enqueued.length, 1);
  assert.equal(f.enqueued[0].targetRunMessageId, job.messageId);
  assert.equal(f.enqueued[0].steerAttachments.length, 1);
});

function mockCodex({ missing = false, repeat = false, wrongModel = false } = {}) {
  const calls = [];
  const messages = [
    { method: "item/completed", params: { threadId: "original", item: { type: "agentMessage", text: "unrelated" } } },
    { method: "item/completed", params: { threadId: "temporary", item: { type: "webSearch" } } },
    { method: "item/completed", params: { threadId: "temporary", item: { type: "agentMessage", text: "answer" } } },
    { method: "turn/completed", params: { threadId: "temporary", turn: { id: "t", status: "completed" } } },
  ];
  return {
    calls, async nextNotification() {
      assert.ok(messages.length, "must finish before running out of events");
      return messages.shift();
    },
    async request(method, args) {
      calls.push([method, args]);
      if (missing && method === "thread/fork") throw new Error("no rollout found");
      if (method === "turn/start") return { turn: { id: "t" } };
      return { thread: { id: repeat ? "original" : "temporary", ephemeral: true },
        model: wrongModel ? "other" : args.model, modelProvider: args.modelProvider,
        sandbox: { type: args.sandbox === "read-only" ? "readOnly" : "dangerFullAccess" }, approvalPolicy: args.approvalPolicy };
    },
  };
}

const codexRequest = {
  sourceId: "original", model: "picked", provider: "provider", reasoning: "high",
  native: true, inheritTools: true, kind: "btw", prompt: "recent", inheritedPrompt: "question",
};

test("H76-05 Codex inherits the selected channel and tools only for the authorized side request", async () => {
  for (const inheritTools of [true, false]) {
    const client = mockCodex();
    let searches = 0;
    const answer = await askCodexSide(client, { ...codexRequest, inheritTools, attachments: [{ path: local }], onSearch: () => searches++,
      protocol: { inputItems: ({ attachments }, text) => [{ text }, { type: "localImage", path: attachments[0].path }] },
      turnTier: "priority", threadTier: "priority" });
    assert.equal(answer, "answer");
    assert.equal(searches, 1);
    assert.deepEqual(client.calls.map(c => c[0]), ["thread/fork", "turn/start"]);
    const [[, fork], [, turn]] = client.calls;
    assert.ok(fork.ephemeral && fork.excludeTurns);
    assert.equal(fork.modelProvider, "provider");
    assert.equal(fork.model, "picked");
    assert.equal(fork.approvalPolicy, inheritTools ? undefined : "never");
    assert.equal(fork.config.web_search, undefined, "do not force live network search");
    assert.equal(Object.hasOwn(fork.config.features || {}, "multi_agent"), !inheritTools);
    if (!inheritTools) assert.equal(fork.config.features.multi_agent, false);
    else {
      assert.equal(fork.developerInstructions, undefined);
      assert.equal(fork.baseInstructions, undefined);
      assert.equal(fork.config.features, undefined);
    }
    assert.equal(fork.sandbox, inheritTools ? undefined : "read-only");
    assert.equal(turn.collaborationMode, undefined);
    assert.equal(turn.threadId, "temporary");
    assert.equal(turn.effort, "high");
    assert.equal(turn.serviceTier, "priority");
    assert.equal(turn.input.length, 3);
    assert.equal(turn.input[0].text, "【临时插问｜主会话仅供参考】\n");
    assert.equal(turn.input[1].text, "question");
    assert.equal(turn.input[2].path, local);
  }
});

test("H76-05 missing Codex history is explicit, no model fallback, no resume or duplicate prompt", async () => {
  const client = mockCodex({ missing: true });
  let warned = 0;
  await askCodexSide(client, { ...codexRequest, inheritTools: false, webSearch: "disabled", onFallback() { warned++; } });
  assert.equal(warned, 1);
  assert.deepEqual(client.calls.map(c => c[0]), ["thread/fork", "thread/start", "turn/start"]);
  assert.equal(client.calls[1][1].config.web_search, "disabled");
  assert.equal(client.calls[1][1].sandbox, "read-only");
  assert.equal(client.calls[2][1].input[0].text, "recent");
  assert.equal(client.calls[2][1].input.length, 1);
  for (const flags of [{ repeat: true }, { wrongModel: true }]) {
    const invalid = mockCodex(flags);
    await assert.rejects(askCodexSide(invalid, codexRequest));
    assert.equal(invalid.calls.length, 1);
  }
});

test("H76-05 Antigravity forks an independent session and rejects parent replay as a destination", async () => {
  for (const id of ["source", "temporary"]) {
    const client = new AntigravityAcpClient({ cwd: "/workspace" });
    client.initialize = async () => { client.runtime = { agentCapabilities: { sessionCapabilities: { fork: {} } } }; };
    const calls = [];
    client.request = async (method, args) => {
      calls.push(method);
      assert.equal(args.sessionId, "source");
      assert.equal(client.replaying, true);
      return { sessionId: id };
    };
    const result = client.openSession({ forkFrom: "source", mode: "always-proceed" });
    if (id === "source") await assert.rejects(result, /独立/);
    else assert.equal((await result).sessionId, id);
    assert.equal(client.replaying, false);
    assert.deepEqual(calls, ["session/fork"]);
    await assert.rejects(client.openSession({ sessionId: "source", forkFrom: "source" }));
  }
});
