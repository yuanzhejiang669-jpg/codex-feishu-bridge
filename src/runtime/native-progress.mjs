import { ambiguousWrite } from "../feishu/write-outcome.mjs";

// For synchronous observations only. Identity checks, locks, permission
// decisions and recording a submission BEFORE dispatch stay fail-closed.
export function recordNativeProgress(save, { log, engine, phase, state }) {
  try {
    save();
    return true;
  } catch (error) {
    log?.("WARN", "native observation could not be persisted", { engine, phase, code: error?.code });
    if (state?.meta && phase !== "diagnostic") {
      state.meta.persistenceWarning = "本机未能保存部分会话状态，重启前请核对原生会话。";
    }
    return false;
  }
}

// Queue the result synchronously before releasing the next background chunk.
// A failed or unconfirmed Feishu write never re-enters the native engine.
export function flushBackgroundResult(entry, { engine, log, saveSessions, sendMarkdown, sendText, getInteractionFeatures }) {
  if (!entry) return Promise.resolve();
  clearTimeout(entry.flushTimer);
  entry.flushTimer = null;
  const text = entry.outOfTurnText;
  if (!text?.trim()) return entry.flushChain;
  const tag = engine.toLowerCase() + "-background-wakeup-" + (++entry.flushSeq);
  const deliver = async () => {
    recordNativeProgress(() => {
      entry.session.messages ||= [];
      entry.session.messages.push({ role: "assistant", content: text, at: Date.now() });
      entry.session.updatedAt = Date.now();
      saveSessions();
    }, { engine, phase: "background", log });
    try {
      await sendMarkdown(entry.chatId, "**" + engine + " 后台任务进展**\n\n" + text, tag, entry.replyMessageId);
    } catch (error) {
      const unknown = error?.code === "FEISHU_DELIVERY_UNKNOWN" || ambiguousWrite(error?.message || error);
      log?.("WARN", "background result delivery failed", { engine, tag, unknown, code: error?.code });
      const key = getInteractionFeatures?.()?.tasks?.keepResult?.(entry.event, entry.session, text);
      const status = unknown ? "发送结果未确认，请先核对聊天记录。" : "发送失败。";
      const hint = key ? "30 分钟内可用 /status result " + key + " 取回原回复，无需重跑。" : "请核对原生会话。";
      await sendText?.(entry.chatId, "后台回复" + status + hint, tag + "-notice", entry.replyMessageId);
    }
  };
  entry.flushChain = entry.flushChain.then(deliver, deliver).catch(error => {
    log?.("WARN", "background result notice unavailable", { engine, tag, code: error?.code });
  });
  entry.outOfTurnText = "";
  if (engine === "Antigravity" && entry.client && !entry.client.turnActive) entry.client.text = "";
  return entry.flushChain;
}
