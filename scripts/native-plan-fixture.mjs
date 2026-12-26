// A real command dispatcher, task cards and engine runners. Only Feishu I/O,
// account selection and the engine client factories are supplied by the test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";

const noop = () => {};
const owner = { sender_id: "ou_fixture", chat_id: "oc_fixture", chat_type: "p2p", message_type: "text" };
export function planFixture({ root, cwd, engine, model, bin, env, baseUrl = "http://127.0.0.1:1",
  permissionMode = "", key = randomUUID(), client, getClient = () => client, createClient, warm = true, overrides = {} }) {
  assert.equal(new URL(baseUrl).hostname, "127.0.0.1");
  const envKey = "CFB_FIXTURE_" + randomUUID().replaceAll("-", "");
  process.env[envKey] = key;
  const data = (name, value) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const ttl = warm ? 60_000 : 0;
  const provider = { id: "fixture", name: "local", mode: "gemini-api", auth: "x-api-key", model, baseUrl, envKey };
  data("antigravity-providers.json", { schemaVersion: 1, providers: [provider] });
  const config = { engine, workspace: cwd, stateDir: root, logDir: root, ownerOpenId: owner.sender_id,
    features: { cardButtons: true }, runMode: "app-server", codexSandbox: "read-only", codexApprovalPolicy: "on-request",
    codexHome: env.CODEX_HOME, codexCli: { command: bin }, codexIdleTimeoutMs: 30000,
    claudeProviderId: "fixture", claudeProviderCatalog: data("claude.json", { providers: [provider] }),
    claudeBotConfig: data("claude-bot.json", { provider, claude: { permissionMode } }),
    claudeHome: env.CLAUDE_CONFIG_DIR, claudeCli: { command: bin }, claudeIdleTtlMs: ttl,
    antigravityDataRoot: root, antigravityHome: env.GEMINI_CLI_HOME, antigravityCli: { command: bin },
    antigravityBotConfig: data("antigravity-bot.json", { provider, antigravity: { permissionMode } }),
    antigravityIdleTtlMs: ttl, ...overrides };
  const cards = [], replies = [], queue = [], errors = [], downloaded = [];
  const session = { id: "fixture", engine, messages: [] };
  const selection = { model, provider: "fixture", reasoning: "", permissionMode };
  const reply = async (_, text) => replies.push(text);
  const text = c => { try { return JSON.parse(c).text; } catch { return c; } };
  const isOwnerDm = (chat, e) => chat === owner.chat_id && e?.sender_id === owner.sender_id && e.chat_type === "p2p";
  const activeJobs = new Map(), noopSave = () => {};
  const protocol = createAppServerProtocol({ config, applySessionTurnOverrides: p => p,
    applySessionThreadOverrides: p => ({ ...p, modelProvider: "fixture", model }),
    attachmentPromptBlock: createAttachmentManager().attachmentPromptBlock });
  const rt = { CONFIG: config, getSession: () => session, effectiveSessionSettings: () => selection,
    userTextFromContent: text, activeCodexJobs: activeJobs, activeChildren: new Map(), stoppedJobs: new Set(),
    isOwnerDm, sendText: reply, sendMarkdown: reply, saveSessions: noopSave, log: noop, stats: {},
    eventDispatcher: createEventDispatcher({ chatIdOf: e => e.chat_id, messageIdOf: e => e.message_id }),
    larkJsonWithData: async (_, data) => {
      cards.push(JSON.parse(data.content));
      return { code: 0, data: { message_id: "om_" + randomUUID() } };
    },
    preparedGoalAttachments: e => e.files,
    downloadAllAttachments: async e => { downloaded.push(e.message_id); return e.files; },
    providerSwitcher: { recover: async () => {} }, findCodexProvider: () => ({ id: "fixture", requiresOpenaiAuth: false }),
    codexProviderConfig: { readCodexConfigText: () => "" }, assertReasoningSupported: x => x,
    serviceTierPlanForTurnSettings: () => ({}), shouldRetryWithoutServiceTier: () => false,
    appServerStartParams: protocol.startParams,
    loadCodexThreadResumeInfo: () => ({ resumeable: true }), appServerTurnParams: protocol.turnParams,
    scheduleAppServerThreadMaintenance: noop, updateSessionFailure: noop, formatNumber: String,
    updateSessionThreadStatus: noop, updateSessionTokenUsage: noop, clearSessionFailure: noop, markSessionCompacted: noop, updateSessionGoal: noop,
    appServerPool: { stats: () => ({}), acquire: async () => ({ client: getClient(), ensureInitialized: async () => ({ result: {}, durationMs: 0 }),
      release: async () => {} }) } };
  const state = createRunCardRenderer(rt);
  const opts = { config, createClient, activeJobs, activeChildren: rt.activeChildren, getSession: rt.getSession,
    getChats: () => ({}), getChatState: () => ({ sessions: [session], currentSessionId: session.id }), saveSessions: noopSave, isOwnerDm, userText: text, sendMarkdown: reply, sendText: reply,
    appendText: state.appendRunText, reduceEvent: state.reduceCodexJsonEvent, markPhase: noop,
    ensureDone: state.ensureRunDone, markInterrupted: state.markRunInterrupted, markError: state.markRunError, log: noop };
  const bridge = engine === "claude" ? createClaudeBridge(opts) : engine === "antigravity" ? createAntigravityBridge(opts) : null;
  if (bridge) {
    rt[engine + "Bridge"] = bridge;
    rt.effectiveSessionSettings = bridge.settings;
  }
  Object.assign(rt, state);
  const runner = createCodexRunner(rt);
  rt.resultTextFromState = runner.resultTextFromState;
  rt.answerCodexPrompt = runner.answerCodexPrompt;
  rt.runCodex = async (...args) => {
    try { return await runner.runCodex(...args); }
    catch (error) { errors.push(error); throw error; }
  };
  const tasks = createTaskInteractions(rt, {
    sendAnchor: async () => ({ chatId: owner.chat_id, messageId: "om_" + randomUUID() }),
    enqueueSynthetic: options => queue.push(buildSyntheticEvent(options)),
  });
  const event = body => ({ ...owner, message_id: "om_" + randomUUID(), content: JSON.stringify({ text: body }) });
  async function command(body, files = []) {
    const e = event(body);
    if (files.length) {
      if (files[0].messageId) e.message_id = files[0].messageId;
      e.files = files.map(file => ({ ...file, messageId: e.message_id }));
      e.message_type = "post";
      e.content = JSON.stringify({ text: body, image_key: "img_fixture" });
    }
    return tasks.handleCommand(e, parseCommand(body, { engine }));
  }
  async function run(e) {
    if (e.planInputId) {
      e.attachments = await tasks.takePlanFiles(e);
      assert.deepEqual(e.attachments, []);
      assert.ok(tasks.matches(e, session));
    }
    const s = rt.createRunState(session, e, text(e.content));
    tasks.prepareRun(s);
    return rt.runCodex(e, session, s, noop, { sessionUpdatedAtBeforeTurn: session.updatedAt });
  }
  function token() {
    return JSON.stringify(cards.at(-1) ?? null).match(/"action":"plan_ok","arg":"([a-f0-9]+)"/)?.[1];
  }
  async function close() {
    tasks.dispose();
    await bridge?.close();
    delete process.env[envKey];
  }
  return { rt, tasks, session, selection, queue, cards, errors, replies, downloaded, command, run, token, close, event, bridge };
}
