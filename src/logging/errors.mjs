import { diagnosticField, redactDiagnostics as redactSecrets } from "./secret-values.mjs";

export function safeJson(value, replacer) {
  try {
    return JSON.stringify(value, replacer);
  } catch {
    return String(value);
  }
}

export function errorText(value, fallback = "Codex 运行失败") {
  return redactSecrets(formatError(value, fallback));
}

function formatError(value, fallback) {
  if (value instanceof Error) {
    return [value.message || fallback, value.data ? safeJson(value.data, diagnosticField) : ""].filter(Boolean).join("\n");
  }
  if (typeof value === "string") return value || fallback;
  if (!value || typeof value !== "object") return String(value || fallback);

  const parts = [];
  const message = value.message;
  if (typeof message === "string") parts.push(message);
  else if (message && typeof message === "object") parts.push(errorText(message, ""));

  const error = value.error;
  if (typeof error === "string") parts.push(error);
  else if (error && typeof error === "object") parts.push(errorText(error, ""));

  if (typeof value.additionalDetails === "string") parts.push(value.additionalDetails);
  if (value.codexErrorInfo) parts.push(`codexErrorInfo: ${safeJson(value.codexErrorInfo, diagnosticField)}`);
  if (value.threadId) parts.push(`threadId: ${value.threadId}`);
  if (value.turnId) parts.push(`turnId: ${value.turnId}`);
  if (value.willRetry !== undefined) parts.push(`willRetry: ${value.willRetry}`);

  const text = parts.filter(Boolean).join("\n");
  return text || safeJson(value, diagnosticField) || fallback;
}

export function normalizeFailure(value) {
  if (!value || typeof value !== "object") return null;
  const kind = String(value.kind || "").trim();
  if (!kind) return null;
  return {
    kind,
    label: redactSecrets(value.label || kind),
    recoverable: Boolean(value.recoverable),
    message: redactSecrets(value.message),
    suggestion: redactSecrets(value.suggestion),
    detail: redactSecrets(value.detail),
    at: Number(value.at) || Date.now(),
  };
}

export function bridgeTimeoutFailure(reason = "", timeoutType = "total") {
  const idle = timeoutType === "idle";
  return {
    kind: "timeout",
    label: "Bridge 超时",
    recoverable: false,
    message: idle
      ? "Bridge 等待 Codex 任务期间超过无进展时限。"
      : "Bridge 等待 Codex 任务超过总时长配置时限。",
    suggestion: idle
      ? "检查 Codex 是否卡住，或按任务特征调整无进展超时。"
      : "仅当任务确实需要更长总时长时调整总时长超时。",
    detail: String(reason || ""),
    at: Date.now(),
  };
}

export function bridgeTimeoutError(reason = "", timeoutType = "total") {
  return errorFromFailure(bridgeTimeoutFailure(reason, timeoutType));
}

export function shouldWaitForNativeRetry(_failure, willRetry) {
  // The CLI owns this in-flight turn. Waiting for its next event does not
  // authorize a bridge retry or a second submission (recoverable).
  return willRetry === true;
}

export function codexTurnFailure(turn) {
  if (!["failed", "interrupted", "cancelled", "canceled"].includes(turn?.status)) return null;
  if (turn.error) {
    const failure = classifyCodexFailure(turn.error);
    if (failure.kind !== "unknown") return failure;
  }
  const failed = turn.status === "failed";
  return { kind: failed ? "turn_failed" : "turn_interrupted", recoverable: false,
    label: failed ? "Codex 本轮失败" : "Codex 本轮中断",
    message: "原生引擎没有完成本次请求。此前的输出可能不完整。",
    suggestion: "请核对已经执行的操作，再决定是否继续。", detail: "", at: Date.now() };
}

export function nativeRetryExhaustedFailure(failure, willRetry) {
  const item = normalizeFailure(failure) || classifyCodexFailure(failure);
  if (item.kind !== "stream_disconnect" || willRetry !== false) return item;
  return {
    ...item,
    label: "Codex 响应流重连失败",
    message: "Codex 原生响应流已耗尽重连尝试，仍未恢复。",
    suggestion: "请核对原生会话和已经执行的操作。飞桥不会自动再次提交。",
  };
}

export function httpStatusFromText(text) {
  const value = String(text || "");
  const match = value.match(/httpStatusCode["']?\s*[:=]\s*(\d{3})/i)
    || value.match(/(?:API Error:|\bHTTP)\s*(\d{3})\b/i)
    || value.match(/(?:\(code\s*|request rejected\s*\()([45]\d{2})\)/i)
    || value.match(/\b(\d{3})\s+(?:Unauthorized|Too Many Requests|Forbidden|Payment Required)\b/i);
  return match ? Number(match[1]) : null;
}

// Stages come from the transport, never from a user's prompt or from guessing
// whether the model's prose looks like a refusal. Writes alone are not ACKs.
const claudeLimits = new Map([
  ["CLAUDE_MAX_TURNS", ["native_turn_limit", "Claude Code 已达到本轮执行次数上限"]],
  ["CLAUDE_MAX_BUDGET", ["native_budget_limit", "Claude Code 已达到本轮费用预算"]],
  ["CLAUDE_STRUCTURED_RETRIES", ["native_output_limit", "Claude Code 已达到结构化输出重试上限"]],
]);

export function inputReceipt(stage, error) {
  const cause = error?.cause || error;
  const code = error?.code || cause?.code;
  if (claudeLimits.has(code)) return "原生引擎已受理，达到本轮限制后停止。请先核对已执行的操作。";
  if (stage === "refused" || code === "MODEL_REFUSAL") return "原生引擎已收到输入，模型明确拒绝了本次请求。";
  if (stage === "delivery") {
    const msg = errorText(error, "");
    if (code === "FEISHU_RATE_LIMITED" || /\b(?:99991400|HTTP\s*429)\b/i.test(msg)) return "原生引擎已返回结果，飞书限制了发送频率。请稍后取回已有结果。";
    if (Number(code) === 230025 || /\b230025\b/.test(msg)) return "引擎已返回结果，飞书拒绝了超出大小限制的回复。";
    if (Number(code) === 230022 || /\b230022\b/.test(msg)) return "引擎已返回结果，飞书平台拒绝了这条回复。";
    return "引擎已返回结果，飞书未确认回复送达。";
  }
  if (stage === "local" || code === "SIDE_INPUT" || (stage === "sending" && ["ENOENT", "EACCES"].includes(code))) {
    return "飞桥在提交前停止，本次输入未发送到原生引擎。";
  }
  if (!stage) return "";
  const status = Number(error?.statusCode || cause?.statusCode || error?.status || cause?.status ||
    httpStatusFromText(error?.codexFailure?.detail || errorText(error, "")) || httpStatusFromText(errorText(cause, "")));
  if (status >= 400 && status < 600) {
    return "原生引擎已收到输入，上游 API " + (status < 500 ? "拒绝请求" : "返回错误") + "（HTTP " + status + "）。";
  }
  if (stage === "sending" && (error?.name === "AppServerRpcError" || [-32600, -32601, -32602].includes(error?.rpcCode ?? code) ||
      code === "ANTIGRAVITY_RPC_ERROR" || code === "CLAUDE_INPUT_REJECTED")) {
    return "原生 CLI 已收到提交并返回错误，未确认模型处理。";
  }
  if (stage === "accepted") return "原生引擎已受理输入，未确认本轮完成。";
  return "飞桥已尝试提交，尚未确认原生引擎是否收到，请先核对会话。";
}

export function classifyCodexFailure(value, fallback = "Codex 运行失败") {
  if (value?.codexFailure) return normalizeFailure(value.codexFailure);

  const detail = errorText(value, fallback);
  const lower = detail.toLowerCase();
  const errorCode = String(value?.code || value?.cause?.code || "").toUpperCase();
  const httpStatus = httpStatusFromText(detail) || Number(value?.statusCode || value?.status || value?.error?.statusCode) || null;
  const engineName = value?.engine === "antigravity" ? "Antigravity" : value?.engine === "claude" ? "Claude Code" : "Codex";
  const base = {
    kind: "unknown",
    label: "未知错误",
    recoverable: false,
    message: `${value?.engine === 'antigravity' ? 'Antigravity' : value?.engine === 'claude' ? 'Claude Code' : 'Codex'} 运行失败，但 Bridge 无法明确判断原因。`,
    suggestion: "查看日志中的原始错误；如果是偶发问题，可以手动重试。",
    detail,
    at: Date.now(),
  };

  if (claudeLimits.has(errorCode)) {
    const [kind, label] = claudeLimits.get(errorCode);
    return { ...base, kind, label, message: label + "，本轮未正常完成。",
      suggestion: "请先检查原生 CLI 的运行限制和已经完成的操作，再决定是否继续。" };
  }
  if (errorCode === "NATIVE_CONFIG_INVALID") {
    return { ...base, kind: "native_config", label: "无法读取已有配置", detail: "",
      message: "未能核对原有渠道、模型或原生设置。",
      suggestion: "请核对 JSON 格式和当前用户的读取权限，修复后再试。飞桥未使用空配置替代原设置。" };
  }
  if (errorCode === "EXEC_BINDING") {
    return { ...base, kind: "session_binding", label: "无法安全续接 Codex exec", detail: "",
      message: "未确认当前账号、渠道、工作目录和原线程一致，或已有写入者。未启动新的回合。",
      suggestion: "请核对当前会话、工作目录和渠道，等待活动任务结束后再继续。" };
  }
  if (errorCode === "NATIVE_MCP_POLICY") {
    return { ...base, kind: "mcp_policy", label: "无法确认 MCP 限制", detail: "",
      message: engineName + " 的原生工具配置与要求不兼容。飞桥已在提交前停止。",
      suggestion: "请检查原生 MCP 配置中的启用状态和工具范围。未修改你的配置或切换账号。" };
  }
  if (errorCode === "NATIVE_FRAME_INVALID" || errorCode === "NATIVE_FRAME_LIMIT") {
    const exceeded = errorCode === "NATIVE_FRAME_LIMIT";
    return { ...base, kind: exceeded ? "frame_limit" : "protocol_decode", label: "原生通信中断", detail: "",
      message: engineName + (exceeded ? " 的返回事件超过当前进程可接收的单行容量。" : " 的返回事件无法完整解码。"),
      suggestion: "先检查原生会话中的执行结果，避免重复提交。请核对 CLI 版本、通信日志和本地单行设置。" };
  }
  if (errorCode === "ANTIGRAVITY_RPC_ERROR" && !httpStatus && /failed to fork trajectory/i.test(detail)
      && !/\b(?:401|403|429|unauthenticated|quota|permission[_ ]denied)\b/i.test(detail)) {
    return { ...base, kind: "fork_failed", detail: "", label: "Antigravity 无法创建分支",
      message: "原生引擎未确认从当前记录派生出新会话。",
      suggestion: "请先查看源会话，稍后再手动发起分支。飞桥没有自动重试或改用其他账号。" };
  }
  if (errorCode === "ANTIGRAVITY_WAITING_ANSWER" ||
      (errorCode === "ANTIGRAVITY_RPC_ERROR" && /media attachments can't answer the agent's pending question/i.test(detail))) {
    return { ...base, kind: "native_question", label: "等待文字答复", detail: "",
      message: "反重力的原生提问只接收文字。本次输入没有作为答复使用。",
      suggestion: "请由原发送人在原会话回复文字。随后可另发所需附件，自动任务需另行核对。" };
  }
  if (errorCode === "ANTIGRAVITY_MODE_MISMATCH" || /auto mode is not available/i.test(detail)) {
    return { ...base, kind: "native_mode", label: "原生权限模式不可用", detail: "",
      message: "Antigravity 未采用所选权限模式，飞桥已停止提交。",
      suggestion: "请核对 /mode、系统沙箱和当前原生账号可用模式。" };
  }
  if (errorCode === "ANTIGRAVITY_MODEL_CATALOG") {
    return { ...base, kind: "model_catalog", label: "未取得可用模型列表", detail: "",
      message: "Antigravity 没有返回可用列表，无法确认当前模型。已保留模型、思考强度和渠道。",
      suggestion: "请先用 /model refresh 刷新列表。确认模型可用后再提交。" };
  }
  if (errorCode === "ANTIGRAVITY_MODEL_UNAVAILABLE" ||
      ((!httpStatus || [400, 404, 422].includes(httpStatus)) &&
        /\b(?:unknown model(?: id)?|invalid model id|model[_ ]not[_ ]found|no such model|unknown provider for model|model is not supported when using Codex)\b/i.test(detail))) {
    return { ...base, kind: "model_unavailable", label: "当前模型或思考强度不可用", detail: "",
      message: "原生引擎无法使用当前选择。飞桥没有切换模型或渠道。",
      suggestion: "请打开「模型列表」，核对当前渠道支持的模型与思考强度。" };
  }
  if (errorCode === "GOAL_INPUT_INCOMPLETE") {
    return { ...base, kind: "goal_input", label: "目标附件提交未完成", message: detail,
      suggestion: "请先用 /goal status 核对目标，并查看原生会话。核对前请勿重试或直接恢复目标。", detail: "" };
  }
  const goalLimit = /goal objective must be at most (\d+) characters/i.exec(detail);
  if (goalLimit && value?.method === "thread/goal/set" && [-32600, -32602].includes(value.code)) {
    return { ...base, kind: "goal_limit", label: "Codex 原生目标长度限制",
      message: "Codex CLI 已收到全文，但拒绝了这次目标设置。原生上限为 " + goalLimit[1] + " 个字符，本次目标未生效。",
      suggestion: "可按普通消息单次发送全文，或将全文保存到文件，再用较短的目标引用文件。飞桥不会自动重发。" };
  }
  if (errorCode === "MODEL_REFUSAL") {
    return { ...base, kind: "model_refusal", label: "模型拒绝回答",
      message: inputReceipt("refused"), suggestion: "", detail: "" };
  }

  const waitingForLogin = errorCode === "OPENAI_ACCOUNT_LOCK_TIMEOUT" || detail.includes("账号正在刷新或重新登录，请稍后重试");
  if (waitingForLogin || errorCode === "OPENAI_ACCOUNT_REFRESH_TIMEOUT") {
    const locked = waitingForLogin;
    return { ...base, kind: "timeout", label: locked ? "等待账号写入超时" : "账号刷新超时",
      message: locked ? "账号仍在刷新或登录，未完成本次操作。" : "原生 CLI 未在等待时间内返回刷新结果。",
      suggestion: "先核对原账号状态，再决定是否重试。当前错误不能确定登录已失效。", detail: "" };
  }
  if (errorCode === "OPENAI_ACCOUNT_AUTH" || /账号[^\n]*刷新失败|没有可保存的 ChatGPT 登录|无法确认 ChatGPT 账号身份|账号不存在或已移除|账号登录已变化|OpenAI 当前账号模型目录查询失败：HTTP 401/.test(detail)) {
    return { ...base, kind: "auth", label: "OpenAI 账号验证失败",
      message: "当前账号登录信息不可用或刷新失败。",
      suggestion: "请在 Bridge 客户端重新登录原账号，再重试这条消息。",
      detail: "未通过 OpenAI 账号验证。" };
  }

  if (errorCode === 'CLAUDE_UPSTREAM_TIMEOUT') {
    return { ...base, kind: 'upstream_timeout', label: '上游响应超时',
      message: 'Claude Code 等待上游响应超过连续无进展时限，本轮已结束。',
      suggestion: '原会话和工作区已保留。服务恢复后可继续；本轮不会无限等待或自动重放已执行的工具。' };
  }

  if (errorCode === 'CLAUDE_IDLE_TIMEOUT' || errorCode === 'CLAUDE_TOTAL_TIMEOUT' || errorCode === 'ANTIGRAVITY_TIMEOUT' || errorCode === 'ANTIGRAVITY_TOTAL_TIMEOUT') {
    const engineLabel = value?.engine === 'antigravity' ? 'Antigravity' : 'Claude Code';
    const isTotal = errorCode.endsWith('_TOTAL_TIMEOUT');
    return {
      ...base,
      kind: 'timeout',
      label: isTotal ? '任务运行总时长超时' : '长时间无进展已自动中止',
      message: detail || `${engineLabel} 长时间未收到新进展，本轮已自动中止。`,
      suggestion: isTotal ? '请检查 CODEX_FEISHU_CODEX_TIMEOUT_MS 和原生会话中的已有结果。' : '原会话和工作区已保留。可在桌面端“系统与诊断”调整或关闭空闲自动中止阈值后重试。',
    };
  }

  if (/already has an active writer/i.test(detail)) {
    return { ...base, kind: "native_writer_busy", label: "Codex 会话正在使用",
      message: "另一个原生进程仍持有此线程的写锁。",
      suggestion: "请回到持有写锁的会话，或等它释放后再继续。飞桥不会抢占写锁。" };
  }
  if (errorCode === "CODEX_BINDING_UNAVAILABLE") {
    return { ...base, kind: "binding_unavailable", label: "会话正在使用或已删除",
      message: "当前绑定无法继续写入。", suggestion: "请先等待原任务结束或核对原会话，飞桥未另建会话。" };
  }
  if (errorCode === "NATIVE_POLICY_UNKNOWN") {
    return { ...base, kind: "native_policy", label: "原生权限未确认",
      message: "未能核对原生引擎返回的沙箱或审批策略。", suggestion: "请核对当前 CLI 的模式和配置。" };
  }
  if (["CODEX_SESSION_MISMATCH", "CLAUDE_SESSION_MISMATCH", "ANTIGRAVITY_SESSION_MISMATCH"].includes(errorCode)) {
    return { ...base, kind: "session_mismatch", label: "原生会话不匹配",
      message: "未能确认返回的原生会话属于本次请求，已停止使用该连接。",
      suggestion: "请核对原生会话、账号与渠道，先检查已有操作再决定是否重试。" };
  }

  if (errorCode === "PLAN_CHANGED" || errorCode === "PLAN_MODE") {
    return { ...base, kind: "native_plan", label: "原生计划状态有变", detail: "",
      message: errorCode === "PLAN_CHANGED" ? "任务、会话、权限或最新方案与确认时不一致。" : "原生接口未确认计划模式。",
      suggestion: "请核对当前会话和已有进度，必要时重新规划。旧确认不能单独重试。" };
  }

  if (errorCode === "NATIVE_ACK_UNKNOWN") {
    return { ...base, kind: "ack_unknown", label: "原生回执不完整",
      message: "提交后未收到匹配的原生回合回执，任务可能仍在运行。",
      suggestion: "请先核对原会话和工具记录，飞桥未重发本次输入。" };
  }

  if (errorCode === 'ANTIGRAVITY_AUTH_401' || (value?.engine === 'antigravity' && (httpStatus === 401 || lower.includes('unauthenticated')))) {
    return {
      ...base,
      kind: 'auth',
      label: 'Antigravity 鉴权失败（HTTP 401）',
      message: value?.retried401
        ? 'Antigravity 官方登录凭证过期或失效（HTTP 401），Bridge 已重建进程自动重试一次但仍未通过。'
        : 'Antigravity 返回鉴权错误（HTTP 401），飞桥未自动重发。',
      suggestion: '请先核对已执行的操作，再检查当前渠道的账号或密钥。原会话已保留。',
    };
  }

  if (errorCode === 'ANTIGRAVITY_DESKTOP_BUSY' || /正在\s*Antigravity\s*客户端中运行/.test(detail)) {
    return { ...base, kind: 'desktop_busy', label: '客户端对话运行中',
      message: '该对话正在 Antigravity 桌面客户端中执行当前回合，暂不能同时从飞书续接。',
      suggestion: '请等待客户端本轮完成后重试，或先 /new 创建独立会话。' };
  }

  if (httpStatus === 403 || /\bpermission[_ ]denied\b/i.test(detail) && (value?.engine || value?.code === "ANTIGRAVITY_RPC_ERROR")) {
    return { ...base, kind: "provider_denied", label: engineName + " 拒绝了请求",
      message: "引擎或当前渠道未允许这次操作。", suggestion: "请核对当前账号、渠道和所选模型的访问权限。" };
  }
  if (/\b(?:serverOverloaded|model is at capacity)\b/i.test(detail) ||
      value?.error?.codexErrorInfo === "serverOverloaded" || value?.codexErrorInfo === "serverOverloaded") {
    return { ...base, kind: "capacity", label: "当前模型繁忙", message: "所选模型暂时没有空闲容量。",
      suggestion: "可稍后再试，或在模型列表中选择其他可用模型。飞桥不会自行切换。", detail: "" };
  }
  if (/\b(?:ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|unexpected EOF)\b|(?:^|:\s*)EOF\s*$/i.test(detail)) {
    return { ...base, kind: "network", label: engineName + " 连接异常",
      message: "与原生引擎或上游服务的连接中断。", suggestion: "请核对连接和已有结果，避免重复提交。", detail: "" };
  }
  if (httpStatus >= 500 && httpStatus <= 599) {
    return { ...base, kind: 'upstream_http', label: `上游服务异常（HTTP ${httpStatus}）`,
      message: `模型服务商返回 HTTP ${httpStatus}，本轮请求未能完成。`,
      suggestion: '原会话和工作区已保留。请在渠道恢复后继续；如果反复发生，需要服务商检查网关和后端。' };
  }

  if (/"type"\s*:\s*"upstream_error"|\bupstream_error\b|\bupstream\s+request\s+failed\b/i.test(detail)) {
    return {
      ...base,
      kind: 'upstream_http',
      label: '上游服务/中转异常',
      message: '模型服务商或第三方中转网关返回上游请求失败（非 Bridge 客户端故障）。',
      suggestion: '原会话和工作区已保留。可直接点击「重试」，或点「渠道列表」切换到官方账号/其他渠道后重试。',
    };
  }

  if (
    ["EACCES", "EBUSY", "EPERM"].includes(errorCode)
    || /\b(?:eacces|ebusy|eperm):/.test(lower)
  ) {
    return {
      ...base,
      kind: "local_io",
      label: "Bridge 本地文件占用",
      message: "Bridge 读写本地状态文件时被 Windows 暂时阻止。",
      suggestion: "这不是 Provider 错误，不应通过切换 service_tier 或重跑模型任务处理。",
    };
  }

  const structured = safeJson(value?.data || value?.codexErrorInfo || value?.cause?.data || "").toLowerCase();
  if (lower.includes("workspace routing discovery failed")) {
    return { ...base, kind: "workspace_routing", label: "工作区路由失败", detail: "",
      message: "原生引擎无法确定当前工作区的请求路由。", suggestion: "请核对当前工作区和账号绑定，确认已有结果后再试。" };
  }
  if (structured.includes("modelprovidermismatch") ||
      /cannot change this thread.s model provider.+on resume|this chat uses .+, but your current provider is /.test(lower)) {
    return { ...base, kind: "model_provider_mismatch", label: "Provider 与原生会话不匹配",
      message: "目标 Provider 与当前原生 thread 的 Provider 不同，不能直接恢复。",
      suggestion: "Bridge 需要从当前最新历史创建目标 Provider 的接续分支；原会话绑定与历史已保留，不自动重放任务。" };
  }
  if (/modelprovidernotfound|modelprovidernotconfigured/.test(structured) || /model provider.+(?:not found|not configured)|provider.+未(?:配置|在 config)/.test(lower)) {
    return { ...base, kind: "provider_not_configured", label: "Provider 未配置", message: "当前配置中找不到目标 Provider。",
      suggestion: "先添加或同步对应 Codex Home 的 Provider 定义；原会话已保留。" };
  }
  if (/providerpolicyconflict|modelproviderpolicy/.test(structured) || /(?:model provider|model_provider).+(?:not allowed|disallowed|policy|requirement)/.test(lower)) {
    return { ...base, kind: "provider_policy", label: "Provider 策略冲突", message: "目标 Provider 与当前运行策略不兼容。",
      suggestion: "检查 Provider 与组织策略配置；不会改用其他渠道或重跑任务。" };
  }
  if (structured.includes('cloudconfigtimeout') || lower.includes("cloud config") && /timed?\s*out|timeout|deadline/.test(lower)) {
    return {
      ...base,
      kind: "cloud_config",
      label: "Codex cloud config timeout",
      recoverable: false,
      message: "Codex cloud config 加载超时，当前无法开始这一轮。",
      suggestion: "这通常是临时服务或网络问题；Bridge 会保留原 thread 绑定，请稍后重试同一个会话。",
    };
  }

  if (lower.includes("failed to load configuration") || /toml parse error|invalid configuration/.test(lower)) {
    return { ...base, kind: "configuration", label: "Codex 配置错误", message: "Codex 无法加载当前配置。",
      suggestion: "查看具体配置错误并修正；原 thread 绑定保留，不自动重试任务。" };
  }
  if (errorCode === "PROVIDER_HANDOFF_UNCERTAIN") {
    return { ...base, kind: "provider_handoff_pending", label: "Provider 接续状态待核实",
      message: "接续请求未返回确定结果，原绑定仍然保留。", suggestion: "再次发送相同切换命令会核对已有分支，不会盲目创建新分支。" };
  }

  if (lower.includes("invalid paginated history lineage") || lower.includes("missing source rollout")) {
    return {
      ...base,
      kind: "fork_history_missing",
      label: "Codex 分支缺少来源记录",
      message: "原生分支依赖的历史记录缺失或不完整，当前分支无法续接。",
      suggestion: "请保留分支原件。可从备份恢复源会话，或在该分支发送 /fork summary 标题，仅用近期文字新建会话。",
      detail: "Codex 未能读取分支依赖的历史记录。",
    };
  }

  if (lower.includes("no rollout found for thread id")) {
    return {
      ...base,
      kind: "missing_rollout",
      label: "Codex 会话文件缺失",
      recoverable: false,
      message: "当前会话绑定的 Codex 原生 thread 已经找不到 rollout 文件，无法继续续接。",
      suggestion: "发送 /list 查看该会话状态；如果它显示异常，请用 /delete <序号> 清理坏绑定后重新发送普通消息创建新会话。",
    };
  }

  const isStreamDisconnect =
    structured.includes("responsestreamdisconnected")
    || structured.includes("responsesstreamdisconnected")
    || lower.includes("responsestreamdisconnected")
    || lower.includes("responsesstreamdisconnected")
    || lower.includes("stream disconnected before completion")
    || lower.includes("upstream response stream was interrupted")
    || lower.includes("response stream was interrupted")
    || lower.includes("transport error")
    || lower.includes("network error")
    || lower.includes("error decoding response body");

  const isExplicitUserStop =
    errorCode === "USER_STOP"
    || lower.includes("stopped by user")
    || lower.includes("已停止")
    || /\b(?:interrupted|cancelled|canceled)\s+by\s+user\b/.test(lower)
    || /\buser\s+(?:interrupted|cancelled|canceled|stopped)\b/.test(lower);

  if (isExplicitUserStop && !isStreamDisconnect && value?.willRetry !== true) {
    return { ...base, kind: "user_stop", label: "用户停止", message: "任务已被用户停止。", suggestion: "" };
  }

  if (
    lower.includes("does not support user-supplied input item ids")
    || lower.includes("user-supplied input item id")
    || /invalid\s+[`'"]?signature[`'"]?\s+in\s+[`'"]?thinking[`'"]?/i.test(detail)
    || /thinking\s+block.*invalid\s+signature|invalid\s+signature.*thinking/i.test(detail)
  ) {
    return {
      ...base,
      kind: "cross_provider_history_incompatible",
      label: "跨渠道历史格式不兼容",
      recoverable: true,
      message: "当前上游接口拒绝了旧渠道遗留的会话项 ID 或加密思考签名（HTTP 400）。",
      suggestion: "Bridge 会自动切到干净底层会话并注入纯文本上下文承接重试；若仍失败，可直接重发或 /new 开新会话。",
    };
  }

  if (
    httpStatus === 401
    || lower.includes("invalid_api_key")
    || lower.includes("invalid api key")
    || lower.includes("unauthorized")
    || lower.includes("not logged in")
    || lower.includes("authentication")
    || lower.includes("failed to authenticate")
    || lower.includes("oauth token expired")
  ) {
    return {
      ...base,
      kind: "auth",
      label: engineName + " 鉴权失败",
      message: engineName + " 登录或 API Key 鉴权失败。",
      suggestion: "请核对当前 CLI 的登录状态和所选渠道的凭据。",
    };
  }

  if (["INVALID_ARGUMENT", "INVALID_REQUEST_ERROR", "INVALID_PARAMS", "-32602"].includes(errorCode)
      || /\b(?:invalid[_ ](?:argument|parameter|request)|unsupported parameter|unexpected (?:field|argument)|unknown parameter)\b/i.test(detail)
      || /\bbudget[_ ]tokens\b.*(?:must be|invalid|unsupported)/i.test(detail)) {
    return { ...base, kind: "bad_request", label: engineName + " 参数错误",
      message: "上游拒绝了请求参数。", suggestion: "核对原生错误中的参数名、类型与允许值后再试。" };
  }

  if (
    lower.includes("insufficient_quota")
    || lower.includes("quota")
    || lower.includes("billing")
    || lower.includes("credit")
    || lower.includes("usage limit")
    || /\b(?:budget (?:exceeded|exhausted|depleted|limit)|(?:exceeded|exhausted) (?:the |your )?(?:spending )?budget)\b/i.test(detail)
  ) {
    return {
      ...base,
      kind: "quota",
      label: engineName + " 额度不足",
      message: engineName + " 额度、账单或预算限制导致任务停止。",
      suggestion: "这类失败不自动续跑；需要补充额度或调整账号限制后再继续。",
    };
  }

  if (httpStatus === 429 || lower.includes("rate limit") || lower.includes("rate_limit") || lower.includes("too many requests")) {
    return {
      ...base,
      kind: "rate_limit",
      label: engineName + " 限流",
      message: engineName + " 上游限流，当前不适合立即自动续跑。",
      suggestion: "稍后手动重试，或降低并发。",
    };
  }

  if (lower.includes("card update failed") || lower.includes("cardkit") || lower.includes("lark-cli failed")) {
    return {
      ...base,
      kind: "feishu_card",
      label: "飞书卡片更新失败",
      message: "Codex 可能仍在运行，但飞书动态卡片刷新失败。",
      suggestion: "这类问题应重试发卡或看日志，不应该重跑 Codex 任务。",
    };
  }

  if (isStreamDisconnect) {
    return {
      ...base,
      kind: "stream_disconnect",
      label: `${engineName} 流式连接断开`,
      recoverable: true,
      message: `${engineName} 原生输出流在完成前断开。`,
      suggestion: engineName === "Codex"
        ? "若 Codex 明确表示会重连，飞桥将等待原生处理。不会自动再次提交。"
        : "原会话和工作区已保留。这通常是上游网络或响应流闪断，稍后重试即可继续。",
    };
  }

  if (
    (lower.includes("stdout line exceeded") && lower.includes("bytes limit"))
    || lower.includes("单条事件超过上限")
    || lower.includes("单条事件过大")
  ) {
    return {
      ...base,
      kind: "app_server_line_limit",
      label: "单行事件输出超限",
      recoverable: false,
      message: "底层 Agent 返回的单行 JSON 事件超过安全内存上限，本轮已中止。",
      suggestion: "若当前历史会话或工具输出体积过大，可发送 /new 开启新会话后继续。",
    };
  }

  if (lower.includes("ended before turn completed") || lower.includes("app-server exited")) {
    return {
      ...base,
      kind: "app_server",
      label: "Codex app-server 提前结束",
      message: "Codex app-server 在 turn 完成前结束。",
      suggestion: "查看 app-server stderr；如果前面出现过断流，可尝试手动继续。",
    };
  }

  return base;
}

export function isNoGoalExistsError(value) {
  const lower = errorText(value, "").toLowerCase();
  return lower.includes("no goal exists")
    || lower.includes("goal does not exist")
    || lower.includes("no current goal");
}

export function failureDetailText(failure) {
  const item = normalizeFailure(failure) || classifyCodexFailure(failure);
  const parts = [
    `类型：${item.label}`,
    item.message,
    item.suggestion ? `建议：${item.suggestion}` : "",
    "",
    item.detail,
  ].filter((line) => line !== "");
  return parts.join("\n");
}

export function failureShortText(failure) {
  const item = normalizeFailure(failure) || classifyCodexFailure(failure);
  if (item.kind === "missing_rollout") {
    return [
      `${item.label}：${item.message}`,
      "",
      "这通常表示 /list 里的当前会话已经变成异常绑定：Bridge 还记着 threadId，但 Codex 原生 DB 或 rollout 文件已经不完整。",
      "处理方式：先发 /list 找到标记为异常的当前会话，再用 /delete <序号> 预览并 /confirm delete <序号> 清理；清理后重新发普通消息会创建新会话。",
    ].join("\n");
  }
  return item.suggestion ? `${item.label}：${item.message} ${item.suggestion}` : `${item.label}：${item.message}`;
}

export function errorFromFailure(failure) {
  const item = normalizeFailure(failure) || classifyCodexFailure(failure);
  const error = new Error(failureDetailText(item));
  error.codexFailure = item;
  return error;
}

export function emptyCompletionFailure({
  messageId = "",
  sessionId = "",
  threadId = "",
  turnId = "",
  durationMs = 0,
  tokens = "",
} = {}) {
  return {
    kind: "empty_completion",
    label: "Codex empty completion",
    recoverable: true,
    message: "Codex app-server completed the turn without any assistant output.",
    suggestion: "Bridge will clear this app-server thread and fall back to codex exec.",
    detail: [
      messageId ? `messageId: ${messageId}` : "",
      sessionId ? `sessionId: ${sessionId}` : "",
      threadId ? `threadId: ${threadId}` : "",
      turnId ? `turnId: ${turnId}` : "",
      durationMs ? `durationMs: ${durationMs}` : "",
      tokens ? `tokens: ${tokens}` : "",
    ].filter(Boolean).join("\n"),
    at: Date.now(),
  };
}

export function emptyCompletionError(context = {}) {
  return errorFromFailure(emptyCompletionFailure(context));
}
