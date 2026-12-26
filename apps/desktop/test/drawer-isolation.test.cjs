const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function renderer(file, start, end) {
  const text = fs.readFileSync(path.join(__dirname, "../src/renderer", file), "utf8");
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + 1);
  assert.ok(first >= 0 && last > first);
  return text.slice(first, last);
}

test("H63-05 all adoption candidates are visible and blocked items never enter confirmation", async () => {
  const src = renderer("views/bots.js", "const handleAdoptLegacy =", 'container.querySelector("#btn-adopt-legacy")');
  for (const shape of ["array", "bots", "adoptable"]) {
    let details, applied;
    const rows = Array.from({ length: 11 }, (_, i) => ({
      name: "demo-" + i, ready: i < 9, queueable: i === 9, blockers: [i === 9 ? "busy" : "missing"],
    }));
    const api = {
      previewLegacyAdoption: async () => shape === "array" ? rows : { [shape]: rows },
      applyLegacyAdoption: async ({ names }) => { applied = names; return { adopted: names.slice(0, 9), queued: names.slice(9), skipped: [], failed: [] }; },
    };
    const notices = [];
    const load = vm.runInNewContext(src + "\nhandleAdoptLegacy", {
      legacyInstances: rows, api, openConfirmModal: opts => { details = opts; }, actions: {},
      showToast: (...args) => notices.push(args), formatIpcError: String,
    });
    await load();
    assert.equal(details.details.length, 11);
    assert.match(details.details.at(-2)[1], /busy/);
    assert.match(details.details.at(-1)[1], /missing/);
    assert.equal(applied, undefined);
    await details.onConfirm();
    assert.deepEqual(Array.from(applied), rows.slice(0, 10).map(v => v.name));
    assert.match(notices[0][0], /已接管 9 个.*排队 1 个/);
    applied = undefined;
    rows.splice(0, 10);
    await load();
    assert.ok(details.disabledReason);
    await details.onConfirm();
    assert.equal(applied, undefined);
  }
});

test("drawer ignores stale log and readiness responses across Bots and close/reopen", async () => {
  const src = renderer("components/bot-drawer.js", "let activeRead;", "function renderPathRow(");
  const store = {}, logState = {}, readinessCache = new Map(), pending = [];
  const read = () => {
    const event = Promise.withResolvers();
    pending.push(event);
    return event.promise;
  };
  let renders = 0;
  const { loadLogs, loadReadiness, invalidateDrawerRead } = vm.runInNewContext(src +
    "\n({loadLogs, loadReadiness, invalidateDrawerRead})", {
    store, logState, readinessCache, api: { readBotLogs: read, checkBotReadiness: read },
    renderBotDrawer: () => { renders++; }, formatIpcError: String,
  });
  Object.assign(store, { activeDrawerBotName: "first", drawerTab: "logs" });
  const first = loadLogs("first");
  store.activeDrawerBotName = "second";
  const second = loadLogs("second");
  pending[1].resolve({ text: "latest" });
  await second;
  const baseline = renders;
  pending[0].resolve({ text: "foreign" });
  await first;
  assert.equal(renders, baseline);
  assert.equal(logState.data.text, "latest");
  const stale = loadLogs("second");
  invalidateDrawerRead();
  const next = loadLogs("second");
  pending[2].reject(new Error("old error"));
  await stale;
  assert.equal(logState.error, "");
  assert.equal(logState.loading, true);
  pending[3].resolve({ text: "new" });
  await next;
  assert.equal(logState.data.text, "new");
  store.drawerTab = "readiness";
  const old = loadReadiness("second"), current = loadReadiness("second");
  pending[5].resolve({ ok: true });
  await current;
  pending[4].reject(new Error("stale"));
  await old;
  assert.equal(readinessCache.get("second").result.ok, true);
});

test("H63-06 display affected paths and names even when blocked, bind confirmation to preview", async () => {
  const src = renderer("views/providers.js", '  container.querySelectorAll("[data-codex-remove-prov]")', '  const codexForm =');
  const btn = { dataset: { codexRemoveProv: "test" }, isConnected: true,
    addEventListener: (_, fn) => { btn.click = fn; } };
  const preview = { id: "test", revision: "test-rev", selected: true, managedProxy: true,
    configPath: "global/config.toml", managedSpaces: [{ configPath: "local/config.toml", bots: ["local-bot"] }],
    referencedBots: [{ name: "ref-bot", label: "human label" }], blockers: ["busy"] };
  let details, payload;
  vm.runInNewContext(src, {
    container: { querySelectorAll: () => [btn] }, actions: {}, openConfirmModal: opts => { details = opts; },
    formatIpcError: String, showToast: () => {},
    api: { previewGlobalProviderRemoval: async () => preview, applyGlobalProviderRemoval: async p => { payload = p; } },
  });
  await btn.click();
  const view = JSON.stringify(details);
  for (const piece of ["ref-bot", "human label", "local-bot", "local/config.toml", "global/config.toml", "代理", "busy"]) {
    assert.ok(view.includes(piece), piece);
  }
  assert.ok(details.disabledReason);
  await details.onConfirm();
  assert.equal(payload, undefined);
  preview.referencedBots = [];
  preview.blockers = [];
  await btn.click();
  assert.ok(!details.disabledReason);
  await details.onConfirm();
  assert.equal(payload.expectedRevision, "test-rev");
  assert.equal(payload.removeFromManagedSpaces, true);
  assert.equal(payload.deleteApiKey, false);
  payload = undefined;
  delete preview.revision;
  await btn.click();
  assert.ok(details.disabledReason);
  await details.onConfirm();
  assert.equal(payload, undefined);
});

test("H66-14 a slow poll cannot publish half a desktop state, overwrite a newer channel or pollute the cache", async () => {
  const src = renderer("../main/index.cjs", "const COLD_CACHE_TTL_MS", "function cancelTrayWindowReleaseTimer(");
  const blank = () => ({});
  const context = {
    __dirname, path, process: { platform: process.platform }, app: { getPath: () => "fixture", getVersion: () => "test" },
    componentState: require("../src/main/services/component-state.cjs").componentState, credentialErrors: [],
    currentState: null, startupError: "", safeStorage: {}, protocolProxyService: null, updaterService: null,
    recoverySupervisor: null, operationCoordinator: { snapshot: blank }, modelSourceOptions: blank,
    managedDataRoot: () => "data", codexHomeRoot: () => "homes", runtimeLocalAppData: () => "local",
    workspaceRoot: () => "work", inspectManagedBotsAsync: async () => [], assessCompatibility: s => ({ root: s.engine.engineRoot }),
  };
  for (const name of [
    "repairStaleStoreCodexConfig","detectorScriptPath","inspectCodex","discoverBridge","inspectCapabilities","inspectClaudeRuntime",
    "inspectAntigravityRuntime","inspectProviderCatalog","inspectProvider","inspectClaudeCapabilities","claudeOptions","antigravityOptions",
    "inspectCapabilityHomes","inspectSecureStorage","inspectClaudeProviders","claudeAccountState","readClaudePending","inspectAntigravity",
    "readPendingCodexReload","inspectDesktopSettings","isolatedSpaces","publicPermissionPolicy","inspectDataSchema","inspectUpdateRecovery",
    "readWorkspaceFactoryQueue","reasoningRegistry",
  ]) context[name] = blank;
  let engine = "base";
  const late = Promise.withResolvers(), waiting = Promise.withResolvers();
  context.inspectEngine = async () => ({ engineRoot: engine });
  context.listDesktopModelSources = async (params) => {
    const root = params.engineRoot || engine;
    if (root === "slow") {
      waiting.resolve();
      await late.promise;
    }
    if (root === "offline") throw new Error("failed");
    return { root };
  };
  const load = vm.runInNewContext(src + "\nloadState", context);
  const base = await load();
  engine = "slow";
  const old = load({ force: true });
  await waiting.promise;
  const publishedWhileWaiting = context.currentState;
  engine = "fresh";
  const latest = await load({ force: true });
  late.resolve();
  await old;
  assert.equal(publishedWhileWaiting, base);
  assert.equal(context.currentState, latest);
  assert.equal(latest.engine.engineRoot, "fresh");
  assert.equal(latest.modelSources.root, "fresh");
  assert.equal((await load()).modelSources.root, "fresh");
  engine = "offline";
  await assert.rejects(load({ force: true }), /failed/);
  assert.equal(context.currentState.modelSources.root, "fresh");
  assert.equal((await load()).modelSources.root, "fresh");
});

test("P1-07 isolate each unreadable state component, preserve healthy data and do not expose parse input", async () => {
  const src = renderer("../main/index.cjs", "const COLD_CACHE_TTL_MS", "function cancelTrayWindowReleaseTimer(");
  const { componentState, pendingByEngine } = require("../src/main/services/component-state.cjs");
  for (const [name, blocked] of [
    ["inspectClaudeProviders", "claude"], ["claudeAccountState", "claude"], ["inspectAntigravity", "antigravity"],
    ["readClaudePending", "claude"], ["readClaudePending", "antigravity"], ["readPendingCodexReload", "codex"],
    ["readWorkspaceFactoryQueue", ""], ["listDesktopModelSources", ""],
    ["workspaceRoot", ""], ["codexHomeRoot", ""],
  ]) {
    const blank = () => ({});
    const context = { __dirname, path, process: { platform: process.platform }, app: { getPath: () => "fixture", getVersion: () => "test" },
      componentState, credentialErrors: [], currentState: null, startupError: "", safeStorage: {}, protocolProxyService: null,
      updaterService: null, recoverySupervisor: null, operationCoordinator: { snapshot: blank }, modelSourceOptions: blank,
      managedDataRoot: () => "data", codexHomeRoot: () => "homes", runtimeLocalAppData: () => "local", workspaceRoot: () => "work",
      inspectManagedBotsAsync: async () => [{ name: "working" }], inspectEngine: async () => ({ engineRoot: "healthy" }),
      assessCompatibility: () => ({}) };
    for (const method of ["repairStaleStoreCodexConfig", "detectorScriptPath", "inspectCodex", "discoverBridge", "inspectCapabilities",
      "inspectClaudeRuntime", "inspectAntigravityRuntime", "inspectProviderCatalog", "inspectProvider", "inspectClaudeCapabilities",
      "claudeOptions", "antigravityOptions", "inspectCapabilityHomes", "inspectSecureStorage", "inspectClaudeProviders",
      "claudeAccountState", "readClaudePending", "inspectAntigravity", "readPendingCodexReload", "inspectDesktopSettings",
      "isolatedSpaces", "publicPermissionPolicy", "inspectDataSchema", "inspectUpdateRecovery", "readWorkspaceFactoryQueue",
      "reasoningRegistry", "listDesktopModelSources"]) context[method] = blank;
    context[name] = (_, engine = "claude") => {
      if (name === "readClaudePending" && engine !== blocked) return {};
      throw new SyntaxError("private fixture");
    };
    const roots = [];
    context.modelSourceOptions = (_, root) => {
      roots.push(root);
      return {};
    };
    const load = vm.runInNewContext(src + "\nloadState", context);
    const snapshot = await load();
    if (name === "workspaceRoot" || name === "codexHomeRoot") {
      assert.equal(snapshot.setup.workspaceRoot, "");
      assert.equal(snapshot.setup.codexHomeRoot, "");
      assert.match(snapshot.setup.componentErrors[0].message, /文档/);
      assert.deepEqual(roots, [""]);
      context.workspaceRoot = () => "work";
      context.codexHomeRoot = () => "homes";
      const restored = await load();
      assert.equal(restored.setup.workspaceRoot, "work");
      assert.equal(restored.setup.codexHomeRoot, "homes");
      assert.deepEqual(roots, ["", "homes"]);
      assert.equal(restored.setup.componentErrors.length, 0);
      context.workspaceRoot = () => { throw Error("gone"); };
      const lost = await load();
      assert.equal(lost.setup.codexHomeRoot, "");
      assert.deepEqual(roots, ["", "homes", ""]);
      assert.equal(lost.setup.componentErrors.length, 1);
    }
    assert.equal(snapshot.engine.engineRoot, "healthy");
    assert.equal(snapshot.setup.managedBots[0].name, "working");
    assert.equal(snapshot.setup.componentErrors.length, 1);
    assert.deepEqual([...snapshot.setup.blockedEngines], blocked ? [blocked] : []);
    assert.doesNotMatch(JSON.stringify(snapshot), /private fixture/);
  }
  const counts = pendingByEngine("root", (_, engine) => {
    if (engine === "antigravity") throw Error();
    return { bots: {} };
  }, () => ({ bots: { one: {} } }));
  assert.deepEqual(counts, { claude: 0, antigravity: null, codex: 1 });
});

test("Unavailable Documents only omits discovery in snapshots, with no substitute write path", () => {
  const paths = renderer("../main/index.cjs", "function workspaceRoot()", "function runtimeLocalAppData()");
  const model = renderer("../main/index.cjs", "function modelSourceOptions(", "function workspaceFactoryOptions(");
  const opts = renderer("../main/index.cjs", "function workspaceFactoryOptions()", "function legacyAdoptionOptions()");
  const context = {
    path, app: { isPackaged: true, getPath: key => {
      if (key === "documents") throw Error("offline");
      return "test-home";
    } },
    managedDataRoot: () => "data", runtimeLocalAppData: () => "local",
    supervisorOptions: () => ({}), currentState: null,
  };
  const api = vm.runInNewContext(paths + model + opts +
    "\n({ modelSourceOptions, workspaceFactoryOptions, removalOptions })", context);
  assert.equal(api.modelSourceOptions({}, "").codexHomeRoot, "");
  for (const getOptions of [api.modelSourceOptions, api.workspaceFactoryOptions, api.removalOptions]) {
    assert.throws(() => getOptions(), /offline/);
  }
});
