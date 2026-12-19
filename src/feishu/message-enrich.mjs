export function canSkipMessageEnrich(event, { wasQueued = false } = {}) {
  if (wasQueued || event?.recalled || event?.parent_id || event?.root_id) return false;
  const type = String(event?.message_type || "").toLowerCase();
  if (!["text", "image", "file", "media", "audio", "post"].includes(type)) return false;
  if (!event?.message_id || !event?.chat_id || !event?.chat_type || !event?.sender_id) return false;
  let content;
  try {
    content = typeof event.content === "string" ? JSON.parse(event.content) : event.content;
  } catch { return false; }
  if (!content || typeof content !== "object") return false;
  if (type === "text") {
    const rawEventContent = typeof event.content === "string" ? event.content : JSON.stringify(content);
    return typeof content.text === "string" && content.text.trim().length > 0 && !/img_|file_key|<card/i.test(rawEventContent);
  }
  if (type === "image") return Boolean(content.image_key);
  if (type === "file" || type === "media" || type === "audio") return Boolean(content.file_key);
  if (type === "post") {
    const post = content.post || content;
    return Boolean(post.title || post.content || post.content_v2 || post.zh_cn || post.en_us || post.ja_jp);
  }
  return false;
}
