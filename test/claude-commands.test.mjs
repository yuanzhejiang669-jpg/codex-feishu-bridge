import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeBridge } from '../src/claude/bridge-runner.mjs';
import { claudeHelpMarkdown } from '../src/claude/commands.mjs';
import { parseCommand } from '../src/commands/parser.mjs';

function fixture(t, extras = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-parity-'));
  const envKey = `CFB_PARITY_${process.pid}_${Math.random().toString(16).slice(2)}`;
  process.env[envKey] = 'fixture-key';
  t.after(() => { delete process.env[envKey]; fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }); });
  const config = { stateDir: root, claudeHome: root, workspace: root, larkProfile: 'claude-fixture',
    claudeCli: { command: 'claude' }, claudeBotConfig: path.join(root, 'bot.json'),
    claudeProviderCatalog: path.join(root, 'providers.json'), claudeProviderId: 'one' };
  const provider = { id: 'one', name: 'One', model: 'claude-opus-5-5', effort: 'high',
    envKey, baseUrl: 'https://example.invalid', models: ['claude-opus-5-5', 'claude-other'] };
  fs.writeFileSync(config.claudeProviderCatalog, JSON.stringify({ providers: [provider, { ...provider, id: 'two' }] }));
  fs.writeFileSync(config.claudeBotConfig, JSON.stringify({ engine: 'claude', provider: { id: 'one', model: provider.model, reasoning: 'high' }, unrelated: 'keep' }));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoCompactWindow: 400000,
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000', ENABLE_TOOL_SEARCH: 'false' }, unrelated: 'keep' }));
  const sessions = [{ id: 'first', engine: 'claude', title: 'First', messages: [] }, { id: 'second', engine: 'claude', title: 'Second', messages: [] }];
  const chat = { currentSessionId: 'first', sessions };
  const replies = []; const activeJobs = new Map(); let saves = 0;
  const bridge = createClaudeBridge({ config, getSession: () => chat.sessions.find((s) => s.id === chat.currentSessionId),
    getChatState: () => chat, getChats: () => ({ chat }), resetSession: () => sessions[0],
    saveSessions: () => { saves++; }, activeJobs, activeChildren: new Map(), userText: (c) => c,
    queueSummary: () => '2 条等待', sendMarkdown: async (_id, text) => replies.push(text),
    // Keep the model-list fixture independent of the installed CLI and its background file writes.
    probeCapabilitiesImpl: async () => ({ models: provider.models, modelCapabilities: {} }),
    refreshModels: async () => provider.models, ...extras });
  t.after(() => bridge.close());
  const event = { chat_id: 'chat', sender_id: 'user', content: 'original', message_id: 'message' };
  return { root, config, provider, sessions, chat, replies, activeJobs, bridge,
    send: (name, rest = '') => bridge.handleCommand(event, { name, rest }), get saves() { return saves; } };
}

test('model and effort operations persist across reads, support clear/save, and keep per-Bot defaults', async (t) => {
  const f = fixture(t);
  await f.send('/model', 'claude-other medium');
  assert.equal(f.bridge.settings(f.sessions[0]).model, 'claude-other');
  assert.equal(f.bridge.settings(f.sessions[0]).reasoning, 'medium');
  assert.equal(f.bridge.settings(f.sessions[1]).model, 'claude-opus-5-5');
  await f.send('/model', 'clear');
  assert.equal(f.bridge.settings(f.sessions[0]).model, 'claude-opus-5-5');
  await f.send('/model', 'save effort xhigh');
  assert.equal(f.bridge.settings(f.sessions[1]).reasoning, 'xhigh');
  const native = JSON.parse(fs.readFileSync(path.join(f.root, 'settings.json')));
  assert.equal(native.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '400000');
  assert.equal(native.env.ENABLE_TOOL_SEARCH, 'false');
  assert.equal(native.unrelated, 'keep');
  assert.equal(JSON.parse(fs.readFileSync(f.config.claudeBotConfig)).unrelated, 'keep');
  await f.send('/effort', 'HIGH');
  assert.equal(f.bridge.settings(f.sessions[0]).reasoning, 'high');
  await assert.rejects(f.send('/effort', 'none'), /Claude 可用强度/);
  await f.send('/model', 'reasoning low');
  assert.equal(f.bridge.settings(f.sessions[0]).reasoning, 'low');
  await f.send('/model', 'claude-other');
  await f.send('/model', 'save effort medium');
  assert.equal(JSON.parse(fs.readFileSync(f.config.claudeBotConfig)).provider.model, 'claude-opus-5-5');
  assert.equal(f.bridge.settings(f.sessions[0]).model, 'claude-other');
  await assert.rejects(f.send('/model', '--bad-option'), /模型无效/);
  await f.send('/model', 'missing-model');
  assert.equal(f.bridge.settings(f.sessions[0]).model, 'missing-model');
  assert.match(f.replies.at(-1), /未见于当前目录.*待 CLI 确认/);
});

test('provider save and clear retain catalog credentials and do not switch other sessions', async (t) => {
  const f = fixture(t);
  await f.send('/provider', 'two');
  assert.equal(f.bridge.settings(f.sessions[0]).provider, 'two');
  assert.equal(f.bridge.settings(f.sessions[1]).provider, 'one');
  await f.send('/provider', 'clear');
  assert.equal(f.bridge.settings(f.sessions[0]).provider, 'one');
  await f.send('/provider', 'save two');
  assert.equal(f.bridge.settings(f.sessions[1]).provider, 'two');
  const bot = fs.readFileSync(f.config.claudeBotConfig, 'utf8');
  assert.equal(bot.includes('fixture-key'), false);
  const catalog = fs.readFileSync(f.config.claudeProviderCatalog, 'utf8');
  await f.send('/provider', 'shortcuts');
  assert.equal(fs.readFileSync(f.config.claudeProviderCatalog, 'utf8'), catalog);
  f.activeJobs.set('chat', {});
  await assert.rejects(f.send('/provider', 'one'), /任务结束/);
});

test("model save under a temporary channel does not change the Bot, its native home or sibling channel", async t => {
  const f = fixture(t);
  const original = fs.readFileSync(f.config.claudeBotConfig, "utf8");
  const native = path.join(f.root, "settings.json");
  const settings = fs.readFileSync(native, "utf8");
  await f.send("/provider","two");
  await f.send("/model","save claude-other medium");
  assert.equal(f.bridge.settings(f.sessions[0]).model,"claude-other");
  assert.equal(f.bridge.settings(f.sessions[0]).reasoning,"medium");
  await f.send("/model","save effort low");
  assert.equal(f.bridge.settings(f.sessions[0]).reasoning,"low");
  assert.equal(f.bridge.settings(f.sessions[1]).provider,"one");
  assert.equal(f.bridge.settings(f.sessions[1]).reasoning,"high");
  assert.equal(fs.readFileSync(f.config.claudeBotConfig,"utf8"),original);
  assert.equal(fs.readFileSync(native,"utf8"),settings);
  await f.send("/provider","clear");
  assert.equal(f.bridge.settings(f.sessions[0]).model,"claude-opus-5-5");
});

test("a malformed CLI settings file is never replaced on /model save or disclosed in the error", async t => {
  const f=fixture(t);
  const file=path.join(f.root, "settings.json");
  const old=fs.readFileSync(f.config.claudeBotConfig,"utf8");
  for(const bad of ['{"broken":"PRIVATE_MARKER"', '[]', 'null', '{"modelSettings": []}']) {
    fs.writeFileSync(file,bad);
    await assert.rejects(f.send("/model","save effort high"), error =>
      error.code === "NATIVE_CONFIG_INVALID" && !error.message.includes("PRIVATE_MARKER"));
    assert.equal(fs.readFileSync(file,"utf8"),bad);
    assert.equal(fs.readFileSync(f.config.claudeBotConfig,"utf8"),old);
  }
});

test('rename accepts a list index and context reports the configured window without inventing model capacity', async (t) => {
  const f = fixture(t);
  await f.send('/rename', '2 New second title');
  assert.equal(f.sessions[1].title, 'New second title');
  assert.equal(f.sessions[0].title, 'First');
  await f.send('/context');
  assert.match(f.replies.at(-1), /当前会话：.*会话创建：.*线程文件大小：.*当前窗口：.*上次压缩：.*MCP：/s);
  assert.match(f.replies.at(-1), /400,000 tokens/);
  assert.match(f.replies.at(-1), /2 条等待/);
  assert.match(f.replies.at(-1), /固定触发点/);
  assert.equal(f.sessions[0].lastContextUsage, undefined);
  await f.send('/reset');
  assert.equal(f.sessions[0].lastCompactedAt, null);
});

test('model list refresh is shared in the catalog and degrades to a labeled cached list', async (t) => {
  const f = fixture(t, { refreshModels: async () => ['claude-opus-5-5', 'new-model'] });
  await f.send('/model', 'list');
  assert.match(f.replies.at(-1), /new-model/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.config.claudeProviderCatalog)).providers[0].models,
    ['claude-opus-5-5', 'new-model']);
  const bad = fixture(t, { refreshModels: async () => { throw new Error('HTTP 502'); } });
  await bad.send('/model', 'list');
  assert.match(bad.replies.at(-1), /HTTP 502.*已保存/);
});

test('model test uses an isolated nonpersistent CLI and leaves the original binding and settings untouched', async (t) => {
  let launched;
  const f = fixture(t, { createClient: (options) => {
    launched = options;
    return { run: async () => ({ result: 'OK' }) };
  } });
  const original = JSON.stringify(f.sessions);
  await f.send('/model', 'test claude-opus-5-5');
  assert.equal(JSON.stringify(f.sessions), original);
  assert.equal(launched.persistSession, false);
  assert.equal(launched.disableMcp, true);
  assert.equal(launched.tools, '');
  assert.equal(launched.resume, undefined);
  assert.match(f.replies.at(-1), /测试成功/);
});

test('manual compact calls the native command and reports success only on a real compact boundary', async (t) => {
  let launched; let content;
  const f = fixture(t, { createClient: (options) => {
    launched = options;
    return { run: async (input) => {
      content = input;
      options.onEvent({ type: 'compacted', at: 1234567890000 });
      return { result: 'Compacted' };
    } };
  } });
  f.sessions[0].claudeSessionId = '7507f65c-a17f-4c14-b2d8-5badb5a0aa80';
  await f.send('/compact', 'keep equations');
  assert.equal(launched.dispatchCommand, true);
  assert.equal(content[0].text, '/compact keep equations');
  assert.match(f.replies.at(-1), /上下文已压缩/);
  f.activeJobs.set('chat', {});
  await assert.rejects(f.send('/compact'), /还在运行/);
  const noOp = fixture(t, { createClient: () => ({ run: async () => ({ result: 'Not enough messages to compact.' }) }) });
  noOp.sessions[0].claudeSessionId = f.sessions[0].claudeSessionId;
  await noOp.send('/compact');
  assert.match(noOp.replies.at(-1), /本次未发生压缩/);
});

test('steer targets the active native client, preserves text and rejects failed attachments', async (t) => {
  const f = fixture(t); let steered;
  f.activeJobs.set('chat', { mode: 'claude', sessionId: 'second', client: { steer: (value) => { steered = value; } } });
  await f.send('/steer', '只保留第一部分');
  assert.equal(steered[0].text, '只保留第一部分');
  assert.equal(f.sessions[1].messages[0].content, '只保留第一部分');
  assert.equal(f.sessions[0].messages.length, 0);
  f.activeJobs.clear();
  await f.send('/steer', 'next');
  assert.match(f.replies.at(-1), /没有可追加/);
});

test('help lists shared operations and Codex-only commands never fall through to a Codex client', async (t) => {
  const f = fixture(t);
  for (const name of ['/provider save', '/model save', '/rename <序号>', '/compact', '/steer', '/clearqueueall']) {
    assert.ok(claudeHelpMarkdown().includes(name), name);
  }
  assert.equal(parseCommand('/goal until done', { engine: 'claude' }), null);
  assert.equal(parseCommand('/goal clear', { engine: 'claude' }), null);
  assert.match(claudeHelpMarkdown(), /\/goal clear/);
  for (const text of ['/fast', '/fast off', '/fast on', '/fast  status']) {
    assert.equal(parseCommand(text, { engine: 'claude' }), null);
  }
  assert.equal(parseCommand('@bot /fast on', { engine: 'claude', group: true }).name, '/fast');
  assert.equal(await f.send('/fast'), true);
  assert.match(f.replies.at(-1), /主人私聊/);
  for (const name of ['/stop', '/stopall', '/queue', '/clearqueue', '/clearqueueall']) {
    assert.equal(await f.send(name), false, `${name} must use the shared queue controller`);
  }
});

test('ENG-CLD-002: another busy chat does not block /model test or /compact in an idle chat', async (t) => {
  const f = fixture(t, {
    createClient: (options) => ({
      run: async () => {
        options.onEvent?.({ type: 'compacted', at: 1234567890000 });
        return { result: 'OK' };
      },
    }),
  });
  f.sessions[0].claudeSessionId = '7507f65c-a17f-4c14-b2d8-5badb5a0aa80';
  // Chat B is busy; our chat ('chat') is idle
  f.activeJobs.set('other-busy-chat', { mode: 'claude', sessionId: 'other-s' });
  await f.send('/model', 'test claude-opus-5-5');
  assert.match(f.replies.at(-1), /测试成功/);
  await f.send('/compact');
  assert.match(f.replies.at(-1), /上下文已压缩/);
});

test('H66-09 / S20 a late Claude response cannot replace a rebound channel or delay the new account', async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const probes = [];
  const f = fixture(t, {
    refreshModels: async p => {
      if (p.baseUrl.includes('new-source')) return ['current-catalog'];
      entered.resolve();
      await gate.promise;
      return ['stale-catalog'];
    },
    probeCapabilitiesImpl: async ({ provider }) => {
      probes.push(provider.baseUrl);
      return { models: [], modelCapabilities: {} };
    },
  });
  const catalog = f.config.claudeProviderCatalog;
  const pending = f.send('/model', 'list');
  await entered.promise;
  const snapshot = JSON.parse(fs.readFileSync(catalog));
  snapshot.providers[0].baseUrl = 'https://new-source.invalid';
  snapshot.providers[0].models = ['new-local'];
  fs.writeFileSync(catalog, JSON.stringify(snapshot));
  try {
    await f.send('/model', 'list');
    assert.match(f.replies.at(-1), /current-catalog/);
  } finally { gate.resolve(); }
  await pending;
  const after = JSON.parse(fs.readFileSync(catalog));
  assert.deepEqual(after.providers[0].models, ['current-catalog']);
  assert.doesNotMatch(f.replies.at(-1), /stale-catalog/);
  assert.match(f.replies.at(-1), /变化|过期/);
  await f.send('/model', 'list');
  assert.match(f.replies.at(-1), /current-catalog/);
  assert.deepEqual(probes, ['https://example.invalid', 'https://new-source.invalid']);
});

test('S20 Claude checks the target again after native discovery and before saving a channel change', async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const f = fixture(t, {
    refreshModels: async p => { entered.resolve(); await gate.promise; return [p.model]; },
  });
  const active = f.send('/provider', 'two');
  await entered.promise;
  const file = f.config.claudeProviderCatalog;
  const snapshot = JSON.parse(fs.readFileSync(file));
  snapshot.providers[1].baseUrl = 'https://replacement.invalid';
  fs.writeFileSync(file, JSON.stringify(snapshot));
  gate.resolve();
  await assert.rejects(active, /变化|过期/);
  assert.equal(f.bridge.settings(f.sessions[0]).provider, 'one');
});
