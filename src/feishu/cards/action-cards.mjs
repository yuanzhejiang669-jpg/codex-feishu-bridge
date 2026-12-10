import { idempotencyKey, markdownElements, noteMd } from "./primitives.mjs";
import { RUN_BUTTON_MARKER } from "./run-card-buttons.mjs";

const MAX_ACTION_CARD_BYTES = 28_000;
const VALID_CHAT_TYPES = new Set(["p2p", "group"]);
export const DELETE_CONFIRM_ARG_PATTERN = /^[0-9,\-\s]{1,64}$/;
export const SWITCH_SESSION_ARG_PATTERN = /^[1-9]\d{0,3}$/;

function buttonColumn(label, type, value) {
  return {
    tag: "column",
    width: "auto",
    elements: [
      {
        tag: "button",
        text: { tag: "plain_text", content: label },
        type,
        size: "small",
        behaviors: [{ type: "callback", value }],
      },
    ],
  };
}

function buttonRow(buttons) {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    columns: buttons.map(([label, type, value]) => buttonColumn(label, type, value)),
  };
}

function baseValue({ chatId, chatType, runMessageId }) {
  return {
    bridge: RUN_BUTTON_MARKER,
    v: 1,
    run_message_id: String(runMessageId || `card_${Date.now()}`),
    chat_id: String(chatId || ""),
    chat_type: String(chatType || ""),
  };
}

function withinByteBudget(card) {
  return Buffer.byteLength(JSON.stringify(card), "utf8") <= MAX_ACTION_CARD_BYTES;
}

// Prioritized "More" Quick Actions panel card:
// Row 1 (most frequent): Session list / Compact / Status
// Row 2 (common):        Model list / Cron list / Reset
// Row 3 (queue & help):  Queue / Clear queue / Help
export function buildQuickActionsCard({ chatId, chatType, runMessageId = "" } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType)) return null;
  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: runMessageId || `panel_${Date.now()}` });
  const card = {
    schema: "2.0",
    config: {
      summary: { content: "⚡ 快捷操作" },
    },
    header: {
      title: { tag: "plain_text", content: "⚡ 快捷操作" },
      template: "blue",
    },
    body: {
      elements: [
        buttonRow([
          ["会话列表", "primary_filled", { ...base, action: "list" }],
          ["压缩上下文", "default", { ...base, action: "compact" }],
          ["查看状态", "default", { ...base, action: "status" }],
        ]),
        buttonRow([
          ["模型列表", "default", { ...base, action: "model_list" }],
          ["定时任务", "default", { ...base, action: "cron_list" }],
          ["清空重置", "default", { ...base, action: "reset" }],
        ]),
        buttonRow([
          ["查看队列", "default", { ...base, action: "queue" }],
          ["清空队列", "default", { ...base, action: "clear_queue" }],
          ["全部帮助", "default", { ...base, action: "help" }],
        ]),
        noteMd("带参数命令需手动输入：/switch <序号> · /delete <区间> · /steer <补充> · /cron add <时间> <提示词>"),
      ],
    },
  };
  return withinByteBudget(card) ? card : null;
}

// Session list card with one-tap switch buttons for up to the first 5 visible sessions.
export function buildSessionListCard({ markdownText, switchIndexes = [], chatId, chatType, sourceMessageId = "" } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;

  const uniqueIndexes = [];
  for (const raw of Array.isArray(switchIndexes) ? switchIndexes : []) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 9999) continue;
    if (!uniqueIndexes.includes(n)) uniqueIndexes.push(n);
    if (uniqueIndexes.length >= 5) break;
  }
  if (!uniqueIndexes.length) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `list_${Date.now()}` });
  const card = {
    schema: "2.0",
    config: {
      summary: { content: "📋 会话列表" },
    },
    header: {
      title: { tag: "plain_text", content: "📋 会话列表" },
      template: "default",
    },
    body: {
      elements: [
        ...markdownElements(text),
        noteMd("快捷切换最近会话（点击等同发送 /switch <序号>）："),
        buttonRow(uniqueIndexes.map((idx) => [
          `切到 #${idx}`,
          "default",
          { ...base, action: "switch_session", arg: String(idx) },
        ])),
      ],
    },
  };
  return withinByteBudget(card) ? card : null;
}

// Delete preview warning card with a red one-tap confirmation button.
export function buildDeleteConfirmCard({ markdownText, confirmSpec, chatId, chatType, sourceMessageId = "" } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  const spec = String(confirmSpec ?? "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;
  if (!spec || !DELETE_CONFIRM_ARG_PATTERN.test(spec) || !/\d/.test(spec)) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `del_${Date.now()}` });
  const labelSpec = spec.length > 18 ? `${spec.slice(0, 18)}…` : spec;
  const card = {
    schema: "2.0",
    config: {
      summary: { content: `⚠️ 删除会话确认（${labelSpec}）` },
    },
    header: {
      title: { tag: "plain_text", content: "⚠️ 删除会话确认" },
      template: "orange",
    },
    body: {
      elements: [
        ...markdownElements(text),
        buttonRow([
          [`确认删除 ${labelSpec}`, "danger", { ...base, action: "confirm_delete", arg: spec }],
        ]),
      ],
    },
  };
  return withinByteBudget(card) ? card : null;
}

export async function sendInteractiveCard(larkJsonWithData, { chatId, card, dedupeKey = "", log = () => {} } = {}) {
  if (!larkJsonWithData || !chatId || !card) return false;
  try {
    await larkJsonWithData(
      ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: "chat_id" })],
      {
        receive_id: chatId,
        msg_type: "interactive",
        content: JSON.stringify(card),
        uuid: idempotencyKey(String(dedupeKey || `${chatId}:${Date.now()}`), "action-card"),
      },
    );
    return true;
  } catch (error) {
    log("WARN", "interactive action card send failed", {
      chatId,
      error: String(error?.message || error).slice(0, 400),
    });
    return false;
  }
}
