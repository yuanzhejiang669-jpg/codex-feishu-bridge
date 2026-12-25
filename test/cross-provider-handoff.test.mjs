import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  antigravityTranscriptPath,
  buildCrossProviderHandoff,
  handoffMessages,
  extractPlainTurnsFromAntigravityTranscript,
  extractPlainTurnsFromClaudeTranscript,
  extractPlainTurnsFromCodexRollout,
  findClaudeTranscriptFile,
  isCrossProviderHistoryIncompatibleError,
  normalizeNativeLineage,
  normalizePendingProviderHandoff,
  prependProviderHandoff,
} from '../src/providers/context-handoff.mjs';
import { classifyCodexFailure } from '../src/logging/errors.mjs';
import { createSharedClaudeSessionStore } from '../src/claude/shared-sessions.mjs';
import { createClaudeBridge } from '../src/claude/bridge-runner.mjs';
import { createAntigravityBridge } from '../src/antigravity/bridge-runner.mjs';
import { createSessionInventory } from '../src/sessions/inventory.mjs';

test('current and failed requests are absent from handoffs, equal past messages remain', () => {
  const inventory = createSessionInventory({ CONFIG: {}, saveSessions() {} });
  const session = inventory.createSessionData('handoff');
  const accept = inventory.appendHistory(session, 'user', 'repeat', { awaitAcceptance: true });
  assert.equal(buildCrossProviderHandoff(session), null);
  accept();
  inventory.appendHistory(session, 'assistant', 'returned');
  inventory.appendHistory(session, 'user', 'never sent', { awaitAcceptance: true });
  const acceptNext = inventory.appendHistory(session, 'user', 'repeat', { awaitAcceptance: true });
  const afterRestart = inventory.normalizeSessionData(JSON.parse(JSON.stringify(session)));
  assert.equal(handoffMessages(afterRestart).length, 2);
  const payload = prependProviderHandoff('repeat', buildCrossProviderHandoff(afterRestart));
  assert.equal(payload.match(/repeat/g).length, 2);
  assert.doesNotMatch(payload, /never sent/);
  acceptNext();
  assert.equal(handoffMessages(session).length, 3);
  const legacy = normalizePendingProviderHandoff({ text: '[跨渠道会话上下文承接]\n本飞书会话刚从渠道 old (local@example.test) 切换至 new。\n以下为切换前的历史纯文本对话摘录。\n[用户]\n原文' });
  assert.doesNotMatch(legacy.text, /local@example/);
  assert.ok(legacy.text.endsWith('[用户]\n原文'));
});

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('context-handoff builds clean plain-text handoff, preserves initialGoal, and leaves blank sessions untouched', () => {
  assert.equal(buildCrossProviderHandoff({ messages: [], fromProvider: 'a', toProvider: 'b' }), null);
  assert.equal(prependProviderHandoff('  keep spacing  ', null), '  keep spacing  ');

  const messages = [];
  for (let i = 1; i <= 45; i += 1) {
    messages.push({ role: i % 2 ? 'user' : 'assistant', content: `turn-${i}-payload`, at: i });
  }
  const handoff = buildCrossProviderHandoff({
    messages,
    initialGoal: 'Build the v0.10.36 upgrade cleanly',
    fromProvider: 'codexes-api',
    toProvider: 'openai',
    toAccount: 'openai-demo@example.com',
    sourceNativeId: 'thread-old',
    maxMessages: 10,
    maxChars: 4000,
  });
  assert.ok(handoff);
  assert.equal(handoff.sourceKind, 'session-messages');
  assert.equal(handoff.fromProvider, 'codexes-api');
  assert.equal(handoff.toAccount, 'openai-demo@example.com');
  assert.doesNotMatch(handoff.text, /codexes-api|openai-demo@example\.com|工具权限与会话目标保持不变/);
  assert.match(handoff.text, /Build the v0\.10\.36 upgrade cleanly/);
  assert.match(handoff.text, /turn-45-payload/);
  assert.doesNotMatch(handoff.text, /turn-5-payload/);

  const combined = prependProviderHandoff('continue now', handoff);
  assert.ok(combined.startsWith('[跨渠道会话上下文承接]'));
  assert.ok(combined.endsWith('\n\ncontinue now'));
});

test('native transcript extractors strip IDs, encrypted thinking signatures, and boilerplate across all 3 engines', (t) => {
  const dir = makeTempDir(t, 'cfb-handoff-extract-');

  // 1. Codex rollout JSONL
  const rolloutPath = path.join(dir, 'rollout-1.jsonl');
  fs.writeFileSync(rolloutPath, [
    JSON.stringify({ type: 'response_item', payload: { id: 'rs_ext_1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>skip</environment_context>' }] } }),
    JSON.stringify({ type: 'response_item', payload: { id: 'rs_ext_2', type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Explain proxy behavior' }] } }),
    JSON.stringify({ type: 'response_item', payload: { id: 'rs_reason_1', type: 'reasoning', encrypted_content: 'SECRET_ENC_BLOB' } }),
    JSON.stringify({ type: 'response_item', payload: { id: 'rs_ext_3', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Node 24 needs NODE_USE_ENV_PROXY=1 at startup.' }] } }),
  ].join('\n'));
  const codexTurns = extractPlainTurnsFromCodexRollout(rolloutPath);
  assert.deepEqual(codexTurns, [
    { role: 'user', content: 'Explain proxy behavior' },
    { role: 'assistant', content: 'Node 24 needs NODE_USE_ENV_PROXY=1 at startup.' },
  ]);

  // 2. Claude JSONL
  const claudeHome = path.join(dir, 'claude-home');
  const claudeSessionId = '11111111-1111-4111-8111-111111111111';
  const claudeFile = path.join(claudeHome, 'projects', 'proj-a', `${claudeSessionId}.jsonl`);
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
  fs.writeFileSync(claudeFile, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Audit claude handoff' }] } }),
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'secret chain', signature: 'ENC_SIG_SHOULD_NOT_APPEAR' },
          { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} },
          { type: 'text', text: 'Claude handoff strips thinking signatures.' },
        ],
      },
    }),
  ].join('\n'));
  assert.equal(findClaudeTranscriptFile(claudeHome, claudeSessionId), claudeFile);
  const claudeTurns = extractPlainTurnsFromClaudeTranscript(claudeFile);
  assert.deepEqual(claudeTurns, [
    { role: 'user', content: 'Audit claude handoff' },
    { role: 'assistant', content: 'Claude handoff strips thinking signatures.' },
  ]);
  assert.equal(JSON.stringify(claudeTurns).includes('ENC_SIG_SHOULD_NOT_APPEAR'), false);

  // 3. Antigravity transcript.jsonl
  const agHome = path.join(dir, 'ag-home');
  const agId = '22222222-2222-4222-8222-222222222222';
  const agFile = antigravityTranscriptPath({ geminiDir: agHome, appDataDir: 'antigravity', conversationId: agId });
  fs.mkdirSync(path.dirname(agFile), { recursive: true });
  fs.writeFileSync(agFile, [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nFix Antigravity switch\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ts</ADDITIONAL_METADATA>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', thinking: 'internal thought', tool_calls: [{ name: 'read_file' }] }),
    JSON.stringify({ type: 'GENERIC', content: 'giant raw tool output' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', thinking: 'internal thought 2', content: 'Antigravity switch unlocked cleanly.' }),
  ].join('\n'));
  const agTurns = extractPlainTurnsFromAntigravityTranscript(agFile);
  assert.deepEqual(agTurns, [
    { role: 'user', content: 'Fix Antigravity switch' },
    { role: 'assistant', content: 'Antigravity switch unlocked cleanly.' },
  ]);

  // Fallback build uses native transcript when session.messages is empty (sidebar-imported sessions)
  const sidebarHandoff = buildCrossProviderHandoff({
    messages: [],
    fallbackTurns: agTurns,
    fromProvider: 'official',
    toProvider: 'gemini-custom',
    sourceNativeId: agId,
  });
  assert.ok(sidebarHandoff);
  assert.equal(sidebarHandoff.sourceKind, 'native-transcript');
  assert.match(sidebarHandoff.text, /Fix Antigravity switch/);
  assert.match(sidebarHandoff.text, /Antigravity switch unlocked cleanly/);
});

test('error classifier categorizes cross-provider 400 item ID and thinking signature mismatches', () => {
  const openaiErr = new Error('HTTP 400 Bad Request: This request does not support user-supplied input item IDs.');
  const classifiedOpenai = classifyCodexFailure(openaiErr);
  assert.equal(classifiedOpenai.kind, 'cross_provider_history_incompatible');
  assert.equal(classifiedOpenai.recoverable, true);
  assert.equal(isCrossProviderHistoryIncompatibleError(openaiErr), true);

  const claudeErr = new Error('API Error: 400 Invalid `signature` in `thinking` block');
  const classifiedClaude = classifyCodexFailure(claudeErr);
  assert.equal(classifiedClaude.kind, 'cross_provider_history_incompatible');
  assert.equal(isCrossProviderHistoryIncompatibleError(claudeErr), true);
});

test('shared-sessions allows migrating homeField during cross-provider unbind and preserves new whitelist fields', (t) => {
  const dir = makeTempDir(t, 'cfb-shared-handoff-');
  const desktopGemini = path.join(dir, 'desktop-gemini');
  const botHome = path.join(dir, 'bot-ag-home');
  const sharedRoot = path.join(dir, 'antigravity-shared-sessions');
  const stateDir = path.join(dir, 'instances', 'ag-1', 'state');
  fs.mkdirSync(desktopGemini, { recursive: true });
  fs.mkdirSync(botHome, { recursive: true });
  fs.mkdirSync(sharedRoot, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const inventory = createSessionInventory({
    CONFIG: { engine: 'antigravity' },
    acceptedEfforts: new Set(['low', 'medium', 'high', 'xhigh', 'max']),
    mapReasoningEffort: (v) => v,
    log: () => {},
    lockPath: path.join(stateDir, 'lock'),
    sessionsPath: path.join(stateDir, 'sessions.json'),
    saveSessions: () => {},
    codexProviderConfig: { resolveCodexConfigValue: () => '' },
    effectiveSessionSettings: () => ({}),
  });
  const store = createSharedClaudeSessionStore({
    config: {
      engine: 'antigravity',
      larkProfile: 'ag-1',
      workspace: dir,
      stateDir,
      antigravityHome: botHome,
      antigravityDesktopGeminiDir: desktopGemini,
      antigravitySharedSessionsRoot: sharedRoot,
    },
    sessionsPath: path.join(stateDir, 'sessions.json'),
    createSessionData: (title) => inventory.normalizeSessionData({ title, engine: 'antigravity' }),
    normalizeSessionData: inventory.normalizeSessionData,
    sources: [],
  });

  const session = store.getSession('chat-1');
  session.antigravityHome = desktopGemini;
  session.antigravityAppDataDir = 'antigravity';
  session.antigravitySessionId = '33333333-3333-4333-8333-333333333333';
  session.antigravitySourceId = 'official';
  store.saveSessions();

  // Simulate cross-provider unbind from Desktop sidebar home to botHome in a single save
  session.antigravitySessionLineage = [{ sessionId: '33333333-3333-4333-8333-333333333333', provider: 'official', home: desktopGemini, appDataDir: 'antigravity', at: Date.now() }];
  session.antigravitySessionId = '';
  session.antigravitySourceId = 'gemini-custom';
  session.antigravityHome = botHome;
  session.antigravityAppDataDir = 'antigravity-api-gemini-custom';
  session.pendingProviderHandoff = buildCrossProviderHandoff({
    messages: [{ role: 'user', content: 'sidebar task' }, { role: 'assistant', content: 'sidebar result' }],
    fromProvider: 'official',
    toProvider: 'gemini-custom',
    sourceNativeId: '33333333-3333-4333-8333-333333333333',
    sourceHome: desktopGemini,
    sourceAppDataDir: 'antigravity',
  });
  store.saveSessions();

  const reloaded = store.getSession('chat-1');
  assert.equal(reloaded.antigravitySessionId, '');
  assert.equal(reloaded.antigravityHome, botHome);
  assert.equal(reloaded.antigravityAppDataDir, 'antigravity-api-gemini-custom');
  assert.equal(normalizeNativeLineage(reloaded.antigravitySessionLineage).length, 1);
  assert.ok(normalizePendingProviderHandoff(reloaded.pendingProviderHandoff));
  assert.match(reloaded.pendingProviderHandoff.text, /sidebar result/);
});

test('Claude bridge performs clean cross-provider handoff, A->B->A restore, /list lineage collapse, and no implicit replay after a signature error', async (t) => {
  const dir = makeTempDir(t, 'cfb-claude-handoff-');
  const claudeHome = path.join(dir, 'claude-home');
  const desktopHome = path.join(dir, 'desktop-claude');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(claudeHome, { recursive: true });
  fs.mkdirSync(path.join(desktopHome, 'projects', 'p1'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const catalogFile = path.join(dir, 'claude-providers.json');
  fs.writeFileSync(catalogFile, JSON.stringify({
    providers: [
      { id: 'prov-a', name: 'Provider A', baseUrl: 'https://a.example', envKey: 'TEST_CLAUDE_A', model: 'claude-a', models: ['claude-a'], effort: 'high' },
      { id: 'prov-b', name: 'Provider B', baseUrl: 'https://b.example', envKey: 'TEST_CLAUDE_B', model: 'claude-b', models: ['claude-b'], effort: 'high' },
      { id: 'prov-c', name: 'Provider C', baseUrl: 'https://c.example', envKey: 'TEST_CLAUDE_C', model: 'claude-c', models: ['claude-c'], effort: 'high' },
    ],
  }));
  process.env.TEST_CLAUDE_A = 'key-a';
  process.env.TEST_CLAUDE_B = 'key-b';
  process.env.TEST_CLAUDE_C = 'key-c';
  t.after(() => {
    delete process.env.TEST_CLAUDE_A;
    delete process.env.TEST_CLAUDE_B;
    delete process.env.TEST_CLAUDE_C;
  });

  const oldNativeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  fs.writeFileSync(
    path.join(desktopHome, 'projects', 'p1', `${oldNativeId}.jsonl`),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'old topic' } }) + '\n',
  );

  const session = {
    id: 's1',
    title: 'Claude Session',
    engine: 'claude',
    claudeSessionId: oldNativeId,
    claudeSessionProvider: 'prov-a',
    claudeSessionLineage: [],
    providerOverride: 'prov-a',
    messages: [
      { role: 'user', content: 'Alpha goal', at: 1 },
      { role: 'assistant', content: 'Alpha conclusion', at: 2 },
    ],
  };
  const chat = { currentSessionId: 's1', sessions: [session] };
  const replies = [];
  const clientCalls = [];
  let failOnceWithSignature = false;

  const bridge = createClaudeBridge({
    config: {
      engine: 'claude',
      larkProfile: 'claude-1',
      workspace: dir,
      stateDir,
      claudeHome,
      claudeDesktopHome: desktopHome,
      claudeProviderCatalog: catalogFile,
      claudeProviderId: 'prov-a',
      claudeCli: { command: 'claude' },
      claudeIdleTtlMs: 0,
      ownerOpenId: 'ou_owner',
      disableMcp: true,
    },
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ 'chat-1': chat }),
    resetSession: () => session,
    saveSessions: () => {},
    userText: (c) => String(c || ''),
    sendText: async () => {},
    sendMarkdown: async (_c, text) => replies.push(text),
    activeChildren: new Map(),
    activeJobs: new Map(),
    appendText: () => {},
    reduceEvent: () => {},
    markPhase: () => {},
    ensureDone: () => {},
    markInterrupted: () => {},
    markError: () => {},
    terminateProcessTree: () => {},
    log: () => {},
    queueSummary: () => '无',
    probeCapabilitiesImpl: async () => ({ ok: false, models: [], modelCapabilities: {} }),
    createClient: (opts) => ({
      run: async (payload) => {
        clientCalls.push({ opts, payload });
        if (failOnceWithSignature) {
          failOnceWithSignature = false;
          throw new Error('API Error: 400 Invalid `signature` in `thinking` block');
        }
        opts.onSession?.(opts.sessionId);
        return { result: 'ok-reply' };
      },
    }),
  });

  const baseEvent = { chat_id: 'chat-1', chat_type: 'p2p', sender_id: 'ou_owner', message_id: 'm1' };

  // 1. Switch prov-a -> prov-b -> prov-c before speaking (preserves A context, targets C)
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'prov-b --model claude-b' });
  assert.equal(session.claudeSessionId, '');
  assert.ok(session.pendingProviderHandoff);
  assert.equal(session.pendingProviderHandoff.fromProvider, 'prov-a');
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'prov-c --model claude-c' });
  assert.equal(session.pendingProviderHandoff.fromProvider, 'prov-a');
  assert.equal(session.pendingProviderHandoff.toProvider, 'prov-c');

  // 2. Switch back prov-c -> prov-a before speaking (lossless restore)
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'prov-a --model claude-a' });
  assert.equal(session.claudeSessionId, oldNativeId);
  assert.equal(session.pendingProviderHandoff, null);
  assert.match(replies.at(-1), /恢复原生会话绑定.*续接确认/);

  // 3. Switch prov-a -> prov-b and send a real turn -> resume:false + handoff injected, then consumed
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'prov-b --model claude-b' });
  assert.equal(session.claudeSessionId, '');
  assert.equal(session.claudeSessionLineage.length, 1);

  // /list all must NOT duplicate the archived oldNativeId from desktopHome
  await bridge.handleCommand(baseEvent, { name: '/list', rest: 'all' });
  assert.equal(replies.at(-1).includes(oldNativeId), false);

  await bridge.run({ ...baseEvent, content: 'Next question on B' }, session, null, null);
  assert.equal(clientCalls.length, 1);
  assert.equal(clientCalls[0].opts.resume, false);
  assert.match(clientCalls[0].payload[0].text, /Alpha conclusion/);
  assert.match(clientCalls[0].payload[0].text, /Next question on B/);
  assert.equal(session.pendingProviderHandoff, null);
  assert.equal(session.claudeSessionProvider, 'prov-b');
  assert.ok(session.claudeSessionId);

  // 4. A post-dispatch signature error cannot justify re-running a task in another session.
  failOnceWithSignature = true;
  const previousBId = session.claudeSessionId;
  await assert.rejects(bridge.run({ ...baseEvent, content: 'Retry after signature error' }, session, null, null),
    /Invalid .signature/);
  assert.equal(clientCalls.length, 2);
  assert.equal(clientCalls[1].opts.resume, true);
  assert.equal(session.claudeSessionId, previousBId);
  const recovered = await bridge.run({ ...baseEvent, message_id: 'm3', content: 'explicit follow-up' }, session, null, null);
  assert.equal(recovered.text, 'ok-reply');
  assert.equal(clientCalls.length, 3);
  assert.equal(clientCalls[2].opts.resume, true);
  assert.equal(session.claudeSessionId, previousBId);
  assert.equal(clientCalls[2].payload[0].text, 'explicit follow-up');
});

test('Antigravity bridge allows mid-session /provider switching with transcript fallback, A->B->A restore, and /list collapse', async (t) => {
  const dir = makeTempDir(t, 'cfb-ag-handoff-');
  const agHome = path.join(dir, 'ag-home');
  const desktopGemini = path.join(dir, 'desktop-gemini');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(agHome, { recursive: true });
  fs.mkdirSync(desktopGemini, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const catalogFile = path.join(dir, 'antigravity-providers.json');
  fs.writeFileSync(catalogFile, JSON.stringify({
    schemaVersion: 1,
    providers: [
      { id: 'gemini-api-1', name: 'Gemini API', mode: 'gemini-api', baseUrl: 'https://gemini.example', envKey: 'TEST_AG_KEY', model: 'gemini-3-pro' },
    ],
  }));
  process.env.TEST_AG_KEY = 'ag-secret';
  t.after(() => { delete process.env.TEST_AG_KEY; });

  const oldConvId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const transcriptFile = antigravityTranscriptPath({ geminiDir: desktopGemini, appDataDir: 'antigravity', conversationId: oldConvId });
  fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
  fs.writeFileSync(transcriptFile, [
    JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nDesktop sidebar question\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Desktop sidebar answer' }),
  ].join('\n'));

  const session = {
    id: 'ag-s1',
    title: 'AG Session',
    engine: 'antigravity',
    antigravitySessionId: oldConvId,
    antigravitySourceId: 'official',
    antigravityHome: desktopGemini,
    antigravityAppDataDir: 'antigravity',
    antigravitySessionLineage: [],
    messages: [], // Empty messages (sidebar-imported conversation)
  };
  const chat = { currentSessionId: 'ag-s1', sessions: [session] };
  const replies = [];
  const promptCalls = [];
  const openCalls = [];

  const bridge = createAntigravityBridge({
    config: {
      engine: 'antigravity',
      larkProfile: 'ag-1',
      workspace: dir,
      stateDir,
      logDir: stateDir,
      antigravityHome: agHome,
      antigravityDesktopGeminiDir: desktopGemini,
      antigravityDataRoot: dir,
      antigravityCli: { command: 'agy' },
      antigravityIdleTtlMs: 0,
      ownerOpenId: 'ou_owner',
      disableMcp: true,
    },
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ 'chat-1': chat }),
    resetSession: () => session,
    saveSessions: () => {},
    userText: (c) => String(c || ''),
    sendText: async () => {},
    sendMarkdown: async (_c, text) => replies.push(text),
    activeChildren: new Map(),
    activeJobs: new Map(),
    appendText: () => {},
    reduceEvent: () => {},
    markPhase: () => {},
    ensureDone: () => {},
    markInterrupted: () => {},
    markError: () => {},
    log: () => {},
    createClient: () => ({
      closed: false,
      stopped: false,
      runtime: { agentInfo: { version: '1.0.0' } },
      openSession: async (opts) => {
        openCalls.push(opts);
        return { sessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', models: {}, configOptions: [], modes: {} };
      },
      prompt: async (input) => {
        promptCalls.push(input);
        return { text: 'ag-ok' };
      },
      close: async () => {},
    }),
  });

  const baseEvent = { chat_id: 'chat-1', chat_type: 'p2p', sender_id: 'ou_owner', message_id: 'm1' };

  // 1. Mid-session /provider switch is no longer blocked; falls back to transcript.jsonl and migrates home/appDataDir
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'gemini-api-1' });
  assert.equal(session.antigravitySessionId, '');
  assert.equal(session.antigravitySourceId, 'gemini-api-1');
  assert.equal(session.antigravityHome, agHome);
  assert.equal(session.antigravityAppDataDir, 'antigravity-api-gemini-api-1');
  assert.equal(session.antigravitySessionLineage.length, 1);
  assert.ok(session.pendingProviderHandoff);
  assert.equal(session.pendingProviderHandoff.sourceKind, 'native-transcript');
  assert.match(session.pendingProviderHandoff.text, /Desktop sidebar answer/);
  assert.match(replies.at(-1), /跨渠道上下文承接/);

  // 2. Switching back to official before speaking restores original native session + desktop home/appDataDir
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'official' });
  assert.equal(session.antigravitySessionId, oldConvId);
  assert.equal(session.antigravityHome, desktopGemini);
  assert.equal(session.antigravityAppDataDir, 'antigravity');
  assert.equal(session.pendingProviderHandoff, null);
  assert.match(replies.at(-1), /恢复原生会话绑定.*续接确认/);

  // 3. Switch to gemini-api-1 again and send a turn -> opens clean session (sessionId === '') and injects handoff once
  await bridge.handleCommand(baseEvent, { name: '/provider', rest: 'gemini-api-1' });
  const res = await bridge.run({ ...baseEvent, content: 'Continue on Gemini API' }, session, null, null);
  assert.equal(res.text, 'ag-ok');
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].sessionId, '');
  assert.equal(promptCalls.length, 1);
  assert.match(promptCalls[0][0].text, /Desktop sidebar answer/);
  assert.match(promptCalls[0][0].text, /Continue on Gemini API/);
  assert.equal(session.pendingProviderHandoff, null);
  assert.equal(session.antigravitySessionId, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
});
