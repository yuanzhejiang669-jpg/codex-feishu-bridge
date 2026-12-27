// One prompt per private chat. A form and a chat reply share the same single-use
// capability. Nothing is written to sessions, command history or callback values.
import { isBtwControl } from "./side-materials.mjs";
import { isCardEvent } from "../feishu/card-content.mjs";

export function createChatInput({ runtime, pending, forms, allowed, current, validForm, input, reply, replace, receipt, materials }) {
  const expiryTimers = new Map();
  const confirmations = new Map();
  const clearCommands = new Set(["/plan", "/btw", "/side", "/steer", "/goal", "/new", "/reset",
    "/switch", "/resume", "/branch", "/fork", "/stop", "/stopall", "/clearqueue", "/clearqueueall"]);
  function finish(chat, token, note) {
    const form = forms.get(token);
    clearTimeout(expiryTimers.get(token));
    expiryTimers.delete(token);
    forms.delete(token);
    for (const part of form?.uploads || []) part.release();
    if (pending.get(chat)?.token === token) pending.delete(chat);
    if (confirmations.get(chat) === token) confirmations.delete(chat);
    form?.receipt?.close(note);
    if (form?.messageId) void replace(form.messageId, receipt("输入已结束", note));
  }
  function cancel(chat, note = "已恢复普通聊天。") {
    if (confirmations.has(chat)) finish(chat, confirmations.get(chat), note);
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
      for (const part of form.uploads || []) part.release();
      form.receipt?.close("本次输入已过期。");
      if (form.messageId) void replace(form.messageId, receipt("输入已过期", "已恢复普通聊天。需要时请重新打开。"));
      onCancel?.();
    }, 10 * 60_000);
    timer.unref?.();
    expiryTimers.set(token, timer);
  }
  function take(event, command) {
    if (event.chat_type !== "p2p" || !event.sender_id || !event.message_id) return;
    if (event.synthetic && (event.synthetic_source !== "card" || !command)) return;
    if (event.synthetic && command.name === "/steer" && event.targetRunMessageId) return;
    const chat = event.chat_id;
    const slot = pending.get(chat);
    const active = slot && forms.get(slot.token);
    // Reserve a forward as material synchronously, even for a text-only
    // card. It must not answer the form or race the ordinary chat queue.
    const forwarded = isCardEvent(event);
    if (active && slot.sender === event.sender_id && forwarded) {
      if (!materials?.accepts(active.kind)) return () => reply(event, "当前输入只接收文字，转发卡片没有提交。");
      command = null;
    } else if (event.cardReference) return;
    if (!slot && confirmations.has(chat) && !event.synthetic) {
      const proposal = forms.get(confirmations.get(chat));
      if (!proposal) confirmations.delete(chat);
      else if (proposal.sender === event.sender_id && (forwarded || materials.hasFile(event) ||
          runtime.attachmentIntake?.isAttachmentOnlyEvent(event) || ["file", "image", "audio", "media", "video"].includes(event.message_type || event.msg_type))) {
        return () => reply(event, "目标正在等待确认。本条附件没有加入目标，也没有转入普通暂存。请取消目标，重新选好附件再确认。");
      }
    }
    // A second addressed question arriving during verification is its own
    // submission. The first one already owns the form and its downloads.
    if ((slot?.claimed || active?.submitting) && slot?.sender === event.sender_id &&
        ["/btw", "/side"].includes(command?.name) && command.rest && !isBtwControl(command)) {
      materials?.observe(event, command);
      return;
    }
    materials?.observe(event, command, active);
    if (!slot || slot.sender !== event.sender_id) return;
    // Addressed controls and explicit questions must not close a different
    // input card, consume a pending plan answer, or inherit that card's files.
    if (isBtwControl(command) || (["/btw", "/side"].includes(command?.name) &&
        !["btw", "follow"].includes(active?.kind))) return;
    if (command?.name === "/plan" && !["plan", "answer", "adjust"].includes(active?.kind) &&
        /^(?:cancel|answer)(?:\s|$)/.test(command.rest || "")) return;
    // Reuse the exact selection on the open card, including removals from a
    // follow-up or a revision. A matching slash command is another submit.
    // /goal is a native slash command on Claude and Antigravity. It still
    // belongs to an open goal form, including its existing file selection.
    if (!event.synthetic && !forwarded && !command && active?.kind === "goal") {
      const raw = runtime.userTextFromContent?.(event.content, event.message_type || event.msg_type);
      const match = /^\/goal(?:\r\n|\s)([\s\S]+)$/i.exec(raw);
      if (match) command = { name: "/goal", rest: match[1] };
    }
    const rest = !event.synthetic && command?.rest;
    const submit = rest && (
      (active?.kind === "goal" && command.name === "/goal" && !/^(?:status|view|pause|resume|clear|delete|remove)$/i.test(rest) && rest) ||
      (active?.kind === "steer" && command.name === "/steer" && rest) ||
      (["btw", "follow"].includes(active?.kind) && ["/btw", "/side"].includes(command.name) &&
        !/^(?:cancel|clear)$/.test(rest) && rest) ||
      (command.name === "/plan" && active?.kind === "plan" && !/^(?:confirm|cancel|answer|adjust)(?:\s|$)/.test(rest) && rest) ||
      (command.name === "/plan" && active?.kind === "adjust" && /^adjust(?:\r\n|\s)([\s\S]+)$/.exec(rest)?.[1]));
    if (command && !submit) {
      if (command.name === "/plan" && /^answer\s/.test(command.rest || "")) return;
      if (materials?.hasFile(event) || (active?.uploads?.length && command.name === "/cron" && /^\s*add\s/i.test(command.rest))) {
        return () => reply(event, "当前输入卡正在等待要求。本条命令及附件没有提交，也没有转入普通暂存。请先提交或取消原输入。");
      }
      if (active?.uploads?.length && ["/btw", "/side", "/plan", "/steer", "/goal"].includes(command.name) &&
          !/^(?:cancel|clear|stop)$/.test(command.rest || "")) {
        return () => reply(event, "已有输入卡选用了附件。请先提交或取消原输入，本次命令没有执行。");
      }
      if (!command.rest && ((command.name === "/plan" && active?.kind === "plan") ||
        (["/btw", "/side"].includes(command.name) && active?.kind === "btw"))) return;
      if (clearCommands.has(command.name)) cancel(chat, "已改用斜杠命令。");
      return;
    }
    if (slot.claimed || active?.submitting) {
      if (submit || forwarded || materials?.hasFile(event) || runtime.attachmentIntake?.isAttachmentOnlyEvent(event) ||
          ["file", "image", "audio", "media", "video"].includes(event.message_type || event.msg_type)) {
        return () => reply(event, "正在核对上一条输入。本条没有追加，请等结果后再发。");
      }
      return;
    }
    const staged = materials?.stage(event, active, async () => {
      const source = runtime.attachSenderUnionId ? await runtime.attachSenderUnionId(event) : event;
      if (!allowed(source) || source.chat_id !== chat || source.sender_id !== slot.sender || forms.get(slot.token) !== active) return null;
      if (!validForm(active, current(source))) {
        finish(chat, slot.token, "会话或原任务已变化，本条附件未提交。");
        await reply(source, "原输入已过期，本条附件未提交。请从当前会话重新打开后再发。");
        return null;
      }
      return source;
    }, note => forms.get(slot.token) && reply(event, note));
    if (staged) return staged;
    if (forwarded) return () => reply(event, "本条卡片没有加入当前输入。请核对输入卡后重发。");
    const type = event.message_type || event.msg_type || "text";
    const content = event.content;
    const text = String(submit || runtime.userTextFromContent?.(content, type) || "");
    const attachment = materials?.hasFile(event);
    if (["image", "file", "audio", "media", "video"].includes(type) && !(attachment && text.trim())) {
      return () => reply(event, "本条附件没有加入当前输入，也没有转入普通暂存。请核对当前输入卡后重发。");
    }
    if (type !== "text" && type !== "post" && !attachment) return;
    if (!text.trim() || (!submit && text.startsWith("/"))) {
      if (attachment || runtime.attachmentIntake?.isAttachmentOnlyEvent(event)) {
        return () => reply(event, "这条附件没有加入当前输入，也没有转入普通暂存。请单独发送附件，再提交要求。");
      }
      if (!text.trim()) return () => reply(event, "请填写文字后再提交，已选附件保留。");
      return;
    }
    const token = slot.token;
    // Reserve synchronously. A slow identity lookup must never route a second
    // message to this prompt, or send the first to a different task.
    slot.claimed = true;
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
        if (!materials?.accepts(form.kind) && materials?.hasFile(verified)) {
          return reply(verified, "这个入口仅接收文字。本条图文没有提交，请单独发文字，或取消输入后把图文发给主任务。");
        }
        return await input(verified, current(verified), token, text, true);
      } catch {
        finish(chat, token, "请重新打开操作。");
        await reply(event, "未能确认这次输入的处理结果，请查看状态。不会作为普通任务重发。");
      } finally {
        slot.claimed = false;
      }
    };
  }
  function dispose() {
    confirmations.clear();
    materials?.clear();
    for (const [token, timer] of expiryTimers) {
      clearTimeout(timer);
      for (const part of forms.get(token)?.uploads || []) part.release();
      forms.get(token)?.receipt?.close("本次输入已结束。");
    }
    expiryTimers.clear();
  }
  return { take, start, finish, cancel, dispose, confirm: (chat, token) => confirmations.set(chat, token) };
}
