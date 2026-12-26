const { writeAtomic } = require('../utils/atomic-write.cjs');
const fs = require('node:fs');
const path = require('node:path');

// Claude Code --permission-mode choices. An empty value inherits native settings.
const CLAUDE_PERMISSION_MODES = new Set(['', 'manual', 'acceptEdits', 'auto', 'dontAsk', 'plan', 'bypassPermissions']);

const { effortToken } = require('../config/native-options.cjs');
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const { readSettings, readDefaults, changeDefaults, configError } = require('../config/engine-defaults.cjs');

function atomicJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

function claudeDataRootFromConfig(config = {}) {
  if (config.claudeDataRoot) return String(config.claudeDataRoot);
  if (config.claudeProviderCatalog) return path.dirname(String(config.claudeProviderCatalog));
  if (config.claudeBotConfig) {
    const botDir = path.dirname(String(config.claudeBotConfig));
    const parent = path.dirname(botDir);
    if (path.basename(parent).toLowerCase() === 'managed-bots') return path.dirname(parent);
    return botDir;
  }
  return '';
}

function claudeDefaultsPath(dataRoot) {
  return path.join(dataRoot, 'claude-defaults.json');
}

function readClaudeEngineDefaults(dataRoot) {
  return readDefaults(dataRoot && claudeDefaultsPath(dataRoot));
}

function validModel(model) {
  return typeof model === 'string' && model.length > 0 && !/^-|[\s\0]/u.test(model);
}

function applyModelSettings(native, model, reasoning) {
  if (!model) return native;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(native) || (reasoning && native.modelSettings != null && (!object(native.modelSettings) ||
      (Object.hasOwn(native.modelSettings, model) && !object(native.modelSettings[model]))))) throw configError();
  if (!validModel(model) || (reasoning && !effortToken(reasoning))) throw new Error('Claude 模型或思考强度格式无效');
  native.model = model;
  // An empty override leaves the CLI's own per-model preference intact.
  if (reasoning) {
    native.modelSettings = { ...native.modelSettings,
      [model]: { ...native.modelSettings?.[model], effortLevel: reasoning } };
  }
  return native;
}

function syncClaudeHomeSettings(claudeHome, model, reasoning) {
  if (!claudeHome || !model) return;
  const nativePath = path.join(claudeHome, 'settings.json');
  const native = readSettings(nativePath, {});
  applyModelSettings(native, model, reasoning);
  atomicJson(nativePath, native);
}

function writeClaudeEngineDefaults(
  dataRoot,
  patch = {},
  { currentBotConfig = '', propagateManagedBots = true, providerMeta = null, nowIso = new Date().toISOString(), onSkipped } = {},
) {
  if (!dataRoot) return null;
  const prev = readClaudeEngineDefaults(dataRoot);
  const saved = changeDefaults(prev, patch, nowIso);
  if (saved.model && !validModel(saved.model)) throw new Error('Claude 模型无效');
  atomicJson(claudeDefaultsPath(dataRoot), saved);

  const skipped = [];
  if (propagateManagedBots) {
    const managedRoot = path.join(dataRoot, 'managed-bots');
    if (fs.existsSync(managedRoot)) {
      const resolvedCurrent = currentBotConfig ? path.resolve(currentBotConfig).toLowerCase() : '';
      const applyProvider = patch.provider !== undefined || patch.id !== undefined;
      for (const entry of fs.readdirSync(managedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const file = path.join(managedRoot, entry.name, 'bot.json');
        if (resolvedCurrent && path.resolve(file).toLowerCase() === resolvedCurrent) continue;
        try {
          const bot = readSettings(file, null);
          if (!bot || bot.engine !== 'claude') continue;
          const botProviderId = bot.provider?.id || '';
          const applyModel = patch.model !== undefined
            && (applyProvider || !saved.modelProvider || botProviderId === saved.modelProvider);
          const applyReasoning = patch.reasoning !== undefined && (applyProvider || !saved.reasoningProvider || botProviderId === saved.reasoningProvider);
          if (!applyProvider && !applyModel && !applyReasoning) continue;
          const nextProvider = {
            ...(bot.provider || {}),
            ...(applyProvider && providerMeta ? {
              mode: 'claude',
              id: providerMeta.id,
              name: providerMeta.name,
              baseUrl: providerMeta.baseUrl,
              envKey: providerMeta.envKey,
              authMode: providerMeta.authMode || 'api-key',
              accountAlias: providerMeta.accountAlias || '',
              authKind: providerMeta.authKind || '',
              authHome: providerMeta.authHome || '',
              wireApi: providerMeta.wireApi || 'anthropic-messages',
            } : {}),
            ...(applyModel ? { model: saved.model } : {}),
            ...(applyReasoning ? { reasoning: saved.reasoning } : {}),
          };
          atomicJson(file, { ...bot, provider: nextProvider, configurationChangedAt: nowIso });
          if (bot.claudeHome && nextProvider.model) {
            syncClaudeHomeSettings(bot.claudeHome, nextProvider.model, nextProvider.reasoning);
          }
        } catch { skipped.push(entry.name); }
      }
    }
  }
  if (skipped.length) onSkipped?.(skipped);
  return saved;
}

module.exports = {
  CLAUDE_PERMISSION_MODES,
  EFFORTS, effortToken, validModel, applyModelSettings,
  claudeDataRootFromConfig,
  claudeDefaultsPath,
  readClaudeEngineDefaults,
  writeClaudeEngineDefaults,
  syncClaudeHomeSettings,
};
