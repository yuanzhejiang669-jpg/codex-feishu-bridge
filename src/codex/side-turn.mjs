import { rejectSidePlan } from "../runtime/native-plan.mjs";
import { sideForkAction } from "../runtime/side-question.mjs";
import { selectionReceipt } from "../runtime/native-selection.mjs";
import { inheritFork, checkForkScope, respectStricterReply } from "./thread-policy.mjs";
import { visibleAnswer, rerouteNotice } from "./event-view.mjs";
import { codexAudioOptions } from "./audio-input.mjs";
import { appServerToolStatus } from "../runtime/run-activity.mjs";
import { recapInput } from "./recap.mjs";

// Fork the persisted transcript without ever resuming the parent's writer.
// A direct follow-up already owns the child thread and its notification queue.
export async function askCodexSide(client, { provider, model, reasoning, serviceTier, cwd, kind, prompt, onSelection,
  native = false, sourceId = "", inheritedPrompt, parentScope, sideInput, sideContext, webSearch, protocol, attachments = [], cardReferences, signal, onFallback, onInputStage, onAttachments,
  inheritTools = false, sandbox, approvalPolicy, debugCards, onThread, disableMcp = false, turnTier, threadTier, onSearch, onReview, onProgress, onTool, onRecap, onRestriction, hasRecentText }) {
  rejectSidePlan(kind);
  const review = kind === "review";
  const recap = kind === "recap";
  signal?.throwIfAborted();
  const research = native && kind === "btw";
  const side = native && kind === "btw" && inheritTools;
  const policy = side ? approvalPolicy : "never";
  const effectiveSandbox = side ? sandbox : "read-only";
  const expectedPolicy = { "read-only": "readOnly", "workspace-write": "workspaceWrite", "danger-full-access": "dangerFullAccess" }[effectiveSandbox];
  client.denyServerRequests = !side || (!onThread && effectiveSandbox !== "danger-full-access");
  const restricted = {
    modelProvider: provider, ...(model && { model }), allowProviderModelFallback: false,
    ephemeral: true, cwd, approvalPolicy: "never", sandbox: "read-only",
    dynamicTools: [], environments: [], selectedCapabilityRoots: [],
    // In 0.179 isolatedDynamicTools only accepts turn/start. A review uses
    // its own empty, read-only thread, no parent, no workspace tools and no MCP.
    ...(!review && { isolatedDynamicTools: true }),
    config: { mcp_servers: {}, features: { shell_tool: false,
      ...((review || recap) && { view_image: false, image_generation: false, goals: false, multi_agent: false }),
      ...(recap && { hooks: false, memories: false, plugins: false, apps: false }) },
      web_search: "disabled", ...(review && model && { review_model: model }),
      ...(review && reasoning && { model_reasoning_effort: reasoning }) },
    ...(review && threadTier && { serviceTier: threadTier }),
  };
  const options = research ? {
    modelProvider: provider, ...(model && { model }), ephemeral: true, cwd,
    ...(policy && { approvalPolicy: policy }), ...(effectiveSandbox && { sandbox: effectiveSandbox }),
    ...(threadTier && { serviceTier: threadTier }),
    ...((!side || disableMcp) && { useSearchMcp: false }),
    config: { ...((!side || disableMcp) && { mcp_servers: {} }),
      // Owner questions keep the CLI feature and tool settings.
      ...(!side && { features: { goals: false, multi_agent: false, image_generation: false } }),
      ...(["disabled", "cached", "live"].includes(webSearch) && { web_search: webSearch }) },
  } : restricted;
  const scoped = side && sourceId ? parentScope : undefined;
  let started = research ? client.sideThread : null;
  const continuing = Boolean(started);
  let forked = continuing;
  if (recap) prompt = await recapInput(client, { sourceId, signal, prompt, inheritedPrompt, hasRecentText, onProgress, onRecap });
  if (research && sourceId && !started) {
    onProgress?.("restoring");
    try {
      const params = inheritFork({ ...options, threadId: sourceId, excludeTurns: true }, scoped);
      started = await client.request("thread/fork", params, 30000);
      forked = true;
    } catch (error) {
      // A just-started parent might not have flushed its first item. Do not
      // re-send a prompt or bypass an account, permissions or model error.
      if (!/no rollout found|thread not found|not persisted|no saved rollout/i.test(String(error?.message))) throw error;
      onFallback?.();
    }
  }
  signal?.throwIfAborted();
  if (!forked) {
    onProgress?.("connecting");
    started = await client.request("thread/start",
      respectStricterReply({ ...options, allowProviderModelFallback: false }, scoped), 30000);
  }
  if (!started?.thread?.id || started.thread.id === sourceId || (model && started.model !== model) || started.modelProvider !== provider) {
    throw new Error("独立请求的模型或渠道与当前选择不一致");
  }
  // Windows may return a stricter sandbox if workspace writes are not
  // available. Keep the returned policy. Never retry with full access.
  const readOnlyFallback = effectiveSandbox === "workspace-write" && started.sandbox?.type === "readOnly"
    && started.sandbox.networkAccess !== true;
  const actual = started.sandbox?.type;
  const validSandbox = expectedPolicy === "dangerFullAccess" || (!effectiveSandbox && side)
    ? ["dangerFullAccess", "workspaceWrite", "readOnly", "externalSandbox"].includes(actual)
    : actual === expectedPolicy || readOnlyFallback;
  if ((research || review || recap) && (started.thread.ephemeral !== true || !validSandbox ||
      (policy === "never" && started.approvalPolicy !== "never") ||
      (forked && started.thread.forkedFromId && started.thread.forkedFromId !== sourceId))) {
    throw new Error("独立请求的环境或来源与期望不一致");
  }
  if (forked) checkForkScope(scoped, started);
  if (side) onThread?.(started.thread.id);
  if (readOnlyFallback || (effectiveSandbox === "danger-full-access" && actual === "readOnly")) onRestriction?.("Codex 本次只提供只读沙箱，未启用工作区写入。");
  const textInput = side && typeof sideInput === "string"
    ? sideInput : forked && inheritedPrompt ? inheritedPrompt : prompt;
  const hasMaterials = attachments.length || cardReferences?.length;
  if (hasMaterials && !protocol?.inputItems) throw new Error("附件输入不可用");
  signal?.throwIfAborted();
  const inputOptions = attachments.length ? await codexAudioOptions(client, started.model, attachments, started.thread.id) : {};
  signal?.throwIfAborted();
  let turn, nativeReview = false;
  onInputStage?.("sending");
  if (review) {
    try {
      turn = await client.request("review/start", {
        threadId: started.thread.id, delivery: "inline", target: { type: "custom", instructions: textInput },
      }, 30000);
      if (!turn?.turn?.id || turn.reviewThreadId !== started.thread.id) throw new Error("审查线程不匹配");
      nativeReview = true;
    } catch (error) {
      // An explicit pre-dispatch rejection is safe to retry as a text review.
      // Never resend after a timeout, upstream error, or accepted review.
      if (error.method !== "review/start" || !(error.code === -32601 ||
        (error.code === -32600 && /does not support delegated reviews.*use turn\/start/i.test(error.message)))) throw error;
    }
    signal?.throwIfAborted();
    onReview?.(nativeReview);
  }
  if (!nativeReview) {
    const input = hasMaterials ? protocol.inputItems({ attachments, cardReferences }, textInput, { ...inputOptions, onAttachments })
      : [{ type: "text", text: textInput, text_elements: [] }];
    if (research && forked && !continuing) input.unshift({ ...sideForkAction(), text_elements: [] });
    if (kind === "btw" && sideContext) input.push({ type: "text", text: sideContext, text_elements: [] });
    turn = await client.request("turn/start", {
      threadId: started.thread.id, model: started.model, ...(reasoning && { effort: reasoning }),
      ...(research && turnTier && { serviceTier: turnTier }),
      ...(research && !side && { approvalPolicy: "never" }),
      ...(research && !side && { sandboxPolicy: { type: "readOnly", networkAccess: false } }),
      input,
    }, 30000);
  }
  if (!turn?.turn?.id || (turn.turn.threadId && turn.turn.threadId !== started.thread.id)) {
    throw Object.assign(new Error("Codex 插问缺少匹配的回合回执。"), { code: "NATIVE_ACK_UNKNOWN" });
  }
  onInputStage?.("accepted");
  if (research) onSelection?.(selectionReceipt({ model, reasoning, serviceTier },
    { model: started.model, effort: reasoning, serviceTier: turnTier }, started, "线程默认", "回合受理，传入", "", debugCards));
  onProgress?.("waiting");
  const delivered = new Set();
  let text = "", findings = "";
  let failure;
  while (!client.closed) {
    signal?.throwIfAborted();
    const message = await client.nextNotification(1000);
    if (!message || message.params?.threadId !== started.thread.id) continue;
    const { item, turnId } = message.params;
    if (turnId && turnId !== turn.turn.id) continue;
    if (message.method === "model/rerouted") {
      onRestriction?.(rerouteNotice(message.params));
      continue;
    }
    if (message.method === "item/completed" && item?.id) {
      if (delivered.has(item.id)) continue;
      delivered.add(item.id);
    }
    if (message.method === "error") {
      if (message.params.willRetry === true) onProgress?.("retry");
      else failure = message.params.error;
      continue;
    }
    if (item && !side && (/toolcall|filechange|collab|imageGeneration/i.test(item.type || "") ||
        (!research && /commandexecution|websearch/i.test(item.type || "")))) {
      throw new Error("独立请求尝试调用工具，已停止");
    }
    if (onProgress && turnId === turn.turn.id) {
      const phase = codexProgress(message.method, item);
      if (phase) onProgress(phase);
    }
    if (turnId === turn.turn.id && item &&
        (message.method === "item/started" || message.method === "item/completed")) {
      onTool?.(item, message.method === "item/completed");
    }
    if (message.method === "item/completed" && item?.type === "agentMessage" && item.phase !== "commentary") text += visibleAnswer(item);
    if (nativeReview && turnId === turn.turn.id && message.method === "item/completed"
        && item?.type === "exitedReviewMode" && typeof item.review === "string") findings = item.review.trim();
    if (message.method === "item/completed" && item?.type === "webSearch" && item.status !== "failed") onSearch?.();
    if (message.method === "turn/completed" && message.params.turn?.id === turn.turn.id) {
      if (message.params.turn.status !== "completed") throw new Error("独立请求未完成", { cause: message.params.turn.error || failure });
      if (nativeReview) {
        if (!findings) throw new Error("原生审查未返回最终结论");
        return findings;
      }
      return text;
    }
  }
  throw new Error("独立请求已断开", { cause: failure });
}

export function codexProgress(method, item) {
  if (method === "item/agentMessage/delta" || method === "item/plan/delta") return "generating";
  if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") return "working";
  if (method === "item/commandExecution/outputDelta") return "command";
  if (!item || (method !== "item/started" && method !== "item/completed")) return;
  if (item.type === "agentMessage" || item.type === "plan") return "generating";
  if (item.type === "reasoning" || item.type === "enteredReviewMode") return "working";
  let phase;
  switch (item.type) {
    case "webSearch": phase = "searching"; break;
    case "commandExecution": phase = "command"; break;
    case "fileChange": phase = "editing"; break;
    case "imageView": phase = "reading"; break;
    case "contextCompaction": phase = "compacting"; break;
    case "imageGeneration":
    case "subAgentActivity":
    case "collabAgentToolCall":
    case "mcpToolCall":
    case "dynamicToolCall": phase = "tool"; break;
    default: return;
  }
  if (method === "item/started") return phase;
  const status = appServerToolStatus(item, { completed: true });
  return status === "done" ? "toolDone" : status === "running" ? "tool" : status === "cancelled" ? "toolCancelled" : "toolFailed";
}
