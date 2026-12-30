const { codexBotFields } = require("./codex-permissions.cjs");
const { saveRegistrationSecret } = require("./lark-secret-store.cjs");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { publicPermissionPolicy } = require("./permission-policy.cjs");
const { prepareProviderConfiguration } = require("./provider-setup.cjs");
const { discoverProviderCapacity, rememberCapacity } = require("./provider-capacity.cjs");
const { normalizeEngine } = require('./agent-engines.cjs');
const { previewClaudeBot, createClaudeBot } = require('./claude-bots.cjs');
const { previewAntigravityBot, createAntigravityBot } = require('./antigravity.cjs');

const NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9])?$/;

function resolveBotCreationTarget(raw = {}, options = {}) {
  const mode = String(raw.configurationTarget || "").trim().toLowerCase();
  if (!mode) return { input: raw, target: null };
  if (mode === "global") {
    return {
      input: {
        ...raw,
        codexHomeMode: "shared",
        codexHome: options.defaultCodexHome,
        provider: { mode: "current" },
      },
      target: { mode: "global", sourceName: "", spaceName: "" },
    };
  }
  if (mode !== "space") throw new Error("Bot 配置归属只能是全局配置或已有空间");
  const sourceName = String(raw.spaceSourceName || "").trim();
  const source = readManagedBots(options.dataRoot).find((item) => item.name === sourceName);
  if (!source || source.codexHomeMode !== "isolated" || !source.codexHome || !source.workspaceFactory) {
    throw new Error("请选择有效的已有空间");
  }
  if (!source.provider || source.provider.mode !== "global") {
    throw new Error("目标空间缺少可继承的 Provider 配置");
  }
  const workspaceFactory = source.workspaceFactory;
  return {
    input: {
      ...raw,
      codexHomeMode: "isolated",
      codexHome: source.codexHome,
    },
    target: {
      mode: "space",
      sourceName: source.name,
      spaceName: String(workspaceFactory.spaceName || source.label || source.name),
      workspaceFactory,
      provider: source.provider ? structuredClone(source.provider) : null,
    },
  };
}

function normalizeBotInput(raw = {}, { workspaceRoot, codexHomeRoot, defaultCodexHome } = {}) {
  if (normalizeEngine(raw.engine) === 'antigravity') throw new Error('Antigravity Bot 必须通过专用创建流程配置');
  if (normalizeEngine(raw.engine) === 'claude') throw new Error('Claude Bot 必须通过 Claude 创建流程配置');
  const name = String(raw.name || "").trim();
  if (!NAME_PATTERN.test(name)) {
    throw new Error("Bot 标识只能包含字母、数字、点、下划线和连字符，长度为 1-64 个字符");
  }
  const profile = String(raw.profile || name).trim();
  if (!NAME_PATTERN.test(profile)) throw new Error("飞书 Profile 名称格式无效");
  const brand = String(raw.brand || "feishu").trim().toLowerCase();
  if (!new Set(["feishu", "lark"]).has(brand)) throw new Error("飞书品牌只能是 feishu 或 lark");
  const root = path.resolve(workspaceRoot || path.join(os.homedir(), "Documents", "Codex", "workspaces"));
  const workspace = path.resolve(String(raw.workspace || "").trim() || path.join(root, `feishu-bridge-${name}`));
  if (workspace === path.parse(workspace).root) throw new Error("工作空间不能是磁盘根目录");
  const codexHomeMode = String(raw.codexHomeMode || "shared").trim().toLowerCase();
  if (!new Set(["shared", "isolated"]).has(codexHomeMode)) throw new Error("Codex Home 模式无效");
  const codexHome = codexHomeMode === "isolated"
    ? path.resolve(String(raw.codexHome || "").trim() || path.join(codexHomeRoot || root, name))
    : path.resolve(String(raw.codexHome || "").trim() || defaultCodexHome || path.join(os.homedir(), ".codex"));
  return {
    name,
    profile,
    label: String(raw.label || name).trim().slice(0, 100) || name,
    brand,
    workspace,
    codexHome,
    codexHomeMode,
    ...codexBotFields(raw.codex),
  };
}

function readManagedBots(dataRoot, { strict = false } = {}) {
  const botsRoot = path.join(dataRoot, "managed-bots");
  try {
    return fs.readdirSync(botsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        try {
          const configPath = path.join(botsRoot, entry.name, "bot.json");
          const value = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
          if (strict && (value?.name !== entry.name || !path.isAbsolute(value?.workspace || ""))) {
            throw new Error("无法确认 Bot 配置归属");
          }
          return { ...value, configPath };
        } catch {
          if (strict) throw new Error("存在无法核对的 Bot 配置，已取消删除。");
          return null;
        }
      })
      .filter(Boolean)
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

function previewBot(raw, options) {
  if (normalizeEngine(raw.engine) === 'antigravity') return previewAntigravityBot(raw, options, readManagedBots(options.dataRoot).map((bot) => bot.name));
  if (normalizeEngine(raw.engine) === 'claude') return previewClaudeBot(raw, options, readManagedBots(options.dataRoot).map((bot) => bot.name));
  const resolved = resolveBotCreationTarget(raw, options);
  const bot = normalizeBotInput(resolved.input, options);
  const conflicts = new Set([
    ...(options?.existingNames || []),
    ...readManagedBots(options.dataRoot).map((item) => item.name),
  ]);
  return {
    bot,
    paths: {
      workspace: bot.workspace,
      codexHome: bot.codexHome,
      botConfig: path.join(options.dataRoot, "managed-bots", bot.name, "bot.json"),
      profileHome: path.join(options.dataRoot, "profile-home"),
      runtimeRoot: options.runtimeLocalAppData
        ? path.join(options.runtimeLocalAppData, "CodexFeishuBridge", "instances", bot.name)
        : "",
      logDir: options.runtimeLocalAppData
        ? path.join(options.runtimeLocalAppData, "CodexFeishuBridge", "instances", bot.name, "logs")
        : "",
    },
    available: !conflicts.has(bot.name),
    conflict: conflicts.has(bot.name) ? `Bot 标识已存在：${bot.name}` : "",
    target: resolved.target ? {
      mode: resolved.target.mode,
      sourceName: resolved.target.sourceName,
      spaceName: resolved.target.spaceName,
    } : null,
  };
}

function sanitizeLarkCliError(raw, { timedOut = false, aborted = false } = {}) {
  if (aborted) return "已取消飞书用户授权";
  if (timedOut) return "飞书命令等待超时，请重试";
  const cleaned = String(raw || "")
    .replace(/--device-code\s+\S+/gi, "--device-code [redacted]")
    .replace(/Command failed:[^\r\n]*/gi, "")
    .trim();
  return cleaned || "lark-cli 执行失败，请重试";
}

function runLarkCli(larkCliPath, args, { input = "", profileHome, timeoutMs = 60_000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("已取消飞书用户授权"), { code: "LARK_AUTH_CANCELLED" }));
      return;
    }
    let settled = false;
    let aborted = false;
    const child = execFile(larkCliPath, args, {
      windowsHide: true,
      timeout: timeoutMs,
      encoding: "utf8",
      env: {
        ...process.env,
        USERPROFILE: profileHome,
        HOME: profileHome,
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
      },
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (aborted) {
        reject(Object.assign(new Error("已取消飞书用户授权"), { code: "LARK_AUTH_CANCELLED" }));
        return;
      }
      if (error) {
        const timedOut = Boolean(error.killed && (error.signal === "SIGTERM" || error.code === "ETIMEDOUT"));
        reject(new Error(sanitizeLarkCliError(stderr || stdout || error.message, { timedOut })));
        return;
      }
      resolve({ stdout, stderr });
    });
    const onAbort = () => {
      aborted = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        try { if (!child.killed && child.exitCode === null) child.kill("SIGKILL"); } catch {}
      }, 300).unref?.();
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    if (input) child.stdin?.end(input);
  });
}

async function assertLarkProfileAvailable(profile, options) {
  const runCli = options.runLarkCli || runLarkCli;
  const profileHome = path.join(options.dataRoot, "profile-home");
  fs.mkdirSync(profileHome, { recursive: true });
  const result = await runCli(options.larkCliPath, ["profile", "list"], { profileHome });
  let profiles;
  try {
    profiles = JSON.parse(String(result.stdout || "[]").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("无法读取客户端隔离的飞书 Profile 列表");
  }
  if (profiles.some((item) => item?.name === profile)) throw new Error(`飞书 Profile 已存在：${profile}`);
}

async function createManagedBot(raw, credentials, options) {
  if (normalizeEngine(raw.engine) === 'antigravity') return createAntigravityBot(raw, credentials, options,
    { readManagedBots, assertLarkProfileAvailable, runLarkCli });
  if (normalizeEngine(raw.engine) === 'claude') return createClaudeBot(raw, credentials, options,
    { readManagedBots, assertLarkProfileAvailable, runLarkCli });
  const preview = previewBot(raw, options);
  const resolved = resolveBotCreationTarget(raw, options);
  if (!preview.available) throw new Error(preview.conflict);
  const appId = String(credentials?.appId || "").trim();
  const appSecret = String(credentials?.appSecret || "").trim();
  if (!/^cli_[A-Za-z0-9]+$/.test(appId)) throw new Error("飞书 App ID 格式无效");
  if (!appSecret) throw new Error("飞书 App Secret 不能为空");
  await assertLarkProfileAvailable(preview.bot.profile, options);

  const runCli = options.runLarkCli || runLarkCli;
  const transactionId = crypto.randomUUID();
  const transactionRoot = path.join(options.dataRoot, ".transactions", transactionId);
  const finalRoot = path.join(options.dataRoot, "managed-bots", preview.bot.name);
  const profileHome = path.join(options.dataRoot, "profile-home");
  const workspaceExisted = fs.existsSync(preview.bot.workspace);
  const codexHomeExisted = fs.existsSync(preview.bot.codexHome);
  let profileAdded = false;
  let providerPlan = null;
  fs.mkdirSync(transactionRoot, { recursive: true });

  try {
    fs.mkdirSync(preview.bot.workspace, { recursive: true });
    fs.mkdirSync(preview.bot.codexHome, { recursive: true });
    fs.mkdirSync(profileHome, { recursive: true });
    if (resolved.target?.mode !== "space") {
      const input = resolved.input.provider;
      const capacity = input && (!input.mode || input.mode === "custom")
        ? await discoverProviderCapacity(input, options) : null;
      if (input?.modelCatalogUrl && capacity?.status !== "remote") {
        throw new Error(`模型目录未通过检测：${capacity?.reason || "无法检测"}`);
      }
      providerPlan = prepareProviderConfiguration(preview.bot, resolved.input.provider, {
        transactionRoot,
        encryptSecret: options.encryptSecret,
        sourceCodexHome: options.sourceCodexHome,
        env: options.env,
        capacity,
      });
      if (capacity) rememberCapacity(preview.bot.codexHome, input.id, input.baseUrl?.replace(/\/+$/, ""), capacity);
    }
    await runCli(options.larkCliPath, [
      "profile", "add", "--name", preview.bot.profile,
      "--app-id", appId, "--brand", preview.bot.brand, "--app-secret-stdin",
    ], { input: appSecret, profileHome });
    profileAdded = true;
    saveRegistrationSecret(transactionRoot, appSecret, options.encryptSecret);

    const config = {
      schemaVersion: 1,
      ...preview.bot,
      ...(resolved.target?.provider ? { provider: resolved.target.provider } : {}),
      ...(providerPlan ? { provider: providerPlan.publicConfig } : {}),
      ...(resolved.target?.workspaceFactory ? { workspaceFactory: resolved.target.workspaceFactory } : {}),
      ...(resolved.target ? { creationTarget: { mode: resolved.target.mode, sourceName: resolved.target.sourceName } } : {}),
      permissionPolicy: publicPermissionPolicy(),
      appId,
      createdAt: new Date().toISOString(),
      state: "configured",
    };
    fs.writeFileSync(path.join(transactionRoot, "bot.json"), `${JSON.stringify(config, null, 2)}\n`, "utf8");
    providerPlan?.commit();
    fs.mkdirSync(path.dirname(finalRoot), { recursive: true });
    fs.renameSync(transactionRoot, finalRoot);
    return { ...config, configPath: path.join(finalRoot, "bot.json") };
  } catch (error) {
    providerPlan?.rollback();
    if (profileAdded) {
      try {
        await runCli(options.larkCliPath, ["profile", "remove", preview.bot.profile], { profileHome });
      } catch {
        // The original failure remains the actionable error; reconciliation will detect a leftover profile.
      }
    }
    fs.rmSync(transactionRoot, { recursive: true, force: true });
    if (!workspaceExisted) {
      try {
        if (fs.readdirSync(preview.bot.workspace).length === 0) fs.rmdirSync(preview.bot.workspace);
      } catch {
        // Never remove a non-empty workspace during rollback.
      }
    }
    if (!codexHomeExisted) {
      try {
        if (fs.readdirSync(preview.bot.codexHome).length === 0) fs.rmdirSync(preview.bot.codexHome);
      } catch {
        // Never remove a non-empty Codex Home during rollback.
      }
    }
    throw error;
  }
}

module.exports = {
  assertLarkProfileAvailable,
  createManagedBot,
  normalizeBotInput,
  previewBot,
  readManagedBots,
  resolveBotCreationTarget,
  runLarkCli,
  sanitizeLarkCliError,
};
