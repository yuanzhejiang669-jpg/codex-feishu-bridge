import { visibleAnswer } from "./event-view.mjs";

// This explicit shortcut selects recent visible conversation items. It
// neither edits their text nor requires a particular response format.
function transcript(turns) {
  const messages = [];
  for (const turn of turns.slice(0, 8)) {
    if (!Array.isArray(turn?.items)) continue;
    for (let i = turn.items.length - 1; i >= 0; i--) {
      const item = turn.items[i];
      const user = item?.type === "userMessage";
      if (!user && (item?.type !== "agentMessage" || item.phase === "commentary")) continue;
      const text = user && Array.isArray(item.content)
        ? item.content.filter(x => x?.type === "text" && typeof x.text === "string").map(x => x.text).join("\n")
        : !user && visibleAnswer(item);
      if (typeof text !== "string" || !text.trim()) continue;
      messages.unshift({ role: user ? "user" : "assistant", content: text });
    }
  }
  return messages;
}

export async function recapInput(client, { sourceId, signal, prompt, inheritedPrompt, hasRecentText, onProgress, onRecap }) {
  let messages = [];
  if (sourceId) {
    onProgress?.("restoring");
    try {
      const result = await client.request("thread/turns/list",
        { threadId: sourceId, limit: 8, sortDirection: "desc", itemsView: "summary" }, 15000);
      if (Array.isArray(result?.data)) messages = transcript(result.data);
    } catch (error) {
      // Never bypass an authorization, gateway or account error.
      if (error?.code !== -32601 && !/no rollout found|thread not found|not persisted|no saved rollout/i.test(error?.message)) throw error;
    }
    signal?.throwIfAborted();
  }
  if (!messages.length && hasRecentText === false) throw new Error("RECAP_EMPTY");
  onRecap?.(messages.length ? "codex" : "recent");
  return messages.length ? [inheritedPrompt, JSON.stringify({ history: messages })].join("\n") : prompt;
}
