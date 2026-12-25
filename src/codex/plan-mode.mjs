import { checkPlan, planError } from "../runtime/native-plan.mjs";

// Collaboration mode is thread state on a live server. Leave unrelated
// threads alone, including ones whose mode was chosen in another client.
const planning = new WeakMap();

export function rememberMode(client, params) {
  const mode = params.collaborationMode?.mode;
  if (mode === "plan") {
    if (!planning.has(client)) planning.set(client, new Set());
    planning.get(client).add(params.threadId);
  } else if (mode === "default") planning.get(client)?.delete(params.threadId);
}

export async function applyPlanMode(client, params, plan, binding, selected) {
  const { threadId } = params;
  if (!plan && !planning.get(client)?.has(threadId)) return;
  if (plan?.cursor) {
    // Only request the latest header. Never load messages or resend the plan.
    const page = await client.request("thread/turns/list", {
      threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded",
    }, 15000);
    const last = page?.data?.[0];
    if (last?.status !== "completed") throw planError();
    checkPlan(plan, threadId, last.id, binding);
  } else checkPlan(plan, threadId);
  const current = client.lastThreadModel?.id === threadId ? client.lastThreadModel : null;
  const model = selected.model || current?.model;
  if (!model) throw planError("PLAN_MODE");
  params.collaborationMode = {
    mode: plan?.action === "plan" ? "plan" : "default",
    settings: { model, reasoning_effort: selected.reasoning || current?.reasoningEffort || null, developer_instructions: null },
  };
}
