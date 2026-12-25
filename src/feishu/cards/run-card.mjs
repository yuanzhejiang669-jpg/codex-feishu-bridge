import crypto from "node:crypto";
import { projectAnswer, rerouteNotice } from "../../codex/event-view.mjs";
import { completionLabel } from "../../runtime/native-outcome.mjs";
import { redactSecrets } from "../../logging/secret-values.mjs";
import { deliveryNotice, failedDeliveryStage } from "../../attachments/delivery.mjs";
import path from "node:path";
import {
  cardMarkdownContent,
  escapeInlineMarkdown,
  markdown,
  markdownElements,
  noteMd,
  truncateCardText,
  truncateCardTextByBytes,
  truncateWithOverflowByBytes,
  wrapCodeBlock,
} from "./primitives.mjs";
import { runCardButtonElements } from "./run-card-buttons.mjs";
import {
  appServerToolStatus,
  createRunActivity,
  markCodexEvent,
  markModelEvent,
  markRunPhase,
  markToolCompleted,
  markToolProgress,
  markToolStarted,
  renderRunActivityMarkdown,
} from "../../runtime/run-activity.mjs";
import {
  normalizeContextUsage,
  normalizeGoal,
} from "../../sessions/normalize.mjs";
import {
  classifyCodexFailure,
  errorText,
  failureDetailText,
  inputReceipt,
  nativeRetryExhaustedFailure,
  normalizeFailure,
  safeJson,
  shouldWaitForNativeRetry,
} from "../../logging/errors.mjs";

// Group progress is visible to multiple people. Keep the existing group-only
// safeguard separate from the unmodified owner conversation and tool input.
const groupSensitiveLine = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:Bearer\s+\S{8,}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,})|(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|password|secret|authorization|cookie)["']?\s*[:=]\s*\S|:\/\/[^/\s:]+:[^/\s@]+@/i;

// Protect the progress surface only. Do not mutate the native arguments or
// attempt to classify the owner's message, answer, or file contents.
function publicToolValue(value) {
  const text = String(value ?? "");
  if (redactSecrets(text) !== text || groupSensitiveLine.test(text) ||
      /(?:--?(?:password|token|secret|api[-_]?key)\s+|\b(?:token|passwd|auth|private[_-]?key)["']?\s*[:=]|data:[^,]+;base64,)/i.test(text)) return "";
  return text;
}

function goalStepLabel(step, event) {
  const text = String(step || "");
  const label = event?.chat_type === "group"
    ? text.split(/\r?\n/).map(line => groupSensitiveLine.test(line) ? "（已隐藏可能含凭据的内容）" : line).join(" ")
    : text;
  return truncateCardText(label.replace(/\s+/g, " "), 120);
}

export function createRunCardRenderer(deps = {}) {
  const {
    CONFIG,
    log,
    activeRuns,
    saveActiveRuns,
    larkJsonWithData,
    codexModelLabel,
  } = deps;

  const userTextFromContent = (...args) => deps.userTextFromContent(...args);
  const effectiveSessionSettings = (...args) => deps.effectiveSessionSettings(...args);
  const updateSessionTokenUsage = (...args) => deps.updateSessionTokenUsage(...args);
  const updateSessionThreadStatus = (...args) => deps.updateSessionThreadStatus(...args);
  const updateSessionGoal = (...args) => deps.updateSessionGoal(...args);
  const updateSessionFailure = (...args) => deps.updateSessionFailure(...args);
  const clearSessionFailure = (...args) => deps.clearSessionFailure(...args);
  const markSessionCompacted = (...args) => deps.markSessionCompacted(...args);
  const resultTextFromState = (...args) => deps.resultTextFromState(...args);
  const goalStatusLabel = (...args) => deps.goalStatusLabel(...args);
  const formatDuration = (...args) => deps.formatDuration(...args);
  const formatNumber = (...args) => deps.formatNumber(...args);
  const formatTime = (...args) => deps.formatTime(...args);

  function createRunState(session, event, userContent) {
    const settings = effectiveSessionSettings(session);
    const startedAt = Date.now();
    return {
      blocks: [],
      footer: "thinking",
      terminal: "running",
      inputStage: "local",
      startedAt,
      activity: createRunActivity(startedAt),
      session,
      event,
      userContent,
      retryable: Boolean(userContent),
      threadId: "",
      goalMode: false,
      goal: null,
      goalSteerCount: 0,
      errorMsg: "",
      failure: null,
      formulaRenderComplete: false,
      formulaRenderPromise: null,
      formulaSources: [],
      formulaRenderStats: null,
      meta: {
        engine: CONFIG?.engine || session.engine || 'codex',
        durationMs: undefined,
        inputTokens: undefined,
        outputTokens: undefined,
        model: settings.model || codexModelLabel,
        contextUsage: session.lastContextUsage || null,
        contextPeakUsage: session.lastContextPeakUsage || null,
        compactedAt: session.lastCompactedAt || null,
      },
    };
  }

  function appendRunText(state, text) {
    const content = String(text || "");
    if (!content) return false;
    const last = state.blocks[state.blocks.length - 1];
    if (last?.kind === "text" && last.streaming) {
      last.content += content;
    } else {
      state.blocks.push({ kind: "text", content, streaming: true });
    }
    state.footer = "streaming";
    return true;
  }

  function closeStreamingBlocks(state) {
    for (const block of state.blocks) {
      if (block.kind === "text") block.streaming = false;
    }
  }

  function ensureToolBlock(state, item) {
    if (!item?.id) return null;
    let block = state.blocks.find((entry) => entry.kind === "tool" && entry.tool.id === item.id);
    if (!block) {
      closeStreamingBlocks(state);
      block = {
        kind: "tool",
        tool: {
          id: item.id,
          source: toolSourceFromAppServerItem(item),
          name: toolNameFromAppServerItem(item),
          input: toolInputFromAppServerItem(item),
          output: "",
          status: "running",
        },
      };
      state.blocks.push(block);
    }
    return block;
  }

  function updateToolFromAppServerItem(state, item, { completed = false } = {}) {
    const block = ensureToolBlock(state, item);
    if (!block) return false;
    if (block.tool.completedAt && (!completed || block.tool.status !== "unconfirmed")) return false;
    if (item.type && (item.tool || !block.tool.name)) block.tool.name = toolNameFromAppServerItem(item);
    const input = toolInputFromAppServerItem(item);
    if (input) block.tool.input = input;
    block.tool.status = appServerToolStatus(item, { completed });
    if (item.type === "subAgentActivity") block.tool.statusOnly = true;
    if (block.tool.status === "running") markToolStarted(state, block.tool);
    else markToolCompleted(state, block.tool);
    const output = toolOutputFromAppServerItem(item);
    if (output) block.tool.output = output;
    state.footer = block.tool.status === "running" ? "tool_running" : "thinking";
    return true;
  }

  function appendToolOutputDelta(state, itemId, delta) {
    if (!itemId || !delta) return false;
    const block = state.blocks.find((entry) => entry.kind === "tool" && entry.tool.id === itemId);
    if (!block || block.tool.completedAt) return false;
    block.tool.output = `${block.tool.output || ""}${delta}`;
    state.footer = "tool_running";
    markToolProgress(state, block.tool);
    return true;
  }

  function reduceCodexJsonEvent(state, raw) {
    if (!raw || typeof raw !== "object") return false;
    const type = raw.type;
    markCodexEvent(state);

    if (type === "thread.started") {
      state.threadId = raw.thread_id || state.threadId;
      markRunPhase(state, "initializing", { connection: "connected" });
      return true;
    }

    if (type === "turn.started") {
      state.footer = "thinking";
      markModelEvent(state, "model_thinking");
      return true;
    }

    if (type === "item.started" || type === "item.completed") {
      const item = raw.item || {};
      if (["reasoning", "thinking", "redacted_thinking", "user_message", "hook_prompt"].includes(item.type)) return false;
      const completed = type === "item.completed";
      if (item.type === "agent_message") {
        if (!completed || typeof item.text !== "string") return false;
        if (item.id && state.blocks.some(b => b.kind === "text" && b.itemId === item.id)) return false;
        markModelEvent(state, "model_streaming");
        if (item.id) closeStreamingBlocks(state);
        const changed = appendRunText(state, item.text);
        if (changed && item.id) state.blocks.at(-1).itemId = item.id;
        return changed;
      }
      if (!item.type) return false;
      const existing = item.id && state.blocks.find(b => b.kind === "tool" && b.tool.id === item.id);
      if (existing?.tool.completedAt && (!completed || existing.tool.status !== "unconfirmed")) return false;
      const tool = existing?.tool || { id: item.id || crypto.randomUUID(), source: toolSourceFromItem(item),
        name: item.name || item.type, input: toolInputFromItem(item) };
      if (!existing) {
        closeStreamingBlocks(state);
        state.blocks.push({ kind: "tool", tool });
      } else if (item.name && tool.name === "tool") tool.name = item.name;
      tool.status = appServerToolStatus(item, { completed });
      if (tool.status === "running") {
        markToolStarted(state, tool);
        state.footer = "tool_running";
      } else {
        tool.output = toolOutputFromItem(item);
        markToolCompleted(state, tool);
        state.footer = "thinking";
      }
      return true;
    }

    if (type === "turn.completed") {
      closeStreamingBlocks(state);
      // Keep the card open until --output-last-message has been read. Codex can
      // emit turn.completed before the bridge has loaded the final answer file.
      state.footer = "streaming";
      state.meta.durationMs = Date.now() - state.startedAt;
      markModelEvent(state, "finalizing");
      if (raw.usage) {
        state.meta.inputTokens = raw.usage.input_tokens;
        state.meta.outputTokens = raw.usage.output_tokens;
      }
      return true;
    }

    if (type === "turn.failed" || type === "error") {
      closeStreamingBlocks(state);
      state.terminal = "error";
      state.footer = null;
      const engineName = state.meta?.engine === "antigravity" ? "Antigravity" : state.meta?.engine === "claude" ? "Claude Code" : "Codex";
      state.errorMsg = raw.message || raw.error || `${engineName} 运行失败`;
      state.meta.durationMs = Date.now() - state.startedAt;
      markRunPhase(state, "error", { connection: "connected" });
      return true;
    }

    return false;
  }

  function reduceAppServerEvent(state, raw) {
    if (!raw || typeof raw !== "object") return false;
    const method = raw.method;
    const params = raw.params || {};
    markCodexEvent(state);

    if (method === "model/rerouted") {
      state.meta.modelReroute = redactSecrets(rerouteNotice(params));
      state.meta.model = params.toModel || state.meta.model;
      return true;
    }
    // Output belongs to the original call. It is neither a second tool nor
    // a user-visible model message.
    if (params.item?.type === "functionCallOutput") return false;

    if (method === "thread/started") {
      state.threadId = params.thread?.id || state.threadId;
      markRunPhase(state, "initializing", { connection: "connected" });
      return true;
    }

    if (method === "thread/status/changed") {
      if (params.threadId) state.threadId = params.threadId;
      const statusType = params.status?.type;
      updateSessionThreadStatus(state.session, statusType || "");
      if (statusType === "active") state.footer = state.footer || "thinking";
      markRunPhase(state, state.activity?.phase || "initializing", {
        connection: statusType === "active" ? "connected" : undefined,
        progress: false,
      });
      return true;
    }

    if (method === "thread/goal/updated") {
      if (params.threadId) state.threadId = params.threadId;
      updateSessionGoal(state.session, params.goal || null);
      return true;
    }

    if (method === "thread/goal/cleared") {
      if (params.threadId) state.threadId = params.threadId;
      updateSessionGoal(state.session, null);
      return true;
    }

    if (method === "turn/started") {
      if (params.threadId) state.threadId = params.threadId;
      state.footer = "thinking";
      markModelEvent(state, "model_thinking");
      return true;
    }

    if (method === "item/started") {
      const item = params.item || {};
      if (item.type === "agentMessage") {
        state.footer = "streaming";
        markModelEvent(state, "model_streaming");
        return true;
      }
      if (item.type === "contextCompaction") {
        state.footer = "compacting";
        markModelEvent(state, "compacting");
        return true;
      }
      if (item.type === "userMessage" || item.type === "hookPrompt" || item.type === "reasoning") {
        state.footer = "thinking";
        markModelEvent(state, "model_thinking");
        return true;
      }
      return updateToolFromAppServerItem(state, item);
    }

    if (method === "item/completed") {
      const item = params.item || {};
      if (item.type === "agentMessage" && typeof item.text === "string") {
        closeStreamingBlocks(state);
        if (!projectAnswer(state, item, params.turnId)) return false;
        state.footer = "streaming";
        markModelEvent(state, "model_streaming");
        return true;
      }
      if (item.type === "contextCompaction") {
        if (item.error || ["failed", "interrupted", "cancelled"].includes(item.status)) {
          state.meta.compactionNotice = "原生引擎未完成压缩";
          state.footer = "thinking";
          return true;
        }
        delete state.meta.compactionNotice;
        markSessionCompacted(state.session);
        state.meta.compactedAt = state.session.lastCompactedAt;
        state.meta.contextUsage = null;
        state.footer = "thinking";
        markModelEvent(state, "model_thinking");
        return true;
      }
      if (item.type === "userMessage" || item.type === "hookPrompt" || item.type === "reasoning") {
        state.footer = "thinking";
        markModelEvent(state, "model_thinking");
        return true;
      }
      return updateToolFromAppServerItem(state, item, { completed: true });
    }

    if (method === "item/agentMessage/delta") {
      if (params.itemId && state.nativeAnswer?.seen.has(params.itemId)) return false;
      markModelEvent(state, "model_streaming");
      return appendRunText(state, params.delta || "");
    }

    if (
      method === "item/commandExecution/outputDelta"
      || method === "command/exec/outputDelta"
      || method === "process/outputDelta"
      || method === "item/fileChange/outputDelta"
    ) {
      return appendToolOutputDelta(state, params.itemId || params.processId, params.delta || "");
    }

    if (state.goalMode && method === "turn/plan/updated" && Array.isArray(params.plan)) {
      const current = params.plan.find(step => step?.status === "inProgress");
      state.goalPlan = {
        count: params.plan.length,
        completed: params.plan.filter(step => step?.status === "completed").length,
        current: goalStepLabel(current?.step, state.event),
      };
      markModelEvent(state, "model_thinking");
      return true;
    }

    if (method === "item/plan/delta") {
      return appendToolOutputDelta(state, params.itemId, params.delta || "");
    }

    if (method === "item/mcpToolCall/progress") {
      return appendToolOutputDelta(state, params.itemId, params.message ? `${params.message}\n` : "");
    }

    if (method === "thread/tokenUsage/updated") {
      const last = params.tokenUsage?.last || params.tokenUsage?.total || {};
      const total = params.tokenUsage?.total || {};
      state.meta.inputTokens = last.inputTokens;
      state.meta.outputTokens = last.outputTokens;
      state.meta.reasoningOutputTokens = last.reasoningOutputTokens;
      state.meta.totalTokens = total.totalTokens;
      updateSessionTokenUsage(state.session, params.tokenUsage);
      state.meta.contextUsage = state.session.lastContextUsage || null;
      state.meta.contextPeakUsage = state.session.lastContextPeakUsage || null;
      return true;
    }

    if (method === "thread/compacted") {
      markSessionCompacted(state.session);
      state.meta.compactedAt = state.session.lastCompactedAt;
      state.meta.contextUsage = null;
      state.meta.contextPeakUsage = null;
      state.footer = "thinking";
      markModelEvent(state, "model_thinking");
      return true;
    }

    if (method === "turn/completed") {
      closeStreamingBlocks(state);
      if (state.goalMode && state.goal?.status === "active") {
        state.footer = "thinking";
        markModelEvent(state, "goal_waiting");
        return true;
      }
      state.footer = "streaming";
      state.meta.durationMs = params.turn?.durationMs ?? Date.now() - state.startedAt;
      markModelEvent(state, "finalizing");
      return true;
    }

    if (method === "error") {
      const failure = nativeRetryExhaustedFailure(
        classifyCodexFailure(params, "Codex app-server 运行失败"),
        params.willRetry,
      );
      state.failure = failure;
      state.errorMsg = failureDetailText(failure);
      if (shouldWaitForNativeRetry(failure, params.willRetry)) {
        closeStreamingBlocks(state);
        state.footer = "reconnecting";
        state.meta.durationMs = Date.now() - state.startedAt;
        markRunPhase(state, "reconnecting", {
          connection: "recovering",
          retryAttempt: Number(state.activity?.retryAttempt || 0) + 1,
        });
        return true;
      }
      closeStreamingBlocks(state);
      state.terminal = "error";
      state.footer = null;
      updateSessionFailure(state.session, failure);
      state.meta.durationMs = Date.now() - state.startedAt;
      markRunPhase(state, "error", { connection: "connected" });
      return true;
    }

    return false;
  }

  function markRunError(state, error) {
    if (error && typeof error === "object" && !error.engine && state?.meta?.engine) {
      try { error.engine = state.meta.engine; } catch {}
    }
    const failure = classifyCodexFailure(error);
    state.attachmentStage = failedDeliveryStage(state.inputStage, error);
    if (state.inputStage && !["goal_limit", "goal_input", "model_refusal"].includes(failure.kind)) {
      const receipt = inputReceipt(state.inputStage, error);
      if (!failure.message.startsWith(receipt)) failure.message = receipt + " " + failure.message;
    }
    if (state.retryable && ["sending", "accepted", "refused"].includes(state.inputStage) && state.attachmentStage !== "rejected") {
      failure.suggestion = "重新提交会再次发送原输入，可能重复执行或计费。请先核对原会话。" + (failure.suggestion || "");
    }
    const disconnected = /app-server\s+(?:exited|ended before)|broken pipe|write after end/i.test(errorText(error));
    closeStreamingBlocks(state);
    state.terminal = "error";
    state.footer = null;
    state.failure = failure;
    state.errorMsg = failureDetailText(failure).slice(0, 1500);
    state.meta.durationMs = Date.now() - state.startedAt;
    updateSessionFailure(state.session, failure);
    markRunPhase(state, "error", {
      connection: disconnected ? "disconnected" : (state.activity?.connection || "connected"),
    });
    return state;
  }

  function markRunRecovering(state, failure, attempt) {
    closeStreamingBlocks(state);
    state.terminal = "running";
    state.footer = "recovering";
    state.failure = normalizeFailure(failure);
    state.errorMsg = failureDetailText(failure).slice(0, 1500);
    state.meta.durationMs = Date.now() - state.startedAt;
    state.meta.recoveryAttempt = attempt;
    markRunPhase(state, failure?.kind === "stream_disconnect" ? "recovering" : "reconnecting", {
      connection: "recovering",
      retryAttempt: attempt,
    });
    return state;
  }

  function markRunInterrupted(state) {
    closeStreamingBlocks(state);
    state.terminal = "interrupted";
    state.footer = null;
    state.meta.durationMs = Date.now() - state.startedAt;
    updateSessionFailure(state.session, {
      kind: "user_stop",
      label: "用户停止",
      recoverable: false,
      message: "任务已被用户停止。",
      suggestion: "",
      detail: "",
      at: Date.now(),
    });
    markRunPhase(state, "interrupted", { connection: "disconnected" });
    return state;
  }

  function ensureRunDone(state, finalText = "") {
    if (state.terminal === "error" || state.terminal === "interrupted") return state;
    const answer = String(finalText || "").trim();
    if (answer) {
      const tools = state.blocks.filter((block) => block.kind === "tool");
      state.blocks = [{ kind: "text", content: answer, streaming: false }, ...tools];
    } else if (state.blocks.length === 0) {
      appendRunText(state, state.meta.engine === 'antigravity' ? '(Antigravity 没有返回内容)' : state.meta.engine === 'claude' ? '(Claude 没有返回内容)' : '(Codex 没有返回内容)');
    }
    closeStreamingBlocks(state);
    state.terminal = "done";
    state.footer = null;
    state.meta.durationMs = Date.now() - state.startedAt;
    clearSessionFailure(state.session);
    markRunPhase(state, "done", { connection: "connected" });
    return state;
  }

  function renderRunCard(state) {
    const elements = [];
    const elapsed = formatDuration(Date.now() - state.startedAt);
    const goal = state.goalMode ? normalizeGoal(state.goal || state.session.lastGoal) : null;

    const owner = state.event?.chat_type === "p2p" && deps.isOwnerDm?.(state.event.chat_id, state.event);
    if (owner && state.meta.selection) elements.push(noteMd(escapeInlineMarkdown(state.meta.selection)));
    if (owner && CONFIG.debugCards) {
      elements.push(noteMd(`会话：${state.session.title} (${state.session.id})`));
      elements.push(noteMd(`工作区：${CONFIG.workspace}`));
      if (state.threadId) elements.push(noteMd(`Codex 线程：${state.threadId}`));
    }

    if (goal) {
      elements.push(markdown(goalRunHeaderMarkdown(state, goal, elapsed)));
    }

    if (state.meta.nativePolicy) elements.push(noteMd(escapeInlineMarkdown(state.meta.nativePolicy)));
    if (state.meta.stopNotice) elements.push(noteMd(state.meta.stopNotice));
    if (state.meta.approvalNotice) elements.push(noteMd(state.meta.approvalNotice));
    if (state.terminal === "running" && state.meta.pendingApiError) elements.push(noteMd(state.meta.pendingApiError));
    if (state.meta.modelReroute) elements.push(noteMd(escapeInlineMarkdown(state.meta.modelReroute)));
    if (state.attachmentDelivery) elements.push(noteMd(deliveryNotice(state.attachmentDelivery, state.attachmentStage || state.inputStage, state.fileReadNotice)));
    if (state.blocks.length === 0 && state.terminal === "running") {
      elements.push(markdown(state.goalMode
        ? "**正在推进目标**\n\nCodex goal 已进入运行态，后续普通消息会作为当前目标的补充指令处理。"
        : "**正在处理**\n\n我已经收到消息，正在整理回复。"));
    }

    const liveStatusElements = state.terminal === "running"
      ? [markdown(renderRunActivityMarkdown(state, Date.now(), displayToolName))]
      : [];
    const finalized = state.terminal !== "running";
    // A long goal may fill the card with output. Keep live status above it so
    // the card byte limit removes older detail before the current phase.
    if (state.goalMode && !finalized) elements.unshift(...liveStatusElements);
    const blocks = state.event?.chat_type === "group"
      ? state.blocks.map(b => b.kind === "tool" ? { ...b, tool: { ...b.tool, statusOnly: true } } : b)
      : state.blocks;
    elements.push(...renderRunBlocks(blocks, finalized, state.goalMode ? [] : liveStatusElements));
    if (finalized && state.formulaSources?.length) {
      elements.push(formulaSourcePanel(state.formulaSources));
    }

    if (state.terminal === "running") {
      if (state.pendingNativePrompts > 0) elements.push(noteMd("等待答复或审批 · " + state.pendingNativePrompts + " 项，请查看对应请求。"));
      const waiting = state.taskControls?.queueCount?.() || 0;
      elements.push(noteMd(renderFooterText(state.footer, elapsed, state.meta?.engine)
        + (waiting ? ` · 等待执行 ${waiting} 条` : "")));
    } else if (state.terminal === "interrupted") {
      elements.push(noteMd(`已停止 · ${elapsed}`));
    } else if (state.terminal === "error") {
      const failure = state.failure || classifyCodexFailure(state.errorMsg);
      elements.push(noteMd(`${failure.label} · ${elapsed}`));
      elements.push(markdown(`**${failure.message}**${failure.suggestion ? `\n\n${failure.suggestion}` : ""}`));
      if (state.errorMsg) elements.push(markdown(wrapCodeBlock(truncateCardText(state.errorMsg, 1500))));
    } else {
      if (state.inputStage === "refused") elements.push(noteMd(inputReceipt("refused")));
      elements.push(noteMd(renderDoneMeta(state)));
    }

    elements.push(...runCardButtonElements(state, CONFIG));
    state.cardOverflowText = "";
    return fitCardToByteBudget({
      schema: "2.0",
      config: {
        streaming_mode: state.terminal === "running",
        summary: { content: cardSummary(state) },
      },
      header: {
        title: { tag: "plain_text", content: cardTitle(state) },
        template: state.terminal === "error" ? "red" : state.terminal === "running" ? "blue" : "default",
      },
      body: { elements },
    }, Number(CONFIG?.maxCardJsonBytes || 28_000), {
      captureOverflow: state.terminal === "done",
      onOverflow: (overflow) => { state.cardOverflowText = overflow; },
    });
  }

  function renderSupersededCard(state) {
    const engine = state?.meta?.engine === "antigravity" ? "Antigravity" : state?.meta?.engine === "claude" ? "Claude Code" : "Codex";
    return {
      schema: "2.0",
      config: {
        streaming_mode: false,
        summary: { content: "完整回复已送达下方消息" },
      },
      header: {
        title: { tag: "plain_text", content: `${engine} 已送达` },
        template: "default",
      },
      body: {
        elements: [
          noteMd("完整回复已通过下方消息送达，此占位卡片已自动收起。"),
        ],
      },
    };
  }

  function fitCardToByteBudget(card, maxBytes = 28_000, { captureOverflow = false, onOverflow = null } = {}) {
    const budget = Math.max(4096, Number(maxBytes || 28_000));
    if (Buffer.byteLength(JSON.stringify(card), "utf8") <= budget) return card;

    const elements = Array.isArray(card?.body?.elements) ? card.body.elements : [];

    // Phase 1: shrink secondary collapsible panels (tool details / latex source) first
    for (const element of elements) {
      if (element?.tag !== "collapsible_panel" || !Array.isArray(element.elements)) continue;
      for (const child of element.elements) {
        if (child?.tag === "markdown" && typeof child.content === "string" && Buffer.byteLength(child.content, "utf8") > 900) {
          child.content = cardMarkdownContent(truncateCardTextByBytes(child.content, 800));
        }
      }
      if (Buffer.byteLength(JSON.stringify(card), "utf8") <= budget) return card;
    }

    // Phase 2: drop excess non-summary collapsible panels if still over budget
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      if (elements[index]?.tag === "collapsible_panel") {
        const title = elements[index]?.header?.title?.content || "";
        if (!title.includes("步骤已完成") && !title.includes("步骤已记录")) {
          elements.splice(index, 1);
          if (Buffer.byteLength(JSON.stringify(card), "utf8") <= budget) return card;
        }
      }
    }

    // Phase 3: trim body markdown elements in document order while capturing any overflow tail for continuation
    const overflowParts = [];
    const suffix = captureOverflow
      ? "\n\n...(当前卡片已达体积上限，剩余内容续发在下方)"
      : "\n\n...(内容过长已截断)";

    const bodyMdIndices = [];
    for (let idx = 0; idx < elements.length; idx += 1) {
      const element = elements[idx];
      if (element?.tag === "markdown" && element.text_size !== "notation" && typeof element.content === "string") {
        bodyMdIndices.push(idx);
      }
    }

    // Drop trailing body markdown segments first if multiple segments exist (e.g. multi-table split)
    while (bodyMdIndices.length > 1 && Buffer.byteLength(JSON.stringify(card), "utf8") > budget) {
      const lastIdx = bodyMdIndices.pop();
      const [removed] = elements.splice(lastIdx, 1);
      if (captureOverflow && removed?.content?.trim()) {
        overflowParts.unshift(removed.content.trim());
      }
    }

    // Shrink remaining body markdown element(s) cleanly with fence closure + overflow capture,
    // verifying actual JSON-serialized card bytes (including JSON escaping expansion) after each cut.
    const shrinkElementToFit = (element, elementIndex) => {
      const original = element.content;
      const origBytes = Buffer.byteLength(original, "utf8");
      let currentTotal = Buffer.byteLength(JSON.stringify(card), "utf8");
      if (currentTotal <= budget) return "";
      let targetElemBytes = Math.max(96, origBytes - (currentTotal - budget) - 128);
      let lastOverflow = "";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const cut = truncateWithOverflowByBytes(original, targetElemBytes, suffix);
        element.content = cardMarkdownContent(cut.text);
        lastOverflow = cut.overflow || "";
        currentTotal = Buffer.byteLength(JSON.stringify(card), "utf8");
        if (currentTotal <= budget) break;
        const stillOver = currentTotal - budget;
        const nextTarget = Math.max(96, targetElemBytes - Math.max(128, stillOver + 64));
        if (nextTarget >= targetElemBytes) break;
        targetElemBytes = nextTarget;
      }
      if (elementIndex === 0 && Buffer.byteLength(JSON.stringify(card), "utf8") > budget && element.content !== suffix.trim()) {
        element.content = suffix.trim();
        lastOverflow = original;
      }
      return lastOverflow;
    };

    for (let i = bodyMdIndices.length - 1; i >= 0; i -= 1) {
      const element = elements[bodyMdIndices[i]];
      if (Buffer.byteLength(JSON.stringify(card), "utf8") <= budget) break;
      const overflow = shrinkElementToFit(element, i);
      if (captureOverflow && overflow) {
        overflowParts.unshift(overflow);
      }
    }

    // If trailing segments were dropped without modifying the last kept segment, append a clear pointer note
    // and re-verify the 28KB budget so the pointer note itself never pushes the card over budget.
    if (captureOverflow && overflowParts.length > 0 && bodyMdIndices.length > 0) {
      const lastKeptPos = bodyMdIndices.length - 1;
      const lastKept = elements[bodyMdIndices[lastKeptPos]];
      if (lastKept && !lastKept.content.includes("剩余内容续发在下方")) {
        const beforeSuffix = lastKept.content;
        lastKept.content = `${beforeSuffix}${suffix}`;
        if (Buffer.byteLength(JSON.stringify(card), "utf8") > budget) {
          lastKept.content = beforeSuffix;
          const extraOverflow = shrinkElementToFit(lastKept, lastKeptPos);
          if (extraOverflow) overflowParts.unshift(extraOverflow);
        }
      }
      onOverflow?.(overflowParts.join("\n\n"));
    }

    return card;
  }

  function goalRunHeaderMarkdown(state, goal, elapsed) {
    const parts = [`运行：${elapsed}`];
    if (state.goalTurnCount) parts.push(`本次第 ${state.goalTurnCount} 轮`);
    if (goal.tokensUsed) parts.push(`已用 ${formatNumber(goal.tokensUsed)} tokens`);
    if (goal.tokenBudget) parts.push(`预算 ${formatNumber(goal.tokenBudget)} tokens`);
    if (state.goalSteerCount) parts.push(`补充指令 ${formatNumber(state.goalSteerCount)} 条`);
    const plan = state.terminal === "running" && state.goalPlan;
    return [
      `**持续执行 · ${goalStatusLabel(goal.status)}**`,
      ...(plan?.count ? [`计划进度 ${plan.completed}/${plan.count}` +
        (plan.current ? ` · 正在做 ${escapeInlineMarkdown(plan.current)}` : "")] : []),
      "",
      truncateCardText(goal.objective, 800),
      "",
      parts.join(" · "),
      "操作：/goal pause · /goal resume · /goal clear · /stop",
    ].join("\n");
  }

  function staleCardUpdateSequence(record) {
    const recorded = Math.floor(Number(record?.sequence || 0));
    const epochSeconds = Math.floor(Date.now() / 1000);
    return Math.max(1, recorded + 1, epochSeconds);
  }

  function renderStaleRunCard(record) {
    const startedAt = Number(record?.startedAt || 0);
    const updatedAt = Number(record?.updatedAt || 0);
    return {
      schema: "2.0",
      config: {
        streaming_mode: false,
        summary: { content: "Bridge 已重启，上一轮状态已失效" },
      },
      header: {
        title: { tag: "plain_text", content: "Bridge 已重启" },
        template: "red",
      },
      body: {
        elements: [
          markdown(`**上一轮 ${CONFIG.engine === 'antigravity' ? 'Antigravity' : CONFIG.engine === 'claude' ? 'Claude Code' : 'Codex'} 任务状态已丢失**\n\nBridge 启动时发现这张卡片仍处于运行状态，但原进程已经不在当前 Bridge 内。为避免误判为仍在执行，已将它标记为中断。`),
          noteMd(`原始消息：${record?.messageId || ""}`),
          noteMd(`会话：${record?.sessionId || ""}`),
          startedAt ? noteMd(`开始时间：${formatTime(startedAt)}`) : null,
          updatedAt ? noteMd(`最后记录：${formatTime(updatedAt)}`) : null,
        ].filter(Boolean),
      },
    };
  }

  async function updateCardById(cardId, card, { sequence } = {}) {
    if (!cardId) return false;
    const nextSequence = Math.max(1, Math.floor(Number(sequence || 0)));
    await larkJsonWithData([
      "api",
      "PUT",
      `/open-apis/cardkit/v1/cards/${cardId}`,
      "--as",
      "bot",
    ], { card: { type: "card_json", data: JSON.stringify(card) }, sequence: nextSequence }, { timeoutMs: 60_000, attempts: 2 });
    return true;
  }

  async function repairStaleActiveRunsOnStartup() {
    const entries = Object.values(activeRuns.runs || {});
    if (!entries.length) return;
    log("INFO", "repairing stale active runs", { count: entries.length });
    let repaired = 0;
    const remaining = {};
    for (const record of entries) {
      try {
        if (record?.cardId) {
          await updateCardById(record.cardId, renderStaleRunCard(record), {
            sequence: staleCardUpdateSequence(record),
          });
        }
        repaired += 1;
      } catch (error) {
        const key = String(record?.messageId || "").trim();
        if (key) {
          remaining[key] = {
            ...record,
            repairAttempts: Number(record?.repairAttempts || 0) + 1,
            lastRepairAt: Date.now(),
            lastRepairError: String(error.message || error).slice(0, 1000),
          };
        }
        log("WARN", "stale active run card update failed", {
          messageId: record?.messageId || "",
          cardId: record?.cardId || "",
          error: String(error.message || error).slice(0, 1000),
        });
      }
    }
    activeRuns.runs = remaining;
    saveActiveRuns();
    log("INFO", "stale active runs repaired", { repaired, remaining: Object.keys(remaining).length });
  }

  function renderRunBlocks(blocks, finalized, beforeFirstTool = []) {
    if (finalized && !CONFIG.debugCards) {
      const elements = [];
      const tools = [];
      for (const block of blocks) {
        if (block.kind === "tool") {
          tools.push(block.tool);
        } else if (block.kind === "formula_image") {
          elements.push(formulaImageElement(block));
        } else if (block.content.trim()) {
          elements.push(...markdownElements(block.content, { streaming: false }));
        }
      }
      if ((CONFIG.debugCards || CONFIG.showFinalSteps) && tools.length > 0) {
        elements.push(...renderToolGroup(tools, true));
      }
      return elements;
    }

    const elements = [];
    let toolBuffer = [];
    let statusInserted = false;
    const flushTools = () => {
      if (toolBuffer.length > 0) {
        if (!statusInserted) {
          elements.push(...beforeFirstTool);
          statusInserted = true;
        }
        elements.push(...renderToolGroup(toolBuffer, finalized));
        toolBuffer = [];
      }
    };

    for (const block of blocks) {
      if (block.kind === "tool") {
        toolBuffer.push(block.tool);
        continue;
      }
      flushTools();
      if (block.kind === "formula_image") {
        elements.push(formulaImageElement(block));
        continue;
      }
      if (block.content.trim()) {
        const body = finalized ? block.content : truncateCardText(block.content, 18_000);
        elements.push(...markdownElements(body, { streaming: !finalized }));
      }
    }
    flushTools();
    if (!statusInserted) elements.push(...beforeFirstTool);
    return elements;
  }

  function formulaImageElement(block) {
    return {
      tag: "img",
      img_key: block.imgKey,
      alt: { tag: "plain_text", content: block.alt || "数学公式" },
      title: { tag: "plain_text", content: block.title || "公式" },
      scale_type: "fit_horizontal",
      corner_radius: "8px",
      preview: true,
      margin: "0px 0px 8px 0px",
    };
  }

  function formulaSourcePanel(sources) {
    const body = [...new Set(sources.map((source) => String(source || "").trim()).filter(Boolean))]
      .map((source, index) => `${index + 1}. ${source}`)
      .join("\n\n");
    return {
      tag: "collapsible_panel",
      expanded: false,
      background_color: "grey-50",
      border: { color: "blue-100", corner_radius: "8px" },
      padding: "8px",
      header: {
        title: { tag: "plain_text", content: "查看可复制的 LaTeX 源码" },
        width: "fill",
        icon: {
          tag: "standard_icon",
          token: "code_outlined",
          color: "blue",
          size: "16px",
        },
        icon_position: "left",
      },
      elements: [{
        tag: "markdown",
        content: cardMarkdownContent(wrapCodeBlock(truncateCardText(body, 8000), "latex")),
        text_size: "notation",
      }],
    };
  }

  function renderToolGroup(tools, finalized) {
    const shown = CONFIG.debugCards ? tools : tools.filter(shouldShowToolInCard);
    const visibleTools = finalized ? shown.map(tool => tool.status === "running" && !tool.unconfirmed
      ? { ...tool, unconfirmed: true } : tool) : shown;
    if (visibleTools.length === 0) return [];
    if (CONFIG.debugCards) {
      const capped = visibleTools.length > 20 ? visibleTools.slice(-20) : visibleTools;
      return capped.map((tool) => toolCardPanel(tool, tool.status === "running" || tool.status === "error"));
    }
    if (finalized) {
      return [toolSummaryPanel(visibleTools, true)];
    }
    const prior = visibleTools.slice(0, -1);
    const latest = visibleTools[visibleTools.length - 1];
    const elements = [];
    if (prior.length > 0) elements.push(toolSummaryPanel(prior, false, {
      total: visibleTools.length,
      followedByLatest: Boolean(latest),
    }));
    if (latest) elements.push(toolCardPanel(latest, true));
    return elements;
  }

  function toolSummaryPanel(tools, finalized, options = {}) {
    const counts = toolStatusCounts(tools);
    const total = Number.isFinite(Number(options.total)) ? Number(options.total) : tools.length;
    const visibleRunningTools = finalized ? tools : limitRunningToolDetails(tools);
    const body = finalized
      ? toolSummaryFinalBody(tools, counts)
      : toolSummaryRunningBody(visibleRunningTools, {
          omitted: Math.max(0, tools.length - visibleRunningTools.length),
          followedByLatest: Boolean(options.followedByLatest),
        });
    return {
      tag: "collapsible_panel",
      expanded: !finalized,
      header: panelHeader(`**${toolSummaryTitle(total, counts, finalized)}**`),
      border: { color: !finalized && counts.error ? "red" : "blue", corner_radius: "5px" },
      vertical_spacing: "8px",
      padding: "8px 8px 8px 8px",
      elements: [{ tag: "markdown", content: cardMarkdownContent(body || "_暂无步骤_"), text_size: "notation" }],
    };
  }

  function limitRunningToolDetails(tools) {
    const limit = Math.max(1, Math.floor(Number(CONFIG.maxRunningToolDetails || 20)));
    if (tools.length <= limit) return tools;
    return tools.slice(-limit);
  }

  function toolSummaryRunningBody(tools, { omitted = 0, followedByLatest = false } = {}) {
    const lines = [];
    if (omitted > 0) {
      lines.push(`只显示最近 ${tools.length} 个历史步骤；更早 ${omitted} 个已折叠` + (tools[0]?.statusOnly ? "。" : "，完整过程仍在本机日志中。"));
      lines.push("");
    }
    if (followedByLatest) {
      lines.push("当前步骤在下方展开。");
      lines.push("");
    }
    lines.push(...tools.map((tool) => `- ${toolHeaderText(tool, false)}`));
    return lines.join("\n");
  }

  function toolStatusCounts(tools) {
    return tools.reduce((counts, tool) => {
      if (tool.status === "error") counts.error += 1;
      else if (tool.status === "running") counts.running += 1;
      else if (tool.status === "cancelled") counts.cancelled += 1;
      else if (tool.status === "done") counts.done += 1;
      else counts.unknown += 1;
      return counts;
    }, { done: 0, error: 0, running: 0, cancelled: 0, unknown: 0 });
  }

  function toolSummaryTitle(total, counts, finalized) {
    if (finalized && (counts.error || counts.running || counts.unknown || counts.cancelled)) {
      return [total + " 个步骤已记录", counts.error && "失败 " + counts.error + " 个",
        counts.cancelled && "取消 " + counts.cancelled + " 个",
        (counts.running + counts.unknown) && "未确认 " + (counts.running + counts.unknown) + " 个"].filter(Boolean).join(" · ");
    }
    if (!finalized) return `${total} 个步骤已记录`;
    return `${total} 个步骤已完成`;
  }

  function toolSummaryFinalBody(tools, counts) {
    const lines = [`完成 ${counts.done} 个，失败 ${counts.error} 个，未确认 ${counts.running + counts.unknown} 个`
      + (counts.cancelled ? `，取消 ${counts.cancelled} 个` : "") + "。"];
    const visibleTools = limitRunningToolDetails(tools);
    const omitted = Math.max(0, tools.length - visibleTools.length);
    lines.push("");
    if (!tools[0]?.statusOnly) lines.push("执行步骤已折叠，保留最近步骤明细；完整过程与报错详情保存在本机日志。");
    const names = [...new Set(tools.map((tool) => displayToolName(tool)).filter(Boolean))].slice(0, 6);
    if (names.length) lines.push(`工具：${names.join(" · ")}`);
    if (omitted > 0) {
      lines.push(`只显示最近 ${visibleTools.length} 个调用明细；更早 ${omitted} 个已折叠` + (tools[0]?.statusOnly ? "。" : "，完整过程仍在本机日志中。"));
    }
    const auditLines = visibleTools.map((tool, index) => `${omitted + index + 1}. ${toolHeaderText(tool, false)}`);
    if (auditLines.length) {
      lines.push("");
      lines.push("调用明细：");
      lines.push(truncateCardText(auditLines.join("\n"), 6000));
    }
    return lines.join("\n");
  }

  function toolCardPanel(tool, expanded = false) {
    const input = typeof tool.input === "string" ? tool.input : safeJson(tool.input);
    const safeInput = publicToolValue(input);
    const safeOutput = publicToolValue(tool.output);
    const body = toolBodyMarkdown({ ...tool, output: safeOutput }, safeInput);
    return {
      tag: "collapsible_panel",
      expanded,
      header: panelHeader(toolHeaderText(tool, true)),
      border: { color: tool.status === "error" ? "red" : "grey", corner_radius: "5px" },
      vertical_spacing: "8px",
      padding: "8px 8px 8px 8px",
      elements: [{ tag: "markdown", content: cardMarkdownContent(body), text_size: "notation" }],
    };
  }

  function panelHeader(content) {
    return {
      title: { tag: "markdown", content: cardMarkdownContent(content) },
      vertical_align: "center",
      icon: { tag: "standard_icon", token: "down-small-ccm_outlined", size: "16px 16px" },
      icon_position: "follow_text",
      icon_expanded_angle: -180,
    };
  }

  function toolHeaderText(tool, includeSummary) {
    const status = tool.unconfirmed ? "未确认" : ({ done: "完成", error: "失败", cancelled: "已取消", running: "运行中" })[tool.status] || "未确认";
    const summary = includeSummary ? summarizeToolInput(tool) : "";
    const safeTool = escapeInlineMarkdown(displayToolName(tool));
    return summary
      ? `**${safeTool}** · ${status} · ${escapeInlineMarkdown(summary)}`
      : `**${safeTool}** · ${status}`;
  }

  function toolBodyMarkdown(tool, input) {
    if (tool.unconfirmed || tool.status === "unconfirmed") return "尚未确认工具结果";
    if (tool.status === "cancelled") return "工具已取消";
    if (tool.statusOnly) {
      const label = tool.status === "running" ? "正在执行" : tool.status === "error" ? "执行失败" : "已完成";
      return label + " · 仅显示工具名称和状态";
    }
    if (!CONFIG.debugCards) {
      const summary = summarizeToolInput(tool);
      const visibleOutput = visibleToolOutput(tool);
      const output = visibleOutput ? `\n\n**输出**\n${wrapCodeBlock(truncateCardText(visibleOutput, 1200))}` : "";
      const emptyNote = tool.output ? "\n\n_输出已隐藏，以保持卡片简洁_" : "\n\n_无输出_";
      if (tool.status === "running") {
        return summary ? `正在执行：\`${summary.replace(/`/g, "'")}\`` : "_正在执行_";
      }
      if (tool.status === "error") {
        return tool.output
          ? `**错误**\n${wrapCodeBlock(truncateCardText(tool.output, 1200))}`
          : "_工具执行失败，未展示详细输出_";
      }
      if (summary) return `已执行：\`${summary.replace(/`/g, "'")}\`${output || emptyNote}`;
      return output ? `已完成${output}` : `已完成${emptyNote}`;
    }

    const output = tool.output ? `\n\n**输出**\n${wrapCodeBlock(truncateCardText(tool.output, 1200))}` : "";
    return input ? `**输入**\n${wrapCodeBlock(truncateCardText(input, 1200))}${output}` : (output || "_运行中_");
  }

  function shouldShowToolInCard(tool) {
    return !isBridgeInternalTool(tool);
  }

  function visibleToolOutput(tool) {
    if (!tool?.output) return "";
    if (isBridgeInternalTool(tool) || looksLikeBridgePrompt(tool.output)) return "";
    const command = commandTextFromInput(tool?.input);
    const output = String(tool.output);
    if (!shouldShowSuccessfulToolOutput(command, output)) return "";
    if (isVerboseCommand(command) || isVerboseOutput(output)) return "";
    return output;
  }

  function isBridgeInternalTool(tool) {
    const inputText = [
      commandTextFromInput(tool?.input),
      typeof tool?.input === "string" ? tool.input : safeJson(tool?.input),
    ].join("\n").toLowerCase().replace(/\\/g, "/");
    return inputText.includes(".codex-feishu-runtime/codex-prompts")
      || inputText.includes(".codex-feishu-runtime/codex-output")
      || inputText.includes("/codex-prompts/")
      || inputText.includes("/codex-output/");
  }

  function looksLikeBridgePrompt(output) {
    const text = String(output || "");
    return text.includes("你是通过飞书消息被唤起的本机 Codex")
      || text.includes("飞书事件信息:")
      || text.includes("当前会话:")
      || text.includes("最近上下文:")
      || text.includes("Local image attachments:");
  }

  function isVerboseCommand(command) {
    const text = String(command || "").toLowerCase();
    return /\bget-content\b/.test(text)
      || /\bselect-string\b/.test(text)
      || /\brg\b/.test(text)
      || /\btype\b/.test(text)
      || /\bcat\b/.test(text)
      || text.includes("codex-feishu-bridge.mjs")
      || text.includes("start-codex-feishu-bridge.ps1")
      || text.includes("stop-codex-feishu-bridge.ps1")
      || text.includes("watch-codex-feishu-bridge.ps1")
      || text.includes("readme-codex-feishu-bridge.md");
  }

  function isVerboseOutput(output) {
    const text = String(output || "");
    if (text.length > 900) return true;
    const lines = text.split(/\r?\n/).length;
    if (lines > 18) return true;
    return looksLikeBridgePrompt(text);
  }

  function shouldShowSuccessfulToolOutput(command, output) {
    const cmd = String(command || "").toLowerCase();
    const text = String(output || "").trim();
    if (!text) return false;
    if (cmd.includes("lark-cli event status")) return true;
    if (cmd.includes("node --check")) return true;
    if (cmd.includes("git status") || cmd.includes("git diff --stat")) return true;
    if (cmd.includes("get-process") || cmd.includes("test-path") || cmd.includes("resolve-path")) return true;
    return text.length <= 360 && text.split(/\r?\n/).length <= 8;
  }

  function displayToolName(toolOrName) {
    const raw = publicToolValue(typeof toolOrName === "object"
      ? toolOrName?.name : toolOrName) || "tool";
    const source = typeof toolOrName === "object" ? String(toolOrName?.source || "") : "";
    const lower = raw.toLowerCase();
    if (lower === "app_server_fallback") return "Bridge · app_server_fallback";
    if (lower === "command_execution" || lower === "exec_command" || lower === "bash") {
      return `${toolOrName?.commandLabel || classifyCommandToolName(commandTextFromInput(toolOrName?.input))} · ${raw}`;
    }
    if (source === "mcp") return `MCP · ${raw}`;
    if (source === "dynamic") return `${dynamicToolDisplayCategory(raw)} · ${raw}`;
    if (source === "collab_agent") return `Agent · ${raw}`;
    if (lower === "read" || lower === "file_read") return `File · ${raw}`;
    if (lower === "write" || lower === "file_write") return `File · ${raw}`;
    if (lower === "edit" || lower === "apply_patch") return `File · ${raw}`;
    if (lower === "plan") return `Plan · ${raw}`;
    if (lower === "web_search") return `Web · ${raw}`;
    if (lower === "image_view") return `Image · ${raw}`;
    if (lower === "image_generation") return `Image · ${raw}`;
    if (lower.includes("mcp") || lower.startsWith("mcp__")) return `MCP · ${raw}`;
    if (lower.startsWith("skill:") || lower.startsWith("skill.")) return `Skill · ${raw}`;
    if (lower.startsWith("plugin:") || lower.startsWith("plugin.")) return `Plugin · ${raw}`;
    if (looksLikeNamespacedTool(raw)) return `${dynamicToolDisplayCategory(raw)} · ${raw}`;
    if (lower.includes("search") || lower === "grep" || lower === "rg") return `Search · ${raw}`;
    return `Tool · ${raw}`;
  }

  function dynamicToolDisplayCategory(name) {
    const raw = String(name || "tool");
    const lower = raw.toLowerCase();
    const namespace = lower.split(".")[0];
    if (lower.startsWith("mcp__") || namespace.startsWith("mcp__")) return "MCP";
    if (namespace === "web") return "Web";
    if (namespace === "image_gen" || namespace === "imagegen" || namespace === "image") return "Image";
    if (namespace === "functions") return "Developer Tool";
    if (namespace === "multi_tool_use") return "Tool";
    if (namespace === "tool_search") return "Tool Search";
    if (lower.includes("browser")) return "Browser";
    if (lower.includes("desktop")) return "Desktop";
    if (lower.includes("android")) return "Android";
    if (lower.includes("tavily") || lower.includes("context7") || lower.includes("discord")) return "MCP";
    return "Tool";
  }

  function looksLikeNamespacedTool(name) {
    return /^[A-Za-z0-9_-]+(?:__[A-Za-z0-9_-]+)?\.[A-Za-z0-9_-]+$/.test(String(name || ""));
  }

  function summarizeToolInput(tool) {
    const input = tool.input;
    if (!input || tool.statusOnly || !publicToolValue(typeof input === "string" ? input : JSON.stringify(input))) return "";
    const command = commandTextFromInput(input);
    if (command) return summarizeCommand(command);
    if (typeof input === "string") return summarizeCommand(input);
    if (typeof input !== "object") return "";

    const record = input;
    for (const key of ["cmd", "command", "query", "pattern", "path", "file_path", "url"]) {
      if (typeof record[key] === "string" && record[key].trim()) {
        return key === "cmd" || key === "command"
          ? summarizeCommand(record[key])
          : truncateOneLine(record[key], 80);
      }
    }
    return "";
  }

  function toolInputFromItem(item) {
    if (item.input !== undefined) return item.input;
    if (item.arguments !== undefined) return item.arguments;
    if (item.command !== undefined) return item.command;
    return "";
  }

  function toolStatusFromItem(item) {
    return appServerToolStatus(item, { completed: true });
  }

  function toolOutputFromItem(item) {
    for (const key of ["aggregated_output", "output", "result", "text"]) {
      if (item[key] !== undefined && item[key] !== null && String(item[key]).trim()) {
        return typeof item[key] === "string" ? item[key] : safeJson(item[key]);
      }
    }
    return "";
  }

  function toolSourceFromItem(item) {
    const type = String(item?.type || "").toLowerCase();
    const name = String(item?.name || "").toLowerCase();
    if (type.includes("mcp") || name.includes("mcp")) return "mcp";
    if (type.includes("command") || type === "bash" || name === "bash") return "command";
    if (type.includes("file") || ["read", "write", "edit", "apply_patch"].includes(name)) return "file";
    if (type.includes("web") || name.startsWith("web_")) return "web";
    if (type.includes("image") || name.startsWith("image_")) return "image";
    if (type.includes("plan") || name === "plan") return "plan";
    if (type.includes("agent")) return "collab_agent";
    return "";
  }

  function toolSourceFromAppServerItem(item) {
    switch (item?.type) {
      case "commandExecution":
        return "command";
      case "fileChange":
        return "file";
      case "mcpToolCall":
        return "mcp";
      case "dynamicToolCall":
        return "dynamic";
      case "subAgentActivity":
      case "collabAgentToolCall":
        return "collab_agent";
      case "webSearch":
        return "web";
      case "imageView":
      case "imageGeneration":
        return "image";
      case "plan":
        return "plan";
      default:
        return toolSourceFromItem(item || {});
    }
  }

  function toolNameFromAppServerItem(item) {
    switch (item?.type) {
      case "commandExecution":
        return "command_execution";
      case "fileChange":
        return "apply_patch";
      case "mcpToolCall":
        return [item.server, item.tool].filter(Boolean).join(".") || "mcp_tool_call";
      case "dynamicToolCall":
        return [item.namespace, item.tool].filter(Boolean).join(".") || "dynamic_tool_call";
      case "subAgentActivity":
        return "agent_activity";
      case "collabAgentToolCall":
        return item.tool || "collab_agent";
      case "webSearch":
        return "web_search";
      case "imageView":
        return "image_view";
      case "imageGeneration":
        return "image_generation";
      case "plan":
        return "plan";
      default:
        return item?.type || "tool";
    }
  }

  function toolInputFromAppServerItem(item) {
    switch (item?.type) {
      case "commandExecution":
        return item.command || "";
      case "fileChange":
        return { changes: item.changes || [] };
      case "mcpToolCall":
        return item.arguments ?? "";
      case "dynamicToolCall":
        return item.arguments ?? "";
      case "collabAgentToolCall":
        return item.prompt || item.tool || "";
      case "webSearch":
        return item.query || "";
      case "imageView":
        return item.path || "";
      case "imageGeneration":
        return item.revisedPrompt || "";
      case "plan":
        return item.text || "";
      default:
        return toolInputFromItem(item || {});
    }
  }

  function toolOutputFromAppServerItem(item) {
    if (!item || typeof item !== "object") return "";
    if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity") return "";
    if (item.type === "commandExecution") return item.aggregatedOutput || "";
    if (item.type === "mcpToolCall") {
      if (item.error?.message) return item.error.message;
      if (item.result) return mcpResultToText(item.result);
    }
    if (item.type === "dynamicToolCall" && Array.isArray(item.contentItems)) {
      return item.contentItems.map(dynamicToolContentToText).filter(Boolean).join("\n");
    }
    if (item.type === "fileChange") return summarizeFileChanges(item.changes || []);
    if (item.type === "imageGeneration") return item.savedPath || "";
    return toolOutputFromItem(item);
  }

  function mcpResultToText(result) {
    if (!result) return "";
    if (Array.isArray(result.content)) {
      const text = result.content
        .map((item) => {
          if (typeof item === "string") return item;
          if (item?.type === "text" && typeof item.text === "string") return item.text;
          return safeJson(item);
        })
        .filter(Boolean)
        .join("\n");
      if (text.trim()) return text;
    }
    if (result.structuredContent) return safeJson(result.structuredContent);
    return "";
  }

  function dynamicToolContentToText(item) {
    if (!item) return "";
    if (typeof item === "string") return item;
    if (item.type === "inputText") return item.text || "";
    if (item.type === "inputImage") return item.imageUrl || "";
    return safeJson(item);
  }

  function summarizeFileChanges(changes) {
    if (!Array.isArray(changes) || !changes.length) return "";
    return changes
      .slice(0, 12)
      .map((change) => {
        const pathText = change.path || change.filePath || change.absolutePath || safeJson(change).slice(0, 120);
        const action = change.type || change.kind || "change";
        return `${action}: ${pathText}`;
      })
      .join("\n");
  }

  function commandTextFromInput(input) {
    if (!input) return "";
    if (Array.isArray(input)) return input.map((part) => String(part)).join(" ");
    if (typeof input === "string") return input;
    if (typeof input !== "object") return "";
    for (const key of ["cmd", "command", "script"]) {
      const value = input[key];
      if (Array.isArray(value)) return value.map((part) => String(part)).join(" ");
      if (typeof value === "string" && value.trim()) return value;
    }
    return "";
  }

  function classifyCommandToolName(command) {
    const text = normalizeCommandForDisplay(command);
    const lower = text.toLowerCase();
    if (/^lark-cli\b/.test(lower)) return "飞书 CLI";
    if (/^node\s+--check\b/.test(lower)) return "Node 检查";
    if (/^node\b/.test(lower)) return "Node.js";
    if (/^git\b/.test(lower)) return "Git";
    if (/^(?:rg\s+--files|fd\b|dir\b|ls\b|get-childitem\b)/i.test(text)) return "Glob";
    if (/^(?:rg|grep|findstr|select-string)\b/i.test(text)) return "搜索";
    if (/^get-content\b/i.test(text)) {
      return lower.includes(".log") || lower.includes("-tail") ? "读取日志" : "读取文件";
    }
    if (/^(?:test-path|resolve-path)\b/i.test(text)) return "路径检查";
    if (/^get-process\b/i.test(text)) return "进程检查";
    if (/\b(?:powershell|pwsh)(?:\.exe)?\b|Set-Content|Remove-Item|New-Item|Start-Process|\$env:/i.test(text)) {
      return "PowerShell";
    }
    return "Shell";
  }

  function summarizeCommand(command) {
    const text = normalizeCommandForDisplay(command);
    return truncateOneLine(text || "PowerShell 命令", 90);
  }

  function normalizeCommandForDisplay(command) {
    let text = String(command || "").replace(/\s+/g, " ").trim();
    text = text.replace(/^["']?(?:[A-Z]:)?[\\/]+Windows[\\/]+System32[\\/]+WindowsPowerShell[\\/]+v1\.0[\\/]+powershell(?:\.exe)?["']?\s*/i, "");
    text = text.replace(/^["']?(?:powershell|pwsh)(?:\.exe)?["']?\s*/i, "");
    text = text.replace(/^-NoProfile\s+/i, "");
    text = text.replace(/^-ExecutionPolicy\s+\S+\s+/i, "");
    text = text.replace(/^-Command\s+/i, "");
    text = text.trim();
    const quoted = text.match(/^(['"])([\s\S]*)\1$/);
    return quoted ? quoted[2].trim() : text;
  }

  function truncateOneLine(text, max) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    return value.length > max ? `${value.slice(0, max)}...` : value;
  }

  function engineDisplayName(engine) {
    if (engine === "antigravity") return "Antigravity";
    if (engine === "claude") return "Claude Code";
    return "Codex";
  }

  function renderFooterText(footer, elapsed, engine = CONFIG?.engine) {
    const label = engineDisplayName(engine);
    if (footer === "compacting") return `正在压缩上下文 · ${elapsed}`;
    if (footer === "recovering") return `正在从断流处继续 · ${elapsed}`;
    if (footer === "reconnecting") return `${label} 连接中断，正在重连 · ${elapsed}`;
    if (footer === "waiting") return `${label} 仍在处理，暂无新输出 · ${elapsed}`;
    if (footer === "tool_running") return `正在调用工具 · ${elapsed}`;
    if (footer === "streaming") return `正在输出 · ${elapsed}`;
    return `正在思考 · ${elapsed}`;
  }

  function renderDoneMeta(state) {
    if (state.meta.engine === 'claude') {
      const context = state.meta.contextUsage;
      const compactLabel = state.meta.compactedAt ? `上次压缩 ${formatTime(state.meta.compactedAt)}` : '未观察到压缩';
      const peak = renderContextUsage(state.meta.contextPeakUsage, '曾达');
      const showPeak = peak && isContextUsageHigher(state.meta.contextPeakUsage, context);
      if (Number(context?.contextWindow || 0) > 0) {
        const renderedContext = renderContextUsage(context, '当前窗口');
        return [renderedContext || '当前上下文未知', showPeak ? peak : '', compactLabel].filter(Boolean).join(' · ');
      }
      const used = context?.usedTokens;
      return [used == null ? '当前上下文未知' : `当前请求上下文 ${formatNumber(used)} tokens`,
        '容量未提供', showPeak ? peak : '', compactLabel].filter(Boolean).join(' · ');
    }
    const parts = [];
    const context = renderContextUsage(state.meta.contextUsage, "当前窗口");
    if (context) parts.push(context);
    const peak = renderContextUsage(state.meta.contextPeakUsage, "曾达");
    if (peak && isContextUsageHigher(state.meta.contextPeakUsage, state.meta.contextUsage)) parts.push(peak);
    if (state.meta.compactedAt) parts.push(`上次压缩 ${formatTime(state.meta.compactedAt)}`);
    if (state.meta.compactionNotice || !state.meta.compactedAt) parts.push(state.meta.compactionNotice || "未观察到压缩");
    return parts.length ? parts.join(" · ") : "已完成";
  }

  function renderContextUsage(usage, label = "context") {
    const context = normalizeContextUsage(usage);
    if (!context) return "";
    const parts = [];
    if (context.percent !== null && context.percent !== undefined) parts.push(`${context.percent}%`);
    if (context.usedTokens !== null && context.contextWindow) {
      parts.push(`${formatNumber(context.usedTokens)}/${formatNumber(context.contextWindow)} tokens`);
    } else if (context.usedTokens !== null) {
      parts.push(`${formatNumber(context.usedTokens)} tokens`);
    }
    return parts.length ? `${label} ${parts.join(" / ")}` : "";
  }

  function contextUsageScore(usage) {
    const context = normalizeContextUsage(usage);
    if (!context) return null;
    const percent = Number(context.percent);
    if (Number.isFinite(percent)) return percent;
    const usedTokens = Number(context.usedTokens);
    return Number.isFinite(usedTokens) ? usedTokens : null;
  }

  function isContextUsageHigher(candidate, baseline) {
    const candidateScore = contextUsageScore(candidate);
    if (candidateScore === null) return false;
    const baselineScore = contextUsageScore(baseline);
    return baselineScore === null || candidateScore > baselineScore;
  }

  function nativeGoalCardTitle(state) {
    const goal = normalizeGoal(state.goal || state.session.lastGoal);
    if (state.terminal === "error") return "Codex goal 失败";
    if (state.terminal === "interrupted") return "Codex goal 已停止";
    if (state.terminal === "running" && goal?.status === "complete") return "Codex goal 正在收尾";
    if (goal?.status === "complete") return "Codex goal 已完成";
    if (goal?.status === "paused") return "Codex goal 已暂停";
    if (goal?.status === "blocked") return "Codex goal 受阻";
    if (goal?.status === "usageLimited") return "Codex goal 使用量受限";
    if (goal?.status === "budgetLimited") return "Codex goal 预算受限";
    if (goal?.status === "active") return "Codex goal 进行中";
    if (state.terminal === "done") return "Codex goal 已结束";
    return "Codex goal 进行中";
  }

  function cardTitle(state) {
    if (state.goalMode) return nativeGoalCardTitle(state);
    const engine = engineDisplayName(state.meta?.engine);
    if (state.terminal === "error") return state.failure?.label || `${engine} 处理失败`;
    if (state.terminal === "interrupted") return `${engine} 已停止`;
    if (state.terminal === "done") return `${engine} ${completionLabel(state)}`;
    if (state.footer === "recovering") return `${engine} 正在续跑`;
    if (state.footer === "reconnecting") return `${engine} 正在重连`;
    if (state.footer === "tool_running") return `${engine} 正在执行`;
    if (state.footer === "streaming") return `${engine} 正在回复`;
    return `${engine} 正在思考`;
  }

  function cardSummary(state) {
    if (state.goalMode) {
      const goal = normalizeGoal(state.goal || state.session.lastGoal);
      if (state.terminal === "error") return "goal 失败";
      if (state.terminal === "interrupted") return "goal 已停止";
      if (goal?.status) return `goal ${goalStatusLabel(goal.status)}`;
      return state.terminal === "done" ? "goal 已结束" : "goal 进行中";
    }
    if (state.terminal === "interrupted") return "已停止";
    if (state.terminal === "error") return state.failure?.label || "处理失败";
    if (state.terminal === "done") return completionLabel(state);
    if (state.footer === "recovering") return "正在续跑";
    if (state.footer === "reconnecting") return "正在重连";
    if (state.footer === "tool_running") return "正在调用工具";
    if (state.footer === "streaming") return "正在输出";
    return "正在处理";
  }

  return {
    createRunState,
    appendRunText,
    closeStreamingBlocks,
    ensureToolBlock,
    updateToolFromAppServerItem,
    appendToolOutputDelta,
    reduceCodexJsonEvent,
    reduceAppServerEvent,
    markRunError,
    markRunRecovering,
    markRunInterrupted,
    ensureRunDone,
    renderRunCard,
    renderSupersededCard,
    goalRunHeaderMarkdown,
    staleCardUpdateSequence,
    renderStaleRunCard,
    updateCardById,
    repairStaleActiveRunsOnStartup,
    renderRunBlocks,
    formulaImageElement,
    formulaSourcePanel,
    renderToolGroup,
    toolSummaryPanel,
    limitRunningToolDetails,
    toolSummaryRunningBody,
    toolStatusCounts,
    toolSummaryTitle,
    toolSummaryFinalBody,
    toolCardPanel,
    panelHeader,
    toolHeaderText,
    toolBodyMarkdown,
    shouldShowToolInCard,
    visibleToolOutput,
    isBridgeInternalTool,
    looksLikeBridgePrompt,
    isVerboseCommand,
    isVerboseOutput,
    shouldShowSuccessfulToolOutput,
    displayToolName,
    dynamicToolDisplayCategory,
    looksLikeNamespacedTool,
    summarizeToolInput,
    toolInputFromItem,
    toolStatusFromItem,
    toolOutputFromItem,
    toolSourceFromItem,
    toolSourceFromAppServerItem,
    toolNameFromAppServerItem,
    toolInputFromAppServerItem,
    toolOutputFromAppServerItem,
    mcpResultToText,
    dynamicToolContentToText,
    summarizeFileChanges,
    commandTextFromInput,
    classifyCommandToolName,
    summarizeCommand,
    normalizeCommandForDisplay,
    truncateOneLine,
    renderFooterText,
    renderDoneMeta,
    renderContextUsage,
    contextUsageScore,
    isContextUsageHigher,
    nativeGoalCardTitle,
    cardTitle,
    cardSummary,
  };
}
