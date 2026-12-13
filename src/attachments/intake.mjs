import {
  chatIdOf,
  eventIdOf,
  messageContentOf,
  messageIdOf,
  messageTypeOf,
} from "../feishu/events.mjs";
import { canSkipMessageEnrich } from "../feishu/message-enrich.mjs";

export const ATTACHMENT_ONLY_MESSAGE_TYPES = Object.freeze(new Set([
  "image",
  "file",
  "media",
  "audio",
]));

const DEFAULT_PER_CHAT_DOWNLOAD_CONCURRENCY = 4;
const DEFAULT_ACK_DEBOUNCE_MS = 1_500;

function createPerChatLimiter(limit) {
  const max = Math.max(1, Math.min(8, Math.floor(Number(limit) || DEFAULT_PER_CHAT_DOWNLOAD_CONCURRENCY)));
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < max && queue.length) {
      const task = queue.shift();
      active += 1;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          next();
        });
    }
  };
  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    next();
  });
}

export function isAttachmentOnlyEvent(event, { userTextFromContent = null } = {}) {
  const msgType = messageTypeOf(event);
  if (!ATTACHMENT_ONLY_MESSAGE_TYPES.has(msgType)) return false;
  if (typeof userTextFromContent !== "function") return true;
  const content = messageContentOf(event);
  if (!content) return true;
  return !userTextFromContent(content, msgType);
}

export function createAttachmentIntake(deps = {}) {
  const {
    CONFIG,
    log = () => {},
    pendingAttachmentStore,
    enrichEvent,
    downloadAllAttachments,
    userTextFromContent,
    formatAttachmentCounts,
    formatAttachmentFailureNotice,
    formatBytes,
    sendText,
    rememberEvent = () => false,
    isMessageRecalled = () => false,
    rememberRecalledMessage = () => {},
    cleanupClearedDownloads = () => {},
    onTextFallback = null,
    stats = null,
    perChatConcurrency = DEFAULT_PER_CHAT_DOWNLOAD_CONCURRENCY,
    ackDebounceMs = null,
  } = deps;

  const limitersByChat = new Map();
  const ackStateByChat = new Map();

  function effectiveAckDebounceMs() {
    const raw = ackDebounceMs ?? CONFIG?.attachmentAckDebounceMs ?? DEFAULT_ACK_DEBOUNCE_MS;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : DEFAULT_ACK_DEBOUNCE_MS;
  }

  function limiterForChat(chatId) {
    const key = String(chatId || "__global__");
    if (!limitersByChat.has(key)) {
      limitersByChat.set(key, createPerChatLimiter(perChatConcurrency));
    }
    return limitersByChat.get(key);
  }

  function getAckState(chatId) {
    let state = ackStateByChat.get(chatId);
    if (!state) {
      state = {
        timer: null,
        droppedCount: 0,
        failures: [],
        lastMessageId: "",
        lastMessageType: "",
        hasAdded: false,
      };
      ackStateByChat.set(chatId, state);
    }
    return state;
  }

  function consumePendingAck(chatId) {
    const state = ackStateByChat.get(chatId);
    if (!state) return { failures: [], droppedCount: 0 };
    if (state.timer) clearTimeout(state.timer);
    ackStateByChat.delete(chatId);
    return {
      failures: [...(state.failures || [])],
      droppedCount: Number(state.droppedCount || 0),
    };
  }

  function cancelPendingAck(chatId) {
    consumePendingAck(chatId);
  }

  function formatPendingAckMessage(total, droppedCount, failures = [], lastMessageType = "") {
    const totalList = Array.isArray(total) ? total : [];
    const failureList = Array.isArray(failures) ? failures : [];
    if (!totalList.length && failureList.length) {
      return formatAttachmentFailureNotice(failureList) || defaultEmptyFailureText(lastMessageType);
    }
    if (!totalList.length) {
      return defaultEmptyFailureText(lastMessageType);
    }
    const parts = [`已收到 ${formatAttachmentCounts(totalList)}`];
    if (droppedCount > 0) {
      const cap = Number(CONFIG?.maxPendingAttachments || 50);
      parts.push(`（超出暂存上限 ${cap} 个，已丢弃最早的 ${droppedCount} 个）`);
    }
    parts.push("，请继续发送文字消息来触发处理。");
    const failureLine = formatAttachmentFailureNotice(failureList, { partial: true });
    return failureLine ? `${parts.join("")}\n${failureLine}` : parts.join("");
  }

  function defaultEmptyFailureText(msgType) {
    if (msgType === "image") return "收到图片消息，但图片下载失败；我还拿不到图片本体。";
    if (msgType === "media") {
      const limit = formatBytes?.(CONFIG?.maxMediaAttachmentBytes || 100 * 1024 * 1024) || "100.0 MB";
      return `收到视频消息，但视频下载失败或超过 ${limit} 限制；我还拿不到视频本体。`;
    }
    if (msgType === "audio") {
      const limit = formatBytes?.(CONFIG?.maxMediaAttachmentBytes || 100 * 1024 * 1024) || "100.0 MB";
      return `收到语音消息，但语音下载失败或超过 ${limit} 限制；我还拿不到语音本体。`;
    }
    if (msgType === "file") {
      const limit = formatBytes?.(CONFIG?.maxFileAttachmentBytes || 50 * 1024 * 1024) || "50.0 MB";
      return `收到文件消息，但文件下载失败或超过 ${limit} 限制；我还拿不到文件本体。`;
    }
    return "收到附件消息，但附件下载失败；请稍后重发。";
  }

  function scheduleCoalescedAck(chatId) {
    const state = ackStateByChat.get(chatId);
    if (!state) return;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (pendingAttachmentStore?.hasInFlightDownloads?.(chatId)) {
      return;
    }
    const delayMs = effectiveAckDebounceMs();
    const fire = async () => {
      const current = ackStateByChat.get(chatId);
      if (!current) return;
      if (pendingAttachmentStore?.hasInFlightDownloads?.(chatId)) {
        current.timer = null;
        return;
      }
      ackStateByChat.delete(chatId);
      const total = await pendingAttachmentStore.withAttachmentLock(chatId, () => (
        pendingAttachmentStore.cleanup(chatId)
      ));
      // If all pending items were already consumed by a text turn and there are no failures, stay silent.
      if (!total.length && !current.failures.length) return;
      const text = formatPendingAckMessage(total, current.droppedCount, current.failures, current.lastMessageType);
      const tag = total.length ? "attachment-received" : "attachment-download-failed";
      await sendText(chatId, text, tag, current.lastMessageId).catch((error) => {
        log("WARN", "failed to send coalesced attachment ack", {
          chatId,
          messageId: current.lastMessageId,
          error: String(error?.message || error).slice(0, 500),
        });
      });
    };
    if (delayMs <= 0) {
      void fire();
      return;
    }
    state.timer = setTimeout(() => { void fire(); }, delayMs);
    state.timer.unref?.();
  }

  async function ingestAttachmentEvent(rawEvent) {
    const messageId = messageIdOf(rawEvent);
    const dedupeId = eventIdOf(rawEvent) || messageId;
    if (!messageId) {
      log("WARN", "attachment event missing message_id", rawEvent);
      return;
    }
    if (isMessageRecalled(messageId)) {
      log("INFO", "recalled attachment skipped before intake", { messageId });
      return;
    }
    if (!rawEvent._alreadyRemembered && rememberEvent(dedupeId, messageId)) {
      log("INFO", "duplicate attachment event ignored", { dedupeId, messageId });
      return;
    }

    const initialChatId = chatIdOf(rawEvent);
    const enqueueSeq = Number(rawEvent?.enqueueSeq || 0);
    const downloadHandle = initialChatId
      ? pendingAttachmentStore.beginDownload(initialChatId, { messageId, enqueueSeq })
      : null;

    let resolvedChatId = initialChatId;
    let activeHandle = downloadHandle;
    let shouldScheduleAck = false;

    try {
      const runInChatPool = limiterForChat(initialChatId || messageId);
      await runInChatPool(async () => {
        if (isMessageRecalled(messageId) || pendingAttachmentStore.isDownloadCancelled(messageId)) {
          log("INFO", "recalled attachment skipped before enrich", { messageId, chatId: resolvedChatId });
          return;
        }
        const event = canSkipMessageEnrich(rawEvent, { wasQueued: enqueueSeq > 0 }) ? rawEvent : await enrichEvent(rawEvent);
        if (enqueueSeq > 0 && !event.enqueueSeq) event.enqueueSeq = enqueueSeq;
        if (event?.recalled || isMessageRecalled(messageId) || pendingAttachmentStore.isDownloadCancelled(messageId)) {
          const cid = chatIdOf(event) || resolvedChatId;
          rememberRecalledMessage(messageId, { chatId: cid, eventId: eventIdOf(event), reason: event?.recallReason || "preflight" });
          pendingAttachmentStore.dropForMessage(messageId, cid);
          log("INFO", "recalled attachment skipped after enrich", { messageId, chatId: cid });
          return;
        }

        const chatId = chatIdOf(event) || resolvedChatId;
        if (!chatId) {
          log("WARN", "attachment event missing chat_id", event);
          return;
        }
        if (chatId !== resolvedChatId) {
          resolvedChatId = chatId;
          activeHandle?.finish?.();
          activeHandle = pendingAttachmentStore.beginDownload(chatId, { messageId, enqueueSeq });
        }

        const msgType = messageTypeOf(event);
        const text = userTextFromContent(event.content, msgType);
        if (text && typeof onTextFallback === "function") {
          activeHandle?.finish?.();
          activeHandle = null;
          await onTextFallback(event);
          return;
        }

        const downloaded = await downloadAllAttachments(event);
        const failures = Array.isArray(event.attachmentFailures) ? event.attachmentFailures : [];

        if (isMessageRecalled(messageId) || pendingAttachmentStore.isDownloadCancelled(messageId)) {
          cleanupClearedDownloads(downloaded);
          log("INFO", "recalled attachment discarded after download", { messageId, chatId });
          return;
        }

        if (stats) stats.events += 1;
        log("INFO", "attachment-only message ingested", {
          eventId: event.event_id,
          messageId,
          chatId,
          messageType: msgType,
          downloadedCount: downloaded.length,
          failureCount: failures.length,
          enqueueSeq,
        });

        const ackState = getAckState(chatId);
        ackState.lastMessageId = messageId;
        ackState.lastMessageType = msgType;
        if (failures.length) ackState.failures.push(...failures);

        if (downloaded.length) {
          const tagged = downloaded.map((item) => (
            enqueueSeq > 0 && !item.enqueueSeq ? { ...item, enqueueSeq } : item
          ));
          const { droppedCount } = await pendingAttachmentStore.withAttachmentLock(chatId, () => {
            const added = pendingAttachmentStore.add(chatId, tagged);
            pendingAttachmentStore.cleanup(chatId);
            return { droppedCount: added?.droppedCount || 0 };
          });
          ackState.droppedCount += droppedCount;
          ackState.hasAdded = true;
        }
        shouldScheduleAck = true;
      });
    } catch (error) {
      log("ERROR", "attachment intake failed", {
        messageId,
        chatId: resolvedChatId,
        error: String(error?.stack || error),
      });
    } finally {
      activeHandle?.finish?.();
      if (resolvedChatId && shouldScheduleAck) {
        scheduleCoalescedAck(resolvedChatId);
      } else if (resolvedChatId && ackStateByChat.has(resolvedChatId)) {
        scheduleCoalescedAck(resolvedChatId);
      }
    }
  }

  function dispose() {
    for (const state of ackStateByChat.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    ackStateByChat.clear();
  }

  return {
    cancelPendingAck,
    consumePendingAck,
    dispose,
    formatPendingAckMessage,
    ingestAttachmentEvent,
    isAttachmentOnlyEvent: (event) => isAttachmentOnlyEvent(event, { userTextFromContent }),
  };
}
