import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isOwnerDmContext, canAccessSession } from '../sessions/access-control.mjs';
import { normalizeThreadHealth } from '../sessions/thread-health.mjs';
import { writeJsonFileAtomicSync } from '../utils/json.mjs';
import { nativeRefs, assertExclusiveRefs, requireSamePlan } from '../sessions/delete-plan.mjs';
import { stateDirsForCodexHome } from '../sessions/codex-home-registry.mjs';

function readDocument(dir, name, field) {
  const file = path.join(dir, name);
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || stat.nlink !== 1 || !stat.isFile() || path.relative(file, fs.realpathSync(file))) throw new Error();
    const document = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const value = document[field];
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return document;
  } catch {
    throw new Error(`无法可靠核实 ${name} 的会话归属或运行状态，已拒绝删除。`);
  }
}

function readState(dir, name, field) {
  return readDocument(dir, name, field)?.[field] ?? {};
}

// Local placeholders have no native identity. They must never enter the native
// deletion plan or be inferred from another Bot's list / a missing rollout.
const emptyMetadata = new Set(['id', 'title', 'createdAt', 'updatedAt', 'engine',
  'ownerOpenId', 'ownerUnionId', 'originChatId', 'scopeType']);
const blankArrays = new Set(['messages', 'pendingNativeInputs', 'codexThreadLineage',
  'claudeSessionLineage', 'antigravitySessionLineage']);

function isUnusedPlaceholder(s, ctx) {
  if (!s || typeof s.id !== 'string' || !/^[a-f0-9]{8}$/.test(s.id) ||
      (s.engine && s.engine !== 'codex') || !['默认会话', '新会话'].includes(s.title) ||
      (s.originChatId && s.originChatId !== ctx.chatId) || !canAccessSession(s, ctx) ||
      !Array.isArray(s.messages) || s.messages.length) return false;
  // Check both raw and normalized data. Unknown nonempty fields, overrides,
  // usage, pending transitions and even historical-only sessions are protected.
  return Object.entries(s).every(([name, value]) => {
    if (emptyMetadata.has(name)) return true;
    if (blankArrays.has(name)) return Array.isArray(value) && value.length === 0;
    if (name === 'threadHealth' && value) return isDeepStrictEqual(value, normalizeThreadHealth());
    return value === null || value === '' || value === false || value === undefined;
  });
}

function indexSessions(chat, ctx) {
  if (!chat || !Array.isArray(chat.sessions) || (chat.chatType && chat.chatType !== 'p2p') ||
      (chat.ownerOpenId && chat.ownerOpenId !== ctx.senderId) ||
      (chat.ownerUnionId && ctx.senderUnionId && chat.ownerUnionId !== ctx.senderUnionId)) {
    throw new Error('无法确认当前私聊的会话归属，未清理。');
  }
  const byId = new Map();
  for (const item of chat.sessions) {
    if (!item?.id || byId.has(item.id)) throw new Error('会话编号为空或重复，已拒绝清理。');
    byId.set(item.id, item);
  }
  if (byId.size && !byId.has(chat.currentSessionId)) throw new Error('当前会话状态异常，未清理。');
  return byId;
}

// This is a single-writer Bot store. No await between fresh validation and
// atomic replacement. Keep live object identities and unrelated on-disk fields.
export function codexEmptyCache(deps, ctx, event, approved = null) {
  const { CONFIG, sessions, activeCodexJobs, activeGoalRuns, pendingAttachmentStore } = deps;
  const { chatId } = ctx;
  if (!isOwnerDmContext(ctx) || chatId !== event.chat_id || event.synthetic || CONFIG.engine !== 'codex') {
    throw new Error('仅支持主用户在当前私聊手动清理空会话。');
  }
  if (activeCodexJobs.has(chatId) || activeGoalRuns?.has(chatId) ||
      deps.eventDispatcher?.isChatBusy?.(chatId, event.message_id || event.id) ||
      deps.pendingEventsForChat?.(chatId) || pendingAttachmentStore?.hasInFlightDownloads?.(chatId) ||
      pendingAttachmentStore?.pendingAttachmentsByChat?.get(chatId)?.length) {
    throw new Error('当前私聊有任务、排队消息或待处理附件，请处理完再预览。');
  }

  const dir = CONFIG.stateDir;
  const document = readDocument(dir, 'sessions.json', 'chats');
  const onDisk = document?.chats[chatId];
  const live = sessions.chats[chatId];
  const rows = [];
  if (onDisk?.sessions?.length || live?.sessions?.length) {
    const memory = indexSessions(live, ctx);
    const persisted = indexSessions(onDisk, ctx);
    const tasks = readDocument(dir, 'active-runs.json', 'runs');
    const runs = [...Object.values(tasks?.runs || {}), ...Object.values(deps.activeRuns?.runs || {})];
    if (!tasks || runs.some(r => !r?.sessionId || !r.chatId || r.chatId === chatId || memory.has(r.sessionId))) {
      throw new Error('仍有任务运行或运行状态不明，未清理。');
    }
    if (live.currentSessionId !== onDisk.currentSessionId) throw new Error('当前会话已变化，请重新 /delete empty-cache 预览。');
    for (const [id, item] of memory) {
      const record = persisted.get(id);
      if (id === live.currentSessionId || !isUnusedPlaceholder(item, ctx) || !isUnusedPlaceholder(record, ctx)) continue;
      const digest = createHash('sha256').update(JSON.stringify([chatId, live.currentSessionId, item, record])).digest('hex');
      rows.push({ id, digest });
    }
    rows.sort((a, b) => a.id.localeCompare(b.id));
  }
  if (!approved) return rows;
  requireSamePlan(approved, rows);
  if (!rows.length) return rows;
  const ids = new Set(rows.map(r => r.id));
  onDisk.sessions = onDisk.sessions.filter(s => !ids.has(s.id));
  writeJsonFileAtomicSync(path.join(dir, 'sessions.json'), document);
  live.sessions = live.sessions.filter(s => !ids.has(s.id));
  return rows;
}

// Include pending handoffs without a current thread as well as active runs.
// Read both memory and disk so an in-flight transition can only add protection.
export function protectedCodexReferences({ config, registry, sessions, activeJobs, replacing }) {
  const ids = new Set();
  const collect = (chats, local) => {
    for (const chat of Object.values(chats)) {
      for (const item of chat.sessions || []) {
        if (item.engine && item.engine !== 'codex') continue;
        if (local && replacing && item.id === replacing.id && item.codexThreadId === replacing.codexThreadId &&
            !item.codexThreadTransition && !item.pendingProviderHandoff) continue;
        for (const ref of nativeRefs(item, 'codex')) ids.add(ref.nativeId);
      }
    }
  };
  collect(sessions?.chats || {}, true);
  for (const job of activeJobs.values()) if (job.threadId) ids.add(job.threadId);
  const dirs = new Set([config.stateDir, ...stateDirsForCodexHome(registry, config.codexHome)].filter(Boolean));
  for (const dir of dirs) {
    collect(readState(dir, 'sessions.json', 'chats'), Boolean(config.stateDir && !path.relative(dir, config.stateDir)));
    for (const run of Object.values(readState(dir, 'active-runs.json', 'runs'))) if (run?.threadId) ids.add(run.threadId);
  }
  return ids;
}

// Resolve from the live registry, not just the collapsed /list row. A history
// entry can be another Bot's current thread. Never silently expand through it.
export function planCodexDeletion({ items, chatId, sessions, config, registry, activeJobs, ownerDm }) {
  const bindings = [];
  const dirs = new Set([config.stateDir, ...stateDirsForCodexHome(registry, config.codexHome)].filter(Boolean));
  const running = new Set();
  for (const dir of dirs) {
    const local = !path.relative(dir, config.stateDir);
    const chats = local ? sessions.chats : readState(dir, 'sessions.json', 'chats');
    const tasks = Object.values(readState(dir, 'active-runs.json', 'runs')).filter(Boolean);
    if (local) tasks.push(...activeJobs.values());
    for (const run of tasks) if (run.threadId) running.add(run.threadId);
    for (const [origin, chat] of Object.entries(chats || {})) {
      for (const s of chat.sessions || []) {
        if (s.engine && s.engine !== 'codex') continue;
        bindings.push({ s, local, origin, dir, active: tasks.some((run) => run.sessionId === s.id) });
      }
    }
  }
  return items.map((item) => {
    const owners = bindings.filter(({ s, local, origin }) => item.threadId
      ? s.codexThreadId === item.threadId
      : local && origin === chatId && s.id === item.sessionId);
    if (!item.threadId && owners.some(({ s }) => s.codexThreadId)) {
      throw new Error('该会话已创建 Codex 原生 thread，请重新 /list 并 /delete 预览。');
    }
    if ((!item.threadId || item.bound) && !owners.some(({ s }) => s.id === item.sessionId)) {
      throw new Error('会话绑定已变化，请重新 /list 并 /delete 预览。');
    }
    const ids = new Set();
    const scopes = [];
    for (const { s, local, origin, dir, active } of owners) {
      if (!ownerDm && (!local || origin !== chatId)) throw new Error('该线程还有当前聊天之外的绑定，已拒绝删除。');
      if (active) throw new Error('所选会话正在运行，已拒绝删除。');
      if (s.codexThreadTransition) throw new Error('渠道正在切换或状态未确定，请完成切换后再删除。');
      for (const ref of nativeRefs(s, 'codex')) if (ref.nativeId !== item.threadId) ids.add(ref.nativeId);
      scopes.push(JSON.stringify([dir, origin, s.id, s.codexThreadId || '', s.codexThreadProvider || '', s.codexThreadAccount || '', s.updatedAt || 0]));
    }
    const history = [...ids].sort();
    if (item.threadId) ids.add(item.threadId);
    for (const id of ids) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Codex 线程 ID 无效，已拒绝删除。');
      if (running.has(id)) throw new Error('所选会话的线程正在运行，已拒绝删除。');
    }
    assertExclusiveRefs(bindings.filter((b) => !owners.includes(b)).map((b) => b.s),
      'codex', [...ids].map((nativeId) => ({ nativeId })));
    return { history, scopes: scopes.sort() };
  });
}
