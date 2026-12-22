import { sessionListDate, resetThreadUsage } from '../sessions/session-status.mjs';
import { selectionNote } from "../sessions/local-title.mjs";
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ClaudeCliClient, probeClaudeCapabilities } from './cli-client.mjs';
import claudeAccounts from './accounts.cjs';
import { wrapCodeBlock } from '../feishu/cards/primitives.mjs';
import { binaryEncoder, checkOwnerUpload } from '../attachments/native-upload.mjs';
import { attachmentSummary } from '../attachments/delivery.mjs';
import {
  formatAttachmentFailurePromptNote,
  formatDemotedVisionNotice,
  partitionVisionAttachments,
  verifiedBinaryFormat,
} from '../attachments/vision-guard.mjs';
import { writeJsonFileAtomicSync } from '../utils/json.mjs';
import { feishuMcpConfiguration, updateFeishuToolContext } from './feishu-tools.mjs';
import { historyCount } from '../sessions/delete-plan.mjs';
import { claudeSessionArtifacts, createClaudeSessionDeletion } from './session-deletion.mjs';
import { createClaudeCommands } from './commands.mjs';
import { applyCloakBrowserIsolationToMcpConfig, resolveCloakBrowserDirs } from '../config/cloakbrowser.mjs';
import { buildAccessContext, isOwnerDmContext } from '../sessions/access-control.mjs';
import { countClaudeNativeSessions, listClaudeNativeSessions } from './native-sessions.mjs';
import {
  appendNativeLineage,
  buildCrossProviderHandoff,
  extractPlainTurnsFromClaudeTranscript,
  findClaudeTranscriptFile,
  isCrossProviderHistoryIncompatibleError,
  isMissingResumeSessionError,
  lineageSessionIds,
  normalizePendingProviderHandoff,
  prependProviderHandoff,
} from '../providers/context-handoff.mjs';
import claudeDefaults from './defaults.cjs';
const { claudeDataRootFromConfig, readClaudeEngineDefaults } = claudeDefaults;
import {
  STEER_CANCELLED_BY_CLEARQUEUE_REPLY,
  ensureSteerEntry,
  hasSteerSelection,
  steerFileHint,
  isSteerEntryCancelled,
  markSteerEntryDispatched,
  removeSteerEntry,
} from '../runtime/steer-generation.mjs';

function prepareClaudeMcpConfig(filePath, config, env = process.env) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  if (config.disableMcp) return filePath;
  let parsed;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return filePath;
    parsed = JSON.parse(raw);
  } catch { return filePath; }
  const { mcp, changed } = applyCloakBrowserIsolationToMcpConfig(parsed, resolveCloakBrowserDirs(config, env));
  return changed ? JSON.stringify(mcp) : filePath;
}

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function contextUsageScore(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const pct = Number(usage.percent);
  if (Number.isFinite(pct) && pct > 0) return pct;
  const used = Number(usage.usedTokens);
  return Number.isFinite(used) && used > 0 ? used : null;
}

function higherContextUsage(current, candidate) {
  if (!candidate) return current || null;
  if (!current) return candidate;
  const curScore = contextUsageScore(current);
  const nextScore = contextUsageScore(candidate);
  if (nextScore === null) return current;
  if (curScore === null) return candidate;
  return nextScore >= curScore ? candidate : current;
}

export function extractClaudeContextWindow(result, activeModel = '') {
  const modelUsage = result?.modelUsage && typeof result.modelUsage === 'object' ? result.modelUsage : null;
  if (!modelUsage) return null;
  const preferred = activeModel && modelUsage[activeModel]?.contextWindow;
  if (Number.isFinite(Number(preferred)) && Number(preferred) > 0) return Number(preferred);
  for (const entry of Object.values(modelUsage)) {
    if (Number.isFinite(Number(entry?.contextWindow)) && Number(entry.contextWindow) > 0) {
      return Number(entry.contextWindow);
    }
  }
  return null;
}

// Let Claude Code handle explicit references under its own settings, including
// file mention opt-out, ignored paths and context budget. Never generate a
// mention from arbitrary prompt text or from a serialized attachment object.
function textMention(file) {
  if (!checkOwnerUpload(file) || /["\r\n#\0]/.test(file.path) ||
      /^(?:1|true|yes|on)$/i.test(process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS || "")) return "";
  if (["image", "audio", "video", "media"].includes(file.type)) return "";
  const fd = fs.openSync(file.path, "r");
  try {
    const buf = Buffer.allocUnsafe(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    if (!n || bytes.includes(0) || bytes.subarray(0, 5).toString() === "%PDF-") return "";
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: n === buf.length }); }
    catch { return ""; }
    return '@"' + file.path + '"';
  } finally { fs.closeSync(fd); }
}

export function claudeContent(text, attachments = [], options = {}) {
  const { inlineImages, demotedImages, limits } = partitionVisionAttachments(attachments, options);
  const demotedByPath = new Map(demotedImages.map((entry) => [entry.attachment?.path, entry.reason]));
  const content = [];
  if (options.nativeCommand && options.context) content.push({ type: 'text', text: options.context });
  if (text && !options.nativeCommand) content.push({ type: 'text', text });
  if (attachments.length) content.push({ type: 'text', text: '[附件信息]\n' + JSON.stringify(attachments.map((item) => {
    const demotedReason = demotedByPath.get(item.path);
    return {
      name: item.fileName || item.name || item.file_name || path.basename(item.path || ''),
      type: demotedReason ? 'file' : item.type,
      path: item.path,
      ...(item.duration ? { duration: item.duration } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      ...(demotedReason ? { inlineVision: false, demotedReason } : {}),
    };
  }), null, 2) });
  const demotedNotice = formatDemotedVisionNotice(demotedImages, limits);
  if (demotedNotice) content.push({ type: 'text', text: demotedNotice });
  const encode = binaryEncoder();
  const modes = new Map();
  const mentions = [];
  for (const file of attachments) {
    if (verifiedBinaryFormat(file)?.mimeType !== 'application/pdf') {
      if (!options.notes && !demotedByPath.has(file.path)) {
        const ref = textMention(file);
        if (ref) { mentions.push(ref); modes.set(file, "原生引用"); }
      }
      continue;
    }
    modes.set(file, "原生文档");
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: encode(file) } });
  }
  if (mentions.length) content.push({ type: 'text', text: mentions.join('\n') });
  for (const { attachment, mimeType } of inlineImages) {
    modes.set(attachment, "原生图片");
    content.push({ type: 'image', source: { type: 'base64', media_type: mimeType,
      data: encode(attachment) } });
  }
  options.onAttachments?.(attachmentSummary(attachments, modes, options));
  // Claude Code 2.1.352 dispatches a slash command from the final block.
  // Appending the attachment metadata/image after /goal silently ran a
  // normal prompt. The literal command and all selected blocks stay intact.
  if (text && options.nativeCommand) content.push({ type: 'text', text });
  return content.length ? content : [{ type: 'text', text: '(attachment only)' }];
}

export function createClaudeBridge({ config, getSession, getChatState, getChats, resetSession, saveSessions,
  userText, sendText, sendMarkdown, activeChildren, activeJobs, appendText, reduceEvent,
  markPhase, ensureDone, markInterrupted, markError, terminateProcessTree, log,
  queueSummary, refreshModels, sharedSessions, pendingAttachments = null, cleanupClearedDownloads = null,
  interactionFeatures = null,
  createClient = (options) => new ClaudeCliClient(options),
  probeCapabilitiesImpl = probeClaudeCapabilities }) {
  const getInteractionFeatures = () => (typeof interactionFeatures === 'function' ? interactionFeatures() : interactionFeatures);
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
  const permissions = new Map();
  const permissionTimers = new Set();
  const commandJobs = new Set();
  const listViews = new Map();
  const warmSessions = new Map();
  const WARM_SESSION_LIMIT = 1;
  const backgroundSessions = new Map();
  const IDLE_TTL_MS = config.claudeIdleTtlMs !== undefined
    ? Math.max(0, Number(config.claudeIdleTtlMs) || 0)
    : 30 * 60_000;
  const BG_FLUSH_QUIET_MS = Math.max(100, Number(config.claudeBackgroundFlushQuietMs ?? 3_500) || 3_500);
  const BG_RESULT_FLUSH_MS = Math.max(50, Number(config.claudeBackgroundResultFlushMs ?? 250) || 250);
  const BG_EMPTY_SETTLE_MS = Math.max(200, Number(config.claudeBackgroundEmptySettleMs ?? 3_000) || 3_000);
  const BG_MAX_MS = Math.max(5_000, Number(config.claudeBackgroundMaxMs ?? (4 * 60 * 60_000)) || (4 * 60 * 60_000));

  function claudeSessionFingerprint(session, selected, nativeHome, workspace, mcpConfigs) {
    return JSON.stringify([
      session?.id || '',
      session?.claudeSessionId || '',
      selected?.provider || '',
      selected?.model || '',
      selected?.reasoning || '',
      selected?.permissionMode || '',
      nativeHome || '',
      workspace || '',
      config.disableMcp ? '1' : '0',
      mcpConfigs,
    ]);
  }

  const transcriptPathCache = new Map();
  function nativeClaudeTranscriptStamp(nativeHome, claudeSessionId) {
    if (!nativeHome || !claudeSessionId) return 0;
    const cacheKey = `${nativeHome}\0${claudeSessionId}`;
    const cachedFile = transcriptPathCache.get(cacheKey);
    if (cachedFile) {
      try {
        return fs.statSync(cachedFile).mtimeMs || 0;
      } catch {
        transcriptPathCache.delete(cacheKey);
      }
    }
    let maxMtime = 0;
    let newestFile = '';
    try {
      for (const file of claudeSessionArtifacts(nativeHome, claudeSessionId)) {
        if (!file.endsWith('.jsonl')) continue;
        try {
          const stat = fs.statSync(file);
          if (stat.mtimeMs > maxMtime) {
            maxMtime = stat.mtimeMs;
            newestFile = file;
          }
        } catch {}
      }
    } catch {}
    if (newestFile) {
      if (transcriptPathCache.size >= 200) {
        const oldestKey = transcriptPathCache.keys().next().value;
        if (oldestKey) transcriptPathCache.delete(oldestKey);
      }
      transcriptPathCache.set(cacheKey, newestFile);
    }
    return maxMtime;
  }

  async function retireWarmSession(chatId, _reason = 'retired') {
    const entry = warmSessions.get(chatId);
    if (!entry) return false;
    warmSessions.delete(chatId);
    entry.retired = true;
    clearTimeout(entry.timer);
    entry.timer = null;
    try { await entry.client.close?.(); } catch {}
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

  function hasWarm(chatId) {
    return warmSessions.has(chatId);
  }

  function hasBackground(chatId) {
    return backgroundSessions.has(chatId);
  }

  function backgroundTaskCount(chatId) {
    const entry = backgroundSessions.get(chatId);
    if (!entry || entry.retired) return 0;
    return Number(entry.client?.backgroundTaskCount?.() || 0);
  }

  function clearBackgroundTimers(entry) {
    if (!entry) return;
    clearTimeout(entry.flushTimer);
    clearTimeout(entry.settleTimer);
    clearTimeout(entry.maxTimer);
    entry.flushTimer = null;
    entry.settleTimer = null;
    entry.maxTimer = null;
  }

  function releaseBackgroundLease(entry) {
    if (!entry || entry.leaseReleased) return;
    entry.leaseReleased = true;
    try { entry.releaseSession?.(); } catch {}
  }

  function flushBackgroundBuffer(entry) {
    if (!entry) return Promise.resolve();
    clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
    const text = entry.outOfTurnText.trim();
    if (!text) {
      entry.outOfTurnText = '';
      return entry.flushChain;
    }
    entry.outOfTurnText = '';
    entry.flushSeq = (entry.flushSeq || 0) + 1;
    const flushSeq = entry.flushSeq;
    entry.flushChain = entry.flushChain.catch(() => {}).then(async () => {
      try {
        entry.session.messages ||= [];
        entry.session.messages.push({ role: 'assistant', content: text, at: Date.now() });
        entry.session.updatedAt = Date.now();
        saveSessions();
      } catch {}
      try {
        await sendMarkdown(
          entry.chatId,
          `**Claude 后台任务进展**\n\n${text}`,
          `claude-background-wakeup-${flushSeq}`,
          entry.replyMessageId,
        );
      } catch {}
    });
    return entry.flushChain;
  }

  async function retireBackgroundSession(chatId, _reason = 'retired', { interrupt = false, flush = true } = {}) {
    const entry = backgroundSessions.get(chatId);
    if (!entry) return false;
    backgroundSessions.delete(chatId);
    entry.retired = true;
    clearBackgroundTimers(entry);
    if (flush) await flushBackgroundBuffer(entry);
    else entry.outOfTurnText = '';
    if (interrupt && !entry.client.closed) {
      try { entry.client.interrupt?.(); } catch {}
    }
    try { await entry.client.close?.(); } catch {}
    releaseBackgroundLease(entry);
    return true;
  }

  async function demoteBackgroundToWarm(chatId, entry) {
    if (!entry || entry.retired || backgroundSessions.get(chatId) !== entry) return false;
    backgroundSessions.delete(chatId);
    entry.retired = true;
    clearBackgroundTimers(entry);
    await flushBackgroundBuffer(entry);
    releaseBackgroundLease(entry);
    if (IDLE_TTL_MS > 0 && !entry.client.closed && !entry.client.stopped && entry.session.claudeSessionId) {
      parkWarmSession({
        chatId,
        session: entry.session,
        client: entry.client,
        fingerprint: entry.fingerprint,
        nativeHome: entry.nativeHome,
        nativeStamp: nativeClaudeTranscriptStamp(entry.nativeHome, entry.session.claudeSessionId),
      });
    } else {
      try { await entry.client.close?.(); } catch {}
    }
    return true;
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

  function parkBackgroundSession({ chatId, session, client, selected, nativeHome, fingerprint, releaseSession, replyMessageId, event }) {
    const existing = backgroundSessions.get(chatId);
    if (existing && existing.client !== client) {
      void retireBackgroundSession(chatId, 'replaced', { interrupt: true, flush: true });
    }
    const entry = {
      chatId,
      session,
      sessionId: session.id,
      nativeSessionId: session.claudeSessionId,
      nativeHome,
      selected,
      fingerprint,
      client,
      releaseSession,
      replyMessageId,
      event,
      outOfTurnText: '',
      flushSeq: 0,
      flushChain: Promise.resolve(),
      flushTimer: null,
      settleTimer: null,
      maxTimer: null,
      inWakeupTurn: false,
      lastEventAt: Date.now(),
      retired: false,
      leaseReleased: false,
    };
    backgroundSessions.set(chatId, entry);

    const scheduleOutOfTurnFlush = (delayMs, { demoteIfIdle = false } = {}) => {
      if (entry.retired) return;
      clearTimeout(entry.flushTimer);
      entry.flushTimer = setTimeout(() => {
        void flushBackgroundBuffer(entry).then(() => {
          if (demoteIfIdle && !entry.retired && backgroundSessions.get(chatId) === entry
            && !entry.inWakeupTurn && !client.hasBackgroundTasks?.()) {
            void demoteBackgroundToWarm(chatId, entry);
          }
        });
      }, delayMs);
      entry.flushTimer?.unref?.();
    };

    const scheduleIdleDemoteCheck = () => {
      clearTimeout(entry.settleTimer);
      if (entry.retired || entry.inWakeupTurn || client.hasBackgroundTasks?.()) return;
      entry.settleTimer = setTimeout(() => {
        if (entry.retired || backgroundSessions.get(chatId) !== entry) return;
        if (!entry.inWakeupTurn && !client.hasBackgroundTasks?.()) {
          void demoteBackgroundToWarm(chatId, entry);
        }
      }, BG_EMPTY_SETTLE_MS);
      entry.settleTimer?.unref?.();
    };

    client.onPermission = (request) => (selected.permissionMode === 'bypassPermissions' ? true : requestPermission(event, request));
    client.onEvent = (item) => {
      if (entry.retired || backgroundSessions.get(chatId) !== entry) return;
      entry.lastEventAt = Date.now();
      if (item.type === 'permission_cancelled') {
        for (const [token, pending] of permissions) if (pending.id === item.id) { pending.resolve(false); permissions.delete(token); }
        return;
      }
      if (item.type === 'compacted') {
        session.lastCompactedAt = item.at;
        session.lastContextUsage = null;
        session.lastContextPeakUsage = null;
        saveSessions();
        return;
      }
      if (item.type === 'context') {
        const used = Number(item.usedTokens);
        if (Number.isFinite(used) && used > 0) {
          const existingWindow = Number(session.lastContextUsage?.contextWindow || 0) || null;
          const percent = existingWindow ? Math.min(100, Math.round((used / existingWindow) * 1000) / 10) : null;
          session.lastContextUsage = { usedTokens: used, contextWindow: existingWindow, percent, updatedAt: Date.now() };
          session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
          saveSessions();
        }
        return;
      }
      if (item.type === 'model_progress' || item.type === 'tool_start' || item.type === 'tool_end') {
        entry.inWakeupTurn = true;
        clearTimeout(entry.settleTimer);
        entry.settleTimer = null;
        return;
      }
      if (item.type === 'text_delta' && item.text) {
        entry.inWakeupTurn = true;
        clearTimeout(entry.settleTimer);
        entry.settleTimer = null;
        entry.outOfTurnText += item.text;
        scheduleOutOfTurnFlush(BG_FLUSH_QUIET_MS);
        return;
      }
      if (item.type === 'background_result') {
        entry.inWakeupTurn = false;
        const msg = item.result || {};
        const usage = msg.usage || {};
        const inputTokens = Number(usage.input_tokens || 0) + Number(usage.cache_read_input_tokens || 0)
          + Number(usage.cache_creation_input_tokens || 0);
        const outputTokens = Number(usage.output_tokens || 0);
        const contextWindow = extractClaudeContextWindow(msg, selected.model);
        const usedTokens = inputTokens > 0 ? inputTokens : (session.lastContextUsage?.usedTokens ?? null);
        if (usedTokens !== null || contextWindow !== null) {
          const percent = contextWindow && usedTokens !== null
            ? Math.min(100, Math.round((usedTokens / contextWindow) * 1000) / 10)
            : null;
          session.lastContextUsage = { usedTokens, contextWindow, percent, updatedAt: Date.now() };
          session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
        }
        if (inputTokens > 0 || outputTokens > 0) {
          session.lastTokenUsage = {
            total: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
            last: { inputTokens: usedTokens || 0 },
            modelContextWindow: contextWindow,
          };
        }
        session.updatedAt = Date.now();
        saveSessions();
        const fallbackText = String(msg.result || '').trim();
        if (!entry.outOfTurnText.trim() && fallbackText) entry.outOfTurnText = fallbackText;
        scheduleOutOfTurnFlush(BG_RESULT_FLUSH_MS, { demoteIfIdle: !client.hasBackgroundTasks?.() });
        if (!client.hasBackgroundTasks?.()) scheduleIdleDemoteCheck();
        return;
      }
      if (item.type === 'background_tasks') {
        if (!client.hasBackgroundTasks?.() && !entry.inWakeupTurn) {
          scheduleIdleDemoteCheck();
        } else {
          clearTimeout(entry.settleTimer);
          entry.settleTimer = null;
        }
      }
    };

    entry.maxTimer = setTimeout(() => {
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

  function syncWarmSessionStamp(chatId, session) {
    const entry = warmSessions.get(chatId);
    if (!entry || !session || entry.sessionId !== session.id) return false;
    entry.sessionUpdatedAt = session.updatedAt ?? null;
    if (entry.nativeHome && entry.nativeSessionId) {
      entry.nativeStamp = nativeClaudeTranscriptStamp(entry.nativeHome, entry.nativeSessionId);
    }
    return true;
  }

  function parkWarmSession({ chatId, session, client, fingerprint, nativeHome = '', nativeStamp }) {
    const existing = warmSessions.get(chatId);
    if (existing && existing.client !== client) {
      void retireWarmSession(chatId, 'replaced');
    }
    client.onEvent = () => {};
    client.onPermission = async () => false;
    const entry = {
      chatId,
      sessionId: session.id,
      nativeSessionId: session.claudeSessionId,
      nativeHome,
      sessionUpdatedAt: session.updatedAt ?? null,
      nativeStamp,
      fingerprint,
      client,
      timer: null,
      retired: false,
    };
    entry.timer = setTimeout(() => {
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
  const viewKey = (event) => JSON.stringify([event.chat_id, event.sender_id || '']);
  const accessContextFor = (event) => (
    sharedSessions?.accessContextForEvent
      ? sharedSessions.accessContextForEvent(event)
      : buildAccessContext(event, { config })
  );
  function collectNativeClaudeSessions(chat, accessCtx) {
    if (!isOwnerDmContext(accessCtx) || !config.claudeDesktopHome) return [];
    const seen = new Set();
    for (const item of chat.sessions || []) {
      const currentId = String(item.claudeSessionId || '').trim();
      if (currentId) seen.add(currentId);
      for (const archivedId of lineageSessionIds(item.claudeSessionLineage)) seen.add(archivedId);
    }
    return listClaudeNativeSessions({ claudeHome: config.claudeDesktopHome, limit: 100 })
      .filter((item) => item.sessionId && !seen.has(item.sessionId));
  }

  function countHiddenNativeClaudeSessions(chat, accessCtx) {
    if (!isOwnerDmContext(accessCtx) || !config.claudeDesktopHome) return 0;
    const seen = new Set();
    for (const item of chat.sessions || []) {
      const currentId = String(item.claudeSessionId || '').trim();
      if (currentId) seen.add(currentId);
      for (const archivedId of lineageSessionIds(item.claudeSessionLineage)) seen.add(archivedId);
    }
    return countClaudeNativeSessions({ claudeHome: config.claudeDesktopHome, excludeIds: seen, limit: 100 });
  }

  function prepareClaudeCrossProviderHandoff(session, targetProviderId, fromProviderHint = '') {
    const targetProvider = String(targetProviderId || '').trim();
    if (!session || !targetProvider) return 'unchanged';
    const existingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);

    if (!session.claudeSessionId && existingHandoff) {
      if (
        existingHandoff.sourceNativeId
        && existingHandoff.fromProvider === targetProvider
        && existingHandoff.toProvider !== targetProvider
      ) {
        session.claudeSessionId = existingHandoff.sourceNativeId;
        session.claudeSessionProvider = targetProvider;
        if (existingHandoff.sourceHome) session.claudeSessionHome = existingHandoff.sourceHome;
        session.pendingProviderHandoff = null;
        return 'restored-original';
      }
      if (existingHandoff.toProvider !== targetProvider) {
        session.pendingProviderHandoff = { ...existingHandoff, toProvider: targetProvider };
        return 'clean-handoff';
      }
      return 'unchanged';
    }

    if (!session.claudeSessionId) return 'unchanged';
    const sourceProvider = String(session.claudeSessionProvider || fromProviderHint || '').trim();
    if (!sourceProvider || sourceProvider === targetProvider) return 'unchanged';

    const oldSessionId = session.claudeSessionId;
    const oldHome = (() => {
      try { return sharedSessions ? sharedSessions.sessionHome(session) : (session.claudeSessionHome || config.claudeHome); }
      catch { return session.claudeSessionHome || config.claudeHome; }
    })();
    session.claudeSessionLineage = appendNativeLineage(session.claudeSessionLineage, {
      sessionId: oldSessionId,
      provider: sourceProvider,
      home: oldHome,
      at: Date.now(),
    });
    let fallbackTurns = [];
    if ((Array.isArray(session.messages) ? session.messages.length : 0) < 2) {
      const transcriptFile = findClaudeTranscriptFile(oldHome, oldSessionId);
      if (transcriptFile) fallbackTurns = extractPlainTurnsFromClaudeTranscript(transcriptFile);
    }
    session.pendingProviderHandoff = buildCrossProviderHandoff({
      messages: session.messages,
      initialGoal: session.initialGoal,
      fallbackTurns,
      fromProvider: sourceProvider,
      toProvider: targetProvider,
      sourceNativeId: oldSessionId,
      sourceHome: oldHome,
    });
    resetThreadUsage(session);
    session.claudeSessionId = '';
    session.claudeSessionProvider = '';
    return 'clean-handoff';
  }
  function resolveBridgeOrNativeTarget(event, target) {
    const accessCtx = accessContextFor(event);
    const chat = getChatState(event.chat_id, accessCtx);
    const trimmed = String(target || '').trim();
    const direct = chat.sessions.find((s) => s.id === trimmed || s.claudeSessionId === trimmed);
    if (direct) return { kind: 'bridge', session: direct };
    if (/^[1-9]\d*$/.test(trimmed)) {
      const view = listViews.get(viewKey(event));
      if (view && Date.now() - view.at < 5 * 60_000 && Array.isArray(view.items)) {
        const entry = view.items[Number(trimmed) - 1];
        if (entry) {
          if (entry.kind === 'native') return { kind: 'native', native: entry.native };
          const found = chat.sessions.find((s) => s.id === entry.id);
          if (found) return { kind: 'bridge', session: found };
        }
      }
      const fallback = chat.sessions[Number(trimmed) - 1];
      if (fallback) return { kind: 'bridge', session: fallback };
      if (trimmed.length < 6) return null;
    }
    const nativeMatch = collectNativeClaudeSessions(chat, accessCtx)
      .find((item) => item.sessionId === trimmed || item.sessionId.startsWith(trimmed));
    if (nativeMatch) return { kind: 'native', native: nativeMatch };
    return null;
  }
  function resolveSession(event, target) {
    const resolved = resolveBridgeOrNativeTarget(event, target);
    return resolved?.kind === 'bridge' ? resolved.session : null;
  }
  async function retireWarmMatching({ sessionIds = [], nativeIds = [] } = {}) {
    const sessionSet = new Set(sessionIds.filter(Boolean));
    const nativeSet = new Set(nativeIds.filter(Boolean));
    for (const [chatId, entry] of [...warmSessions.entries()]) {
      if ((entry.sessionId && sessionSet.has(entry.sessionId))
        || (entry.nativeSessionId && nativeSet.has(entry.nativeSessionId))) {
        await retireWarmSession(chatId, 'session-deleted');
      }
    }
    for (const [chatId, entry] of [...backgroundSessions.entries()]) {
      if ((entry.sessionId && sessionSet.has(entry.sessionId))
        || (entry.nativeSessionId && nativeSet.has(entry.nativeSessionId))) {
        await retireBackgroundSession(chatId, 'session-deleted', { interrupt: true, flush: false });
      }
    }
  }
  const sessionDeletion = createClaudeSessionDeletion({
    config,
    getChatState,
    getChats,
    saveSessions,
    activeJobs,
    sharedSessions,
    accessContextFor,
    collectNativeSessions: collectNativeClaudeSessions,
    sendDeletePreview: (opts) => getInteractionFeatures()?.sendDeletePreviewCard?.(opts),
    onBeforeDelete: retireWarmMatching,
  });
  const capabilityCache = new Map();
  const CAPABILITY_CACHE_TTL_MS = 60 * 60_000;

  function claudeAccountsDir() {
    if (config.claudeAccountsRoot) return path.resolve(config.claudeAccountsRoot);
    const dataRoot = claudeDataRootFromConfig(config);
    return dataRoot ? claudeAccounts.accountsRoot(dataRoot) : '';
  }

  function resolveProviderRuntimePayload(definition, modelOverride = '') {
    if (!definition) throw new Error('Claude 渠道未找到');
    const model = modelOverride || definition.model;
    if (definition.authMode === 'official') {
      const cred = claudeAccounts.resolveAccountCredential(definition, process.env);
      if (!cred.available) {
        throw new Error(`Claude 官方账号 ${definition.accountAlias || definition.id} 凭据不可用，请在客户端重新登录`);
      }
      return {
        ...definition,
        model,
        oauthToken: cred.oauthToken,
        authHome: cred.authHome,
      };
    }
    const apiKey = process.env[definition.envKey];
    if (!apiKey) throw new Error(`Claude 渠道 ${definition.name || definition.id} 的密钥不可用，请应用最新 Provider 配置`);
    return { ...definition, model, apiKey };
  }

  async function probeCapabilities(definition, { forceRefresh = false } = {}) {
    if (!definition) throw new Error('Claude 渠道未找到');
    const credSecret = definition.envKey ? String(process.env[definition.envKey] || '') : String(definition.oauthToken || definition.authHome || '');
    const credHash = credSecret ? crypto.createHash('sha256').update(credSecret).digest('hex').slice(0, 12) : '';
    const cacheKey = `${definition.id}\0${definition.authMode || 'api-key'}\0${definition.baseUrl || ''}\0${credHash}`;
    const cached = capabilityCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CAPABILITY_CACHE_TTL_MS) {
      return { ...cached, fromCache: true };
    }
    const payload = resolveProviderRuntimePayload(definition);
    const probed = await probeCapabilitiesImpl({
      command: config.claudeCli?.command,
      cwd: config.workspace,
      home: config.claudeHome,
      provider: payload,
      environment: process.env,
    });
    const entry = { ...probed, fetchedAt: Date.now() };
    capabilityCache.set(cacheKey, entry);
    if (definition.authMode === 'official') {
      const accRoot = claudeAccountsDir();
      if (accRoot && probed.models?.length) {
        try {
          claudeAccounts.updateAccountCatalog(accRoot, definition.id, {
            models: probed.models,
            modelCapabilities: probed.modelCapabilities,
          });
        } catch {}
      }
    }
    return { ...entry, fromCache: false };
  }

  const commands = createClaudeCommands({ config, settings, botConfiguration, providers, saveSessions,
    activeJobs, getChatState, getSession, queueSummary, refreshModels, sharedSessions, resolveSession, accessContextFor,
    hasWarm, hasBackground, backgroundTaskCount, probeCapabilities, getInteractionFeatures, log,
    onConfigChange: async (chatId, reason) => {
      await retireWarmSession(chatId, reason);
      await retireBackgroundSession(chatId, reason, { interrupt: true, flush: true });
    },
    onProviderSwitched: (session, nextProvider, prevProvider) => prepareClaudeCrossProviderHandoff(session, nextProvider, prevProvider),
    testModel: async (event, session, model) => {
      const selected = settings(session);
      const definition = providers().find((p) => p.id === selected.provider);
      const runtimeProvider = resolveProviderRuntimePayload(definition, model);
      const started = Date.now();
      const client = createClient({ command: config.claudeCli.command, cwd: config.workspace, home: config.claudeHome,
        provider: runtimeProvider, model, effort: selected.reasoning,
        disableMcp: true, tools: '', persistSession: false, permissionMode: selected.permissionMode,
        totalTimeoutMs: 90_000, upstreamTimeoutMs: 60_000, upstreamNoticeMs: 0,
        onStarted: (child) => {
          activeChildren.set(child.pid, { child, label: 'Claude model test' });
          activeJobs.set(event.chat_id, {
            pid: child.pid, mode: 'claude', client, sessionId: session.id, startedAt: started,
            clearGeneration: 0, pendingSteerEntries: [], steerInFlight: null,
          });
        },
        onClosed: (child) => { activeChildren.delete(child.pid); if (activeJobs.get(event.chat_id)?.pid === child.pid) activeJobs.delete(event.chat_id); },
      });
      const result = await client.run([{ type: 'text', text: 'Reply only OK.' }]);
      return { text: String(result.result || '').slice(0, 200), durationMs: Date.now() - started };
    } });

  function botConfiguration() {
    if (!config.claudeBotConfig) return {};
    return JSON.parse(fs.readFileSync(config.claudeBotConfig, 'utf8').replace(/^\uFEFF/, ''));
  }

  function providers() {
    const apiProviders = [];
    if (config.claudeProviderCatalog && fs.existsSync(config.claudeProviderCatalog)) {
      try {
        const catalog = JSON.parse(fs.readFileSync(config.claudeProviderCatalog, 'utf8').replace(/^\uFEFF/, ''));
        if (Array.isArray(catalog.providers)) apiProviders.push(...catalog.providers);
      } catch {}
    }
    const accRoot = claudeAccountsDir();
    const officialAccounts = accRoot ? claudeAccounts.listAccountProviders(accRoot, process.env) : [];
    const seenIds = new Set(officialAccounts.map((item) => item.id));
    return [...officialAccounts, ...apiProviders.filter((item) => item && !seenIds.has(item.id))];
  }

  function settings(session) {
    const bot = botConfiguration();
    const dataRoot = claudeDataRootFromConfig(config);
    const engineDefaults = dataRoot ? readClaudeEngineDefaults(dataRoot) : null;
    const botTs = Date.parse(bot?.configurationChangedAt || '') || 0;
    const defTs = Date.parse(engineDefaults?.updatedAt || '') || 0;
    const botNewer = botTs > 0 && defTs > 0 && botTs > defTs;
    const defaultProviderId = (!botNewer && engineDefaults?.provider)
      ? engineDefaults.provider
      : (bot.provider?.id || config.claudeProviderId);
    const providerId = session?.providerOverride || defaultProviderId;
    const provider = providers().find((item) => item.id === providerId);
    if (!provider) throw new Error(`Claude Provider 未配置：${providerId || '请选择渠道'}`);
    const modelDefaultsApply = !botNewer && Boolean(engineDefaults?.model)
      && (!engineDefaults.modelProvider || engineDefaults.modelProvider === provider.id)
      && (!Array.isArray(provider.models) || !provider.models.length || provider.models.includes(engineDefaults.model));
    const effortDefaultsApply = !botNewer && Boolean(engineDefaults?.reasoning) && EFFORTS.has(engineDefaults.reasoning);
    const model = session?.modelOverride || (modelDefaultsApply ? engineDefaults.model : '') || bot.provider?.model || provider.model;
    const effort = session?.reasoningOverride || (effortDefaultsApply ? engineDefaults.reasoning : '') || bot.provider?.reasoning || provider.effort || 'high';
    if (!EFFORTS.has(effort)) throw new Error('Claude 思考强度无效');
    return { model, provider: provider.id, reasoning: effort, requestedReasoning: effort,
      permissionMode: bot.claude?.permissionMode || config.claudePermissionMode || 'bypassPermissions',
      reasoningMapping: { supported: true, mapped: false }, serviceTier: '', accountAlias: '' };
  }

  async function requestPermission(event, request) {
    const token = crypto.randomBytes(6).toString('hex');
    let resolve;
    const answer = new Promise((done) => { resolve = done; });
    const pending = { ...request, chatId: event.chat_id, senderId: event.sender_id || '', token, resolve };
    permissions.set(token, pending);
    const timer = setTimeout(() => { permissions.delete(token); resolve(false); }, 30 * 60_000);
    timer.unref?.(); permissionTimers.add(timer);
    try {
      await sendMarkdown(event.chat_id, `Claude Code 申请调用 **${request.toolName}**\n\n`
        + `参数：\n${wrapCodeBlock(JSON.stringify(request.input, null, 2).slice(0, 5000), 'json')}\n\n`
        + `允许本次调用：\`/approve ${token}\`\n拒绝：\`/deny ${token}\``, `claude-permission-${token}`, event.message_id);
      return await answer;
    } finally {
      clearTimeout(timer); permissionTimers.delete(timer); permissions.delete(token);
    }
  }

  async function run(event, session, state, onState, contentOverride, options = {}) {
    try {
      return await runInternal(event, session, state, onState, contentOverride, options);
    } catch (error) {
      if (error && typeof error === 'object' && !error.engine) error.engine = 'claude';
      throw error;
    }
  }

  async function askSide(session, { signal, prompt, kind, inheritedPrompt, attachments = [], onFallback, onResult, onProgress, onSearch, onRecap, hasRecentText, onInputStage, notes, onAttachments,
    ownerEvent, continuation, onContinuation, selectedFiles = attachments, previousCount = 0 }) {
    const selected = settings(session);
    const provider = resolveProviderRuntimePayload(providers().find(p => p.id === selected.provider), selected.model);
    const recap = kind === 'recap';
    const native = kind === 'btw' || kind === 'plan' ||
      (recap && (session.claudeSessionId ? session.claudeSessionProvider : session.claudeForkProvider) === selected.provider);
    const source = native && !session.pendingProviderHandoff &&
      (!session.claudeSessionProvider || session.claudeSessionProvider === selected.provider)
      ? session.claudeSessionId || (session.claudeForkProvider === selected.provider && session.claudeForkFrom) || '' : '';
    const nativeRecap = recap && Boolean(source);
    if (recap) {
      if (!source && hasRecentText === false) throw new Error('RECAP_EMPTY');
      onRecap?.(nativeRecap ? 'claude' : 'recent');
    } else if (native && (session.claudeSessionId || session.claudeForkFrom) && !source) onFallback?.();
    // Interactive /btw isn't available in stream-json. Resume a non-persistent
    // fork to include prior tool results without granting the question any tools.
    const workspace = session.claudeWorkspace || config.workspace;
    const home = sharedSessions ? sharedSessions.sessionHome(session) : config.claudeHome;
    const eligible = kind === 'btw' && onContinuation && ownerEvent && isOwnerDmContext(accessContextFor(ownerEvent));
    const binding = eligible && crypto.createHash('sha256').update(JSON.stringify([
      claudeSessionFingerprint(session, selected, home, workspace, []), provider.baseUrl, provider.authHome,
      provider.apiKey, provider.oauthToken, ownerEvent.chat_id, ownerEvent.sender_id,
    ])).digest('hex');
    if (continuation && (!eligible || continuation.closed || continuation.binding !== binding ||
        continuation.client.turnActive || session.pendingProviderHandoff)) throw new Error('expired');
    const report = item => {
      if (['model_progress', 'text_delta', 'tool_start'].includes(item.type)) onInputStage?.('accepted');
      switch (item.type) {
        case 'initialized': onProgress?.('waiting'); break;
        case 'model_progress': onProgress?.('working'); break;
        case 'text_delta': onProgress?.('generating'); break;
        case 'upstream_silent': onProgress?.('silent'); break;
        case 'api_retry': onProgress?.(item.delayMs > 0 ? 'retry' : 'silent'); break;
        case 'compacting_started': onProgress?.('compacting'); break;
        case 'compacted': onProgress?.('waiting'); break;
        case 'tool_start':
          if (item.name === 'WebSearch') {
            onProgress?.('searching');
            onSearch?.();
          } else onProgress?.(['Read', 'Glob', 'Grep'].includes(item.name) ? 'reading' : 'tool');
          break;
        case 'tool_end': onProgress?.(item.error ? 'toolFailed' : 'toolDone'); break;
      }
    };
    const client = continuation?.client || createClient({
      command: config.claudeCli.command, cwd: workspace, home,
      toolHome: config.claudeHome, provider, sessionId: crypto.randomUUID(), resume: false, forkFrom: source,
      model: selected.model, effort: selected.reasoning, permissionMode: 'plan',
      persistSession: false, disableMcp: true, tools: kind === 'plan' ? 'Read,Glob,Grep,WebSearch' : '', keepAlive: false,
      idleTimeoutMs: config.codexIdleTimeoutMs,
      onPermission: async () => false,
      onEvent: report,
      onStarted: child => activeChildren.set(child.pid, { child, label: 'Claude side' }),
      onClosed: child => activeChildren.delete(child.pid),
    });
    let retained = false;
    const stop = () => { client.interrupt?.(); void client.close?.(); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      const content = nativeRecap ? [{ type: 'text', text: '/recap' }]
        : claudeContent((continuation || source) && inheritedPrompt ? inheritedPrompt : prompt, attachments, { notes, onAttachments });
      onProgress?.(continuation || source ? 'restoring' : 'connecting');
      onInputStage?.('sending');
      const response = await (nativeRecap ? client.runTurn(content, { dispatchCommand: true })
        : continuation ? client.runTurn(content, { onEvent: report }) : client.runTurn ? client.runTurn(content) : client.run(content));
      onInputStage?.(response.stop_reason === 'refusal' ? 'refused' : 'accepted');
      const { result } = response;
      if (nativeRecap && /unknown (?:slash )?command|not available in (?:print|non-interactive) mode/i.test(result)) {
        throw new Error('RECAP_UNSUPPORTED');
      }
      // The native stream stays tool-free and non-persistent. For text-only
      // questions the existing overlay history suffices; do not park a process.
      // Retire it before carrying more history than Claude's /btw overlay.
      if (eligible && client.runTurn && selectedFiles.length && previousCount < 20 &&
          !signal.aborted && !client.closed && response.stop_reason !== 'refusal' && result?.trim()) {
        client.onEvent = () => {};
        retained = onContinuation({
          binding, client, get closed() { return client.closed || client.stopped; },
          async close() { await client.close?.(); },
        }) === true;
      }
      onResult?.(result);
      return result;
    } finally {
      signal.removeEventListener('abort', stop);
      if (!retained) await client.close?.();
    }
  }

  async function runInternal(event, session, state, onState, contentOverride, options = {}) {
    if (session.engine && session.engine !== 'claude') throw new Error('该会话属于其他内核，请新建 Claude 会话');
    const selected = settings(session);
    const definition = providers().find((item) => item.id === selected.provider);
    const runtimeProvider = resolveProviderRuntimePayload(definition, selected.model);
    const forkFrom = !session.claudeSessionId && session.claudeForkFrom || '';
    if (forkFrom && session.claudeForkProvider !== selected.provider) throw new Error('请切回建立分支时的渠道，再发送分支的首条消息。');
    const handoffPrepared = prepareClaudeCrossProviderHandoff(session, selected.provider);
    if (handoffPrepared !== 'unchanged') {
      await retireWarmSession(event.chat_id, 'provider-change');
      await retireBackgroundSession(event.chat_id, 'provider-change', { interrupt: true, flush: true });
      saveSessions();
    }
    const startedAt = Date.now();
    let flushTimer;
    let flushPromise = Promise.resolve();
    const flush = () => {
      clearTimeout(flushTimer); flushTimer = null;
      flushPromise = flushPromise.catch(() => {}).then(() => onState?.(state));
      return flushPromise;
    };
    const schedule = () => { if (!flushTimer) flushTimer = setTimeout(() => { void flush().catch(() => {}); }, 100); };
    let contextTokens = null;
    const sessionId = session.claudeSessionId || crypto.randomUUID();
    const text = contentOverride ?? userText(event.content, event.message_type || event.msg_type);
    const nativeHome = sharedSessions ? sharedSessions.sessionHome(session) : config.claudeHome;
    const workspace = sharedSessions ? session.claudeWorkspace || config.workspace : config.workspace;
    const sharedMcpFile = config.claudeToolsRoot ? path.join(config.claudeToolsRoot, '.mcp.json') : '';
    const mcpConfigs = [...new Set([sharedMcpFile, path.join(config.claudeHome, '.mcp.json'), path.join(workspace, '.mcp.json')].filter(Boolean))]
      .map((file) => prepareClaudeMcpConfig(file, config)).filter(Boolean);
    if (config.larkCli && event) {
      updateFeishuToolContext({ ...config, workspace }, event);
    }
    let resolveFinished;
    const finished = new Promise((resolve) => { resolveFinished = resolve; });
    const dispatchCommand = /^\/[\w:-]+(?:\s|$)/u.test(text);
    const isCompactCommand = dispatchCommand && /^\/compact(?:\s|$)/u.test(text);
    const desiredFingerprint = claudeSessionFingerprint(session, selected, nativeHome, workspace, mcpConfigs);
    let client;
    let reusedWarm = false;
    let releaseSession = null;

    const turnOnSession = (id) => {
      if (forkFrom && (!id || id === forkFrom)) throw new Error('Claude 未创建独立分支');
      session.claudeForkFrom = '';
      session.claudeForkProvider = '';
      session.engine = 'claude';
      session.claudeSessionId = id;
      session.claudeSessionProvider = selected.provider;
      saveSessions();
    };
    const turnOnPermission = (request) => (selected.permissionMode === 'bypassPermissions' ? true : requestPermission(event, request));
    const turnOnEvent = (item) => {
      if (state && ['model_progress', 'text_delta', 'tool_start'].includes(item.type)) state.inputStage = 'accepted';
      if (item.type === 'tool_end') state?.captureChange?.(item);
      if (item.type === 'rate_limit') state?.captureLimit?.(item.info);
      if (item.type === 'permission_cancelled') {
        for (const [token, pending] of permissions) if (pending.id === item.id) { pending.resolve(false); permissions.delete(token); }
      }
      if (item.type === 'compacted') {
        session.lastCompactedAt = item.at;
        session.lastContextUsage = null;
        session.lastContextPeakUsage = null;
        if (state) {
          state.meta.contextUsage = null;
          state.meta.contextPeakUsage = null;
        }
        saveSessions();
      }
      if (!state) return;
      if (item.type === 'api_retry') {
        delete state.meta.upstreamSilent;
        state.meta.upstreamRetry = { statusCode: item.statusCode, attempt: item.attempt,
          maxRetries: item.maxRetries, delayMs: item.delayMs, at: Date.now(), provider: definition.name || selected.provider };
        markPhase(state, 'reconnecting', { connection: 'connected', retryAttempt: item.attempt, progress: false });
        log?.('WARN', 'Claude upstream request retry', { provider: selected.provider,
          statusCode: item.statusCode, attempt: item.attempt, maxRetries: item.maxRetries, delayMs: item.delayMs });
      } else if (item.type === 'upstream_silent') {
        state.meta.upstreamSilent = {
          at: Date.now(),
          silentMs: Math.max(0, Number(item.silentMs) || 0),
          waitingSince: Number(item.waitingSince) || (Date.now() - Math.max(0, Number(item.silentMs) || 0)),
        };
      } else if (item.type === 'model_progress') {
        delete state.meta.upstreamRetry;
        delete state.meta.upstreamSilent;
        markPhase(state, 'model_thinking', { connection: 'connected' });
        if (state.activity) state.activity.lastModelEventAt = Date.now();
      } else if (item.type === 'initialized') {
        state.threadId = item.sessionId;
        state.meta.engine = 'claude'; state.meta.model = item.model || selected.model;
        writeJsonFileAtomicSync(path.join(config.stateDir, 'claude-runtime.json'), {
          engine: 'claude', pid: client.child?.pid, sessionId: item.sessionId,
          version: item.version, model: item.model, permissionMode: item.permissionMode,
          tools: item.tools, mcpServers: item.mcpServers, skills: item.skills,
          configHome: nativeHome, botConfigHome: config.claudeHome, workspace, observedAt: new Date().toISOString(),
        });
        markPhase(state, 'model_thinking', { connection: 'connected' });
      } else if (item.type === 'text_delta') {
        delete state.meta.upstreamRetry;
        delete state.meta.upstreamSilent;
        appendText(state, item.text);
        markPhase(state, 'model_streaming', { connection: 'connected' });
      } else if (item.type === 'tool_start') {
        delete state.meta.upstreamSilent;
        reduceEvent(state, { type: 'item.started', item: { type: 'tool', id: item.id, name: item.name, input: item.input } });
      } else if (item.type === 'tool_update') {
        const tool = state.blocks.find((block) => block.tool?.id === item.id)?.tool;
        if (tool) tool.input = item.input;
      } else if (item.type === 'tool_end') {
        delete state.meta.upstreamSilent;
        reduceEvent(state, { type: 'item.completed', item: { type: 'tool', id: item.id, name: item.name,
          output: item.output, status: item.error ? 'error' : 'completed' } });
      } else if (item.type === 'context') {
        const used = Number(item.usedTokens);
        if (Number.isFinite(used) && used > 0) {
          contextTokens = used;
          const existingWindow = Number(session.lastContextUsage?.contextWindow || 0) || null;
          const percent = existingWindow
            ? Math.min(100, Math.round((contextTokens / existingWindow) * 1000) / 10)
            : null;
          session.lastContextUsage = { usedTokens: contextTokens, contextWindow: existingWindow, percent, updatedAt: Date.now() };
          session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
          state.meta.contextUsage = session.lastContextUsage;
          state.meta.contextPeakUsage = session.lastContextPeakUsage;
        }
      } else if (item.type === 'compacting_started') {
        delete state.meta.upstreamSilent;
        markPhase(state, 'compacting', { connection: 'connected' });
      } else if (item.type === 'compacted') {
        delete state.meta.upstreamSilent;
        session.lastCompactedAt = item.at; state.meta.compactedAt = item.at;
        markPhase(state, 'model_thinking', { connection: 'connected' });
      } else if (item.type === 'result') {
        delete state.meta.upstreamSilent;
        const usage = item.result.usage || {};
        state.meta.inputTokens = Number(usage.input_tokens || 0) + Number(usage.cache_read_input_tokens || 0)
          + Number(usage.cache_creation_input_tokens || 0);
        state.meta.outputTokens = Number(usage.output_tokens || 0);
        const activeModel = state.meta.model || selected.model;
        const contextWindow = extractClaudeContextWindow(item.result, activeModel);
        const usedTokens = Number.isFinite(Number(contextTokens)) && Number(contextTokens) > 0
          ? Number(contextTokens)
          : (state.meta.inputTokens > 0 ? state.meta.inputTokens : null);
        if (usedTokens !== null || contextWindow !== null) {
          const percent = contextWindow && usedTokens !== null
            ? Math.min(100, Math.round((usedTokens / contextWindow) * 1000) / 10)
            : null;
          session.lastContextUsage = { usedTokens, contextWindow, percent, updatedAt: Date.now() };
          session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
          state.meta.contextUsage = session.lastContextUsage;
          state.meta.contextPeakUsage = session.lastContextPeakUsage;
        }
        session.lastTokenUsage = {
          total: {
            inputTokens: state.meta.inputTokens,
            outputTokens: state.meta.outputTokens,
            totalTokens: state.meta.inputTokens + state.meta.outputTokens,
          },
          last: { inputTokens: usedTokens || 0 },
          modelContextWindow: contextWindow,
        };
        saveSessions();
      }
      schedule();
    };

    try {
      const parkedBg = backgroundSessions.get(event.chat_id);
      if (parkedBg) {
        const bgValid = !isCompactCommand
          && parkedBg.fingerprint === desiredFingerprint
          && parkedBg.sessionId === session.id
          && parkedBg.nativeSessionId === session.claudeSessionId
          && !parkedBg.client.closed
          && !parkedBg.client.stopped;
        if (bgValid) {
          backgroundSessions.delete(event.chat_id);
          parkedBg.retired = true;
          clearBackgroundTimers(parkedBg);
          await flushBackgroundBuffer(parkedBg);
          client = parkedBg.client;
          releaseSession = parkedBg.releaseSession;
          parkedBg.leaseReleased = true;
          reusedWarm = true;
          activeJobs.set(event.chat_id, {
            pid: client.child?.pid, mode: 'claude', client, startedAt, finished,
            messageId: event.message_id || event.id, sessionId: session.id,
            clearGeneration: 0, pendingSteerEntries: [], steerInFlight: null,
          });
        } else {
          await retireBackgroundSession(event.chat_id, 'session-replaced', { interrupt: true, flush: true });
        }
      }

      if (!reusedWarm) {
        releaseSession = sharedSessions
          ? (sharedSessions.acquireAsync ? await sharedSessions.acquireAsync(session) : sharedSessions.acquire(session))
          : null;
        const warm = warmSessions.get(event.chat_id);
        if (warm) {
          const currentStamp = nativeClaudeTranscriptStamp(nativeHome, session.claudeSessionId);
          const expectedUpdatedAt = options.sessionUpdatedAtBeforeTurn !== undefined
            ? options.sessionUpdatedAtBeforeTurn
            : (session.updatedAt ?? null);
          const mismatches = [];
          if (isCompactCommand) mismatches.push('compact');
          if (warm.fingerprint !== desiredFingerprint) mismatches.push('fingerprint');
          if (warm.sessionId !== session.id) mismatches.push('sessionId');
          if (warm.nativeSessionId !== session.claudeSessionId) mismatches.push('nativeSessionId');
          if (warm.sessionUpdatedAt !== expectedUpdatedAt) mismatches.push('sessionUpdatedAt');
          if (warm.nativeStamp !== currentStamp) mismatches.push('nativeStamp');
          if (warm.client.closed) mismatches.push('closed');
          if (warm.client.stopped) mismatches.push('stopped');
          const warmValid = mismatches.length === 0;
          if (warmValid) {
            warmSessions.delete(event.chat_id);
            warm.retired = true;
            clearTimeout(warm.timer);
            warm.timer = null;
            client = warm.client;
            reusedWarm = true;
            activeJobs.set(event.chat_id, {
              pid: client.child?.pid, mode: 'claude', client, startedAt, finished,
              messageId: event.message_id || event.id, sessionId: session.id,
              clearGeneration: 0, pendingSteerEntries: [], steerInFlight: null,
            });
          } else {
            log?.('INFO', 'retiring stale Claude warm session', {
              chatId: event.chat_id,
              sessionId: session.id,
              mismatches,
            });
            const sameNative = warm.sessionId === session.id
              || Boolean(warm.nativeSessionId && warm.nativeSessionId === session.claudeSessionId);
            if (sameNative) {
              await retireWarmSession(event.chat_id, 'stale-or-replaced');
            } else {
              void retireWarmSession(event.chat_id, 'stale-or-replaced');
            }
          }
        }
      }

      if (!reusedWarm) {
        client = createClient({ command: config.claudeCli.command, cwd: workspace,
          home: nativeHome, toolHome: config.claudeHome, provider: runtimeProvider,
          sessionId, resume: Boolean(session.claudeSessionId), forkFrom, model: selected.model, effort: selected.reasoning,
          permissionMode: selected.permissionMode, disableMcp: config.disableMcp, keepAlive: IDLE_TTL_MS > 0,
          allowedTools: ['Read', 'Glob', 'Grep', 'LS', 'Skill', 'mcp__feishu_bridge__current_conversation'],
          additionalDirectories: [config.claudeToolsRoot, workspace !== config.workspace ? config.workspace : ''].filter((dir) => dir && fs.existsSync(dir)),
          mcpConfigs: mcpConfigs.concat(config.larkCli ? [feishuMcpConfiguration({ ...config, workspace }, event)] : []),
          totalTimeoutMs: config.codexTimeoutMs, idleTimeoutMs: config.codexIdleTimeoutMs,
          upstreamTimeoutMs: config.claudeUpstreamTimeoutMs ?? 0,
          upstreamNoticeMs: config.claudeUpstreamNoticeMs ?? (3 * 60_000),
          apiTimeoutMs: config.claudeApiTimeoutMs ?? (20 * 60_000),
          dispatchCommand,
          onSession: turnOnSession,
          onPermission: turnOnPermission,
          onStarted: (child) => {
            if (child?.pid !== undefined) activeChildren.set(child.pid, { child, label: 'Claude Code CLI' });
            activeJobs.set(event.chat_id, {
              pid: child?.pid, mode: 'claude', client, startedAt, finished,
              messageId: event.message_id || event.id, sessionId: session.id,
              clearGeneration: 0, pendingSteerEntries: [], steerInFlight: null,
            });
          },
          onClosed: (child) => {
            if (child?.pid !== undefined) activeChildren.delete(child.pid);
            if (activeJobs.get(event.chat_id)?.client === client) activeJobs.delete(event.chat_id);
          },
          onEvent: turnOnEvent,
        });
      }
    } catch (error) { releaseSession?.(); throw error; }

    const supportsWarm = IDLE_TTL_MS > 0 && typeof client.runTurn === 'function' && typeof client.close === 'function';
    const pendingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);
    let runSucceeded = false;
    let shouldRetryCrossProvider = false;
    try {
      if (state) {
        state.meta.engine = 'claude';
        if (reusedWarm && session.claudeSessionId) state.threadId = session.claudeSessionId;
        markPhase(state, 'model_thinking', { connection: reusedWarm ? 'connected' : 'starting' });
        schedule();
      }
      const failurePromptNote = formatAttachmentFailurePromptNote(event.attachmentFailures, config.maxFileAttachmentBytes);
      const baseText = [text, failurePromptNote].filter(Boolean).join('\n\n');
      const fullText = prependProviderHandoff(baseText, pendingHandoff);
      const onAttachments = label => { if (state) state.attachmentDelivery = label; };
      const payload = dispatchCommand
        ? claudeContent(text, event.attachments, { nativeCommand: true, context: prependProviderHandoff(failurePromptNote, pendingHandoff), onAttachments })
        : claudeContent(fullText, event.attachments, { onAttachments });
      if (state) state.inputStage = 'sending';
      const result = supportsWarm
        ? await client.runTurn(payload, { dispatchCommand, onEvent: turnOnEvent, onPermission: turnOnPermission, onSession: turnOnSession })
        : await client.run(payload);
      if (state) state.inputStage = result.stop_reason === 'refusal' ? 'refused' : 'accepted';
      if (result.stop_reason === 'refusal' && !result.result) throw Object.assign(new Error('模型拒绝回答'), { code: 'MODEL_REFUSAL' });
      if (pendingHandoff) session.pendingProviderHandoff = null;
      session.claudeSessionProvider = selected.provider;
      session.updatedAt = Date.now();
      saveSessions();
      runSucceeded = true;
      if (state) { ensureDone(state, result.result || ''); state.meta.durationMs = Date.now() - startedAt; await flush(); }
      return { text: result.result || '(Claude 没有返回文字)', durationMs: Date.now() - startedAt,
        tokens: `${state?.meta?.inputTokens || 0}↑ ${state?.meta?.outputTokens || 0}↓` };
    } catch (error) {
      const canFallback = !options.crossProviderHistoryFallbackAttempt
        && error?.code !== 'USER_STOP'
        && Boolean(session.claudeSessionId)
        && (isCrossProviderHistoryIncompatibleError(error) || isMissingResumeSessionError(error));
      if (canFallback) {
        shouldRetryCrossProvider = true;
        const oldSessionId = session.claudeSessionId;
        session.claudeSessionLineage = appendNativeLineage(session.claudeSessionLineage, {
          sessionId: oldSessionId,
          provider: session.claudeSessionProvider || 'previous',
          home: nativeHome,
          at: Date.now(),
        });
        let fallbackTurns = [];
        if ((Array.isArray(session.messages) ? session.messages.length : 0) < 2) {
          const transcriptFile = findClaudeTranscriptFile(nativeHome, oldSessionId);
          if (transcriptFile) fallbackTurns = extractPlainTurnsFromClaudeTranscript(transcriptFile);
        }
        session.pendingProviderHandoff = pendingHandoff || buildCrossProviderHandoff({
          messages: session.messages,
          initialGoal: session.initialGoal,
          fallbackTurns,
          fromProvider: session.claudeSessionProvider || 'previous',
          toProvider: selected.provider,
          sourceNativeId: '',
          sourceHome: nativeHome,
        });
        resetThreadUsage(session);
        session.claudeSessionId = '';
        session.claudeSessionProvider = '';
        saveSessions();
        log?.('WARN', 'retrying Claude turn on clean session after cross-provider history incompatibility', {
          sessionId: session.id,
          oldSessionId,
          provider: selected.provider,
          error: String(error?.message || error).slice(0, 400),
        });
      } else {
        if (error && typeof error === 'object') error.engine = 'claude';
        if (state) { if (error.code === 'USER_STOP') markInterrupted(state); else markError(state, error); await flush(); }
        throw error;
      }
    } finally {
      clearTimeout(flushTimer);
      if (activeJobs.get(event.chat_id)?.client === client) activeJobs.delete(event.chat_id);
      resolveFinished?.();
      for (const [token, pending] of permissions) if (pending.sessionId === sessionId) {
        permissions.delete(token); pending.resolve(false);
      }
      const hasBgTasks = Boolean(client?.hasBackgroundTasks?.());
      if (runSucceeded && supportsWarm && !isCompactCommand && !client.closed && !client.stopped && session.claudeSessionId && hasBgTasks) {
        parkBackgroundSession({
          chatId: event.chat_id,
          session,
          client,
          selected,
          nativeHome,
          fingerprint: claudeSessionFingerprint(session, selected, nativeHome, workspace, mcpConfigs),
          releaseSession,
          replyMessageId: event.message_id || event.id,
          event,
        });
      } else if (runSucceeded && supportsWarm && !isCompactCommand && !client.closed && !client.stopped && session.claudeSessionId) {
        // Release cross-Bot session lease immediately before parking warm!
        releaseSession?.();
        parkWarmSession({
          chatId: event.chat_id,
          session,
          client,
          fingerprint: claudeSessionFingerprint(session, selected, nativeHome, workspace, mcpConfigs),
          nativeHome,
          nativeStamp: nativeClaudeTranscriptStamp(nativeHome, session.claudeSessionId),
        });
      } else {
        releaseSession?.();
        if (supportsWarm && !client.closed) {
          await client.close();
        }
      }
    }
    if (shouldRetryCrossProvider) {
      return await runInternal(event, session, state, onState, contentOverride, {
        ...options,
        crossProviderHistoryFallbackAttempt: true,
      });
    }
  }

  async function handleCommand(event, command) {
    const chatId = event.chat_id;
    const messageId = event.message_id || event.id || chatId;
    const accessCtx = accessContextFor(event);
    const reply = (text) => sendMarkdown(chatId, text, `claude-${command.name.slice(1)}`, messageId);
    const chat = getChatState(chatId, accessCtx);
    if (command.name === '/confirm') await stopBackground(chatId, { all: true });
    if (await sessionDeletion.handle(event, command, reply)) return true;
    if (await commands.handle(event, command, reply)) return true;
    if (['/approve', '/deny'].includes(command.name)) {
      const pending = permissions.get(command.rest.trim());
      if (!pending || pending.chatId !== chatId || (pending.senderId && pending.senderId !== event.sender_id)) {
        await reply('该工具请求不存在、已过期，或不属于当前用户。');
      } else { pending.resolve(command.name === '/approve'); permissions.delete(pending.token); await reply(command.name === '/approve' ? '已允许本次工具调用。' : '已拒绝本次工具调用。'); }
      return true;
    }
    if (command.name === '/new') {
      if (activeJobs.has(chatId)) { await reply('当前会话正在执行任务，请等待完成或先发送 /stop 后再执行 /new。'); return true; }
      await stopBackground(chatId);
      const next = resetSession(chatId, command.rest || '新会话', accessCtx);
      if (command.rest) { next.userRenamed = true; saveSessions(); }
      await reply(`已创建 Claude 会话：${next.title} (${next.id})${command.rest ? '' : '，发出需求后自动命名。'}`);
      return true;
    }
    if (['/sessions', '/list'].includes(command.name)) {
      const showAll = /\ball\b/i.test(command.rest || '');
      const visibleNative = showAll ? collectNativeClaudeSessions(chat, accessCtx) : [];
      const hiddenNativeCount = showAll ? 0 : countHiddenNativeClaudeSessions(chat, accessCtx);
      const merged = [
        ...chat.sessions.map((item) => ({
          kind: 'bridge',
          id: item.id,
          session: item,
          updatedAt: Number(item.updatedAt || item.createdAt || 0),
          current: item.id === chat.currentSessionId,
          label: `${item.id === chat.currentSessionId ? '当前 · ' : ''}${item.title} (${item.id})${sharedSessions ? ` · 来自 ${item.claudeOriginBot || 'Claude'}` : ''}${historyCount(item, 'claude') ? ` · 历史 ${historyCount(item, 'claude')} 条` : ''}${sessionListDate(item)}`,
        })),
        ...visibleNative.map((item) => {
          const dirTag = item.cwd ? ` · ${path.basename(item.cwd)}` : '';
          return {
            kind: 'native',
            native: item,
            updatedAt: Number(item.updatedAt || 0),
            current: false,
            label: `${item.title} (${item.sessionId.slice(0, 8)}) · 原生 CLI${dirTag}`,
          };
        }),
      ];
      listViews.set(viewKey(event), { ids: chat.sessions.map((s) => s.id), items: merged, at: Date.now() });
      sessionDeletion.rememberList(event, merged);
      const heading = showAll
        ? '**Claude 全部会话（共享库 + 本机原生 CLI）**\n\n'
        : (sharedSessions ? '**Claude 共享会话库 · 所有 Claude Bot 可切换续接**\n\n' : '');
      const nativeHint = hiddenNativeCount > 0
        ? `\n\n本机原生 Claude CLI 另有 ${hiddenNativeCount} 条会话，发送 \`/list all\` 查看全部并支持 \`/switch <序号>\` 续接。`
        : '';
      const listText = heading
        + (merged.length
          ? merged.map((entry, i) => `${i + 1}. ${entry.label}`).join('\n')
          : '当前作用域下暂无会话，可直接发送消息或使用 `/new` 创建。')
        + nativeHint
        + '\n\n使用 `/switch 序号或ID` 切换；`/rename 新标题` 或 `/rename 序号 新标题` 改名；`/new [标题]` 创建会话；`/delete 序号或ID` 预览删除，支持 `1 2`、`1-3`；按预览中的 `/confirm delete 序号或区间` 确认。';
      const sentAsCard = merged.length > 0 && await getInteractionFeatures()?.sendSessionListCard?.({
        chatId,
        chatType: event.chat_type || '',
        sourceMessageId: messageId,
        markdownText: listText,
        switchOptions: merged.map((entry, idx) => ({
          index: idx + 1,
          title: String(entry.label || '').replace(/^当前\s*·\s*/, ''),
          current: Boolean(entry.current),
        })),
      });
      if (!sentAsCard) await reply(listText);
      return true;
    }
    if (command.name === '/switch') {
      if (activeJobs.has(chatId)) throw new Error('请在当前任务结束后切换会话');
      const resolved = resolveBridgeOrNativeTarget(event, command.rest.trim());
      if (!resolved) throw new Error(`未找到可访问的会话：${command.rest.trim()}，请先发送 /list 或 /list all 查看可用序号。`);
      await stopBackground(chatId);
      if (resolved.kind === 'native') {
        const native = resolved.native;
        const seed = {
          title: native.title,
          engine: 'claude',
          claudeSessionId: native.sessionId,
          claudeSessionHome: native.claudeHome,
          claudeWorkspace: native.cwd || config.workspace,
          claudeOriginBot: '原生 CLI',
        };
        let bound;
        if (sharedSessions?.bindNativeSession) {
          bound = sharedSessions.bindNativeSession(chatId, seed, accessCtx);
        } else {
          bound = resetSession(chatId, native.title, accessCtx);
          Object.assign(bound, seed);
          saveSessions();
        }
        await reply(`已切换到原生 Claude 会话：${bound.title} (${bound.id})\n${selectionNote(settings, bound)}\n工作区：${bound.claudeWorkspace || config.workspace}`);
        return true;
      }
      const target = resolved.session;
      sharedSessions?.assertIdle(target);
      chat.currentSessionId = target.id; saveSessions(); await reply(`当前 Claude 会话：${target.title} (${target.id})\n${selectionNote(settings, target)}`); return true;
    }
    if (command.name === '/reset') {
      if (activeJobs.has(chatId)) throw new Error('请先停止当前任务');
      await stopBackground(chatId);
      const session = getSession(chatId, accessCtx);
      const release = sharedSessions
        ? (sharedSessions.acquireAsync ? await sharedSessions.acquireAsync(session, 'reset') : sharedSessions.acquire(session, 'reset'))
        : null;
      try {
        session.claudeForkFrom = ''; session.claudeForkProvider = '';
        session.claudeSessionId = ''; session.claudeSessionProvider = ''; session.pendingProviderHandoff = null; session.initialGoal = ''; session.messages = []; session.lastContextUsage = null; session.lastContextPeakUsage = null; session.lastTokenUsage = null;
        session.lastCompactedAt = null;
        if (sharedSessions?.saveSessionsAsync) await sharedSessions.saveSessionsAsync();
        else saveSessions();
      } finally { release?.(); }
      await reply(`已清空当前 Claude ${sharedSessions ? '共享' : ''}会话上下文。下一条普通消息从空白上下文开始。`); return true;
    }
    if (command.name === '/compact') {
      if (activeJobs.has(chatId) || commandJobs.has(chatId) || backgroundSessions.has(chatId)) {
        throw new Error('当前 Claude 任务或后台保活还在运行，请等这一轮结束或先 /stop，再 /compact');
      }
      const session = getSession(chatId, accessCtx);
      if (!session.claudeSessionId) { await reply('当前会话尚无 Claude 原生聊天记录，先发送一条普通消息再 /compact。'); return true; }
      sharedSessions?.assertIdle(session);
      commandJobs.add(chatId);
      const previous = session.lastCompactedAt;
      try {
        await reply('开始压缩当前 Claude 原生会话。');
        const result = await run(event, session, null, null, `/compact${command.rest ? ` ${command.rest}` : ''}`);
        await reply(session.lastCompactedAt !== previous
          ? `Claude 上下文已压缩。\n时间：${new Date(session.lastCompactedAt).toLocaleString('zh-CN')}\n耗时：${Math.round(result.durationMs / 1000)} 秒`
          : `本次未发生压缩：${result.text}`);
      } finally { commandJobs.delete(chatId); }
      return true;
    }
    if (command.name === '/steer') {
      const selected = hasSteerSelection(event);
      const directAttachments = Array.isArray(event.attachments) ? event.attachments : [];
      const userContent = command.rest;
      const job = event._steerJob || activeJobs.get(chatId);
      const entry = job ? ensureSteerEntry({ event, job, chatId, messageId }) : null;
      const cleanupDirect = () => {
        if (!selected && directAttachments.length && typeof cleanupClearedDownloads === 'function') {
          cleanupClearedDownloads(directAttachments);
        }
      };
      // Checkpoint 1: cancelled before reaching steerInFlight (e.g. during attachment download preflight)
      if (entry && isSteerEntryCancelled(job, entry)) {
        removeSteerEntry(job, entry);
        cleanupDirect();
        await reply(STEER_CANCELLED_BY_CLEARQUEUE_REPLY);
        return true;
      }
      const failed = event.attachmentDownload?.failed;
      if (failed?.image || failed?.file) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        if (!selected && directAttachments.length) {
          await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
        }
        throw new Error('附件下载不完整，本次补充指令未发送，请重试');
      }
      const pendingPreview = selected ? [] : cleanupPendingForChat(chatId);
      if (!userContent && !directAttachments.length && !pendingPreview.length) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        await reply('用法：/steer <要追加到当前任务的补充指令>');
        return true;
      }
      const liveJob = activeJobs.get(chatId);
      if (!liveJob || liveJob.mode !== 'claude' || !liveJob.client?.steer || (job && liveJob !== job)) {
        if (entry) { entry.state = 'failed'; removeSteerEntry(job, entry); }
        delete event._steerEntry;
        delete event._steerJob;
        if (!selected && directAttachments.length) {
          await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
        }
        await reply((job && liveJob !== job ? '当前任务已结束，未追加任何内容。' : '当前没有可追加指令的 Claude 任务。') + steerFileHint(event));
        return true;
      }
      const previous = liveJob.steerInFlight || Promise.resolve();
      let outcome = 'sent';
      let accepted = false;
      let delivery = "";
      let takenAttachments = [];
      const current = previous.catch(() => {}).then(async () => {
        // Checkpoint 2: inside serial steerInFlight slot, before touching pending attachments or stdin
        if (entry && isSteerEntryCancelled(liveJob, entry)) {
          outcome = 'cancelled';
          cleanupDirect();
          return;
        }
        if (activeJobs.get(chatId) !== liveJob || !liveJob.client?.steer) {
          outcome = 'ended';
          if (!selected && directAttachments.length) {
            await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
          }
          return;
        }
        if (!selected) await waitForDownloadsForChat(chatId, { maxSeq: event?.enqueueSeq });
        takenAttachments = selected ? directAttachments : await withAttachmentLock(chatId, () => [
          ...takePendingForChat(chatId, { maxSeq: event?.enqueueSeq }),
          ...directAttachments,
        ]);
        await getInteractionFeatures()?.tasks?.beforeSteer?.(event, takenAttachments);
        const payload = claudeContent(command.rest, takenAttachments, { onAttachments: label => { delivery = label; } });
        // Re-check right before point of no return
        if (entry && isSteerEntryCancelled(liveJob, entry)) {
          outcome = 'cancelled';
          const pendingOnly = takenAttachments.filter((item) => !directAttachments.includes(item));
          if (pendingOnly.length) {
            await withAttachmentLock(chatId, () => restorePendingForChat(chatId, pendingOnly));
          }
          cleanupDirect();
          return;
        }
        if (activeJobs.get(chatId) !== liveJob || !liveJob.client?.steer) {
          outcome = 'ended';
          if (!selected && takenAttachments.length) await withAttachmentLock(chatId, () => restorePendingForChat(chatId, takenAttachments));
          return;
        }
        // Point of no return: mark dispatched synchronously before writing to native Claude stdin
        markSteerEntryDispatched(liveJob, entry);
        liveJob.client.steer(payload);
        accepted = true;
        const running = chat.sessions.find((s) => s.id === liveJob.sessionId);
        if (running) {
          running.messages ||= [];
          running.messages.push({ role: 'user', content: command.rest, at: Date.now() });
          saveSessions();
        }
      });
      liveJob.steerInFlight = current;
      try {
        await current;
        if (outcome === 'cancelled') {
          await reply(STEER_CANCELLED_BY_CLEARQUEUE_REPLY);
        } else if (outcome === 'ended') {
          await reply('当前任务已结束，未追加任何内容。' + steerFileHint(event));
        } else {
          await reply('已将补充指令发往当前 Claude 任务，尚未确认引擎处理。不会另开会话。' + (delivery ? '\n' + delivery : ''));
        }
      } catch (error) {
        if (accepted) {
          log?.('WARN', 'steer sent but confirmation failed', { chatId, messageId });
          await reply('补充要求已发送，记录或回执异常，请勿重复提交。').catch(() => {});
          return true;
        }
        if (entry && entry.state === 'pending') entry.state = 'failed';
        if (!selected && takenAttachments.length) {
          await withAttachmentLock(chatId, () => restorePendingForChat(chatId, takenAttachments));
        } else if (!selected && directAttachments.length) {
          await withAttachmentLock(chatId, () => restorePendingForChat(chatId, directAttachments));
        }
        throw error;
      } finally {
        if (entry) removeSteerEntry(liveJob, entry);
        delete event._steerEntry;
        delete event._steerJob;
        if (liveJob.steerInFlight === current) liveJob.steerInFlight = null;
      }
      return true;
    }
    if (['/goal', '/fast'].includes(command.name)) {
      await reply(command.name === '/goal'
        ? '请通过普通消息发送 /goal 完成条件，由 Claude Code 原生处理。'
        : '请在主人私聊中把 /fast 交给 Claude Code 处理。此处未切换模型或服务档位。'); return true;
    }
    return false;
  }

  function close() {
    for (const entry of backgroundSessions.values()) {
      entry.retired = true;
      clearBackgroundTimers(entry);
      try { entry.client.close?.(); } catch {}
      releaseBackgroundLease(entry);
    }
    backgroundSessions.clear();
    for (const entry of warmSessions.values()) {
      entry.retired = true;
      clearTimeout(entry.timer);
      entry.timer = null;
      try { entry.client.close?.(); } catch {}
    }
    warmSessions.clear();
    listViews.clear();
    sessionDeletion.close();
    for (const pending of permissions.values()) pending.resolve(false);
    permissions.clear();
    for (const timer of permissionTimers) clearTimeout(timer);
  }
  return { run, settings, askSide, handleCommand, stopBackground, hasBackground, backgroundTaskCount, retireWarm, hasWarm, syncWarmSessionStamp, close };
}
