import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { buildQuickActionsCard } from "../src/feishu/cards/action-cards.mjs";
import { runCardButtonElements } from "../src/feishu/cards/run-card-buttons.mjs";
import { createManagedCardClass, observeRunText } from "../src/feishu/cards/managed-card.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { selectionNote, suggestLocalTitle } from "../src/sessions/local-title.mjs";

const engines = ["codex", "claude", "antigravity"];
const base = { chat_id: "oc_main", sender_id: "ou_owner", chat_type: "p2p", message_id: "om_run", message_type: "text" };
const chat = base.chat_id;
const allButtons = elements => elements.filter(e => e.tag === "column_set").flatMap(e => e.columns)
  .map(c => c.elements[0]).filter(e => e.tag === "button");
function button(elements, label) {
  const b = allButtons(elements).find(e => e.text.content === label);
  assert.ok(b, `button missing: ${label}`);
  return b;
}
function fixture(t, engine = "codex") {
  let time = 10000, n = 0;
  const f = { cards: [], edits: [], answers: [], prompts: [], synthetic: [], normal: [], commands: [], errors: [],
    ctx: { model: "current", provider: "channel", reasoning: "high" },
    session: { engine, id: "dced1234", title: "设计", messages: [] }, changes: [], jobs: new Map(),
    advance: ms => { time += ms; } };
  const askSide = async (s, request) => { f.prompts.push(request); return "方案待确认"; };
  const answer = async (_, text) => { f.answers.push(text); };
  const rt = f.rt = {
    CONFIG: { engine, features: { cardButtons: true } }, log: (level, name, detail) => {
      if (level === "ERROR") f.errors.push([name, detail]);
    },
    activeCodexJobs: f.jobs, activeGoalRuns: new Map(), isOwnerDm: (c, e) =>
      c === chat && e.chat_type === "p2p" && e.sender_id === base.sender_id,
    getSession: () => f.session, recordChatScope: () => ({}), effectiveSessionSettings: () => f.ctx,
    userTextFromContent: c => JSON.parse(c).text || "", sendText: answer, sendMarkdown: answer,
    askSide, claudeBridge: { askSide, handleCommand: () => false }, antigravityBridge: { askSide, handleCommand: () => false },
    larkJsonWithData: async (args, data) => {
      if (f.sendFails) throw new Error("offline");
      const card = JSON.parse(data.content);
      assert.ok(Buffer.byteLength(data.content) <= 28000);
      if (args[1] === "PATCH") {
        f.edits.push({ target: args[2], card });
        return { code: 0 };
      }
      f.cards.push(card);
      return { data: { message_id: "om_sent" + ++n } };
    },
  };
  const d = f.dispatcher = rt.eventDispatcher = createEventDispatcher({
    chatIdOf: e => e.chat_id, messageIdOf: e => e.message_id,
    parseCommand: e => parseCommand(JSON.parse(e.content).text, { engine }),
    takeTaskInput: (e, c) => f.tasks.takeChatInput(e, c),
    isOutOfBandCommand: c => !!c, handleOutOfBandCommand: async (_, c) => { f.commands.push(c.name); },
    handleEvent: async (e, control) => { control.commit(); f.normal.push(e.message_id); await f.wait; },
    onQueueChanged: id => f.changes.push([id, d.countForChat(id)]), log: rt.log,
  });
  rt.clearPendingEventsForChat = d.clearForChat;
  rt.queueSummary = d.summary;
  mockPlanRunner(rt);
  const tasks = f.tasks = createTaskInteractions(rt, {
    now: () => time, enqueueSynthetic: o => f.synthetic.push(buildSyntheticEvent(o)),
    sendAnchor: async () => ({ chatId: chat, messageId: "om_anchor" }),
  });
  rt.interactionFeatures = { tasks };
  f.router = createCommandRouter(rt);
  const handler = createCardActionHandler({
    isOwner: ({ openId }) => openId === base.sender_id, now: () => time, handleTaskAction: tasks.handleCard,
  });
  f.click = (b, extra = {}) => handler({
    message_id: "om_card" + ++n, event_id: "evt_" + n, operator_id: base.sender_id, chat_id: chat,
    action_tag: "button", action_value: b.behaviors[0].value, ...extra,
  });
  f.open = (action, extra = {}) => tasks.handleCard({
    action, operatorOpenId: base.sender_id, chatId: chat, chatType: "p2p", runMessageId: base.message_id,
    eventId: "evt_" + ++n, cardMessageId: "om_ref", ...extra,
  });
  f.last = () => f.cards.at(-1).body.elements;
  f.card = (terminal = "running") => {
    const state = { event: base, session: f.session, terminal };
    tasks.prepareRun(state);
    return state;
  };
  f.grid = state => runCardButtonElements(state, rt.CONFIG);
  f.send = (text, extra = {}) => d.enqueue({
    ...base, content: JSON.stringify({ text }), message_id: "om_text" + ++n, ...extra,
  });
  f.busy = () => {
    f.jobs.set(chat, { messageId: base.message_id });
    f.wait = new Promise(resolve => { f.unblock = resolve; });
    f.send("正在执行", { message_id: base.message_id });
  };
  t.after(async () => {
    f.unblock?.();
    await tick();
    tasks.dispose();
    assert.deepEqual(f.errors, []);
  });
  return f;
}

for (const engine of engines) {
  test(engine + " H75-01 chat reply and form share one ticket, plan stays isolated until approval", async t => {
    const f = fixture(t, engine);
    await f.open("ask_plan");
    const original = f.last();
    assert.match(JSON.stringify(original), /长文本可直接发到底部聊天框（不限字数）/);
    const form = original.find(e => e.tag === "form");
    assert.equal(form.elements[0].max_length, 1000);
    assert.ok(!form.elements[1].behaviors);
    const text = " \t设计\n\n    cookie: 格式\r\n" + "设计".repeat(6001) + "  \n";
    f.send(text);
    await tick();
    assert.equal(f.prompts.length, 1);
    assert.ok(f.prompts[0].prompt.includes(text));
    assert.equal(f.synthetic.length, 0);
    const preview = f.edits.at(-1).card;
    assert.equal(preview.header.title.content, "计划待确认");
    await f.open("task_input", { arg: form.elements[1].name.slice("cfb_task_".length), input: "误发" });
    assert.equal(f.prompts.length, 1);
    await f.click(button(preview.body.elements, "确认执行"));
    assert.equal(f.synthetic.length, 1);
    assert.ok(f.tasks.matches(f.synthetic[0], f.session));
    assert.equal(f.synthetic[0].titleHint, text.slice(0, 1200));
    await f.click(button(preview.body.elements, "确认执行"));
    assert.equal(f.synthetic.length, 1);
    f.send("恢复普通聊天");
    await tick();
    assert.equal(f.normal.length, 1);
  });
  test(engine + " H75-01 steering and independent questions bypass the busy queue and bind to one running task", async t => {
    const f = fixture(t, engine);
    f.busy();
    await f.open("ask_steer");
    f.send("改成三页");
    await tick();
    assert.equal(f.synthetic[0].targetRunMessageId, base.message_id);
    assert.equal(JSON.parse(f.synthetic[0].content).text, "/steer 改成三页");
    await f.open("ask_btw");
    f.send("/status");
    f.send("顺便问个问题");
    await tick();
    assert.deepEqual(f.commands, ["/status"]);
    assert.equal(f.prompts.at(-1).kind, "btw");
    assert.equal(f.dispatcher.pendingCount, 0);
    await f.open("ask_steer");
    f.jobs.set(chat, { messageId: "om_other" });
    f.send("不能给下一条任务");
    await tick();
    assert.equal(f.synthetic.length, 1);
    assert.match(f.answers.at(-1), /过期/);
    f.send("正常排队");
    assert.equal(f.dispatcher.countForChat(chat), 1);
  });
  test(engine + " H75-01 chat goal needs a separate confirmation, mismatched sender and scope fail closed", async t => {
    const f = fixture(t, engine);
    await f.open("ask_goal");
    f.send("执行完四个步骤");
    await tick();
    assert.equal(f.synthetic.length, 0);
    const btn = button(f.last(), "开始执行");
    await f.click(btn, { operator_id: "ou_other" });
    await f.click(btn, { chat_id: "oc_forward" });
    assert.equal(f.synthetic.length, 0);
    await f.click(btn);
    assert.equal(JSON.parse(f.synthetic[0].content).text, "/goal 执行完四个步骤");
    await f.click(btn);
    assert.equal(f.synthetic.length, 1);
  });
}

test("H84-05 goal confirmation and private queue keep normal technical examples without leaking them into callbacks", async t => {
  const f = fixture(t);
  const text = "secret: 配置 token: 类型 cookie: 选项";
  await f.open("ask_goal");
  f.send(text);
  await tick();
  assert.equal(f.synthetic.length, 0);
  assert.ok(JSON.stringify(f.last()).includes(text));
  const confirmation = button(f.last(), "开始执行");
  assert.ok(!JSON.stringify(confirmation).includes(text));
  await f.click(confirmation);
  assert.equal(JSON.parse(f.synthetic[0].content).text, "/goal " + text);
  f.busy();
  f.send(text);
  await tick();
  assert.equal(await f.tasks.queue.display({ ...base, chat_type: "group" }), false);
  assert.ok(await f.tasks.queue.display(base));
  assert.ok(JSON.stringify(f.last()).includes(text));
  assert.ok(!JSON.stringify(button(f.last(), "移除")).includes(text));
});

test("H75-01 cancel, slash commands, stale input and failed delivery", async t => {
  const f = fixture(t);
  await f.open("ask_plan");
  const cancel = button(f.last(), "取消输入");
  await f.click(cancel);
  f.send("正常对话");
  await tick();
  assert.equal(f.normal.length, 1);
  await f.open("ask_plan");
  f.ctx.provider = "other";
  f.send("旧入口");
  await tick();
  assert.equal(f.prompts.length, 0);
  assert.match(f.answers.at(-1), /过期/);
  await f.open("ask_plan");
  f.send("跳过群聊", { chat_type: "group" });
  f.send("跳过非主人", { sender_id: "ou_other" });
  f.send("跳过合成消息", { synthetic: true });
  f.send("这是一份参考资料", { message_type: "interactive" });
  f.send("/custom-skill");
  await tick();
  assert.equal(f.normal.length, 5);
  assert.equal(f.prompts.length, 0);
  f.send("文字计划");
  await tick();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].prompt, "文字计划");
  assert.equal(JSON.parse(f.prompts[0].cardReferences[0].text).text, "这是一份参考资料");
  f.sendFails = true;
  await f.open("ask_btw");
  assert.match(f.answers.at(-1), /\/btw/);
  f.send("卡片没送到时正常聊天");
  await tick();
  assert.equal(f.normal.length, 6);
});

test("H75-02 queue length, paging and targeted removal survive reordering, without replay or crossing chats", async t => {
  const f = fixture(t);
  f.busy();
  const state = f.card();
  const d = f.dispatcher;
  for (let i = 1; i <= 10; i++) f.send("第" + i + "个反馈", { message_id: "om_w" + i });
  f.send("别的聊天", { chat_id: "oc_other" });
  await tick();
  assert.equal(state.taskControls.queueCount(), 10);
  assert.ok(button(f.grid(state), "只清队列"));
  assert.ok(await f.tasks.queue.display(base));
  assert.match(f.cards.at(-1).header.title.content, /10 条/);
  const drop = allButtons(f.last()).filter(b => b.text.content === "移除")[2];
  assert.doesNotMatch(JSON.stringify(drop), /om_w3|第3个反馈/);
  const next = button(f.last(), "下一页");
  assert.equal(d.removeByMessageId("om_w1"), 1);
  await f.click(drop);
  const ids = d.waitingForChat(chat).map(e => e.message_id);
  assert.ok(ids.includes("om_w2") && !ids.includes("om_w3") && ids.includes("om_w4"));
  await f.click(drop);
  assert.equal(d.countForChat(chat), 8);
  assert.equal(d.countForChat("oc_other"), 1);
  assert.equal(d.activeJobs, 1);
  await f.click(next);
  assert.ok(button(f.edits.at(-1).card.body.elements, "上一页"));
  assert.match(JSON.stringify(f.edits.at(-1).card), /第10个反馈/);
  const last = button(f.edits.at(-1).card.body.elements, "移除");
  f.advance(121000);
  await f.click(last);
  assert.equal(d.countForChat(chat), 8);
  d.clearForChat(chat);
  await tick();
  assert.equal(f.grid(state).length, 1);
  assert.ok(f.changes.some(([c, n]) => c === chat && n === 0));
  assert.equal(d.removeWaiting(chat, d.waitingForChat("oc_other")[0].enqueueSeq), false);
});

for (const engine of engines) {
  test(engine + " H75-02 clear confirmation revalidates queue and active job right before the clear", async t => {
    const f = fixture(t, engine);
    f.busy();
    const grid = () => f.grid(f.card());
    f.send("a"); f.send("b");
    await f.click(button(grid(), "停并清空"));
    f.send("c");
    await f.click(button(f.last(), "停并清空"));
    assert.equal(f.synthetic.length, 0);
    assert.equal(f.dispatcher.pendingCount, 3);
    await f.click(button(grid(), "只清队列"));
    await f.click(button(f.last(), "确认清空"));
    const ev = f.synthetic[0];
    assert.equal(JSON.parse(ev.content).text, "/clearqueue");
    f.send("d");
    await f.router.handleCommand(ev, parseCommand("/clearqueue"));
    assert.equal(f.dispatcher.pendingCount, 4);
    await f.click(button(grid(), "只清队列"));
    await f.click(button(f.last(), "确认清空"));
    const permit = f.synthetic[1];
    await f.router.handleCommand(permit, parseCommand("/clearqueue"));
    assert.equal(f.dispatcher.pendingCount, 0);
    assert.ok(f.jobs.has(chat));
    f.send("e");
    await f.router.handleCommand(permit, parseCommand("/clearqueue"));
    assert.equal(f.dispatcher.pendingCount, 1);
    await f.click(button(grid(), "停并清空"));
    f.jobs.set(chat, { messageId: "om_next" });
    await f.click(button(f.last(), "停并清空"));
    assert.equal(f.synthetic.length, 2);
  });
}

test("H75-03 only the first visible text skips the progress throttle, subsequent messages coalesce", async () => {
  const stats = [], calls = [];
  const Card = createManagedCardClass({ cardThrottleMs: 60_000, log: (_, name, detail) => stats.push({ name, detail }) });
  const card = new Card("card", "om"), state = { blocks: [{ kind: "tool" }] };
  card.putCard = async (payload, seq) => calls.push({ payload, seq });
  observeRunText(state, card);
  await card.flush("status");
  card.update("status-2");
  assert.ok(card.pendingTimer);
  state.blocks.push({ kind: "text", content: " " });
  observeRunText(state, card);
  assert.equal(card.firstBodyAt, undefined);
  state.blocks[1].content = "首句";
  observeRunText(state, null);
  observeRunText(state, card);
  card.update("answer");
  assert.equal(calls.length, 2);
  await tick();
  assert.equal(card.pendingTimer, null);
  card.update("more");
  assert.ok(card.pendingTimer);
  await card.flush("final");
  await card.close();
  assert.deepEqual(calls.map(c => c.payload), ["status", "answer", "final"]);
  assert.equal(stats.length, 1);
  assert.ok(stats[0].detail.firstBodyAckMs >= 0);
  assert.ok(!JSON.stringify(stats[0].detail).includes("首句"));
});

test("H75-03 first text never starts a concurrent PUT, including conflict recovery and final close", async () => {
  const info = [], records = [];
  let unlock;
  const wait = new Promise(resolve => { unlock = resolve; });
  const Card = createManagedCardClass({ cardThrottleMs: 60_000, log: (level, name, data) => { if (level === "INFO") info.push(data); } });
  const card = new Card("c", "m");
  let concurrent = 0, peak = 0;
  card.putCard = async (data, seq) => {
    peak = Math.max(++concurrent, peak);
    records.push([data, seq]);
    try {
      if (records.length === 1) await wait;
      if (records.length === 2) throw new Error("300317");
    } finally { concurrent--; }
  };
  card.update("progress");
  observeRunText({ blocks: [{kind:"text",content:"first"}] }, card);
  card.update("first");
  card.update("first + more");
  assert.equal(records.length, 1);
  unlock();
  await tick();
  assert.equal(records.length, 3);
  assert.equal(peak, 1);
  assert.deepEqual(records.map(r => r[0]), ["progress","first + more","first + more"]);
  assert.ok(records[2][1] > records[1][1]);
  assert.equal(info.length, 1);
  card.update("end");
  await card.close();
  assert.equal(records.at(-1)[0], "end");
});

test("H75-04 local names skip chatter, obvious private data, existing history and explicit titles", () => {
  for (const engine of engines) {
    const s = { engine, messages: [], title: engine === "antigravity" ? "新 Antigravity 会话" : "新会话" };
    assert.equal(suggestLocalTitle(s, "你好"), false);
    s.messages.push({}, {});
    assert.ok(suggestLocalTitle(s, "请帮我整理汇报"));
    assert.equal(s.title, "整理汇报");
    s.messages.push({}, {});
    assert.ok(suggestLocalTitle(s, "请把学校论文答辩提纲整理成六页幻灯片。谢谢！"));
    assert.equal(s.title, "学校论文答辩提纲整理成六页幻灯片");
    assert.equal(suggestLocalTitle(s, "完全不同的另一个问题"), false);
    for (const text of ["在吗", "继续", "/native test", "有个密码请看看", "API Key 在哪里", "hello@example.com", "1 attachment(s)"]) {
      const fresh = { title: "默认会话", messages: [] };
      assert.equal(suggestLocalTitle(fresh, text), false, text);
    }
    for (const explicit of [{ title: "客户项目" }, { title: "新会话", userRenamed: true },
      { title: "新会话", codexRenamedThreadId: "id" }, { title: "默认会话", messages: [{}] }]) {
      assert.equal(suggestLocalTitle(explicit, "撰写一篇新文章"), false);
    }
    const title = { title: "新会话", messages: [] };
    assert.ok(suggestLocalTitle(title, "整理文档 " + "😀".repeat(40)));
    assert.ok(title.title.isWellFormed() && Array.from(title.title).length <= 24);
  }
  assert.match(selectionNote(() => ({ provider: "A", model: "B" }), {}), /渠道 A · 模型 B/);
  assert.doesNotThrow(() => selectionNote(() => { throw Error(); }, {}));
});

test("H75-05 mobile actions adapt to available evidence and no button resubmits the failed task for details", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    const state = f.card("done");
    state.meta = { contextUsage: { usedTokens: 920, contextWindow: 1000 } };
    assert.equal(button(f.grid(state), "压缩").type, "primary_filled");
    assert.ok(!allButtons(f.grid(state)).some(b => b.text.content === "查看变化"));
    for (const hasChanges of [true, false]) {
      const menu = buildQuickActionsCard({ chatId: chat, chatType: "p2p", engine, hasChanges, compactMenu: true, sessionId: f.session.id });
      const buttons = allButtons(menu.body.elements);
      assert.equal(buttons.length, 9);
      assert.equal(buttons.some(b => b.text.content === "查看变化"), hasChanges);
      assert.ok(buttons.every(b => [...b.text.content].length <= 4));
    }
    state.terminal = "error";
    state.retryable = true;
    state.failure = { label: "服务忙", message: "上游繁忙", suggestion: "稍后重试", detail: "raw_failure_do_not_send" };
    const failure = button(f.grid(state), "查看原因");
    assert.ok(button(f.grid(state), "重试"));
    await f.click(failure);
    assert.match(f.answers.at(-1), /上游繁忙/);
    assert.doesNotMatch(f.answers.at(-1), /raw_failure_do_not_send/);
    assert.equal(f.synthetic.length, 0);
    state.terminal = "interrupted";
    assert.equal(button(f.grid(state), "继续执行").behaviors[0].value.action, "continue");
    assert.ok(button(f.grid(state), "回顾进度"));
    f.session = { id: "22222222" };
    await f.click(failure);
    assert.match(f.answers.at(-1), /过期/);
  }
});

test("H75-01 a delayed form, a cancelled input and a chat reply cannot all win", async t => {
  const f = fixture(t);
  await f.open("ask_plan");
  const original = f.last();
  const token = button(original, "取消输入").behaviors[0].value.arg;
  await f.open("ask_btw");
  await f.open("task_input", { arg: token, input: "旧表单不得执行" });
  await f.click(button(original, "取消输入"));
  assert.equal(f.prompts.length, 0);
  f.send("插问内容");
  await tick();
  assert.deepEqual(f.prompts.map(req => req.kind), ["btw"]);
  await f.open("ask_plan");
  f.send("原始目标");
  await tick();
  const view = f.edits.at(-1).card;
  await f.click(button(view.body.elements, "调整方案"));
  f.send("改成两步");
  await tick();
  assert.match(f.prompts.at(-1).prompt, /改成两步/);
  const latest = f.edits.at(-1).card;
  await f.click(button(view.body.elements, "确认执行"));
  assert.equal(f.synthetic.length, 0);
  await f.click(button(latest.body.elements, "取消计划"));
  assert.match(f.edits.at(-1).card.header.title.content, /已取消/);
  assert.equal(allButtons(f.edits.at(-1).card.body.elements).length, 0);
  for (const action of ["queue_drop","input_cancel","queue_confirm","failure_info","goal_ok"]) {
    assert.equal(parseRunButtonAction({ action_tag:"button", chat_id:chat, message_id:"om_m", operator_id:base.sender_id,
      action_value: { bridge:"codex_bridge_run", chat_id: chat, chat_type:"p2p", run_message_id:"om_r", action, arg:"invalid" } }), null);
  }
});

test("H75-05 a previous run cannot continue in a different session, including a switch during anchor delivery", async t => {
  const f = fixture(t);
  const old = f.card("done");
  const trigger = button(f.grid(old), "继续").behaviors[0].value;
  const original = f.session;
  const handle = () => createCardActionHandler({
    isOwner: () => true, getRunGuard: f.tasks.getRunGuard,
    sendAnchor: async () => { f.session = { ...original, id: "other" }; return { chatId: chat, messageId: "om_anchor" }; },
    enqueueSynthetic: o => f.synthetic.push(buildSyntheticEvent(o)), notify: f.rt.sendText,
  })({ operator_id: base.sender_id, message_id: "om_card", event_id: "evt_continue", chat_id: chat, action_tag: "button", action_value: trigger });
  await handle();
  assert.equal(f.synthetic.length, 1);
  assert.equal(f.tasks.matches(f.synthetic[0], f.session), false);
  await handle();
  assert.match(f.answers.at(-1), /失效/);
  f.session = original;
  f.tasks.prepareRun({ event: { ...base, message_id: "om_newer" }, session: original });
  await handle();
  assert.equal(f.synthetic.length, 1);
});

test("same session routing changes cannot authorize an old run card or replay the prompt", t => {
  const f = fixture(t);
  const first = f.card("error");
  first.retryable = true;
  first.inputStage = "accepted";
  const parsed = { chatId: chat, operatorOpenId: base.sender_id, runMessageId: base.message_id };
  f.session.codexThreadId = "assigned-during-turn";
  f.tasks.bindRunResult(first);
  assert.ok(f.tasks.getRunGuard(parsed));
  assert.equal(button(f.grid(first), "重新提交").type, "danger");
  f.ctx.provider = "another-channel";
  assert.equal(f.tasks.getRunGuard(parsed), "");
  f.tasks.bindRunResult(first);
  assert.equal(f.tasks.getRunGuard(parsed), "");
});

test("an interrupted main delivery has an owner-only receipt with no native replay or double click", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    const event = { ...base, attachments: [{ messageId: "file_a" }] };
    const text = "FULL_UNIQUE_445 " + "12345".repeat(2600);
    const retrieve = (key = "", e = base) => f.router.handleCommand(e, { name: "/status", rest: ("result " + key).trim() });
    const key = f.tasks.keepResult(event, f.session, text);
    await retrieve();
    assert.ok(f.answers.at(-1).includes(key));
    await retrieve(key, { ...base, sender_id: "stranger" });
    f.ctx.provider = "other";
    await retrieve(key);
    assert.ok(!f.answers.includes(text));
    f.ctx.provider = "channel";
    await f.tasks.handleCommand(base, { name: "/btw", rest: "clear" });
    await Promise.all([retrieve(key), retrieve(key)]);
    await retrieve(key);
    assert.equal(f.answers.filter(x => x === text).length, 1);
    assert.equal(f.prompts.length + f.synthetic.length, 0);
    const recalled = f.tasks.keepResult(event, f.session, "recalled-result");
    f.tasks.attachmentRecalled(chat, "file_a");
    await retrieve(recalled);
    assert.ok(!f.answers.includes("recalled-result"));
    const expired = f.tasks.keepResult(event, f.session, "old-result");
    f.advance(31 * 60_000);
    await retrieve(expired);
    assert.ok(!f.answers.includes("old-result"));
  }
});

test("H75-02 in-flight commands are not removable by stale waiting buttons", async t => {
  const f = fixture(t);
  f.busy();
  f.send("queued", { message_id:"om_captured" });
  await f.tasks.queue.display(base);
  const drop = button(f.last(), "移除");
  f.unblock();
  await tick();
  await f.click(drop);
  assert.match(f.answers.at(-1), /已变化/);
  assert.deepEqual(f.normal, ["om_run", "om_captured"]);
});

test("H75-01 planning clarification supports direct chat text and cancellation without a new job", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    const service = engine === "codex" ? f.rt : f.rt[engine + "Bridge"];
    let selected = "";
    service.askSide = async (_, { onQuestion }) => {
      const response = await onQuestion([{ id: "size", question: "几页？", options: [{ label: "三页" }, { label: "六页" }] }]);
      selected = response.size.answers[0];
      return "建议做六页";
    };
    const first = f.tasks.handleCommand(base, parseCommand("/plan 准备演讲"), {});
    await tick();
    assert.match(JSON.stringify(f.last()), /直接回答/);
    const detail = "  六页\n    保留示例：" + "内容".repeat(3050) + "\n  ";
    f.send(detail);
    await first;
    assert.equal(selected, detail);
    assert.equal(f.normal.length + f.synthetic.length, 0);
    const second = f.tasks.handleCommand(base, parseCommand("/plan 准备另一场演讲"), {});
    await tick();
    await f.click(button(f.last(), "取消规划"));
    await second;
    f.send("正常聊天");
    await tick();
    assert.equal(f.normal.length, 1);
    assert.equal(f.synthetic.length, 0);
  }
});
