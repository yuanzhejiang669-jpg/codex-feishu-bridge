import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAppServerPool } from "../src/codex/app-server-pool.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createClaudeCommands } from "../src/claude/commands.mjs";
import { createProviderSwitchController } from "../src/providers/session-switch.mjs";
import { createVerifiedModelStore } from "../src/providers/verified-models.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("v0.10.65: ephemeral Codex probes (withConfigClient & testCurrentProviderModel) pass disableMcp: true and skip MCP servers", () => {
  const runnerSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "codex", "runner.mjs"), "utf8");
  const cfgStart = runnerSrc.indexOf("async function withConfigClient(");
  const cfgEnd = runnerSrc.indexOf("async function resolveCodexCliVersion(", cfgStart);
  assert.ok(cfgStart >= 0 && cfgEnd > cfgStart);
  assert.match(runnerSrc.slice(cfgStart, cfgEnd), /startAppServerClient\s*\([^\n]*disableMcp:\s*true/);

  const testStart = runnerSrc.indexOf("async function testCurrentProviderModel(");
  const testEnd = runnerSrc.indexOf("async function assertCurrentProviderModelAvailable(", testStart);
  assert.ok(testStart >= 0 && testEnd > testStart);
  assert.match(runnerSrc.slice(testStart, testEnd), /startAppServerClient\s*\([^\n]*disableMcp:\s*true/);

  // Empty overrides leave inherited MCP servers enabled on 0.179. The
  // client must read the effective cwd and disable servers by name.
  const startStart = runnerSrc.indexOf("function startAppServerClient(");
  const startEnd = runnerSrc.indexOf("function runtimeOptionsForSession(", startStart);
  assert.ok(startStart >= 0 && startEnd > startStart);
  const startBody = runnerSrc.slice(startStart, startEnd);
  assert.match(startBody, /disableMcp\s*=\s*false/);
  assert.match(startBody, /disableMcp:\s*suppressMcp/);
  assert.doesNotMatch(startBody, /mcp_servers=\{\}/);
  assert.match(startBody, /suppressMcp\s*\?\s*\[\]\s*:\s*codexCloakBrowserArgs/);
});

test("v0.10.65: resolveCodexCliVersion caches codex --version per CLI command and retries after failure", async () => {
  let calls = 0;
  let nextExitCode = 1;
  const runner = createCodexRunner({
    CONFIG: {
      runMode: "app-server",
      workspace: REPO_ROOT,
      codexHome: REPO_ROOT,
      stateDir: REPO_ROOT,
      codexTimeoutMs: 0,
      codexIdleTimeoutMs: 60_000,
      disableMcp: false,
      codexCli: { command: "codex-mock", argsPrefix: [] },
    },
    activeChildren: new Map(),
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    stoppedJobs: new Set(),
    log: () => {},
    errorText: (e) => String(e?.message || e || ""),
    terminateProcessTree: () => {},
    runTool: async () => {
      calls += 1;
      if (nextExitCode !== 0) return { code: nextExitCode, stdout: "" };
      return { code: 0, stdout: "codex-cli 0.177.3\n" };
    },
    openaiAccounts: { accountsRoot: () => "" },
    codexProviderConfig: { readCodexConfigText: () => "" },
    findCodexProvider: () => ({ id: "openai", name: "OpenAI" }),
    verifiedModels: { list: () => [], has: () => false, record: () => {} },
    effectiveSessionSettings: () => ({ provider: "openai", accountAlias: "", model: "gpt-6.3-astra" }),
    cleanOverride: (v) => String(v || "").trim(),
    registeredCodexHomeRegistry: () => ({}),
    saveSessions: () => {},
    stats: {},
  });

  // First failed lookup must not cache empty string.
  assert.equal(await runner.resolveCodexCliVersion(), "");
  assert.equal(calls, 1);

  // Subsequent successful lookup caches the parsed version.
  nextExitCode = 0;
  assert.equal(await runner.resolveCodexCliVersion(), "0.177.3");
  assert.equal(await runner.resolveCodexCliVersion(), "0.177.3");
  assert.equal(await runner.resolveCodexCliVersion(), "0.177.3");
  assert.equal(calls, 2);
});

test("v0.10.65: prepareProviderBinding Option A skips redundant LLM probe on 24h-verified or catalog-confirmed targets, but probes unlisted/same-target-failed targets", async (t) => {
  const dir = makeTempDir(t, "cfb-v01065-prepare-");
  let clock = 10_000_000;
  const verifiedModels = createVerifiedModelStore(path.join(dir, "verified.json"), {
    ttlMs: 24 * 60 * 60_000,
    now: () => clock,
  });

  let probeAttempts = 0;
  const slowHints = [];
  const baseRunner = createCodexRunner({
    CONFIG: {
      runMode: "app-server",
      workspace: dir,
      codexHome: dir,
      stateDir: dir,
      codexTimeoutMs: 0,
      codexIdleTimeoutMs: 60_000,
      appServerIdleTtlMs: 30 * 60_000,
      disableMcp: false,
      codexCli: { command: "codex-never-spawn", argsPrefix: [] },
    },
    activeChildren: new Map(),
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    stoppedJobs: new Set(),
    log: () => {},
    errorText: (e) => String(e?.message || e || ""),
    terminateProcessTree: () => {},
    openaiAccounts: {
      accountsRoot: () => dir,
      readAccountAuth: () => ({ identity: { key: "acct-key-1", accountId: "acct-1" } }),
    },
    codexProviderConfig: { readCodexConfigText: () => "" },
    findCodexProvider: (id) => ({ id, name: id }),
    verifiedModels,
    appServerStartParams: (s) => ({ modelProvider: s.providerOverride || "openai", cwd: dir }),
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || "openai",
      accountAlias: s.openaiAccountOverride || "",
      model: s.modelOverride || "gpt-6.3-astra",
      reasoning: s.reasoningOverride || "max",
      serviceTier: "standard",
    }),
    cleanOverride: (v) => String(v || "").trim(),
    registeredCodexHomeRegistry: () => ({}),
    saveSessions: () => {},
    stats: {},
  });

  const targetSession = {
    id: "sess-1",
    providerOverride: "gocodex-api",
    openaiAccountOverride: "",
    modelOverride: "gpt-6.3-astra",
    codexThreadId: "thread-old",
    codexThreadProvider: "codexes-api",
    codexThreadAccount: "",
    messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }],
  };
  const currentSession = {
    ...targetSession,
    providerOverride: "codexes-api",
    openaiAccountOverride: "",
    // Even if old provider had a quota failure, switching AWAY to a healthy target must not force slow probe.
    lastFailure: { kind: "quota", message: "old provider out of quota" },
  };

  // Case 1: Live catalog confirmed the model on target -> skips LLM probe even with empty verifiedModels & old-provider failure!
  const resCatalog = await baseRunner.prepareProviderBinding(currentSession, targetSession, {
    catalogConfirmedModel: "gpt-6.3-astra",
    onSlowProbeStart: (info) => { slowHints.push(info); },
  });
  assert.equal(resCatalog.probed, false);
  assert.equal(resCatalog.handoffMode, "clean-handoff");
  assert.equal(slowHints.length, 0);

  // Case 2: Model verified 2 hours ago (> 60s old, within 24h TTL) -> skips LLM probe even without catalogConfirmedModel!
  const snap = baseRunner.runtimeOptionsForSession(targetSession);
  verifiedModels.record(snap.verificationIdentity, { status: "completed", provider: "gocodex-api", model: "gpt-6.3-astra" });
  clock += 2 * 60 * 60_000;
  const resVerified = await baseRunner.prepareProviderBinding(currentSession, targetSession, {
    onSlowProbeStart: (info) => { slowHints.push(info); },
  });
  assert.equal(resVerified.probed, false);
  assert.equal(slowHints.length, 0);

  // Case 3: Unlisted model with NO verified record and NO catalog confirmation -> triggers onSlowProbeStart before probe.
  const unlistedTarget = { ...targetSession, modelOverride: "gpt-unlisted-99" };
  await assert.rejects(
    baseRunner.prepareProviderBinding(currentSession, unlistedTarget, {
      onSlowProbeStart: (info) => {
        probeAttempts += 1;
        slowHints.push(info);
        // Abort cleanly right after observing onSlowProbeStart so we don't spawn a real binary.
        throw new Error("intercepted-after-slow-hint");
      },
    }),
    // onSlowProbeStart errors are swallowed by design; testCurrentProviderModel then fails trying to spawn fake binary.
  );
  assert.equal(probeAttempts, 1);
  assert.equal(slowHints[0].reason, "unverified-model");
  assert.equal(slowHints[0].model, "gpt-unlisted-99");

  // Case 4: Same target retrying after failure > 60s ago -> triggers onSlowProbeStart with reason 'previous-failure'.
  const failedSameTargetSession = {
    ...targetSession,
    codexThreadId: "",
    codexThreadProvider: "",
    lastFailure: { kind: "auth", message: "token expired" },
  };
  await assert.rejects(
    baseRunner.prepareProviderBinding(failedSameTargetSession, targetSession, {
      catalogConfirmedModel: "gpt-6.3-astra",
      onSlowProbeStart: (info) => { slowHints.push(info); },
    }),
  );
  assert.equal(slowHints.at(-1).reason, "previous-failure");
});

test("v0.10.65: router unifies 5-min modelListCache across /provider, /model, /effort, logs telemetry, and triggers post-switch prewarm", async (t) => {
  const dir = makeTempDir(t, "cfb-v01065-router-");
  const verifiedModels = createVerifiedModelStore(path.join(dir, "verified.json"));
  const session = {
    id: "sess-speed",
    title: "提速测试",
    providerOverride: "codexes-api",
    openaiAccountOverride: "",
    modelOverride: "gpt-6.3-astra",
    reasoningOverride: "high",
    providerBundleOverride: "",
  };
  let listCalls = 0;
  let prewarmCalls = 0;
  const logs = [];
  const sentCards = [];
  let capturedSwitchContext = null;

  const switcher = createProviderSwitchController({
    save: () => {},
    prepare: async (_s, staged, context) => {
      capturedSwitchContext = context;
      return {
        threadId: "",
        provider: staged.providerOverride || "openai",
        account: staged.openaiAccountOverride || "",
        lineage: [],
        handoffMode: "clean-handoff",
        probed: false,
      };
    },
    snapshotDefaults: () => ({ values: {}, account: "" }),
    applyDefaults: () => {},
    restoreDefaults: () => {},
  });

  const router = createCommandRouter({
    CONFIG: { engine: "codex", codexHome: dir, workspace: dir },
    REASONING_EFFORTS: new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]),
    MODEL_REASONING_REGISTRY: { registryVersion: "test", defaultRequestedEffort: "high" },
    acceptedEfforts: () => ["low", "medium", "high", "xhigh", "max"],
    mapReasoningEffort: ({ effort }) => ({
      supported: true,
      requestedEffort: effort,
      effectiveEffort: effort,
      upstreamValue: effort,
      capability: { id: "default", name: "default", known: false },
    }),
    reasoningReviewStatus: () => ({ stale: false, reviewDueAt: "" }),
    log: (level, message, data) => logs.push({ level, message, data }),
    activeCodexJobs: new Map(),
    stoppedJobs: new Set(),
    eventDispatcher: { isChatActive: () => false },
    verifiedModels,
    runtimeOptionsForSession: (s) => ({
      verificationIdentity: `${s.providerOverride}::id`,
      provider: s.providerOverride || "openai",
      settings: { provider: s.providerOverride || "openai", model: s.modelOverride || "gpt-6.3-astra" },
    }),
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || "openai",
      model: s.modelOverride || "gpt-6.3-astra",
      requestedReasoning: s.reasoningOverride || "high",
      reasoning: s.reasoningOverride || "high",
      accountAlias: s.openaiAccountOverride || "",
      serviceTier: "standard",
      reasoningMapping: {
        supported: true,
        effectiveEffort: s.reasoningOverride || "high",
        upstreamValue: s.reasoningOverride || "high",
        capability: { id: "default", name: "default", known: false },
      },
    }),
    findCodexProvider: (id) => ({ id, name: id, baseUrl: `https://${id}.example/v1` }),
    listCodexProviders: () => [
      { id: "codexes-api", name: "Codexes API", baseUrl: "https://codexes-api.example/v1" },
      { id: "gocodex-api", name: "GoCodex API", baseUrl: "https://gocodex-api.example/v1" },
    ],
    listCurrentProviderModels: async () => {
      listCalls += 1;
      return {
        source: "provider",
        models: [
          {
            id: "gpt-6.3-astra",
            displayName: "GPT-6.3 Astra",
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "max" }],
          },
        ],
      };
    },
    assertCurrentProviderModelAvailable: async (_s, _m, { listed } = {}) => {
      assert.ok(listed && Array.isArray(listed.models), "router must pass cached catalog into assertCurrentProviderModelAvailable");
    },
    prewarmAppServerPool: async () => {
      prewarmCalls += 1;
      return { skipped: false };
    },
    getSession: () => session,
    syncChatSessionsWithCodex: async () => {},
    saveSessions: () => {},
    cleanOverride: (v) => String(v || "").trim(),
    displayServiceTier: (v) => String(v || ""),
    serviceTierForProviderDetail: () => "standard",
    settingsSummary: () => "ok",
    clearProviderBundleOverride: (s) => { s.providerBundleOverride = ""; },
    findProviderBundle: () => null,
    PROVIDER_BUNDLES: [],
    providerSwitcher: switcher,
    interactionFeatures: {
      sendModelControlCard: async (opts) => { sentCards.push(opts); return true; },
      sendProviderControlCard: async (opts) => { sentCards.push(opts); return true; },
    },
    sendMarkdown: async () => {},
    sendText: async () => {},
    setSessionOverride: (s, k, v) => { s[k] = v; },
    runtimeCommandErrorMarkdown: (title, err) => `${title}: ${err?.message || err}`,
  });

  // 1) /model list populates 5-min cache for codexes-api (1 network call).
  await router.handleModelCommand("chat-1", "list", "m1", "p2p");
  assert.equal(listCalls, 1);

  // 2) Clicking floating-card effort button (/model effort max) MUST hit cache (0 additional calls).
  await router.handleModelCommand("chat-1", "effort max", "m2", "p2p");
  assert.equal(listCalls, 1);
  assert.equal(session.reasoningOverride, "max");

  // 3) Clicking floating-card confirm model (/model gpt-6.3-astra high) MUST hit cache (0 additional calls).
  await router.handleModelCommand("chat-1", "gpt-6.3-astra high", "m3", "p2p");
  assert.equal(listCalls, 1);
  assert.equal(session.reasoningOverride, "high");

  // 4) Switching to gocodex-api + effort max makes only 1 network call for gocodex-api (not 2!), passes catalogConfirmedModel, and triggers prewarm!
  await router.handleProviderCommand("chat-1", "gocodex-api max", "m4", "p2p");
  assert.equal(listCalls, 2);
  assert.equal(session.providerOverride, "gocodex-api");
  assert.equal(session.reasoningOverride, "max");
  assert.equal(capturedSwitchContext?.catalogConfirmedModel, "gpt-6.3-astra");
  assert.equal(prewarmCalls, 1);

  // 5) Switching back to codexes-api within 5 min hits cache (still 2 calls total!).
  await router.handleProviderCommand("chat-1", "codexes-api", "m5", "p2p");
  assert.equal(listCalls, 2);
  assert.equal(prewarmCalls, 2);

  // 6) Verify structured command completed telemetry logs.
  const completedLogs = logs.filter((l) => l.message === "command completed");
  assert.equal(completedLogs.length, 4);
  assert.equal(completedLogs[0].data.command, "/effort");
  assert.equal(completedLogs[0].data.cacheHit, true);
  assert.equal(completedLogs[1].data.command, "/model");
  assert.equal(completedLogs[1].data.cacheHit, true);
  assert.equal(completedLogs[2].data.command, "/provider");
  assert.equal(completedLogs[2].data.cacheHit, false);
  assert.equal(completedLogs[3].data.command, "/provider");
  assert.equal(completedLogs[3].data.cacheHit, true);
});

test("v0.10.65: prewarmAppServerPool initializes warm client when idle and skips when active jobs exist", async () => {
  let spawned = 0;
  let initCalls = 0;
  const pool = createAppServerPool({
    maxSize: 1,
    idleTtlMs: 30 * 60_000,
    createClient: () => {
      spawned += 1;
      return {
        child: { pid: 90000 + spawned },
        tool: { command: "codex" },
        closed: false,
        notify() {},
        async request(method) {
          if (method === "initialize") {
            initCalls += 1;
            return { userAgent: "codex-cli/0.177.3" };
          }
          return {};
        },
        async stop() { this.closed = true; },
      };
    },
  });

  const activeCodexJobs = new Map();
  const runner = createCodexRunner({
    CONFIG: {
      runMode: "app-server",
      workspace: REPO_ROOT,
      codexHome: REPO_ROOT,
      stateDir: os.tmpdir(),
      appServerIdleTtlMs: 30 * 60_000,
      codexTimeoutMs: 0,
      codexIdleTimeoutMs: 60_000,
      disableMcp: false,
      codexCli: { command: "codex", argsPrefix: [] },
    },
    activeChildren: new Map(),
    activeCodexJobs,
    activeGoalRuns: new Map(),
    stoppedJobs: new Set(),
    log: () => {},
    errorText: (e) => String(e?.message || e || ""),
    terminateProcessTree: () => {},
    openaiAccounts: { accountsRoot: () => "" },
    codexProviderConfig: { readCodexConfigText: () => "" },
    findCodexProvider: () => ({ id: "codexes-api", name: "Codexes" }),
    appServerPool: pool,
    verifiedModels: { list: () => [], has: () => true, record: () => {} },
    effectiveSessionSettings: () => ({ provider: "codexes-api", accountAlias: "", model: "gpt-6.3-astra" }),
    cleanOverride: (v) => String(v || "").trim(),
    registeredCodexHomeRegistry: () => ({}),
    saveSessions: () => {},
    stats: {},
  });

  // Busy job -> prewarm must skip without spawning.
  activeCodexJobs.set("chat-1", { pid: 1 });
  const skipped = await runner.prewarmAppServerPool({ id: "s1" });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "active-jobs");
  assert.equal(spawned, 0);

  // Idle -> prewarm spawns and initializes 1 warm client, leaving it idle for next turn.
  activeCodexJobs.clear();
  const warmed = await runner.prewarmAppServerPool({ id: "s1" });
  assert.equal(warmed.skipped, false);
  assert.equal(warmed.warm, false);
  assert.equal(spawned, 1);
  assert.equal(initCalls, 1);
  assert.equal(pool.stats().idle, 1);
  assert.equal(pool.stats().initialized, 1);

  // Subsequent prewarm or turn reuses the already-warm client with 0 extra spawns!
  const warmedAgain = await runner.prewarmAppServerPool({ id: "s1" });
  assert.equal(warmedAgain.skipped, false);
  assert.equal(warmedAgain.warm, true);
  assert.equal(spawned, 1);
  assert.equal(initCalls, 1);

  await pool.closeAll("test-done");
});

test("v0.10.65: Claude /provider executes fetchModels and fetchLiveCapabilities concurrently via Promise.allSettled", async (t) => {
  const dir = makeTempDir(t, "cfb-v01065-claude-");
  let inFlight = 0;
  let maxInFlight = 0;
  const logs = [];
  const session = { id: "c1", title: "Claude", providerOverride: "p1", modelOverride: "claude-opus-4-6", reasoningOverride: "high" };
  const providersList = [
    { id: "p1", name: "P1", authMode: "api-key", baseUrl: "https://p1.test", envKey: "TEST_CLAUDE_P1_KEY", model: "claude-opus-4-6", models: ["claude-opus-4-6"], effort: "high" },
    { id: "p2", name: "P2", authMode: "api-key", baseUrl: "https://p2.test", envKey: "TEST_CLAUDE_P2_KEY", model: "claude-sonnet-4-6", models: ["claude-sonnet-4-6"], effort: "high" },
  ];
  process.env.TEST_CLAUDE_P1_KEY = "k1";
  process.env.TEST_CLAUDE_P2_KEY = "k2";
  t.after(() => {
    delete process.env.TEST_CLAUDE_P1_KEY;
    delete process.env.TEST_CLAUDE_P2_KEY;
  });

  const delay = async (ms, value) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, ms));
    inFlight -= 1;
    return value;
  };

  const cmds = createClaudeCommands({
    config: { claudeHome: dir, stateDir: dir, workspace: dir },
    settings: (s) => ({ provider: s.providerOverride || "p1", model: s.modelOverride || "claude-opus-4-6", reasoning: s.reasoningOverride || "high", permissionMode: "bypassPermissions" }),
    botConfiguration: () => ({}),
    providers: () => providersList,
    saveSessions: () => {},
    activeJobs: new Map(),
    getChatState: () => ({ sessions: [session], currentSessionId: session.id }),
    getSession: () => session,
    refreshModels: async () => delay(60, ["claude-sonnet-4-6", "claude-opus-4-6"]),
    probeCapabilities: async () => delay(60, { ok: true, modelCapabilities: { "claude-opus-4-6": { supportedEffortLevels: ["low", "medium", "high", "max"] } }, fromCache: false }),
    log: (level, message, data) => logs.push({ level, message, data }),
  });

  const replied = [];
  const handled = await cmds.handle({ chat_id: "oc_c1", message_id: "om_1" }, { name: "/provider", rest: "p2" }, async (txt) => replied.push(txt));
  assert.equal(handled, true);
  assert.equal(maxInFlight, 2, "fetchModels and fetchLiveCapabilities must run concurrently");
  assert.equal(session.providerOverride, "p2");
  assert.equal(session.modelOverride, "claude-opus-4-6");
  assert.ok(logs.some((l) => l.message === "command completed" && l.data?.command === "/provider"));
});
