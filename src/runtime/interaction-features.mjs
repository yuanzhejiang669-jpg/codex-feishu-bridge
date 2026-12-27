import fs from "node:fs";
import path from "node:path";
import { handleCronCommand as runCronCommand } from "../commands/cron-command.mjs";
import { createBotMenuHandler } from "../feishu/bot-menu.mjs";
import { createCardActionHandler } from "../feishu/card-actions.mjs";
import { createTaskInteractions } from "../commands/task-interactions.mjs";
import { attachmentFingerprint } from "../commands/side-materials.mjs";
import {
  buildDeleteConfirmCard,
  buildModelControlCard,
  createModelChoices,
  buildProviderControlCard,
  buildQuickActionsCard,
  buildResetConfirmCard,
  buildSessionListCard,
  sendInteractiveCard,
} from "../feishu/cards/action-cards.mjs";
import { createDocCommentHandler } from "../feishu/doc-comments.mjs";
import { createCronJobs, startCronScheduler } from "./cron-jobs.mjs";
import { FEATURE_EVENT_KEYS } from "./features.mjs";
import { createOwnerGuard } from "./owner-guard.mjs";
import { buildSyntheticEvent, sendAnchorMessage } from "./synthetic-events.mjs";

export { applyFeatureConfig } from "./features.mjs";

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// One controller for all v0.10.44+ interaction features. `runtime` is the main bridgeRuntime object;
// everything is read lazily from it so the controller can be created after the command router.
export function createInteractionFeatures(runtime) {
  const { CONFIG, log } = runtime;
  const features = CONFIG.features || {};

  const isOwner = createOwnerGuard({
    CONFIG,
    activeOwnerFile: runtime.activeOwnerFile,
    resolveUserUnionId: (openId) => runtime.larkClient?.resolveUserUnionId?.(openId) || "",
    log,
  });
  const sendAnchor = (options) => sendAnchorMessage(runtime.larkJsonWithData, options);
  const enqueueSynthetic = (options) => {
    const event = buildSyntheticEvent(options);
    if (event.targetRunMessageId && options.steerAttachments?.length) event.attachments = options.steerAttachments;
    if (event.targetRunMessageId && options.cardReferences?.length) event.cardReferences = options.cardReferences;
    log("INFO", "synthetic event enqueued", { source: event.synthetic_source, messageId: event.message_id, chatId: event.chat_id });
    runtime.eventDispatcher.enqueue(event);
    return event;
  };
  const notify = (chatId, text, replyToMessageId) => Promise.resolve(runtime.sendText(chatId, text, "interaction-notice", replyToMessageId))
    .catch((error) => log("WARN", "interaction notice failed", { chatId, error: String(error?.message || error).slice(0, 300) }));

  // Only the latest task card in a chat may resubmit. Do not retain prior
  // prompts or let traffic in another chat evict a live retry.
  const modelChoices = createModelChoices(chat => {
    const session = runtime.sessions?.chats?.[chat];
    const id = session?.currentSessionId || "";
    const item = session?.sessions?.[id];
    return JSON.stringify([id, item?.providerOverride, item?.accountOverride]);
  });
  const runPrompts = new Map();
  function rememberRunPrompt(messageId, chatId, text, attachments = [], failed = false, originalMessageId = messageId) {
    const id = String(messageId || "").trim();
    const chat = String(chatId || "").trim();
    const body = String(text ?? "");
    if (!id || !chat) return;
    runPrompts.delete(chat);
    if (!body) return;
    const stamps = attachments.map(item => {
      try { return item.sideStamp || attachmentFingerprint(fs.lstatSync(item.path)); }
      catch { return ""; }
    });
    runPrompts.set(chat, { id, text: body, failed, originalMessageId, stamps, attachments: attachments.map(item => ({ ...item })) });
  }
  function getRunPrompt(messageId, chatId) {
    const entry = runPrompts.get(String(chatId || "").trim());
    if (!entry || entry.id !== String(messageId || "").trim()) return "";
    return entry.text;
  }

  function getRetryInput(messageId, chatId) {
    const text = getRunPrompt(messageId, chatId);
    if (!text || runtime.isMessageRecalled?.(messageId)) return null;
    const entry = runPrompts.get(String(chatId).trim());
    if (entry.failed || runtime.isMessageRecalled?.(entry.originalMessageId)) return null;
    const cutoff = Date.now() - (CONFIG.attachmentPendingTtlMs || 30 * 60_000);
    for (const [index, item] of entry.attachments.entries()) {
      if (!item.path || !Number.isFinite(item.receivedAt) || item.receivedAt < cutoff || runtime.isMessageRecalled?.(item.messageId)) return null;
      try {
        const stat = fs.lstatSync(item.path);
        if (!stat.isFile() || (item.sizeBytes && item.sizeBytes !== stat.size) ||
            entry.stamps[index] !== attachmentFingerprint(stat)) return null;
      } catch { return null; }
    }
    return { text, originalMessageId: entry.originalMessageId, attachments: entry.attachments.map(item => ({ ...item })) };
  }

  async function sendQuickActionsPanel({ sourceEvent, chatId, chatType, runMessageId = "", eventId = "", compactMenu = false } = {}) {
    if (!features.cardButtons) return false;
    let session = null;
    if (chatType === "p2p") {
      try {
        session = runtime.getSession?.(chatId, runtime.eventAccessContext?.(sourceEvent, chatId));
      } catch {
        log("WARN", "quick actions session unavailable", { eventId });
        return false;
      }
    }
    const card = buildQuickActionsCard({ chatId, chatType, runMessageId, engine: session && CONFIG.engine,
      sessionId: session?.id, compactMenu, hasChanges: Boolean(session && tasks.hasChanges(chatId, session)) });
    if (!card) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `quick-panel:${eventId || `${chatId}:${runMessageId}:${Date.now()}`}`,
      log,
    });
  }
  async function sendResetConfirmCardAction({ chatId, chatType, runMessageId = "", eventId = "" } = {}) {
    if (!features.cardButtons) return false;
    const card = buildResetConfirmCard({ chatId, chatType, runMessageId });
    if (!card) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `reset-confirm:${eventId || `${chatId}:${runMessageId}:${Date.now()}`}`,
      log,
    });
  }

  // Resolve callbacks to the actual row displayed on that card. A new list
  // or a restart must not silently reinterpret old dropdown ordinals.
  const sessionCards = new Map();
  function getSwitchTarget({ chatId, runMessageId, arg }) {
    const view = sessionCards.get(chatId);
    if (!view || view.source !== runMessageId || Date.now() - view.at > 5 * 60_000) return "";
    return view.targets.get(Number(arg)) || "";
  }

  async function sendSessionListCard({
    chatId,
    chatType,
    sourceMessageId = "",
    markdownText = "",
    switchOptions = [],
    switchIndexes = [],
  } = {}) {
    sessionCards.delete(chatId);
    if (!features.cardButtons || !sourceMessageId || !switchOptions?.length) return false;
    const targets = new Map(switchOptions.map(({ index, target }) => [index, target]));
    if ([...targets.values()].some(value => !value || /\s/.test(value))) return false;
    // Preserve a complete page by falling back to the segmented text channel.
    if (Buffer.byteLength(JSON.stringify(markdownText)) > 24_000) return false;
    const card = buildSessionListCard({ markdownText, switchOptions, switchIndexes, chatId, chatType, sourceMessageId });
    if (!card) return false;
    sessionCards.set(chatId, { source: sourceMessageId, at: Date.now(), targets });
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `list-card:${sourceMessageId || `${chatId}:${Date.now()}`}`,
      log,
    });
  }

  async function sendDeletePreviewCard({ chatId, chatType, sourceMessageId = "", markdownText = "", confirmSpec = "" } = {}) {
    if (!features.cardButtons || !confirmSpec) return false;
    const card = buildDeleteConfirmCard({ markdownText, confirmSpec, chatId, chatType, sourceMessageId });
    if (!card) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `delete-card:${sourceMessageId || `${chatId}:${Date.now()}`}`,
      log,
    });
  }

  async function sendModelControlCard({
    chatId,
    chatType,
    sourceMessageId = "",
    markdownText = "",
    models = [],
    currentModel = "",
    efforts = [],
    currentEffort = "",
    title = "🤖 模型与思考强度",
    collapsibleTitle = "",
    collapsibleMarkdown = "",
    collapsibleExpanded = false,
    usageNote = "",
  } = {}) {
    if (!features.cardButtons) return false;
    const card = buildModelControlCard({
      encodeModel: id => modelChoices.encode(chatId, id),
      markdownText,
      models,
      currentModel,
      efforts,
      currentEffort,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
      chatId,
      chatType,
      sourceMessageId,
    });
    if (!card) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `model-card:${sourceMessageId || `${chatId}:${Date.now()}`}`,
      log,
    });
  }

  async function sendProviderControlCard({
    chatId,
    chatType,
    sourceMessageId = "",
    markdownText = "",
    providers = [],
    currentProvider = "",
    efforts = [],
    currentEffort = "",
    title = "🔌 渠道与默认设置",
    collapsibleTitle = "",
    collapsibleMarkdown = "",
    collapsibleExpanded = false,
    usageNote = "",
  } = {}) {
    if (!features.cardButtons) return false;
    const card = buildProviderControlCard({
      markdownText,
      providers,
      currentProvider,
      efforts,
      currentEffort,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
      chatId,
      chatType,
      sourceMessageId,
    });
    if (!card) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId,
      card,
      dedupeKey: `provider-card:${sourceMessageId || `${chatId}:${Date.now()}`}`,
      log,
    });
  }

  const cronJobs = createCronJobs({ file: path.join(CONFIG.stateDir, "cron-jobs.json") });
  let scheduler = null;

  async function fireCronJob(job) {
    if (!(await isOwner({ openId: job.creatorOpenId, unionId: job.creatorUnionId }))) {
      cronJobs.setEnabled(job.chatId, job.id, false);
      throw new Error("创建者已不是机器人主人，任务已暂停");
    }
    let selection;
    try { selection = await tasks.scheduledInput(job); }
    catch {
      cronJobs.setEnabled(job.chatId, job.id, false);
      const notice = "定时任务 #" + job.id + " 已暂停。附件、原消息或绑定无法核实，本次未提交。请核对原会话、渠道和下载文件。";
      await runtime.sendText(job.chatId, notice, "cron-files", "cron-" + job.id + "-" + job.scheduledAt);
      throw Object.assign(new Error(notice), { code: "CRON_FILES_NOTIFIED" });
    }
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: job.chatId,
      text: `⏰ 定时任务 #${job.id}（${job.scheduleText}）准备执行${job.materials ? '，含 ' + job.materials.references.length + ' 份附件' : ''}：${clip(job.prompt, 60)}`,
      dedupeKey: `cron:${job.id}:${job.scheduledAt}`,
    });
    if (anchor.chatId !== job.chatId) throw new Error("定时任务聊天已变化，未提交。");
    enqueueSynthetic({
      ...selection, source: "cron",
      anchor,
      chatType: job.chatType,
      senderOpenId: job.creatorOpenId,
      senderUnionId: job.creatorUnionId,
      text: job.prompt,
    });
  }

  const tasks = createTaskInteractions(runtime, { enqueueSynthetic, sendAnchor, sendQuickActionsPanel });
  const handleCardAction = createCardActionHandler({
    modelChoices,
    handleTaskAction: tasks.handleCard,
    canRepeatTaskAction: tasks.canRepeatTaskAction,
    getRunGuard: tasks.getRunGuard,
    getSwitchTarget,
    isOwner,
    isRunActive: (runMessageId, chatId = "") => {
      const runs = runtime.activeRuns?.runs || {};
      if (runs[runMessageId]) return true;
      for (const [chat, run] of runtime.startingRuns || []) {
        if (run.state.terminal === "running" && (chatId ? chat === chatId : run.messageId === runMessageId)) return true;
      }
      if (chatId) {
        return Object.values(runs).some((entry) => entry && entry.chatId === chatId);
      }
      return false;
    },
    sendAnchor,
    enqueueSynthetic,
    notify,
    sendQuickActionsPanel,
    sendResetConfirmCard: sendResetConfirmCardAction,
    getRunPrompt,
    getRetryInput,
    log,
  });
  const docComments = createDocCommentHandler({
    larkJson: (...args) => runtime.larkJson(...args),
    selectionGuard: tasks.selectionGuard,
    larkJsonWithData: (...args) => runtime.larkJsonWithData(...args),
    isOwner,
    sendAnchor,
    enqueueSynthetic,
    notify,
    log,
  });
  const handleBotMenu = createBotMenuHandler({ isOwner, sendAnchor, enqueueSynthetic, log });

  // Called by lifecycle for feature event keys only. Always returns true: these events must NEVER reach the message queue.
  function track(work) {
    return runtime.eventDispatcher?.trackIndependent ? runtime.eventDispatcher.trackIndependent(work) : work();
  }

  function routeSideEvent(eventKey, event) {
    let task = null;
    if (eventKey === FEATURE_EVENT_KEYS.cardButtons && features.cardButtons) task = handleCardAction(event);
    else if (eventKey === FEATURE_EVENT_KEYS.docComments && features.docComments) task = docComments.handle(event);
    else if (eventKey === FEATURE_EVENT_KEYS.botMenu && features.botMenu) task = handleBotMenu(event);
    if (!task) {
      log("WARN", "side event dropped: feature disabled or unknown event key", { eventKey });
      return true;
    }
    Promise.resolve(track(() => task)).catch((error) => log("ERROR", "side event handling failed", { eventKey, error: String(error?.stack || error) }));
    return true;
  }

  async function handleCronCommand(event, command) {
    if (!features.cronJobs) {
      await runtime.sendText(event.chat_id, "定时任务功能未开启（features.json 中 cronJobs 为 false）。", "cron-disabled", event.message_id);
      return;
    }
    await runCronCommand({ event, command, cronJobs, isOwner, fireNow: fireCronJob, captureFiles: tasks.captureCronFiles,
      sendText: runtime.sendText, sendMarkdown: runtime.sendMarkdown });
  }

  // Called (synchronously) by handleEvent after every successful answer.
  function onRunAnswered(info) {
    if (!features.docComments) return;
    void track(() => docComments.onRunAnswered(info)).catch((error) => log("WARN", "doc comment answer hook failed", { error: String(error?.message || error) }));
  }

  function start() {
    log("INFO", "interaction features", { ...features, eventKeys: CONFIG.eventKeys });
    if (features.cronJobs && !scheduler) {
      scheduler = startCronScheduler({ cronJobs, fire: job => track(() => fireCronJob(job)), isShuttingDown: () => Boolean(runtime.isShuttingDown?.()), log });
    }
  }

  function dispose() {
    sessionCards.clear();
    runPrompts.clear();
    modelChoices.clear();
    tasks.dispose();
    scheduler?.stop();
    scheduler = null;
  }

  runtime.shutdownCallbacks?.add(dispose);
  return {
    features,
    tasks,
    isOwner,
    cronJobs,
    rememberRunPrompt,
    getRunPrompt,
    getRetryInput,
    sendQuickActionsPanel,
    sendSessionListCard,
    sendDeletePreviewCard,
    sendModelControlCard,
    sendProviderControlCard,
    routeSideEvent,
    handleCronCommand,
    onRunAnswered,
    start,
    dispose,
  };
}
