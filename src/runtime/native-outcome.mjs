// A finished protocol exchange need not mean a completed answer. Keep the
// native body separate from the delivery label, even on text-only fallback.
export function stopNotice(reason) {
  switch (reason) {
    case "max_tokens": return "原生引擎达到本轮输出上限，回答可能不完整。";
    case "max_turn_requests": return "原生引擎达到本轮请求次数上限，任务可能未完成。";
    case "model_context_window_exceeded": return "原生引擎报告上下文已满，回答可能不完整。";
    case "pause_turn": return "原生引擎已暂停，尚未确认任务完成。";
    default: return "";
  }
}

export function completionLabel(state) {
  if (state?.inputStage === "refused") return "模型拒绝回答";
  if (state?.meta?.awaitingAnswer) return "等待答复";
  return state?.meta?.stopNotice ? "返回部分结果" : "已完成";
}

// These are local runner stops. They say nothing about account credits.
export function claudeLimitCode(result) {
  switch (result?.subtype) {
    case "error_max_turns": return "CLAUDE_MAX_TURNS";
    case "error_max_budget_usd": return "CLAUDE_MAX_BUDGET";
    case "error_max_structured_output_retries": return "CLAUDE_STRUCTURED_RETRIES";
  }
  switch (result?.terminal_reason) {
    case "max_turns": return "CLAUDE_MAX_TURNS";
    case "budget_exhausted": return "CLAUDE_MAX_BUDGET";
    case "structured_output_retry_exhausted": return "CLAUDE_STRUCTURED_RETRIES";
    default: return "";
  }
}

export function claudeStopNotice(result) {
  const stopped = stopNotice(result?.stop_reason);
  if (stopped || result?.stop_reason === "refusal") return stopped;
  const reason = result?.terminal_reason;
  if (reason === "background_requested") return "原生引擎请求转入后台，尚未确认任务完成。";
  if (reason === "tool_deferred") return "原生引擎延后了工具调用，尚未确认任务完成。";
  if (reason === "hook_stopped" || reason === "stop_hook_prevented") return "原生钩子停止了本轮，尚未确认任务完成。";
  if (reason === "aborted_streaming" || reason === "aborted_tools") return "原生引擎中断了本轮，返回内容可能不完整。";
  if (reason && reason !== "completed") return "原生引擎报告了其他结束原因，尚未确认任务完成。";
  if (!reason && result?.stop_reason && !["end_turn", "stop_sequence"].includes(result.stop_reason)) {
    return "原生结束原因未识别，尚未确认任务完成。";
  }
  return "";
}

export function claudeRerouteNotice(item) {
  const id = value => typeof value === "string" && /^[a-zA-Z0-9._:+/-]+$/u.test(value) ? value : "未提供模型 ID";
  return item.fallback
    ? "Claude 报告拒答后切换模型重试，原模型 " + id(item.original) + "，回退模型 " + id(item.fallback) + "。"
    : "Claude 报告模型 " + id(item.original) + " 拒绝回答，未切换模型。";
}
