// Shared formatting helpers so Codex, Claude, and Antigravity render uniform
// /model, /model list, /provider, and /provider list cards and fallback markdown.

const EFFORT_RANK = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

export const MODEL_USAGE_NOTE =
  "用法：`/model <模型ID> [强度]` · `/model effort <强度|clear>` · `/model save [模型ID] [强度]` · `/model clear`";

export const PROVIDER_USAGE_NOTE =
  "用法：`/provider <渠道ID> [--model 模型ID] [强度]` · `/provider save [渠道ID] [--model 模型ID] [强度]` · `/provider clear`";

export function pickCompatibleEffort(currentEffort, allowedEfforts = []) {
  const current = String(currentEffort || "").trim().toLowerCase();
  const allowed = Array.isArray(allowedEfforts)
    ? [...new Set(allowedEfforts.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))]
    : [];
  if (!current || !allowed.length || allowed.includes(current)) {
    return { adjusted: false, effort: current, previous: current };
  }
  const ranked = [...allowed].sort((a, b) => {
    const ia = EFFORT_RANK.indexOf(a);
    const ib = EFFORT_RANK.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  const curIdx = EFFORT_RANK.indexOf(current);
  let next = "";
  if (curIdx >= 0) {
    const lowerOrEqual = ranked.filter((e) => {
      const idx = EFFORT_RANK.indexOf(e);
      return idx >= 0 && idx <= curIdx;
    });
    if (lowerOrEqual.length) next = lowerOrEqual[lowerOrEqual.length - 1];
  }
  if (!next) {
    next = ranked.includes("high") ? "high" : (ranked.includes("medium") ? "medium" : ranked[ranked.length - 1]);
  }
  return { adjusted: Boolean(next && next !== current), effort: next || current, previous: current };
}

export function formatModelStatusSummary({
  notice = "",
  sessionTitle = "",
  sessionId = "",
  model = "",
  modelSource = "",
  modelFallbackText = "默认",
  effort = "",
  effortSource = "",
  effortFallbackText = "默认",
  efforts = [],
  provider = "",
  providerLabel = "",
  permissionLabel = "",
  permissionField = "权限模式",
  extraLines = [],
} = {}) {
  const cleanEfforts = Array.isArray(efforts)
    ? [...new Set(efforts.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))]
    : [];
  const effortSuffix = cleanEfforts.length
    ? ` · 可选：${cleanEfforts.map((e) => `\`${e}\``).join(" / ")}`
    : "";
  const modelText = model
    ? `\`${model}\`${modelSource ? `（${modelSource}）` : ""}`
    : modelFallbackText;
  const effortText = effort
    ? `\`${effort}\`${effortSource ? `（${effortSource}）` : ""}`
    : effortFallbackText;
  const providerDisplay = provider
    ? `\`${provider}\`${providerLabel && providerLabel !== provider ? `（${providerLabel}）` : ""}`
    : "`默认`";

  const lines = [];
  if (String(notice || "").trim()) {
    lines.push(`**${String(notice).trim()}**`);
  }
  lines.push(`当前会话：\`${String(sessionTitle || "未命名会话")}\` (${String(sessionId || "-")})`);
  lines.push(`模型：${modelText}`);
  lines.push(`思考强度：${effortText}${effortSuffix}`);
  lines.push("配置与可选档位不代表服务端已应用。");
  lines.push(`渠道：${providerDisplay}`);
  if (String(permissionLabel || "").trim()) {
    lines.push(`${permissionField}：${String(permissionLabel).trim()}`);
  }
  for (const extra of Array.isArray(extraLines) ? extraLines : []) {
    if (String(extra || "").trim()) lines.push(String(extra).trim());
  }
  return lines.join("\n");
}

export function formatCompactModelCatalog({
  sourceLabel = "",
  models = [],
  currentModel = "",
  extraVerifiedModels = [],
  warningNote = "",
} = {}) {
  const active = String(currentModel || "").trim();
  const list = Array.isArray(models) ? models.filter((m) => m && String(m.id || "").trim()) : [];
  const extras = Array.isArray(extraVerifiedModels)
    ? extraVerifiedModels.filter((m) => m && String(m.id || "").trim())
    : [];

  // Only show per-model effort annotations when models in the catalog genuinely
  // differ in their supported effort sets (avoids repeating identical 5-level text
  // across every single row in Claude/third-party catalogs).
  const effortSignatures = new Set(
    list.map((item) => (Array.isArray(item.efforts) ? item.efforts.map((e) => String(e).toLowerCase()).join("/") : "")),
  );
  const showPerModelEfforts = effortSignatures.size > 1;

  const formatRow = (item) => {
    const id = String(item.id || "").trim();
    const isCurrent = Boolean(item.current || (active && id === active));
    const prefix = isCurrent ? "● " : "  ";
    const namePart = item.name && item.name !== id ? ` · ${item.name}` : "";
    const effortPart = showPerModelEfforts && Array.isArray(item.efforts) && item.efforts.length
      ? `（强度：${item.efforts.join(" / ")}）`
      : "";
    const tierPart = Array.isArray(item.tiers) && item.tiers.length
      ? ` · 速度：${item.tiers.join(", ")}`
      : "";
    const marker = isCurrent ? " ← 当前" : (item.isDefault ? " ← 默认" : "");
    return `${prefix}\`${id}\`${namePart}${effortPart}${tierPart}${marker}`;
  };

  const detailLines = [];
  if (String(warningNote || "").trim()) {
    detailLines.push(`⚠️ ${String(warningNote).trim()}`);
  }
  if (String(sourceLabel || "").trim()) {
    detailLines.push(`来源：${String(sourceLabel).trim()}`);
  }
  if (extras.length) {
    if (detailLines.length) detailLines.push("");
    detailLines.push("**目录外实测通过**");
    for (const extra of extras) {
      const id = String(extra.id || "").trim();
      const isCurrent = Boolean(extra.current || (active && id === active));
      const prefix = isCurrent ? "● " : "  ";
      const marker = isCurrent ? " ← 当前" : "";
      const verifiedSuffix = extra.verifiedAt ? `（已实测）` : "";
      detailLines.push(`${prefix}\`${id}\`${verifiedSuffix}${marker}`);
    }
  }
  if (list.length) {
    if (detailLines.length) detailLines.push("");
    if (extras.length) detailLines.push(`**实时目录（共 ${list.length} 个）**`);
    for (const item of list) detailLines.push(formatRow(item));
  } else if (!extras.length) {
    detailLines.push("未返回可用模型");
  }

  const totalCount = list.length + extras.length;
  const metaParts = [`共 ${totalCount} 个`];
  if (extras.length) metaParts.push(`含 ${extras.length} 个目录外实测`);
  if (String(sourceLabel || "").trim()) metaParts.push(String(sourceLabel).trim());
  const collapsibleTitle = `📋 展开完整模型目录（${metaParts.join(" · ")}）`;

  return {
    totalCount,
    collapsibleTitle,
    detailMarkdown: detailLines.join("\n"),
  };
}

export function formatProviderStatusSummary({
  notice = "",
  sessionTitle = "",
  sessionId = "",
  provider = "",
  providerLabel = "",
  providerSource = "",
  model = "",
  effort = "",
  extraLines = [],
} = {}) {
  const lines = [];
  if (String(notice || "").trim()) {
    lines.push(`**${String(notice).trim()}**`);
  }
  lines.push(`当前会话：\`${String(sessionTitle || "未命名会话")}\` (${String(sessionId || "-")})`);
  const provName = providerLabel && providerLabel !== provider ? ` · ${providerLabel}` : "";
  const provSrc = providerSource ? `（${providerSource}）` : "";
  lines.push(`渠道：\`${String(provider || "默认")}\`${provName}${provSrc}`);
  if (model || effort) {
    const parts = [];
    if (model) parts.push(`模型：\`${model}\``);
    if (effort) parts.push(`思考强度：\`${effort}\``);
    lines.push(parts.join(" · "));
  }
  for (const extra of Array.isArray(extraLines) ? extraLines : []) {
    if (String(extra || "").trim()) lines.push(String(extra).trim());
  }
  return lines.join("\n");
}

export function formatCompactProviderCatalog({
  providers = [],
  activeProviderId = "",
  inlineThreshold = 6,
} = {}) {
  const active = String(activeProviderId || "").trim();
  const list = Array.isArray(providers) ? providers.filter((p) => p && String(p.id || "").trim()) : [];
  const rows = list.map((p) => {
    const id = String(p.id || "").trim();
    const isCurrent = Boolean(p.current || (active && id === active));
    const prefix = isCurrent ? "● " : "  ";
    const namePart = p.name && p.name !== id ? ` · ${p.name}` : "";
    const tagPart = p.tag ? ` · ${p.tag}` : "";
    const warningPart = p.warning ? ` ⚠️ ${p.warning}` : "";
    const marker = isCurrent ? " ← 当前" : "";
    return `${prefix}\`${id}\`${namePart}${tagPart}${warningPart}${marker}`;
  });
  const detailMarkdown = rows.join("\n") || "暂无可用渠道";
  if (list.length <= inlineThreshold) {
    return {
      totalCount: list.length,
      inlineMarkdown: rows.length ? `**可用渠道（共 ${list.length} 个）**\n${detailMarkdown}` : detailMarkdown,
      collapsibleTitle: "",
      collapsibleMarkdown: "",
      detailMarkdown,
    };
  }
  return {
    totalCount: list.length,
    inlineMarkdown: "",
    collapsibleTitle: `📋 展开全部渠道（共 ${list.length} 个）`,
    collapsibleMarkdown: detailMarkdown,
    detailMarkdown,
  };
}

export function combineFallbackMarkdown(summaryMd, detailMd = "", usageNote = "") {
  return [
    String(summaryMd || "").trim(),
    String(detailMd || "").trim(),
    String(usageNote || "").trim(),
  ].filter(Boolean).join("\n\n");
}
