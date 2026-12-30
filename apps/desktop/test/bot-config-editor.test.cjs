const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { updateManagedBotConfig } = require("../src/main/services/bot-config-editor.cjs");
const { readPending } = require("../src/main/services/claude-reconfiguration.cjs");
const { processEnvironment } = require("../src/main/services/supervisor.cjs");

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-bot-cfg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "managed-bots", "antigravity-1"), { recursive: true });
  fs.mkdirSync(path.join(root, "managed-bots", "claude-1"), { recursive: true });
  fs.mkdirSync(path.join(root, "claude-homes", "claude-1"), { recursive: true });
  fs.writeFileSync(path.join(root, "claude-providers.json"), JSON.stringify({
    schemaVersion: 1,
    providers: [{
      id: "anthropic-main",
      name: "Anthropic Main",
      baseUrl: "https://api.example.invalid",
      envKey: "CLAUDE_MAIN_KEY",
      model: "claude-opus-5-5",
      effort: "high",
      models: ["claude-opus-5-5", "claude-sonnet-4-5"],
    }],
  }, null, 2));
  fs.writeFileSync(path.join(root, "managed-bots", "antigravity-1", "bot.json"), JSON.stringify({
    schemaVersion: 2,
    name: "antigravity-1",
    label: "Antigravity 1",
    engine: "antigravity",
    provider: { mode: "antigravity", id: "official", name: "Antigravity 官方", model: "", reasoning: "" },
    antigravity: { permissionMode: "default" },
  }, null, 2));
  fs.writeFileSync(path.join(root, "managed-bots", "claude-1", "bot.json"), JSON.stringify({
    schemaVersion: 2,
    name: "claude-1",
    label: "Claude 1",
    engine: "claude",
    claudeHome: path.join(root, "claude-homes", "claude-1"),
    provider: { mode: "claude", id: "anthropic-main", name: "Anthropic Main", model: "claude-opus-5-5", reasoning: "high" },
    claude: { permissionMode: "manual" },
  }, null, 2));
  return { root };
}

test("updateManagedBotConfig switches Antigravity permissionMode and restarts idle online Bot", async (t) => {
  const { root } = createFixture(t);
  const calls = [];
  const res = await updateManagedBotConfig(
    { name: "antigravity-1", permissionMode: "always-proceed", reasoning: "xhigh" },
    {
      dataRoot: root,
      inspectBots: async () => [{ name: "antigravity-1", engine: "antigravity", online: true, activeRunCount: 0 }],
      stopBot: async (n) => calls.push(`stop:${n}`),
      startBot: async (n) => calls.push(`start:${n}`),
    },
  );
  assert.equal(res.applied, "restarted");
  assert.deepEqual(calls, ["stop:antigravity-1", "start:antigravity-1"]);
  const saved = JSON.parse(fs.readFileSync(path.join(root, "managed-bots", "antigravity-1", "bot.json"), "utf8"));
  assert.equal(saved.antigravity.permissionMode, "always-proceed");
  assert.equal(saved.antigravity.fullAccessScope, "owner-dialogs");
  assert.equal(saved.provider.reasoning, "xhigh");
});

test("H104-01 owner plan access requires a separate choice, survives unrelated saves and clears on downgrade", async t => {
  const { root } = createFixture(t);
  const name = "antigravity-1";
  const file = path.join(root, "managed-bots", name, "bot.json");
  const read = () => JSON.parse(fs.readFileSync(file, "utf8")).antigravity;
  const apply = values => updateManagedBotConfig({ name, ...values },
    { dataRoot: root, inspectBots: async () => [{ name, engine: "antigravity", online: false }] });
  const full = { permissionMode: "always-proceed" };
  await apply(full);
  assert.equal(read().ownerPlanExecution, undefined);
  await assert.rejects(apply({ ...full, ownerPlanExecution: "true" }), /规划/);
  await apply({ ...full, ownerPlanExecution: true });
  await apply({ label: "Keep" });
  await apply(full);
  assert.equal(read().ownerPlanExecution, true);
  await apply({ ...full, ownerPlanExecution: false });
  assert.equal(read().ownerPlanExecution, undefined);
  await apply({ ...full, ownerPlanExecution: true });
  await apply({ permissionMode: "default" });
  await apply(full);
  assert.equal(read().ownerPlanExecution, undefined);
});

test("H96-01 legacy main-only Bots require a fresh selection, and switching modes revokes the scope", async t => {
  const { root } = createFixture(t);
  const name = "antigravity-1";
  const file = path.join(root, "managed-bots", name, "bot.json");
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const options = { dataRoot: root, inspectBots: async () => [{ name, engine: "antigravity", online: false }] };
  const legacy = { permissionMode: "always-proceed", extra: "keep" };
  fs.writeFileSync(file, JSON.stringify({ ...read(), antigravity: legacy }));
  await updateManagedBotConfig({ name, label: "Edited", autoStart: true }, options);
  assert.deepEqual(read().antigravity, legacy);
  for (const permissionMode of ["plan", "auto", "accept-edits", "default", ""]) {
    await updateManagedBotConfig({ name, permissionMode: "always-proceed" }, options);
    assert.deepEqual(read().antigravity, { ...legacy, fullAccessScope: "owner-dialogs" });
    await updateManagedBotConfig({ name, permissionMode }, options);
    assert.deepEqual(read().antigravity, { permissionMode, extra: "keep" });
  }
});

test("updateManagedBotConfig queues idle reload when Bot has active runs and never interrupts it", async (t) => {
  const { root } = createFixture(t);
  let stopped = false;
  const res = await updateManagedBotConfig(
    { name: "antigravity-1", permissionMode: "always-proceed" },
    {
      dataRoot: root,
      inspectBots: async () => [{ name: "antigravity-1", engine: "antigravity", online: true, activeRunCount: 2 }],
      stopBot: async () => { stopped = true; },
      startBot: async () => {},
    },
  );
  assert.equal(res.applied, "queued-idle-reload");
  assert.equal(stopped, false);
  assert.ok(readPending(root, "antigravity").bots["antigravity-1"]);
});

test("updateManagedBotConfig updates Claude settings.json retaining max effort and rolls back on write error", async (t) => {
  const { root } = createFixture(t);
  const res = await updateManagedBotConfig(
    { name: "claude-1", permissionMode: "bypassPermissions", model: "claude-opus-5-5", reasoning: "max" },
    { dataRoot: root, inspectBots: async () => [{ name: "claude-1", online: false, activeRunCount: 0 }] },
  );
  assert.equal(res.applied, "saved-offline");
  const native = JSON.parse(fs.readFileSync(path.join(root, "claude-homes", "claude-1", "settings.json"), "utf8"));
  assert.equal(native.modelSettings["claude-opus-5-5"].effortLevel, "max");

  await assert.rejects(
    updateManagedBotConfig(
      { name: "claude-1", model: "claude-sonnet-4-5", reasoning: "low" },
      {
        dataRoot: root,
        writeBotConfig: () => { throw new Error("disk full"); },
      },
    ),
    /disk full/,
  );
  const rolledBackNative = JSON.parse(fs.readFileSync(path.join(root, "claude-homes", "claude-1", "settings.json"), "utf8"));
  assert.equal(rolledBackNative.model, "claude-opus-5-5");
});

test("supervisor leaves a missing Claude permission mode to the CLI", (t) => {
  const { root } = createFixture(t);
  const env = processEnvironment(
    { dataRoot: root, localAppData: root, nodePath: process.execPath, larkCliPath: "lark", platform: "win32" },
    { name: "claude-1", engine: "claude", claudeHome: path.join(root, "claude-homes", "claude-1"), configPath: path.join(root, "bot.json") },
  );
  assert.equal(env.CLAUDE_FEISHU_PERMISSION_MODE, process.env.CLAUDE_FEISHU_PERMISSION_MODE);
});

test("editing Bot permissions round-trips native choices, including inheritance and dontAsk", async t => {
  const { root } = createFixture(t);
  for (const [name, engine, modes] of [
    ["claude-1", "claude", ["manual", "dontAsk", "acceptEdits", "auto", "plan", "bypassPermissions", ""]],
    ["antigravity-1", "antigravity", ["default", "accept-edits", "auto", "plan", "always-proceed", ""]],
  ]) {
    for (const permissionMode of modes) {
      const options = { dataRoot: root, inspectBots: async () => [{ name, engine, online: false, activeRunCount: 0 }] };
      await updateManagedBotConfig({ name, permissionMode }, options);
      const after = JSON.parse(fs.readFileSync(path.join(root, "managed-bots", name, "bot.json"), "utf8"));
      assert.equal(after[engine].permissionMode, permissionMode);
    }
  }
});
