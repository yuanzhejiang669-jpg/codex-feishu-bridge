import { RUN_BUTTON_MARKER } from "./cards/run-card-buttons.mjs";

// Each button behaves exactly as if the owner had typed `text` into the chat.
export const RUN_BUTTON_ACTIONS = Object.freeze({
  stop: Object.freeze({ text: "/stop", anchor: "⏹ 停止当前任务（来自卡片按钮）" }),
  continue: Object.freeze({ text: "继续", anchor: "▶️ 继续（来自卡片按钮）" }),
  new: Object.freeze({ text: "/new", anchor: "🆕 新会话（来自卡片按钮）" }),
});

// Returns null for anything that is not one of our run-card buttons.
export function parseRunButtonAction(event) {
  if (String(event?.action_tag || "") !== "button") return null;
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
  if (!Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, action)) return null;
  const runMessageId = String(value.run_message_id || "");
  const chatId = String(value.chat_id || "");
  const chatType = String(value.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return null;
  if (event?.chat_id && String(event.chat_id) !== chatId) return null;
  return {
    action,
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
  log = () => {},
  now = () => Date.now(),
  dedupeWindowMs = 10 * 60_000,
} = {}) {
  const recent = new Map();

  function seenRecently(key) {
    const t = now();
    for (const [k, at] of recent) {
      if (t - at > dedupeWindowMs) recent.delete(k);
    }
    if (recent.has(key)) return true;
    recent.set(key, t);
    return false;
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
    if (seenRecently(`${parsed.runMessageId}:${parsed.action}`)) {
      log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action, runMessageId: parsed.runMessageId });
      return;
    }
    if (parsed.action === "stop" && !isRunActive(parsed.runMessageId)) {
      await notify(parsed.chatId, "这个任务已经结束，无需停止。", parsed.cardMessageId || parsed.runMessageId);
      return;
    }
    const spec = RUN_BUTTON_ACTIONS[parsed.action];
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: parsed.chatId,
      text: spec.anchor,
      dedupeKey: `card:${parsed.eventId || `${parsed.runMessageId}:${parsed.action}:${now()}`}`,
    });
    enqueueSynthetic({
      source: "card",
      anchor,
      chatType: parsed.chatType,
      senderOpenId: parsed.operatorOpenId,
      text: spec.text,
    });
    log("INFO", "card action dispatched", { eventId: parsed.eventId, action: parsed.action, anchorMessageId: anchor.messageId });
  };
}
