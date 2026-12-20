import { confirmQueueCard, queueCard, resultCard } from "../feishu/cards/task-controls.mjs";
import { sliceSafeUtf16 } from "../feishu/cards/primitives.mjs";
import { liveSessionCheck } from "./task-context.mjs";

const pageSize = 5;
const expired = "队列或任务已变化，本次未操作。请重新查看队列。";

// Buttons carry short-lived opaque tokens. A removal targets one immutable
// enqueue sequence, never an index that could move as the queue drains.
export function createQueueControls({ runtime, tickets, id, stamp, allowed, current, reply, show, replace, enqueueSynthetic }) {
  const dispatcher = runtime.eventDispatcher;
  const list = chat => dispatcher?.waitingForChat?.(chat) || [];
  const live = chat => runtime.activeCodexJobs?.get(chat);
  const snapshot = chat => JSON.stringify([list(chat).map(e => e.enqueueSeq),
    live(chat)?.pendingSteerEntries?.map(item => item.id), live(chat)?.clearGeneration]);
  const matches = (ticket, event) => ticket && allowed(event) && ticket.chat === event.chat_id
    && ticket.sender === event.sender_id && ticket.guard(current(event));

  function grant(event, scope, guard = liveSessionCheck(runtime, event.chat_id, current(event), stamp)) {
    const key = id();
    tickets.set(key, { chat: event.chat_id, sender: event.sender_id, guard, ...scope });
    return key;
  }

  async function display(event, offset = 0, messageId = "", removed = false) {
    if (!allowed(event) || !runtime.CONFIG?.features?.cardButtons || !dispatcher?.waitingForChat) return false;
    const all = list(event.chat_id);
    if (!all.length) {
      if (messageId && await replace(messageId, resultCard("等待队列", removed ? "已移除，当前没有等待任务。" : "当前没有等待任务。"))) return true;
      return false;
    }
    offset = Math.max(0, Math.min(offset, Math.floor((all.length - 1) / pageSize) * pageSize));
    const panel = {};
    const guard = liveSessionCheck(runtime, event.chat_id, current(event), stamp);
    const make = scope => grant(event, { ...scope, panel }, guard);
    const entries = all.slice(offset, offset + pageSize).map((item, i) => {
      const text = item.synthetic ? "卡片或定时任务" : item.message_type === "text"
        ? runtime.userTextFromContent?.(item.content, "text") : "";
      const short = sliceSafeUtf16(String(text || ""), 40);
      const preview = short ? short + (short.length < text.length ? "…" : "") : "附件或其他消息";
      return { index: offset + i + 1, preview, token: make({ kind: "drop", seq: item.enqueueSeq, offset }) };
    });
    const view = queueCard(event, { entries, count: all.length, removed,
      previous: offset > 0 ? make({ kind: "page", offset: offset - pageSize }) : "",
      next: offset + pageSize < all.length ? make({ kind: "page", offset: offset + pageSize }) : "" });
    if (messageId && await replace(messageId, view)) {
      panel.messageId = messageId;
      return true;
    }
    return show(event, view, "queue-" + id(), value => { panel.messageId = value; });
  }

  function validClear(ticket, event) {
    const job = live(event.chat_id);
    return matches(ticket, event) && ticket.kind === "clear" && job
      && (job.messageId === ticket.run || job.rootMessageId === ticket.run) && job.messageId === ticket.jobId
      && ticket.snapshot === snapshot(event.chat_id) && !ticket.changed;
  }

  function accept(event, name) {
    const ticket = tickets.get(event.queueGuard);
    tickets.delete(event.queueGuard);
    return event.synthetic && event.synthetic_source === "card" && validClear(ticket, event)
      && ticket.confirmed && (ticket.stop ? name === "/stop" : name === "/clearqueue");
  }
  function invalidate(chat) {
    for (const item of tickets.values()) if (item.kind === "clear" && item.chat === chat) item.changed = true;
  }
  async function handle(event, { action, runMessageId: run, arg }) {
    const chat = event.chat_id;
    if (action === "ask_clear" || action === "ask_stop_clear" || action === "ask_chat_clear") {
      const job = live(chat), count = list(chat).length;
      if (action === "ask_chat_clear") {
        if (!count) return reply(event, "当前没有排队消息。");
        run = job?.messageId;
      }
      if (!count || !job || (job.messageId !== run && job.rootMessageId !== run)) return reply(event, expired);
      const stop = action === "ask_stop_clear";
      const token = grant(event, { kind: "clear", run, stop, jobId: job.messageId, snapshot: snapshot(chat) });
      const ticket = tickets.get(token);
      if (!await show(event, confirmQueueCard(event, token, count, stop), "clear-" + token, value => { ticket.messageId = value; })) {
        tickets.delete(token);
        return reply(event, "确认卡发送失败，未清空队列。");
      }
      return;
    }
    const ticket = tickets.get(arg);
    if (!matches(ticket, event) || ticket.confirmed) return reply(event, expired);
    if (action === "queue_drop" || action === "queue_page") {
      const drop = action === "queue_drop";
      if (ticket.kind !== (drop ? "drop" : "page")) return reply(event, expired);
      tickets.delete(arg);
      if (drop && !dispatcher.removeWaiting(chat, ticket.seq)) return reply(event, expired);
      const ok = await display(event, ticket.offset, ticket.panel.messageId, drop);
      if (drop && !ok) return reply(event, `已移除 1 条等待消息，剩余 ${list(chat).length} 条。`);
      if (!ok) return reply(event, "请发送 /queue 刷新列表。");
      return;
    }
    if (ticket.kind !== "clear") return reply(event, expired);
    if (action === "queue_cancel") {
      tickets.delete(arg);
      if (!await replace(ticket.messageId, resultCard("队列", "已取消，没有清空。"))) return reply(event, "已取消，没有清空。");
      return;
    }
    if (action !== "queue_confirm" || !validClear(ticket, event)) return reply(event, expired);
    ticket.confirmed = true;
    enqueueSynthetic({ source: "card", senderOpenId: event.sender_id, senderUnionId: event.sender_union_id,
      chatType: "p2p", anchor: { chatId: chat, messageId: event.message_id }, replyToMessageId: event.reply_to_message_id,
      targetRunMessageId: ticket.run, text: ticket.stop ? "/stop queue" : "/clearqueue", queueGuard: arg });
    if (ticket.messageId) void replace(ticket.messageId, resultCard("队列", "已收到确认，请查看处理结果。"));
  }
  return { display, handle, accept, invalidate };
}
