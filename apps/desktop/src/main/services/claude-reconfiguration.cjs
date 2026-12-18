const crypto = require('node:crypto');
const { writeAtomicFile } = require('./atomic-file.cjs');
const fs = require('node:fs');
const path = require('node:path');

function statePath(dataRoot, engine = 'claude') { return path.join(dataRoot, engine === 'antigravity' ? 'antigravity-pending-restarts.json' : 'claude-pending-restarts.json'); }
function readPending(dataRoot, engine) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(dataRoot, engine), 'utf8').replace(/^\uFEFF/, ''));
    if (!state?.bots || typeof state.bots !== 'object' || Array.isArray(state.bots)
        || Object.values(state.bots).some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
      throw new Error('重载队列格式损坏，已保留原文件');
    }
    return state;
  }
  catch (error) { if (error.code === 'ENOENT') return { schemaVersion: 1, bots: {} }; throw error; }
}
function writePending(dataRoot, state, engine) {
  writeAtomicFile(statePath(dataRoot, engine), JSON.stringify(state, null, 2) + '\n');
}
function clearClaudePending(dataRoot, names, engine = 'claude') {
  const state = readPending(dataRoot, engine);
  let changed = false;
  for (const name of names) {
    if (!Object.hasOwn(state.bots, name)) continue;
    delete state.bots[name];
    changed = true;
  }
  if (changed) writePending(dataRoot, state, engine);
  return changed;
}
function queueClaudeReconfiguration(dataRoot, names, engine = 'claude', options = {}) {
  const { stoppedByUpdate = false, error = '', lastAttemptAt = 0 } = options;
  const state = readPending(dataRoot, engine);
  for (const name of names) state.bots[name] = {
    revision: crypto.randomUUID(), requestedAt: Date.now(), stoppedByUpdate, error,
    ...(lastAttemptAt ? { lastAttemptAt } : {}),
  };
  writePending(dataRoot, state, engine);
  return Object.keys(state.bots);
}
async function processClaudeReconfiguration(options) {
  const engine = options.engine || 'claude';
  const state = readPending(options.dataRoot, engine);
  const result = { restarted: [], pending: [], deferred: [], failed: [] };
  const entries = Object.entries(state.bots);
  if (!entries.length) return result;
  const initialBots = await Promise.resolve(options.inspectBots());
  const initialByName = new Map(initialBots.map((item) => [item.name, item]));
  for (const [name] of entries) {
    const bot = initialByName.get(name);
    if (bot && bot.engine !== engine) throw new Error('Claude 更新队列包含其他内核 Bot');
  }
  const concurrency = Math.max(1, Math.min(8, Number(options.concurrency) || 4, entries.length));
  const iter = entries.values();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (const [name, entry] of iter) {
      const bot = initialByName.get(name);
      const shouldRestart = Boolean(bot?.online || entry.stoppedByUpdate);
      let done = !bot || !shouldRestart;
      if (!done && bot.activeRunCount > 0) { result.pending.push(name); continue; }
      if (!done && entry.lastAttemptAt && Date.now() - entry.lastAttemptAt < 60_000) { result.deferred.push(name); continue; }
      try {
        if (bot?.online) {
          const current = readPending(options.dataRoot, engine);
          if (current.bots[name]?.revision !== entry.revision) continue;
          current.bots[name].stoppedByUpdate = true;
          writePending(options.dataRoot, current, engine);
          const stopped = await options.stopBot(name);
          const stillOnline = stopped && typeof stopped.online === 'boolean'
            ? stopped.online
            : Boolean((await Promise.resolve(options.inspectBots())).find((item) => item.name === name)?.online);
          if (stillOnline) {
            result.pending.push(name); continue;
          }
        }
        if (bot && shouldRestart) {
          const started = await options.startBot(name);
          if (started && started.online === false) throw new Error('Claude Bot 未能恢复运行');
          result.restarted.push(name); done = true;
        }
      } catch (error) {
        if (error.code === 'BOT_ACTIVE') { result.pending.push(name); continue; }
        result.failed.push({ name, error: String(error.message || error) });
        const current = readPending(options.dataRoot, engine);
        if (current.bots[name]?.revision === entry.revision) {
          current.bots[name].error = String(error.message || error);
          current.bots[name].lastAttemptAt = Date.now(); writePending(options.dataRoot, current, engine);
        }
      }
      if (done) {
        const current = readPending(options.dataRoot, engine);
        if (current.bots[name]?.revision === entry.revision) { delete current.bots[name]; writePending(options.dataRoot, current, engine); }
      }
    }
  }));
  return result;
}
module.exports = { clearClaudePending, processClaudeReconfiguration, queueClaudeReconfiguration, readPending, statePath };
