// Keep the presentation decision from the native item. In particular,
// recovered hidden/blocked text must not be sent to a card or recap.
export function visibleAnswer(item) {
  const mode = item?.moderation?.display?.mode;
  if ((mode && mode !== "show") || (!mode && item?.moderation?.moderated)) {
    return "原生引擎未允许显示这条回答。";
  }
  return typeof item?.text === "string" ? item.text : "";
}

export function rerouteNotice(params) {
  const name = value => typeof value === "string" && /^[a-zA-Z0-9._:/-]+$/.test(value)
    && !/(?:token|secret|sk-|github_pat_|gh[pousr]_)/i.test(value) ? value : "未显示";
  return "Codex 报告模型已切换，原模型 " + name(params.fromModel) + "，当前模型 " + name(params.toModel) + "。";
}

// Explicit partial answers survive later tools. With legacy, unphased
// messages, the last completed snapshot supersedes earlier narration.
export function projectAnswer(state, item, turnId) {
  if (!state.nativeAnswer || (turnId && state.nativeAnswer.turnId !== turnId)) {
    state.nativeAnswer = { turnId, partials: new Map(), seen: new Set() };
  }
  const answer = state.nativeAnswer;
  if (item.id && answer.seen.has(item.id)) return false;
  if (item.id) answer.seen.add(item.id);
  const text = visibleAnswer(item);
  if (item.phase === "partial_answer" && text) answer.partials.set(item.id || Symbol(), text);
  const parts = [...answer.partials.values()];
  if (item.phase !== "partial_answer" && text) parts.push(text);
  const blocks = state.blocks.filter(block => block.kind === "tool");
  if (parts.length) blocks.unshift({ kind: "text", content: parts.join("\n\n"), streaming: false });
  state.blocks = blocks;
  return true;
}
