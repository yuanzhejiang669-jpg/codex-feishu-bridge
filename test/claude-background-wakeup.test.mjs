import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';

import { ClaudeCliClient } from '../src/claude/cli-client.mjs';
import { createClaudeBridge } from '../src/claude/bridge-runner.mjs';
import { createSharedClaudeSessionStore } from '../src/claude/shared-sessions.mjs';

function makeClaudeChild(onMessage) {
  const child = new EventEmitter();
  child.pid = 61000 + Math.floor(Math.random() * 1000);
  child.exitCode = null;
  child.killed = false;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.send = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
  child.finish = (code = 0) => {
    if (child.exitCode !== null) return;
    child.exitCode = code;
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit('close', code, null));
  };
  child.stdin = new Writable({
    write(chunk, _enc, done) {
      for (const line of chunk.toString('utf8').split('\n').map((s) => s.trim()).filter(Boolean)) {
        const msg = JSON.parse(line);
        setImmediate(() => onMessage(msg, child));
      }
      done();
    },
    final(done) {
      child.finish(0);
      done();
    },
  });
  child.kill = () => {
    child.killed = true;
    child.finish(1);
    return true;
  };
  return child;
}

async function waitUntil(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

test('v0.10.39: Claude backgroundSessions keeps live process alive past warm TTL, pushes wakeups with monotonic idempotency keys, and demotes to warm when done', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-bg-'));
  const envKey = `CFB_CLD_BG_${crypto.randomBytes(6).toString('hex')}`;
  process.env[envKey] = 'fixture-secret';
  t.after(() => { delete process.env[envKey]; fs.rmSync(root, { recursive: true, force: true }); });

  const catalog = path.join(root, 'claude-providers.json');
  const botConfig = path.join(root, 'bot-1.json');
  const home = path.join(root, 'claude-home');
  const workspace = path.join(root, 'ws');
  const stateDir = path.join(root, 'state');
  for (const dir of [home, workspace, stateDir]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(catalog, JSON.stringify({ providers: [{ id: 'p1', name: 'P1', envKey, baseUrl: 'https://example.invalid', model: 'claude-opus-5-5', effort: 'high', models: ['claude-opus-5-5'] }] }));
  fs.writeFileSync(botConfig, JSON.stringify({ engine: 'claude', provider: { id: 'p1', model: 'claude-opus-5-5', reasoning: 'high' }, claude: { permissionMode: 'bypassPermissions' } }));

  const ownerCtx = { chatId: 'oc_bg1', chatType: 'p2p', senderId: 'ou_owner1' };
  const config = {
    larkProfile: 'claude-1',
    claudeHome: home,
    workspace,
    stateDir,
    claudeSharedSessionsRoot: path.join(root, 'shared'),
    claudeBotConfig: botConfig,
    claudeProviderCatalog: catalog,
    claudeProviderId: 'p1',
    claudeCli: { command: 'claude' },
    ownerOpenId: 'ou_owner1',
    disableMcp: true,
    claudeIdleTtlMs: 80, // Very short warm TTL to prove backgroundSessions survives past it!
    claudeBackgroundFlushQuietMs: 100,
    claudeBackgroundResultFlushMs: 50,
    claudeBackgroundEmptySettleMs: 200,
    claudeBackgroundMaxMs: 60_000,
  };
  const sources = [{ bot: 'claude-1', home, workspace, stateFile: path.join(stateDir, 'sessions.json') }];
  const rawStore = createSharedClaudeSessionStore({
    config,
    sources,
    sessionsPath: sources[0].stateFile,
    createSessionData: (title) => ({ id: 'sess-bg', title, engine: 'claude', createdAt: Date.now(), updatedAt: Date.now(), messages: [], claudeSessionId: '' }),
    normalizeSessionData: (s) => ({ ...s }),
  });
  const store = {
    ...rawStore,
    getChatState: (chatId, ctx = { ...ownerCtx, chatId }) => rawStore.getChatState(chatId, ctx),
    getSession: (chatId, ctx = { ...ownerCtx, chatId }) => rawStore.getSession(chatId, ctx),
    resetSession: (chatId, title, ctx = { ...ownerCtx, chatId }) => rawStore.resetSession(chatId, title, ctx),
  };

  const nativeSessionId = crypto.randomUUID();
  const sent = [];
  const children = [];
  const bridge = createClaudeBridge({
    config,
    ...store,
    getChats: () => store.sessions.chats,
    sharedSessions: store.shared,
    userText: (v) => String(v || ''),
    activeJobs: new Map(),
    activeChildren: new Map(),
    appendText: () => {}, reduceEvent: () => {}, markPhase: () => {}, ensureDone: () => {}, markInterrupted: () => {}, markError: () => {},
    sendMarkdown: async (chatId, text, tag, replyTo) => {
      sent.push({ chatId, text, tag, replyTo });
    },
    createClient: (opts) => new ClaudeCliClient({
      ...opts,
      spawnProcess: () => {
        const child = makeClaudeChild((msg, c) => {
          if (msg.type !== 'user') return;
          const text = msg.message?.content?.[0]?.text || '';
          c.send({ type: 'system', subtype: 'init', session_id: nativeSessionId, model: 'claude-opus-5-5', permissionMode: 'bypassPermissions' });
          if (text.includes('start')) {
            c.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg-exp4', task_type: 'local_bash', description: 'semisup.py' }] });
            c.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Waiting for Exp 4.' } } });
            c.send({ type: 'result', is_error: false, result: 'Waiting for Exp 4.', user_message_uuids: [msg.uuid], usage: { input_tokens: 100, output_tokens: 10 } });
          } else {
            c.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: `Followup:${text}` } } });
            c.send({ type: 'result', is_error: false, result: `Followup:${text}`, user_message_uuids: [msg.uuid], usage: { input_tokens: 120, output_tokens: 15 } });
          }
        });
        children.push(child);
        return child;
      },
    }),
  });
  t.after(() => bridge.close());

  const session = store.getSession('oc_bg1');
  const r1 = await bridge.run({ chat_id: 'oc_bg1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'om_1', content: 'start exp4' }, session, null);
  assert.equal(r1.text, 'Waiting for Exp 4.');
  assert.equal(bridge.hasBackground('oc_bg1'), true);
  assert.equal(bridge.backgroundTaskCount('oc_bg1'), 1);
  assert.equal(bridge.hasWarm('oc_bg1'), false);

  // Wait past claudeIdleTtlMs (80ms) -> background session MUST stay alive!
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(bridge.hasBackground('oc_bg1'), true);
  assert.equal(children[0].exitCode, null);

  // /status reports active background keepalive
  await bridge.handleCommand({ chat_id: 'oc_bg1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'om_status' }, { name: '/status', rest: '' });
  assert.match(sent.at(-1).text, /后台保活中.*1 个后台任务运行中/);

  // User follow-up while background task is still running promotes the exact same process (NO cold spawn, NO orphan kill!)
  const r2 = await bridge.run({ chat_id: 'oc_bg1', chat_type: 'p2p', sender_id: 'ou_owner1', message_id: 'om_2', content: '好了没' }, session, null);
  assert.equal(r2.text, 'Followup:好了没');
  assert.equal(children.length, 1);
  assert.equal(bridge.hasBackground('oc_bg1'), true);

  // Background task emits 2 wakeups with distinct monotonic tags, then completes all background tasks
  children[0].send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '第一批完成 10/21' } } });
  assert.equal(await waitUntil(() => sent.some((m) => m.tag === 'claude-background-wakeup-1')), true);

  children[0].send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  children[0].send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '全部 21/21 已完成，报告已生成！' } } });
  children[0].send({ type: 'result', is_error: false, result: '全部 21/21 已完成，报告已生成！', usage: { input_tokens: 300, output_tokens: 40 } });

  assert.equal(await waitUntil(() => sent.some((m) => m.tag === 'claude-background-wakeup-2')), true);
  assert.match(sent.find((m) => m.tag === 'claude-background-wakeup-2').text, /全部 21\/21 已完成/);

  // After all background tasks end and wakeup finishes, session demotes cleanly from backgroundSessions
  assert.equal(await waitUntil(() => !bridge.hasBackground('oc_bg1')), true);
  // Shared session lease must be released once demoted!
  const leaseCheck = store.shared.acquire(store.getSession('oc_bg1'));
  leaseCheck();
});

test('v0.10.39: stopBackground stops active Claude background session cleanly and releases lease', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-bg-stop-'));
  const envKey = `CFB_CLD_BGS_${crypto.randomBytes(6).toString('hex')}`;
  process.env[envKey] = 'fixture-secret';
  t.after(() => { delete process.env[envKey]; fs.rmSync(root, { recursive: true, force: true }); });

  const catalog = path.join(root, 'claude-providers.json');
  const botConfig = path.join(root, 'bot-1.json');
  fs.writeFileSync(catalog, JSON.stringify({ providers: [{ id: 'p1', name: 'P1', envKey, baseUrl: 'https://example.invalid', model: 'claude-opus-5-5', effort: 'high', models: ['claude-opus-5-5'] }] }));
  fs.writeFileSync(botConfig, JSON.stringify({ engine: 'claude', provider: { id: 'p1', model: 'claude-opus-5-5', reasoning: 'high' }, claude: { permissionMode: 'bypassPermissions' } }));

  const session = { id: 's-stop', title: 'S', engine: 'claude', messages: [], claudeSessionId: '' };
  const chat = { currentSessionId: 's-stop', sessions: [session] };
  const nativeSessionId = crypto.randomUUID();
  const bridge = createClaudeBridge({
    config: { larkProfile: 'claude-1', claudeHome: root, workspace: root, stateDir: root, claudeBotConfig: botConfig, claudeProviderCatalog: catalog, claudeProviderId: 'p1', claudeCli: { command: 'claude' }, disableMcp: true, claudeIdleTtlMs: 30_000 },
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ oc_s: chat }),
    resetSession: () => session,
    saveSessions: () => {},
    userText: (v) => String(v || ''),
    activeJobs: new Map(),
    activeChildren: new Map(),
    appendText: () => {}, reduceEvent: () => {}, markPhase: () => {}, ensureDone: () => {}, markInterrupted: () => {}, markError: () => {},
    sendMarkdown: async () => {},
    createClient: (opts) => new ClaudeCliClient({
      ...opts,
      spawnProcess: () => makeClaudeChild((msg, c) => {
        if (msg.type === 'user') {
          c.send({ type: 'system', subtype: 'init', session_id: nativeSessionId, model: 'claude-opus-5-5' });
          c.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg-1', task_type: 'local_bash', description: 'wait' }] });
          c.send({ type: 'result', is_error: false, result: 'waiting', user_message_uuids: [msg.uuid] });
        }
      }),
    }),
  });
  t.after(() => bridge.close());

  await bridge.run({ chat_id: 'oc_s', sender_id: 'u1', message_id: 'm1', content: 'go' }, session, null);
  assert.equal(bridge.hasBackground('oc_s'), true);
  const stopped = await bridge.stopBackground('oc_s');
  assert.equal(stopped, 1);
  assert.equal(bridge.hasBackground('oc_s'), false);
});
