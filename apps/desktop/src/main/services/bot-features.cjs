const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Mirrors src/runtime/features.mjs so desktop UI and bridge runtime share one source of truth.
const FEATURE_DEFAULTS = Object.freeze({
  cronJobs: true,
  cardButtons: false,
  docComments: false,
  botMenu: false,
});

const FEATURE_KEYS = Object.freeze(Object.keys(FEATURE_DEFAULTS));

const FEATURE_ENV_NAMES = Object.freeze({
  cronJobs: "CODEX_FEISHU_FEATURE_CRON_JOBS",
  cardButtons: "CODEX_FEISHU_FEATURE_CARD_BUTTONS",
  docComments: "CODEX_FEISHU_FEATURE_DOC_COMMENTS",
  botMenu: "CODEX_FEISHU_FEATURE_BOT_MENU",
});

const EXTRA_CONSUMER_KEYS = Object.freeze(["cardButtons", "docComments", "botMenu"]);

function parseFlag(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(text)) return true;
  if (["0", "false", "off", "no"].includes(text)) return false;
  return undefined;
}

function readFeatureFile(filePath) {
  if (!filePath) return {};
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveGlobalFeatureFile(localAppData, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const homedir = options.homedir || os.homedir();
  if (platform === "win32") {
    return localAppData ? path.join(localAppData, "CodexFeishuBridge", "bridge-features.json") : "";
  }
  if (platform === "darwin") {
    return path.join(homedir, "Library", "Application Support", "CodexFeishuBridge", "bridge-features.json");
  }
  return path.join(
    env?.XDG_STATE_HOME || path.join(homedir, ".local", "state"),
    "codex-feishu-bridge",
    "bridge-features.json",
  );
}

function botFeaturePaths(localAppData, botName, options = {}) {
  const safeName = String(botName || "").trim();
  const globalFile = resolveGlobalFeatureFile(localAppData, options);
  const instanceFile = localAppData && safeName
    ? path.join(localAppData, "CodexFeishuBridge", "instances", safeName, "state", "features.json")
    : "";
  return { globalFile, instanceFile };
}

function countExtraFeatureConsumers(features = {}) {
  return EXTRA_CONSUMER_KEYS.filter((key) => features?.[key] === true).length;
}

function resolveBotFeatures(localAppData, botName, options = {}) {
  const env = options.env || process.env;
  const { globalFile, instanceFile } = botFeaturePaths(localAppData, botName, options);
  const features = { ...FEATURE_DEFAULTS };
  for (const layer of [readFeatureFile(globalFile), readFeatureFile(instanceFile)]) {
    for (const key of FEATURE_KEYS) {
      if (typeof layer[key] === "boolean") features[key] = layer[key];
    }
  }
  const envOverrides = [];
  for (const [key, envName] of Object.entries(FEATURE_ENV_NAMES)) {
    const flag = parseFlag(env?.[envName]);
    if (flag !== undefined) {
      features[key] = flag;
      envOverrides.push(key);
    }
  }
  return {
    features,
    envOverrides,
    globalFile,
    instanceFile,
    extraConsumerCount: countExtraFeatureConsumers(features),
  };
}

function normalizeFeatureValues(input, base = FEATURE_DEFAULTS) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("飞书交互能力开关配置必须为对象");
  }
  const next = {};
  for (const key of FEATURE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
      if (typeof input[key] !== "boolean") {
        throw new Error(`飞书交互能力开关 ${key} 必须为布尔值`);
      }
      next[key] = input[key];
    } else {
      next[key] = typeof base?.[key] === "boolean" ? base[key] : FEATURE_DEFAULTS[key];
    }
  }
  return next;
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.renameSync(temp, filePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function writeBotFeatures(localAppData, botName, input, options = {}) {
  if (!localAppData) throw new Error("缺少运行态目录，无法保存飞书交互能力开关");
  const { instanceFile } = botFeaturePaths(localAppData, botName, options);
  if (!instanceFile) throw new Error("请指定要更新的 Bot 名称");
  const current = resolveBotFeatures(localAppData, botName, options).features;
  const next = normalizeFeatureValues(input, current);
  let previousRaw = null;
  try {
    previousRaw = fs.readFileSync(instanceFile, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  atomicWriteJson(instanceFile, next);
  return {
    filePath: instanceFile,
    features: next,
    previousRaw,
  };
}

function restoreBotFeatures(filePath, previousRaw) {
  if (!filePath) return;
  if (previousRaw === null || previousRaw === undefined) {
    fs.rmSync(filePath, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, previousRaw, "utf8");
    fs.renameSync(temp, filePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

module.exports = {
  EXTRA_CONSUMER_KEYS,
  FEATURE_DEFAULTS,
  FEATURE_ENV_NAMES,
  FEATURE_KEYS,
  botFeaturePaths,
  countExtraFeatureConsumers,
  normalizeFeatureValues,
  resolveBotFeatures,
  restoreBotFeatures,
  writeBotFeatures,
};
