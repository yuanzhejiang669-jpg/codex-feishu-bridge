const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createRecoverySupervisor } = require("../src/main/services/recovery-supervisor.cjs");
const { probeMcpHealth } = require("../src/main/services/mcp-health.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("recovery supervisor routes start and timer ticks through wrapper, and stop awaits active inspection", async () => {
  const routed = [];
  const timerSupervisor = createRecoverySupervisor({ intervalMs: 1000,
    wrapTick: (run) => { routed.push("timer-wrapper"); return run(); },
    inspectBots: async () => [], startBot: async () => {} });
  timerSupervisor.start();
  await new Promise((resolve) => setTimeout(resolve, 1050));
  await timerSupervisor.stop();
  assert.ok(routed.length >= 2, "initial and interval ticks both use the wrapper");

  let releaseInspect;
  const supervisor = createRecoverySupervisor({ intervalMs: 1000,
    wrapTick: (run) => { routed.push("wrapped"); return run(); },
    inspectBots: () => new Promise((resolve) => { releaseInspect = resolve; }), startBot: async () => {} });
  supervisor.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(routed.length >= 1, "initial tick is wrapped");
  const stopped = supervisor.stop();
  releaseInspect([]);
  await stopped;
  const before = routed.length;
  await supervisor.tick();
  assert.equal(routed.length, before, "stopped supervisor does not launch another tick");
});

test("update marker is written before pending flag and rollback protects failures", () => {
  const source = read("src/main/index.cjs");
  const body = source.slice(source.indexOf("async function prepareUpdateInstall"), source.indexOf("function createDesktopUpdater"));
  assert.ok(body.indexOf("writeRecoveryMarker") < body.indexOf("updateInstallPending = true"));
  const pendingAssignment = body.indexOf("updateInstallPending = true");
  assert.ok(pendingAssignment > body.indexOf("writeRecoveryMarker"), "marker failures cannot leave the updater pending flag set");
  assert.match(body, /catch \(error\) \{\s*updateInstallPending = false;/);
});

test("protocol proxy destroys upstream on premature response close and bounds gateway drain", () => {
  const source = read("src/main/services/protocol-proxy.cjs");
  assert.match(source, /res\.once\("close",\s*\(\)\s*=>\s*\{\s*if\s*\(!res\.writableEnded\)\s*outgoing\.destroy\(\)/);
  assert.match(source, /closeDrainTimeoutMs\s*\?\?\s*3_000/);
  assert.match(source, /closeAllConnections\?\.\(\)/);
});

test("MCP health probes are asynchronous and contain no synchronous child process call", async () => {
  const source = read("src/main/services/mcp-health.cjs");
  assert.doesNotMatch(source, /spawnSync/);
  const result = await probeMcpHealth({ userHome: path.join(__dirname, "missing-user"), codexHome: path.join(__dirname, "missing-codex"), dataRoot: path.join(__dirname, "missing-data"), skipAdbProbe: true, skipPythonCompile: true });
  assert.ok(Array.isArray(result.servers));
});

test("Feishu baseinfo URL and Bot list ergonomics are wired", () => {
  const main = read("src/main/index.cjs");
  const bots = read("src/renderer/views/bots.js");
  const state = read("src/renderer/state.js");
  assert.match(main, /section === "baseinfo" \? "baseinfo"/);
  assert.match(bots, /value="no-direct-api"/);
  assert.match(bots, /pill pill-ok">飞书直连/);
  assert.match(bots, /batch-start-bots-button/);
  assert.match(bots, /batch-stop-bots-button/);
  assert.match(bots, /batch-model-bots-button/);
  assert.match(state, /statusFilter === "no-direct-api"/);
});

test("Bot drawer has Antigravity model probe, Codex ultra, credentials link and log lifecycle controls", () => {
  const drawer = read("src/renderer/components/bot-drawer.js");
  const editor = read("src/main/services/bot-config-editor.cjs");
  assert.match(drawer, /btn-drawer-probe-antigravity/);
  assert.match(drawer, /antigravityListModels/);
  assert.match(drawer, /effortOptions\(CODEX_HINTS, currentReasoning\)/);
  assert.match(read("src/renderer/effort-options.js"), /"max", "ultra"/);
  assert.match(editor, /effortToken\(targetReasoning\)/);
  const { effortToken } = require("../../../src/config/native-options.cjs");
  for (const effort of ["max", "ultra", "future_2"]) assert.equal(effortToken(effort), true);
  assert.match(drawer, /gpt-6\.3-astra/);
  assert.match(drawer, /btn-lark-console-baseinfo/);
  assert.match(drawer, /log-filter-input/);
  assert.match(drawer, /log-auto-refresh/);
  assert.match(drawer, /clearInterval\(logRefreshTimer\)/);
});
