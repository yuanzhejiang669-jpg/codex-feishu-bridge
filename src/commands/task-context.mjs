import { createHash } from "node:crypto";
import { SIDE_FORK_ACTION } from "../runtime/side-question.mjs";

const sideHelp = {
  codex: "Codex 插问从当前记录开临时对话。点最新回答的「继续插问」可沿用原会话，只加新附件。新发 /btw 另起一次。",
  claude: "Claude 插问不调用工具、不联网。点最新回答的「继续插问」可沿用文字或附件分支。新发 /btw 从主会话另问，最多参考最近 20 组插问。",
  antigravity: "反重力优先从受管会话开独立分支，工具可能单独请求授权。点「继续插问」可沿用分支，新发 /btw 另问。",
};

const recapHelp = {
  codex: "优先读取 Codex 近期原生对话，在隔离的临时会话回顾进度。",
  claude: "同渠道且有原生记录时，在临时分支调用 Claude Code /recap。",
  antigravity: "由 Antigravity 根据飞桥近期文字生成。",
};

export function taskHelp(engine) {
  return [
    "飞桥快捷操作（主人私聊）",
    "飞书卡片表单最多 1000 字。长文本可直接发到底部聊天框（不限字数）。飞桥不额外限字，实际以飞书和引擎为准。10 分钟内有效一次。",
    "持续目标、计划、追问、调整、插问、补充要求可先发图或文件，在对应清单核对、移除，再发文字或提交表单。文件解析和识图能力取决于引擎及模型。",
    "单独发附件可先核对。图文一起发会直接提交。发 `/queue files` 重看普通聊天的暂存附件，可逐份或整批移除。移除保留原消息和文件。",
    "有消息等待时，点「查看队列」或发 /queue 可逐条移除。新会话自动取名，/rename 可固定标题。",
    "`/actions` 更多操作 · `/usage` 用量与可读取的额度 · `/recap` 回顾最近进度",
    "回顾进度会标明来源。" + (recapHelp[engine] || ""),
    "`/plan 目标` 在当前会话规划 · `/plan full` 查看方案和确认动作 · `/plan adjust 修改意见` 只提交新要求 · `/plan cancel` 放弃确认。按提示使用 `/plan answer` 或 `/plan confirm`。",
    "`/btw 问题` 或 `/side 问题` 可以并行插问，每条单独消耗额度。点对应卡片取消。发送 `/btw cancel` 时，只有一条就停止该条，多条会列出编号，再发 `/btw cancel 编号` 指定要停止的插问。`/steer 要求` 追加到正在执行的主任务。",
    "规划会进入原会话。确认按钮只发送「确认执行」，不代替工具审批。若原生申请退出规划，批准后可能立即执行。回顾进度、通俗解释和代码审查仅处理所选文字或差异，不授予工作区操作权限。",
    "插问、计划、回顾、审查和解释各有进度及用时。取消计划不清除原生历史。要给主任务补文件，可点「补充要求」，在聊天框发文件，核对后点「追加要求」。",
    "插问有工具调用时，可展开步骤查看名称和状态。另开分支会重新提交清单中保留的附件。结果送达不明时，按提示发 /btw result 编号，30 分钟内可取回原回答。",
    "从主会话新开插问分支时，同一请求中先放操作名" + SIDE_FORK_ACTION + "，再放问题原文。沿用分支时只交新增内容。",
    sideHelp[engine] + " `/btw clear` 清除本会话的插问记忆。",
    "原生主会话无法继承时，插问不自动附加飞桥保存的主对话。请直接写明需要的背景。",
    "`/fork 标题` 或 `/branch 标题` 从当前会话创建对话分支（共用文件）· `/fork summary 标题` 仅承接近期文字 · `/resume 序号或ID` 切换",
    "`/del`、`/rm` 是 `/delete` 的别名。`/help` 列出飞桥入口，其他指令能否运行取决于引擎提供的接口。",
    "`/diff` 最近一次本会话变更 · `/diff 2 1` 第 2 项第 1 页 · `/diff git` 另查整个仓库的已跟踪改动",
    "`/diff explain` 解释 · `/review` 审查最近变更 · `/diff download` 下载。仅保存短时内存快照，重启失效。",
    ...(engine === "codex" ? ["代码审查优先使用 Codex 原生审查，仅提交本次可见变更片段。"] : []),
  ].join("\n");
}

export function sessionStamp(session, settings, { progress = true } = {}) {
  const s = session || {};
  // The first read of a new store can omit optional strings. Its second
  // read normalizes them to "". This does not change the chat or its owner.
  const identity = [s.id, s.engine, s.codexThreadId ?? "", s.claudeSessionId ?? "", s.antigravitySessionId ?? "",
    s.codexWorkspace ?? "", s.claudeWorkspace ?? "", s.antigravityWorkspace ?? "",
    settings.provider, settings.accountAlias, settings.model, settings.reasoning, settings.permissionMode, settings.serviceTier];
  if (settings.fullAccessScope) identity.push(settings.fullAccessScope);
  if (settings.ownerPlanExecution === true) identity.push("ownerPlanExecution");
  if (progress) identity.push(s.messages?.length, s.messages?.at(-1)?.at, s.messages?.at(-1)?.content, s.initialGoal ?? "");
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32);
}

// A fresh run can get its first engine id after the running card is visible.
// Accept that one transition only when the very same live job owns the new id.
// A different channel, work directory, existing id, or job still invalidates it.
export function liveSessionCheck(runtime, chat, session, stamp) {
  let expected = stamp(session, false);
  const engine = runtime.CONFIG.engine || "codex";
  const key = engine === "codex" ? "codexThreadId" : engine + "SessionId";
  const workspace = engine + "Workspace";
  const unbound = !session[key] && !session.pendingProviderHandoff;
  const job = runtime.activeCodexJobs?.get(chat);
  const starting = job?.messageId && job.sessionId === session.id && !session[key] && !session.pendingProviderHandoff
    && (!session.engine || session.engine === engine) ? {
      ref: new WeakRef(job), run: job.messageId, sessionId: session.id,
      initial: { engine: session.engine, [key]: session[key], [workspace]: session[workspace] },
    } : null;
  let bound = false;
  const matches = current => {
    const actual = stamp(current, false);
    if (actual === expected) return true;
    if (bound || !starting || !current?.[key] || current.id !== starting.sessionId ||
        current.engine !== engine || current.pendingProviderHandoff) return false;
    const active = runtime.activeCodexJobs.get(chat);
    if (!active || active !== starting.ref.deref() || active.messageId !== starting.run ||
        active.sessionId !== current.id || (active.threadId || active.client?.sessionId) !== current[key]) return false;
    if (current[workspace] !== starting.initial[workspace] &&
        (starting.initial[workspace] || current[workspace] !== runtime.CONFIG.workspace)) return false;
    if (stamp({ ...current, ...starting.initial }, false) !== expected) return false;
    bound = true;
    expected = actual;
    return true;
  };
  // A concurrent plan can be the first primary turn of an empty chat.
  // Accept only the transition already verified by that turn's binding.
  matches.firstPlanBinding = (from, to) => {
    if (unbound && !bound && expected === from) {
      expected = to;
      bound = true;
    }
  };
  return matches;
}

// Only a user-requested recap or summary may copy main messages. A side
// question needs a flag for its card, never a copy of the main transcript.
export function hasParentContext(session) {
  return Boolean(session.pendingProviderHandoff || session.messages?.some(item =>
    !item.awaitingAcceptance && (item.role === "user" || item.role === "assistant") && item.content));
}

export function recentText(session) {
  return (session.messages || []).filter(item => !item.awaitingAcceptance).slice(-12)
    .filter(item => ["assistant", "user"].includes(item.role) && item.content)
    .map(item => item.role + ": " + item.content).join("\n");
}

// A previously advanced card can lack a native cursor at the selected turn.
// Keep the latest input and the visible exchanges in separate data blocks.
// In particular do not serialize the linked list, which repeats its ancestors.
export function sideHistoryText(turns) {
  if (!turns?.length) return "";
  // ACP 1.6.4 concatenates adjacent text blocks without a separator.
  return "\n\n" + JSON.stringify({ previousSideExchanges: turns.map(({ question, answer }) => ({ question, answer })) });
}

// Explicit shortcut labels are also displayed in Feishu. A preview is an
// operation on supplied data, never an opportunity to define an agent role.
export function sidePrompt(kind, input, session, { inherited = false } = {}) {
  if (kind === "review" || kind === "explain") {
    const title = kind === "review" ? "代码审查" : "通俗解释";
    if (typeof input === "string") return [title, input].join("\n");
    const parts = [title, input.source, input.partial ? "以下为部分差异" : "本次差异", input.patch];
    if (kind === "review" && input.instructions) parts.push("本次用户审查要求", input.instructions);
    return parts.join("\n");
  }
  if (kind === "btw") return String(input ?? "");
  if (kind !== "recap") throw new Error("未知独立请求");
  const history = !inherited ? recentText(session) : "";
  return history ? ["回顾进度", "近期对话", history].join("\n") : "回顾进度";
}

export async function forkBinding(runtime, event, session, summary) {
  const { engine } = runtime.CONFIG;
  const selected = runtime.effectiveSessionSettings(session);
  const common = Object.fromEntries(["modelOverride", "reasoningOverride", "providerOverride", "openaiAccountOverride",
    "providerBundleOverride", "serviceTierOverride"].map(key => [key, session[key] || ""]));
  const history = recentText(session);
  let binding;
  if (summary) {
    if (!history) return null;
    binding = { pendingProviderHandoff: { fromProvider: selected.provider, toProvider: selected.provider,
      text: "原会话近期文字\n" + history,
      createdAt: Date.now(), sourceKind: "branch", messageCount: Math.min(session.messages.length, 12) } };
  } else if (engine === "codex" && session.codexThreadId) {
    binding = await runtime.forkCodexSession(session);
  } else if (engine === "antigravity" && session.antigravitySessionId) {
    binding = await runtime.antigravityBridge.forkSession(session, event);
  } else if (engine === "claude" && session.claudeSessionId) {
    binding = { claudeForkFrom: session.claudeSessionId, claudeForkProvider: selected.provider,
      claudeWorkspace: session.claudeWorkspace || runtime.CONFIG.workspace,
      claudeSessionHome: session.claudeSessionHome || runtime.CONFIG.claudeHome };
  }
  // Never inherit the parent's native ownership list, delete targets, pending
  // requests, approvals or ongoing goal. Claude forks on the first actual prompt.
  if (!binding) return null;
  return { ...common, ...binding, messages: (session.messages || []).filter(item => !item.awaitingAcceptance).slice(-12).map(({ role, at, content }) =>
    ({ role, at, content: String(content ?? "") })), userRenamed: true };
}

function resetAt(value) {
  if (!value) return "";
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  if (!Number.isFinite(date.getTime()) || date.getFullYear() < 2000) return "";
  return " · 重置 " + date.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（北京时间）";
}
function remaining(fraction) {
  return Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? `剩余 ${Math.round(fraction * 1000) / 10}%` : "";
}
export function usageText(session, selected, engine, limits, busy) {
  const usage = session.lastContextUsage || {};
  const token = session.lastTokenUsage?.total;
  const amount = n => Number.isFinite(n) ? n.toLocaleString("en-US") : "未知";
  const lines = [`**${engine} · ${busy ? "任务运行中" : "空闲"}**`,
    `模型 ${selected.model || "默认"} · 思考 ${selected.reasoning || "默认"}`,
    `上下文 ${amount(usage.usedTokens)} / ${amount(usage.contextWindow)} tokens`];
  if (token) lines.push(`最近上报 · 输入 ${amount(token.inputTokens)} · 输出 ${amount(token.outputTokens)} tokens`);
  const buckets = [];
  if (engine === "codex") {
    for (const key of ["primary", "secondary"]) {
      const win = limits?.rateLimits?.[key];
      if (win && Number.isFinite(win.usedPercent)) {
        const pct = remaining(1 - win.usedPercent / 100);
        if (pct) buckets.push(`${win.windowDurationMins ? win.windowDurationMins / 60 + " 小时" : "额度"} · ${pct}${resetAt(win.resetsAt)}`);
      }
    }
  } else if (engine === "claude" && limits?.info) {
    const info = limits.info;
    const pct = Number.isFinite(info.utilization) ? remaining(1 - info.utilization) : "";
    const status = { allowed: "可用", allowed_warning: "接近上限", rejected: "已达上限" }[info.status];
    if (pct || status) buckets.push(`最近一次额度通知 · ${pct || status}${resetAt(info.resetsAt)}`);
  } else if (engine === "antigravity") {
    for (const win of (limits?.groups || []).flatMap(g => g?.buckets || []).slice(0, 10)) {
      const key = [win?.name || win?.id, win?.window].filter(Boolean).join(" ");
      const pct = remaining(win?.remaining_fraction ?? win?.remainingFraction);
      if (pct && /^[\p{L}\d ._()/-]{1,100}$/u.test(key)) buckets.push(`${key} · ${pct}${resetAt(win.reset_time || win.resetTime)}`);
    }
  }
  lines.push(...(buckets.length ? buckets : ["当前渠道没有返回可核实的剩余额度。上下文占用不代表账号余额。"]));
  return lines.join("\n\n");
}
