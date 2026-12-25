import { findDeepKey } from "../utils/json.mjs";

export function eventTypeOf(event) {
  return String(
    event?.event_type
      || event?.type
      || event?.header?.event_type
      || event?.event?.event_type
      || findDeepKey(event, "event_type")
      || "",
  ).trim();
}

export function eventIdOf(event) {
  return String(
    event?.event_id
      || event?.header?.event_id
      || event?.event?.event_id
      || findDeepKey(event, "event_id")
      || "",
  ).trim();
}

export function messageIdOf(event) {
  return String(
    event?.message_id
      || event?.event?.message_id
      || event?.message?.message_id
      || event?.event?.message?.message_id
      || findDeepKey(event, "message_id")
      || findDeepKey(event, "messageId")
      || event?.id
      || "",
  ).trim();
}

export function chatIdOf(event) {
  return String(
    event?.chat_id
      || event?.event?.chat_id
      || event?.message?.chat_id
      || event?.event?.message?.chat_id
      || findDeepKey(event, "chat_id")
      || findDeepKey(event, "chatId")
      || "",
  ).trim();
}

// im.message.receive_v1 can be redelivered with a different event_id.
// Card clicks, recalls, menus and synthetic inputs are independent events
// even when they all refer to the same Feishu message.
export function deliveryKey(event, eventKey = "", messageId = messageIdOf(event)) {
  const received = eventKey ? eventKey === "im.message.receive_v1" : !event?.synthetic && !isRecallEvent(event);
  return received && messageId ? "im:" + messageId : eventIdOf(event) || messageId;
}

export function messageTypeOf(event) {
  return String(
    event?.message_type
      || event?.msg_type
      || event?.event?.message?.message_type
      || event?.event?.message?.msg_type
      || event?.message?.message_type
      || event?.message?.msg_type
      || "",
  ).trim().toLowerCase();
}

export function messageContentOf(event) {
  const value = event?.content
    ?? event?.event?.message?.content
    ?? event?.message?.content
    ?? "";
  return value == null ? "" : value;
}

export function isRecallEvent(event) {
  const type = eventTypeOf(event);
  return type === "im.message.recalled_v1" || Boolean(event?.recall_time || event?.event?.recall_time);
}
