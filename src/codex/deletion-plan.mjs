import fs from 'node:fs';
import path from 'node:path';
import { nativeRefs, assertExclusiveRefs } from '../sessions/delete-plan.mjs';
import { stateDirsForCodexHome } from '../sessions/codex-home-registry.mjs';

function readState(dir, name, field) {
  const file = path.join(dir, name);
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    if (stat.isSymbolicLink() || !stat.isFile() || path.relative(file, fs.realpathSync(file))) throw new Error();
    const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))[field];
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error(`无法可靠核实 ${name} 的会话归属或运行状态，已拒绝删除。`);
  }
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
