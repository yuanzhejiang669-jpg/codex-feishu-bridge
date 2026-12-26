import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createCodexRunner } from '../src/codex/runner.mjs';
import { commitThreadBinding } from '../src/codex/thread-continuity.mjs';
import accounts from '../src/codex/openai-accounts.cjs';
import { createCommandRouter } from '../src/commands/router.mjs';
import { createAttachmentManager } from '../src/feishu/attachments.mjs';
import { attachmentFailureReason, formatAttachmentFailurePromptNote } from '../src/attachments/vision-guard.mjs';
import { classifyCodexFailure } from '../src/logging/errors.mjs';
import { fetchOpenaiModelCatalog } from '../src/providers/openai-model-catalog.mjs';
import { createProviderSwitchController } from '../src/providers/session-switch.mjs';
import { createInteractionFeatures } from '../src/runtime/interaction-features.mjs';
import { receiveNativeInput, nativeInputContext, acknowledgeNativeInput } from '../src/sessions/native-inputs.mjs';
import { nativeSessionInfo, sessionStatusLines, sessionListDate } from '../src/sessions/session-status.mjs';

function temp(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb69-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

async function fixture(t) {
  const home = temp(t);
  const root = path.join(home, 'accounts');
  const token = payload => 'test.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.test';
  const tokens = { id_token: token({ sub: 'test', email: 'a@example.com' }), access_token: token({ exp: 1 }), account_id: 'fixture' };
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens }));
  const { alias } = await accounts.saveAccount(root, home, { owned: true });
  return { root, home, alias };
}

test('H69-01 a warm catalog cannot commit an official account after validation fails', async t => {
  const { root, alias } = await fixture(t);
  const old = process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT;
  process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT = root;
  t.after(() => {
    if (old === undefined) delete process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT;
    else process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT = old;
  });
  const session = { id: 's', providerOverride: 'third', codexThreadId: 'original' };
  const replies = [];
  let calls = 0, commits = 0;
  const router = createCommandRouter({
    CONFIG: { codexHome: path.join(root, 'empty') },
    activeCodexJobs: new Map(), eventDispatcher: { isChatActive: () => false },
    syncChatSessionsWithCodex: async () => {}, getSession: () => session,
    clearProviderBundleOverride: () => {}, findCodexProvider: id => ({ id }),
    effectiveSessionSettings: s => ({ provider: s.providerOverride, accountAlias: s.openaiAccountOverride, model: 'm' }),
    listCurrentProviderModels: async s => {
      if (++calls > 1) throw Object.assign(new Error('账号刷新失败'), { code: 'OPENAI_ACCOUNT_AUTH' });
      return { source: 'openai-account', models: [{ id: 'm' }], settings: { accountAlias: s.openaiAccountOverride } };
    },
    providerSwitcher: { switch: async () => { commits++; throw new Error('cancel first after caching'); } },
    runtimeCommandErrorMarkdown: (title, e) => title + e.message,
    sendMarkdown: async (_, text) => replies.push(text),
  });
  await router.handleProviderCommand('chat', alias, '1');
  await router.handleProviderCommand('chat', 'save ' + alias, '2');
  assert.equal(calls, 2);
  assert.equal(commits, 1);
  assert.match(replies.at(-1), /原绑定保留.*刷新失败/s);
  assert.equal(session.codexThreadId, 'original');
});

test('H69-02 rejected, stale and unauthorized logins are actionable and sanitized', async t => {
  const { root, alias } = await fixture(t);
  for (const refresh of [async () => {}, async () => { throw new Error('private fixture'); }]) {
    await assert.rejects(accounts.accountTokens(root, alias, { refresh }), error => {
      assert.equal(error.code, 'OPENAI_ACCOUNT_AUTH');
      const failure = classifyCodexFailure(error);
      assert.equal(failure.kind, 'auth');
      assert.match(failure.suggestion, /重新登录/);
      assert.doesNotMatch(JSON.stringify(failure), /private fixture|example.com/);
      return true;
    });
  }
  assert.equal(classifyCodexFailure('账号 old 刷新失败，请在客户端重新登录').kind, 'auth');
  await assert.rejects(fetchOpenaiModelCatalog({ tokens: { accessToken: 'test', chatgptAccountId: 'a' },
    clientVersion: '1.2.3', fetchImpl: async () => ({ status: 401, ok: false }) }), { code: 'OPENAI_ACCOUNT_AUTH' });
  for (const models of [[], [{ slug: 'hidden', visibility: 'hide' }]]) {
    await assert.rejects(fetchOpenaiModelCatalog({ tokens: { accessToken: 'test', chatgptAccountId: 'a' },
      clientVersion: '1.2.3', fetchImpl: async () => Response.json({ models }) }), /未返回可用模型/);
  }
});

test('H69-03/05 repeated picture retry reuses one local input, never fetches via its synthetic anchor', async t => {
  const stateDir = temp(t), file = path.join(stateDir, 'pic.jpg');
  fs.writeFileSync(file, 'a');
  const runtime = { CONFIG: { stateDir, features: { cardButtons: true } }, log: () => {} };
  const ctrl = createInteractionFeatures(runtime);
  t.after(() => ctrl.dispose());
  const blocks = [[{ tag: 'img', image_key: 'img_x' }, { tag: 'text', text: '看一下' }]];
  const content = JSON.stringify({ title: '', content: blocks, content_v2: blocks });
  let downloads = 0;
  const mgr = createAttachmentManager({ ...runtime, runLark: async () => { downloads++; } });
  assert.deepEqual(mgr.imageKeysFromContent(content), ['img_x']);
  assert.equal(mgr.userTextFromContent(content, 'post'), '看一下');
  assert.equal(mgr.userTextFromContent(JSON.stringify({ content: [[blocks[0][0]]] })), '');
  const attachments = [{ path: file, sizeBytes: 1, messageId: 'img', receivedAt: Date.now() }];
  ctrl.rememberRunPrompt('orig', 'c', '看一下', attachments);
  const session = {};
  receiveNativeInput(session, 'orig', '看一下', attachments);
  const main = fs.readFileSync(new URL('../codex-feishu-bridge.mjs', import.meta.url), 'utf8');
  const assemble = runInNewContext('(async event => {const attachmentFailures = [], downloadedAttachments = [];\n'
    + main.slice(main.indexOf('  const retry = event.synthetic'), main.indexOf('  async function reportPreflightFailure(')) + '})',
    { chatId: 'c', userContent: '看一下', bridgeRuntime: { interactionFeatures: ctrl } });
  let prior = 'orig';
  for (const id of ['anchor1', 'anchor2']) {
    const event = { synthetic: true, retryRunMessageId: prior, message_id: id, content };
    assert.deepEqual(await mgr.downloadAllAttachments(event), []);
    await assemble(event);
    assert.equal(event.retryOriginalMessageId, 'orig');
    assert.equal(event.attachments.length, 1);
    ctrl.rememberRunPrompt(id, 'c', '看一下', event.attachments, false, event.retryOriginalMessageId);
    receiveNativeInput(session, event.retryOriginalMessageId, '看一下', event.attachments);
    prior = id;
  }
  assert.equal(downloads, 0);
  assert.equal(nativeInputContext(session, 'orig').attachments.length, 0);
  const next = nativeInputContext(session, 'next');
  assert.equal(next.attachments.length, 1);
  assert.equal(next.text.split('看一下').length, 2);
  acknowledgeNativeInput(session, 'next', next.messageIds);
  assert.equal(session.pendingNativeInputs.length, 0);
  assert.equal(ctrl.getRetryInput(prior, 'other'), null);
  ctrl.rememberRunPrompt('expired', 'c', '看一下', [{ ...attachments[0], receivedAt: 1 }]);
  assert.equal(ctrl.getRetryInput('expired', 'c'), null);
  ctrl.rememberRunPrompt('undated', 'c', '看一下', [{ ...attachments[0], receivedAt: undefined }]);
  assert.equal(ctrl.getRetryInput('undated', 'c'), null);
  runtime.isMessageRecalled = id => id === 'orig';
  assert.equal(ctrl.getRetryInput(prior, 'c'), null);
});

test('H69-04 attachment errors have consistent user and model feedback', () => {
  const mgr = createAttachmentManager({ CONFIG: {} });
  for (const [detail, message] of [['234003 File not in msg', '不匹配'], ['403', '无权'], ['EOF', '网络波动'], ['other', '下载失败']]) {
    const failures = [{ reason: 'download_failed', detail, kind: 'image' }];
    assert.ok(attachmentFailureReason(failures[0]).includes(message));
    for (const text of [mgr.formatAttachmentFailureNotice(failures), formatAttachmentFailurePromptNote(failures)]) {
      assert.ok(text.includes(message));
      if (detail !== 'EOF') assert.doesNotMatch(text, /网络波动/);
    }
  }
});

test('H69-06 changing native threads clears measured usage only on commit and rolls back on error', async () => {
  const usage = { usedTokens: 90, contextWindow: 100 };
  const initial = { codexThreadId: 'old', lastContextUsage: usage, lastContextPeakUsage: usage, lastCompactedAt: 42 };
  const session = { ...initial };
  const prepare = async () => ({ provider: 'target', threadId: '', handoffMode: 'clean-handoff', pendingProviderHandoff: { text: 'keep' } });
  let fail = true;
  const controller = createProviderSwitchController({ prepare, save() {
    if (!session.codexThreadId && fail) { fail = false; throw new Error('test rollback'); }
  } });
  await assert.rejects(controller.switch(session, {}), /test rollback/);
  for (const [key, value] of Object.entries(initial)) assert.deepEqual(session[key], value);
  await controller.switch(session, {});
  assert.equal(session.lastContextUsage, null);
  assert.equal(session.lastContextPeakUsage, null);
  assert.equal(session.lastCompactedAt, null);
  assert.equal(session.pendingProviderHandoff.text, 'keep');
  const direct = { ...initial };
  const binding = { threadId: 'new', provider: 'other', lineage: [] };
  assert.throws(() => commitThreadBinding(direct, binding, () => { throw new Error('rollback'); }), /rollback/);
  assert.equal(direct.lastContextUsage, usage);
  commitThreadBinding(direct, { ...binding, threadId: 'old' }, () => {});
  assert.equal(direct.lastContextUsage, usage);
  commitThreadBinding(direct, binding, () => {});
  assert.equal(direct.lastContextUsage, null);
});

test('H69-07 three engines show the same facts and preserve native creation vs registration', t => {
  const root = temp(t);
  const id = '00000000-0000-4000-8000-000000000009', time = Date.now() - 5 * 86_400_000;
  const session = { id: 's', title: 'demo', createdAt: Date.now(), codexThreadId: id, claudeSessionId: id, antigravitySessionId: id,
    lastContextUsage: { usedTokens: 200, contextWindow: 1000 }, lastContextPeakUsage: { usedTokens: 995, contextWindow: 1000 } };
  const write = (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  const transcript = write(path.join(root, 'projects', 'p', id + '.jsonl'), JSON.stringify({ timestamp: new Date(time).toISOString() }) + '\n');
  fs.truncateSync(transcript, 4_800_000);
  write(path.join(root, 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), JSON.stringify({ created_at: new Date(time).toISOString() }));
  const db = write(path.join(root, 'antigravity', 'conversations', id + '.db'), '');
  fs.truncateSync(db, 4_800_000);
  const ag = { antigravity: { geminiDir: root, appDataDir: 'antigravity' } };
  for (const src of [ag, { claudeHome: root }, { threadInfo: { record: { created_at_ms: time }, rolloutPath: transcript } }]) {
    const info = nativeSessionInfo(session, src);
    assert.equal(info.createdAt, time);
    assert.equal(info.bytes, 4_800_000);
    const status = sessionStatusLines(session, src).join('\n');
    assert.match(status, /当前会话：.*demo.*会话创建：.*已满 5 天.*线程文件大小：4.8 MB.*当前窗口：20.0%.*上次压缩：/s);
    assert.doesNotMatch(status, /另开新会话/);
  }
  assert.match(sessionListDate(session), /登记 \d{4}-\d{2}-\d{2}/);
  fs.renameSync(db, db.replace(/\.db$/, '.pb'));
  assert.equal(nativeSessionInfo(session, ag).bytes, 4_800_000);
});

test('H69-07 missing or malformed metadata is explicit and no stale peak triggers action', t => {
  const base = temp(t);
  const session = { id: 's', createdAt: Date.now(), lastContextUsage: null };
  const src = { claudeHome: base };
  assert.match(sessionStatusLines(session, src).join('\n'), /尚未创建.*Bridge 登记.*等待引擎上报/s);
  session.claudeSessionId = '../foreign';
  assert.equal(nativeSessionInfo(session, src).bytes, null);
  session.lastContextUsage = { usedTokens: 999, contextWindow: null };
  assert.match(sessionStatusLines(session, src).join('\n'), /容量未提供/);
  for (const [usedTokens, pattern] of [[75, /下一个独立任务/], [90, /接近上限/]]) {
    session.lastContextUsage = { usedTokens, contextWindow: 100 };
    const before = structuredClone(session);
    assert.match(sessionStatusLines(session, src).join('\n'), pattern);
    assert.deepEqual(session, before);
  }
});

test('H69-05 an auth failure and its retries leave no hidden input for the next message', async () => {
  const runner = createCodexRunner({
    CONFIG: { runMode: 'app-server', codexCli: { command: 'fixture' } },
    userTextFromContent: text => text, saveSessions: () => {}, providerSwitcher: { recover: async () => {} },
    effectiveSessionSettings: () => ({ provider: 'openai' }), findCodexProvider: () => ({ id: 'openai' }),
    codexProviderConfig: { readCodexConfigText: () => '' },
    appServerPool: { acquire: async () => { throw Object.assign(new Error('refresh rejected'), { code: 'OPENAI_ACCOUNT_AUTH' }); } },
  });
  const session = {};
  receiveNativeInput(session, 'independent', 'same', []);
  for (const message_id of ['orig', 'new-anchor']) {
    const event = { message_id, content: 'same', chat_id: 'chat', attachments: [{ path: 'first.png' }] };
    if (message_id !== 'orig') event.retryOriginalMessageId = 'orig';
    await assert.rejects(runner.runCodex(event, session, {}), { code: 'OPENAI_ACCOUNT_AUTH' });
    assert.deepEqual(nativeInputContext(session, 'next').messageIds, ['independent']);
    assert.deepEqual(nativeInputContext(session, 'next').attachments, []);
  }
});

test('H69-05 a rejected turn/start drops only the rejected input, a timeout remains ambiguous', async () => {
  for (const code of [-32001, 'APP_SERVER_REQUEST_TIMEOUT']) {
    const session = {};
    receiveNativeInput(session, 'independent', 'other', []);
    const client = { child: { pid: 123 }, drainNotifications: () => 0,
      request: async method => {
        if (method === 'thread/start') return { thread: { id: 'test' } };
        assert.equal(method, 'turn/start');
        throw Object.assign(new Error(typeof code === 'number' ? 'HTTP 401 Unauthorized' : 'timeout'), { method, code });
      } };
    const runner = createCodexRunner({
      CONFIG: { runMode: 'app-server', codexCli: { command: 'fixture' } },
      userTextFromContent: text => text, saveSessions: () => {}, providerSwitcher: { recover: async () => {} },
      effectiveSessionSettings: () => ({ provider: 'openai' }), findCodexProvider: () => ({ id: 'openai' }),
      codexProviderConfig: { readCodexConfigText: () => '' }, activeCodexJobs: new Map(), stoppedJobs: new Set(),
      log: () => {}, assertReasoningSupported: s => s, serviceTierPlanForTurnSettings: () => ({}),
      appServerStartParams: () => ({}), appServerTurnParams: () => ({}), markRunError: () => {},
      shouldRetryWithoutServiceTier: () => false, shouldRecoverCodexRun: () => false,
      appServerPool: { stats: () => ({}), acquire: async () => ({ client,
        ensureInitialized: async () => ({ result: {}, durationMs: 0 }), release: async () => {} }) },
    });
    const event = { message_id: 'retry', retryOriginalMessageId: 'orig', content: 'hello', chat_id: 'chat' };
    await assert.rejects(runner.runCodex(event, session, { session, meta: {}, blocks: [] }), { code, method: 'turn/start' });
    assert.deepEqual(nativeInputContext(session, 'next').messageIds, ['independent']);
    assert.equal(session.pendingNativeInputs.find(input => input.messageId === 'orig')?.state,
      typeof code === 'number' ? undefined : 'submitting');
  }
});

test('H69-07 Codex context uses the same native summary with its own goal and usage fields', async () => {
  const router = createCommandRouter({
    CONFIG: { runMode: 'app-server' }, syncChatSessionsWithCodex: async () => {},
    getSession: () => ({ title: 'Example', id: 'test', codexThreadId: 'id', messages: [] }),
    stats: { startedAt: Date.now() }, queueSummary: () => '0', activeCodexJobs: new Map(),
    effectiveSessionSettings: () => ({ model: 'model', reasoning: 'high' }), displayServiceTier: () => '',
    runTool: async () => ({ code: 1 }), runLark: async () => ({ code: 0, stdout: '[]' }),
    loadCodexThreadResumeInfo: async () => ({ record: { created_at_ms: Date.now() } }),
    settingsSummary: () => 'current settings', goalSummary: () => 'test',
  });
  const result = await router.contextMarkdown('chat');
  assert.match(result, /当前会话：.*会话创建：.*线程文件大小：未知.*当前窗口：.*上次压缩：.*Goal：.*token：/s);
  for (const view of [router.nowMarkdown, router.statusMarkdown]) {
    assert.match(await view('chat'), /当前会话：.*会话创建：.*线程文件大小：未知.*当前窗口：.*上次压缩：.*任务：空闲.*队列：0/s);
  }
});
