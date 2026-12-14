import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAppServerPool } from "../src/codex/app-server-pool.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { RUN_BUTTON_ACTIONS, createCardActionHandler } from "../src/feishu/card-actions.mjs";
import { RUN_BUTTON_MARKER } from "../src/feishu/cards/run-card-buttons.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createSingleWriterClientFactory() {
  let pidCounter = 50000;
  let spawned = 0;
  let initializeCalls = 0;
  const activeWritersByThread = new Map();
  const clients = [];

  function createClient() {
    spawned += 1;
    const pid = ++pidCounter;
    const ownedThreads = new Set();
    const notifications = [];
    const client = {
      child: { pid },
      closed: false,
      requests: [],
      notify() {},
      drainNotifications() {
        const count = notifications.length;
        notifications.length = 0;
        return count;
      },
      async request(method, params) {
        this.requests.push({ method, params });
        if (method === "initialize") {
          initializeCalls += 1;
          return { userAgent: "codex-cli/0.177.3" };
        }
        if (method === "thread/resume") {
          const threadId = String(params?.threadId || "");
          const ownerPid = activeWritersByThread.get(threadId);
          if (ownerPid && ownerPid !== pid) {
            throw new Error(`thread ${threadId} already has an active writer`);
          }
          activeWritersByThread.set(threadId, pid);
          ownedThreads.add(threadId);
          return { thread: { id: threadId } };
        }
        if (method === "thread/compact/start") {
          const threadId = String(params?.threadId || "");
          const ownerPid = activeWritersByThread.get(threadId);
          if (ownerPid && ownerPid !== pid) {
            throw new Error(`thread ${threadId} already has an active writer`);
          }
          notifications.push({ method: "thread/compacted", params: { threadId } });
          return { ok: true };
        }
        if (method === "thread/goal/get") {
          return { goal: { objective: "ship v0.10.64", status: "active" } };
        }
        return {};
      },
      async nextNotification() {
        return notifications.shift() || null;
      },
      async stop() {
        this.closed = true;
        for (const threadId of ownedThreads) {
          if (activeWritersByThread.get(threadId) === pid) {
            activeWritersByThread.delete(threadId);
          }
        }
        ownedThreads.clear();
      },
    };
    clients.push(client);
    return client;
  }

  return {
    createClient,
    stats: () => ({ spawned, initializeCalls, clients }),
  };
}

function createRunnerForPoolTest(appServerPool) {
  const compactedSessions = [];
  const savedCount = { count: 0 };
  const runner = createCodexRunner({
    CONFIG: {
      runMode: "app-server",
      workspace: REPO_ROOT,
      codexHome: REPO_ROOT,
      stateDir: REPO_ROOT,
      codexTimeoutMs: 0,
      codexIdleTimeoutMs: 60_000,
      disableMcp: false,
      codexCli: { command: "codex", argsPrefix: [] },
    },
    activeChildren: new Map(),
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    stoppedJobs: new Set(),
    log: () => {},
    errorText: (err) => String(err?.message || err || ""),
    terminateProcessTree: () => {},
    openaiAccounts: { accountsRoot: () => "" },
    codexProviderConfig: {
      readCodexConfigText: () => "",
      findCodexProvider: () => ({ id: "codexes-api", name: "codexes-api" }),
    },
    findCodexProvider: () => ({ id: "codexes-api", name: "codexes-api" }),
    appServerPool,
    verifiedModels: { list: () => [], has: () => true, record: () => {} },
    providerSwitcher: null,
    claudeBridge: null,
    antigravityBridge: null,
    appServerStartParams: () => ({ modelProvider: "codexes-api" }),
    appServerSteerParams: () => ({}),
    appServerTurnParams: () => ({}),
    effectiveSessionSettings: () => ({
      provider: "codexes-api",
      accountAlias: "",
      model: "gpt-6.3-astra",
      reasoning: "max",
      serviceTier: "standard",
    }),
    cleanOverride: (v) => String(v || "").trim(),
    saveSessions: () => { savedCount.count += 1; },
    markSessionCompacted: (session) => {
      session.lastCompactedAt = Date.now();
      compactedSessions.push(session.id);
    },
    updateSessionTokenUsage: () => {},
    updateSessionThreadStatus: () => {},
    updateSessionGoal: (session, goal) => {
      session.lastGoal = goal;
      return goal;
    },
    loadCodexThreadResumeInfo: () => ({ resumeable: true, rolloutExists: true }),
    registeredCodexHomeRegistry: () => ({}),
    missingRolloutFailureForThread: () => null,
    markSessionResumeFailure: () => {},
    stats: {},
  });
  return { runner, compactedSessions, savedCount };
}

test("v0.10.64: compactAppServerThread and withAppServerThread reuse warm appServerPool client without writer lock collision", async () => {
  const factory = createSingleWriterClientFactory();
  const pool = createAppServerPool({
    maxSize: 1,
    idleTtlMs: 30 * 60_000,
    createClient: () => factory.createClient(),
  });
  const { runner, compactedSessions } = createRunnerForPoolTest(pool);
  const session = {
    id: "sess_01",
    codexThreadId: "01a27435-d110-7121-843d-5124f95cfc35",
    codexThreadProvider: "codexes-api",
    codexThreadAccount: "",
  };

  // Simulate a prior chat turn leaving the warm pooled client holding the active writer lock for this thread.
  const warmLease = await pool.acquire(runner.runtimeOptionsForSession(session));
  await warmLease.ensureInitialized(async (client) => client.request("initialize", {}));
  await warmLease.client.request("thread/resume", { threadId: session.codexThreadId });
  const warmPid = warmLease.client.child.pid;
  await warmLease.release();

  // Compacting immediately after a turn must reuse the same warm pooled client rather than spawning a second process.
  const compactResult = await runner.compactAppServerThread(session);
  assert.equal(compactResult.threadId, session.codexThreadId);
  assert.deepEqual(compactedSessions, ["sess_01"]);
  assert.equal(factory.stats().spawned, 1, "compact must not spawn a second codex app-server");
  assert.equal(factory.stats().initializeCalls, 1, "warm pooled client must not re-initialize");
  assert.equal(pool.stats().size, 1, "warm pooled client remains reusable after compact");
  assert.equal(pool.stats().idle, 1);

  // Reading goal state via withAppServerThread must also reuse the same warm pooled client.
  const goal = await runner.getAppServerGoal(session);
  assert.equal(goal?.objective, "ship v0.10.64");
  assert.equal(factory.stats().spawned, 1);
  assert.equal(factory.stats().clients[0].child.pid, warmPid);

  await pool.closeAll("test-done");
});

test("v0.10.64: appServerPool awaits stopping a mismatched idle client before spawning a replacement", async () => {
  const events = [];
  let serial = 0;
  const pool = createAppServerPool({
    maxSize: 1,
    idleTtlMs: 60_000,
    createClient: (options) => {
      const id = ++serial;
      events.push(`spawn:${id}:${options.provider}`);
      return {
        child: { pid: 7000 + id },
        closed: false,
        async stop() {
          events.push(`stop-start:${id}`);
          await new Promise((resolve) => setTimeout(resolve, 25));
          this.closed = true;
          events.push(`stop-end:${id}`);
        },
      };
    },
  });

  const first = await pool.acquire({ provider: "provider-a" });
  await first.release();

  const second = await pool.acquire({ provider: "provider-b" });
  assert.deepEqual(events, [
    "spawn:1:provider-a",
    "stop-start:1",
    "stop-end:1",
    "spawn:2:provider-b",
  ]);
  await second.release({ discard: true });
  await pool.closeAll("test-done");
});

test("v0.10.64: thread-touching functions in runner.mjs never bypass appServerPool via startAppServerClient", () => {
  const runnerSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "codex", "runner.mjs"), "utf8");
  const guardedFunctions = [
    ["prepareProviderBinding", "sourceThreadIsBusy"],
    ["compactAppServerThread", "withAppServerThread"],
    ["withAppServerThread", "getAppServerGoal"],
    ["runGoalLoop", "withConfigClient"],
    ["runCodexAppServer", "appServerNotificationThreadId"],
  ];
  for (const [startName, endName] of guardedFunctions) {
    const startIdx = runnerSrc.indexOf(`async function ${startName}(`);
    assert.ok(startIdx >= 0, `expected function ${startName} in src/codex/runner.mjs`);
    const endIdx = runnerSrc.indexOf(`function ${endName}(`, startIdx + 1);
    assert.ok(endIdx > startIdx, `expected boundary ${endName} after ${startName}`);
    const body = runnerSrc.slice(startIdx, endIdx);
    assert.doesNotMatch(
      body,
      /\bstartAppServerClient\s*\(/,
      `${startName} must acquire from appServerPool instead of calling startAppServerClient directly`,
    );
  }
});

test("v0.10.64: compact card button uses shortDebounce so retries after failure are not locked for 10 minutes", async () => {
  assert.equal(RUN_BUTTON_ACTIONS.compact.shortDebounce, true);
  const dispatched = [];
  let clock = 5_000_000;
  const handle = createCardActionHandler({
    isOwner: async () => true,
    isRunActive: () => false,
    sendAnchor: async (options) => ({ messageId: `om_anchor_${dispatched.length + 1}`, chatId: options.receiveId }),
    enqueueSynthetic: (item) => dispatched.push(item),
    notify: async () => {},
    now: () => clock,
  });

  const clickCompact = (eventId) => handle({
    event_id: eventId,
    action_tag: "button",
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      run_message_id: "om_run_01",
      chat_id: "oc_chat_01",
      chat_type: "p2p",
      action: "compact",
    }),
    chat_id: "oc_chat_01",
    message_id: "om_card_01",
    operator_id: "ou_owner",
  });

  await clickCompact("evt_1");
  assert.equal(dispatched.length, 1);

  // Double-tap within 3 seconds is still debounced.
  clock += 1_500;
  await clickCompact("evt_2");
  assert.equal(dispatched.length, 1);

  // Retry after 3+ seconds succeeds instead of staying blocked for 10 minutes.
  clock += 2_000;
  await clickCompact("evt_3");
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].text, "/compact");
});
