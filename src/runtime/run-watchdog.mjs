import { scheduleTimeout, cancelTimeout } from "./duration-timer.mjs";
export function createRunWatchdog(label, onTimeout, {
  totalMs = 0,
  idleMs = 0,
} = {}) {
  let timedOut = false;
  let reason = "";
  let pauses = 0;
  let disposed = false;
  let totalTimer = null;
  let idleTimer = null;

  const fire = (message) => {
    if (timedOut) return;
    timedOut = true;
    reason = message;
    onTimeout?.(message);
  };

  const armIdleTimer = () => {
    cancelTimeout(idleTimer);
    idleTimer = null;
    if (disposed || pauses || !hasDuration(idleMs)) return;
    idleTimer = scheduleTimeout(() => {
      fire(`${label} idle timed out after ${Math.round(idleMs / 1000)}s without progress`);
    }, idleMs);
    idleTimer.unref?.();
  };

  if (hasDuration(totalMs)) {
    totalTimer = scheduleTimeout(() => {
      fire(`${label} timed out after ${Math.round(totalMs / 1000)}s`);
    }, totalMs);
    totalTimer.unref?.();
  }
  armIdleTimer();

  return {
    touch: armIdleTimer,
    pauseIdle(paused) {
      pauses = Math.max(0, pauses + (paused ? 1 : -1));
      armIdleTimer();
    },
    get timedOut() {
      return timedOut;
    },
    get reason() {
      return reason;
    },
    clear() {
      disposed = true;
      cancelTimeout(totalTimer);
      cancelTimeout(idleTimer);
    },
  };
}

function hasDuration(value) {
  return Number.isFinite(Number(value)) && Number(value) > 0;
}
