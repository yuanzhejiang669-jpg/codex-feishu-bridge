import { sameResolvedPath } from "../config/paths.mjs";
import { commitThreadBinding } from "./thread-continuity.mjs";

// exec resume also accepts a display name or --last. Only a verified native
// id from this logical session is a suitable argument in a multi-Bot host.
const isId = value => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const mismatch = () => Object.assign(new Error("当前 Codex exec 绑定与会话、账号、渠道或工作目录不一致。"),
  { code: "EXEC_BINDING" });

export async function execBinding(session, settings, { workspace, load, busy, deleted }) {
  const threadId = session.codexThreadId || "";
  const cwd = session.codexWorkspace || workspace;
  const provider = settings.provider || "openai";
  if (settings.accountAlias || session.codexThreadTransition) throw mismatch();
  if (threadId) {
    if (!isId(threadId) || session.codexThreadAccount || deleted(threadId)) throw mismatch();
    const info = await load(threadId);
    const record = info?.record;
    if (!info?.resumeable || !record || (record.id && record.id !== threadId) ||
        (record.cwd && !sameResolvedPath(record.cwd, cwd)) ||
        (record.model_provider && record.model_provider !== provider) ||
        (session.codexThreadProvider && session.codexThreadProvider !== provider) ||
        (!record.model_provider && !session.codexThreadProvider) || busy(threadId) ||
        (session.codexThreadId || "") !== threadId || session.codexThreadTransition) throw mismatch();
  }
  return { cwd, provider, threadId };
}

export function acceptExecThread(session, bound, id, save) {
  if (!isId(id) || (bound.threadId && id !== bound.threadId) ||
      (session.codexThreadId || "") !== bound.threadId || session.codexThreadTransition) {
    throw Object.assign(new Error("Codex exec 返回的线程与请求不匹配。"), { code: "NATIVE_ACK_UNKNOWN" });
  }
  if (bound.threadId && session.codexThreadProvider === bound.provider) return;
  const lineage = [...(session.codexThreadLineage || [])];
  if (!lineage.some(x => x.threadId === id)) {
    lineage.push({ threadId: id, provider: bound.provider, account: "", fromThreadId: "", at: Date.now() });
  }
  commitThreadBinding(session, { threadId: id, provider: bound.provider, account: "", lineage }, save);
}
