export function formatRecentHistory(session, maxTurns = 8) {
  const items = Array.isArray(session?.history) ? session.history.slice(-maxTurns) : [];
  const lines = items
    .filter((item) => item && typeof item.text === "string" && item.text)
    .map((item) => `${item.role === "assistant" ? "Assistant" : "User"}: ${item.text}`);
  return lines.join("\n");
}

export function buildExecPrompt(event, session, { userTextFromContent, attachmentPromptBlock } = {}) {
  const content = typeof userTextFromContent === "function"
    ? userTextFromContent(event?.content, event?.message_type || event?.msg_type)
    : String(event?.content ?? "");
  const attachments = Array.isArray(event?.attachments) ? event.attachments : [];
  const history = formatRecentHistory(session);
  const parts = [];
  if (history) parts.push(`最近上下文：\n${history}`);
  parts.push(content || (attachments.length ? "(attachment only)" : "(empty message)"));
  if (attachments.length && typeof attachmentPromptBlock === "function") {
    parts.push(attachmentPromptBlock(attachments));
  }
  return parts.join("\n\n");
}
