import { randomUUID } from "node:crypto";
import {

  DELETE_CONFIRM_ARG_PATTERN,
  decodeEffort,
  FORM_SUBMIT_NAMES,
  KEEP_EFFORT_SENTINEL,
  MODEL_ID_ARG_PATTERN, MODEL_CHOICE_TOKEN,
  PROVIDER_ID_ARG_PATTERN,
  SWITCH_SESSION_ARG_PATTERN,
} from "./cards/action-cards.mjs";
import { RUN_BUTTON_MARKER } from "./cards/run-card-buttons.mjs";
import { parseTaskSubmit, TASK_ACTIONS, taskArg } from "./cards/task-controls.mjs";

// Each static button behaves as if the owner had typed `text` into the chat.
export const RUN_BUTTON_ACTIONS = Object.freeze({
  stop: Object.freeze({ text: "/stop", anchor: "⏹ 停止当前任务（来自卡片按钮）", requireActive: true, shortDebounce: true }),
  stop_queue: Object.freeze({ text: "/stop queue", anchor: "⏹ 停止当前任务并清空本聊天队列（来自卡片按钮）", requireActive: true, shortDebounce: true }),
  continue: Object.freeze({ text: "继续", anchor: "▶️ 继续（来自卡片按钮）" }),
  compact: Object.freeze({ text: "/compact", anchor: "🗜️ 压缩上下文（来自卡片按钮）", shortDebounce: true }),
  list: Object.freeze({ text: "/list", anchor: "📋 会话列表（来自卡片按钮）", shortDebounce: true }),
  status: Object.freeze({ text: "/status", anchor: "ℹ️ 查看状态（来自卡片按钮）", shortDebounce: true }),
  model_list: Object.freeze({ text: "/model list", anchor: "🤖 模型列表（来自卡片按钮）", shortDebounce: true }),
  model_refresh: Object.freeze({ text: "/model refresh", anchor: "🔄 刷新模型列表（来自卡片按钮）", shortDebounce: true }),
  clear_model: Object.freeze({ text: "/model clear", anchor: "↩️ 恢复默认模型与强度（来自卡片按钮）", shortDebounce: true }),
  save_model_current: Object.freeze({ text: "/model save", anchor: "💾 保存当前模型与强度为全局默认（来自卡片按钮）", shortDebounce: true }),
  provider_list: Object.freeze({ text: "/provider list", anchor: "🔌 渠道列表（来自卡片按钮）", shortDebounce: true }),
  clear_provider: Object.freeze({ text: "/provider clear", anchor: "↩️ 恢复默认渠道（来自卡片按钮）", shortDebounce: true }),
  save_provider_current: Object.freeze({ text: "/provider save", anchor: "💾 保存当前渠道为全局默认（来自卡片按钮）", shortDebounce: true }),
  cron_list: Object.freeze({ text: "/cron list", anchor: "⏰ 定时任务列表（来自卡片按钮）", shortDebounce: true }),
  reset: Object.freeze({ text: "/reset", anchor: "🔄 清空当前会话上下文（来自卡片按钮）" }),
  new: Object.freeze({ text: "/new", anchor: "🆕 新会话（来自卡片按钮）" }),
  queue: Object.freeze({ text: "/queue", anchor: "📥 查看等待队列（来自卡片按钮）", shortDebounce: true }),
  clear_queue: Object.freeze({ text: "/clearqueue", anchor: "🧹 清空本聊天等待队列（来自卡片按钮）", shortDebounce: true }),
  help: Object.freeze({ text: "/help", anchor: "❓ 全部命令帮助（来自卡片按钮）", shortDebounce: true }),
});

export const SPECIAL_CARD_ACTIONS = Object.freeze([
  "reset_request", "reset_confirm", "reset_cancel",
  "more",
  "retry",
  "switch_session",
  "confirm_delete",
  "set_effort",
  "apply_model_form",
  "apply_provider_form",
]);

const FORM_SUBMIT_MAP = new Map([
  [FORM_SUBMIT_NAMES.model_p2p, { action: "apply_model_form", chatType: "p2p" }],
  [FORM_SUBMIT_NAMES.model_group, { action: "apply_model_form", chatType: "group" }],
  [FORM_SUBMIT_NAMES.provider_p2p, { action: "apply_provider_form", chatType: "p2p" }],
  [FORM_SUBMIT_NAMES.provider_group, { action: "apply_provider_form", chatType: "group" }],
]);

function parseJsonObject(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function validateScope(raw) {
  const scope = String(raw ?? "").trim().toLowerCase();
  if (!scope || scope === "session") return "session";
  if (scope === "save") return "save";
  return null;
}

function validateOptionalEffort(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value || value === KEEP_EFFORT_SENTINEL) return "";
  return decodeEffort(value);
}

function parseFormSubmitAction(event) {
  const actionName = String(event?.action_name || "").trim();
  const spec = FORM_SUBMIT_MAP.get(actionName);
  if (!spec) return null;
  const form = parseJsonObject(event?.form_value);
  if (!form) return null;
  const chatId = String(event?.chat_id || "").trim();
  const runMessageId = String(event?.message_id || event?.event_id || "").trim();
  if (!chatId || !runMessageId) return null;

  const scope = validateScope(form.scope);
  if (!scope) return null;
  const effort = validateOptionalEffort(form.effort);
  if (effort === null) return null;

  if (spec.action === "apply_model_form") {
    const model = String(form.model ?? "").trim();
    if (model && !MODEL_ID_ARG_PATTERN.test(model) && !MODEL_CHOICE_TOKEN.test(model)) return null;
    if (!model && !effort && scope !== "save") return null;
    const arg = `${scope}:${model}:${effort}`;
    return {
      action: spec.action,
      arg,
      form: { model, effort, scope },
      runMessageId,
      chatId,
      chatType: spec.chatType,
      cardMessageId: String(event?.message_id || ""),
      operatorOpenId: String(event?.operator_id || ""),
      eventId: String(event?.event_id || ""),
      operatorUnionId: String(event?.operator_union_id || event?.operator?.union_id || ""),
    };
  }

  const provider = String(form.provider ?? "").trim();
  if (provider && !PROVIDER_ID_ARG_PATTERN.test(provider)) return null;
  if (!provider && scope !== "save") return null;
  const arg = `${scope}:${provider}:${effort}`;
  return {
    action: spec.action,
    arg,
    form: { provider, effort, scope },
    runMessageId,
    chatId,
    chatType: spec.chatType,
    cardMessageId: String(event?.message_id || ""),
    operatorOpenId: String(event?.operator_id || ""),
    eventId: String(event?.event_id || ""),
    operatorUnionId: String(event?.operator_union_id || event?.operator?.union_id || ""),
  };
}

function validateSpecialActionArg(action, rawArg) {
  const arg = String(rawArg ?? "").trim();
  if (TASK_ACTIONS.has(action)) return taskArg(action, arg);
  if (action === "switch_session") {
    return SWITCH_SESSION_ARG_PATTERN.test(arg) && Number.isSafeInteger(Number(arg)) ? arg : null;
  }
  if (action === "confirm_delete") {
    return DELETE_CONFIRM_ARG_PATTERN.test(arg) && /\d/.test(arg) ? arg : null;
  }
  if (action === "set_effort") {
    const normalized = arg.toLowerCase();
    return decodeEffort(normalized);
  }
  return "";
}

// Returns null for anything that is not one of our bridge interactive card controls.
export function parseRunButtonAction(event) {
  const actionTag = String(event?.action_tag || "");
  if (actionTag === "button" && String(event?.action_name || "").startsWith("cfb_task_")) return parseTaskSubmit(event);
  if (actionTag !== "button" && actionTag !== "select_static") return null;
  if (actionTag === "button" && FORM_SUBMIT_MAP.has(String(event?.action_name || "").trim())) {
    return parseFormSubmitAction(event);
  }
  let value = parseJsonObject(event?.action_value);
  if (!value || value.bridge !== RUN_BUTTON_MARKER) return null;
  const action = String(value.action || "");
  if (actionTag === "select_static" && !["switch_session", "changes"].includes(action)) return null;
  if (actionTag === "select_static" && action === "changes" &&
      (!/^[a-f0-9]{16}$/.test(value.arg) || !String(event.option || "").startsWith(value.arg + "."))) return null;
  if (action === "apply_model_form" || action === "apply_provider_form") return null;
  const isStatic = Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, action);
  const isSpecial = SPECIAL_CARD_ACTIONS.includes(action) || TASK_ACTIONS.has(action);
  if (!isStatic && !isSpecial) return null;

  let arg = "";
  if (isSpecial) {
    const rawArg = actionTag === "select_static" ? (event?.option ?? value.arg) : value.arg;
    const validated = validateSpecialActionArg(action, rawArg);
    if (validated === null) return null;
    arg = validated;
  }

  const runMessageId = String(value.run_message_id || "");
  const chatId = String(value.chat_id || "");
  const chatType = String(value.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return null;
  if (event?.chat_id && String(event.chat_id) !== chatId) return null;
  if (event.chat_type && event.chat_type !== chatType) return null;
  if (TASK_ACTIONS.has(action) && (chatType !== "p2p" || !event.chat_id || !event.message_id)) return null;
  const operatorUnionId = String(event?.operator_union_id || event?.operator?.union_id || "").trim();
  const chatScoped = value.scope === "chat";
  const runScoped = value.scope === "run" && ["continue", "retry"].includes(action);
  if (runScoped && (chatType !== "p2p" || !event.chat_id || !event.message_id)) return null;
  return {
    action,
    ...(runScoped && { runScoped: true }),
    ...(arg ? { arg } : {}),
    ...(chatScoped ? { chatScoped: true } : {}),
    runMessageId,
    chatId,
    chatType,
    cardMessageId: String(event?.message_id || ""),
    operatorOpenId: String(event?.operator_id || ""),
    ...(operatorUnionId ? { operatorUnionId } : {}),
    eventId: String(event?.event_id || ""),
  };
}

export function createCardActionHandler({
  isOwner,
  isRunActive,
  sendAnchor,
  enqueueSynthetic,
  notify,
  sendQuickActionsPanel = null,
  handleTaskAction = null,
  canRepeatTaskAction = null,
  sendResetConfirmCard = null,
  getRunPrompt = null,
  getRetryInput = null,
  getRunGuard = null,
  getSwitchTarget = null,
  modelChoices = null,
  log = () => {},
  now = () => Date.now(),
  dedupeWindowMs = 10 * 60_000,
  shortDebounceMs = 3_000,
} = {}) {
  const recent = new Map();
  const resetConfirmations = new Map();

  function seenRecently(key, windowMs) {
    const t = now();
    for (const [k, entry] of recent) {
      if (t - entry.at > entry.windowMs) recent.delete(k);
    }
    const existing = recent.get(key);
    if (existing && t - existing.at <= existing.windowMs) return true;
    recent.set(key, { at: t, windowMs });
    return false;
  }

  async function dispatchSynthetic(parsed, { text, anchorText }) {
    const requireGuard = parsed.runScoped || (parsed.chatType === "p2p" && parsed.action === "retry" && getRunGuard);
    const sessionGuard = requireGuard ? getRunGuard?.(parsed) : "";
    if (requireGuard && !sessionGuard) {
      await notify(parsed.chatId, "旧任务卡已失效。请从当前会话的最新回复继续，或重新发送原始需求。", parsed.cardMessageId);
      return;
    }
    const direct = new Set(["model_list", "model_refresh", "provider_list", "set_effort", "apply_model_form", "apply_provider_form", "save_model_current", "clear_model", "save_provider_current", "clear_provider", "list", "switch_session", "status", "help", "cron_list", "queue", "clear_queue", "stop", "stop_queue", "confirm_delete", "reset_confirm", "new", "compact"]);
    const useDirect = direct.has(parsed.action);
    const anchor = useDirect ? { messageId: `synthetic_action_${parsed.eventId || randomUUID()}`, chatId: parsed.chatId } : await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: parsed.chatId,
      text: anchorText,
      dedupeKey: `card:${parsed.eventId || `${parsed.runMessageId}:${parsed.action}:${parsed.arg || ""}:${now()}`}`,
    });
    if (anchor.chatId !== parsed.chatId) {
      await notify(parsed.chatId, "回执会话与操作来源不一致，未提交。", parsed.cardMessageId);
      return;
    }
    enqueueSynthetic({
      source: "card",
      ...(sessionGuard && { sessionGuard }),
      ...(!parsed.chatScoped && ["stop", "stop_queue"].includes(parsed.action) && { targetRunMessageId: parsed.runMessageId }),
      ...(parsed.action === "retry" && { retryRunMessageId: parsed.runMessageId }),
      ...(parsed.action === "confirm_delete" && { deletePreviewMessageId: parsed.runMessageId }),
      anchor,
      ...(useDirect && { eventId: parsed.eventId, replyToMessageId: parsed.cardMessageId }),
      chatType: parsed.chatType,
      senderOpenId: parsed.operatorOpenId,
      senderUnionId: parsed.operatorUnionId || "",
      text,
    });
    log("INFO", "card action dispatched", {
      eventId: parsed.eventId,
      action: parsed.action,
      ...(parsed.arg ? { arg: parsed.arg } : {}),
      anchorMessageId: anchor.messageId,
    });
  }

  return async function handleCardAction(event) {
    const receivedAt = now();
    const parsed = parseRunButtonAction(event);
    if (!parsed) {
      log("INFO", "card action ignored: not a bridge run button", { eventId: event?.event_id, actionTag: event?.action_tag });
      return;
    }
    if (!(await isOwner({ openId: parsed.operatorOpenId, unionId: parsed.operatorUnionId || "" }))) {
      log("WARN", "card action rejected: operator is not the bot owner", { eventId: parsed.eventId, operator: parsed.operatorOpenId });
      return;
    }

    if (TASK_ACTIONS.has(parsed.action) || parsed.action === "task_input") {
      const key = `task:${parsed.chatId}:${parsed.cardMessageId}:${parsed.action}:${parsed.arg || ""}`;
      if (parsed.eventId && seenRecently("event:" + parsed.eventId, dedupeWindowMs)) return;
      if (seenRecently(key, shortDebounceMs)) {
        // A fresh click after a rejected input or on a new page can have
        // the same action and token. The upstream event id is still single-use.
        if (!parsed.eventId || !canRepeatTaskAction?.(parsed)) return;
        recent.set(key, { at: now(), windowMs: shortDebounceMs });
      }
      await handleTaskAction?.({ ...parsed, receivedAt });
      return;
    }

    if (parsed.action === "more") {
      const key = `more:${parsed.chatId}:${parsed.cardMessageId || parsed.runMessageId}`;
      if (seenRecently(key, shortDebounceMs)) {
        log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action });
        return;
      }
      if (typeof sendQuickActionsPanel === "function") {
        const sent = await sendQuickActionsPanel({
          compactMenu: true,
          sourceEvent: { chat_id: parsed.chatId, chat_type: parsed.chatType, sender_id: parsed.operatorOpenId,
            sender_union_id: parsed.operatorUnionId || "" },
          chatId: parsed.chatId,
          chatType: parsed.chatType,
          runMessageId: parsed.runMessageId,
          eventId: parsed.eventId,
        });
        if (sent === false) {
          await notify(parsed.chatId, "快捷操作卡片发送失败，可直接发送 /help 查看全部命令。", parsed.cardMessageId || parsed.runMessageId);
        }
      }
      return;
    }

    const staticSpec = Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, parsed.action)
      ? RUN_BUTTON_ACTIONS[parsed.action]
      : null;
    const useShortDebounce = Boolean(
      staticSpec?.shortDebounce
      || parsed.chatScoped
      || parsed.action === "switch_session"
      || parsed.action === "set_effort"
      || parsed.action === "apply_model_form"
      || parsed.action === "apply_provider_form",
    );
    if (parsed.action === "reset_request") {
      const reqKey = `reset_request:${parsed.chatId}:${parsed.cardMessageId || parsed.runMessageId}`;
      if (seenRecently(reqKey, shortDebounceMs)) {
        log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action });
        return;
      }
      for (const [key, value] of resetConfirmations) if (value.expiresAt < now()) resetConfirmations.delete(key);
      if (resetConfirmations.size >= 200) resetConfirmations.delete(resetConfirmations.keys().next().value);
      resetConfirmations.set(parsed.runMessageId, { chatId: parsed.chatId, expiresAt: now() + 2 * 60_000 });
      const sent = await sendResetConfirmCard?.({
        chatId: parsed.chatId,
        chatType: parsed.chatType,
        runMessageId: parsed.runMessageId,
        eventId: parsed.eventId,
      });
      if (sent === false) {
        resetConfirmations.delete(parsed.runMessageId);
        await notify(parsed.chatId, "确认卡片发送失败，请直接发送 /reset。", parsed.cardMessageId || parsed.runMessageId);
      }
      return;
    }
    if (parsed.action === "reset_cancel") {
      const confirmation = resetConfirmations.get(parsed.runMessageId);
      if (!confirmation || confirmation.chatId !== parsed.chatId || confirmation.expiresAt < now()) {
        resetConfirmations.delete(parsed.runMessageId);
        await notify(parsed.chatId, "清空确认已过期，请重新点击“清空重置”。", parsed.cardMessageId || parsed.runMessageId);
        return;
      }
      resetConfirmations.delete(parsed.runMessageId);
      await notify(parsed.chatId, "已取消清空会话。", parsed.cardMessageId || parsed.runMessageId);
      return;
    }
    if (parsed.action === "reset_confirm") {
      const confirmation = resetConfirmations.get(parsed.runMessageId);
      resetConfirmations.delete(parsed.runMessageId);
      if (!confirmation || confirmation.chatId !== parsed.chatId || confirmation.expiresAt < now()) {
        await notify(parsed.chatId, "清空确认已过期，请重新点击“清空重置”。", parsed.cardMessageId || parsed.runMessageId);
        return;
      }
      await dispatchSynthetic(parsed, { text: "/reset", anchorText: "🔄 清空当前会话上下文（来自确认卡片）" });
      return;
    }
    if (staticSpec?.requireActive && parsed.eventId && seenRecently("event:" + parsed.eventId, dedupeWindowMs)) return;
    const dedupeKey = `${parsed.runMessageId}:${parsed.action}${parsed.chatScoped ? ":chat" : ""}${parsed.arg ? `:${parsed.arg}` : ""}`;
    if (seenRecently(dedupeKey, useShortDebounce ? shortDebounceMs : dedupeWindowMs)) {
      log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action, runMessageId: parsed.runMessageId });
      return;
    }

    if (staticSpec?.requireActive && !isRunActive(parsed.runMessageId, parsed.chatScoped ? parsed.chatId : "")) {
      recent.delete(dedupeKey);
      await notify(parsed.chatId, "这个任务已经结束，无需停止。", parsed.cardMessageId || parsed.runMessageId);
      return;
    }

    if (parsed.action === "retry") {
      const promptText = getRetryInput
        ? getRetryInput(parsed.runMessageId, parsed.chatId)?.text
        : getRunPrompt?.(parsed.runMessageId, parsed.chatId);
      if (!promptText) {
        await notify(parsed.chatId, "无法完整读取原消息，请将原文和附件一起重发。", parsed.cardMessageId || parsed.runMessageId);
        return;
      }
      await dispatchSynthetic(parsed, { text: promptText, anchorText: "🔄 重试上一条消息（来自卡片按钮）" });
      return;
    }

    if (parsed.action === "switch_session") {
      const target = getSwitchTarget ? getSwitchTarget(parsed) : parsed.arg;
      if (!target) {
        await notify(parsed.chatId, "这个会话列表已失效，请重新发送 /list。", parsed.cardMessageId);
        return;
      }
      await dispatchSynthetic(parsed, {
        text: `/switch ${target}`,
        anchorText: `🔀 切换到会话 #${parsed.arg}（来自卡片按钮）`,
      });
      return;
    }

    if (parsed.action === "confirm_delete") {
      await dispatchSynthetic(parsed, {
        text: `/confirm delete ${parsed.arg}`,
        anchorText: `🗑️ 确认删除会话 ${parsed.arg}（来自卡片按钮）`,
      });
      return;
    }

    if (parsed.action === "set_effort") {
      await dispatchSynthetic(parsed, {
        text: `/model effort ${parsed.arg}`,
        anchorText: `🧠 切换当前会话思考强度为 ${parsed.arg}（来自卡片按钮）`,
      });
      return;
    }

    if (parsed.action === "apply_model_form") {
      const { model: value, effort, scope } = parsed.form || {};
      const model = MODEL_CHOICE_TOKEN.test(value) ? modelChoices?.resolve(parsed.chatId, value) : value;
      if (value && !model) {
        await notify(parsed.chatId, "这个模型选项已失效，请刷新当前会话的模型列表。", parsed.cardMessageId);
        return;
      }
      const isSave = scope === "save";
      let text = "";
      if (model && effort) text = isSave ? `/model save ${model} ${effort}` : `/model ${model} ${effort}`;
      else if (model) text = isSave ? `/model save ${model}` : `/model ${model}`;
      else if (effort) text = isSave ? `/model save effort ${effort}` : `/model effort ${effort}`;
      else text = "/model save";
      const scopeLabel = isSave ? "全局默认" : "当前会话";
      const detail = [model, effort].filter(Boolean).join(" · ") || "当前配置";
      await dispatchSynthetic(parsed, {
        text,
        anchorText: `🤖 ${isSave ? "保存" : "切换"}${scopeLabel}模型设置：${detail}（来自卡片表单）`,
      });
      return;
    }

    if (parsed.action === "apply_provider_form") {
      const { provider, effort, scope } = parsed.form || {};
      const isSave = scope === "save";
      let text = "";
      if (provider && effort) text = isSave ? `/provider save ${provider} ${effort}` : `/provider ${provider} ${effort}`;
      else if (provider) text = isSave ? `/provider save ${provider}` : `/provider ${provider}`;
      else text = "/provider save";
      const scopeLabel = isSave ? "全局默认" : "当前会话";
      const detail = [provider, effort ? `强度 ${effort}` : ""].filter(Boolean).join(" · ") || "当前渠道";
      await dispatchSynthetic(parsed, {
        text,
        anchorText: `🔌 ${isSave ? "保存" : "切换"}${scopeLabel}渠道：${detail}（来自卡片表单）`,
      });
      return;
    }

    try {
      await dispatchSynthetic(parsed, { text: staticSpec.text, anchorText: staticSpec.anchor });
    } catch (error) {
      if (!staticSpec.requireActive) throw error;
      recent.delete(dedupeKey);
      log("WARN", "stop dispatch unconfirmed", { eventId: parsed.eventId });
      await notify(parsed.chatId, "停止请求未确认，请核对当前任务后重新点击停止。", parsed.cardMessageId);
    }
  };
}
