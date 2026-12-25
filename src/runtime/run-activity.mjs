const PHASE_LABELS = Object.freeze({
  initializing: "正在初始化 Codex",
  model_thinking: "等待模型响应",
  model_streaming: "正在接收模型响应",
  tool_running: "工具执行中",
  parallel_pending: "等待其余工具结果",
  waiting_model: "等待模型处理工具结果",
  compacting: "正在压缩上下文",
  recovering: "自动恢复中",
  reconnecting: "上游 API 重试中",
  finalizing: "正在生成最终结果",
  goal_waiting: "本轮已结束，等待目标继续推进",
  done: "已完成",
  error: "已失败",
  interrupted: "已停止",
});

export function createRunActivity(startedAt = Date.now()) {
  const timestamp = finiteTimestamp(startedAt) || Date.now();
  return {
    phase: "initializing",
    phaseStartedAt: timestamp,
    lastProgressAt: timestamp,
    lastCodexEventAt: 0,
    lastModelEventAt: 0,
    lastToolEventAt: 0,
    connection: "starting",
    retryAttempt: 0,
  };
}

export function markRunPhase(state, phase, options = {}, now = Date.now()) {
  const activity = ensureRunActivity(state, now);
  const timestamp = finiteTimestamp(now) || Date.now();
  if (phase && activity.phase !== phase) {
    activity.phase = phase;
    activity.phaseStartedAt = timestamp;
  }
  if (options.connection) activity.connection = options.connection;
  if (options.retryAttempt !== undefined) {
    activity.retryAttempt = Math.max(0, Number(options.retryAttempt) || 0);
  }
  if (options.progress !== false) activity.lastProgressAt = timestamp;
  return activity;
}

export function markCodexEvent(state, now = Date.now()) {
  const activity = ensureRunActivity(state, now);
  const timestamp = finiteTimestamp(now) || Date.now();
  activity.lastCodexEventAt = timestamp;
  if (activity.connection === "starting" || activity.connection === "disconnected") {
    activity.connection = "connected";
  }
  return activity;
}

export function markModelEvent(state, phase, now = Date.now()) {
  const activity = markRunPhase(state, phase, { progress: true, connection: "connected" }, now);
  activity.lastCodexEventAt = finiteTimestamp(now) || Date.now();
  activity.lastModelEventAt = activity.lastCodexEventAt;
  return activity;
}

export function markToolStarted(state, tool, now = Date.now()) {
  const timestamp = finiteTimestamp(now) || Date.now();
  const activity = markRunPhase(state, "tool_running", { progress: true, connection: "connected" }, timestamp);
  activity.lastCodexEventAt = timestamp;
  activity.lastModelEventAt = timestamp;
  activity.lastToolEventAt = timestamp;
  if (tool) {
    tool.startedAt = finiteTimestamp(tool.startedAt) || timestamp;
    tool.updatedAt = timestamp;
  }
  return activity;
}

export function markToolProgress(state, tool, now = Date.now()) {
  const timestamp = finiteTimestamp(now) || Date.now();
  const activity = markRunPhase(state, "tool_running", { progress: true, connection: "connected" }, timestamp);
  activity.lastCodexEventAt = timestamp;
  activity.lastToolEventAt = timestamp;
  if (tool) {
    tool.startedAt = finiteTimestamp(tool.startedAt) || timestamp;
    tool.updatedAt = timestamp;
    tool.lastOutputAt = timestamp;
  }
  return activity;
}

export function markToolCompleted(state, tool, now = Date.now()) {
  const timestamp = finiteTimestamp(now) || Date.now();
  const activity = markRunPhase(state, "waiting_model", { progress: true, connection: "connected" }, timestamp);
  activity.lastCodexEventAt = timestamp;
  activity.lastToolEventAt = timestamp;
  if (tool) {
    tool.startedAt = finiteTimestamp(tool.startedAt) || timestamp;
    tool.updatedAt = timestamp;
    tool.completedAt = timestamp;
  }
  return activity;
}

export function renderRunActivityMarkdown(state, now = Date.now(), formatToolName = toolDisplayName) {
  const view = runActivityView(state, now, formatToolName);
  const lines = [
    "**当前状态**",
    `运行状态：${view.healthLabel}`,
    `当前阶段：${view.phaseLabel}`,
  ];
  if (view.currentTool) lines.push(`当前工具：${view.currentTool}`);
  if (view.statusNote) lines.push(`状态提示：${view.statusNote}`);
  lines.push(`最近进展：${view.recentProgress}`);
  lines.push(`${state?.meta?.engine === 'antigravity' ? 'Antigravity' : state?.meta?.engine === 'claude' ? 'Claude Code' : 'Codex'} 连接：${view.connectionLabel}`);
  lines.push(`上游模型：${view.upstreamLabel}`);
  lines.push(`本阶段：${view.phaseElapsed} · 任务总时长：${view.totalElapsed}`);
  return lines.join("\n");
}

export function runActivityView(state, now = Date.now(), formatToolName = toolDisplayName) {
  const timestamp = finiteTimestamp(now) || Date.now();
  const activity = ensureRunActivity(state, timestamp);
  const tools = Array.isArray(state?.blocks)
    ? state.blocks.filter((block) => block?.kind === "tool" && block.tool).map((block) => block.tool)
    : [];
  const runningTools = tools.filter((tool) => tool.status === "running");
  const latestProgress = latestProgressEvent(tools, activity, formatToolName);
  const currentTool = latestProgress.tool?.status === "running" ? latestProgress.tool : null;
  const unresolvedTools = currentTool
    ? runningTools.filter((tool) => tool !== currentTool)
    : runningTools;
  const effectivePhase = currentTool
    ? "tool_running"
    : unresolvedTools.length && latestProgress.kind === "tool_completed"
      ? "parallel_pending"
      : activity.phase;
  const progressAt = finiteTimestamp(latestProgress.at)
    || finiteTimestamp(activity.lastProgressAt)
    || finiteTimestamp(state?.startedAt)
    || timestamp;
  const silenceMs = Math.max(0, timestamp - (progressAt || finiteTimestamp(state?.startedAt) || timestamp));
  const phaseStartedAt = currentTool
    ? finiteTimestamp(currentTool.startedAt)
    : effectivePhase === "parallel_pending"
      ? progressAt
      : finiteTimestamp(activity.phaseStartedAt);

  return {
    healthLabel: healthLabel(activity, silenceMs, effectivePhase),
    phaseLabel: effectivePhase === 'initializing' && state?.meta?.engine === 'claude'
      ? '正在初始化 Claude Code'
      : effectivePhase === 'initializing' && state?.meta?.engine === 'antigravity'
        ? '正在初始化 Antigravity'
        : PHASE_LABELS[effectivePhase] || "正在处理",
    currentTool: effectivePhase === "tool_running" ? formatToolName(currentTool) : "",
    statusNote: [
      unresolvedTools.length ? `${unresolvedTools.length} 个较早工具尚未收到结束状态` : '',
      effectivePhase === 'reconnecting'
        ? upstreamRetryNote(state.meta?.upstreamRetry, timestamp)
        : upstreamSilentNote(state.meta?.upstreamSilent, effectivePhase, silenceMs, timestamp),
    ].filter(Boolean).join('；'),
    recentProgress: latestProgress.text(timestamp),
    connectionLabel: connectionLabel(activity.connection),
    upstreamLabel: upstreamLabel(effectivePhase, activity),
    phaseElapsed: formatDurationShort(timestamp - phaseStartedAt),
    totalElapsed: formatDurationShort(timestamp - finiteTimestamp(state?.startedAt)),
    silenceMs,
    phase: effectivePhase,
  };
}

function upstreamRetryNote(retry, now) {
  if (!retry) return '';
  const waitSeconds = Math.max(0, Math.ceil((retry.at + retry.delayMs - now) / 1000));
  return `${retry.provider || '上游'}${retry.statusCode ? ` 返回 HTTP ${retry.statusCode}` : ' 请求失败'}`
    + `${retry.attempt ? `，第 ${retry.attempt}${retry.maxRetries ? `/${retry.maxRetries}` : ''} 次重试` : ''}`
    + (waitSeconds ? `，约 ${waitSeconds} 秒后重新请求` : '，正在重新请求');
}

function upstreamSilentNote(silentMeta, phase, silenceMs, now) {
  if (!['model_thinking', 'waiting_model'].includes(phase)) return '';
  const metaWaitMs = silentMeta
    ? Math.max(Number(silentMeta.silentMs) || 0, silentMeta.waitingSince ? Math.max(0, now - silentMeta.waitingSince) : 0)
    : 0;
  const waitMs = Math.max(silenceMs, metaWaitMs);
  if (!silentMeta && waitMs < 3 * 60_000) return '';
  return `上游已静默等待 ${formatDurationShort(waitMs)}（模型可能正在深度思考或响应缓慢，继续等待中；如需中止可发送 /stop）`;
}

export function appServerToolStatus(item, { completed = false } = {}) {
  const status = String(item?.status || "").trim().toLowerCase().replace(/[_ -]/g, "");
  if (item?.type === "subAgentActivity") {
    if (item.kind === "interrupted") return "cancelled";
    if (item.kind === "completed") return "done";
    if (["started", "interacted"].includes(item.kind)) return "running";
  }
  const exit = item?.exitCode ?? item?.exit_code;
  if (["cancelled", "canceled", "interrupted", "aborted"].includes(status)) return "cancelled";
  if (["failed", "failure", "declined", "denied", "error", "rejected", "timedout"].includes(status)
      || item?.error || item?.failure || item?.result?.isError === true || item?.result?.is_error === true
      || item?.is_error === true || item?.isError === true || item?.success === false
      || (exit != null && Number.isFinite(Number(exit)) && Number(exit) !== 0)) return "error";
  if (["completed", "done", "success", "succeeded", "finished"].includes(status)) return "done";
  // A terminal notification is evidence of completion for items without a
  // status (e.g. webSearch). An explicit, contradictory status is not.
  if (completed) return status ? "unconfirmed" : "done";
  return "running";
}

function ensureRunActivity(state, now) {
  if (!state.activity || typeof state.activity !== "object") {
    state.activity = createRunActivity(state.startedAt || now);
  }
  return state.activity;
}

function toolDisplayName(tool) {
  if (!tool) return "未知工具";
  const source = String(tool.source || "").trim();
  const name = String(tool.name || "").trim();
  if (source && name && source !== name) return `${source} · ${name}`;
  return source || name || "未知工具";
}

function latestProgressEvent(tools, activity, formatToolName) {
  const candidates = [];
  for (let index = 0; index < tools.length; index += 1) {
    const tool = tools[index];
    const step = index + 1;
    addProgressCandidate(candidates, tool.completedAt, 4, "tool_completed", tool, (now) => (
      `${agoText(now, tool.completedAt)} · 第 ${step} 步 · ${formatToolName(tool)} ${toolCompletionLabel(tool)}`
    ));
    addProgressCandidate(candidates, tool.lastOutputAt, 3, "tool_output", tool, (now) => (
      `${agoText(now, tool.lastOutputAt)} · 第 ${step} 步 · ${formatToolName(tool)} 有新输出`
    ));
    addProgressCandidate(candidates, tool.startedAt, 2, "tool_started", tool, (now) => (
      `${agoText(now, tool.startedAt)} · 第 ${step} 步 · ${formatToolName(tool)} 开始执行`
    ));
  }
  addProgressCandidate(candidates, activity.lastModelEventAt, 1, "model", null, (now) => (
    `${agoText(now, activity.lastModelEventAt)} · 收到模型事件`
  ));
  addProgressCandidate(candidates, activity.lastProgressAt, -1, "status", null, (now) => (
    `${agoText(now, activity.lastProgressAt)} · 任务已启动`
  ));
  return candidates.sort((left, right) => right.at - left.at || right.priority - left.priority)[0];
}

function addProgressCandidate(candidates, value, priority, kind, tool, text) {
  const at = finiteTimestamp(value);
  if (at) candidates.push({ at, priority, kind, tool, text });
}

function toolCompletionLabel(tool) {
  if (tool?.status === "failed" || tool?.status === "error") return "执行失败";
  if (tool?.status === "cancelled" || tool?.status === "canceled") return "已取消";
  return ["completed", "done"].includes(tool?.status) ? "执行完成" : "结果未确认";
}

function healthLabel(activity, silenceMs, phase) {
  if (activity.connection === "disconnected") return "连接中断";
  if (activity.phase === "recovering" || activity.phase === "reconnecting") return "恢复中";
  if (phase === "tool_running" || phase === "parallel_pending") {
    if (silenceMs >= 10 * 60_000) return "工具长时间无输出";
    if (silenceMs >= 2 * 60_000) return "工具暂无新输出";
    return "正常";
  }
  if (phase === "compacting") {
    return silenceMs >= 10 * 60_000 ? "压缩耗时较长" : "正常";
  }
  if (silenceMs >= 10 * 60_000) return "长时间无新事件";
  if (silenceMs >= 2 * 60_000) return "响应较慢";
  return "正常";
}

function connectionLabel(value) {
  if (value === "connected") return "正常";
  if (value === "disconnected") return "已断开";
  if (value === "recovering") return "恢复中";
  return "正在建立";
}

function upstreamLabel(phase, activity) {
  if (phase === "tool_running" || phase === "parallel_pending") return "等待工具结果";
  if (phase === "model_streaming") return "正在接收响应";
  if (phase === "compacting") return "正在压缩上下文";
  if (phase === "reconnecting") return `自动重试中${activity.retryAttempt ? `（第 ${activity.retryAttempt} 次）` : ""}`;
  if (phase === "recovering") return `等待断点续跑${activity.retryAttempt ? `（第 ${activity.retryAttempt} 次）` : ""}`;
  if (phase === "finalizing") return "本轮响应已完成";
  if (phase === "goal_waiting") return "等待下一轮开始";
  return "等待模型响应";
}

function agoText(now, value) {
  const elapsed = Math.max(0, finiteTimestamp(now) - finiteTimestamp(value));
  if (elapsed < 1000) return "刚刚";
  return `${formatDurationShort(elapsed)}前`;
}

function formatDurationShort(value) {
  const milliseconds = Math.max(0, Number(value) || 0);
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}小时${minutes}分${seconds}秒`;
  if (minutes) return `${minutes}分${seconds}秒`;
  return `${seconds}秒`;
}

function finiteTimestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
