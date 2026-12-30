const { executionStatus } = require("./execution-status.cjs");
const { codexPermissionEnv } = require("./codex-permissions.cjs");
const fs = require("node:fs");
const { inspectClaudeRuntime, normalizeEngine } = require('./agent-engines.cjs');
const { inspectAntigravityRuntime } = require('./antigravity.cjs');
const crypto = require("node:crypto");
const { writeAtomicFile } = require("./atomic-file.cjs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { activeRunCount, isProcessAlive, readJson } = require("./bridge-discovery.cjs");
const { readManagedBots } = require("./bot-setup.cjs");
const { resolveBotFeatures } = require("./bot-features.cjs");
const { inspectProviderCatalog } = require("./provider-manager.cjs");
const { readDesktopSettings, settingsPath } = require("./desktop-settings.cjs");
const { withNodeEnvProxy } = require("./proxy-fetch.cjs");
const { hasLarkSecret, readLarkSecret } = require("./lark-secret-store.cjs");

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;

function managedRuntimeRoot(localAppData, name) {
  return path.join(localAppData, "CodexFeishuBridge", "instances", name);
}

const verifiedBridgeOwners = new Map();

function bridgeOwnerCacheKey(owner) {
  return JSON.stringify([Number(owner?.pid || 0), Number(owner?.processStartTime || 0), String(owner?.entryPath || ""), Number(owner?.startedAt || 0)]);
}

function resolveBridgeIdentityModule() {
  const engineRoot = process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, "engine", "src", "runtime", "bridge-process-identity.cjs"))
    ? path.join(process.resourcesPath, "engine")
    : path.resolve(__dirname, "..", "..", "..", "..", "..");
  return require(path.join(engineRoot, "src", "runtime", "bridge-process-identity.cjs"));
}

const seenEventsSnapshotCache = new Map();
function readSeenEventsSummary(seenEventsPath) {
  let stat;
  try {
    stat = fs.statSync(seenEventsPath);
  } catch {
    seenEventsSnapshotCache.delete(seenEventsPath);
    return { verified: false, verifiedAt: "", count: 0 };
  }
  const cached = seenEventsSnapshotCache.get(seenEventsPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.summary;
  }
  const seenEvents = readJson(seenEventsPath);
  const count = Array.isArray(seenEvents) ? seenEvents.length : 0;
  const summary = {
    verified: count > 0,
    verifiedAt: count > 0 ? stat.mtime.toISOString() : "",
    count,
  };
  if (seenEventsSnapshotCache.size >= 128) {
    const oldestKey = seenEventsSnapshotCache.keys().next().value;
    if (oldestKey) seenEventsSnapshotCache.delete(oldestKey);
  }
  seenEventsSnapshotCache.set(seenEventsPath, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
  return summary;
}

function buildManagedBotSnapshots(bots, dataRoot, localAppData, owners, identities) {
  return bots.map((bot) => {
    const runtimeRoot = managedRuntimeRoot(localAppData, bot.name);
    const stateDir = path.join(runtimeRoot, "state");
    const processIdText = (() => {
      try { return fs.readFileSync(path.join(stateDir, "bridge.pid"), "utf8").trim(); } catch { return ""; }
    })();
    const processId = /^\d+$/.test(processIdText) ? Number(processIdText) : null;
    const owner = owners.get(bot.name);
    const identity = identities.get(bot.name);
    const online = identity ? identity.status === "alive" && processId === Number(owner.pid) : isProcessAlive(processId);
    const runtimeState = readJson(path.join(stateDir, 'runtime-backends.json'));
    const backends = runtimeState?.bridgePid === processId && online
      ? (Array.isArray(runtimeState.backends) ? runtimeState.backends : []).filter((item) => item && isProcessAlive(item.pid)) : [];
    const active = readJson(path.join(stateDir, "active-runs.json"));
    const seenSummary = readSeenEventsSummary(path.join(stateDir, "seen-events.json"));
    const messageEventVerified = seenSummary.verified;
    const messageEventVerifiedAt = seenSummary.verifiedAt;
    const featureState = resolveBotFeatures(localAppData, bot.name);
    const runtimeFile = bot.engine === "claude" ? "claude-runtime.json"
      : bot.engine === "antigravity" ? "antigravity-runtime.json" : "codex-runtime.json";
    const receipt = readJson(path.join(stateDir, runtimeFile));
    const runtimeOwner = owner || (online && readJson(path.join(stateDir, "bridge.lock.json")));
    return {
      ...bot,
      directApiConfigured: hasLarkSecret(bot.configPath),
      runtimeRoot,
      processId,
      backends,
      executionStatus: executionStatus(bot, receipt, runtimeOwner, processId, online),
      ...(bot.engine === 'claude' ? { claudeRuntime: receipt || null } : {}),
      ...(bot.engine === 'antigravity' ? { antigravityRuntime: receipt || null } : {}),
      online,
      activeRunCount: activeRunCount(active),
      messageEventVerified,
      messageEventVerifiedAt,
      messageEventCount: seenSummary.count,
      features: featureState.features,
      featureEnvOverrides: featureState.envOverrides,
      featureFilePath: featureState.instanceFile,
      featureFileExists: Boolean(featureState.instanceFile && fs.existsSync(featureState.instanceFile)),
      logDir: path.join(runtimeRoot, "logs"),
    };
  });
}

function collectBridgeOwners(bots, localAppData) {
  const owners = new Map();
  if (process.platform === "win32") {
    for (const bot of bots) {
      const owner = readJson(path.join(managedRuntimeRoot(localAppData, bot.name), "state", "bridge.lock.json"));
      if (owner?.pid) owners.set(bot.name, owner);
    }
  }
  return owners;
}

function inspectManagedBots(dataRoot, localAppData) {
  const bots = readManagedBots(dataRoot);
  const owners = collectBridgeOwners(bots, localAppData);
  const identities = new Map();
  const uncachedNames = [];
  const uncachedOwners = [];
  for (const [name, owner] of owners.entries()) {
    const pid = Number(owner.pid);
    if (!isProcessAlive(pid)) {
      identities.set(name, { pid, status: "stale", createdAt: 0 });
      continue;
    }
    const key = bridgeOwnerCacheKey(owner);
    const cached = verifiedBridgeOwners.get(key);
    if (cached && cached.status === "alive") {
      identities.set(name, cached);
      continue;
    }
    uncachedNames.push(name);
    uncachedOwners.push(owner);
  }
  if (uncachedOwners.length) {
    const results = resolveBridgeIdentityModule().inspectBridgeOwners(uncachedOwners);
    uncachedNames.forEach((name, idx) => {
      const res = results[idx];
      identities.set(name, res);
      if (res?.status === "alive") verifiedBridgeOwners.set(bridgeOwnerCacheKey(uncachedOwners[idx]), res);
    });
  }
  return buildManagedBotSnapshots(bots, dataRoot, localAppData, owners, identities);
}

let pendingOwnerBatch = null;
function inspectBridgeOwnersCoalescedAsync(owners) {
  if (!owners.length) return Promise.resolve([]);
  const idMod = resolveBridgeIdentityModule();
  if (typeof idMod.inspectBridgeOwnersAsync !== "function") {
    return Promise.resolve(idMod.inspectBridgeOwners(owners));
  }
  return new Promise((resolve, reject) => {
    if (!pendingOwnerBatch) {
      const batch = { items: [], timer: null };
      pendingOwnerBatch = batch;
      batch.timer = setTimeout(async () => {
        if (pendingOwnerBatch === batch) pendingOwnerBatch = null;
        const allOwners = [];
        const slices = [];
        for (const req of batch.items) {
          const start = allOwners.length;
          allOwners.push(...req.owners);
          slices.push({ req, start, len: req.owners.length });
        }
        try {
          const results = await idMod.inspectBridgeOwnersAsync(allOwners);
          for (const { req, start, len } of slices) {
            req.resolve(results.slice(start, start + len));
          }
        } catch (error) {
          for (const { req } of slices) req.reject(error);
        }
      }, 40);
      batch.timer.unref?.();
    }
    pendingOwnerBatch.items.push({ owners, resolve, reject });
  });
}

async function inspectManagedBotsAsync(dataRoot, localAppData, name) {
  const bots = readManagedBots(dataRoot).filter((bot) => !name || bot.name === name);
  const owners = collectBridgeOwners(bots, localAppData);
  const identities = new Map();
  const uncachedNames = [];
  const uncachedOwners = [];
  for (const [botName, owner] of owners.entries()) {
    const pid = Number(owner.pid);
    if (!isProcessAlive(pid)) {
      identities.set(botName, { pid, status: "stale", createdAt: 0 });
      continue;
    }
    const key = bridgeOwnerCacheKey(owner);
    const cached = verifiedBridgeOwners.get(key);
    if (cached && cached.status === "alive") {
      identities.set(botName, cached);
      continue;
    }
    uncachedNames.push(botName);
    uncachedOwners.push(owner);
  }
  if (uncachedOwners.length) {
    const results = await inspectBridgeOwnersCoalescedAsync(uncachedOwners);
    uncachedNames.forEach((botName, idx) => {
      const res = results[idx];
      identities.set(botName, res);
      if (res?.status === "alive") verifiedBridgeOwners.set(bridgeOwnerCacheKey(uncachedOwners[idx]), res);
    });
  }
  return buildManagedBotSnapshots(bots, dataRoot, localAppData, owners, identities);
}

function runPowerShell(scriptPath, args, options) {
  return new Promise((resolve, reject) => {
    const maxBuffer = 2 * 1024 * 1024;
    const spawnProcess = options.spawnProcess || spawn;
    const child = spawnProcess("powershell.exe", ["-NoProfile", "-File", scriptPath, ...args], {
      windowsHide: true,
      env: options.env,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next, "utf8") > maxBuffer) {
        child.kill();
        finish(new Error("PowerShell output exceeded 2 MiB"));
        return current;
      }
      return next;
    };

    child.stdout?.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.once("error", (error) => finish(error));
    child.once("exit", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const detail = String(stderr || stdout || `PowerShell exited with ${signal || `code ${code}`}`).trim();
      finish(new Error(detail));
    });

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`PowerShell timed out after ${options.timeoutMs || 60_000}ms`));
    }, options.timeoutMs || 60_000);
  });
}

function resolveLarkProfileHome(options) {
  const profileHome = path.join(options.dataRoot, "profile-home");
  if ((options.platform || process.platform) !== "darwin") return profileHome;
  const alias = path.resolve(options.larkProfileHome || path.join(os.homedir(), ".cfb-lark-profile"));
  fs.mkdirSync(profileHome, { recursive: true, mode: 0o700 });
  try {
    const stat = fs.lstatSync(alias);
    if (!stat.isSymbolicLink() || fs.realpathSync(alias) !== fs.realpathSync(profileHome)) {
      throw new Error(`macOS Lark Profile 短路径已被其他文件占用：${alias}`);
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    fs.symlinkSync(profileHome, alias, "dir");
  }
  return alias;
}

function processEnvironment(options, bot = null) {
  const profileHome = resolveLarkProfileHome(options);
  const platform = options.platform || process.platform;
  const macosToolDirs = platform === "darwin"
    ? (options.macosToolDirs || ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin"])
      .filter((directory) => fs.existsSync(directory))
    : [];
  const toolDirs = [...new Set([
    path.dirname(options.nodePath),
    path.dirname(options.larkCliPath),
    ...macosToolDirs,
  ])];
  const desktopSettings = options.dataRoot ? readDesktopSettings(options.dataRoot) : null;
  const configuredOwnerId = String(options.ownerOpenId || desktopSettings?.ownerOpenId || "").trim();
  const configuredIdleTimeoutMs = desktopSettings && fs.existsSync(settingsPath(options.dataRoot))
    ? (desktopSettings.idleTimeoutMinutes > 0 ? String(desktopSettings.idleTimeoutMinutes * 60_000) : "0")
    : "";
  // A desktop opened from a CLI tool inherits the *calling Bot's* runtime
  // context. A genuinely standalone launch can still use operator env.
  const inherited = { ...process.env };
  if (inherited.CODEX_FEISHU_BRIDGE === "1" || inherited.CODEX_FEISHU_INSTANCE_NAME) {
    for (const key of Object.keys(inherited)) {
      if (/^(?:CODEX_FEISHU_(?!PROXY$)|CLAUDE_FEISHU_|ANTIGRAVITY_(?:BOT_CONFIG|TOOLS_ROOT|SHARED_SESSIONS_ROOT|CONFIG_DIR|MCP_CONFIG|BRIDGE_DATA_ROOT)$|CFB_CLAUDE_BOT_HOME$)/i.test(key)) delete inherited[key];
    }
  }
  const environment = {
    ...inherited,
    LOCALAPPDATA: options.localAppData,
    CODEX_FEISHU_LARK_PROFILE_HOME: profileHome,
    CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT: path.join(options.defaultCodexHome || path.join(os.homedir(), ".codex"), "bridge-openai-accounts"),
    CODEX_FEISHU_OPENAI_DEFAULT_ACCOUNT: bot?.openaiAccount || "",
    LARK_CLI_BIN: options.larkCliPath,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: process.env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER ?? "1",
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: process.env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER ?? "1",
    ...(configuredOwnerId ? { CODEX_FEISHU_OWNER_OPEN_ID: configuredOwnerId } : {}),
    ...(/^on_[A-Za-z0-9]+$/.test(configuredOwnerId) ? { CODEX_FEISHU_OWNER_UNION_ID: configuredOwnerId } : {}),
    ...(configuredIdleTimeoutMs !== "" ? { CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS: configuredIdleTimeoutMs } : {}),
    PATH: [...toolDirs, process.env.PATH || ""].join(path.delimiter),
  };
  // A desktop restarted from a Bridge process can inherit the caller's
  // generated paths. Only explicit, non-managed overrides are portable.
  for (const key of ['PLAYWRIGHT_MCP_USER_DATA_DIR', 'PLAYWRIGHT_MCP_OUTPUT_DIR']) {
    const dir = String(environment[key] || '').trim().replace(/\\/g, '/');
    if (/\/CodexFeishuBridge\/instances\/[^/]+\/state\/browser-(profiles|output)\/cloakbrowser\/?$/i.test(dir)) delete environment[key];
  }
  if (bot?.name) {
    const instanceStateDir = path.join(managedRuntimeRoot(options.localAppData, bot.name), "state");
    if (!String(environment.PLAYWRIGHT_MCP_USER_DATA_DIR || "").trim()) {
      environment.PLAYWRIGHT_MCP_USER_DATA_DIR = path.join(instanceStateDir, "browser-profiles", "cloakbrowser");
    }
    if (!String(environment.PLAYWRIGHT_MCP_OUTPUT_DIR || "").trim()) {
      environment.PLAYWRIGHT_MCP_OUTPUT_DIR = path.join(instanceStateDir, "browser-output", "cloakbrowser");
    }
  }
  if (bot?.provider?.mode === "custom") {
    if (typeof options.decryptSecret !== "function") throw new Error("系统安全存储不可用，无法读取 Provider API Key");
    const secretPath = path.join(path.dirname(bot.configPath), "provider-secret.bin");
    let encrypted;
    try { encrypted = fs.readFileSync(secretPath); } catch { throw new Error("Provider API Key 文件缺失，请重新配置 Provider"); }
    const apiKey = options.decryptSecret(encrypted);
    if (!apiKey) throw new Error("Provider API Key 解密结果为空");
    environment[bot.provider.envKey] = apiKey;
  }
  if (options.codexPath) environment.CODEX_CLI_BIN = options.codexPath;
  if (options.codexSource) environment.CODEX_BRIDGE_RUNTIME_SOURCE = options.codexSource;
  environment.CODEX_FEISHU_ENGINE = normalizeEngine(bot?.engine);
  if (environment.CODEX_FEISHU_ENGINE === 'codex' && options.dataRoot) {
    environment.CODEX_FEISHU_OWNER_FILE = path.join(options.dataRoot, 'codex-shared-sessions', 'owner.json');
  }
  if (normalizeEngine(bot?.engine) === 'antigravity') {
    environment.ANTIGRAVITY_CLI_BIN = options.antigravityPath || '';
    environment.ANTIGRAVITY_CONFIG_DIR = bot.antigravityHome;
    environment.ANTIGRAVITY_BRIDGE_DATA_ROOT = options.dataRoot;
    environment.ANTIGRAVITY_BOT_CONFIG = bot.configPath;
    environment.ANTIGRAVITY_TOOLS_ROOT = path.join(options.dataRoot, 'antigravity-tools');
    environment.ANTIGRAVITY_SHARED_SESSIONS_ROOT = path.join(options.dataRoot, 'antigravity-shared-sessions');
    environment.ANTIGRAVITY_MCP_CONFIG = path.join(options.dataRoot, 'antigravity-tools', '.mcp.json');
    if (options.userHome) {
      const desktopGemini = path.join(options.userHome, '.gemini');
      if (fs.existsSync(path.join(desktopGemini, 'antigravity', 'conversation_summaries.db'))) {
        environment.ANTIGRAVITY_DESKTOP_GEMINI_DIR = desktopGemini;
      }
    }
  }
  if (normalizeEngine(bot?.engine) === 'claude') {
    environment.CLAUDE_CLI_BIN = options.claudePath || '';
    environment.CLAUDE_CONFIG_DIR = bot.claudeHome;
    environment.CLAUDE_FEISHU_PROVIDER_CATALOG = path.join(options.dataRoot, 'claude-providers.json');
    environment.CLAUDE_FEISHU_ACCOUNTS_ROOT = path.join(options.dataRoot, 'claude-accounts');
    environment.CLAUDE_FEISHU_PROVIDER_ID = bot.provider?.id || '';
    environment.CLAUDE_FEISHU_BOT_CONFIG = bot.configPath;
    environment.CLAUDE_FEISHU_TOOLS_ROOT = path.join(options.dataRoot, 'claude-tools');
    if (bot.claude?.permissionMode) environment.CLAUDE_FEISHU_PERMISSION_MODE = bot.claude.permissionMode;
    if (options.userHome) {
      const desktopClaude = path.join(options.userHome, '.claude');
      if (fs.existsSync(desktopClaude)) environment.CLAUDE_DESKTOP_HOME = desktopClaude;
    }
  }
  for (const key of Object.keys(environment)) {
    if (/^FEISHU_(APP_ID|APP_SECRET|BRAND)$/i.test(key)) delete environment[key];
  }
  if (bot?.appId?.trim() && options.decryptSecret) {
    try {
      const dir = bot.configPath || path.join(options.dataRoot, "managed-bots", bot.name);
      const secret = readLarkSecret(dir, options.decryptSecret);
      if (secret) {
        environment.FEISHU_APP_ID = bot.appId.trim();
        environment.FEISHU_APP_SECRET = secret;
        environment.FEISHU_BRAND = bot.brand || "feishu";
      }
    } catch { console.warn("WARN 飞书直连解密失败，已回退到 lark-cli"); }
  }
  return withNodeEnvProxy(environment);
}

function macosProviderEnvironment(codexHome, bot, options = {}) {
  if ((options.platform || process.platform) !== "darwin" || bot?.provider?.mode === "custom" || ['claude', 'antigravity'].includes(bot?.engine)) return {};
  const inspect = options.inspectProviderCatalog || inspectProviderCatalog;
  const catalog = inspect(codexHome, {});
  if (catalog.error) throw new Error(catalog.error);
  const readLaunchctl = options.readLaunchctlEnvironmentVariable || ((name) => execFileSync(
    "/bin/launchctl",
    ["getenv", name],
    { encoding: "utf8", timeout: 5_000, maxBuffer: 64 * 1024 },
  ));
  const inheritedEnvironment = options.environment || process.env;
  const environment = {};
  for (const provider of catalog.providers || []) {
    const envKey = String(provider.envKey || "").trim();
    if (!ENV_NAME.test(envKey) || environment[envKey]) continue;
    const inherited = String(inheritedEnvironment[envKey] || "");
    let value = inherited;
    if (!value) {
      try { value = String(readLaunchctl(envKey) || "").trim(); } catch { value = ""; }
    }
    if (value) environment[envKey] = value;
  }
  return environment;
}

async function waitForMacosProviderEnvironment(codexHome, options = {}) {
  if ((options.platform || process.platform) !== "darwin") {
    return { attempt: 0, expectedNames: [], loadedNames: [], missingNames: [], ready: true };
  }
  const inspect = options.inspectProviderCatalog || inspectProviderCatalog;
  const catalog = inspect(codexHome, {});
  if (catalog.error) throw new Error(catalog.error);
  const expectedNames = [...new Set((catalog.providers || [])
    .map((provider) => String(provider.envKey || "").trim())
    .filter((name) => ENV_NAME.test(name)))];
  if (!expectedNames.length) {
    return { attempt: 0, expectedNames, loadedNames: [], missingNames: [], ready: true };
  }

  const prepare = options.prepareProviderEnvironment || (() => {
    const scriptPath = path.join(os.homedir(), ".config", "codex-feishu-bridge", "load-provider-env.sh");
    if (fs.existsSync(scriptPath)) {
      return execFileSync(scriptPath, [], { encoding: "utf8", timeout: 5_000, maxBuffer: 64 * 1024 });
    }
    return execFileSync(
      "/bin/launchctl",
      ["kickstart", `gui/${process.getuid()}/com.codex-feishu-bridge.provider-env`],
      { encoding: "utf8", timeout: 5_000, maxBuffer: 64 * 1024 },
    );
  });
  try { await Promise.resolve(prepare()); } catch {}

  const attempts = Math.max(1, Number(options.attempts || 1));
  const delayMs = Math.max(0, Number(options.delayMs || 0));
  const wait = options.wait || ((duration) => new Promise((resolve) => setTimeout(resolve, duration)));
  const environment = options.environment || process.env;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    Object.assign(environment, macosProviderEnvironment(codexHome, null, {
      ...options,
      environment,
      inspectProviderCatalog: () => catalog,
    }));
    const missingNames = expectedNames.filter((name) => !environment[name]);
    if (!missingNames.length) {
      return { attempt, expectedNames, loadedNames: [...expectedNames], missingNames, ready: true };
    }
    if (attempt < attempts) await wait(delayMs);
  }

  const loadedNames = expectedNames.filter((name) => Boolean(environment[name]));
  const missingNames = expectedNames.filter((name) => !environment[name]);
  return { attempt: attempts, expectedNames, loadedNames, missingNames, ready: false };
}

function writeJsonAtomic(destination, value) {
  writeAtomicFile(destination, JSON.stringify(value, null, 2) + "\n");
}

function posixRuntimePaths(options, name) {
  const runtimeRoot = managedRuntimeRoot(options.localAppData, name);
  return {
    runtimeRoot,
    stateDir: path.join(runtimeRoot, "state"),
    logDir: path.join(runtimeRoot, "logs"),
  };
}

const WINDOWS_KNOWN_USER_ENV_KEYS = Object.freeze([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "SUB2API_API_KEY",
  "MIMO2CODEX_KEY",
  "CODEX_FEISHU_PROXY",
  "NODE_EXTRA_CA_CERTS",
]);

function parseWindowsRegQueryOutput(output, environment = process.env) {
  const result = {};
  const lookup = new Map(Object.entries(environment).map(([key, value]) => [key.toLowerCase(), value]));
  for (const line of String(output || "").split(/\r?\n/)) {
    const match = /^\s+([A-Za-z_][A-Za-z0-9_]*)\s+REG_(EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, key, expand, raw] = match;
    const value = expand ? raw.replace(/%([^%]+)%/g, (token, name) => lookup.get(name.toLowerCase()) ?? token) : raw;
    if (value.trim()) Object.defineProperty(result, key, { value: value.trim(), enumerable: true, configurable: true });
  }
  return result;
}

let cachedWindowsUserEnv = { at: 0, values: null };
const WINDOWS_USER_ENV_CACHE_TTL_MS = 20_000;

function readWindowsUserEnvironment(options = {}) {
  if ((options.platform || process.platform) !== "win32") return {};
  const useCache = !options.execFileSync && !options.bypassCache && !options.environment;
  if (useCache && cachedWindowsUserEnv.values && (Date.now() - cachedWindowsUserEnv.at) < WINDOWS_USER_ENV_CACHE_TTL_MS) {
    return cachedWindowsUserEnv.values;
  }
  const runSync = options.execFileSync || execFileSync;
  try {
    const output = runSync("reg.exe", ["query", "HKCU\\Environment"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5_000,
      maxBuffer: 512 * 1024,
    });
    const parsed = parseWindowsRegQueryOutput(output, options.environment || process.env);
    if (useCache) cachedWindowsUserEnv = { at: Date.now(), values: parsed };
    return parsed;
  } catch {
    return {};
  }
}

function windowsProviderEnvironment(codexHome, bot, options = {}) {
  if ((options.platform || process.platform) !== "win32") return {};
  const inheritedEnvironment = options.environment || process.env;
  const candidateKeys = new Set(WINDOWS_KNOWN_USER_ENV_KEYS);
  const engine = normalizeEngine(bot?.engine);
  if (engine === "codex" && bot?.provider?.mode !== "custom") {
    const inspect = options.inspectProviderCatalog || inspectProviderCatalog;
    const homes = [...new Set([codexHome, options.defaultCodexHome].filter((dir) => dir && fs.existsSync(dir)))];
    for (const dir of homes) {
      try {
        const catalog = inspect(dir, {});
        if (catalog?.error) continue;
        for (const provider of catalog.providers || []) {
          const envKey = String(provider.envKey || "").trim();
          if (ENV_NAME.test(envKey)) candidateKeys.add(envKey);
        }
      } catch {}
    }
  }
  const missingKeys = [...candidateKeys].filter((key) => !String(inheritedEnvironment[key] || "").trim());
  if (!missingKeys.length) return {};

  const userEnv = (options.readWindowsUserEnvironment || readWindowsUserEnvironment)(options);
  const byLower = new Map();
  for (const [key, value] of Object.entries(userEnv || {})) {
    const trimmed = String(value || "").trim();
    if (trimmed) byLower.set(key.toLowerCase(), trimmed);
  }
  const resolved = {};
  for (const key of missingKeys) {
    const value = String(userEnv?.[key] || byLower.get(key.toLowerCase()) || "").trim();
    if (value) resolved[key] = value;
  }
  return resolved;
}

function directBridgeEnvironment(bot, codexHome, options, paths) {
  const platform = options.platform || process.platform;
  const baseEnv = processEnvironment(options, bot);
  const platformExtra = platform === "win32"
    ? windowsProviderEnvironment(codexHome, bot, options)
    : macosProviderEnvironment(codexHome, bot, options);
  const merged = {
    CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS: "0",
    CODEX_FEISHU_LOG_MIRROR: "0",
    ...baseEnv,
  };
  for (const [key, value] of Object.entries(platformExtra || {})) {
    if (value && !String(merged[key] || "").trim()) {
      merged[key] = value;
    }
  }
  return withNodeEnvProxy({
    ...merged,
    CODEX_FEISHU_WORKSPACE: bot.workspace,
    CODEX_FEISHU_INSTANCE_NAME: bot.name,
    CODEX_HOME: codexHome,
    CODEX_FEISHU_LARK_PROFILE: bot.profile,
    ...(normalizeEngine(bot.engine) === "codex" && codexPermissionEnv(bot.codex)),
    CODEX_FEISHU_RUN_MODE: merged.CODEX_FEISHU_RUN_MODE || "app-server",
    CODEX_FEISHU_EVENT_KEYS: merged.CODEX_FEISHU_EVENT_KEYS || "im.message.receive_v1",
    CODEX_FEISHU_MODEL: String(bot.provider?.model ?? merged.CODEX_FEISHU_MODEL ?? ""),
    CODEX_FEISHU_REASONING: String(bot.provider?.reasoning ?? merged.CODEX_FEISHU_REASONING ?? ""),
    CODEX_FEISHU_CODEX_TIMEOUT_MS: merged.CODEX_FEISHU_CODEX_TIMEOUT_MS || "0",
    CODEX_FEISHU_LIST_LIMIT: merged.CODEX_FEISHU_LIST_LIMIT || "100",
    CODEX_FEISHU_DISABLE_MCP: merged.CODEX_FEISHU_DISABLE_MCP || "0",
    CODEX_FEISHU_CARD_MODE: merged.CODEX_FEISHU_CARD_MODE || "1",
    CODEX_FEISHU_CARD_THROTTLE_MS: merged.CODEX_FEISHU_CARD_THROTTLE_MS || "400",
    CODEX_FEISHU_CARD_DEBUG: merged.CODEX_FEISHU_CARD_DEBUG || "0",
    CODEX_FEISHU_SHOW_FINAL_STEPS: merged.CODEX_FEISHU_SHOW_FINAL_STEPS || "1",
    CODEX_FEISHU_REPLY_TO_MESSAGE: merged.CODEX_FEISHU_REPLY_TO_MESSAGE || "0",
    CODEX_FEISHU_REPLY_IN_THREAD: merged.CODEX_FEISHU_REPLY_IN_THREAD || "0",
    CODEX_FEISHU_STATE_DIR: paths.stateDir,
    CODEX_FEISHU_LOG_DIR: paths.logDir,
  });
}

function openDiagnosticStream(directory, name, maxBytes) {
  const file = path.join(directory, name);
  const regularSize = file => {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw new Error("诊断输出路径不是普通文件");
      return stat.size;
    } catch (error) {
      if (error.code === "ENOENT") return -1;
      throw error;
    }
  };
  const size = regularSize(file);
  if (size > 0 && maxBytes > 0 && size >= maxBytes) {
    const prior = file + ".1";
    regularSize(prior);
    try { fs.renameSync(file, prior); } catch { /* A viewer may still hold the file. */ }
  }
  return fs.openSync(file, "a", 0o600);
}

async function startManagedBotDirect(bot, codexHome, options) {
  const paths = posixRuntimePaths(options, bot.name);
  fs.mkdirSync(bot.workspace, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.mkdirSync(paths.logDir, { recursive: true });
  fs.rmSync(path.join(paths.stateDir, "bridge.stop"), { force: true });
  writeJsonAtomic(path.join(paths.stateDir, "launch-config.json"), {
    instance: bot.name,
    workspace: bot.workspace,
    larkProfile: bot.profile,
    codexHome,
    desktopCodexHome: options.defaultCodexHome || "",
    updatedAt: new Date().toISOString(),
  });
  const env = directBridgeEnvironment(bot, codexHome, options, paths);
  const maxBytes = Number(env.CODEX_FEISHU_LOG_MAX_BYTES || 5 * 1024 * 1024);
  const stdoutFd = openDiagnosticStream(paths.logDir, "bridge.stdout.log", maxBytes);
  let stderrFd;
  const spawnProcess = options.spawnProcess || spawn;
  try {
    stderrFd = openDiagnosticStream(paths.logDir, "bridge.stderr.log", maxBytes);
    return await new Promise((resolve, reject) => {
      const child = spawnProcess(options.nodePath, [options.bridgeEntry], {
        cwd: options.engineRoot,
        detached: true,
        windowsHide: true,
        env,
        stdio: ["ignore", stdoutFd, stderrFd],
      });
      child.once("error", reject);
      const launch = { exit: null };
      child.once("exit", (code, signal) => { launch.exit = { code, signal }; });
      child.once("spawn", () => {
        child.unref?.();
        resolve(launch);
      });
    });
  } finally {
    fs.closeSync(stdoutFd);
    if (stderrFd !== undefined) fs.closeSync(stderrFd);
  }
}

async function stopManagedBotDirect(current, options) {
  const paths = posixRuntimePaths(options, current.name);
  fs.mkdirSync(paths.stateDir, { recursive: true });
  const force = options.force === true;
  const file = path.join(paths.stateDir, "bridge.stop");
  const request = force ? new Date().toISOString() : "upgrade-if-idle:" + current.processId;
  if (force) {
    fs.writeFileSync(file, request + "\n", "utf8");
  } else {
    // A file watcher must never observe a partial request as an unconditional stop.
    const temp = file + "." + crypto.randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temp, request + "\n", { encoding: "utf8", flag: "wx" });
      fs.linkSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  const platform = options.platform || process.platform;
  const deadline = Date.now() + (force ? 2_000 : options.idleStopTimeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    if (!isProcessAlive(current.processId)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (isProcessAlive(current.processId)) {
    if (!force) {
      try { if (fs.readFileSync(file, "utf8").trim() === request) fs.rmSync(file, { force: true }); } catch {}
      throw Object.assign(new Error("Bot 拒绝退出或未能在空闲时限内停止：" + current.name), { code: "BOT_ACTIVE" });
    }
    if (platform === "win32") {
      try {
        await new Promise((resolve, reject) => require("node:child_process").execFile(
          "taskkill.exe",
          ["/PID", String(current.processId), "/T", "/F"],
          { windowsHide: true },
          (error) => (error && isProcessAlive(current.processId) ? reject(error) : resolve()),
        ));
      } catch (error) {
        if (isProcessAlive(current.processId)) throw error;
      }
      const winDeadline = Date.now() + 2_000;
      while (Date.now() < winDeadline && isProcessAlive(current.processId)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (isProcessAlive(current.processId)) {
        throw new Error(`Bridge process tree ${current.processId} did not stop after taskkill`);
      }
    } else {
      try { process.kill(-current.processId, "SIGTERM"); } catch {
        try { process.kill(current.processId, "SIGTERM"); } catch {}
      }
      const killDeadline = Date.now() + 5_000;
      while (Date.now() < killDeadline && isProcessAlive(current.processId)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (isProcessAlive(current.processId)) {
        try { process.kill(-current.processId, "SIGKILL"); } catch {
          try { process.kill(current.processId, "SIGKILL"); } catch {}
        }
        const forceDeadline = Date.now() + 2_000;
        while (Date.now() < forceDeadline && isProcessAlive(current.processId)) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (isProcessAlive(current.processId)) {
        throw new Error(`Bridge process group ${current.processId} did not stop after SIGKILL`);
      }
    }
  }
  const pidFile = path.join(paths.stateDir, "bridge.pid");
  if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() === String(current.processId)) {
    fs.rmSync(pidFile, { force: true });
  }
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8").trim() === request) fs.rmSync(file, { force: true });
}

function findManagedBot(name, options) {
  const bot = readManagedBots(options.dataRoot).find((item) => item.name === name);
  if (!bot) throw new Error(`找不到客户端管理的 Bot：${name}`);
  return bot;
}

function managedBotStartArguments(bot, codexHome) {
  const args = [
    "-Name", bot.name,
    "-LarkProfile", bot.profile,
    "-Workspace", bot.workspace,
    "-CodexHome", codexHome,
  ];
  if (bot.provider?.reasoning) args.push("-Reasoning", bot.provider.reasoning);
  const engine = normalizeEngine(bot.engine);
  if (engine !== 'codex') args.push('-AgentEngine', engine);
  return args;
}

function managedBotStopArguments(name, force = false) {
  const args = ["-Name", name];
  if (force) args.push("-Force");
  return args;
}

function clearManagedBotActiveRuns(name, options) {
  const statePath = path.join(managedRuntimeRoot(options.localAppData, name), "state", "active-runs.json");
  const previous = readJson(statePath);
  if (!previous && !fs.existsSync(statePath)) return 0;
  if (!previous?.runs || typeof previous.runs !== "object" || Array.isArray(previous.runs)) {
    throw new Error("无法核对中断的任务，已保留原活动记录。");
  }
  const cleared = activeRunCount(previous);
  const pending = { ...previous.pendingCardRepairs };
  for (const [id, record] of Object.entries(previous.runs)) {
    if (record?.cardId && record.messageId === id) pending[id] = record;
  }
  writeJsonAtomic(statePath, { ...previous, runs: {}, ...(Object.keys(pending).length && { pendingCardRepairs: pending }) });
  return cleared;
}

function setManagedBotAutoStart(name, enabled, options) {
  const bot = findManagedBot(name, options);
  const destination = bot.configPath;
  writeJsonAtomic(destination, { ...bot, autoStart: enabled === true, configPath: undefined });
  return findManagedBot(name, options);
}

const pendingBotStarts = new Map();

const runtimeCache = new Map();

function runtimeMtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return null; }
}

function runtimeKey(engine, options) {
  return JSON.stringify([options.dataRoot, options.userHome, engine, options[engine + "Path"] || ""]);
}

async function probeRuntime(engine, options) {
  const key = runtimeKey(engine, options);
  const cached = runtimeCache.get(key);
  if (cached?.pending) return cached.pending;
  if (cached && cached.until > Date.now() && cached.mtime === runtimeMtime(cached.runtime.runtimePath)) {
    return cached.runtime;
  }
  const entry = {};
  runtimeCache.set(key, entry);
  entry.pending = Promise.resolve().then(() => {
    if (engine === "codex") return options.resolveCodex();
    const inspect = engine === "claude" ? options.inspectClaudeRuntime || inspectClaudeRuntime
      : options.inspectAntigravityRuntime || inspectAntigravityRuntime;
    return inspect({ userHome: options.userHome, [engine + "Path"]: options[engine + "Path"] });
  });
  try {
    const runtime = await entry.pending;
    const mtime = runtimeMtime(runtime.runtimePath);
    if (mtime !== null && (engine === "codex" ? runtime.runtimeFound : runtime.available)) {
      Object.assign(entry, { runtime, mtime, until: Date.now() + 30_000 });
    }
    return runtime;
  } finally {
    delete entry.pending;
    if (!entry.runtime && runtimeCache.get(key) === entry) runtimeCache.delete(key);
  }
}

async function startManagedBot(name, options) {
  const key = JSON.stringify([path.resolve(options.dataRoot), path.resolve(options.localAppData), name]);
  if (pendingBotStarts.has(key)) return pendingBotStarts.get(key);
  const pending = startManagedBotOnce(name, options);
  pendingBotStarts.set(key, pending);
  try { return await pending; }
  finally { if (pendingBotStarts.get(key) === pending) pendingBotStarts.delete(key); }
}

async function startManagedBotOnce(name, options) {
  const bot = findManagedBot(name, options);
  const current = (await inspectManagedBotsAsync(options.dataRoot, options.localAppData, name)).find((item) => item.name === name);
  if (current?.online) return current;
  const engine = normalizeEngine(bot.engine);
  if (options.blockedEngines?.includes(engine)) throw new Error(engine + " 的账号、权限或队列无法核对，请处理状态提示后刷新。");
  const cacheKey = runtimeKey(engine, options);
  try {
    return await launchBot(bot, engine, options);
  } catch (error) {
    runtimeCache.delete(cacheKey);
    throw error;
  }
}

async function launchBot(bot, engine, options) {
  const { name } = bot;
  if (engine === 'antigravity') {
    const runtime = await probeRuntime(engine, options);
    if (!runtime.available) throw new Error(runtime.error);
    options = { ...options, antigravityPath: runtime.runtimePath };
  } else if (engine === 'claude') {
    const runtime = await probeRuntime(engine, options);
    options = { ...options, claudePath: runtime.runtimePath, claudeAvailable: runtime.available };
  } else if (options.resolveCodex) {
    const runtime = await probeRuntime(engine, options);
    options = { ...options, codexPath: runtime.runtimePath || '', codexSource: runtime.runtimeSource || '', codexAvailable: runtime.runtimeFound === true };
  }
  if (!fs.existsSync(options.nodePath) || !fs.existsSync(options.larkCliPath)) {
    throw new Error("客户端内置运行时不完整，请重新安装客户端");
  }
  if (engine !== 'antigravity' && (engine === 'claude' ? !options.claudeAvailable : !options.codexAvailable)) throw new Error(`未检测到可用的 ${engine === 'claude' ? 'Claude Code CLI' : 'Codex 桌面运行时'}`);
  const codexHome = engine === 'antigravity' ? bot.antigravityHome : engine === 'claude' ? bot.claudeHome : bot.codexHome || options.defaultCodexHome;
  if (!fs.existsSync(options.bridgeEntry || "")) throw new Error("客户端 Bridge 入口缺失");
  if (engine === 'codex' && !options.codexPath) throw new Error("未检测到可用的 Codex 桌面运行时");
  const launch = await startManagedBotDirect(bot, codexHome, options);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const state = (await inspectManagedBotsAsync(options.dataRoot, options.localAppData, name)).find((item) => item.name === name);
    if (state?.online) return state;
    if (launch?.exit) {
      const { code, signal } = launch.exit;
      const reason = Number.isInteger(code) ? "退出码 " + code : "信号 " + (signal || "未知");
      throw Object.assign(new Error("Bridge 就绪前已退出（" + reason + "）。请检查此 Bot 的配置和启动诊断日志。"),
        { code: "BRIDGE_START_EXIT", exitCode: code });
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Bridge 启动命令已返回，但 30 秒内没有检测到存活进程");
}

async function stopManagedBot(name, options) {
  const bot = findManagedBot(name, options);
  const current = (await inspectManagedBotsAsync(options.dataRoot, options.localAppData, name)).find((item) => item.name === name);
  if (options.expectedPid && (!current?.online || current.processId !== options.expectedPid)) {
    throw Error("Bot 进程已经变化：" + name);
  }
  if (!current?.online) return current;
  if (!options.force) {
    const state = path.join(current.runtimeRoot, "state");
    const owner = readJson(path.join(state, "bridge.lock.json"));
    const file = path.join(state, "active-runs.json");
    const value = readJson(file);
    if (owner && (owner.pid !== current.processId || owner.instance !== name)) throw Error("Bot 身份不一致：" + name);
    if (options.expectedPid && !owner) throw Error("无法确认 Bot 身份：" + name);
    if (owner?.tracksActiveRuns || fs.existsSync(file) || fs.existsSync(path.join(state, "sessions.json"))) {
      if (!value?.runs || typeof value.runs !== "object" || Array.isArray(value.runs)) throw Error("无法确认 Bot 任务状态：" + name);
      current.activeRunCount = activeRunCount(value);
    }
  }
  if (current.activeRunCount > 0 && !options.force) {
    const error = new Error(`Bot 仍有 ${current.activeRunCount} 个活动任务，已拒绝停止`);
    error.code = "BOT_ACTIVE";
    error.activeRunCount = current.activeRunCount;
    throw error;
  }
  await stopManagedBotDirect(current, options);
  return (await inspectManagedBotsAsync(options.dataRoot, options.localAppData, name)).find((item) => item.name === name);
}

async function stopManagedBotAndDisableAutoStart(name, options) {
  const bot = findManagedBot(name, options);
  const restoreAutoStart = bot.autoStart === true;
  if (restoreAutoStart) setManagedBotAutoStart(name, false, options);
  try {
    const stopBot = options.stopBot || stopManagedBot;
    return await stopBot(name, options);
  } catch (error) {
    if (restoreAutoStart) setManagedBotAutoStart(name, true, options);
    throw error;
  }
}

async function restartSelectedManagedBots(options) {
  const inspectBots = options.inspectBots || (() => inspectManagedBotsAsync(options.dataRoot, options.localAppData));
  const stopBot = options.stopBot || ((name, mode) => stopManagedBot(name, { ...options, force: mode.force }));
  const startBot = options.startBot || ((name) => startManagedBot(name, options));
  const clearActiveRuns = options.clearActiveRuns || ((name) => clearManagedBotActiveRuns(name, options));
  const onProgress = options.onProgress || (() => {});
  const force = options.force === true;
  const names = [...new Set((options.names || []).map((name) => String(name || "").trim()).filter(Boolean))];
  if (!names.length) throw new Error("请先选择至少一个客户端管理的 Bot");
  const availableBots = await Promise.resolve(inspectBots());
  const availableByName = new Map(availableBots.map((bot) => [bot.name, bot]));
  const unknownNames = names.filter((name) => !availableByName.has(name));
  if (unknownNames.length) throw new Error(`找不到客户端管理的 Bot：${unknownNames.join("、")}`);
  const selectedBots = names.map((name) => availableByName.get(name));
  const onlineBots = selectedBots.filter((bot) => bot.online);
  const skippedOffline = selectedBots.filter((bot) => !bot.online).map((bot) => ({ name: bot.name }));
  const skippedActive = force ? [] : onlineBots
    .filter((bot) => Number(bot.activeRunCount || 0) > 0)
    .map((bot) => ({ name: bot.name, activeRunCount: Number(bot.activeRunCount || 0) }));
  const targets = force ? onlineBots : onlineBots.filter((bot) => Number(bot.activeRunCount || 0) === 0);
  if (targets.some((bot) => normalizeEngine(bot.engine) === 'codex') && options.resolveCodex) {
    const runtime = await probeRuntime("codex", options);
    if (!runtime.runtimeFound) throw new Error('新 Codex 后端不可用，未停止任何 Bot：' + (runtime.error || '未检测到 CLI'));
  }
  if (targets.some((bot) => normalizeEngine(bot.engine) === 'claude')) {
    const runtime = await probeRuntime("claude", options);
    if (!runtime.available) throw new Error('Claude Code CLI 不可用，未停止任何 Bot');
  }
  if (targets.some((bot) => normalizeEngine(bot.engine) === 'antigravity')) {
    const runtime = await probeRuntime("antigravity", options);
    if (!runtime.available) throw new Error('Antigravity CLI 不可用，未停止任何 Bot：' + (runtime.error || '未检测到 CLI'));
  }
  const restarted = [];
  const clearedActiveRuns = [];
  const recovered = [];
  const failed = [];

  onProgress({
    stage: "ready",
    mode: force ? "force" : "safe",
    completed: 0,
    total: targets.length,
    skippedActive,
    skippedOffline,
  });
  let completed = 0;
  const queue = targets.values();
  const inspectOneBot = options.inspectBots
    ? (targetName) => Promise.resolve(options.inspectBots()).then((list) => list.find((item) => item.name === targetName))
    : (targetName) => inspectManagedBotsAsync(options.dataRoot, options.localAppData, targetName).then((list) => list.find((item) => item.name === targetName));
  async function restartOne(bot) {
    try {
      const latest = await inspectOneBot(bot.name);
      if (!latest?.online) {
        if (!skippedOffline.some((item) => item.name === bot.name)) skippedOffline.push({ name: bot.name });
        onProgress({ stage: "skipped-offline", name: bot.name, completed: ++completed, total: targets.length });
        return;
      }
      if (!force && Number(latest.activeRunCount || 0) > 0) {
        skippedActive.push({ name: bot.name, activeRunCount: Number(latest.activeRunCount || 0) });
        onProgress({ stage: "skipped-active", name: bot.name, completed: ++completed, total: targets.length });
        return;
      }
      onProgress({ stage: "stopping", name: bot.name, completed, total: targets.length });
      await stopBot(bot.name, { force });
      if (force) {
        const cleared = Number(await Promise.resolve(clearActiveRuns(bot.name))) || 0;
        clearedActiveRuns.push({ name: bot.name, count: cleared });
      }
      onProgress({ stage: "starting", name: bot.name, completed, total: targets.length });
      await startBot(bot.name);
      restarted.push(bot.name);
      onProgress({ stage: "restarted", name: bot.name, completed: ++completed, total: targets.length });
    } catch (error) {
      if (!force && error?.code === "BOT_ACTIVE") {
        skippedActive.push({ name: bot.name, activeRunCount: Number(error.activeRunCount || 0) });
        onProgress({ stage: "skipped-active", name: bot.name, completed: ++completed, total: targets.length });
        return;
      }
      let recoveryError = "";
      try {
        const current = await inspectOneBot(bot.name);
        if (current && !current.online) {
          await startBot(bot.name);
          recovered.push(bot.name);
        }
      } catch (recoveryFailure) {
        recoveryError = String(recoveryFailure?.message || recoveryFailure);
      }
      failed.push({
        name: bot.name,
        error: String(error?.message || error),
        recovered: recovered.includes(bot.name),
        recoveryError,
      });
      onProgress({ stage: "failed", name: bot.name, completed: ++completed, total: targets.length });
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(16, options.concurrency || 6, targets.length)) }, async () => {
    for (const bot of queue) await restartOne(bot);
  }));

  return {
    mode: force ? "force" : "safe",
    selectedCount: selectedBots.length,
    onlineCount: onlineBots.length,
    targetCount: targets.length,
    restarted,
    skippedActive,
    skippedOffline,
    clearedActiveRuns,
    recovered,
    failed,
  };
}

async function restartOnlineManagedBots(options) {
  const inspectBots = options.inspectBots || (() => inspectManagedBotsAsync(options.dataRoot, options.localAppData));
  const bots = await Promise.resolve(inspectBots());
  return restartSelectedManagedBots({
    ...options,
    names: bots.filter((bot) => bot.online).map((bot) => bot.name),
    inspectBots,
  });
}

module.exports = {
  resolveBridgeIdentityModule,
  probeRuntime,
  directBridgeEnvironment,
  inspectManagedBots,
  inspectManagedBotsAsync,
  clearManagedBotActiveRuns,
  managedBotStartArguments,
  managedBotStopArguments,
  managedRuntimeRoot,
  macosProviderEnvironment,
  parseWindowsRegQueryOutput,
  waitForMacosProviderEnvironment,
  posixBridgeEnvironment: directBridgeEnvironment,
  posixRuntimePaths,
  processEnvironment,
  readWindowsUserEnvironment,
  resolveLarkProfileHome,
  runPowerShell,
  restartOnlineManagedBots,
  restartSelectedManagedBots,
  setManagedBotAutoStart,
  startManagedBot,
  startManagedBotDirect,
  stopManagedBot,
  stopManagedBotAndDisableAutoStart,
  stopManagedBotDirect,
  windowsProviderEnvironment,
};
