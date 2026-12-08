export function createPendingAttachmentStore({
  maxPendingAttachments = 50,
  pendingTtlMs = 30 * 60_000,
} = {}) {
  const pendingAttachmentsByChat = new Map();
  const chatLocks = new Map();
  const inFlightByChat = new Map();
  const cancelledDownloadMessageIds = new Set();

  function attachmentIdentity(item) {
    return [
      String(item?.type || ""),
      String(item?.messageId || ""),
      String(item?.fileKey || ""),
      String(item?.path || ""),
    ].join("\u0000");
  }

  function withAttachmentLock(chatId, fn) {
    const key = String(chatId || "__global__");
    const previous = chatLocks.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(() => fn());
    const tail = result.finally(() => {
      if (chatLocks.get(key) === tail) chatLocks.delete(key);
    });
    chatLocks.set(key, tail);
    return result;
  }

  function add(chatId, attachments) {
    if (!chatId || !Array.isArray(attachments) || !attachments.length) {
      return { total: pendingAttachmentsByChat.get(chatId) || [], droppedCount: 0, droppedItems: [] };
    }
    cleanup(chatId);
    const current = pendingAttachmentsByChat.get(chatId) || [];
    const byIdentity = new Map();
    for (const item of [...current, ...attachments]) {
      byIdentity.set(attachmentIdentity(item), item);
    }
    const sorted = [...byIdentity.values()]
      .sort((a, b) => {
        const seqA = Number(a?.enqueueSeq || 0);
        const seqB = Number(b?.enqueueSeq || 0);
        if (seqA && seqB && seqA !== seqB) return seqA - seqB;
        return Number(a?.receivedAt || 0) - Number(b?.receivedAt || 0);
      });
    const droppedCount = Math.max(0, sorted.length - maxPendingAttachments);
    const droppedItems = droppedCount > 0 ? sorted.slice(0, droppedCount) : [];
    const next = droppedCount > 0 ? sorted.slice(-maxPendingAttachments) : sorted;
    pendingAttachmentsByChat.set(chatId, next);
    return { total: next, droppedCount, droppedItems };
  }

  function cleanup(chatId) {
    const current = pendingAttachmentsByChat.get(chatId);
    if (!current?.length) return [];
    const cutoff = Date.now() - pendingTtlMs;
    const next = current.filter((item) => Number(item.receivedAt || 0) >= cutoff);
    if (next.length) pendingAttachmentsByChat.set(chatId, next);
    else pendingAttachmentsByChat.delete(chatId);
    return next;
  }

  function take(chatId, options = {}) {
    const current = cleanup(chatId);
    const maxSeq = Number(options?.maxSeq);
    if (!Number.isFinite(maxSeq) || maxSeq <= 0) {
      pendingAttachmentsByChat.delete(chatId);
      return current;
    }
    const taken = [];
    const remaining = [];
    for (const item of current) {
      const seq = Number(item?.enqueueSeq || 0);
      if (seq <= 0 || seq <= maxSeq) taken.push(item);
      else remaining.push(item);
    }
    if (remaining.length) pendingAttachmentsByChat.set(chatId, remaining);
    else pendingAttachmentsByChat.delete(chatId);
    return taken;
  }

  function restore(chatId, attachments) {
    add(chatId, attachments);
  }

  function dropItemsForMessage(messageId, chatId = "") {
    const target = String(messageId || "").trim();
    if (!target) return [];
    const dropped = [];
    for (const [key, items] of pendingAttachmentsByChat) {
      if (chatId && key !== chatId) continue;
      const next = [];
      for (const item of items || []) {
        if (String(item?.messageId || "") === target) dropped.push(item);
        else next.push(item);
      }
      if (next.length) pendingAttachmentsByChat.set(key, next);
      else pendingAttachmentsByChat.delete(key);
    }
    return dropped;
  }

  function dropForMessage(messageId, chatId = "") {
    return dropItemsForMessage(messageId, chatId).length;
  }

  function beginDownload(chatId, { messageId = "", enqueueSeq = 0 } = {}) {
    const key = String(chatId || "__global__");
    const msgId = String(messageId || "").trim();
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const entry = {
      chatId: key,
      messageId: msgId,
      enqueueSeq: Number(enqueueSeq || 0),
      done,
      settled: false,
      finish: () => {
        if (entry.settled) return;
        entry.settled = true;
        const set = inFlightByChat.get(key);
        if (set) {
          set.delete(entry);
          if (!set.size) inFlightByChat.delete(key);
        }
        if (msgId) cancelledDownloadMessageIds.delete(msgId);
        resolveDone();
      },
    };
    if (!inFlightByChat.has(key)) inFlightByChat.set(key, new Set());
    inFlightByChat.get(key).add(entry);
    return entry;
  }

  function endDownload(handle) {
    handle?.finish?.();
  }

  function hasInFlightDownloads(chatId, options = {}) {
    const set = inFlightByChat.get(String(chatId || "__global__"));
    if (!set || !set.size) return false;
    const maxSeq = Number(options?.maxSeq);
    if (!Number.isFinite(maxSeq) || maxSeq <= 0) return true;
    for (const entry of set) {
      if (entry.enqueueSeq <= 0 || entry.enqueueSeq <= maxSeq) return true;
    }
    return false;
  }

  async function waitForDownloads(chatId, options = {}) {
    const key = String(chatId || "__global__");
    const maxSeq = Number(options?.maxSeq);
    const hasCap = Number.isFinite(maxSeq) && maxSeq > 0;
    while (true) {
      const set = inFlightByChat.get(key);
      if (!set || !set.size) return;
      const matching = [...set].filter((entry) => !hasCap || entry.enqueueSeq <= 0 || entry.enqueueSeq <= maxSeq);
      if (!matching.length) return;
      await Promise.all(matching.map((entry) => entry.done));
    }
  }

  function cancelDownloadByMessageId(messageId) {
    const target = String(messageId || "").trim();
    if (!target) return false;
    let found = false;
    for (const set of inFlightByChat.values()) {
      for (const entry of set) {
        if (entry.messageId === target) {
          found = true;
          cancelledDownloadMessageIds.add(target);
        }
      }
    }
    return found;
  }

  function isDownloadCancelled(messageId) {
    const target = String(messageId || "").trim();
    return Boolean(target && cancelledDownloadMessageIds.has(target));
  }

  async function takePendingAttachments(chatId, options = {}) {
    return withAttachmentLock(chatId, () => take(chatId, options));
  }

  async function restorePendingAttachments(chatId, attachments) {
    return withAttachmentLock(chatId, () => {
      restore(chatId, attachments);
      return cleanup(chatId);
    });
  }

  async function dropByMessageId(messageId, chatId = "", onRemoved = null) {
    cancelDownloadByMessageId(messageId);
    const targetChat = String(chatId || "").trim();
    if (targetChat) {
      return withAttachmentLock(targetChat, () => {
        const dropped = dropItemsForMessage(messageId, targetChat);
        if (dropped.length && typeof onRemoved === "function") onRemoved(dropped);
        return dropped;
      });
    }
    const keys = [...pendingAttachmentsByChat.keys()];
    const allDropped = [];
    for (const key of keys) {
      const dropped = await withAttachmentLock(key, () => {
        const items = dropItemsForMessage(messageId, key);
        if (items.length && typeof onRemoved === "function") onRemoved(items);
        return items;
      });
      allDropped.push(...dropped);
    }
    return allDropped;
  }

  return {
    add,
    beginDownload,
    cancelDownloadByMessageId,
    cleanup,
    dropByMessageId,
    dropForMessage,
    dropItemsForMessage,
    endDownload,
    hasInFlightDownloads,
    isDownloadCancelled,
    pendingAttachmentsByChat,
    restore,
    restorePendingAttachments,
    take,
    takePendingAttachments,
    waitForDownloads,
    withAttachmentLock,
  };
}
