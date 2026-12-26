// Called only after obtaining the instance lock. Running tasks belong in
// runs. A pending CardKit write is an obligation to report an interruption,
// never an invitation to replay the original input.
export function separateInterruptedRuns(state, isAlive, pid = process.pid) {
  const detached = [];
  for (const [id, record] of Object.entries(state.runs || {})) {
    if (!record || typeof record !== "object" || !record.messageId || record.messageId !== id) continue;
    if (record.bridgePid && (record.bridgePid === pid || !isAlive || isAlive(record.bridgePid))) continue;
    if (record.cardId) {
      state.pendingCardRepairs ??= {};
      state.pendingCardRepairs[id] = record;
    }
    delete state.runs[id];
    detached.push(record);
  }
  return detached;
}

export function startCardRecovery({ state, isAlive, save, update, log, shutdownCallbacks, schedule = setTimeout, now = Date.now }) {
  const detached = separateInterruptedRuns(state, isAlive);
  let dirty = Boolean(detached.length);
  function persist() {
    if (!dirty) return;
    try { save(); dirty = false; }
    catch (error) { log("WARN", "interrupted card state write failed", { code: error?.code }); }
  }
  persist();
  if (!dirty && !Object.keys(state.pendingCardRepairs || {}).length) return;
  let timer, closed = false;
  function stop() {
    closed = true;
    clearTimeout(timer);
    shutdownCallbacks?.delete(stop);
  }
  shutdownCallbacks?.add(stop);
  async function repair() {
    let nextAt = Infinity;
    for (const [id, record] of Object.entries(state.pendingCardRepairs || {})) {
      if (closed) return;
      if (state.runs[id] || !record?.cardId || record.messageId !== id) continue;
      // The nearest deadline wakes this worker. Each card still has to
      // satisfy its own persisted Retry-After, even across a restart.
      if (Number.isSafeInteger(record.nextRepairAt) && record.nextRepairAt > now()) {
        nextAt = Math.min(nextAt, record.nextRepairAt);
        continue;
      }
      try {
        await update(record);
        if (closed || state.pendingCardRepairs?.[id] !== record) continue;
        delete state.pendingCardRepairs[id];
      } catch (error) {
        if (closed || state.pendingCardRepairs?.[id] !== record) continue;
        record.repairAttempts = Math.max(0, Number(record.repairAttempts) || 0) + 1;
        record.lastRepairAt = now();
        const delay = Math.min(300_000, 5000 * 2 ** Math.min(6, record.repairAttempts - 1));
        const floor = Math.ceil(Number(error?.retryAfterMs) || 0);
        record.nextRepairAt = Math.min(Number.MAX_SAFE_INTEGER, record.lastRepairAt + Math.max(delay, floor));
        nextAt = Math.min(nextAt, record.nextRepairAt);
        log("WARN", "interrupted card repair pending", { messageId: id, attempts: record.repairAttempts, code: error?.code });
      }
      dirty = true;
    }
    if (closed) return;
    if (!Object.keys(state.pendingCardRepairs || {}).length) delete state.pendingCardRepairs;
    persist();
    if (dirty) nextAt = Math.min(nextAt, now() + 30_000);
    if (Number.isFinite(nextAt)) {
      timer = schedule(run, Math.min(Math.max(0, nextAt - now()), 2_147_483_647));
      timer?.unref?.();
    } else stop();
  }
  function run() {
    void repair().catch(error => { stop(); log("WARN", "interrupted card repair stopped", { code: error?.code }); });
  }
  queueMicrotask(run);
}
