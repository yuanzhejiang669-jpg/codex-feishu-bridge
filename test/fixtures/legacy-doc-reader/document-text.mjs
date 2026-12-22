import { Worker } from "node:worker_threads";

// Parse only bytes from an already verified upload. No file name, credentials,
// network URL, macro or external relationship is needed by the worker.
export async function documentText(bytes, extension, signal) {
  signal?.throwIfAborted();
  const data = new Uint8Array(bytes);
  const worker = new Worker(new URL("./document-worker.mjs", import.meta.url), {
    workerData: { data, extension }, transferList: [data.buffer], env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24 },
  });
  let timer, abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      worker.once("message", resolve);
      worker.once("error", () => resolve(null));
      worker.once("exit", () => resolve(null));
      timer = setTimeout(() => resolve(null), 15_000);
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await worker.terminate();
  }
}
