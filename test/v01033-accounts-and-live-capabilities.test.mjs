import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import claudeAccounts from '../src/claude/accounts.cjs';
import {
  claudeEnvironment,
  lookupClaudeModelCapability,
  normalizeClaudeModelCapabilities,
  probeClaudeCapabilities,
} from '../src/claude/cli-client.mjs';
import { createClaudeBridge } from '../src/claude/bridge-runner.mjs';
import { createRunCardRenderer } from '../src/feishu/cards/run-card.mjs';
import { createSessionInventory } from '../src/sessions/inventory.mjs';
import { createCommandRouter } from '../src/commands/router.mjs';
import modelReasoning from '../src/config/model-reasoning.cjs';

test('v0.10.33: src/claude/accounts.cjs manages official accounts, credentials, relogin mismatch guard, catalog updates, and removal', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-accts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = claudeAccounts.allocateAccountHome(root);
  fs.writeFileSync(
    path.join(home, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-file-token-123456' } }),
  );

  const saved = claudeAccounts.saveAccount(root, {
    email: 'User@Example.com',
    subscriptionType: 'max',
    authKind: 'oauth-token',
    authHome: home,
    models: ['claude-opus-5-5', 'opus', 'sonnet'],
    modelCapabilities: {
      'claude-opus-5-5': { supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
    },
    defaultModel: 'claude-opus-5-5',
  });
  assert.equal(saved.alias, 'claude-user@example.com');
  assert.match(saved.envKey, /^CLAUDE_ACCOUNT_[A-F0-9]{24}_OAUTH_TOKEN$/);

  // Resolves token from .credentials.json when env var absent, and prefers env var when set
  const fromFile = claudeAccounts.resolveAccountProvider(root, saved.alias, {});
  assert.equal(fromFile.authMode, 'official');
  assert.equal(fromFile.oauthToken, 'sk-ant-oat01-file-token-123456');
  assert.equal(fromFile.credentialAvailable, true);

  const fromEnv = claudeAccounts.resolveAccountProvider(root, saved.alias, {
    [saved.envKey]: 'sk-ant-oat01-env-token-999999',
  });
  assert.equal(fromEnv.oauthToken, 'sk-ant-oat01-env-token-999999');

  // Relogin with different email must not overwrite existing alias
  assert.throws(
    () => claudeAccounts.saveAccount(root, {
      email: 'other@example.com',
      expectedAlias: saved.alias,
      authKind: 'oauth-token',
    }),
    /登录了不同的 Claude 账号/,
  );

  // updateAccountCatalog updates models & capabilities
  claudeAccounts.updateAccountCatalog(root, saved.alias, {
    models: ['claude-opus-5-5', 'claude-haiku-5-5'],
    modelCapabilities: { 'claude-haiku-5-5': { supportedEffortLevels: ['low', 'medium'] } },
  });
  const listed = claudeAccounts.listAccounts(root, { [saved.envKey]: 'sk-ant-oat01-env-token-999999' });
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].models, ['claude-opus-5-5', 'claude-haiku-5-5']);

  // removeAccount tombstones record and removes owned authHome
  const removed = claudeAccounts.removeAccount(root, saved.alias);
  assert.equal(removed.removed, true);
  assert.equal(fs.existsSync(home), false);
  assert.equal(claudeAccounts.listAccounts(root, {}).length, 0);
});

test('v0.10.33: claudeEnvironment preserves session CLAUDE_CONFIG_DIR when oauthToken is set and probeClaudeCapabilities parses initialize response', async () => {
  const oauthEnv = claudeEnvironment(
    {
      PATH: 'C:\\bin',
      ANTHROPIC_API_KEY: 'leak-me',
      CLAUDE_ACCOUNT_OLD_OAUTH_TOKEN: 'old-leak',
      CLAUDE_CONFIG_DIR: 'C:\\wrong',
    },
    {
      home: 'C:\\session-home',
      provider: {
        authMode: 'official',
        oauthToken: 'sk-ant-oat01-live-token',
        authHome: 'C:\\account-auth-home',
      },
    },
  );
  assert.equal(oauthEnv.CLAUDE_CONFIG_DIR, 'C:\\session-home');
  assert.equal(oauthEnv.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-live-token');
  assert.equal(oauthEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(oauthEnv.CLAUDE_ACCOUNT_OLD_OAUTH_TOKEN, undefined);

  const dirEnv = claudeEnvironment(
    { PATH: 'C:\\bin' },
    {
      home: 'C:\\session-home',
      provider: {
        authMode: 'official',
        oauthToken: '',
        authHome: 'C:\\account-auth-home',
      },
    },
  );
  assert.equal(dirEnv.CLAUDE_CONFIG_DIR, 'C:\\account-auth-home');
  assert.equal(dirEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);

  // Mock probeClaudeCapabilities initialize handshake
  let writtenRequest = '';
  const probed = await probeClaudeCapabilities({
    command: 'claude',
    cwd: process.cwd(),
    home: 'C:\\session-home',
    provider: { authMode: 'official', oauthToken: 'sk-ant-oat01-secret' },
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = {
        write: (chunk) => {
          writtenRequest += chunk;
          const req = JSON.parse(chunk.trim());
          child.stdout.write(JSON.stringify({ type: 'control_response', response: {
            subtype: 'success', request_id: 'other', response: { models: [{ value: 'wrong' }] },
          } }) + '\n');
          child.stdout.write(`${JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: req.request_id,
              response: {
                claude_code_version: '2.1.332',
                account: { email: 'pro@example.com', subscriptionType: 'pro' },
                models: [
                  {
                    value: 'opus',
                    resolvedModel: 'claude-opus-5-5',
                    displayName: 'Opus 5.5',
                    supportsEffort: true,
                    supportedEffortLevels: ['low', 'medium', 'high', 'max'],
                    supportsAdaptiveThinking: true,
                    supportsThinkingOff: false,
                  },
                  {
                    value: 'haiku',
                    resolvedModel: 'claude-haiku-5-5',
                    displayName: 'Haiku 5.5',
                    supportsEffort: true,
                    supportedEffortLevels: ['low', 'medium'],
                    supportsAdaptiveThinking: false,
                    supportsThinkingOff: true,
                  },
                ],
              },
            },
          })}\n`);
        },
      };
      child.kill = () => {};
      return child;
    },
  });

  assert.match(writtenRequest, /"subtype":"initialize"/);
  assert.equal(probed.claudeCodeVersion, '2.1.332');
  assert.equal(probed.account.email, 'pro@example.com');
  assert.deepEqual(probed.models, ['claude-opus-5-5', 'opus', 'claude-haiku-5-5', 'haiku']);
  assert.deepEqual(lookupClaudeModelCapability('claude-haiku-5-5', probed.modelCapabilities).supportedEffortLevels, ['low', 'medium']);
  assert.deepEqual(normalizeClaudeModelCapabilities([]).models, []);
});

test('v0.10.33: Claude commands enforce live supportedEffortLevels and protect model compatibility on /provider switch', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-v01033-'));
  const apiEnvKey = `CFB_V01033_API_${process.pid}`;
  const oauthEnvKey = `CLAUDE_ACCOUNT_${'A'.repeat(24)}_OAUTH_TOKEN`;
  process.env[apiEnvKey] = 'third-party-key';
  process.env[oauthEnvKey] = 'sk-ant-oat01-live-token-xyz';
  t.after(() => {
    delete process.env[apiEnvKey];
    delete process.env[oauthEnvKey];
    fs.rmSync(root, { recursive: true, force: true });
  });

  const accountsRoot = path.join(root, 'claude-accounts');
  const savedOfficial = claudeAccounts.saveAccount(accountsRoot, {
    email: 'max@example.com',
    subscriptionType: 'max',
    authKind: 'oauth-token',
    models: ['claude-opus-5-5', 'claude-haiku-5-5'],
    modelCapabilities: {
      'claude-opus-5-5': { supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
      'claude-haiku-5-5': { supportedEffortLevels: ['low', 'medium'] },
    },
    defaultModel: 'claude-opus-5-5',
  });
  process.env[savedOfficial.envKey] = 'sk-ant-oat01-live-token-xyz';
  t.after(() => { delete process.env[savedOfficial.envKey]; });

  const config = {
    stateDir: root,
    claudeHome: root,
    workspace: root,
    larkProfile: 'claude-test',
    claudeCli: { command: 'claude' },
    claudeBotConfig: path.join(root, 'bot.json'),
    claudeProviderCatalog: path.join(root, 'claude-providers.json'),
    claudeAccountsRoot: accountsRoot,
    claudeProviderId: 'third',
  };
  fs.writeFileSync(config.claudeProviderCatalog, JSON.stringify({
    schemaVersion: 1,
    providers: [{
      id: 'third',
      name: 'Third Proxy',
      baseUrl: 'https://proxy.example.invalid',
      auth: 'bearer',
      envKey: apiEnvKey,
      model: 'custom-proxy-model',
      effort: 'high',
      models: ['custom-proxy-model', 'claude-haiku-5-5'],
    }],
  }));
  fs.writeFileSync(config.claudeBotConfig, JSON.stringify({
    engine: 'claude',
    provider: { id: 'third', model: 'custom-proxy-model', reasoning: 'high' },
  }));

  const session = { id: 's1', engine: 'claude', title: 'S1', messages: [], modelOverride: 'custom-proxy-model' };
  const chat = { currentSessionId: 's1', sessions: [session] };
  const replies = [];
  const bridge = createClaudeBridge({
    config,
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ chat }),
    resetSession: () => session,
    saveSessions: () => {},
    activeJobs: new Map(),
    activeChildren: new Map(),
    userText: (c) => c,
    sendMarkdown: async (_id, text) => replies.push(text),
    refreshModels: async () => ['custom-proxy-model', 'claude-haiku-5-5'],
    probeCapabilitiesImpl: async ({ provider }) => {
      if (provider.authMode === 'official') {
        return {
          models: ['claude-opus-5-5', 'claude-haiku-5-5'],
          modelCapabilities: {
            'claude-opus-5-5': { resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'max'], supportsAdaptiveThinking: true },
            'claude-haiku-5-5': { resolvedModel: 'claude-haiku-5-5', supportedEffortLevels: ['low', 'medium'], supportsAdaptiveThinking: false },
          },
          claudeCodeVersion: '2.1.332',
        };
      }
      return {
        models: ['claude-haiku-5-5'],
        modelCapabilities: {
          'claude-haiku-5-5': { resolvedModel: 'claude-haiku-5-5', supportedEffortLevels: ['low', 'medium'] },
        },
        claudeCodeVersion: '2.1.332',
      };
    },
  });
  t.after(() => bridge.close());

  const event = { chat_id: 'chat', sender_id: 'user', message_id: 'm1', content: '' };

  // /provider list shows official account cleanly
  await bridge.handleCommand(event, { name: '/provider', rest: 'list' });
  assert.match(replies.at(-1), /官方订阅/);
  assert.match(replies.at(-1), /claude-max@example\.com/);

  // A different model on the target account needs an explicit choice.
  await assert.rejects(bridge.handleCommand(event, { name: '/provider', rest: savedOfficial.alias }), /原设置保留/);
  assert.notEqual(session.providerOverride, savedOfficial.alias);
  await bridge.handleCommand(event, { name: '/provider', rest: savedOfficial.alias + ' --model claude-opus-5-5' });
  assert.equal(session.providerOverride, savedOfficial.alias);
  assert.equal(session.modelOverride, 'claude-opus-5-5');
  // Switch to claude-haiku-5-5 (whose live supportedEffortLevels are ['low', 'medium']), then verify live enforcement
  const previous = { ...session };
  await assert.rejects(bridge.handleCommand(event, { name: '/model', rest: 'claude-haiku-5-5' }), /设置未更改/);
  assert.deepEqual(session, previous);
  await bridge.handleCommand(event, { name: '/model', rest: 'claude-haiku-5-5 medium' });
  await assert.rejects(
    bridge.handleCommand(event, { name: '/effort', rest: 'max' }),
    /当前实时支持的思考强度为：low、medium/,
  );
  await bridge.handleCommand(event, { name: '/effort', rest: 'medium' });
  assert.equal(session.reasoningOverride, 'medium');

  // /model capability shows live probed efforts
  await bridge.handleCommand(event, { name: '/model', rest: 'capability' });
  assert.match(replies.at(-1), /实时探测/);
  assert.match(replies.at(-1), /`low`、`medium`/);
});

test('v0.10.33: Claude run card renders contextPeakUsage (曾达 XX%) when higher than current usage', () => {
  const renderer = createRunCardRenderer({
    CONFIG: { engine: 'claude' },
    effectiveSessionSettings: () => ({ model: 'claude-opus-5-5', reasoning: 'high', provider: 'third' }),
    formatDuration: (ms) => `${ms}ms`,
    formatNumber: (n) => Number(n || 0).toLocaleString('en-US'),
    formatTime: () => '22:00:00',
  });
  const state = renderer.createRunState(
    {
      id: 'peak-s1',
      engine: 'claude',
      title: 'Peak Test',
      lastContextUsage: { usedTokens: 60_000, contextWindow: 1_000_000, percent: 6, remainingPercent: 94 },
      lastContextPeakUsage: { usedTokens: 520_000, contextWindow: 1_000_000, percent: 52, remainingPercent: 48 },
    },
    {},
    'hi',
  );
  state.terminal = 'done';
  state.blocks.push({ kind: 'text', content: 'done' });
  const card = JSON.stringify(renderer.renderRunCard(state));
  assert.match(card, /当前窗口 6%/);
  assert.match(card, /曾达 52%/);
});

test('v0.10.33: Codex inventory prefers liveReasoningCapabilities over static registry and router protects /provider switch model compatibility', async () => {
  const inventory = createSessionInventory({
    CONFIG: {
      defaultModel: 'gpt-5.6-sol',
      defaultReasoning: 'high',
      defaultProvider: 'third',
      defaultServiceTier: '',
      codexHome: os.tmpdir(),
      stateDir: os.tmpdir(),
    },
    sessionsData: { chats: {} },
    activeCodexJobs: new Map(),
    codexProviderConfig: {
      readTopLevelValues: () => ({ model: 'gpt-5.6-sol', model_reasoning_effort: 'high', model_provider: 'third', service_tier: '' }),
    },
    findCodexProvider: (id) => ({ id, name: id }),
    listCodexProviders: () => [{ id: 'third', name: 'Third' }, { id: 'openai', name: 'OpenAI' }],
    normalizeServiceTier: (v) => String(v || ''),
    resolveProviderBundle: () => null,
    mapReasoningEffort: modelReasoning.mapReasoningEffort,
    acceptedEfforts: modelReasoning.acceptedEfforts,
    MODEL_REASONING_REGISTRY: modelReasoning.loadRegistry(),
    resolveCodexConfigValue: () => '',
    saveSessions: () => {},
    stats: { failuresByKind: {} },
    syncChatSessionsWithCodex: async () => {},
    loadCodexThreadResumeInfo: () => null,
  });

  const session = inventory.normalizeSessionData({
    id: 'codex-s1',
    providerOverride: 'openai',
    modelOverride: 'gpt-99-live-only',
    reasoningOverride: 'xhigh',
    liveReasoningCapabilities: {
      'openai\0gpt-99-live-only': {
        efforts: ['low', 'high', 'xhigh'],
        source: 'openai-account',
        observedAt: Date.now(),
      },
    },
  });
  // normalizeSessionData preserves liveReasoningCapabilities
  assert.deepEqual(session.liveReasoningCapabilities['openai\0gpt-99-live-only'].efforts, ['low', 'high', 'xhigh']);

  // Live-verified xhigh passes
  const okSettings = inventory.effectiveSessionSettings(session);
  assert.equal(okSettings.reasoningMapping.supported, true);
  assert.equal(okSettings.reasoningMapping.liveVerified, true);
  assert.equal(okSettings.reasoning, 'xhigh');

  // Effort NOT in live list is rejected by assertReasoningSupported
  session.reasoningOverride = 'max';
  assert.throws(() => inventory.assertReasoningSupported(inventory.effectiveSessionSettings(session)), /CLI 目录不含推理强度 max/);

  // Router /provider switch protects model compatibility when moving to a provider whose model list lacks current model
  const routerSession = {
    id: 'codex-s2',
    title: 'Router Test',
    providerOverride: 'third',
    modelOverride: 'gpt-6.1-sol-custom',
    reasoningOverride: 'high',
    openaiAccountOverride: '',
  };
  const sent = [];
  const router = createCommandRouter({
    CONFIG: {
      defaultProvider: 'third',
      defaultModel: 'gpt-6.1-sol-custom',
      defaultReasoning: 'high',
      defaultServiceTier: '',
      codexHome: os.tmpdir(),
    },
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    chatQueues: new Map(),
    pendingInteractivePermissions: new Map(),
    pendingDeleteConfirmations: new Map(),
    stoppedJobs: new Set(),
    eventDispatcher: { isChatActive: () => false },
    codexProviderConfig: {
      readTopLevelValues: () => ({ model: 'gpt-6.1-sol-custom', model_reasoning_effort: 'high', model_provider: 'third', service_tier: '' }),
    },
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || 'third',
      model: s.modelOverride || 'gpt-6.1-sol-custom',
      requestedReasoning: s.reasoningOverride || 'high',
      reasoning: s.reasoningOverride || 'high',
      accountAlias: s.openaiAccountOverride || '',
      reasoningMapping: { supported: true, effectiveEffort: s.reasoningOverride || 'high', upstreamValue: s.reasoningOverride || 'high', capability: { id: 'default', name: 'default', known: false } },
    }),
    findCodexProvider: (id) => (id === 'openai' ? { id: 'openai', name: 'OpenAI' } : { id: 'third', name: 'Third' }),
    listCodexProviders: () => [{ id: 'third', name: 'Third' }, { id: 'openai', name: 'OpenAI' }],
    listCurrentProviderModels: async (s) => {
      if ((s.providerOverride || '') === 'openai') {
        return {
          source: 'openai-account',
          models: [
            { id: 'gpt-5.4', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
          ],
        };
      }
      return { source: 'provider-api', models: [{ id: 'gpt-6.1-sol-custom' }] };
    },
    getSession: () => routerSession,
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

  await router.handleProviderCommand('chat-1', 'openai', 'msg-1');
  assert.equal(routerSession.providerOverride, 'third');
  assert.match(sent.at(-1), /--model gpt-5\.4/);
  await router.handleProviderCommand('chat-1', 'openai --model gpt-5.4', 'msg-2');
  assert.equal(routerSession.providerOverride, 'openai');
  assert.equal(routerSession.modelOverride, 'gpt-5.4');
});

test('v0.10.34: src/feishu/lark-cli.mjs never passes literal "-" to +messages-send/+messages-reply text/markdown/content flags', () => {
  const src = fs.readFileSync(new URL('../src/feishu/lark-cli.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\+messages-(?:send|reply)/);
  assert.match(src, /\/open-apis\/im\/v1\/messages/);
  assert.match(src, /receive_id_type/);
});
