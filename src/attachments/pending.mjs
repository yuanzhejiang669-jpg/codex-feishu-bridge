import { isOwnerUpload } from "./native-upload.mjs";

export function createPendingAttachmentStore({
  maxPendingAttachments,
  pendingTtlMs = 30 * 60_000,
  sessionForChat = () => "",
} = {}) {
  const pendingAttachmentsByChat = new Map();
  // The Feishu chat can switch threads during a download. Bind at arrival,
  // without exporting session ids in attachment objects or button values.
  const owners = new WeakMap();
  // Keep only the delivery notice. The original path and the bytes do not
  // belong in expiry state, and a session switch must not expose a filename.
  const expired = new Map();
  function expiredFor(chatId, { maxSeq = Infinity } = {}) {
    cleanup(chatId);
    const scope = sessionForChat(chatId);
    return (expired.get(chatId) || []).filter(item => item.scope === scope &&
      (!maxSeq || !item.seq || item.seq <= maxSeq));
  }
  function forgetExpired(chatId, items) {
    const remove = new Set(items);
    const next = (expired.get(chatId) || []).filter(item => !remove.has(item));
    if (next.length) expired.set(chatId, next);
    else expired.delete(chatId);
  }
  function visible(chatId, items) {
    const scope = sessionForChat(chatId);
    return items.filter(item => {
      if (!owners.get(item) && scope) owners.set(item, scope);
      return !owners.get(item) || owners.get(item) === scope;
    });
  }
  const chatLocks = new Map();
  const inFlightByChat = new Map();
  const cancelledDownloadMessageIds = new Set();
  const listeners = new Set();
  const changed = new Set();
  function notify(chatId) {
    if (!listeners.size || changed.has(chatId)) return;
    changed.add(chatId);
    queueMicrotask(() => {
      changed.delete(chatId);
      for (const listener of listeners) {
        try { listener(chatId); } catch { /* A receipt cannot block the queue. */ }
      }
    });
  }
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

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
    const tail = result.catch(() => {}).finally(() => {
      if (chatLocks.get(key) === tail) chatLocks.delete(key);
    });
    chatLocks.set(key, tail);
    return result;
  }

  function add(chatId, attachments, scope = sessionForChat(chatId)) {
    if (!chatId || !Array.isArray(attachments) || !attachments.length) {
      return { total: cleanup(chatId), droppedCount: 0, droppedItems: [] };
    }
    for (const item of attachments) if (scope && !owners.has(item)) owners.set(item, scope);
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
        // A rich message shares one enqueue sequence. Its download promises
        // already returned in source order. Completion timestamps can invert it.
        if (seqA && seqB) return seqA - seqB;
        if (a.messageId && a.messageId === b.messageId) return 0;
        return Number(a?.receivedAt || 0) - Number(b?.receivedAt || 0);
      });
    const cap = Number.isSafeInteger(maxPendingAttachments) && maxPendingAttachments > 0
      ? maxPendingAttachments : sorted.every(isOwnerUpload) ? Infinity : 50;
    const droppedCount = Math.max(0, sorted.length - cap);
    const droppedItems = droppedCount > 0 ? sorted.slice(0, droppedCount) : [];
    const next = droppedCount > 0 ? sorted.slice(-cap) : sorted;
    pendingAttachmentsByChat.set(chatId, next);
    notify(chatId);
    return { total: visible(chatId, next), droppedCount, droppedItems };
  }

  function cleanup(chatId) {
    const current = pendingAttachmentsByChat.get(chatId);
    if (!current?.length) return [];
    const cutoff = Date.now() - pendingTtlMs;
    const next = current.filter((item) => Number(item.receivedAt || 0) >= cutoff);
    if (next.length !== current.length) {
      const keep = new Set(next);
      const notices = expired.get(chatId) || [];
      for (const item of current) if (!keep.has(item)) {
        notices.push({ scope: owners.get(item) || sessionForChat(chatId), seq: item.enqueueSeq,
          messageId: item.messageId, name: String(item.fileName || item.name || item.type || "附件").split(/[\\/]/).pop() });
      }
      expired.set(chatId, notices);
      notify(chatId);
    }
    if (next.length) pendingAttachmentsByChat.set(chatId, next);
    else pendingAttachmentsByChat.delete(chatId);
    return visible(chatId, next);
  }

  function take(chatId, options = {}) {
    const current = cleanup(chatId);
    const maxSeq = Number(options?.maxSeq);
    const taken = current.filter(item => {
      const seq = Number(item?.enqueueSeq || 0);
      return !Number.isFinite(maxSeq) || maxSeq <= 0 || seq <= 0 || seq <= maxSeq;
    });
    if (taken.length) remove(chatId, new Set(taken));
    return taken;
  }

  // Called inside the same lock as take(). Identity is per file, not per
  // message: one rich message can contain several files with the same name.
  function dropSelected(chatId, selected) {
    const current = cleanup(chatId);
    if (!selected.size || ![...selected].every(file => current.includes(file))) return false;
    remove(chatId, selected);
    return true;
  }
  function remove(chatId, selected) {
    const next = pendingAttachmentsByChat.get(chatId).filter(file => !selected.has(file));
    if (next.length) pendingAttachmentsByChat.set(chatId, next);
    else pendingAttachmentsByChat.delete(chatId);
    notify(chatId);
  }

  function restore(chatId, attachments) {
    add(chatId, attachments);
  }

  function dropItemsForMessage(messageId, chatId = "") {
    const target = String(messageId || "").trim();
    if (!target) return [];
    const dropped = [];
    for (const [key, items] of expired) {
      if (!chatId || key === chatId) forgetExpired(key, items.filter(item => item.messageId === target));
    }
    for (const [key, items] of pendingAttachmentsByChat) {
      if (chatId && key !== chatId) continue;
      const next = [];
      for (const item of items || []) {
        if (String(item?.messageId || "") === target) dropped.push(item);
        else next.push(item);
      }
      if (next.length) pendingAttachmentsByChat.set(key, next);
      else pendingAttachmentsByChat.delete(key);
      if (next.length !== items.length) notify(key);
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
      const matching = [...set].filter((entry) => (!options.messageIds || options.messageIds.has(entry.messageId)) &&
        (!hasCap || entry.enqueueSeq <= 0 || entry.enqueueSeq <= maxSeq));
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
    dropSelected,
    expiredFor,
    forgetExpired,
    endDownload,
    hasInFlightDownloads,
    isDownloadCancelled,
    pendingAttachmentsByChat,
    restore,
    restorePendingAttachments,
    sessionForChat,
    subscribe,
    take,
    takePendingAttachments,
    waitForDownloads,
    withAttachmentLock,
  };
}
