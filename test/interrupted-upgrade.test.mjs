import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { recoverInterruptedDesktopRun, isAntigravityConversationBusy } from '../src/antigravity/native-sessions.mjs';
import { canStopForUpgrade } from '../src/runtime/lifecycle.mjs';

test('upgrade stop is conditional on this PID and a still idle event loop', () => {
  const deps = {
    eventDispatcher: { activeJobs: 0, pendingCount: 0 }, activeCodexJobs: new Map(), activeGoalRuns: new Map(),
    activeRuns: { runs: { empty: null } }, sessions: { chats: { demo: {} } },
  };
  const request = 'upgrade-if-idle:' + process.pid;
  assert.equal(canStopForUpgrade(deps, request), true);
  assert.equal(canStopForUpgrade(deps, request + '0'), false);
  for (const other of [
    { eventDispatcher: { activeJobs: 1 } }, { eventDispatcher: { pendingCount: 1 } },
    { activeCodexJobs: new Map([['job', {}]]) }, { activeGoalRuns: new Map([['goal', {}]]) },
    { activeRuns: { runs: { msg: {} } } }, { antigravityBridge: { hasBackground: () => true } },
    { claudeBridge: { hasBackground: () => true } },
  ]) assert.equal(canStopForUpgrade({ ...deps, ...other }, request), false);
});

test('only the crashed Bridge can reclaim its own unchanged desktop run under a new lease', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-interrupted-run-'));
  let db;
  t.after(() => {
    db?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const id = '12345678-1010-4141-9090-010101010101';
  const app = path.join(root, 'antigravity');
  const transcript = path.join(app, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  const ownerFile = path.join(root, 'leases', 'demo', 'owner.json');
  for (const dir of [path.dirname(transcript), path.dirname(ownerFile), path.join(app, 'conversations')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(transcript, 'history');
  fs.writeFileSync(path.join(app, 'conversations', id + '.db'), 'original');
  db = new DatabaseSync(path.join(app, 'conversation_summaries.db'));
  const now = Date.now();
  const oldPid = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  assert.ok(oldPid > 0);
  const owner = { purpose: 'run', bot: 'bot-4', pid: oldPid, at: now - 8000 };
  const setOwner = (changes = {}) => fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, ...changes }));
  setOwner();
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, status TEXT, not_fully_idle INTEGER, step_count INTEGER, last_modified_time TEXT, app_data_dir TEXT, killed INTEGER, parent_conversation_id TEXT, raw_summary TEXT)');
  const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?, 'CASCADE_RUN_STATUS_RUNNING', 1, 71, ?, 'antigravity', 0, '', 'keep')");
  for (const key of [id, 'other']) insert.run(key, new Date(now - 5000).toISOString());
  const target = { geminiDir: root, appDataDir: 'antigravity' };
  const busy = () => isAntigravityConversationBusy({ ...target, conversationId: id });
  let acquired = 0, released = 0;
  const input = {
    config: { antigravitySharedSessionsRoot: root, antigravityDesktopGeminiDir: root, larkProfile: 'bot-4' },
    session: { id: 'demo', antigravitySessionId: id }, target, startedAtMs: now + 2000,
    run: { sessionId: 'demo', bridgePid: oldPid, startedAt: now - 10000 },
    sharedSessions: { acquireAsync: async () => { acquired++; return () => { released++; }; } },
    writersAbsent: async () => true,
  };
  for (const changes of [
    { run: undefined }, { startedAtMs: now - 6000 }, { writersAbsent: async () => false },
    { writersAbsent: async () => { throw Error('probe failed'); } },
    { sharedSessions: { acquireAsync: async () => { throw Error('busy elsewhere'); } } },
  ]) assert.equal(await recoverInterruptedDesktopRun({ ...input, ...changes }), null);
  setOwner({ pid: process.pid });
  assert.equal(await recoverInterruptedDesktopRun({ ...input, run: { ...input.run, bridgePid: process.pid } }), null);
  setOwner({ bot: 'another' });
  assert.equal(await recoverInterruptedDesktopRun(input), null);
  setOwner();
  assert.equal(acquired, 0);
  assert.equal(busy(), true);
  const advance = db.prepare('UPDATE conversation_summaries SET step_count = ? WHERE conversation_id = ?');
  assert.equal(await recoverInterruptedDesktopRun({ ...input, writersAbsent: async () => {
    advance.run(72, id);
    return true;
  } }), null);
  assert.equal(released, 1);
  assert.equal(busy(), true);
  // After a second restart, stale card repair has already consumed the run.
  setOwner({ antigravitySessionId: 'another' });
  assert.equal(await recoverInterruptedDesktopRun(input), null);
  setOwner({ antigravitySessionId: id });
  const release = await recoverInterruptedDesktopRun({ ...input, run: undefined });
  assert.equal(typeof release, 'function');
  assert.equal(acquired, 2);
  assert.equal(released, 1);
  assert.equal(busy(), false);
  const row = db.prepare('SELECT step_count, raw_summary, not_fully_idle FROM conversation_summaries WHERE conversation_id=?').get(id);
  assert.deepEqual({ ...row }, { step_count: 72, raw_summary: 'keep', not_fully_idle: 0 });
  assert.equal(isAntigravityConversationBusy({ ...target, conversationId: 'other' }), true);
  assert.equal(fs.readFileSync(transcript, 'utf8'), 'history');
  release();
  assert.equal(released, 2);
});
