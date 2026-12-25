import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { requireSamePlan } from '../sessions/delete-plan.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

function parseTimestamp(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  const normalized = text
    .replace(' ', 'T')
    .replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

export function decodeWorkspaceUri(rawUris) {
  const text = String(rawUris || '').trim();
  if (!text) return '';
  let candidates = [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) candidates = parsed.map((item) => String(item || '').trim()).filter(Boolean);
    } catch {}
  }
  if (!candidates.length) {
    candidates = text.split(/[\r\n,;]+/).map((item) => item.trim()).filter(Boolean);
  }
  for (const candidate of candidates) {
    if (/^file:\/\//i.test(candidate)) {
      try {
        return fileURLToPath(candidate);
      } catch {}
    }
    if (path.isAbsolute(candidate)) return candidate;
  }
  return '';
}

function isStatusRunning(status) {
  return /^(?:cascade_run_status_)?running$/i.test(String(status || '').trim());
}

function hasConversationStoreFile(baseDir, conversationId) {
  const convDir = path.join(baseDir, 'conversations');
  return fs.existsSync(path.join(convDir, `${conversationId}.db`))
    || fs.existsSync(path.join(convDir, `${conversationId}.pb`));
}

export function listAntigravityNativeConversations({ geminiDir, appDataDir = 'antigravity', limit = 100 } = {}) {
  if (!geminiDir) return [];
  const resolvedDir = path.resolve(geminiDir);
  const baseDir = path.join(resolvedDir, appDataDir);
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return [];
  const hasConversationsDir = fs.existsSync(path.join(baseDir, 'conversations'));
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000;');
    const rows = db.prepare(`
      SELECT conversation_id, title, preview, step_count, last_modified_time,
             workspace_uris, status, not_fully_idle, killed, parent_conversation_id, app_data_dir
      FROM conversation_summaries
      WHERE coalesce(killed, 0) = 0
        AND coalesce(parent_conversation_id, '') = ''
      ORDER BY last_modified_time DESC
      LIMIT ?
    `).all(limit === Infinity ? -1 : Math.max(1, Math.floor(Number(limit) || 100)));
    return rows
      .filter((row) => row && typeof row.conversation_id === 'string' && row.conversation_id.trim())
      .filter((row) => (appDataDir === 'antigravity' && !hasConversationsDir) || hasConversationStoreFile(baseDir, row.conversation_id.trim()))
      .filter((row) => !(
        Number(row.step_count || 0) === 0
        && !String(row.title || '').trim()
        && !String(row.preview || '').trim()
        && parseTimestamp(row.last_modified_time) <= 0
      ))
      .map((row) => {
        const status = String(row.status || '').trim();
        const notFullyIdle = Boolean(Number(row.not_fully_idle));
        const running = status ? isStatusRunning(status) : notFullyIdle;
        return {
          conversationId: row.conversation_id.trim(),
          title: String(row.title || '').trim() || String(row.preview || '').trim().slice(0, 80) || row.conversation_id.slice(0, 8),
          cwd: decodeWorkspaceUri(row.workspace_uris),
          updatedAt: parseTimestamp(row.last_modified_time),
          running,
          notFullyIdle,
          stepCount: Number(row.step_count || 0),
          status,
          geminiDir: resolvedDir,
          appDataDir: String(row.app_data_dir || appDataDir).trim() || appDataDir,
        };
      });
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch {}
  }
}

const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CHECKPOINT_CACHE_LIMIT = 64;
const CHECKPOINT_SCAN_CHUNK_BYTES = 256 * 1024;
const CHECKPOINT_NEEDLE_UPPER = Buffer.from('CHECKPOINT');
const CHECKPOINT_NEEDLE_LOWER = Buffer.from('checkpoint');
const checkpointCache = new Map();

function extractCheckpointTimestampFromLine(lineBuf, fallbackMs = 0) {
  if (!lineBuf || !lineBuf.length) return null;
  if (!lineBuf.includes(CHECKPOINT_NEEDLE_UPPER) && !lineBuf.includes(CHECKPOINT_NEEDLE_LOWER)) return null;
  const text = lineBuf.toString('utf8').trim();
  if (!text || text[0] !== '{') return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (String(parsed?.type || '').trim().toUpperCase() !== 'CHECKPOINT') return null;
  const status = String(parsed?.status || '').trim();
  if (status && /^(?:error|failed|cancelled|canceled)$/i.test(status)) return null;
  const ts = parseTimestamp(parsed.created_at || parsed.createdAt || parsed.timestamp);
  if (ts > 0) return ts;
  return fallbackMs > 0 ? fallbackMs : null;
}

export function getAntigravityLastCompactedAt({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  const id = String(conversationId || '').trim();
  if (!geminiDir || !id || !UUID_RE.test(id)) return null;
  const transcriptPath = path.join(path.resolve(geminiDir), appDataDir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  let stat;
  try {
    stat = fs.statSync(transcriptPath);
  } catch {
    checkpointCache.delete(transcriptPath);
    return null;
  }
  if (!stat.isFile() || stat.size <= 0) return null;
  const cached = checkpointCache.get(transcriptPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.compactedAt;
  }

  // Incremental tail scan when file grew monotonically: only read newly appended bytes
  // (plus a 4 KB overlap safety margin) instead of rescanning a 10-50 MB uncompacted
  // transcript all the way back to byte 0 on every usage_update event.
  const canIncrementalScan = Boolean(cached && cached.size > 0 && stat.size > cached.size);
  const stopPos = canIncrementalScan ? Math.max(0, cached.size - 4096) : 0;

  let compactedAt = null;
  let fd;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    let pos = stat.size;
    let carry = Buffer.alloc(0);
    const fallbackMs = Math.round(stat.mtimeMs || 0);
    while (pos > stopPos && compactedAt === null) {
      const readLen = Math.min(CHECKPOINT_SCAN_CHUNK_BYTES, pos - stopPos);
      pos -= readLen;
      const chunk = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, chunk, 0, readLen, pos);
      const activeChunk = bytesRead === readLen ? chunk : chunk.subarray(0, bytesRead);
      const combined = carry.length ? Buffer.concat([activeChunk, carry]) : activeChunk;
      let lineEnd = combined.length;
      for (let i = combined.length - 1; i >= 0; i -= 1) {
        if (combined[i] === 0x0a) {
          const ts = extractCheckpointTimestampFromLine(combined.subarray(i + 1, lineEnd), fallbackMs);
          if (ts) {
            compactedAt = ts;
            break;
          }
          lineEnd = i;
        }
      }
      if (compactedAt !== null) break;
      if (pos === 0) {
        const ts = extractCheckpointTimestampFromLine(combined.subarray(0, lineEnd), fallbackMs);
        if (ts) compactedAt = ts;
      } else if (pos > stopPos) {
        carry = Buffer.from(combined.subarray(0, lineEnd));
      }
    }
    if (compactedAt === null && canIncrementalScan) {
      compactedAt = cached.compactedAt;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  if (checkpointCache.size >= CHECKPOINT_CACHE_LIMIT) {
    const oldestKey = checkpointCache.keys().next().value;
    if (oldestKey) checkpointCache.delete(oldestKey);
  }
  checkpointCache.set(transcriptPath, { size: stat.size, mtimeMs: stat.mtimeMs, compactedAt });
  return compactedAt;
}

function isInsideRoot(root, target) {
  const rel = path.relative(root, target);
  return Boolean(rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function getAntigravityConversationState({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  const empty = { exists: false, status: '', running: false, notFullyIdle: false, stepCount: 0, updatedAt: 0 };
  if (!geminiDir || !conversationId) return empty;
  const dbPath = path.join(path.resolve(geminiDir), appDataDir, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return empty;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 2000;');
    const row = db.prepare(
      'SELECT status, not_fully_idle, step_count, last_modified_time FROM conversation_summaries WHERE conversation_id = ? LIMIT 1',
    ).get(String(conversationId));
    if (!row) return empty;
    const status = String(row.status || '').trim();
    const notFullyIdle = Boolean(Number(row.not_fully_idle));
    // Antigravity writes status=CASCADE_RUN_STATUS_IDLE with not_fully_idle=1 when a turn ends with
    // uncollected background tasks; treating IDLE+not_fully_idle as "busy" permanently deadlocks a
    // conversation after the ACP worker exits. Only an explicit RUNNING status counts as busy.
    const running = status ? isStatusRunning(status) : notFullyIdle;
    return {
      exists: true,
      status,
      running,
      notFullyIdle,
      stepCount: Number(row.step_count || 0),
      updatedAt: parseTimestamp(row.last_modified_time),
    };
  } catch {
    return empty;
  } finally {
    try { db?.close(); } catch {}
  }
}

export function getAntigravityConversationStamp({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  const id = String(conversationId || '').trim();
  if (!geminiDir || !appDataDir || !id || /[\\/]/.test(id) || id === '.' || id === '..') return '';
  const baseDir = path.join(path.resolve(geminiDir), appDataDir);
  // Modern Antigravity stores conversations in SQLite WAL mode (`conversations/<id>.db`),
  // whose `.db` mtime is bumped ~30s after every idle turn by an automatic WAL checkpoint
  // without any new user/assistant turn. Track `transcript.jsonl` first so real external
  // IDE/CLI turns invalidate immediately while idle WAL checkpoints never evict warm workers.
  const transcriptPath = path.join(baseDir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.isFile()) return `transcript:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {}
  // Legacy non-WAL protobuf conversation files (`conversations/<id>.pb`).
  const pbPath = path.join(baseDir, 'conversations', `${id}.pb`);
  try {
    const stat = fs.statSync(pbPath);
    if (stat.isFile()) return `pb:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {}
  // Fallback to `conversation_summaries.db` (also unaffected by per-conversation `.db` WAL checkpoints).
  const state = getAntigravityConversationState({ geminiDir, appDataDir, conversationId: id });
  if (state.exists) return `summary:${state.stepCount}:${state.updatedAt}`;
  return '';
}

export function isAntigravityConversationBusy({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  return getAntigravityConversationState({ geminiDir, appDataDir, conversationId }).running;
}

// Only used on a failed desktop resume after a Bridge crash. A quiet or slow
// worker is still a writer. Unknown process state must keep the busy guard.
async function noNativeWriters(command) {
  const win = process.platform === 'win32';
  const { stdout } = await promisify(execFile)(
    win ? 'powershell.exe' : 'ps',
    win ? ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; (Get-Process).ProcessName"]
      : ['-A', '-o', 'comm='],
    { timeout: 5000, windowsHide: true },
  );
  const names = stdout.trim().split(/\r?\n/).map((name) => path.basename(name.trim()).toLowerCase());
  const cli = path.basename(command || 'agy').toLowerCase().replace(/\.exe$/, '');
  return names.length > 1 && !names.some((name) =>
    /^(?:antigravity|language_server|agy(?:$|[.-]))/.test(name) || name.replace(/\.exe$/, '') === cli);
}

// Return the acquired release function to the caller. Never repair on list,
// switch or delete, or on the basis of a timestamp alone.
export async function recoverInterruptedDesktopRun({
  config, session, target, sharedSessions, run, startedAtMs, log, writersAbsent = noNativeWriters,
}) {
  const id = session.antigravitySessionId;
  if (!sharedSessions?.acquireAsync
    || !config.antigravitySharedSessionsRoot || !config.larkProfile
    || !/^[a-zA-Z0-9_-]{1,100}$/.test(session.id) || !UUID_RE.test(id)
    || target.appDataDir !== 'antigravity' || !config.antigravityDesktopGeminiDir
    || path.resolve(target.geminiDir) !== path.resolve(config.antigravityDesktopGeminiDir)) return null;
  let release;
  let db;
  try {
    const ownerFile = path.join(config.antigravitySharedSessionsRoot, 'leases', session.id, 'owner.json');
    const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8').replace(/^\uFEFF/, ''));
    if (owner.purpose !== 'run' || owner.bot !== config.larkProfile
      || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !Number.isSafeInteger(owner.at) || owner.at <= 0) return null;
    if (owner.antigravitySessionId !== undefined) {
      if (owner.antigravitySessionId !== id) return null;
    } else if (!run || run.sessionId !== session.id || owner.pid !== run.bridgePid
      || !(run.startedAt > 0 && owner.at >= run.startedAt)) return null;
    try { process.kill(owner.pid, 0); return null; } catch (error) { if (error.code !== 'ESRCH') return null; }
    const base = path.join(target.geminiDir, target.appDataDir);
    const transcript = path.join(base, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    const state = getAntigravityConversationState({ ...target, conversationId: id });
    if (state.status !== 'CASCADE_RUN_STATUS_RUNNING' || !state.notFullyIdle
      || !(owner.at <= state.updatedAt && state.updatedAt < startedAtMs)
      || !hasConversationStoreFile(base, id) || fs.statSync(transcript).mtimeMs >= startedAtMs
      || !(await writersAbsent(config.antigravityCli?.command))) return null;

    // Acquire rechecks the shared catalog binding and other Bots' active runs.
    release = await sharedSessions.acquireAsync(session);
    const dbPath = path.join(base, 'conversation_summaries.db');
    if (!fs.existsSync(dbPath) || fs.statSync(transcript).mtimeMs >= startedAtMs) return null;
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 500; BEGIN IMMEDIATE');
    const row = db.prepare('SELECT last_modified_time FROM conversation_summaries WHERE conversation_id = ?').get(id);
    if (parseTimestamp(row?.last_modified_time) !== state.updatedAt) return null;
    const result = db.prepare(
      "UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE', not_fully_idle=0 " +
      "WHERE conversation_id=? AND app_data_dir='antigravity' AND killed=0 AND parent_conversation_id='' " +
      "AND status='CASCADE_RUN_STATUS_RUNNING' AND not_fully_idle=1 AND step_count=? AND last_modified_time=?",
    ).run(id, state.stepCount, row.last_modified_time);
    if (result.changes !== 1) return null;
    db.exec('COMMIT');
    log?.('INFO', 'recovered interrupted Antigravity conversation', { sessionId: session.id });
    const held = release;
    release = null;
    return held;
  } catch (error) {
    log?.('WARN', 'Antigravity recovery skipped', { sessionId: session.id, code: error.code });
    return null;
  } finally {
    try { db?.close(); } finally { release?.(); }
  }
}

const sidebarProtoCache = new Map();

export function isInAntigravityDesktopSidebar({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  const id = String(conversationId || '').trim();
  if (!geminiDir || !id || appDataDir !== 'antigravity') return false;
  const protoPath = path.join(path.resolve(geminiDir), appDataDir, 'agyhub_summaries_proto.pb');
  let stat;
  try {
    stat = fs.statSync(protoPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      sidebarProtoCache.delete(protoPath);
      return true;
    }
    return true;
  }
  try {
    const cached = sidebarProtoCache.get(protoPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.buf.includes(id);
    }
    const buf = fs.readFileSync(protoPath);
    if (sidebarProtoCache.size >= 8) {
      const oldestKey = sidebarProtoCache.keys().next().value;
      if (oldestKey) sidebarProtoCache.delete(oldestKey);
    }
    sidebarProtoCache.set(protoPath, { mtimeMs: stat.mtimeMs, size: stat.size, buf });
    return buf.includes(id);
  } catch {
    return true;
  }
}

function checkedStore(geminiDir, appDataDir) {
  if (!/^antigravity(?:-cli|-api-[a-zA-Z0-9_.-]+)?$/.test(appDataDir) || !path.isAbsolute(geminiDir)) {
    throw new Error('Antigravity 会话目录无效，已拒绝删除。');
  }
  const base = path.join(geminiDir, appDataDir);
  for (const entry of [geminiDir, base, ...['conversation_summaries.db', 'conversation_summaries.db-wal',
    'conversation_summaries.db-shm', 'conversation_summaries.db-journal'].map((f) => path.join(base, f))]) {
    const st = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (st && (st.isSymbolicLink() || ([geminiDir, base].includes(entry) ? !st.isDirectory() : !st.isFile() || st.nlink !== 1))) {
      throw new Error('Antigravity 会话目录或索引包含链接，已拒绝删除。');
    }
  }
  return base;
}

function assertStoreIdle(db, id) {
  const fields = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map((column) => column.name));
  if (!fields.has('status')) throw new Error('无法核对 Antigravity 会话状态，已拒绝删除。');
  const idle = fields.has('not_fully_idle') ? 'not_fully_idle' : '0 AS not_fully_idle';
  const row = db.prepare(`SELECT status, ${idle} FROM conversation_summaries WHERE conversation_id = ?`).get(id);
  if (row && (row.status ? isStatusRunning(row.status) : Number(row.not_fully_idle))) {
    throw new Error(`对话 ${id.slice(0, 8)} 正在 Antigravity 客户端中运行，请等待结束后再删除。`);
  }
}

export function antigravityNativeArtifacts({ geminiDir, appDataDir = 'antigravity', conversationId } = {}) {
  const id = String(conversationId || '').trim();
  if (!geminiDir || !id || !UUID_RE.test(id)) throw new Error('Antigravity 原生会话 ID 无效，已拒绝删除。');
  const baseDir = checkedStore(geminiDir, appDataDir);
  if (!fs.existsSync(baseDir)) return [];
  const root = fs.realpathSync(baseDir);
  const index = path.join(root, 'conversation_summaries.db');
  if (fs.existsSync(index)) {
    const db = new DatabaseSync(index, { readOnly: true });
    try { assertStoreIdle(db, id); } finally { db.close(); }
  }
  const candidates = [
    path.join(root, 'conversations', `${id}.db`),
    path.join(root, 'conversations', `${id}.db-wal`),
    path.join(root, 'conversations', `${id}.db-shm`),
    path.join(root, 'conversations', `${id}.db-journal`),
    path.join(root, 'conversations', `${id}.pb`),
    path.join(root, 'conversations', `${id}.pb.bak`),
    path.join(root, 'annotations', `${id}.pbtxt`),
    path.join(root, 'annotations', `${id}.pb`),
    path.join(root, 'brain', id),
    path.join(root, 'implicit', `${id}.pb`),
    path.join(root, 'implicit', `${id}.db`),
  ];
  const found = [];
  for (const target of candidates) {
    const parent = path.dirname(target);
    if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Antigravity 会话目录包含链接，已拒绝删除。');
    }
    const st = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink() || !isInsideRoot(root, fs.realpathSync(target)) ||
        (path.basename(parent) === 'brain' ? !st.isDirectory() : !st.isFile())) {
      throw new Error('Antigravity 会话路径或文件类型异常，已拒绝删除。');
    }
    found.push(target);
  }
  return found;
}

function indexSnapshot(db, id) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  const summary = db.prepare('SELECT * FROM conversation_summaries WHERE conversation_id=?').all(id);
  const parents = tables.has('conversation_parents')
    ? db.prepare('SELECT * FROM conversation_parents WHERE conversation_id=? OR parent_id=?').all(id, id) : [];
  const search = tables.has('conversations_fts') ? db.prepare('SELECT * FROM conversations_fts WHERE conversation_id=?').all(id) : [];
  return (summary.length || parents.length || search.length)
    ? createHash('sha256').update(JSON.stringify([summary, parents, search])).digest('hex') : null;
}

export function antigravityIndexRevision({ geminiDir, appDataDir = 'antigravity', conversationId }) {
  const index = path.join(checkedStore(geminiDir, appDataDir), 'conversation_summaries.db');
  if (!fs.existsSync(index)) return null;
  const db = new DatabaseSync(index, { readOnly: true });
  try { return indexSnapshot(db, conversationId); } finally { db.close(); }
}

// Only empty, never-started CLI metadata in the managed Home. No inference
// from missing transcripts alone. Leave the Desktop and binary caches alone.
export function emptyCliSummaries({ geminiDir, workspaces, protectedIds, approved }) {
  const appDataDir = 'antigravity-cli';
  const index = path.join(checkedStore(geminiDir, appDataDir), 'conversation_summaries.db');
  if (!fs.existsSync(index)) {
    if (approved) requireSamePlan(approved, []);
    return [];
  }
  const db = new DatabaseSync(index, { readOnly: !approved });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=600;');
    db.exec(approved ? 'BEGIN IMMEDIATE' : 'BEGIN');
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='conversation_summaries'").get()) {
      throw new Error('无法安全核对本机摘要库，已保留原记录。');
    }
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map((r) => r.name));
    const entries = db.prepare(`SELECT * FROM conversation_summaries s
      WHERE app_data_dir='antigravity-cli' AND status IN ('CASCADE_RUN_STATUS_IDLE','IDLE','idle')
        AND step_count=0 AND not_fully_idle=0 AND killed=0 AND title='' AND preview=''
        AND last_user_input_step_index=-1 AND last_user_input_time LIKE '0001-01-01%'
        AND last_modified_time LIKE '0001-01-01%' AND nesting_depth=0 AND coalesce(parent_conversation_id,'')=''
        AND coalesce(battle_id,'')='' AND coalesce(winning_conversation_id,'')='' AND coalesce(group_id,'')=''
        AND NOT EXISTS(SELECT 1 FROM conversation_summaries c WHERE c.parent_conversation_id=s.conversation_id OR c.winning_conversation_id=s.conversation_id)
      ORDER BY conversation_id`).all();
    const rows = [];
    const files = (id) => antigravityNativeArtifacts({ geminiDir, appDataDir, conversationId: id });
    for (const row of entries) {
      const id = row.conversation_id;
      if (!UUID_RE.test(id) || protectedIds.has(id.toLowerCase())) continue;
      if (tables.has('conversation_parents') && db.prepare('SELECT 1 FROM conversation_parents WHERE conversation_id=? OR parent_id=?').get(id, id)) continue;
      if (tables.has('conversations_fts') && db.prepare('SELECT 1 FROM conversations_fts WHERE conversation_id=?').get(id)) continue;
      const list = JSON.parse(row.workspace_uris);
      if (!Array.isArray(list) || !list.length) continue;
      const paths = list.map((v) => decodeWorkspaceUri(JSON.stringify([v])));
      if (!paths[0] || !workspaces.some((w) => !path.relative(w, paths[0])) ||
          paths.slice(1).some((v) => !v || path.relative(path.join(path.dirname(geminiDir), 'antigravity-tools'), v))) continue;
      if (files(id).length) continue;
      rows.push({ id, digest: createHash('sha256').update(JSON.stringify([geminiDir, row])).digest('hex') });
    }
    if (approved) {
      requireSamePlan(approved, rows);
      for (const { id } of rows) {
        if (files(id).length || db.prepare('DELETE FROM conversation_summaries WHERE conversation_id=?').run(id).changes !== 1 ||
            indexSnapshot(db, id)) throw new Error('空摘要状态已变化，请重新预览。');
      }
    }
    db.exec('COMMIT');
    return rows;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  } finally { db.close(); }
}

export function deleteAntigravityNativeConversation({ geminiDir, appDataDir = 'antigravity', conversationId, indexRevision } = {}) {
  const id = String(conversationId || '').trim();
  if (!geminiDir || !id || !UUID_RE.test(id)) {
    throw new Error(`Antigravity 原生会话 ID 无效，已拒绝删除：${id}`);
  }
  const baseDir = checkedStore(geminiDir, appDataDir);
  if (appDataDir === 'antigravity' && isInAntigravityDesktopSidebar({ geminiDir, appDataDir, conversationId: id })) {
    throw new Error('客户端侧边栏管理的会话仅允许解除飞书关联。');
  }
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const artifacts = antigravityNativeArtifacts({ geminiDir, appDataDir, conversationId: id });
  if (indexRevision && !fs.existsSync(dbPath)) throw new Error('摘要库已变化，请重新预览。');
  const removedPaths = [];
  let db;
  try {
    if (fs.existsSync(dbPath)) {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE;');
      assertStoreIdle(db, id);
      if (indexRevision !== undefined && indexSnapshot(db, id) !== indexRevision) throw new Error('摘要已变化，请重新预览。');
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(id);
      if (tables.has('conversations_fts')) db.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(id);
      if (tables.has('conversation_parents')) {
        db.prepare('DELETE FROM conversation_parents WHERE conversation_id = ? OR parent_id = ?').run(id, id);
      }
      if (indexSnapshot(db, id)) throw new Error('原生摘要或搜索索引仍有残留。');
    }
    for (const target of artifacts) {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      if (fs.existsSync(target)) throw new Error('本地会话文件仍被占用。');
      removedPaths.push(target);
    }
    db?.exec('COMMIT;');
  } catch (error) {
    try { db?.exec('ROLLBACK;'); } catch {}
    throw new Error(`清理 Antigravity 会话 ${id.slice(0, 8)} 未完成，请核对文件占用后重新预览。${error?.code || error.message}`);
  } finally {
    try { db?.close(); } catch {}
  }
  const target = { geminiDir, appDataDir, conversationId: id };
  if (antigravityIndexRevision(target) || antigravityNativeArtifacts(target).length) throw new Error('原生记录清理未完成，请重新预览。');
  return { deleted: true, conversationId: id, removedPaths };
}
