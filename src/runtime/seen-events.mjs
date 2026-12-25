import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { writeJsonFileAtomicSync } from "../utils/json.mjs";

export function createSeenEventsStore({
  seenPath,
  eventLocksDir,
  instanceName = "",
  processId = process.pid,
  log = () => {},
} = {}) {
  const seen = loadSeen(seenPath);

  function saveSeen() {
    const last = [...seen].slice(-1000);
    writeJsonFileAtomicSync(seenPath, last);
  }

  function remember(id, { allowMemoryFallback = false } = {}) {
    if (!id) return false;
    if (seen.has(id)) return true;
    seen.add(id);
    if (seen.size > 1200) {
      const trimmed = [...seen].slice(-1000);
      seen.clear();
      for (const item of trimmed) seen.add(item);
    }
    try {
      saveSeen();
    } catch (error) {
      if (!allowMemoryFallback) { seen.delete(id); throw error; }
      // The exclusive event lock also deduplicates a redelivery after restart.
      // Do not swallow the first delivery just because the summary is unavailable.
      log("WARN", "event summary write failed; continuing delivery", { code: error.code });
    }
    return false;
  }

  function eventLockPath(id) {
    const hash = crypto.createHash("sha256").update(String(id || "")).digest("hex").slice(0, 32);
    return path.join(eventLocksDir, `${hash}.json`);
  }

  function cleanupOldEventLocks() {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    try {
      for (const entry of fs.readdirSync(eventLocksDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const file = path.join(eventLocksDir, entry.name);
        const stat = fs.statSync(file);
        if (stat.mtimeMs < cutoff) fs.rmSync(file, { force: true });
      }
    } catch (error) {
      log("WARN", "event lock cleanup failed", { error: String(error.message || error) });
    }
  }

  function rememberEvent(id, messageId = "", legacyId = "") {
    if (!id) return false;
    if (seen.has(id)) return true;

    // An upgraded instance may still have an event-id-only receipt.
    if (legacyId && legacyId !== id && (seen.has(legacyId) || fs.existsSync(eventLockPath(legacyId)))) return true;
    const file = eventLockPath(id);
    let fd;
    try {
      fd = fs.openSync(file, "wx");
      fs.writeFileSync(fd, JSON.stringify({
        id,
        messageId,
        pid: processId,
        instance: instanceName,
        createdAt: Date.now(),
      }, null, 2), "utf8");
    } catch (error) {
      if (error?.code === "EEXIST") return true;
      log("WARN", "event lock failed; falling back to local dedupe", {
        id,
        messageId,
        error: String(error.message || error),
      });
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch (error) { log("WARN", "event lock close failed", { code: error.code }); }
      }
    }

    // If neither store can record a claim, do not submit an untracked action.
    remember(id, { allowMemoryFallback: fd !== undefined });
    return false;
  }

  return {
    cleanupOldEventLocks,
    eventLockPath,
    remember,
    rememberEvent,
    saveSeen,
    seen,
  };
}

function loadSeen(seenPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(seenPath, "utf8").replace(/^\uFEFF/, ""));
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}
