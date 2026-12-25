import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createSessionStore } from "../src/sessions/store.mjs";
import { createSessionInventory } from "../src/sessions/inventory.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { createSharedClaudeSessionStore } from "../src/claude/shared-sessions.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CODEX_THREAD_ID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test("Codex listing uses the original ordinal across page changes and rejects ambiguous native ID prefixes", async t => {
  const h = makeCodexHarness();
  t.after(h.cleanup);
  for (let i = 0; i < 109; i++) {
    const id = "ab12cd34-5678-7012-8866-" + String(i).padStart(12, "0");
    const template = h.dbRows.get(h.existingThreadId);
    h.dbRows.set(id, { ...template, title: "测试记录-" + i, id, created_at_ms: i + 10, updated_at_ms: i + 11 });
  }
  const rendered = await h.router.sessionsMarkdown(h.chatId, "all 2");
  assert.match(rendered, /第 2\/2 页/);
  assert.match(rendered, /101\. /);
  assert.doesNotMatch(rendered, /\n1\. /);
  const last = (await h.inventory.findSessionEntry(h.chatId, "101")).entry;
  assert.ok(last.codexThreadId.startsWith("ab12cd34-"));
  assert.equal(await h.inventory.findSessionEntry(h.chatId, "ab12cd34"), null);
  h.dbRows.get(last.codexThreadId).updated_at_ms = Date.now();
  assert.equal((await h.inventory.findSessionEntry(h.chatId, "101")).entry.codexThreadId, last.codexThreadId);
  h.dbRows.delete(last.codexThreadId);
  assert.equal(await h.inventory.findSessionEntry(h.chatId, "101"), null);
});

test("a delayed or absent local Codex DB record cannot implicitly replace a bound session", async t => {
  const h = makeCodexHarness();
  t.after(h.cleanup);
  const initial = h.store.getSession(h.chatId).id;
  h.dbRows.clear();
  await h.inventory.syncChatSessionsWithCodex(h.chatId);
  assert.equal(h.store.getSession(h.chatId).id, initial);
  assert.equal(h.store.getSession(h.chatId).codexThreadId, h.existingThreadId);
});

function makeCodexHarness({ keepEmptySessionMs = 0, mirror = false } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "empty-session-codex-"));
  const stateDir = path.join(tmpDir, "state");
  const codexHome = path.join(tmpDir, "codex-home");
  const workspace = path.join(tmpDir, "workspace");
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "07");
  for (const dir of [stateDir, codexHome, workspace, rolloutDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const sessionsPath = path.join(stateDir, "sessions.json");
  const existingThreadId = "019a0000-0000-7000-8000-000000000001";
  const existingRolloutPath = path.join(rolloutDir, `rollout-2026-12-07T00-00-00-${existingThreadId}.jsonl`);
  fs.writeFileSync(existingRolloutPath, JSON.stringify({ id: existingThreadId, title: "旧任务线程" }) + "\n", "utf8");
  const dbPath = path.join(codexHome, "state_5.sqlite");
  fs.writeFileSync(dbPath, "", "utf8");

  const CONFIG = {
    engine: "codex",
    workspace,
    codexHome,
    desktopCodexHome: "",
    stateDir,
    listLimit: 100,
    syncSessionsFromCodex: true,
    keepEmptySessionMs,
    deleteConfirmTtlMs: 5 * 60_000,
  };

  const baseInv = createSessionInventory({ CONFIG });
  const store = createSessionStore({
    sessionsPath,
    createSessionData: baseInv.createSessionData,
    normalizeSessionData: baseInv.normalizeSessionData,
    dedupeSessions: baseInv.dedupeSessions,
    sessionListLimit: baseInv.sessionListLimit,
    preserveSessionIdentity: true,
    log: () => {},
  });

  const mirrorRows = new Map();
  const mirrorDb = path.join(tmpDir, "mirror", "state_5.sqlite");
  if (mirror) {
    CONFIG.desktopCodexHome = path.dirname(mirrorDb);
    fs.mkdirSync(CONFIG.desktopCodexHome);
    fs.writeFileSync(mirrorDb, "");
  }
  const dbRows = new Map([
    [existingThreadId, {
      id: existingThreadId,
      title: "旧任务线程",
      first_user_message: "旧任务线程",
      preview: "旧任务线程",
      created_at_ms: Date.now() - 3 * 60 * 60_000,
      updated_at_ms: Date.now() - 2 * 60 * 60_000,
      cwd: workspace,
      rollout_path: existingRolloutPath,
      archived: 0,
    }],
  ]);
  const deletedThreadCalls = [];
  const deletedThreadIds = new Set();
  const sent = [];

  const deps = {
    CONFIG,
    ENGINE_LABEL: "Codex",
    log: () => {},
    codexStateDbPath: dbPath,
    codexSessionIndexPath: path.join(codexHome, "session_index.jsonl"),
    codexGlobalStatePath: path.join(codexHome, ".codex-global-state.json"),
    codexSidebarLockPath: path.join(codexHome, ".codex-feishu-sidebar-sync.lock"),
    desktopCodexStateDbPath: mirror ? mirrorDb : "",
    desktopCodexSessionIndexPath: "",
    desktopCodexGlobalStatePath: "",
    desktopCodexSidebarLockPath: "",
    shouldMirrorDesktopCodexHome: mirror,
    CODEX_THREAD_ID_PATTERN,
    getChatState: store.getChatState,
    getSession: store.getSession,
    resetSession: store.resetSession,
    saveSessions: store.saveSessions,
    sessions: store.sessions,
    chatEventContexts: new Map(),
    stats: { failuresByKind: {} },
    isOwnerDm: () => true,
    recordChatScope: () => null,
    shorten: (text, max) => String(text || "").slice(0, max),
    sqliteJson: async (db) => [...(db === mirrorDb ? mirrorRows : dbRows).values()].filter((row) => !deletedThreadIds.has(row.id)),
    loadCodexThreadRecord: async (id) => (deletedThreadIds.has(id) ? null : (dbRows.get(id) || null)),
    loadCodexThreadRecordFromDb: async (id) => (deletedThreadIds.has(id) ? null : (dbRows.get(id) || null)),
    registeredCodexHomeRegistry: () => ({ homes: [], instances: [], stateDirs: [stateDir], instancesRoots: [] }),
    loadDeletedThreadIds: () => new Set(deletedThreadIds),
    isCodexThreadDeletedForBridge: (id) => deletedThreadIds.has(id),
    normalizeSessionIdentity: (session) => baseInv.normalizeSessionData(session),
    formatTime: () => "2026/12/07 20:30:00",
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    pendingDeleteConfirmations: new Map(),
    stoppedJobs: new Set(),
    sendText: async (_chatId, text, tag) => { sent.push({ kind: "text", tag, text }); },
    sendMarkdown: async (_chatId, text, tag) => { sent.push({ kind: "markdown", tag, text }); },
    readCodexSessionIndexTitle: () => "",
    deleteCodexLocalThread: async (threadId) => {
      deletedThreadCalls.push(threadId);
      deletedThreadIds.add(threadId);
      dbRows.delete(threadId);
      return {
        title: "旧任务线程",
        rolloutDeleted: true,
        rolloutMissing: false,
        rolloutError: "",
        sidebarIndexChanged: false,
        globalStateChanged: false,
        rolloutPath: existingRolloutPath,
      };
    },
  };

  const inventory = createSessionInventory(deps);
  Object.assign(deps, inventory);
  const router = createCommandRouter(deps);

  const chatId = "oc_codex_empty_test";
  const chatState = store.getChatState(chatId);
  chatState.sessions[0].title = "旧任务线程";
  chatState.sessions[0].codexThreadId = existingThreadId;
  chatState.sessions[0].messages = [
    { role: "user", content: "old", at: Date.now() - 2 * 60 * 60_000 },
    { role: "assistant", content: "done", at: Date.now() - 2 * 60 * 60_000 },
  ];
  store.saveSessions();

  return {
    tmpDir,
    dbRows,
    mirrorRows,
    chatId,
    existingThreadId,
    store,
    inventory,
    router,
    sent,
    deletedThreadCalls,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

for (const count of [0, 128]) {
  test("H84-08 Codex unbound chat starts independently with " + count + " native histories", { timeout: 15000 }, async t => {
    const h = makeCodexHarness();
    t.after(h.cleanup);
    const existing = h.dbRows.get(h.existingThreadId);
    h.dbRows.clear();
    for (let n = 0; n < count; n++) {
      const id = n === 0 ? h.existingThreadId : "019a0000-0000-7000-8000-" + String(n + 1).padStart(12, "0");
      h.dbRows.set(id, { ...existing, id, created_at_ms: existing.created_at_ms + n, updated_at_ms: existing.updated_at_ms + count - n });
    }
    const chatId = "oc_first_bot";
    const previous = h.store.getSession(h.chatId);
    const snapshot = structuredClone(previous.messages);
    const fresh = [], done = Promise.withResolvers();
    const dispatcher = createEventDispatcher({ maxConcurrent: 4, chatIdOf: e => e.chat_id, messageIdOf: e => e.message_id,
      handleEvent: async (event, control) => {
        try {
          assert.ok(control.commit());
          await h.inventory.syncChatSessionsWithCodex(chatId, { ensureRunnableCurrent: false, reason: "message-preflight" });
          const current = h.store.getSession(chatId);
          if (!fresh.length) {
            assert.deepEqual(current.messages, []);
            assert.equal(current.codexThreadId, "");
            current.codexThreadId = "019a0000-0000-7000-8000-000000001234";
            assert.ok(!h.dbRows.has(current.codexThreadId));
            h.dbRows.set(current.codexThreadId, { ...existing, id: current.codexThreadId });
          }
          fresh.push(current.id);
          h.inventory.appendHistory(current, "user", event.content);
          if (fresh.length === 3) done.resolve();
        } catch (error) { done.reject(error); }
      },
    });
    for (const text of ["one", "two", "three"]) dispatcher.enqueue({ chat_id: chatId, message_id: text, content: text });
    await done.promise;
    assert.equal(new Set(fresh).size, 1);
    assert.notEqual(fresh[0], previous.id);
    assert.deepEqual(h.store.getSession(h.chatId).messages, snapshot);
    const reopened = createSessionStore({ ...h.inventory, sessionsPath: path.join(h.tmpDir, "state", "sessions.json") });
    assert.equal(reopened.getSession(chatId).id, fresh[0]);
    assert.deepEqual(reopened.getSession(chatId).messages.map(item => item.content), ["one", "two", "three"]);
    if (count) {
      const old = await h.inventory.listChatSessionsSynced(chatId);
      const index = old.findIndex(item => item.codexThreadId === h.existingThreadId) + 1;
      assert.ok(index);
      assert.equal(h.store.getSession(chatId).id, fresh[0]);
      await h.router.handleCommand({ chat_id: chatId, message_id: "resume" }, { name: "/resume", rest: String(index) });
      assert.equal(h.store.getSession(chatId).codexThreadId, h.existingThreadId);
    }
  });
}

test("H84-08 an unbound Codex list cache cannot silently select its first history", async t => {
  const h = makeCodexHarness();
  t.after(h.cleanup);
  const chat = h.store.getChatState(h.chatId);
  const old = chat.sessions[0];
  chat.currentSessionId = "";
  h.store.saveSessions();
  await h.inventory.syncChatSessionsWithCodex(h.chatId, { ensureRunnableCurrent: false });
  const fresh = h.store.getSession(h.chatId);
  assert.notEqual(fresh.id, old.id);
  assert.equal(fresh.codexThreadId, "");
  assert.ok(chat.sessions.some(row => row.id === old.id && row.codexThreadId === h.existingThreadId));
});

test("H70-01 inventory discovers compressed originals by exact filename without parsing binary content", async () => {
  const h = makeCodexHarness();
  try {
    const id = '019a0000-0000-7000-8000-000000000002';
    const dir = path.join(h.tmpDir, 'codex-home', 'sessions', h.existingThreadId);
    fs.mkdirSync(dir);
    const compressed = path.join(dir, 'rollout-' + id + '.jsonl.zst');
    fs.writeFileSync(compressed, JSON.stringify({ title: 'must not read' }));
    fs.writeFileSync(compressed + '.bak', 'backup');
    assert.equal(h.inventory.listRolloutFiles().length, 2);
    const summary = h.inventory.readRolloutSummary(compressed);
    assert.equal(summary.threadId, id);
    assert.equal(summary.title, '');
    const entries = await h.inventory.listChatSessionsSynced(h.chatId, { includeAllWorkspaces: true });
    assert.ok(entries.some((row) => row.codexThreadId === id));
  } finally { h.cleanup(); }
});

test("codex-feishu-bridge.mjs defaults keepEmptySessionMs to 0 (disabled) via parseDurationMs", () => {
  const source = fs.readFileSync(path.join(ROOT, "codex-feishu-bridge.mjs"), "utf8");
  assert.match(
    source,
    /keepEmptySessionMs:\s*parseDurationMs\(process\.env\.CODEX_FEISHU_KEEP_EMPTY_SESSION_MS,\s*0\)/,
  );
});

test("Codex /new empty session survives >10m idle, /switch away/back, and stays classified as normal (not broken)", async () => {
  const h = makeCodexHarness({ keepEmptySessionMs: 0 });
  try {
    const oldSessionId = h.store.getSession(h.chatId).id;

    // 1. /new creates an empty local session without sending any user message
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "m1" }, { name: "/new", rest: "待会儿再聊" });
    const created = h.store.getSession(h.chatId);
    assert.equal(created.title, "待会儿再聊");
    assert.equal(created.codexThreadId, "");
    created.modelOverride = "gpt-5.4";
    // Simulate waiting 3 hours with zero ordinary messages
    created.createdAt = Date.now() - 3 * 60 * 60_000;
    created.updatedAt = Date.now() - 3 * 60 * 60_000;
    h.store.saveSessions();

    // 2. Sync (simulating message-preflight & /list) must NOT cancel or roll back to oldSessionId
    await h.inventory.syncChatSessionsWithCodex(h.chatId, { ensureRunnableCurrent: false, reason: "message-preflight" });
    const currentAfterWait = h.store.getSession(h.chatId);
    assert.equal(currentAfterWait.id, created.id);
    assert.equal(currentAfterWait.modelOverride, "gpt-5.4");
    assert.notEqual(currentAfterWait.id, oldSessionId);

    // 3. Switch away to old thread -> empty session must remain listed as normal & deletable (NOT broken)
    const listBeforeSwitch = await h.inventory.listChatSessionsSynced(h.chatId);
    const oldIdx = listBeforeSwitch.findIndex((entry) => entry.codexThreadId === h.existingThreadId) + 1;
    assert.ok(oldIdx >= 1);
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "m2" }, { name: "/switch", rest: String(oldIdx) });
    assert.equal(h.store.getSession(h.chatId).id, oldSessionId);

    const listAfterSwitch = await h.inventory.listChatSessionsSynced(h.chatId);
    const emptyEntry = listAfterSwitch.find((entry) => entry.id === created.id);
    assert.ok(emptyEntry, "non-current empty session must remain in /list after switching away");
    assert.equal(h.inventory.threadListGroup(emptyEntry), "normal");
    assert.match(h.inventory.threadListStatusText(emptyEntry), /待首条消息/);
    assert.match(h.inventory.threadDeleteStateText(emptyEntry), /可删除/);

    // 4. Switch back to the empty session by ID -> preserves title & overrides
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "m3" }, { name: "/switch", rest: created.id });
    const switchedBack = h.store.getSession(h.chatId);
    assert.equal(switchedBack.id, created.id);
    assert.equal(switchedBack.title, "待会儿再聊");
    assert.equal(switchedBack.modelOverride, "gpt-5.4");
  } finally {
    h.cleanup();
  }
});

test("Codex /delete + /confirm delete cleanly removes local empty sessions (single by index, by ID, and mixed batch)", async () => {
  const h = makeCodexHarness({ keepEmptySessionMs: 0 });
  try {
    // Create two empty sessions
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d1" }, { name: "/new", rest: "空会话甲" });
    const emptyA = h.store.getSession(h.chatId);
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d2" }, { name: "/new", rest: "空会话乙" });
    const emptyB = h.store.getSession(h.chatId);

    // Delete emptyA by session ID (non-current)
    const list1 = await h.inventory.listChatSessionsSynced(h.chatId);
    const idxA = list1.findIndex((entry) => entry.id === emptyA.id) + 1;
    assert.ok(idxA >= 1);

    h.sent.length = 0;
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d3" }, { name: "/delete", rest: emptyA.id });
    assert.equal(h.sent.at(-1)?.tag, "delete-preview");
    assert.match(h.sent.at(-1)?.text || "", /Codex 本地空会话删除确认/);

    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d4" }, { name: "/confirm", rest: `delete ${idxA}` });
    assert.equal(h.sent.at(-1)?.tag, "delete-done");
    assert.match(h.sent.at(-1)?.text || "", /Codex 本地空会话已删除/);
    assert.equal(h.deletedThreadCalls.length, 0, "deleting local empty session must not call deleteCodexLocalThread");
    assert.equal(h.store.getChatState(h.chatId).sessions.some((s) => s.id === emptyA.id), false);

    // Mixed batch delete: emptyB (local-only) + existing real thread
    const list2 = await h.inventory.listChatSessionsSynced(h.chatId);
    const idxB = list2.findIndex((entry) => entry.id === emptyB.id) + 1;
    const idxReal = list2.findIndex((entry) => entry.codexThreadId === h.existingThreadId) + 1;
    assert.ok(idxB >= 1 && idxReal >= 1);
    const spec = [idxB, idxReal].sort((a, b) => a - b).join(" ");

    h.sent.length = 0;
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d5" }, { name: "/delete", rest: spec });
    assert.equal(h.sent.at(-1)?.tag, "delete-preview");
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "d6" }, { name: "/confirm", rest: `delete ${spec}` });
    assert.equal(h.sent.at(-1)?.tag, "delete-done");
    assert.match(h.sent.at(-1)?.text || "", /成功：2 条/);
    assert.deepEqual(h.deletedThreadCalls, [h.existingThreadId]);
    assert.equal(h.store.getChatState(h.chatId).sessions.length, 0);
  } finally {
    h.cleanup();
  }
});

test("Codex local empty delete refuses if session gained a native codexThreadId before confirm", async () => {
  const h = makeCodexHarness({ keepEmptySessionMs: 0 });
  try {
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "r1" }, { name: "/new", rest: "竞态会话" });
    const created = h.store.getSession(h.chatId);
    const list = await h.inventory.listChatSessionsSynced(h.chatId);
    const idx = list.findIndex((entry) => entry.id === created.id) + 1;

    await h.router.handleCommand({ chat_id: h.chatId, message_id: "r2" }, { name: "/delete", rest: String(idx) });
    assert.equal(h.sent.at(-1)?.tag, "delete-preview");

    // Simulate a turn starting and binding a native thread before user confirms
    const live = h.store.getSession(h.chatId);
    assert.equal(live.id, created.id);
    live.codexThreadId = "019a0000-0000-7000-8000-000000000099";
    h.store.saveSessions();

    await h.router.handleCommand({ chat_id: h.chatId, message_id: "r3" }, { name: "/confirm", rest: `delete ${idx}` });
    assert.equal(h.sent.at(-1)?.tag, "delete-error");
    assert.match(h.sent.at(-1)?.text || "", /已创建 Codex 原生 thread/);
    assert.ok(h.store.getChatState(h.chatId).sessions.some((s) => s.id === created.id));
  } finally {
    h.cleanup();
  }
});

test("Codex explicit positive keepEmptySessionMs respects updatedAt refresh and prunes truly stale empty sessions", async () => {
  const h = makeCodexHarness({ keepEmptySessionMs: 10 * 60_000 });
  try {
    await h.router.handleCommand({ chat_id: h.chatId, message_id: "t1" }, { name: "/new", rest: "限时测试" });
    const created = h.store.getSession(h.chatId);

    // Created 30m ago, but updated 1m ago (e.g. /model or /rename) -> still kept
    created.createdAt = Date.now() - 30 * 60_000;
    created.updatedAt = Date.now() - 60_000;
    h.store.saveSessions();
    await h.inventory.syncChatSessionsWithCodex(h.chatId, { ensureRunnableCurrent: false });
    assert.equal(h.store.getSession(h.chatId).id, created.id);

    // Both createdAt and updatedAt 30m ago -> pruned under explicit positive TTL
    const live = h.store.getSession(h.chatId);
    assert.equal(live.id, created.id);
    live.updatedAt = Date.now() - 30 * 60_000;
    h.store.saveSessions();
    await h.inventory.syncChatSessionsWithCodex(h.chatId, { ensureRunnableCurrent: false });
    assert.notEqual(h.store.getSession(h.chatId).id, created.id);
  } finally {
    h.cleanup();
  }
});

for (const engine of ["claude", "antigravity"]) {
  test(`Parity (${engine}): /new empty session persists across idle age, switch, and restart without sending a turn`, () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `empty-session-${engine}-`));
    try {
      const sharedRoot = path.join(tmpDir, `${engine}-shared`);
      const home = path.join(tmpDir, `${engine}-home`);
      const ws = path.join(tmpDir, "ws");
      const stateDir = path.join(tmpDir, "instances", `${engine}-1`, "state");
      for (const dir of [sharedRoot, home, ws, stateDir]) fs.mkdirSync(dir, { recursive: true });
      const sessionsPath = path.join(stateDir, "sessions.json");
      const cfg = {
        engine,
        larkProfile: `${engine}-1`,
        workspace: ws,
        stateDir,
        ...(engine === "antigravity"
          ? { antigravityHome: home, antigravitySharedSessionsRoot: sharedRoot }
          : { claudeHome: home, claudeSharedSessionsRoot: sharedRoot }),
      };
      const baseInv = createSessionInventory({ CONFIG: cfg });
      const open = () => createSharedClaudeSessionStore({
        config: cfg,
        sessionsPath,
        createSessionData: baseInv.createSessionData,
        normalizeSessionData: baseInv.normalizeSessionData,
        sources: [],
      });
      const ctx = { chatId: "oc_dm_1", chatType: "p2p", senderId: "ou_owner", senderUnionId: "on_owner" };

      const store1 = open();
      const first = store1.resetSession("oc_dm_1", "已有会话", ctx);
      const empty = store1.resetSession("oc_dm_1", "只开不说话", ctx);
      empty.createdAt = Date.now() - 24 * 60 * 60_000;
      empty.updatedAt = Date.now() - 24 * 60 * 60_000;
      store1.saveSessions();

      // Switch away to first, reload store (simulating restart), verify empty session still exists and is switchable
      const chat1 = store1.getChatState("oc_dm_1", ctx);
      chat1.currentSessionId = first.id;
      store1.saveSessions();

      const store2 = open();
      const chat2 = store2.getChatState("oc_dm_1", ctx);
      assert.ok(chat2.sessions.some((s) => s.id === empty.id), `${engine} empty session must survive switch & restart`);
      chat2.currentSessionId = empty.id;
      store2.saveSessions();
      assert.equal(store2.getSession("oc_dm_1", ctx).id, empty.id);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

test("H71-04 Codex treats padded IDs as IDs and refuses an ambiguous or unknown selection", async (t) => {
  const h = makeCodexHarness();
  t.after(h.cleanup);
  const { chatId, inventory, router, store } = h;
  const command = (name, rest) => router.handleCommand({ chat_id: chatId, message_id: name + rest }, { name, rest });
  const original = store.getSession(chatId);
  original.id = "00000001";
  store.getChatState(chatId).currentSessionId = original.id;
  store.saveSessions();
  await command("/new", "new");
  const list = await inventory.listChatSessionsSynced(chatId);
  assert.equal(list.length, 2);
  assert.equal(list[1].id, original.id);
  await command("/delete", original.id);
  assert.equal(h.sent.at(-1).tag, "delete-preview");
  assert.match(h.sent.at(-1).text, /confirm delete 2/);
  await command("/delete", "00000002");
  assert.equal(h.sent.at(-1).tag, "delete-miss");
  await command("/confirm", "delete 2");
  assert.equal(h.sent.at(-1).tag, "confirm-miss");
  const chat = store.getChatState(chatId);
  chat.sessions[0].id = "aabbcc01";
  chat.sessions[1].id = "aabbcc02";
  chat.currentSessionId = chat.sessions[0].id;
  store.saveSessions();
  await command("/delete", "aabbcc");
  assert.equal(h.sent.at(-1).tag, "delete-miss");
  assert.deepEqual(h.deletedThreadCalls, []);
  assert.equal(store.getChatState(chatId).sessions.length, 2);
});

test("H71-04 Codex delete follows the last /list all workspace scope", async (t) => {
  const h = makeCodexHarness({ mirror: true });
  t.after(h.cleanup);
  const id = "019a0000-0000-7000-8000-000000000077";
  const external = path.join(h.tmpDir, "other-workspace");
  fs.mkdirSync(external);
  h.mirrorRows.set(id, { ...h.dbRows.get(h.existingThreadId), id, title: "outside", cwd: external, updated_at_ms: Date.now() });
  const normal = await h.inventory.listChatSessionsSynced(h.chatId, { includeAllWorkspaces: false });
  assert.ok(!normal.some((s) => s.codexThreadId === id));
  const all = await h.inventory.listChatSessionsSynced(h.chatId, { includeAllWorkspaces: true });
  const index = all.findIndex((s) => s.codexThreadId === id) + 1;
  assert.ok(index > 0);
  await h.router.handleCommand({ chat_id: h.chatId, message_id: "a" }, { name: "/delete", rest: String(index) });
  assert.equal(h.sent.at(-1).tag, "delete-preview");
  assert.ok(h.sent.at(-1).text.includes(id));
  assert.deepEqual(h.deletedThreadCalls, []);
});
