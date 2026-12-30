const { executionFingerprint, assertExecutionUnchanged } = require("./execution-integrity.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { writeAtomicFile } = require("./atomic-file.cjs");

function markerPath(dataRoot) {
  return path.join(dataRoot, "pending-update-recovery.json");
}

function writeRecoveryMarker(dataRoot, names, targetVersion, { exclusive = false, recoveryId = "", beforeReplace } = {}) {
  fs.mkdirSync(dataRoot, { recursive: true });
  const destination = markerPath(dataRoot);
  const value = {
    schemaVersion: 1,
    ...(recoveryId ? { recoveryId } : {}),
    ...(exclusive && { executionFingerprint: executionFingerprint(dataRoot) }),
    targetVersion: String(targetVersion || ""),
    createdAt: new Date().toISOString(),
    botNames: [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))],
  };
  const content = JSON.stringify(value, null, 2) + "\n";
  if (!exclusive) {
    // A guarded checkpoint owns its retries so it can yield between attempts.
    writeAtomicFile(destination, content, { beforeReplace, retrySync: !beforeReplace });
    return value;
  }
  const temporary = `${destination}.${process.pid}.${require("node:crypto").randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    fs.linkSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return value;
}

function readRecoveryMarker(dataRoot, strict = false) {
  try {
    const raw = fs.readFileSync(markerPath(dataRoot), "utf8").replace(/^\uFEFF/, "");
    const value = JSON.parse(raw);
    if (value?.schemaVersion !== 1 || !Array.isArray(value.botNames)
      || value.botNames.some(name => typeof name !== "string" || !name.trim())) throw Error("更新恢复文件格式不正确");
    return value;
  } catch (error) {
    if (strict && error.code !== "ENOENT") throw error;
    return null;
  }
}

// A recovery marker also covers manually started Bots. Expose only names
// and status, never recovery identifiers, exception details or disk paths.
// Reading this projection must not acknowledge or restart anything.
function inspectUpdateRecovery(dataRoot) {
  try {
    const marker = readRecoveryMarker(dataRoot, true);
    return marker?.botNames.length ? { status: "pending", names: [...new Set(marker.botNames)] } : null;
  } catch {
    return { status: "unreadable" };
  }
}

function clearRecoveryMarker(dataRoot) {
  fs.rmSync(markerPath(dataRoot), { force: true });
}

async function restoreUpdateBots(dataRoot, startBot, { concurrency = 6 } = {}) {
  const marker = readRecoveryMarker(dataRoot, true);
  if (!marker) return { restored: [], failed: [] };
  assertExecutionUnchanged(dataRoot, marker.executionFingerprint);
  const slots = new Array(marker.botNames.length);
  const limit = Math.max(1, Math.min(16, Number(concurrency) || 6, marker.botNames.length));
  let cursor = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (cursor < marker.botNames.length) {
      const idx = cursor;
      cursor += 1;
      const name = marker.botNames[idx];
      try {
        await startBot(name);
        slots[idx] = { ok: true, name };
      } catch (error) {
        slots[idx] = { ok: false, name, error: String(error?.message || error) };
      }
    }
  }));
  const restored = [];
  const failed = [];
  for (const item of slots) {
    if (!item) continue;
    if (item.ok) restored.push(item.name);
    else failed.push({ name: item.name, error: item.error });
  }
  const expected = JSON.stringify(marker);
  const pending = failed.map(item => item.name);
  function checkBatch() {
    if (JSON.stringify(readRecoveryMarker(dataRoot, true)) !== expected) {
      throw new Error("升级恢复记录已变化，已保留当前记录。");
    }
  }
  // Keep at most twelve writes. Windows sharing violations have lasted over
  // four seconds. Yield between attempts, and never run the starts again.
  const maxAttempts = 12;
  for (let attempt = 0; ; attempt++) {
    try {
      checkBatch();
      if (!pending.length) clearRecoveryMarker(dataRoot);
      else writeRecoveryMarker(dataRoot, pending, marker.targetVersion, {
        recoveryId: marker.recoveryId,
        beforeReplace: checkBatch,
      });
      break;
    } catch (error) {
      if (!["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
      if (attempt + 1 === maxAttempts) {
        const status = pending.length ? "本轮未恢复 " + pending.join("、") : "本轮启动均已返回成功";
        throw Object.assign(new Error(status + "。恢复名单更新失败（" + error.code + "），请核对在线状态和原名单。"), {
          code: error.code, failedBotNames: pending,
        });
      }
      await delay(Math.min(20 * 2 ** attempt, 750));
    }
  }
  return { restored, failed };
}

module.exports = {
  inspectUpdateRecovery,
  clearRecoveryMarker,
  markerPath,
  readRecoveryMarker,
  restoreUpdateBots,
  writeRecoveryMarker,
};
