const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const claude = require("../src/main/services/claude-reconfiguration.cjs");
const codex = require("../src/main/services/codex-reconfiguration.cjs");
const { applyManagedRemoval } = require("../src/main/services/managed-removal.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-01058-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

for (const engine of ["claude", "antigravity"]) {
  test(engine + " persists intent before stop and retries an offline Bot after 60s", async (t) => {
    const dataRoot = fixture(t);
    const bot = { engine, name: "one", online: true };
    const read = () => claude.readPending(dataRoot, engine).bots.one;
    claude.queueClaudeReconfiguration(dataRoot, ["one"], engine);
    assert.equal(read().stoppedByUpdate, false);
    assert.equal(read().lastAttemptAt, undefined);
    let attempts = 0;
    const processQueue = () => claude.processClaudeReconfiguration({
      dataRoot, engine, inspectBots: () => [bot],
      stopBot: () => {
        assert.equal(read().stoppedByUpdate, true);
        bot.online = false;
      },
      startBot: () => {
        if (++attempts === 1) throw new Error("start failed");
        return { online: true };
      },
    });
    assert.equal((await processQueue()).failed.length, 1);
    assert.equal(read().error, "start failed");
    assert.equal(read().stoppedByUpdate, true);
    assert.deepEqual((await processQueue()).deferred, ["one"]);
    const retryAt = read().lastAttemptAt + 60000;
    t.mock.method(Date, "now", () => retryAt);
    assert.deepEqual((await processQueue()).restarted, ["one"]);
    assert.equal(read(), undefined);
  });
}

test("direct removal prunes only the removed Bot across all three queues", async (t) => {
  const root = fixture(t);
  const dir = path.join(root, "managed-bots", "one");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "bot.json"), JSON.stringify({
    name: "one", profile: "one", workspace: path.join(root, "workspace"), codexHome: path.join(root, "home"),
  }));
  const options = { stoppedByUpdate: true, error: "failed", lastAttemptAt: 123 };
  for (const engine of ["claude", "antigravity"]) {
    claude.queueClaudeReconfiguration(root, ["one", "two"], engine, options);
  }
  codex.queueCodexBotReload(root, ["one", "two"], options);
  await applyManagedRemoval({ kind: "bot", id: "one", deleteRuntime: false }, {
    dataRoot: root, localAppData: root, removeProfile: async () => {},
  });
  for (const queue of [claude.readPending(root), claude.readPending(root, "antigravity"), codex.readPendingCodexReload(root)]) {
    assert.deepEqual(Object.keys(queue.bots), ["two"]);
    for (const [key, value] of Object.entries(options)) assert.equal(queue.bots.two[key], value);
  }
  assert.equal(claude.clearClaudePending(root, ["two"]), true);
  assert.equal(claude.clearClaudePending(root, ["two"]), false);
  codex.queueCodexBotReload(root, ["two"]);
  const entry = codex.readPendingCodexReload(root).bots.two;
  assert.equal(entry.stoppedByUpdate, false);
  assert.equal(entry.error, "");
  assert.equal(entry.lastAttemptAt, undefined);
  assert.equal(codex.clearCodexPendingReload(root, ["two"]), true);
  assert.equal(codex.clearCodexPendingReload(root, ["two"]), false);
});

const source = fs.readFileSync(path.join(__dirname, "../src/main/index.cjs"), "utf8");
function handler(channel) {
  const start = source.indexOf('ipcMain.handle("' + channel + '"');
  assert.ok(start >= 0, channel);
  return source.slice(start, source.indexOf("ipcMain.handle(", start + 1));
}

// Exercise main-process functions without launching Electron or a real Bot.
function mainFunction(name, bindings) {
  const start = source.indexOf("async function " + name + "(");
  assert.ok(start >= 0);
  const body = source.slice(start, source.indexOf("\n}", start) + 2);
  return Function(...Object.keys(bindings), "return " + body)(...Object.values(bindings));
}

test("successful manual operations clear the corresponding pending names before refresh", () => {
  for (const [channel, field] of Object.entries({
    "start-bot": "[name]", "stop-bot": "[name]", "restart-bots": "result.recovered",
    "apply-managed-removal": "result.removed", "update-bot-config": "input?.name",
    "set-bot-openai-account": "result.name", "forget-openai-account": "result.restarted",
    "apply-model-source-switch": "result.restarted",
  })) {
    const code = handler("desktop:" + channel);
    const clear = code.indexOf("clearPendingReloadsForBots(");
    assert.ok(clear > code.indexOf("await ") && clear < code.indexOf("await loadState"), channel);
    assert.ok(code.slice(clear).includes(field), channel);
  }
  assert.match(handler("desktop:restart-bots"), /result\.restarted/);
  assert.match(handler("desktop:update-bot-config"), /"restarted".*"saved-offline"/);
});

test("both secret handlers schedule busy reloads and preserve partial failure state", async () => {
  for (const channel of ["bot:saveLarkSecret", "bot:clearLarkSecret"]) {
    assert.match(handler(channel), /return applyLarkSecretChange\(bot,/);
  }
  assert.match(source, /function queuePendingReloadForBot[^]*?queueClaudeReconfiguration[^]*?queueCodexBotReload[^]*?scheduleProviderConfigurationCheck\(\);\s*}/);
  const bot = { name: "one", online: true, activeRunCount: 1 };
  const queued = [], cleared = [];
  let failure = "", refreshes = 0;
  const apply = mainFunction("applyLarkSecretChange", {
    managedDataRoot: () => "", runtimeLocalAppData: () => "", supervisorOptions: () => ({}),
    inspectManagedBots: () => [bot],
    queuePendingReloadForBot: (_, options) => queued.push(options),
    clearPendingReloadsForBots: (names) => cleared.push(...names),
    stopManagedBot: () => {
      if (failure === "busy") throw Object.assign(new Error(), { code: "BOT_ACTIVE" });
      if (failure === "stop") throw new Error("stop failed");
    },
    startManagedBot: () => { if (failure === "start") throw new Error("start failed"); },
    loadState: async () => { refreshes++; },
  });
  assert.equal((await apply(bot)).applied, "queued-idle-reload");
  bot.activeRunCount = 0;
  failure = "busy";
  assert.equal((await apply(bot)).applied, "queued-idle-reload");
  assert.deepEqual(queued, [undefined, undefined]);
  for (failure of ["stop", "start"]) {
    await assert.rejects(apply(bot, "保存"), /磁盘上保存.*后台/);
    const entry = queued.at(-1);
    assert.equal(entry.stoppedByUpdate, failure === "start");
    assert.equal(entry.error, failure + " failed");
    assert.ok(entry.lastAttemptAt > 0);
  }
  assert.equal(refreshes, 4);
  failure = "";
  assert.equal((await apply(bot)).applied, "restarted");
  bot.online = false;
  assert.equal((await apply(bot)).applied, "saved-offline");
  assert.deepEqual(cleared, ["one", "one"]);
});

test("background changes refresh once, unchanged queues stay quiet", async () => {
  for (const reason of ["restarted", "failed", "pruned", "busy"]) {
    const bots = { one: {} };
    const calls = [];
    const apply = mainFunction("applyPendingProviderConfiguration", {
      currentState: null,
      pendingConfigurationCounts: () => ({ codex: Object.keys(bots).length, claude: 0, antigravity: 0 }),
      managedDataRoot: () => "", readClaudePending: () => ({ bots: {} }), readPendingCodexReload: () => ({ bots }),
      applyPendingClaudeConfiguration: () => ({ restarted: reason === "restarted" ? ["one"] : [], failed: [] }),
      applyPendingCodexConfiguration: () => { if (reason === "pruned") delete bots.one; },
      applyPendingAntigravityConfiguration: () => ({ restarted: [], failed: reason === "failed" ? ["one"] : [] }),
      loadState: async (options) => calls.push(options),
    });
    await apply();
    assert.deepEqual(calls, reason === "busy" ? [] : [{ force: false }]);
  }
});

test("overview separates errors, busy Bots and queued recovery while ignoring deleted Bots", async () => {
  const { computeOverviewMetrics } = await import("../src/renderer/state.js");
  const { alerts } = computeOverviewMetrics({
    setup: { managedBots: [
      { name: "busy", online: true, activeRunCount: 1 },
      { name: "failed", online: true, activeRunCount: 1 },
      { name: "idle", online: true }, { name: "recovering", online: false },
    ] },
    claudePendingConfiguration: { bots: { failed: { error: " timeout " }, deleted: { error: "gone" } } },
    antigravityPendingConfiguration: { bots: { busy: { error: " " }, idle: {} } },
    codexPendingConfiguration: { bots: { recovering: { stoppedByUpdate: true }, failed: {} } },
  });
  const items = alerts.filter((item) => item.id.startsWith("pending-reload"));
  assert.deepEqual(items.map((item) => [item.id, item.severity, parseInt(item.title, 10)]), [
    ["pending-reload-failed", "warn", 1], ["pending-reload", "info", 1], ["pending-reload-queued", "info", 2],
  ]);
  assert.match(items[0].detail, /failed.*timeout/);
  assert.match(items[1].detail, /busy/);
  assert.match(items[2].detail, /idle.*recovering/);
  assert.doesNotMatch(JSON.stringify(items), /deleted|gone/);
});
