const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { assignAntigravityProvider, listAntigravityModels } = require("../src/main/services/antigravity.cjs");
const { readManagedBots } = require("../src/main/services/bot-setup.cjs");
const { createClaudeBot, previewClaudeFactory } = require("../src/main/services/claude-bots.cjs");
const { readCatalog: readClaudeCatalog, probeClaudeLiveCapabilities } = require("../src/main/services/claude-providers.cjs");
const { restartSelectedManagedBots } = require("../src/main/services/supervisor.cjs");
const { discardFactoryQueue } = require("../src/main/services/workspace-factory.cjs");

test("v0.10.63 (P2-1): assignAntigravityProvider updates configurationChangedAt to beat older engine defaults", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01063-agy-assign-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const botDir = path.join(root, "managed-bots", "antigravity-1");
  fs.mkdirSync(botDir, { recursive: true });
  const configPath = path.join(botDir, "bot.json");
  const oldTs = "2026-01-01T00:00:00.000Z";
  fs.writeFileSync(configPath, JSON.stringify({
    name: "antigravity-1",
    engine: "antigravity",
    provider: { mode: "antigravity", id: "official", model: "gemini-4-carbon", reasoning: "medium" },
    configurationChangedAt: oldTs,
  }, null, 2), "utf8");

  const bots = [{ name: "antigravity-1", engine: "antigravity", configPath }];
  assignAntigravityProvider(
    { botNames: ["antigravity-1"], providerId: "official", model: "gemini-4-neon", reasoning: "xhigh" },
    { dataRoot: root },
    bots,
  );

  const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(saved.provider.model, "gemini-4-neon");
  assert.equal(saved.provider.reasoning, "xhigh");
  assert.ok(saved.configurationChangedAt, "configurationChangedAt should be stamped");
  assert.ok(Date.parse(saved.configurationChangedAt) > Date.parse(oldTs));
});

test("v0.10.63 (P2-2): listAntigravityModels honors providerId alias and bot-drawer parses configOptions without dropping default/max", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01063-agy-list-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "antigravity-providers.json"), JSON.stringify({
    schemaVersion: 1,
    providers: [{
      id: "my-gemini",
      name: "My Gemini",
      mode: "gemini-api",
      baseUrl: "https://generativelanguage.googleapis.com",
      envKey: "TEST_AGY_MY_GEMINI_KEY",
      model: "gemini-4-neon",
      effort: "high",
    }],
  }, null, 2), "utf8");

  let observedProvider = null;
  await listAntigravityModels(
    { providerId: "my-gemini" },
    {
      dataRoot: root,
      engineRoot: path.resolve(__dirname, "../generated/engine"),
      environment: { TEST_AGY_MY_GEMINI_KEY: "test-key-123" },
      inspectRuntime: async () => ({ available: true, runtimePath: "agy", version: "1.5.30" }),
      createClient: (cfg) => {
        observedProvider = cfg.provider;
        return {
          openSession: async () => ({ models: { availableModels: [{ modelId: "gemini-4-neon" }], currentModelId: "gemini-4-neon" }, configOptions: [] }),
          close: async () => {},
        };
      },
    },
  );
  assert.equal(observedProvider?.id, "my-gemini");
  assert.equal(observedProvider?.mode, "gemini-api");

  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prevWindow = globalThis.window;
  globalThis.window = { desktopApi: {} };
  t.after(() => {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  });
  const drawerMod = await import(pathToFileURL(path.resolve(__dirname, "../src/renderer/components/bot-drawer.js")).href);
  const catalog = drawerMod.extractAntigravityDrawerCatalog({
    models: [
      { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
      { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      { modelId: "claude-opus-5-5-max", name: "Claude Opus 5.5 (Max)" },
    ],
    configOptions: [
      {
        id: "model",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ],
      },
      {
        id: "thought_level",
        currentValue: "xhigh",
        options: [
          { value: "low" },
          { value: "medium" },
          { value: "high" },
          { value: "xhigh" },
          { value: "max" },
        ],
      },
    ],
  });
  assert.deepEqual(catalog.models, ["gemini-4-neon", "claude-opus-5-5"]);
  assert.deepEqual(catalog.levelsForModel("gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(catalog.levelsForModel("claude-opus-5-5"), ["high", "max"]);
  assert.deepEqual(catalog.levelsForModel(""), ["low", "medium", "high", "xhigh", "max"]);
});

test("v0.10.63 (P2-3): probeClaudeLiveCapabilities awaits inspectClaudeRuntime when options.claudePath is omitted", async () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../src/main/services/claude-providers.cjs"), "utf8");
  assert.match(src, /await\s+inspectClaudeRuntime\s*\(/);
  // Also verify calling probeClaudeLiveCapabilities without options.claudePath does not fail synchronously with Promise.runtimePath bug
  const env = { ...process.env, CLAUDE_CLI_BIN: "" };
  await assert.rejects(
    () => probeClaudeLiveCapabilities({ authMode: "official", oauthToken: "sk-ant-oat01-test" }, {
      userHome: os.tmpdir(),
      env,
      dataRoot: "",
    }),
    /Claude Code CLI 不可用|实时探测/,
  );
});

test("v0.10.63 (P2-4): createClaudeBot and previewClaudeFactory preserve manual permissionMode", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01063-claude-perm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const envKey = "TEST_CLAUDE_PERM_KEY";
  fs.writeFileSync(path.join(root, "claude-providers.json"), JSON.stringify({
    schemaVersion: 1,
    providers: [{
      id: "test-claude",
      name: "Test Claude",
      baseUrl: "https://api.example.com",
      auth: "bearer",
      model: "claude-opus-5-5",
      effort: "high",
      envKey,
      models: ["claude-opus-5-5"],
    }],
  }, null, 2), "utf8");

  const options = {
    dataRoot: root,
    workspaceRoot: path.join(root, "ws"),
    larkCliPath: "lark-cli",
    env: { [envKey]: "sk-test" },
    runLarkCli: async () => ({ stdout: "", stderr: "" }),
  };
  const helpers = {
    readManagedBots: () => [],
    assertLarkProfileAvailable: async () => {},
    runLarkCli: options.runLarkCli,
  };

  const created = await createClaudeBot(
    { name: "claude-manual-1", label: "Claude Manual 1", providerId: "test-claude", model: "claude-opus-5-5", reasoning: "high", permissionMode: "manual" },
    { appId: "cli_a1b2c3d4", appSecret: "secret-123" },
    options,
    helpers,
  );
  assert.equal(created.claude.permissionMode, "manual");
  const disk = JSON.parse(fs.readFileSync(created.configPath, "utf8"));
  assert.equal(disk.claude.permissionMode, "manual");

  await assert.rejects(
    () => createClaudeBot(
      { name: "claude-bad-1", providerId: "test-claude", model: "claude-opus-5-5", permissionMode: "invalidMode" },
      { appId: "cli_a1b2c3d4", appSecret: "secret-123" },
      options,
      helpers,
    ),
    /Claude 权限模式无效/,
  );

  const factoryPreview = previewClaudeFactory(
    { count: 2, baseIndex: 1, providerId: "test-claude", model: "claude-opus-5-5", reasoning: "high", permissionMode: "manual" },
    options,
    [],
  );
  assert.equal(factoryPreview.factory.permissionMode, "manual");
});

test("v0.10.63 (P3-3 & hardening): discardFactoryQueue reports discardedCount, supervisor pre-checks antigravity CLI, and JSON readers tolerate UTF-8 BOM", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01063-misc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "workspace-factory.json"), JSON.stringify({
    schemaVersion: 2,
    status: "pending",
    bots: [{ name: "a", status: "pending" }, { name: "b", status: "pending" }],
  }), "utf8");
  const discarded = discardFactoryQueue(root);
  assert.equal(discarded.discardedCount, 2);

  // BOM tolerance for bot-setup & claude-providers
  const botDir = path.join(root, "managed-bots", "bom-bot");
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(path.join(botDir, "bot.json"), "\uFEFF" + JSON.stringify({ name: "bom-bot", engine: "codex" }), "utf8");
  const bots = readManagedBots(root);
  assert.equal(bots.length, 1);
  assert.equal(bots[0].name, "bom-bot");

  fs.writeFileSync(path.join(root, "claude-providers.json"), "\uFEFF" + JSON.stringify({ schemaVersion: 1, providers: [] }), "utf8");
  assert.deepEqual(readClaudeCatalog(root), { schemaVersion: 1, providers: [] });

  // Supervisor pre-check for antigravity before stopping online bot
  let stopCalled = false;
  await assert.rejects(
    () => restartSelectedManagedBots({
      dataRoot: root,
      localAppData: root,
      names: ["agy-1"],
      inspectBots: async () => [{ name: "agy-1", engine: "antigravity", online: true, activeRunCount: 0 }],
      inspectAntigravityRuntime: async () => ({ available: false, runtimePath: "", error: "未安装 agy" }),
      stopBot: async () => { stopCalled = true; },
      startBot: async () => {},
    }),
    /Antigravity CLI 不可用，未停止任何 Bot/,
  );
  assert.equal(stopCalled, false);
});

test("v0.10.63 (P2-5, P3-1, P3-2): renderer source contracts for legacy adoption, log filter persistence, and provider modals", () => {
  const botsJs = fs.readFileSync(path.resolve(__dirname, "../src/renderer/views/bots.js"), "utf8");
  assert.match(botsJs, /Array\.isArray\(preview\)\s*\?\s*preview/);

  const drawerJs = fs.readFileSync(path.resolve(__dirname, "../src/renderer/components/bot-drawer.js"), "utf8");
  assert.match(drawerJs, /filterText:\s*""/);
  assert.match(drawerJs, /api\.antigravityListModels\(\{\s*id:\s*providerId\s*\}\)/);
  assert.match(drawerJs, /formatFilteredLogText/);

  const providersJs = fs.readFileSync(path.resolve(__dirname, "../src/renderer/views/providers.js"), "utf8");
  assert.match(providersJs, /preview\?\.referencedBots/);
  assert.match(providersJs, /\(t\.added \|\| \[\]\)\.length > 0 \|\| \(t\.updated \|\| \[\]\)\.length > 0/);
});
