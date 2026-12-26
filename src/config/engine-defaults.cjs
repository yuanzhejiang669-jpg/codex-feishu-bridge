const fs = require("node:fs");
const { effortToken } = require("./native-options.cjs");

// Only an absent optional file means "no preference". Never expose JSON
// parser excerpts or overwrite a malformed settings file with an empty one.
function configError() {
  return Object.assign(new Error("无法核对原有配置。请检查配置文件和访问权限。"), { code: "NATIVE_CONFIG_INVALID" });
}
function readSettings(file, missing) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw configError();
    return value;
  } catch (error) {
    if (error.code === "ENOENT" && arguments.length > 1) return structuredClone(missing);
    throw configError();
  }
}

// A saved provider, model and effort are three independent preferences. Old
// files had one timestamp and one channel. Interpret those fields on read.
function readDefaults(file) {
  const raw = file ? readSettings(file, {}) : {};
  const field = (key, fallback = "") => {
    if (raw[key] == null) return fallback;
    if (typeof raw[key] !== "string") throw configError();
    return raw[key].trim();
  };
  const updatedAt = field("updatedAt");
  const modelProvider = field("modelProvider");
  const reasoning = field("reasoning");
  if (reasoning && !effortToken(reasoning)) throw configError();
  return { schemaVersion: 1, provider: field("provider"), model: field("model"), modelProvider,
    reasoning, reasoningProvider: field("reasoningProvider", modelProvider), updatedAt,
    providerUpdatedAt: field("providerUpdatedAt", updatedAt), modelUpdatedAt: field("modelUpdatedAt", updatedAt),
    reasoningUpdatedAt: field("reasoningUpdatedAt", updatedAt) };
}

function changeDefaults(previous, patch, now) {
  const next = { ...previous, updatedAt: now };
  const provider = patch.provider ?? patch.id;
  const source = patch.modelProvider ?? provider;
  for (const [key, value] of Object.entries({ provider, model: patch.model, reasoning: patch.reasoning })) {
    if (value === undefined) continue;
    next[key] = String(value || "").trim();
    next[key + "UpdatedAt"] = now;
  }
  if (patch.model !== undefined) next.modelProvider = source ?? previous.modelProvider;
  if (patch.reasoning !== undefined) {
    next.reasoningProvider = patch.reasoningProvider ?? source ?? previous.reasoningProvider;
    if (next.reasoning && !effortToken(next.reasoning)) throw configError();
  }
  return next;
}

function activeDefaults(bot, defaults, requested, fallback = "") {
  const local = Date.parse(bot?.configurationChangedAt || "") || 0;
  const available = key => {
    const saved = Date.parse(defaults[key + "UpdatedAt"] || "") || 0;
    if (saved) return saved >= local;
    return !local || !bot?.provider?.[key === "provider" ? "id" : key];
  };
  const provider = requested || (available("provider") && defaults.provider) || bot?.provider?.id || fallback;
  const applies = key => Boolean(defaults[key] && available(key)
    && (!defaults[key + "Provider"] || provider === defaults[key + "Provider"]));
  return { provider, model: applies("model") ? defaults.model : "", reasoning: applies("reasoning") ? defaults.reasoning : "" };
}
function reportSkipped(skipped, event, log, sendText) {
  if (!skipped.length) return;
  const sources = skipped.map(name => /^[a-zA-Z0-9_.-]{1,160}$/.test(name) ? name : "(未识别)").join("、");
  log?.("WARN", "managed defaults propagation incomplete", { sources });
  const notice = "引擎默认值已保存。另有 " + skipped.length + " 项 Bot 配置未能核对或同步。" +
    (event.chat_type === "p2p" ? "请在客户端检查 " + sources + " 的配置文件。" : "请在客户端核对。");
  if (sendText) void Promise.resolve().then(() => sendText(event.chat_id, notice, "defaults-partial", event.message_id || event.id))
    .catch(() => log?.("WARN", "default propagation receipt failed"));
}

module.exports = { reportSkipped, configError, readSettings, readDefaults, changeDefaults, activeDefaults };
