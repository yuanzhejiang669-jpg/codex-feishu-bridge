import { safeSummary } from "../commands/changes.mjs";
import { sliceSafeUtf16 } from "../feishu/cards/primitives.mjs";

// The Codex TUI composes a temporary structured turn. App Server 0.179
// exposes the transcript and output schema, not a separate recap RPC.
export const recapSchema = {
  type: "object", additionalProperties: false, required: ["summary", "next_action"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 700 },
    next_action: { type: ["string", "null"], maxLength: 200 },
  },
};

function transcript(turns) {
  const messages = [];
  let remaining = 12000;
  for (const turn of turns.slice(0, 8)) {
    if (!Array.isArray(turn?.items)) continue;
    for (let i = turn.items.length - 1; i >= 0 && remaining; i--) {
      const item = turn.items[i];
      const user = item?.type === "userMessage";
      if (!user && (item?.type !== "agentMessage" || item.phase === "commentary")) continue;
      const text = user && Array.isArray(item.content)
        ? item.content.filter(x => x?.type === "text" && typeof x.text === "string").map(x => x.text).join("\n")
        : !user && item.text;
      if (typeof text !== "string" || !text.trim()) continue;
      const content = sliceSafeUtf16(safeSummary(text), Math.min(2500, remaining));
      messages.unshift({ role: user ? "user" : "assistant", content });
      remaining -= content.length;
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
  const source = messages.length ? [inheritedPrompt, JSON.stringify({ history: messages })].join("\n") : prompt;
  return source + "\n用用户的语言返回 JSON。summary 为进度摘要，最多 700 字。next_action 为下一步，最多 200 字，没有则填 null。";
}

export function recapText(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error("RECAP_FORMAT"); }
  const summary = typeof value?.summary === "string" && value.summary.trim();
  const next = value?.next_action;
  if (!summary || Array.from(summary).length > 700 ||
      (next !== null && (typeof next !== "string" || Array.from(next.trim()).length > 200)) ||
      Object.keys(value).length !== 2) throw new Error("RECAP_FORMAT");
  return summary + (next?.trim() ? "\n\n**下一步**\n" + next.trim() : "");
}
