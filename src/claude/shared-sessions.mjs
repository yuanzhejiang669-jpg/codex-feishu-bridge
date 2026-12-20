import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonFileAtomicSync } from '../utils/json.mjs';
import { artifactRevision, assertExclusiveRefs, nativeRefs, requireSamePlan } from '../sessions/delete-plan.mjs';
import { emptyCliSummaries } from '../antigravity/native-sessions.mjs';
import { claudeSessionArtifacts } from './session-deletion.mjs';
import nativeLock from '../sessions/native-lock.cjs';
import {
  buildAccessContext,
  canAccessSession,
  isOwnerDmContext,
  readOrBindPrimaryOwnerIdentity,
} from '../sessions/access-control.mjs';
const { lockDirectory, lockDirectoryAsync } = nativeLock;

const clone = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const homeKey = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

// Catalog writes and per-session execution have separate locks. Only a dead
// process's lock may be recovered; a quiet but live agent is never interrupted.

export function createSharedClaudeSessionStore({ config, sessionsPath, createSessionData,
  normalizeSessionData = (s) => ({ ...s }), sources: configuredSources }) {
  const isAntigravity = config.engine === 'antigravity';
  const engine = isAntigravity ? 'antigravity' : 'claude';
  const label = isAntigravity ? 'Antigravity' : 'Claude';
  const homeField = isAntigravity ? 'antigravityHome' : 'claudeSessionHome';
  const workspaceField = isAntigravity ? 'antigravityWorkspace' : 'claudeWorkspace';
  const originField = isAntigravity ? 'antigravityOriginBot' : 'claudeOriginBot';
  const nativeField = isAntigravity ? 'antigravitySessionId' : 'claudeSessionId';
  const configuredHome = isAntigravity ? config.antigravityHome : config.claudeHome;
  const root = path.resolve(isAntigravity ? config.antigravitySharedSessionsRoot : config.claudeSharedSessionsRoot);
  if (root === path.parse(root).root) throw new Error('Claude 共享会话库不能是磁盘根目录');
  const catalogFile = path.join(root, 'sessions.json');
  const ownerFile = path.join(root, 'owner.json');
  const instancesRoot = path.dirname(path.dirname(config.stateDir));
  const local = read(sessionsPath, { chats: {} });
  local.chats ||= {};
  const baselines = new WeakMap();
  const chatContexts = new Map();
  const source = { bot: config.larkProfile, home: path.resolve(configuredHome),
    workspace: path.resolve(config.workspace), stateFile: sessionsPath };

  function resolveAccessContext(chatId, accessCtx = null) {
    const id = String(chatId || accessCtx?.chatId || '').trim();
    const configuredOwnerOpenId = config.ownerOpenId ?? process.env.CODEX_FEISHU_OWNER_OPEN_ID ?? '';
    const configuredOwnerUnionId = config.ownerUnionId ?? process.env.CODEX_FEISHU_OWNER_UNION_ID ?? '';
    if (accessCtx && typeof accessCtx === 'object') {
      const eventLike = {
        chat_id: accessCtx.chatId || accessCtx.chat_id || id,
        chat_type: accessCtx.chatType ?? accessCtx.chat_type ?? '',
        sender_id: accessCtx.senderId ?? accessCtx.sender_id ?? '',
        sender_union_id: accessCtx.senderUnionId ?? accessCtx.sender_union_id ?? '',
      };
      const fileBound = accessCtx.primaryOwnerUnionId
        ? { primaryOwnerOpenId: '', primaryOwnerUnionId: '' }
        : readOrBindPrimaryOwnerIdentity({
            ownerFile,
            configuredOwnerOpenId,
            configuredOwnerUnionId,
            event: eventLike,
          });
      const resolved = {
        chatId: eventLike.chat_id,
        chatType: String(eventLike.chat_type || '').trim().toLowerCase(),
        senderId: String(eventLike.sender_id || '').trim(),
        senderUnionId: String(eventLike.sender_union_id || '').trim(),
        scopeType: String(eventLike.chat_type || '').trim().toLowerCase() === 'p2p' ? 'dm' : eventLike.chat_type ? 'group' : '',
        primaryOwnerOpenId: String(accessCtx.primaryOwnerOpenId || fileBound.primaryOwnerOpenId || '').trim(),
        primaryOwnerUnionId: String(accessCtx.primaryOwnerUnionId || fileBound.primaryOwnerUnionId || '').trim(),
      };
      if (id) chatContexts.set(id, resolved);
      return resolved;
    }
    const bound = readOrBindPrimaryOwnerIdentity({
      ownerFile,
      configuredOwnerOpenId,
      configuredOwnerUnionId,
    });
    return {
      chatId: id,
      chatType: '',
      senderId: '',
      senderUnionId: '',
      scopeType: '',
      primaryOwnerOpenId: bound.primaryOwnerOpenId,
      primaryOwnerUnionId: bound.primaryOwnerUnionId,
    };
  }

  function accessContextForEvent(event) {
    return buildAccessContext(event, {
      ownerFile,
      configuredOwnerOpenId: config.ownerOpenId ?? process.env.CODEX_FEISHU_OWNER_OPEN_ID ?? '',
      configuredOwnerUnionId: config.ownerUnionId ?? process.env.CODEX_FEISHU_OWNER_UNION_ID ?? '',
    });
  }

  function sources() {
    if (configuredSources) return [source, ...configuredSources];
    const values = [source];
    const managed = path.join(path.dirname(root), 'managed-bots');
    if (!fs.existsSync(managed)) return values;
    for (const dir of fs.readdirSync(managed, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
      const bot = read(path.join(managed, dir.name, 'bot.json'), null);
      if (bot?.engine !== engine || !(isAntigravity ? bot.antigravityHome : bot.claudeHome) || !bot.workspace) continue;
      if (bot.name !== dir.name || !/^[a-zA-Z0-9_-]{1,100}$/.test(bot.name)) continue;
      values.push({ bot: bot.name, home: path.resolve(isAntigravity ? bot.antigravityHome : bot.claudeHome), workspace: path.resolve(bot.workspace),
        stateFile: path.join(instancesRoot, bot.name, 'state', 'sessions.json') });
    }
    return values;
  }
  const knownSources = sources();
  const allowedHomes = new Set(knownSources.map((s) => homeKey(s.home)));
  if (isAntigravity && config.antigravityDesktopGeminiDir) {
    allowedHomes.add(homeKey(config.antigravityDesktopGeminiDir));
  }
  if (!isAntigravity && config.claudeDesktopHome) {
    allowedHomes.add(homeKey(config.claudeDesktopHome));
  }
  function isAllowedHome(home) {
    if (!home) return false;
    const key = homeKey(home);
    if (allowedHomes.has(key)) return true;
    for (const origin of sources()) allowedHomes.add(homeKey(origin.home));
    if (isAntigravity && config.antigravityDesktopGeminiDir) allowedHomes.add(homeKey(config.antigravityDesktopGeminiDir));
    if (!isAntigravity && config.claudeDesktopHome) allowedHomes.add(homeKey(config.claudeDesktopHome));
    return allowedHomes.has(key);
  }
  function readCatalog() {
    const pool = read(catalogFile, { schemaVersion: 2, sessions: {}, deleted: {} });
    if (![1, 2].includes(pool.schemaVersion) || !pool.sessions || Array.isArray(pool.sessions) || !pool.deleted) {
      throw new Error('Claude 共享会话库格式无效，已停止写入');
    }
    pool.schemaVersion = 2;
    return pool;
  }
  function withCatalog(work, afterWrite) {
    const release = lockDirectory(path.join(root, '.catalog.lock'), { bot: config.larkProfile, purpose: 'catalog' }, 2_000);
    try {
      const pool = readCatalog();
      pool.schemaVersion = 2;
      const result = work(pool);
      writeJsonFileAtomicSync(catalogFile, pool);
      afterWrite?.(pool);
      return result;
    } finally { release(); }
  }
  async function withCatalogAsync(work, afterWrite) {
    const release = await lockDirectoryAsync(path.join(root, '.catalog.lock'), { bot: config.larkProfile, purpose: 'catalog' }, 2_000);
    try {
      const pool = readCatalog();
      pool.schemaVersion = 2;
      const result = await work(pool);
      writeJsonFileAtomicSync(catalogFile, pool);
      afterWrite?.(pool);
      return result;
    } finally { release(); }
  }
  function normalized(session, origin = source, scope = null) {
    const base = { ...normalizeSessionData(session) };
    const rawScopeType = String(base.scopeType || session?.scopeType || '').trim();
    const scopeType = rawScopeType || (scope?.chatType ? (scope.chatType === 'p2p' ? 'dm' : 'group') : 'dm');
    const ownerOpenId = String(base.ownerOpenId || session?.ownerOpenId || scope?.senderId || '').trim();
    const ownerUnionId = String(base.ownerUnionId || session?.ownerUnionId || scope?.senderUnionId || '').trim();
    const originChatId = String(base.originChatId || session?.originChatId || scope?.chatId || '').trim();
    return { ...base, engine,
      scopeType,
      ownerOpenId,
      ownerUnionId,
      originChatId,
      [homeField]: session[homeField] || origin.home,
      [workspaceField]: session[workspaceField] || origin.workspace,
      [originField]: session[originField] || origin.bot };
  }
  function nativeKey(s) { return s[nativeField] ? `${homeKey(s[homeField])}\0${s[nativeField]}` : ''; }
  function attach(target, value) {
    for (const key of Object.keys(target)) if (!(key in value)) delete target[key];
    Object.assign(target, value);
    return target;
  }
  function changes(before, after) {
    const delta = {};
    for (const [key, value] of Object.entries(after)) if (!same(before?.[key], value)) delta[key] = value;
    return delta;
  }
  function hasVerifiedCallerScope(accessCtx) {
    return Boolean(accessCtx && accessCtx.chatType && (accessCtx.senderId || accessCtx.senderUnionId));
  }

  function refresh(chat, pool, accessCtx = null) {
    const existing = new Map((chat.sessions || []).map((s) => [s.id, s]));
    const visible = Object.values(pool.sessions)
      .filter((remote) => (accessCtx ? canAccessSession(remote, accessCtx) : true))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0) || a.id.localeCompare(b.id));
    chat.sessions = visible.map((remote) => {
      const item = existing.get(remote.id) || {};
      const baseline = baselines.get(item);
      const dirty = baseline ? changes(baseline, item) : {};
      const value = normalized(remote);
      attach(item, { ...clone(value), ...dirty });
      baselines.set(item, clone(value));
      return item;
    });
    if (!chat.sessions.some((s) => s.id === chat.currentSessionId)) {
      const keepUnverifiedCrossBotSelection = Boolean(
        accessCtx
        && !hasVerifiedCallerScope(accessCtx)
        && chat.currentSessionId
        && pool.sessions[chat.currentSessionId]
        && !pool.deleted?.[chat.currentSessionId],
      );
      if (!keepUnverifiedCrossBotSelection) {
        // The catalog determines visibility, never the chat's selection.
        // Only getSession, /new or an explicit switch can bind a new chat.
        chat.currentSessionId = '';
      }
    }
    return chat;
  }

  // Import bindings only. Native JSONL records and all workspace files stay put.
  withCatalog((pool) => {
    for (const origin of knownSources) {
      const state = read(origin.stateFile, { chats: {} });
      for (const chat of Object.values(state.chats || {})) for (const original of chat.sessions || (chat.id ? [chat] : [])) {
        if (original.engine && original.engine !== engine) continue;
        const item = normalized(original, origin);
        if (pool.deleted[item.id] || (item[homeField] && !allowedHomes.has(homeKey(item[homeField])))) continue;
        const key = nativeKey(item);
        const match = key && Object.values(pool.sessions).find((s) => nativeKey(s) === key);
        if (match || (pool.sessions[item.id] && homeKey(pool.sessions[item.id][homeField]) === homeKey(item[homeField]))) continue;
        if (pool.sessions[item.id]) item.id = crypto.createHash('sha256').update(`${item[homeField]}\0${item.id}`).digest('hex').slice(0, 12);
        pool.sessions[item.id] = item;
      }
    }
  });
  for (const [chatId, chat] of Object.entries(local.chats)) {
    // Older state files stored the bound session itself instead of a list.
    if (!Array.isArray(chat.sessions) && chat.id && !chat.currentSessionId) chat.currentSessionId = chat.id;
    refresh(chat, readCatalog(), resolveAccessContext(chatId));
  }

  function applyLocalSessionsToCatalog(current) {
    for (const chat of Object.values(local.chats)) for (const item of chat.sessions || []) {
      if (current.deleted[item.id]) continue;
      const baseline = baselines.get(item);
      const value = normalized(item);
      if (!current.sessions[item.id]) current.sessions[item.id] = value;
      else if (baseline) {
        const delta = changes(baseline, value);
        const allowHomeBind = (!current.sessions[item.id][nativeField] || delta[nativeField] === '')
          && delta[homeField]
          && isAllowedHome(delta[homeField]);
        // Ownership and access-control scope are fixed at creation; selecting a session never migrates them.
        for (const key of ['id', 'scopeType', 'ownerOpenId', 'ownerUnionId', 'originChatId', workspaceField, originField]) delete delta[key];
        if (!allowHomeBind) delete delta[homeField];
        Object.assign(current.sessions[item.id], delta);
      }
    }
    return current;
  }
  function persistLocal(pool) {
    for (const [chatId, chat] of Object.entries(local.chats)) {
      refresh(chat, pool, chatContexts.get(chatId) || resolveAccessContext(chatId));
    }
    writeJsonFileAtomicSync(sessionsPath, local);
  }
  // Keep per-Bot snapshots under the same lock as the catalog. Otherwise an
  // earlier save can put a deleted conversation back into a sibling's cache.
  function saveSessions() {
    withCatalog(applyLocalSessionsToCatalog, persistLocal);
  }
  async function saveSessionsAsync() {
    await withCatalogAsync(applyLocalSessionsToCatalog, persistLocal);
  }
  function getChatState(chatId, accessCtx = null) {
    const chat = local.chats[chatId] ||= { currentSessionId: '', sessions: [] };
    const ctx = resolveAccessContext(chatId, accessCtx);
    return refresh(chat, readCatalog(), ctx);
  }
  function getSession(chatId, accessCtx = null) {
    const ctx = resolveAccessContext(chatId, accessCtx);
    // A background lookup without an authenticated event must neither reveal
    // a cross-Bot selection nor overwrite it with a new conversation.
    const selected = local.chats[chatId]?.currentSessionId;
    if (selected && !hasVerifiedCallerScope(ctx)) {
      const bound = readCatalog().sessions[selected];
      if (bound && !canAccessSession(bound, ctx)) {
        throw Object.assign(new Error('请在原聊天中核对身份后继续，已保留当前会话。'),
          { code: 'SESSION_SCOPE_REQUIRED', userFacing: true });
      }
    }
    const chat = getChatState(chatId, ctx);
    let current = chat.sessions.find((s) => s.id === chat.currentSessionId);
    if (!current) {
      current = normalized(createSessionData('默认会话'), source, ctx);
      chat.sessions.unshift(current); chat.currentSessionId = current.id; saveSessions();
    }
    return current;
  }
  function resetSession(chatId, title = '新会话', accessCtx = null) {
    const ctx = resolveAccessContext(chatId, accessCtx);
    const chat = getChatState(chatId, ctx);
    const current = normalized(createSessionData(title || '新会话'), source, ctx);
    chat.sessions.unshift(current); chat.currentSessionId = current.id; saveSessions();
    return current;
  }
  function sessionHome(session) {
    const home = path.resolve(session[homeField] || configuredHome);
    if (!isAllowedHome(home)) throw new Error(`共享会话的原生 Home 不属于已配置 ${label} Bot`);
    return home;
  }
  function bindNativeSession(chatId, seed = {}, accessCtx = null) {
    const ctx = resolveAccessContext(chatId, accessCtx);
    const chat = getChatState(chatId, ctx);
    const nativeId = String(seed[nativeField] || '').trim();
    const targetHome = path.resolve(seed[homeField] || configuredHome);
    if (targetHome && !isAllowedHome(targetHome)) {
      throw new Error(`目标原生会话 Home 未受信任：${targetHome}`);
    }
    if (nativeId) {
      const existing = chat.sessions.find((item) => item[nativeField] === nativeId);
      if (existing) {
        chat.currentSessionId = existing.id;
        saveSessions();
        return existing;
      }
    }
    const base = createSessionData(seed.title || `原生 ${label} 会话`);
    const merged = normalized({
      ...base,
      ...seed,
      id: base.id,
      [homeField]: targetHome,
      [workspaceField]: path.resolve(seed[workspaceField] || config.workspace),
      [originField]: seed[originField] || source.bot,
    }, source, ctx);
    chat.sessions.unshift(merged);
    chat.currentSessionId = merged.id;
    saveSessions();
    return chat.sessions.find((item) => item.id === merged.id) || merged;
  }
  function busy(session, { ignoreDeleteLease = false } = {}) {
    const directory = path.join(root, 'leases', session.id);
    const lease = read(path.join(directory, 'owner.json'), null);
    if (lease && alive(lease.pid) && !(ignoreDeleteLease && lease.pid === process.pid && lease.purpose === 'delete')) return lease;
    // During idle rollout an old Bridge can still be running without a lease.
    if (fs.existsSync(instancesRoot)) for (const entry of fs.readdirSync(instancesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const state = path.join(instancesRoot, entry.name, 'state');
      if (path.resolve(state) === path.resolve(config.stateDir)) continue;
      const bridge = read(path.join(state, 'bridge.lock.json'), null);
      if (!bridge || !alive(bridge.pid)) continue;
      const runs = read(path.join(state, 'active-runs.json'), { runs: {} });
      if (Object.values(runs.runs || {}).some((r) => r && (r.sessionId === session.id || (session[nativeField] && r.threadId === session[nativeField])))) return { bot: entry.name, pid: bridge.pid, purpose: 'run' };
    }
    return null;
  }
  function assertIdle(session, options) {
    const owner = busy(session, options);
    if (owner) throw new Error(`该共享会话正在 ${owner.bot || '其他 Bot'} 中运行，请等待任务结束或在该 Bot 中 /stop。`);
  }
  function leaseOwner(session, purpose) {
    const owner = { bot: config.larkProfile, purpose };
    // Card repair consumes active-runs.json on the first restart. Preserve the
    // exact desktop binding in the run lease until a new owner acquires it.
    if (isAntigravity && purpose === 'run' && session.antigravityAppDataDir === 'antigravity' && session[nativeField]) {
      owner.antigravitySessionId = session[nativeField];
    }
    return owner;
  }
  function acquire(session, purpose = 'run') {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(session.id)) throw new Error('共享会话 ID 无效');
    assertIdle(session);
    const release = lockDirectory(path.join(root, 'leases', session.id), leaseOwner(session, purpose));
    try {
      const current = readCatalog().sessions[session.id];
      if (!current || current[nativeField] !== session[nativeField]) throw new Error('共享会话已变化，请重新 /list 并选择会话');
      return release;
    } catch (error) { release(); throw error; }
  }
  function acquireMany(items) {
    const releases = [];
    try {
      for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
        const current = readCatalog().sessions[item.id];
        if (!current) throw new Error('共享会话已删除，请重新 /list');
        releases.push(acquire(current, 'delete'));
      }
      return () => { for (const release of releases.reverse()) release(); };
    } catch (error) { for (const release of releases.reverse()) release(); throw error; }
  }
  async function acquireAsync(session, purpose = 'run') {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(session.id)) throw new Error('共享会话 ID 无效');
    assertIdle(session);
    const release = await lockDirectoryAsync(path.join(root, 'leases', session.id), leaseOwner(session, purpose), 0);
    try {
      const current = readCatalog().sessions[session.id];
      if (!current || current[nativeField] !== session[nativeField]) throw new Error('共享会话已变化，请重新 /list 并选择会话');
      return release;
    } catch (error) { release(); throw error; }
  }
  async function acquireManyAsync(items) {
    const releases = [];
    try {
      for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
        const current = readCatalog().sessions[item.id];
        if (!current) throw new Error('共享会话已删除，请重新 /list');
        releases.push(await acquireAsync(current, 'delete'));
      }
      return () => { for (const release of releases.reverse()) release(); };
    } catch (error) { for (const release of releases.reverse()) release(); throw error; }
  }
  function planCacheRemoval(ids, pool, legacy = null) {
    const changes = [];
    const seen = new Set();
    for (const origin of sources()) {
      if (!origin.stateFile) continue;
      const target = path.resolve(origin.stateFile);
      const key = homeKey(target);
      if (seen.has(key) || !fs.existsSync(target)) continue;
      seen.add(key);
      if (fs.lstatSync(target).isSymbolicLink() || homeKey(fs.realpathSync(target)) !== key) {
        throw new Error('共享会话缓存路径包含链接，已停止清理。');
      }
      const data = read(target);
      if (!data?.chats || typeof data.chats !== 'object') throw new Error('共享会话缓存损坏，无法确认删除范围。');
      let changed = false;
      for (const chat of Object.values(data.chats)) {
        if (!Array.isArray(chat?.sessions)) continue;
        const kept = chat.sessions.filter((item) => {
          const owner = pool.sessions[item.id];
          if (!ids.has(item.id) || (item.engine && item.engine !== engine)) return true;
          if (legacy) {
            // Only already-deleted records from this owner's DM are eligible.
            if (owner || !Object.hasOwn(pool.deleted, item.id) || !canAccessSession(item, legacy.ctx)) return true;
            if (!/^[a-zA-Z0-9_-]{1,100}$/.test(item.id)) return true;
            assertIdle(item);
            legacy.rows.push({ id: item.id, digest: crypto.createHash('sha256').update(key + JSON.stringify(item)).digest('hex') });
          } else if (!owner) return true;
          if (item.originChatId && owner?.originChatId && item.originChatId !== owner.originChatId) return true;
          if (item.ownerUnionId && owner?.ownerUnionId && item.ownerUnionId !== owner.ownerUnionId) return true;
          changed = true;
          if (chat.currentSessionId === item.id) chat.currentSessionId = '';
          return false;
        });
        chat.sessions = kept;
      }
      if (changed) changes.push({ target, data });
    }
    return changes;
  }

  function deletedCacheResidue(ctx, approved = null) {
    if (!isOwnerDmContext(ctx)) throw new Error('仅允许主用户私聊核对已删除缓存。');
    const inspect = (pool) => {
      const rows = [];
      const changes = planCacheRemoval(new Set(Object.keys(pool.deleted)), pool, { ctx, rows });
      rows.sort((a, b) => a.digest.localeCompare(b.digest));
      if (approved) {
        requireSamePlan(approved, rows);
        for (const { target, data } of changes) writeJsonFileAtomicSync(target, data);
        const rest = planCacheRemoval(new Set(Object.keys(pool.deleted)), pool, { ctx, rows: [] });
        if (rest.length) throw new Error('部分 Bot 的缓存未清理，请重新预览。');
      }
      return rows;
    };
    if (!approved) return inspect(readCatalog());
    return withCatalog(inspect);
  }

  // Separate owner-only preview. These never-started caches have no durable
  // deletion marker and must never expand the scope of /delete residue.
  function emptyNativeCache(ctx, approved = null) {
    if (!isOwnerDmContext(ctx)) throw new Error('仅允许主用户私聊核对空缓存。');
    const inspect = () => {
      const pool = readCatalog();
      const origins = sources();
      const protectedIds = new Set();
      const collect = (items) => {
        for (const session of items) {
          for (const ref of nativeRefs(session, engine)) protectedIds.add(ref.nativeId.toLowerCase());
        }
      };
      collect(Object.values(pool.sessions));
      const leases = path.join(root, 'leases');
      if (fs.existsSync(leases) && fs.readdirSync(leases).length) throw new Error('有共享任务占用，请稍后核对空缓存。');
      const seen = new Set();
      for (const { stateFile } of origins) {
        if (!stateFile || seen.has(homeKey(stateFile))) continue;
        seen.add(homeKey(stateFile));
        const jobs = path.join(path.dirname(stateFile), 'active-runs.json');
        for (const file of [stateFile, jobs]) {
          const st = fs.lstatSync(file, { throwIfNoEntry: false });
          if (st && (!st.isFile() || st.isSymbolicLink() || homeKey(fs.realpathSync(file)) !== homeKey(file))) {
            throw new Error('会话状态路径异常，已保留缓存。');
          }
        }
        const runs = read(jobs, { runs: {} })?.runs;
        if (!runs || typeof runs !== 'object' || Array.isArray(runs) || Object.keys(runs).length) {
          throw new Error('有 Bot 正在运行或状态不明，请稍后核对空缓存。');
        }
        const chats = read(stateFile, { chats: {} })?.chats;
        if (!chats || typeof chats !== 'object' || Array.isArray(chats)) throw new Error('会话缓存异常，已停止清理。');
        for (const chat of Object.values(chats)) collect(chat.sessions || []);
      }
      for (const chat of Object.values(local.chats)) collect(chat.sessions || []);
      const dataRoot = path.dirname(root);
      const desktop = isAntigravity ? config.antigravityDesktopGeminiDir : config.claudeDesktopHome;
      const safe = (home) => fs.existsSync(home) && !fs.lstatSync(home).isSymbolicLink() &&
        homeKey(fs.realpathSync(home)) === homeKey(home) && (!desktop || homeKey(home) !== homeKey(desktop));
      if (isAntigravity) {
        const home = path.join(dataRoot, 'antigravity-home');
        if (homeKey(configuredHome) !== homeKey(home) || !safe(home)) {
          if (approved) requireSamePlan(approved, []);
          return [];
        }
        const workspaces = origins.filter((s) => homeKey(s.home) === homeKey(home)).map((s) => s.workspace);
        return emptyCliSummaries({ geminiDir: home, workspaces, protectedIds, approved });
      }
      const rows = [];
      const homes = new Set();
      for (const origin of origins) {
        if (!/^[a-zA-Z0-9_-]{1,100}$/.test(origin.bot)) continue;
        const home = path.join(dataRoot, 'claude-homes', origin.bot);
        if (homeKey(origin.home) !== homeKey(home) || !safe(home) || homes.has(homeKey(home))) continue;
        homes.add(homeKey(home));
        const folder = path.join(home, 'session-env');
        if (!safe(folder)) continue;
        for (const dir of fs.readdirSync(folder, { withFileTypes: true })) {
          const id = dir.name;
          if (!dir.isDirectory() || dir.isSymbolicLink() || protectedIds.has(id.toLowerCase()) ||
              !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) continue;
          const target = path.join(folder, id);
          const files = claudeSessionArtifacts(home, id);
          if (files.length !== 1 || files[0] !== target || fs.readdirSync(target).length) continue;
          rows.push({ id, target, stamp: artifactRevision([target])[0] });
        }
      }
      rows.sort((a, b) => a.target.localeCompare(b.target));
      if (approved) {
        requireSamePlan(approved, rows);
        for (const { target, stamp } of rows) {
          if (!safe(target) || artifactRevision([target])[0] !== stamp) throw new Error('空目录已变化，请重新预览。');
          fs.rmdirSync(target); // Never recursively remove a directory that has gained content.
          if (fs.existsSync(target)) throw new Error('空目录清理未完成，请重新预览。');
        }
      }
      return rows;
    };
    if (!approved) return inspect();
    const release = lockDirectory(path.join(root, '.catalog.lock'), { bot: config.larkProfile, purpose: 'empty-cache' }, 2_000);
    try { return inspect(); } finally { release(); }
  }

  function checkRemoval(pool, ids, ctx, refs) {
    for (const id of ids) {
      const current = pool.sessions[id];
      if (!current || !canAccessSession(current, ctx)) throw new Error('无权删除不属于当前作用域的会话或会话已删除');
    }
    assertExclusiveRefs(Object.values(pool.sessions).filter((s) => !ids.has(s.id)), engine, refs);
  }
  function checkDeleteScope(ids, accessCtx, refs) {
    checkRemoval(readCatalog(), new Set(ids), resolveAccessContext(accessCtx?.chatId || '', accessCtx), refs);
  }
  function removal(ids, accessCtx, { refs = [], commit } = {}) {
    const ctx = resolveAccessContext(accessCtx?.chatId || accessCtx?.chat_id || '', accessCtx);
    const selected = new Set(ids);
    return (pool) => {
      checkRemoval(pool, selected, ctx, refs);
      const changes = selected.size ? planCacheRemoval(selected, pool) : [];
      // The synchronous callback rechecks the snapshot after acquiring the
      // catalog lock. Leave the bindings available for retry on any error.
      commit?.();
      for (const { target, data } of changes) writeJsonFileAtomicSync(target, data);
      for (const id of selected) { delete pool.sessions[id]; pool.deleted[id] = Date.now(); }
    };
  }
  function remove(ids, accessCtx = null, options) {
    withCatalog(removal(ids, accessCtx, options));
  }
  async function removeAsync(ids, accessCtx = null, options) {
    await withCatalogAsync(removal(ids, accessCtx, options));
  }
  return {
    sessions: local, getChatState, getSession, resetSession, saveSessions, saveSessionsAsync,
    shared: {
      catalogFile, ownerFile, accessContextForEvent, sessionHome, bindNativeSession,
      withCatalog, withCatalogAsync, saveSessionsAsync,
      acquire, acquireAsync, acquireMany, acquireManyAsync,
      assertIdle, busy, checkDeleteScope, deletedCacheResidue, emptyNativeCache, remove, removeAsync,
    },
  };
}
