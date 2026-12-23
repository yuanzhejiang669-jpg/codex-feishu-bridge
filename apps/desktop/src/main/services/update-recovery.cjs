const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { writeAtomicFile } = require("./atomic-file.cjs");

function markerPath(dataRoot) {
  return path.join(dataRoot, "pending-update-recovery.json");
}

function writeRecoveryMarker(dataRoot, names, targetVersion, { exclusive = false, recoveryId = "" } = {}) {
  fs.mkdirSync(dataRoot, { recursive: true });
  const destination = markerPath(dataRoot);
  const value = {
    schemaVersion: 1,
    ...(recoveryId ? { recoveryId } : {}),
    targetVersion: String(targetVersion || ""),
    createdAt: new Date().toISOString(),
    botNames: [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))],
  };
  const content = JSON.stringify(value, null, 2) + "\n";
  if (!exclusive) {
    // Retry only the marker replacement. Never repeat the start operations.
    writeAtomicFile(destination, content);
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

function clearRecoveryMarker(dataRoot) {
  fs.rmSync(markerPath(dataRoot), { force: true });
}

async function restoreUpdateBots(dataRoot, startBot, { concurrency = 6 } = {}) {
  const marker = readRecoveryMarker(dataRoot, true);
  if (!marker) return { restored: [], failed: [] };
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
  // A Windows file lock can outlast the short synchronous rename retries.
  // Only retry the checkpoint, never the starts. Re-check the marker after
  // each wait so that an older batch cannot clear a newer installation.
  const waits = [100, 250, 500];
  for (let attempt = 0; ; attempt++) {
    try {
      if (JSON.stringify(readRecoveryMarker(dataRoot, true)) !== JSON.stringify(marker)) {
        throw new Error("升级恢复记录已变化，已保留当前记录。");
      }
      if (!failed.length) clearRecoveryMarker(dataRoot);
      else writeRecoveryMarker(dataRoot, failed.map(item => item.name), marker.targetVersion, { recoveryId: marker.recoveryId });
      break;
    } catch (error) {
      if (attempt >= waits.length || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
      await delay(waits[attempt]);
    }
  }
  return { restored, failed };
}

module.exports = {
  clearRecoveryMarker,
  markerPath,
  readRecoveryMarker,
  restoreUpdateBots,
  writeRecoveryMarker,
};
