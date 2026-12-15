const fs = require("node:fs");
const path = require("node:path");

function markerPath(dataRoot) {
  return path.join(dataRoot, "pending-update-recovery.json");
}

function writeRecoveryMarker(dataRoot, names, targetVersion) {
  fs.mkdirSync(dataRoot, { recursive: true });
  const destination = markerPath(dataRoot);
  const temporary = `${destination}.${process.pid}.tmp`;
  const value = {
    schemaVersion: 1,
    targetVersion: String(targetVersion || ""),
    createdAt: new Date().toISOString(),
    botNames: [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))],
  };
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.rmSync(destination, { force: true });
  fs.renameSync(temporary, destination);
  return value;
}

function readRecoveryMarker(dataRoot) {
  try {
    const raw = fs.readFileSync(markerPath(dataRoot), "utf8").replace(/^\uFEFF/, "");
    const value = JSON.parse(raw);
    if (value?.schemaVersion !== 1 || !Array.isArray(value.botNames)) return null;
    return value;
  } catch {
    return null;
  }
}

function clearRecoveryMarker(dataRoot) {
  fs.rmSync(markerPath(dataRoot), { force: true });
}

async function restoreUpdateBots(dataRoot, startBot, { concurrency = 6 } = {}) {
  const marker = readRecoveryMarker(dataRoot);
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
  if (!failed.length) {
    clearRecoveryMarker(dataRoot);
  } else {
    writeRecoveryMarker(dataRoot, failed.map((item) => item.name), marker.targetVersion);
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
