// Shared by the unattended Windows upgrade and its read-only preflight.
const fs = require("node:fs");
const path = require("node:path");
const { managedRuntimeRoot, resolveBridgeIdentityModule } = require("./supervisor.cjs");
const { activeRunCount } = require("./bridge-discovery.cjs");

function read(file, optional = false) {
  try { return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim(); }
  catch (error) { if (optional && error.code === "ENOENT") return null; throw error; }
}

function entries(dir, optional) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if (optional && error.code === "ENOENT") return []; throw error; }
}

function collect(root, allowEmpty = false) {
  const managed = path.join(root, "managed-bots");
  const runtime = path.join(root, "runtime-localappdata");
  const instances = managedRuntimeRoot(runtime, "");
  const configs = new Map();
  for (const entry of entries(managed, allowEmpty)) {
    if (entry.isSymbolicLink()) throw new Error("Unexpected linked Bot directory");
    if (!entry.isDirectory()) continue;
    const bot = JSON.parse(read(path.join(managed, entry.name, "bot.json")));
    if (bot?.name !== entry.name) throw new Error("Managed Bot identity mismatch: " + entry.name);
    configs.set(entry.name, bot);
  }
  if (!allowEmpty && !configs.size) throw new Error("No managed Bots found");
  for (const entry of entries(instances, allowEmpty)) {
    if (entry.isSymbolicLink()) throw new Error("Unexpected linked runtime directory");
    if (entry.isDirectory() && !configs.has(entry.name)) {
      const state = path.join(instances, entry.name, "state");
      if (["bridge.pid", "bridge.lock.json", "active-runs.json"].some((file) => fs.existsSync(path.join(state, file)))) {
        throw new Error("Unmanaged runtime requires inspection: " + entry.name);
      }
    }
  }

  const bots = [];
  const owners = [];
  for (const [name, bot] of configs) {
    const state = path.join(managedRuntimeRoot(runtime, name), "state");
    const pid = read(path.join(state, "bridge.pid"), true);
    const lock = read(path.join(state, "bridge.lock.json"), true);
    const raw = read(path.join(state, "active-runs.json"), true);
    let active = 0;
    if (raw !== null) {
      const value = JSON.parse(raw);
      if (!value?.runs || typeof value.runs !== "object" || Array.isArray(value.runs)) {
        throw new Error("Invalid active run state: " + name);
      }
      active = activeRunCount(value);
    }
    if (!bot.autoStart && pid === null && lock === null && !active) continue;
    const owner = JSON.parse(lock);
    if (!/^[1-9]\d*$/.test(pid) || owner?.pid !== Number(pid) || owner.instance !== name || !owner.entryPath) {
      throw new Error("Missing or mismatched Bridge identity: " + name);
    }
    // Older Bridges created neither file until the first conversation.
    if (raw === null && (owner.tracksActiveRuns || fs.existsSync(path.join(state, "sessions.json"))
      || !fs.existsSync(path.join(state, "launch-config.json")))) {
      throw new Error("Missing active run state: " + name);
    }
    owners.push(owner);
    bots.push({ name, pid: owner.pid, active, autoStart: !!bot.autoStart, firstRun: raw === null });
  }
  return { bots, owners };
}

function validate(bots, identities, allowEmpty = false) {
  if ((!allowEmpty && !bots.length) || bots.some((bot, i) => identities[i]?.status !== "alive" || identities[i].pid !== bot.pid)) {
    throw new Error("Cannot verify every running Bridge process");
  }
  return { bots, active: bots.reduce((total, bot) => total + bot.active, 0) };
}

function inspectUpgradeState(root, inspect = resolveBridgeIdentityModule().inspectBridgeOwners) {
  const { bots, owners } = collect(root);
  return validate(bots, inspect(owners));
}

// Read-only coverage reporting may have no subjects. Installation always uses inspectUpgradeState.
function inspectUpgradeCoverage(root, inspect = resolveBridgeIdentityModule().inspectBridgeOwners) {
  const { bots, owners } = collect(root, true);
  const snapshot = validate(bots, inspect(owners), true);
  return { ...snapshot, onlineVerification: bots.length ? "snapshot-only" : "unverified-no-online-bots" };
}

async function inspectDesktopUpgrade(root, inspect = resolveBridgeIdentityModule().inspectBridgeOwnersAsync) {
  const { bots, owners } = collect(root, true);
  validate(bots, await inspect(owners), true);
  return bots.map(bot => ({ name: bot.name, online: true, processId: bot.pid, activeRunCount: bot.active }));
}

function ensureStopped(root) {
  // Even a newly launched manual Bot must block the installation.
  const runtime = path.join(root, "runtime-localappdata");
  for (const entry of entries(managedRuntimeRoot(runtime, ""), true)) {
    if (entry.isSymbolicLink()) throw Error("Unexpected linked runtime directory");
    if (!entry.isDirectory()) continue;
    const state = path.join(managedRuntimeRoot(runtime, entry.name), "state");
    const raw = read(path.join(state, "active-runs.json"), true);
    if (raw !== null) {
      const runs = JSON.parse(raw)?.runs;
      if (!runs || typeof runs !== "object" || Array.isArray(runs) || Object.values(runs).some(v => v != null)) {
        throw Error("无法确认 Bot 已空闲：" + entry.name);
      }
    }
    for (const name of ["bridge.pid", "bridge.lock.json", "bridge.stop"]) {
      if (read(path.join(state, name), true) !== null) throw Error("Bot 尚未安全退出：" + entry.name);
    }
  }
}

module.exports = { inspectDesktopUpgrade, inspectUpgradeState, inspectUpgradeCoverage, ensureStopped };
