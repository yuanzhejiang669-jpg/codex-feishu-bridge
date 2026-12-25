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
  needsAttachmentLookup = () => false,
  takeTaskInput = null,
  onQueueChanged = null,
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
  const activeChats = new Set();
  let activeJobs = 0;
  let independentJobs = 0;
  // Keep immediate intake synchronous so a following text message sees the download.
  async function trackIndependent(work) {
    independentJobs++;
    try { return await work(); }
    finally { independentJobs--; }
  }
  let nextEnqueueSeq = 0;
  const dirtyChats = new Set();
  function queueChanged(chat) {
    if (!onQueueChanged || !chat || dirtyChats.has(chat)) return;
    dirtyChats.add(chat);
    queueMicrotask(() => {
      dirtyChats.delete(chat);
      try { onQueueChanged(chat); }
      catch { log("WARN", "queue status refresh failed"); }
    });
  }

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
    // Reserve an owner's one-shot reply before the normal busy-chat queue.
    // Never run a failed/expired submission again as a regular message.
    if (takeTaskInput && (!event.synthetic || (command && event.synthetic_source === "card"))) {
      const consume = takeTaskInput(stampedEvent, command);
      if (consume) {
        void trackIndependent(consume).catch(() => log("WARN", "task reply handling failed", { messageId }));
        return;
      }
    }
    if (isOutOfBandCommand(command, stampedEvent)) {
      const hook = onOutOfBandEnqueued || onCommandEnqueued;
      if (typeof hook === "function") hook(stampedEvent, command);
      void trackIndependent(() => handleOutOfBandCommand(stampedEvent, command))
        .catch((error) => log("ERROR", "out-of-band command handling failed", {
          error: String(error?.stack || error),
        }));
      return;
    }

    const chatId = chatIdOf(event);
    const chatBusy = activeChats.has(chatId);
    const wasQueued = activeJobs >= concurrency || chatBusy || queue.countForChat(chatId) > 0;
    if (typeof handleAttachmentOnlyEvent === "function" && isAttachmentOnlyEvent(stampedEvent)) {
      // A partial rich event can acquire text during mget. Reserve its FIFO
      // position while looking it up, without serializing file downloads or
      // running an independent main turn on a busy chat.
      const slot = needsAttachmentLookup(stampedEvent)
        ? { event: stampedEvent, wasQueued, pending: true } : null;
      if (slot) queue.enqueue(slot);
      let resolved;
      void trackIndependent(() => handleAttachmentOnlyEvent(stampedEvent, enriched => {
        if (slot && chatIdOf(enriched) === chatId && messageIdOf(enriched) === messageId) {
          resolved = { ...enriched, enqueueSeq, _alreadyRemembered: true };
        } else if (!slot || !chatId) {
          enqueue({ ...enriched, _alreadyRemembered: true });
        } else log("WARN", "attachment origin changed during lookup", { chatId, messageId });
      })).catch(error => log("ERROR", "attachment-only event handling failed", {
        messageId, chatId, error: String(error?.stack || error),
      })).finally(() => {
        if (!slot) return;
        if (resolved) Object.assign(slot, { event: resolved, pending: false, enriched: true });
        else queue.dequeue(entry => entry === slot);
        drain();
      });
      return;
    }

    if (wasQueued) {
      queueChanged(chatId);
      void acknowledgeQueued(stampedEvent, queue.length + activeJobs, queue.countForChat(chatId) + 1)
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
    if (!chatBusy) drain();
  }

  // Card actions and their replies arrive outside the queue. A plan writes
  // to the same native session as an ordinary turn, so claim its real slot.
  function reserveTurn(event) {
    const key = chatIdOf(event);
    if (!key || isShuttingDown() || activeChats.has(key) || queue.countForChat(key) || activeJobs >= concurrency) return null;
    const state = { event, committed: true };
    activeChats.add(key);
    inFlight.add(state);
    activeJobs++;
    return () => releaseTurn(state, key);
  }

  function releaseTurn(state, key) {
    if (!inFlight.delete(state)) return;
    activeChats.delete(key);
    activeJobs--;
    drain();
  }

  function drain() {
    if (isShuttingDown()) return;
    while (activeJobs < concurrency && queue.length) {
      const blocked = new Set();
      const entry = queue.dequeue(candidate => {
        const key = chatIdOf(candidate.event);
        if (candidate.pending) blocked.add(key);
        return !activeChats.has(key) && !blocked.has(key);
      });
      if (!entry) break;
      if (entry.wasQueued) queueChanged(chatIdOf(entry.event));
      const state = {
        event: entry.event,
        wasQueued: entry.wasQueued,
        cancelled: false,
        committed: false,
      };
      const key = chatIdOf(state.event);
      activeChats.add(key);
      inFlight.add(state);
      activeJobs += 1;
      handleEvent(state.event, {
        wasQueued: state.wasQueued,
        enriched: entry.enriched === true,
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
        .finally(() => releaseTurn(state, key));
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
    return queue.removeByMessageId(target, entry => queueChanged(chatIdOf(entry.event)))
      + cancelInFlight((event) => messageIdOf(event) === target);
  }

  function clearForChat(chatId, { all = false } = {}) {
    const target = String(chatId || "").trim();
    const matches = (event) => all || (target && chatIdOf(event) === target);
    if (!all) queueChanged(target);
    else for (const state of inFlight) queueChanged(chatIdOf(state.event));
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
    // The sequence is assigned here and cannot be supplied by an inbound message.
    // Removing a waiting item must never interrupt preflight or the running task.
    waitingForChat: chat => queue.forChat(chat).map(entry => entry.event),
    removeWaiting(chat, seq) {
      if (!chat || !Number.isSafeInteger(seq)) return false;
      const entry = queue.dequeue(({ event }) => chatIdOf(event) === chat && event.enqueueSeq === seq);
      if (entry) queueChanged(chat);
      return Boolean(entry);
    },
    removeByMessageId,
    clearForChat,
    cancelForChat,
    countForChat: (chatId) => queue.countForChat(chatId),
    summary: (chatId) => queue.summary(chatId),
    isChatBusy,
    isChatActive: isChatBusy,
    trackIndependent,
    reserveTurn,
    get independentJobs() { return independentJobs; },
    get activeJobs() {
      return activeJobs;
    },
    get pendingCount() {
      return queue.length;
    },
  };
}
