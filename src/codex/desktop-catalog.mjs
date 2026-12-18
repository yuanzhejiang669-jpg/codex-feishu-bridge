import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// The desktop has a second catalog. The same UUID may exist on a cloud,
// remote or WSL host. Never infer a local host from the displayed title.
const local = "host_id = 'local' AND thread_id = ?";
const unavailable = () => new Error('无法核实本机桌面会话目录，请刷新桌面端后重新预览。');
const changed = () => new Error('桌面会话状态已变化，请重新预览。');
const generation = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function checkedDb(home, relative) {
  const root = path.resolve(home);
  const file = path.join(root, relative);
  for (const dir of new Set([root, path.dirname(file)])) {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!st) return null;
    if (!st.isDirectory() || st.isSymbolicLink()) throw unavailable();
  }
  let identity = null;
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const st = fs.lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
    if (!st) continue;
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n) throw unavailable();
    if (!suffix) identity = [String(st.dev), String(st.ino)];
    else if (!identity) throw unavailable();
  }
  return identity && { file, identity };
}

function openStore(file, write, work) {
  const db = new DatabaseSync(file, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout = 600; PRAGMA trusted_schema = OFF;');
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const result = work(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  } finally {
    db.close();
  }
}

// New desktops mirror specific global JSON hints in settings. Fingerprint
// the selected ID only, so deleting item A cannot invalidate item B when
// both share a single JSON array. No profile permissions or bindings here.
export function desktopHints(home, id, expected) {
  const store = checkedDb(home, '.codex-global-state.sqlite');
  if (!store) {
    if (expected) throw changed();
    return null;
  }
  return openStore(store.file, Boolean(expected), (db) => {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE tbl_name='settings' AND type IN ('trigger','view')").get()) throw unavailable();
    const entries = db.prepare(`SELECT key,value FROM settings WHERE scope='global' AND instr(value,?)>0
      AND (key IN ('electron-thread-read-state-v1','projectless-thread-ids','pinned-thread-ids',
        'thread-workspace-root-hints','thread-projectless-output-directories') OR key LIKE 'electron-owner-value:%')
      ORDER BY key`).all(id);
    const changes = [], parts = [];
    for (const { key, value } of entries) {
      const name = key.startsWith('electron-owner-value:') ? key.split(':')[1] : key;
      if (!['projectless-thread-ids', 'pinned-thread-ids', 'thread-workspace-root-hints', 'thread-projectless-output-directories'].includes(name)
          && key !== 'electron-thread-read-state-v1') continue;
      const data = JSON.parse(value);
      let next = data;
      const before = parts.length;
      const without = (list, address) => {
        if (!Array.isArray(list)) throw unavailable();
        const after = list.filter((v) => v !== id);
        if (list.length !== after.length) parts.push([key, address, list.length - after.length]);
        return after;
      };
      if (key === 'electron-thread-read-state-v1') {
        if (data?.version !== 1 || !data.unreadByIdentity || typeof data.unreadByIdentity !== 'object') throw unavailable();
        for (const [identity, hosts] of Object.entries(data.unreadByIdentity)) {
          for (const [host, ids] of Object.entries(hosts)) {
            if (/^local(?::[a-f0-9]{64})?$/i.test(host)) hosts[host] = without(ids, [identity, host]);
          }
        }
      } else if (name.endsWith('-ids')) {
        next = without(data, '');
      } else if (data && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, id)) {
        parts.push([key, id, data[id]]);
        delete data[id];
      }
      if (parts.length !== before) changes.push([JSON.stringify(next), key, value]);
    }
    const stamp = parts.length ? generation([store.identity, id, parts]) : null;
    if (expected) {
      if (stamp !== expected) throw changed();
      const update = db.prepare("UPDATE settings SET value=? WHERE scope='global' AND key=? AND value=?");
      for (const args of changes) if (update.run(...args).changes !== 1) throw changed();
    }
    return stamp;
  });
}

export function desktopThreadPinned(home, id) {
  const store = checkedDb(home, '.codex-global-state.sqlite');
  if (!store) return false;
  return openStore(store.file, false, (db) => {
    const keys = db.prepare("SELECT value FROM settings WHERE key LIKE '%pinned-thread-ids%' OR key LIKE '%unified-sidebar-pinned-order%'").all();
    // Different releases use ID arrays or nested local/remote pin objects.
    return keys.some(({ value }) => JSON.stringify(JSON.parse(value)).includes(id));
  });
}

function catalog(home, id, mutation) {
  const store = checkedDb(home, path.join('sqlite', 'codex.db'));
  if (!store) {
    if (mutation?.expected) throw changed();
    return null;
  }
  return openStore(store.file, Boolean(mutation), (db) => {
    const schema = db.prepare("SELECT name, type, tbl_name FROM sqlite_schema WHERE name LIKE 'local_thread_catalog%' OR name = 'active_chat_turns' OR (type = 'trigger' AND tbl_name LIKE 'local_thread_catalog%')").all();
    const tables = new Set(schema.filter((r) => r.type === 'table').map((r) => r.name));
    if (schema.some((r) => r.type === 'trigger' || r.type === 'view')) throw unavailable();
    if (tables.has('active_chat_turns') && db.prepare('SELECT 1 FROM active_chat_turns WHERE thread_id = ? LIMIT 1').get(id)) {
      throw new Error('桌面端对应线程正在运行，请完成后再操作。');
    }
    if (!tables.has('local_thread_catalog')) {
      if (mutation || [...tables].some((n) => n.startsWith('local_thread_catalog_'))) throw unavailable();
      return null;
    }
    if (tables.has('local_thread_catalog_scan_checkpoints') &&
        db.prepare("SELECT 1 FROM local_thread_catalog_scan_checkpoints WHERE host_id = 'local'").get()) {
      throw new Error('桌面端正在重建本机索引，请稍后重新预览。');
    }
    const cols = db.prepare('PRAGMA table_info(local_thread_catalog)').all();
    if (cols.find((r) => r.name === 'host_id')?.pk !== 1 || cols.find((r) => r.name === 'thread_id')?.pk !== 2) throw unavailable();
    const row = db.prepare(`SELECT * FROM local_thread_catalog WHERE ${local}`).get(id);
    if (!row) {
      if (mutation) throw changed();
      return null;
    }
    if (!tables.has('local_thread_catalog_hosts') || !tables.has('local_thread_catalog_metadata') ||
        !db.prepare("SELECT 1 FROM local_thread_catalog_hosts WHERE host_id='local' AND host_kind='local'").get() ||
        !db.prepare('SELECT 1 FROM local_thread_catalog_metadata WHERE id=1 AND typeof(catalog_revision)=\'integer\'').get() ||
        ![0, 1].includes(row.missing_candidate) || ![0, 1].includes(row.pending_observed_title) ||
        typeof row.display_title !== 'string' || row.thread_id !== id || row.host_id !== 'local') throw unavailable();
    const snapshot = generation([store.identity, row]);
    if (!mutation) return { snapshot, row };
    if (snapshot !== mutation.expected) throw changed();
    if (mutation.title) {
      const state = db.prepare("UPDATE local_thread_catalog_sync_state SET observation_sequence=observation_sequence+1 WHERE host_id='local' RETURNING observation_sequence").get();
      if (!state || !Number.isSafeInteger(state.observation_sequence)) throw unavailable();
      const result = db.prepare(`UPDATE local_thread_catalog SET display_title=?, observation_sequence=?
        WHERE ${local} AND missing_candidate=0 AND pending_observed_title=0`).run(mutation.title, state.observation_sequence, id);
      if (result.changes !== 1) throw changed();
    } else {
      if (db.prepare(`DELETE FROM local_thread_catalog WHERE ${local}`).run(id).changes !== 1) throw changed();
      if (db.prepare(`SELECT 1 FROM local_thread_catalog WHERE ${local}`).get(id)) throw unavailable();
    }
    if (db.prepare('UPDATE local_thread_catalog_metadata SET catalog_revision=catalog_revision+1 WHERE id=1').run().changes !== 1) throw unavailable();
    return true;
  });
}

export function desktopCatalogSnapshot(home, id) {
  return catalog(home, id)?.snapshot || null;
}

export function removeDesktopEntry(home, id, expected) {
  return expected ? catalog(home, id, { expected }) : false;
}

export function archiveCatalogSnapshot(home, id, allowedTitle) {
  const item = catalog(home, id);
  if (item && (item.row.pending_observed_title || item.row.missing_candidate ||
      (item.row.originator && item.row.originator !== 'codex-feishu-bridge') ||
      !allowedTitle(item.row.display_title))) throw changed();
  return item?.snapshot || null;
}

export function normalizeDesktopTitle(home, id, generatedPattern, title) {
  if (!title) return false;
  const item = catalog(home, id);
  if (!item || item.row.originator !== 'codex-feishu-bridge' || item.row.pending_observed_title ||
      item.row.missing_candidate || !generatedPattern.test(item.row.display_title)) return false;
  return catalog(home, id, { expected: item.snapshot, title });
}
