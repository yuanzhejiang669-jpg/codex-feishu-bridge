import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import {
  buildDeleteConfirmCard,
  buildQuickActionsCard,
  buildResetConfirmCard,
  buildSessionListCard,
} from "../src/feishu/cards/action-cards.mjs";
import {
  RUN_BUTTON_MARKER,
  runCardButtonElements,
} from "../src/feishu/cards/run-card-buttons.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ON = { features: { cardButtons: true } };

function rowPairs(elements) {
  return elements
    .filter((el) => el.tag === "column_set")
    .map((set) => set.columns.flatMap((col) => col.elements).map((btn) => `${btn.text.content}:${btn.behaviors[0].value.action}${btn.behaviors[0].value.arg ? `:${btn.behaviors[0].value.arg}` : ""}`));
}

test("v0.10.49 runCardButtonElements: mobile-safe 3-column equal-width grid with provider_list replacing reset (<=4 chars)", () => {
  const baseEvent = { message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p" };

  const runningRows = runCardButtonElements({ terminal: "running", event: baseEvent }, ON);
  assert.deepEqual(rowPairs(runningRows), [[
    "停止:stop",
    "只清队列:clear_queue",
    "停并清空:stop_queue",
  ]]);

  const doneRows = runCardButtonElements({ terminal: "done", event: baseEvent }, ON);
  assert.deepEqual(rowPairs(doneRows), [
    ["继续:continue", "新会话:new", "会话列表:list"],
    ["压缩:compact", "模型列表:model_list", "渠道列表:provider_list"],
    ["查看状态:status", "定时任务:cron_list", "命令帮助:help"],
  ]);

  for (const terminal of ["error", "interrupted"]) {
    assert.deepEqual(rowPairs(runCardButtonElements({ terminal, event: baseEvent, retryable: true }, ON)), [
      ["重试:retry", "新会话:new", "会话列表:list"],
      ["压缩:compact", "模型列表:model_list", "渠道列表:provider_list"],
      ["查看状态:status", "定时任务:cron_list", "命令帮助:help"],
    ]);
    assert.deepEqual(rowPairs(runCardButtonElements({ terminal, event: baseEvent, retryable: false }, ON)), [
      ["继续:continue", "新会话:new", "会话列表:list"],
      ["压缩:compact", "模型列表:model_list", "渠道列表:provider_list"],
      ["查看状态:status", "定时任务:cron_list", "命令帮助:help"],
    ]);
  }

  for (const rows of [runningRows, doneRows]) {
    for (const set of rows) {
      assert.equal(set.columns.length, 3, "each row must have exactly 3 columns for mobile readability");
      for (const col of set.columns) {
        assert.equal(col.width, "weighted");
        assert.equal(col.weight, 1);
        const btn = col.elements[0];
        assert.equal(btn.width, "fill");
        assert.ok(btn.text.content.length <= 4, `label "${btn.text.content}" exceeds 4 chars and risks mobile ellipsis`);
      }
    }
  }
  assert.ok(Buffer.byteLength(JSON.stringify(doneRows)) < 3600);
});

test("v0.10.47 action-cards: /list renders select_static dropdown covering all non-current sessions, and delete validates spec", () => {
  const panel = buildQuickActionsCard({ chatId: "oc_chat", chatType: "p2p", runMessageId: "om_run" });
  assert.ok(panel, "legacy More quick actions card stays available for older cards in chat history");

  const listCard = buildSessionListCard({
    markdownText: "**会话列表**\n1. 当前会话\n2. 查额度\n3. 写作业\n4. 新会话\n5. 飞书归档\n6. 新的\n7. 周报\n8. 随便聊聊",
    switchOptions: [
      { index: 1, title: "当前会话", current: true },
      { index: 2, title: "查额度", current: false },
      { index: 3, title: "写作业", current: false },
      { index: 4, title: "新会话", current: false },
      { index: 5, title: "飞书归档", current: false },
      { index: 6, title: "新的", current: false },
      { index: 7, title: "周报", current: false },
      { index: 8, title: "随便聊聊", current: false },
    ],
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_list",
  });
  assert.ok(listCard);
  const selectEl = listCard.body.elements.find((el) => el.tag === "select_static");
  assert.ok(selectEl, "expected select_static dropdown in session list card");
  assert.equal(selectEl.width, "fill");
  assert.equal(selectEl.behaviors[0].value.action, "switch_session");
  assert.deepEqual(selectEl.options.map((o) => o.value), ["2", "3", "4", "5", "6", "7", "8"]);
  assert.equal(selectEl.options[0].text.content, "2. 查额度");
  assert.equal(selectEl.options[5].text.content, "7. 周报");
  assert.equal(buildSessionListCard({ markdownText: "empty", switchOptions: [], chatId: "oc_chat", chatType: "p2p" }), null);

  const delCard = buildDeleteConfirmCard({
    markdownText: "**删除确认**\n1. 会话A",
    confirmSpec: "1-3, 5",
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_del",
  });
  assert.ok(delCard);
  assert.equal(delCard.header.template, "orange");
  assert.deepEqual(rowPairs(delCard.body.elements), [["确认删除 1-3, 5:confirm_delete:1-3, 5"]]);
  assert.equal(buildDeleteConfirmCard({ markdownText: "x", confirmSpec: "1; rm -rf", chatId: "oc_chat", chatType: "p2p" }), null);
  assert.equal(buildDeleteConfirmCard({ markdownText: "x", confirmSpec: "abc", chatId: "oc_chat", chatType: "p2p" }), null);
});

test("v0.10.59 quick actions use three equal mobile columns and require a chat-bound reset confirmation", async () => {
  const panel = buildQuickActionsCard({ chatId: "oc_chat", chatType: "p2p", runMessageId: "om_run" });
  const rows = panel.body.elements.filter((e) => e.tag === "column_set");
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.columns.length, 3);
    for (const column of row.columns) {
      assert.equal(column.width, "weighted");
      assert.equal(column.weight, 1);
      assert.ok(column.elements[0].text.content.length <= 4);
    }
  }
  const actions = rows.flatMap((row) => row.columns.map((c) => c.elements[0])).map((b) => b.behaviors[0].value.action);
  assert.ok(actions.includes("stop"));
  assert.ok(actions.includes("provider_list"));
  assert.equal(rows.flatMap((r) => r.columns).flatMap((c) => c.elements).find((b) => b.text.content === "清空重置").type, "danger");
  const confirm = buildResetConfirmCard({ chatId: "oc_chat", chatType: "p2p", runMessageId: "om_run" });
  assert.match(confirm.header.title.content, /确认清空当前会话上下文/);
  assert.deepEqual(confirm.body.elements[0].columns.map((c) => c.elements[0].behaviors[0].value.action), ["reset_confirm", "reset_cancel"]);

  let now = 100;
  const sent = [];
  const handle = createCardActionHandler({ isOwner: async () => true, isRunActive: () => false,
    sendAnchor: async () => ({ messageId: "synthetic", chatId: "oc_chat" }), enqueueSynthetic: (v) => sent.push(v),
    notify: async () => {}, sendResetConfirmCard: async () => true, now: () => now });
  const event = (action, chatId = "oc_chat") => ({ action_tag: "button", action_value: { bridge: RUN_BUTTON_MARKER, action, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p" }, chat_id: chatId, operator_id: "ou_owner", event_id: action });
  await handle(event("reset_request"));
  await handle(event("reset_confirm", "oc_other"));
  assert.equal(sent.length, 0);
  await handle(event("reset_confirm"));
  assert.equal(sent.at(-1).text, "/reset");
  await handle(event("reset_request"));
  now += 121_000;
  await handle(event("reset_confirm"));
  assert.equal(sent.length, 1);
});

test("v0.10.47 card-actions: parses select_static option for switch_session, guards stop_queue/retry, and short-debounces clear_queue", async () => {
  const makeButtonEvent = (action, extraVal = {}, extraEvt = {}) => ({
    event_id: `evt_${Math.random()}`,
    action_tag: "button",
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      run_message_id: "om_run",
      chat_id: "oc_chat",
      chat_type: "p2p",
      action,
      ...extraVal,
    }),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
    ...extraEvt,
  });

  const makeSelectEvent = (option, action = "switch_session") => ({
    event_id: `evt_sel_${Math.random()}`,
    action_tag: "select_static",
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      run_message_id: "om_list",
      chat_id: "oc_chat",
      chat_type: "p2p",
      action,
    }),
    option,
    chat_id: "oc_chat",
    message_id: "om_list_card",
    operator_id: "ou_owner",
  });

  // select_static parsing & strict validation
  assert.equal(parseRunButtonAction(makeSelectEvent("7"))?.arg, "7");
  assert.equal(parseRunButtonAction(makeSelectEvent("0")), null);
  assert.equal(parseRunButtonAction(makeSelectEvent("7; /stop")), null);
  assert.equal(parseRunButtonAction(makeSelectEvent("7", "stop")), null, "select_static only allowed for switch_session");
  assert.equal(parseRunButtonAction(makeButtonEvent("confirm_delete", { arg: "1-4 6" }))?.arg, "1-4 6");
  assert.equal(parseRunButtonAction(makeButtonEvent("confirm_delete", { arg: "all" })), null);

  let clock = 1_000_000;
  let active = false;
  const panels = [];
  const anchors = [];
  const synthetic = [];
  const notices = [];
  const prompts = new Map([["om_run", "请帮我重构登录模块"]]);

  const handle = createCardActionHandler({
    isOwner: async () => true,
    isRunActive: () => active,
    sendAnchor: async (opts) => { anchors.push(opts); return { messageId: `om_a_${anchors.length}`, chatId: opts.receiveId }; },
    enqueueSynthetic: (opts) => synthetic.push(opts),
    notify: async (chatId, text, replyTo) => notices.push({ chatId, text, replyTo }),
    sendQuickActionsPanel: async (opts) => { panels.push(opts); return true; },
    getRunPrompt: (runId, chatId) => (chatId === "oc_chat" ? prompts.get(runId) || "" : ""),
    now: () => clock,
  });

  // Dropdown selection triggers `/switch 8`
  await handle(makeSelectEvent("8"));
  assert.equal(synthetic.at(-1).text, "/switch 8");
  clock += 3_500;
  await handle(makeSelectEvent("7"));
  assert.equal(synthetic.at(-1).text, "/switch 7");

  // `clear_queue` works anytime with 3s debounce (never stops current run)
  await handle(makeButtonEvent("clear_queue"));
  assert.equal(synthetic.at(-1).text, "/clearqueue");
  clock += 3_500;
  await handle(makeButtonEvent("clear_queue"));
  assert.equal(synthetic.filter((s) => s.text === "/clearqueue").length, 2);

  // `stop_queue` blocked when inactive, allowed when active
  await handle(makeButtonEvent("stop_queue"));
  assert.equal(notices.length, 1);
  active = true;
  clock += 11 * 60_000;
  await handle(makeButtonEvent("stop_queue"));
  assert.equal(synthetic.at(-1).text, "/stop queue");

  // `retry` replays cached prompt; missing prompt notifies gracefully
  await handle(makeButtonEvent("retry"));
  assert.equal(synthetic.at(-1).text, "请帮我重构登录模块");
  await handle(makeButtonEvent("retry", { run_message_id: "om_missing" }));
  assert.match(notices.at(-1).text, /已过期|重发/);

  // Legacy `more` on historical cards still opens quick panel
  await handle(makeButtonEvent("more"));
  assert.equal(panels.length, 1);

  // `provider_list` dispatches `/provider list` with 3s debounce; legacy `reset` stays compatible
  await handle(makeButtonEvent("provider_list"));
  assert.equal(synthetic.at(-1).text, "/provider list");
  clock += 3_500;
  await handle(makeButtonEvent("provider_list"));
  assert.equal(synthetic.filter((s) => s.text === "/provider list").length, 2);
  await handle(makeButtonEvent("reset"));
  assert.equal(synthetic.at(-1).text, "/reset");

  // `confirm_delete` dispatches `/confirm delete 1-3`
  await handle(makeButtonEvent("confirm_delete", { arg: "1-3" }));
  assert.equal(synthetic.at(-1).text, "/confirm delete 1-3");
});

test("v0.10.47 controller: end-to-end select_static switch, LRU retry, list/delete cards, and entrypoint line budget", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01047-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lark = [];
  const enqueued = [];
  const runtime = {
    CONFIG: { features: { cardButtons: true }, stateDir: dir, eventKeys: [], ownerOpenId: "ou_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      return { code: 0, data: { message_id: `om_msg_${lark.length}`, chat_id: data.receive_id } };
    },
    sendText: async () => {},
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());

  // Keep only the current retry per chat without global cross-chat eviction.
  for (let i = 1; i <= 205; i += 1) {
    controller.rememberRunPrompt(`om_${i}`, "oc_chat", `prompt #${i}`);
  }
  for (let i = 1; i <= 205; i++) controller.rememberRunPrompt("om_other_" + i, "oc_" + i, "other");
  assert.equal(controller.getRunPrompt("om_1", "oc_chat"), "");
  assert.equal(controller.getRunPrompt("om_204", "oc_chat"), "");
  assert.equal(controller.getRunPrompt("om_205", "oc_chat"), "prompt #205");
  assert.equal(controller.getRunPrompt("om_205", "oc_other"), "");

  // A list generated on this Bot binds the ordinal to that exact session.
  await controller.sendSessionListCard({
    chatId: "oc_chat", chatType: "p2p", sourceMessageId: "om_list",
    markdownText: "8. 会话", switchOptions: [{ index: 8, title: "会话", target: "a0d4ef67" }],
  });
  controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_sel_8",
    action_tag: "select_static",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_list", chat_id: "oc_chat", chat_type: "p2p", action: "switch_session" }),
    option: "8",
    chat_id: "oc_chat",
    message_id: "om_list_card",
    operator_id: "ou_owner",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(enqueued.length, 1);
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/switch a0d4ef67" });

  // Session list card uses select_static dropdown
  const listSent = await controller.sendSessionListCard({
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_src_1",
    markdownText: "**列表**\n1. 会话A\n2. 会话B",
    switchOptions: [
      { index: 1, title: "会话A", current: true, target: "a1234567" },
      { index: 2, title: "会话B", current: false, target: "b1234567" },
    ],
  });
  assert.equal(listSent, true);
  const sentCard = JSON.parse(lark.at(-1).data.content);
  assert.ok(sentCard.body.elements.some((el) => el.tag === "select_static"));

  controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_old_list", action_tag: "select_static",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_list", chat_id: "oc_chat", chat_type: "p2p", action: "switch_session" }),
    option: "2", chat_id: "oc_chat", message_id: "om_list_card", operator_id: "ou_owner",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(enqueued.length, 1, "stale card cannot switch to another list's session");

  // Delete preview card sends cleanly
  const delSent = await controller.sendDeletePreviewCard({
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_src_2",
    markdownText: "**删除确认**\n1. 会话A",
    confirmSpec: "1",
  });
  assert.equal(delSent, true);

  // T-018 guardrail: entrypoint stays <= 1500 lines
  const entryLines = fs.readFileSync(path.join(ROOT, "codex-feishu-bridge.mjs"), "utf8").split(/\r?\n/).length;
  assert.ok(entryLines <= 1500, `codex-feishu-bridge.mjs must stay <= 1500 lines, got ${entryLines}`);
});
