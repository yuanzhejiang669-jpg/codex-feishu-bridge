import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { forkProtectionError } from "./fork-lineage.mjs";

function openDb(dbPath, { readOnly = false } = {}) {
  const db = new DatabaseSync(dbPath, { readOnly });
  db.exec("PRAGMA busy_timeout = 10000;");
  return db;
}

function normalizeCellValue(value) {
  if (value instanceof Uint8Array) {
    try {
      return Buffer.from(value).toString("utf8");
    } catch {
      return Buffer.from(value).toString("hex");
    }
  }
  return value;
}

function normalizeRow(row) {
  if (!row || typeof row !== "object") return row;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = normalizeCellValue(value);
  }
  return out;
}

function quoteIdentifier(name) {
  return `"${String(name || "").replace(/"/g, "\"\"")}"`;
}

export function sqliteQueryAll(dbPath, sql, params = []) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const db = openDb(dbPath, { readOnly: true });
  try {
    const stmt = db.prepare(sql);
    return stmt.all(...params).map(normalizeRow);
  } finally {
    db.close();
  }
}

export function sqliteExecTransaction(dbPath, statementsWithParams = []) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found: ${dbPath}`);
  }
  const db = openDb(dbPath, { readOnly: false });
  let inTx = false;
  try {
    db.exec("BEGIN IMMEDIATE;");
    inTx = true;
    const results = [];
    for (const item of statementsWithParams) {
      const sql = typeof item === "string" ? item : item?.sql;
      const params = Array.isArray(item?.params) ? item.params : [];
      if (!sql || !String(sql).trim()) continue;
      if (params.length) {
        results.push(db.prepare(sql).run(...params));
      } else {
        results.push(db.prepare(sql).run());
      }
    }
    db.exec("COMMIT;");
    inTx = false;
    return results;
  } catch (error) {
    if (inTx) {
      try { db.exec("ROLLBACK;"); } catch {}
    }
    throw error;
  } finally {
    db.close();
  }
}

export function sqliteTableSet(dbPath) {
  const rows = sqliteQueryAll(dbPath, "SELECT name FROM sqlite_master WHERE type = 'table';");
  return new Set(rows.map((row) => String(row.name || "")).filter(Boolean));
}

export function sqliteTableColumns(dbPath, tableName) {
  const safeName = quoteIdentifier(tableName);
  const rows = sqliteQueryAll(dbPath, `PRAGMA table_info(${safeName});`);
  return new Set(rows.map((row) => String(row.name || "")).filter(Boolean));
}

export function upsertCodexThreadRow(dbPath, record) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found: ${dbPath}`);
  }
  const tableColumns = sqliteTableColumns(dbPath, "threads");
  let columns;
  let values;
  if (Array.isArray(record?.columns) && Array.isArray(record?.values)) {
    columns = [];
    values = [];
    for (let i = 0; i < record.columns.length; i += 1) {
      const col = String(record.columns[i] || "");
      if (!tableColumns.has(col)) continue;
      columns.push(col);
      values.push(record.values[i] ?? null);
    }
  } else if (record && typeof record === "object") {
    columns = Object.keys(record).filter((col) => tableColumns.has(col));
    values = columns.map((col) => record[col] ?? null);
  } else {
    throw new Error("Invalid thread record for upsert");
  }

  if (!columns.length || !columns.includes("id")) {
    throw new Error("invalid columns: id column is required for threads upsert");
  }

  const safeValues = values.map((value) => {
    if (typeof value === "boolean") return value ? 1 : 0;
    return value ?? null;
  });

  const quotedCols = columns.map(quoteIdentifier);
  const placeholders = columns.map(() => "?").join(", ");
  const updates = quotedCols
    .filter((name) => name !== '"id"')
    .map((name) => `${name} = excluded.${name}`)
    .join(", ");
  const sql = updates
    ? `INSERT INTO threads (${quotedCols.join(", ")}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`
    : `INSERT INTO threads (${quotedCols.join(", ")}) VALUES (${placeholders}) ON CONFLICT(id) DO NOTHING`;

  sqliteExecTransaction(dbPath, [{ sql, params: safeValues }]);
}

// Codex keeps turn content in a separate projection even when a rollout and
// the primary thread row no longer exist. Only touch known, thread-keyed rows.
const historyTables = ["thread_items", "thread_realtime_items", "thread_turns", "thread_history_projection_state"];
const stateTables = ["thread_attachments", "guardian_review_feedback", "thread_read_receipts"];

const otherTables = {
  "goals_1.sqlite": ["thread_goal_continuation_deferrals", "thread_goals"],
  "memories_1.sqlite": ["stage1_outputs"],
  "queue_1.sqlite": ["queued_thread_revisions"],
  "turn_metadata_1.sqlite": [],
};
export const auxiliaryStores = Object.keys(otherTables);
export function latestTurnBusy(file, id) {
  if (!fs.existsSync(file)) return false;
  const db = openDb(file, { readOnly: true });
  try {
    const cols = db.prepare('PRAGMA table_info(thread_turns)').all().map((r) => r.name);
    if (!cols.includes('status') || !cols.includes('rollout_ordinal')) return false;
    const row = db.prepare('SELECT status FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1').get(id);
    return /^(?:in_?progress|running|pending)$/i.test(row?.status || '');
  } finally { db.close(); }
}

export function threadRelatedRows(file, id, { history = false, remove = false } = {}) {
  if (!fs.existsSync(file)) return 0;
  const db = openDb(file, { readOnly: !remove });
  try {
    if (remove) db.exec("BEGIN IMMEDIATE");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    let count = 0;
    const store = path.basename(file);
    if (store === 'queue_1.sqlite' && tables.has('queued_items') &&
        db.prepare('SELECT 1 FROM queued_items WHERE thread_id = ? LIMIT 1').get(id)) {
      throw new Error('仍有排队中的原生消息，请等待任务完成后再删除。');
    }
    if (store === 'goals_1.sqlite' && tables.has('thread_goals') &&
        db.prepare("SELECT 1 FROM thread_goals WHERE thread_id = ? AND lower(status) IN ('active','running','inprogress') LIMIT 1").get(id)) {
      throw new Error('原生目标仍在运行，请先结束目标。');
    }
    if (store === 'turn_metadata_1.sqlite' && tables.has('turns')) {
      if (remove) {
        if (tables.has('facts')) db.prepare('DELETE FROM facts WHERE turn IN (SELECT id FROM turns WHERE rollout = ?)').run(id);
        db.prepare('DELETE FROM turns WHERE rollout = ?').run(id);
      }
      count += Number(db.prepare('SELECT count(*) AS n FROM turns WHERE rollout = ?').get(id).n);
    }
    for (const name of history ? historyTables : (otherTables[store] || stateTables)) {
      if (!tables.has(name)) continue;
      const target = `${quoteIdentifier(name)} WHERE thread_id = ?`;
      if (remove) db.prepare(`DELETE FROM ${target}`).run(id);
      count += Number(db.prepare(`SELECT count(*) AS total FROM ${target}`).get(id).total);
    }
    if (remove) {
      if (count) throw new Error("关联记录仍有残留。");
      db.exec("COMMIT");
    }
    return count;
  } catch (error) {
    if (remove) { try { db.exec("ROLLBACK"); } catch {} }
    throw error;
  } finally {
    db.close();
  }
}

export function deleteCodexThreadRows(dbPath, threadId) {
  const id = String(threadId || "").trim();
  if (!id) throw new Error("thread id is required");
  if (!dbPath || !fs.existsSync(dbPath)) {
    throw new Error(`Codex state database not found: ${dbPath}`);
  }

  const db = openDb(dbPath, { readOnly: false });
  let inTx = false;
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table';").all()
        .map((row) => String(row.name || ""))
        .filter(Boolean),
    );
    if (!tables.has("threads")) {
      throw new Error("Unsupported local storage schema: missing threads table");
    }

    const columnsOf = (tableName) => new Set(
      db.prepare(`PRAGMA table_info(${quoteIdentifier(tableName)});`).all()
        .map((row) => String(row.name || ""))
        .filter(Boolean),
    );

    const statements = [];
    const addByThreadIdIfPossible = (tableName) => {
      if (!tables.has(tableName)) return;
      const cols = columnsOf(tableName);
      if (cols.has("thread_id")) {
        statements.push({ sql: `DELETE FROM ${quoteIdentifier(tableName)} WHERE thread_id = ?`, params: [id] });
      } else if (cols.has("id")) {
        statements.push({ sql: `DELETE FROM ${quoteIdentifier(tableName)} WHERE id = ?`, params: [id] });
      }
    };

    if (tables.has("thread_dynamic_tools")) {
      statements.push({ sql: 'DELETE FROM "thread_dynamic_tools" WHERE thread_id = ?', params: [id] });
    }
    for (const name of stateTables) addByThreadIdIfPossible(name);
    addByThreadIdIfPossible("thread_goals");
    addByThreadIdIfPossible("thread_goal");
    if (tables.has("thread_spawn_edges")) {
      statements.push({
        sql: 'DELETE FROM "thread_spawn_edges" WHERE parent_thread_id = ? OR child_thread_id = ?',
        params: [id, id],
      });
    }
    addByThreadIdIfPossible("stage1_outputs");
    if (tables.has("agent_job_items")) {
      statements.push({
        sql: 'UPDATE "agent_job_items" SET assigned_thread_id = NULL WHERE assigned_thread_id = ?',
        params: [id],
      });
    }
    if (tables.has("messages")) {
      statements.push({ sql: 'DELETE FROM "messages" WHERE session_id = ?', params: [id] });
    }
    if (tables.has("sessions")) {
      statements.push({ sql: 'DELETE FROM "sessions" WHERE id = ?', params: [id] });
    }
    statements.push({ sql: 'DELETE FROM "threads" WHERE id = ?', params: [id] });

    db.exec("BEGIN IMMEDIATE;");
    inTx = true;
    if (columnsOf("threads").has("forked_from_id") &&
        db.prepare("SELECT 1 FROM threads WHERE forked_from_id = ? COLLATE NOCASE LIMIT 1").get(id)) {
      throw forkProtectionError();
    }
    for (const stmt of statements) {
      db.prepare(stmt.sql).run(...stmt.params);
    }
    db.exec("COMMIT;");
    inTx = false;
  } catch (error) {
    if (inTx) {
      try { db.exec("ROLLBACK;"); } catch {}
    }
    throw error;
  } finally {
    db.close();
  }
}
