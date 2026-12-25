import { constants, isUtf8 } from "node:buffer";

// The limit is on one native response frame, never an attachment or a
// complete turn. Decode once, after newline, including split UTF-8 scalars.
export const MAX_ALLOWED_LINE_BYTES = constants.MAX_STRING_LENGTH;
export const DEFAULT_MAX_LINE_BYTES = MAX_ALLOWED_LINE_BYTES;

export function lineLimit(configured) {
  const n = Number(configured);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, MAX_ALLOWED_LINE_BYTES) : DEFAULT_MAX_LINE_BYTES;
}

export function createNativeJsonl(engine, limit, diagnostic = () => {}) {
  const chunks = [];
  let length = 0;
  function fault(code) {
    const message = code === "NATIVE_FRAME_LIMIT"
      ? engine + " stdout line exceeded " + limit + " bytes limit"
      : engine + " 原生消息无法按 UTF-8 JSON 解码";
    // JSON.parse's error message may contain the source fragment. Don't
    // attach it to the exception, logs, or native owner confirmation.
    const error = Object.assign(new Error(message), { code, engine, bufferedBytes: length });
    chunks.length = length = 0;
    throw error;
  }
  function* read(chunk) {
    const end = chunk == null;
    const bytes = end ? Buffer.alloc(0) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let pos = 0; pos < bytes.length || (end && length);) {
      const nl = bytes.indexOf(10, pos);
      const segment = bytes.subarray(pos, nl < 0 ? bytes.length : nl);
      length += segment.length;
      if (length > limit) fault("NATIVE_FRAME_LIMIT");
      if (nl < 0 && !end) {
        if (segment.length) chunks.push(segment);
        return;
      }
      const raw = chunks.length ? Buffer.concat([...chunks, segment], length) : segment;
      pos = nl < 0 ? bytes.length : nl + 1;
      chunks.length = length = 0;
      if (!raw.length) continue;
      if (!isUtf8(raw)) fault("NATIVE_FRAME_INVALID");
      const line = raw.toString("utf8").trim();
      if (!line) continue;
      if (!line.startsWith("{")) {
        // Some wrappers print a banner before the first RPC.
        diagnostic(raw.length);
        continue;
      }
      let value;
      try { value = JSON.parse(line); }
      catch { fault("NATIVE_FRAME_INVALID"); }
      yield value;
    }
  }
  return { read };
}
