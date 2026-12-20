import { createAttachmentReceipt } from "./attachment-receipt.mjs";

// A view over the real chat queue. It never reserves a text reply, copies
// a file or sends a model request. Only opaque ids reach Feishu callbacks.
export function createPendingFiles({ runtime, materials, id, allowed, current, show, replace, reply, now, log }) {
  const store = runtime.pendingAttachmentStore;
  const views = new Map();
  const handles = new WeakMap();
  const ttl = runtime.CONFIG.attachmentPendingTtlMs || 30 * 60_000;
  let stopped = false;

  function close(view, note) {
    if (views.get(view.chat) !== view) return;
    clearTimeout(view.timer);
    views.delete(view.chat);
    view.receipt.close(note);
  }
  function valid(view, event) {
    return !stopped && views.get(view.chat) === view && view.sender === event.sender_id &&
      event.chat_id === view.chat && allowed(event) && current(event)?.id === view.sessionId;
  }
  function synchronize(view) {
    const files = store.cleanup(view.chat);
    if (!files.length || !valid(view, view.event)) {
      close(view, "清单已失效或附件已离开普通暂存区。发送 /queue files 可查看当前暂存。");
      return;
    }
    if (files.length === view.rows.length && files.every((file, i) => view.rows[i].file === file)) return;
    view.rows = files.map(file => {
      if (!handles.has(file)) handles.set(file, id());
      return { id: handles.get(file), file, state: "ready" };
    });
    view.revision = id();
    clearTimeout(view.timer);
    const expiry = Math.min(...files.map(file => Number(file.receivedAt || now()) + ttl));
    view.timer = setTimeout(() => synchronize(view), Math.max(1, expiry - now() + 1));
    view.timer.unref?.();
    view.receipt.refresh();
  }
  const unsubscribe = store?.subscribe?.(chat => {
    const view = views.get(chat);
    if (view) synchronize(view);
  });

  async function present(source, reopen = false) {
    if (stopped || !store?.dropSelected || source.chat_type !== "p2p" || !source.sender_id ||
        !runtime.CONFIG.features?.cardButtons) return false;
    const event = !allowed(source) && runtime.attachSenderUnionId ? await runtime.attachSenderUnionId(source) : source;
    if (stopped || !allowed(event) || event.chat_id !== source.chat_id || event.sender_id !== source.sender_id) return false;
    const chat = event.chat_id;
    const files = store.cleanup(chat);
    if (!files.length) {
      if (reopen) await reply(event, store.hasInFlightDownloads(chat)
        ? "正在接收附件，完成后会显示清单。" : "普通聊天没有暂存附件。目标、计划、追问、插问和补充要求的附件请在各自清单中核对。");
      return true;
    }
    // An older delayed acknowledgement may have lost its batch to a form.
    if (!reopen && !files.some(file => file.messageId === event.message_id)) return true;
    let view = views.get(chat);
    if (view && (reopen || !valid(view, event))) {
      close(view, "请使用最新的附件清单。");
      view = null;
    }
    if (!view) {
      if (views.size >= 64) close(views.values().next().value, "请发送 /queue files 重新查看。");
      view = { chat, sender: event.sender_id, sessionId: current(event)?.id, kind: "ordinary",
        token: id(), rows: [], event, timer: null };
      if (!view.sessionId) return false;
      views.set(chat, view);
      view.receipt = createAttachmentReceipt({
        event, form: view, token: view.token, materials: { rows: () => view.rows },
        active: () => valid(view, event), show, replace, reply, now, log,
      });
    }
    synchronize(view);
    return true;
  }
  async function act(event, parsed, token, arg) {
    const view = views.get(event.chat_id);
    if (!view || view.token !== token) return false;
    const applied = await store.withAttachmentLock(view.chat, async () => {
      // Reserve the event's order against a following take in this chat.
      // Sending a receipt never needs the attachment lock.
      const delivery = valid(view, event) && view.receipt.pendingDelivery(parsed.cardMessageId);
      if (delivery) await delivery;
      if (!valid(view, event) || !view.receipt.matches(parsed.cardMessageId)) return false;
      synchronize(view);
      if (views.get(view.chat) !== view) return false;
      if (parsed.action === "file_page") return view.receipt.jump(Number(arg));
      const all = parsed.action === "file_clear";
      if (all && (arg !== view.revision || store.hasInFlightDownloads(view.chat))) return false;
      const chosen = view.rows.filter(row => all || row.id === arg).map(row => row.file);
      if (!store.dropSelected(view.chat, new Set(chosen))) return false;
      const gone = new Set(chosen.map(file => file.messageId));
      for (const file of store.cleanup(view.chat)) gone.delete(file.messageId);
      materials.forget(view.chat, gone);
      if (!store.cleanup(view.chat).length) close(view, "已移除全部暂存附件。飞书原消息和原文件保留。");
      return true;
    });
    if (!applied) await reply(event, "清单已变化或仍在下载，本次未移除。请核对最新清单，或发 /queue files。");
    return true;
  }
  function canRetry(parsed, token, arg) {
    const view = views.get(parsed.chatId);
    return view?.token === token && view.sender === parsed.operatorOpenId && view.receipt.matches(parsed.cardMessageId)
      && (parsed.action === "file_clear" ? view.revision === arg : view.rows.some(row => row.id === arg));
  }
  function dispose() {
    stopped = true;
    unsubscribe?.();
    for (const view of views.values()) close(view, "本次暂存已结束。");
  }
  return { present, act, canRetry, dispose };
}
