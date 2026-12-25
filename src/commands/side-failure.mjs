import { classifyCodexFailure, errorText } from "../logging/errors.mjs";

// Only these fixed labels cross into a card or log. Provider errors may
// contain requests, document names, tool arguments, credentials or URLs.
const reasons = {
  native_turn_limit: "Claude Code 达到本轮执行次数上限。请先核对已有结果。",
  native_budget_limit: "Claude Code 达到本轮费用预算。请核对 CLI 的预算设置和已执行操作。",
  native_output_limit: "Claude Code 达到结构化输出重试上限。请核对输出要求和已有结果。",
  protocol: "CLI 返回的事件损坏或超过通信容量。请检查原生会话，核对已执行的操作后再决定是否重试。",
  native_question: "反重力还有未回答的原生问题，本轮没有可确认的方案。请核对原生提问和会话状态。",
  permission: "原生权限模式与所选设置不一致，请检查当前 CLI 支持的模式和系统沙箱。",
  config: "无法核对原有设置，请检查 Bot 和引擎配置的格式与读取权限。",
  fork_failed: "反重力未能复制原生会话记录，未提交问题。请稍后重新发起插问。",
  catalog: "Antigravity 未返回可用的模型列表。请用 /model refresh 刷新，核对所选模型后再提交。",
  capacity: "所选模型暂时没有空闲容量。可稍后再试，或主动选择其他模型。",
  workspace: "原生引擎无法确定工作区的请求路由。请核对工作区和账号绑定。",
  policy: "飞桥按本次请求的权限限制停止了工具调用。请核对是否处于只读模式或涉及未选附件。",
  approval_denied: "你已拒绝这次工具调用，插问未能完成。",
  approval_cancelled: "原生引擎已撤销这次工具审批。原请求码已失效。",
  approval_expired: "这次工具审批已过期，未授予权限。",
  approval_delivery: "工具审批请求未能送达，飞桥没有授予权限。请核对飞书连接。",
  approval_unsupported: "原生工具未提供仅允许本次的选项。飞桥没有代你授权后续调用。",
  transport_size: "附件编码后超过本机原生消息通道可构建的单条消息容量。未提交，请分批发送原件。",
  auth: "当前渠道的身份验证失败。请在客户端核对登录或渠道凭据。",
  denied: "引擎或渠道拒绝了这次操作。请核对当前账号的模型和工具权限。",
  key_file: "本次请求涉及受保护的系统密钥文件，已停止查阅。可提供去掉真实凭据的配置示例继续排查。",
  quota: "当前渠道报告额度不足。请查看额度或等待恢复。",
  rate: "请求过于频繁。请稍后再试。",
  timeout: "等待引擎响应超时。请先核对已有结果，再决定是否重试。",
  service: "上游服务暂时不可用。请稍后再试。",
  network: "与引擎或上游服务的连接中断。请核对连接和已有结果。",
  context: "对话或输入超过模型的上下文限制。请精简材料或压缩会话。",
  attachment: "附件已失效、无法读取或当前模型不支持。请核对附件和模型后重新提交。",
  model: "模型或渠道不可用，或与当前会话不一致。请检查所选模型和渠道。",
  history: "未能读取当前会话的记录。请确认记录仍可用。",
  fork_failed: "Antigravity 报告无法从当前记录创建独立分支。请稍后再发起插问，主任务不受影响。",
  fork_history_missing: "原生分支的来源记录缺失或不完整。请保留原件，可用 /fork summary 标题 仅承接近期文字。",
  empty: "引擎没有返回可显示的最终答案。请先核对已有结果。",
  no_history: "这条会话暂时没有可回顾的文字。",
  format: "原生接口报告输出格式错误。请核对当前渠道的结构化输出支持。",
  plan_changed: "原生会话、权限或方案已变化，未转入执行。请在当前会话核对。",
  plan_mode: "当前入口未能确认原生计划模式。请检查 CLI 版本、模式或渠道，飞桥没有改用普通消息。",
  unsupported: "当前引擎版本不支持这项操作。请检查版本和渠道能力。",
  environment: "独立会话的来源或权限校验未通过。请核对当前会话和引擎配置。",
  expired: "会话或输入已变化。请从当前会话重新打开。",
  delivery: "回复未能送达飞书。请先核对聊天记录，避免重复提交。",
  unknown: "未收到可识别的失败原因。请用下方编号核对本机日志，再决定是否重试。",
};

export function sideFailure(error, { expired, publishing } = {}) {
  if (expired) return "timeout";
  if (publishing) return "delivery";
  if (error?.code === "PLAN_CHANGED") return "plan_changed";
  if (error?.code === "PLAN_MODE") return "plan_mode";
  if (error?.code === "SIDE_INPUT") return "attachment";
  if (error?.code === "ATTACHMENT_TRANSPORT_SIZE") return "transport_size";
  if (error?.code === "SIDE_KEY_FILE") return "key_file";
  if (error?.code === "SIDE_POLICY") return "policy";
  if (error?.code === "SIDE_APPROVAL_DENIED") return "approval_denied";
  if (error?.code === "SIDE_APPROVAL_CANCELLED") return "approval_cancelled";
  if (error?.code === "SIDE_APPROVAL_EXPIRED") return "approval_expired";
  if (error?.code === "SIDE_APPROVAL_DELIVERY") return "approval_delivery";
  if (error?.code === "SIDE_APPROVAL_UNSUPPORTED") return "approval_unsupported";
  if (["NATIVE_FRAME_INVALID", "NATIVE_FRAME_LIMIT"].includes(error?.code || error?.cause?.code)) return "protocol";
  if (error?.code === "ANTIGRAVITY_WAITING_ANSWER") return "native_question";
  if (error?.code === "ANTIGRAVITY_MODE_MISMATCH" || error?.code === "CLAUDE_MODE_MISMATCH" || /auto mode is not available/i.test(error?.message || "")) return "permission";
  if (error?.code === "ANTIGRAVITY_FORK_FAILED") return "fork_failed";
  if (error?.code === "ANTIGRAVITY_MODEL_CATALOG") return "catalog";
  if (error?.code === "ANTIGRAVITY_MODEL_UNAVAILABLE") return "model";
  const detail = error?.cause || error;
  const known = classifyCodexFailure(detail).kind;
  if (["native_turn_limit", "native_budget_limit", "native_output_limit"].includes(known)) return known;
  if (known === "fork_history_missing" || known === "fork_failed") return known;
  if (["binding_unavailable", "native_writer_busy"].includes(known)) return "history";
  if (known === "native_config") return "config";
  if (known === "native_policy") return "permission";
  if (["session_mismatch", "ack_unknown"].includes(known)) return "protocol";
  const message = [errorText(detail, ""), errorText(error, ""), detail?.code, detail?.status, detail?.statusCode]
    .join(" ").slice(0, 8192);
  if (/RECAP_EMPTY/.test(message)) return "no_history";
  if (/output[_ ]schema|json_schema/i.test(message)) return "format";
  if (/^expired\b/.test(message)) return "expired";
  if (/context(?:[_ ]?window)?[_ ]?(?:limit|length|exceeded)|too many tokens|prompt is too long|上下文.*超/i.test(message)) return "context";
  if (/\b401\b|unauthorized|unauthenticated|invalid[_ ]api[_ ]key/i.test(message)) return "auth";
  if (/\b403\b|permissionDenied|forbidden|尝试调用.*工具|工具权限.*拒绝/i.test(message)) return "denied";
  if (known === "quota" || /quota|usage[_ ]?limit|insufficient[_ ]credits|额度不足/i.test(message)) return "quota";
  if (known === "capacity" || known === "network") return known;
  if (known === "provider_denied") return "denied";
  if (/\b429\b|rate[_ ]?limit|too many requests/i.test(message)) return "rate";
  if (/附件输入不可用|unsupported[_ ]image|invalid[_ ]image|image.*(?:not supported|exceed|too large)|does not support image/i.test(message)) return "attachment";
  if (/环境或来源|线程不匹配/i.test(message)) return "environment";
  if (/模型或渠道|model(?:[_ ]not[_ ]found|.*unsupported|.*not supported)|no such model/i.test(message)) return "model";
  if (/RECAP_UNSUPPORTED|method not found/i.test(message) || error?.code === -32601) return "unsupported";
  if (/thread not found|no (?:saved )?rollout|no conversation found|session not found/i.test(message)) return "history";
  if (/empty reply|未返回最终结论/.test(message)) return "empty";
  if (/ANTIGRAVITY_TIMEOUT|timed?[_ ]?out|超时/i.test(message)) return "timeout";
  const kind = new Map([
    ["mcp_policy", "permission"], ["ack_unknown", "protocol"], ["auth", "auth"], ["rate_limit", "rate"], ["quota", "quota"], ["upstream_http", "service"],
    ["timeout", "timeout"], ["upstream_timeout", "timeout"], ["stream_disconnect", "network"],
    ["model_unavailable", "model"], ["model_catalog", "catalog"], ["workspace_routing", "workspace"],
    ["provider_not_configured", "model"], ["model_provider_mismatch", "model"],
    ["missing_rollout", "history"], ["empty_completion", "empty"], ["provider_policy", "denied"],
  ]).get(known);
  return kind || (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EPIPE|已断开|disconnected|connection closed|ANTIGRAVITY_EXIT|控制通道已关闭|Antigravity 已退出/i.test(message) ? "network" : "unknown");
}

export function sideNotice(reason, field, ref, primary = false) {
  const route = primary ? "未提交确认执行，请先检查原会话中的规划进度。" : "本次未转为主会话消息。";
  field = field.replace(/，等待模型继续$/, "");
  return `${reasons[reason]}\n\n最后阶段为“${field}”。${route}\n诊断编号 ${ref}`;
}
