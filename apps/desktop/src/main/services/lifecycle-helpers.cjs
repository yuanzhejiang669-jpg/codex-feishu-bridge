const DEFAULT_BOOTSTRAP_CONCURRENCY = 4;
const DEFAULT_QUIT_STOP_CONCURRENCY = 6;

async function runBoundedPool(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  const results = new Array(list.length);
  let cursor = 0;

  async function next() {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      const item = list[index];
      try {
        const value = await worker(item, index);
        results[index] = { item, ok: true, value };
      } catch (error) {
        results[index] = {
          item,
          ok: false,
          error: String(error?.message || error || "未知错误"),
        };
      }
    }
  }

  const workers = [];
  const count = Math.min(limit, list.length);
  for (let i = 0; i < count; i += 1) {
    workers.push(next());
  }
  await Promise.all(workers);
  return results;
}

function planDesktopQuit(bots) {
  const list = Array.isArray(bots) ? bots : [];
  const onlineBots = list.filter((bot) => Boolean(bot && bot.online));
  const activeBots = onlineBots
    .filter((bot) => Number(bot.activeRunCount || 0) > 0)
    .map((bot) => ({
      name: String(bot.name || ""),
      label: String(bot.label || bot.name || ""),
      activeRunCount: Number(bot.activeRunCount || 0),
    }));
  const activeRunTotal = activeBots.reduce((sum, bot) => sum + bot.activeRunCount, 0);
  return {
    onlineBots,
    onlineNames: onlineBots.map((bot) => String(bot.name || "")).filter(Boolean),
    activeBots,
    activeRunTotal,
    hasActiveRuns: activeBots.length > 0,
  };
}

function formatActiveQuitDetail(activeBots, maxShown = 8) {
  const list = Array.isArray(activeBots) ? activeBots : [];
  if (!list.length) return "";
  const shown = list.slice(0, maxShown).map((bot) => {
    const label = bot.label && bot.label !== bot.name ? `${bot.label} (${bot.name})` : bot.name;
    return `• ${label}：${bot.activeRunCount} 个活动任务`;
  });
  if (list.length > maxShown) {
    shown.push(`• 其余 ${list.length - maxShown} 个 Bot 也有正在执行的任务`);
  }
  return [
    "以下受管 Bot 当前仍有任务在执行，直接退出将会中止这些任务：",
    "",
    ...shown,
    "",
    "你也可以选择“仅退出界面”，保留所有后台 Bot 继续执行；或者选择“取消退出”。",
  ].join("\n");
}

async function bootstrapAutoStartBots(options = {}) {
  const inspectBots = options.inspectBots;
  const startBot = options.startBot;
  if (typeof inspectBots !== "function" || typeof startBot !== "function") {
    throw new TypeError("bootstrapAutoStartBots requires inspectBots and startBot");
  }
  const concurrency = Math.max(1, Math.floor(Number(options.concurrency || DEFAULT_BOOTSTRAP_CONCURRENCY)));
  const shouldAbort = typeof options.shouldAbort === "function" ? options.shouldAbort : () => false;
  if (shouldAbort()) {
    return { total: 0, started: [], failed: [], skipped: [] };
  }
  const bots = await Promise.resolve(inspectBots());
  const targets = (Array.isArray(bots) ? bots : [])
    .filter((bot) => Boolean(bot && bot.autoStart === true && !bot.online && bot.name));
  if (!targets.length) {
    return { total: 0, started: [], failed: [], skipped: [] };
  }

  const started = [];
  const failed = [];
  const skipped = [];
  await runBoundedPool(targets, concurrency, async (bot) => {
    if (shouldAbort()) {
      skipped.push(bot.name);
      return;
    }
    try {
      await startBot(bot.name);
      started.push(bot.name);
      options.onBotStarted?.(bot.name);
    } catch (error) {
      const message = String(error?.message || error || "启动失败");
      failed.push({ name: bot.name, error: message });
      options.onBotFailed?.(bot.name, message);
    }
  });
  return { total: targets.length, started, failed, skipped };
}

async function stopAllManagedBotsOnQuit(options = {}) {
  const inspectBots = options.inspectBots;
  const stopBot = options.stopBot;
  if (typeof inspectBots !== "function" || typeof stopBot !== "function") {
    throw new TypeError("stopAllManagedBotsOnQuit requires inspectBots and stopBot");
  }
  const force = options.force === true;
  const concurrency = Math.max(1, Math.floor(Number(options.concurrency || DEFAULT_QUIT_STOP_CONCURRENCY)));
  const bots = await Promise.resolve(inspectBots());
  const targets = (Array.isArray(bots) ? bots : [])
    .filter((bot) => Boolean(bot && bot.online && bot.name));
  if (!targets.length) {
    return { total: 0, stopped: [], failed: [] };
  }

  const stopped = [];
  const failed = [];
  await runBoundedPool(targets, concurrency, async (bot) => {
    try {
      await stopBot(bot.name, { force });
      stopped.push(bot.name);
    } catch (error) {
      failed.push({
        name: bot.name,
        error: String(error?.message || error || "停止失败"),
      });
    }
  });
  return { total: targets.length, stopped, failed };
}

module.exports = {
  DEFAULT_BOOTSTRAP_CONCURRENCY,
  DEFAULT_QUIT_STOP_CONCURRENCY,
  bootstrapAutoStartBots,
  formatActiveQuitDetail,
  planDesktopQuit,
  runBoundedPool,
  stopAllManagedBotsOnQuit,
};
