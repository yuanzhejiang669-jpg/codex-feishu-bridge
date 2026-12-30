export const store = {
  desktopState: null,
  appVersion: "",
  loading: true,
  lastError: "",
  activeView: "overview",
  botFilters: {
    engine: "all",
    status: "all",
    search: "",
  },
  selectedBotNames: new Set(),
  activeDrawerBotName: "",
  drawerTab: "config",
  drawerFocusField: "",
  providerEngineTab: "codex",
  capabilityTab: "matrix",
  busyActions: new Set(),
  mcpHealth: null,
  androidPhone: null,
  restartProgress: null,
  registrationProgress: null,
  factoryProgress: null,
};

const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setState(patch) {
  if (typeof patch === "function") {
    patch(store);
  } else if (patch && typeof patch === "object") {
    Object.assign(store, patch);
  }
  for (const listener of listeners) {
    listener(store);
  }
}

export function normalizeEngine(engine) {
  const value = String(engine || "codex").trim().toLowerCase();
  if (value === "claude" || value === "antigravity") return value;
  return "codex";
}

export function engineLabel(engine) {
  const normalized = normalizeEngine(engine);
  if (normalized === "claude") return "Claude Code";
  if (normalized === "antigravity") return "Antigravity";
  return "Codex";
}

export function isBotFullAutoAuth(bot) {
  const engine = normalizeEngine(bot?.engine);
  if (engine === "claude") {
    return bot?.claude?.permissionMode === "bypassPermissions";
  }
  if (engine === "antigravity") {
    return bot?.antigravity?.permissionMode === "always-proceed";
  }
  return bot?.codex?.sandbox === "danger-full-access" && bot?.codex?.approvalPolicy === "never";
}

export function getManagedBots(state = store.desktopState) {
  return Array.isArray(state?.setup?.managedBots) ? state.setup.managedBots : [];
}

export function getFilteredBots(state = store.desktopState, filters = store.botFilters) {
  const bots = getManagedBots(state);
  const engineFilter = filters?.engine || "all";
  const statusFilter = filters?.status || "all";
  const query = String(filters?.search || "").trim().toLowerCase();

  return bots.filter((bot) => {
    const engine = normalizeEngine(bot.engine);
    if (engineFilter !== "all" && engine !== engineFilter) return false;
    if (statusFilter === "idle" && !(bot.online && Number(bot.activeRunCount || 0) === 0)) return false;
    if (statusFilter === "busy" && !(bot.online && Number(bot.activeRunCount || 0) > 0)) return false;
    if (statusFilter === "offline" && bot.online) return false;
    if (statusFilter === "non-full-auth" && isBotFullAutoAuth(bot)) return false;
    if (statusFilter === "no-direct-api" && bot.directApiConfigured) return false;
    if (query) {
      const hay = [
        bot.label,
        bot.name,
        bot.provider?.id,
        bot.provider?.name,
        bot.provider?.model,
        bot.workspace,
        bot.profile,
      ].join(" ").toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function summarizeLocalMcpServers(state, mcpHealth) {
  if (mcpHealth && Array.isArray(mcpHealth.servers)) {
    const active = mcpHealth.servers.filter((server) => server.active && !server.disabled);
    const healthy = active.filter((server) => server.status === "ok");
    const unhealthy = active.filter((server) => server.status === "warn" || server.status === "error");
    return {
      totalActive: active.length,
      healthyCount: healthy.length,
      unhealthyCount: unhealthy.length,
      probed: true,
      unhealthy,
      mineru: mcpHealth.documentToolchain?.mineru || null,
    };
  }
  const byName = new Map();
  for (const server of state?.capabilities?.mcpServers || []) {
    if (server.disabled === true) continue;
    byName.set(server.name, {
      name: server.name,
      disabled: false,
      healthy: server.commandAvailable !== false && server.entryAvailable !== false,
    });
  }
  for (const list of [state?.claudeCapabilities?.mcpServers || [], state?.antigravityCapabilities?.mcpServers || []]) {
    for (const server of list) {
      if (server.disabled === true) continue;
      const healthy = byName.get(server.name)?.healthy !== false && server.commandAvailable !== false;
      byName.set(server.name, { name: server.name, disabled: false, healthy });
    }
  }
  const entries = [...byName.values()];
  const unhealthy = entries.filter((item) => !item.healthy);
  return {
    totalActive: entries.length,
    healthyCount: entries.length - unhealthy.length,
    unhealthyCount: unhealthy.length,
    probed: false,
    unhealthy,
    mineru: null,
  };
}

export function computeOverviewMetrics(state = store.desktopState, mcpHealth = store.mcpHealth) {
  const bots = getManagedBots(state);
  const totalCount = bots.length;
  const onlineBots = bots.filter((bot) => bot.online);
  const onlineCount = onlineBots.length;
  const activeRunsTotal = bots.reduce((sum, bot) => sum + Number(bot.activeRunCount || 0), 0);
  const idleOnlineCount = onlineBots.filter((bot) => Number(bot.activeRunCount || 0) === 0).length;
  const nonFullAuthBots = bots.filter((bot) => !isBotFullAutoAuth(bot));
  const fullAuthCount = totalCount - nonFullAuthBots.length;

  const byEngine = {
    codex: bots.filter((bot) => normalizeEngine(bot.engine) === "codex"),
    claude: bots.filter((bot) => normalizeEngine(bot.engine) === "claude"),
    antigravity: bots.filter((bot) => normalizeEngine(bot.engine) === "antigravity"),
  };

  const mcpSummary = summarizeLocalMcpServers(state, mcpHealth);
  const alerts = [];

  // Inherited and interactive modes are both valid choices.

  if (state?.setup?.startupError || state?.app?.credentialStorageAvailable === false) {
    alerts.push({
      id: "startup-or-storage",
      severity: "danger",
      title: state?.setup?.startupError ? "客户端启动初始化存在异常" : "系统安全凭据存储不可用",
      detail: state?.setup?.startupError || state?.app?.credentialStorageError || "无法读写加密密钥存储。",
      actionLabel: "前往系统诊断",
      actionType: "goto-view",
      view: "system",
    });
  }

  if (mcpSummary.unhealthyCount > 0) {
    alerts.push({
      id: "mcp-unhealthy",
      severity: "danger",
      title: `${mcpSummary.unhealthyCount} 个活跃 MCP 存在异常或命令不可达`,
      detail: `受影响服务：${mcpSummary.unhealthy.map((item) => item.name).join("、")}。`,
      actionLabel: "前往工具与技能",
      actionType: "goto-view",
      view: "capabilities",
    });
  }

  const botsByName = new Map(bots.map((bot) => [bot.name, bot]));
  const pending = new Map();
  for (const queue of [state?.claudePendingConfiguration, state?.antigravityPendingConfiguration, state?.codexPendingConfiguration]) {
    for (const [name, entry] of Object.entries(queue?.bots || {})) {
      if (botsByName.has(name) && !pending.get(name)) pending.set(name, String(entry?.error || "").trim());
    }
  }
  const mismatches = onlineBots.filter(bot => bot.executionStatus?.mismatch && !pending.has(bot.name));
  if (mismatches.length) {
    alerts.push({
      id: "permission-mismatch", severity: "danger",
      title: `${mismatches.length} 个 Bot 最近的权限回报与保存设置不一致`,
      detail: mismatches.map(bot => `${bot.name}（${bot.executionStatus.text}）`).join("、"),
      actionLabel: "核对 Bot 配置", actionType: "goto-view", view: "bots",
    });
  }
  const failedEntries = [];
  const busyNames = [];
  const queuedOtherNames = [];
  for (const [name, error] of pending) {
    const bot = botsByName.get(name);
    if (error) failedEntries.push(`${name}：${error.slice(0, 100)}`);
    else if (bot.online && Number(bot.activeRunCount || 0) > 0) busyNames.push(name);
    else queuedOtherNames.push(name);
  }
  if (failedEntries.length) {
    alerts.push({
      id: "pending-reload-failed",
      severity: "warn",
      title: `${failedEntries.length} 个 Bot 配置重载失败，等待自动重试`,
      detail: failedEntries.join("；"),
      actionLabel: "查看 Bot 中心",
      actionType: "goto-view",
      view: "bots",
    });
  }
  if (busyNames.length) {
    alerts.push({
      id: "pending-reload",
      severity: "info",
      title: `${busyNames.length} 个忙碌 Bot 正在等待空闲重载新配置`,
      detail: `等待名单：${busyNames.join("、")}（当前任务结束后自动应用，不会中断在途任务）。`,
      actionLabel: "查看 Bot 中心",
      actionType: "goto-view",
      view: "bots",
    });
  }
  if (queuedOtherNames.length) {
    alerts.push({
      id: "pending-reload-queued",
      severity: "info",
      title: `${queuedOtherNames.length} 个 Bot 正在等待后台应用新配置`,
      detail: `等待名单：${queuedOtherNames.join("、")}（后台将自动完成重启生效，也可手动刷新查看状态）。`,
      actionLabel: "查看 Bot 中心",
      actionType: "goto-view",
      view: "bots",
    });
  }

  const updateRecovery = state?.setup?.updateRecovery;
  if (updateRecovery?.status === "unreadable") {
    alerts.push({
      id: "update-recovery", severity: "danger",
      title: "无法核对升级恢复名单",
      detail: "恢复记录不可读，已保留原文件。请先检查系统诊断和各 Bot 的在线状态。",
      actionLabel: "前往系统诊断", actionType: "goto-view", view: "system",
    });
  } else if (updateRecovery?.status === "pending" && updateRecovery.names?.length) {
    const pending = new Set(updateRecovery.names);
    const known = bots.filter(bot => pending.has(bot.name));
    const missing = pending.size - known.length;
    const offline = known.filter(bot => !bot.online);
    const details = [];
    if (offline.length) details.push("尚未上线的 Bot 有 " + offline.map(bot => bot.name).join("、"));
    if (missing > 0) details.push("未匹配到本机资料的实例有 " + missing + " 个");
    if (known.length > offline.length) details.push("已显示在线、仍在名单中的 Bot 有 " +
      known.filter(bot => bot.online).map(bot => bot.name).join("、"));
    alerts.push({
      id: "update-recovery", severity: missing || offline.length ? "danger" : "warn",
      title: "升级恢复仍有 " + pending.size + " 个 Bot 待核对",
      detail: details.join("。") + "。请核对运行状态和日志。打开列表不会重启 Bot。",
      actionLabel: "查看 Bot 中心", actionType: "goto-view", view: "bots",
    });
  }

  const recovery = state?.setup?.recovery || {};
  const failedRecoveryBots = bots.filter((bot) => !bot.online && bot.autoStart && recovery[bot.name]?.status === "failed");
  if (failedRecoveryBots.length > 0) {
    const first = failedRecoveryBots[0];
    const lastError = recovery[first.name]?.lastError || "启动失败";
    alerts.push({
      id: "recovery-failed",
      severity: "danger",
      title: `${failedRecoveryBots.length} 个开机自启 Bot 恢复失败`,
      detail: `${first.label || first.name}：${lastError}`,
      actionLabel: "打开抽屉查看日志",
      actionType: "open-bot-logs",
      botName: first.name,
    });
  }

  const factoryBots = state?.setup?.workspaceFactory?.bots || [];
  const remainingFactory = factoryBots.filter((bot) => bot.status === "pending" || bot.status === "failed");
  if (remainingFactory.length > 0) {
    const failedCount = remainingFactory.filter((bot) => bot.status === "failed").length;
    alerts.push({
      id: "factory-queue",
      severity: failedCount > 0 ? "warn" : "info",
      title: `批量空间工厂队列尚有 ${remainingFactory.length} 个待完成 Bot`,
      detail: failedCount > 0
        ? `其中 ${failedCount} 个注册失败，可一键重试或废弃队列。`
        : "可在批量队列中逐个扫码完成飞书应用注册。",
      actionLabel: "继续批量队列",
      actionType: "open-wizard-queue",
    });
  }

  return {
    totalCount,
    onlineCount,
    idleOnlineCount,
    activeRunsTotal,
    fullAuthCount,
    nonFullAuthBots,
    byEngine,
    mcpSummary,
    alerts,
  };
}
