import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createSharedClaudeSessionStore } from '../src/claude/shared-sessions.mjs';
import { createCommandRouter } from '../src/commands/router.mjs';
import { artifactRevision } from '../src/sessions/delete-plan.mjs';

const uuid = () => crypto.randomUUID();
const write = (f, obj) => fs.writeFileSync(f, JSON.stringify(obj));
const ctx = { chatId: 'owner-chat', chatType: 'p2p', senderId: 'owner', primaryOwnerOpenId: 'owner' };

function managed(t, engine) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-empty-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  const isClaude = engine === 'claude';
  const home = isClaude ? path.join(root, 'claude-homes', 'claude-1') : path.join(root, 'antigravity-home');
  const stateDir = path.join(root, 'instances', engine + '-1', 'state');
  const sibling = path.join(root, 'instances', engine + '-2', 'state');
  const shared = path.join(root, engine + '-shared-sessions');
  const desktop = path.join(root, 'desktop');
  for (const dir of [shared, stateDir, sibling, workspace, home, desktop]) fs.mkdirSync(dir, { recursive: true });
  const config = {
    engine, workspace, stateDir, larkProfile: engine + '-1', claudeHome: home, antigravityHome: home,
    claudeDesktopHome: desktop, antigravityDesktopGeminiDir: desktop,
    claudeSharedSessionsRoot: shared, antigravitySharedSessionsRoot: shared,
  };
  const source = { bot: engine + '-2', home, workspace, stateFile: path.join(sibling, 'sessions.json') };
  const store = createSharedClaudeSessionStore({ config, sessionsPath: path.join(stateDir, 'sessions.json'), sources: [source] });
  const replies = [];
  const router = createCommandRouter({
    CONFIG: config, ENGINE_LABEL: engine, sessionStore: store, activeCodexJobs: new Map(),
    recordChatScope: (_chat, event) => ({ ...ctx, chatType: event.chat_type, senderId: event.sender_id }),
    log() {}, sendText: async (_, msg) => replies.push(msg), sendMarkdown: async (_, msg) => replies.push(msg),
  });
  const send = async (name, rest, extra = {}) => {
    await router.handleCommand({ chat_id: ctx.chatId, chat_type: ctx.chatType, sender_id: ctx.senderId, message_id: uuid(), ...extra }, { name, rest });
    return replies.at(-1);
  };
  return { root, workspace, home, stateDir, sibling, desktop, shared: store.shared, source, send };
}

test('H72-02 empty-cache never includes a Claude project, occupied or nonempty environment, or a personal Home', async (t) => {
  const f = managed(t, 'claude');
  const empty = uuid(), used = uuid(), nonempty = uuid(), active = uuid(), personal = uuid();
  const env = (id) => path.join(id === personal ? f.desktop : f.home, 'session-env', id);
  for (const id of [empty, used, nonempty, active, personal]) fs.mkdirSync(env(id), { recursive: true });
  const projects = path.join(f.home, 'projects', 'work');
  fs.mkdirSync(projects, { recursive: true });
  fs.writeFileSync(path.join(projects, used + '.jsonl'), 'data');
  fs.writeFileSync(path.join(env(nonempty), 'item'), 'keep');
  write(f.source.stateFile, { chats: { other: { sessions: [{ pendingProviderHandoff: { sourceNativeId: active } }] } } });
  assert.deepEqual(f.shared.deletedCacheResidue(ctx), []);
  assert.deepEqual(f.shared.emptyNativeCache(ctx).map((r) => r.id), [empty]);
  for (const extra of [{ chat_type: 'group' }, { sender_id: 'other' }, { synthetic: true }]) {
    assert.match(await f.send('/delete', 'empty-cache', extra), /仅支持主用户/);
  }
  const preview = await f.send('/delete', 'empty-cache');
  assert.match(preview, /空缓存预览（1 条）/);
  const cmd = preview.match(/delete empty-cache [a-f0-9]{8}/)[0];
  assert.ok(fs.existsSync(env(empty)));
  assert.match(await f.send('/confirm', cmd), /清理 1 条受管空缓存/);
  assert.match(await f.send('/confirm', cmd), /不存在/);
  assert.ok(!fs.existsSync(env(empty)));
  for (const id of [used, nonempty, active, personal]) assert.ok(fs.existsSync(env(id)));
});

test('S22 cache sweep rejects a new active run, new files, linked directories and mismatched confirmation', async (t) => {
  const f = managed(t, 'claude');
  const folder = path.join(f.home, 'session-env', uuid());
  fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(f.desktop, path.join(f.home, 'session-env', uuid()), process.platform === 'win32' ? 'junction' : 'dir');
  const before = f.shared.emptyNativeCache(ctx);
  assert.equal(before.length, 1);
  const runs = path.join(f.sibling, 'active-runs.json');
  write(runs, { runs: { job: { threadId: uuid() } } });
  assert.throws(() => f.shared.emptyNativeCache(ctx, before), /正在运行/);
  write(runs, { runs: {} });
  const cmd = (await f.send('/delete', 'empty-cache')).match(/delete empty-cache [a-f0-9]{8}/)[0];
  assert.match(await f.send('/confirm', cmd.replace('empty-cache', 'residue')), /不存在/);
  assert.match(await f.send('/confirm', cmd), /不存在/);
  fs.writeFileSync(path.join(folder, 'new'), 'keep');
  assert.throws(() => f.shared.emptyNativeCache(ctx, before), /变化/);
  assert.ok(fs.existsSync(f.desktop));
  assert.equal(fs.readFileSync(path.join(folder, 'new'), 'utf8'), 'keep');
});

test('H72-02 empty-cache selects only never-started, private managed Antigravity summaries and rechecks under lock', async (t) => {
  const f = managed(t, 'antigravity');
  const dir = path.join(f.home, 'antigravity-cli');
  fs.mkdirSync(path.join(dir, 'conversations'), { recursive: true });
  const empty = uuid(), running = uuid(), bound = uuid(), pending = uuid(), withFile = uuid(), used = uuid(), other = uuid(), parent = uuid(), child = uuid();
  const db = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  try {
    db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, status TEXT, app_data_dir TEXT,
      not_fully_idle INTEGER DEFAULT 0,killed INTEGER DEFAULT 0,step_count INTEGER DEFAULT 0,title TEXT DEFAULT '',
      preview TEXT DEFAULT '',last_user_input_step_index INTEGER DEFAULT -1,last_user_input_time TEXT DEFAULT '0001-01-01',
      last_modified_time TEXT DEFAULT '0001-01-01',nesting_depth INTEGER DEFAULT 0,parent_conversation_id TEXT,
      battle_id TEXT,winning_conversation_id TEXT,group_id TEXT, workspace_uris TEXT);`);
    for (const id of [empty, running, bound, pending, withFile, used, other, parent, child]) {
      db.prepare(`INSERT INTO conversation_summaries(conversation_id,status,app_data_dir,workspace_uris,title,parent_conversation_id)
        VALUES(?,?,'antigravity-cli',?,?,?)`).run(id, id === running ? 'RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
          JSON.stringify([pathToFileURL(id === other ? f.desktop : f.workspace).href]), id === used ? 'kept' : '', id === child ? parent : '');
    }
    const cache = path.join(dir, 'jetbox_summaries_proto.pb');
    fs.writeFileSync(cache, 'binary unchanged');
    fs.writeFileSync(path.join(dir, 'conversations', withFile + '.pb'), 'keep');
    write(f.shared.catalogFile, { schemaVersion: 2, sessions: { live: { antigravitySessionId: bound, antigravitySessionLineage: [{ sessionId: pending }] } }, deleted: {} });
    const preview = f.shared.emptyNativeCache(ctx);
    assert.deepEqual(preview.map((r) => r.id), [empty]);
    db.prepare("UPDATE conversation_summaries SET status='RUNNING' WHERE conversation_id=?").run(empty);
    assert.throws(() => f.shared.emptyNativeCache(ctx, preview), /变化/);
    db.prepare("UPDATE conversation_summaries SET status='IDLE' WHERE conversation_id=?").run(empty);
    const cmd = (await f.send('/delete', 'empty-cache')).match(/delete empty-cache [a-f0-9]{8}/)[0];
    assert.match(await f.send('/confirm', cmd), /清理 1 条/);
    assert.equal(db.prepare('SELECT count(*) n FROM conversation_summaries').get().n, 8);
    assert.equal(db.prepare('SELECT 1 FROM conversation_summaries WHERE conversation_id=?').get(empty), undefined);
    assert.equal(fs.readFileSync(cache, 'utf8'), 'binary unchanged');
    assert.deepEqual(f.shared.emptyNativeCache(ctx), []);
  } finally { db.close(); }
});

test('H70-04 nested transcript updates cannot reuse an earlier native directory confirmation', (t) => {
  const f = managed(t, 'claude');
  const leaf = path.join(f.home, 'sub', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(leaf));
  fs.writeFileSync(leaf, 'first');
  const stamp = artifactRevision([f.home]);
  fs.appendFileSync(leaf, 'next');
  assert.notDeepEqual(artifactRevision([f.home]), stamp);
});
