import { findDeepKey } from "../utils/json.mjs";

export const DOC_COMMENT_REPLY_MAX_CHARS = 800;
const PENDING_TTL_MS = 6 * 60 * 60 * 1000;
const DEDUPE_TTL_MS = 60 * 60 * 1000;

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// Only a human owner who explicitly @-mentions the bot may trigger a run.
export function shouldHandleDocComment(event) {
  if (!(event?.is_mentioned === true || event?.is_mentioned === "true")) return { ok: false, reason: "bot not mentioned" };
  const authorType = String(event?.from_user_type || "").toLowerCase();
  if (authorType && authorType !== "user") return { ok: false, reason: `author type is ${authorType}` };
  if (!event?.file_token || !event?.file_type || !event?.comment_id) return { ok: false, reason: "missing file_token/file_type/comment_id" };
  if (!event?.from_open_id) return { ok: false, reason: "missing from_open_id" };
  return { ok: true, reason: "" };
}

export function extractReplyText(reply, { botOpenId = "" } = {}) {
  const elements = Array.isArray(reply?.content?.elements) ? reply.content.elements : [];
  return elements.map((element) => {
    if (element?.type === "text_run") return String(element.text_run?.text || "");
    if (element?.type === "docs_link") return String(element.docs_link?.url || "");
    if (element?.type === "person") {
      const userId = String(element.person?.user_id || "");
      return userId && userId !== botOpenId ? `@${userId}` : "";
    }
    return "";
  }).join("").replace(/\s+/g, " ").trim();
}

export function pickComment(result, commentId) {
  const items = findDeepKey(result, "items");
  const list = Array.isArray(items) ? items : [];
  return list.find((item) => String(item?.comment_id || "") === String(commentId)) || null;
}

export function buildDocCommentPrompt({ fileType, fileToken, quote = "", isWhole = false, thread = [], request = "" } = {}) {
  const lines = [
    "【飞书文档评论任务】文档评论区有人 @ 了你，请处理下面的请求。",
    "",
    `文档类型：${fileType}`,
    `文档 token：${fileToken}`,
    `评论位置：${isWhole ? "全文评论（针对整篇文档）" : "划词评论（针对下面这段原文）"}`,
  ];
  if (!isWhole && quote) lines.push("", "被评论的原文：", `「${clip(quote, 2000)}」`);
  if (thread.length) {
    lines.push("", "这条评论里更早的回复（从旧到新）：");
    for (const item of thread) lines.push(`- ${item.author || "某人"}：${clip(item.text, 300)}`);
  }
  lines.push(
    "",
    "本次请求：",
    request || (isWhole
      ? "（评论里只 @ 了你，没有写具体要求。请通读整篇文档，给出最有用的简短回应。）"
      : "（评论里只 @ 了你，没有写具体要求。请根据被评论的原文给出最有用的简短回应。）"),
    "",
    "要求：",
    `1. 先写最重要的结论；你的最终回答会被自动截取前 ${DOC_COMMENT_REPLY_MAX_CHARS} 字贴回这条文档评论。`,
    "2. 不要自己调用评论接口回帖，Bridge 会自动回帖。",
    "3. 如果请求是修改文档正文，可以用你可用的飞书文档工具直接修改，并在回答里说明改了哪里。",
  );
  return lines.join("\n");
}

function plainText(markdown) {
  return String(markdown || "")
    .replace(/```[A-Za-z0-9_+-]*\n?/g, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Feishu comment text must not contain raw < or >; clip first, then escape.
export function commentReplyText(answer, { prefix = "", maxChars = DOC_COMMENT_REPLY_MAX_CHARS } = {}) {
  const body = `${prefix}${plainText(answer) || "（没有生成文字回复）"}`;
  const clipped = body.length > maxChars ? `${body.slice(0, maxChars)}…（完整回复见与机器人的私聊）` : body;
  return clipped.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function createDocCommentHandler({
  larkJsonWithData,
  isOwner,
  sendAnchor,
  enqueueSynthetic,
  notify,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  const pending = new Map();
  const recent = new Map();

  function prune() {
    const t = now();
    for (const [key, value] of pending) if (t - value.createdAt > PENDING_TTL_MS) pending.delete(key);
    for (const [key, at] of recent) if (t - at > DEDUPE_TTL_MS) recent.delete(key);
  }

  async function fetchComment(fileToken, fileType, commentId) {
    const result = await larkJsonWithData(
      ["drive", "file.comments", "batch_query", "--as", "bot", "--file-token", fileToken, "--file-type", fileType, "--user-id-type", "open_id"],
      { comment_ids: [commentId] },
    );
    return pickComment(result, commentId);
  }

  async function handle(event) {
    const check = shouldHandleDocComment(event);
    if (!check.ok) {
      log("INFO", "doc comment ignored", { eventId: event?.event_id, reason: check.reason });
      return;
    }
    prune();
    const dedupeKey = `${event.file_token}:${event.comment_id}:${event.reply_id || ""}`;
    if (recent.has(dedupeKey)) {
      log("INFO", "doc comment deduped", { eventId: event.event_id, dedupeKey });
      return;
    }
    recent.set(dedupeKey, now());

    const openId = String(event.from_open_id);
    const unionId = String(event.from_union_id || "");
    if (!(await isOwner({ openId, unionId }))) {
      log("WARN", "doc comment rejected: author is not the bot owner", { eventId: event.event_id, openId });
      return;
    }

    const fileToken = String(event.file_token);
    const fileType = String(event.file_type);
    const commentId = String(event.comment_id);
    let comment = null;
    try {
      comment = await fetchComment(fileToken, fileType, commentId);
    } catch (error) {
      log("WARN", "doc comment fetch failed", { eventId: event.event_id, error: String(error?.message || error).slice(0, 500) });
    }
    if (!comment) {
      await sendAnchor({
        receiveIdType: "open_id",
        receiveId: openId,
        text: "⚠️ 收到文档评论 @，但读不到评论内容。请确认机器人已被添加为该文档的协作者（可阅读即可）。",
        dedupeKey: `doc-fail:${event.event_id || dedupeKey}`,
      }).catch(() => {});
      return;
    }

    const botOpenId = String(event.to_open_id || "");
    const replies = Array.isArray(comment.reply_list?.replies) ? comment.reply_list.replies : [];
    const trigger = replies.find((reply) => String(reply?.reply_id || "") === String(event.reply_id || "")) || replies[replies.length - 1] || null;
    const request = extractReplyText(trigger, { botOpenId });
    const thread = replies
      .filter((reply) => reply !== trigger)
      .slice(-8)
      .map((reply) => ({ author: String(reply?.user_id || ""), text: extractReplyText(reply, { botOpenId }) }))
      .filter((item) => item.text);
    const isWhole = Boolean(comment.is_whole);
    const prompt = buildDocCommentPrompt({ fileType, fileToken, quote: comment.quote, isWhole, thread, request });

    const anchor = await sendAnchor({
      receiveIdType: "open_id",
      receiveId: openId,
      text: `📝 文档评论任务：${clip(request || "（只 @ 了机器人）", 60)}`,
      dedupeKey: `doc:${event.event_id || dedupeKey}`,
    });
    pending.set(anchor.messageId, {
      fileToken,
      fileType,
      commentId,
      isWhole,
      isSolved: Boolean(comment.is_solved),
      requestPreview: clip(request, 30),
      chatId: anchor.chatId,
      createdAt: now(),
    });
    enqueueSynthetic({ source: "doc_comment", anchor, chatType: "p2p", senderOpenId: openId, senderUnionId: unionId, text: prompt });
    log("INFO", "doc comment dispatched", { eventId: event.event_id, anchorMessageId: anchor.messageId, isWhole });
  }

  // Called by the Bridge after ANY run is answered; only acts on runs started by handle().
  async function onRunAnswered({ messageId, text } = {}) {
    const key = String(messageId || "");
    const target = pending.get(key);
    if (!target) return false;
    pending.delete(key);
    try {
      if (target.isSolved) throw new Error("该评论已被解决，飞书不允许回复");
      if (target.isWhole) {
        // Feishu cannot reply to whole-document comments, so post a new whole-document comment instead.
        const body = commentReplyText(text, { prefix: target.requestPreview ? `回复「${target.requestPreview}」：\n` : "" });
        await larkJsonWithData(
          ["drive", "file.comments", "create_v2", "--as", "bot", "--params", JSON.stringify({ file_token: target.fileToken })],
          { file_type: target.fileType, reply_elements: [{ type: "text", text: body }] },
        );
      } else {
        await larkJsonWithData(
          ["drive", "file.comment.replys", "create", "--as", "bot", "--file-token", target.fileToken, "--file-type", target.fileType, "--comment-id", target.commentId],
          { content: { elements: [{ type: "text_run", text_run: { text: commentReplyText(text) } }] } },
        );
      }
      log("INFO", "doc comment answered", { messageId: key, commentId: target.commentId, isWhole: target.isWhole });
      return true;
    } catch (error) {
      const reason = String(error?.message || error).slice(0, 200);
      log("WARN", "doc comment reply failed", { messageId: key, commentId: target.commentId, error: reason });
      await notify(target.chatId, `⚠️ 结果没能回帖到文档评论（${reason}）。完整结果见上方卡片。`, key);
      return false;
    }
  }

  return { handle, onRunAnswered, pendingCount: () => pending.size };
}
