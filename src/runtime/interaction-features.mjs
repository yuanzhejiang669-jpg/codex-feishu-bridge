import path from "node:path";
import { handleCronCommand as runCronCommand } from "../commands/cron-command.mjs";
import { createBotMenuHandler } from "../feishu/bot-menu.mjs";
import { createCardActionHandler } from "../feishu/card-actions.mjs";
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

// One controller for all v0.10.44 interaction features. `runtime` is the main bridgeRuntime object;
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
    log("INFO", "synthetic event enqueued", { source: event.synthetic_source, messageId: event.message_id, chatId: event.chat_id });
    runtime.eventDispatcher.enqueue(event);
    return event;
  };
  const notify = (chatId, text, replyToMessageId) => Promise.resolve(runtime.sendText(chatId, text, "interaction-notice", replyToMessageId))
    .catch((error) => log("WARN", "interaction notice failed", { chatId, error: String(error?.message || error).slice(0, 300) }));

  const cronJobs = createCronJobs({ file: path.join(CONFIG.stateDir, "cron-jobs.json") });
  let scheduler = null;

  async function fireCronJob(job) {
    if (!(await isOwner({ openId: job.creatorOpenId, unionId: job.creatorUnionId }))) {
      cronJobs.setEnabled(job.chatId, job.id, false);
      throw new Error("创建者已不是机器人主人，任务已暂停");
    }
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: job.chatId,
      text: `⏰ 定时任务 #${job.id}（${job.scheduleText}）开始执行：${clip(job.prompt, 60)}`,
      dedupeKey: `cron:${job.id}:${job.scheduledAt}`,
    });
    enqueueSynthetic({
      source: "cron",
      anchor,
      chatType: job.chatType,
      senderOpenId: job.creatorOpenId,
      senderUnionId: job.creatorUnionId,
      text: job.prompt,
    });
  }

  const handleCardAction = createCardActionHandler({
    isOwner,
    isRunActive: (runMessageId) => Boolean(runtime.activeRuns?.runs?.[runMessageId]),
    sendAnchor,
    enqueueSynthetic,
    notify,
    log,
  });
  const docComments = createDocCommentHandler({
    larkJsonWithData: (...args) => runtime.larkJsonWithData(...args),
    isOwner,
    sendAnchor,
    enqueueSynthetic,
    notify,
    log,
  });
  const handleBotMenu = createBotMenuHandler({ isOwner, sendAnchor, enqueueSynthetic, log });

  // Called by lifecycle for feature event keys only. Always returns true: these events must NEVER reach the message queue.
  function routeSideEvent(eventKey, event) {
    let task = null;
    if (eventKey === FEATURE_EVENT_KEYS.cardButtons && features.cardButtons) task = handleCardAction(event);
    else if (eventKey === FEATURE_EVENT_KEYS.docComments && features.docComments) task = docComments.handle(event);
    else if (eventKey === FEATURE_EVENT_KEYS.botMenu && features.botMenu) task = handleBotMenu(event);
    if (!task) {
      log("WARN", "side event dropped: feature disabled or unknown event key", { eventKey });
      return true;
    }
    Promise.resolve(task).catch((error) => log("ERROR", "side event handling failed", { eventKey, error: String(error?.stack || error) }));
    return true;
  }

  async function handleCronCommand(event, command) {
    if (!features.cronJobs) {
      await runtime.sendText(event.chat_id, "定时任务功能未开启（features.json 中 cronJobs 为 false）。", "cron-disabled", event.message_id);
      return;
    }
    await runCronCommand({ event, command, cronJobs, isOwner, fireNow: fireCronJob, sendText: runtime.sendText, sendMarkdown: runtime.sendMarkdown });
  }

  // Called (synchronously) by handleEvent after every successful answer.
  function onRunAnswered(info) {
    if (!features.docComments) return;
    void docComments.onRunAnswered(info).catch((error) => log("WARN", "doc comment answer hook failed", { error: String(error?.message || error) }));
  }

  function start() {
    log("INFO", "interaction features", { ...features, eventKeys: CONFIG.eventKeys });
    if (features.cronJobs && !scheduler) {
      scheduler = startCronScheduler({ cronJobs, fire: fireCronJob, isShuttingDown: () => Boolean(runtime.isShuttingDown?.()), log });
    }
  }

  function dispose() {
    scheduler?.stop();
    scheduler = null;
  }

  runtime.shutdownCallbacks?.add(dispose);
  return { features, isOwner, cronJobs, routeSideEvent, handleCronCommand, onRunAnswered, start, dispose };
}
