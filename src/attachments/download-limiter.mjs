// A scheduling limit affects simultaneous network transfers only. No item is
// dropped or merged. A chat and a message have separate pools and defaults.
export function createDownloadLimiter(limit, fallback, onIdle) {
  const n = Number(limit);
  const maximum = Number.isSafeInteger(n) && n > 0 ? n : fallback;
  let active = 0;
  const queued = [];
  function next() {
    while (active < maximum && queued.length) {
      const task = queued.shift();
      active++;
      Promise.resolve().then(task.fn).then(task.resolve, task.reject).finally(() => {
        active--;
        next();
        if (!active && !queued.length) onIdle?.();
      });
    }
  }
  return fn => new Promise((resolve, reject) => {
    queued.push({ fn, resolve, reject });
    next();
  });
}
