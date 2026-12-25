import { escapeHtml } from "./ipc.js";

// These are entry suggestions when no native catalogue is available.
// A refresh must never select another model or replace a saved value.
export const CLAUDE_HINTS = ["low", "medium", "high", "xhigh", "max"];
export const CODEX_HINTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

export function lookupClaudeEfforts(model, caps = {}) {
  const id = String(model || "").trim();
  if (!id || !caps || typeof caps !== "object") return CLAUDE_HINTS;
  const cap = Object.hasOwn(caps, id) ? caps[id]
    : Object.entries(caps).find(([key]) => key.toLowerCase() === id.toLowerCase())?.[1];
  if (cap?.supportsEffort === false) return [];
  const levels = cap?.supportedEffortLevels;
  return Array.isArray(levels) && levels.length ? levels : CLAUDE_HINTS;
}

export function effortOptions(levels, selected = "") {
  const values = [...new Set((levels || []).filter(Boolean))];
  const unknown = selected && !values.includes(selected);
  if (unknown) values.push(selected);
  return ["", ...values].map(value => {
    const label = value ? escapeHtml(value) + (unknown && value === selected ? "（保留，待核实）" : "") : "沿用原生设置";
    return `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${label}</option>`;
  }).join("");
}

export function updateEffortSelectOptions(select, levels, preferred) {
  if (!select) return;
  const value = preferred ?? select.value ?? "";
  select.innerHTML = effortOptions(levels, value);
  select.value = value;
}

export function missingProviderOption(providers, selected) {
  if (providers.some(p => p.id === selected)) return "";
  return `<option value="${escapeHtml(selected)}" selected>${selected ? escapeHtml(selected) + "（目录中未找到）" : "未配置"}</option>`;
}

// Live IPC replies can arrive out of order or come from an older desktop.
// Legacy replies without identity are tied to the original request by the caller.
export function checkedModelProbe(result, engine, { providerId = "", accountAlias } = {}) {
  const fail = () => { throw new Error("模型目录返回格式无效，请检查客户端版本及 models 字段"); };
  if (result?.error || result?.ok === false) throw new Error("模型目录读取失败，请检查所选渠道和账号");
  if ((providerId && result?.providerId != null && result.providerId !== providerId)
    || (accountAlias !== undefined && result?.accountAlias != null && result.accountAlias !== accountAlias)) {
    throw new Error("目录回复与所选渠道或账号不一致，已忽略");
  }
  if (result?.models == null && engine === "antigravity" && Array.isArray(result?.configOptions)) {
    return { ...result, models: [] };
  }
  if (!Array.isArray(result?.models)) fail();
  const models = result.models.map((item) => {
    const id = typeof item === "string" ? item : item?.id || item?.modelId || item?.model;
    if (typeof id !== "string" || !id.trim()) fail();
    if (engine === "claude") return id;
    if (item?.supportedReasoningEfforts != null && !Array.isArray(item.supportedReasoningEfforts)) fail();
    return engine === "codex" ? { ...(typeof item === "string" ? {} : item), id } : item;
  });
  return { ...result, models };
}
