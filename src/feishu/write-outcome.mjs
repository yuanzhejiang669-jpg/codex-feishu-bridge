// Feishu returns a wait in seconds, including on older HTTP 400 responses.
// Retry-After can also be an HTTP date. Never shorten either instruction.
export function retryFloorMs(after, reset, now = Date.now()) {
  const seconds = value => /^\d+(?:\.\d+)?$/.test(value) ? Math.ceil(Number(value) * 1000) : NaN;
  const fromDate = after && /^[a-z]{3}, /i.test(after) ? Date.parse(after) - now : NaN;
  const values = [seconds(after), seconds(reset), fromDate].filter(ms =>
    Number.isSafeInteger(ms) && ms >= 0 && Number.isSafeInteger(now + ms));
  return values.length ? Math.max(...values) : null;
}

export function rateLimited(result) {
  return /\bHTTP\s*429\b|\b99991400\b/i.test(String(result?.stderr || "") + "\n" + String(result?.stdout || ""));
}

export function cliRetryFloor(result) {
  const text = String(result?.stderr || "") + "\n" + String(result?.stdout || "");
  const after = text.match(/\bretry-after["']?\s*:\s*["']?([a-z]{3}, [^\r\n"]*? GMT|\d+(?:\.\d+)?)/i)?.[1];
  const reset = text.match(/\bx-ogw-ratelimit-reset["']?\s*:\s*["']?(\d+(?:\.\d+)?)/i)?.[1];
  return retryFloorMs(after, reset);
}

export function ambiguousWrite(value) {
  return /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNABORTED|socket hang up|deadline exceeded|Feishu write outcome unknown|aborted|broken pipe|\bEOF\b|HTTP\s*5\d\d|HTTP\s*2\d\d code 0\b/i.test(String(value || ""));
}

export function canRetryLarkCall(args, options = {}) {
  if (args[0] === "drive") return ["batch_query", "list", "get"].includes(args[2]);
  if (args[0] === "im" && args[2] === "create") return false;
  if (args[0] === "im" && ["+messages-send", "+messages-reply"].includes(args[1])) {
    return args.includes("--idempotency-key") && Boolean(args[args.indexOf("--idempotency-key") + 1]);
  }
  if (args[0] !== "api" || !["POST", "PATCH"].includes(args[1])) return true;
  if (args[1] === "PATCH" || !/^\/open-apis\/im\/v1\/messages(?:\/[^/]+\/reply)?$/.test(args[2] || "")) return false;
  if (options.messageUuid) return true;
  const data = args.includes("--data") ? args[args.indexOf("--data") + 1] : "";
  try { return Boolean(JSON.parse(data === "-" ? options.stdin : data)?.uuid); }
  catch { return false; }
}
