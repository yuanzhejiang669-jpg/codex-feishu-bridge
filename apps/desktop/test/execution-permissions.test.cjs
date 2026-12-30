const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { normalizeBotInput } = require("../src/main/services/bot-setup.cjs");
const { previewWorkspaceFactory } = require("../src/main/services/workspace-factory.cjs");
const { directBridgeEnvironment } = require("../src/main/services/supervisor.cjs");
const { updateManagedBotConfig } = require("../src/main/services/bot-config-editor.cjs");
const { readPendingCodexReload } = require("../src/main/services/codex-reconfiguration.cjs");
const { readDesktopSettings, writeDesktopSettings } = require("../src/main/services/desktop-settings.cjs");
const { executionFingerprint } = require("../src/main/services/execution-integrity.cjs");
const { executionStatus } = require("../src/main/services/execution-status.cjs");
const { migrateDesktopData } = require("../src/main/services/data-migrations.cjs");
const { readRecoveryMarker, writeRecoveryMarker, restoreUpdateBots } = require("../src/main/services/update-recovery.cjs");

const full = { sandbox: "danger-full-access", approvalPolicy: "never" };
function fixture(t) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-permissions-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const file = name => path.join(dataRoot, "managed-bots", name, "bot.json");
  const save = (name, item = {}) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), JSON.stringify({ name, workspace: dataRoot, ...item }));
  };
  const load = name => JSON.parse(fs.readFileSync(file(name), "utf8"));
  const options = { dataRoot, localAppData: dataRoot, sourceCodexHome: dataRoot, workspaceRoot: dataRoot,
    codexHomeRoot: dataRoot, nodePath: process.execPath, larkCliPath: process.execPath,
    platform: "win32", readWindowsUserEnvironment: () => ({}) };
  return { dataRoot, save, load, options };
}

test("H102-01 Codex independent overrides survive edits, do not leak and can be reset", async t => {
  const { dataRoot, save, load, options } = fixture(t);
  const name = "one";
  const other = { provider: { model: "keep" }, codex: { future: 42 } };
  save(name, other);
  save("two");
  const env = bot => directBridgeEnvironment({ ...bot, profile: "p", configPath: path.join(dataRoot, "bot.json") },
    dataRoot, options, { stateDir: dataRoot, logDir: dataRoot });
  const baseline = env(load("two"));
  assert.equal((await updateManagedBotConfig({ name, codex: full }, options)).applied, "saved-offline");
  await updateManagedBotConfig({ name, label: "rename" }, options);
  assert.deepEqual(load(name).codex, { ...other.codex, ...full });
  assert.deepEqual(load(name).provider, other.provider);
  assert.equal(env(load(name)).CODEX_FEISHU_SANDBOX, full.sandbox);
  assert.equal(env(load(name)).CODEX_FEISHU_APPROVAL_POLICY, "never");
  assert.equal(env(load("two")).CODEX_FEISHU_SANDBOX, baseline.CODEX_FEISHU_SANDBOX);
  await updateManagedBotConfig({ name, codex: { sandbox: "read-only" } }, options);
  assert.equal(load(name).codex.approvalPolicy, "never");
  for (const bad of [{ sandbox: "ALL" }, { approvalPolicy: true }, null, []]) {
    await assert.rejects(updateManagedBotConfig({ name, codex: bad }, options), /无效/);
  }
  await assert.rejects(updateManagedBotConfig({ name, expectedEngine: "claude", codex: full }, options), /引擎/);
  await assert.rejects(updateManagedBotConfig({ name: "../one", codex: full }, options), /标识/);
  assert.equal(load(name).codex.sandbox, "read-only");
  await updateManagedBotConfig({ name, codex: { sandbox: "", approvalPolicy: "" } }, options);
  assert.deepEqual(load(name).codex, other.codex);
  assert.equal(env(load(name)).CODEX_FEISHU_APPROVAL_POLICY, baseline.CODEX_FEISHU_APPROVAL_POLICY);
});

test("H102-01 opt-in wizard defaults are visible choices for new single and batch Bots only", async t => {
  const { dataRoot, options, save, load } = fixture(t);
  const { newBotPermissions, fullAccessPatch, codexPermissionFields } = await import("../src/renderer/execution-permissions.js");
  save("legacy");
  assert.deepEqual(newBotPermissions("codex", readDesktopSettings(dataRoot)), {});
  writeDesktopSettings(dataRoot, { fullAccessForNewBots: true });
  writeDesktopSettings(dataRoot, { closeToTray: false });
  const settings = readDesktopSettings(dataRoot);
  const codex = newBotPermissions("codex", settings);
  assert.deepEqual(codex, full);
  assert.match(codexPermissionFields("wiz", codex), /value="never" selected/);
  assert.deepEqual(newBotPermissions("claude", settings), { permissionMode: "bypassPermissions" });
  assert.deepEqual(newBotPermissions("antigravity", settings), { permissionMode: "always-proceed" });
  assert.throws(() => fullAccessPatch("other"));
  assert.equal(load("legacy").codex, undefined);
  assert.equal(normalizeBotInput({ name: "unselected" }, options).codex, undefined);
  assert.deepEqual(normalizeBotInput({ name: "new", codex }, options).codex, full);
  const batch = { spaceName: "Space", slug: "space", count: 2, baseIndex: 1, providerId: "demo", model: "gpt-5" };
  const pending = previewWorkspaceFactory({ ...batch, codex }, options);
  assert.deepEqual(pending.bots.map(b => b.codex), [full, full]);
  assert.equal(previewWorkspaceFactory(batch, options).bots[0].codex, undefined);
  writeDesktopSettings(dataRoot, { fullAccessForNewBots: false });
  assert.deepEqual(newBotPermissions("codex", readDesktopSettings(dataRoot)), {});
  assert.deepEqual(pending.bots[1].codex, full);
});

test("H102-02 full execution batch keeps providers, queues busy Bots and leaves offline Bots down", async t => {
  const { dataRoot, save, load, options } = fixture(t);
  const { fullAccessPatch } = await import("../src/renderer/execution-permissions.js");
  const { isBotFullAutoAuth } = await import("../src/renderer/state.js");
  const calls = [];
  const provider = { id: "offline-channel", model: "preserve" };
  for (const engine of ["codex", "claude", "antigravity"]) {
    save(engine, { engine, provider });
    const result = await updateManagedBotConfig({ name: engine, expectedEngine: engine, ...fullAccessPatch(engine) }, {
      ...options, inspectBots: () => [{ name: engine, online: engine !== "antigravity", activeRunCount: engine === "codex" ? 1 : 0 }],
      stopBot: name => calls.push("stop:" + name), startBot: name => calls.push("start:" + name),
    });
    assert.equal(result.applied, { codex: "queued-idle-reload", claude: "restarted", antigravity: "saved-offline" }[engine]);
    assert.equal(isBotFullAutoAuth(load(engine)), true);
    assert.deepEqual(load(engine).provider, provider);
  }
  assert.ok(readPendingCodexReload(dataRoot).bots.codex);
  assert.deepEqual(calls, ["stop:claude", "start:claude"]);
  assert.equal(load("antigravity").antigravity.fullAccessScope, "owner-dialogs");
  assert.equal(isBotFullAutoAuth({ codex: { approvalPolicy: "never" } }), false);
});

test("H102-03 a mismatched receipt warns without replay, stale PIDs and unrelated plans do not count", async () => {
  const { computeOverviewMetrics } = await import("../src/renderer/state.js");
  const { permissionReceipt } = await import("../src/renderer/execution-permissions.js");
  const start = Date.now() - 1000;
  const owner = { pid: 7, instance: "test", startedAt: start };
  const bot = { name: "test", engine: "codex", online: true, codex: full };
  const receipt = { bridgePid: 7, engine: "codex", observedAt: new Date().toISOString(), sandbox: "readOnly", approvalPolicy: "on-request" };
  const status = changes => executionStatus(bot, { ...receipt, ...changes }, owner, 7, true);
  for (const stale of [{ bridgePid: 8 }, { engine: "claude" }, { observedAt: new Date(start - 1).toISOString() }]) {
    assert.equal(status(stale), null);
  }
  assert.equal(executionStatus(bot, receipt, owner, 7, false), null);
  assert.equal(executionStatus(bot, receipt, { ...owner, instance: "other" }, 7, true), null);
  assert.equal(status({ sandbox: "dangerFullAccess", approvalPolicy: "never" }).mismatch, false);
  assert.equal(status({ approvalPolicy: { granular: {} } }).verified, false);
  bot.executionStatus = status({});
  assert.match(permissionReceipt(bot), /不一致.*read-only.*on-request/);
  const setup = { managedBots: [bot] };
  const warned = state => computeOverviewMetrics({ setup, ...state }).alerts.some(a => a.id === "permission-mismatch");
  assert.ok(warned({}));
  assert.ok(!warned({ codexPendingConfiguration: { bots: { test: {} } } }));
  const claude = { name: "test", engine: "claude", claude: { permissionMode: "bypassPermissions" } };
  assert.equal(executionStatus(claude, { ...receipt, engine: "claude", permissionMode: "plan", planning: true }, owner, 7, true).mismatch, false);
  const agy = { name: "test", engine: "antigravity", antigravity: { permissionMode: "always-proceed" } };
  const launch = { ...receipt, engine: agy.engine, skipPermissionsArg: true, modes: { currentModeId: "default" } };
  const actual = executionStatus(agy, launch, owner, 7, true);
  assert.equal(actual.verified, false);
  assert.equal(actual.mismatch, false);
  const plan = { ...launch, planning: true };
  assert.equal(executionStatus(agy, plan, owner, 7, true).mismatch, true);
  const scoped = { ...agy, antigravity: { ...agy.antigravity, fullAccessScope: "owner-dialogs", ownerPlanExecution: true } };
  assert.equal(executionStatus(scoped, plan, owner, 7, true).mismatch, false);
  assert.equal(executionStatus(scoped, { ...plan, skipPermissionsArg: false }, owner, 7, true).mismatch, true);
  assert.equal(executionStatus(agy, { ...launch, skipPermissionsArg: false }, owner, 7, true).mismatch, true);
});

test("H102-04 upgrade covers offline grants, both directions, owner scope, queue and defaults without blind repair", async t => {
  const { dataRoot, save, load } = fixture(t);
  save("online", { codex: full, appId: "PRIVATE" });
  save("offline", { engine: "antigravity", antigravity: { permissionMode: "always-proceed" } });
  const queue = path.join(dataRoot, "workspace-factory.json");
  const pending = { factory: { engine: "antigravity", permissionMode: "always-proceed" }, bots: [{ name: "pending", status: "pending" }] };
  fs.writeFileSync(queue, JSON.stringify(pending));
  const before = executionFingerprint(dataRoot);
  const marker = writeRecoveryMarker(dataRoot, ["online"], "2", { exclusive: true });
  assert.equal(marker.executionFingerprint, before);
  assert.doesNotMatch(JSON.stringify(marker), /PRIVATE|always-proceed|never/);
  const starts = [];
  const restore = () => restoreUpdateBots(dataRoot, name => starts.push(name));
  save("online", { codex: { sandbox: "read-only" } });
  await assert.rejects(restore, { code: "BOT_PERMISSION_DRIFT" });
  assert.equal(load("online").codex.sandbox, "read-only");
  save("online", { codex: full, label: "different label" });
  assert.equal(executionFingerprint(dataRoot), before);
  const previous = load("offline");
  const grant = { permissionMode: "always-proceed", fullAccessScope: "owner-dialogs" };
  save("offline", { engine: "antigravity", antigravity: grant });
  const dialogs = executionFingerprint(dataRoot);
  save("offline", { engine: "antigravity", antigravity: { ...grant, ownerPlanExecution: true } });
  assert.notEqual(executionFingerprint(dataRoot), dialogs);
  save("offline", { engine: "antigravity", antigravity: { permissionMode: "always-proceed", fullAccessScope: "owner-dialogs" } });
  await assert.rejects(restore, { code: "BOT_PERMISSION_DRIFT" });
  save("offline", previous);
  fs.writeFileSync(queue, JSON.stringify({ ...pending, factory: { ...pending.factory, fullAccessScope: "owner-dialogs" } }));
  await assert.rejects(restore, { code: "BOT_PERMISSION_DRIFT" });
  fs.writeFileSync(queue, JSON.stringify(pending));
  writeDesktopSettings(dataRoot, { fullAccessForNewBots: true });
  await assert.rejects(restore, { code: "BOT_PERMISSION_DRIFT" });
  assert.deepEqual(starts, []);
  assert.deepEqual(readRecoveryMarker(dataRoot), marker);
  writeDesktopSettings(dataRoot, { fullAccessForNewBots: false });
  await restore();
  assert.deepEqual(starts, ["online"]);
  assert.equal(readRecoveryMarker(dataRoot), null);
});

test("H102-04 guarded migration rolls back changes, legacy recovery keeps its original scope", async t => {
  const { dataRoot, save, load } = fixture(t);
  save("legacy");
  assert.throws(() => migrateDesktopData(dataRoot, { appVersion: "2", migrations: [{
    version: 1, apply() {
      save("legacy", { codex: full });
      return () => save("legacy");
    },
  }] }), { code: "BOT_PERMISSION_DRIFT" });
  assert.equal(load("legacy").codex, undefined);
  migrateDesktopData(dataRoot, { appVersion: "2" });
  fs.writeFileSync(path.join(dataRoot, "pending-update-recovery.json"),
    JSON.stringify({ schemaVersion: 1, botNames: ["legacy"] }));
  const result = await restoreUpdateBots(dataRoot, name => assert.equal(load(name).codex, undefined));
  assert.deepEqual(result.restored, ["legacy"]);
});
