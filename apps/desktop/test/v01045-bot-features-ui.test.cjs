const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  FEATURE_DEFAULTS,
  countExtraFeatureConsumers,
  normalizeFeatureValues,
  resolveBotFeatures,
  writeBotFeatures,
} = require("../src/main/services/bot-features.cjs");
const { updateManagedBotConfig } = require("../src/main/services/bot-config-editor.cjs");
const { readPending } = require("../src/main/services/claude-reconfiguration.cjs");
const { inspectManagedBots } = require("../src/main/services/supervisor.cjs");
const { collectKnownPaths, isKnownPath } = require("../src/main/services/known-paths.cjs");

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01045-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const localAppData = path.join(root, "runtime-localappdata");
  fs.mkdirSync(path.join(root, "managed-bots", "antigravity-1"), { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  fs.writeFileSync(path.join(root, "managed-bots", "antigravity-1", "bot.json"), JSON.stringify({
    schemaVersion: 2,
    name: "antigravity-1",
    label: "Antigravity 1",
    engine: "antigravity",
    appId: "cli_test123456",
    workspace: path.join(root, "ws-1"),
    provider: { mode: "antigravity", id: "official", name: "Antigravity 官方", model: "", reasoning: "" },
    antigravity: { permissionMode: "always-proceed" },
  }, null, 2));
  return { root, localAppData };
}

test("bot-features resolves defaults < global < instance < env precedence", (t) => {
  const { localAppData } = createFixture(t);
  const base = resolveBotFeatures(localAppData, "antigravity-1", { platform: "win32", env: {} });
  assert.deepEqual(base.features, FEATURE_DEFAULTS);
  assert.equal(base.extraConsumerCount, 0);

  fs.mkdirSync(path.dirname(base.globalFile), { recursive: true });
  fs.writeFileSync(base.globalFile, JSON.stringify({ cardButtons: true, botMenu: true }), "utf8");
  const withGlobal = resolveBotFeatures(localAppData, "antigravity-1", { platform: "win32", env: {} });
  assert.equal(withGlobal.features.cardButtons, true);
  assert.equal(withGlobal.features.botMenu, true);
  assert.equal(withGlobal.extraConsumerCount, 2);

  writeBotFeatures(localAppData, "antigravity-1", { cardButtons: false, docComments: true }, { platform: "win32", env: {} });
  const withInstance = resolveBotFeatures(localAppData, "antigravity-1", { platform: "win32", env: {} });
  assert.deepEqual(withInstance.features, {
    cronJobs: true,
    cardButtons: false,
    docComments: true,
    botMenu: true,
  });
  assert.equal(countExtraFeatureConsumers(withInstance.features), 2);

  const withEnv = resolveBotFeatures(localAppData, "antigravity-1", {
    platform: "win32",
    env: { CODEX_FEISHU_FEATURE_BOT_MENU: "0", CODEX_FEISHU_FEATURE_CARD_BUTTONS: "true" },
  });
  assert.equal(withEnv.features.botMenu, false);
  assert.equal(withEnv.features.cardButtons, true);
  assert.deepEqual(withEnv.envOverrides.sort(), ["botMenu", "cardButtons"]);

  assert.throws(() => normalizeFeatureValues({ cardButtons: "yes" }), /布尔值/);
});

test("updateManagedBotConfig writes state/features.json, restarts idle bot, queues busy bot, and rolls back on write error", async (t) => {
  const { root, localAppData } = createFixture(t);
  const before = inspectManagedBots(root, localAppData);
  assert.equal(before.length, 1);
  assert.deepEqual(before[0].features, FEATURE_DEFAULTS);
  assert.equal(before[0].featureFileExists, false);
  const known = collectKnownPaths({ setup: { managedBots: before } });
  assert.equal(isKnownPath(before[0].featureFilePath, known), true);

  const calls = [];
  const res = await updateManagedBotConfig(
    {
      name: "antigravity-1",
      features: { cronJobs: true, cardButtons: true, docComments: false, botMenu: true },
    },
    {
      dataRoot: root,
      localAppData,
      env: {},
      inspectBots: async () => [{ name: "antigravity-1", engine: "antigravity", online: true, activeRunCount: 0 }],
      stopBot: async (n) => calls.push(`stop:${n}`),
      startBot: async (n) => calls.push(`start:${n}`),
    },
  );
  assert.equal(res.applied, "restarted");
  assert.deepEqual(calls, ["stop:antigravity-1", "start:antigravity-1"]);
  assert.equal(res.bot.features.cardButtons, true);
  assert.equal(res.bot.features.botMenu, true);

  const after = inspectManagedBots(root, localAppData);
  assert.equal(after[0].featureFileExists, true);
  assert.deepEqual(after[0].features, {
    cronJobs: true,
    cardButtons: true,
    docComments: false,
    botMenu: true,
  });

  // Busy bot queues idle reload without stopping
  let stoppedBusy = false;
  const busyRes = await updateManagedBotConfig(
    {
      name: "antigravity-1",
      features: { cronJobs: true, cardButtons: false, docComments: true, botMenu: false },
    },
    {
      dataRoot: root,
      localAppData,
      env: {},
      inspectBots: async () => [{ name: "antigravity-1", engine: "antigravity", online: true, activeRunCount: 1 }],
      stopBot: async () => { stoppedBusy = true; },
      startBot: async () => {},
    },
  );
  assert.equal(busyRes.applied, "queued-idle-reload");
  assert.equal(stoppedBusy, false);
  assert.ok(readPending(root, "antigravity").bots["antigravity-1"]);

  // Write failure rolls back state/features.json to previous content
  await assert.rejects(
    updateManagedBotConfig(
      {
        name: "antigravity-1",
        features: { cronJobs: false, cardButtons: true, docComments: false, botMenu: true },
      },
      {
        dataRoot: root,
        localAppData,
        env: {},
        writeBotConfig: () => { throw new Error("simulated disk failure"); },
      },
    ),
    /simulated disk failure/,
  );
  const rolledBack = inspectManagedBots(root, localAppData)[0].features;
  assert.deepEqual(rolledBack, {
    cronJobs: true,
    cardButtons: false,
    docComments: true,
    botMenu: false,
  });
});

test("bot-drawer UI wires all four visual feature toggles and Feishu console shortcuts", () => {
  const drawerSource = fs.readFileSync(path.resolve(__dirname, "../src/renderer/components/bot-drawer.js"), "utf8");
  for (const id of [
    "cfg-feature-cron",
    "cfg-feature-card-buttons",
    "cfg-feature-doc-comments",
    "cfg-feature-bot-menu",
    "cfg-features-summary-pill",
    "btn-cfg-console-event",
    "btn-cfg-console-bot",
    "btn-cfg-console-perm",
  ]) {
    assert.ok(drawerSource.includes(id), `Expected bot-drawer.js to contain ${id}`);
  }
  assert.ok(drawerSource.includes("payload.features"), "Expected bot-drawer.js to send payload.features on save");

  const botsViewSource = fs.readFileSync(path.resolve(__dirname, "../src/renderer/views/bots.js"), "utf8");
  assert.ok(botsViewSource.includes("bot.features?.cardButtons"));
  assert.ok(botsViewSource.includes("bot.features?.docComments"));
  assert.ok(botsViewSource.includes("bot.features?.botMenu"));

  const mainSource = fs.readFileSync(path.resolve(__dirname, "../src/main/index.cjs"), "utf8");
  assert.ok(mainSource.includes('section === "bot" ? "bot"'), "Expected feishuConsoleUrl to support bot section");
});
