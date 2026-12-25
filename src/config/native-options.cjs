// CLI flags and chat command arguments share an unquoted token boundary.
// Catalogue entries are suggestions, not proof of server-side execution.
function effortToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
    && !["constructor", "prototype"].includes(value);
}

// Keep the configured effort when changing models. Requiring an explicit
// alternative is safer than silently choosing a more or less costly level.
function requireCompatibleEffort(model, requested, levels) {
  if (!requested || !Array.isArray(levels) || !levels.length || levels.includes(requested)) return;
  const error = new Error("模型 " + model + " 的原生目录未列出 " + requested + "。设置未更改。请明确选择 " + levels.join("、") + " 中的一档。");
  error.code = "NATIVE_EFFORT_CONFLICT";
  throw error;
}

// Re-check at point of use, not only at process startup. Keep persisted
// metadata for inspection without turning old snapshots into a policy.
const CATALOG_TTL_MS = 5 * 60_000;
function currentLevels(entry, now = Date.now()) {
  const age = now - Number(entry?.observedAt);
  return age >= 0 && age < CATALOG_TTL_MS && Array.isArray(entry.efforts)
    ? [...new Set(entry.efforts.filter(effortToken))] : [];
}

// Keep free-form provider names intact. A different model is an explicit
// user choice, never the first or highest-scored member of a catalogue.
function takeProviderModel(args) {
  const pos = args.indexOf("--model");
  if (pos === -1) return "";
  const id = args[pos + 1];
  if (!pos || !id || /^-|[\s\0]/u.test(id) || args.indexOf("--model", pos + 1) !== -1) {
    throw new Error("请使用 /provider 渠道 --model 模型ID [强度]");
  }
  args.splice(pos, 2);
  return id;
}

function missingProviderModel(provider, current, suggested) {
  const hint = suggested ? "可明确选择 /provider " + provider + " --model " + suggested + " [强度]" : "请先核对目标渠道的模型列表。";
  const error = new Error("无法在目标渠道确认原模型 " + current + "。原设置保留。" + hint);
  error.code = "NATIVE_MODEL_CONFLICT";
  return error;
}

module.exports = { takeProviderModel, missingProviderModel, effortToken, requireCompatibleEffort, currentLevels, CATALOG_TTL_MS };
