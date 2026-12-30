const { codexPermissions } = require("./codex-permissions.cjs");
const { writeAtomicFile } = require("./atomic-file.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { normalizeEngine } = require("./agent-engines.cjs");
const { restoreBotFeatures, resolveBotFeatures, writeBotFeatures } = require("./bot-features.cjs");
const { readCatalog: readClaudeCatalog, listOfficialClaudeProviders } = require("./claude-providers.cjs");
const { queueClaudeReconfiguration } = require("./claude-reconfiguration.cjs");
const { queueCodexBotReload } = require("./codex-reconfiguration.cjs");

const sourceEngineRoot = process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, "engine", "src", "antigravity", "configuration.cjs"))
  ? path.join(process.resourcesPath, "engine")
  : path.resolve(__dirname, "../../../../..");
const antigravityConfig = require(path.join(sourceEngineRoot, "src", "antigravity", "configuration.cjs"));

const { CLAUDE_PERMISSION_MODES, effortToken, validModel, applyModelSettings } = require(path.join(sourceEngineRoot, "src", "claude", "defaults.cjs"));
function atomicWriteJson(filePath, value) {
  writeAtomicFile(filePath, JSON.stringify(value, null, 2) + "\n");
}

const { readSettings } = require(path.join(sourceEngineRoot, "src", "config", "engine-defaults.cjs"));

async function updateManagedBotConfig(input = {}, options = {}) {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("请指定要更新的 Bot 名称");
  if (!/^[\w.-]+$/.test(name) || name === "." || name === "..") throw new Error("Bot 标识无效");
  const configPath = path.join(options.dataRoot, "managed-bots", name, "bot.json");
  if (!fs.existsSync(configPath)) throw new Error(`找不到受管 Bot：${name}`);

  const originalRaw = fs.readFileSync(configPath, "utf8");
  const current = JSON.parse(originalRaw.replace(/^\uFEFF/, ""));
  const engine = normalizeEngine(current.engine);
  if (current.name !== name || (input.expectedEngine !== undefined && engine !== input.expectedEngine)) {
    throw new Error("Bot 标识或引擎已变化，请刷新后重试");
  }
  const runtimeBefore = JSON.stringify({
    openaiAccount: current.openaiAccount || "",
    provider: current.provider,
    codex: current.codex,
    claude: current.claude,
    antigravity: current.antigravity,
    features: resolveBotFeatures(options.localAppData, name, { env: options.env || process.env }).features,
  });
  const next = structuredClone(current);

  if (Object.prototype.hasOwnProperty.call(input, "label") && input.label !== undefined) {
    const label = String(input.label || "").trim();
    if (!label) throw new Error("Bot 显示名称不能为空");
    next.label = label.slice(0, 100);
  }
  if (Object.prototype.hasOwnProperty.call(input, "autoStart") && input.autoStart !== undefined) {
    next.autoStart = input.autoStart === true;
  }

  let claudeSettingsWrite = null;

  if (engine === "antigravity") {
    if (Object.prototype.hasOwnProperty.call(input, "permissionMode") && input.permissionMode !== undefined) {
      const mode = String(input.permissionMode || "").trim();
      if (mode && !antigravityConfig.NATIVE_MODES.has(mode)) {
        throw new Error(`Antigravity 权限模式无效：${mode}`);
      }
      if (Object.hasOwn(input, "ownerPlanExecution") && (mode !== "always-proceed" || typeof input.ownerPlanExecution !== "boolean")) {
        throw new Error("请在完全执行模式下明确选择是否授权本人规划");
      }
      next.antigravity = antigravityConfig.withPermissionMode(next.antigravity, mode, undefined,
        Object.hasOwn(input, "ownerPlanExecution") ? input.ownerPlanExecution : undefined);
    }
    // A permission-only save must also work when the provider is offline.
    if (["providerId", "model", "reasoning"].some(key => Object.hasOwn(input, key) && input[key] !== undefined)) {
      const targetProviderId = Object.prototype.hasOwnProperty.call(input, "providerId") && input.providerId !== undefined
        ? String(input.providerId || "").trim() || "official"
        : (next.provider?.id || "official");
      const providerDef = antigravityConfig.selectProvider(options.dataRoot, targetProviderId);
      const targetModel = Object.prototype.hasOwnProperty.call(input, "model") && input.model !== undefined
        ? String(input.model || "").trim()
        : (targetProviderId !== next.provider?.id ? (providerDef.model || "") : (next.provider?.model || ""));
      const targetReasoning = Object.prototype.hasOwnProperty.call(input, "reasoning") && input.reasoning !== undefined
        ? String(input.reasoning || "").trim()
        : (targetProviderId !== next.provider?.id ? (providerDef.effort || "") : (next.provider?.reasoning || ""));
      if (targetReasoning && !effortToken(targetReasoning)) {
        throw new Error(`Antigravity 思考强度无效：${targetReasoning}`);
      }
      next.provider = {
        ...(next.provider || {}),
        mode: "antigravity",
        id: providerDef.id,
        name: providerDef.name,
        model: targetModel,
        reasoning: targetReasoning,
        accountId: providerDef.accountId || "",
      };
    }
  } else if (engine === "claude") {
    if (Object.prototype.hasOwnProperty.call(input, "permissionMode") && input.permissionMode !== undefined) {
      const mode = String(input.permissionMode || "").trim();
      if (!CLAUDE_PERMISSION_MODES.has(mode)) {
        throw new Error(`Claude 权限模式无效：${mode}`);
      }
      next.claude = { ...(next.claude || {}), permissionMode: mode };
    }
    const providerChanged = Object.prototype.hasOwnProperty.call(input, "providerId") && input.providerId !== undefined;
    const modelChanged = Object.prototype.hasOwnProperty.call(input, "model") && input.model !== undefined;
    const reasoningChanged = Object.prototype.hasOwnProperty.call(input, "reasoning") && input.reasoning !== undefined;
    if (providerChanged || modelChanged || reasoningChanged) {
      const targetProviderId = providerChanged
        ? String(input.providerId || "").trim()
        : String(next.provider?.id || "").trim();
      const officialDef = listOfficialClaudeProviders(options.dataRoot, options.env || process.env)
        .find((item) => item.id === targetProviderId);
      const catalog = readClaudeCatalog(options.dataRoot);
      const providerDef = officialDef || catalog.providers.find((item) => item.id === targetProviderId);
      if (!providerDef) throw new Error(`找不到 Claude 渠道或官方账号：${targetProviderId || "(空)"}`);
      const isOfficial = providerDef.authMode === "official";
      const targetModel = modelChanged
        ? String(input.model || "").trim()
        : (providerChanged && targetProviderId !== next.provider?.id ? providerDef.model : (next.provider?.model || providerDef.model));
      if ((!isOfficial || targetModel) && !validModel(targetModel)) throw new Error("Claude 模型格式无效");
      const targetReasoning = reasoningChanged
        ? String(input.reasoning || "").trim()
        : (providerChanged && targetProviderId !== next.provider?.id ? (providerDef.effort || "") : (next.provider?.reasoning ?? providerDef.effort ?? ""));
      if (targetReasoning && !effortToken(targetReasoning)) {
        throw new Error(`Claude 思考强度无效：${targetReasoning}`);
      }
      next.provider = isOfficial
        ? {
            mode: "claude",
            id: providerDef.id,
            name: providerDef.name,
            model: targetModel,
            reasoning: targetReasoning,
            authMode: "official",
            accountAlias: providerDef.accountAlias || providerDef.id,
            authKind: providerDef.authKind || "oauth-token",
            envKey: providerDef.envKey,
            authHome: providerDef.authHome || "",
            baseUrl: providerDef.baseUrl,
            wireApi: "claude-official",
          }
        : {
            mode: "claude",
            id: providerDef.id,
            name: providerDef.name,
            model: targetModel,
            reasoning: targetReasoning,
            authMode: "api-key",
            envKey: providerDef.envKey,
            baseUrl: providerDef.baseUrl,
            wireApi: "anthropic-messages",
          };
      if (next.claudeHome) {
        const settingsPath = path.join(next.claudeHome, "settings.json");
        const originalNative = readSettings(settingsPath, null);
        const updatedNative = structuredClone(originalNative || {});
        applyModelSettings(updatedNative, targetModel, targetReasoning);
        claudeSettingsWrite = { settingsPath, originalNative, updatedNative };
      }
    }
  } else {
    if (input.codex !== undefined) {
      const patch = codexPermissions(input.codex);
      const codex = { ...next.codex };
      for (const key of ["sandbox", "approvalPolicy"]) {
        if (!Object.hasOwn(input.codex, key)) continue;
        if (patch[key]) codex[key] = patch[key];
        else delete codex[key];
      }
      if (Object.keys(codex).length) next.codex = codex;
      else delete next.codex;
    }
    if (Object.prototype.hasOwnProperty.call(input, "reasoning") && input.reasoning !== undefined) {
      const targetReasoning = String(input.reasoning || "").trim();
      if (targetReasoning && !effortToken(targetReasoning)) throw new Error(`Codex 推理强度无效：${targetReasoning}`);
      next.provider = { ...(next.provider || {}), reasoning: targetReasoning };
    }
    if (Object.prototype.hasOwnProperty.call(input, "model") && input.model !== undefined) {
      next.provider = { ...(next.provider || {}), model: String(input.model || "").trim() };
    }
  }

  next.configurationChangedAt = new Date().toISOString();

  const hasFeaturesInput = Object.prototype.hasOwnProperty.call(input, "features") && input.features !== undefined;
  let featuresWrite = null;
  if (hasFeaturesInput) {
    featuresWrite = writeBotFeatures(options.localAppData, name, input.features, { env: options.env || process.env });
  }

  if (claudeSettingsWrite) {
    try {
      atomicWriteJson(claudeSettingsWrite.settingsPath, claudeSettingsWrite.updatedNative);
    } catch (error) {
      if (featuresWrite) restoreBotFeatures(featuresWrite.filePath, featuresWrite.previousRaw);
      throw error;
    }
  }
  try {
    if (typeof options.writeBotConfig === "function") {
      options.writeBotConfig(configPath, next);
    } else {
      atomicWriteJson(configPath, next);
    }
  } catch (error) {
    if (featuresWrite) restoreBotFeatures(featuresWrite.filePath, featuresWrite.previousRaw);
    if (claudeSettingsWrite && fs.existsSync(claudeSettingsWrite.settingsPath) &&
        fs.readFileSync(claudeSettingsWrite.settingsPath, "utf8") === JSON.stringify(claudeSettingsWrite.updatedNative, null, 2) + "\n") {
      if (claudeSettingsWrite.originalNative) atomicWriteJson(claudeSettingsWrite.settingsPath, claudeSettingsWrite.originalNative);
      else fs.rmSync(claudeSettingsWrite.settingsPath, { force: true });
    }
    // Atomic replacement leaves the previous Bot file intact on failure.
    // A concurrent writer may have saved different preferences meanwhile.
    if (options.writeBotConfig && fs.readFileSync(configPath, "utf8") === JSON.stringify(next, null, 2) + "\n") {
      writeAtomicFile(configPath, originalRaw);
    }
    throw error;
  }

  const botResult = {
    ...next,
    configPath,
    ...(featuresWrite ? { features: featuresWrite.features, featureFilePath: featuresWrite.filePath } : {}),
  };

  const runtimeChanged = runtimeBefore !== JSON.stringify({
    openaiAccount: next.openaiAccount || "",
    provider: next.provider,
    codex: next.codex,
    claude: next.claude,
    antigravity: next.antigravity,
    features: featuresWrite?.features || resolveBotFeatures(options.localAppData, name, { env: options.env || process.env }).features,
  });

  const bots = typeof options.inspectBots === "function" ? await options.inspectBots() : [];
  const runtimeBot = bots.find((item) => item.name === name);
  if (!runtimeBot || !runtimeBot.online) {
    return { ok: true, bot: botResult, applied: "saved-offline" };
  }
  if (!runtimeChanged) return { ok: true, bot: botResult, applied: "saved-metadata" };
  if (Number(runtimeBot.activeRunCount || 0) > 0) {
    if (engine === "claude" || engine === "antigravity") {
      queueClaudeReconfiguration(options.dataRoot, [name], engine);
    } else {
      queueCodexBotReload(options.dataRoot, [name]);
    }
    return { ok: true, bot: botResult, applied: "queued-idle-reload" };
  }
  if (typeof options.stopBot === "function" && typeof options.startBot === "function") {
    try {
      await options.stopBot(name);
      await options.startBot(name);
      return { ok: true, bot: botResult, applied: "restarted" };
    } catch (error) {
      if (error?.code === "BOT_ACTIVE") {
        if (engine === "claude" || engine === "antigravity") {
          queueClaudeReconfiguration(options.dataRoot, [name], engine);
        } else {
          queueCodexBotReload(options.dataRoot, [name]);
        }
        return { ok: true, bot: botResult, applied: "queued-idle-reload" };
      }
      throw error;
    }
  }
  return { ok: true, bot: botResult, applied: "restarted" };
}

module.exports = {
  CLAUDE_PERMISSION_MODES,
  updateManagedBotConfig,
};
