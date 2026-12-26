import { writeAtomic } from "./atomic-write.cjs";
import fs from "node:fs";

const TRANSIENT_RENAME_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

export function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function loadJsonWithCorruptBackup(
  filePath,
  validate,
  emptyFactory,
  log = () => {},
  { renameSync = fs.renameSync, retryDelaysMs = [50, 50, 50] } = {},
) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error?.code === "ENOENT") return emptyFactory();
    throw error;
  }
  try {
    const parsed = JSON.parse(raw);
    if (typeof validate !== "function" || validate(parsed)) return parsed;
    throw new Error("schema validation failed");
  } catch (parseError) {
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    let lastRenameError = null;
    let backedUp = false;
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      try {
        renameSync(filePath, backupPath);
        backedUp = true;
        break;
      } catch (renameError) {
        lastRenameError = renameError;
        const delayMs = retryDelaysMs[attempt];
        if (!TRANSIENT_RENAME_CODES.has(renameError?.code) || delayMs === undefined) {
          throw renameError;
        }
        Atomics.wait(SLEEP_BUFFER, 0, 0, delayMs);
      }
    }
    if (!backedUp) throw lastRenameError || new Error(`failed to back up corrupt state file: ${filePath}`);
    log("ERROR", "corrupt state file backed up before reinitialization", {
      filePath,
      backupPath,
      error: String(parseError?.message || parseError),
    });
    return emptyFactory();
  }
}

export function writeJsonFileAtomicSync(file, value, { space = 2 } = {}) {
  const json = JSON.stringify(value, null, space);
  if (json === undefined) throw new TypeError("JSON value is not serializable");
  writeTextFileAtomicSync(file, json);
}

export function writeTextFileAtomicSync(file, text) {
  writeAtomic(file, text, existingFileMode(file));
}

// The official client does not take the bridge's sidebar lock. Re-read the
// exact input after fsync, before every rename, and recompute on conflict.
// A caller changing the scope of a destructive action must use attempts=1.
export function mergeTextFileAtomicSync(file, change, { attempts = 3, beforeReplace } = {}) {
  const read = () => {
    try { return fs.readFileSync(file, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  };
  for (let attempt = 1; ; attempt++) {
    const previous = read();
    const next = change(previous);
    if (next == null || next === false || next === previous) return false;
    try {
      writeAtomic(file, next, existingFileMode(file), () => {
        beforeReplace?.();
        if (read() !== previous) throw Object.assign(new Error("目标文件已被其他进程更新。"), { code: "STATE_CHANGED" });
      });
      return true;
    } catch (error) {
      if (error.code !== "STATE_CHANGED" || attempt >= attempts) throw error;
    }
  }
}

export function recordsMatchColumns(current, expected, columns) {
  if (!current || !expected) return false;
  return [...columns].every((column) => {
    const currentValue = current[column] ?? null;
    const expectedValue = expected[column] ?? null;
    return Object.is(currentValue, expectedValue);
  });
}

export function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {}

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {}
  }
  return null;
}

export function findDeepKey(value, key) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, key)) return value[key];
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findDeepKey(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const item of Object.values(value)) {
    const found = findDeepKey(item, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function existingFileMode(file) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return 0o600;
  }
}
