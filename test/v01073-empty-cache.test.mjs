import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createCommandRouter } from '../src/commands/router.mjs';
import { createSessionInventory } from '../src/sessions/inventory.mjs';
import { createSessionStore } from '../src/sessions/store.mjs';

const blank = (id, extra = {}) => ({ id, engine: 'codex', messages: [], title: '新会话',
  createdAt: 1234, updatedAt: 1234, codexThreadId: '', ...extra });
const original = '00000000-0000-4000-9000-000000000123';

function fixture(t, extras = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-blank-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  const runs = path.join(dir, 'active-runs.json');
  const state = { v: 3, chats: {
    dm: { chatType: 'p2p', currentSessionId: '01020304', sessions: [
      blank('01020304'), blank('6ba05eb4'), ...extras,
      blank('a1234567', { codexThreadId: original, messages: [{ role: 'user', content: 'keep' }] }),
    ] },
    other: { currentSessionId: 'aaa00011', sessions: [blank('aaa00011'), blank('aaa00022')] },
  } };
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(state));
  fs.writeFileSync(runs, '{"runs":{}}');
  const config = { engine: 'codex', stateDir: dir, deleteConfirmTtlMs: 300000, listLimit: 100 };
  const inv = createSessionInventory({ CONFIG: config });
  const store = createSessionStore({ sessionsPath: file, ...inv, preserveSessionIdentity: true });
  const chat = store.getChatState('dm');
  const replies = [];
  const deps = { CONFIG: config, ENGINE_LABEL: 'Codex', sessions: store.sessions,
    sessionStore: store, saveSessions: store.saveSessions, activeCodexJobs: new Map(),
    activeGoalRuns: new Map(), pendingEventsForChat: () => 0, pendingDeleteConfirmations: new Map(),
    recordChatScope: (chatId, e) => ({ chatId, chatType: e.chat_type, senderId: e.sender_id, primaryOwnerOpenId: 'owner' }),
    sendMarkdown: async (_, s) => replies.push(s), sendText: async (_, s) => replies.push(s), log() {} };
  const router = createCommandRouter(deps);
  const send = async (name, rest, more) => {
    const n = replies.length;
    await router.handleCommand({ chat_id: 'dm', sender_id: 'owner', chat_type: 'p2p', message_id: 'm' + n, ...more }, { name, rest });
    assert.equal(replies.length, n + 1);
    return replies.at(-1);
  };
  const preview = (more) => send('/delete', 'empty-cache', more);
  const code = async () => {
    const text = await preview();
    assert.match(text, /delete empty-cache [a-f0-9]{8}/);
    return text.match(/delete empty-cache [a-f0-9]{8}/)[0];
  };
  const confirm = (cmd, more) => send('/confirm', cmd, more);
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return { dir, file, runs, deps, state, chat, store, read, send, preview, code, confirm };
}

test('H73-02 Codex previews only idle unused placeholders, confirms atomically and preserves both current and sibling records', async t => {
  const keep = [
    { title: '论文' }, { userRenamed: true }, { messages: [{ role: 'user', content: '' }] }, { initialGoal: 'draft' },
    { codexThreadLineage: [{ threadId: original }] }, { pendingProviderHandoff: { sourceNativeId: original } },
    { providerSwitchTransaction: { from: 'x' } }, { codexThreadTransition: { source: original } },
    { pendingNativeInputs: [{ text: 'hold', id: '1' }] }, { lastCompactedAt: 123 }, { lastTokenUsage: { count: 4 } },
    { lastGoal: { text: 'do' } }, { lastFailure: { kind: 'retry' } }, { codexRenamedThreadId: original },
    { modelOverride: 'configured' }, { providerBundleOverride: 'configured' }, { ownerOpenId: 'not-owner' },
    { originChatId: 'other' }, { engine: 'claude' }, { futureState: true }, { messages: null },
  ].map((e, i) => blank((10000000+i).toString(), e));
  const f = fixture(t, [blank('00000888', {title:'默认会话'}), ...keep]);
  const before = fs.readFileSync(f.file);
  const card = await f.preview();
  assert.match(card, /空缓存预览（2 条）/);
  assert.match(card, /6ba05eb4/);
  assert.match(card, /00000888/);
  assert.doesNotMatch(card, /01020304|aaa00022|a1234567/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  const cmd = card.match(/delete empty-cache [a-f0-9]{8}/)[0];
  assert.match(await f.confirm(cmd), /清理 2 条/);
  f.state.chats.dm.sessions.splice(1, 2);
  assert.deepEqual(f.read(), f.state);
  assert.deepEqual(f.chat.sessions.map(s=>s.id), f.state.chats.dm.sessions.map(s=>s.id));
  assert.match(await f.confirm(cmd), /不存在|已过期/);
  assert.match(await f.preview(), /未发现/);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['active-runs.json','sessions.json']);
});

test('H73-02 Codex cleanup rejects card, non-owner, group, copied, expired and replaced confirmations', async t => {
  const f = fixture(t);
  for (const more of [{ synthetic: true }, { sender_id: 'guest' }, { chat_type: 'group' }]) {
    assert.match(await f.preview(more), /仅支持主用户/);
    assert.match(await f.confirm(await f.code(), more), /仅支持主用户/);
  }
  assert.match(await f.confirm(await f.code(), {chat_id:'other'}), /不存在|不匹配/);
  const old = await f.code();
  await f.code();
  assert.match(await f.confirm(old), /不存在|不匹配/);
  const next = await f.code();
  assert.match(await f.confirm(next.replace('empty-cache','residue')), /不存在|不匹配/);
  f.deps.CONFIG.deleteConfirmTtlMs = -1;
  assert.match(await f.confirm(await f.code()), /过期/);
  assert.deepEqual(f.read(), f.state);
});

test('H73-02 changed Codex cache, persisted data and active or queued work block stale confirmation of the whole batch', async t => {
  for (const change of [
    f=>{f.chat.sessions[1].codexThreadId = original;},
    f=>{f.chat.currentSessionId = '6ba05eb4';},
    f=>{f.chat.sessions[1].messages.push({role:'user',content:'edit'});},
    f=>{f.chat.sessions[1].updatedAt++;},
    f=>{const d=f.read(); d.chats.dm.sessions[1].title='edited'; fs.writeFileSync(f.file,JSON.stringify(d));},
    f=>{fs.writeFileSync(f.runs, JSON.stringify({ runs:{ m:{chatId:'dm',sessionId:'6ba05eb4'} } }));},
    f=>{fs.writeFileSync(f.runs,'{');},
    f=>{fs.renameSync(f.runs,f.runs+'.missing');},
    f=>{f.deps.activeRuns={runs:{ m:{chatId:'dm',sessionId:'6ba05eb4'} }};},
    f=>{f.deps.eventDispatcher={isChatBusy:()=>true};},
    f=>{f.deps.pendingEventsForChat=()=>1;},
    f=>{f.deps.activeCodexJobs.set('dm',{sessionId:'6ba05eb4'});},
    f=>{f.deps.activeGoalRuns.set('dm',{});},
    f=>{f.deps.pendingAttachmentStore={pendingAttachmentsByChat:new Map([['dm',[{}]]])};},
  ]) {
    const f=fixture(t,[blank('00000012')]);
    const cmd=await f.code();
    change(f);
    const before=fs.readFileSync(f.file);
    assert.match(await f.confirm(cmd),/已变化|运行|有任务|队列|附件|无法|占用|异常/);
    assert.deepEqual(fs.readFileSync(f.file),before);
    assert.equal(f.chat.sessions.length,4);
  }
});

test('H73-02 atomic write failure preserves the confirmation targets in memory and on disk', async t => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  const cmd = await f.code();
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.file) throw Object.assign(new Error('simulated full disk'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  assert.match(await f.confirm(cmd), /指令失败/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(f.chat.sessions[1].id, '6ba05eb4');
  assert.match(await f.confirm(cmd), /不存在|过期/);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ['active-runs.json','sessions.json']);
});

test('H73-02 empty-cache protects current-only state, duplicate IDs, corrupted records and file links', async t=>{
  const f=fixture(t,[blank('6ba05eb4')]);
  assert.match(await f.preview(), /未发现|重复|异常/);
  const g=fixture(t);
  g.chat.sessions.splice(1);g.store.saveSessions();
  assert.match(await g.preview(), /未发现/);
  assert.equal(g.read().chats.dm.currentSessionId,'01020304');
  const file=path.join(g.dir,'other.json');
  fs.writeFileSync(file,'{"chats":{}}');
  const h=fixture(t);
  const cmd=await h.code();
  fs.renameSync(h.file, path.join(h.dir,'prev.json'));
  fs.linkSync(file,h.file);
  assert.match(await h.confirm(cmd), /链接|拒绝|无法|异常/);
  assert.equal(fs.readFileSync(file,'utf8'),'{"chats":{}}');
});
