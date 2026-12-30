import { recordNativeProgress, flushBackgroundResult } from '../runtime/native-progress.mjs';
import { checkPlan, planError, rejectSidePlan, watchPlanAbort } from "../runtime/native-plan.mjs";
import { sideForkAction } from "../runtime/side-question.mjs";
import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
import { acpSelection } from "../runtime/native-selection.mjs";
import { sessionStatusLines, sessionListDate, resetThreadUsage } from '../sessions/session-status.mjs';
import { selectionNote } from "../sessions/local-title.mjs";
import { taskHelp } from "../commands/task-context.mjs";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSystemKeyFile } from '../config/key-files.mjs';
import { attachmentFingerprint } from '../commands/side-materials.mjs';
import { antigravityInputNotice, mayClipAntigravityInput } from './prompt-size.mjs';
import { inputReceipt } from '../logging/errors.mjs';
import nativeOptions from '../config/native-options.cjs';
import defaults from '../config/engine-defaults.cjs';
import { modelOptions, optionItems, optionValues, modelSelectionError } from './model-selection.mjs';
import crypto from 'node:crypto';
import { AntigravityAcpClient, acpAttachmentOptions, antigravityContent, antigravityEnvironment, safeMessage } from './acp-client.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { observeFileReads } from '../attachments/delivery.mjs';
import { stopNotice } from '../runtime/native-outcome.mjs';
import { sessionPage } from '../sessions/list-page.mjs';
import { processBinding } from '../runtime/native-identity.mjs';
import { createNativePrompts, withPendingPrompt } from '../runtime/native-prompts.mjs';
import {
  MODEL_USAGE_NOTE,
  PROVIDER_USAGE_NOTE,
  combineFallbackMarkdown,
  formatCompactModelCatalog,
  formatCompactProviderCatalog,
  formatModelStatusSummary,
  formatProviderStatusSummary,
} from '../feishu/cards/control-card-format.mjs';
import { formatAttachmentFailurePromptNote } from '../attachments/vision-guard.mjs';
import configuration from './configuration.cjs';
import accountLock from './account-lock.cjs';
import { updateFeishuToolContext } from '../claude/feishu-tools.mjs';
import { nativeMcpServers, nativeMcpFiles } from './mcp.mjs';
export { nativeMcpServers } from './mcp.mjs';
import { buildAccessContext, isOwnerDmContext } from '../sessions/access-control.mjs';
import { artifactRevision, assertExclusiveRefs, nativeRefs, requireSamePlan, trustedNativeHome, historyCount } from '../sessions/delete-plan.mjs';
import { compressIndexes, parseDeleteSelectionSpec } from '../sessions/delete-selection.mjs';
import {
  STEER_CANCELLED_BY_CLEARQUEUE_REPLY,
  ensureSteerEntry,
  hasSteerSelection,
  steerFileHint,
  isSteerEntryCancelled,
  markSteerEntryDispatched,
  removeSteerEntry,
} from '../runtime/steer-generation.mjs';
import {
  antigravityNativeArtifacts,
  antigravityIndexRevision,
  deleteAntigravityNativeConversation,
  getAntigravityConversationStamp,
  getAntigravityConversationState,
  getAntigravityLastCompactedAt,
  isAntigravityConversationBusy,
  isInAntigravityDesktopSidebar,
  listAntigravityNativeConversations,
  recoverInterruptedDesktopRun,
} from './native-sessions.mjs';
import {
  antigravityTranscriptPath,
  appendNativeLineage,
  buildCrossProviderHandoff,
  handoffMessages,
  extractPlainTurnsFromAntigravityTranscript,
  lineageSessionIds,
  normalizePendingProviderHandoff,
  prependProviderHandoff,
} from '../providers/context-handoff.mjs';

const { readCatalog, readJson, atomicJson, readEngineDefaults, writeEngineDefaults, selectProvider, assertOfficialAccount, EFFORTS, NATIVE_MODES } = configuration;
export const pendingProbeCleanups = new Set();
const EFFORT_ORDER = [...EFFORTS].filter(Boolean);
const EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;
// ACP can end with an executor diagnostic in the last text chunk.
// A warning, a translated explanation or a quoted status is still prose.
const ANTIGRAVITY_TRAILING_ERROR_LINE_RE = /^\s*⚠\uFE0F?\s*(?:agent executor error:|(?:UNAUTHENTICATED|PERMISSION_DENIED|RESOURCE_EXHAUSTED|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|INVALID_ARGUMENT|FAILED_PRECONDITION|CANCELLED|UNKNOWN|ABORTED|DATA_LOSS|NOT_FOUND|ALREADY_EXISTS|OUT_OF_RANGE|UNIMPLEMENTED)\s*\(code\s*[45]\d{2}\)\s*:)/u;
const ANTIGRAVITY_AUTH_401_RE = /UNAUTHENTICATED|\(code\s*401\)|invalid authentication credentials/i;

export function detectAntigravityResultError(text) {
  const body = String(text || '').trimEnd();
  const line = body.slice(body.lastIndexOf('\n') + 1).trim();
  if (!ANTIGRAVITY_TRAILING_ERROR_LINE_RE.test(line)) return null;
  return { message: line, isAuth401: ANTIGRAVITY_AUTH_401_RE.test(line) };
}

// agy 1.6.4 can end both a quoted diagnostic and an HTTP failure with
// identical ACP text + end_turn. Aggregate usage can belong to an earlier
// tool step. Never erase the text, infer a login change or retry on it.
function acpResultSignal(result, text = result?.text) {
  if (result?.stopReason && result.stopReason !== 'end_turn') return {};
  if (result?.awaitingAnswer || result?.usageAfterText) return {};
  const error = detectAntigravityResultError(text);
  if (!error) return {};
  if (!result?.stopReason) return { error };
  return { notice: '原生回合已结束。末尾有错误提示格式的文字，无法确认是报错还是引用。已保留原文，请先核对结果，未自动重试。' };
}

const AUTO_COMPACT_MIN_PREV_TOKENS = 80_000;
const AUTO_COMPACT_MIN_DROP_TOKENS = 50_000;
const AUTO_COMPACT_MIN_DROP_RATIO = 0.35;

export function detectAntigravityContextDropCompaction(prevUsedTokens, nextUsedTokens) {
  const prev = Number(prevUsedTokens);
  const next = Number(nextUsedTokens);
  if (!Number.isFinite(prev) || !Number.isFinite(next)) return false;
  if (prev < AUTO_COMPACT_MIN_PREV_TOKENS || next <= 0 || next >= prev) return false;
  const drop = prev - next;
  return drop >= Math.max(AUTO_COMPACT_MIN_DROP_TOKENS, prev * AUTO_COMPACT_MIN_DROP_RATIO);
}

function stripTrailingAntigravityErrorBlock(state) {
  if (!Array.isArray(state?.blocks) || !state.blocks.length) return;
  const last = state.blocks[state.blocks.length - 1];
  if (last?.kind !== 'text' || typeof last.content !== 'string') return;
  const lines = last.content.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length && ANTIGRAVITY_TRAILING_ERROR_LINE_RE.test(lines[lines.length - 1])) {
    lines.pop();
    const cleaned = lines.join('\n').trimEnd();
    if (cleaned) last.content = cleaned;
    else state.blocks.pop();
  }
}

function samePath(a, b) {
  if (!a || !b) return false;
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

export function extractAntigravityModelCatalog(models, configOptions) {
  const available = Array.isArray(models?.availableModels) ? models.availableModels : [];
  const { modelOpt, effortOpt } = modelOptions(configOptions);
  const thoughtLevels = optionValues(effortOpt);

  let currentBaseModel = String(modelOpt?.currentValue || '').trim();
  let currentEffort = String(effortOpt?.currentValue || '').trim().toLowerCase();
  const currentModelId = String(models?.currentModelId || '').trim();

  const baseModels = [];
  if (Array.isArray(modelOpt?.options) && modelOpt.options.length) {
    for (const opt of optionItems(modelOpt)) {
      const id = typeof opt === 'string' ? opt.trim() : String(opt?.value || opt?.id || '').trim();
      if (!id) continue;
      const name = typeof opt === 'string' ? id : String(opt?.name || id).trim();
      const matchedEfforts = new Set();
      for (const flat of available) {
        const flatId = String(flat?.modelId || '').trim();
        if (!flatId.startsWith(`${id}-`)) continue;
        const suffix = flatId.slice(id.length + 1).toLowerCase();
        if (EFFORTS.has(suffix) || thoughtLevels.includes(suffix)) matchedEfforts.add(suffix);
      }
      if (!matchedEfforts.size && id === currentBaseModel && thoughtLevels.length) {
        for (const lvl of thoughtLevels) matchedEfforts.add(lvl.toLowerCase());
      }
      const efforts = [...new Set([...EFFORT_ORDER, ...matchedEfforts])].filter(lvl => matchedEfforts.has(lvl));
      baseModels.push({ id, name, efforts });
    }
    if (!currentBaseModel && currentModelId) {
      const direct = baseModels.find((m) => m.id === currentModelId);
      if (direct) {
        currentBaseModel = direct.id;
      } else {
        const suffixMatch = currentModelId.match(EFFORT_SUFFIX_RE);
        if (suffixMatch) {
          const stripped = currentModelId.slice(0, -suffixMatch[0].length);
          if (baseModels.some((m) => m.id === stripped)) {
            currentBaseModel = stripped;
            if (!currentEffort) currentEffort = suffixMatch[1].toLowerCase();
          }
        }
      }
    }
  } else {
    for (const flat of available) {
      const id = String(flat?.modelId || '').trim();
      if (!id) continue;
      baseModels.push({ id, name: String(flat?.name || id).trim(), efforts: [...thoughtLevels] });
    }
    if (!currentBaseModel && currentModelId) currentBaseModel = currentModelId;
  }

  return {
    baseModels,
    availableModels: available,
    thoughtLevels: thoughtLevels.length ? thoughtLevels : null,
    currentModelId,
    currentBaseModel,
    currentEffort,
    hasSplitConfig: Boolean(Array.isArray(modelOpt?.options) && modelOpt.options.length),
  };
}

export function createAntigravityBridge({ config, getSession, getChatState, getChats, resetSession, saveSessions,
  userText, sendText, sendMarkdown, activeChildren, activeJobs, appendText, reduceEvent, markPhase,
  ensureDone, markInterrupted, markError, queueSummary, sharedSessions, log = null,
  interruptedRuns = [], isOwnerDm,
  pendingAttachments = null, cleanupClearedDownloads = null,
  interactionFeatures = null,
  createClient = (options) => new AntigravityAcpClient(options) }) {
  const getInteractionFeatures = () => (typeof interactionFeatures === 'function' ? interactionFeatures() : interactionFeatures);
  async function warnLongInput(event, content) {
    if (!event?.chat_id || !mayClipAntigravityInput(content)) return;
    try { await sendMarkdown(event.chat_id, antigravityInputNotice, 'antigravity-input-size', event.message_id || event.id); }
    catch { log?.('WARN', 'Antigravity input-size notice delivery failed', { messageId: event.message_id }); }
  }
  const withAttachmentLock = (chatId, fn) => (
    pendingAttachments?.withAttachmentLock
      ? pendingAttachments.withAttachmentLock(chatId, fn)
      : Promise.resolve().then(fn)
  );
  const takePendingForChat = (chatId, options) => (pendingAttachments?.take ? pendingAttachments.take(chatId, options) : []);
  const waitForDownloadsForChat = (chatId, options) => (
    pendingAttachments?.waitForDownloads ? pendingAttachments.waitForDownloads(chatId, options) : Promise.resolve()
  );
  const restorePendingForChat = (chatId, items) => {
    if (!items?.length) return;
    if (pendingAttachments?.restore) pendingAttachments.restore(chatId, items);
    else if (pendingAttachments?.add) pendingAttachments.add(chatId, items);
  };
  const cleanupPendingForChat = (chatId) => (pendingAttachments?.cleanup ? pendingAttachments.cleanup(chatId) : []);
  const permissions = createNativePrompts({ sendMarkdown,
    owner: e => isOwnerDm ? isOwnerDm(e.chat_id, e) : isOwnerDmContext(accessContextFor(e)) });
  const clients = new Set(); const listViews = new Map(); const deleteViews = new Map();
  // Capture only the previous process's runs, before startup repairs the cards.
  const startedAtMs = Date.now();
  const interrupted = new Map(interruptedRuns.filter((run) => run?.sessionId).map((run) => [run.sessionId, run]));
  const backgroundSessions = new Map();
  const warmSessions = new Map();
  const WARM_SESSION_LIMIT = 1;
  const modelCatalogCache = new Map();
  const MODEL_CATALOG_TTL_MS = 10 * 60_000;
  const IDLE_TTL_MS = config.antigravityIdleTtlMs !== undefined
    ? Math.max(0, Number(config.antigravityIdleTtlMs) || 0)
    : 30 * 60_000;
  const ERROR_STALL_MS = config.antigravityErrorStallMs !== undefined
    ? Math.max(0, Number(config.antigravityErrorStallMs) || 0)
    : 0;
  const BG_POLL_MS = Math.max(20, Number(config.antigravityBackgroundPollMs) || 3000);
  const BG_FLUSH_QUIET_MS = Math.max(20, Number(config.antigravityBackgroundFlushMs) || 2500);
  const BG_USAGE_FLUSH_MS = Math.max(10, Number(config.antigravityBackgroundUsageFlushMs) || 600);
  const BG_MAX_MS = Number(config.antigravityBackgroundTimeoutMs || 0);
  const runtimePath = path.join(config.stateDir, 'antigravity-runtime.json');
  const catalogRoot = config.antigravityDataRoot;
  const botConfiguration = () => config.antigravityBotConfig ? defaults.readSettings(config.antigravityBotConfig) : {};

  function catalogCacheKey(provider) {
    return crypto.createHash('sha256').update(JSON.stringify([
      provider.id, provider.accountId || '', provider.mode, provider.baseUrl || '', provider.envKey || '',
    ])).digest('hex');
  }

  function liveCatalogKey(provider) {
    return processBinding([catalogCacheKey(provider), provider.envKey ? process.env[provider.envKey] : ''],
      provider.mode === 'official' && catalogRoot ? [configuration.accountCatalogPath(catalogRoot)] : []);
  }

  function sameCatalogSource(runtime, provider) {
    // A disk snapshot cannot attest the secret behind an env var.
    if (provider.mode !== 'official') return false;
    if (!runtime || runtime.provider !== provider.id) return false;
    const legacyAccount = runtime.provider === 'official' ? 'current' : '';
    if ((runtime.accountId || legacyAccount) !== (provider.accountId || '')) return false;
    // Old snapshots have no endpoint identity. Only named official accounts
    // (or the same implicit official account) have no configurable endpoint.
    return runtime.catalogSource ? runtime.catalogSource === catalogCacheKey(provider) : provider.mode === 'official';
  }

  function higherContextUsage(current, candidate) {
    if (!candidate) return current || null;
    if (!current) return candidate;
    const score = (u) => {
      const p = Number(u?.percent);
      if (Number.isFinite(p) && p > 0) return p;
      const t = Number(u?.usedTokens);
      return Number.isFinite(t) && t > 0 ? t : null;
    };
    const cs = score(current);
    const ns = score(candidate);
    if (ns === null) return current;
    if (cs === null) return candidate;
    return ns >= cs ? candidate : current;
  }

  function syncAntigravityCompaction(session, target, state = null, { usageDrop = false, requested = false } = {}) {
    if (!session) return false;
    let detectedAt = null;
    if (session.antigravitySessionId && target?.geminiDir) {
      detectedAt = getAntigravityLastCompactedAt({
        geminiDir: target.geminiDir,
        appDataDir: target.appDataDir || session.antigravityAppDataDir || 'antigravity-cli',
        conversationId: session.antigravitySessionId,
      });
    }
    const currentAt = Number(session.lastCompactedAt) || 0;
    // A smaller context may also be a model/window change. Even /compact
    // can return normally without creating a compaction checkpoint.
    const nextAt = detectedAt && detectedAt > currentAt ? detectedAt : null;
    if (!nextAt) {
      if (state && (usageDrop || requested)) {
        state.meta.compactionNotice = requested ? "已提交压缩请求，未确认完成" : "上下文用量下降，未确认压缩";
      }
      if (state && currentAt && !state.meta.compactedAt) {
        state.meta.compactedAt = currentAt;
      }
      return false;
    }
    session.lastCompactedAt = nextAt;
    session.lastContextPeakUsage = session.lastContextUsage || null;
    if (state) {
      delete state.meta.compactionNotice;
      state.meta.compactedAt = nextAt;
      state.meta.contextPeakUsage = session.lastContextPeakUsage;
    }
    return true;
  }

  function settings(session) {
    const bot = botConfiguration();
    const active = defaults.activeDefaults(bot, readEngineDefaults(catalogRoot), session?.providerOverride, 'official');
    const provider = selectProvider(catalogRoot, active.provider);
    const sameBotSource = !bot.provider?.id || bot.provider.id === provider.id;
    const defaultModel = active.model || (sameBotSource && bot.provider?.model) || provider.model || '';
    const defaultReasoning = active.reasoning || (sameBotSource ? bot.provider?.reasoning ?? provider.effort : provider.effort) || '';
    return { model: session?.modelOverride || defaultModel, provider: provider.id,
      accountAlias: provider.accountId || '', reasoning: session?.reasoningOverride || defaultReasoning,
      requestedReasoning: session?.reasoningOverride || defaultReasoning,
      permissionMode: bot.antigravity?.permissionMode || '',
      ...(configuration.coversOwnerDialogs(bot.antigravity) && { fullAccessScope: bot.antigravity.fullAccessScope }),
      ...(configuration.coversOwnerPlans(bot.antigravity) && { ownerPlanExecution: true }),
      reasoningMapping: { supported: true, mapped: false }, serviceTier: '' };
  }

  function observedCatalogFor(provider) {
    const cached = modelCatalogCache.get(liveCatalogKey(provider));
    if (cached && cached.fetchedAt <= Date.now() && Date.now() - cached.fetchedAt < MODEL_CATALOG_TTL_MS) {
      return cached.catalog || extractAntigravityModelCatalog(cached.models, cached.configOptions);
    }
    const runtime = readJson(runtimePath, null);
    const age = Date.now() - Date.parse(runtime?.observedAt);
    if (sameCatalogSource(runtime, provider) && age >= 0 && age < MODEL_CATALOG_TTL_MS) {
      return extractAntigravityModelCatalog(runtime.models, runtime.configOptions);
    }
    return null;
  }

  function displayModelInfo(session, explicitCatalog = null) {
    const selected = settings(session);
    const bot = botConfiguration();
    const active = defaults.activeDefaults(bot, readEngineDefaults(catalogRoot), selected.provider);
    const provider = selectProvider(catalogRoot, selected.provider);
    const sameBotSource = !bot.provider?.id || bot.provider.id === provider.id;
    const catalog = explicitCatalog || observedCatalogFor(provider);
    let configuredModel = selected.model;
    let configuredEffort = selected.reasoning;
    if (catalog?.hasSplitConfig && configuredModel) {
      const direct = catalog.baseModels.find((m) => m.id === configuredModel);
      if (!direct) {
        const suffixMatch = configuredModel.match(EFFORT_SUFFIX_RE);
        if (suffixMatch) {
          const stripped = configuredModel.slice(0, -suffixMatch[0].length);
          if (catalog.baseModels.some((m) => m.id === stripped)) {
            configuredModel = stripped;
            if (!configuredEffort) configuredEffort = suffixMatch[1].toLowerCase();
          }
        }
      }
    }
    const effectiveModel = configuredModel || catalog?.currentBaseModel || catalog?.currentModelId || '';
    const catalogModel = catalog?.currentBaseModel || catalog?.currentModelId || '';
    const effectiveEffort = configuredEffort || (catalogModel === effectiveModel && catalog?.currentEffort) || '';
    const unlisted = Boolean(configuredModel && catalog && !catalog.baseModels?.some(item => item.id === configuredModel));
    const modelSource = session.modelOverride
      ? '会话覆盖'
      : active.model ? '引擎默认' : sameBotSource && bot.provider?.model ? 'Bot 默认' : provider.model ? '渠道默认' : '官方默认';
    const effortSource = session.reasoningOverride
      ? '会话覆盖'
      : active.reasoning ? '引擎默认' : sameBotSource && bot.provider?.reasoning ? 'Bot 默认' : provider.effort ? '渠道默认' : '官方默认';
    return {
      selected,
      provider,
      catalog,
      effectiveModel,
      effectiveEffort,
      unlisted, catalogModel,
      modelSource,
      effortSource,
      modelText: effectiveModel ? `${effectiveModel}（${modelSource}）` : '官方默认（首次运行或 `/model list` 后可见具体 ID）',
      effortText: effectiveEffort ? `${effectiveEffort}（${effortSource}）` : '官方默认',
    };
  }

  function isDesktopSidebarOwned({ geminiDir, appDataDir, conversationId } = {}) {
    return Boolean(
      appDataDir === 'antigravity'
      && conversationId
      && isInAntigravityDesktopSidebar({
        geminiDir: geminiDir || config.antigravityDesktopGeminiDir,
        appDataDir,
        conversationId,
      }),
    );
  }

  function resolveSessionTarget(session, provider) {
    if (provider.mode === 'gemini-api') {
      return {
        geminiDir: config.antigravityHome,
        appDataDir: provider.id ? `antigravity-api-${provider.id}` : 'antigravity-cli',
      };
    }
    const desktopDir = String(config.antigravityDesktopGeminiDir || '').trim();
    if (session?.antigravitySessionId) {
      const existingHome = session.antigravityHome || '';
      const existingAppDir = session.antigravityAppDataDir || '';
      if (existingAppDir === 'antigravity' && existingHome) {
        return { geminiDir: sharedSessions?.sessionHome(session) || existingHome, appDataDir: 'antigravity' };
      }
      if (existingHome && (!desktopDir || !samePath(existingHome, desktopDir))) {
        return { geminiDir: sharedSessions?.sessionHome(session) || existingHome, appDataDir: existingAppDir || 'antigravity-cli' };
      }
    }
    // New Feishu-created conversations always live in Bridge's own native CLI store
    // (antigravity-cli) rather than polluting Desktop's ~/.gemini/antigravity directory
    // where the running Desktop sidebar does not display them and /delete would refuse to remove them.
    // Conversations created in Desktop still appear in /list all and bind to Desktop via /switch.
    return { geminiDir: sharedSessions?.sessionHome(session) || config.antigravityHome, appDataDir: 'antigravity-cli' };
  }

  const viewKey = (event) => `${event.chat_id}\0${event.sender_id || ''}`;
  const accessContextFor = (event) => (
    sharedSessions?.accessContextForEvent
      ? sharedSessions.accessContextForEvent(event)
      : buildAccessContext(event, { config })
  );

  function collectNativeConversations(chat, accessCtx) {
    if (!isOwnerDmContext(accessCtx)) return [];
    const seenNativeIds = new Set();
    for (const item of chat.sessions || []) {
      const currentId = String(item.antigravitySessionId || '').trim();
      if (currentId) seenNativeIds.add(currentId);
      for (const archivedId of lineageSessionIds(item.antigravitySessionLineage)) seenNativeIds.add(archivedId);
    }
    const sources = [];
    if (config.antigravityDesktopGeminiDir) {
      sources.push({ geminiDir: config.antigravityDesktopGeminiDir, appDataDir: 'antigravity', sourceLabel: '客户端侧边栏' });
    }
    if (config.antigravityHome) {
      sources.push({ geminiDir: config.antigravityHome, appDataDir: 'antigravity-cli', sourceLabel: 'Bridge 原生库' });
    }
    const results = [];
    for (const src of sources) {
      for (const item of listAntigravityNativeConversations({ geminiDir: src.geminiDir, appDataDir: src.appDataDir, limit: Infinity })) {
        if (seenNativeIds.has(item.conversationId)) continue;
        seenNativeIds.add(item.conversationId);
        const desktopSidebar = src.appDataDir === 'antigravity'
          && isInAntigravityDesktopSidebar({ geminiDir: src.geminiDir, appDataDir: src.appDataDir, conversationId: item.conversationId });
        results.push({
          ...item,
          desktopSidebar,
          sourceLabel: desktopSidebar ? '客户端侧边栏' : 'Bridge 原生库',
        });
      }
    }
    return results.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  }

  function resolveBridgeOrNativeTarget(event, target, { forDeletion = false } = {}) {
    const accessCtx = accessContextFor(event);
    const chat = getChatState(event.chat_id, accessCtx);
    const trimmed = String(target || '').trim();
    const matches = chat.sessions.filter((item) => item.id === trimmed || item.antigravitySessionId === trimmed);
    if (!trimmed || matches.length > 1) return null;
    const direct = matches[0];
    if (direct) return { kind: 'bridge', session: direct };
    if (/^[1-9]\d*$/.test(trimmed)) {
      const view = listViews.get(viewKey(event));
      if (view && Date.now() - view.at <= 5 * 60_000) {
        const entry = view.items?.[Number(trimmed) - 1];
        if (entry) {
          if (entry.kind === 'native') {
            const native = collectNativeConversations(chat, accessCtx)
              .find(item => item.conversationId === entry.native.conversationId && item.geminiDir === entry.native.geminiDir);
            return native ? { kind: 'native', native } : null;
          }
          const found = chat.sessions.find((item) => item.id === entry.id);
          if (found) return { kind: 'bridge', session: found };
        }
        if (trimmed.length < 6) return null;
      } else if (trimmed.length < 6) {
        throw new Error('请先 /list 获取最新会话序号');
      }
    }
    if (forDeletion && trimmed.length < 6) return null;
    const nativeMatches = collectNativeConversations(chat, accessCtx)
      .filter((item) => item.conversationId === trimmed || item.conversationId.startsWith(trimmed));
    if (nativeMatches.length !== 1) return null;
    const nativeMatch = nativeMatches[0];
    if (nativeMatch) return { kind: 'native', native: nativeMatch };
    return null;
  }

  function resolveSession(event, target) {
    const resolved = resolveBridgeOrNativeTarget(event, target);
    return resolved?.kind === 'bridge' ? resolved.session : null;
  }

  const permissionUnavailable = '原生请求没有提供可唯一确认的单次授权选项。本次工具未获授权。';
  function requestPermission(event, request, side, session, plan, planning = Boolean(plan)) {
    const tool = request.toolCall || {};
    const name = safeMessage(tool.name || tool.kind || '工具').replace(/[^a-zA-Z0-9_.:-]/g, '') || '工具';
    const label = side ? 'Antigravity 插问' + (side.id ? ' ' + side.id : '') : 'Antigravity';
    const reasons = { denied: 'SIDE_APPROVAL_DENIED', delivery: 'SIDE_APPROVAL_DELIVERY',
      expired: 'SIDE_APPROVAL_EXPIRED' };
    const lifetime = side?.signal || plan?.signal;
    const signal = lifetime && request.signal ? AbortSignal.any([lifetime, request.signal]) : lifetime || request.signal;
    return permissions.ask({ event, context: { side }, signal,
      valid: side ? side.valid : () => (!plan || plan.isCurrent()) && getSession(event.chat_id, accessContextFor(event))?.id === session.id &&
        (!request.sessionId || !session.antigravitySessionId || request.sessionId === session.antigravitySessionId),
      title: label + ' 申请执行 **' + name + '**' +
        (planning ? '\n来自「先做计划」。本次原生请求需要单独确认，许可仅对本次调用有效。' : '') +
        (side?.separateGrant ? '\n本次由独立插问申请单次授权。主任务的完全执行设置不变。' : ''),
      details: { ...(tool.title && { title: tool.title }), ...(tool.locations?.length && { locations: tool.locations }),
        ...(tool.rawInput != null || tool.args != null ? { input: tool.rawInput ?? tool.args } : {}) },
      onFinish: reason => {
        if (side && reasons[reason]) side.denied(request.signal?.aborted ? 'SIDE_APPROVAL_CANCELLED' : reasons[reason]);
      },
    });
  }

  function ownerPlanAllowed(event, selected) {
    return configuration.coversOwnerPlans(selected) && event?.chat_type === 'p2p' && Boolean(event.sender_id) &&
      (!event.synthetic || event.synthetic_source === 'card') &&
      (isOwnerDm ? isOwnerDm(event.chat_id, event) === true : isOwnerDmContext(accessContextFor(event)));
  }

  function ownerSideMode(session, event, selected) {
    const mode = selected.permissionMode;
    if (mode !== 'always-proceed') return mode;
    if (!configuration.coversOwnerDialogs(selected)) return '';
    // A temporary plan overrides the saved permission without changing it.
    const chat = event.chat_id;
    const parent = activeJobs.get(chat) || warmSessions.get(chat) || backgroundSessions.get(chat);
    if ((parent?.sessionId ?? parent?.session?.id) === session.id &&
        (parent?.planning || parent?.client?.permissionMode === 'plan' ||
         parent?.client?.runtime?.modes?.currentModeId === 'plan')) return 'plan';
    return mode;
  }

  function newClient(session, event, onEvent = () => {}, targetOverride = null, readerDir = '', readRoots = [], sidePermission = null, planSelection = null) {
    const readOnly = Boolean(readerDir);
    const selected = planSelection || sidePermission?.selection || settings(session);
    const provider = selectProvider(catalogRoot, selected.provider);
    assertOfficialAccount(catalogRoot, provider);
    const apiKey = provider.mode === 'gemini-api' ? process.env[provider.envKey] : '';
    if (provider.mode === 'gemini-api' && !apiKey) throw new Error(`渠道 ${provider.name} 密钥尚未加载，请在客户端保存渠道后重启空闲 Bot`);
    const target = targetOverride || resolveSessionTarget(session, provider);
    return createClient({
      command: config.antigravityCli.command,
      cwd: readerDir || session?.antigravityWorkspace || config.workspace,
      sideReader: readOnly,
      geminiDir: target.geminiDir,
      appDataDir: target.appDataDir,
      logFile: path.join(config.logDir, 'antigravity-acp.log'),
      provider: { ...provider, apiKey },
      // Only the native process selects permission behavior. Any request
      // it still sends must go through the original owner decision path.
      permissionMode: readOnly ? 'plan' : selected.permissionMode,
      // Temporary planning keeps the native plan session. Never infer a
      // process grant from a saved ordinary mode, a preview or an old Bot.
      ownerPlanExecution: !readOnly && selected.permissionMode === 'plan' && selected.ownerPlanExecution === true &&
        ownerPlanAllowed(event, settings(session)),
      additionalDirectories: [...new Set([...(readOnly ? [] : [config.antigravityToolsRoot]), ...readRoots].filter(Boolean))],
      disableMcp: config.disableMcp, totalTimeoutMs: config.codexTimeoutMs,
      idleTimeoutMs: config.codexIdleTimeoutMs,
      onPermission: sidePermission?.handle || ((request) => !readOnly && requestPermission(event, request, null, session)),
      onEvent,
      onStarted: (child) => { activeChildren.set(child.pid, { child, label: 'Antigravity CLI' }); },
      onClosed: (child) => { activeChildren.delete(child.pid); },
    });
  }

  function acpProcessBinding(session, target, provider) {
    const cwd = session?.antigravityWorkspace || config.workspace;
    const files = nativeMcpFiles({ ...target, cwd, additionalDirectories: [config.antigravityToolsRoot] });
    const settingsFile = target?.geminiDir && path.join(target.geminiDir, target.appDataDir || 'antigravity-cli', 'settings.json');
    // First launch creates an empty global MCP file and writes the expected
    // profile marker. Neither change is a new account, policy or tool set.
    const settings = settingsFile ? readJson(settingsFile, {}) : {};
    if (provider.mode === 'gemini-api' && settings.modelProvider === 'gemini') delete settings.modelProvider;
    return processBinding([liveCatalogKey(provider), config.disableMcp, config.antigravityCli.command, cwd, settings],
      [config.antigravityMcpConfig, ...files.filter(file => fs.statSync(file, { throwIfNoEntry: false })?.size)]);
  }

  function sessionFingerprint(session, selected, target, binding) {
    return JSON.stringify([
      binding,
      session?.id || '',
      session?.antigravitySessionId || '',
      selected?.provider || '',
      selected?.model || '',
      selected?.reasoning || '',
      selected?.permissionMode || '', selected?.fullAccessScope || '',
      selected?.ownerPlanExecution === true,
      target?.geminiDir || '',
      target?.appDataDir || '',
      session?.antigravityWorkspace || config.workspace || '',
    ]);
  }

  function flushBackgroundBuffer(entry) {
    return flushBackgroundResult(entry, { engine: "Antigravity", log, saveSessions, sendMarkdown, sendText, getInteractionFeatures });
  }

  function clearBackgroundTimers(entry) {
    if (!entry) return;
    clearInterval(entry.pollTimer);
    clearTimeout(entry.flushTimer);
    cancelTimeout(entry.maxTimer);
    entry.pollTimer = null;
    entry.flushTimer = null;
    entry.maxTimer = null;
  }

  function releaseEntryLeases(entry) {
    if (!entry || entry.leasesReleased) return;
    entry.leasesReleased = true;
    try { entry.releaseAccount?.(); } catch {}
    try { entry.releaseSession?.(); } catch {}
  }

  async function retireBackgroundSession(chatId, reason = 'retired', { interrupt = false, flush = true } = {}) {
    const entry = backgroundSessions.get(chatId);
    if (!entry) return false;
    backgroundSessions.delete(chatId);
    entry.retired = true;
    clearBackgroundTimers(entry);
    if (flush) await flushBackgroundBuffer(entry);
    else entry.outOfTurnText = '';
    if (interrupt && !entry.client.closed) {
      try { entry.client.interrupt(); } catch {}
    }
    clients.delete(entry.client);
    try { await entry.client.close(); } catch {}
    releaseEntryLeases(entry);
    return true;
  }

  async function demoteBackgroundToWarm(chatId, entry) {
    if (!entry || entry.retired || backgroundSessions.get(chatId) !== entry) return false;
    backgroundSessions.delete(chatId);
    entry.retired = true;
    clearBackgroundTimers(entry);
    await flushBackgroundBuffer(entry);
    releaseEntryLeases(entry);
    if (
      IDLE_TTL_MS > 0
      && !entry.client.closed
      && !entry.client.stopped
      && entry.session?.antigravitySessionId
      && typeof entry.client.prompt === 'function'
      && !activeJobs.has(chatId)
      && !backgroundSessions.has(chatId)
    ) {
      parkWarmSession({
        chatId,
        session: entry.session,
        client: entry.client,
        target: entry.target,
        fingerprint: entry.fingerprint,
        nativeStamp: nativeConversationStamp(entry.target, entry.session.antigravitySessionId),
      });
    } else {
      clients.delete(entry.client);
      try { await entry.client.close(); } catch {}
    }
    return true;
  }

  function parkBackgroundSession({ chatId, session, client, target, selected, fingerprint, releaseAccount, releaseSession, replyMessageId, event, planUploads }) {
    const entry = {
      chatId,
      session,
      client,
      target,
      selected,
      fingerprint,
      releaseAccount,
      releaseSession,
      replyMessageId,
      event,
      outOfTurnText: '',
      flushSeq: 0,
      flushChain: Promise.resolve(),
      flushTimer: null,
      pollTimer: null,
      maxTimer: null,
      lastEventAt: Date.now(),
      idleStreak: 0,
      backgroundActivity: false,
      pendingApprovals: 0,
      parkedAt: Date.now(),
      retired: false,
      leasesReleased: false,
    };
    backgroundSessions.set(chatId, entry);

    const scheduleOutOfTurnFlush = (delayMs) => {
      if (entry.retired) return;
      clearTimeout(entry.flushTimer);
      entry.flushTimer = setTimeout(() => { void flushBackgroundBuffer(entry); }, delayMs);
      entry.flushTimer?.unref?.();
    };

    client.onPermission = async (request) => {
      if (entry.retired || backgroundSessions.get(chatId) !== entry) return false;
      entry.backgroundActivity = true;
      if (planUploads) {
        const decision = sideReadDecision(request.toolCall || {}, client.cwd || config.workspace, planUploads);
        if (decision === 'key' || decision === 'unselected') return false;
      }
      entry.pendingApprovals++;
      try { return await requestPermission(event, request, null, session, null, Boolean(planUploads)); }
      finally {
        entry.pendingApprovals--;
        entry.lastEventAt = Date.now();
        entry.idleStreak = 0;
      }
    };
    client.onEvent = (item) => {
      if (entry.retired || backgroundSessions.get(chatId) !== entry) return;
      entry.backgroundActivity = true;
      const update = item.update || {};
      entry.lastEventAt = Date.now();
      entry.idleStreak = 0;
      if (item.type === 'session_info_update' && update.title && !session.userRenamed) {
        session.title = update.title;
        recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'title', log });
      }
      if (item.type === 'usage_update') {
        const prevUsed = Number(session.lastContextUsage?.usedTokens || 0);
        session.lastContextUsage = {
          usedTokens: update.used,
          contextWindow: update.size,
          percent: update.size > 0 ? Math.round(update.used / update.size * 1000) / 10 : null,
          updatedAt: Date.now(),
        };
        session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
        syncAntigravityCompaction(session, target, null, {
          usageDrop: detectAntigravityContextDropCompaction(prevUsed, update.used),
        });
        recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'usage', log });
        if (entry.outOfTurnText.trim()) scheduleOutOfTurnFlush(BG_USAGE_FLUSH_MS);
      }
      if (item.type === 'agent_message_chunk' && update.content?.type === 'text') {
        entry.outOfTurnText += update.content.text;
        scheduleOutOfTurnFlush(BG_FLUSH_QUIET_MS);
      }
    };

    entry.pollTimer = setInterval(() => {
      if (entry.retired || backgroundSessions.get(chatId) !== entry) return;
      if (client.closed || client.stopped) {
        void retireBackgroundSession(chatId, 'client-closed', { interrupt: false, flush: true });
        return;
      }
      const hasTools = Boolean(client.hasPendingTools?.());
      const dbState = session.antigravitySessionId
        ? getAntigravityConversationState({ geminiDir: target.geminiDir, appDataDir: target.appDataDir, conversationId: session.antigravitySessionId })
        : { exists: false, running: false, notFullyIdle: false };
      const recentEvent = Date.now() - entry.lastEventAt < BG_POLL_MS;
      const stillActive = hasTools || entry.pendingApprovals > 0 || recentEvent || (dbState.exists && (dbState.running || dbState.notFullyIdle));
      if (stillActive) {
        entry.idleStreak = 0;
      } else {
        entry.idleStreak += 1;
        if (entry.idleStreak >= 2) {
          void demoteBackgroundToWarm(chatId, entry);
        }
      }
    }, BG_POLL_MS);
    entry.pollTimer?.unref?.();

    if (BG_MAX_MS > 0) entry.maxTimer = scheduleTimeout(() => {
      if (backgroundSessions.get(chatId) === entry) {
        void retireBackgroundSession(chatId, 'background-timeout', { interrupt: true, flush: true });
      }
    }, BG_MAX_MS);
    entry.maxTimer?.unref?.();

    client.closedPromise?.then(() => {
      if (backgroundSessions.get(chatId) === entry) {
        void retireBackgroundSession(chatId, 'process-exited', { interrupt: false, flush: true });
      }
    });
    return entry;
  }

  // ACP can return end_turn before the summary DB commits IDLE. Keep the
  // existing background handler and both leases before the next turn or plan.
  // A real event or inconclusive read leaves the normal background poll in charge.
  async function settleTurnSummary(entry, signal) {
    const { chatId, client, session, target } = entry;
    const conversationId = session.antigravitySessionId;
    let consecutiveIdle = 0;
    for (let sample = 0; sample < 10; sample++) {
      await new Promise(resolve => setTimeout(resolve, 160));
      if (signal?.aborted || entry.retired || backgroundSessions.get(chatId) !== entry ||
          entry.backgroundActivity || client.closed || client.stopped || client.hasPendingTools?.() ||
          !conversationId || conversationId !== session.antigravitySessionId || conversationId !== client.sessionId) return;
      const state = getAntigravityConversationState({ geminiDir: target.geminiDir, appDataDir: target.appDataDir, conversationId });
      if (!state.exists || !state.status) return;
      consecutiveIdle = state.status === 'CASCADE_RUN_STATUS_IDLE' && !state.notFullyIdle ? consecutiveIdle + 1 : 0;
      if (consecutiveIdle >= 2) {
        await demoteBackgroundToWarm(chatId, entry);
        return;
      }
    }
  }

  function nativeConversationStamp(target, conversationId) {
    if (!target?.geminiDir || !target?.appDataDir || !conversationId) return '';
    return getAntigravityConversationStamp({
      geminiDir: target.geminiDir,
      appDataDir: target.appDataDir,
      conversationId,
    });
  }

  async function retireWarmSession(chatId, _reason = 'retired') {
    const entry = warmSessions.get(chatId);
    if (!entry) return false;
    warmSessions.delete(chatId);
    entry.retired = true;
    cancelTimeout(entry.timer);
    entry.timer = null;
    clients.delete(entry.client);
    try { await entry.client.close(); } catch {}
    return true;
  }

  async function retireWarm(chatId, { all = false } = {}) {
    if (all) {
      const ids = [...warmSessions.keys()];
      let count = 0;
      for (const id of ids) {
        if (await retireWarmSession(id, 'stop-all')) count += 1;
      }
      return count;
    }
    return (await retireWarmSession(chatId, 'user-stop')) ? 1 : 0;
  }

  async function retireWarmMatching({ sessionIds = [], nativeIds = [] } = {}) {
    const sidSet = new Set(sessionIds.filter(Boolean));
    const nidSet = new Set(nativeIds.filter(Boolean));
    if (!sidSet.size && !nidSet.size) return 0;
    let count = 0;
    for (const [chatId, entry] of [...warmSessions.entries()]) {
      if ((entry.sessionId && sidSet.has(entry.sessionId)) || (entry.nativeSessionId && nidSet.has(entry.nativeSessionId))) {
        if (await retireWarmSession(chatId, 'session-deleted')) count += 1;
      }
    }
    return count;
  }

  function syncWarmSessionStamp(chatId, session) {
    const entry = warmSessions.get(chatId);
    if (!entry || !session || entry.sessionId !== session.id) return false;
    entry.sessionUpdatedAt = session.updatedAt ?? null;
    if (entry.target && entry.nativeSessionId) {
      entry.nativeStamp = nativeConversationStamp(entry.target, entry.nativeSessionId);
    }
    return true;
  }

  function parkWarmSession({ chatId, session, client, target = null, fingerprint, nativeStamp }) {
    const existing = warmSessions.get(chatId);
    if (existing && existing.client !== client) {
      void retireWarmSession(chatId, 'replaced');
    }
    client.onEvent = () => {};
    client.onPermission = async () => false;
    const entry = {
      chatId,
      sessionId: session.id,
      nativeSessionId: session.antigravitySessionId,
      target,
      sessionUpdatedAt: session.updatedAt ?? null,
      nativeStamp,
      fingerprint,
      client,
      timer: null,
      retired: false,
    };
    entry.timer = scheduleTimeout(() => {
      if (warmSessions.get(chatId) === entry) {
        void retireWarmSession(chatId, 'idle-ttl');
      }
    }, IDLE_TTL_MS);
    entry.timer.unref?.();
    warmSessions.set(chatId, entry);
    while (warmSessions.size > WARM_SESSION_LIMIT) {
      const oldest = warmSessions.keys().next().value;
      void retireWarmSession(oldest, 'capacity');
    }
    client.closedPromise?.then(() => {
      if (warmSessions.get(chatId) === entry) {
        void retireWarmSession(chatId, 'process-exited');
      }
    });
    return entry;
  }

  async function stopBackground(chatId, { all = false } = {}) {
    await retireWarm(chatId, { all });
    if (all) {
      const ids = [...backgroundSessions.keys()];
      let count = 0;
      for (const id of ids) {
        if (await retireBackgroundSession(id, 'stop-all', { interrupt: true, flush: true })) count += 1;
      }
      return count;
    }
    return (await retireBackgroundSession(chatId, 'user-stop', { interrupt: true, flush: true })) ? 1 : 0;
  }

  function hasBackground(chatId) {
    return backgroundSessions.has(chatId);
  }

  function hasWarm(chatId) {
    return warmSessions.has(chatId);
  }

  async function run(event, session, state, onState, contentOverride, options = {}) {
    try {
      return await runInternal(event, session, state, onState, contentOverride, options);
    } catch (error) {
      if (error && typeof error === 'object' && !error.engine) error.engine = 'antigravity';
      throw error;
    }
  }

  function prepareAntigravityCrossProviderHandoff(session, targetProvider, fromProviderHint = '') {
    const targetId = String(targetProvider?.id || targetProvider || '').trim();
    if (!session || !targetId) return 'unchanged';
    const nextAppDataDir = targetProvider?.mode === 'gemini-api'
      ? `antigravity-api-${targetId}`
      : 'antigravity-cli';
    const existingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);

    if (!session.antigravitySessionId && existingHandoff) {
      if (
        existingHandoff.sourceNativeId
        && existingHandoff.fromProvider === targetId
        && existingHandoff.toProvider !== targetId
      ) {
        session.antigravitySessionId = existingHandoff.sourceNativeId;
        session.antigravitySourceId = targetId;
        if (existingHandoff.sourceHome) session.antigravityHome = existingHandoff.sourceHome;
        if (existingHandoff.sourceAppDataDir) session.antigravityAppDataDir = existingHandoff.sourceAppDataDir;
        session.pendingProviderHandoff = null;
        return 'restored-original';
      }
      if (existingHandoff.toProvider !== targetId) {
        session.pendingProviderHandoff = { ...existingHandoff, toProvider: targetId };
        session.antigravitySourceId = targetId;
        session.antigravityHome = config.antigravityHome;
        session.antigravityAppDataDir = nextAppDataDir;
        return 'clean-handoff';
      }
      return 'unchanged';
    }

    if (!session.antigravitySessionId) return 'unchanged';
    const sourceId = String(session.antigravitySourceId || fromProviderHint || '').trim();
    if (!sourceId || sourceId === targetId) return 'unchanged';

    const oldSessionId = session.antigravitySessionId;
    const oldHome = session.antigravityHome || config.antigravityHome;
    const oldAppDataDir = session.antigravityAppDataDir || 'antigravity-cli';
    session.antigravitySessionLineage = appendNativeLineage(session.antigravitySessionLineage, {
      sessionId: oldSessionId,
      provider: sourceId,
      home: oldHome,
      appDataDir: oldAppDataDir,
      at: Date.now(),
    });
    let fallbackTurns = [];
    if (handoffMessages(session).length < 2) {
      const transcriptFile = antigravityTranscriptPath({
        geminiDir: oldHome,
        appDataDir: oldAppDataDir,
        conversationId: oldSessionId,
      });
      if (transcriptFile) fallbackTurns = extractPlainTurnsFromAntigravityTranscript(transcriptFile);
    }
    session.pendingProviderHandoff = buildCrossProviderHandoff({
      messages: handoffMessages(session),
      initialGoal: session.initialGoal,
      fallbackTurns,
      fromProvider: sourceId,
      toProvider: targetId,
      sourceNativeId: oldSessionId,
      sourceHome: oldHome,
      sourceAppDataDir: oldAppDataDir,
    });
    resetThreadUsage(session);
    session.antigravitySessionId = '';
    session.antigravitySourceId = targetId;
    session.antigravityHome = config.antigravityHome;
    session.antigravityAppDataDir = nextAppDataDir;
    return 'clean-handoff';
  }

  function reportAcpEvent(item, { onProgress, onTool, onSearch }) {
    const u = item.update || {};
    if (item.type === 'agent_message_chunk') return onProgress?.('generating');
    if (item.type === 'agent_thought_chunk') return onProgress?.('working');
    if (!['tool_call', 'tool_call_update'].includes(item.type)) return;
    const search = /^search_web\b/i.test(u.title || u.name || '');
    if (u.toolCallId) {
      const completed = ['completed', 'failed', 'cancelled', 'canceled'].includes(u.status);
      const tool = u.name || (/^read_file\b/i.test(u.title || '') ? 'read_file' : u.kind);
      onTool?.({ id: u.toolCallId, type: search ? 'webSearch' : 'dynamicToolCall', tool,
        status: completed ? u.status : 'inProgress' }, completed);
    }
    if (item.type === 'tool_call' && search) onSearch?.();
    if (['completed', 'failed', 'cancelled', 'canceled'].includes(u.status)) {
      return onProgress?.(u.status === 'completed' ? 'toolDone' : u.status === 'failed' ? 'toolFailed' : 'toolCancelled');
    }
    if (search) onProgress?.('searching');
    else if (u.kind === 'read' || /^read_file\b/i.test(u.title || '')) onProgress?.('reading');
    else if (u.kind === 'execute') onProgress?.('command');
    else if (['edit', 'delete', 'move'].includes(u.kind)) onProgress?.('editing');
    else if (item.type === 'tool_call') onProgress?.('tool');
  }

  function modeReport(item) {
    const u = item.update || {};
    return item.type === 'current_mode_update' ? u.currentModeId
      : item.type === 'config_option_update' && Array.isArray(u.configOptions)
        ? u.configOptions.find(o => o.category === 'mode' || o.id === 'mode')?.currentValue : undefined;
  }

  async function runInternal(event, session, state, onState, contentOverride, options = {}) {
    if (session.engine && session.engine !== 'antigravity') throw new Error('此会话属于其他内核，请 /new 创建 Antigravity 会话');
    const plan = options.nativePlan;
    const planning = plan?.action === 'plan' ? plan : null;
    const selected = settings(session); const startedAt = Date.now();
    if (plan && (session.pendingProviderHandoff || backgroundSessions.has(event.chat_id) ||
        (session.antigravitySessionId && session.antigravitySourceId && session.antigravitySourceId !== selected.provider) ||
        (!planning && selected.permissionMode === 'plan'))) throw planError();
    if (plan && (!event.sender_id || event.chat_type !== 'p2p' || !(isOwnerDm
      ? isOwnerDm(event.chat_id, event) : isOwnerDmContext(accessContextFor(event))))) {
      throw Object.assign(new Error('未核验规划请求的主人权限，已拒绝。'), { code: 'SIDE_POLICY' });
    }
    if (planning) {
      selected.ownerPlanExecution = ownerPlanAllowed(event, selected);
      selected.permissionMode = 'plan';
    }
    const planUploads = planning && sideUploads(planning.selectedFiles || event.attachments || []);
    const provider = selectProvider(catalogRoot, selected.provider);
    const compactBefore = session.lastCompactedAt;
    const waiting = backgroundSessions.get(event.chat_id);
    if (waiting?.client.pendingQuestions?.size && waiting.session.id === session.id) {
      // The next session/prompt answers a *specific* live question. A queued
      // job, a shared document comment or a different speaker cannot answer it.
      if (event.synthetic || event.sender_id !== waiting.event?.sender_id || !event.sender_id ||
          (event.sender_union_id && waiting.event?.sender_union_id && event.sender_union_id !== waiting.event.sender_union_id) ||
          event.attachments?.length || event.attachmentFailures?.length) {
        throw Object.assign(new Error('原生提问正等待原发送人的文字答复。'), { code: 'ANTIGRAVITY_WAITING_ANSWER' });
      }
    }
    const handoffPrepared = prepareAntigravityCrossProviderHandoff(session, provider);
    if (handoffPrepared !== 'unchanged') {
      await retireWarmSession(event.chat_id, 'provider-change');
      await retireBackgroundSession(event.chat_id, 'provider-change', { interrupt: true, flush: true });
      saveSessions();
    }
    const target = resolveSessionTarget(session, provider);
    const processKey = acpProcessBinding(session, target, provider);
    const sourceKey = liveCatalogKey(provider);
    const desiredFingerprint = sessionFingerprint(session, selected, target, processKey);
    const checkCursor = () => {
      if (plan) checkPlan(plan, session.antigravitySessionId, plan.cursor && nativeConversationStamp(target, session.antigravitySessionId), processKey);
    };
    checkCursor();

    let reusedClient = false;
    let client;
    let releaseSession = null;
    let releaseAccount = null;

    if (config.larkCli && event) {
      updateFeishuToolContext({ ...config, workspace: session.antigravityWorkspace || config.workspace }, event);
    }

    const parked = backgroundSessions.get(event.chat_id);
    if (parked) {
      if (parked.fingerprint === desiredFingerprint && !parked.client.closed && !parked.client.stopped) {
        backgroundSessions.delete(event.chat_id);
        parked.retired = true;
        clearBackgroundTimers(parked);
        await flushBackgroundBuffer(parked);
        client = parked.client;
        releaseSession = parked.releaseSession;
        releaseAccount = parked.releaseAccount;
        reusedClient = true;
      } else {
        await retireBackgroundSession(event.chat_id, 'session-replaced', { interrupt: true, flush: true });
      }
    }

    if (!reusedClient) {
      if (session.antigravitySessionId && target.appDataDir === 'antigravity'
        && isAntigravityConversationBusy({ geminiDir: target.geminiDir, appDataDir: target.appDataDir, conversationId: session.antigravitySessionId })) {
        await retireWarmSession(event.chat_id, 'desktop-busy');
        releaseSession = await recoverInterruptedDesktopRun({
          config, session, target, sharedSessions, run: interrupted.get(session.id), startedAtMs, log,
        });
        if (!releaseSession) throw Object.assign(
          new Error('该对话正在 Antigravity 客户端中运行，请等待客户端本轮结束后再在飞书续接。'),
          { engine: 'antigravity', code: 'ANTIGRAVITY_DESKTOP_BUSY' },
        );
      }
      interrupted.delete(session.id);
      if (!releaseSession && sharedSessions) {
        releaseSession = sharedSessions.acquireAsync ? await sharedSessions.acquireAsync(session) : sharedSessions.acquire(session);
      }
      try { releaseAccount = accountLock.acquireOfficialLease(catalogRoot, provider); }
      catch (error) { releaseSession?.(); throw error; }

      const warm = warmSessions.get(event.chat_id);
      if (warm) {
        const currentStamp = nativeConversationStamp(target, session.antigravitySessionId);
        const expectedUpdatedAt = options.sessionUpdatedAtBeforeTurn !== undefined
          ? options.sessionUpdatedAtBeforeTurn
          : (session.updatedAt ?? null);
        const mismatches = [];
        if (warm.fingerprint !== desiredFingerprint) mismatches.push('fingerprint');
        if (warm.sessionId !== session.id) mismatches.push('sessionId');
        if (warm.nativeSessionId !== session.antigravitySessionId) mismatches.push('nativeSessionId');
        if (warm.sessionUpdatedAt !== expectedUpdatedAt) mismatches.push('sessionUpdatedAt');
        if (warm.nativeStamp !== currentStamp) mismatches.push('nativeStamp');
        if (warm.client.closed) mismatches.push('closed');
        if (warm.client.stopped) mismatches.push('stopped');
        const warmValid = mismatches.length === 0;
        if (warmValid) {
          warmSessions.delete(event.chat_id);
          warm.retired = true;
          cancelTimeout(warm.timer);
          warm.timer = null;
          client = warm.client;
          reusedClient = true;
        } else {
          log?.('INFO', 'retiring stale Antigravity warm session', {
            chatId: event.chat_id,
            sessionId: session.id,
            mismatches,
          });
          const sameConversation = warm.sessionId === session.id
            || Boolean(warm.nativeSessionId && warm.nativeSessionId === session.antigravitySessionId);
          if (sameConversation) {
            await retireWarmSession(event.chat_id, 'stale-or-replaced');
          } else {
            void retireWarmSession(event.chat_id, 'stale-or-replaced');
          }
        }
      }
    }

    let flushTimer; let flushing = Promise.resolve();
    const flush = () => { clearTimeout(flushTimer); flushTimer = null; flushing = flushing.catch(() => {}).then(() => onState?.(state)); return flushing; };
    const schedule = () => { if (!flushTimer) flushTimer = setTimeout(() => { void flush().catch(() => {}); }, 150); };
    let initialized = reusedClient;
    let activeAttempt = null;
    const clearAttemptWatchdog = (attemptCtx = activeAttempt) => {
      if (!attemptCtx?.watchdogTimer) return;
      cancelTimeout(attemptCtx.watchdogTimer);
      attemptCtx.watchdogTimer = null;
    };
    const armAttemptWatchdog = (attemptCtx, detectedErr) => {
      if (!attemptCtx || ERROR_STALL_MS <= 0) return;
      attemptCtx.detectedError = detectedErr;
      if (attemptCtx.watchdogTimer) return;
      attemptCtx.watchdogTimer = scheduleTimeout(() => {
        attemptCtx.watchdogTimer = null;
        if (activeAttempt !== attemptCtx || attemptCtx.settled) return;
        const activeClient = attemptCtx.client;
        if (activeClient?.stopped) {
          const stopErr = Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
          try { activeClient.fail?.(stopErr); } catch {}
          try { if (!activeClient.closed) void activeClient.close?.().catch?.(() => {}); } catch {}
          attemptCtx.triggerStall?.({ userStopped: true });
          return;
        }
        const currentErr = attemptCtx.detectedError || detectedErr;
        attemptCtx.watchdogFired = true;
        const stallErr = Object.assign(new Error(currentErr.message), {
          engine: 'antigravity',
          code: 'ANTIGRAVITY_ERROR_STALL',
          antigravityResultError: currentErr,
        });
        try { activeClient?.fail?.(stallErr); } catch {}
        try { if (!activeClient?.closed) void activeClient?.close?.().catch?.(() => {}); } catch {}
        attemptCtx.triggerStall?.({ stalledError: currentErr });
      }, ERROR_STALL_MS);
      attemptCtx.watchdogTimer.unref?.();
    };
    let planModeChanged = false, protectedFile;
    // Check only the Bridge's own protected material. The native agent
    // chooses its operations and requests the owner's approval as usual.
    const protectedTarget = (tool, requesting = false) => {
      const decision = sideReadDecision(tool, client.cwd || config.workspace, planUploads);
      if (requesting && decision === 'unselected') {
        planning.onRestriction('已拒绝对未选中附件或对附件原件的非读取请求。');
        return true;
      }
      if (decision === 'key' || decision === 'unselected') {
        protectedFile = Object.assign(new Error(decision === 'key' ? '原生规划触及受保护的系统密钥文件。' : '原生规划触及未选中的附件。'),
          { code: decision === 'key' ? 'SIDE_KEY_FILE' : 'SIDE_POLICY' });
        return true;
      }
      return false;
    };
    const trackRead = observeFileReads(planning?.selectedFiles || event.attachments, notice => { if (state) state.fileReadNotice = notice; });
    const foregroundOnEvent = (item) => {
      trackRead(item);
      if (planning && activeAttempt && (!item.sessionId || item.sessionId === session.antigravitySessionId)) {
        const reported = modeReport(item);
        if (reported && reported !== 'plan') {
          planModeChanged = true;
          client.interrupt();
          return;
        }
        if (item.type === 'tool_call' && protectedTarget(item.update || {})) {
          client.interrupt();
          return;
        }
        if (item.type === 'permission_unavailable') planning.onRestriction(permissionUnavailable);
        reportAcpEvent(item, planning);
      }
      if (item.type === 'permission_unavailable') {
        if (state) { state.meta.approvalNotice = permissionUnavailable; schedule(); }
        return;
      }
      if (item.type === 'model_catalog_refresh') {
        log?.('INFO', 'Antigravity model catalog unavailable, refreshing before submit');
        if (state) { markPhase(state, 'reconnecting', { connection: 'recovering' }); schedule(); }
        return;
      }
      const update = item.update;
      if (item.type === 'tool_call' || item.type === 'tool_call_update') state?.captureChange?.(update);
      if (item.type === 'session_info_update' && update.title && !session.userRenamed) { session.title = update.title; recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'title', log, state }); }
      if (item.type === 'usage_update') {
        const prevUsed = Number(session.lastContextUsage?.usedTokens || 0);
        session.lastContextUsage = { usedTokens: update.used, contextWindow: update.size,
          percent: update.size > 0 ? Math.round(update.used / update.size * 1000) / 10 : null, updatedAt: Date.now() };
        session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
        if (state) {
          state.meta.contextUsage = session.lastContextUsage;
          state.meta.contextPeakUsage = session.lastContextPeakUsage;
        }
        syncAntigravityCompaction(session, target, state, {
          usageDrop: detectAntigravityContextDropCompaction(prevUsed, update.used),
        });
        recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'usage', log, state });
      }
      if (activeAttempt && !activeAttempt.settled) {
        if (state && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(item.type)) state.inputStage = 'accepted';
        if (ERROR_STALL_MS > 0 && item.type === 'agent_message_chunk' && update.content?.type === 'text') {
          const chunkText = String(update.content.text || '');
          if (chunkText) {
            activeAttempt.segmentText += chunkText;
            const detected = detectAntigravityResultError(activeAttempt.segmentText);
            if (activeAttempt.detectedError) {
              const paragraphs = activeAttempt.segmentText.split(/\r?\n\s*\r?\n/).filter((p) => p.trim());
              if (paragraphs.length >= 2 && !detectAntigravityResultError(paragraphs.at(-1))) {
                clearAttemptWatchdog(activeAttempt);
                activeAttempt.detectedError = null;
                activeAttempt.recoveredAfterError = true;
                activeAttempt.segmentText = paragraphs.at(-1) || '';
              } else if (detected) {
                armAttemptWatchdog(activeAttempt, detected);
              } else if (!/^\s*(?:See\s+https?:|https?:\/\/)/i.test(chunkText)) {
                clearAttemptWatchdog(activeAttempt);
                activeAttempt.detectedError = null;
                activeAttempt.recoveredAfterError = true;
              }
            } else if (detected) {
              armAttemptWatchdog(activeAttempt, detected);
            }
          }
        } else if (['agent_thought_chunk', 'tool_call', 'tool_call_update', 'usage_update'].includes(item.type)) {
          if (activeAttempt.detectedError || activeAttempt.watchdogTimer) {
            clearAttemptWatchdog(activeAttempt);
            activeAttempt.detectedError = null;
            activeAttempt.recoveredAfterError = true;
          }
          activeAttempt.segmentText = '';
        }
      }
      if (!state) return;
      if (item.type === 'agent_message_chunk' && update.content?.type === 'text') { appendText(state, update.content.text); markPhase(state, 'model_streaming', { connection: 'connected' }); }
      else if (item.type === 'agent_thought_chunk') markPhase(state, 'model_thinking', { connection: 'connected' });
      else if (item.type === 'tool_call' || item.type === 'tool_call_update') {
        const tool = { type: 'tool', id: update.toolCallId, name: update.name || update.kind || String(update.title || '').match(/^[\w.:-]+/)?.[0] };
        if (item.type === 'tool_call' || (update.toolCallId && ['pending', 'in_progress', 'running'].includes(update.status))) reduceEvent(state, { type: 'item.started', item: { ...tool, input: update.rawInput || update.args } });
        if (['completed', 'failed', 'cancelled', 'canceled'].includes(update.status)) {
          reduceEvent(state, { type: 'item.completed', item: { ...tool, output: update.rawOutput || update.content,
            status: update.status } });
        }
      }
      else if (initialized) markPhase(state, 'model_thinking', { connection: 'connected' });
      schedule();
    };
    const foregroundOnPermission = request => withPendingPrompt(state, schedule, async () => {
      if (!planning) return requestPermission(event, request, null, session);
      if (!planning.isCurrent() || planning.signal.aborted || planModeChanged ||
          (request.sessionId && request.sessionId !== session.antigravitySessionId) || protectedTarget(request.toolCall || {}, true)) return false;
      planning.onApproval(true);
      planning.onProgress('approval');
      try { return await requestPermission(event, request, null, session, planning); }
      finally { planning.onApproval(false); }
    });

    if (!reusedClient) {
      try { client = newClient(session, event, foregroundOnEvent, target, '', [], null, planning ? selected : null); }
      catch (error) { releaseAccount?.(); releaseSession?.(); throw error; }
      clients.add(client);
    } else {
      client.onEvent = foregroundOnEvent;
    }
    client.onPermission = foregroundOnPermission;

    let resolveFinished;
    const finished = new Promise((resolve) => { resolveFinished = resolve; });
    const job = {
      client, mode: 'antigravity', planning: Boolean(planning), sessionId: session.id, messageId: event.message_id || event.id, startedAt, finished,
      clearGeneration: 0, pendingSteerEntries: [], steerInFlight: null,
      ...(reusedClient ? { pid: client.child?.pid, threadId: session.antigravitySessionId } : {}),
    };
    activeJobs.set(event.chat_id, job);
    let runSucceeded = false;
    let shouldPark = false;
    let settlingSummary = false;
    const unwatch = watchPlanAbort(planning, () => client.interrupt());
    try {
      checkCursor();
      if (state) { state.meta.engine = 'antigravity'; markPhase(state, reusedClient ? 'model_thinking' : 'initializing', { connection: reusedClient ? 'connected' : 'starting' }); schedule(); }
      let result = null;
      // One native prompt per input. A warning in generated text, even a
      // 401, cannot prove that no model or tool work has happened.
      {
        if (!reusedClient) {
          const opened = await client.openSession({
            sessionId: session.antigravitySessionId || '',
            mcpServers: nativeMcpServers({ ...config, ...target, workspace: session.antigravityWorkspace || config.workspace }, event),
            model: selected.model,
            effort: selected.reasoning,
            mode: selected.permissionMode,
          });
          if (plan && (!opened.sessionId || (session.antigravitySessionId && opened.sessionId !== session.antigravitySessionId))) throw planError();
          initialized = true;
          const effectiveAppDataDir = client.appDataDir || target.appDataDir || 'antigravity-cli';
          target.appDataDir = effectiveAppDataDir;
          session.engine = 'antigravity';
          session.antigravitySessionId = opened.sessionId;
          session.antigravitySourceId = selected.provider;
          session.antigravityHome = target.geminiDir || session.antigravityHome || config.antigravityHome;
          session.antigravityAppDataDir = effectiveAppDataDir;
          session.antigravityWorkspace ||= config.workspace;
          planning?.bind(opened.sessionId);
          syncAntigravityCompaction(session, target, state);
          saveSessions();
          const observedCatalog = extractAntigravityModelCatalog(opened.models, opened.configOptions);
          if (observedCatalog.baseModels.length) rememberCatalog(sourceKey, opened, observedCatalog);
          recordNativeProgress(() => atomicJson(runtimePath, { engine: 'antigravity', version: client.runtime.agentInfo?.version,
            bridgePid: process.pid, skipPermissionsArg: client.skipPermissionsArg, planning: Boolean(planning),
            sessionId: opened.sessionId, pid: client.child?.pid, provider: selected.provider,
            accountId: selected.accountAlias, catalogSource: catalogCacheKey(provider), models: opened.models, configOptions: opened.configOptions,
            modes: opened.modes, observedAt: new Date().toISOString(), geminiDir: target.geminiDir, appDataDir: effectiveAppDataDir }), { engine: 'antigravity', phase: 'diagnostic', log });
          Object.assign(job, { pid: client.child?.pid, threadId: opened.sessionId });
          if (state) {
            state.threadId = opened.sessionId;
            const resolvedModel = observedCatalog.currentBaseModel || selected.model || observedCatalog.currentModelId;
            const resolvedEffort = observedCatalog.currentEffort || selected.reasoning;
            if (resolvedModel) state.meta.model = resolvedEffort ? `${resolvedModel} (${resolvedEffort})` : resolvedModel;
            markPhase(state, 'model_thinking', { connection: 'connected' });
            schedule();
          }
        } else {
          if (syncAntigravityCompaction(session, target, state)) recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'compaction', log, state });
          if (state) {
            state.threadId = session.antigravitySessionId || client.sessionId;
            const info = displayModelInfo(session);
            if (info.effectiveModel) state.meta.model = info.effectiveEffort ? `${info.effectiveModel} (${info.effectiveEffort})` : info.effectiveModel;
            schedule();
          }
        }
        if (planning && reusedClient) planning.bind(session.antigravitySessionId);
        if (plan && (plan.isCurrent?.() === false || session.pendingProviderHandoff ||
            (plan.cursor && plan.cursor.id !== session.antigravitySessionId))) throw planError();
        const baseUserText = contentOverride ?? userText(event.content, event.message_type || event.msg_type);
        const failurePromptNote = formatAttachmentFailurePromptNote(event.attachmentFailures, config.maxFileAttachmentBytes);
        const pendingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);
        const body = [baseUserText, failurePromptNote].filter(Boolean).join('\n\n');
        // A native slash command must remain at the start of the ACP text.
        const fullUserText = pendingHandoff && /^\/[\w:-]+(?:\s|$)/u.test(baseUserText)
          ? [body, pendingHandoff.text].join('\n\n') : prependProviderHandoff(body, pendingHandoff);
        const promptInput = antigravityContent(fullUserText, event.attachments, { ...acpAttachmentOptions(client),
              cardReferences: event.cardReferences,
              onAttachments: label => { if (state) state.attachmentDelivery = label; } });
        let triggerStall = null;
        const stallPromise = new Promise((resolve) => { triggerStall = resolve; });
        const attemptCtx = {
          client,
          segmentText: '',
          detectedError: null,
          recoveredAfterError: false,
          watchdogTimer: null,
          watchdogFired: false,
          settled: false,
          triggerStall,
        };
        activeAttempt = attemptCtx;
        let turnResult = null;
        let resultErr = null;
        if (state) {
          if (state.stopRequested) throw Object.assign(new Error('任务已停止'), { code: 'USER_STOP' });
          state.inputStage = 'sending';
          if (state.meta) state.meta.selection = acpSelection(selected, client.runtime, reusedClient, config.debugCards);
        }
        const promptPromise = Promise.resolve().then(async () => {
          planning?.signal.throwIfAborted();
          if (planning && (!planning.isCurrent() ||
              (selected.ownerPlanExecution && !ownerPlanAllowed(event, settings(session))))) throw planError();
          planning?.onInputStage('sending');
          let response = await client.prompt(promptInput);
          while (planning && response.awaitingAnswer) {
            if (!response.text?.trim() || planModeChanged || !planning.isCurrent()) throw planError();
            planning.onInputStage('accepted');
            const answers = await planning.onQuestion([{ id: 'reply', question: response.text }], planning.signal);
            const text = answers?.reply?.answers?.[0];
            planning.signal.throwIfAborted();
            if (!text?.trim() || !planning.isCurrent() || planModeChanged || client.sessionId !== session.antigravitySessionId ||
                (selected.ownerPlanExecution && !ownerPlanAllowed(event, settings(session)))) throw planError();
            planning.onInputStage('sending');
            response = await client.prompt([{ type: 'text', text }]);
          }
          planning?.signal.throwIfAborted();
          if (protectedFile) throw protectedFile;
          if (planModeChanged) throw planError('PLAN_MODE');
          return response;
        });
        promptPromise.catch(() => {});
        try {
          const raced = await Promise.race([
            promptPromise.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
            stallPromise.then((stalled) => ({ ok: false, stalled })),
          ]);
          attemptCtx.settled = true;
          clearAttemptWatchdog(attemptCtx);
          if (raced.stalled?.userStopped) {
            throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
          }
          if (raced.stalled?.stalledError) {
            resultErr = raced.stalled.stalledError;
          } else if (!raced.ok) {
            if (raced.error?.code === 'ANTIGRAVITY_ERROR_STALL' && raced.error.antigravityResultError) {
              resultErr = raced.error.antigravityResultError;
            } else {
              throw raced.error;
            }
          } else {
            turnResult = raced.value;
            if (state) state.inputStage = turnResult.stopReason === 'refusal' ? 'refused' : 'accepted';
            await warnLongInput(event, promptInput);
            if (turnResult.stopReason === 'refusal' && !turnResult.text) throw Object.assign(new Error('模型拒绝回答'), { code: 'MODEL_REFUSAL' });
            const signal = acpResultSignal(turnResult,
              ERROR_STALL_MS > 0 && attemptCtx.recoveredAfterError ? attemptCtx.segmentText : turnResult.text);
            resultErr = signal.error;
            if (signal.notice) turnResult = { ...turnResult, diagnosticNotice: signal.notice };
          }
        } finally {
          attemptCtx.settled = true;
          clearAttemptWatchdog(attemptCtx);
          if (activeAttempt === attemptCtx) activeAttempt = null;
        }
        if (resultErr) {
          if (state) {
            if (state.meta?.upstreamRetry) delete state.meta.upstreamRetry;
            stripTrailingAntigravityErrorBlock(state);
          }
          throw Object.assign(new Error(resultErr.message), {
            engine: 'antigravity',
            code: resultErr.isAuth401 ? 'ANTIGRAVITY_AUTH_401' : 'ANTIGRAVITY_EXECUTOR_ERROR',
            retried401: false,
          });
        }
        if (pendingHandoff) {
          session.pendingProviderHandoff = null;
          recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'handoff', log, state });
        }
        if (state?.meta?.upstreamRetry) delete state.meta.upstreamRetry;
        result = turnResult;
      }
      const usage = result.usage || {};
      const rawPromptText = String(contentOverride ?? userText(event.content, event.message_type || event.msg_type) ?? '');
      const manualCompact = /^\s*\/compact(?:\s|$)/i.test(rawPromptText);
      syncAntigravityCompaction(session, target, state, { requested: manualCompact && session.lastCompactedAt === compactBefore });
      const counted = Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens);
      session.lastTokenUsage = counted ? { total: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens ?? usage.inputTokens + usage.outputTokens },
        modelContextWindow: session.lastContextUsage?.contextWindow || null } : null;
      session.updatedAt = Date.now();
      recordNativeProgress(saveSessions, { engine: 'antigravity', phase: 'result', log, state });
      if (state) {
        state.meta.inputTokens = usage.inputTokens;
        state.meta.outputTokens = usage.outputTokens;
        state.meta.awaitingAnswer = Boolean(result.awaitingAnswer);
        state.meta.stopNotice = result.awaitingAnswer ? '原生提问等待答复。请由原发送人在此会话直接发文字，附件可在答复后另发。'
          : result.unconfirmedStop ? '原生结束原因未识别，未确认任务完整结束。' : result.diagnosticNotice || stopNotice(result.stopReason);
        ensureDone(state, result.text); state.meta.durationMs = Date.now() - startedAt; await flush(); }
      runSucceeded = true;
      const dbState = session.antigravitySessionId
        ? getAntigravityConversationState({ geminiDir: target.geminiDir, appDataDir: target.appDataDir, conversationId: session.antigravitySessionId })
        : { exists: false, running: false, notFullyIdle: false };
      shouldPark = !client.closed && !client.stopped && (
        Boolean(client.hasPendingTools?.())
        || Boolean(dbState.exists && (dbState.running || dbState.notFullyIdle))
      );
      settlingSummary = result.stopReason === 'end_turn' && dbState.status === 'CASCADE_RUN_STATUS_RUNNING' && !client.hasPendingTools?.();
      if (planning) planning.onRestriction(client.runtime?.modes?.currentModeId === 'plan'
        ? '反重力已回报原会话 plan 模式。' : '已请求原会话 plan 模式，尚未收到模式回报。');
      return { text: result.text || '(Antigravity 没有返回文字)', durationMs: Date.now() - startedAt,
        ...(planning && { planCursor: { id: session.antigravitySessionId, binding: acpProcessBinding(session, target, provider),
          revision: nativeConversationStamp(target, session.antigravitySessionId) },
          partial: state.meta.stopNotice || (!result.text?.trim() ? '未收到方案正文。' : '') }),
        tokens: counted ? `${usage.inputTokens}↑ ${usage.outputTokens}↓` : "" };
    } catch (error) {
      if (planning && !planning.signal.aborted && (protectedFile || planModeChanged)) error = protectedFile || planError('PLAN_MODE');
      error.engine = 'antigravity';
      if (state) { if (error.code === 'USER_STOP') markInterrupted(state); else markError(state, error); await flush(); }
      throw error;
    } finally {
      unwatch();
      clearAttemptWatchdog();
      activeAttempt = null;
      permissions.cancelWhere(p => !p.context.side && p.event === event);
      clearTimeout(flushTimer);
      if (activeJobs.get(event.chat_id)?.client === client) activeJobs.delete(event.chat_id);
      resolveFinished?.();
      if (runSucceeded && shouldPark && !client.closed && !client.stopped) {
        const parked = parkBackgroundSession({
          chatId: event.chat_id,
          session,
          client,
          target,
          selected,
          fingerprint: sessionFingerprint(session, selected, target, processKey),
          releaseAccount,
          releaseSession,
          replyMessageId: event.message_id || event.id,
          event,
          planUploads,
        });
        if (settlingSummary) await settleTurnSummary(parked, planning?.signal);
        if (planning && backgroundSessions.get(event.chat_id) === parked) {
          planning.onRestriction('原生会话尚未确认空闲。请等后台活动结束后再调整或确认计划。');
        }
      } else if (runSucceeded && IDLE_TTL_MS > 0 && !client.closed && !client.stopped && session.antigravitySessionId && typeof client.prompt === 'function') {
        // Release cross-Bot leases immediately so other Bots can switch/run this session while warm!
        releaseAccount?.();
        releaseSession?.();
        parkWarmSession({
          chatId: event.chat_id,
          session,
          client,
          target,
          fingerprint: sessionFingerprint(session, selected, target, processKey),
          nativeStamp: nativeConversationStamp(target, session.antigravitySessionId),
        });
      } else {
        clients.delete(client);
        await client.close();
        releaseAccount?.();
        releaseSession?.();
      }
    }
  }

  function rememberCatalog(key, result, catalog, fetchedAt = Date.now()) {
    const entry = {
      models: result.models || { availableModels: [] },
      configOptions: result.configOptions || [],
      modes: result.modes || null,
      thoughtLevels: catalog.thoughtLevels,
      catalog,
      fetchedAt,
    };
    if (!catalog.baseModels.length) throw modelSelectionError('ANTIGRAVITY_MODEL_CATALOG');
    modelCatalogCache.set(key, entry);
    return entry;
  }

  function sideReadDecision(tool, cwd, uploads) {
    const kind = String(tool.kind || '').toLowerCase();
    const name = String(tool.name || '').toLowerCase();
    const fileRead = name === 'read_file' && kind === 'read';
    const paths = new Set();
    for (const src of [tool.rawInput, tool.args]) {
      if (src && typeof src === 'object') {
        for (const key of ['Path', 'path', 'file_path', 'filePath', 'FilePath', 'AbsolutePath', 'TargetFile', 'target']) {
          if (typeof src[key] === 'string' && src[key].trim()) paths.add(src[key]);
        }
      }
    }
    if (Array.isArray(tool.locations)) {
      for (const loc of tool.locations) {
        if (typeof loc?.path === 'string' && loc.path.trim()) paths.add(loc.path);
      }
    }
    if (!paths.size) {
      if (name === 'search_web' && kind === 'search') return 'allow';
      // ACP "read" covers data as well as files. A named non-file lookup
      // can be shown to the owner for one decision. Never grant it here.
      if (kind === 'read' && name && name !== 'read_file' && !tool.locations?.length &&
          (tool.rawInput != null || tool.args != null)) return 'request';
      return 'deny';
    }
    let selected = 0;
    for (const raw of paths) {
      try {
        const file = /^file:/i.test(raw) ? fileURLToPath(raw) : raw;
        if (/^[\\/]{2}/.test(file) || file.includes('\0')) return 'deny';
        const exact = path.resolve(cwd, file);
        if (isSystemKeyFile(exact)) return 'key';
        const managed = uploads?.contains(exact);
        if (managed) {
          if (!fileRead || !uploads.matches(exact)) return 'unselected';
          selected++;
        }
        const real = fs.realpathSync.native(exact);
        if (isSystemKeyFile(real)) return 'key';
        if (uploads?.contains(real) && (!managed || !samePath(real, uploads.expected(exact)))) return 'unselected';
      } catch (error) {
        // A nonexistent target is reported by read_file, not a key-file refusal.
        if (error?.code !== 'ENOENT') return 'deny';
      }
    }
    if (!fileRead) return kind === 'read' && name ? 'request' : 'deny';
    if (selected) return selected === paths.size ? 'attachment' : 'unselected';
    return 'allow';
  }

  function sideUploads(files) {
    const root = path.resolve(config.workspace, config.attachmentRelDir || '.codex-feishu-attachments');
    const within = (base, file) => {
      const rel = path.relative(base, file);
      return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
    };
    // Win32 can expand the same directory from RUNNER~1 to runneradmin.
    // Recognise only the verified directory prefix. Resolving an arbitrary
    // tool path first would also accept junctions pointing at selected files.
    let nativeRoot = root;
    if (process.platform === 'win32' && /~\d+(?:\.|[\\/]|$)/.test(root)) {
      try {
        if (samePath(root, fs.realpathSync(root))) nativeRoot = fs.realpathSync.native(root);
      } catch { /* Missing or unverified root retains the strict spelling check. */ }
    }
    const contains = file => within(root, file) || (nativeRoot !== root && within(nativeRoot, file));
    const expected = file => nativeRoot !== root && within(root, file)
      ? path.join(nativeRoot, path.relative(root, file)) : file;
    const selected = files.filter(file => file?.path && path.isAbsolute(file.path) && contains(file.path))
      .map(file => ({ path: file.path, real: expected(file.path), stamp: file.sideStamp }));
    const matches = (file, original) => {
      const real = expected(file);
      const item = original || selected.find(entry => samePath(entry.real, real));
      if (!item || isSystemKeyFile(file) || isSystemKeyFile(real)) return false;
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.nlink !== 1 || !samePath(real, fs.realpathSync.native(file)) ||
            (nativeRoot !== root && !samePath(file, fs.realpathSync(file)))) return false;
        const stamp = attachmentFingerprint(st);
        if (!item.stamp) item.stamp = stamp;
        return item.stamp === stamp;
      } catch { return false; }
    };
    if (selected.some(file => !matches(file.path, file))) {
      throw Object.assign(new Error('本次附件已变化或不可读取'), { code: 'SIDE_INPUT' });
    }
    return { contains, matches, expected, roots: selected.length ? [root] : [] };
  }

  async function askSide(session, { signal, prompt, kind, attachments = [], inheritedPrompt, onFallback, ownerEvent, onResult, onSearch, onProgress, onTool, onInputStage, onAttachments,
    continuation, onContinuation, selectedFiles = attachments, sideId, isCurrent, onApproval, onRestriction, onPartial, onRead, onSelection,
    sideInput, sideContext, cardReferences, needsParentHistory = false, onQuestion }) {
    rejectSidePlan(kind);
    const selected = settings(session);
    const provider = selectProvider(catalogRoot, selected.provider);
    const native = kind === 'btw';
    const sourceId = session.antigravitySessionId;
    const isOwner = ownerEvent?.chat_type === 'p2p' &&
      isOwnerDm?.(ownerEvent.chat_id, ownerEvent) === true;
    if (native && (!isOwner || !ownerEvent.sender_id)) {
      throw Object.assign(new Error('未核验独立请求的主人权限，已拒绝。'), { code: 'SIDE_POLICY' });
    }
    const inheritTools = native && isOwner;
    const requestMode = inheritTools ? ownerSideMode(session, ownerEvent, selected) : '';
    const sideSelection = { ...selected, permissionMode: requestMode,
      ownerPlanExecution: requestMode === 'plan' && ownerPlanAllowed(ownerEvent, selected) };
    const uploads = native && isOwner ? sideUploads(selectedFiles) : null;
    const uploadRoots = uploads?.roots || [];
    const selectedTarget = native && sourceId && !session.pendingProviderHandoff &&
      (!session.antigravitySourceId || session.antigravitySourceId === selected.provider)
      ? resolveSessionTarget(session, provider) : null;
    // A desktop-owned conversation must never be forked or cleaned by the managed CLI.
    const canFork = selectedTarget && (selectedTarget.appDataDir === 'antigravity-cli' ||
      (provider.mode === 'gemini-api' && selectedTarget.appDataDir === `antigravity-api-${provider.id}`))
      && (samePath(selectedTarget.geminiDir, config.antigravityHome) ||
        samePath(selectedTarget.geminiDir, sharedSessions?.sessionHome?.(session)));
    const target = canFork ? selectedTarget : { geminiDir: config.antigravityHome,
      appDataDir: provider.mode === 'gemini-api' ? `antigravity-api-${provider.id}` : 'antigravity-cli' };
    const binding = crypto.createHash('sha256').update(JSON.stringify([
      kind, requestMode, sideSelection.ownerPlanExecution, sessionFingerprint(session, selected, target, acpProcessBinding(session, target, provider)),
      ownerEvent?.chat_id, ownerEvent?.sender_id,
    ])).digest('hex');
    const reusable = native && isOwner && !session.pendingProviderHandoff;
    if (continuation && (!reusable || continuation.binding !== binding || continuation.closed ||
        continuation.id === sourceId || session.pendingProviderHandoff)) throw new Error('expired');
    const release = accountLock.acquireOfficialLease(catalogRoot, provider);
    let client, temporaryId, readerDir;
    let retained = false;
    let blockedTool = '';
    let deniedPermission = '';
    const side = {
      id: sideId, signal, kind,
      separateGrant: inheritTools && selected.permissionMode === 'always-proceed' && !requestMode,
      valid: () => !signal.aborted && !client?.stopped && !client?.closed &&
        ownerEvent?.chat_type === 'p2p' && isOwnerDm?.(ownerEvent.chat_id, ownerEvent) === true &&
        (!isCurrent || isCurrent()) &&
        (!sideSelection.ownerPlanExecution || ownerPlanAllowed(ownerEvent, settings(session))) &&
        (!inheritTools || requestMode === ownerSideMode(session, ownerEvent, settings(session))),
      denied: code => { deniedPermission = code; },
    };
    function permissionError(cause) {
      return Object.assign(new Error(blockedTool ? '独立请求尝试调用受限工具，已停止' : '独立请求需要额外工具权限，已拒绝', { cause }),
        { code: blockedTool ? 'SIDE_POLICY' : deniedPermission });
    }
    let protectedKey = false;
    const keyError = () => Object.assign(new Error('独立请求跳过了受保护的系统密钥文件'), { code: 'SIDE_KEY_FILE' });
    const trackRead = observeFileReads(selectedFiles, onRead);
    function report(item) {
      if (item.type === 'model_catalog_refresh') return onProgress?.('retry');
      if (!temporaryId || (item.sessionId && item.sessionId !== temporaryId)) return;
      if (item.type === 'permission_unavailable') {
        side.denied('SIDE_APPROVAL_UNSUPPORTED');
        onRestriction?.(permissionUnavailable);
        return;
      }
      const u = item.update || {};
      trackRead(item);
      if (['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(item.type)) onInputStage?.('accepted');
      if (item.type === 'tool_call') {
        const decision = sideReadDecision(u, client.cwd || config.workspace, uploads);
        if (decision === 'key') { protectedKey = true; return stop(); }
        if (decision === 'unselected') { blockedTool = 'unselected attachment'; return stop(); }
      }
      reportAcpEvent(item, { onProgress, onTool, onSearch });
    }
    const stop = () => { client?.interrupt?.(); void client?.close?.(); };
    const sidePermissionHandler = async (request) => {
      const tool = request?.toolCall || {};
      if (native && isOwner && side.valid() && temporaryId && (!request.sessionId || request.sessionId === temporaryId)) {
        const decision = sideReadDecision(tool, client.cwd || config.workspace, uploads);
        // A selection authorizes delivery of a file. An explicit native
        // permission request for a tool still needs its own decision.
        const safeRead = decision === 'attachment' || decision === 'allow';
        if (decision === 'key') protectedKey = true;
        // Preserve the ACP permission boundary. Only the verified owner may
        // approve this call, never an unselected upload or an ambiguous read.
        const unsafeRead = decision === 'deny' && (/^read_file$/i.test(tool.name) || /^read$/i.test(tool.kind));
        if ((safeRead || (inheritTools && requestMode !== 'plan')) && !unsafeRead && !protectedKey &&
            decision !== 'unselected' && ownerEvent.sender_id && tool.toolCallId && request.sessionId === temporaryId) {
          if (!request.options?.some(option => option.kind === 'allow_once')) {
            side.denied('SIDE_APPROVAL_UNSUPPORTED');
            return false;
          }
          onInputStage?.('accepted');
          onProgress?.('approval');
          onApproval?.(true);
          try {
            const approved = await requestPermission(ownerEvent, request, side);
            if (approved && !request.signal?.aborted && side.valid()) return true;
            if (side.separateGrant) onRestriction?.('插问分支未获得本次授权，主任务的完全执行设置不变。');
            deniedPermission ||= 'SIDE_APPROVAL_EXPIRED';
            return false;
          } finally {
            onApproval?.(false);
            if (!signal.aborted) onProgress?.(deniedPermission ? 'toolFailed' : 'approved');
          }
        }
      }
      side.denied('SIDE_POLICY');
      return false;
    };
    try {
      signal.throwIfAborted();
      if (kind === 'quota') {
        if (provider.mode !== 'official') return null;
        const { stdout } = await promisify(execFile)(config.antigravityCli.command, ['usage', '--json'], {
          cwd: config.stateDir, env: antigravityEnvironment(process.env, provider), windowsHide: true,
          timeout: 15000, maxBuffer: 256 * 1024, signal,
        });
        return JSON.parse(stdout)?.command?.data;
      }
      const workspace = session.antigravityWorkspace || config.workspace;
      const sidePermission = { selection: sideSelection, handle: sidePermissionHandler };
      if (inheritTools) {
        if (!side.valid()) throw Object.assign(new Error('插问身份或权限已变化'), { code: 'SIDE_POLICY' });
        client = newClient(session, ownerEvent, report, target, '', uploadRoots, sidePermission);
      } else {
        // The explicit text-only utilities have no workspace grant. ACP
        // 1.6.3 has no per-session tools=[] switch. The profile contains
        // metadata only, no body, role prompt or instructions to the model.
        readerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feibridge-reader-'));
        const agents = path.join(readerDir, '.agents', 'agents');
        fs.mkdirSync(agents, { recursive: true });
        fs.writeFileSync(path.join(agents, 'feibridge-reader.md'),
          '---\nname: feibridge-reader\ndescription: Feishu preview\ntools: []\nexcludeDefaultComponents: true\n---\n',
          { flag: 'wx', mode: 0o600 });
        client = newClient(session, null, item => {
          if (item.type === 'tool_call') {
            blockedTool = item.update?.name || item.update?.kind || 'tool';
            return stop();
          }
          report(item);
        }, target, readerDir, [], sidePermission);
      }
      clients.add(client);
      signal.addEventListener('abort', stop, { once: true });
      const forkFrom = !continuation && canFork ? sourceId : '';
      if (!continuation && native && !forkFrom && (sourceId || needsParentHistory)) onFallback?.();
      const mcpServers = inheritTools && !config.disableMcp ? nativeMcpServers({ ...config, ...target, workspace, independentRequest: true }, ownerEvent) : [];
      onProgress?.(continuation || forkFrom ? 'restoring' : 'connecting');
      const literal = inheritTools && typeof sideInput === 'string';
      const opened = await client.openSession({ sessionId: continuation?.id || '', forkFrom, mcpServers,
        // always-proceed is a process option, never a session/set_mode ID.
        mode: requestMode === 'always-proceed' ? '' : requestMode,
        model: selected.model, effort: selected.reasoning });
      if (continuation && opened.sessionId !== continuation.id) throw new Error('独立会话的来源或权限校验未通过');
      temporaryId = opened.sessionId;
      if (!temporaryId || temporaryId === sourceId || temporaryId === session.antigravitySessionId) throw new Error('未获得独立会话');
      signal.throwIfAborted();
      // The owner or selected session may change while the native fork waits.
      if (inheritTools && !side.valid()) {
        throw Object.assign(new Error('插问所属会话或授权已变化，未提交输入。'), { code: 'SIDE_POLICY' });
      }
      onProgress?.('waiting');
      let text;
      try {
        const input = literal ? sideInput
          : (continuation || forkFrom) && inheritedPrompt ? inheritedPrompt : prompt;
        const content = antigravityContent(input, attachments,
          { ...acpAttachmentOptions(client), onAttachments, cardReferences });
        if (kind === 'btw' && forkFrom) content.unshift(sideForkAction());
        if (kind === 'btw' && sideContext) content.push({ type: 'text', text: sideContext });
        onInputStage?.('sending');
        onSelection?.(acpSelection(selected, client.runtime, false, config.debugCards));
        let result = await client.prompt(content);
        onInputStage?.(result.stopReason === 'refusal' ? 'refused' : 'accepted');
        await warnLongInput(ownerEvent, content);
        // ACP requires a literal text reply to the live question.
        while (result.awaitingAnswer) {
          if (!inheritTools || !onQuestion || !result.text?.trim()) {
            throw Object.assign(new Error('原生提问没有可用的答复入口。'), { code: 'ANTIGRAVITY_WAITING_ANSWER' });
          }
          const answers = await onQuestion([{ id: 'reply', question: result.text }], signal);
          const value = answers?.reply?.answers?.[0];
          if (!side.valid() || client.sessionId !== temporaryId ||
              typeof value !== 'string' || !value.trim()) throw new Error('expired');
          onInputStage?.('sending');
          result = await client.prompt([{ type: 'text', text: value }]);
          onInputStage?.(result.stopReason === 'refusal' ? 'refused' : 'accepted');
        }
        const { error: upstream, notice: diagnostic } = acpResultSignal(result);
        const notice = result.unconfirmedStop ? '原生结束原因未识别，未确认任务完整结束。' : diagnostic || stopNotice(result.stopReason);
        if (notice) onPartial?.(notice);
        text = result.text;
        if (upstream) throw Object.assign(new Error(upstream.message), {
          engine: 'antigravity', code: upstream.isAuth401 ? 'ANTIGRAVITY_AUTH_401' : 'ANTIGRAVITY_EXECUTOR_ERROR',
        });
      } catch (error) {
        if (protectedKey && !signal.aborted) throw keyError();
        if ((blockedTool || deniedPermission) && !signal.aborted) throw permissionError(error);
        throw error;
      }
      signal.throwIfAborted();
      if (protectedKey) throw keyError();
      if (blockedTool || (deniedPermission && !String(text || '').trim())) throw permissionError();
      const caps = client.runtime?.agentCapabilities || client.runtime?.agent_capabilities;
      if (reusable && onContinuation && !signal.aborted && text?.trim() &&
          (client.supportsResume?.() || caps?.loadSession || caps?.load_session)) {
        // A managed ACP session can be re-opened by id. Do not park an
        // account lease or a CLI process for the lifetime of a result card.
        await client.close();
        clients.delete(client);
        client = null;
        const id = temporaryId;
        const stamp = nativeConversationStamp(target, id);
        if (stamp && target.appDataDir !== 'antigravity') {
          const handle = {
            id, binding,
            get closed() {
              return id === session.antigravitySessionId || nativeConversationStamp(target, id) !== stamp ||
                isAntigravityConversationBusy({ ...target, conversationId: id });
            },
            async close() {
              if (!this.closed) deleteAntigravityNativeConversation({ ...target, conversationId: id });
            },
          };
          retained = onContinuation(handle) === true;
        }
      }
      onResult?.(text);
      return text;
    } finally {
      signal.removeEventListener('abort', stop);
      permissions.cancelWhere(p => p.context.side === side);
      try { await client?.close(); } catch {}
      clients.delete(client);
      if (readerDir) {
        const agents = path.join(readerDir, '.agents', 'agents');
        try {
          fs.unlinkSync(path.join(agents, 'feibridge-reader.md'));
          for (const dir of [agents, path.dirname(agents), readerDir]) fs.rmdirSync(dir);
        } catch { log?.('WARN', 'side reader directory not empty, retained'); }
      }
      try {
        if (!continuation) temporaryId ||= client?.sessionId;
        if (!retained && temporaryId && temporaryId !== sourceId && temporaryId !== session.antigravitySessionId &&
            (canFork || target.geminiDir === config.antigravityHome)
            && target.appDataDir !== 'antigravity') {
          deleteAntigravityNativeConversation({ ...target, conversationId: temporaryId });
        }
      } catch { log?.('WARN', 'Antigravity side session was not idle; cleanup skipped'); }
      finally { release(); }
    }
  }

  async function forkSession(session, event) {
    const selected = settings(session);
    const provider = selectProvider(catalogRoot, selected.provider);
    const target = resolveSessionTarget(session, provider);
    if (target.appDataDir === 'antigravity') throw new Error('桌面原生会话请用 /fork summary 创建独立摘要分支');
    const unlock = sharedSessions?.acquireAsync ? await sharedSessions.acquireAsync(session) : sharedSessions?.acquire(session);
    let client, release;
    try {
      release = accountLock.acquireOfficialLease(catalogRoot, provider);
      client = newClient(session, event, () => {}, target);
      clients.add(client);
      const init = await client.initialize();
      const caps = init?.agentCapabilities || init?.agent_capabilities;
      if (!(caps?.sessionCapabilities || caps?.session_capabilities)?.fork) throw new Error('ACP 不支持分支');
      const result = await client.request('session/fork', { sessionId: session.antigravitySessionId,
        cwd: session.antigravityWorkspace || config.workspace, mcpServers: [] }, 60000);
      if (!result?.sessionId || result.sessionId === session.antigravitySessionId) throw new Error('未返回新分支');
      return { antigravitySessionId: result.sessionId, antigravityHome: target.geminiDir,
        antigravityAppDataDir: target.appDataDir, antigravityWorkspace: session.antigravityWorkspace || config.workspace,
        antigravitySourceId: selected.provider };
    } finally {
      try { await client?.close(); } catch {}
      clients.delete(client);
      release?.();
      unlock?.();
    }
  }

  async function probeModelsReadOnly(session, event, { forceRefresh = false } = {}) {
    const selected = settings(session);
    const provider = selectProvider(catalogRoot, selected.provider);
    const cacheKey = liveCatalogKey(provider);
    const cached = modelCatalogCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < MODEL_CATALOG_TTL_MS) {
      return { ...cached, fromCache: true };
    }
    if (!forceRefresh) {
      const runtime = readJson(runtimePath, null);
      const fetchedAt = Date.parse(runtime?.observedAt);
      if (sameCatalogSource(runtime, provider) && fetchedAt <= Date.now()
          && Date.now() - fetchedAt < MODEL_CATALOG_TTL_MS) {
        const catalog = extractAntigravityModelCatalog(runtime.models, runtime.configOptions);
        if (catalog.baseModels.length) return { ...rememberCatalog(cacheKey, runtime, catalog, fetchedAt), fromCache: true };
      }
    }
    let releaseAccount;
    let client;
    const probeAppDataDir = provider.mode === 'gemini-api' && provider.id ? `antigravity-api-${provider.id}` : 'antigravity-cli';
    let probedSessionId = '';
    try {
      releaseAccount = accountLock.acquireOfficialLease(catalogRoot, provider);
      // Read-only probe uses isolated antigravityHome so it never adds blank conversations to Desktop sidebar
      client = newClient(session, event, () => {}, { geminiDir: config.antigravityHome, appDataDir: probeAppDataDir });
      clients.add(client);
      // No Bridge-supplied servers. Native MCP discovery is separate from the ACP array.
      const result = await client.openSession({ sessionId: '', mcpServers: [] });
      probedSessionId = String(result?.sessionId || '').trim();
      const catalog = extractAntigravityModelCatalog(result.models, result.configOptions);
      const entry = rememberCatalog(cacheKey, result, catalog);
      return { ...entry, fromCache: false };
    } finally {
      const cleanup = (async () => {
        try { await client?.close(); } catch {}
        clients.delete(client);
        try {
          if (probedSessionId && config.antigravityHome && probeAppDataDir) {
            deleteAntigravityNativeConversation({
              geminiDir: config.antigravityHome,
              appDataDir: probeAppDataDir,
              conversationId: probedSessionId,
            });
          }
        } catch {} finally { releaseAccount?.(); }
      })();
      pendingProbeCleanups.add(cleanup);
      const forget = () => pendingProbeCleanups.delete(cleanup);
      cleanup.then(forget, forget);
    }
  }

  function deletionPlan(event, items, ctx, confirming = false) {
    const chat = getChatState(event.chat_id, ctx);
    const ids = items.filter((i) => i.kind === 'bridge').map((i) => i.id);
    const targets = [];
    for (const item of items) {
      const session = item.kind === 'bridge' ? chat.sessions.find((s) => s.id === item.id) : null;
      if (item.kind === 'bridge' && (!session || (session.antigravitySessionId || '') !== item.nativeId ||
        (session.engine && session.engine !== 'antigravity'))) throw new Error('会话绑定已变化，请重新 /list 并 /delete 预览');
      if (!session && !isOwnerDmContext(ctx)) throw new Error('仅主用户私聊允许删除本机原生对话');
      if (session && [...activeJobs.values()].some((job) => job.sessionId === session.id)) {
        throw new Error(`会话「${item.title}」正在运行，不能删除`);
      }
      if (session) sharedSessions?.assertIdle(session, { ignoreDeleteLease: confirming });
      const refs = session ? nativeRefs(session, 'antigravity')
        : [{ nativeId: item.nativeId, current: true, home: item.geminiDir, appDataDir: item.appDataDir }];
      for (const ref of refs) {
        const home = ref.home || (ref.current && item.geminiDir) || config.antigravityHome;
        const geminiDir = trustedNativeHome({ engine: 'antigravity', sharedSessions, config, home });
        const appDataDir = ref.appDataDir || (ref.current && item.appDataDir) || 'antigravity-cli';
        const target = { geminiDir, appDataDir, conversationId: ref.nativeId };
        const desktopOwned = isDesktopSidebarOwned(target);
        if (session) sharedSessions?.assertIdle({ ...session, antigravitySessionId: ref.nativeId }, { ignoreDeleteLease: confirming });
        if ([...activeJobs.values()].some((job) => job.threadId === ref.nativeId)) throw new Error('会话正在运行，已取消删除。');
        const artifacts = desktopOwned ? [] : antigravityNativeArtifacts(target).sort();
        targets.push({ ...target, nativeId: ref.nativeId, desktopOwned, current: ref.current, id: item.id, title: item.title,
          indexRevision: desktopOwned ? null : antigravityIndexRevision(target),
          updatedAt: session?.updatedAt || 0, artifacts, revision: artifactRevision(artifacts) });
      }
    }
    if (!sharedSessions) {
      const other = Object.entries(getChats?.() || { [event.chat_id]: chat }).flatMap(([id, state]) =>
        (state.sessions || []).filter((s) => id !== event.chat_id || !ids.includes(s.id)));
      assertExclusiveRefs(other, 'antigravity', targets);
    }
    sharedSessions?.checkDeleteScope?.(ids, ctx, targets);
    return targets;
  }

  async function handleCommand(event, command) {
    const accessCtx = accessContextFor(event);
    const chat = getChatState(event.chat_id, accessCtx);
    const currentSession = () => getSession(event.chat_id, accessCtx);
    const reply = (text) => sendMarkdown(event.chat_id, text, `antigravity-${command.name.slice(1)}`, event.message_id || event.id);
    if (['/stop', '/stopall', '/queue', '/clearqueue', '/clearqueueall'].includes(command.name)) return false;
    if (command.name === '/steer') {
      // agy ACP native steering: another session/prompt during a running turn joins that turn,
      // and the agent reads it after its current step. No new conversation is created.
      const chatId = event.chat_id;
      const messageId = event.message_id || event.id;
      const selected = hasSteerSelection(event);
      const directAttachments = Array.isArray(event.attachments) ? event.attachments : [];
      const userContent = command.rest;
      const job = event._steerJob || activeJobs.get(chatId);
      const entry = job ? ensureSteerEntry({ event, job, chatId, messageId }) : null;
      const cleanupDirect = () => {
        if (!selected && directAttachments.length && typeof cleanupClearedDownloads === 'function') cleanupClearedDownloads(directAttachments);
      };
      if (entry && isSteerEntryCancelled(job, entry)) {
        removeSteerEntry(job, entry);
        cleanupDirect();
        await reply(STEER_CANCELLED_BY_CLEARQUEUE_REPLY);
        return true;
      }
      const failed = event.attachmentDownload?.failed;
      if (failed?.image || failed?.file) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        if (!selected && directAttachments.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
        throw new Error('附件下载不完整，本次补充指令未发送，请重试');
      }
      const pendingPreview = selected ? [] : cleanupPendingForChat(chatId);
      if (!userContent && !directAttachments.length && !pendingPreview.length) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        await reply('用法：`/steer <要追加到当前任务的补充指令>`（任务运行中发送，Antigravity 做完当前这一步后读取）');
        return true;
      }
      const liveJob = activeJobs.get(chatId);
      const steerable = (candidate) => Boolean(candidate && candidate.mode === 'antigravity'
        && typeof candidate.client?.steer === 'function' && candidate.client.canSteer?.() !== false);
      if (!steerable(liveJob) || (job && liveJob !== job)) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        delete event._steerEntry;
        delete event._steerJob;
        if (!selected && directAttachments.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
        const starting = liveJob && liveJob === job && liveJob.mode === 'antigravity';
        await reply((starting
          ? '当前 Antigravity 任务还在启动，尚未进入可追加阶段，请几秒后再发 /steer。'
          : (job && liveJob !== job ? '当前任务已结束，未追加任何内容。' : '当前没有正在运行的 Antigravity 任务；直接发送消息即可开始新一轮。')) + steerFileHint(event));
        return true;
      }
      const previous = liveJob.steerInFlight || Promise.resolve();
      let outcome = 'sent';
      let accepted = false;
      let delivery = "";
      let takenAttachments = [];
      const current = previous.catch(() => {}).then(async () => {
        if (entry && isSteerEntryCancelled(liveJob, entry)) { outcome = 'cancelled'; cleanupDirect(); return; }
        if (activeJobs.get(chatId) !== liveJob || !steerable(liveJob)) {
          outcome = 'ended';
          if (!selected && directAttachments.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
          return;
        }
        if (!selected) await waitForDownloadsForChat(chatId, { maxSeq: event?.enqueueSeq });
        takenAttachments = selected ? directAttachments : await withAttachmentLock(chatId, () => [
          ...takePendingForChat(chatId, { maxSeq: event?.enqueueSeq }),
          ...directAttachments,
        ]);
        await getInteractionFeatures()?.tasks?.beforeSteer?.(event, takenAttachments);
        const payload = antigravityContent(userContent, takenAttachments, {
          cardReferences: event.cardReferences,
          ...acpAttachmentOptions(liveJob.client), onAttachments: label => { delivery = label; },
        });
        if (entry && isSteerEntryCancelled(liveJob, entry)) {
          outcome = 'cancelled';
          const pendingOnly = takenAttachments.filter((item) => !directAttachments.includes(item));
          if (pendingOnly.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, pendingOnly));
          cleanupDirect();
          return;
        }
        if (activeJobs.get(chatId) !== liveJob || !steerable(liveJob)) {
          outcome = 'ended';
          if (!selected && takenAttachments.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, takenAttachments));
          return;
        }
        // Point of no return: mark dispatched before writing the steer prompt to native agy.
        markSteerEntryDispatched(liveJob, entry);
        const result = liveJob.client.steer(payload);
        accepted = true;
        // The ACP promise settles at turn completion. Do not block the queue
        // on it or claim acceptance solely because the write succeeded.
        if (result?.then) void result.catch(error => {
          if (error?.code === 'USER_STOP') return;
          return reply('反重力补充要求未确认完成。' + inputReceipt('sending', error)).catch(() => {});
        });
        await warnLongInput(event, payload);
        const running = chat.sessions.find((s) => s.id === liveJob.sessionId);
        if (running) {
          running.messages ||= [];
          running.messages.push({ role: 'user', content: userContent, at: Date.now() });
          saveSessions();
        }
      });
      liveJob.steerInFlight = current;
      try {
        await current;
        if (outcome === 'cancelled') await reply(STEER_CANCELLED_BY_CLEARQUEUE_REPLY);
        else if (outcome === 'ended') await reply('当前任务已结束，未追加任何内容。' + steerFileHint(event));
        else await reply('已将补充指令发往当前 Antigravity 任务，尚未确认引擎处理。不会另开会话。' + (delivery ? '\n' + delivery : ''));
      } catch (error) {
        if (accepted) {
          log?.('WARN', 'steer sent but confirmation failed', { chatId, messageId });
          await reply('补充要求已发送，记录或回执异常，请勿重复提交。').catch(() => {});
          return true;
        }
        if (entry && entry.state === 'pending') entry.state = 'failed';
        const restore = takenAttachments.length ? takenAttachments : directAttachments;
        if (!selected && restore.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, restore));
        throw error;
      } finally {
        if (entry) removeSteerEntry(liveJob, entry);
        delete event._steerEntry;
        delete event._steerJob;
        if (liveJob.steerInFlight === current) liveJob.steerInFlight = null;
      }
      return true;
    }
    if (command.name === '/fast') {
      await reply('[原生限制] Antigravity 原生 ACP 协议不支持 Codex /fast 服务档位，当前模型与思考强度保持原设置。');
      return true;
    }
    if (['/approve', '/deny'].includes(command.name)) {
      await reply(permissions.answer(event, command));
      return true;
    }
    if (command.name === '/help') {
      await reply([
        '**Antigravity Bot 命令**',
        taskHelp("antigravity"),
        '',
        '`/help` — 显示帮助',
        '`/status` / `/now` / `/how` / `/context` — 查看内核、模型、渠道、后台保活与上下文状态',
        '`/new [标题]` — 创建新的独立飞书会话',
        '`/reset` — 重开干净会话，保留当前模型与渠道设置',
        '`/list [all]` / `/sessions [all]` — 列出共享会话（`/list all` 同时列出 Antigravity 客户端侧边栏对话）',
        '`/switch <序号或ID>` — 切换到已有飞书会话或客户端侧边栏对话续聊',
        '`/rename [序号] 新标题` — 修改当前或指定会话名称',
        ...(sharedSessions ? ['`/delete residue` — 主用户私聊核对已删除会话的缓存副本'] : []),
        ...(sharedSessions ? ['`/delete empty-cache` — 主用户私聊预览受管 CLI 的空摘要，另行确认清理'] : []),
        '`/delete <序号或区间>` — 预览当前和历史记录（支持 `1 3-14`、`2,5-8`）；需 `/confirm delete <序号或区间>` 确认（客户端侧边栏对话只解绑，需在客户端左侧栏右键删除）',
        '`/provider [list|渠道ID|save|clear]` — 查看、切换或保存当前渠道',
        '`/model` / `/model list` / `/model refresh` / `/model capability` — 查看模型状态、刷新目录或查看支持强度',
        '`/model <模型ID> [强度]` — 切换当前会话模型与思考强度',
        '`/model effort <强度|clear>` / `/effort <强度|clear>` — 独立切换或清除思考强度',
        '`/model save [模型ID] [强度]` / `/model save effort <强度>` — 保存为全部 Antigravity Bot 引擎默认',
        '`/model clear` — 恢复 Antigravity 引擎默认模型与强度',
        '`/mode [always-proceed|auto|accept-edits|default|plan]` — 完全执行适用于主会话、追加要求和本人私聊插问。',
        '`/mode always-proceed --include-plans` 另授权本人「先做计划」，确认方案前就可能执行命令、改文件。改用 `--exclude-plans` 取消规划授权。',
        '`/steer <补充指令>` — 任务运行中追加要求，并入当前这一轮，做完手头这一步后读取',
        '`/stop` / `/stopall` — 停止当前任务或后台等待唤醒会话',
        '`/queue` / `/clearqueue [all]` / `/clearqueueall` — 查看或清空等待队列',
        '`/cron help` — 定时任务：例如 `/cron add 每天 09:00 <提示词>`、`/cron list`、`/cron del <编号>`',
        '`/approve 请求码` / `/deny 请求码` — 回答工具授权请求',
        '',
        '`/goal`、`/compact`、`/swarm`、`/schedule`、`/browser`、`/grill-me`、`/learn` 等交给原生接口处理，以当前 CLI 为准。`/plan` 仅规划本次任务，`/mode plan` 更改持续模式。',
        '不支持的指令（[原生限制]）：`/fast`、`/model test`。',
        '官方账号登录与手动切换请在客户端的 Antigravity 区域操作；不会自动轮换账号。',
      ].join('\n')); return true;
    }
    if (command.name === '/new' || command.name === '/reset') {
      if (activeJobs.has(event.chat_id)) { await reply('当前任务仍在运行，请先 /stop 或等待完成。'); return true; }
      await retireWarmSession(event.chat_id, 'new-session');
      const stoppedBg = await retireBackgroundSession(event.chat_id, 'new-session', { interrupt: true, flush: true });
      const previous = command.name === '/reset' ? currentSession() : null;
      const customTitle = command.rest.trim();
      const next = resetSession(event.chat_id, customTitle || '新 Antigravity 会话', accessCtx);
      if (command.name === '/new' && customTitle) next.userRenamed = true;
      if (previous) for (const key of ['providerOverride', 'modelOverride', 'reasoningOverride']) next[key] = previous[key];
      saveSessions(); await reply(`已创建 Antigravity 会话：${next.title} (${next.id})${customTitle ? '' : '，发出需求后自动命名。'}${stoppedBg ? '\n（已结束原会话的后台保活）' : ''}`); return true;
    }
    if (['/list', '/sessions'].includes(command.name)) {
      const showAll = /\ball\b/i.test(command.rest || '');
      const nativeAll = collectNativeConversations(chat, accessCtx);
      const workspaceMatches = nativeAll.filter((item) => item.cwd && samePath(item.cwd, config.workspace));
      const visibleNative = showAll ? nativeAll : workspaceMatches;
      const hiddenDesktopCount = showAll ? 0 : Math.max(0, nativeAll.length - visibleNative.length);

      const merged = [
        ...chat.sessions.map((item) => {
          const inDesktopSidebar = isDesktopSidebarOwned({
            geminiDir: item.antigravityHome,
            appDataDir: item.antigravityAppDataDir,
            conversationId: item.antigravitySessionId,
          });
          const showSidebarTag = inDesktopSidebar && item.antigravityOriginBot !== '客户端侧边栏';
          return {
            kind: 'bridge',
            id: item.id,
            updatedAt: Number(item.updatedAt || item.createdAt || 0),
            current: item.id === chat.currentSessionId,
            label: `${item.id === chat.currentSessionId ? '● ' : ''}${item.title} · ${item.id}${item.antigravityOriginBot ? ` · ${item.antigravityOriginBot}` : ''}${showSidebarTag ? ' · 客户端侧边栏' : ''}${historyCount(item, 'antigravity') ? ` · 历史 ${historyCount(item, 'antigravity')} 条` : ''}${sessionListDate(item)}`,
          };
        }),
        ...visibleNative.map((item) => {
          const dirTag = item.cwd ? ` · ${path.basename(item.cwd)}` : '';
          const busyTag = item.running ? ' · [客户端运行中]' : '';
          return {
            kind: 'native',
            native: item,
            updatedAt: Number(item.updatedAt || 0),
            current: false,
            label: `${item.title} · ${item.conversationId.slice(0, 8)} · ${item.sourceLabel}${dirTag}${busyTag}`,
          };
        }),
      ].sort((a, b) => Number(b.current) - Number(a.current) || b.updatedAt - a.updatedAt);

      listViews.set(viewKey(event), { at: Date.now(), items: merged });
      const page = sessionPage(merged, { rest: command.rest, limit: config.listLimit, mode: showAll ? 'all' : '' });
      const title = showAll ? '**Antigravity 全部会话（共享库 + 客户端侧边栏）**' : '**Antigravity 共享会话库**';
      const body = merged.length
        ? page.items.map((entry, index) => `**${page.start + index + 1}.** ${entry.label}`).join('\n')
        : '当前作用域下暂无会话，可直接发送消息或使用 `/new` 创建。';
      const footer = [
        page.hint,
        hiddenDesktopCount > 0 ? `Antigravity 客户端侧边栏另有 ${hiddenDesktopCount} 条原生对话，发送 \`/list all\` 查看全部并支持 \`/switch <序号>\` 续接。` : '',
        '发送 `/switch <序号或ID>` 切换续接；`/delete 1 3-5` 预览批量删除；`/new [标题]` 新建对话。',
      ].filter(Boolean).join('\n');
      const listText = `${title}\n${body}\n\n${footer}`;
      const sentAsCard = merged.length > 0 && await getInteractionFeatures()?.sendSessionListCard?.({
        chatId: event.chat_id,
        chatType: event.chat_type || '',
        sourceMessageId: event.message_id || event.id || '',
        markdownText: listText,
        switchOptions: page.items.map((entry, idx) => ({
          index: page.start + idx + 1,
          target: entry.kind === 'native' ? entry.native.conversationId : entry.id,
          title: String(entry.label || '').replace(/^●\s*/, ''),
          current: Boolean(entry.current),
        })),
      });
      if (!sentAsCard) await reply(listText);
      return true;
    }
    if (command.name === '/switch') {
      if (activeJobs.has(event.chat_id)) { await reply('当前任务仍在运行，请先 /stop 或等待完成。'); return true; }
      const resolved = resolveBridgeOrNativeTarget(event, command.rest.trim());
      if (!resolved) { await reply(`未找到可访问的会话：${command.rest.trim()}，请先发送 /list 或 /list all 查看可用序号。`); return true; }
      if (resolved.kind === 'native') {
        const native = resolved.native;
        if (isAntigravityConversationBusy({ geminiDir: native.geminiDir, appDataDir: native.appDataDir, conversationId: native.conversationId })) {
          await reply(`对话「${native.title}」正在 Antigravity 客户端中运行，请等待客户端本轮结束后再从飞书续接。`);
          return true;
        }
        await retireWarmSession(event.chat_id, 'switch-session');
        const stoppedBg = await retireBackgroundSession(event.chat_id, 'switch-session', { interrupt: true, flush: true });
        const nativeCompactedAt = getAntigravityLastCompactedAt({
          geminiDir: native.geminiDir,
          appDataDir: native.appDataDir,
          conversationId: native.conversationId,
        });
        const seed = {
          title: native.title,
          engine: 'antigravity',
          antigravitySessionId: native.conversationId,
          antigravityHome: native.geminiDir,
          antigravityAppDataDir: native.appDataDir,
          antigravityWorkspace: native.cwd || config.workspace,
          antigravitySourceId: 'official',
          antigravityOriginBot: native.sourceLabel,
          ...(nativeCompactedAt ? { lastCompactedAt: nativeCompactedAt } : {}),
        };
        let bound;
        if (sharedSessions?.bindNativeSession) {
          bound = sharedSessions.bindNativeSession(event.chat_id, seed, accessCtx);
          if (nativeCompactedAt && nativeCompactedAt > (Number(bound?.lastCompactedAt) || 0)) {
            bound.lastCompactedAt = nativeCompactedAt;
            saveSessions();
          }
        } else {
          bound = resetSession(event.chat_id, native.title, accessCtx);
          Object.assign(bound, seed);
          saveSessions();
        }
        await reply(`已切换到原生对话：${bound.title} (${bound.id})\n${selectionNote(settings, bound)}\n工作区：${bound.antigravityWorkspace || config.workspace}${stoppedBg ? '\n（已结束原会话的后台保活）' : ''}`);
        return true;
      }
      const target = resolved.session;
      if (backgroundSessions.get(event.chat_id)?.session?.id !== target.id) sharedSessions?.assertIdle(target);
      await retireWarmSession(event.chat_id, 'switch-session');
      const stoppedBg = await retireBackgroundSession(event.chat_id, 'switch-session', { interrupt: true, flush: true });
      chat.currentSessionId = target.id; saveSessions(); await reply(`已切换：${target.title} (${target.id})\n${selectionNote(settings, target)}${stoppedBg ? '\n（已结束原会话的后台保活）' : ''}`); return true;
    }
    if (command.name === '/rename') {
      if (activeJobs.has(event.chat_id)) { await reply('当前会话正在运行，请等待本轮结束后再重命名。'); return true; }
      if (!command.rest.trim()) { await reply('用法：/rename 新标题'); return true; }
      const match = command.rest.trim().match(/^(\d+|[a-f0-9-]{12,})\s+(.+)$/i);
      const target = match ? resolveSession(event, match[1]) : currentSession();
      if (!target) throw new Error(`未找到可访问的会话：${match ? match[1] : ''}，请先发送 /list 查看可用序号。`);
      if (backgroundSessions.get(event.chat_id)?.session?.id !== target.id) sharedSessions?.assertIdle(target);
      target.title = (match ? match[2] : command.rest.trim()).slice(0, 160); target.userRenamed = true; saveSessions(); await reply(`已重命名：${target.title}`); return true;
    }
    if (['/delete', '/del', '/rm'].includes(command.name)) {
      deleteViews.delete(viewKey(event));
      if (activeJobs.has(event.chat_id) || backgroundSessions.has(event.chat_id)) {
        await reply('当前聊天有任务或后台等待唤醒会话正在运行，请先 /stop 或等待结束后再执行 /delete。'); return true;
      }
      const rawSpec = command.rest.trim();
      if (!rawSpec) {
        await reply('用法：`/delete <序号或ID>`，支持批量与区间（例如 `/delete 1 3-14`、`/delete 2,5-8`）。请先 `/list` 或 `/list all` 查看序号。');
        return true;
      }
      const directIdMatch = rawSpec.length >= 6 && !/[\s,，、]/.test(rawSpec)
        && chat.sessions.some((item) => item.id === rawSpec || item.antigravitySessionId === rawSpec);
      if (!directIdMatch && !/^\d{8}$/.test(rawSpec)) {
        for (const token of rawSpec.split(/[\s,，、]+/)) {
          if (/^\d+(?:[-~～]\d+)?$/.test(token) && token.split(/[-~～]/).some((part) => Number(part) > 10_000)) {
            await reply('会话序号超出范围，请先发送 `/list` 或 `/list all` 查看有效序号。');
            return true;
          }
        }
      }
      const parsed = directIdMatch ? { target: rawSpec } : parseDeleteSelectionSpec(rawSpec);
      if (parsed.error) {
        await reply(parsed.error === 'empty' ? '请输入会话序号或 ID。' : parsed.error);
        return true;
      }

      const view = listViews.get(viewKey(event));
      const viewValid = Boolean(view && Date.now() - view.at <= 5 * 60_000 && Array.isArray(view.items));
      const resolvedItems = [];
      // Conversations in the Antigravity Desktop store are owned by the running Desktop app: it keeps
      // its sidebar list in memory and rewrites the index from it, so deleting their files from outside
      // only leaves content-less ghosts that come back. The Bot never deletes them; it lists them and
      // points the user to the Desktop sidebar's own delete.
      const desktopOnlyItems = [];

      const pushResolved = (resolved, index) => {
        if (!resolved) return false;
        if (resolved.kind === 'bridge') {
          const s = resolved.session;
          const nativeId = String(s.antigravitySessionId || '').trim();
          const targetInfo = nativeId ? resolveSessionTarget(s, selectProvider(catalogRoot, settings(s).provider)) : null;
          const desktopOwned = isDesktopSidebarOwned({
            geminiDir: targetInfo?.geminiDir || s.antigravityHome,
            appDataDir: targetInfo?.appDataDir || s.antigravityAppDataDir,
            conversationId: nativeId,
          });
          resolvedItems.push({
            index,
            kind: 'bridge',
            id: s.id,
            nativeId,
            title: s.title || '未命名会话',
            sourceLabel: desktopOwned ? '仅解除飞书关联（原对话在客户端侧边栏）' : '共享会话绑定',
            desktopOwned,
            geminiDir: targetInfo?.geminiDir || '',
            appDataDir: targetInfo?.appDataDir || '',
          });
          return true;
        }
        if (resolved.kind === 'native') {
          if (!isOwnerDmContext(accessCtx)) return false;
          const n = resolved.native;
          const desktopOwned = typeof n.desktopSidebar === 'boolean'
            ? n.desktopSidebar
            : isDesktopSidebarOwned({ geminiDir: n.geminiDir, appDataDir: n.appDataDir, conversationId: n.conversationId });
          const item = {
            index,
            kind: 'native',
            id: n.conversationId.slice(0, 8),
            nativeId: n.conversationId,
            title: n.title || n.conversationId.slice(0, 8),
            sourceLabel: n.sourceLabel || (desktopOwned ? '客户端侧边栏' : 'Bridge 原生库'),
            desktopOwned,
            geminiDir: n.geminiDir,
            appDataDir: n.appDataDir,
          };
          if (item.desktopOwned) desktopOnlyItems.push(item);
          else resolvedItems.push(item);
          return true;
        }
        return false;
      };

      if (parsed.indexes) {
        const directSingle = parsed.indexes.length === 1 && !parsed.isBatch
          ? chat.sessions.find((item) => item.id === rawSpec || item.antigravitySessionId === rawSpec)
          : null;
        if (directSingle) {
          pushResolved({ kind: 'bridge', session: directSingle }, chat.sessions.indexOf(directSingle) + 1);
        } else {
          if (!viewValid && parsed.indexes.some((idx) => idx > chat.sessions.length)) {
            await reply('请先发送 `/list` 或 `/list all` 获取最新会话序号后再删除。');
            return true;
          }
          for (const idx of parsed.indexes) {
            if (viewValid) {
              const entry = view.items[idx - 1];
              if (!entry) { await reply(`未找到序号 ${idx} 对应的会话，请先发送 /list 或 /list all 查看可用序号。`); return true; }
              if (entry.kind === 'native') {
                if (!pushResolved({ kind: 'native', native: entry.native }, idx)) {
                  await reply(`无权删除序号 ${idx} 对应的原生会话。`);
                  return true;
                }
              } else {
                const found = chat.sessions.find((item) => item.id === entry.id);
                if (!found) { await reply(`序号 ${idx} 对应的会话已不存在，请重新 /list。`); return true; }
                pushResolved({ kind: 'bridge', session: found }, idx);
              }
            } else {
              const found = chat.sessions[idx - 1];
              if (!found) { await reply(`未找到序号 ${idx} 对应的会话，请先发送 /list 查看可用序号。`); return true; }
              pushResolved({ kind: 'bridge', session: found }, idx);
            }
          }
        }
      } else {
        const resolved = resolveBridgeOrNativeTarget(event, parsed.target, { forDeletion: true });
        if (!resolved || !pushResolved(resolved, 1)) {
          await reply(`未找到可访问的会话：${rawSpec}，请先发送 /list 或 /list all 查看可用序号。`);
          return true;
        }
      }

      const desktopGuide = (items) => [
        `以下 ${items.length} 条是 Antigravity 客户端侧边栏里的对话，归客户端管理，Bot 不会从外部删除（外部删除会被客户端写回、只剩空壳）。请在 Antigravity 客户端左侧栏对它们右键 → 删除：`,
        ...items.slice(0, 20).map((item) => `**${item.index}.** ${item.title} · \`${item.id}\``),
        ...(items.length > 20 ? [`… 其余 ${items.length - 20} 条已省略`] : []),
      ];

      if (!resolvedItems.length) {
        if (desktopOnlyItems.length) {
          await reply(['**Antigravity 会话删除**', '', ...desktopGuide(desktopOnlyItems), '', '本次没有需要 Bot 删除的会话。'].join('\n'));
          return true;
        }
        await reply(`未找到可访问的会话：${rawSpec}，请先发送 /list 或 /list all 查看可用序号。`);
        return true;
      }

      const targets = deletionPlan(event, resolvedItems, accessCtx);
      const artifactCount = new Set(targets.flatMap((ref) => ref.artifacts)).size;
      const history = targets.filter((ref) => !ref.current && !ref.desktopOwned);
      const protectedCount = targets.filter((ref) => ref.desktopOwned).length;
      const confirmText = parsed.indexes ? compressIndexes(resolvedItems.map((item) => item.index)) : rawSpec;
      const ttl = Number(config.deleteConfirmTtlMs) > 0 ? Number(config.deleteConfirmTtlMs) : 5 * 60_000;
      const expiresAt = Date.now() + ttl;
      deleteViews.set(viewKey(event), {
        items: resolvedItems, targets, desktopOnlyItems, confirmText, source: event.message_id || event.id, isIndexSpec: Boolean(parsed.indexes), at: Date.now(), expiresAt,
      });

      const previewLines = resolvedItems.slice(0, 20).map((item) => (
        `**${item.index}.** ${item.title} · \`${item.id}\` · ${item.sourceLabel}${item.kind === 'bridge' && item.id === chat.currentSessionId ? ' · 当前会话' : ''}`
      ));
      if (resolvedItems.length > 20) previewLines.push(`… 其余 ${resolvedItems.length - 20} 条已省略`);
      const previewText = [
        '**Antigravity 会话删除确认**',
        '',
        `待删除：${resolvedItems.length} 条（关联本地会话文件/目录 ${artifactCount} 个）；工作区代码与文件完整保留。`,
        ...(history.length ? [`含 ${history.length} 条历史会话，将一并删除。${history.slice(0, 12).map((ref) => ref.nativeId.slice(0, 8)).join('、')}${history.length > 12 ? '…' : ''}`] : []),
        ...(protectedCount ? [`保留客户端侧边栏的 ${protectedCount} 条原生记录，仅解除飞书关联。`] : []),
        ...previewLines,
        ...(desktopOnlyItems.length ? ['', ...desktopGuide(desktopOnlyItems)] : []),
        '',
        `确认删除请输入：\`/confirm delete ${confirmText}\``,
      ].join('\n');
      const sentAsCard = await getInteractionFeatures()?.sendDeletePreviewCard?.({
        chatId: event.chat_id,
        chatType: event.chat_type || '',
        sourceMessageId: event.message_id || event.id || '',
        markdownText: previewText,
        confirmSpec: confirmText,
      });
      if (!sentAsCard) await reply(previewText);
      return true;
    }
    if (command.name === '/confirm') {
      if (activeJobs.has(event.chat_id) || backgroundSessions.has(event.chat_id)) {
        await reply('当前聊天有任务或后台等待唤醒会话正在运行，请先 /stop 或等待结束后再执行 /delete。'); return true;
      }
      const pending = deleteViews.get(viewKey(event));
      const match = command.rest.trim().match(/^delete\s+(.+)$/i);
      if (!pending || !match || (event.synthetic_source === "card" && (!pending.source || pending.source !== event.deletePreviewMessageId)) || Date.now() > (pending.expiresAt || pending.at + 5 * 60_000)) {
        await reply('删除确认无效或过期，请重新 /delete 预览。');
        return true;
      }
      const confirmArg = match[1].trim();
      let matched = confirmArg === pending.confirmText;
      if (!matched && pending.isIndexSpec) {
        const parsedConfirm = parseDeleteSelectionSpec(confirmArg);
        if (parsedConfirm.indexes && compressIndexes(parsedConfirm.indexes) === pending.confirmText) matched = true;
      }
      if (!matched) {
        await reply(`删除确认与预览不一致，请输入 \`/confirm delete ${pending.confirmText}\` 或重新 /delete 预览。`);
        return true;
      }

      deleteViews.delete(viewKey(event));
      const bridgeItems = pending.items.filter((item) => item.kind === 'bridge');
      const removeIds = bridgeItems.map((i) => i.id);
      const targets = deletionPlan(event, pending.items, accessCtx);
      requireSamePlan(pending.targets, targets);
      const release = bridgeItems.length && sharedSessions
        ? (sharedSessions.acquireManyAsync ? await sharedSessions.acquireManyAsync(bridgeItems) : sharedSessions.acquireMany(bridgeItems))
        : null;
      const unboundDesktop = targets.filter((ref) => ref.desktopOwned);
      let removedNativeCount = 0;
      const removedBridgeCount = removeIds.length;
      try {
        await retireWarmMatching({ sessionIds: removeIds, nativeIds: targets.map((ref) => ref.nativeId) });
        const commit = () => {
          requireSamePlan(pending.targets, deletionPlan(event, pending.items, accessCtx, true));
          const deleted = new Set();
          for (const target of targets) {
            if (target.desktopOwned) continue;
            const key = JSON.stringify([target.geminiDir, target.appDataDir, target.nativeId]);
            if (deleted.has(key)) continue;
            deleteAntigravityNativeConversation(target);
            deleted.add(key);
            removedNativeCount += 1;
          }
        };
        if (sharedSessions?.checkDeleteScope) {
          await sharedSessions.removeAsync(removeIds, accessCtx, { refs: targets, commit });
        } else {
          commit();
          if (removeIds.length && sharedSessions?.removeAsync) await sharedSessions.removeAsync(removeIds, accessCtx);
          else if (removeIds.length) sharedSessions?.remove(removeIds, accessCtx);
        }
        if (removeIds.length) {
          const removeSet = new Set(removeIds);
          chat.sessions = chat.sessions.filter((item) => !removeSet.has(item.id));
          if (removeSet.has(chat.currentSessionId)) chat.currentSessionId = chat.sessions[0]?.id || '';
          if (sharedSessions?.saveSessionsAsync) await sharedSessions.saveSessionsAsync();
          else saveSessions();
        }
        listViews.delete(viewKey(event));
      } finally { release?.(); }
      const desktopLeft = [...unboundDesktop, ...(pending.desktopOnlyItems || [])];
      await reply([
        `已删除 ${pending.items.length} 条会话（共享绑定 ${removedBridgeCount} 条，原生对话记录 ${removedNativeCount} 条），工作区文件已保留。`,
        ...(desktopLeft.length
          ? [`另有 ${desktopLeft.length} 条在 Antigravity 客户端侧边栏中（${desktopLeft.slice(0, 5).map((item) => `「${item.title}」`).join('')}${desktopLeft.length > 5 ? ' 等' : ''}），Bot 未从客户端删除，请在客户端左侧栏右键 → 删除。`]
          : []),
      ].join('\n'));
      return true;
    }
    const session = currentSession();
    const modelStatusMarkdown = (targetSession, notice = '', explicitCatalog = null) => {
      const info = displayModelInfo(targetSession, explicitCatalog);
      const activeBase = info.catalog?.baseModels?.find((m) => m.id === info.effectiveModel);
      const effortChoices = activeBase?.efforts?.length
        ? activeBase.efforts
        : (info.catalog?.thoughtLevels?.length ? info.catalog.thoughtLevels : []);
      return formatModelStatusSummary({
        notice: [notice, info.unlisted && '本次目录未列出所选型号，未确认可用。', info.catalogModel &&
          info.catalogModel !== info.effectiveModel && '原生目录当前报告 ' + info.catalogModel + '，本轮实际使用情况待确认。'].filter(Boolean).join('\n'),
        sessionTitle: targetSession.title || '未命名会话',
        sessionId: targetSession.id,
        model: info.effectiveModel,
        modelSource: info.modelSource,
        modelFallbackText: '官方默认（首次运行或 `/model list` 后可见具体 ID）',
        effort: info.effectiveEffort,
        effortSource: info.effortSource,
        effortFallbackText: '官方默认',
        efforts: effortChoices,
        provider: info.selected.provider,
        providerLabel: info.provider?.name || '',
        permissionLabel: `\`${info.selected.permissionMode || "沿用原生设置"}\``,
      });
    };
    const modelCapabilityMarkdown = (targetSession, explicitCatalog = null, { sourceNote = '' } = {}) => {
      const info = displayModelInfo(targetSession, explicitCatalog);
      const activeBase = info.catalog?.baseModels?.find((m) => m.id === info.effectiveModel);
      const options = activeBase?.efforts?.length
        ? activeBase.efforts
        : (info.catalog?.thoughtLevels?.length ? info.catalog.thoughtLevels : [...EFFORTS].filter(Boolean));
      return [
        '**Antigravity 模型能力与思考强度**',
        `当前会话：\`${targetSession.title || '未命名会话'}\` (${targetSession.id})`,
        `当前模型：\`${info.effectiveModel || '官方默认'}\`（${info.modelSource}）`,
        `当前思考强度：\`${info.effectiveEffort || '官方默认'}\`（${info.effortSource}）`,
        `${activeBase?.efforts?.length ? "原生目录支持档位" : "参考档位，待 CLI 确认"}：${options.map((e) => `\`${e}\``).join('、')}`,
        ...(sourceNote ? [`来源：${sourceNote}`] : []),
        '',
        `用法：\`/effort ${options.join('|')}|clear\`、\`/model effort <强度|clear>\`、\`/model save effort <强度>\``,
      ].join('\n');
    };
    const persistBotConfig = (mutate) => {
      if (!config.antigravityBotConfig) throw new Error('当前 Bot 没有可写的默认配置路径');
      const bot = botConfiguration();
      mutate(bot);
      bot.configurationChangedAt = new Date().toISOString();
      atomicJson(config.antigravityBotConfig, bot);
    };
    const persistEngineDefaults = (patch) => {
      const onSkipped = items => defaults.reportSkipped(items, event, log, sendText);
      const scope = patch.modelProvider || patch.reasoningProvider;
      if (catalogRoot && !patch.provider && scope && scope !== (botConfiguration().provider?.id || 'official')) {
        writeEngineDefaults(catalogRoot, patch, { currentBotConfig: config.antigravityBotConfig, onSkipped });
        return;
      }
      persistBotConfig((bot) => {
        bot.provider = {
          ...(bot.provider || { mode: 'antigravity', id: 'official', name: '官方 Google 当前账号', accountId: 'current' }),
          ...(patch.provider !== undefined ? { id: patch.provider } : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.reasoning !== undefined ? { reasoning: patch.reasoning } : {}),
        };
      });
      if (catalogRoot) {
        writeEngineDefaults(catalogRoot, patch, { currentBotConfig: config.antigravityBotConfig, onSkipped });
      }
    };
    const assertSessionIdleIgnoringOwnBg = (targetSession) => {
      if (backgroundSessions.get(event.chat_id)?.session?.id !== targetSession.id) {
        sharedSessions?.assertIdle(targetSession);
      }
    };
    const sendModelCardOrReply = async (targetSession, markdownText, {
      explicitCatalog = null,
      title = '🤖 Antigravity 模型与思考强度',
      collapsibleTitle = '',
      collapsibleMarkdown = '',
      collapsibleExpanded = false,
      usageNote = MODEL_USAGE_NOTE,
    } = {}) => {
      const info = displayModelInfo(targetSession, explicitCatalog);
      const baseModels = Array.isArray(info.catalog?.baseModels) ? info.catalog.baseModels : [];
      const activeBase = baseModels.find((m) => m.id === info.effectiveModel);
      const efforts = activeBase?.efforts?.length
        ? activeBase.efforts
        : info.catalogModel === info.effectiveModel ? info.catalog?.thoughtLevels || [] : [];
      const modelOptions = baseModels.map((item) => ({
        id: item.id,
        label: item.name || '',
        efforts: item.efforts || [],
        current: Boolean(info.effectiveModel && item.id === info.effectiveModel),
      }));
      const sentAsCard = await getInteractionFeatures()?.sendModelControlCard?.({
        chatId: event.chat_id,
        chatType: event.chat_type || '',
        sourceMessageId: event.message_id || event.id || '',
        markdownText,
        models: modelOptions,
        currentModel: info.effectiveModel || '',
        efforts,
        currentEffort: info.effectiveEffort || '',
        title,
        collapsibleTitle,
        collapsibleMarkdown,
        collapsibleExpanded,
        usageNote,
      });
      if (!sentAsCard) await reply(combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote));
    };
    const providerStatusMarkdown = (targetSession, notice = '') => {
      const info = displayModelInfo(targetSession);
      return formatProviderStatusSummary({
        notice,
        sessionTitle: targetSession.title || '未命名会话',
        sessionId: targetSession.id,
        provider: info.selected.provider,
        providerLabel: info.provider?.name || '',
        providerSource: targetSession.providerOverride ? '会话覆盖' : '默认配置',
        model: info.effectiveModel || '官方默认',
        effort: info.effectiveEffort || '官方默认',
      });
    };
    const sendProviderCardOrReply = async (targetSession, markdownText, {
      title = '🔌 Antigravity 渠道与默认设置',
      collapsibleTitle = '',
      collapsibleMarkdown = '',
      collapsibleExpanded = false,
      usageNote = PROVIDER_USAGE_NOTE,
    } = {}) => {
      const activeId = settings(targetSession).provider;
      const info = displayModelInfo(targetSession);
      const catalogProviders = readCatalog(catalogRoot).providers || [];
      const efforts = info.catalog?.thoughtLevels?.length ? info.catalog.thoughtLevels : [...EFFORTS].filter(Boolean);
      const sentAsCard = await getInteractionFeatures()?.sendProviderControlCard?.({
        chatId: event.chat_id,
        chatType: event.chat_type || '',
        sourceMessageId: event.message_id || event.id || '',
        markdownText,
        providers: catalogProviders.map((item) => ({
          id: item.id,
          label: item.name || '',
          current: item.id === activeId,
        })),
        currentProvider: activeId,
        efforts,
        currentEffort: info.effectiveEffort || '',
        title,
        collapsibleTitle,
        collapsibleMarkdown,
        collapsibleExpanded,
        usageNote,
      });
      if (!sentAsCard) await reply(combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote));
    };
    const applyEffortChange = async (targetSession, rawValue, { persist = false } = {}) => {
      const value = String(rawValue || '').trim().toLowerCase();
      if (!value || ['status', 'view'].includes(value)) {
        await sendModelCardOrReply(targetSession, modelCapabilityMarkdown(targetSession));
        return;
      }
      if (activeJobs.has(event.chat_id)) throw new Error('当前任务仍在运行，不能修改思考强度');
      assertSessionIdleIgnoringOwnBg(targetSession);
      if (!persist && ['clear', 'default', 'reset'].includes(value)) {
        await retireWarmSession(event.chat_id, 'effort-change');
        await retireBackgroundSession(event.chat_id, 'effort-change', { interrupt: true, flush: true });
        delete targetSession.reasoningOverride;
        saveSessions();
        await sendModelCardOrReply(targetSession, modelStatusMarkdown(targetSession, '已清除会话思考强度覆盖，恢复默认'));
        return;
      }
      const info = displayModelInfo(targetSession);
      const activeBase = info.catalog?.baseModels?.find((m) => m.id === info.effectiveModel);
      const allowed = activeBase?.efforts?.length ? activeBase.efforts
        : info.catalog?.currentBaseModel === info.effectiveModel ? info.catalog?.thoughtLevels || [] : [];
      if (!nativeOptions.effortToken(value) || (allowed.length && !allowed.includes(value))) {
        throw new Error("思考强度无效。" + (allowed.length ? "当前模型的 CLI 可用选项为 " + allowed.join("、") : "请核对原生档位名称。"));
      }
      if (persist && !config.antigravityBotConfig) throw new Error('当前 Bot 没有可写的默认配置路径');
      await retireWarmSession(event.chat_id, 'effort-change');
      await retireBackgroundSession(event.chat_id, 'effort-change', { interrupt: true, flush: true });
      if (persist) {
        persistEngineDefaults({ reasoning: value, reasoningProvider: info.selected.provider });
        delete targetSession.reasoningOverride;
      } else {
        targetSession.reasoningOverride = value;
      }
      saveSessions();
      await sendModelCardOrReply(targetSession, modelStatusMarkdown(
        targetSession,
        persist ? '已保存为当前渠道的 Antigravity 引擎默认思考强度（下轮按设置请求，实际档位以原生回执为准）' : '已保存当前会话思考强度（下轮按设置请求，实际档位以原生回执为准）',
      ));
    };

    if (['/status', '/now', '/how', '/context'].includes(command.name)) {
      const info = displayModelInfo(session);
      const target = resolveSessionTarget(session, info.provider);
      if (syncAntigravityCompaction(session, target, null)) saveSessions();
      const inDesktopSidebar = isDesktopSidebarOwned({
        geminiDir: target.geminiDir,
        appDataDir: target.appDataDir,
        conversationId: session.antigravitySessionId,
      });
      await reply([
        `**Antigravity Bot ${command.name === '/context' ? '上下文' : '状态'}**`,
        '',
        ...sessionStatusLines(session, { antigravity: target }),
        `渠道：\`${info.selected.provider}\``,
        `模型：${info.effectiveModel ? `\`${info.effectiveModel}\`（${info.modelSource}）` : info.modelText}`,
        `思考强度：${info.effectiveEffort ? `\`${info.effectiveEffort}\`（${info.effortSource}）` : info.effortText}`,
        `任务：${activeJobs.has(event.chat_id) ? '运行中' : backgroundSessions.has(event.chat_id) ? '后台运行中' : '空闲'}`,
        `队列：${queueSummary?.(event.chat_id) || '未知'}`,
        '内核：`Antigravity CLI / ACP`',
        `会话库：${inDesktopSidebar ? 'Antigravity 客户端侧边栏（互通）' : 'Bridge 原生库（飞书独立管理）'}`,
        `权限模式：\`${info.selected.permissionMode || "沿用原生设置"}\``,
        `工作区：\`${session.antigravityWorkspace || config.workspace}\``,
        backgroundSessions.has(event.chat_id) ? '后台保活：活跃（等待后台任务/定时器唤醒，结果会自动发到本聊天；可发消息续问或 `/stop` 停止）' : '',
        !backgroundSessions.has(event.chat_id) && warmSessions.has(event.chat_id) ? '温热保活：就绪（下轮免冷启动）' : '',
      ].filter(Boolean).join('\n')); return true;
    }
    if (command.name === '/provider') {
      const parts = command.rest.trim().split(/\s+/).filter(Boolean);
      const sub = String(parts[0] || '').toLowerCase();
      if (!parts.length || sub === 'list' || sub === 'status' || sub === 'view') {
        const activeId = settings(session).provider;
        const catalogProviders = readCatalog(catalogRoot).providers || [];
        const providerView = formatCompactProviderCatalog({
          providers: catalogProviders.map((item) => ({
            id: item.id,
            name: item.name,
            tag: item.mode === 'official' ? '官方账号' : item.mode,
            current: item.id === activeId,
          })),
          activeProviderId: activeId,
        });
        const summaryMd = providerStatusMarkdown(session);
        const bodyMd = providerView.inlineMarkdown ? `${summaryMd}\n\n${providerView.inlineMarkdown}` : summaryMd;
        await sendProviderCardOrReply(session, bodyMd, {
          title: sub === 'list' ? '🔌 Antigravity 渠道列表' : '🔌 Antigravity 渠道与默认设置',
          collapsibleTitle: providerView.collapsibleTitle,
          collapsibleMarkdown: providerView.collapsibleMarkdown,
          collapsibleExpanded: false,
        });
        return true;
      }
      if (activeJobs.has(event.chat_id)) throw new Error('当前任务仍在运行，不能切换渠道');
      assertSessionIdleIgnoringOwnBg(session);
      if (['clear', 'default', 'reset'].includes(sub)) {
        const prevProviderId = (() => { try { return settings(session).provider; } catch { return ''; } })();
        await retireWarmSession(event.chat_id, 'provider-change');
        await retireBackgroundSession(event.chat_id, 'provider-change', { interrupt: true, flush: true });
        delete session.providerOverride; delete session.modelOverride; delete session.reasoningOverride;
        const nextProvider = (() => { try { return selectProvider(catalogRoot, settings(session).provider); } catch { return null; } })();
        const handoffMode = nextProvider ? prepareAntigravityCrossProviderHandoff(session, nextProvider, prevProviderId) : 'unchanged';
        saveSessions();
        const clearReply = handoffMode === 'clean-handoff'
          ? '已清除会话渠道覆盖并切回引擎默认渠道；已启用跨渠道上下文承接，下轮仅附有限的历史文字摘录，原生权限和附件上下文须重新确认。'
          : handoffMode === 'restored-original'
            ? '已清除会话渠道覆盖，并无损恢复原渠道原生会话。'
            : '已清除会话渠道覆盖，使用引擎默认配置。';
        await sendProviderCardOrReply(session, providerStatusMarkdown(session, clearReply)); return true;
      }
      const persist = sub === 'save';
      const tailParts = persist ? parts.slice(1) : parts;
      if (persist && !tailParts.length) {
        const current = settings(session);
        persistEngineDefaults({ provider: current.provider, model: current.model, reasoning: current.reasoning });
        delete session.providerOverride; delete session.modelOverride; delete session.reasoningOverride;
        saveSessions();
        await sendProviderCardOrReply(session, providerStatusMarkdown(session, '已将当前渠道、模型和强度保存为全部 Antigravity Bot 引擎默认值。')); return true;
      }
      const explicitModel = nativeOptions.takeProviderModel(tailParts);
      if (tailParts.length > 2) throw new Error("请使用 /provider 渠道 [--model 模型ID] [强度]");
      const targetProviderId = tailParts[0];
      const requestedEffort = tailParts[1] ? tailParts[1].trim().toLowerCase() : '';
      if (requestedEffort && !nativeOptions.effortToken(requestedEffort)) {
        throw new Error("思考强度格式无效，请核对原生档位名称");
      }
      const prevProviderId = (() => { try { return settings(session).provider; } catch { return ''; } })();
      const prevSettings = settings(session);
      const provider = selectProvider(catalogRoot, targetProviderId); assertOfficialAccount(catalogRoot, provider);
      const nextModel = explicitModel || prevSettings.model || provider.model;
      const nextEffort = requestedEffort || prevSettings.reasoning || provider.effort;
      const targetCatalog = observedCatalogFor(provider);
      const match = targetCatalog?.baseModels?.find(m => m.id === nextModel);
      nativeOptions.requireCompatibleEffort(nextModel, nextEffort, match?.efforts);
      await retireWarmSession(event.chat_id, 'provider-change');
      await retireBackgroundSession(event.chat_id, 'provider-change', { interrupt: true, flush: true });
      if (persist) {
        persistEngineDefaults({ provider: provider.id, modelProvider: provider.id, model: nextModel, reasoning: nextEffort });
        delete session.providerOverride; delete session.modelOverride; delete session.reasoningOverride;
      } else {
        session.providerOverride = provider.id;
        session.modelOverride = nextModel || '';
        session.reasoningOverride = nextEffort || '';
      }
      const handoffMode = prepareAntigravityCrossProviderHandoff(session, provider, prevProviderId);
      saveSessions();
      const effortSuffix = requestedEffort ? `（思考强度 \`${requestedEffort}\`）` : '';
      const switchReply = handoffMode === 'clean-handoff'
        ? (persist
          ? `已通过跨渠道上下文承接切换至 \`${provider.id}\`（${provider.name}）${effortSuffix}，并保存为全部 Antigravity Bot 引擎默认；下轮仅附有限的历史文字摘录，原生权限和附件上下文须重新确认。`
          : `已通过跨渠道上下文承接切换至 \`${provider.id}\`（${provider.name}）${effortSuffix}，下轮仅附有限的历史文字摘录，原生权限和附件上下文须重新确认。`)
        : handoffMode === 'restored-original'
          ? (persist
            ? `已切回原渠道 \`${provider.id}\`（${provider.name}）${effortSuffix}并恢复原生会话绑定，等待 CLI 续接确认，同时保存为引擎默认。`
            : `已切回原渠道 \`${provider.id}\`（${provider.name}）${effortSuffix}并恢复原生会话绑定，等待 CLI 续接确认。`)
          : (persist
            ? `已选择并保存 \`${provider.id}\`（${provider.name}）${effortSuffix}为全部 Antigravity Bot 引擎默认；下轮按设置请求，实际档位以原生回执为准。`
            : `已选择渠道 \`${provider.id}\`（${provider.name}）${effortSuffix}；下一轮由官方 CLI 使用该渠道。`);
      await sendProviderCardOrReply(session, providerStatusMarkdown(session, switchReply)); return true;
    }
    if (command.name === '/model') {
      const parts = command.rest.trim().split(/\s+/).filter(Boolean);
      const sub = String(parts[0] || '').toLowerCase();
      if (!parts.length || ['status', 'view'].includes(sub)) {
        await sendModelCardOrReply(session, modelStatusMarkdown(session));
        return true;
      }
      if (['capability', 'capabilities'].includes(sub)) {
        let liveCatalog = null;
        let sourceNote = '本地已观测目录';
        if (!activeJobs.has(event.chat_id)) {
          try {
            const probed = await probeModelsReadOnly(session, event, { forceRefresh: false });
            liveCatalog = probed.catalog || extractAntigravityModelCatalog(probed.models, probed.configOptions);
            sourceNote = probed.fromCache ? '实时只读探针（缓存）' : '实时只读探针';
          } catch (error) {
            sourceNote = `本地缓存（实时探针暂不可用：${String(error?.message || error).slice(0, 120)}）`;
          }
        } else {
          sourceNote = '本地缓存（当前会话任务运行中，跳过子进程探针）';
        }
        await reply(modelCapabilityMarkdown(session, liveCatalog, { sourceNote }));
        return true;
      }
      if (sub === 'test' || sub === 'check') {
        await reply('[原生限制] Antigravity 暂不支持在飞书内直接测活模型，请在桌面端“渠道与账号”页面测试。');
        return true;
      }
      if (['list', 'refresh'].includes(sub)) {
        const result = await probeModelsReadOnly(session, event, { forceRefresh: sub === 'refresh' });
        const catalog = result.catalog || extractAntigravityModelCatalog(result.models, result.configOptions);
        const info = displayModelInfo(session, catalog);
        const summaryMd = modelStatusMarkdown(session, '', catalog);
        const catalogView = formatCompactModelCatalog({
          sourceLabel: result.fromCache ? '实时只读探针（缓存）' : '实时只读探针',
          models: catalog.baseModels.map((item) => ({
            id: item.id,
            name: item.name,
            efforts: item.efforts || [],
            current: Boolean(info.effectiveModel && item.id === info.effectiveModel),
          })),
          currentModel: info.effectiveModel || '',
        });
        await sendModelCardOrReply(session, summaryMd, {
          explicitCatalog: catalog,
          title: '🤖 Antigravity 模型列表',
          collapsibleTitle: catalogView.collapsibleTitle,
          collapsibleMarkdown: catalogView.detailMarkdown,
          collapsibleExpanded: false,
        });
        return true;
      }
      if (['effort', 'reasoning'].includes(sub)) {
        await applyEffortChange(session, parts[1] || '', { persist: false });
        return true;
      }
      if (activeJobs.has(event.chat_id)) throw new Error('当前任务运行中不能切换模型，请等待完成或 /stop 后再执行 /model。');
      assertSessionIdleIgnoringOwnBg(session);
      if (['clear', 'default', 'reset'].includes(sub)) {
        await retireWarmSession(event.chat_id, 'model-change');
        await retireBackgroundSession(event.chat_id, 'model-change', { interrupt: true, flush: true });
        delete session.modelOverride; delete session.reasoningOverride; saveSessions();
        await sendModelCardOrReply(session, modelStatusMarkdown(session, '已清除会话模型和强度覆盖，恢复默认')); return true;
      }
      const persist = sub === 'save';
      const args = persist ? parts.slice(1) : parts;
      if (persist && !args.length) {
        const current = settings(session);
        persistEngineDefaults({ modelProvider: current.provider, model: current.model, reasoning: current.reasoning });
        delete session.modelOverride; delete session.reasoningOverride;
        saveSessions();
        await sendModelCardOrReply(session, modelStatusMarkdown(session, '已保存为当前渠道的 Antigravity 引擎默认模型和强度')); return true;
      }
      if (persist && ['effort', 'reasoning'].includes(String(args[0] || '').toLowerCase())) {
        await applyEffortChange(session, args[1] || '', { persist: true });
        return true;
      }
      const result = await probeModelsReadOnly(session, event, { forceRefresh: false });
      const catalog = result.catalog || extractAntigravityModelCatalog(result.models, result.configOptions);
      let requestedModel = args[0];
      let requestedEffort = args[1] ? args[1].trim().toLowerCase() : '';
      let matchedBase = catalog.baseModels.find((item) => item.id === requestedModel);
      if (!matchedBase && catalog.hasSplitConfig) {
        const suffixMatch = requestedModel.match(EFFORT_SUFFIX_RE);
        if (suffixMatch) {
          const stripped = requestedModel.slice(0, -suffixMatch[0].length);
          const baseCandidate = catalog.baseModels.find((item) => item.id === stripped);
          if (baseCandidate) {
            matchedBase = baseCandidate;
            requestedModel = baseCandidate.id;
            if (!requestedEffort) requestedEffort = suffixMatch[1].toLowerCase();
          }
        }
      }
      const matchedFlat = (result.models?.availableModels || []).some((item) => item.modelId === requestedModel);
      if (!requestedModel || /^-|[\s\x00-\x1f\x7f]/u.test(requestedModel)) throw new Error('缺少有效模型 ID');
      // The directory is a discovery aid. ACP session/set_model remains
      // authoritative for a user-specified custom ID.
      const unlisted = !matchedBase && !matchedFlat;
      if (requestedEffort) {
        const allowed = matchedBase?.efforts?.length ? matchedBase.efforts
          : (catalog.currentBaseModel === requestedModel && catalog.thoughtLevels) || [];
        if (!nativeOptions.effortToken(requestedEffort) || (allowed.length && !allowed.includes(requestedEffort))) {
          throw new Error(`思考强度无效，该模型可选：${allowed.join('、') || '请核对原生目录'}`);
        }
      } else {
        nativeOptions.requireCompatibleEffort(requestedModel, settings(session).reasoning, matchedBase?.efforts);
      }
      if (persist && !config.antigravityBotConfig) throw new Error('当前 Bot 没有可写的默认配置路径');
      await retireWarmSession(event.chat_id, 'model-change');
      await retireBackgroundSession(event.chat_id, 'model-change', { interrupt: true, flush: true });
      if (persist) {
        const effectiveEffort = requestedEffort || settings(session).reasoning;
        persistEngineDefaults({
          modelProvider: settings(session).provider,
          model: requestedModel,
          reasoning: effectiveEffort,
        });
        delete session.modelOverride;
        delete session.reasoningOverride;
      } else {
        if (requestedEffort) session.reasoningOverride = requestedEffort;
        session.modelOverride = requestedModel;
      }
      saveSessions();
      await sendModelCardOrReply(session, modelStatusMarkdown(
        session,
        unlisted ? '已记录指定的型号，目录未列出。下轮由 CLI 确认，未切换到其他型号。' :
        `${persist ? '已保存为当前渠道的 Antigravity 引擎默认模型设置（下轮按设置请求，实际档位以原生回执为准）' : '已切换当前会话模型设置（下轮按设置请求，实际档位以原生回执为准）'}`,
        catalog,
      ), { explicitCatalog: catalog });
      return true;
    }
    if (command.name === '/effort') {
      await applyEffortChange(session, command.rest, { persist: false });
      return true;
    }
    if (command.name === '/mode') {
      const raw = command.rest.trim();
      const choice = /^always-proceed\s+--(include|exclude)-plans$/.exec(raw);
      const value = choice ? 'always-proceed' : raw;
      const planScope = selected => configuration.coversOwnerPlans(selected)
        ? '「先做计划」已单独授权，确认方案前就可能执行命令、改文件。' : '「先做计划」未授权完全执行，工具可能逐项询问。';
      if (!value) {
        const selected = settings(session);
        const scope = selected.permissionMode !== 'always-proceed' ? '' : configuration.coversOwnerDialogs(selected)
          ? '（主会话、追加要求和本人私聊插问）' + planScope(selected)
          : '（旧版仅主进程。重新选择完全执行后也适用于本人私聊插问。）';
        const hint = configuration.coversOwnerDialogs(selected) ? '\n' + (configuration.coversOwnerPlans(selected)
          ? '仅取消规划授权可发 `/mode always-proceed --exclude-plans`。'
          : '另授权规划可发 `/mode always-proceed --include-plans`。确认方案前就可能改文件。') : '';
        await reply(`当前权限模式：\`${selected.permissionMode || '原生默认'}\`${scope}${hint}\n可选：\`always-proceed\`、\`auto\`、\`accept-edits\`、\`default\`、\`plan\``);
        return true;
      }
      if (value === 'always-proceed' && (event.synthetic || !event.sender_id || event.chat_type !== 'p2p' ||
          !(isOwnerDm ? isOwnerDm(event.chat_id, event) === true : isOwnerDmContext(accessCtx)))) {
        throw new Error('仅允许已核验的主人在私聊中选择完全执行');
      }
      if (!NATIVE_MODES.has(value)) throw new Error('支持 always-proceed、auto、accept-edits、default、plan');
      if (activeJobs.has(event.chat_id)) throw new Error('当前任务仍在运行');
      if (!config.antigravityBotConfig) throw new Error('当前 Bot 没有可写的默认配置路径');
      await retireWarmSession(event.chat_id, 'mode-change');
      await retireBackgroundSession(event.chat_id, 'mode-change', { interrupt: true, flush: true });
      persistBotConfig((bot) => {
        bot.antigravity = configuration.withPermissionMode(bot.antigravity, value, undefined,
          choice ? choice[1] === 'include' : undefined);
      });
      const scope = value === 'always-proceed' ? '，适用于主会话、追加要求和本人私聊插问。' + planScope(settings(session)) : '';
      await reply(`已选择权限模式 \`${value}\`${scope}（下轮由 CLI 确认）`); return true;
    }
    // Advertised native slash commands and Skills are handled by the regular task queue.
    return false;
  }
  async function close() {
    for (const entry of warmSessions.values()) {
      entry.retired = true;
      cancelTimeout(entry.timer);
      entry.timer = null;
    }
    warmSessions.clear();
    for (const entry of backgroundSessions.values()) {
      entry.retired = true;
      clearBackgroundTimers(entry);
      releaseEntryLeases(entry);
    }
    backgroundSessions.clear();
    if (pendingProbeCleanups.size) await Promise.allSettled([...pendingProbeCleanups]);
    for (const client of clients) { client.interrupt(); client.close(); }
    permissions.cancelWhere(() => true);
    clients.clear();
  }
  return { run, askSide, forkSession, handleCommand, settings, stopBackground, hasBackground, retireWarm, hasWarm, syncWarmSessionStamp, close };
}
