import fs from "node:fs";
import path from "node:path";

// v0.10.44 interaction upgrades: every new entry point is behind one of these flags.
// cronJobs needs no Feishu console setup and stays inert until the owner runs `/cron add`,
// so it defaults to on; the other three need console configuration and default to off.
export const FEATURE_DEFAULTS = Object.freeze({
  cronJobs: true,
  cardButtons: false,
  docComments: false,
  botMenu: false,
});

const FEATURE_ENV_NAMES = Object.freeze({
  cronJobs: "CODEX_FEISHU_FEATURE_CRON_JOBS",
  cardButtons: "CODEX_FEISHU_FEATURE_CARD_BUTTONS",
  docComments: "CODEX_FEISHU_FEATURE_DOC_COMMENTS",
  botMenu: "CODEX_FEISHU_FEATURE_BOT_MENU",
});

// Extra lark-cli consumers started only when the matching feature is on.
export const FEATURE_EVENT_KEYS = Object.freeze({
  cardButtons: "card.action.trigger",
  docComments: "drive.notice.comment_add_v1",
  botMenu: "application.bot.menu_v6",
});

// lark-cli registers a server-side subscription (PreConsume hook) for these keys.
// They must be stopped by closing stdin and waiting; a hard kill leaks the subscription.
export const GRACEFUL_STOP_EVENT_KEYS = Object.freeze(["drive.notice.comment_add_v1"]);

export function isFeatureEventKey(eventKey) {
  return Object.values(FEATURE_EVENT_KEYS).includes(String(eventKey || ""));
}

export function needsGracefulStop(eventKey) {
  return GRACEFUL_STOP_EVENT_KEYS.includes(String(eventKey || ""));
}

function readFeatureFile(file) {
  if (!file) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").trim());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseFlag(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(text)) return true;
  if (["0", "false", "off", "no"].includes(text)) return false;
  return undefined;
}

export function featureFilePaths({ dataRoot = "", stateDir = "" } = {}) {
  return {
    globalFile: dataRoot ? path.join(dataRoot, "bridge-features.json") : "",
    instanceFile: stateDir ? path.join(stateDir, "features.json") : "",
  };
}

// Precedence (later wins): defaults < global file < per-bot file < environment variables.
export function resolveFeatures({ env = process.env, globalFile = "", instanceFile = "" } = {}) {
  const result = { ...FEATURE_DEFAULTS };
  for (const layer of [readFeatureFile(globalFile), readFeatureFile(instanceFile)]) {
    for (const key of Object.keys(FEATURE_DEFAULTS)) {
      if (typeof layer[key] === "boolean") result[key] = layer[key];
    }
  }
  for (const [key, envName] of Object.entries(FEATURE_ENV_NAMES)) {
    const flag = parseFlag(env?.[envName]);
    if (flag !== undefined) result[key] = flag;
  }
  return Object.freeze(result);
}

export function withFeatureEventKeys(baseKeys, features) {
  const keys = Array.isArray(baseKeys) ? [...baseKeys] : [];
  for (const [feature, eventKey] of Object.entries(FEATURE_EVENT_KEYS)) {
    if (features?.[feature] && !keys.includes(eventKey)) keys.push(eventKey);
  }
  return keys;
}

// Called once, right after CONFIG is built: sets CONFIG.features and appends feature event keys.
export function applyFeatureConfig(config, { dataRoot = "", env = process.env } = {}) {
  const features = resolveFeatures({ env, ...featureFilePaths({ dataRoot, stateDir: config.stateDir }) });
  config.features = features;
  config.eventKeys = withFeatureEventKeys(config.eventKeys, features);
  return features;
}
