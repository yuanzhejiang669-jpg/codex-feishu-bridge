import { recordNativeProgress, flushBackgroundResult } from '../runtime/native-progress.mjs';
import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
import { checkPlan, planError, rejectSidePlan, watchPlanAbort } from "../runtime/native-plan.mjs";
import { sideForkAction } from "../runtime/side-question.mjs";
import { claudeSelection } from "../runtime/native-selection.mjs";
import { sessionListDate, resetThreadUsage } from '../sessions/session-status.mjs';
import { selectionNote } from "../sessions/local-title.mjs";
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ClaudeCliClient, probeClaudeCapabilities } from './cli-client.mjs';
import claudeAccounts from './accounts.cjs';
import { claudeStopNotice, claudeRerouteNotice } from '../runtime/native-outcome.mjs';
import { sessionPage } from '../sessions/list-page.mjs';
import { processBinding } from '../runtime/native-identity.mjs';
import { createNativePrompts, withPendingPrompt } from '../runtime/native-prompts.mjs';
import { binaryEncoder, cardReferenceTexts, isOwnerUpload, uniqueUploads } from '../attachments/native-upload.mjs';
import { appendFileMentions } from './file-mentions.mjs';
import { attachmentSummary, observeFileReads } from '../attachments/delivery.mjs';
import {
  VISION_IMAGE_MIME_TYPES,
  formatAttachmentFailurePromptNote,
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
  handoffMessages,
  extractPlainTurnsFromClaudeTranscript,
  findClaudeTranscriptFile,
  lineageSessionIds,
  normalizePendingProviderHandoff,
  prependProviderHandoff,
} from '../providers/context-handoff.mjs';
import claudeDefaults from './defaults.cjs';
import defaults from '../config/engine-defaults.cjs';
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

// Claude Code discovers the working directory's .mcp.json itself. Do not
// promote project commands to an explicitly trusted host configuration.
// Only override the isolated browser profile when its template needs it.
export function claudeMcpConfigs(config, workspace, env = process.env) {
  if (config.disableMcp) return [];
  const project = path.join(workspace, '.mcp.json');
  const host = [config.claudeToolsRoot, config.claudeHome].filter(Boolean).map(dir => path.join(dir, '.mcp.json'));
  const configs = [];
  for (const file of new Set([...host, project])) {
    const local = file === project;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      if (error.code === 'ENOENT' || local) continue;
      throw Object.assign(new Error('无法读取受管 Claude MCP 配置，未提交。'), { code: 'NATIVE_CONFIG_INVALID' });
    }
    const entries = parsed?.mcpServers;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      if (!local) configs.push(file);
      continue;
    }
    // Managed disable switches are Bridge settings. Passing a disabled
    // entry verbatim to 2.1.355 still starts its process.
    let filtered = false;
    if (!local) {
      const active = Object.entries(entries).filter(([, server]) => server?.disabled !== true && server?.enabled !== false);
      filtered = active.length !== Object.keys(entries).length;
      if (filtered) parsed = { ...parsed, mcpServers: Object.fromEntries(active) };
      if (!active.length) continue;
    }
    const { mcp, changed } = applyCloakBrowserIsolationToMcpConfig(parsed, resolveCloakBrowserDirs(config, env));
    if (local) {
      if (changed) configs.push(JSON.stringify({ mcpServers: { cloakbrowser: mcp.mcpServers.cloakbrowser } }));
    } else configs.push(changed || filtered ? JSON.stringify(mcp) : file);
  }
  return configs;
}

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

export function claudeContent(text, attachments = [], options = {}) {
  attachments = uniqueUploads(attachments);
  const { inlineImages, demotedImages } = partitionVisionAttachments(attachments, { ...options, engine: "claude" });
  const inlineByFile = new Map(inlineImages.map(x => [x.attachment, x.mimeType]));
  const demotedByPath = new Map(demotedImages.map((entry) => [entry.attachment?.path, entry.reason]));
  const content = [];
  if (options.nativeCommand && options.context) content.push({ type: 'text', text: options.context });
  if (text && !options.nativeCommand) content.push({ type: 'text', text });
  for (const body of cardReferenceTexts(options.cardReferences, attachments)) content.push({ type: 'text', text: body });
  const metadataIndex = content.length;
  const encode = binaryEncoder();
  const modes = new Map();
  const references = [];
  for (const file of attachments) {
    const mime = inlineByFile.get(file);
    if (mime) {
      modes.set(file, Object.values(VISION_IMAGE_MIME_TYPES).includes(mime) ? "原生图片" : "原生图片，可能转码");
      content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: encode(file) } });
    } else if (verifiedBinaryFormat(file)?.mimeType === 'application/pdf') {
      modes.set(file, "原生文档");
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: encode(file) } });
    } else if (!demotedByPath.has(file.path)) references.push(file);
  }
  // In stream-json a trailing image can prevent the CLI from expanding
  // file mentions. Keep references last, except for a native slash command.
  appendFileMentions(content, references, modes);
  // The quoted native mention already contains the local path. Keep a
  // companion path for editable originals, never duplicate that mention.
  const paths = attachments.filter(file => file?.path && modes.get(file) !== '原生引用');
  if (paths.length) {
    const info = paths.map(item => {
      const reason = demotedByPath.get(item.path);
      const name = item.fileName || item.name || item.file_name || path.basename(item.path);
      // Native base64 blocks carry no path. Keep the editable original
      // address once. Preserve a different user-supplied display name.
      if (isOwnerUpload(item) && modes.has(item)) {
        const base = path.basename(item.path);
        return { path: item.path, ...(base !== name && base.replace(/^\d+-/, '') !== name && { name }) };
      }
      return {
        name,
        type: reason ? 'file' : item.type, path: item.path,
        ...(item.duration && { duration: item.duration }),
        ...(item.mimeType && { mimeType: item.mimeType }),
        ...(reason && { inlineVision: false, demotedReason: reason }),
      };
    });
    content.splice(metadataIndex, 0, { type: 'text', text: '[附件信息]\n' + JSON.stringify(info, null, paths.every(isOwnerUpload) ? 0 : 2) });
  }
  options.onAttachments?.(attachmentSummary(attachments, modes, { ...options, demotedImages }));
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
  const permissions = createNativePrompts({ sendMarkdown,
    owner: e => isOwnerDmContext(accessContextFor(e)) });
  const commandJobs = new Set();
  const listViews = new Map();
  const warmSessions = new Map();
  // Claude can restore the transcript's last plan mode even after a process
  // restart. Only restore a mode actually observed for this exact binding.
  const planModes = new WeakMap();
  const WARM_SESSION_LIMIT = 1;
  const backgroundSessions = new Map();
  const IDLE_TTL_MS = config.claudeIdleTtlMs !== undefined
    ? Math.max(0, Number(config.claudeIdleTtlMs) || 0)
    : 30 * 60_000;
  const BG_FLUSH_QUIET_MS = Math.max(100, Number(config.claudeBackgroundFlushQuietMs ?? 3_500) || 3_500);
  const BG_RESULT_FLUSH_MS = Math.max(50, Number(config.claudeBackgroundResultFlushMs ?? 250) || 250);
  const BG_EMPTY_SETTLE_MS = Math.max(200, Number(config.claudeBackgroundEmptySettleMs ?? 3_000) || 3_000);
  const BG_MAX_MS = Number(config.claudeBackgroundMaxMs || 0);

  function claudeProcessBinding(provider, home, workspace, configs = []) {
    return processBinding([provider.id, provider.authMode, provider.baseUrl, provider.auth, provider.authHome,
      provider.apiKey, provider.oauthToken, config.claudeCli?.command, config.claudeCli?.argsPrefix, config.claudeToolsRoot, config.claudeHome,
      config.disableMcp, configs], [
      ...(provider.authHome ? [path.join(provider.authHome, '.credentials.json')] : []),
      ...(home ? [path.join(home, 'settings.json'), path.join(home, '.credentials.json')] : []),
      ...(workspace ? ['.mcp.json', '.claude/settings.json', '.claude/settings.local.json'].map(x => path.join(workspace, x)) : []),
      ...configs.filter(x => path.isAbsolute(x)),
    ]);
  }

  function claudeSessionFingerprint(session, selected, binding) {
    return JSON.stringify([binding, session?.id, session?.claudeSessionId || '', selected.model,
      selected.reasoning, selected.permissionMode]);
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

  function planRevision(home, id) {
    const stamp = nativeClaudeTranscriptStamp(home, id);
    const file = transcriptPathCache.get(`${home}\0${id}`);
    if (!file || !stamp) return stamp;
    // Claude 2.1.355 appends last-prompt, routing and cost bookkeeping
    // when retiring a warm client. Plain mtime would reject its own plan.
    // Skip only verified footer records. Unknown appends invalidate the card.
    const fd = fs.openSync(file, 'r');
    try {
      const { size, dev, ino } = fs.fstatSync(fd);
      const buf = Buffer.alloc(Math.min(size, 65536));
      const from = size - buf.length;
      if (fs.readSync(fd, buf, 0, buf.length, from) !== buf.length) throw planError();
      let end = buf.length;
      while (end > 0 && buf[end - 1] === 10) {
        const start = end === 1 ? 0 : buf.lastIndexOf(10, end - 2) + 1;
        const normal = JSON.stringify({ type: 'mode', mode: 'normal', sessionId: id });
        if (!/^\{"type":"(?:last-prompt|api-request-route|cost-state)",/.test(buf.toString('utf8', start, start + 48)) &&
            buf.toString('utf8', start, Math.min(end - 1, start + 160)) !== normal) break;
        end = start;
      }
      if (from && end < 4096) return stamp;
      const hash = crypto.createHash('sha256').update(buf.subarray(Math.max(0, end - 4096), end)).digest('hex');
      return [dev, ino, from + end, hash].join('/');
    } finally { fs.closeSync(fd); }
  }

  async function retireWarmSession(chatId, _reason = 'retired') {
    const entry = warmSessions.get(chatId);
    if (!entry) return false;
    warmSessions.delete(chatId);
    entry.retired = true;
    cancelTimeout(entry.timer);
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
    cancelTimeout(entry.maxTimer);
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
    return flushBackgroundResult(entry, { engine: "Claude", log, saveSessions, sendMarkdown, sendText, getInteractionFeatures });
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

    client.onPermission = (request) => requestPermission(event, request, session);
    client.onEvent = (item) => {
      if (entry.retired || backgroundSessions.get(chatId) !== entry) return;
      entry.lastEventAt = Date.now();
      if (item.type === 'permission_cancelled') {
        permissions.cancelWhere(p => p.event === event && p.context?.id === item.id);
        return;
      }
      if (item.type === 'compacted') {
        session.lastCompactedAt = item.at;
        session.lastContextUsage = null;
        session.lastContextPeakUsage = null;
        recordNativeProgress(saveSessions, { engine: 'claude', phase: 'compaction', log });
        return;
      }
      if (item.type === 'context') {
        const used = Number(item.usedTokens);
        if (Number.isFinite(used) && used > 0) {
          const existingWindow = Number(session.lastContextUsage?.contextWindow || 0) || null;
          const percent = existingWindow ? Math.min(100, Math.round((used / existingWindow) * 1000) / 10) : null;
          session.lastContextUsage = { usedTokens: used, contextWindow: existingWindow, percent, updatedAt: Date.now() };
          session.lastContextPeakUsage = higherContextUsage(session.lastContextPeakUsage, session.lastContextUsage);
          recordNativeProgress(saveSessions, { engine: 'claude', phase: 'usage', log });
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
        recordNativeProgress(saveSessions, { engine: 'claude', phase: 'background', log });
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
    return listClaudeNativeSessions({ claudeHome: config.claudeDesktopHome, limit: Infinity })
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
    return countClaudeNativeSessions({ claudeHome: config.claudeDesktopHome, excludeIds: seen, limit: Infinity });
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
    if (handoffMessages(session).length < 2) {
      const transcriptFile = findClaudeTranscriptFile(oldHome, oldSessionId);
      if (transcriptFile) fallbackTurns = extractPlainTurnsFromClaudeTranscript(transcriptFile);
    }
    session.pendingProviderHandoff = buildCrossProviderHandoff({
      messages: handoffMessages(session),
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
    if (!trimmed) return null;
    const matches = chat.sessions.filter((s) => s.id === trimmed || s.claudeSessionId === trimmed);
    if (matches.length > 1) return null;
    const direct = matches[0];
    if (direct) return { kind: 'bridge', session: direct };
    if (/^[1-9]\d*$/.test(trimmed)) {
      const view = listViews.get(viewKey(event));
      if (view && Date.now() - view.at < 5 * 60_000 && Array.isArray(view.items)) {
        const entry = view.items[Number(trimmed) - 1];
        if (entry) {
          if (entry.kind === 'native') {
            const native = collectNativeClaudeSessions(chat, accessCtx)
              .find(item => item.sessionId === entry.native.sessionId && item.claudeHome === entry.native.claudeHome);
            return native ? { kind: 'native', native } : null;
          }
          const found = chat.sessions.find((s) => s.id === entry.id);
          if (found) return { kind: 'bridge', session: found };
        }
      }
      if (view) return null;
      const fallback = chat.sessions[Number(trimmed) - 1];
      if (fallback) return { kind: 'bridge', session: fallback };
      if (trimmed.length < 6) return null;
    }
    const nativeMatches = collectNativeClaudeSessions(chat, accessCtx)
      .filter((item) => item.sessionId === trimmed || item.sessionId.startsWith(trimmed));
    const nativeMatch = nativeMatches.length === 1 && nativeMatches[0];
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
  const CAPABILITY_CACHE_TTL_MS = 5 * 60_000;

  function claudeAccountsDir() {
    if (config.claudeAccountsRoot) return path.resolve(config.claudeAccountsRoot);
    const dataRoot = claudeDataRootFromConfig(config);
    return dataRoot ? claudeAccounts.accountsRoot(dataRoot) : '';
  }

  function resolveProviderRuntimePayload(definition, modelOverride = '', sessionHome = config.claudeHome) {
    if (!definition) throw new Error('Claude 渠道未找到');
    const model = modelOverride || definition.model;
    if (definition.authMode === 'official') {
      const cred = claudeAccounts.resolveAccountCredential(definition, process.env, sessionHome);
      if (!cred.available && !cred.nativeRefresh) {
        throw new Error(`Claude 官方账号 ${definition.accountAlias || definition.id} 凭据不可用，请在客户端重新登录`);
      }
      return {
        ...definition,
        model,
        credentialSource: cred.source,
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
    const payload = resolveProviderRuntimePayload(definition);
    const cacheKey = claudeProcessBinding(payload, config.claudeHome, config.workspace);
    for (const [key, entry] of capabilityCache) {
      if (entry.fetchedAt > Date.now() || Date.now() - entry.fetchedAt >= CAPABILITY_CACHE_TTL_MS) capabilityCache.delete(key);
    }
    const cached = capabilityCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CAPABILITY_CACHE_TTL_MS) {
      return { ...cached, fromCache: true };
    }
    const probed = await probeCapabilitiesImpl({
      command: config.claudeCli?.command, argsPrefix: config.claudeCli?.argsPrefix,
      cwd: config.workspace,
      home: config.claudeHome,
      provider: payload,
      environment: process.env,
    });
    const current = providers().find(item => item.id === definition.id);
    if (!current || claudeProcessBinding(resolveProviderRuntimePayload(current), config.claudeHome, config.workspace) !== cacheKey) {
      throw new Error('探测期间 Claude 渠道或登录状态发生变化，请重新刷新');
    }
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

  const commands = createClaudeCommands({ config, settings, botConfiguration, providers, saveSessions, sendText,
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
      const client = createClient({ command: config.claudeCli.command, argsPrefix: config.claudeCli.argsPrefix, cwd: config.workspace, home: config.claudeHome,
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
      const result = await client.run([{ type: 'text', text: 'ping' }]);
      return { text: String(result.result || '').slice(0, 200), durationMs: Date.now() - started };
    } });

  function botConfiguration() {
    if (!config.claudeBotConfig) return {};
    return defaults.readSettings(config.claudeBotConfig);
  }

  function providers() {
    const apiProviders = [];
    if (config.claudeProviderCatalog) {
      const catalog = defaults.readSettings(config.claudeProviderCatalog, { providers: [] });
      if (!Array.isArray(catalog.providers)) throw defaults.configError();
      apiProviders.push(...catalog.providers);
    }
    const accRoot = claudeAccountsDir();
    const officialAccounts = accRoot ? claudeAccounts.listAccountProviders(accRoot, process.env) : [];
    const seenIds = new Set(officialAccounts.map((item) => item.id));
    return [...officialAccounts, ...apiProviders.filter((item) => item && !seenIds.has(item.id))];
  }

  function settings(session) {
    const bot = botConfiguration();
    const dataRoot = claudeDataRootFromConfig(config);
    const selected = defaults.activeDefaults(bot, readClaudeEngineDefaults(dataRoot), session?.providerOverride, config.claudeProviderId);
    const providerId = selected.provider;
    const provider = providers().find((item) => item.id === providerId);
    if (!provider) throw new Error(`Claude Provider 未配置：${providerId || '请选择渠道'}`);
    const sameBotSource = !bot.provider?.id || bot.provider.id === provider.id;
    const model = session?.modelOverride || selected.model || (sameBotSource && bot.provider?.model) || provider.model;
    const effort = session?.reasoningOverride || selected.reasoning || (sameBotSource ? bot.provider?.reasoning ?? provider.effort : provider.effort) || '';
    if (effort && !claudeDefaults.effortToken(effort)) throw new Error('Claude 思考强度无效');
    return { model, provider: provider.id, reasoning: effort, requestedReasoning: effort,
      permissionMode: bot.claude?.permissionMode || config.claudePermissionMode || '',
      reasoningMapping: { supported: true, mapped: false }, serviceTier: '', accountAlias: '' };
  }

  function reportClaudeEvent(item, { onProgress, onTool, onSearch, onInputStage, onRestriction }) {
    if (['model_progress', 'text_delta', 'tool_start'].includes(item.type)) onInputStage?.('accepted');
    switch (item.type) {
      case 'initialized': onProgress?.('waiting'); break;
      case 'model_progress': onProgress?.('working'); break;
      case 'text_delta': onProgress?.('generating'); break;
      case 'upstream_silent': onProgress?.('silent'); break;
      case 'api_retry': onProgress?.('retry'); break;
      case 'api_error': onProgress?.('upstream_error'); break;
      case 'model_refusal': onRestriction?.(claudeRerouteNotice(item)); break;
      case 'compacting_started': onProgress?.('compacting'); break;
      case 'compacted': onProgress?.('waiting'); break;
      case 'tool_start':
        onTool?.({ type: 'dynamicToolCall', id: item.id, tool: item.name }, false);
        if (item.name === 'WebSearch') {
          onProgress?.('searching');
          onSearch?.();
        } else onProgress?.(['Read', 'Glob', 'Grep'].includes(item.name) ? 'reading' : 'tool');
        break;
      case 'tool_end':
        onTool?.({ type: 'dynamicToolCall', id: item.id, tool: item.name, success: !item.error }, true);
        onProgress?.(item.error ? 'toolFailed' : 'toolDone'); break;
    }
  }

  async function requestPermission(event, request, session, plan) {
    const id = session.id;
    const name = String(request.toolName || '工具').replace(/[^a-zA-Z0-9_.:-]/g, '') || '工具';
    const signal = plan ? (request.signal ? AbortSignal.any([plan.signal, request.signal]) : plan.signal) : request.signal;
    const bound = { event, signal, context: { id: request.id },
      valid: () => (!plan || plan.isCurrent()) && getSession(event.chat_id, accessContextFor(event))?.id === id &&
        (!request.sessionId || !session.claudeSessionId || session.claudeSessionId === request.sessionId) };
    if (signal?.aborted || !bound.valid()) return false;
    if (request.toolName !== 'AskUserQuestion') {
      const exit = request.toolName === 'ExitPlanMode';
      const title = exit ? 'Claude Code 申请退出计划模式，允许后可能立即执行' : 'Claude Code 申请调用 **' + name + '**';
      return permissions.ask({ ...bound, title, details: request.input || {} });
    }
    // Claude keys answers by the complete original question. One pending
    // control request may contain several questions. Do not serialize an
    // allow/deny decision as an answer or accept arbitrary tool overrides.
    const questions = request.input?.questions;
    if (!Array.isArray(questions) || !questions.length ||
        questions.some(q => !q || typeof q.question !== 'string' || !q.question.trim() || q.isSecret || q.type === 'password') ||
        new Set(questions.map(q => q.question)).size !== questions.length) return false;
    if (plan?.onQuestion) {
      const items = questions.map((q, i) => ({ ...q, id: String(i) }));
      const replies = await plan.onQuestion(items, signal);
      if (signal.aborted || !bound.valid()) return false;
      return { answers: Object.fromEntries(items.map(q => [q.question, replies[q.id]?.answers?.[0]])) };
    }
    const answers = Object.create(null);
    for (const [index, q] of questions.entries()) {
      const value = await permissions.ask({ ...bound, input: true,
        title: 'Claude Code 等待答复（' + (index + 1) + '/' + questions.length + '）' +
          (q.multiSelect ? '，多项请用英文逗号分隔' : ''),
        details: { question: q.question, options: q.options } });
      if (typeof value !== 'string' || !bound.valid()) return false;
      answers[q.question] = value;
    }
    return { answers };
  }

  async function run(event, session, state, onState, contentOverride, options = {}) {
    try {
      return await runInternal(event, session, state, onState, contentOverride, options);
    } catch (error) {
      if (error && typeof error === 'object' && !error.engine) error.engine = 'claude';
      throw error;
    }
  }

  async function askSide(session, { signal, prompt, kind, inheritedPrompt, attachments = [], onFallback, onResult, onProgress, onSearch, onTool, onRecap, hasRecentText, onInputStage, onAttachments,
    ownerEvent, continuation, onContinuation, selectedFiles = attachments,
    onRestriction, onPartial, onRead, onSelection, sideInput, sideContext, cardReferences, needsParentHistory = false }) {
    rejectSidePlan(kind);
    const selected = settings(session);
    const home = sharedSessions ? sharedSessions.sessionHome(session) : config.claudeHome;
    const provider = resolveProviderRuntimePayload(providers().find(p => p.id === selected.provider), selected.model, home);
    const recap = kind === 'recap';
    const native = kind === 'btw' ||
      (recap && (session.claudeSessionId ? session.claudeSessionProvider : session.claudeForkProvider) === selected.provider);
    const source = native && !session.pendingProviderHandoff &&
      (!session.claudeSessionProvider || session.claudeSessionProvider === selected.provider)
      ? session.claudeSessionId || (session.claudeForkProvider === selected.provider && session.claudeForkFrom) || '' : '';
    const nativeRecap = recap && Boolean(source);
    if (recap) {
      if (!source && hasRecentText === false) throw new Error('RECAP_EMPTY');
      onRecap?.(nativeRecap ? 'claude' : 'recent');
    } else if (native && !continuation && !source && (session.claudeSessionId || session.claudeForkFrom || needsParentHistory)) onFallback?.();
    // Interactive /btw isn't available in stream-json. Resume a non-persistent
    // fork to include prior tool results without granting the question any tools.
    const workspace = session.claudeWorkspace || config.workspace;
    const owner = ownerEvent?.chat_type === 'p2p' && isOwnerDmContext(accessContextFor(ownerEvent));
    const eligible = kind === 'btw' && onContinuation && owner && !session.pendingProviderHandoff;
    const binding = eligible && crypto.createHash('sha256').update(JSON.stringify([
      kind, claudeSessionFingerprint(session, selected, claudeProcessBinding(provider, home, workspace)), ownerEvent.chat_id, ownerEvent.sender_id,
    ])).digest('hex');
    if (continuation && (!eligible || continuation.closed || continuation.binding !== binding ||
        continuation.client.turnActive || session.pendingProviderHandoff)) throw new Error('expired');
    const trackRead = observeFileReads(selectedFiles, onRead);
    const report = item => {
      trackRead(item);
      if (item.type === 'initialized') {
        onSelection?.(claudeSelection(selected, client, item, false, config.debugCards));
      }
      reportClaudeEvent(item, { onProgress, onTool, onSearch, onInputStage, onRestriction });
    };
    const denySidePermission = async () => false;
    const separate = kind === 'btw' && eligible && typeof sideInput === 'string';
    const client = continuation?.client || createClient({
      command: config.claudeCli.command, argsPrefix: config.claudeCli.argsPrefix, cwd: workspace, home,
      toolHome: config.claudeHome, provider, sessionId: crypto.randomUUID(), resume: false, forkFrom: source,
      model: selected.model, effort: selected.reasoning, permissionMode: '',
      persistSession: false, keepAlive: false,
      disableMcp: true, tools: '',
      totalTimeoutMs: config.codexTimeoutMs, idleTimeoutMs: config.codexIdleTimeoutMs,
      apiTimeoutMs: config.claudeApiTimeoutMs, upstreamTimeoutMs: config.claudeUpstreamTimeoutMs,
      onPermission: denySidePermission,
      onEvent: report,
      onStarted: child => activeChildren.set(child.pid, { child, label: 'Claude side' }),
      onClosed: child => activeChildren.delete(child.pid),
    });
    let retained = false;
    const stop = () => { client.interrupt?.(); void client.close?.(); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      const input = separate ? sideInput : (continuation || source) && inheritedPrompt ? inheritedPrompt : prompt;
      const content = nativeRecap ? [{ type: 'text', text: '/recap' }]
        : claudeContent(input, attachments, { toolFree: kind === 'btw', onAttachments, cardReferences });
      if (kind === 'btw' && source && !continuation) content.unshift(sideForkAction());
      if (kind === 'btw' && sideContext) content.push({ type: 'text', text: sideContext });
      onProgress?.(continuation || source ? 'restoring' : 'connecting');
      onInputStage?.('sending');
      if (continuation) onSelection?.(claudeSelection(selected, client, null, true, config.debugCards));
      const response = await (nativeRecap ? client.runTurn(content, { dispatchCommand: true })
        : continuation ? client.runTurn(content, { onEvent: report, onPermission: denySidePermission }) : client.runTurn ? client.runTurn(content) : client.run(content));
      onInputStage?.(response.stop_reason === 'refusal' ? 'refused' : 'accepted');
      const notice = claudeStopNotice(response);
      if (notice) onPartial?.(notice);
      const { result } = response;
      if (nativeRecap && /unknown (?:slash )?command|not available in (?:print|non-interactive) mode/i.test(result)) {
        throw new Error('RECAP_UNSUPPORTED');
      }
      // Retain the live no-tools stream for an explicit follow-up, including
      // pure text. Card expiry, clear, cancellation and identity checks still
      // own its lifetime. The terminal overlay window is not a session limit.
      if (eligible && client.runTurn &&
          !signal.aborted && !client.closed && response.stop_reason !== 'refusal' && result?.trim()) {
        client.onEvent = () => {};
        client.onPermission = async () => false;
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
    const plan = options.nativePlan;
    const planning = plan?.action === 'plan' ? plan : null;
    const selected = settings(session);
    if (plan && (session.pendingProviderHandoff || backgroundSessions.has(event.chat_id) ||
        (session.claudeSessionId && session.claudeSessionProvider && session.claudeSessionProvider !== selected.provider) ||
        (!planning && selected.permissionMode === 'plan'))) throw planError();
    if (plan && !isOwnerDmContext(accessContextFor(event))) throw Object.assign(new Error('未核验规划用户。'), { code: 'SIDE_POLICY' });
    const configuredMode = selected.permissionMode;
    if (planning) selected.permissionMode = 'plan';
    const definition = providers().find((item) => item.id === selected.provider);
    const nativeHome = sharedSessions ? sharedSessions.sessionHome(session) : config.claudeHome;
    const runtimeProvider = resolveProviderRuntimePayload(definition, selected.model, nativeHome);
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
    const workspace = sharedSessions ? session.claudeWorkspace || config.workspace : config.workspace;
    const mcpConfigs = claudeMcpConfigs(config, workspace);
    if (config.larkCli && event) {
      updateFeishuToolContext({ ...config, workspace }, event);
    }
    let resolveFinished;
    const finished = new Promise((resolve) => { resolveFinished = resolve; });
    const dispatchCommand = /^\/[\w:-]+(?:\s|$)/u.test(text);
    const isCompactCommand = dispatchCommand && /^\/compact(?:\s|$)/u.test(text);
    const processKey = claudeProcessBinding(runtimeProvider, nativeHome, workspace, mcpConfigs);
    const previous = !configuredMode && planModes.get(session);
    const restore = previous && previous.id === session.claudeSessionId && previous.binding === processKey &&
      previous.revision === planRevision(nativeHome, session.claudeSessionId) ? previous.mode : '';
    if (restore && !planning) selected.permissionMode = restore;
    if (plan?.action === 'execute' && !configuredMode && !restore) throw planError();
    const captureMode = planning && !configuredMode && !restore;
    const desiredFingerprint = claudeSessionFingerprint(session, selected, processKey);
    const checkCursor = () => {
      if (plan) checkPlan(plan, session.claudeSessionId, plan.cursor && planRevision(nativeHome, session.claudeSessionId), processKey);
    };
    checkCursor();
    let exitApproved = false;
    let client;
    let reusedWarm = false;
    let releaseSession = null;

    const turnOnSession = (id) => {
      if (plan && (!id || (plan.cursor && id !== plan.cursor.id) || (session.claudeSessionId && id !== session.claudeSessionId))) throw planError();
      if (forkFrom && (!id || id === forkFrom)) throw new Error('Claude 未创建独立分支');
      session.claudeForkFrom = '';
      session.claudeForkProvider = '';
      session.engine = 'claude';
      session.claudeSessionId = id;
      session.claudeSessionProvider = selected.provider;
      planning?.bind(id);
      recordNativeProgress(saveSessions, { engine: 'claude', phase: 'binding', log, state });
    };
    const turnOnPermission = request => withPendingPrompt(state, schedule, async () => {
      planning?.onApproval(true);
      if (planning && request.toolName !== 'AskUserQuestion') planning.onProgress('approval');
      try {
        const decision = await requestPermission(event, request, session, planning);
        if (planning && request.toolName === 'ExitPlanMode' && decision === true) exitApproved = true;
        return decision;
      } finally { planning?.onApproval(false); }
    });
    const trackRead = observeFileReads(planning?.selectedFiles || event.attachments, notice => { if (state) state.fileReadNotice = notice; });
    const turnOnEvent = (item) => {
      trackRead(item);
      if (planning) {
        if (item.type === 'initialized' && item.permissionMode && item.permissionMode !== 'plan' && !exitApproved) throw planError('PLAN_MODE');
        reportClaudeEvent(item, planning);
      }
      if (state && ['model_progress', 'text_delta', 'tool_start'].includes(item.type)) state.inputStage = 'accepted';
      if (item.type === 'tool_end') state?.captureChange?.(item);
      if (item.type === 'rate_limit') state?.captureLimit?.(item.info);
      if (item.type === 'permission_cancelled') {
        permissions.cancelWhere(p => p.event === event && p.context?.id === item.id);
      }
      if (item.type === 'compacted') {
        session.lastCompactedAt = item.at;
        session.lastContextUsage = null;
        session.lastContextPeakUsage = null;
        if (state) {
          state.meta.contextUsage = null;
          state.meta.contextPeakUsage = null;
        }
        recordNativeProgress(saveSessions, { engine: 'claude', phase: 'compaction', log, state });
      }
      if (!state) return;
      if (['model_progress', 'text_delta', 'tool_start', 'result', 'api_retry'].includes(item.type)) delete state.meta.pendingApiError;
      if (item.type === 'api_error') {
        delete state.meta.upstreamRetry;
        state.meta.pendingApiError = item.message + '，等待原生引擎报告后续状态。';
      } else if (item.type === 'model_refusal') {
        state.meta.modelReroute = claudeRerouteNotice(item);
      } else if (item.type === 'api_retry') {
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
        state.meta.selection = claudeSelection(selected, client, item, reusedWarm, config.debugCards);
        recordNativeProgress(() => writeJsonFileAtomicSync(path.join(config.stateDir, 'claude-runtime.json'), {
          engine: 'claude', bridgePid: process.pid, planning: Boolean(planning), pid: client.child?.pid, sessionId: item.sessionId,
          version: item.version, model: item.model, permissionMode: item.permissionMode,
          tools: item.tools, mcpServers: item.mcpServers, skills: item.skills,
          configHome: nativeHome, botConfigHome: config.claudeHome, workspace, observedAt: new Date().toISOString(),
        }), { engine: 'claude', phase: 'diagnostic', log });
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
        recordNativeProgress(saveSessions, { engine: 'claude', phase: 'usage', log, state });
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
          if (captureMode) mismatches.push('inspectMode');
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
            cancelTimeout(warm.timer);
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
        client = createClient({ command: config.claudeCli.command, argsPrefix: config.claudeCli.argsPrefix, cwd: workspace,
          home: nativeHome, toolHome: config.claudeHome, provider: runtimeProvider,
          sessionId, resume: Boolean(session.claudeSessionId), forkFrom, model: selected.model, effort: selected.reasoning,
          permissionMode: captureMode ? '' : selected.permissionMode, disableMcp: config.disableMcp, keepAlive: IDLE_TTL_MS > 0,
          // --allowedTools pre-approves matching calls. The native policy owns this decision.
          additionalDirectories: [config.claudeToolsRoot].filter((dir) => dir && fs.existsSync(dir)),
          mcpConfigs: mcpConfigs.concat(config.larkCli ? [feishuMcpConfiguration({ ...config, workspace }, event)] : []),
          totalTimeoutMs: config.codexTimeoutMs, idleTimeoutMs: config.codexIdleTimeoutMs,
          upstreamTimeoutMs: config.claudeUpstreamTimeoutMs ?? 0,
          upstreamNoticeMs: config.claudeUpstreamNoticeMs ?? (3 * 60_000),
          apiTimeoutMs: config.claudeApiTimeoutMs ?? 0,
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
    let restoreMode = restore;
    const unwatch = watchPlanAbort(planning, () => client.interrupt());
    try {
      if (state) {
        state.meta.engine = 'claude';
        if (reusedWarm) state.meta.selection = claudeSelection(selected, client, null, true, config.debugCards);
        if (reusedWarm && session.claudeSessionId) state.threadId = session.claudeSessionId;
        markPhase(state, 'model_thinking', { connection: reusedWarm ? 'connected' : 'starting' });
        schedule();
      }
      const failurePromptNote = formatAttachmentFailurePromptNote(event.attachmentFailures, config.maxFileAttachmentBytes);
      const baseText = [text, failurePromptNote].filter(Boolean).join('\n\n');
      const fullText = prependProviderHandoff(baseText, pendingHandoff);
      const onAttachments = label => { if (state) state.attachmentDelivery = label; };
      const payload = dispatchCommand
        ? claudeContent(text, event.attachments, { nativeCommand: true, context: prependProviderHandoff(failurePromptNote, pendingHandoff), onAttachments, cardReferences: event.cardReferences })
        : claudeContent(fullText, event.attachments, { onAttachments, cardReferences: event.cardReferences });
      checkCursor();
      if (captureMode) {
        const reported = await client.enterPlanMode(planning.signal);
        // "manual" is the CLI argument for the "default" init event. A
        // process-wide bypass is never reconstructed from an observed mode.
        const mode = reported === 'default' ? 'manual' : reported;
        if (claudeDefaults.CLAUDE_PERMISSION_MODES.has(mode) && !['plan', 'bypassPermissions'].includes(mode)) restoreMode = mode;
      }
      if (planning && (!planning.isCurrent() || planning.signal.aborted)) throw planError();
      if (planning && reusedWarm) planning.bind(session.claudeSessionId);
      if (state?.stopRequested) throw Object.assign(new Error('任务已停止'), { code: 'USER_STOP' });
      if (state) state.inputStage = 'sending';
      planning?.onInputStage('sending');
      const result = supportsWarm
        ? await client.runTurn(payload, { dispatchCommand, onEvent: turnOnEvent, onPermission: turnOnPermission, onSession: turnOnSession })
        : await client.run(payload);
      if (state) state.inputStage = result.stop_reason === 'refusal' ? 'refused' : 'accepted';
      planning?.signal.throwIfAborted();
      if (result.stop_reason === 'refusal' && !result.result) throw Object.assign(new Error('模型拒绝回答'), { code: 'MODEL_REFUSAL' });
      if (pendingHandoff) session.pendingProviderHandoff = null;
      session.claudeSessionProvider = selected.provider;
      session.updatedAt = Date.now();
      recordNativeProgress(saveSessions, { engine: 'claude', phase: 'result', log, state });
      runSucceeded = true;
      if (state) { state.meta.stopNotice = claudeStopNotice(result);
        ensureDone(state, result.result || ''); state.meta.durationMs = Date.now() - startedAt; await flush(); }
      return { text: result.result || '(Claude 没有返回文字)', durationMs: Date.now() - startedAt,
        ...(planning && { planCursor: { id: session.claudeSessionId, binding: processKey,
          revision: planRevision(nativeHome, session.claudeSessionId) },
          proposed: Boolean(restoreMode || (configuredMode && configuredMode !== 'plan')),
          partial: exitApproved ? '你已在原生审批中允许退出计划模式，请核对执行结果。飞桥不会再次提交执行。' :
            claudeStopNotice(result) || (!result.result?.trim() ? '未收到方案正文。' : '') }),
        tokens: `${state?.meta?.inputTokens || 0}↑ ${state?.meta?.outputTokens || 0}↓` };
    } catch (error) {
      // The SDK may report a history error after writing stdin or running
      // tools. Preserve the binding. Only explicit channel switches migrate it.
      if (error && typeof error === 'object') error.engine = 'claude';
      if (state) { if (error.code === 'USER_STOP') markInterrupted(state); else markError(state, error); await flush(); }
      throw error;
    } finally {
      unwatch();
      if (planning && restoreMode && !exitApproved && session.claudeSessionId === sessionId) {
        try {
          planModes.set(session, { id: sessionId, binding: processKey, mode: restoreMode,
            revision: planRevision(nativeHome, sessionId) });
        } catch { planModes.delete(session); }
      } else if (runSucceeded || configuredMode) planModes.delete(session);
      clearTimeout(flushTimer);
      if (activeJobs.get(event.chat_id)?.client === client) activeJobs.delete(event.chat_id);
      resolveFinished?.();
      permissions.cancelWhere(p => p.event === event);
      const hasBgTasks = Boolean(client?.hasBackgroundTasks?.());
      if (runSucceeded && supportsWarm && !isCompactCommand && !client.closed && !client.stopped && session.claudeSessionId && hasBgTasks) {
        parkBackgroundSession({
          chatId: event.chat_id,
          session,
          client,
          selected,
          nativeHome,
          fingerprint: claudeSessionFingerprint(session, selected, processKey),
          releaseSession,
          replyMessageId: event.message_id || event.id,
          event,
        });
      } else if (runSucceeded && !exitApproved && supportsWarm && !isCompactCommand && !client.closed && !client.stopped && session.claudeSessionId) {
        // Release cross-Bot session lease immediately before parking warm!
        releaseSession?.();
        parkWarmSession({
          chatId: event.chat_id,
          session,
          client,
          fingerprint: claudeSessionFingerprint(session, selected, processKey),
          nativeHome,
          nativeStamp: nativeClaudeTranscriptStamp(nativeHome, session.claudeSessionId),
        });
      } else {
        releaseSession?.();
        if ((supportsWarm || captureMode) && !client.closed) {
          await client.close();
        }
      }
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
      await reply(permissions.answer(event, command));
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
      const page = sessionPage(merged, { rest: command.rest, limit: config.listLimit, mode: showAll ? 'all' : '' });
      const heading = showAll
        ? '**Claude 全部会话（共享库 + 本机原生 CLI）**\n\n'
        : (sharedSessions ? '**Claude 共享会话库 · 所有 Claude Bot 可切换续接**\n\n' : '');
      const nativeHint = hiddenNativeCount > 0
        ? `\n\n本机原生 Claude CLI 另有 ${hiddenNativeCount} 条会话，发送 \`/list all\` 查看全部并支持 \`/switch <序号>\` 续接。`
        : '';
      const listText = heading
        + (merged.length
          ? page.items.map((entry, i) => `${page.start + i + 1}. ${entry.label}`).join('\n')
          : '当前作用域下暂无会话，可直接发送消息或使用 `/new` 创建。')
        + (page.hint ? "\n\n" + page.hint : "")
        + nativeHint
        + '\n\n使用 `/switch 序号或ID` 切换；`/rename 新标题` 或 `/rename 序号 新标题` 改名；`/new [标题]` 创建会话；`/delete 序号或ID` 预览删除，支持 `1 2`、`1-3`；按预览中的 `/confirm delete 序号或区间` 确认。';
      const sentAsCard = merged.length > 0 && await getInteractionFeatures()?.sendSessionListCard?.({
        chatId,
        chatType: event.chat_type || '',
        sourceMessageId: messageId,
        markdownText: listText,
        switchOptions: page.items.map((entry, idx) => ({
          index: page.start + idx + 1,
          target: entry.kind === 'native' ? entry.native.sessionId : entry.id,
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
        const payload = claudeContent(command.rest, takenAttachments, { cardReferences: event.cardReferences, onAttachments: label => { delivery = label; } });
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
      cancelTimeout(entry.timer);
      entry.timer = null;
      try { entry.client.close?.(); } catch {}
    }
    warmSessions.clear();
    listViews.clear();
    sessionDeletion.close();
    permissions.cancelWhere(() => true);
  }
  return { run, settings, askSide, handleCommand, stopBackground, hasBackground, backgroundTaskCount, retireWarm, hasWarm, syncWarmSessionStamp, close };
}
