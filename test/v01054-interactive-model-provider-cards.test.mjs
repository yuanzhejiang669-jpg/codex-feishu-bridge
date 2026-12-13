import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FORM_SUBMIT_NAMES,
  KEEP_EFFORT_SENTINEL,
  buildModelControlCard,
  buildProviderControlCard,
} from '../src/feishu/cards/action-cards.mjs';
import {
  createCardActionHandler,
  parseRunButtonAction,
} from '../src/feishu/card-actions.mjs';
import { RUN_BUTTON_MARKER } from '../src/feishu/cards/run-card-buttons.mjs';
import { createCommandRouter } from '../src/commands/router.mjs';
import { createClaudeCommands } from '../src/claude/commands.mjs';
import { createAntigravityBridge } from '../src/antigravity/bridge-runner.mjs';
import { createVerifiedModelStore } from '../src/providers/verified-models.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('v0.10.54: buildModelControlCard produces valid Card 2.0 form without behaviors on submit button', () => {
  const card = buildModelControlCard({
    markdownText: '**Antigravity 模型设置**\n当前模型：`gemini-4-neon`',
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], current: true },
      { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high', 'max'] },
    ],
    currentModel: 'gemini-4-neon',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    currentEffort: 'xhigh',
    chatId: 'oc_chat1',
    chatType: 'p2p',
    sourceMessageId: 'om_msg1',
  });
  assert.ok(card);
  assert.equal(card.schema, '2.0');
  assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 28_000);

  const form = card.body.elements.find((el) => el.tag === 'form');
  assert.ok(form);
  assert.equal(form.name, 'cfb_model_form');
  const modelSelect = form.elements.find((el) => el.tag === 'select_static' && el.name === 'model');
  const effortSelect = form.elements.find((el) => el.tag === 'select_static' && el.name === 'effort');
  const scopeSelect = form.elements.find((el) => el.tag === 'select_static' && el.name === 'scope');
  const submitBtn = form.elements.find((el) => el.tag === 'button');
  assert.equal(modelSelect.initial_option, 'gemini-4-neon');
  assert.equal(effortSelect.initial_option, 'xhigh');
  assert.ok(effortSelect.options.some((o) => o.value === 'max'), 'form effort select merges per-model efforts');
  assert.equal(scopeSelect.initial_option, 'session');
  assert.deepEqual(scopeSelect.options.map((o) => o.value), ['session', 'save']);
  assert.equal(submitBtn.name, FORM_SUBMIT_NAMES.model_p2p);
  assert.equal(submitBtn.form_action_type, 'submit');
  assert.equal(Object.prototype.hasOwnProperty.call(submitBtn, 'behaviors'), false, 'Card 2.0 form submit button must NOT have behaviors');

  const effortRow = card.body.elements.find((el) => el.tag === 'column_set' && el.columns.some((c) => c.elements[0]?.behaviors?.[0]?.value?.action === 'set_effort'));
  assert.ok(effortRow);
  const activeEffortBtn = effortRow.columns.map((c) => c.elements[0]).find((b) => b.behaviors[0].value.arg === 'xhigh');
  assert.equal(activeEffortBtn.type, 'primary_filled');
});

test('v0.10.54: buildProviderControlCard produces valid Card 2.0 form and respects 28 KB budget', () => {
  const manyProviders = Array.from({ length: 120 }, (_, i) => ({
    id: `provider-${i}-long-identifier-for-budget-check`,
    label: `Provider Number ${i} with extra display label`,
    current: i === 0,
  }));
  const card = buildProviderControlCard({
    markdownText: '**Codex 渠道列表**\n' + 'x'.repeat(2000),
    providers: manyProviders,
    currentProvider: 'provider-0-long-identifier-for-budget-check',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    currentEffort: 'high',
    chatId: 'oc_group1',
    chatType: 'group',
    sourceMessageId: 'om_msg2',
  });
  assert.ok(card);
  assert.equal(card.schema, '2.0');
  assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 28_000);
  const form = card.body.elements.find((el) => el.tag === 'form');
  const submitBtn = form.elements.find((el) => el.tag === 'button');
  assert.equal(submitBtn.name, FORM_SUBMIT_NAMES.provider_group);
  assert.equal(submitBtn.form_action_type, 'submit');
  assert.equal(Object.prototype.hasOwnProperty.call(submitBtn, 'behaviors'), false);
  const effortSelect = form.elements.find((el) => el.tag === 'select_static' && el.name === 'effort');
  assert.equal(effortSelect.initial_option, KEEP_EFFORT_SENTINEL);
});

test('v0.10.54: parseRunButtonAction and createCardActionHandler dispatch effort, model form, provider form, and reject invalid inputs', async () => {
  const dispatched = [];
  let clock = 10_000;
  const handler = createCardActionHandler({
    isOwner: async ({ openId }) => openId === 'ou_owner',
    isRunActive: () => false,
    sendAnchor: async ({ text }) => ({ messageId: `om_anchor_${dispatched.length + 1}`, text }),
    enqueueSynthetic: (item) => dispatched.push(item),
    notify: async () => {},
    now: () => clock,
    shortDebounceMs: 3_000,
  });

  // 1. One-tap effort button
  await handler({
    action_tag: 'button',
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      action: 'set_effort',
      arg: 'medium',
      run_message_id: 'om_card1',
      chat_id: 'oc_1',
      chat_type: 'p2p',
    }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
    operator_id: 'ou_owner',
    event_id: 'ev_1',
  });
  assert.equal(dispatched.at(-1).text, '/model effort medium');

  // 2. Model form: session scope with model + effort
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_p2p,
    form_value: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'high', scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
    operator_id: 'ou_owner',
    event_id: 'ev_2',
  });
  assert.equal(dispatched.at(-1).text, '/model gpt-6.3-astra high');

  // 3. Model form: save scope with model + effort (same card, different values -> not deduped!)
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_p2p,
    form_value: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'max', scope: 'save' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
    operator_id: 'ou_owner',
    event_id: 'ev_3',
  });
  assert.equal(dispatched.at(-1).text, '/model save gpt-6.3-astra max');

  // 4. Model form: effort-only save
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_group,
    form_value: JSON.stringify({ model: '', effort: 'low', scope: 'save' }),
    chat_id: 'oc_grp',
    message_id: 'om_card2',
    operator_id: 'ou_owner',
    event_id: 'ev_4',
  });
  assert.equal(dispatched.at(-1).text, '/model save effort low');
  assert.equal(dispatched.at(-1).chatType, 'group');

  // 5. Provider form: session scope keep effort
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.provider_p2p,
    form_value: JSON.stringify({ provider: 'codexes-api', effort: KEEP_EFFORT_SENTINEL, scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card3',
    operator_id: 'ou_owner',
    event_id: 'ev_5',
  });
  assert.equal(dispatched.at(-1).text, '/provider codexes-api');

  // 6. Provider form: save scope with OpenAI account alias + effort
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.provider_p2p,
    form_value: JSON.stringify({ provider: 'openai-yuanzhejiang617@gmail.com--a5980cf25929', effort: 'xhigh', scope: 'save' }),
    chat_id: 'oc_1',
    message_id: 'om_card3',
    operator_id: 'ou_owner',
    event_id: 'ev_6',
  });
  assert.equal(dispatched.at(-1).text, '/provider save openai-yuanzhejiang617@gmail.com--a5980cf25929 xhigh');

  // 7. Quick button: save_provider_current
  await handler({
    action_tag: 'button',
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      action: 'save_provider_current',
      run_message_id: 'om_card3',
      chat_id: 'oc_1',
      chat_type: 'p2p',
    }),
    chat_id: 'oc_1',
    message_id: 'om_card3',
    operator_id: 'ou_owner',
    event_id: 'ev_7',
  });
  assert.equal(dispatched.at(-1).text, '/provider save');

  // 8. Short debounce allows retrying identical form after 3s
  const beforeCount = dispatched.length;
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.provider_p2p,
    form_value: JSON.stringify({ provider: 'codexes-api', effort: KEEP_EFFORT_SENTINEL, scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card3',
    operator_id: 'ou_owner',
    event_id: 'ev_8_dup',
  });
  assert.equal(dispatched.length, beforeCount, 'duplicate within 3s should be debounced');
  clock += 3_500;
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.provider_p2p,
    form_value: JSON.stringify({ provider: 'codexes-api', effort: KEEP_EFFORT_SENTINEL, scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card3',
    operator_id: 'ou_owner',
    event_id: 'ev_9_retry',
  });
  assert.equal(dispatched.length, beforeCount + 1);

  // 9. Non-owner rejected
  await handler({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_p2p,
    form_value: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'high', scope: 'save' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
    operator_id: 'ou_stranger',
    event_id: 'ev_10',
  });
  assert.equal(dispatched.length, beforeCount + 1);

  // 10. Malformed/injected arguments rejected at parse time
  assert.equal(parseRunButtonAction({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_p2p,
    form_value: JSON.stringify({ model: 'gpt-6.3; rm -rf /', effort: 'high', scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
  }), null);
  assert.equal(parseRunButtonAction({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.provider_p2p,
    form_value: JSON.stringify({ provider: 'codexes-api\n/delete 1', effort: '__keep__', scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
  }), null);
  assert.equal(parseRunButtonAction({
    action_tag: 'button',
    action_name: FORM_SUBMIT_NAMES.model_p2p,
    form_value: JSON.stringify({ model: 'gpt-6.3-astra', effort: 'bogus', scope: 'session' }),
    chat_id: 'oc_1',
    message_id: 'om_card1',
  }), null);
});

test('v0.10.54: Codex router sends model/provider cards and supports 0-arg save + /provider <id> [effort]', async (t) => {
  const dir = makeTempDir(t, 'cfb-v01054-codex-');
  const verifiedModels = createVerifiedModelStore(path.join(dir, 'verified.json'));
  const verificationIdentity = 'codexes-api::https://codexes.uk/v1::key';
  verifiedModels.record(verificationIdentity, { status: 'completed', provider: 'codexes-api', model: 'gpt-6.3-astra' });
  const session = {
    id: 'sess-1',
    title: '开发',
    providerOverride: 'codexes-api',
    openaiAccountOverride: '',
    modelOverride: 'gpt-6.3-astra',
    reasoningOverride: 'high',
    providerBundleOverride: '',
  };
  const modelCards = [];
  const providerCards = [];
  const writtenConfig = [];
  const switchedCalls = [];

  const router = createCommandRouter({
    CONFIG: { engine: 'codex', codexHome: dir, workspace: dir },
    REASONING_EFFORTS: new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
    MODEL_REASONING_REGISTRY: { registryVersion: 'test', defaultRequestedEffort: 'high' },
    acceptedEfforts: () => ['low', 'medium', 'high', 'xhigh', 'max'],
    mapReasoningEffort: ({ effort }) => ({ supported: true, requestedEffort: effort, effectiveEffort: effort, upstreamValue: effort, capability: { id: 'default', name: 'default', known: false } }),
    reasoningReviewStatus: () => ({ stale: false, reviewDueAt: '' }),
    activeCodexJobs: new Map(),
    stoppedJobs: new Set(),
    eventDispatcher: { isChatActive: () => false },
    verifiedModels,
    runtimeOptionsForSession: () => ({ verificationIdentity, provider: 'codexes-api', settings: { provider: 'codexes-api', model: session.modelOverride || 'gpt-6.3-astra' } }),
    writeCodexConfigValue: async (k, v) => writtenConfig.push([k, v]),
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || 'openai',
      model: s.modelOverride || 'gpt-6.3-astra',
      requestedReasoning: s.reasoningOverride || 'high',
      reasoning: s.reasoningOverride || 'high',
      accountAlias: s.openaiAccountOverride || '',
      serviceTier: 'standard',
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
      url: 'https://codexes.uk/v1/models',
      models: [{ id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra' }],
    }),
    getSession: () => session,
    syncChatSessionsWithCodex: async () => {},
    saveSessions: () => {},
    cleanOverride: (v) => String(v || '').trim(),
    displayServiceTier: (v) => String(v || ''),
    serviceTierForProviderDetail: () => 'standard',
    settingsSummary: () => 'ok',
    clearProviderBundleOverride: (s) => { s.providerBundleOverride = ''; },
    findProviderBundle: () => null,
    PROVIDER_BUNDLES: [],
    providerSwitcher: {
      switch: async (s, target, defaults) => {
        switchedCalls.push({ target: { ...target }, defaults });
        Object.assign(s, {
          providerOverride: target.providerOverride,
          openaiAccountOverride: target.openaiAccountOverride,
          modelOverride: target.modelOverride,
          reasoningOverride: target.reasoningOverride,
        });
        return { handoffMode: 'clean-handoff' };
      },
    },
    interactionFeatures: {
      sendModelControlCard: async (opts) => { modelCards.push(opts); return true; },
      sendProviderControlCard: async (opts) => { providerCards.push(opts); return true; },
    },
    sendMarkdown: async () => {},
    sendText: async () => {},
    setSessionOverride: (s, k, v) => { s[k] = v; },
    runtimeCommandErrorMarkdown: (t, e) => `${t}: ${e?.message || e}`,
  });

  // /model list sends interactive card including verified out-of-catalog gpt-6.3-astra
  await router.handleModelCommand('oc_1', 'list', 'om_1', 'p2p');
  assert.equal(modelCards.length, 1);
  assert.ok(modelCards[0].models.some((m) => m.id === 'gpt-6.3-astra'));
  assert.ok(modelCards[0].models.some((m) => m.id === 'gpt-6.2-astra'));

  // 0-arg /model save writes current model + effort to config.toml and clears overrides
  await router.handleModelCommand('oc_1', 'save', 'om_2', 'p2p');
  assert.deepEqual(writtenConfig, [['model', 'gpt-6.3-astra'], ['model_reasoning_effort', 'high']]);
  assert.equal(session.modelOverride, '');
  assert.equal(session.reasoningOverride, '');

  // /provider list sends interactive provider card
  await router.handleProviderCommand('oc_1', 'list', 'om_3', 'p2p');
  assert.equal(providerCards.length, 1);
  assert.ok(providerCards[0].providers.some((p) => p.id === 'codexes-api'));

  // /provider save codexes-api max sets both provider and model_reasoning_effort in defaults
  await router.handleProviderCommand('oc_1', 'save codexes-api max', 'om_4', 'p2p');
  assert.equal(switchedCalls.at(-1).target.providerOverride, 'codexes-api');
  assert.equal(switchedCalls.at(-1).target.reasoningOverride, 'max');
  assert.equal(switchedCalls.at(-1).defaults.values.model_provider, 'codexes-api');
  assert.equal(switchedCalls.at(-1).defaults.values.model_reasoning_effort, 'max');

  // 0-arg /provider save saves current active provider
  await router.handleProviderCommand('oc_1', 'save', 'om_5', 'p2p');
  assert.equal(switchedCalls.at(-1).defaults.values.model_provider, 'codexes-api');
});

test('v0.10.54: Claude commands send interactive cards and support 0-arg /provider save + /provider <id> [effort]', async (t) => {
  const dir = makeTempDir(t, 'cfb-v01054-claude-');
  const botConfigPath = path.join(dir, 'bot.json');
  const claudeHome = path.join(dir, 'claude-home');
  fs.mkdirSync(claudeHome, { recursive: true });
  fs.writeFileSync(botConfigPath, JSON.stringify({
    name: 'claude-test',
    provider: { mode: 'claude', id: 'p1', name: 'P1', baseUrl: 'https://p1.example', envKey: 'TEST_CLAUDE_KEY_54', model: 'claude-sonnet-4-6', reasoning: 'high' },
  }));
  process.env.TEST_CLAUDE_KEY_54 = 'sk-test';
  t.after(() => { delete process.env.TEST_CLAUDE_KEY_54; });

  const session = { id: 's1', title: '测试', providerOverride: 'p2', modelOverride: 'claude-opus-4-6', reasoningOverride: 'medium' };
  const modelCards = [];
  const providerCards = [];
  const providersList = [
    { id: 'p1', name: 'P1', baseUrl: 'https://p1.example', envKey: 'TEST_CLAUDE_KEY_54', model: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6', 'claude-opus-4-6'] },
    { id: 'p2', name: 'P2', baseUrl: 'https://p2.example', envKey: 'TEST_CLAUDE_KEY_54', model: 'claude-opus-4-6', models: ['claude-opus-4-6', 'claude-sonnet-4-6'] },
  ];
  const cmds = createClaudeCommands({
    config: { claudeHome, claudeBotConfig: botConfigPath, workspace: dir, stateDir: dir, larkProfile: 'claude-test' },
    settings: (s) => {
      const bot = JSON.parse(fs.readFileSync(botConfigPath, 'utf8'));
      return {
        provider: s.providerOverride || bot.provider.id,
        model: s.modelOverride || bot.provider.model,
        reasoning: s.reasoningOverride || bot.provider.reasoning,
        permissionMode: 'bypassPermissions',
      };
    },
    botConfiguration: () => JSON.parse(fs.readFileSync(botConfigPath, 'utf8')),
    providers: () => providersList,
    saveSessions: () => {},
    activeJobs: new Map(),
    getChatState: () => ({ currentSessionId: 's1', sessions: [session] }),
    getSession: () => session,
    refreshModels: async (p) => p.models,
    getInteractionFeatures: () => ({
      sendModelControlCard: async (opts) => { modelCards.push(opts); return true; },
      sendProviderControlCard: async (opts) => { providerCards.push(opts); return true; },
    }),
  });

  const event = { chat_id: 'oc_c1', chat_type: 'p2p', message_id: 'om_c1' };
  await cmds.handle(event, { name: '/model', rest: '' }, async () => {});
  assert.equal(modelCards.length, 1);
  assert.equal(modelCards[0].currentModel, 'claude-opus-4-6');

  await cmds.handle(event, { name: '/provider', rest: 'save' }, async () => {});
  assert.equal(providerCards.length, 1);
  const savedAfterZeroArg = JSON.parse(fs.readFileSync(botConfigPath, 'utf8'));
  assert.equal(savedAfterZeroArg.provider.id, 'p2');
  assert.equal(savedAfterZeroArg.provider.reasoning, 'medium');

  await cmds.handle(event, { name: '/provider', rest: 'p1 max' }, async () => {});
  assert.equal(session.providerOverride, 'p1');
  assert.equal(session.reasoningOverride, 'max');
});

test('v0.10.54: Antigravity bridge sends model/provider cards and supports /provider save <id> [effort]', async (t) => {
  const dir = makeTempDir(t, 'cfb-v01054-agy-');
  const botConfigPath = path.join(dir, 'bot.json');
  const catalogPath = path.join(dir, 'antigravity-providers.json');
  fs.writeFileSync(catalogPath, JSON.stringify({
    schemaVersion: 1,
    providers: [
      { id: 'alt-gemini', name: '备用 Gemini', mode: 'gemini-api', baseUrl: 'https://gemini.example', envKey: 'TEST_GEMINI_KEY', model: 'gemini-3-pro', effort: 'medium' },
    ],
  }));
  fs.writeFileSync(botConfigPath, JSON.stringify({
    name: 'agy-test',
    provider: { mode: 'antigravity', id: 'official', name: '官方账号', model: 'gemini-4-neon', reasoning: 'xhigh' },
    antigravity: { permissionMode: 'always-proceed' },
  }));

  const session = { id: 'a1', title: '对话', engine: 'antigravity' };
  const modelCards = [];
  const providerCards = [];
  const bridge = createAntigravityBridge({
    config: {
      workspace: dir,
      stateDir: dir,
      larkProfile: 'agy-test',
      antigravityBotConfig: botConfigPath,
      antigravityDataRoot: dir,
      antigravityHome: dir,
      antigravityAppDataDir: dir,
      antigravityCli: { command: 'agy', argsPrefix: [] },
    },
    getSession: () => session,
    getChatState: () => ({ currentSessionId: 'a1', sessions: [session] }),
    getChats: () => ({}),
    resetSession: () => session,
    saveSessions: () => {},
    sendMarkdown: async () => {},
    activeChildren: new Map(),
    activeJobs: new Map(),
    interactionFeatures: {
      sendModelControlCard: async (opts) => { modelCards.push(opts); return true; },
      sendProviderControlCard: async (opts) => { providerCards.push(opts); return true; },
    },
  });

  const event = { chat_id: 'oc_a1', chat_type: 'p2p', message_id: 'om_a1' };
  await bridge.handleCommand(event, { name: '/model', rest: '' });
  assert.equal(modelCards.length, 1);
  assert.equal(modelCards[0].currentModel, 'gemini-4-neon');
  assert.equal(modelCards[0].currentEffort, 'xhigh');

  await bridge.handleCommand(event, { name: '/provider', rest: 'list' });
  assert.equal(providerCards.length, 1);
  assert.deepEqual(providerCards[0].providers.map((p) => p.id), ['official', 'alt-gemini']);

  await bridge.handleCommand(event, { name: '/provider', rest: 'save alt-gemini high' });
  const saved = JSON.parse(fs.readFileSync(botConfigPath, 'utf8'));
  assert.equal(saved.provider.id, 'alt-gemini');
  assert.equal(saved.provider.model, 'gemini-3-pro');
  assert.equal(saved.provider.reasoning, 'high');
});
