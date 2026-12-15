import { createEventQueue } from "./event-queue.mjs";

export function createEventDispatcher({
  maxConcurrent = 1,
  chatIdOf,
  messageIdOf,
  eventIdOf = () => "",
  isRecallEvent = () => false,
  isMessageRecalled = () => false,
  parseCommand = () => null,
  isOutOfBandCommand = () => false,
  isAttachmentOnlyEvent = () => false,
  onOutOfBandEnqueued = null,
  onCommandEnqueued = null,
  handleRecallEvent = () => {},
  handleOutOfBandCommand = async () => {},
  handleAttachmentOnlyEvent = null,
  handleEvent = async () => {},
  acknowledgeQueued = async () => {},
  isShuttingDown = () => false,
  log = () => {},
  now = Date.now,
} = {}) {
  const queue = createEventQueue({
    chatIdOf: (entry) => chatIdOf(entry.event),
    messageIdOf: (entry) => messageIdOf(entry.event),
  });
  const concurrency = Math.max(1, Number(maxConcurrent) || 1);
  const inFlight = new Set();
  let activeJobs = 0;
  let independentJobs = 0;
  // Keep immediate intake synchronous so a following text message sees the download.
  async function trackIndependent(work) {
    independentJobs++;
    try { return await work(); }
    finally { independentJobs--; }
  }
  let nextEnqueueSeq = 0;

  function enqueue(event) {
    if (isRecallEvent(event)) {
      handleRecallEvent(event);
      return;
    }

    const messageId = messageIdOf(event);
    if (messageId && isMessageRecalled(messageId)) {
      log("INFO", "recalled message ignored before enqueue", {
        messageId,
        eventId: eventIdOf(event),
      });
      return;
    }

    const enqueueSeq = ++nextEnqueueSeq;
    const stampedEvent = { ...event, enqueueSeq };

    const command = parseCommand(stampedEvent);
    if (isOutOfBandCommand(command, stampedEvent)) {
      const hook = onOutOfBandEnqueued || onCommandEnqueued;
      if (typeof hook === "function") hook(stampedEvent, command);
      void trackIndependent(() => handleOutOfBandCommand(stampedEvent, command))
        .catch((error) => log("ERROR", "out-of-band command handling failed", {
          error: String(error?.stack || error),
        }));
      return;
    }

    if (typeof handleAttachmentOnlyEvent === "function" && isAttachmentOnlyEvent(stampedEvent)) {
      void trackIndependent(() => handleAttachmentOnlyEvent(stampedEvent))
        .catch((error) => log("ERROR", "attachment-only event handling failed", {
          messageId,
          chatId: chatIdOf(stampedEvent),
          error: String(error?.stack || error),
        }));
      return;
    }

    const chatId = chatIdOf(stampedEvent);
    const chatBusy = Boolean(chatId) && [...inFlight].some((state) => chatIdOf(state.event) === chatId);
    const wasQueued = activeJobs >= concurrency || chatBusy || queue.countForChat(chatId) > 0;
    if (wasQueued) {
      void acknowledgeQueued(stampedEvent, queue.length + activeJobs)
        .catch((error) => log("WARN", "queue ack failed", {
          messageId,
          chatId,
          error: String(error?.message || error).slice(0, 1000),
        }));
    }
    queue.enqueue({
      event: { ...stampedEvent, queuedAt: now() },
      wasQueued,
    });
    drain();
  }

  function drain() {
    if (isShuttingDown()) return;
    while (activeJobs < concurrency && queue.length) {
      const entry = queue.dequeue(candidate => ![...inFlight].some(state => chatIdOf(state.event) === chatIdOf(candidate.event)));
      if (!entry) break;
      const state = {
        event: entry.event,
        wasQueued: entry.wasQueued,
        cancelled: false,
        committed: false,
      };
      inFlight.add(state);
      activeJobs += 1;
      handleEvent(state.event, {
        wasQueued: state.wasQueued,
        isCancelled: () => state.cancelled,
        commit: () => {
          if (state.cancelled) return false;
          state.committed = true;
          return true;
        },
      })
        .catch((error) => log("ERROR", "event handling failed", {
          error: String(error?.stack || error),
        }))
        .finally(() => {
          inFlight.delete(state);
          activeJobs -= 1;
          drain();
        });
    }
  }

  function cancelInFlight(predicate, { queuedOnly = false } = {}) {
    let cancelled = 0;
    for (const state of inFlight) {
      if (state.cancelled || state.committed) continue;
      if (queuedOnly && !state.wasQueued) continue;
      if (!predicate(state.event)) continue;
      state.cancelled = true;
      cancelled += 1;
    }
    return cancelled;
  }

  function removeByMessageId(messageId) {
    const target = String(messageId || "").trim();
    if (!target) return 0;
    return queue.removeByMessageId(target)
      + cancelInFlight((event) => messageIdOf(event) === target);
  }

  function clearForChat(chatId, { all = false } = {}) {
    const target = String(chatId || "").trim();
    const matches = (event) => all || (target && chatIdOf(event) === target);
    const removedQueued = queue.clearForChat(target, { all });
    const cancelledPreflight = cancelInFlight(matches, { queuedOnly: false });
    return { removedQueued, cancelledPreflight };
  }

  function cancelForChat(chatId, { all = false } = {}) {
    const target = String(chatId || "").trim();
    return cancelInFlight((event) => all || (target && chatIdOf(event) === target));
  }

  function isChatBusy(chatId, exceptMessageId = '') {
    return [...inFlight].some((state) => chatIdOf(state.event) === chatId && (!exceptMessageId || messageIdOf(state.event) !== exceptMessageId));
  }

  return {
    enqueue,
    drain,
    removeByMessageId,
    clearForChat,
    cancelForChat,
    countForChat: (chatId) => queue.countForChat(chatId),
    summary: (chatId) => queue.summary(chatId),
    isChatBusy,
    isChatActive: isChatBusy,
    trackIndependent,
    get independentJobs() { return independentJobs; },
    get activeJobs() {
      return activeJobs;
    },
    get pendingCount() {
      return queue.length;
    },
  };
}
