import { DELETE_CONFIRM_ARG_PATTERN, SWITCH_SESSION_ARG_PATTERN } from "./cards/action-cards.mjs";
import { RUN_BUTTON_MARKER } from "./cards/run-card-buttons.mjs";

// Each static button behaves as if the owner had typed `text` into the chat.
export const RUN_BUTTON_ACTIONS = Object.freeze({
  stop: Object.freeze({ text: "/stop", anchor: "⏹ 停止当前任务（来自卡片按钮）", requireActive: true }),
  stop_queue: Object.freeze({ text: "/stop queue", anchor: "⏹ 停止当前任务并清空本聊天队列（来自卡片按钮）", requireActive: true }),
  continue: Object.freeze({ text: "继续", anchor: "▶️ 继续（来自卡片按钮）" }),
  new: Object.freeze({ text: "/new", anchor: "🆕 新会话（来自卡片按钮）" }),
  compact: Object.freeze({ text: "/compact", anchor: "🗜️ 压缩上下文（来自卡片按钮）" }),
  list: Object.freeze({ text: "/list", anchor: "📋 会话列表（来自卡片按钮）", shortDebounce: true }),
  status: Object.freeze({ text: "/status", anchor: "ℹ️ 查看状态（来自卡片按钮）", shortDebounce: true }),
  model_list: Object.freeze({ text: "/model list", anchor: "🤖 模型列表（来自卡片按钮）", shortDebounce: true }),
  provider_list: Object.freeze({ text: "/provider list", anchor: "🔌 渠道列表（来自卡片按钮）", shortDebounce: true }),
  cron_list: Object.freeze({ text: "/cron list", anchor: "⏰ 定时任务列表（来自卡片按钮）", shortDebounce: true }),
  reset: Object.freeze({ text: "/reset", anchor: "🔄 清空当前会话上下文（来自卡片按钮）" }),
  queue: Object.freeze({ text: "/queue", anchor: "📥 查看等待队列（来自卡片按钮）", shortDebounce: true }),
  clear_queue: Object.freeze({ text: "/clearqueue", anchor: "🧹 清空本聊天等待队列（来自卡片按钮）", shortDebounce: true }),
  help: Object.freeze({ text: "/help", anchor: "❓ 全部命令帮助（来自卡片按钮）", shortDebounce: true }),
});

export const SPECIAL_CARD_ACTIONS = Object.freeze(["more", "retry", "switch_session", "confirm_delete"]);

function validateSpecialActionArg(action, rawArg) {
  const arg = String(rawArg ?? "").trim();
  if (action === "switch_session") {
    return SWITCH_SESSION_ARG_PATTERN.test(arg) ? arg : null;
  }
  if (action === "confirm_delete") {
    return DELETE_CONFIRM_ARG_PATTERN.test(arg) && /\d/.test(arg) ? arg : null;
  }
  return "";
}

// Returns null for anything that is not one of our bridge interactive card controls.
export function parseRunButtonAction(event) {
  const actionTag = String(event?.action_tag || "");
  if (actionTag !== "button" && actionTag !== "select_static") return null;
  let value = event?.action_value;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || value.bridge !== RUN_BUTTON_MARKER) return null;
  const action = String(value.action || "");
  if (actionTag === "select_static" && action !== "switch_session") return null;
  const isStatic = Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, action);
  const isSpecial = SPECIAL_CARD_ACTIONS.includes(action);
  if (!isStatic && !isSpecial) return null;

  let arg = "";
  if (isSpecial) {
    const rawArg = actionTag === "select_static" ? (event?.option ?? value.arg) : value.arg;
    const validated = validateSpecialActionArg(action, rawArg);
    if (validated === null) return null;
    arg = validated;
  }

  const runMessageId = String(value.run_message_id || "");
  const chatId = String(value.chat_id || "");
  const chatType = String(value.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return null;
  if (event?.chat_id && String(event.chat_id) !== chatId) return null;
  return {
    action,
    ...(arg ? { arg } : {}),
    runMessageId,
    chatId,
    chatType,
    cardMessageId: String(event?.message_id || ""),
    operatorOpenId: String(event?.operator_id || ""),
    eventId: String(event?.event_id || ""),
  };
}

export function createCardActionHandler({
  isOwner,
  isRunActive,
  sendAnchor,
  enqueueSynthetic,
  notify,
  sendQuickActionsPanel = null,
  getRunPrompt = null,
  log = () => {},
  now = () => Date.now(),
  dedupeWindowMs = 10 * 60_000,
  shortDebounceMs = 3_000,
} = {}) {
  const recent = new Map();

  function seenRecently(key, windowMs) {
    const t = now();
    for (const [k, entry] of recent) {
      if (t - entry.at > entry.windowMs) recent.delete(k);
    }
    const existing = recent.get(key);
    if (existing && t - existing.at <= existing.windowMs) return true;
    recent.set(key, { at: t, windowMs });
    return false;
  }

  async function dispatchSynthetic(parsed, { text, anchorText }) {
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: parsed.chatId,
      text: anchorText,
      dedupeKey: `card:${parsed.eventId || `${parsed.runMessageId}:${parsed.action}:${parsed.arg || ""}:${now()}`}`,
    });
    enqueueSynthetic({
      source: "card",
      anchor,
      chatType: parsed.chatType,
      senderOpenId: parsed.operatorOpenId,
      text,
    });
    log("INFO", "card action dispatched", {
      eventId: parsed.eventId,
      action: parsed.action,
      ...(parsed.arg ? { arg: parsed.arg } : {}),
      anchorMessageId: anchor.messageId,
    });
  }

  return async function handleCardAction(event) {
    const parsed = parseRunButtonAction(event);
    if (!parsed) {
      log("INFO", "card action ignored: not a bridge run button", { eventId: event?.event_id, actionTag: event?.action_tag });
      return;
    }
    if (!(await isOwner({ openId: parsed.operatorOpenId }))) {
      log("WARN", "card action rejected: operator is not the bot owner", { eventId: parsed.eventId, operator: parsed.operatorOpenId });
      return;
    }

    if (parsed.action === "more") {
      const key = `more:${parsed.chatId}:${parsed.cardMessageId || parsed.runMessageId}`;
      if (seenRecently(key, shortDebounceMs)) {
        log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action });
        return;
      }
      if (typeof sendQuickActionsPanel === "function") {
        const sent = await sendQuickActionsPanel({
          chatId: parsed.chatId,
          chatType: parsed.chatType,
          runMessageId: parsed.runMessageId,
          eventId: parsed.eventId,
        });
        if (sent === false) {
          await notify(parsed.chatId, "快捷操作卡片发送失败，可直接发送 /help 查看全部命令。", parsed.cardMessageId || parsed.runMessageId);
        }
      }
      return;
    }

    const staticSpec = Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, parsed.action)
      ? RUN_BUTTON_ACTIONS[parsed.action]
      : null;
    const useShortDebounce = Boolean(staticSpec?.shortDebounce || parsed.action === "switch_session");
    const dedupeKey = `${parsed.runMessageId}:${parsed.action}${parsed.arg ? `:${parsed.arg}` : ""}`;
    if (seenRecently(dedupeKey, useShortDebounce ? shortDebounceMs : dedupeWindowMs)) {
      log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action, runMessageId: parsed.runMessageId });
      return;
    }

    if (staticSpec?.requireActive && !isRunActive(parsed.runMessageId)) {
      await notify(parsed.chatId, "这个任务已经结束，无需停止。", parsed.cardMessageId || parsed.runMessageId);
      return;
    }

    if (parsed.action === "retry") {
      const promptText = String((typeof getRunPrompt === "function" ? getRunPrompt(parsed.runMessageId, parsed.chatId) : "") || "").trim();
      if (!promptText) {
        await notify(parsed.chatId, "这条消息的原始内容已过期或仅包含附件，请直接重发。", parsed.cardMessageId || parsed.runMessageId);
        return;
      }
      await dispatchSynthetic(parsed, { text: promptText, anchorText: "🔄 重试上一条消息（来自卡片按钮）" });
      return;
    }

    if (parsed.action === "switch_session") {
      await dispatchSynthetic(parsed, {
        text: `/switch ${parsed.arg}`,
        anchorText: `🔀 切换到会话 #${parsed.arg}（来自卡片按钮）`,
      });
      return;
    }

    if (parsed.action === "confirm_delete") {
      await dispatchSynthetic(parsed, {
        text: `/confirm delete ${parsed.arg}`,
        anchorText: `🗑️ 确认删除会话 ${parsed.arg}（来自卡片按钮）`,
      });
      return;
    }

    await dispatchSynthetic(parsed, { text: staticSpec.text, anchorText: staticSpec.anchor });
  };
}
