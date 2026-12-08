import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { AntigravityAcpClient } from '../src/antigravity/acp-client.mjs';
import { createAntigravityBridge } from '../src/antigravity/bridge-runner.mjs';
import { getAntigravityConversationStamp } from '../src/antigravity/native-sessions.mjs';
import { createSharedClaudeSessionStore } from '../src/claude/shared-sessions.mjs';

function makeAcpFixture({ sessionId = '11111111-1111-4111-8111-111111111111', onPrompt } = {}, extra = {}) {
  const child = new EventEmitter();
  child.pid = 42000 + Math.floor(Math.random() * 1000);
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0, null)));
  child.kill = () => { child.emit('close', 0, null); return true; };
  const requests = [];
  let buffer = '';
  const send = (value) => child.stdout.write(`${JSON.stringify(value)}\n`);
  child.stdin.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    while (buffer.includes('\n')) {
      const nl = buffer.indexOf('\n');
      const req = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      requests.push(req);
      queueMicrotask(() => {
        if (req.id == null) return;
        if (req.method === 'initialize') {
          send({ jsonrpc: '2.0', id: req.id, result: { agentInfo: { version: '1.5.14' }, agentCapabilities: { sessionCapabilities: { resume: {}, load: {} } } } });
        } else if (['session/new', 'session/resume', 'session/load'].includes(req.method)) {
          send({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              sessionId: req.params?.sessionId || sessionId,
              models: {
                currentModelId: 'gemini-4-neon-high',
                availableModels: [{ modelId: 'gemini-4-neon-high' }],
              },
              configOptions: [
                { id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
                { id: 'thought_level', currentValue: 'high', options: [{ value: 'high' }] },
              ],
            },
          });
        } else if (req.method === 'session/prompt') {
          const text = req.params?.prompt?.[0]?.text || '';
          onPrompt?.(req.params.sessionId, text);
          send({ method: 'session/update', params: { sessionId: req.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ECHO:${text}` } } } });
          send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } });
        } else {
          send({ jsonrpc: '2.0', id: req.id, result: {} });
        }
      });
    }
  });
  const client = new AntigravityAcpClient({
    command: 'fixture-agy',
    cwd: '.',
    spawnProcess: () => child,
    requestTimeoutMs: 2000,
    idleTimeoutMs: 5000,
    ...extra,
  });
  return { client, child, requests, send };
}

test('getAntigravityConversationStamp ignores SQLite WAL checkpoints on .db while tracking transcript.jsonl, legacy .pb, and summary fallback', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-agy-stamp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appDataDir = 'antigravity-cli';
  const baseDir = path.join(root, appDataDir);
  const convDir = path.join(baseDir, 'conversations');
  const id = '22222222-2222-4222-8222-222222222222';
  const logsDir = path.join(baseDir, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });

  const dbFile = path.join(convDir, `${id}.db`);
  const walFile = path.join(convDir, `${id}.db-wal`);
  const transcriptFile = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(dbFile, 'sqlite-page-1');
  fs.writeFileSync(walFile, 'wal-frame-1');
  fs.writeFileSync(transcriptFile, '{"step_index":1,"type":"USER_INPUT"}\n');

  const stampBeforeCheckpoint = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: id });
  assert.ok(stampBeforeCheckpoint.startsWith('transcript:'));

  // Simulate idle +30s SQLite WAL checkpoint flushing .db-wal -> .db
  fs.writeFileSync(dbFile, 'sqlite-page-1-checkpointed-30s-later');
  fs.writeFileSync(walFile, '');
  const futureSec = Math.floor(Date.now() / 1000) + 35;
  fs.utimesSync(dbFile, futureSec, futureSec);

  const stampAfterCheckpoint = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: id });
  assert.equal(stampAfterCheckpoint, stampBeforeCheckpoint, 'idle .db WAL checkpoint must NOT change native stamp');

  // External IDE/CLI turn appends to transcript.jsonl -> stamp MUST change immediately
  fs.appendFileSync(transcriptFile, '{"step_index":2,"type":"PLANNER_RESPONSE"}\n');
  const stampAfterExternalTurn = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: id });
  assert.notEqual(stampAfterExternalTurn, stampBeforeCheckpoint);

  // Legacy .pb conversation without transcript.jsonl
  const pbId = '33333333-3333-4333-8333-333333333333';
  const pbFile = path.join(convDir, `${pbId}.pb`);
  fs.writeFileSync(pbFile, 'proto-v1');
  const pbStamp1 = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: pbId });
  assert.ok(pbStamp1.startsWith('pb:'));
  fs.writeFileSync(pbFile, 'proto-v2-external-turn');
  const pbStamp2 = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: pbId });
  assert.notEqual(pbStamp2, pbStamp1);

  // Fallback to conversation_summaries.db when neither transcript.jsonl nor .pb exists
  const sumId = '44444444-4444-4444-8444-444444444444';
  const sumDbFile = path.join(convDir, `${sumId}.db`);
  fs.writeFileSync(sumDbFile, 'only-db-v1');
  const summaryDb = new DatabaseSync(path.join(baseDir, 'conversation_summaries.db'));
  summaryDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY,
      title text NOT NULL DEFAULT "",
      preview text NOT NULL DEFAULT "",
      step_count integer NOT NULL DEFAULT 0,
      last_modified_time datetime NOT NULL,
      workspace_uris text NOT NULL,
      status text NOT NULL DEFAULT "",
      not_fully_idle numeric NOT NULL DEFAULT false,
      killed numeric NOT NULL DEFAULT false,
      parent_conversation_id text NOT NULL DEFAULT "",
      app_data_dir text NOT NULL DEFAULT "antigravity-cli"
    );
  `);
  summaryDb.prepare("INSERT INTO conversation_summaries VALUES (?, '', '', 4, ?, '', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '', ?)").run(
    sumId,
    '2026-12-08 01:30:00.000+00:00',
    appDataDir,
  );
  const sumStamp1 = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: sumId });
  assert.ok(sumStamp1.startsWith('summary:4:'));

  // Mutating .db mtime must NOT alter summary stamp
  fs.writeFileSync(sumDbFile, 'only-db-checkpointed');
  fs.utimesSync(sumDbFile, futureSec, futureSec);
  const sumStampAfterDbFlush = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: sumId });
  assert.equal(sumStampAfterDbFlush, sumStamp1);

  // External step updates conversation_summaries.db -> stamp changes
  summaryDb.prepare('UPDATE conversation_summaries SET step_count = 6, last_modified_time = ? WHERE conversation_id = ?').run(
    '2026-12-08 01:32:00.000+00:00',
    sumId,
  );
  summaryDb.close();
  const sumStamp2 = getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: sumId });
  assert.notEqual(sumStamp2, sumStamp1);

  // Path traversal guard
  assert.equal(getAntigravityConversationStamp({ geminiDir: root, appDataDir, conversationId: '../escape' }), '');
});

test('Antigravity warm session survives idle +30s SQLite WAL checkpoint on .db and still invalidates on real external transcript mutation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-agy-warm-wal-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const antigravityHome = path.join(root, 'antigravity-home');
  const workspace = path.join(root, 'ws');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(antigravityHome, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const nativeId = '55555555-5555-4555-8555-555555555555';
  const baseDir = path.join(antigravityHome, 'antigravity-cli');
  const convDir = path.join(baseDir, 'conversations');
  const logsDir = path.join(baseDir, 'brain', nativeId, '.system_generated', 'logs');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const dbFile = path.join(convDir, `${nativeId}.db`);
  const walFile = path.join(convDir, `${nativeId}.db-wal`);
  const transcriptFile = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(dbFile, 'initial-db');

  const config = {
    engine: 'antigravity',
    larkProfile: 'antigravity-1',
    antigravityDataRoot: root,
    antigravityHome,
    antigravitySharedSessionsRoot: path.join(root, 'shared'),
    antigravityCli: { command: 'fixture-agy' },
    workspace,
    stateDir,
    logDir: path.join(root, 'logs'),
    ownerOpenId: 'ou_owner1',
    disableMcp: true,
    antigravityIdleTtlMs: 30_000,
  };
  const ownerCtx = { chatId: 'chat-1', chatType: 'p2p', senderId: 'ou_owner1' };
  const rawStore = createSharedClaudeSessionStore({
    config,
    sources: [{ bot: config.larkProfile, home: antigravityHome, workspace, stateFile: path.join(stateDir, 'sessions.json') }],
    sessionsPath: path.join(stateDir, 'sessions.json'),
    createSessionData: (title) => ({ id: crypto.randomUUID(), title, engine: 'antigravity', createdAt: Date.now(), updatedAt: Date.now(), messages: [], antigravitySessionId: '' }),
  });
  const store = {
    ...rawStore,
    getChatState: (chatId, ctx = ownerCtx) => rawStore.getChatState(chatId, ctx),
    getSession: (chatId, ctx = ownerCtx) => rawStore.getSession(chatId, ctx),
    resetSession: (chatId, title, ctx = ownerCtx) => rawStore.resetSession(chatId, title, ctx),
  };

  const fixtures = [];
  const logs = [];
  let stepSeq = 0;
  const bridge = createAntigravityBridge({
    config,
    ...store,
    sharedSessions: store.shared,
    activeJobs: new Map(),
    activeChildren: new Map(),
    userText: (v) => String(v || ''),
    sendMarkdown: async () => {},
    log: (level, message, meta) => logs.push({ level, message, meta }),
    appendText: () => {}, reduceEvent: () => {}, markPhase: () => {}, ensureDone: () => {}, markInterrupted: () => {}, markError: () => {},
    createClient: (opts) => {
      const f = makeAcpFixture({
        sessionId: nativeId,
        onPrompt: (_sid, text) => {
          stepSeq += 1;
          fs.appendFileSync(transcriptFile, `${JSON.stringify({ step_index: stepSeq, type: 'PLANNER_RESPONSE', content: text })}\n`);
          fs.writeFileSync(walFile, `wal-turn-${stepSeq}`);
        },
      }, opts);
      fixtures.push(f);
      return f.client;
    },
  });
  t.after(() => bridge.close());

  const session = store.getSession('chat-1');
  const appendHistory = (role, content) => {
    session.messages.push({ role, content, at: Date.now() });
    session.updatedAt = Date.now() + 1;
    store.saveSessions();
  };

  // Turn 1: creates warm ACP worker and writes transcript + WAL
  const pre1 = session.updatedAt ?? null;
  appendHistory('user', 'first');
  const r1 = await bridge.run({ chat_id: 'chat-1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'm1', content: 'first' }, session, null, null, undefined, { sessionUpdatedAtBeforeTurn: pre1 });
  appendHistory('assistant', r1.text);
  bridge.syncWarmSessionStamp('chat-1', session);
  assert.equal(r1.text, 'ECHO:first');
  assert.equal(fixtures.length, 1);
  assert.equal(bridge.hasWarm('chat-1'), true);

  // Simulate agy.exe's +30s idle SQLite WAL checkpoint flushing .db-wal -> .db
  fs.writeFileSync(dbFile, 'checkpointed-db-after-30s-idle');
  fs.writeFileSync(walFile, '');
  const laterSec = Math.floor(Date.now() / 1000) + 40;
  fs.utimesSync(dbFile, laterSec, laterSec);

  // Turn 2: MUST reuse the exact same warm worker without false nativeStamp retirement
  const pre2 = session.updatedAt ?? null;
  appendHistory('user', 'second-after-wal-checkpoint');
  const r2 = await bridge.run({ chat_id: 'chat-1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'm2', content: 'second-after-wal-checkpoint' }, session, null, null, undefined, { sessionUpdatedAtBeforeTurn: pre2 });
  appendHistory('assistant', r2.text);
  bridge.syncWarmSessionStamp('chat-1', session);
  assert.equal(r2.text, 'ECHO:second-after-wal-checkpoint');
  assert.equal(fixtures.length, 1, 'warm worker must be reused after idle .db WAL checkpoint');
  assert.equal(fixtures[0].client.closed, false);
  assert.equal(logs.filter((entry) => entry.message === 'retiring stale Antigravity warm session').length, 0);

  // Simulate external Antigravity IDE/CLI appending a real turn to transcript.jsonl
  stepSeq += 1;
  fs.appendFileSync(transcriptFile, `${JSON.stringify({ step_index: stepSeq, type: 'USER_INPUT', content: 'from desktop ide' })}\n`);

  // Turn 3: MUST detect nativeStamp mismatch, retire worker #1, and spawn fresh worker #2
  const pre3 = session.updatedAt ?? null;
  appendHistory('user', 'third-after-external-ide');
  const r3 = await bridge.run({ chat_id: 'chat-1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'm3', content: 'third-after-external-ide' }, session, null, null, undefined, { sessionUpdatedAtBeforeTurn: pre3 });
  assert.equal(r3.text, 'ECHO:third-after-external-ide');
  assert.equal(fixtures.length, 2, 'external transcript mutation must retire stale warm worker');
  assert.equal(fixtures[0].client.closed, true);
  assert.equal(fixtures[1].client.closed, false);
  const retireLogs = logs.filter((entry) => entry.message === 'retiring stale Antigravity warm session');
  assert.equal(retireLogs.length, 1);
  assert.deepEqual(retireLogs[0].meta?.mismatches, ['nativeStamp']);
});
