import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { sessionPage } from '../src/sessions/list-page.mjs';
import { createSessionStore } from '../src/sessions/store.mjs';
import { createSessionInventory } from '../src/sessions/inventory.mjs';
import { listClaudeNativeSessions, countClaudeNativeSessions } from '../src/claude/native-sessions.mjs';

function tempDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-list-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('retention is independent of Feishu page size, including the oldest active native binding', t => {
  const sessionsPath = path.join(tempDir(t), 'sessions.json');
  const rows = Array.from({ length: 315 }, (_, i) => ({
    id: 'session' + i, codexThreadId: 'native' + i, title: 'item' + i,
    createdAt: i + 100, updatedAt: i + 100, messages: [],
  }));
  fs.writeFileSync(sessionsPath, JSON.stringify({ chats: { c: { currentSessionId: rows[0].id, sessions: rows } } }));
  const open = limit => createSessionStore({ sessionsPath, ...createSessionInventory({ CONFIG: { listLimit: limit } }), preserveSessionIdentity: true });
  const adapter = open(100);
  assert.equal(adapter.getSession('c').id, rows[0].id);
  adapter.resetSession('c', 'new');
  const restored = open(10).getChatState('c').sessions;
  assert.equal(restored.length, 316);
  assert.deepEqual(new Set(restored.map(r => r.codexThreadId).filter(Boolean)), new Set(rows.map(r => r.codexThreadId)));
});

test('view paging keeps original indices and scope without trimming bindings', () => {
  const rows = Array.from({length: 315}, (_, i) => ({index: 2 * i + 1}));
  const page = sessionPage(rows, { rest: 'all 2', mode: 'all', limit: 100 });
  assert.equal(page.start, 100);
  assert.equal(page.items[0].index, 201);
  assert.match(page.hint, /\/list all 3/);
  const last = sessionPage(rows, { rest: 'residue 4', mode: 'residue' });
  assert.equal(last.items.length, 15);
  assert.match(last.hint, /\/list residue 3/);
  assert.equal(rows.length, 315);
});

test('Claude native list can enumerate beyond 300 UUIDs and preserves caller bounds for previews', t => {
  const claudeHome = tempDir(t);
  const project = path.join(claudeHome, 'projects', 'abc');
  fs.mkdirSync(project, { recursive: true });
  for (let i = 0; i < 311; i++) {
    fs.writeFileSync(path.join(project, 'cafe2345-1122-4021-8011-' + String(i).padStart(12, '0') + '.jsonl'), '{}\n');
  }
  assert.equal(listClaudeNativeSessions({ claudeHome, limit: 7 }).length, 7);
  assert.equal(listClaudeNativeSessions({ claudeHome, limit: Infinity }).length, 311);
  assert.equal(countClaudeNativeSessions({ claudeHome, limit: Infinity }), 311);
});
