#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import agentEngine from "./src/agents/engine.cjs";
import { createClaudeBridge } from "./src/claude/bridge-runner.mjs";
import { createAntigravityBridge } from "./src/antigravity/bridge-runner.mjs";
import { fileURLToPath } from "node:url";
import {
  applyDefaultLarkCliRuntimeEnv,
  nativeRunOptions,
  parseDurationMs,
  parseEventKeys,
  parseToolEnv,
  resolveDefaultDataRoot,
  resolveDefaultTools,
  resolveLarkEventLockScope,
  resolveLarkProfileHome,
  withLarkProfile,
} from "./src/config/env.mjs";
import { sameResolvedPath } from "./src/config/paths.mjs";
import {
  chatIdOf,
  deliveryKey,
  eventIdOf,
  isRecallEvent,
  messageIdOf,
} from "./src/feishu/events.mjs";
import { createLarkClient } from "./src/feishu/lark-cli.mjs";
import { canSkipMessageEnrich } from "./src/feishu/message-enrich.mjs";
import {
  parseEventCommand,
  prepareCardEvent,
} from "./src/feishu/card-content.mjs";
import { recordNativeProgress } from "./src/runtime/native-progress.mjs";
import { deliverTerminalCard } from "./src/feishu/cards/terminal-delivery.mjs";
import { createManagedCardClass, observeRunText } from "./src/feishu/cards/managed-card.mjs";
import { createFormulaImageService, simplifySimpleFormulasInMarkdown } from "./src/feishu/cards/formula-renderer.mjs";
import {
  idempotencyKey,
  markdown,
  splitText,
  truncateCardText,
  wrapCodeBlock,
} from "./src/feishu/cards/primitives.mjs";
import { discardDownloads } from "./src/attachments/download-path.mjs";
import { createPendingAttachmentStore } from "./src/attachments/pending.mjs";
import { createAttachmentIntake } from "./src/attachments/intake.mjs";
import { createLogger } from "./src/logging/logger.mjs";
import { registerInjectedSecrets, redactSecrets } from "./src/logging/secret-values.mjs";
import { createServiceTierPolicy } from "./src/config/service-tier.mjs";
import openaiAccounts from "./src/codex/openai-accounts.cjs";
import { createAppServerPool } from "./src/codex/app-server-pool.mjs";
import { createAppServerProtocol } from "./src/codex/app-server-protocol.mjs";
import { createVerifiedModelStore } from "./src/providers/verified-models.mjs";
import { createProviderSwitchController } from "./src/providers/session-switch.mjs";
import { createCodexProviderConfig } from "./src/providers/codex-config.mjs";
import { createActiveRunStore } from "./src/runtime/active-runs.mjs";
import { isPlanExecution } from "./src/runtime/native-plan.mjs";
import { createEventDispatcher } from "./src/runtime/event-dispatcher.mjs";
import { createEventReplayGuard } from "./src/runtime/event-replay-guard.mjs";
import { createProcessRunner } from "./src/runtime/process-runner.mjs";
import bridgeProcessIdentity from "./src/runtime/bridge-process-identity.cjs";
import { createRecalledMessageStore } from "./src/runtime/recalled-messages.mjs";
import { createSingleInstanceLock } from "./src/runtime/single-instance-lock.mjs";
import { markRunPhase } from "./src/runtime/run-activity.mjs";
import { createSeenEventsStore } from "./src/runtime/seen-events.mjs";
import {
  createChatCommandQueue,
  hasSteerSelection,
  registerPendingSteerOnEnqueue,
} from "./src/runtime/steer-generation.mjs";
import { createSessionStore } from "./src/sessions/store.mjs";
import { createSharedClaudeSessionStore } from "./src/claude/shared-sessions.mjs";
import {
  OWNER_OPEN_ID_PATTERN,
  OWNER_UNION_ID_PATTERN,
  buildAccessContext,
  extractScopeFromEvent,
  isOwnerDmContext,
  readPrimaryOwnerRecord,
  upgradePrimaryOwnerUnionId,
} from "./src/sessions/access-control.mjs";
import { findDeepKey } from "./src/utils/json.mjs";
import {
  classifyCodexFailure,
  errorText,
  failureShortText,
  inputReceipt,
} from "./src/logging/errors.mjs";
import modelReasoning from "./src/config/model-reasoning.cjs";
import { createAttachmentManager } from "./src/feishu/attachments.mjs";
import { createCodexSidebarSync } from "./src/codex/sidebar-sync.mjs";
import { createSessionInventory } from "./src/sessions/inventory.mjs";
import { createRunCardRenderer } from "./src/feishu/cards/run-card.mjs";
import { createCodexRunner } from "./src/codex/runner.mjs";
import { createCommandRouter } from "./src/commands/router.mjs";
import { LEVEL_A_COMMANDS, needsEngineQueue } from "./src/commands/parser.mjs";
import { createBridgeLifecycle } from "./src/runtime/lifecycle.mjs";
import { applyFeatureConfig, createInteractionFeatures } from "./src/runtime/interaction-features.mjs";

function safeRelativePath(value, fallback) {
  const raw = String(value || "").trim().replace(/\\/g, "/");
  if (!raw || path.isAbsolute(raw) || raw.split("/").includes("..")) return fallback;
  return raw.replace(/^\/+/, "") || fallback;
}

const { acceptedEfforts, capabilityOutcomeLines, loadRegistry: loadReasoningRegistry, mapReasoningEffort, reviewStatus: reasoningReviewStatus } = modelReasoning;

const ROOT = path.dirname(fileURLToPath(import.meta.url));
applyDefaultLarkCliRuntimeEnv(process.env);
const DEFAULT_TOOLS = resolveDefaultTools();
const DEFAULT_DATA_ROOT = resolveDefaultDataRoot();
const LARK_PROFILE = String(process.env.CODEX_FEISHU_LARK_PROFILE || process.env.LARK_CLI_PROFILE || "").trim();
const LARK_PROFILE_HOME = resolveLarkProfileHome(process.env);
const EVENT_KEYS = parseEventKeys(process.env.CODEX_FEISHU_EVENT_KEYS || process.env.CODEX_FEISHU_EVENT_KEY || "im.message.receive_v1");
const CODEX_HOME_PATH = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
const CONFIGURED_DESKTOP_CODEX_HOME = String(process.env.CODEX_FEISHU_DESKTOP_CODEX_HOME || "").trim();
const DESKTOP_CODEX_HOME_PATH = CONFIGURED_DESKTOP_CODEX_HOME
  && sameResolvedPath(CONFIGURED_DESKTOP_CODEX_HOME, CODEX_HOME_PATH)
  ? CODEX_HOME_PATH
  : "";

const CONFIG = {
  engine: agentEngine.normalizeEngine(process.env.CODEX_FEISHU_ENGINE),
  antigravityCli: parseToolEnv('ANTIGRAVITY_CLI_BIN', { command: process.platform === 'win32' ? 'agy.exe' : 'agy', argsPrefix: [] }),
  antigravityHome: process.env.ANTIGRAVITY_CONFIG_DIR || path.join(os.homedir(), '.gemini'),
  antigravityDesktopGeminiDir: (() => {
    const raw = process.env.ANTIGRAVITY_DESKTOP_GEMINI_DIR;
    if (raw !== undefined) return String(raw).trim();
    const candidate = path.join(os.homedir(), '.gemini');
    return fs.existsSync(path.join(candidate, 'antigravity', 'conversation_summaries.db')) ? candidate : '';
  })(),
  antigravityDataRoot: process.env.ANTIGRAVITY_BRIDGE_DATA_ROOT || path.join(os.homedir(), '.antigravity-feishu'),
  antigravityBotConfig: process.env.ANTIGRAVITY_BOT_CONFIG || '',
  antigravityMcpConfig: process.env.ANTIGRAVITY_MCP_CONFIG || '',
  antigravityToolsRoot: process.env.ANTIGRAVITY_TOOLS_ROOT || '',
  antigravitySharedSessionsRoot: process.env.ANTIGRAVITY_SHARED_SESSIONS_ROOT || '',
  claudeCli: parseToolEnv('CLAUDE_CLI_BIN', { command: process.platform === 'win32' ? 'claude.exe' : 'claude', argsPrefix: [] }),
  claudeHome: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  claudeDesktopHome: (() => {
    const raw = process.env.CLAUDE_DESKTOP_HOME;
    if (raw !== undefined) return String(raw).trim();
    const candidate = path.join(os.homedir(), '.claude');
    return fs.existsSync(candidate) ? candidate : '';
  })(),
  claudeProviderCatalog: process.env.CLAUDE_FEISHU_PROVIDER_CATALOG || '',
  claudeAccountsRoot: process.env.CLAUDE_FEISHU_ACCOUNTS_ROOT
    || (process.env.CLAUDE_FEISHU_TOOLS_ROOT ? path.join(path.dirname(process.env.CLAUDE_FEISHU_TOOLS_ROOT), 'claude-accounts') : '')
    || (process.env.CLAUDE_FEISHU_PROVIDER_CATALOG ? path.join(path.dirname(process.env.CLAUDE_FEISHU_PROVIDER_CATALOG), 'claude-accounts') : ''),
  claudeProviderId: process.env.CLAUDE_FEISHU_PROVIDER_ID || '',
  claudeBotConfig: process.env.CLAUDE_FEISHU_BOT_CONFIG || '',
  claudePermissionMode: process.env.CLAUDE_FEISHU_PERMISSION_MODE || '',
  claudeToolsRoot: process.env.CLAUDE_FEISHU_TOOLS_ROOT || '',
  claudeSharedSessionsRoot: process.env.CLAUDE_FEISHU_SHARED_SESSIONS_ROOT
    || (process.env.CODEX_FEISHU_ENGINE === 'claude' && process.env.CLAUDE_FEISHU_TOOLS_ROOT
      ? path.join(path.dirname(process.env.CLAUDE_FEISHU_TOOLS_ROOT), 'claude-shared-sessions') : ''),
  workspace: process.env.CODEX_FEISHU_WORKSPACE || process.cwd(),
  eventKeys: EVENT_KEYS,
  eventKey: EVENT_KEYS[0] || "im.message.receive_v1",
  larkProfile: LARK_PROFILE,
  larkProfileHome: LARK_PROFILE_HOME,
  ownerOpenId: String(process.env.CODEX_FEISHU_OWNER_OPEN_ID || "").trim(),
  ownerUnionId: String(process.env.CODEX_FEISHU_OWNER_UNION_ID || "").trim(),
  ownerFile: String(process.env.CODEX_FEISHU_OWNER_FILE || "").trim(),
  larkCli: withLarkProfile(parseToolEnv("LARK_CLI_BIN", DEFAULT_TOOLS.larkCli), LARK_PROFILE),
  codexCli: parseToolEnv("CODEX_CLI_BIN", DEFAULT_TOOLS.codexCli),
  ...nativeRunOptions(),
  appServerIdleTtlMs: parseDurationMs(process.env.CODEX_FEISHU_APP_SERVER_IDLE_TTL_MS, 30 * 60_000),
  antigravityIdleTtlMs: parseDurationMs(process.env.ANTIGRAVITY_IDLE_TTL_MS, 30 * 60_000),
  antigravityErrorStallMs: parseDurationMs(process.env.CODEX_FEISHU_ANTIGRAVITY_ERROR_STALL_MS, 0),
  claudeIdleTtlMs: parseDurationMs(process.env.CLAUDE_IDLE_TTL_MS, 30 * 60_000),
  maxReplyChars: Number(process.env.CODEX_FEISHU_MAX_REPLY_CHARS || "6000"),
  listLimit: Number(process.env.CODEX_FEISHU_LIST_LIMIT || "100"),
  useCards: (process.env.CODEX_FEISHU_CARD_MODE || "1") !== "0",
  cardThrottleMs: Number(process.env.CODEX_FEISHU_CARD_THROTTLE_MS || "400"),
  cardHeartbeatMs: parseDurationMs(process.env.CODEX_FEISHU_CARD_HEARTBEAT_MS, 8_000),
  debugCards: (process.env.CODEX_FEISHU_CARD_DEBUG || "0") === "1",
  showFinalSteps: (process.env.CODEX_FEISHU_SHOW_FINAL_STEPS || "1") === "1",
  maxRunningToolDetails: Number(process.env.CODEX_FEISHU_CARD_MAX_RUNNING_TOOL_DETAILS || "20"),
  formulaRendering: (process.env.CODEX_FEISHU_FORMULA_RENDERING || "1") !== "0",
  formulaBrowserBin: process.env.CODEX_FEISHU_FORMULA_BROWSER_BIN || "",
  formulaMaxImages: Number(process.env.CODEX_FEISHU_FORMULA_MAX_IMAGES || "24"),
  formulaMaxParagraphChars: Number(process.env.CODEX_FEISHU_FORMULA_MAX_PARAGRAPH_CHARS || "1400"),
  formulaRenderTimeoutMs: parseDurationMs(process.env.CODEX_FEISHU_FORMULA_RENDER_TIMEOUT_MS, 60_000),
  larkDataFileThreshold: Number(process.env.CODEX_FEISHU_LARK_DATA_FILE_THRESHOLD || "8000"),
  replyToMessage: (process.env.CODEX_FEISHU_REPLY_TO_MESSAGE || "0") === "1",
  useThreadReply: (process.env.CODEX_FEISHU_REPLY_IN_THREAD || "0") === "1",
  logDir: process.env.CODEX_FEISHU_LOG_DIR || path.join(DEFAULT_DATA_ROOT, "logs"),
  logMaxBytes: Number(process.env.CODEX_FEISHU_LOG_MAX_BYTES || `${5 * 1024 * 1024}`),
  logMaxBackups: Number(process.env.CODEX_FEISHU_LOG_MAX_BACKUPS || "3"),
  stateDir: process.env.CODEX_FEISHU_STATE_DIR || path.join(DEFAULT_DATA_ROOT, "state"),
  attachmentRelDir: safeRelativePath(
    process.env.CODEX_FEISHU_ATTACHMENT_REL_DIR || ".codex-feishu-attachments",
    ".codex-feishu-attachments",
  ),
  attachmentPendingTtlMs: Number(process.env.CODEX_FEISHU_ATTACHMENT_PENDING_TTL_MS || `${30 * 60_000}`),
  attachmentAckDebounceMs: Number(process.env.CODEX_FEISHU_ATTACHMENT_ACK_DEBOUNCE_MS || "1500"),
  attachmentAckConfigured: Boolean(process.env.CODEX_FEISHU_ATTACHMENT_ACK_DEBOUNCE_MS),
  attachmentDownloadConcurrency: Number(process.env.CODEX_FEISHU_ATTACHMENT_DOWNLOAD_CONCURRENCY || "6"),
  perChatDownloadConcurrency: Number(process.env.CODEX_FEISHU_PER_CHAT_DOWNLOAD_CONCURRENCY || "4"),
  recalledMessageTtlMs: parseDurationMs(process.env.CODEX_FEISHU_RECALLED_MESSAGE_TTL_MS, 24 * 60 * 60_000),
  eventReplayGraceMs: parseDurationMs(process.env.CODEX_FEISHU_EVENT_REPLAY_GRACE_MS, 2 * 60_000),
  deleteConfirmTtlMs: Number(process.env.CODEX_FEISHU_DELETE_CONFIRM_TTL_MS || `${5 * 60_000}`),
  syncSidebar: !['claude', 'antigravity'].includes(process.env.CODEX_FEISHU_ENGINE) && (process.env.CODEX_FEISHU_SYNC_SIDEBAR || "0") !== "0",
  autoArchiveHandoff: !['claude', 'antigravity'].includes(process.env.CODEX_FEISHU_ENGINE) && process.env.CODEX_FEISHU_AUTO_ARCHIVE_HANDOFF !== "0",
  sidebarReconcileIntervalMs: parseDurationMs(process.env.CODEX_FEISHU_SIDEBAR_RECONCILE_INTERVAL_MS, 60_000),
  syncSessionsFromCodex: !['claude', 'antigravity'].includes(process.env.CODEX_FEISHU_ENGINE) && (process.env.CODEX_FEISHU_SYNC_SESSIONS_FROM_CODEX || "1") !== "0",
  keepEmptySessionMs: parseDurationMs(process.env.CODEX_FEISHU_KEEP_EMPTY_SESSION_MS, 0),
  threadHealthReminder: !['claude', 'antigravity'].includes(process.env.CODEX_FEISHU_ENGINE) && (process.env.CODEX_FEISHU_THREAD_HEALTH_REMINDER || "1") !== "0",
  threadHealthWarningBytes: Number(process.env.CODEX_FEISHU_THREAD_HEALTH_WARNING_MB || "120") * 1_000_000,
  threadHealthCriticalBytes: Number(process.env.CODEX_FEISHU_THREAD_HEALTH_CRITICAL_MB || "200") * 1_000_000,
  threadHealthWarningResumeMs: parseDurationMs(process.env.CODEX_FEISHU_THREAD_HEALTH_WARNING_RESUME_MS, 15_000),
  threadHealthPersistentResumeMs: parseDurationMs(process.env.CODEX_FEISHU_THREAD_HEALTH_PERSISTENT_RESUME_MS, 30_000),
  threadHealthCriticalResumeMs: parseDurationMs(process.env.CODEX_FEISHU_THREAD_HEALTH_CRITICAL_RESUME_MS, 60_000),
  codexHome: CODEX_HOME_PATH,
  desktopCodexHome: DESKTOP_CODEX_HOME_PATH,
};
applyFeatureConfig(CONFIG, { dataRoot: DEFAULT_DATA_ROOT });

const { engineDisplayName } = agentEngine;
const ENGINE_LABEL = engineDisplayName(CONFIG.engine);
const logPath = path.join(CONFIG.logDir, "codex-feishu-bridge.log");
registerInjectedSecrets(process.env);
const log = createLogger(logPath, {
  maxBytes: CONFIG.logMaxBytes,
  maxBackups: CONFIG.logMaxBackups,
  mirrorToConsole: process.env.CODEX_FEISHU_LOG_MIRROR !== "0",
});
const seenPath = path.join(CONFIG.stateDir, "seen-events.json");
const sessionsPath = path.join(CONFIG.stateDir, "sessions.json");
const activeRunsPath = path.join(CONFIG.stateDir, "active-runs.json");
const pidPath = path.join(CONFIG.stateDir, "bridge.pid");
const lockPath = path.join(CONFIG.stateDir, "bridge.lock.json");
const stopPath = path.join(CONFIG.stateDir, "bridge.stop");
const larkDataTempDir = path.join(CONFIG.stateDir, "tmp");
const formulaTempDir = path.join(CONFIG.stateDir, "tmp", "formulas");
const eventLockScope = resolveLarkEventLockScope(CONFIG.larkProfile, { larkProfileHome: CONFIG.larkProfileHome });
const eventLocksDir = path.join(DEFAULT_DATA_ROOT, "event-locks", eventLockScope);
const runtimeDir = path.join(CONFIG.workspace, ".codex-feishu-runtime");
const outputDir = path.join(runtimeDir, "codex-output");
const promptDir = path.join(runtimeDir, "codex-prompts");
const attachmentDir = path.join(CONFIG.workspace, CONFIG.attachmentRelDir);
const codexStateDbPath = path.join(CONFIG.codexHome, "state_5.sqlite");
const codexSessionIndexPath = path.join(CONFIG.codexHome, "session_index.jsonl");
const codexGlobalStatePath = path.join(CONFIG.codexHome, ".codex-global-state.json");
const codexSidebarLockPath = path.join(CONFIG.codexHome, ".codex-feishu-sidebar-sync.lock");
const desktopCodexStateDbPath = CONFIG.desktopCodexHome ? path.join(CONFIG.desktopCodexHome, "state_5.sqlite") : "";
const desktopCodexSessionIndexPath = CONFIG.desktopCodexHome ? path.join(CONFIG.desktopCodexHome, "session_index.jsonl") : "";
const desktopCodexGlobalStatePath = CONFIG.desktopCodexHome ? path.join(CONFIG.desktopCodexHome, ".codex-global-state.json") : "";
const desktopCodexSidebarLockPath = CONFIG.desktopCodexHome ? path.join(CONFIG.desktopCodexHome, ".codex-feishu-sidebar-sync.lock") : "";
const deletedThreadsFileName = ".codex-feishu-deleted-threads.json";
const shouldMirrorDesktopCodexHome = Boolean(CONFIG.desktopCodexHome)
  && !sameResolvedPath(CONFIG.desktopCodexHome, CONFIG.codexHome);
fs.mkdirSync(CONFIG.logDir, { recursive: true });
fs.mkdirSync(CONFIG.stateDir, { recursive: true });
fs.mkdirSync(larkDataTempDir, { recursive: true });
fs.mkdirSync(eventLocksDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(promptDir, { recursive: true });
fs.mkdirSync(attachmentDir, { recursive: true });
const seenEvents = createSeenEventsStore({
  seenPath,
  eventLocksDir,
  instanceName: process.env.CODEX_FEISHU_INSTANCE_NAME || "",
  log,
});
const { rememberEvent } = seenEvents;
function clearActiveRunSafely(messageId, reason) {
  try {
    clearActiveRun(messageId);
    return true;
  } catch (error) {
    log("WARN", "active run cleanup deferred after local state write failure", {
      messageId,
      reason,
      error: String(error?.message || error).slice(0, 1000),
    });
    return false;
  }
}

function recordActiveRunSafely(record, reason) {
  try {
    recordActiveRun(record);
    return true;
  } catch (error) {
    log("WARN", "active run registration skipped after local state write failure", {
      messageId: record?.messageId,
      reason,
      error: String(error?.message || error).slice(0, 1000),
    });
    return false;
  }
}

function touchActiveRunSafely(messageId) {
  try {
    touchActiveRun(messageId);
  } catch (error) {
    log("WARN", "active run heartbeat skipped after local state write failure", {
      messageId,
      error: String(error?.message || error).slice(0, 1000),
    });
  }
}
const pendingAttachmentStore = createPendingAttachmentStore({
  sessionForChat: chatId => sessions.chats[chatId]?.currentSessionId || "",
  maxPendingAttachments: CONFIG.maxPendingAttachments,
  pendingTtlMs: CONFIG.attachmentPendingTtlMs,
});
const {
  add: addPendingAttachments,
  cleanup: cleanupPendingAttachments,
  dropByMessageId: dropPendingAttachmentsByMessageId,
  dropForMessage: dropPendingAttachmentsForMessage,
  take: takePendingAttachments,
  withAttachmentLock,
} = pendingAttachmentStore;
const recalledMessageStore = createRecalledMessageStore({
  ttlMs: CONFIG.recalledMessageTtlMs,
});
const {
  has: isMessageRecalled,
  remember: rememberRecalledMessage,
} = recalledMessageStore;
const singleInstanceLock = createSingleInstanceLock({
  lockPath,
  pidPath,
  owner: {
    pid: process.pid,
    instance: process.env.CODEX_FEISHU_INSTANCE_NAME || "",
    workspace: CONFIG.workspace,
    codexHome: CONFIG.codexHome,
    larkProfile: CONFIG.larkProfile || "default",
    tracksActiveRuns: true,
    startedAt: Date.now(),
    entryPath: path.resolve(process.argv[1]),
  },
  processAlive: bridgeProcessIdentity.isBridgeOwnerAlive,
  log,
});
const {
  acquire: acquireSingleInstanceLock,
  release: releaseSingleInstanceLock,
} = singleInstanceLock;
acquireSingleInstanceLock();
const activeRunStore = createActiveRunStore({
  activeRunsPath,
  bridgePid: process.pid,
  workspace: CONFIG.workspace,
  log,
});
const {
  activeRuns,
  clearActiveRun,
  recordActiveRun,
  saveActiveRuns,
  touchActiveRun,
} = activeRunStore;

if (!fs.existsSync(activeRunsPath)) saveActiveRuns();
try {
  fs.rmSync(stopPath, { force: true });
} catch {}
fs.writeFileSync(pidPath, String(process.pid), "utf8");

const shutdownCallbacks = new Set();
const activeChildren = new Map();
const activeCodexJobs = new Map();
const activeGoalRuns = new Map();
const pendingDeleteConfirmations = new Map();
const stoppedJobs = new Set();
const startingRuns = new Map();
const processRunner = createProcessRunner({
  activeChildren,
  workspace: CONFIG.workspace,
});
const {
  isProcessAlive,
  runTool,
  terminateProcessTree,
} = processRunner;
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const feishuAppId = process.env.FEISHU_APP_ID;
const feishuAppSecret = process.env.FEISHU_APP_SECRET;
const feishuBrand = process.env.FEISHU_BRAND;
delete process.env.FEISHU_APP_SECRET;

const larkClient = createLarkClient({
  workspace: CONFIG.workspace,
  appId: feishuAppId,
  appSecret: feishuAppSecret,
  brand: feishuBrand,
  larkCli: CONFIG.larkCli,
  larkProfileHome: CONFIG.larkProfileHome,
  runTool,
  delay,
  splitText,
  idempotencyKey,
  maxReplyChars: CONFIG.maxReplyChars,
  useThreadReply: CONFIG.useThreadReply,
  dataFileThreshold: CONFIG.larkDataFileThreshold,
  dataTempDir: larkDataTempDir,
  log,
});
const {
  larkJson,
  larkJsonWithData,
  recallMessage,
  replyFallback,
  resolveUserUnionId,
  runLark,
  sendMarkdown,
  sendText,
  uploadImage,
} = larkClient;
const formulaImageService = createFormulaImageService({
  enabled: CONFIG.formulaRendering && CONFIG.useCards,
  browserExecutable: CONFIG.formulaBrowserBin,
  tempDir: formulaTempDir,
  uploadImage,
  maxImages: CONFIG.formulaMaxImages,
  maxParagraphChars: CONFIG.formulaMaxParagraphChars,
  renderTimeoutMs: CONFIG.formulaRenderTimeoutMs,
  log,
});
shutdownCallbacks.add(() => void formulaImageService.close?.());
const ManagedCard = createManagedCardClass({
  larkJson,
  larkJsonWithData,
  findDeepKey,
  idempotencyKey,
  useThreadReply: CONFIG.useThreadReply,
  cardThrottleMs: CONFIG.cardThrottleMs,
  log,
});
const MODEL_REASONING_REGISTRY = loadReasoningRegistry();
const REASONING_EFFORTS = new Set([
  ...MODEL_REASONING_REGISTRY.canonicalEfforts,
  ...(MODEL_REASONING_REGISTRY.extendedEfforts || []),
]);
const MIN_SIDEBAR_RECONCILE_INTERVAL_MS = 5_000;
const PROVIDER_MODEL_LIST_TIMEOUT_MS = 30_000;
const PROVIDER_MODEL_TEST_TIMEOUT_MS = 60_000;
const CODEX_THREAD_ID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PROVIDER_BUNDLES = [
  {
    id: "m2c-deepseek",
    name: "mimo2codex / DeepSeek V4 Pro",
    provider: "mimo2codex",
    model: "deepseek-v4-pro",
    reasoning: "medium",
  },
  {
    id: "m2c-deepseek-flash",
    name: "mimo2codex / DeepSeek V4 Flash",
    provider: "mimo2codex",
    model: "deepseek-v4-flash",
    reasoning: "medium",
  },
  {
    id: "deepseek-direct-flash",
    name: "DeepSeek Official Responses / V4 Flash",
    provider: "deepseek-direct",
    model: "deepseek-v4-flash",
    reasoning: "high",
  },
  {
    id: "m2c-apideepseek",
    name: "mimo2codex / API DeepSeek V4 Pro",
    provider: "mimo2codex-apideepseek",
    model: "deepseek-v4-pro",
    reasoning: "medium",
  },
  {
    id: "m2c-apideepseek-flash",
    name: "mimo2codex / API DeepSeek V4 Flash",
    provider: "mimo2codex-apideepseek",
    model: "deepseek-v4-flash",
    reasoning: "medium",
  },
  {
    id: "m2c-kimi",
    name: "mimo2codex / Kimi",
    provider: "mimo2codex",
    model: "kimi-k2.6",
    reasoning: "medium",
  },
  {
    id: "m2c-glm",
    name: "mimo2codex / GLM",
    provider: "mimo2codex",
    model: "glm-5.2",
    reasoning: "medium",
  },
];
const codexProviderConfig = createCodexProviderConfig({
  codexHome: CONFIG.codexHome,
  providerBundles: PROVIDER_BUNDLES,
});
const {
  findCodexProvider,
  findProviderBundle,
  listCodexProviders,
  providerBundleLabel,
  providerModelsUrl,
  providerResponsesUrl,
  resolveCodexConfigModel,
  resolveCodexConfigValue,
  writeTopLevelCodexConfigValue,
} = codexProviderConfig;
const codexReasoningLabel = CONFIG.codexReasoning || "config";
const codexModelLabel = CONFIG.codexModel || resolveCodexConfigModel() || "默认模型";
const {
  displayServiceTier,
  serviceTierFallbackFailure,
  serviceTierForExecSettings,
  serviceTierForProviderDetail,
  serviceTierForThreadSettings,
  serviceTierForTurnSettings,
  serviceTierPlanForExecSettings,
  serviceTierPlanForTurnSettings,
  shouldRetryWithoutServiceTier,
} = createServiceTierPolicy({ findProvider: findCodexProvider });
const {
  createSessionData,
  normalizeSessionData,
  dedupeSessions,
  sessionListLimit,
} = createSessionInventory({ CONFIG });
const sessionStore = ((CONFIG.engine === 'claude' && CONFIG.claudeSharedSessionsRoot) || (CONFIG.engine === 'antigravity' && CONFIG.antigravitySharedSessionsRoot) ? createSharedClaudeSessionStore : createSessionStore)({
  config: CONFIG,
  preserveSessionIdentity: true,
  sessionsPath,
  createSessionData,
  normalizeSessionData,
  dedupeSessions,
  sessionListLimit,
  log,
});
const {
  getChatState,
  getSession,
  resetSession,
  saveSessions,
  sessions,
} = sessionStore;
const chatEventContexts = new Map();

function activeOwnerFile() {
  return sessionStore.shared?.ownerFile || CONFIG.ownerFile || path.join(CONFIG.stateDir, "owner.json");
}

function eventAccessContext(event, fallbackChatId = "") {
  const chatId = String(event?.chat_id || fallbackChatId || "").trim();
  const baseEvent = event ? { ...event, chat_id: chatId } : { chat_id: chatId };
  return buildAccessContext(baseEvent, {
    configuredOwnerOpenId: CONFIG.ownerOpenId,
    configuredOwnerUnionId: CONFIG.ownerUnionId,
    ownerFile: activeOwnerFile(),
    log,
  });
}

async function attachSenderUnionId(event) {
  if (!event || typeof event !== "object") return event;
  const scope = extractScopeFromEvent(event);
  if (scope.senderUnionId) {
    return event.sender_union_id === scope.senderUnionId
      ? event
      : { ...event, sender_union_id: scope.senderUnionId };
  }
  if (!OWNER_OPEN_ID_PATTERN.test(scope.senderId)) return event;
  const unionId = await resolveUserUnionId(scope.senderId);
  if (!OWNER_UNION_ID_PATTERN.test(unionId)) return event;
  return { ...event, sender_union_id: unionId };
}

async function hydrateOwnerUnionIdOnStartup() {
  const ownerFile = activeOwnerFile();
  const record = readPrimaryOwnerRecord(ownerFile);
  if (record.primaryOwnerOpenId && !record.primaryOwnerUnionId) {
    const unionId = await resolveUserUnionId(record.primaryOwnerOpenId);
    if (OWNER_UNION_ID_PATTERN.test(unionId)) {
      upgradePrimaryOwnerUnionId(ownerFile, {
        primaryOwnerOpenId: record.primaryOwnerOpenId,
        primaryOwnerUnionId: unionId,
        log,
      });
    }
  }
  const legacyStateOwnerFile = path.join(CONFIG.stateDir, "owner.json");
  if (!sessionStore.shared && CONFIG.ownerFile && path.resolve(CONFIG.ownerFile) !== path.resolve(legacyStateOwnerFile)) {
    const sharedRecord = readPrimaryOwnerRecord(CONFIG.ownerFile);
    if (!sharedRecord.primaryOwnerUnionId) {
      const legacyRecord = readPrimaryOwnerRecord(legacyStateOwnerFile);
      const unionId = legacyRecord.primaryOwnerUnionId
        || (legacyRecord.primaryOwnerOpenId ? await resolveUserUnionId(legacyRecord.primaryOwnerOpenId) : "");
      if (OWNER_UNION_ID_PATTERN.test(unionId)) {
        if (legacyRecord.primaryOwnerOpenId && !legacyRecord.primaryOwnerUnionId) {
          upgradePrimaryOwnerUnionId(legacyStateOwnerFile, {
            primaryOwnerOpenId: legacyRecord.primaryOwnerOpenId,
            primaryOwnerUnionId: unionId,
            log,
          });
        }
        upgradePrimaryOwnerUnionId(CONFIG.ownerFile, {
          primaryOwnerUnionId: unionId,
          log,
        });
      }
    }
  }
}

function recordChatScope(chatId, event) {
  if (!chatId || !event) return null;
  const ctx = eventAccessContext(event, chatId);
  chatEventContexts.set(chatId, ctx);
  const scope = extractScopeFromEvent(event);
  if (scope.chatType) {
    const chatState = sessions.chats[chatId] ||= { currentSessionId: "", sessions: [] };
    chatState.chatType = scope.chatType;
    if (scope.chatType === "p2p" && scope.senderId) {
      chatState.ownerOpenId = scope.senderId;
    }
    if (scope.chatType === "p2p" && scope.senderUnionId) {
      chatState.ownerUnionId = scope.senderUnionId;
    }
  }
  return ctx;
}

function isOwnerDm(chatId, event = null) {
  if (event) {
    const ctx = eventAccessContext(event, chatId);
    return isOwnerDmContext(ctx);
  }
  const remembered = chatEventContexts.get(chatId);
  if (remembered) return isOwnerDmContext(remembered);
  const chatState = sessions.chats[chatId];
  if (!chatState?.chatType) return false;
  const ctx = eventAccessContext({
    chat_id: chatId,
    chat_type: chatState.chatType,
    sender_id: chatState.ownerOpenId || "",
    sender_union_id: chatState.ownerUnionId || "",
  }, chatId);
  return isOwnerDmContext(ctx);
}
seenEvents.cleanupOldEventLocks();
const stats = {
  startedAt: Date.now(),
  events: 0,
  commands: 0,
  answered: 0,
  failed: 0,
  recovered: 0,
  failuresByKind: {},
};
const eventReplayGuard = createEventReplayGuard({
  startedAt: stats.startedAt,
  graceMs: CONFIG.eventReplayGraceMs,
});
const chatCommandQueue = createChatCommandQueue();
const queueViews = new Map();
const eventDispatcher = createEventDispatcher({
  maxConcurrent: CONFIG.maxConcurrent,
  chatIdOf,
  messageIdOf,
  eventIdOf,
  isRecallEvent,
  isMessageRecalled,
  parseCommand: (event) => parseEventCommand(event, (content, source) => bridgeRuntime.parseCommand(content, source)),
  takeTaskInput: (event, command) => bridgeRuntime.interactionFeatures?.tasks?.takeChatInput(event, command),
  onQueueChanged: chat => queueViews.get(chat)?.(),
  isOutOfBandCommand,
  isAttachmentOnlyEvent: (event) => Boolean(bridgeRuntime.attachmentIntake?.isAttachmentOnlyEvent(event)),
  onOutOfBandEnqueued: (event, command) => registerPendingSteerOnEnqueue({
    event,
    command,
    activeJobs: activeCodexJobs,
    chatIdOf,
    messageIdOf,
  }),
  handleRecallEvent,
  handleOutOfBandCommand,
  needsAttachmentLookup: event => !canSkipMessageEnrich(event, { wasQueued: false }),
  handleAttachmentOnlyEvent: (event, forwardText) => {
    bridgeRuntime.interactionFeatures?.tasks?.queue?.invalidate(chatIdOf(event));
    return bridgeRuntime.attachmentIntake?.ingestAttachmentEvent(event, forwardText);
  },
  handleEvent,
  acknowledgeQueued: (event, _ahead, position) => sendText(
    chatIdOf(event),
    `本聊天等待执行 · 第 ${position} 条${event.chat_type === "p2p" && CONFIG.features?.cardButtons ? "。点「查看队列」可单独移除。" : "。可发 /queue 查看队列。"}`,
    "queued",
    messageIdOf(event),
  ),
  isShuttingDown: () => Boolean(bridgeRuntime.isShuttingDown?.()),
  log,
});

const { removeByMessageId: removePendingEventsByMessageId, clearForChat: clearPendingEventsForChat,
  countForChat: pendingEventsForChat, cancelForChat: cancelQueuedExecution, summary: queueSummary } = eventDispatcher;
let interactionFeatures = null;
const bridgeRuntime = {
  startingRuns,
  acceptedEfforts, capabilityOutcomeLines, loadReasoningRegistry, mapReasoningEffort, reasoningReviewStatus,
  ROOT, DEFAULT_TOOLS, DEFAULT_DATA_ROOT, LARK_PROFILE, LARK_PROFILE_HOME, EVENT_KEYS,
  CODEX_HOME_PATH, CONFIGURED_DESKTOP_CODEX_HOME, DESKTOP_CODEX_HOME_PATH, CONFIG, engineDisplayName, ENGINE_LABEL,
  logPath, log, seenPath, sessionsPath, activeRunsPath, pidPath, lockPath, stopPath,
  larkDataTempDir, formulaTempDir, eventLockScope, eventLocksDir, runtimeDir, outputDir, promptDir, attachmentDir,
  codexStateDbPath, codexSessionIndexPath, codexGlobalStatePath, codexSidebarLockPath,
  desktopCodexStateDbPath, desktopCodexSessionIndexPath, desktopCodexGlobalStatePath, desktopCodexSidebarLockPath,
  deletedThreadsFileName, shouldMirrorDesktopCodexHome,
  seenEvents, rememberEvent, activeRunStore, activeRuns, clearActiveRun, recordActiveRun, saveActiveRuns, touchActiveRun,
  clearActiveRunSafely, recordActiveRunSafely, touchActiveRunSafely, eventAccessContext, recordChatScope, isOwnerDm, attachSenderUnionId,
  pendingAttachmentStore, addPendingAttachments, cleanupPendingAttachments, dropPendingAttachmentsByMessageId,
  dropPendingAttachmentsForMessage, takePendingAttachments, withAttachmentLock,
  recalledMessageStore, isMessageRecalled, rememberRecalledMessage,
  singleInstanceLock, acquireSingleInstanceLock, releaseSingleInstanceLock,
  shutdownCallbacks, activeChildren, activeCodexJobs, activeGoalRuns, pendingDeleteConfirmations, stoppedJobs,
  processRunner, isProcessAlive, runTool, terminateProcessTree,
  larkClient, larkJson, larkJsonWithData, recallMessage, replyFallback, runLark, sendMarkdown, sendText, uploadImage, delay,
  formulaImageService, ManagedCard,
  MODEL_REASONING_REGISTRY, REASONING_EFFORTS, MIN_SIDEBAR_RECONCILE_INTERVAL_MS,
  PROVIDER_MODEL_LIST_TIMEOUT_MS, PROVIDER_MODEL_TEST_TIMEOUT_MS, CODEX_THREAD_ID_PATTERN, PROVIDER_BUNDLES,
  codexProviderConfig, findCodexProvider, findProviderBundle, listCodexProviders, providerBundleLabel,
  providerModelsUrl, providerResponsesUrl, resolveCodexConfigModel, resolveCodexConfigValue, writeTopLevelCodexConfigValue,
  codexReasoningLabel, codexModelLabel,
  displayServiceTier, serviceTierFallbackFailure, serviceTierForExecSettings, serviceTierForProviderDetail,
  serviceTierForThreadSettings, serviceTierForTurnSettings, serviceTierPlanForExecSettings, serviceTierPlanForTurnSettings,
  shouldRetryWithoutServiceTier,
  sessionStore, getChatState, getSession, resetSession, saveSessions, sessions, chatEventContexts,
  stats, eventReplayGuard, chatCommandQueue, LEVEL_A_COMMANDS, eventDispatcher,
  safeRelativePath, parseTokens, safeFilePart, removePendingEventsByMessageId, clearPendingEventsForChat,
  pendingEventsForChat, cancelQueuedExecution, queueSummary, handleRecallEvent, isLevelCCommand, interactionFeatures,
  isOutOfBandCommand, handleOutOfBandCommand, handleEvent, cleanupClearedDownloads, activeOwnerFile, routeSideEvent, handleCronCommand,
};

const attachments = createAttachmentManager(bridgeRuntime);
Object.assign(bridgeRuntime, attachments);
const {
  enrichEvent, userTextFromContent, downloadImageAttachments, downloadFileAttachments, downloadAllAttachments,
  formatAttachmentCounts, formatAttachmentFailureNotice, prepareCommandAttachments, formatBytes, parseCommand, attachmentPromptBlock,
} = attachments;
const attachmentIntake = createAttachmentIntake({
  CONFIG, log, isOwnerDm, attachSenderUnionId, pendingAttachmentStore, enrichEvent, downloadAllAttachments, userTextFromContent,
  imageKeysFromContent: attachments.imageKeysFromContent, fileEntriesFromContent: attachments.fileEntriesFromContent,
  formatAttachmentCounts, formatAttachmentFailureNotice, formatBytes, sendText,
  rememberEvent, isMessageRecalled, rememberRecalledMessage, cleanupClearedDownloads, stats,
  onPendingReceipt: event => bridgeRuntime.interactionFeatures?.tasks?.pendingFiles?.present(event),
  watchUploads: event => bridgeRuntime.interactionFeatures?.tasks?.watchCommand(event, "receiving"),
});
bridgeRuntime.attachmentIntake = attachmentIntake;
shutdownCallbacks.add(() => attachmentIntake.dispose());

const sidebarSync = createCodexSidebarSync(bridgeRuntime);
Object.assign(bridgeRuntime, sidebarSync);

const runCard = createRunCardRenderer(bridgeRuntime);
Object.assign(bridgeRuntime, runCard);
const {
  createRunState, appendRunText, reduceCodexJsonEvent, markRunError, markRunInterrupted,
  ensureRunDone, renderRunCard, renderSupersededCard, repairStaleActiveRunsOnStartup,
} = runCard;

const appServerProtocol = createAppServerProtocol({
  config: CONFIG,
  applySessionThreadOverrides: (...args) => bridgeRuntime.applySessionThreadOverrides(...args),
  applySessionTurnOverrides: (...args) => bridgeRuntime.applySessionTurnOverrides(...args),
  userTextFromContent,
  attachmentPromptBlock,
});
const {
  resumeParams: appServerResumeParams,
  startParams: appServerStartParams,
  steerParams: appServerSteerParams,
  turnParams: appServerTurnParams,
} = appServerProtocol;
const appServerPool = createAppServerPool({
  createClient: (options) => bridgeRuntime.startAppServerClient(options),
  maxSize: CONFIG.appServerPoolSize,
  idleTtlMs: CONFIG.appServerIdleTtlMs,
  log,
});
const verifiedModels = createVerifiedModelStore(path.join(CONFIG.stateDir, 'verified-provider-models.json'));
const providerSwitcher = createProviderSwitchController({
  save: saveSessions,
  prepare: (...args) => bridgeRuntime.prepareProviderBinding(...args),
  validate: session => {
    if (!Object.values(sessions.chats).some(chat => chat.currentSessionId === session.id && chat.sessions?.includes(session))) {
      throw new Error('准备期间当前逻辑会话已变化，原会话的 Provider 绑定未更换');
    }
  },
  snapshotDefaults: defaults => ({
    values: codexProviderConfig.readTopLevelValues(Object.keys(defaults.values)),
    account: openaiAccounts.defaultAccount(CONFIG.codexHome),
  }),
  applyDefaults: (defaults, before) => {
    if (before) bridgeRuntime.assertDefaultValuesUnchanged(before.values, defaults.values);
    if (before && ![before.account, defaults.account].includes(openaiAccounts.defaultAccount(CONFIG.codexHome))) throw new Error('默认账号已被其他操作修改');
    codexProviderConfig.writeTopLevelCodexConfigValues(defaults.values);
    openaiAccounts.setDefaultAccount(CONFIG.codexHome, defaults.account);
  },
  restoreDefaults: (before, desired) => {
    bridgeRuntime.assertDefaultValuesUnchanged(desired.values, before.values);
    if (![before.account, desired.account].includes(openaiAccounts.defaultAccount(CONFIG.codexHome))) throw new Error('默认账号已被其他操作修改');
    codexProviderConfig.writeTopLevelCodexConfigValues(before.values);
    openaiAccounts.setDefaultAccount(CONFIG.codexHome, before.account);
  },
});
shutdownCallbacks.add(() => {
  void appServerPool.closeAll("bridge-shutdown");
});

const claudeBridge = CONFIG.engine === 'claude' ? createClaudeBridge({
  config: CONFIG, getSession, getChatState, getChats: () => sessions.chats, resetSession, saveSessions, userText: userTextFromContent,
  sendText, sendMarkdown, activeChildren, activeJobs: activeCodexJobs,
  appendText: appendRunText, reduceEvent: reduceCodexJsonEvent, markPhase: markRunPhase,
  ensureDone: ensureRunDone, markInterrupted: markRunInterrupted, markError: markRunError,
  terminateProcessTree, log, queueSummary,
  sharedSessions: sessionStore.shared,
  pendingAttachments: pendingAttachmentStore,
  cleanupClearedDownloads,
  interactionFeatures: () => bridgeRuntime.interactionFeatures,
}) : null;
shutdownCallbacks.add(() => claudeBridge?.close());
const antigravityBridge = CONFIG.engine === 'antigravity' ? createAntigravityBridge({
  config: CONFIG, getSession, getChatState, getChats: () => sessions.chats, resetSession, saveSessions, userText: userTextFromContent,
  interruptedRuns: [...Object.values(activeRuns.pendingCardRepairs || {}), ...Object.values(activeRuns.runs)], isOwnerDm,
  sendText, sendMarkdown, activeChildren, activeJobs: activeCodexJobs, appendText: appendRunText,
  reduceEvent: reduceCodexJsonEvent, markPhase: markRunPhase, ensureDone: ensureRunDone,
  markInterrupted: markRunInterrupted, markError: markRunError, queueSummary, sharedSessions: sessionStore.shared, log,
  pendingAttachments: pendingAttachmentStore,
  cleanupClearedDownloads,
  interactionFeatures: () => bridgeRuntime.interactionFeatures,
}) : null;
shutdownCallbacks.add(() => antigravityBridge?.close());
Object.assign(bridgeRuntime, {
  appServerProtocol, appServerResumeParams, appServerStartParams, appServerSteerParams, appServerTurnParams,
  appServerPool, verifiedModels, providerSwitcher, claudeBridge, antigravityBridge,
});

const sessionInventory = createSessionInventory(bridgeRuntime);
Object.assign(bridgeRuntime, sessionInventory);
const { recordFailureStats, syncChatSessionsWithCodex, appendHistory } = sessionInventory;

const codexRunner = createCodexRunner(bridgeRuntime);
Object.assign(bridgeRuntime, codexRunner);
const { maybeRouteMessageToGoal, runCodex } = codexRunner;

const commandRouter = createCommandRouter(bridgeRuntime);
Object.assign(bridgeRuntime, commandRouter);
const { handleCommand, formatAnswer, maybeSendThreadHealthReminder } = commandRouter;

const lifecycle = createBridgeLifecycle(bridgeRuntime);
Object.assign(bridgeRuntime, lifecycle);
const { startConsumer, shutdown } = lifecycle;
bridgeRuntime.interactionFeatures = createInteractionFeatures(bridgeRuntime);

function parseTokens(stdout) {
  const match = String(stdout || "").match(/tokens used\s*\n?\s*([0-9,]+)/i);
  return match ? match[1] : "";
}

function safeFilePart(value) {
  return String(value).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
}

function handleRecallEvent(rawEvent) {
  const messageId = messageIdOf(rawEvent);
  const chatId = chatIdOf(rawEvent);
  const eventId = eventIdOf(rawEvent);
  if (!messageId) {
    log("WARN", "recall event missing message_id", { eventId: eventIdOf(rawEvent) });
    return;
  }
  if (eventId && rememberEvent(eventId, messageId)) {
    log("INFO", "duplicate recall event ignored", { eventId, messageId });
    return;
  }
  rememberRecalledMessage(messageId, { chatId, eventId, reason: "recall_event" });
  bridgeRuntime.interactionFeatures?.tasks?.attachmentRecalled?.(chatId, messageId);
  const removedEvents = removePendingEventsByMessageId(messageId);
  void dropPendingAttachmentsByMessageId(messageId, chatId, cleanupClearedDownloads)
    .then((removedItems) => {
      log("INFO", "message recall handled", {
        eventId,
        messageId,
        chatId,
        removedEvents,
        removedAttachments: removedItems.length,
      });
    })
    .catch((error) => {
      log("WARN", "message recall attachment cleanup failed", {
        eventId,
        messageId,
        chatId,
        error: String(error?.message || error).slice(0, 1000),
      });
    });
}

function isLevelCCommand(command) {
  return needsEngineQueue(CONFIG.engine, command);
}

function routeSideEvent(eventKey, event) { return bridgeRuntime.interactionFeatures?.routeSideEvent(eventKey, event) ?? false; }
function handleCronCommand(event, command) { return bridgeRuntime.interactionFeatures?.handleCronCommand(event, command); }

function isOutOfBandCommand(command, event = null) {
  if (!command?.name) return false;
  if (isLevelCCommand(command)) {
    const chatId = event ? chatIdOf(event) : '';
    return Boolean(chatId && activeCodexJobs.has(chatId));
  }
  return true;
}

async function handleOutOfBandCommand(rawEvent, command) {
  const messageId = messageIdOf(rawEvent);
  const dedupeId = deliveryKey(rawEvent, "", messageId);
  if (!messageId) {
    log("WARN", "out-of-band command missing message_id", { eventId: eventIdOf(rawEvent) });
    return;
  }
  if (!rawEvent._alreadyRemembered && rememberEvent(dedupeId, messageId)) {
    log("INFO", "duplicate out-of-band command ignored", { dedupeId, messageId });
    return;
  }

  let event = rawEvent;
  if (!event.chat_id) event = await enrichEvent(rawEvent);
  const chatId = event.chat_id;
  if (!chatId) {
    log("WARN", "out-of-band command missing chat_id", event);
    return;
  }
  event = await attachSenderUnionId(event);

  stats.events += 1;
  stats.commands += 1;
  log("INFO", "out-of-band command received", {
    eventId: event.event_id,
    messageId,
    chatId,
    chatType: event.chat_type,
    senderId: event.sender_id,
    messageType: event.message_type,
    command: command.name,
    commandText: command.name,
    contentPreview: command.name,
  });
  const executeCommand = async () => {
    try {
      if (command?.name === "/steer" && !hasSteerSelection(event)) event.pendingSteerIncomplete = attachmentIntake.cancelPendingAck(chatId, { maxSeq: event.enqueueSeq });
      await prepareCommandAttachments(event, command);
      await handleCommand(event, command);
    } catch (error) {
      log("ERROR", "out-of-band command execution failed", {
        messageId,
        chatId,
        command: command?.name || "",
        error: String(error?.stack || error),
      });
      const detail = truncateCardText(errorText(error), 1200);
      await sendText(chatId, `${ENGINE_LABEL} 指令失败（${command?.name || "/command"}）：${detail}`, "command-error-outer", messageId).catch(() => {});
    }
  };
  if (LEVEL_A_COMMANDS.has(command.name) || command.name === "/steer") {
    await executeCommand();
  } else {
    await chatCommandQueue.enqueue(chatId, executeCommand);
  }
}

async function handleEvent(rawEvent, dispatchControl = {}) {
  const messageId = messageIdOf(rawEvent);
  const dedupeId = deliveryKey(rawEvent, "", messageId);
  if (!messageId) {
    log("WARN", "event missing message_id", { eventId: eventIdOf(rawEvent) });
    return;
  }
  if (isMessageRecalled(messageId)) {
    log("INFO", "recalled message skipped before handling", { messageId, eventId: eventIdOf(rawEvent) });
    return;
  }
  if (!rawEvent._alreadyRemembered && rememberEvent(dedupeId, messageId)) {
    log("INFO", "duplicate event ignored", { dedupeId, messageId });
    return;
  }

  // Reuse complete events and already verified intake fallbacks.
  const canSkipEnrich = rawEvent?.synthetic === true || !dispatchControl.wasQueued
    && (dispatchControl.enriched || (typeof canSkipMessageEnrich === "function" && canSkipMessageEnrich(rawEvent, { wasQueued: false })));
  let event = canSkipEnrich ? rawEvent : await enrichEvent(rawEvent);
  if (event.sourceMismatch) {
    if (event.chat_id) await sendText(event.chat_id, "无法核对原消息来源，本次未提交。请在本聊天重新发送。", "message-source", messageId);
    return;
  }
  if (event?.recalled || isMessageRecalled(messageId)) {
    rememberRecalledMessage(messageId, { chatId: chatIdOf(event), eventId: eventIdOf(event), reason: event?.recallReason || "preflight" });
    dropPendingAttachmentsForMessage(messageId, chatIdOf(event));
    log("INFO", "recalled message skipped after preflight", { messageId, reason: event?.recallReason || "" });
    return;
  }
  if (dispatchControl.isCancelled?.()) {
    log("INFO", "queued message cleared during preflight", { messageId, chatId: chatIdOf(event) });
    return;
  }
  const chatId = event.chat_id || event.event?.message?.chat_id || event.message?.chat_id;
  if (!chatId) {
    log("WARN", "event missing chat_id", { messageId, eventId: event.event_id });
    return;
  }
  event = prepareCardEvent(await attachSenderUnionId(event), bridgeRuntime.isOwnerDm);

  const msgType = String(event?.message_type || event?.msg_type || "").trim().toLowerCase();
  const userContent = userTextFromContent(event.content, msgType);
  const command = parseEventCommand(event, parseCommand);
  if (command) {
    if (dispatchControl.commit && !dispatchControl.commit()) {
      log("INFO", "queued command cleared during preflight", { messageId, chatId, command: command.name });
      return;
    }
    stats.events += 1;
    log("INFO", "message received", {
      eventId: event.event_id,
      messageId,
      chatId,
      chatType: event.chat_type,
      senderId: event.sender_id,
      contentPreview: redactSecrets(userContent).slice(0, 120),
    });
    stats.commands += 1;
    try {
      await prepareCommandAttachments(event, command);
      await handleCommand(event, command);
    } catch (error) {
      log("ERROR", "queued command execution failed", {
        messageId,
        chatId,
        command: command?.name || "",
        error: String(error?.stack || error),
      });
      const detail = truncateCardText(errorText(error), 1200);
      await sendText(chatId, `${ENGINE_LABEL} 指令失败（${command?.name || "/command"}）：${detail}`, "command-error-queued", messageId).catch(() => {});
    }
    return;
  }

  if (event.cardReference && !event.cardReadable) {
    await sendText(chatId, "收到了卡片，但飞书没有返回可读取的正文。请复制卡片文字，或发送卡片截图后再告诉我要做什么。", "card-unreadable", messageId);
    return;
  }

  if (event.cardPartial) {
    await sendText(chatId, "这张卡片只能转交部分可见内容。如需完整内容，请提供原文和原件。", "card-partial", messageId);
  } else if (event.cardPage) {
    await sendText(chatId, "这张卡片是第 " + event.cardPage + " 段。飞桥只接收你转发的部分，需要其他段时请一并转发。", "card-page", messageId);
  }
  const attachmentScope = bridgeRuntime.pendingAttachmentStore?.sessionForChat?.(chatId);
  const downloadedAttachments = event.cardReference
    ? (event.cardImageKeys?.length ? await downloadImageAttachments(event, { keys: event.cardImageKeys }) : [])
    : await downloadAllAttachments(event);
  const attachmentFailures = Array.isArray(event.attachmentFailures) ? event.attachmentFailures : [];
  if (isMessageRecalled(messageId) || (dispatchControl.commit && !dispatchControl.commit())) {
    cleanupClearedDownloads(downloadedAttachments);
    log("INFO", "queued message cleared or recalled before execution", { messageId, chatId });
    return;
  }

  stats.events += 1;
  log("INFO", "message received", {
    eventId: event.event_id,
    messageId,
    chatId,
    chatType: event.chat_type,
    senderId: event.sender_id,
    contentPreview: redactSecrets(userContent).slice(0, 120),
  });

  if (!userContent.trim() && (["image", "file", "media", "video", "audio"].includes(msgType) || downloadedAttachments.length || attachmentFailures.length)) {
    if (!downloadedAttachments.length) {
      const tag = msgType === "image" ? "image-download-failed" : msgType === "file" ? "file-download-failed" : "attachment-download-failed";
      return attachmentIntake.sendPendingAck(event, [], 0, attachmentFailures, msgType, tag);
    }
    const { total, droppedCount } = await withAttachmentLock(chatId, () => {
      const added = addPendingAttachments(chatId, downloadedAttachments);
      return { total: cleanupPendingAttachments(chatId), droppedCount: added?.droppedCount || 0 };
    });
    return attachmentIntake.sendPendingAck(event, total, droppedCount, attachmentFailures, msgType, "attachment-received");
  }

  const retry = event.synthetic && event.retryRunMessageId ? bridgeRuntime.interactionFeatures.getRetryInput(event.retryRunMessageId, chatId) : null;
  if (event.synthetic && event.retryRunMessageId && !retry) {
    await sendText(chatId, "无法完整读取原消息，请将原文和附件一起重发。", "retry-expired", messageId);
    return;
  }
  if (retry) event.retryOriginalMessageId = retry.originalMessageId || event.retryRunMessageId;
  if (!event.synthetic && typeof pendingAttachmentStore !== "undefined" && typeof pendingAttachmentStore.waitForDownloads === "function") {
    await pendingAttachmentStore.waitForDownloads(chatId, { maxSeq: event.enqueueSeq });
    if (await attachmentIntake.canConsume?.(event, userContent, attachmentScope) === false) return;
  }
  const planFiles = event.synthetic && event.planInputId
    ? await bridgeRuntime.interactionFeatures.tasks.takePlanFiles(event) : [];
  if (!planFiles) {
    await sendText(chatId, "确认的附件已失效或会话已切换，未执行。请重新核对。", "plan-files-expired", messageId);
    return;
  }
  let pendingAttachments = [];
  try {
    pendingAttachments = event.synthetic ? retry?.attachments || planFiles : await withAttachmentLock(chatId, () => (
      event.enqueueSeq ? takePendingAttachments(chatId, { maxSeq: event.enqueueSeq }) : takePendingAttachments(chatId)
    ));
    const consumedAck = !event.synthetic && typeof attachmentIntake !== "undefined" ? attachmentIntake.consumePendingAck(chatId, { maxSeq: event.enqueueSeq }) : { failures: [] };
    if (consumedAck.failures.length) {
      attachmentFailures.push(...consumedAck.failures);
      event.attachmentFailures = attachmentFailures;
    }
    event.attachments = [...pendingAttachments, ...downloadedAttachments];
    if (await bridgeRuntime.interactionFeatures?.tasks?.beforeMessage?.(event, consumedAck) === false) return;

    if (attachmentFailures.length && userContent) {
      await sendText(
        chatId,
        formatAttachmentFailureNotice(attachmentFailures, {
          partial: event.attachments.length > 0,
          withText: true,
        }),
        "attachment-failure-notice",
        messageId,
      ).catch((error) => {
        log("WARN", "failed to send attachment failure notice", {
          messageId,
          chatId,
          error: String(error?.message || error).slice(0, 500),
        });
      });
    }

    if (event.message_type && event.message_type !== "text" && event.message_type !== "post" && !event.cardReadable && !event.attachments.length) {
      await sendText(chatId, `我收到了 ${event.message_type} 消息，但当前桥接版本还不能处理这种类型。`, "unsupported", messageId);
      return;
    }

  } catch (error) {
    return reportPreflightFailure(error);
  }

  async function reportPreflightFailure(error) {
    return attachmentIntake.reportPreflightFailure({ error, event, pendingAttachments, downloadedAttachments, attachmentScope });
  }

  let routingGoal = false;
  async function prepareMessageTurn() {
    await syncChatSessionsWithCodex(chatId, { ensureRunnableCurrent: false, reason: "message-preflight", event });
    const accessCtx = recordChatScope(chatId, event);
    const session = getSession(chatId, accessCtx);
    const tasks = bridgeRuntime.interactionFeatures?.tasks;
    if (event.synthetic && event.sessionGuard && !tasks?.matches(event, session)) {
      await sendText(chatId, "会话、渠道或任务进度已变化，已取消旧卡片的操作。", "stale-action", messageId);
      return;
    }
    if (!event.synthetic && attachmentScope && bridgeRuntime.pendingAttachmentStore?.sessionForChat(chatId) !== attachmentScope) {
      throw Object.assign(new Error("会话已切换"), { code: "SCOPE_CHANGED" });
    }
    const executingPlan = isPlanExecution(event);
    if (!executingPlan) {
      routingGoal = true;
      if (await maybeRouteMessageToGoal(chatId, event, session, userContent, messageId)) return;
      routingGoal = false;
    }
    const cardState = createRunState(session, event, userContent);
    tasks?.prepareRun(cardState);
    if (executingPlan) cardState.retryable = false;
    bridgeRuntime.interactionFeatures?.rememberRunPrompt(messageId, chatId, executingPlan ? "" : userContent,
      event.attachments, attachmentFailures.length > 0, event.retryOriginalMessageId || messageId);
    const sessionUpdatedAtBeforeTurn = session.updatedAt ?? null;
    const titleHint = event.chat_type === "p2p" && isOwnerDm(chatId, event)
      ? (event.synthetic ? event.titleHint : userContent) : "";
    const acceptHistory = appendHistory(session, "user", userContent || `${event.attachments?.length || 0} attachment(s)`,
      { awaitAcceptance: true, titleHint });
    return { session, tasks, executingPlan, cardState, sessionUpdatedAtBeforeTurn, acceptHistory };
  }
  let prepared;
  try {
    prepared = await prepareMessageTurn();
  } catch (error) {
    if (routingGoal) {
      stats.failed += 1;
      log("ERROR", "goal handoff unconfirmed", { messageId, code: error?.code });
      return sendText(chatId, "目标会话接收状态未确认，请先核对进度，避免重复提交。", "goal-unconfirmed", messageId);
    }
    return reportPreflightFailure(error);
  }
  if (!prepared) return;
  const { session, tasks, cardState } = prepared;
  bridgeRuntime.startingRuns?.set(chatId, { messageId, state: cardState });
  let card = null;
  let activeRunRecorded = recordActiveRunSafely({
    chatId,
    messageId,
    sessionId: session.id,
    cardId: "",
    cardMessageId: "",
    startedAt: cardState.startedAt,
  }, "message-start");
  let finalCardFlushOk = false;
  let finalCardDelivery = null;
  let latestCardState = cardState;
  let lastCardTickAt = Date.now();
  const updateCard = async (state) => {
    observeRunText(state, card);
    if (state.terminal === "done") tasks?.finishRun(state);
    latestCardState = state;
    if (!card) return;
    if (activeRunRecorded && state.terminal === "running") touchActiveRunSafely(messageId);
    if (card.closed) return;
    if (state.terminal === "running") {
      if (!finalCardDelivery) {
        lastCardTickAt = Date.now();
        card.update(renderRunCard(state));
      }
      return;
    }
    finalCardDelivery ??= deliverTerminalCard({ messageId, state, card, formulaImageService, renderRunCard, log })
      .then(ok => { finalCardFlushOk = ok; });
    return finalCardDelivery;
  };

  let cardOpenAbandoned = false;
  const CARD_OPEN_DELIVERY_GRACE_MS = 1500;
  const awaitCardOpenBounded = async (graceMs = CARD_OPEN_DELIVERY_GRACE_MS) => {
    if (!CONFIG.useCards || cardOpenAbandoned) return card;
    if (card) {
      await finalCardDelivery;
      return card;
    }
    let timer;
    const settled = await Promise.race([
      cardOpenPromise.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), graceMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (!settled && !card) {
      cardOpenAbandoned = true;
      log("WARN", "card open still pending after answer ready; delivering fallback markdown immediately", {
        messageId,
        graceMs,
      });
    }
    if (card) await finalCardDelivery;
    return card;
  };

  const cardOpenPromise = (async () => {
    if (!CONFIG.useCards) return null;
    const cardOpenStartedAt = Date.now();
    try {
      const opened = await ManagedCard.open(
        chatId,
        CONFIG.replyToMessage || CONFIG.useThreadReply ? event.reply_to_message_id || (/^om_/.test(messageId) ? messageId : "") : "",
        renderRunCard(cardState),
        messageId,
      );
      if (cardOpenAbandoned) {
        log("WARN", "card opened after fallback already delivered; closing late card", {
          messageId,
          cardId: opened.cardId,
          cardOpenMs: Date.now() - cardOpenStartedAt,
        });
        const recalled = opened.messageId
          ? await recallMessage(opened.messageId).catch(() => false)
          : false;
        if (!recalled) {
          try {
            await opened.flush(renderSupersededCard(latestCardState));
          } catch {}
        }
        opened.close();
        return null;
      }
      card = opened;
      log("INFO", "card opened", {
        messageId,
        cardId: card.cardId,
        cardMessageId: card.messageId,
        cardCreateMs: card.cardCreateMs,
        cardSendMs: card.cardSendMs,
        cardOpenMs: Date.now() - cardOpenStartedAt,
        parallelWithCodex: true,
      });
      activeRunRecorded = recordActiveRunSafely({
        chatId,
        messageId,
        sessionId: session.id,
        cardId: card.cardId,
        cardMessageId: card.messageId,
        startedAt: cardState.startedAt,
      }, "card-open") || activeRunRecorded;
      await updateCard(latestCardState);
      return card;
    } catch (error) {
      log("WARN", "card open failed; falling back to markdown", {
        messageId,
        cardOpenMs: Date.now() - cardOpenStartedAt,
        error: String(error.message || error).slice(0, 1200),
      });
      return null;
    }
  })();

  const heartbeatMs = Number(CONFIG.cardHeartbeatMs || 0);
  const heartbeatTimer = heartbeatMs > 0
    ? setInterval(() => {
      if (!card || card.closed || latestCardState.terminal !== "running") return;
      if (Date.now() - lastCardTickAt < heartbeatMs - 500) return;
      void updateCard(latestCardState).catch(() => {});
    }, Math.min(4_000, Math.max(1_000, Math.floor(heartbeatMs / 2))))
    : null;
  heartbeatTimer?.unref?.();

  const recallStuckCard = async (reason) => {
    if (!card?.messageId) return false;
    const recalled = await recallMessage(card.messageId).catch(() => false);
    log(recalled ? "INFO" : "WARN", recalled ? "recalled stuck card after fallback delivery" : "failed to recall stuck card after fallback delivery", {
      messageId,
      cardId: card.cardId,
      cardMessageId: card.messageId,
      reason,
    });
    return recalled;
  };

  if (cardState.taskControls) queueViews.set(chatId, () => {
    if (card && !card.closed && latestCardState.terminal === "running") card.update(renderRunCard(latestCardState));
  });
  let deliveringReply = false;
  let completedText;
  let { acceptHistory, sessionUpdatedAtBeforeTurn } = prepared;
  try {
    const result = await runCodex(event, session, cardState, updateCard, { sessionUpdatedAtBeforeTurn });
    completedText = result.text;
    if (cardState.inputStage !== "refused") {
      cardState.inputStage = "accepted";
      acceptHistory?.();
    }
    acceptHistory = null;
    tasks?.finishRun(cardState);
    await awaitCardOpenBounded();
    recordNativeProgress(() => appendHistory(session, "assistant", result.text),
      { engine: CONFIG.engine, phase: "history", state: cardState, log });
    codexRunner.syncWarmSessionStamp?.(chatId, session);
    if (!finalCardFlushOk && card?.lastFlushUnconfirmed) {
      deliveringReply = true;
      throw Object.assign(new Error("Feishu write outcome unknown"), { code: "FEISHU_DELIVERY_UNKNOWN" });
    }
    if (!card || !finalCardFlushOk) {
      const formatted = formatAnswer(result, session, cardState);
      deliveringReply = true;
      await sendMarkdown(
        chatId,
        CONFIG.formulaRendering ? simplifySimpleFormulasInMarkdown(formatted) : formatted,
        "answer",
        messageId,
      );
      if (card && !finalCardFlushOk) await recallStuckCard("answer-fallback");
    } else if (latestCardState?.cardOverflowPages?.length) {
      deliveringReply = true;
      await larkClient.sendReplyPages(chatId, latestCardState.cardOverflowPages, messageId);
    } else if (latestCardState?.cardOverflowText) {
      deliveringReply = true;
      await sendMarkdown(
        chatId,
        `**${ENGINE_LABEL} 续发内容**\n\n${latestCardState.cardOverflowText}`,
        "answer-overflow",
        messageId,
      );
    }
    deliveringReply = false;
    stats.answered += 1;
    bridgeRuntime.interactionFeatures?.onRunAnswered({ messageId, chatId, text: result.text });
    if (activeRunRecorded) clearActiveRunSafely(messageId, "answer-completed");
    await maybeSendThreadHealthReminder(chatId, messageId, session, result, event, userContent).catch(error => {
      log("WARN", "thread health reminder failed", { messageId, error: errorText(error).slice(0, 500) });
    });
    log("INFO", "message answered", { messageId, sessionId: session.id, durationMs: result.durationMs });
  } catch (error) {
    if (acceptHistory && cardState.inputStage === "accepted") {
      acceptHistory();
      try { saveSessions(); } catch { /* Preserve the original error. */ }
    }
    if (stoppedJobs.has(messageId)) {
      stoppedJobs.delete(messageId);
      markRunInterrupted(cardState);
      await updateCard(cardState);
      await awaitCardOpenBounded();
      log("INFO", "codex job stopped by user", { messageId, chatId });
      return;
    }
    stats.failed += 1;
    if (deliveringReply) {
      // Keep the finished turn and any delivered part of its card intact.
      // A failed Feishu send is not a reason to re-run completed tools.
      const receipt = inputReceipt("delivery", error);
      log("ERROR", "Feishu answer delivery failed", { messageId, receipt, error: errorText(error).slice(0, 1000) });
      const key = tasks?.keepResult?.(event, session, completedText);
      const recovery = key ? " 若未收到，可在 30 分钟内发送 /status result " + key + " 取回已有回复，不会重新执行。" : "";
      await sendText(chatId, receipt + " 请先核对原会话，避免重复执行。" + recovery, "delivery-error", messageId).catch(() => {});
      return;
    }
    if (error && typeof error === "object" && !error.engine && CONFIG.engine) {
      error.engine = CONFIG.engine;
    }
    markRunError(cardState, error);
    const failure = cardState.failure || classifyCodexFailure(error);
    recordFailureStats(failure);
    await updateCard(cardState);
    await awaitCardOpenBounded();
    if (!card || !finalCardFlushOk) {
      const details = [
        `**${ENGINE_LABEL} 处理失败**`,
        ...(card ? ["动态卡片最终刷新失败，以下为本次错误说明。"] : []),
        failureShortText(failure),
        wrapCodeBlock(truncateCardText(errorText(error), 1500)),
      ];
      await sendMarkdown(chatId, details.join("\n\n"), card ? "error-fallback" : "error", messageId);
      if (card) await recallStuckCard("error-fallback");
    }
    throw error;
  } finally {
    if (bridgeRuntime.startingRuns?.get(chatId)?.messageId === messageId) bridgeRuntime.startingRuns.delete(chatId);
    stoppedJobs.delete(messageId);
    tasks?.bindRunResult?.(cardState);
    tasks?.endSteerInput?.(chatId, messageId);
    queueViews.delete(chatId);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (!cardOpenAbandoned) await awaitCardOpenBounded();
    if (activeRunRecorded) clearActiveRunSafely(messageId, "message-finally");
  }
}

function cleanupClearedDownloads(attachments) {
  discardDownloads(attachmentDir, attachments, log);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("uncaughtException", (error) => {
  log("ERROR", "uncaught exception", { error: String(error.stack || error) });
  shutdown(1);
});
process.on("unhandledRejection", (error) => {
  log("ERROR", "unhandled rejection", { error: String(error?.stack || error) });
  shutdown(1);
});
process.on("exit", () => {
  try {
    if (fs.existsSync(pidPath) && fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)) {
      fs.rmSync(pidPath, { force: true });
    }
  } catch {}
  try {
    fs.rmSync(stopPath, { force: true });
  } catch {}
  releaseSingleInstanceLock();
});

// Detach stale records under the instance lock. Delivery runs independently
// and never replaces the map containing newly accepted turns.
function startBridge() {
  repairStaleActiveRunsOnStartup();
  void hydrateOwnerUnionIdOnStartup().catch((error) => {
    log("WARN", "owner union_id startup hydration failed", { error: String(error?.stack || error) });
  });
  startConsumer();
  bridgeRuntime.interactionFeatures?.start();
}
startBridge();
