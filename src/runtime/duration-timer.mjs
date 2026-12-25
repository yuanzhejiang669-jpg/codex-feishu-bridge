// Node shortens a delay above 2^31-1 ms to 1 ms. Keep the user's full
// duration and use a monotonic clock for subsequent slices.
const MAX_DELAY = 0x7fffffff;
const cancel = Symbol("cancel");

export function scheduleTimeout(callback, delay, clock = performance, timer = setTimeout, clear = clearTimeout) {
  if (delay <= MAX_DELAY) return timer(callback, delay);
  if (!Number.isSafeInteger(delay)) throw new RangeError("定时器时长须为可精确表示的毫秒数");
  const start = clock.now();
  let active, unreferenced = false, cancelled = false;
  const handle = {
    [cancel]() { cancelled = true; clear(active); },
    unref() { unreferenced = true; active?.unref?.(); return handle; },
  };
  function check() {
    if (cancelled) return;
    const remaining = delay - (clock.now() - start);
    if (remaining <= 0) return callback();
    active = timer(check, Math.min(MAX_DELAY, Math.ceil(remaining)));
    if (unreferenced) active?.unref?.();
  }
  check();
  return handle;
}

export function cancelTimeout(handle) {
  if (handle?.[cancel]) handle[cancel]();
  else clearTimeout(handle);
}
