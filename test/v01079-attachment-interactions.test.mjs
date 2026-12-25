import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setImmediate as tick } from "node:timers/promises";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createAttachmentIntake, isAttachmentOnlyEvent } from "../src/attachments/intake.mjs";
import { createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { parseCommand } from "../src/commands/parser.mjs";

const owner = { chat_type: "p2p", chat_id: "oc_synthetic", sender_id: "ou_owner", sender_union_id: "on_owner" };
const resource = fileURLToPath(new URL("../package.json", import.meta.url));
const years = [2018, 2019, 2020, 2021];
const post = (ids = years, title = "") => ({ title, content: ids.map(y => [
  { tag: "file", file_key: "file_fake_" + y, file_name: y + "年.pdf", text: y + "年.pdf" },
]) });
const controls = ({ card }, action) => card.body.elements.flatMap(x => x.columns || [])
  .flatMap(x => x.elements).map(x => x.behaviors?.[0]?.value).filter(x => x?.action === action);
const manager = createAttachmentManager({ CONFIG: {} });
function throughCardHandler(f) {
  let seq = 0;
  const handle = createCardActionHandler({
    now: () => 101, isOwner: async ({ openId }) => openId === owner.sender_id,
    handleTaskAction: f.tasks.handleCard, canRepeatTaskAction: f.tasks.canRepeatTaskAction,
  });
  const click = (view, action, extra) => handle({
    action_tag: "button", chat_id: owner.chat_id, operator_id: owner.sender_id, operator_union_id: owner.sender_union_id,
    event_id: "evt_click_" + ++seq, message_id: view.id, action_value: controls(view, action)[0], ...extra,
  });
  const submit = (view, event_id) => click(view, "", {
    event_id, action_name: view.card.body.elements.find(e => e.tag === "form").elements.find(e => e.tag === "button").name,
    form_value: { text: "请生成计划" },
  });
  return { click, submit };
}
function pause() {
  let done;
  const wait = new Promise(resolve => { done = resolve; });
  return { wait, done };
}

function fixture(t, engine = "codex", ttl = 1800000, ackDebounceMs = 0) {
  let seq = 0;
  const session = { id: "c22aa003", engine, messages: [] };
  const store = createPendingAttachmentStore({ pendingTtlMs: ttl, sessionForChat: () => session.id });
  const f = { cards: [], sent: [], calls: [], synthetic: [], downloads: [], missing: new Set(), recalled: new Set(), session, store };
  const send = async (_, text) => { f.sent.push(text); };
  const askSide = async (_, options) => {
    f.calls.push(options);
    if (f.hold) await f.hold.wait;
    return "独立回答";
  };
  const runtime = f.runtime = {
    CONFIG: { engine, features: { cardButtons: true }, attachmentPendingTtlMs: ttl },
    activeCodexJobs: new Map(), pendingAttachmentStore: store,
    isOwnerDm: (chat, e) => chat === owner.chat_id && owner.sender_id === e.sender_id && e.chat_type === "p2p",
    isMessageRecalled: id => f.recalled.has(id), getSession: () => session, recordChatScope: () => ({}),
    effectiveSessionSettings: () => ({ model: "test", provider: "fixture" }),
    userTextFromContent: manager.userTextFromContent, fileEntriesFromContent: manager.fileEntriesFromContent,
    imageKeysFromContent: manager.imageKeysFromContent, sendText: send, sendMarkdown: send, log() {},
    askSide, claudeBridge: { askSide }, antigravityBridge: { askSide },
    async larkJsonWithData(args, data) {
      const card = JSON.parse(data.content);
      const id = args[1] === "PATCH" ? args[2].split("/").pop() : "om_card_" + ++seq;
      if (f.failed?.(args[1], card)) return { code: 1, ok: false };
      f.cards.push({ id, card, title: card.header.title.content });
      f.onCard?.(f.cards.at(-1));
      if (f.beforeAck) await f.beforeAck(f.cards.at(-1), args[1]);
      return { code: 0, data: { message_id: id } };
    },
    async downloadAllAttachments(e) {
      f.downloads.push(e);
      if (f.slow) await f.slow.wait;
      e.attachmentFailures = [];
      return manager.fileEntriesFromContent(e.content, e.message_type).flatMap(({ fileKey, fileName }) => {
        if (f.missing.has(fileName)) {
          e.attachmentFailures.push({ kind: "file", fileName, fileKey, reason: "download_failed" });
          return [];
        }
        return [{ type: "file", path: resource, fileName, fileKey, messageId: e.message_id, receivedAt: Date.now() }];
      });
    },
  };
  runtime.attachmentIntake = createAttachmentIntake({ ...runtime, ackDebounceMs,
    watchUploads: e => f.tasks.watchCommand(e, "receiving"),
    enrichEvent: async e => e, formatAttachmentCounts: items => items.length + " 份文件",
    formatAttachmentFailureNotice: failures => failures.length ? "有下载失败" : "",
    onPendingReceipt: e => f.tasks.pendingFiles.present(e),
  });
  mockPlanRunner(runtime);
  const tasks = f.tasks = createTaskInteractions(runtime, {
    sendAnchor: async () => ({ messageId: "om_anchor_" + ++seq, chatId: owner.chat_id }),
    enqueueSynthetic: item => f.synthetic.push(item),
  });
  f.event = (type, body) => ({ ...owner, message_type: type, content: JSON.stringify(body),
    message_id: "om_event_" + ++seq, event_id: "event_" + seq, enqueueSeq: seq });
  f.click = (action, arg, extra) => tasks.handleCard({ action, arg, chatId: owner.chat_id, chatType: "p2p",
    operatorOpenId: owner.sender_id, operatorUnionId: owner.sender_union_id, eventId: "ev_" + ++seq,
    runMessageId: "om_active", cardMessageId: "om_owner", ...extra });
  f.press = async (view, action, index = 0, extra = {}) => {
    const action_value = controls(view, action)[index];
    assert.ok(action_value, action);
    assert.doesNotMatch(JSON.stringify(action_value), /file_fake|\.pdf|package\.json/);
    const parsed = parseRunButtonAction({ action_tag: "button", chat_id: owner.chat_id, operator_id: owner.sender_id,
      message_id: view.id, event_id: "ev_press_" + ++seq, action_value });
    assert.ok(parsed);
    await tasks.handleCard({ ...parsed, ...extra });
    await tick();
  };
  f.send = async (e, cmd = null) => {
    const consume = tasks.takeChatInput(e, cmd);
    if (consume) await consume();
    else if (cmd) await tasks.handleCommand(e, cmd, {});
    else if (runtime.attachmentIntake.isAttachmentOnlyEvent(e)) await runtime.attachmentIntake.ingestAttachmentEvent(e);
    else assert.fail("Unexpected ordinary input");
    await tick();
  };
  f.upload = body => f.send(f.event("post", body || post()));
  f.text = body => f.send(f.event("text", { text: body }), parseCommand(body, { engine }));
  f.list = () => f.cards.findLast(row => controls(row, "file_drop").length);
  f.items = () => store.cleanup(owner.chat_id);
  t.after(() => { f.hold?.done(); f.slow?.done(); tasks.dispose(); runtime.attachmentIntake.dispose(); });
  return f;
}

function holdReceipt(t, f, pattern, method = "POST") {
  const visible = pause(), release = pause();
  t.after(release.done);
  f.beforeAck = async (view, verb) => {
    if (verb !== method || !pattern.test(view.title)) return;
    f.beforeAck = null;
    visible.done(view);
    await release.wait;
  };
  return { visible: visible.wait, release: release.done };
}

test("H82-01 a click preceding the ordinary receipt acknowledgement wins over the following take", async t => {
  const f = fixture(t);
  const ack = holdReceipt(t, f, /普通聊天.*4 份/);
  await f.upload();
  const list = await ack.visible;
  const first = f.press(list, "file_drop", 1);
  const taken = f.store.takePendingAttachments(owner.chat_id);
  await tick();
  assert.equal(f.items().length, 4);
  assert.deepEqual(f.sent, []);
  ack.release();
  await first;
  assert.deepEqual((await taken).map(file => file.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
});

test("H82-01 an early clear still checks the originating message and live revision", async t => {
  const f = fixture(t);
  const ack = holdReceipt(t, f, /普通聊天/);
  await f.upload();
  const list = await ack.visible;
  const wrong = f.press(list, "file_clear", 0, { cardMessageId: "om_foreign" });
  await tick();
  ack.release();
  await wrong;
  assert.equal(f.items().length, 4);
  assert.match(f.sent.at(-1), /未移除/);
});

test("H82-01 a form submitted behind an early removal sees the verified selection", async t => {
  const f = fixture(t);
  await f.click("ask_plan");
  const ack = holdReceipt(t, f, /先做计划.*4 份/);
  await f.upload();
  const list = await ack.visible;
  const removing = f.press(list, "file_drop", 1);
  const sending = f.text("按剩下的三份规划");
  await tick();
  assert.equal(f.calls.length, 0);
  ack.release();
  await Promise.all([removing, sending]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].attachments.map(file => file.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
});

test("H82-01 an unverified removal blocks a concurrent form submission and leaves the actual selection intact", async t => {
  const f = fixture(t);
  await f.click("ask_plan");
  const form = f.cards.at(-1);
  const ack = holdReceipt(t, f, /先做计划.*4 份/);
  await f.upload();
  const list = await ack.visible;
  const removing = f.press(list, "file_drop", 1, { cardMessageId: "om_foreign" });
  const sending = f.text("按剩余的规划");
  await tick();
  ack.release();
  await Promise.all([removing, sending]);
  assert.equal(f.calls.length, 0);
  assert.match(f.sent.join(" "), /未提交/);
  await f.press(list, "file_drop", 1);
  await throughCardHandler(f).submit(form, "evt_corrected");
  assert.deepEqual(f.calls[0].attachments.map(file => file.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
});

test("H82-01 cancellation while an early click awaits verification never submits or reopens a form", async t => {
  const f = fixture(t);
  await f.click("ask_btw");
  const form = f.cards.at(-1);
  const ack = holdReceipt(t, f, /临时插问.*4 份/);
  await f.upload();
  const list = await ack.visible;
  const remove = f.press(list, "file_drop", 0);
  const submit = f.text("看剩下的附件");
  await f.press(form, "input_cancel");
  ack.release();
  await Promise.all([remove, submit]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.tasks.takeChatInput(f.event("text", { text: "普通" }), null), undefined);
});

test("H82-01 reopening from an answer waits for delivery but never issues a second engine request", async t => {
  const f = fixture(t);
  const ack = holdReceipt(t, f, /^临时插问$/, "PATCH");
  const sending = f.text("/btw 第一条");
  const answer = await ack.visible;
  const reopening = f.press(answer, "follow_btw");
  await tick();
  assert.equal(f.cards.filter(v => v.title.includes("等待输入")).length, 0);
  ack.release();
  await Promise.all([sending, reopening]);
  assert.equal(f.cards.filter(v => v.title.includes("继续插问 · 等待输入")).length, 1);
  assert.equal(f.calls.length, 1);
});

test("H82-01 a changed session cannot receive a delayed follow-up from an older answer", async t => {
  const f = fixture(t);
  const ack = holdReceipt(t, f, /^临时插问$/, "PATCH");
  const sending = f.text("/btw 第一条");
  const answer = await ack.visible;
  const reopening = f.press(answer, "follow_btw");
  await tick();
  f.session.id = "b12bb444";
  ack.release();
  await Promise.all([sending, reopening]);
  assert.ok(!f.cards.some(v => v.title.includes("等待输入")));
  assert.equal(f.calls.length, 1);
});

test("H82-01 a delayed receipt times out safely and permits a fresh click only after verification", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  const f = fixture(t);
  const { click } = throughCardHandler(f);
  const ack = holdReceipt(t, f, /普通聊天/);
  await f.upload();
  const list = await ack.visible;
  const early = click(list, "file_drop", { event_id: "evt_slow" });
  await tick();
  t.mock.timers.tick(1801);
  await early;
  assert.equal(f.items().length, 4);
  assert.match(f.sent.at(-1), /未移除/);
  ack.release();
  await tick();
  await click(list, "file_drop", { event_id: "evt_slow" });
  assert.equal(f.items().length, 4);
  await click(list, "file_drop", { event_id: "evt_retry" });
  assert.deepEqual(f.items().map(row => row.fileName), ["2019年.pdf", "2020年.pdf", "2021年.pdf"]);
});

test("H82-01 a receipt that never returns cannot stall another chat or alter a switched session", async t => {
  const f = fixture(t);
  const ack = holdReceipt(t, f, /普通聊天/);
  await f.upload();
  const list = await ack.visible;
  const removing = f.press(list, "file_clear");
  await tick();
  assert.equal(await f.store.withAttachmentLock("other", () => 21), 21);
  const before = f.session.id;
  f.session.id = "aa4411cc";
  ack.release();
  await removing;
  assert.equal(f.items().length, 0);
  f.session.id = before;
  assert.equal(f.items().length, 4);
});

test("H82-01 a follow-up times out without replacing the current answer or consuming later attachments", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  const f = fixture(t);
  const ack = holdReceipt(t, f, /^临时插问$/, "PATCH");
  const running = f.text("/btw 第一条");
  const answer = await ack.visible;
  const reopening = f.press(answer, "follow_btw");
  await tick();
  assert.deepEqual(f.sent, []);
  t.mock.timers.tick(1801);
  await reopening;
  assert.match(f.sent.at(-1), /正在收尾.*未打开/);
  await f.upload();
  ack.release();
  await running;
  assert.equal(f.items().length, 4);
  assert.ok(!f.cards.some(c => c.title.includes("等待输入")));
});

test("H82-01 a newly posted fallback receipt can be used before the replacement POST returns", async t => {
  const f = fixture(t);
  await f.upload();
  const outdated = f.list();
  f.failed = method => method === "PATCH";
  const ack = holdReceipt(t, f, /普通聊天.*3 份/);
  await f.press(outdated, "file_drop", 1);
  const fresh = await ack.visible;
  assert.notEqual(fresh.id, outdated.id);
  const removing = f.press(fresh, "file_drop", 0);
  await tick();
  f.failed = null;
  ack.release();
  await removing;
  await f.press(outdated, "file_drop", 2);
  assert.deepEqual(f.items().map(row => row.fileName), ["2020年.pdf", "2021年.pdf"]);
});

test("H80-01 retry immediately through the actual handler, while the old submission and double submit stay blocked", async t => {
  const f = fixture(t);
  const { click, submit } = throughCardHandler(f);
  await f.click("ask_plan");
  const form = f.cards.at(-1);
  f.missing.add("2019年.pdf");
  await f.upload();
  await submit(form, "evt_first");
  assert.match(f.sent.at(-1), /清单保留/);
  const list = f.list();
  await click(list, "file_drop", { action_value: controls(list, "file_drop")[3] });
  await submit(form, "evt_first");
  assert.equal(f.calls.length, 0);
  await Promise.all([submit(form, "evt_retry"), submit(form, "evt_double")]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].attachments.map(f => f.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
  const plan = f.cards.findLast(row => controls(row, "plan_ok").length);
  await Promise.all([click(plan, "plan_ok"), click(plan, "plan_ok")]);
  assert.equal(f.synthetic.length, 1);
});

test("H80-02 navigation back and forth can repeat with a new event, not with a redelivered one", async t => {
  const f = fixture(t);
  const { click } = throughCardHandler(f);
  await f.upload(post([1, 2, 3, 4, 5]));
  const first = f.list();
  const page = () => controls(f.list(), "file_drop").length;
  await click(first, "file_page", { event_id: "evt_next" });
  assert.equal(page(), 1);
  await click(f.list(), "file_page");
  assert.equal(page(), 4);
  await click(first, "file_page", { event_id: "evt_next" });
  assert.equal(page(), 4);
  await click(first, "file_page");
  assert.equal(page(), 1);
  assert.equal(f.items().length, 5);
});

test("H80-02 reopen immediately after cancelling, ignore a replay or a second click on a live form", async t => {
  const f = fixture(t);
  const { click } = throughCardHandler(f);
  const opener = { id: "om_controls", card: { body: { elements: [] } } };
  const action_value = { bridge: "codex_bridge_run", v: 1, action: "ask_btw", run_message_id: owner.chat_id,
    chat_id: owner.chat_id, chat_type: "p2p" };
  const open = event_id => click(opener, "", { action_value, event_id });
  await open("evt_open");
  await open("evt_double");
  const original = f.cards.at(-1);
  await click(original, "input_cancel");
  await open("evt_open");
  assert.equal(f.cards.filter(c => c.title.includes("等待输入")).length, 1);
  await open("evt_reopen");
  assert.equal(f.cards.filter(c => c.title.includes("等待输入")).length, 2);
  assert.equal(f.calls.length, 0);
});

test("H79-01 localized rich posts distinguish file labels from instructions and never double-count v2", () => {
  const { content } = post();
  for (const value of [{ content }, { content_v2: content }, { zh_cn: { content }, en_us: post([10]) },
    { post: { zh_cn: { content_v2: content } } }, { content, content_v2: content }]) {
    for (const body of [value, JSON.stringify(value)]) {
      const event = { message_type: "post", content: body };
      assert.equal(isAttachmentOnlyEvent(event, manager), true);
      assert.deepEqual(manager.fileEntriesFromContent(body, "post").map(f => f.fileName), years.map(n => n + "年.pdf"));
    }
  }
  const isUpload = body => isAttachmentOnlyEvent({ message_type: "post", content: JSON.stringify(body) }, manager);
  assert.equal(isUpload({ content: [] }), false);
  assert.equal(isUpload(post(years, "请检查")), false);
  assert.equal(isUpload({ content: [...content, [{ tag: "text", text: "/steer 新要求" }]] }), false);
  assert.equal(isUpload({ content: [[{ ...content[0][0], text: "核对日期" }]] }), false);
  assert.equal(isUpload({ content: [[{ tag: "text", text: "file_key" }]] }), false);
});

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H79-01 a second question can select four files while its sibling runs", async t => {
    const f = fixture(t, engine);
    f.hold = pause();
    const first = f.text("/btw 第一条");
    await tick();
    await f.click("ask_btw");
    assert.equal(f.cards.some(c => c.title.includes("等待输入")), true);
    await f.upload();
    assert.match(f.list().title, /临时插问.*4 份/);
    assert.equal(f.calls.length, 1);
    await f.press(f.list(), "file_drop", 1);
    assert.equal(f.items().length, 0);
    const second = f.text("只看选中的三份");
    await tick();
    f.hold.done();
    await Promise.all([first, second]);
    assert.equal(f.calls[0].attachments.length, 0);
    assert.deepEqual(f.calls[1].attachments.map(f => f.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
    assert.equal(f.downloads.length, 1);
    assert.equal(f.items().length, 0);
    assert.equal(f.synthetic.length, 0);
  });

  test(engine + " H79-02 one failed sibling retains three good PDFs, form stays usable", async t => {
    const f = fixture(t, engine);
    await f.click("ask_plan");
    f.missing.add("2019年.pdf");
    await f.upload();
    const list = f.list();
    assert.match(list.title, /3 份附件/);
    assert.match(JSON.stringify(list), /接收失败.*2019年\.pdf/);
    await f.text("只生成计划");
    assert.match(f.sent.at(-1), /未提交.*保留/);
    assert.equal(f.calls.length, 0);
    await f.press(list, "file_drop", 3);
    await f.text("/plan 确认选择");
    assert.deepEqual(f.calls[0].attachments.map(x => x.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
    assert.equal(f.synthetic.length, 0);
  });

  test(engine + " H79-03 preuploads and in-form steer share the visible selection", { timeout: 3000 }, async t => {
    const f = fixture(t, engine);
    f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_active" });
    await f.upload(post([2018, 2019]));
    const ready = pause();
    f.onCard = view => { if (view.title === "补充要求 · 已接收 3 份附件") ready.done(view); };
    await f.click("ask_steer");
    await f.upload(post([2020]));
    const list = await ready.wait;
    assert.match(JSON.stringify(list.card), /2\. 2019年\.pdf/);
    await f.press(list, "file_drop", 1);
    await f.text("/steer 继续");
    assert.equal(f.synthetic.length, 1);
    assert.equal(f.synthetic[0].targetRunMessageId, "om_active");
    assert.deepEqual(f.synthetic[0].steerAttachments.map(x => x.fileName), ["2018年.pdf", "2020年.pdf"]);
    assert.equal(f.items().length, 0);
    assert.equal(f.calls.length, 0);
  });
}

test("H79-03 late preuploads cannot redirect an earlier, named removal when the list expands", { timeout: 3000 }, async t => {
  const f = fixture(t);
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_active" });
  await f.upload(post([2018]));
  await f.upload(post([2019]));
  const gate = pause(), ready = pause();
  const original = f.store.waitForDownloads;
  f.store.waitForDownloads = async (...args) => { await gate.wait; return original(...args); };
  f.onCard = view => { if (view.title === "补充要求 · 已接收 3 份附件") ready.done(view); };
  await f.click("ask_steer");
  await f.upload(post([2020]));
  const pending = f.list();
  assert.match(JSON.stringify(pending.card), /2\. 2020年\.pdf/);
  assert.match(JSON.stringify(pending.card), /前 2 条消息/);
  assert.match(JSON.stringify(pending.card), /移除整批/);
  gate.done();
  const complete = await ready.wait;
  assert.match(JSON.stringify(complete.card), /3\. 2020年\.pdf/);
  await f.press(pending, "file_drop", 0);
  assert.match(f.sent.at(-1), /失效/);
  await f.press(pending, "file_drop", 1);
  await f.text("/steer 只用之前发的两份");
  assert.deepEqual(f.synthetic[0].steerAttachments.map(x => x.fileName), ["2018年.pdf", "2019年.pdf"]);
});

test("H79-02 a partial preupload stays incomplete after the ordinary receipt has been delivered", { timeout: 3000 }, async t => {
  const f = fixture(t);
  f.missing.add("2019年.pdf");
  await f.upload();
  assert.match(f.sent.at(-1), /下载失败/);
  await f.click("ask_plan");
  await f.text("请使用全部资料");
  assert.equal(f.calls.length, 0);
  const view = f.list();
  assert.match(JSON.stringify(view.card), /接收失败 · 2019年\.pdf/);
  assert.equal(controls(view, "file_drop").length, 4);
  await f.press(view, "file_drop", 3);
  await f.text("只用这三份");
  assert.deepEqual(f.calls[0].attachments.map(x => x.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
});

test("H79-02 a pending receipt counts failures once and never leaks into the next input", async t => {
  const f = fixture(t, "codex", 1800000, 60_000);
  f.missing.add("2019年.pdf");
  await f.upload();
  await f.click("ask_btw");
  await f.text("对比四份");
  assert.equal(f.calls.length, 0);
  const view = f.list();
  assert.equal(controls(view, "file_drop").length, 4);
  assert.equal(JSON.stringify(view.card).match(/接收失败/g)?.length, 1);
  await f.press(view, "input_cancel");
  f.missing.clear();
  await f.upload(post([2019]));
  await f.click("ask_btw");
  await f.text("只看重发的");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].attachments.map(x => x.fileName), ["2019年.pdf"]);
});

test("H79-01 different download completion times preserve file order within a post", async t => {
  const f = fixture(t);
  const receive = f.runtime.attachmentIntake;
  const time = Date.now();
  const files = years.map((year, i) => ({ type: "file", fileKey: "file_" + year,
    messageId: "om_batch", enqueueSeq: 2, fileName: year + "年.pdf", receivedAt: time - 10 * i }));
  const earlier = { ...files[0], messageId: "om_early", fileName: "先发.pdf", enqueueSeq: 1 };
  const intake = createAttachmentIntake({ ...f.runtime, ackDebounceMs: 0,
    downloadAllAttachments: async () => files, onPendingReceipt: event => f.tasks.pendingFiles.present(event) });
  t.after(() => intake.dispose());
  const event = { ...f.event("post", post()), message_id: "om_batch", enqueueSeq: 2 };
  assert.ok(receive.isAttachmentOnlyEvent(event));
  await intake.ingestAttachmentEvent(event);
  await tick();
  assert.deepEqual(f.items(), files);
  await f.press(f.list(), "file_drop", 1);
  f.store.add(owner.chat_id, [earlier]);
  assert.deepEqual(f.items(), [earlier, files[0], files[2], files[3]]);
});

test("H79-01 slow ordinary downloads show one shared wait, fast ones do not", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  const f = fixture(t);
  f.slow = pause();
  const uploads = [f.upload(post([1])), f.upload(post([2]))];
  await tick();
  t.mock.timers.tick(2499);
  await tick();
  assert.equal(f.cards.length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(f.cards.length, 1);
  assert.match(f.cards[0].title, /正在接收附件/);
  assert.doesNotMatch(JSON.stringify(f.cards[0]), /年\.pdf|file_fake/);
  f.slow.done();
  await Promise.all(uploads);
  assert.match(f.list().title, /暂存 2 份/);
  assert.ok(f.cards.some(c => c.title.includes("等待结束")));
  await f.upload(post([3]));
  t.mock.timers.tick(30000);
  await tick();
  assert.equal(f.cards.filter(c => c.title === "正在接收附件").length, 1);
});

test("H79-01 ordinary paging, identical names and old clear cannot remove later uploads", async t => {
  const f = fixture(t);
  const two = post([1, 2]);
  for (const [r] of two.content) r.text = r.file_name = "报表.pdf";
  await f.upload(two);
  const first = f.list();
  await f.upload(post([3, 4, 5, 6]));
  await f.press(first, "file_clear");
  assert.equal(f.items().length, 6);
  assert.match(f.sent.at(-1), /未移除/);
  await f.press(f.list(), "file_page");
  assert.equal(controls(f.list(), "file_drop").length, 2);
  await f.press(f.list(), "file_page");
  await f.press(first, "file_drop", 0);
  assert.equal(f.items().length, 5);
  assert.equal(f.items()[0].fileKey, "file_fake_2");
  await f.press(first, "file_drop", 0);
  assert.equal(f.items().length, 5);
  await f.press(f.list(), "file_clear");
  assert.equal(f.items().length, 0);
  assert.match(f.cards.at(-1).title, /已关闭/);
  await f.click("ask_plan");
  await f.text("不带文件");
  assert.equal(f.calls[0].attachments.length, 0);
});

test("H79-01 identity, message and session are checked before every ordinary removal", async t => {
  const f = fixture(t);
  await f.upload();
  const old = f.list();
  await f.press(old, "file_drop", 1, { operatorOpenId: "ou_other" });
  await f.press(old, "file_drop", 1, { cardMessageId: "om_another" });
  await f.press(old, "file_drop", 1, { chatType: "group" });
  await f.tasks.pendingFiles.present(f.event("text", { text: "/queue files" }), true);
  await tick();
  assert.notEqual(f.list().id, old.id);
  await f.press(old, "file_clear");
  const before = f.session.id;
  f.session.id = "abc00220";
  await f.press(f.list(), "file_drop", 1);
  assert.equal(f.items().length, 0);
  f.session.id = before;
  assert.equal(f.items().length, 4);
  assert.equal(f.calls.length, 0);
  assert.equal(await f.tasks.pendingFiles.present({ ...owner, chat_type: "group" }, true), false);
  assert.equal(await f.tasks.pendingFiles.present({ ...owner, sender_id: "ou_other" }, true), false);
});

test("H79-01 consume, recall, expiry and stale cards do not target the next batch", async t => {
  const f = fixture(t);
  const e = f.event("post", post());
  await f.send(e);
  const old = f.list();
  await f.store.dropByMessageId(e.message_id, owner.chat_id);
  await tick();
  assert.match(f.cards.at(-1).title, /已关闭/);
  await f.upload();
  const next = f.list();
  assert.notEqual(old.id, next.id);
  await f.press(old, "file_drop");
  assert.equal(f.items().length, 4);
  assert.equal((await f.store.takePendingAttachments(owner.chat_id)).length, 4);
  await tick();
  assert.match(f.cards.at(-1).title, /已关闭/);
  await f.upload();
  f.items().forEach(item => { item.receivedAt -= 1900000; });
  await f.press(f.list(), "file_clear");
  assert.equal(f.items().length, 0);
  assert.match(f.sent.at(-1), /未移除/);
});

test("H79-01 missing permission or unavailable cards preserve text acknowledgement and partial failure notices", async t => {
  const f = fixture(t);
  f.failed = () => true;
  await f.upload();
  assert.match(f.sent.at(-1), /4 份.*queue files/);
  f.failed = null;
  f.runtime.CONFIG.features.cardButtons = false;
  await f.upload(post([2022]));
  assert.match(f.sent.at(-1), /已收到.*5 份/);
  f.runtime.CONFIG.features.cardButtons = true;
  f.missing.add("2024年.pdf");
  await f.upload(post([2023, 2024]));
  assert.match(f.sent.at(-1), /有下载失败/);
  assert.equal(f.items().length, 6);
  assert.match(f.list().title, /6 份/);
});

test("H79-02 repeated open, switching with files and busy submit keep the original selection", async t => {
  const f = fixture(t);
  await f.click("ask_plan");
  await f.upload();
  await f.click("ask_plan");
  assert.match(f.sent.at(-1), /已打开/);
  await f.click("ask_btw");
  assert.match(f.sent.at(-1), /没有切换/);
  await f.text("/btw 另一件事");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].kind, "btw");
  assert.equal(f.calls[0].attachments.length, 0);
  assert.equal(f.cards.filter(c => c.title.includes("等待输入")).length, 1);
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_other" });
  await f.text("等待主任务");
  assert.equal(f.calls.length, 1);
  assert.match(f.sent.at(-1), /保留/);
  f.runtime.activeCodexJobs.clear();
  await f.text("新计划");
  assert.equal(f.calls[1].kind, "plan");
  assert.equal(f.calls[1].attachments.length, 4);
});

test("H86-01 a second slash question during a slow form claim cannot steal its files", async t => {
  const f = fixture(t);
  f.slow = pause();
  await f.click("ask_btw");
  const upload = f.upload();
  const first = f.text("带上四份附件");
  await tick();
  await f.text("/side 不用资料");
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].prompt, /不用资料/);
  assert.equal(f.calls[0].attachments.length, 0);
  f.slow.done();
  await Promise.all([upload, first]);
  assert.equal(f.calls[1].attachments.length, 4);
  assert.match(f.calls[1].prompt, /带上四份附件/);
  assert.equal(f.items().length, 0);
});

test("H79-02 cancelling during download beats both form and chat submission", async t => {
  const f = fixture(t);
  await f.click("ask_btw");
  const view = f.cards.at(-1);
  const token = controls(view, "input_cancel")[0].arg;
  f.slow = pause();
  const upload = f.upload();
  const submission = f.text("先等等");
  await tick();
  await f.click("task_input", token, { input: "不要重复" });
  assert.match(f.sent.at(-1), /重复/);
  await f.press(view, "input_cancel");
  f.slow.done();
  await Promise.all([submission, upload]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.items().length, 0);
  assert.equal(f.tasks.takeChatInput(f.event("text", { text: "普通聊天" }), null), undefined);
});

test("H79-02 removing a slow upload releases an existing submit without waiting for the network", { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  const f = fixture(t);
  await f.click("ask_btw");
  f.slow = pause();
  const uploading = f.upload();
  await tick();
  t.mock.timers.tick(270);
  await tick();
  const send = f.text("不用文件了");
  await tick();
  const entry = f.list();
  assert.match(JSON.stringify(entry), /接收中/);
  await f.press(entry, "file_drop");
  await send;
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].attachments.length, 0);
  f.slow.done();
  await uploading;
  assert.equal(f.items().length, 0);
  assert.equal(f.calls.length, 1);
});

test("H79-02 the thirteenth file and later batches stay editable and reach the plan", async t => {
  const f = fixture(t);
  await f.click("ask_plan");
  await f.upload(post(Array.from({ length: 13 }, (_, i) => i)));
  await f.upload(post([13, 14]));
  assert.match(f.list().title, /15 份/);
  assert.doesNotMatch(JSON.stringify(f.list()), /超过 12 份/);
  assert.equal(f.calls.length, 0);
  await f.press(f.list(), "file_drop");
  await f.text("剩下的");
  assert.deepEqual(f.calls[0].attachments.map(x => x.fileName), Array.from({ length: 14 }, (_, i) => (i + 1) + "年.pdf"));
});

test("H79-02 cancelled or stale selections never attach to an unrelated main conversation", async t => {
  const f = fixture(t);
  await f.upload();
  const old = f.list();
  await f.click("ask_plan");
  const form = f.cards.findLast(c => c.title.includes("等待输入"));
  await f.press(old, "file_clear");
  await f.press(form, "input_cancel");
  assert.equal(f.items().length, 0);
  assert.equal(f.tasks.takeChatInput(f.event("text", { text: "普通消息" }), null), undefined);
  assert.equal(f.calls.length, 0);
});

test("H79-03 a form only awaits the uploads it claimed and does not wait on a different message", { timeout: 3000 }, async t => {
  const f = fixture(t);
  await f.upload();
  const other = f.store.beginDownload(owner.chat_id, { messageId: "om_other_batch" });
  try {
    await f.click("ask_btw");
    await f.text("本批");
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].attachments.length, 4);
    assert.equal(f.store.hasInFlightDownloads(owner.chat_id), true);
  } finally { other.finish(); }
});

test("H79-03 a matching command cannot resurrect a removal from a plan revision", { timeout: 3000 }, async t => {
  const f = fixture(t);
  await f.click("ask_plan");
  await f.upload();
  await f.text("生成");
  const plan = f.cards.findLast(c => controls(c, "plan_edit").length);
  const previous = f.list();
  const ready = pause();
  f.onCard = view => { if (view.title === "调整方案 · 上次 4 份 · 新增 0 份") ready.done(view); };
  await f.press(plan, "plan_edit");
  // Inherited files are stat'ed asynchronously. Select the new receipt
  // only after it actually rendered, never the one above the plan.
  const revision = await ready.wait;
  assert.notEqual(revision.id, previous.id);
  await f.press(revision, "file_drop", 1);
  assert.equal(controls(f.list(), "file_drop").length, 3);
  await f.text("/plan adjust 只看三份");
  assert.deepEqual(f.calls[1].selectedFiles.map(x => x.fileName), ["2018年.pdf", "2020年.pdf", "2021年.pdf"]);
  assert.deepEqual(f.calls[1].attachments, []);
  assert.match(JSON.stringify(f.cards.at(-1)), /原会话仍保留历史/);
  assert.equal(f.synthetic.length, 0);
});

test("H79-03 partial inline input fails closed, genuine instructions with a post submit once", async t => {
  const f = fixture(t);
  await f.click("ask_btw");
  await f.upload(post(years, "请核对"));
  assert.equal(f.calls[0].attachments.length, 4);
  await f.click("ask_btw");
  f.missing.add("2020年.pdf");
  await f.upload(post(years, "不应只提交三份"));
  assert.equal(f.calls.length, 1);
  assert.match(f.sent.at(-1), /不完整/);
});

test("H79-04 end of the targeted run closes only its own unsubmitted steer input", async t => {
  const f = fixture(t);
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_active" });
  await f.click("ask_steer");
  await f.upload();
  f.tasks.endSteerInput(owner.chat_id, "om_other");
  assert.match(f.cards.at(-1).title, /已接收/);
  f.tasks.endSteerInput(owner.chat_id, "om_active");
  await tick();
  assert.match(JSON.stringify(f.cards.at(-1)), /原任务已结束/);
  assert.equal(f.items().length, 0);
  await f.click("ask_btw");
  f.tasks.endSteerInput(owner.chat_id, "om_active");
  await f.text("插问保留");
  assert.equal(f.calls.length, 1);
  assert.equal(f.synthetic.length, 0);
});

test("H79-04 stale steer refuses another upload even when the new job is in the same session", async t => {
  const f = fixture(t);
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_active" });
  await f.click("ask_steer");
  f.runtime.activeCodexJobs.set(owner.chat_id, { messageId: "om_new" });
  await f.upload();
  assert.match(f.sent.at(-1), /过期.*未提交/);
  assert.equal(f.downloads.length, 0);
  assert.equal(f.synthetic.length, 0);
});

test("H79-04 switch during download never moves private attachments to another thread", async t => {
  const f = fixture(t);
  const source = f.session.id;
  f.slow = pause();
  const waiting = f.upload();
  await tick();
  f.session.id = "next";
  f.slow.done();
  await waiting;
  assert.match(f.sent.at(-1), /原会话/);
  assert.equal(f.store.take(owner.chat_id).length, 0);
  await f.upload(post([2022]));
  assert.equal(f.items().length, 1);
  await f.press(f.list(), "file_clear");
  assert.equal(f.items().length, 0);
  f.session.id = source;
  assert.equal(f.items().length, 4);
  await f.tasks.pendingFiles.present(f.event("text", { text: "/queue files" }), true);
  await tick();
  await f.press(f.list(), "file_drop", 0);
  assert.equal(f.store.take(owner.chat_id).length, 3);
});

test("H79-04 slow form delivery cannot put a live input card below its own answer", async t => {
  const f = fixture(t);
  const release = pause();
  const post = f.runtime.larkJsonWithData;
  f.runtime.larkJsonWithData = async (args, data) => {
    if (data.content.includes("等待输入")) await release.wait;
    return post(args, data);
  };
  const open = f.click("ask_btw");
  await f.text("提前发送要求");
  release.done();
  await open;
  await tick();
  assert.equal(f.calls.length, 1);
  assert.match(f.cards.at(-1).title, /输入已结束/);
  assert.equal(controls(f.cards.at(-1), "input_cancel").length, 0);
});

test("H79-04 a late synthetic steer never cancels a recently opened input", async t => {
  const f = fixture(t);
  await f.click("ask_btw");
  const e = { ...f.event("text", { text: "/steer 旧要求" }), synthetic: true, synthetic_source: "card", targetRunMessageId: "om_old" };
  assert.equal(f.tasks.takeChatInput(e, { name: "/steer", rest: "旧要求" }), undefined);
  await f.text("新问题");
  assert.equal(f.calls[0].kind, "btw");
});

function steerHarness(t, engine) {
  const f = fixture(t, engine);
  const activeJobs = f.runtime.activeCodexJobs;
  const chat = { sessions: [f.session], currentSessionId: f.session.id };
  const delivered = [];
  const send = async (_, text) => {
    if (f.brokenReply && text.includes("已将补充")) throw new Error("unavailable receipt");
    f.sent.push(text);
  };
  const root = fileURLToPath(new URL(".", import.meta.url));
  const options = { config: { stateDir: root, workspace: root, claudeHome: root, antigravityHome: root },
    activeJobs, getChatState: () => chat, getSession: () => f.session, getChats: () => ({ [owner.chat_id]: chat }),
    sendMarkdown: send, sendText: send, saveSessions: () => {}, log: () => {},
    activeChildren: new Map(), pendingAttachments: f.store, queueSummary: () => "0", interactionFeatures: { tasks: f.tasks } };
  const transmit = payload => {
    if (f.reject) throw new Error("fixture rejection");
    delivered.push(JSON.stringify(payload));
  };
  activeJobs.set(owner.chat_id, { mode: engine === "codex" ? "app-server" : engine, sessionId: f.session.id,
    messageId: "om_active", threadId: "t", turnId: "n", client: {
      steer: transmit, request: async (_, payload) => {
        transmit(payload);
        if (f.lost) throw new Error("timeout after write");
        return f.wrongTurn ? { turnId: "other" } : { turnId: "n" };
      },
    } });
  const bridge = engine === "codex" ? createCommandRouter({ ...f.runtime, ...options,
    ENGINE_LABEL: "Codex", sessions: { chats: { [owner.chat_id]: chat } }, activeGoalRuns: new Map(),
    addPendingAttachments: f.store.add, cleanupPendingAttachments: f.store.cleanup, takePendingAttachments: f.store.take,
    withAttachmentLock: f.store.withAttachmentLock, appServerSteerParams: (_, __, event) => event.attachments,
    appendHistory: () => {}, isActiveTurnRaceError: () => false, interactionFeatures: { tasks: f.tasks } })
    : engine === "claude" ? createClaudeBridge(options) : createAntigravityBridge(options);
  t.after(() => bridge.close?.());
  f.delivered = delivered;
  f.submit = (selected, attachments) => {
    const e = { ...f.event("text", { text: "/steer update" }), attachments,
      ...selected && { synthetic: true, synthetic_source: "card", targetRunMessageId: "om_active" } };
    return engine === "codex" ? bridge.handleSteerCommand(e, "update", e.message_id)
      : bridge.handleCommand(e, { name: "/steer", rest: "update" });
  };
  const make = name => ({ type: "file", fileName: name + ".pdf", messageId: "om_" + name,
    receivedAt: Date.now(), path: resource });
  f.ordinary = make("ordinary");
  f.chosen = make("chosen");
  f.store.add(owner.chat_id, [f.ordinary]);
  return f;
}

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H86-01 repeated steer submissions preserve each selection and the main job", async t => {
    const f = steerHarness(t, engine);
    const job = f.runtime.activeCodexJobs.get(owner.chat_id);
    const selected = Array.from({ length: 24 }, (_, index) => ({
      ...f.chosen, messageId: "om_seq_" + index, fileName: "s-" + index + ".pdf",
    }));
    await Promise.all(selected.map(file => f.submit(true, [file])));
    assert.equal(f.delivered.length, selected.length);
    for (const [i, message] of f.delivered.entries()) {
      assert.ok(message.includes(selected[i].fileName));
      assert.doesNotMatch(message, /ordinary/);
    }
    assert.equal(f.runtime.activeCodexJobs.get(owner.chat_id), job);
    assert.equal(job.pendingSteerEntries.length, 0);
    assert.deepEqual(f.items(), [f.ordinary]);
  });
  test(engine + " H79-03 native steer only sees the selection, slash keeps the normal pending behavior", async t => {
    const f = steerHarness(t, engine);
    await f.submit(true, [f.chosen]);
    assert.match(f.delivered[0], /chosen/);
    assert.doesNotMatch(f.delivered[0], /ordinary/);
    await f.submit(true, []);
    assert.doesNotMatch(f.delivered[1], /ordinary/);
    assert.deepEqual(f.items(), [f.ordinary]);
    await f.submit(false, []);
    assert.match(f.delivered[2], /ordinary/);
    assert.equal(f.items().length, 0);
  });
  test(engine + " H84-14 a selected file missing at final steer dispatch is never sent or moved to ordinary intake", async t => {
    const f = steerHarness(t, engine);
    const request = f.submit(true, [{ ...f.chosen, path: resource + ".unavailable" }]);
    if (engine === "codex") await request;
    else await assert.rejects(request, { code: "SIDE_INPUT" });
    assert.equal(f.delivered.length, 0);
    assert.deepEqual(f.items(), [f.ordinary]);
  });
  test(engine + " H84-17 a finished task reports unsubmitted selected files without polluting the next ordinary message", async t => {
    const f = steerHarness(t, engine);
    f.runtime.activeCodexJobs.clear();
    await f.submit(true, [f.chosen]);
    assert.equal(f.delivered.length, 0);
    assert.deepEqual(f.items(), [f.ordinary]);
    assert.match(f.sent.at(-1), /1 份附件.*原消息.*重发/);
  });
  test(engine + " H79-03 failed card dispatch and failed acknowledgements cannot requeue dispatched files", async t => {
    const f = steerHarness(t, engine);
    f.reject = true;
    const failed = f.submit(true, [f.chosen]);
    if (engine === "codex") await failed;
    else await assert.rejects(failed, /fixture rejection/);
    assert.deepEqual(f.items(), [f.ordinary]);
    f.reject = false;
    f.brokenReply = true;
    await f.submit(false, []);
    assert.deepEqual(f.items(), []);
    assert.equal(f.delivered.length, 1);
    assert.match(f.sent.at(-1), /请勿重复/);
  });
  if (engine === "codex") test("Codex lost/mismatched steer receipts cannot re-queue attachments or redirect the job", async t => {
    for (const issue of ["lost", "wrongTurn"]) {
      const f = steerHarness(t, engine);
      f[issue] = true;
      await f.submit(false, []);
      assert.equal(f.delivered.length, 1);
      assert.deepEqual(f.items(), []);
      assert.equal(f.runtime.activeCodexJobs.get(owner.chat_id).turnId, "n");
      assert.match(f.sent.at(-1), /未自动重发或转存/);
    }
  });
  test(engine + " H79-03 changing jobs while a slash command waits does not steer either job", async t => {
    const f = steerHarness(t, engine);
    const handle = f.store.beginDownload(owner.chat_id, { messageId: "om_gate" });
    const attempt = f.submit(false, []);
    await tick();
    f.runtime.activeCodexJobs.delete(owner.chat_id);
    handle.finish();
    await attempt;
    assert.deepEqual(f.items(), [f.ordinary]);
    assert.equal(f.delivered.length, 0);
    assert.match(f.sent.at(-1), /结束/);
  });
}
