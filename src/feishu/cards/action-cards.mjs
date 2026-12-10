import { idempotencyKey, markdownElements, noteMd } from "./primitives.mjs";
import { RUN_BUTTON_MARKER } from "./run-card-buttons.mjs";

const MAX_ACTION_CARD_BYTES = 28_000;
const MAX_SELECT_OPTIONS = 100;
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

function clipOptionText(text, max = 48) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// Preserved for backward compatibility with older cards that still carry a `[更多]` button.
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

function normalizeSwitchOptions({ switchOptions = [], switchIndexes = [] } = {}) {
  const seen = new Set();
  const normalized = [];

  if (Array.isArray(switchOptions) && switchOptions.length) {
    for (const raw of switchOptions) {
      const idx = Number(raw?.index);
      if (!Number.isInteger(idx) || idx < 1 || idx > 9999 || seen.has(idx)) continue;
      seen.add(idx);
      const title = clipOptionText(raw?.title || raw?.label || `会话 #${idx}`, 44);
      normalized.push({
        index: idx,
        current: Boolean(raw?.current),
        label: clipOptionText(`${idx}. ${title}`, 48),
      });
      if (normalized.length >= MAX_SELECT_OPTIONS) break;
    }
  } else if (Array.isArray(switchIndexes) && switchIndexes.length) {
    for (const raw of switchIndexes) {
      const idx = Number(raw);
      if (!Number.isInteger(idx) || idx < 1 || idx > 9999 || seen.has(idx)) continue;
      seen.add(idx);
      normalized.push({ index: idx, current: false, label: `${idx}. 会话 #${idx}` });
      if (normalized.length >= MAX_SELECT_OPTIONS) break;
    }
  }

  // Prefer excluding the already-active session so every option in the dropdown is actionable.
  const nonCurrent = normalized.filter((item) => !item.current);
  return nonCurrent.length ? nonCurrent : normalized;
}

// Session list card with a Card JSON 2.0 `select_static` dropdown covering all visible sessions (up to 100).
export function buildSessionListCard({
  markdownText,
  switchOptions = [],
  switchIndexes = [],
  chatId,
  chatType,
  sourceMessageId = "",
} = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;

  const allOptions = normalizeSwitchOptions({ switchOptions, switchIndexes });
  if (!allOptions.length) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `list_${Date.now()}` });
  const mdElements = markdownElements(text);
  const makeCard = (opts) => ({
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
        ...mdElements,
        {
          tag: "select_static",
          width: "fill",
          placeholder: { tag: "plain_text", content: `选择要切换的会话（共 ${opts.length} 个可切换）` },
          behaviors: [{
            type: "callback",
            value: { ...base, action: "switch_session" },
          }],
          options: opts.map((item) => ({
            text: { tag: "plain_text", content: item.label },
            value: String(item.index),
          })),
        },
      ],
    },
  });

  // Fit within Feishu's 28 KB card budget by gracefully trimming tail options if the list is huge.
  let limit = allOptions.length;
  while (limit > 0) {
    const candidate = makeCard(allOptions.slice(0, limit));
    if (withinByteBudget(candidate)) return candidate;
    limit = Math.floor(limit / 2);
  }
  return null;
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
