import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { BOT_MENU_ACTIONS } from "../src/feishu/bot-menu.mjs";
import { RUN_BUTTON_ACTIONS, createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { RUN_BUTTON_MARKER, runCardButtonElements } from "../src/feishu/cards/run-card-buttons.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const ON = { features: { cardButtons: true } };
const runState = (terminal, event = { message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p" }) => ({ terminal, event });

function buttonsOf(elements) {
  return elements.flatMap((set) => set.columns.flatMap((column) => column.elements));
}

test("v0.10.44 run card buttons: off by default, stop while running, continue/new when finished", () => {
  assert.deepEqual(runCardButtonElements(runState("running"), {}), []);
  assert.deepEqual(runCardButtonElements(runState("running"), { features: { cardButtons: false } }), []);
  assert.deepEqual(runCardButtonElements(runState("running", { message_id: "om_run", chat_id: "oc_chat" }), ON), [], "unknown chat type renders nothing");

  const running = runCardButtonElements(runState("running"), ON);
  assert.equal(running.length, 1);
  assert.equal(running[0].tag, "column_set");
  const [stop, clearQueue, stopQueue] = buttonsOf(running);
  assert.equal(stop.tag, "button");
  assert.equal(stop.text.content, "停止");
  assert.equal(stop.type, "danger");
  assert.deepEqual(stop.behaviors, [{
    type: "callback",
    value: { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" },
  }]);
  assert.equal(clearQueue.text.content, "只清队列");
  assert.equal(clearQueue.behaviors[0].value.action, "clear_queue");
  assert.equal(stopQueue.text.content, "停并清空");
  assert.equal(stopQueue.behaviors[0].value.action, "stop_queue");

  for (const terminal of ["done", "error", "interrupted"]) {
    const labels = buttonsOf(runCardButtonElements(runState(terminal), ON)).map((button) => `${button.text.content}:${button.behaviors[0].value.action}`);
    assert.deepEqual(labels, [
      "继续:continue", "新会话:new", "会话列表:list",
      "压缩:compact", "模型列表:model_list", "渠道列表:provider_list",
      "查看状态:status", "定时任务:cron_list", "命令帮助:help",
    ]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(runCardButtonElements(runState("done"), ON))) < 3600, "buttons stay small inside the 28 KB card budget");
});

test("v0.10.44 card actions: only our buttons are parsed", () => {
  const value = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" };
  const event = { event_id: "evt1", action_tag: "button", action_value: JSON.stringify(value), chat_id: "oc_chat", message_id: "om_card", operator_id: "ou_owner" };
  assert.deepEqual(parseRunButtonAction(event), {
    action: "stop", runMessageId: "om_run", chatId: "oc_chat", chatType: "p2p", cardMessageId: "om_card", operatorOpenId: "ou_owner", eventId: "evt1",
  });
  assert.equal(parseRunButtonAction({ ...event, action_value: value }).action, "stop", "object values are accepted too");
  assert.equal(parseRunButtonAction({ ...event, action_tag: "select_static" }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: "{broken" }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: JSON.stringify({ ...value, bridge: "other" }) }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: JSON.stringify({ ...value, action: "rm -rf" }) }), null);
  assert.equal(parseRunButtonAction({ ...event, chat_id: "oc_other" }), null, "a value copied into another chat is rejected");
  for (const core of ["continue", "new", "stop", "stop_queue", "compact", "list", "status"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, core), `expected RUN_BUTTON_ACTIONS to include ${core}`);
  }
});

function handlerHarness({ owner = true, active = true } = {}) {
  const anchors = [];
  const synthetic = [];
  const notices = [];
  let clock = 1_000_000;
  const handle = createCardActionHandler({
    isOwner: async () => owner,
    isRunActive: () => active,
    sendAnchor: async (options) => { anchors.push(options); return { messageId: `om_anchor_${anchors.length}`, chatId: options.receiveId }; },
    enqueueSynthetic: (options) => synthetic.push(options),
    notify: async (chatId, text, replyTo) => notices.push({ chatId, text, replyTo }),
    now: () => clock,
  });
  const click = (action, extra = {}) => handle({
    event_id: `evt_${action}_${anchors.length}_${notices.length}_${synthetic.length}`,
    action_tag: "button",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "group", action }),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
    ...extra,
  });
  return { anchors, synthetic, notices, click, advance: (ms) => { clock += ms; } };
}

test("v0.10.44 card actions: buttons behave like the owner typing the command", async () => {
  const h = handlerHarness();
  await h.click("stop");
  assert.equal(h.anchors.length, 0, "control button dispatches directly without sending an anchor");
  assert.deepEqual(h.synthetic[0], {
    source: "card",
    targetRunMessageId: "om_run",
    anchor: { messageId: "synthetic_action_evt_stop_0_0_0", chatId: "oc_chat" },
    eventId: "evt_stop_0_0_0",
    replyToMessageId: "om_card",
    chatType: "group",
    senderOpenId: "ou_owner",
    senderUnionId: "",
    text: "/stop",
  });

  await h.click("continue");
  assert.equal(h.anchors[0].receiveIdType, "chat_id");
  assert.equal(h.anchors[0].receiveId, "oc_chat");
  assert.match(h.anchors[0].text, /继续/);
  await h.click("new");
  assert.deepEqual(h.synthetic.map((item) => item.text), ["/stop", "继续", "/new"]);

  await h.click("continue");
  assert.equal(h.synthetic.length, 3, "a second click within 10 minutes is ignored");
  h.advance(11 * 60_000);
  await h.click("continue");
  assert.equal(h.synthetic.length, 4);
});

test("v0.10.44 card actions: non-owner clicks and stale stop buttons never start work", async () => {
  const stranger = handlerHarness({ owner: false });
  await stranger.click("stop");
  assert.equal(stranger.anchors.length + stranger.synthetic.length + stranger.notices.length, 0);

  const stale = handlerHarness({ active: false });
  await stale.click("stop");
  assert.equal(stale.synthetic.length, 0, "stop on a finished run must not stop the next run");
  assert.deepEqual(stale.notices, [{ chatId: "oc_chat", text: "这个任务已经结束，无需停止。", replyTo: "om_card" }]);
  await stale.click("continue");
  assert.equal(stale.synthetic.length, 1, "continue does not require an active run");
});

function fakeRuntime(t, features) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-card-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lark = [];
  const enqueued = [];
  const texts = [];
  const runtime = {
    CONFIG: { features, stateDir: dir, eventKeys: [], ownerOpenId: "ou_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      return { code: 0, data: { message_id: `om_anchor_${lark.length}`, chat_id: data.receive_id.startsWith("oc_") ? data.receive_id : "oc_dm" } };
    },
    sendText: async (chatId, text, suffix, replyTo) => { texts.push({ chatId, text, replyTo }); },
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: { om_run: { messageId: "om_run" } } },
    shutdownCallbacks: new Set(),
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());
  return { controller, lark, enqueued, texts, runtime };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("v0.10.44 controller: card.action.trigger is routed end-to-end and never queued as a message", async (t) => {
  const { controller, lark, enqueued } = fakeRuntime(t, { cardButtons: true });
  const value = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" };
  assert.equal(controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_card", action_tag: "button", action_value: JSON.stringify(value), chat_id: "oc_chat", message_id: "om_card", operator_id: "ou_owner",
  }), true);
  await settle();
  assert.equal(lark.length, 0, "control button skips anchor send");
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].synthetic, true);
  assert.equal(enqueued[0].event_id, "synthetic_card_evt_card");
  assert.equal(enqueued[0].message_id, "synthetic_action_evt_card");
  assert.equal(enqueued[0].reply_to_message_id, "om_card");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/stop" });

  const off = fakeRuntime(t, { cardButtons: false });
  assert.equal(off.controller.routeSideEvent("card.action.trigger", { event_id: "x" }), true, "disabled features still swallow the event");
  await settle();
  assert.equal(off.lark.length + off.enqueued.length, 0);
});

test("v0.10.44 controller: bot menu clicks run the mapped command in the owner's DM", async (t) => {
  const { controller, lark, enqueued } = fakeRuntime(t, { botMenu: true });
  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu", event_key: "bridge_status", operator_open_id: "ou_owner", operator_union_id: "" });
  await settle();
  assert.equal(lark[0].data.receive_id, "ou_owner");
  assert.deepEqual(JSON.parse(lark[0].args[6]), { receive_id_type: "open_id" });
  assert.equal(enqueued[0].synthetic_source, "menu");
  assert.equal(enqueued[0].chat_type, "p2p");
  assert.equal(enqueued[0].chat_id, "oc_dm");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/status" });

  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu2", event_key: "unknown_key", operator_open_id: "ou_owner" });
  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu3", event_key: "bridge_stop", operator_open_id: "ou_stranger" });
  await settle();
  assert.equal(enqueued.length, 1);
  assert.deepEqual(Object.keys(BOT_MENU_ACTIONS).sort(), ["bridge_cron_list", "bridge_new", "bridge_status", "bridge_stop"]);
});
