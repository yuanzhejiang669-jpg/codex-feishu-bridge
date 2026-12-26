const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { readManagedBots } = require("./bot-setup.cjs");
const { inspectManagedBots, startManagedBot, stopManagedBot } = require("./supervisor.cjs");
const { isTrustedCodexHome, trustCodexHome } = require("./trusted-codex-homes.cjs");
const { accountState } = require("./openai-accounts.cjs");
const { TOML } = require("./diagnostics.cjs");
const { clientVersion, inspectProviderCapacity } = require("./provider-capacity.cjs");
const { reasoningRegistry } = require("./reasoning-effort.cjs");
const { desktopFetch } = require("./proxy-fetch.cjs");

const managers = new Map();

function sharedModule(options) {
  if (options?.sharedModule) return options.sharedModule;
  const modulePath = path.join(options.engineRoot, "src", "codex", "model-source.cjs");
  return require(modulePath);
}

function loginManager(options) {
  if (options?.sharedModule && typeof options.sharedModule.createLoginManager !== "function") {
    return { get: () => null, start: () => null };
  }
  const key = path.resolve(options.engineRoot).toLowerCase();
  if (!managers.has(key)) managers.set(key, sharedModule(options).createLoginManager());
  return managers.get(key);
}

function bindings(options) {
  return readManagedBots(options.dataRoot).filter((bot) => !['claude', 'antigravity'].includes(bot.engine)).map((bot) => ({
    codexHome: bot.codexHome || options.defaultCodexHome,
    source: "desktop",
    bot: { name: bot.name, label: bot.label || bot.name, owner: "desktop" },
  }));
}

function discoveredHomes(options) {
  if (typeof options?.discoveredHomes === "function") return options.discoveredHomes(options);
  return sharedModule(options).discoverCodexHomes({
    globalHome: options.defaultCodexHome,
    roots: options.codexHomeRoot ? [options.codexHomeRoot] : [],
    bindings: bindings(options),
  });
}

function requireHome(codexHome, options) {
  const shared = sharedModule(options);
  const requested = shared.canonicalPath(String(codexHome || "").trim()).toLowerCase();
  const home = discoveredHomes(options).find((item) => shared.canonicalPath(item.codexHome).toLowerCase() === requested);
  if (!home) throw new Error("Codex Home 不在当前客户端的已知范围内");
  return home;
}

function botStates(home, options, cachedBots = null) {
  const shared = sharedModule(options);
  const target = shared.canonicalPath(home.codexHome).toLowerCase();
  const allBots = Array.isArray(cachedBots)
    ? cachedBots
    : Array.isArray(options.managedBots)
      ? options.managedBots
      : (options.inspectBots || inspectManagedBots)(options.dataRoot, options.localAppData);
  return allBots
    .filter((bot) => !['claude', 'antigravity'].includes(bot.engine) && shared.canonicalPath(bot.codexHome || options.defaultCodexHome).toLowerCase() === target)
    .map((bot) => ({
      name: bot.name,
      label: bot.label || bot.name,
      online: bot.online,
      processId: bot.processId,
      activeRunCount: bot.activeRunCount,
      sessionsPath: path.join(bot.runtimeRoot, "state", "sessions.json"),
      provider: bot.provider || {},
      configPath: bot.configPath,
    }));
}

function homeEnvValue(bots, options) {
  return (name) => {
    const inherited = options.envValue?.(name);
    if (inherited) return inherited;
    if (bots.length && bots.every((bot) => (
      bot.provider?.mode === "custom"
      && bot.provider?.envKey === name
      && fs.existsSync(path.join(path.dirname(bot.configPath), "provider-secret.bin"))
    ))) return "client-encrypted";
    return "";
  };
}

async function listDesktopModelSources(options) {
  const shared = sharedModule(options);
  const discovered = discoveredHomes(options);
  const allBots = Array.isArray(options.managedBots)
    ? options.managedBots
    : (options.inspectBots || inspectManagedBots)(options.dataRoot, options.localAppData);
  const logins = await Promise.all(discovered.map((home) => shared.inspectLogin(options.codexPath, home.codexHome)));
  const homes = discovered.map((home, idx) => {
    const bots = botStates(home, options, allBots);
    const trusted = isTrustedCodexHome(home.codexHome, options.dataRoot);
    const source = shared.inspectCodexHome(home.codexHome, { envValue: homeEnvValue(bots, options) });
    let capacity = { status: "unchecked" };
    try {
      const config = TOML.parse(fs.readFileSync(source.configPath, "utf8").replace(/^\uFEFF/, ""));
      capacity = inspectProviderCapacity(home.codexHome, source.currentProvider, config);
      if (source.currentProvider === "openai" && !["manual", "local"].includes(capacity.status)) capacity = { status: "official" };
    } catch { /* A missing Home remains visible and manageable through the existing flow. */ }
    return {
      ...source,
      capacity,
      label: path.resolve(home.codexHome).toLowerCase() === path.resolve(options.defaultCodexHome).toLowerCase()
        ? "全局配置"
        : path.basename(home.codexHome),
      sources: home.sources,
      bots,
      trusted,
      manageable: trusted || bots.length > 0,
      login: logins[idx],
      loginJob: loginManager(options).get(home.codexHome),
      sessionOverrideCount: shared.inspectSessionOverrides(bots.map((item) => item.sessionsPath)).overrideCount,
    };
  });
  const accountDetails = await accountState(options, homes);
  const accounts = require(path.join(options.engineRoot, "src", "codex", "openai-accounts.cjs"));
  for (const home of homes) {
    try { home.login.email = accounts.authIdentity(JSON.parse(fs.readFileSync(path.join(home.codexHome, "auth.json"), "utf8").replace(/^\uFEFF/, ""))).email; } catch {}
  }
  return { codexPath: options.codexPath, homes, ...accountDetails };
}

function startDesktopOpenAiLogin(codexHome, options) {
  const home = requireHome(codexHome, options);
  if (!botStates(home, options).length && !isTrustedCodexHome(home.codexHome, options.dataRoot)) {
    throw new Error("该 Codex Home 尚未纳入客户端管理，在本客户端中只读");
  }
  return loginManager(options).start(options.codexPath, home.codexHome);
}

function trustDesktopCodexHome(codexHome, options) {
  const home = requireHome(codexHome, options);
  return trustCodexHome(home.codexHome, { dataRoot: options.dataRoot, discoveredHomes: discoveredHomes(options) });
}

async function previewDesktopModelSourceSwitch(raw, options) {
  const shared = sharedModule(options);
  const home = requireHome(raw.codexHome, options);
  const bots = botStates(home, options);
  const trusted = isTrustedCodexHome(home.codexHome, options.dataRoot);
  const preview = shared.previewModelSourceSwitch(home.codexHome, raw.targetProvider, { envValue: homeEnvValue(bots, options) });
  const login = await shared.inspectLogin(options.codexPath, home.codexHome);
  return {
    ...preview,
    login,
    bots,
    sessionOverrideCount: shared.inspectSessionOverrides(bots.map((item) => item.sessionsPath)).overrideCount,
    blockers: [
      ...(!bots.length && !trusted ? ["该 Codex Home 尚未纳入客户端管理，在本客户端中只读"] : []),
      ...(preview.targetProvider === "openai" && login.state !== "signed-in" ? ["该 Codex Home 尚未完成 OpenAI 官方登录"] : []),
      ...bots.filter((item) => item.activeRunCount > 0).map((item) => `${item.label} 有 ${item.activeRunCount} 个活动任务`),
    ],
  };
}

async function applyDesktopModelSourceSwitch(raw, options) {
  const shared = sharedModule(options);
  const preview = await previewDesktopModelSourceSwitch(raw, options);
  if (raw.confirm !== `切换到 ${preview.targetProvider}`) throw new Error(`确认文本不匹配，请输入：切换到 ${preview.targetProvider}`);
  if (preview.blockers.length) throw new Error(preview.blockers.join("；"));
  if (!preview.changed && preview.sessionOverrideCount === 0) return { ...preview, applied: false, restarted: [] };
  const stopped = [];
  let sourceWrite = null;
  let sessionWrite = null;
  try {
    for (const bot of preview.bots.filter((item) => item.online)) {
      await (options.stopBot || stopManagedBot)(bot.name, options.supervisorOptions);
      stopped.push(bot);
    }
    sourceWrite = shared.applyModelSourceSwitch(preview.codexHome, preview.targetProvider, {
      envValue: homeEnvValue(preview.bots, options),
    });
    sessionWrite = shared.clearSessionOverrides(preview.bots.map((item) => item.sessionsPath));
    const restarted = [];
    for (const bot of stopped) restarted.push(await (options.startBot || startManagedBot)(bot.name, options.supervisorOptions));
    return { ...preview, applied: sourceWrite.applied || sessionWrite.changed > 0, clearedSessionOverrides: sessionWrite.changed, restarted };
  } catch (error) {
    try { shared.restoreSessionOverrides(sessionWrite); } catch {}
    try { shared.restoreModelSourceSwitch(sourceWrite); } catch {}
    for (const bot of stopped) {
      try { await (options.startBot || startManagedBot)(bot.name, options.supervisorOptions); } catch {}
    }
    throw new Error(`模型来源切换失败：${error.message}；配置与会话覆盖已尝试回滚`);
  }
}

async function probeCodexLiveCapabilities(raw = {}, options = {}) {
  const engineRoot = options.engineRoot || path.resolve(__dirname, "../../../../..");
  const reasoningMod = require(path.join(engineRoot, "src", "config", "model-reasoning.cjs"));
  const accountsMod = require(path.join(engineRoot, "src", "codex", "openai-accounts.cjs"));
  const catalogMod = await import(pathToFileURL(path.join(engineRoot, "src", "providers", "openai-model-catalog.mjs")).href);
  const { effortToken } = require(path.join(engineRoot, "src", "config", "native-options.cjs"));

  const enrichModels = (models = [], providerId = "openai") => models.map((item) => {
    const id = String(item?.id || item?.model || "").trim();
    const rawEfforts = Array.isArray(item?.supportedReasoningEfforts)
      ? [...new Set(item.supportedReasoningEfforts
        .map((entry) => String(typeof entry === "string" ? entry : entry?.reasoningEffort || "").trim().toLowerCase())
        .filter(effortToken))]
      : [];
    const fallbackCap = reasoningMod.resolveCapability({ provider: providerId, model: id });
    const fallbackEfforts = reasoningMod.acceptedEfforts(fallbackCap);
    return {
      id,
      displayName: String(item?.displayName || id),
      supportedReasoningEfforts: rawEfforts.length ? rawEfforts : fallbackEfforts,
      liveEfforts: rawEfforts.length > 0,
      defaultReasoningEffort: String(item?.defaultReasoningEffort || "").trim(),
    };
  }).filter((m) => m.id);

  const accountAlias = String(raw.accountAlias || "").trim();
  if (accountAlias) {
    const root = accountsMod.accountsRoot(options.defaultCodexHome);
    const tokens = typeof options.accountTokens === "function"
      ? await options.accountTokens(root, accountAlias)
      : await accountsMod.accountTokens(root, accountAlias, { codexPath: options.codexPath });
    const catalog = await catalogMod.fetchOpenaiModelCatalog({
      tokens,
      clientVersion: await clientVersion(options),
      timeoutMs: Number(options.timeoutMs || 20_000),
      fetchImpl: options.fetchImpl || desktopFetch,
    });
    return {
      source: "openai-account",
      providerId: "openai",
      accountAlias,
      models: enrichModels(catalog.models, "openai"),
      observedAt: catalog.checkedAt || new Date().toISOString(),
    };
  }

  const targetHome = String(raw.codexHome || options.defaultCodexHome || "").trim();
  const configFile = targetHome ? path.join(targetHome, "config.toml") : "";
  let parsedConfig = {};
  try {
    if (configFile && fs.existsSync(configFile)) {
      parsedConfig = TOML.parse(fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, ""));
    }
  } catch {
    throw new Error("无法解析所选 Codex Home 的配置，未查询其他账号");
  }
  const providerId = String(raw.providerId || parsedConfig.model_provider || "openai").trim() || "openai";
  const providerDef = parsedConfig.model_providers?.[providerId] || null;

  if (providerId === "openai") {
    const authFile = targetHome ? path.join(targetHome, "auth.json") : "";
    if (authFile && fs.existsSync(authFile)) {
      let auth;
      try { auth = JSON.parse(fs.readFileSync(authFile, "utf8").replace(/^\uFEFF/, "")); }
      catch { throw new Error("所选 Codex Home 的登录信息不可读，请检查原账号"); }
      const identity = accountsMod.authIdentity(auth);
      const catalog = await catalogMod.fetchOpenaiModelCatalog({
        tokens: { accessToken: auth.tokens.access_token, chatgptAccountId: identity.accountId },
        clientVersion: await clientVersion(options),
        timeoutMs: Number(options.timeoutMs || 20_000),
        fetchImpl: options.fetchImpl || desktopFetch,
      });
      return {
        source: "openai-home",
        providerId: "openai",
        accountAlias: "",
        models: enrichModels(catalog.models, "openai"),
        observedAt: catalog.checkedAt || new Date().toISOString(),
      };
    }
    throw new Error("未检测到 OpenAI 官方登录凭据，请先绑定官方账号或配置第三方 Provider");
  }

  const baseUrl = String(raw.baseUrl || providerDef?.base_url || "").trim().replace(/\/+$/, "");
  const envKey = String(providerDef?.env_key || "").trim();
  if (!baseUrl) throw new Error(`渠道 ${providerId} 缺少 Base URL，未查询其他账号`);
  // A transient URL can use an explicitly supplied test credential only.
  const savedUrl = String(providerDef?.base_url || "").trim().replace(/\/+$/, "");
  const useSaved = baseUrl === savedUrl && envKey && (!raw.envKey || raw.envKey === envKey);
  const apiKey = String(raw.apiKey || (useSaved ? (options.envValue?.(envKey) || process.env[envKey] || "") : "")).trim();
  if (!apiKey) throw new Error(`无法查询 ${providerId} 实时模型，请核对该渠道的地址和密钥`);
  const resp = await (options.fetchImpl || desktopFetch)(`${baseUrl}/models`, {
    method: "GET", redirect: "error",
    headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    signal: AbortSignal.timeout(Number(options.timeoutMs || 20_000)),
  });
  if (!resp.ok) throw new Error(`渠道 ${providerId} 查询模型失败（HTTP ${resp.status}）`);
  let body;
  try { body = JSON.parse(await resp.text()); }
  catch { throw new Error("渠道的模型目录格式无效"); }
  const items = Array.isArray(body?.data) ? body.data : body?.models;
  if (!Array.isArray(items)) throw new Error("渠道的模型目录格式无效，缺少 data 或 models 数组");
  const rawModels = items.map((item) => ({
    id: String(typeof item === "string" ? item : item?.id || item?.slug || "").trim(),
    displayName: String(item?.display_name || item?.name || item?.id || "").trim(),
    supportedReasoningEfforts: Array.isArray(item?.supported_reasoning_levels)
      ? item.supported_reasoning_levels.map((l) => (typeof l === "string" ? l : l?.effort)).filter(Boolean)
      : (Array.isArray(item?.supportedReasoningEfforts)
        ? item.supportedReasoningEfforts
        : (Array.isArray(item?.reasoning_efforts) ? item.reasoning_efforts : [])),
    defaultReasoningEffort: String(item?.default_reasoning_level || item?.defaultReasoningEffort || "").trim(),
  }));
  if (items.length && !rawModels.some(item => item.id)) throw new Error("渠道的模型目录缺少有效模型 ID");
  return {
    source: "provider-api",
    providerId,
    accountAlias: "",
    models: enrichModels(rawModels, providerId),
    observedAt: new Date().toISOString(),
  };
}

module.exports = {
  applyDesktopModelSourceSwitch,
  listDesktopModelSources,
  previewDesktopModelSourceSwitch,
  probeCodexLiveCapabilities,
  startDesktopOpenAiLogin,
  trustDesktopCodexHome,
};
