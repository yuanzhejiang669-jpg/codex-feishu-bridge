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
  buildSessionListCard,
} from "../src/feishu/cards/action-cards.mjs";
import {
  COMPACT_HINT_PERCENT,
  RUN_BUTTON_MARKER,
  runCardButtonElements,
} from "../src/feishu/cards/run-card-buttons.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ON = { features: { cardButtons: true } };

function buttonsOf(elements) {
  return elements
    .filter((el) => el.tag === "column_set")
    .flatMap((set) => set.columns.flatMap((column) => column.elements));
}

function rowButtonPairs(card) {
  return card.body.elements
    .filter((el) => el.tag === "column_set")
    .map((set) => set.columns.flatMap((col) => col.elements).map((btn) => `${btn.text.content}:${btn.behaviors[0].value.action}${btn.behaviors[0].value.arg ? `:${btn.behaviors[0].value.arg}` : ""}`));
}

test("v0.10.46 runCardButtonElements: contextual core buttons stay compact and smart-reveal compact/retry", () => {
  const baseEvent = { message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p" };

  // Running: stop + stop_queue
  const runningBtns = buttonsOf(runCardButtonElements({ terminal: "running", event: baseEvent }, ON))
    .map((b) => `${b.text.content}:${b.behaviors[0].value.action}`);
  assert.deepEqual(runningBtns, ["停止:stop", "停并清队列:stop_queue"]);

  // Done with low context (< 60%): no compact button
  const doneLow = buttonsOf(runCardButtonElements({
    terminal: "done",
    event: baseEvent,
    meta: { contextUsage: { percent: COMPACT_HINT_PERCENT - 1, usedTokens: 59000, contextWindow: 100000 } },
  }, ON)).map((b) => `${b.text.content}:${b.behaviors[0].value.action}`);
  assert.deepEqual(doneLow, ["继续:continue", "新会话:new", "更多:more"]);

  // Done with high context (>= 60%): smart compact button appears
  const doneHigh = buttonsOf(runCardButtonElements({
    terminal: "done",
    event: baseEvent,
    meta: { contextUsage: { percent: COMPACT_HINT_PERCENT, usedTokens: 60000, contextWindow: 100000 } },
  }, ON)).map((b) => `${b.text.content}:${b.behaviors[0].value.action}`);
  assert.deepEqual(doneHigh, ["继续:continue", "压缩:compact", "新会话:new", "更多:more"]);

  // Error / interrupted with retryable text -> retry button; without text -> fallback to continue
  for (const terminal of ["error", "interrupted"]) {
    const withRetry = buttonsOf(runCardButtonElements({ terminal, event: baseEvent, retryable: true }, ON))
      .map((b) => `${b.text.content}:${b.behaviors[0].value.action}`);
    assert.deepEqual(withRetry, ["重试:retry", "新会话:new", "更多:more"]);

    const withoutRetry = buttonsOf(runCardButtonElements({ terminal, event: baseEvent, retryable: false }, ON))
      .map((b) => `${b.text.content}:${b.behaviors[0].value.action}`);
    assert.deepEqual(withoutRetry, ["继续:continue", "新会话:new", "更多:more"]);
  }

  assert.ok(Buffer.byteLength(JSON.stringify(runCardButtonElements({
    terminal: "done",
    event: baseEvent,
    meta: { contextUsage: { percent: 85 } },
  }, ON))) < 1800);
});

test("v0.10.46 action-cards: quick actions panel prioritizes high-frequency actions, list switch caps at 5, delete validates spec", () => {
  const panel = buildQuickActionsCard({ chatId: "oc_chat", chatType: "p2p", runMessageId: "om_run" });
  assert.ok(panel);
  assert.equal(panel.header.title.content, "⚡ 快捷操作");
  assert.deepEqual(rowButtonPairs(panel), [
    ["会话列表:list", "压缩上下文:compact", "查看状态:status"],
    ["模型列表:model_list", "定时任务:cron_list", "清空重置:reset"],
    ["查看队列:queue", "清空队列:clear_queue", "全部帮助:help"],
  ]);
  assert.ok(Buffer.byteLength(JSON.stringify(panel), "utf8") < 4000);

  const listCard = buildSessionListCard({
    markdownText: "**会话列表**\n1. A\n2. B\n3. C\n4. D\n5. E\n6. F",
    switchIndexes: [1, 2, 2, 3, 4, 5, 6, 7],
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_list",
  });
  assert.ok(listCard);
  assert.deepEqual(rowButtonPairs(listCard), [[
    "切到 #1:switch_session:1",
    "切到 #2:switch_session:2",
    "切到 #3:switch_session:3",
    "切到 #4:switch_session:4",
    "切到 #5:switch_session:5",
  ]]);
  assert.equal(buildSessionListCard({ markdownText: "empty", switchIndexes: [], chatId: "oc_chat", chatType: "p2p" }), null);

  const delCard = buildDeleteConfirmCard({
    markdownText: "**删除确认**\n1. 会话A",
    confirmSpec: "1-3, 5",
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_del",
  });
  assert.ok(delCard);
  assert.equal(delCard.header.template, "orange");
  assert.deepEqual(rowButtonPairs(delCard), [["确认删除 1-3, 5:confirm_delete:1-3, 5"]]);
  assert.equal(buildDeleteConfirmCard({ markdownText: "x", confirmSpec: "1; rm -rf", chatId: "oc_chat", chatType: "p2p" }), null);
  assert.equal(buildDeleteConfirmCard({ markdownText: "x", confirmSpec: "abc", chatId: "oc_chat", chatType: "p2p" }), null);
});

test("v0.10.46 card-actions: validates special action args, debounces panel/read actions, and guards stop_queue/retry", async () => {
  const makeEvent = (action, extraVal = {}, extraEvt = {}) => ({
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

  // Arg validation
  assert.equal(parseRunButtonAction(makeEvent("switch_session", { arg: "3" }))?.arg, "3");
  assert.equal(parseRunButtonAction(makeEvent("switch_session", { arg: "0" })), null);
  assert.equal(parseRunButtonAction(makeEvent("switch_session", { arg: "1; /stop" })), null);
  assert.equal(parseRunButtonAction(makeEvent("confirm_delete", { arg: "1-4 6" }))?.arg, "1-4 6");
  assert.equal(parseRunButtonAction(makeEvent("confirm_delete", { arg: "all" })), null);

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

  // `more` opens quick panel directly (no anchor / no synthetic run) with 3s debounce
  await handle(makeEvent("more"));
  await handle(makeEvent("more"));
  assert.equal(panels.length, 1);
  assert.equal(anchors.length, 0);
  assert.equal(synthetic.length, 0);
  clock += 3_500;
  await handle(makeEvent("more"));
  assert.equal(panels.length, 2);

  // `stop_queue` blocked when run is inactive, works when active
  await handle(makeEvent("stop_queue"));
  assert.equal(notices.length, 1);
  assert.equal(synthetic.length, 0);
  active = true;
  clock += 11 * 60_000;
  await handle(makeEvent("stop_queue"));
  assert.equal(synthetic.at(-1).text, "/stop queue");

  // `retry` replays exact cached prompt; missing prompt notifies gracefully
  await handle(makeEvent("retry"));
  assert.equal(synthetic.at(-1).text, "请帮我重构登录模块");
  await handle(makeEvent("retry", { run_message_id: "om_missing" }));
  assert.match(notices.at(-1).text, /已过期|重发/);

  // `switch_session` dispatches `/switch 2` and allows re-click after 3s
  await handle(makeEvent("switch_session", { arg: "2" }));
  assert.equal(synthetic.at(-1).text, "/switch 2");
  clock += 3_500;
  await handle(makeEvent("switch_session", { arg: "2" }));
  assert.equal(synthetic.filter((s) => s.text === "/switch 2").length, 2);

  // `confirm_delete` dispatches `/confirm delete 1-3`
  await handle(makeEvent("confirm_delete", { arg: "1-3" }));
  assert.equal(synthetic.at(-1).text, "/confirm delete 1-3");
});

test("v0.10.46 controller: end-to-end LRU retry, quick actions panel, list/delete cards, and entrypoint line budget", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01046-"));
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

  // LRU prompt cache keeps latest 200 and isolates by chatId
  for (let i = 1; i <= 205; i += 1) {
    controller.rememberRunPrompt(`om_${i}`, "oc_chat", `prompt #${i}`);
  }
  assert.equal(controller.getRunPrompt("om_1", "oc_chat"), "");
  assert.equal(controller.getRunPrompt("om_205", "oc_chat"), "prompt #205");
  assert.equal(controller.getRunPrompt("om_205", "oc_other"), "");

  // Clicking `more` sends interactive quick actions card directly
  controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_more",
    action_tag: "button",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_205", chat_id: "oc_chat", chat_type: "p2p", action: "more" }),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(lark.length, 1);
  assert.equal(lark[0].data.msg_type, "interactive");
  assert.equal(enqueued.length, 0);

  // Clicking `retry` replays remembered prompt
  controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_retry",
    action_tag: "button",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_205", chat_id: "oc_chat", chat_type: "p2p", action: "retry" }),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(enqueued.length, 1);
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "prompt #205" });

  // Session list & delete preview cards send when enabled
  const listSent = await controller.sendSessionListCard({
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_src_1",
    markdownText: "**列表**\n1. 会话A",
    switchIndexes: [1],
  });
  const delSent = await controller.sendDeletePreviewCard({
    chatId: "oc_chat",
    chatType: "p2p",
    sourceMessageId: "om_src_2",
    markdownText: "**删除确认**\n1. 会话A",
    confirmSpec: "1",
  });
  assert.equal(listSent, true);
  assert.equal(delSent, true);

  // T-018 guardrail: entrypoint stays <= 1500 lines
  const entryLines = fs.readFileSync(path.join(ROOT, "codex-feishu-bridge.mjs"), "utf8").split(/\r?\n/).length;
  assert.ok(entryLines <= 1500, `codex-feishu-bridge.mjs must stay <= 1500 lines, got ${entryLines}`);
});
