const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeAtomicFile } = require('./atomic-file.cjs');
const { TOML } = require("./diagnostics.cjs");
const fileFor = root => path.join(root, 'codex-pending-reloads.json');
function read(root) {
  try {
    const state = JSON.parse(fs.readFileSync(fileFor(root), 'utf8').replace(/^\uFEFF/, ''));
    if (!state?.bots || typeof state.bots !== 'object' || Array.isArray(state.bots)
        || Object.values(state.bots).some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
      throw new Error('重载队列格式损坏，已保留原文件');
    }
    return state;
  }
  catch (e) { if (e.code !== 'ENOENT') throw e; return { version: 1, bots: {} }; }
}
function write(root, state) {
  writeAtomicFile(fileFor(root), JSON.stringify(state, null, 2) + '\n');
}
function queueCodexCredentialReload(dataRoot, bots, envKey) {
  const state = read(dataRoot), names = [];
  for (const bot of bots) {
    if (['claude', 'antigravity'].includes(bot.engine) || bot.provider?.mode === 'custom' && bot.provider.envKey === envKey) continue;
    let config;
    try { config = TOML.parse(fs.readFileSync(path.join(bot.codexHome, 'config.toml'), 'utf8').replace(/^\uFEFF/, "")); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!Object.values(config.model_providers || {}).some(p => p.env_key === envKey)) continue;
    state.bots[bot.name] = { revision: crypto.randomUUID(), requestedAt: Date.now(), stoppedByUpdate: false };
    names.push(bot.name);
  }
  write(dataRoot, state); return names;
}
async function processCodexCredentialReload(options) {
  const result = { pending: [], restarted: [], failed: [] };
  const entries = Object.entries(read(options.dataRoot).bots);
  if (!entries.length) return result;
  const initialBots = await Promise.resolve(options.inspectBots());
  const initialByName = new Map(initialBots.map((b) => [b.name, b]));
  for (const [name] of entries) {
    const bot = initialByName.get(name);
    if (['claude', 'antigravity'].includes(bot?.engine)) throw new Error('Codex 重载队列不能操作 Claude Bot');
  }
  const concurrency = Math.max(1, Math.min(8, Number(options.concurrency) || 4, entries.length));
  const iter = entries.values();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (const [name, entry] of iter) {
      const bot = initialByName.get(name);
      if (bot?.online && bot.activeRunCount > 0 || entry.lastAttemptAt && Date.now() - entry.lastAttemptAt < 60000) { result.pending.push(name); continue; }
      const update = fn => { const state = read(options.dataRoot); if (state.bots[name]?.revision === entry.revision) { fn(state); write(options.dataRoot, state); } };
      try {
        const shouldRestart = Boolean(bot?.online || entry.stoppedByUpdate);
        if (bot?.online) {
          // Persist restart intent before stop so a desktop crash between stop
          // and start cannot forget a previously online Bot.
          update(state => { state.bots[name].stoppedByUpdate = true; });
          const stopped = await options.stopBot(name);
          const stillOnline = stopped && typeof stopped.online === 'boolean'
            ? stopped.online
            : Boolean((await Promise.resolve(options.inspectBots())).find(b => b.name === name)?.online);
          if (stillOnline) { result.pending.push(name); continue; }
        }
        if (bot && shouldRestart) {
          const started = await options.startBot(name);
          if (started?.online === false) throw new Error('Bot 重载后尚未恢复在线');
          result.restarted.push(name);
        }
        update(state => { delete state.bots[name]; });
      } catch (e) {
        if (e.code === 'BOT_ACTIVE') { result.pending.push(name); continue; }
        update(state => { state.bots[name].lastAttemptAt = Date.now(); state.bots[name].error = 'Bot 重载失败，请查看运行日志'; });
        result.failed.push(name);
      }
    }
  }));
  return result;
}
function clearCodexPendingReload(dataRoot, names) {
  const state = read(dataRoot);
  let changed = false;
  for (const name of names) {
    if (!Object.hasOwn(state.bots, name)) continue;
    delete state.bots[name];
    changed = true;
  }
  if (changed) write(dataRoot, state);
  return changed;
}
function queueCodexBotReload(dataRoot, names, options = {}) {
  const { stoppedByUpdate = false, error = '', lastAttemptAt = 0 } = options;
  const state = read(dataRoot);
  const queued = [];
  for (const name of [...new Set((names || []).map((item) => String(item || '').trim()).filter(Boolean))]) {
    state.bots[name] = {
      revision: crypto.randomUUID(), requestedAt: Date.now(), stoppedByUpdate, error,
      ...(lastAttemptAt ? { lastAttemptAt } : {}),
    };
    queued.push(name);
  }
  write(dataRoot, state);
  return queued;
}
module.exports = { clearCodexPendingReload, queueCodexBotReload, queueCodexCredentialReload, processCodexCredentialReload, readPendingCodexReload: read };
