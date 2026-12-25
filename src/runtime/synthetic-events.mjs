import { randomUUID } from "node:crypto";
import { idempotencyKey } from "../feishu/cards/primitives.mjs";
import { findDeepKey } from "../utils/json.mjs";

export const SYNTHETIC_SOURCES = Object.freeze(["card", "cron", "doc_comment", "menu"]);

// Every synthetic run needs a REAL Feishu message as its anchor: handleEvent, ManagedCard,
// dedupe locks, active-runs.json and replies are all keyed by message_id.
// receiveIdType "chat_id" posts into an existing chat; "open_id" posts into the bot's DM with that user.
export async function sendAnchorMessage(larkJsonWithData, { receiveIdType, receiveId, text, dedupeKey = "" } = {}) {
  if (!["chat_id", "open_id"].includes(receiveIdType)) throw new Error(`unsupported receive_id_type: ${receiveIdType}`);
  const target = String(receiveId || "").trim();
  if (!target) throw new Error("anchor receiveId is empty");
  const body = String(text || "").trim().slice(0, 500) || "…";
  const result = await larkJsonWithData(
    ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: receiveIdType })],
    {
      receive_id: target,
      msg_type: "text",
      content: JSON.stringify({ text: body }),
      uuid: idempotencyKey(String(dedupeKey || `${receiveIdType}:${target}:${Date.now()}`), "synthetic-anchor"),
    },
  );
  const messageId = String(findDeepKey(result, "message_id") || "").trim();
  const chatId = String(findDeepKey(result, "chat_id") || "").trim();
  if (!messageId.startsWith("om_")) throw new Error(`anchor message_id missing: ${JSON.stringify(result).slice(0, 300)}`);
  if (!chatId.startsWith("oc_")) throw new Error(`anchor chat_id missing: ${JSON.stringify(result).slice(0, 300)}`);
  return { messageId, chatId };
}

// The returned object looks like a plain-text im.message.receive_v1 event from the owner.
// `synthetic: true` makes handleEvent skip enrichEvent (which would overwrite content with the anchor text).
export function buildSyntheticEvent({ source, anchor, chatType, senderOpenId, senderUnionId = "", text, eventId = "", replyToMessageId = "", targetRunMessageId = "", retryRunMessageId = "", deletePreviewMessageId = "", sessionGuard = "", queueGuard = "", titleHint = "", planInputId = "", literal = false } = {}) {
  if (!SYNTHETIC_SOURCES.includes(source)) throw new Error(`unknown synthetic source: ${source}`);
  if ((!anchor?.messageId || !anchor?.chatId) && !replyToMessageId) throw new Error("synthetic event needs a real anchor message or reply target");
  if (!["p2p", "group"].includes(chatType)) throw new Error(`synthetic chat_type must be p2p or group, got: ${chatType}`);
  const sender = String(senderOpenId || "").trim();
  if (!sender) throw new Error("synthetic event needs the owner's open_id as sender");
  const content = String(text ?? "");
  if (!content) throw new Error("synthetic event text is empty");
  const messageId = anchor?.messageId || `synthetic_action_${eventId || randomUUID()}`;
  const normalizedEventId = String(eventId || "").trim();
  const syntheticEventId = normalizedEventId
    ? (normalizedEventId.startsWith(`synthetic_${source}_`) ? normalizedEventId : `synthetic_${source}_${normalizedEventId}`)
    : `synthetic_${source}_${messageId}`;
  return {
    synthetic: true,
    synthetic_source: source,
    ...((source === "card" || source === "doc_comment") && sessionGuard && { sessionGuard }),
    ...(source === "card" && sessionGuard && chatType === "p2p" && literal && { literalPrompt: true }),
    ...(source === "card" && sessionGuard && planInputId && { planInputId }),
    ...(source === "cron" && chatType === "p2p" && sessionGuard && planInputId && { sessionGuard, planInputId }),
    ...(source === "card" && sessionGuard && titleHint && { titleHint: String(titleHint).slice(0, 1200) }),
    ...(source === "card" && queueGuard && { queueGuard }),
    ...(source === "card" && targetRunMessageId && { targetRunMessageId }),
    ...(source === "card" && retryRunMessageId && { retryRunMessageId }),
    ...(source === "card" && deletePreviewMessageId && { deletePreviewMessageId }),
    event_id: syntheticEventId,
    message_id: messageId,
    ...(replyToMessageId && { reply_to_message_id: replyToMessageId }),
    chat_id: anchor?.chatId || "",
    chat_type: chatType,
    sender_id: sender,
    sender_union_id: String(senderUnionId || "").trim(),
    message_type: "text",
    content: JSON.stringify({ text: content }),
    create_time: String(Date.now()),
  };
}
