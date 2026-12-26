import fs from "node:fs";
import { safeJson } from "./errors.mjs";
import { diagnosticField, redactDiagnostics } from "./secret-values.mjs";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_BACKUPS = 3;

export function nowIso() {
  return new Date().toISOString();
}

function logField(key, value) {
  // Retain command names for support. A user message is never a log sample.
  if (key === "contentPreview" || key === "commandText") {
    return /^\/[a-z][a-z\d_-]*$/i.test(value) ? value : "[omitted]";
  }
  return diagnosticField(key, value);
}

export function createLogger(logPath, options = {}) {
  const maxBytes = nonNegativeInteger(options.maxBytes, DEFAULT_MAX_BYTES);
  const maxBackups = nonNegativeInteger(options.maxBackups, DEFAULT_MAX_BACKUPS);
  const mirrorToConsole = options.mirrorToConsole !== false;
  let currentBytes = fileSize(logPath);

  let suppressed = 0;
  let lastWarning = -Infinity;
  let lastRotateFailure = -Infinity;
  const warn = (stage, error) => {
    // A failed diagnostic sink must never recursively enter the logger.
    suppressed++;
    const now = Date.now();
    if (now - lastWarning < 30_000) return;
    const code = /^[A-Z_0-9]{1,40}$/.test(error?.code || "") ? error.code : "IO";
    try {
      fs.writeSync(2, `[bridge] log ${stage} failed (${code}, ${suppressed}); check log storage\n`);
      suppressed = 0;
    } catch { /* stderr can share the same failed volume */ }
    lastWarning = now;
  };
  const mirror = (stream, output) => {
    try {
      // In a managed process stderr/stdout can be files or a detached pipe.
      // Using the fd avoids an asynchronous EPIPE becoming an uncaught error.
      fs.writeSync(stream.fd, output);
    } catch (error) { warn("mirror", error); }
  };

  return function log(level, message, meta = undefined) {
    let output;
    try {
      const line = meta === undefined
        ? `${nowIso()} ${level} ${message}`
        : `${nowIso()} ${level} ${message} ${safeJson(meta, logField)}`;
      output = `${redactDiagnostics(line)}\n`;
    } catch (error) {
      warn("format", error);
      return;
    }
    const bytes = Buffer.byteLength(output);
    if (maxBytes > 0 && currentBytes > 0 && currentBytes + bytes > maxBytes &&
        Date.now() - lastRotateFailure >= 1_000) {
      try {
        rotateLogFiles(logPath, maxBackups);
        currentBytes = 0;
      } catch (error) {
        lastRotateFailure = Date.now();
        currentBytes = fileSize(logPath);
        warn("rotate", error);
      }
    }
    try {
      fs.appendFileSync(logPath, output, "utf8");
      currentBytes += bytes;
    } catch (error) {
      warn("append", error);
    }
    if (mirrorToConsole) mirror(level === "ERROR" ? process.stderr : process.stdout, output);
  };
}

function rotateLogFiles(logPath, maxBackups) {
  if (!fs.existsSync(logPath)) return;
  if (!fs.lstatSync(logPath).isFile()) throw Object.assign(new Error("Unexpected log path"), { code: "EISDIR" });
  if (maxBackups === 0) {
    fs.truncateSync(logPath, 0);
    return;
  }

  for (let index = maxBackups; index >= 2; index -= 1) {
    const source = `${logPath}.${index - 1}`;
    const target = `${logPath}.${index}`;
    if (!fs.existsSync(source)) continue;
    if (!fs.lstatSync(source).isFile()) throw Object.assign(new Error("Unexpected log backup"), { code: "EISDIR" });
    fs.rmSync(target, { force: true });
    fs.renameSync(source, target);
  }
  const firstBackup = `${logPath}.1`;
  fs.rmSync(firstBackup, { force: true });
  fs.renameSync(logPath, firstBackup);
}

function fileSize(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function nonNegativeInteger(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}
