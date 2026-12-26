import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createCommandRouter } from '../src/commands/router.mjs';
import { createCodexSidebarSync } from '../src/codex/sidebar-sync.mjs';
import { createCodexRunner } from '../src/codex/runner.mjs';
import { deleteCodexThreadRows } from '../src/codex/sqlite-store.mjs';
import { createSessionInventory } from '../src/sessions/inventory.mjs';
import { runCardButtonElements } from '../src/feishu/cards/run-card-buttons.mjs';
import { classifyCodexFailure, failureShortText } from '../src/logging/errors.mjs';
import { sideFailure, sideNotice } from '../src/commands/side-failure.mjs';
import { planCodexDeletion } from '../src/codex/deletion-plan.mjs';
import { appendNativeLineage } from '../src/providers/context-handoff.mjs';
import { nativeRefs } from '../src/sessions/delete-plan.mjs';
import { parseDeleteSelectionSpec } from '../src/sessions/delete-selection.mjs';
import { createAntigravityBridge } from '../src/antigravity/bridge-runner.mjs';
import { antigravityNativeArtifacts } from '../src/antigravity/native-sessions.mjs';
import { buildSyntheticEvent } from '../src/runtime/synthetic-events.mjs';

const uuid = () => crypto.randomUUID();
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
function rollout(file, id, extra = {}) {
  const head = JSON.stringify({ type: 'session_meta', payload: { id, history_mode: 'paginated', ...extra } }) + '\n';
  fs.writeFileSync(file, file.endsWith('.zst') ? zlib.zstdCompressSync(Buffer.from(head)) : head);
}
const handoff = '[跨渠道会话上下文承接]\n本飞书会话刚从渠道 A 切换至 B。';
const event = { chat_id: 'dm', chat_type: 'p2p', sender_id: 'owner', message_id: 'preview1' };
const owner = { chatId: 'dm', chatType: 'p2p', senderId: 'owner', primaryOwnerOpenId: 'owner' };

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-delete-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function sql(file, work) {
  const db = new DatabaseSync(file);
  try { return work(db); } finally { db.close(); }
}

function fixture(t) {
  const root = temp(t);
  const home = path.join(root, 'home');
  const stateDir = path.join(root, 'instance', 'state');
  const workspace = path.join(root, 'workspace');
  for (const dir of [stateDir, workspace, path.join(home, 'sessions'), path.join(home, 'archived_sessions')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = path.join(home, 'state_5.sqlite');
  const history = path.join(home, 'thread_history_1.sqlite');
  const index = path.join(home, 'session_index.jsonl');
  const globalState = path.join(home, '.codex-global-state.json');
  const tombstones = path.join(home, '.codex-feishu-deleted-threads.json');
  const ids = [uuid(), uuid(), uuid()];
  const [previous, current, outside] = ids;
  const logs = ids.map((id, i) => path.join(home, i === 0 ? 'archived_sessions' : 'sessions', 'rollout-fixture-' + id + '.jsonl'));
  logs.forEach((file, i) => rollout(file, ids[i]));
  sql(db, (conn) => {
    conn.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, cwd TEXT, archived INTEGER, rollout_path TEXT); CREATE TABLE thread_read_receipts (thread_id TEXT);");
    ids.forEach((id, i) => {
      conn.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(id, handoff, workspace, i === 0 ? 1 : 0, logs[i]);
      conn.prepare('INSERT INTO thread_read_receipts VALUES(?)').run(id);
    });
  });
  sql(history, (conn) => {
    for (const name of ['thread_items', 'thread_turns', 'thread_realtime_items', 'thread_history_projection_state']) {
      conn.exec('CREATE TABLE ' + name + ' (thread_id TEXT, item_json TEXT)');
      for (const id of ids) conn.prepare('INSERT INTO ' + name + ' VALUES(?,?)').run(id, 'test');
    }
  });
  write(globalState, { 'projectless-thread-ids': ids, 'electron-owner-value:thread-workspace-root-hints:test': Object.fromEntries(ids.map((id) => [id, 'root'])) });
  fs.writeFileSync(index, ids.map((id) => JSON.stringify({ id, thread_name: handoff })).join('\n') + '\n');
  const active = new Map();
  const replies = [];
  const s = { id: '12345678', title: '实验记录', engine: 'codex', codexThreadId: current,
    codexThreadLineage: [{ threadId: previous }, { threadId: current }], messages: [] };
  const chat = { currentSessionId: s.id, sessions: [s] };
  const CONFIG = { stateDir, workspace, codexHome: home, engine: 'codex', syncSidebar: true, deleteConfirmTtlMs: 300_000 };
  const deps = {
    CONFIG, sessions: { chats: { dm: chat } }, activeCodexJobs: active, pendingDeleteConfirmations: new Map(),
    codexStateDbPath: db, codexSessionIndexPath: index, codexGlobalStatePath: globalState,
    deletedThreadsFileName: path.basename(tombstones), codexSidebarLockPath: path.join(home, 'lock'),
    log() {}, saveSessions() {}, delay: async () => {}, sessionListDate: () => '', formatTime: () => '',
    recordChatScope: (_chatId, e) => ({ ...owner, senderId: e.sender_id }), isOwnerDm: () => true,
    threadListStatusText: () => '正常', threadListGroup: () => 'normal', threadSourcesText: () => 'fixture',
    codexThreadLink: (id) => id, cleanCodexThreadTitle: (title) => title || '', codexThreadTime: () => 0,
    threadListGroupTitle: () => '正常', syncChatSessionsWithCodex: async () => {},
    listChatSessionsSynced: async () => chat.sessions.map((session) => ({ ...session, _sourceChatId: 'dm', _codexOnly: false })),
    findSessionEntry: async (_chatId, id) => ({ entry: (await deps.listChatSessionsSynced()).find((row) => row.id === id), index: 1 }),
    sendText: async (_id, text) => replies.push(text), sendMarkdown: async (_id, text) => replies.push(text),
  };
  Object.assign(deps, createCodexSidebarSync(deps));
  deps.registeredCodexHomeRegistry = () => ({ instances: [{ stateDir, codexHome: home }], stateDirs: [stateDir] });
  const router = createCommandRouter(deps);
  const send = async (name, rest, extra = {}) => {
    await router.handleCommand({ ...event, ...extra }, { name, rest });
    return replies.at(-1);
  };
  return { root, home, stateDir, db, history, index, globalState, tombstones, previous, current, outside, logs, s, chat, active, deps, send };
}

function desktopFixture(f) {
  const folder = path.join(f.home, 'sqlite');
  fs.mkdirSync(folder);
  const db = path.join(folder, 'codex.db');
  sql(db, (cx) => {
    cx.exec(`CREATE TABLE local_thread_catalog_hosts(host_id TEXT PRIMARY KEY, host_kind TEXT);
      INSERT INTO local_thread_catalog_hosts VALUES('local','local'),('chatgpt','chatgpt');
      CREATE TABLE local_thread_catalog(host_id TEXT, thread_id TEXT, display_title TEXT, observation_sequence INTEGER,
        missing_candidate INTEGER, pending_observed_title INTEGER, originator TEXT, PRIMARY KEY(host_id,thread_id));
      CREATE TABLE local_thread_catalog_metadata(id INTEGER PRIMARY KEY,catalog_revision INTEGER);
      INSERT INTO local_thread_catalog_metadata VALUES(1,0);
      CREATE TABLE local_thread_catalog_sync_state(host_id TEXT PRIMARY KEY,observation_sequence INTEGER);
      INSERT INTO local_thread_catalog_sync_state VALUES('local',10);
      CREATE TABLE active_chat_turns(thread_id TEXT);
      CREATE TABLE local_thread_catalog_scan_checkpoints(host_id TEXT PRIMARY KEY);`);
  });
  const insert = (id, host = 'local') => sql(db, (cx) => cx.prepare(
    "INSERT INTO local_thread_catalog VALUES(?,?,?,3,0,0,'codex-feishu-bridge')").run(host, id, handoff));
  for (const id of [f.previous, f.current, f.outside]) insert(id);
  insert(f.current, 'chatgpt');
  const row = (id, host = 'local') => sql(db, (cx) => cx.prepare(
    'SELECT * FROM local_thread_catalog WHERE host_id=? AND thread_id=?').get(host, id));
  const revision = () => sql(db, (cx) => cx.prepare('SELECT catalog_revision FROM local_thread_catalog_metadata').get().catalog_revision);
  return { db, row, revision, insert };
}

test('H72-01 remove only the selected local settings hints, preserving remote, permissions and unrelated IDs in the same array', async (t) => {
  const f = fixture(t);
  const settings = path.join(f.home, '.codex-global-state.sqlite');
  const local = 'local:' + 'a'.repeat(64);
  const ids = [f.previous, f.current, f.outside];
  const rootKey = 'electron-owner-value:thread-workspace-root-hints:profile';
  const read = (key, scope = 'global') => sql(settings, (db) =>
    JSON.parse(db.prepare('SELECT value FROM settings WHERE scope=? AND key=?').get(scope, key).value));
  sql(settings, (db) => {
    db.exec('CREATE TABLE settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key)) WITHOUT ROWID');
    const add = (key, obj, scope = 'global') => db.prepare('INSERT INTO settings VALUES(?,?,?)').run(scope, key, JSON.stringify(obj));
    add('projectless-thread-ids', ids);
    add('projectless-thread-ids', ids, 'other');
    add('heartbeat-thread-permissions-by-id', { [f.current]: 'keep' });
    add(rootKey, Object.fromEntries(ids.map((id) => [id, 'workspace'])));
    add('electron-thread-read-state-v1', { version: 1, unreadByIdentity: { account: { [local]: ids, remote: ids } } });
  });
  assert.match(await f.send('/delete', '1'), /本机桌面索引 2 条/);
  assert.match(await f.send('/confirm', 'delete 1'), /会话已删除/);
  assert.deepEqual(read('projectless-thread-ids'), [f.outside]);
  assert.deepEqual(read('projectless-thread-ids', 'other'), ids);
  assert.deepEqual(read('heartbeat-thread-permissions-by-id'), { [f.current]: 'keep' });
  assert.deepEqual(read(rootKey), { [f.outside]: 'workspace' });
  assert.deepEqual(read('electron-thread-read-state-v1').unreadByIdentity.account, { [local]: [f.outside], remote: ids });
});

test('S28 a busy desktop database blocks deletion before originals are touched, then permits a fresh confirmation', async (t) => {
  const f = fixture(t);
  const d = desktopFixture(f);
  const writer = new DatabaseSync(d.db);
  try {
    assert.match(await f.send('/delete', '1'), /本机桌面索引 2 条/);
    writer.exec('BEGIN EXCLUSIVE');
    assert.match(await f.send('/confirm', 'delete 1'), /删除失败/);
    assert.ok(f.logs.every((p) => fs.existsSync(p)));
    writer.exec('ROLLBACK');
  } finally { writer.close(); }
  assert.equal(d.revision(), 0);
  await f.send('/delete', '1');
  assert.match(await f.send('/confirm', 'delete 1'), /会话已删除/);
});

test('H72-01 compacted history and desktop catalog are previewed, removed and rechecked only on the local host', async (t) => {
  const f = fixture(t);
  const d = desktopFixture(f);
  const compressed = f.logs[0] + '.zst';
  fs.renameSync(f.logs[0], compressed);
  rollout(compressed, f.previous);
  sql(f.db, (cx) => cx.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(compressed, f.previous));
  const keep = f.logs[1] + '.zst.bak';
  fs.writeFileSync(keep, 'unchanged');
  assert.match(await f.send('/delete', '1'), /本机桌面索引 2 条、压缩原件 1 份/);
  assert.ok(fs.existsSync(compressed) && d.row(f.previous));
  assert.match(await f.send('/confirm', 'delete 1'), /已清理并复核本机桌面索引 2 条、压缩原件 1 份/);
  assert.ok(!fs.existsSync(compressed) && !d.row(f.previous) && !d.row(f.current));
  assert.equal(d.revision(), 2);
  assert.ok(d.row(f.current, 'chatgpt') && d.row(f.outside));
  assert.equal(fs.readFileSync(keep, 'utf8'), 'unchanged');
  assert.equal(f.deps.codexThreadResidueExists(await f.deps.inspectCodexThreadResidue(f.previous, f.home)), false);
});

for (const cause of ['rename', 'active', 'scan', 'wrong-host', 'new compressed file', 'unexpected trigger', 'row changed']) {
  test('S22 desktop delete rechecks the entire selection before touching history: ' + cause, async (t) => {
    const f = fixture(t);
    const d = desktopFixture(f);
    assert.match(await f.send('/delete', '1'), /本机桌面索引 2 条/);
    if (cause === 'new compressed file') fs.writeFileSync(f.logs[1] + '.zst', 'new');
    if (cause === 'row changed') sql(f.db, (cx) => cx.prepare("UPDATE threads SET title='new' WHERE id=?").run(f.current));
    sql(d.db, (cx) => {
      if (cause === 'rename') cx.prepare("UPDATE local_thread_catalog SET display_title='mine' WHERE thread_id=?").run(f.current);
      if (cause === 'active') cx.prepare('INSERT INTO active_chat_turns VALUES(?)').run(f.current);
      if (cause === 'scan') cx.exec("INSERT INTO local_thread_catalog_scan_checkpoints VALUES('local')");
      if (cause === 'wrong-host') cx.exec("UPDATE local_thread_catalog_hosts SET host_kind='ssh' WHERE host_id='local'");
      if (cause === 'unexpected trigger') cx.exec("CREATE TRIGGER bad AFTER DELETE ON local_thread_catalog BEGIN SELECT 1; END");
    });
    assert.match(await f.send('/confirm', 'delete 1'), /删除失败/);
    assert.equal(d.revision(), 0);
    assert.ok(d.row(f.previous) && d.row(f.current) && f.logs.every((p) => fs.existsSync(p)));
  });
}

test('H70-02 a restored desktop entry is residue, a compressed original or pending handoff is protected', async (t) => {
  const f = fixture(t);
  const d = desktopFixture(f);
  const ghost = uuid(), original = uuid(), pending = uuid();
  for (const id of [ghost, original, pending]) d.insert(id);
  const archive = path.join(f.home, 'archived_sessions', 'rollout-' + original + '.jsonl.zst');
  rollout(archive, original);
  write(f.tombstones, { threads: { [ghost]: {}, [original]: {}, [pending]: {} } });
  f.chat.sessions.push({ id: 'pending', pendingProviderHandoff: { sourceNativeId: pending } });
  const plan = await f.deps.deletedCodexResidue();
  assert.deepEqual(plan.map((v) => v.id), [ghost]);
  await f.deps.deletedCodexResidue(plan);
  assert.ok(!d.row(ghost) && d.row(original) && d.row(pending) && fs.existsSync(archive));
  assert.equal(d.revision(), 1);
  assert.deepEqual(await f.deps.deletedCodexResidue(), []);
});

test('H70-03 archive defaults on without full sidebar sync, respects pins, ownership, opt out and keeps the original', async (t) => {
  const f = fixture(t);
  const d = desktopFixture(f);
  f.deps.CONFIG.syncSidebar = false;
  const old = path.join(f.home, 'sessions', path.basename(f.logs[0]));
  fs.renameSync(f.logs[0], old);
  sql(f.db, (cx) => cx.prepare('UPDATE threads SET rollout_path=?, archived=0 WHERE id=?').run(old, f.previous));
  const calls = [];
  const client = { request: async (method, { threadId }) => {
    calls.push([method, threadId]);
    fs.renameSync(old, f.logs[0]);
    sql(f.db, (cx) => cx.prepare('UPDATE threads SET rollout_path=?, archived=1 WHERE id=?').run(f.logs[0], threadId));
  } };
  const run = () => f.deps.archiveAfterHandoff(client, f.s, { sourceNativeId: f.previous, createdAt: Date.now() });
  f.deps.CONFIG.autoArchiveHandoff = false;
  assert.equal(await run(), false);
  delete f.deps.CONFIG.autoArchiveHandoff;
  f.s.codexRenamedThreadId = f.previous;
  assert.equal(await run(), false);
  delete f.s.codexRenamedThreadId;
  const pins = path.join(f.home, '.codex-global-state.sqlite');
  sql(pins, (cx) => {
    cx.exec('CREATE TABLE settings(key TEXT, value TEXT)');
    cx.prepare("INSERT INTO settings VALUES('unified-sidebar-pinned-order-v1',?)").run(JSON.stringify([{ threadId: f.previous }]));
  });
  assert.equal(await run(), false);
  sql(pins, (cx) => cx.exec('DELETE FROM settings'));
  f.chat.sessions.push({ id: 'other', pendingProviderHandoff: { sourceNativeId: f.previous } });
  assert.equal(await run(), false);
  f.chat.sessions.pop();
  assert.deepEqual(calls, []);
  assert.equal(await run(), true);
  assert.deepEqual(calls, [['thread/archive', f.previous]]);
  assert.ok(!d.row(f.previous) && d.row(f.current) && f.logs.every((p) => fs.existsSync(p)));
  assert.equal(f.deps.loadDeletedThreadIds().size, 0);
});

test('H70-03 normalize generated previews but leave prompts, native names and cloud labels alone', async (t) => {
  const f = fixture(t);
  const d = desktopFixture(f);
  sql(f.db, (cx) => {
    cx.exec('ALTER TABLE threads ADD COLUMN preview TEXT; ALTER TABLE threads ADD COLUMN first_user_message TEXT;');
    cx.prepare('UPDATE threads SET title=?, preview=?, first_user_message=? WHERE id=?').run(f.s.title, handoff, handoff, f.current);
  });
  await f.deps.ensureCodexDesktopSidebarIndexed(f.current);
  const row = await f.deps.loadCodexThreadRecord(f.current);
  assert.equal(row.preview, f.s.title);
  assert.equal(row.first_user_message, handoff);
  assert.equal(d.row(f.current).display_title, f.s.title);
  assert.equal(d.row(f.current).observation_sequence, 11);
  assert.equal(d.row(f.current, 'chatgpt').display_title, handoff);
  sql(d.db, (cx) => cx.prepare("UPDATE local_thread_catalog SET display_title='手动名称' WHERE thread_id=?").run(f.current));
  await f.deps.ensureCodexDesktopSidebarIndexed(f.current);
  assert.equal(d.row(f.current).display_title, '手动名称');
  assert.equal(d.revision(), 1);
});

test('H84-01 native fork outside Bridge bindings blocks parent and history deletion, never the reverse', async t => {
  const f = fixture(t);
  const d = desktopFixture(f);
  rollout(f.logs[2], f.outside, { forked_from_id: f.current, forked_from_ordinal_exclusive: 31 });
  const text = await f.send('/delete', '1');
  assert.match(text, /分支/);
  assert.doesNotMatch(text, /\/confirm delete/);
  assert.equal(f.deps.pendingDeleteConfirmations.size, 0);
  await assert.rejects(f.deps.deleteCodexLocalThread(f.current), /分支/);
  assert.ok(f.logs.every(file => fs.existsSync(file)));
  assert.equal(d.revision(), 0);
  assert.ok(d.row(f.current) && d.row(f.previous));
  assert.equal(fs.existsSync(f.tombstones), false);
  const child = await f.deps.previewCodexThreadFiles(f.outside);
  await f.deps.deleteCodexLocalThread(f.outside, child);
  assert.ok(fs.existsSync(f.logs[1]) && !fs.existsSync(f.logs[2]));
  assert.match(await f.send('/delete', '1'), /一并删除/);
});

test('H84-01 optional native fork column protects a parent even before a child writes its file', async t => {
  const f = fixture(t);
  sql(f.db, cx => {
    cx.exec('ALTER TABLE threads ADD COLUMN forked_from_id TEXT');
    cx.prepare('INSERT INTO threads(id, forked_from_id) VALUES(?,?)').run(uuid(), f.current.toUpperCase());
  });
  assert.match(await f.send('/delete', '1'), /分支/);
  assert.throws(() => deleteCodexThreadRows(f.db, f.current), /分支/);
  assert.equal(sql(f.db, cx => cx.prepare('SELECT COUNT(*) n FROM thread_read_receipts').get().n), 3);
});

test('H84-01 S22 a compressed branch appearing after preview protects the entire selection and both indexes', async t => {
  const f = fixture(t);
  const d = desktopFixture(f);
  const before = fs.readFileSync(f.index);
  assert.match(await f.send('/delete', '1'), /一并删除/);
  const child = uuid();
  const file = path.join(f.home, 'archived_sessions', 'rollout-' + child + '.jsonl.zst');
  rollout(file, child, { history_base: { thread_id: f.current, end_ordinal_exclusive: 4 } });
  assert.match(await f.send('/confirm', 'delete 1'), /分支/);
  assert.ok(f.logs.every(p => fs.existsSync(p)) && fs.existsSync(file));
  assert.deepEqual(fs.readFileSync(f.index), before);
  assert.equal(d.revision(), 0);
  assert.equal(fs.existsSync(f.tombstones), false);
  assert.equal(sql(f.history, cx => cx.prepare('SELECT COUNT(*) n FROM thread_items').get().n), 3);
  assert.match(await f.send('/confirm', 'delete 1'), /不存在|过期/);
});

test('H84-01 recheck mirror-only and history dependencies even without a state row', async t => {
  const f = fixture(t);
  const mirror = path.join(f.root, 'mirror');
  const folder = path.join(mirror, 'sessions');
  fs.mkdirSync(folder, { recursive: true });
  const api = createCodexSidebarSync({ ...f.deps, CONFIG: { ...f.deps.CONFIG, desktopCodexHome: mirror },
    shouldMirrorDesktopCodexHome: true });
  const approved = await api.previewCodexThreadFiles(f.previous);
  const child = uuid();
  rollout(path.join(folder, 'rollout-' + child + '.jsonl'), child, { forked_from_id: f.previous });
  await assert.rejects(api.deleteCodexLocalThread(f.previous, approved), /分支/);
  assert.ok(f.logs.every(p => fs.existsSync(p)));
  rollout(f.logs[2], f.outside, { forked_from_id: f.previous });
  assert.match(await f.send('/delete', '1'), /分支/);
  assert.equal(fs.existsSync(f.tombstones), false);
});

test('H84-01 damaged metadata fails closed, ordinary text mentioning a parent is not lineage', async t => {
  const f = fixture(t);
  fs.appendFileSync(f.logs[2], JSON.stringify({ type: 'event_msg', payload: { forked_from_id: f.current } }) + '\n');
  assert.match(await f.send('/delete', '1'), /一并删除/);
  fs.writeFileSync(f.logs[2], '{"type":"session_meta","payload":');
  assert.match(await f.send('/confirm', 'delete 1'), /分支/);
  assert.ok(f.logs.every(p => fs.existsSync(p)));
  assert.equal(fs.existsSync(f.tombstones), false);
});

test('H84-01 residue preserves source projections even if the source row and file are already gone', async t => {
  const f = fixture(t);
  const parent = uuid();
  write(f.tombstones, { threads: { [parent]: {} } });
  sql(f.history, cx => cx.prepare("INSERT INTO thread_items VALUES(?, 'keep')").run(parent));
  const before = await f.deps.deletedCodexResidue();
  assert.equal(before.length, 1);
  rollout(f.logs[2], f.outside, { history_base: { thread_id: parent } });
  assert.deepEqual(await f.deps.deletedCodexResidue(), []);
  await assert.rejects(f.deps.deletedCodexResidue(before), /已变化/);
  assert.equal(sql(f.history, cx => cx.prepare('SELECT COUNT(*) n FROM thread_items WHERE thread_id=?').get(parent).n), 1);
});

test('H84-01 durable native fork shares the deletion lock and rechecks the source after acquiring it', async t => {
  const f = fixture(t);
  const lock = path.join(f.home, '.codex-feishu-sidebar-sync.lock');
  const child = uuid();
  f.s.codexThreadProvider = 'openai';
  let forks = 0, available = true;
  const client = { child: { pid: 123 }, async request(method) {
    if (method === 'thread/resume') return { thread: { id: f.current } };
    assert.equal(method, 'thread/fork');
    assert.equal(json(lock).pid, process.pid);
    forks++;
    return { thread: { id: child } };
  } };
  const deps = { ...f.deps, codexSidebarLockPath: lock, CONFIG: { ...f.deps.CONFIG, codexCli: { command: 'fixture' } },
    effectiveSessionSettings: () => ({ provider: 'openai' }), findCodexProvider: () => ({ id: 'openai' }),
    codexProviderConfig: { readCodexConfigText: () => '' }, appServerResumeParams: () => ({}), appServerStartParams: () => ({}),
    loadCodexThreadResumeInfo: async () => ({ resumeable: !fs.existsSync(lock) || available }),
    appServerPool: { acquire: async () => ({ client, ensureInitialized: async () => ({ result: {} }), release: async () => {} }) },
  };
  Object.assign(deps, createCodexSidebarSync(deps));
  const runner = createCodexRunner(deps);
  assert.equal((await runner.forkCodexSession(f.s)).codexThreadId, child);
  assert.equal(fs.existsSync(lock), false);
  available = false;
  await assert.rejects(runner.forkCodexSession(f.s), /源会话已变化/);
  assert.equal(forks, 1);
  assert.equal(fs.existsSync(lock), false);
  write(lock, { pid: process.pid, startedAt: Date.now() - 61000 });
  fs.utimesSync(lock, new Date(1), new Date(1));
  await assert.rejects(deps.withCodexSidebarLock(() => assert.fail('lock stolen')), /timed out/);
  assert.equal(json(lock).pid, process.pid);
});

test('H84-02 missing source rollout preserves the child, reports a distinct failure and never queues a replay', async () => {
  const parent = uuid(), child = uuid(), requests = [];
  const session = { codexThreadId: child, codexThreadProvider: 'openai', messages: [{ role: 'user', content: 'keep' }] };
  const client = { child: { pid: 123 }, drainNotifications: () => 0,
    async request(method) {
      requests.push(method);
      throw Object.assign(new Error('invalid paginated history lineage for ' + parent + ': missing source rollout'), { method, code: -32600 });
    } };
  const runner = createCodexRunner({
    CONFIG: { runMode: 'auto', codexCli: { command: 'fixture' } },
    userTextFromContent: text => text, saveSessions() {}, providerSwitcher: { recover: async () => {} },
    effectiveSessionSettings: () => ({ provider: 'openai' }), findCodexProvider: () => ({ id: 'openai' }),
    codexProviderConfig: { readCodexConfigText: () => '' }, activeCodexJobs: new Map(), stoppedJobs: new Set(),
    log() {}, assertReasoningSupported: s => s, serviceTierPlanForTurnSettings: () => ({}),
    appServerStartParams: () => ({}), loadCodexThreadResumeInfo: () => ({ resumeable: true }), markRunError() {},
    shouldRetryWithoutServiceTier: () => false, shouldRecoverCodexRun: () => false,
    appServerPool: { stats: () => ({}), acquire: async () => ({ client,
      ensureInitialized: async () => ({ result: {}, durationMs: 0 }), release: async () => {} }) },
  });
  const before = structuredClone(session);
  await assert.rejects(runner.runCodex({ ...event, content: 'new' }, session, { session, meta: {}, blocks: [] }), error => {
    const failure = classifyCodexFailure(error);
    assert.equal(failure.kind, 'fork_history_missing');
    assert.equal(failure.recoverable, false);
    assert.match(failureShortText(failure), /保留.*\/fork summary/);
    assert.doesNotMatch(failureShortText(failure), /\/delete/);
    assert.equal(sideFailure(error), failure.kind);
    assert.ok(!sideNotice(failure.kind, '恢复', 'ref').includes(parent));
    const buttons = JSON.stringify(runCardButtonElements({ event, terminal: 'error', failure, retryable: true }, { features: { cardButtons: true } }));
    assert.match(buttons, /会话列表/);
    assert.doesNotMatch(buttons, /重试|继续/);
    const inventory = createSessionInventory({});
    assert.match(inventory.threadListStatusText({ ...session, lastFailure: failure }), /缺少分支来源/);
    return true;
  });
  assert.deepEqual(requests, ['thread/resume']);
  assert.equal(session.codexThreadId, child);
  assert.deepEqual(session.messages, before.messages);
  assert.deepEqual(session.pendingNativeInputs, []);
});

test('H70-01 Codex removes the whole confirmed lineage, projections and hints, keeping unrelated data', async (t) => {
  const f = fixture(t);
  const lookalike = path.join(f.home, 'sessions', 'rollout-' + f.current + '-extra.jsonl');
  fs.writeFileSync(lookalike, 'keep');
  assert.match(await f.send('/delete', f.s.id), /一并删除 1 条历史线程/);
  assert.ok(f.logs.every((p) => fs.existsSync(p)));
  assert.match(await f.send('/confirm', 'delete 1'), /会话已删除/);
  assert.deepEqual(f.logs.map((p) => fs.existsSync(p)), [false, false, true]);
  assert.equal(fs.readFileSync(lookalike, 'utf8'), 'keep');
  assert.deepEqual(f.chat.sessions, []);
  assert.deepEqual(Object.keys(json(f.tombstones).threads).sort(), [f.current, f.previous].sort());
  assert.deepEqual(json(f.globalState)['projectless-thread-ids'], [f.outside]);
  assert.deepEqual(Object.keys(json(f.globalState)['electron-owner-value:thread-workspace-root-hints:test']), [f.outside]);
  assert.equal(json(f.index).id, f.outside);
  for (const [file, tables] of [[f.db, ['threads', 'thread_read_receipts']], [f.history, ['thread_items', 'thread_turns', 'thread_realtime_items', 'thread_history_projection_state']]]) {
    sql(file, (db) => {
      for (const table of tables) assert.deepEqual(db.prepare('SELECT * FROM ' + table).all().map((row) => row.thread_id || row.id), [f.outside]);
    });
  }
});

test('H70-01 Codex keeps pending handoff source in deletion scope, even without a new thread yet', async (t) => {
  const f = fixture(t);
  f.s.codexThreadId = '';
  f.s.codexThreadLineage = [];
  f.s.pendingProviderHandoff = { sourceNativeId: f.previous, text: handoff };
  assert.match(await f.send('/delete', '1'), /一并删除 1 条/);
  assert.match(await f.send('/confirm', 'delete 1'), /关联历史已删除/);
  assert.deepEqual(f.logs.map((p) => fs.existsSync(p)), [false, true, true]);
});

for (const scenario of ['new-owner', 'history-change', 'busy', 'file-change', 'malformed', 'identity', 'old-card']) {
  test('S22 Codex refuses stale or unsafe confirmation: ' + scenario, async (t) => {
    const f = fixture(t);
    assert.match(await f.send('/delete', '1'), /一并删除/);
    const extra = {};
    if (scenario === 'new-owner') f.chat.sessions.push({ id: 'other', codexThreadId: f.previous });
    if (scenario === 'history-change') f.s.codexThreadLineage.push({ threadId: f.outside });
    if (scenario === 'busy') f.active.set('other', { threadId: f.previous });
    if (scenario === 'file-change') fs.appendFileSync(f.logs[0], 'change');
    if (scenario === 'malformed') fs.writeFileSync(path.join(f.stateDir, 'active-runs.json'), '{');
    if (scenario === 'identity') extra.sender_id = 'other';
    if (scenario === 'old-card') {
      await f.send('/delete', '1', { message_id: 'new-preview' });
      Object.assign(extra, { synthetic_source: 'card', deletePreviewMessageId: 'preview1' });
    }
    assert.doesNotMatch(await f.send('/confirm', 'delete 1', extra), /会话已删除/);
    assert.ok(f.logs.every((p) => fs.existsSync(p)));
    assert.equal(fs.existsSync(f.tombstones), false);
  });
}

test('H70-02 residual preview and confirmation protect live, archived and unmarked records', async (t) => {
  const f = fixture(t);
  const stale = uuid();
  write(f.tombstones, { threads: { [stale]: {}, [f.current]: {}, [f.previous]: {} } });
  const insert = (id) => sql(f.history, (db) => db.prepare("INSERT INTO thread_items VALUES(?, 'history')").run(id));
  insert(stale);
  const before = await f.deps.deletedCodexResidue();
  assert.deepEqual(before.map((r) => r.id), [stale]);
  const read = () => sql(f.history, (db) => db.prepare('SELECT count(*) c FROM thread_items WHERE thread_id=?').get(stale).c);
  assert.match(await f.send('/delete', 'residue', { sender_id: 'someone' }), /仅支持主用户/);
  const preview = await f.send('/delete', 'residue');
  const confirm = preview.match(/delete residue [a-f0-9]{8}/)[0];
  assert.equal(read(), 1);
  insert(stale);
  assert.match(await f.send('/confirm', confirm), /已变化/);
  assert.equal(read(), 2);
  const next = (await f.send('/delete', 'residue')).match(/delete residue [a-f0-9]{8}/)[0];
  assert.match(await f.send('/confirm', next), /清理 1 个已删除会话/);
  assert.equal(read(), 0);
  assert.match(await f.send('/confirm', next), /不存在/);
  assert.equal((await f.deps.deletedCodexResidue()).length, 0);
  assert.equal(json(f.tombstones).threads[stale] != null, true);
  assert.ok(f.logs.every((p) => fs.existsSync(p)));
});

test('S22 registered sibling and active runs protect history owned outside the selection', (t) => {
  const f = fixture(t);
  const dir = path.join(f.root, 'other');
  fs.mkdirSync(dir);
  const args = { sessions: f.deps.sessions, config: f.deps.CONFIG, activeJobs: f.active,
    ownerDm: true, registry: { instances: [{ stateDir: dir, codexHome: f.home }] },
    items: [{ sessionId: f.s.id, threadId: f.current, bound: true }], chatId: 'dm' };
  write(path.join(dir, 'sessions.json'), { chats: { dm: { sessions: [{ id: 'other', codexThreadId: f.previous }] } } });
  assert.throws(() => planCodexDeletion(args), /其他会话/);
  write(path.join(dir, 'sessions.json'), { chats: {} });
  write(path.join(dir, 'active-runs.json'), { runs: { active: { threadId: f.previous } } });
  assert.throws(() => planCodexDeletion(args), /正在运行/);
});

test('H70-03 only generated handoff titles change, pinned or shared sources stay visible', async (t) => {
  const f = fixture(t);
  assert.equal(f.deps.handoffSidebarTitle({ id: f.current, title: handoff }), f.s.title);
  assert.match(f.deps.handoffSidebarTitle({ id: f.previous, title: handoff }), /历史 1/);
  assert.equal(f.deps.handoffSidebarTitle({ id: f.previous, title: '手动标题' }), '');
  assert.equal(f.deps.handoffSidebarTitle({ id: f.previous, title: handoff, name: '置顶' }), '');
  assert.equal(f.deps.handoffSidebarTitle({ id: f.outside, title: handoff }), '');
  const old = path.join(f.home, 'sessions', path.basename(f.logs[0]));
  fs.renameSync(f.logs[0], old);
  sql(f.db, (db) => db.prepare('UPDATE threads SET rollout_path=?, archived=0 WHERE id=?').run(old, f.previous));
  const requests = [];
  const client = { request: async (method, params) => {
    requests.push([method, params.threadId]);
    fs.renameSync(old, f.logs[0]);
    sql(f.db, (db) => db.prepare('UPDATE threads SET archived=1,rollout_path=? WHERE id=?').run(f.logs[0], f.previous));
  } };
  write(f.globalState, { 'pinned-thread-ids': [f.previous] });
  const data = { sourceNativeId: f.previous, createdAt: Date.now() };
  assert.equal(await f.deps.archiveAfterHandoff(client, f.s, data), false);
  write(f.globalState, {});
  f.active.set('external', { threadId: f.previous });
  assert.equal(await f.deps.archiveAfterHandoff(client, f.s, data), false);
  f.active.clear();
  assert.equal(await f.deps.archiveAfterHandoff(client, f.s, data), true);
  assert.deepEqual(requests, [['thread/archive', f.previous]]);
  assert.ok(f.logs.every((p) => fs.existsSync(p)));
});

test('H70-04 exact UUIDs, file boundaries and linked folders fail closed', async (t) => {
  const f = fixture(t);
  const dir = path.join(f.home, 'sessions', 'link');
  fs.symlinkSync(f.root, dir, process.platform === 'win32' ? 'junction' : 'dir');
  const foreign = path.join(f.root, 'rollout-' + f.previous + '.jsonl');
  fs.writeFileSync(foreign, 'private');
  const link = path.join(dir, path.basename(foreign));
  sql(f.db, (db) => db.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(link, f.previous));
  assert.match(await f.send('/delete', '1'), /链接/);
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'private');
  assert.equal(f.deps.loadDeletedThreadIds().size, 0);
  await assert.rejects(f.deps.previewCodexThreadFiles(f.previous.slice(0, 8)), /ID 无效/);
  assert.ok(parseDeleteSelectionSpec('1-10000000').error);
  assert.ok(parseDeleteSelectionSpec('1-7000,1-8000').error);
});

test('H70-05 long history stays addressable and pending source is deduplicated', () => {
  let refs = [];
  for (let i = 0; i < 65; i++) refs = appendNativeLineage(refs, { sessionId: uuid() });
  const s = { claudeSessionLineage: refs, claudeSessionId: refs[1].sessionId, pendingProviderHandoff: { sourceNativeId: refs[0].sessionId } };
  assert.equal(nativeRefs(s, 'claude').length, 65);
  assert.equal(nativeRefs(s, 'claude').at(-1).current, true);
  const synthetic = buildSyntheticEvent({ source: 'card', anchor: { messageId: 'click', chatId: 'dm' },
    senderOpenId: 'owner', chatType: 'p2p', text: '/confirm delete 1', deletePreviewMessageId: 'messageX' });
  assert.equal(synthetic.deletePreviewMessageId, 'messageX');
});

function agFixture(t) {
  const root = temp(t);
  const home = path.join(root, 'agy'), desktop = path.join(root, 'desktop');
  const active = uuid(), old = uuid(), external = uuid(), keep = uuid();
  const store = path.join(home, 'antigravity-cli');
  const desktopStore = path.join(desktop, 'antigravity');
  for (const folder of [store, desktopStore]) fs.mkdirSync(path.join(folder, 'conversations'), { recursive: true });
  const file = (id) => path.join(id === external ? desktopStore : store, 'conversations', id + '.db');
  for (const id of [active, old, external, keep]) fs.writeFileSync(file(id), 'test');
  fs.writeFileSync(path.join(desktopStore, 'agyhub_summaries_proto.pb'), 'original ' + external);
  const db = path.join(store, 'conversation_summaries.db');
  sql(db, (conn) => {
    conn.exec("CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, status TEXT)");
    for (const id of [active, old, keep]) conn.prepare("INSERT INTO conversation_summaries VALUES(?, 'IDLE')").run(id);
  });
  const item = { engine: 'antigravity', id: 'ag-01', title: '跨渠道测试', antigravityHome: home,
    antigravitySessionId: active, antigravityAppDataDir: 'antigravity-cli', messages: [],
    antigravitySessionLineage: [{ sessionId: old, home, appDataDir: 'antigravity-cli' },
      { sessionId: external, home: desktop, appDataDir: 'antigravity' }] };
  const chat = { currentSessionId: item.id, sessions: [item] };
  const replies = [];
  const configPath = path.join(root, 'bot.json');
  write(configPath, { engine: 'antigravity', provider: { id: 'official' } });
  const bridge = createAntigravityBridge({
    config: { stateDir: root, logDir: root, workspace: root, antigravityDataRoot: root, antigravityHome: home,
      antigravityDesktopGeminiDir: desktop, antigravityBotConfig: configPath, ownerOpenId: 'owner', antigravityCli: { command: 'fixture' } },
    activeJobs: new Map(), activeChildren: new Map(), getChatState: () => chat, getChats: () => ({ dm: chat }),
    getSession: () => item, saveSessions() {}, userText: (x) => x,
    sendMarkdown: async (_id, text) => replies.push(text),
  });
  t.after(() => bridge.close());
  const send = async (name, rest) => {
    await bridge.handleCommand(event, { name, rest });
    return replies.at(-1);
  };
  return { db, item, chat, file, store, active, old, keep, external, send };
}

test('H70-06 Antigravity preview includes CLI history and leaves Desktop-owned conversations intact', async (t) => {
  const f = agFixture(t);
  const preview = await f.send('/delete', '1');
  assert.match(preview, /含 1 条历史/);
  assert.match(preview, /保留客户端侧边栏的 1 条/);
  assert.equal(fs.existsSync(f.file(f.old)), true);
  assert.match(await f.send('/confirm', 'delete 1'), /原生对话记录 2 条/);
  assert.deepEqual([f.active, f.old, f.external, f.keep].map((id) => fs.existsSync(f.file(id))), [false, false, true, true]);
  assert.equal(f.chat.sessions.length, 0);
  assert.deepEqual(sql(f.db, (db) => db.prepare('SELECT conversation_id FROM conversation_summaries').all().map((r) => r.conversation_id)), [f.keep]);
});

for (const scenario of ['running', 'altered', 'failure', 'index change', 'ignored delete', 'untrusted-home']) {
  test('H70-06 Antigravity aborts before forgetting the binding: ' + scenario, async (t) => {
    const f = agFixture(t);
    await f.send('/delete', '1');
    if (scenario === 'altered') f.item.antigravitySessionLineage[0].sessionId = f.keep;
    if (scenario === 'running') sql(f.db, (db) => db.prepare("UPDATE conversation_summaries SET status='RUNNING' WHERE conversation_id=?").run(f.old));
    if (scenario === 'failure') sql(f.db, (db) => db.exec("CREATE TRIGGER locked BEFORE DELETE ON conversation_summaries BEGIN SELECT RAISE(ABORT,'locked'); END;"));
    if (scenario === 'index change') sql(f.db, (db) => db.prepare("UPDATE conversation_summaries SET status='idle' WHERE conversation_id=?").run(f.active));
    if (scenario === 'ignored delete') sql(f.db, (db) => db.exec("CREATE TRIGGER locked BEFORE DELETE ON conversation_summaries BEGIN SELECT RAISE(IGNORE); END;"));
    if (scenario === 'untrusted-home') f.item.antigravitySessionLineage[0].home = path.dirname(f.item.antigravityHome);
    await assert.rejects(f.send('/confirm', 'delete 1'), /已变化|正在|未完成|受管范围/);
    assert.equal(f.chat.sessions.length, 1);
    assert.ok([f.active, f.old, f.keep, f.external].every((id) => fs.existsSync(f.file(id))));
  });
}

test('H70-06 Antigravity refuses traversal and linked artifact parents', (t) => {
  const f = agFixture(t);
  const target = { geminiDir: f.item.antigravityHome, appDataDir: 'antigravity-cli', conversationId: f.active };
  assert.throws(() => antigravityNativeArtifacts({ ...target, appDataDir: '../external' }), /无效/);
  fs.symlinkSync(path.dirname(f.file(f.external)), path.join(f.store, 'brain'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => antigravityNativeArtifacts(target), /链接/);
  assert.ok(fs.existsSync(f.file(f.external)));
});

test('H70-02 auxiliary metadata is removed by exact id and a pending message prevents any removal', async (t) => {
  const f = fixture(t);
  const meta = path.join(f.home, 'turn_metadata_1.sqlite');
  const queue = path.join(f.home, 'queue_1.sqlite');
  sql(meta, (db) => {
    db.exec('CREATE TABLE turns(id INTEGER PRIMARY KEY,rollout TEXT); CREATE TABLE facts(turn INTEGER,payload TEXT)');
    for (const [i, id] of [f.previous, f.current, f.outside].entries()) {
      db.prepare('INSERT INTO turns VALUES(?,?)').run(i, id);
      db.prepare("INSERT INTO facts VALUES(?,'sample')").run(i);
    }
  });
  sql(queue, (db) => {
    db.exec('CREATE TABLE queued_items(thread_id TEXT); CREATE TABLE queued_thread_revisions(thread_id TEXT)');
    db.prepare('INSERT INTO queued_items VALUES(?)').run(f.current);
  });
  assert.match(await f.send('/delete', '1'), /排队/);
  assert.ok(f.logs.every((file) => fs.existsSync(file)));
  sql(queue, (db) => db.exec('DELETE FROM queued_items'));
  await f.send('/delete', '1');
  assert.match(await f.send('/confirm', 'delete 1'), /会话已删除/);
  sql(meta, (db) => {
    assert.deepEqual(db.prepare("SELECT rollout FROM turns").all().map((r) => r.rollout), [f.outside]);
    assert.deepEqual(db.prepare("SELECT turn FROM facts").all().map((r) => r.turn), [2]);
  });
});

test('H70-01 approved history is removed in both configured Homes, or neither when one changed', async (t) => {
  const f = fixture(t);
  const mirror = path.join(f.root, 'mirror');
  const folder = path.join(mirror, 'archived_sessions');
  fs.mkdirSync(folder, { recursive: true });
  const counterpart = path.join(folder, path.basename(f.logs[0]));
  rollout(counterpart, f.previous);
  const mirrorApi = createCodexSidebarSync({ ...f.deps, CONFIG: { ...f.deps.CONFIG, desktopCodexHome: mirror },
    shouldMirrorDesktopCodexHome: true });
  const files = await mirrorApi.previewCodexThreadFiles(f.previous);
  assert.equal(files.length, 2);
  fs.appendFileSync(counterpart, 'changed');
  await assert.rejects(mirrorApi.deleteCodexLocalThread(f.previous, files), /已变化/);
  assert.ok(fs.existsSync(f.logs[0]) && fs.existsSync(counterpart));
  const result = await mirrorApi.deleteCodexLocalThread(f.previous, await mirrorApi.previewCodexThreadFiles(f.previous));
  assert.ok(result.desktopMirror.rolloutDeleted && result.rolloutDeleted);
  assert.ok(!fs.existsSync(f.logs[0]) && !fs.existsSync(counterpart));
  assert.ok(fs.existsSync(f.logs[1]) && fs.existsSync(f.logs[2]));
});

test('H70-04 a native desktop turn can start without a managed active run', async (t) => {
  const f = fixture(t);
  sql(f.history, (db) => {
    db.exec('ALTER TABLE thread_turns ADD COLUMN status TEXT; ALTER TABLE thread_turns ADD COLUMN rollout_ordinal INTEGER');
    db.prepare("UPDATE thread_turns SET status='completed',rollout_ordinal=2 WHERE thread_id=?").run(f.current);
  });
  await f.send('/delete', '1');
  sql(f.history, (db) => db.prepare("UPDATE thread_turns SET status='inProgress' WHERE thread_id=?").run(f.current));
  assert.match(await f.send('/confirm','delete 1'), /运行中/);
  assert.ok(f.logs.every((p) => fs.existsSync(p)));
});

test('H70-06 new Antigravity data at an unchanged path invalidates the confirmation', async (t) => {
  const f = agFixture(t);
  await f.send('/delete', '1');
  fs.appendFileSync(f.file(f.active), 'new turn');
  await assert.rejects(f.send('/confirm', 'delete 1'), /已变化/);
  assert.ok(fs.existsSync(f.file(f.old)) && fs.existsSync(f.file(f.active)));
});

test('H70-03 startup replaces the default handoff title but preserves an explicit title', async (t) => {
  const f = fixture(t);
  assert.ok(await f.deps.ensureCodexDesktopSidebarIndexed(f.current));
  assert.equal((await f.deps.loadCodexThreadRecord(f.current)).title, f.s.title);
  assert.equal(f.deps.readCodexSessionIndexTitle(f.current), f.s.title);
  assert.equal((await f.deps.loadCodexThreadRecord(f.outside)).title, handoff);
  sql(f.db, (db) => db.prepare("UPDATE threads SET title='custom' WHERE id=?").run(f.current));
  await f.deps.ensureCodexDesktopSidebarIndexed(f.current);
  assert.equal((await f.deps.loadCodexThreadRecord(f.current)).title, 'custom');
});

test('H71-04 Antigravity uses exact padded IDs and rejects conflicting aliases and ranges', async (t) => {
  const f = agFixture(t);
  f.item.id = f.chat.currentSessionId = '00000001';
  assert.match(await f.send('/delete', f.item.id), /confirm delete 00000001/);
  assert.doesNotMatch(await f.send('/delete', '00000002'), /确认删除请输入/);
  f.chat.sessions.push({ ...f.item, antigravitySessionId: f.keep });
  assert.doesNotMatch(await f.send('/delete', '00000001'), /确认删除请输入/);
  assert.ok(parseDeleteSelectionSpec('00000001-00000002').error);
  assert.ok(parseDeleteSelectionSpec('00000001 2').error);
  assert.deepEqual(parseDeleteSelectionSpec('00000000'), { target: '00000000' });
  assert.ok([f.active, f.old, f.external, f.keep].every((id) => fs.existsSync(f.file(id))));
});

test("P2-06 retry only the remainder of an approved thread deletion", async t => {
  const f = fixture(t);
  const approved = await f.deps.previewCodexThreadFiles(f.current);
  const original = fs.rmSync;
  let interruptions = 0;
  try {
    fs.rmSync = (file, ...args) => {
      if (file === f.logs[1] && !interruptions++) throw Object.assign(new Error("temporary"), { code: "EBUSY" });
      return original(file, ...args);
    };
    const result = await f.deps.deleteCodexLocalThread(f.current, approved);
    assert.ok(result.rolloutDeleted);
    assert.equal(interruptions, 2);
    assert.equal(fs.existsSync(f.logs[1]), false);
    assert.equal(fs.existsSync(f.logs[0]), true);
  } finally { fs.rmSync = original; }
});

test("P2-06 a changed file during cleanup is never silently covered by the previous approval", async t => {
  const f = fixture(t);
  const approved = await f.deps.previewCodexThreadFiles(f.current);
  const original = fs.rmSync;
  let interrupted = false;
  try {
    fs.rmSync = (file, ...args) => {
      if (file === f.logs[1] && !interrupted) {
        interrupted = true;
        fs.appendFileSync(file, "\n{}\n");
        throw Object.assign(new Error("temporary"), { code: "EBUSY" });
      }
      return original(file, ...args);
    };
    await assert.rejects(f.deps.deleteCodexLocalThread(f.current, approved), { code: "DELETE_PLAN_CHANGED" });
    assert.ok(fs.existsSync(f.logs[1]));
  } finally { fs.rmSync = original; }
});
