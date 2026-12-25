import { randomBytes } from "node:crypto";
import { diagnosticField, redactDiagnostics } from "../logging/secret-values.mjs";
import { wrapCodeBlock } from "../feishu/cards/primitives.mjs";

// Only a pending, native request gets a ticket. The raw input remains with
// the caller. Never reconstruct arguments from the redacted display.
export function promptPreview(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, diagnosticField, 2);
  return redactDiagnostics(text)
    .replace(/((?:^|[\s?&])(?:--?)?(?:api[_-]?key|password|passwd|token|(?:auth|access|refresh)[_-]?token|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^&\s"\\]+)/gi, "$1[redacted]");
}

// A native question may outlive another approval on the same card.
export async function withPendingPrompt(state, refresh, action) {
  const count = delta => {
    if (!state) return;
    state.pendingNativePrompts = Math.max(0, (state.pendingNativePrompts || 0) + delta);
    try { refresh?.(); } catch { /* Presentation must not decide consent. */ }
  };
  count(1);
  try { return await action(); } finally { count(-1); }
}

// Shared transport only. Policy, native response format and effective scope
// belong to each adapter. Closing a turn revokes its tickets, including when
// the original Feishu delivery is still pending.
export function createNativePrompts({ sendMarkdown, owner, ttlMs = 30 * 60_000 }) {
  const tickets = new Map();
  const eligible = event => event?.chat_type === "p2p" && event.chat_id && event.sender_id &&
    owner?.(event) === true;
  const valid = entry => {
    try { return !entry.signal?.aborted && eligible(entry.event) && (!entry.valid || entry.valid()); }
    catch { return false; }
  };
  function cancelWhere(predicate) {
    for (const entry of tickets.values()) if (predicate(entry)) entry.finish(false, "expired");
  }

  async function ask({ event, title, details, signal, valid: current, input = false,
    parse = text => text, context, timeoutMs, onFinish }) {
    const token = randomBytes(8).toString("hex");
    const { promise, resolve } = Promise.withResolvers();
    const cancel = () => finish(false, "expired");
    let timer;
    function finish(value, reason) {
      if (!tickets.delete(token)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      try { onFinish?.(reason); } finally { resolve(value); }
    }
    const entry = { event, context, signal, valid: current, input, parse, finish };
    tickets.set(token, entry);
    if (!valid(entry)) { cancel(); return promise; }
    signal?.addEventListener("abort", cancel, { once: true });
    const lifetime = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(ttlMs, timeoutMs) : ttlMs;
    timer = setTimeout(cancel, lifetime);
    timer.unref?.();
    const lifetimeText = lifetime % 60_000 === 0 ? (lifetime / 60_000) + " 分钟" : (lifetime / 1000) + " 秒";
    const instructions = input
      ? "答复一次：" + "\x60/approve " + token + " 你的答复\x60。请勿提交密码、令牌等敏感信息。"
      : "允许一次：\x60/approve " + token + "\x60";
    Promise.resolve().then(() => {
      if (!tickets.has(token) || !valid(entry)) return cancel();
      const message = promptPreview(title) + "\n\n" + wrapCodeBlock(promptPreview(details), "json")
        + "\n\n" + instructions + "\n拒绝：\x60/deny " + token + "\x60"
        + "\n请求最长有效 " + lifetimeText + "。请核对回执尾号 " + token.slice(-6) + "，未收到回执时请勿重复授权。";
      return sendMarkdown(event.chat_id, message, "native-request-" + token, event.message_id || event.id);
    }).then(result => { if (result === false) finish(false, "delivery"); }, () => finish(false, "delivery"));
    return promise;
  }

  function answer(event, command) {
    const expired = "工具请求已过期或不属于当前用户。";
    const [, token, text] = /^(\w+)(?:\r\n|\s)?([\s\S]*)$/u.exec(command.rest ?? "") || [];
    const entry = tickets.get(token);
    if (!entry || event?.synthetic || event?.chat_id !== entry.event.chat_id ||
        event?.sender_id !== entry.event.sender_id || !eligible(event)) return expired;
    if (!valid(entry)) { entry.finish(false, "expired"); return expired; }
    const receipt = "（请求码尾号 " + token.slice(-6) + "）";
    if (command.name === "/deny") { entry.finish(false, "denied"); return "已拒绝本次请求。" + receipt; }
    if (command.name !== "/approve") return expired;
    if (entry.input) {
      if (!text?.trim()) return "请在请求码后填写本次答复。";
      let answer;
      try { answer = entry.parse(text); }
      catch { return "答复格式与原生请求不符，请检查后重新答复。"; }
      entry.finish(answer, "answered");
      return "已转交本次答复。" + receipt;
    }
    if (text?.trim()) return "单次授权只接收请求码。";
    entry.finish(true, "approved");
    return "已允许本次调用。" + receipt;
  }
  return { ask, answer, cancelWhere };
}
