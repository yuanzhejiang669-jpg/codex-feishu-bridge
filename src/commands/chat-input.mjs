// One prompt per private chat. A form and a chat reply share the same single-use
// capability. Nothing is written to sessions, command history or callback values.
export function createChatInput({ runtime, pending, forms, allowed, current, input, reply, replace, receipt, materials }) {
  const expiryTimers = new Map();
  const clearCommands = new Set(["/plan", "/btw", "/side", "/steer", "/goal", "/new", "/reset",
    "/switch", "/resume", "/branch", "/fork", "/stop", "/stopall", "/clearqueue", "/clearqueueall"]);
  function finish(chat, token, note) {
    const form = forms.get(token);
    clearTimeout(expiryTimers.get(token));
    expiryTimers.delete(token);
    forms.delete(token);
    if (pending.get(chat)?.token === token) pending.delete(chat);
    form?.receipt?.close(note);
    if (form?.messageId) void replace(form.messageId, receipt("输入已结束", note));
  }
  function cancel(chat, note = "已恢复普通聊天。") {
    const slot = pending.get(chat);
    if (!slot) return;
    finish(chat, slot.token, note);
    slot.onCancel?.();
  }
  function start(chat, token, form, onCancel) {
    cancel(chat, "已由新的输入卡代替。");
    pending.set(chat, { token, sender: form.sender, onCancel });
    const timer = setTimeout(() => {
      expiryTimers.delete(token);
      if (pending.get(chat)?.token === token) pending.delete(chat);
      forms.delete(token);
      form.receipt?.close("本次输入已过期。");
      if (form.messageId) void replace(form.messageId, receipt("输入已过期", "已恢复普通聊天。需要时请重新打开。"));
    }, 10 * 60_000);
    timer.unref?.();
    expiryTimers.set(token, timer);
  }
  function take(event, command) {
    if (event.chat_type !== "p2p" || !event.sender_id || !event.message_id || event.cardReference) return;
    if (event.synthetic && (event.synthetic_source !== "card" || !command)) return;
    const chat = event.chat_id;
    const slot = pending.get(chat);
    const active = slot && forms.get(slot.token);
    materials?.observe(event, command, active);
    if (!slot || slot.sender !== event.sender_id) return;
    const steering = !event.synthetic && active?.kind === "steer" && command?.name === "/steer" && command.rest;
    if (command && !steering) {
      if (command.name === "/plan" && /^answer\s/.test(command.rest || "")) return;
      if (clearCommands.has(command.name)) cancel(chat, "已改用斜杠命令。");
      return;
    }
    const staged = materials?.stage(event, active, async () => {
      const source = runtime.attachSenderUnionId ? await runtime.attachSenderUnionId(event) : event;
      if (!allowed(source) || source.chat_id !== chat || source.sender_id !== slot.sender ||
          current(source)?.id !== active.sessionId) return null;
      return source;
    }, note => forms.get(slot.token) && reply(event, note));
    if (staged) return staged;
    const type = event.message_type || event.msg_type || "text";
    if (type !== "text" && type !== "post") return;
    const content = event.content;
    const text = String(steering || runtime.userTextFromContent?.(content, type) || "").trim();
    if (!text || (!steering && text.startsWith("/"))) return;
    const token = slot.token;
    // Reserve synchronously. A slow identity lookup must never route a second
    // message to this prompt, or send the first to a different task.
    pending.delete(chat);
    return async () => {
      try {
        const verified = runtime.attachSenderUnionId ? await runtime.attachSenderUnionId(event) : event;
        if (!allowed(verified) || verified.sender_id !== slot.sender || verified.chat_id !== chat) return;
        if (runtime.isMessageRecalled?.(verified.message_id)) {
          finish(chat, token, "消息已撤回。");
          return;
        }
        const form = forms.get(token);
        if (!form || form.chat !== chat || form.sender !== verified.sender_id) {
          return reply(verified, "本次输入已经失效，没有提交任务。");
        }
        const limit = form.kind === "answer" ? 2000 : 6000;
        if (text.length > limit || (!materials?.accepts(form.kind) && materials?.hasFile(verified))) {
          if (!pending.get(chat)) pending.set(chat, slot);
          else finish(chat, token, "请使用新卡片。");
          return reply(verified, text.length > limit
            ? `超过 ${limit} 字，未提交。请缩短后再发，或取消输入。`
            : "这个入口仅接收文字。本条图文没有提交，请单独发文字，或取消输入后把图文发给主任务。");
        }
        return await input(verified, current(verified), token, text, true);
      } catch {
        finish(chat, token, "请重新打开操作。");
        await reply(event, "未能确认这次输入的处理结果，请查看状态。不会作为普通任务重发。");
      }
    };
  }
  function dispose() {
    materials?.clear();
    for (const [token, timer] of expiryTimers) {
      clearTimeout(timer);
      forms.get(token)?.receipt?.close("本次输入已结束。");
    }
    expiryTimers.clear();
  }
  return { take, start, finish, cancel, dispose };
}
