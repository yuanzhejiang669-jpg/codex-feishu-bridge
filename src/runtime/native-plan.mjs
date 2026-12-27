// A ticket is created only by the owner action handler, after consuming its
// one-use approval. A field in a Feishu payload cannot select a native mode.
const confirmations = new WeakMap();
export const executePlanAction = "确认执行";

export function bindPlanExecution(event, cursor, isCurrent) {
  if (confirmations.has(event) || !cursor?.id || !event.literalPrompt ||
      event.retryRunMessageId || event.targetRunMessageId || JSON.parse(event.content)?.text !== executePlanAction) throw planError();
  confirmations.set(event, { action: "execute", cursor, isCurrent });
}

export function isPlanExecution(event) {
  return confirmations.has(event);
}

// A transient native action must never become a generic replayable prompt.
export function claimPlanExecution(event) {
  const entry = confirmations.get(event);
  if (!entry) return;
  if (entry.claimed || !entry.isCurrent() || event.attachments?.length ||
      JSON.parse(event.content)?.text !== executePlanAction) throw planError();
  entry.claimed = true;
  return entry;
}

// A side adapter cannot substitute a primary session, even when called
// directly by an older integration. Never create a second writer or prompt.
export function rejectSidePlan(kind) {
  if (kind === "plan") throw planError("PLAN_MODE");
}

export function planError(code = "PLAN_CHANGED") {
  return Object.assign(new Error(code === "PLAN_CHANGED"
    ? "原生会话、权限或方案已变化，请核对后重新规划。"
    : "当前原生入口没有确认可用的计划模式。"), { code });
}

export function checkPlan(plan, id, revision, binding) {
  if (!plan) return;
  plan.signal?.throwIfAborted();
  const expected = plan.cursor;
  if (plan.isCurrent?.() === false || expected && (expected.id !== id ||
      expected.revision !== revision || expected.binding !== binding)) throw planError();
}

export function watchPlanAbort(plan, interrupt) {
  const signal = plan?.signal;
  const stop = () => { Promise.resolve().then(interrupt).catch(() => {}); };
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  return () => signal?.removeEventListener("abort", stop);
}

// The first turn of a fresh chat binds one native id. Do not accept a
// replacement thread, different account, changed history or workspace.
export function planBinding(runtime, session, stamp, onFirstBind) {
  const engine = runtime.CONFIG.engine || "codex";
  const key = engine === "codex" ? "codexThreadId" : engine + "SessionId";
  const workspace = engine + "Workspace";
  const initial = { engine: session.engine, [key]: session[key], [workspace]: session[workspace] };
  const original = stamp(session);
  let expected = original, bound = initial[key];
  return {
    matches: current => expected === stamp(current),
    bind(id, current) {
      if (!id || current?.[key] !== id || (bound && id !== bound) ||
          current.pendingProviderHandoff || (current.engine && current.engine !== engine) ||
          ((current[workspace] || "") !== (initial[workspace] || "") && (initial[workspace] || current[workspace] !== runtime.CONFIG.workspace)) ||
          stamp({ ...current, ...initial }) !== original) throw planError();
      if (!bound) onFirstBind?.(stamp({ ...current, ...initial }, false), stamp(current, false));
      bound = id;
      expected = stamp(current);
    },
  };
}

// The primary runner owns the transport, lease, policies and approvals.
// Do not serialize this callback object, the draft or the cursor into chat.
export async function runPlanTurn(runtime, event, session, request, cursor, bind) {
  const text = request.prompt;
  const input = { ...event, message_type: "text", content: JSON.stringify({ text }), attachments: request.attachments,
    cardReferences: request.cardReferences };
  const state = runtime.createRunState(session, input, text);
  const nativePlan = { ...request, action: "plan", cursor, bind };
  const update = () => {
    if (state.inputStage) request.onInputStage(state.inputStage);
    if (state.attachmentDelivery) request.onAttachments(state.attachmentDelivery);
    if (state.fileReadNotice) request.onRead(state.fileReadNotice);
    if (state.meta?.selection) request.onSelection(state.meta.selection);
    if (state.meta?.upstreamRetry) request.onProgress("retry");
  };
  request.signal.throwIfAborted();
  if (!request.isCurrent()) throw planError();
  try {
    const result = await runtime.runCodex(input, session, state, update, {
      sessionUpdatedAtBeforeTurn: session.updatedAt, nativePlan,
    });
    request.signal.throwIfAborted();
    if (!result.planCursor?.id || !request.isCurrent()) throw planError();
    bind(result.planCursor.id);
    if (state.meta?.nativePolicy) request.onRestriction(state.meta.nativePolicy);
    if (result.partial) request.onPartial(result.partial);
    return result;
  } finally { update(); }
}
