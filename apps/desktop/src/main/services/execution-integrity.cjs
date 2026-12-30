const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { codexPermissions } = require("./codex-permissions.cjs");

// Compare choices for online and offline Bots and pending registrations.
// Neither credentials nor raw CLI responses belong in a recovery marker.
function readObject(file, optional = false) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
    return value;
  } catch (error) {
    if (optional && error.code === "ENOENT") return {};
    throw new Error("无法核对执行权限，请检查 " + path.basename(file));
  }
}

function executionFingerprint(dataRoot) {
  const settings = readObject(path.join(dataRoot, "desktop-settings.json"), true);
  const queue = readObject(path.join(dataRoot, "workspace-factory.json"), true);
  const factory = queue.factory || {};
  const managed = path.join(dataRoot, "managed-bots");
  let entries;
  try { entries = fs.readdirSync(managed, { withFileTypes: true }); }
  catch (error) { if (error.code !== "ENOENT") throw error; entries = []; }
  const rows = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.isSymbolicLink()) throw new Error("无法核对链接目录中的 Bot 权限");
    if (!entry.isDirectory()) continue;
    const bot = readObject(path.join(managed, entry.name, "bot.json"));
    if (bot.name !== entry.name) throw new Error("无法核对 Bot 权限归属");
    rows.push([bot.name, bot.engine || "codex", codexPermissions(bot.codex),
      bot.claude?.permissionMode || "", bot.antigravity?.permissionMode || "", bot.antigravity?.fullAccessScope || "",
      ...(bot.antigravity?.ownerPlanExecution === true ? ["ownerPlanExecution"] : [])]);
  }
  const queued = (queue.bots || []).filter(bot => bot.status !== "created")
    .map(bot => [bot.name, bot.engine, codexPermissions(bot.codex), bot.permissionMode, bot.fullAccessScope]);
  const choices = [settings.ownerOpenId || "", settings.fullAccessForNewBots === true, rows,
    queued.length ? [factory.engine, codexPermissions(factory.codex), factory.permissionMode, factory.fullAccessScope, queued] : []];
  return createHash("sha256").update(JSON.stringify(choices)).digest("hex");
}

function assertExecutionUnchanged(root, expected) {
  if (expected !== undefined && executionFingerprint(root) !== expected) {
    throw Object.assign(new Error("升级前后 Bot 执行权限或归属发生变化。已暂停恢复，请核对设置和更新恢复记录。"),
      { code: "BOT_PERMISSION_DRIFT" });
  }
}

module.exports = { executionFingerprint, assertExecutionUnchanged };
