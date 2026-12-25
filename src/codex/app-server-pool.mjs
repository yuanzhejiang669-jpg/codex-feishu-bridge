import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
export function createAppServerPool({
  createClient,
  maxSize = 1,
  idleTtlMs = 30 * 60_000,
  log = () => {},
  now = () => Date.now(),
  setTimer = scheduleTimeout,
  clearTimer = cancelTimeout,
} = {}) {
  if (typeof createClient !== "function") {
    throw new Error("App-server pool requires createClient");
  }

  const capacity = Math.max(1, Math.floor(Number(maxSize) || 1));
  const ttlMs = Math.max(0, Number(idleTtlMs) || 0);
  const entries = new Set();
  const waiters = [];
  let closed = false;
  const identityFor = (options = {}) => JSON.stringify([
    options.codexHome || "", options.cwd || "", options.provider || "",
    options.accountAlias || "", options.configIdentity || "", options.credentialIdentity || "",
  ]);

  function createEntry(options = {}) {
    const client = createClient(options);
    const entry = {
      client,
      accountAlias: options.accountAlias || "",
      identity: identityFor(options),
      busy: false,
      stopping: false,
      initialized: false,
      initializationResult: null,
      idleTimer: null,
      createdAt: now(),
      lastReleasedAt: 0,
    };
    entries.add(entry);
    return entry;
  }

  function cancelIdleTimer(entry) {
    if (!entry?.idleTimer) return;
    clearTimer(entry.idleTimer);
    entry.idleTimer = null;
  }

  function removeEntry(entry) {
    if (!entry || !entries.has(entry)) return false;
    cancelIdleTimer(entry);
    entries.delete(entry);
    return true;
  }

  async function stopEntry(entry, reason) {
    if (!entry || !entries.has(entry) || entry.stopping) return;
    entry.stopping = true;
    cancelIdleTimer(entry);
    log("INFO", "app-server pool stopping client", {
      pid: entry.client?.child?.pid || 0,
      reason,
      ageMs: Math.max(0, now() - entry.createdAt),
    });
    try {
      await entry.client?.stop?.();
    } finally {
      entries.delete(entry);
    }
  }

  function reusableEntry(options = {}) {
    for (const entry of entries) {
      if (!entry.busy && !entry.stopping && !entry.client?.closed && entry.identity === identityFor(options)) return entry;
    }
    return null;
  }

  function pruneClosedEntries() {
    for (const entry of [...entries]) {
      if (!entry.busy && !entry.stopping && entry.client?.closed) removeEntry(entry);
    }
  }

  function createLease(entry) {
    cancelIdleTimer(entry);
    entry.busy = true;
    let released = false;
    const initializedBeforeAcquire = entry.initialized;

    return {
      client: entry.client,
      initializedBeforeAcquire,
      get initialized() {
        return entry.initialized;
      },
      get initializationResult() {
        return entry.initializationResult;
      },
      async ensureInitialized(initialize) {
        if (entry.initialized) {
          return {
            result: entry.initializationResult,
            warm: true,
            durationMs: 0,
          };
        }
        const startedAt = now();
        const result = await initialize(entry.client);
        entry.initialized = true;
        entry.initializationResult = result;
        return {
          result,
          warm: false,
          durationMs: Math.max(0, now() - startedAt),
        };
      },
      async release({ discard = false, reason = "" } = {}) {
        if (released) return;
        released = true;
        // An open-ended active pool need not keep every process from a
        // burst warm. Only retire extra idle clients after the last task.
        const surplusIdle = !Number.isFinite(capacity) &&
          [...entries].some(other => other !== entry && !other.busy && !other.stopping && !other.client?.closed);
        if (discard || entry.client?.closed || closed || ttlMs === 0 || surplusIdle) {
          await stopEntry(entry, reason || (discard ? "discarded" : "released"));
          dispatchWaiters();
          return;
        }

        entry.busy = false;
        entry.lastReleasedAt = now();
        if (waiters.length) {
          dispatchWaiters();
          return;
        }
        entry.idleTimer = setTimer(() => {
          entry.idleTimer = null;
          if (!entry.busy) {
            void stopEntry(entry, "idle-ttl").then(dispatchWaiters);
          }
        }, ttlMs);
        entry.idleTimer?.unref?.();
      },
    };
  }

  async function acquire(options = {}) {
    if (closed) throw new Error("App-server pool is closed");
    pruneClosedEntries();
    const reusable = reusableEntry(options);
    if (reusable) return createLease(reusable);
    const retired = retireMismatchedIdle(options);
    if (retired) {
      await retired;
      return acquire(options);
    }
    if (entries.size < capacity) {
      return createLease(createEntry(options));
    }
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject, options, queuedAt: now() });
    });
  }

  function dispatchWaiters() {
    if (closed) {
      const error = new Error("App-server pool is closed");
      for (const waiter of waiters.splice(0)) waiter.reject(error);
      return;
    }
    pruneClosedEntries();
    while (waiters.length) {
      let entry = reusableEntry(waiters[0].options);
      if (!entry) {
        const retired = retireMismatchedIdle(waiters[0].options);
        if (retired) {
          void retired.then(dispatchWaiters);
          return;
        }
      }
      if (!entry && entries.size < capacity) {
        const waiter = waiters.shift();
        try {
          entry = createEntry(waiter.options);
          waiter.resolve(createLease(entry));
        } catch (error) {
          waiter.reject(error);
        }
        continue;
      }
      if (!entry) return;
      const waiter = waiters.shift();
      waiter.resolve(createLease(entry));
    }
  }

  function retireMismatchedIdle(options) {
    if (Number.isFinite(capacity) && entries.size < capacity) return null;
    for (const entry of entries) {
      if (!entry.busy && !entry.stopping && entry.identity !== identityFor(options)) {
        return stopEntry(entry, "configuration-identity-changed");
      }
    }
    return null;
  }

  async function closeAll(reason = "shutdown") {
    if (closed) return;
    closed = true;
    dispatchWaiters();
    await Promise.all([...entries].map((entry) => stopEntry(entry, reason)));
  }

  function stats() {
    let busy = 0;
    let initialized = 0;
    for (const entry of entries) {
      if (entry.busy) busy += 1;
      if (entry.initialized) initialized += 1;
    }
    return {
      size: entries.size,
      busy,
      idle: entries.size - busy,
      initialized,
      waiting: waiters.length,
      maxSize: Number.isFinite(capacity) ? capacity : "unlimited",
      idleTtlMs: ttlMs,
    };
  }

  return {
    acquire,
    closeAll,
    stats,
  };
}
