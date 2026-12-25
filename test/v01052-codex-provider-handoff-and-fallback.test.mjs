import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSessionInventory } from '../src/sessions/inventory.mjs';
import { createCommandRouter } from '../src/commands/router.mjs';
import { prepareThreadContinuation } from '../src/codex/thread-continuity.mjs';
import { buildCrossProviderHandoff } from '../src/providers/context-handoff.mjs';
import { createVerifiedModelStore } from '../src/providers/verified-models.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('v0.10.52: pendingProviderHandoff session with unmaterialized pre-created thread survives sync without losing providerOverride', () => {
  const logs = [];
  const inventory = createSessionInventory({
    CONFIG: { engine: 'codex', listLimit: 50, keepEmptySessionMs: 0 },
    log: (level, msg, data) => logs.push({ level, msg, data }),
  });

  const handoff = buildCrossProviderHandoff({
    messages: [
      { role: 'user', content: 'Previous question on openai', at: 1 },
      { role: 'assistant', content: 'Previous answer on openai', at: 2 },
    ],
    fromProvider: 'openai',
    fromAccount: 'openai-user@example.com--abc',
    toProvider: 'codexes-api',
    sourceNativeId: '01a267f4-a627-7011-bd9c-3874bd0ab05d',
  });
  const handedOff = inventory.normalizeSessionData({
    id: '3027fa70',
    title: '随便聊聊',
    codexThreadId: '01a267f7-4a58-7401-9101-93e7deb4d5f3',
    codexThreadProvider: 'codexes-api',
    providerOverride: 'codexes-api',
    modelOverride: 'gpt-6.3-astra',
    reasoningOverride: 'high',
    pendingProviderHandoff: handoff,
  });

  const resumeInfoByThread = new Map([
    ['01a267f7-4a58-7401-9101-93e7deb4d5f3', { threadId: '01a267f7-4a58-7401-9101-93e7deb4d5f3', resumeable: false, reason: 'missing-db' }],
  ]);

  assert.equal(inventory.sessionHasRunnableCodexBinding(handedOff, resumeInfoByThread), true);

  const chatState = { currentSessionId: '3027fa70', sessions: [handedOff] };
  const result = inventory.ensureRunnableCurrentSession('chat-1', chatState, resumeInfoByThread, 'sync');
  assert.equal(result.changed, false);
  assert.equal(chatState.currentSessionId, '3027fa70');
  assert.equal(chatState.sessions.length, 1);
  assert.equal(handedOff.providerOverride, 'codexes-api');
  assert.ok(handedOff.pendingProviderHandoff);
  assert.equal(logs.length, 0);

  // Without pendingProviderHandoff, a genuinely missing rollout is still replaced as before.
  const dead = inventory.normalizeSessionData({
    id: 'dead1234',
    title: '已损坏线程',
    codexThreadId: '01a267f7-4a58-7401-9101-93e7deb4d5f3',
    codexThreadProvider: 'codexes-api',
    pendingProviderHandoff: null,
  });
  const deadChat = { currentSessionId: 'dead1234', sessions: [dead] };
  const deadResult = inventory.ensureRunnableCurrentSession('chat-2', deadChat, resumeInfoByThread, 'sync');
  assert.equal(deadResult.changed, true);
  assert.notEqual(deadChat.currentSessionId, 'dead1234');
  assert.equal(dead.lastThreadStatus, 'missing_rollout');
});

test('v0.10.52: prepareThreadContinuation recovers unmaterialized handoff thread on same provider via clean thread/start', async () => {
  const handoff = buildCrossProviderHandoff({
    messages: [
      { role: 'user', content: 'Q1', at: 1 },
      { role: 'assistant', content: 'A1', at: 2 },
    ],
    fromProvider: 'openai',
    toProvider: 'codexes-api',
    sourceNativeId: 'thread-origin',
  });
  const session = {
    id: '3027fa70',
    codexThreadId: 'unpersisted-0-turn-thread',
    codexThreadProvider: 'codexes-api',
    codexThreadAccount: '',
    codexThreadLineage: [],
    pendingProviderHandoff: handoff,
  };
  const calls = [];
  const client = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'thread/resume') {
        throw new Error('no rollout found for thread id unpersisted-0-turn-thread');
      }
      if (method === 'thread/start') {
        return { thread: { id: 'live-thread-1', modelProvider: 'codexes-api' }, modelProvider: 'codexes-api' };
      }
      throw new Error(`unexpected ${method}`);
    },
  };

  const binding = await prepareThreadContinuation({
    client,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
  });
  assert.equal(binding.threadId, 'live-thread-1');
  assert.equal(binding.handoffMode, 'clean-handoff');
  assert.equal(binding.pendingProviderHandoff.sourceNativeId, 'thread-origin');
  assert.equal(binding.pendingProviderHandoff.toProvider, 'codexes-api');
  assert.deepEqual(calls.map((c) => c.method), ['thread/resume', 'thread/start']);

  // Without pendingProviderHandoff, thread/resume error must still propagate.
  const noHandoffSession = { ...session, pendingProviderHandoff: null };
  await assert.rejects(
    prepareThreadContinuation({
      client,
      session: noHandoffSession,
      params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
      save: () => {},
    }),
    /no rollout found/,
  );
});

function makeProviderRouterHarness(t, { probeResult = 'ok', preVerify = false } = {}) {
  const dir = makeTempDir(t, 'cfb-v01052-router-');
  const verifiedModels = createVerifiedModelStore(path.join(dir, 'verified.json'));
  const verificationIdentity = 'codexes-api::https://codexes.uk/v1::key-hash';
  if (preVerify) {
    verifiedModels.record(verificationIdentity, { status: 'completed', provider: 'codexes-api', model: 'gpt-6.3-astra' });
  }
  const session = {
    id: 'sess-1',
    title: '随便聊聊',
    providerOverride: 'openai',
    openaiAccountOverride: 'openai-user@example.com--abc',
    modelOverride: 'gpt-6.3-astra',
    reasoningOverride: 'high',
    providerBundleOverride: '',
  };
  const sent = [];
  const probed = [];
  const router = createCommandRouter({
    CONFIG: { engine: 'codex', codexHome: dir, workspace: dir },
    REASONING_EFFORTS: new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']),
    activeCodexJobs: new Map(),
    stoppedJobs: new Set(),
    eventDispatcher: { isChatActive: () => false },
    verifiedModels,
    runtimeOptionsForSession: (s) => ({
      verificationIdentity: s.providerOverride === 'codexes-api' ? verificationIdentity : 'openai::acc',
      provider: s.providerOverride || 'openai',
      settings: { provider: s.providerOverride || 'openai', model: s.modelOverride || 'gpt-6.3-astra' },
    }),
    testCurrentProviderModel: async (_staged, modelId) => {
      probed.push(modelId);
      if (probeResult !== 'ok') throw new Error('upstream 400 unsupported model');
      verifiedModels.record(verificationIdentity, { status: 'completed', provider: 'codexes-api', model: modelId });
      return { model: modelId };
    },
    codexProviderConfig: {
      readTopLevelValues: () => ({ model: 'gpt-6.3-astra', model_reasoning_effort: 'high', model_provider: 'openai', service_tier: '' }),
    },
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || 'openai',
      model: s.modelOverride || 'gpt-6.3-astra',
      requestedReasoning: s.reasoningOverride || 'high',
      reasoning: s.reasoningOverride || 'high',
      accountAlias: s.openaiAccountOverride || '',
      reasoningMapping: { supported: true, effectiveEffort: s.reasoningOverride || 'high', upstreamValue: s.reasoningOverride || 'high', capability: { id: 'default', name: 'default', known: false } },
    }),
    findCodexProvider: (id) => (id === 'codexes-api'
      ? { id: 'codexes-api', name: 'Codexes API', baseUrl: 'https://codexes.uk/v1', envKey: 'CODEXES_API_KEY' }
      : { id: 'openai', name: 'OpenAI' }),
    listCodexProviders: () => [
      { id: 'openai', name: 'OpenAI' },
      { id: 'codexes-api', name: 'Codexes API', baseUrl: 'https://codexes.uk/v1', envKey: 'CODEXES_API_KEY' },
    ],
    listCurrentProviderModels: async () => ({
      source: 'provider',
      models: [
        { id: 'codex-auto-review', displayName: 'Codex Auto Review' },
        { id: 'gpt-5.6', displayName: 'GPT-5.6' },
        { id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' },
        { id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra' },
        { id: 'gpt-6.2-astra-pro', displayName: 'GPT-6.2 Astra Pro' },
        { id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' },
        { id: 'gpt-image-2.6-sunburst', displayName: 'GPT Image 2.6' },
      ],
    }),
    getSession: () => session,
    syncChatSessionsWithCodex: async () => {},
    saveSessions: () => {},
    cleanOverride: (v) => String(v || '').trim(),
    normalizeServiceTier: (v) => String(v || ''),
    displayServiceTier: (v) => String(v || ''),
    serviceTierForProviderDetail: () => 'standard',
    settingsSummary: () => 'ok',
    clearProviderBundleOverride: (s) => { s.providerBundleOverride = ''; },
    findProviderBundle: () => null,
    PROVIDER_BUNDLES: [],
    providerSwitcher: {
      switch: async (s, target) => {
        s.providerOverride = target.providerOverride;
        s.openaiAccountOverride = target.openaiAccountOverride;
        s.modelOverride = target.modelOverride;
        s.reasoningOverride = target.reasoningOverride;
        return { handoffMode: 'clean-handoff' };
      },
    },
    sendMarkdown: async (_chatId, text) => sent.push(text),
    sendText: async (_chatId, text) => sent.push(text),
    setSessionOverride: (s, k, v) => { s[k] = v; },
    listProviderBundles: () => [],
    resolveProviderBundle: () => null,
    parseTokens: (s) => String(s || '').trim().split(/\s+/).filter(Boolean),
    runtimeCommandErrorMarkdown: (t, e) => `${t}: ${e?.message || e}`,
  });
  return { router, session, sent, probed };
}

test('v0.10.52: /provider keeps out-of-catalog gpt-6.3-astra when target provider probe succeeds', async (t) => {
  const { router, session, sent, probed } = makeProviderRouterHarness(t, { probeResult: 'ok' });
  await router.handleProviderCommand('chat-1', 'codexes-api', 'msg-1');
  assert.equal(session.providerOverride, 'codexes-api');
  assert.equal(session.modelOverride, 'gpt-6.3-astra');
  assert.deepEqual(probed, ['gpt-6.3-astra']);
  assert.doesNotMatch(sent.at(-1), /codex-auto-review/);
  assert.doesNotMatch(sent.at(-1), /不适用于目标渠道/);
});

test('v0.10.52: /provider keeps already-verified out-of-catalog model without redundant probe', async (t) => {
  const { router, session, sent, probed } = makeProviderRouterHarness(t, { probeResult: 'ok', preVerify: true });
  await router.handleProviderCommand('chat-1', 'codexes-api', 'msg-2');
  assert.equal(session.providerOverride, 'codexes-api');
  assert.equal(session.modelOverride, 'gpt-6.3-astra');
  assert.deepEqual(probed, []);
  assert.doesNotMatch(sent.at(-1), /不适用于目标渠道/);
});

test('v0.10.52: /provider keeps binding and suggests a general model instead of switching without consent', async (t) => {
  const { router, session, sent, probed } = makeProviderRouterHarness(t, { probeResult: 'fail' });
  await router.handleProviderCommand('chat-1', 'codexes-api', 'msg-3');
  assert.equal(session.providerOverride, 'openai');
  assert.equal(session.modelOverride, 'gpt-6.3-astra');
  assert.deepEqual(probed, ['gpt-6.3-astra']);
  assert.match(sent.at(-1), /--model gpt-6\.2-astra/);
  await router.handleProviderCommand('chat-1', 'codexes-api --model gpt-6.2-astra', 'msg-4');
  assert.equal(session.providerOverride, 'codexes-api');
  assert.equal(session.modelOverride, 'gpt-6.2-astra');
  assert.deepEqual(probed, ['gpt-6.3-astra']);
  assert.doesNotMatch(sent.at(-1), /codex-auto-review/);
});

test('v0.10.53: blank session /provider with deferNewThread skips thread/start and live first turn starts cleanly', async () => {
  const session = {
    id: '151d1fc9',
    codexThreadId: '',
    codexThreadProvider: '',
    codexThreadAccount: '',
    codexThreadLineage: [],
    pendingProviderHandoff: null,
  };
  const deferred = await prepareThreadContinuation({
    client: null,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
    targetKey: 'codexes-api:gpt-6.3-astra',
  });
  assert.equal(deferred.threadId, '');
  assert.equal(deferred.provider, 'codexes-api');
  assert.equal(deferred.handoffMode, 'fresh-start');
  assert.equal(deferred.pendingProviderHandoff, null);

  Object.assign(session, {
    codexThreadId: deferred.threadId,
    codexThreadProvider: deferred.provider,
    codexThreadAccount: deferred.account,
    codexThreadLineage: deferred.lineage,
    pendingProviderHandoff: deferred.pendingProviderHandoff,
  });

  const calls = [];
  const liveClient = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'thread/start') {
        return { thread: { id: 'live-blank-1', modelProvider: 'codexes-api' }, modelProvider: 'codexes-api' };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const live = await prepareThreadContinuation({
    client: liveClient,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
  });
  assert.equal(live.threadId, 'live-blank-1');
  assert.equal(live.handoffMode, 'fresh-start');
  assert.deepEqual(calls.map((c) => c.method), ['thread/start']);
});

test('v0.10.53: cross-provider A -> B with deferNewThread builds handoff without minting unpersisted thread, and live turn materializes cleanly', async () => {
  const session = {
    id: '3027fa70',
    codexThreadId: 'thread-openai-1',
    codexThreadProvider: 'openai',
    codexThreadAccount: 'openai-user@example.com--abc',
    codexThreadLineage: [],
    messages: [
      { role: 'user', content: '糖果推理题', at: 1 },
      { role: 'assistant', content: '答案：21 颗糖果。', at: 2 },
    ],
    pendingProviderHandoff: null,
  };

  const deferred = await prepareThreadContinuation({
    client: null,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
    targetAccount: '',
    targetKey: 'codexes-api:gpt-6.3-astra',
  });
  assert.equal(deferred.threadId, '');
  assert.equal(deferred.provider, 'codexes-api');
  assert.equal(deferred.handoffMode, 'clean-handoff');
  assert.equal(deferred.pendingProviderHandoff?.fromProvider, 'openai');
  assert.equal(deferred.pendingProviderHandoff?.toProvider, 'codexes-api');
  assert.equal(deferred.pendingProviderHandoff?.sourceNativeId, 'thread-openai-1');
  assert.match(deferred.pendingProviderHandoff?.text || '', /21 颗糖果/);
  assert.deepEqual(deferred.lineage.map((x) => x.threadId), ['thread-openai-1']);

  Object.assign(session, {
    codexThreadId: deferred.threadId,
    codexThreadProvider: deferred.provider,
    codexThreadAccount: deferred.account,
    codexThreadLineage: deferred.lineage,
    pendingProviderHandoff: deferred.pendingProviderHandoff,
  });

  const liveClient = {
    async request(method) {
      if (method === 'thread/start') {
        return { thread: { id: 'live-codexes-1', modelProvider: 'codexes-api' }, modelProvider: 'codexes-api' };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const live = await prepareThreadContinuation({
    client: liveClient,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
  });
  assert.equal(live.threadId, 'live-codexes-1');
  assert.equal(live.handoffMode, 'clean-handoff');
  assert.equal(live.pendingProviderHandoff?.sourceNativeId, 'thread-openai-1');
  assert.deepEqual(live.lineage.map((x) => x.threadId), ['thread-openai-1', 'live-codexes-1']);
});

test('v0.10.53: deferred A -> B -> A before speaking restores original native thread A losslessly', async () => {
  const session = {
    id: 'sess-roundtrip',
    codexThreadId: 'thread-openai-orig',
    codexThreadProvider: 'openai',
    codexThreadAccount: 'acc-1',
    codexThreadLineage: [],
    messages: [
      { role: 'user', content: 'Q', at: 1 },
      { role: 'assistant', content: 'A', at: 2 },
    ],
    pendingProviderHandoff: null,
  };

  const toB = await prepareThreadContinuation({
    client: null,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
    targetAccount: '',
  });
  Object.assign(session, {
    codexThreadId: toB.threadId,
    codexThreadProvider: toB.provider,
    codexThreadAccount: toB.account,
    codexThreadLineage: toB.lineage,
    pendingProviderHandoff: toB.pendingProviderHandoff,
  });

  const calls = [];
  const restoreClient = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'thread/resume' && params.threadId === 'thread-openai-orig') {
        return { thread: { id: 'thread-openai-orig', modelProvider: 'openai' }, modelProvider: 'openai' };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const backToA = await prepareThreadContinuation({
    client: restoreClient,
    session,
    params: { cwd: '/tmp', modelProvider: 'openai', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
    targetAccount: 'acc-1',
  });
  assert.equal(backToA.threadId, 'thread-openai-orig');
  assert.equal(backToA.handoffMode, 'restored-original');
  assert.equal(backToA.pendingProviderHandoff, null);
  assert.deepEqual(calls.map((c) => c.method), ['thread/resume']);
});

test('v0.10.53: deferred A -> B -> C preserves source A handoff and inventory retains deferred handoff session when keepEmptySessionMs expires', async () => {
  const session = {
    id: 'sess-multihop',
    codexThreadId: 'thread-a',
    codexThreadProvider: 'openai',
    codexThreadAccount: '',
    codexThreadLineage: [],
    messages: [
      { role: 'user', content: 'Origin Q', at: 1 },
      { role: 'assistant', content: 'Origin A', at: 2 },
    ],
    pendingProviderHandoff: null,
  };

  const toB = await prepareThreadContinuation({
    client: null,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
  });
  Object.assign(session, {
    codexThreadId: toB.threadId,
    codexThreadProvider: toB.provider,
    codexThreadAccount: toB.account,
    codexThreadLineage: toB.lineage,
    pendingProviderHandoff: toB.pendingProviderHandoff,
  });

  const toC = await prepareThreadContinuation({
    client: null,
    session,
    params: { cwd: '/tmp', modelProvider: 'gocodex-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
  });
  assert.equal(toC.threadId, '');
  assert.equal(toC.provider, 'gocodex-api');
  assert.equal(toC.handoffMode, 'clean-handoff');
  assert.equal(toC.pendingProviderHandoff?.fromProvider, 'openai');
  assert.equal(toC.pendingProviderHandoff?.toProvider, 'gocodex-api');
  assert.equal(toC.pendingProviderHandoff?.sourceNativeId, 'thread-a');
  assert.match(toC.pendingProviderHandoff?.text || '', /Origin A/);

  const inventory = createSessionInventory({
    CONFIG: { engine: 'codex', listLimit: 50, keepEmptySessionMs: 1000 },
    log: () => {},
  });
  const expiredDeferredHandoff = inventory.normalizeSessionData({
    id: 'sess-multihop',
    title: '跨渠道待交接',
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    messages: [],
    codexThreadId: '',
    codexThreadProvider: 'gocodex-api',
    pendingProviderHandoff: toC.pendingProviderHandoff,
  });
  const chatState = { currentSessionId: 'other-session', sessions: [expiredDeferredHandoff] };
  assert.equal(inventory.shouldKeepLocalEmptySession(expiredDeferredHandoff, chatState), true);
  assert.equal(
    inventory.shouldKeepEmptyCurrentSession(expiredDeferredHandoff, { currentSessionId: 'sess-multihop', sessions: [expiredDeferredHandoff] }),
    true,
  );
});

test('v0.10.53: legacy unmaterialized handoff thread on same-provider /provider clears dead threadId instead of starting another phantom thread', async () => {
  const handoff = buildCrossProviderHandoff({
    messages: [
      { role: 'user', content: 'Q', at: 1 },
      { role: 'assistant', content: 'A', at: 2 },
    ],
    fromProvider: 'openai',
    toProvider: 'codexes-api',
    sourceNativeId: 'thread-origin',
  });
  const session = {
    id: 'legacy-handoff',
    codexThreadId: 'stale-unpersisted-id',
    codexThreadProvider: 'codexes-api',
    codexThreadAccount: '',
    codexThreadLineage: [],
    pendingProviderHandoff: handoff,
  };
  const calls = [];
  const client = {
    async request(method) {
      calls.push(method);
      if (method === 'thread/resume') throw new Error('no rollout found for thread id stale-unpersisted-id');
      throw new Error(`unexpected ${method}`);
    },
  };
  const res = await prepareThreadContinuation({
    client,
    session,
    params: { cwd: '/tmp', modelProvider: 'codexes-api', model: 'gpt-6.3-astra' },
    save: () => {},
    deferNewThread: true,
  });
  assert.equal(res.threadId, '');
  assert.equal(res.handoffMode, 'clean-handoff');
  assert.equal(res.pendingProviderHandoff?.sourceNativeId, 'thread-origin');
  assert.deepEqual(calls, ['thread/resume']);
});
