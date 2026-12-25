const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { probeMcpHealth } = require("../src/main/services/mcp-health.cjs");
const { restoreUpdateBots, writeRecoveryMarker } = require("../src/main/services/update-recovery.cjs");
const { saveAntigravityProvider } = require("../src/main/services/antigravity.cjs");
const { listDesktopModelSources } = require("../src/main/services/model-source.cjs");
const { processClaudeReconfiguration, queueClaudeReconfiguration } = require("../src/main/services/claude-reconfiguration.cjs");
const { processCodexCredentialReload, queueCodexBotReload } = require("../src/main/services/codex-reconfiguration.cjs");

const DESKTOP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("v0.10.66: restoreUpdateBots restores bots concurrently while keeping deterministic order", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-restore-");
  writeRecoveryMarker(dir, ["bot-a", "bot-b", "bot-c", "bot-d"], "0.10.66");
  let inFlight = 0;
  let maxInFlight = 0;
  const result = await restoreUpdateBots(dir, async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight -= 1;
  }, { concurrency: 4 });

  assert.equal(maxInFlight >= 2, true, `expected concurrent restore, got maxInFlight=${maxInFlight}`);
  assert.deepEqual(result.restored, ["bot-a", "bot-b", "bot-c", "bot-d"]);
  assert.deepEqual(result.failed, []);
});

test("v0.10.66: saveAntigravityProvider reuses a single ACP session instead of spawning two", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-agy-save-");
  let createdClients = 0;
  const credentials = new Map();
  const res = await saveAntigravityProvider(
    { id: "gemini-fast", mode: "gemini-api", baseUrl: "https://example.invalid", apiKey: "secret-key", model: "gemini-2.5-pro" },
    {
      dataRoot: dir,
      engineRoot: path.join(DESKTOP_ROOT, "generated", "engine"),
      inspectRuntime: async () => ({ available: true, version: "1.5.30", runtimePath: "agy-mock" }),
      readCredential: async (k) => credentials.get(k) || "",
      setCredential: async (k, v) => { credentials.set(k, v); },
      createClient: () => {
        createdClients += 1;
        return {
          openSession: async () => ({
            models: { currentModelId: "gemini-2.5-pro", availableModels: [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }] },
          }),
          prompt: async () => ({ text: "ANTIGRAVITY_PROVIDER_OK" }),
          close: async () => {},
        };
      },
    },
  );
  assert.equal(createdClients, 1, "saveAntigravityProvider must spawn only 1 ACP session");
  assert.equal(res.provider.models.length, 1);
});

test("v0.10.66: probeMcpHealth probes servers concurrently instead of sequentially", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-mcp-");
  const codexHome = path.join(dir, ".codex");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(
    path.join(codexHome, "config.toml"),
    [
      '[mcp_servers.codex_browser_control]',
      'command = "node"',
      'args = ["server.mjs"]',
      '[mcp_servers.tavily]',
      'command = "python"',
      'args = ["server.py"]',
      '[mcp_servers.firecrawl]',
      'command = "python"',
      'args = ["server.py"]',
    ].join("\n"),
  );
  let fetchInFlight = 0;
  let maxConcurrent = 0;
  const report = await probeMcpHealth({
    codexHome,
    dataRoot: dir,
    userHome: dir,
    skipAdbProbe: true,
    skipPythonCompile: true,
    fetchImpl: async () => {
      fetchInFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, fetchInFlight);
      await new Promise((r) => setTimeout(r, 25));
      fetchInFlight -= 1;
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  assert.equal(report.servers.length, 3);
  const src = fs.readFileSync(path.join(DESKTOP_ROOT, "src", "main", "services", "mcp-health.cjs"), "utf8");
  assert.match(src, /const servers = await Promise\.all\(/);
});

test("v0.10.66: listDesktopModelSources reuses pre-inspected managedBots and runs inspectLogin concurrently", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-sources-");
  const homeA = path.join(dir, "home-a");
  const homeB = path.join(dir, "home-b");
  fs.mkdirSync(homeA, { recursive: true });
  fs.mkdirSync(homeB, { recursive: true });
  fs.writeFileSync(path.join(homeA, "config.toml"), 'model_provider = "openai"\n');
  fs.writeFileSync(path.join(homeB, "config.toml"), 'model_provider = "openai"\n');

  let inspectBotsCalls = 0;
  let loginInFlight = 0;
  let maxLoginInFlight = 0;
  const managedBots = [
    { name: "b1", engine: "codex", codexHome: homeA, online: true, processId: 1, activeRunCount: 0, runtimeRoot: dir, configPath: path.join(dir, "b1.json") },
    { name: "b2", engine: "codex", codexHome: homeB, online: true, processId: 2, activeRunCount: 0, runtimeRoot: dir, configPath: path.join(dir, "b2.json") },
  ];
  const res = await listDesktopModelSources({
    dataRoot: dir,
    localAppData: dir,
    defaultCodexHome: homeA,
    engineRoot: REPO_ROOT,
    codexPath: "codex",
    managedBots,
    inspectBots: () => { inspectBotsCalls += 1; return managedBots; },
    discoveredHomes: () => [{ codexHome: homeA, sources: ["default"] }, { codexHome: homeB, sources: ["bot"] }],
    sharedModule: {
      canonicalPath: (p) => path.resolve(p),
      inspectCodexHome: (h) => ({ codexHome: h, configPath: path.join(h, "config.toml"), currentProvider: "openai", providers: [] }),
      inspectLogin: async () => {
        loginInFlight += 1;
        maxLoginInFlight = Math.max(maxLoginInFlight, loginInFlight);
        await new Promise((r) => setTimeout(r, 35));
        loginInFlight -= 1;
        return { loggedIn: true };
      },
      inspectSessionOverrides: () => ({ overrideCount: 0 }),
    },
  });

  assert.equal(inspectBotsCalls, 0, "listDesktopModelSources must reuse provided managedBots");
  assert.equal(maxLoginInFlight, 2, "inspectLogin must run concurrently across homes");
  assert.equal(res.homes.length, 2);
});

test("v0.10.66: Claude and Codex reconfiguration queues process idle bots concurrently", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-reconfig-");
  queueClaudeReconfiguration(dir, ["c1", "c2", "c3"]);
  let cInFlight = 0;
  let cMax = 0;
  const cRes = await processClaudeReconfiguration({
    dataRoot: dir,
    concurrency: 3,
    inspectBots: () => [
      { name: "c1", engine: "claude", online: true, activeRunCount: 0 },
      { name: "c2", engine: "claude", online: true, activeRunCount: 0 },
      { name: "c3", engine: "claude", online: true, activeRunCount: 0 },
    ],
    stopBot: async () => {
      cInFlight += 1; cMax = Math.max(cMax, cInFlight);
      await new Promise((r) => setTimeout(r, 35));
      cInFlight -= 1;
      return { online: false };
    },
    startBot: async () => ({ online: true }),
  });
  assert.equal(cMax >= 2, true);
  assert.equal(cRes.restarted.length, 3);

  queueCodexBotReload(dir, ["x1", "x2", "x3"]);
  let xInFlight = 0;
  let xMax = 0;
  const xRes = await processCodexCredentialReload({
    dataRoot: dir,
    concurrency: 3,
    inspectBots: () => [
      { name: "x1", engine: "codex", online: true, activeRunCount: 0 },
      { name: "x2", engine: "codex", online: true, activeRunCount: 0 },
      { name: "x3", engine: "codex", online: true, activeRunCount: 0 },
    ],
    stopBot: async () => {
      xInFlight += 1; xMax = Math.max(xMax, xInFlight);
      await new Promise((r) => setTimeout(r, 35));
      xInFlight -= 1;
      return { online: false };
    },
    startBot: async () => ({ online: true }),
  });
  assert.equal(xMax >= 2, true);
  assert.equal(xRes.restarted.length, 3);
});

test("v0.10.66: desktop speed source contracts (no sync ownProcessStartTime, details[open] selector fix, seen-events cache, non-blocking proxy)", () => {
  const bridgeSrc = fs.readFileSync(path.join(REPO_ROOT, "codex-feishu-bridge.mjs"), "utf8");
  assert.doesNotMatch(bridgeSrc, /ownProcessStartTime\s*\(/, "bridge entry must not spawn sync PowerShell WMI per bot on startup");

  const mainJs = fs.readFileSync(path.join(DESKTOP_ROOT, "src", "renderer", "main.js"), "utf8");
  assert.match(mainJs, /\.view\.active details\[open\]/);
  assert.doesNotMatch(mainJs, /\.view-section\.active/);

  const supSrc = fs.readFileSync(path.join(DESKTOP_ROOT, "src", "main", "services", "supervisor.cjs"), "utf8");
  assert.match(supSrc, /inspectBridgeOwnersCoalescedAsync/);
  assert.match(supSrc, /readSeenEventsSummary/);
  assert.match(supSrc, /WINDOWS_USER_ENV_CACHE_TTL_MS/);

  const proxySrc = fs.readFileSync(path.join(DESKTOP_ROOT, "src", "main", "services", "protocol-proxy.cjs"), "utf8");
  assert.match(proxySrc, /Promise\.all\(registry\.providers\.map/);
});
