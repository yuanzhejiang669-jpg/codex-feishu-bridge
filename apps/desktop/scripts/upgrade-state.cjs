// Shared by the unattended Windows upgrade and its read-only preflight.
const fs = require("node:fs");
const path = require("node:path");
const { managedRuntimeRoot } = require("../src/main/services/supervisor.cjs");
const { activeRunCount } = require("../src/main/services/bridge-discovery.cjs");
const { inspectBridgeOwners } = require("../../../src/runtime/bridge-process-identity.cjs");

function read(file, optional = false) {
  try { return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim(); }
  catch (error) { if (optional && error.code === "ENOENT") return null; throw error; }
}

function inspectUpgradeState(root, inspect = inspectBridgeOwners) {
  const managed = path.join(root, "managed-bots");
  const runtime = path.join(root, "runtime-localappdata");
  const instances = managedRuntimeRoot(runtime, "");
  const configs = new Map();
  for (const entry of fs.readdirSync(managed, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error("Unexpected linked Bot directory");
    if (!entry.isDirectory()) continue;
    const bot = JSON.parse(read(path.join(managed, entry.name, "bot.json")));
    if (bot?.name !== entry.name) throw new Error("Managed Bot identity mismatch: " + entry.name);
    configs.set(entry.name, bot);
  }
  if (!configs.size) throw new Error("No managed Bots found");
  for (const entry of fs.readdirSync(instances, { withFileTypes: true })) {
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
  const identities = inspect(owners);
  if (!bots.length || bots.some((bot, i) => identities[i]?.status !== "alive" || identities[i].pid !== bot.pid)) {
    throw new Error("Cannot verify every running Bridge process");
  }
  return { bots, active: bots.reduce((total, bot) => total + bot.active, 0) };
}

module.exports = { inspectUpgradeState };
if (require.main === module) {
  try { console.log(JSON.stringify(inspectUpgradeState(process.argv[2]))); }
  catch (error) {
    console.error(error instanceof SyntaxError ? "Unreadable managed Bot JSON" : error.message);
    process.exitCode = 1;
  }
}
