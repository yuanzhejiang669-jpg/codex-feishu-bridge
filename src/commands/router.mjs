import { deliveryNotice } from "../attachments/delivery.mjs";
import { completionLabel } from "../runtime/native-outcome.mjs";
import { sessionPage } from "../sessions/list-page.mjs";
import { sessionStatusLines, sessionListDate } from '../sessions/session-status.mjs';
import { selectionNote } from "../sessions/local-title.mjs";
import { taskHelp } from "./task-context.mjs";
import { codexAudioOptions } from "../codex/audio-input.mjs";
import { INTERACTIVE_COMMANDS } from "./parser.mjs";
import { codexEmptyCache, planCodexDeletion } from '../codex/deletion-plan.mjs';
import { isOwnerDmContext } from "../sessions/access-control.mjs";
import { requireSamePlan, historyCount } from '../sessions/delete-plan.mjs';
import nativeOptions from "../config/native-options.cjs";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { durationConfigLabel } from "../config/env.mjs";
import {
  markdown,
  truncateCardText,
} from "../feishu/cards/primitives.mjs";
import {
  MODEL_USAGE_NOTE,
  PROVIDER_USAGE_NOTE,
  combineFallbackMarkdown,
  formatCompactModelCatalog,
  formatCompactProviderCatalog,
  formatModelStatusSummary,
  formatProviderStatusSummary,
} from "../feishu/cards/control-card-format.mjs";
import {
  FAST_SERVICE_TIER,
  STANDARD_SERVICE_TIER,
} from "../config/service-tier.mjs";
import openaiAccounts from "../codex/openai-accounts.cjs";
import { normalizeProviderTarget } from "./provider-target.mjs";
import { codexRuntimeVersionLines, readCodexRuntimeVersionStatus } from "../codex/runtime-version.mjs";
import { isProcessAlive as isProcessAlivePid } from "../runtime/process-runner.mjs";
import {
  STEER_CANCELLED_BY_CLEARQUEUE_REPLY,
  clearQueuedWorkAndAdvanceGeneration,
  ensureSteerEntry,
  hasSteerSelection,
  steerFileHint,
  formatClearQueueReply,
  isSteerEntryCancelled,
  markSteerEntryDispatched,
  removeSteerEntry,
} from "../runtime/steer-generation.mjs";
import {
  normalizeGoal,
  normalizeTokenUsage,
} from "../sessions/normalize.mjs";
import {
  compressIndexes,
  parseDeleteSelectionSpec,
} from "../sessions/delete-selection.mjs";
import {
  evaluateThreadHealth,
  markThreadHealthNotified,
  recordThreadHealthSample,
} from "../sessions/thread-health.mjs";
import { readThreadMetrics } from "../sessions/thread-metrics.mjs";
import {
  removeThreadFromRegisteredBridgeSessions,
  stateDirsForCodexHome,
} from "../sessions/codex-home-registry.mjs";
import { readJsonFile } from "../utils/json.mjs";
import {
  classifyCodexFailure,
  errorText,
  inputReceipt,
  failureShortText,
  isNoGoalExistsError,
} from "../logging/errors.mjs";

export function createCommandRouter(deps = {}) {
  const {
    acceptedEfforts,
    capabilityOutcomeLines,
    mapReasoningEffort,
    reasoningReviewStatus,
    CONFIG,
    ENGINE_LABEL,
    log,
    addPendingAttachments,
    cleanupPendingAttachments,
    pendingAttachmentStore,
    takePendingAttachments,
    withAttachmentLock,
    activeCodexJobs,
    activeGoalRuns,
    pendingDeleteConfirmations,
    stoppedJobs,
    runTool,
    terminateProcessTree,
    runLark,
    sendMarkdown,
    sendText,
    MODEL_REASONING_REGISTRY,
    REASONING_EFFORTS,
    PROVIDER_BUNDLES,
    findCodexProvider,
    findProviderBundle,
    listCodexProviders,
    providerBundleLabel,
    codexModelLabel,
    displayServiceTier,
    serviceTierForProviderDetail,
    getSession,
    resetSession,
    saveSessions,
    sessions,
    stats,
    eventDispatcher,
    recordChatScope,
    clearPendingEventsForChat,
    queueSummary,
    cleanupClearedDownloads,
  } = deps;
  const appServerSteerParams = (...args) => deps.appServerSteerParams(...args);
  const verifiedModels = deps.verifiedModels;
  const providerSwitcher = deps.providerSwitcher;
  const claudeBridge = deps.claudeBridge;
  const antigravityBridge = deps.antigravityBridge;

  const formatAttachmentCounts = (...args) => deps.formatAttachmentCounts(...args);
  const prepareCommandAttachments = (...args) => deps.prepareCommandAttachments(...args);
  const loadCodexThreadRecord = (...args) => deps.loadCodexThreadRecord(...args);
  const registeredCodexHomeRegistry = (...args) => deps.registeredCodexHomeRegistry(...args);
  const loadDeletedThreadIds = (...args) => deps.loadDeletedThreadIds(...args);
  const readCodexSessionIndexTitle = (...args) => deps.readCodexSessionIndexTitle(...args);
  const deleteCodexLocalThread = (...args) => deps.deleteCodexLocalThread(...args);
  const cleanOverride = (...args) => deps.cleanOverride(...args);
  const effectiveSessionSettings = (...args) => deps.effectiveSessionSettings(...args);
  const settingsSummary = (...args) => deps.settingsSummary(...args);
  const setSessionOverride = (...args) => deps.setSessionOverride(...args);
  const clearProviderBundleOverride = (...args) => deps.clearProviderBundleOverride(...args);
  const resetCurrentSession = (...args) => deps.resetCurrentSession(...args);
  const normalizeRenameTitle = (...args) => deps.normalizeRenameTitle(...args);
  const updateSessionGoal = (...args) => deps.updateSessionGoal(...args);
  const codexThreadLink = (...args) => deps.codexThreadLink(...args);
  const loadCodexThreadResumeInfo = (...args) => deps.loadCodexThreadResumeInfo(...args);
  const syncChatSessionsWithCodex = (...args) => deps.syncChatSessionsWithCodex(...args);
  const threadSourcesText = (...args) => deps.threadSourcesText(...args);
  const threadListGroup = (...args) => deps.threadListGroup(...args);
  const threadListGroupTitle = (...args) => deps.threadListGroupTitle(...args);
  const threadEntryIsRunnable = (...args) => deps.threadEntryIsRunnable(...args);
  const threadListStatusText = (...args) => deps.threadListStatusText(...args);
  const threadLocationText = (...args) => deps.threadLocationText(...args);
  const threadDeleteStateText = (...args) => deps.threadDeleteStateText(...args);
  const threadListTimeLabel = (...args) => deps.threadListTimeLabel(...args);
  const threadListTimeLabelName = (...args) => deps.threadListTimeLabelName(...args);
  const listChatSessionsSynced = (...args) => deps.listChatSessionsSynced(...args);
  const findSessionEntry = (...args) => deps.findSessionEntry(...args);
  const materializeSessionForChat = (...args) => deps.materializeSessionForChat(...args);
  const renameBridgeSessionsForThread = (...args) => deps.renameBridgeSessionsForThread(...args);
  const renameCodexThreadEverywhere = (...args) => deps.renameCodexThreadEverywhere(...args);
  const appendHistory = (...args) => deps.appendHistory(...args);
  const renderContextUsage = (...args) => deps.renderContextUsage(...args);
  const runtimeOptionsForSession = (...args) => deps.runtimeOptionsForSession(...args);
  const compactAppServerThread = (...args) => deps.compactAppServerThread(...args);
  const getAppServerGoal = (...args) => deps.getAppServerGoal(...args);
  const setAppServerGoal = (...args) => deps.setAppServerGoal(...args);
  const clearAppServerGoal = (...args) => deps.clearAppServerGoal(...args);
  const applyGoalRunNativeState = (...args) => deps.applyGoalRunNativeState(...args);
  const getGoalRunNativeState = (...args) => deps.getGoalRunNativeState(...args);
  const activeGoalRunForChat = (...args) => deps.activeGoalRunForChat(...args);
  const refreshGoalRunForNativeState = (...args) => deps.refreshGoalRunForNativeState(...args);
  const goalStatusIsActive = (...args) => deps.goalStatusIsActive(...args);
  const startGoalRun = (...args) => deps.startGoalRun(...args);
  const updateGoalRunGoal = (...args) => deps.updateGoalRunGoal(...args);
  const clearGoalRun = (...args) => deps.clearGoalRun(...args);
  const isActiveTurnRaceError = (...args) => deps.isActiveTurnRaceError(...args);
  const writeCodexConfigValue = (...args) => deps.writeCodexConfigValue(...args);
  const listCurrentProviderModels = (...args) => deps.listCurrentProviderModels(...args);
  const testCurrentProviderModel = (...args) => deps.testCurrentProviderModel(...args);
  const assertCurrentProviderModelAvailable = (...args) => deps.assertCurrentProviderModelAvailable(...args);

  const residueViews = new Map();
  async function handleDeletedResidue(event, command, ctx) {
    const target = String(command.rest || "").trim();
    const preview = command.name === "/delete" && ["residue", "empty-cache"].includes(target);
    const confirm = command.name === "/confirm" && /^delete\s+(residue|empty-cache)(?:\s|$)/.test(target);
    const empty = preview ? target === "empty-cache" : /^delete\s+empty-cache(?:\s|$)/.test(target);
    const mode = empty ? "empty-cache" : "residue";
    const key = JSON.stringify([event.chat_id, event.sender_id]);
    if (!preview && !confirm) {
      if (["/delete", "/del", "/rm"].includes(command.name)) residueViews.delete(key);
      return false;
    }
    const reply = (text) => sendMarkdown(event.chat_id, text, "delete-residue", event.message_id || event.id);
    const userError = (message) => Object.assign(new Error(message), { userFacing: true });
    if (!isOwnerDmContext(ctx) || event.synthetic) throw userError("仅支持主用户在私聊中手动核对历史残留。");
    const codex = CONFIG.engine === "codex";
    for (const [id, view] of residueViews) if (view.expiresAt <= Date.now()) residueViews.delete(id);
    const prior = residueViews.get(key);
    residueViews.delete(key);
    if (confirm && (!prior || target !== prior.confirmText)) throw userError(`确认不存在、已过期或不匹配，请重新 /delete ${mode} 预览。`);
    if (activeCodexJobs.has(event.chat_id)) throw userError("当前对话有任务运行，请稍后再核对。");
    const approved = confirm ? prior.rows : null;
    let rows;
    try {
      if (codex && empty) {
        rows = codexEmptyCache(deps, ctx, event, approved);
      } else if (codex) {
        rows = await deps.deletedCodexResidue(approved);
      } else {
        const shared = deps.sessionStore?.shared;
        const inspect = empty ? shared?.emptyNativeCache : shared?.deletedCacheResidue;
        if (!inspect) throw userError("此实例未启用受管会话库。");
        rows = inspect(ctx, approved);
      }
    } catch (error) {
      if (error?.code !== 'DELETE_PLAN_CHANGED') throw error;
      await reply(`预览后清理范围已变化，旧确认码已失效。请重新发送 /delete ${mode} 核对剩余记录。`);
      return true;
    }
    const count = empty ? rows.length : new Set(rows.map((row) => row.id)).size;
    if (codex && empty && (confirm || !count)) {
      await reply(confirm
        ? `已清理 ${count} 条本 Bot 当前私聊的闲置空会话。保留当前会话，未删除任何原生线程。`
        : "未发现可清理的闲置空会话。当前会话、已命名或有内容及设置的会话均保留。");
    } else if (empty && (confirm || !count)) {
      await reply(confirm ? `已核对并清理 ${count} 条受管空缓存。保留现存对话、工作区和客户端文件。` : "未发现可清理的受管空缓存。");
    } else if (confirm) {
      await reply(`已核对并清理 ${count} 个已删除会话的残留。保留删除标记，防止旧缓存恢复。`);
    } else if (!count) {
      await reply("未发现符合条件的已删除会话缓存。现存会话及归档文件均保留。");
    } else {
      const confirmText = `delete ${mode} ${randomBytes(4).toString("hex")}`;
      residueViews.set(key, { rows, confirmText, expiresAt: Date.now() + (CONFIG.deleteConfirmTtlMs || 300_000) });
      const scope = codex ? "仅清理本机已标记删除且无活跃记录和原始文件的历史数据库记录及侧栏索引。包括本机桌面目录，保留压缩原件和归档。"
        : `仅清理这个引擎下各 Bot 缓存里已标记删除的 ${rows.length} 份共享会话副本。`;
      const emptyScope = codex
        ? "仅清理本 Bot 当前私聊中从未使用、无原生线程的闲置空会话。保留当前会话、已命名或有设置及渠道历史的记录。"
        : CONFIG.engine === "antigravity"
        ? "仅清理受管 CLI 中无绑定、无原件、没有输入和执行步骤的空摘要。保留客户端目录和二进制缓存。"
        : "仅清理受管 Bot 下无绑定、无原件的 session-env 空目录。保留非空目录及个人 Claude 目录。";
      await reply([empty ? `**${ENGINE_LABEL} 空缓存预览（${count} 条）**` : `**${ENGINE_LABEL} 删除残留预览（${count} 个会话）**`, empty ? emptyScope : scope,
        codex && empty ? rows.map(r => r.id).join("、") : [...new Set(rows.map((r) => r.id.slice(0, 8)))].slice(0, 30).join("、") + (count > 30 ? "…" : ""),
        codex && empty ? "只移除以上空记录，确认后无法恢复。保留原生线程、工作区和飞书聊天。" : "保留现存会话、归档文件、工作区和飞书聊天。确认后无法恢复。",
        `如确认清理，请发送 \`/confirm ${confirmText}\``].join("\n\n"));
    }
    return true;
  }

  async function handleCommand(event, command) {
    const chatId = event.chat_id;
    const messageId = event.message_id || event.id || chatId;
    let finishNotice;
    try {
      if (command.name === "/resume") command = { ...command, name: command.rest ? "/switch" : "/list" };
      if (deps.interactionFeatures?.tasks?.ignoresInlineFiles?.(event, command)) {
        const required = (command.name === "/plan" && /^confirm(?:\s|$)/.test(command.rest)) ||
          (command.name === "/goal" && /^resume$/i.test(command.rest));
        const notice = "这条命令不接收随附文件，附件没有提交，也没有进入普通暂存。";
        if (required) return await sendText(chatId, notice + "本次没有执行。请先调整计划或重新设置目标。",
          "command-files-blocked", messageId);
        void sendText(chatId, notice, "command-files-unused", messageId)
          .catch(() => log("WARN", "unused command attachment notice failed", { messageId }));
      }
      if (event.synthetic && event.queueGuard) {
        // No await between checking the exact queue and the synchronous clear.
        if (!deps.interactionFeatures?.tasks?.queue?.accept(event, command.name)) {
          await sendText(chatId, "队列或任务已变化，没有清空或停止。请重新查看队列。", "stale-queue", messageId);
        } else if (command.name === "/stop") {
          await stopCurrentJob(chatId, messageId, { clearMode: "queue", target: event.targetRunMessageId });
        } else await clearQueueCommand(chatId, "", messageId);
        return;
      }
      if (event.synthetic && event.sessionGuard &&
          !deps.interactionFeatures?.tasks?.matches(event, getSession(chatId, deps.eventAccessContext?.(event, chatId)))) {
        await sendText(chatId, "会话已变化，旧卡片操作已取消。", "stale-command", messageId);
        return;
      }
      if (command.name === "/steer" && event.synthetic && event.targetRunMessageId &&
          activeCodexJobs.get(chatId)?.messageId !== event.targetRunMessageId) {
        await sendText(chatId, "原任务已结束，补充要求没有转交给其他任务。" + steerFileHint(event), "expired-steer", messageId);
        return;
      }
      if (command.name === "/status" && deps.interactionFeatures?.tasks?.retrieveResult) {
        const pending = /^result(?: ([a-f0-9]{16}))?$/u.exec(command.rest);
        if (pending) return await deps.interactionFeatures.tasks.retrieveResult(event, pending[1]);
      }
      if (INTERACTIVE_COMMANDS.has(command.name) && deps.interactionFeatures?.tasks) {
        return await deps.interactionFeatures.tasks.handleCommand(event, command, recordChatScope(chatId, event));
      }
      if (command.name === "/queue" && command.rest === "files") {
        if (!await deps.interactionFeatures?.tasks?.pendingFiles?.present(event, true)) {
          await sendText(chatId, "普通附件清单需要在已启用卡片的主人私聊中查看。", "files-unavailable", messageId);
        }
        return;
      }
      finishNotice = deps.interactionFeatures?.tasks?.watchCommand?.(event, command.name, command.rest);
      if (CONFIG.engine === "codex" && ["/approve", "/deny"].includes(command.name)) {
        const receipt = deps.answerCodexPrompt(event, command);
        return await sendText(chatId, receipt, "codex-native-answer", messageId);
      }
      const accessCtx = recordChatScope(chatId, event);
      if (command.name === "/cron") {
        await deps.handleCronCommand(event, command);
        return;
      }
      if (["/delete", "/del", "/rm", "/confirm"].includes(command.name) && await handleDeletedResidue(event, command, accessCtx)) return;
      if (CONFIG.engine === 'antigravity' && await antigravityBridge.handleCommand(event, command)) return;
      log("INFO", "command received", { messageId, chatId, command: command.name });
      if (CONFIG.engine === 'claude' && await claudeBridge.handleCommand(event, command)) return;

      switch (command.name) {
      case "/help":
        await sendMarkdown(chatId, helpMarkdown(), "help", messageId);
        return;
      case "/status":
        await sendMarkdown(chatId, await statusMarkdown(chatId), "status", messageId);
        return;
      case "/new": {
        if (activeCodexJobs.has(chatId)) {
          await sendText(chatId, "当前会话正在执行任务，请等待完成或先发送 /stop 后再执行 /new。", "new-busy", messageId);
          return;
        }
        const session = resetSession(chatId, command.rest || "新会话", accessCtx);
        if (command.rest) { session.userRenamed = true; saveSessions(); }
        await sendText(chatId, `已创建 ${ENGINE_LABEL} 会话 (${session.id})${command.rest ? "" : "，发出需求后自动命名。"}`, "new", messageId);
        return;
      }
      case "/how":
      case "/now":
        await sendMarkdown(chatId, await nowMarkdown(chatId), "now", messageId);
        return;
      case "/context":
        await sendMarkdown(chatId, await contextMarkdown(chatId), "context", messageId);
        return;
      case "/goal":
        await handleGoalCommand(chatId, command.rest, messageId, event.chat_type || "", event);
        return;
      case "/provider":
        await handleProviderCommand(chatId, command.rest, messageId, event.chat_type || "");
        return;
      case "/model":
        await handleModelCommand(chatId, command.rest, messageId, event.chat_type || "");
        return;
      case "/effort":
        await handleEffortCommand(chatId, command.rest, messageId, event.chat_type || "");
        return;
      case "/fast":
        await handleFastCommand(chatId, command.rest, messageId);
        return;
      case "/compact":
        if (CONFIG.engine === "codex" && command.rest?.trim()) {
          await sendText(chatId, "当前 Codex 原生压缩接口只接受线程编号，不能接收附加要求。未压缩，附加文字也未提交。可先在普通消息中发送要求，再单独发 /compact。", "compact-arguments", messageId);
          return;
        }
        await handleCompactCommand(chatId, messageId);
        return;
      case "/steer":
        await handleSteerCommand(event, command.rest, messageId);
        return;
      case "/stop":
        await stopCurrentJob(chatId, messageId, {
          clearMode: stopClearMode(command.rest),
          target: event.synthetic_source === "card" ? event.targetRunMessageId : "",
        });
        return;
      case "/stopall":
        await stopAllActiveJobs(chatId, messageId);
        return;
      case "/queue":
        if (await deps.interactionFeatures?.tasks?.queue?.display(event)) return;
        await sendText(chatId, `当前队列：${queueSummary(chatId)}`, "queue", messageId);
        return;
      case "/clearqueue":
      case "/clearqueueall":
        await clearQueueCommand(chatId, command.name === "/clearqueueall" ? "all" : command.rest, messageId);
        return;
      case "/sessions":
      case "/list": {
        const { markdown, switchOptions } = await sessionsListData(chatId, command.rest);
        log("INFO", "sessions command rendered", { messageId, chatId, chars: markdown.length });
        const sentAsCard = await deps.interactionFeatures?.sendSessionListCard?.({
          chatId,
          chatType: event.chat_type || "",
          sourceMessageId: messageId,
          markdownText: markdown,
          switchOptions,
        });
        if (!sentAsCard) await sendMarkdown(chatId, markdown, "sessions", messageId);
        log("INFO", "sessions command sent", { messageId, chatId });
        return;
      }
      case "/delete":
      case "/del":
      case "/rm":
        await handleDeleteCommand(chatId, command.rest, messageId, event.chat_type || "", event);
        return;
      case "/confirm":
        await handleConfirmCommand(chatId, command.rest, messageId, event);
        return;
      case "/switch":
        await handleSwitchCommand(chatId, command.rest, messageId);
        return;
      case "/rename":
        await handleRenameCommand(chatId, command.rest, messageId);
        return;
      case "/reset": {
        if (activeCodexJobs.has(chatId)) {
          await sendText(chatId, "当前聊天有任务正在运行，请等待完成或先发送 /stop 后再执行 /reset。", "reset-busy", messageId);
          return;
        }
        const session = await resetCurrentSession(chatId);
        await sendText(
          chatId,
          `已清空当前 ${ENGINE_LABEL} 会话上下文：${session.title} (${session.id})。下一条普通消息会在当前会话里从空白上下文开始。`,
          "reset",
          messageId,
        );
        return;
      }
      default:
        await sendMarkdown(chatId, `未知命令：\`${command.name}\`\n\n发送 \`/help\` 查看可用命令。`, "unknown-command", messageId);
      }
    } catch (error) {
      const expected = Boolean(error?.userFacing || error?.code === "DELETE_PLAN_CHANGED");
      log(expected ? "WARN" : "ERROR", expected ? "command validation rejected" : "command handling failed", {
        messageId,
        chatId,
        command: command?.name || "",
        error: expected ? errorText(error) : String(error?.stack || error),
      });
      const detail = truncateCardText(errorText(error), 1200) + (command?.name === "/steer" ? steerFileHint(event) : "");
      const replyMd = `**${ENGINE_LABEL} 指令失败（\`${command?.name || "/command"}\`）**\n\n${detail}`;
      try {
        await sendMarkdown(chatId, replyMd, "command-error", messageId);
      } catch {
        try {
          await sendText(chatId, `${ENGINE_LABEL} 指令失败（${command?.name || "/command"}）：${detail}`, "command-error-fallback", messageId);
        } catch {}
      }
    } finally {
      finishNotice?.();
    }
  }

  async function handleSwitchCommand(chatId, target, messageId) {
    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前聊天有任务正在运行，请等待完成或先发送 /stop 后再切换会话。", "switch-busy", messageId);
      return;
    }
    if (!target) {
      await sendText(chatId, "用法：/switch <序号或ID>。先发送 /sessions 查看可切换的会话。", "switch-usage", messageId);
      return;
    }
    await syncChatSessionsWithCodex(chatId);
    const match = await findSessionEntry(chatId, target);
    if (!match) {
      await sendText(chatId, "没有找到这个会话。发送 /sessions 查看可切换的会话。", "switch-miss", messageId);
      return;
    }
    if (!threadEntryIsRunnable(match.entry)) {
      await sendMarkdown(
        chatId,
        [
          "**会话不能续接**",
          "",
          `序号：${match.index}`,
          `会话：${match.entry.title || "未命名会话"} (${match.entry.id})`,
          `Thread：${codexThreadLink(match.entry.codexThreadId)}`,
          `状态：${threadListStatusText(match.entry)}`,
          "",
          "这个条目是异常绑定或残留记录，不能切成当前可运行会话。需要继续对话请用 `/new`；需要清理请用 `/delete <序号或ID>` 后按预览确认。",
        ].join("\n"),
        "switch-not-runnable",
        messageId,
      );
      return;
    }
    const session = materializeSessionForChat(chatId, match.entry);
    await sendText(chatId, `已切换到：${session.title || "未命名会话"} (${session.id})\n${selectionNote(effectiveSessionSettings, session)}`, "switch", messageId);
  }

  function parseRenameCommand(rest) {
    const text = String(rest || "").trim();
    if (!text) return { title: "", target: "" };
    if (/^\d+$/.test(text)) return { title: "", target: text };
    const match = text.match(/^(\d+)\s+(.+)$/s);
    if (match) {
      return {
        target: match[1],
        title: normalizeRenameTitle(match[2]),
      };
    }
    return {
      target: "",
      title: normalizeRenameTitle(text),
    };
  }

  async function handleRenameCommand(chatId, rest, messageId) {
    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前会话正在运行，请等待本轮结束后再重命名。", "rename-busy", messageId);
      return;
    }
    const parsed = parseRenameCommand(rest);
    if (!parsed.title) {
      await sendText(chatId, "用法：/rename 新标题；或 /rename <list序号> 新标题。", "rename-usage", messageId);
      return;
    }

    await syncChatSessionsWithCodex(chatId);
    let entry = null;
    let index = 0;
    if (parsed.target) {
      const match = await findSessionEntry(chatId, parsed.target);
      if (!match) {
        await sendText(chatId, "没有找到这个会话。先发送 /list 查看可改名的会话序号。", "rename-miss", messageId);
        return;
      }
      entry = match.entry;
      index = match.index;
    } else {
      const current = getSession(chatId);
      entry = {
        ...current,
        _sourceChatId: chatId,
        _isCurrent: true,
      };
    }

    const oldTitle = entry.title || "";
    const threadId = String(entry.codexThreadId || "").trim();
    const bridgeResult = renameBridgeSessionsForThread(chatId, entry, parsed.title);
    const codexResult = threadId
      ? await renameCodexThreadEverywhere(threadId, parsed.title)
      : { source: null, desktop: null };

    log("INFO", "session renamed", {
      chatId,
      messageId,
      target: parsed.target || "current",
      index,
      sessionId: entry.id || "",
      threadId,
      oldTitle,
      newTitle: parsed.title,
      bridge: bridgeResult,
      codex: codexResult,
    });

    const changedParts = [];
    if (bridgeResult.changed) changedParts.push(`Bridge绑定 ${bridgeResult.renamed} 条`);
    if (codexResult.source?.dbChanged) changedParts.push("当前 Codex Home DB");
    if (codexResult.source?.sessionIndexChanged) changedParts.push("当前 Codex Home session_index");
    if (codexResult.desktop?.dbChanged) changedParts.push("桌面镜像 DB");
    if (codexResult.desktop?.sessionIndexChanged) changedParts.push("桌面镜像 session_index");

    await sendMarkdown(
      chatId,
      [
        "**会话已改名**",
        "",
        `原标题：${oldTitle || "未命名会话"}`,
        `新标题：${parsed.title}`,
        parsed.target ? `序号：${index}` : "目标：当前会话",
        `Bridge会话：${entry.id || "未知"}`,
        `Codex thread：${threadId ? `\`${threadId}\`` : "尚未创建"}`,
        "",
        `已更新：${changedParts.length ? changedParts.join("、") : "仅确认标题，无可写入位置变化"}`,
      ].join("\n"),
      "rename",
      messageId,
    );
  }

  function cleanupPendingDeleteConfirmations() {
    const now = Date.now();
    for (const [key, pending] of pendingDeleteConfirmations) {
      if (!pending?.expiresAt || pending.expiresAt <= now) pendingDeleteConfirmations.delete(key);
    }
  }

  function deleteConfirmationKey(chatId, index) {
    return `${String(chatId || "")}\n${String(index || "").trim()}`;
  }

  function forgetDeleteConfirmationsForThread(threadId) {
    const id = String(threadId || "").trim();
    if (!id) return;
    for (const [key, pending] of pendingDeleteConfirmations) {
      if (
        pending?.threadId === id
        || (Array.isArray(pending?.items) && pending.items.some((item) => item?.threadId === id))
      ) {
        pendingDeleteConfirmations.delete(key);
      }
    }
  }

  function forgetDeleteConfirmationsForSession(chatId, sessionId) {
    const id = String(sessionId || "").trim();
    if (!id) return;
    for (const [key, pending] of pendingDeleteConfirmations) {
      if (pending?.chatId !== chatId) continue;
      if (
        (!pending?.threadId && pending?.sessionId === id)
        || (Array.isArray(pending?.items) && pending.items.some((item) => !item?.threadId && item?.sessionId === id))
      ) {
        pendingDeleteConfirmations.delete(key);
      }
    }
  }

  function activeJobUsesSession(sessionId) {
    const id = String(sessionId || "").trim();
    if (!id) return false;
    for (const job of activeCodexJobs.values()) {
      if (String(job?.sessionId || "").trim() === id) return true;
    }
    return false;
  }

  function isDeletableLocalEmptyEntry(chatId, entry) {
    const threadId = String(entry?.codexThreadId || "").trim();
    return !threadId && entry?._sourceChatId === chatId && Boolean(String(entry?.id || "").trim());
  }

  function removeLocalEmptySessionFromBridge(chatId, sessionId) {
    const id = String(sessionId || "").trim();
    const chatState = sessions.chats?.[chatId];
    if (!id || !chatState || !Array.isArray(chatState.sessions)) return 0;
    const target = chatState.sessions.find((session) => session.id === id);
    if (!target) return 0;
    if (String(target.codexThreadId || "").trim()) {
      throw new Error(`会话 ${id} 已创建 Codex 原生 thread，请重新 /list 并 /delete 预览。`);
    }
    const before = chatState.sessions.length;
    chatState.sessions = chatState.sessions.filter((session) => session.id !== id);
    const removed = before - chatState.sessions.length;
    if (!chatState.sessions.some((session) => session.id === chatState.currentSessionId)) {
      chatState.currentSessionId = chatState.sessions[0]?.id || "";
    }
    if (removed > 0) saveSessions();
    return removed;
  }

  function activeJobUsesThread(threadId) {
    const id = String(threadId || "").trim();
    if (!id) return false;
    for (const [jobChatId, job] of activeCodexJobs) {
      if (job?.threadId === id) return true;
      const chatState = sessions.chats[jobChatId];
      const jobSession = chatState?.sessions?.find((session) => session.id === job?.sessionId);
      if (String(jobSession?.codexThreadId || "").trim() === id) return true;
    }
    return false;
  }

  function persistedActiveRunUsesThread(threadId) {
    const id = String(threadId || "").trim();
    if (!id) return false;
    for (const stateDir of registeredCodexHomeRegistry().stateDirs) {
      const active = readJsonFile(path.join(stateDir, "active-runs.json"));
      const runs = active?.runs && typeof active.runs === "object" ? Object.values(active.runs).filter(Boolean) : [];
      if (!runs.length) continue;
      const persistedSessions = readJsonFile(path.join(stateDir, "sessions.json"));
      for (const run of runs) {
        const bridgePid = Number(run?.bridgePid || 0);
        if (bridgePid > 0 && !isProcessAlivePid(bridgePid)) continue;
        const sessionId = String(run?.sessionId || "").trim();
        if (!sessionId) continue;
        for (const chatState of Object.values(persistedSessions?.chats || {})) {
          const session = Array.isArray(chatState?.sessions)
            ? chatState.sessions.find((item) => String(item?.id || "").trim() === sessionId)
            : null;
          if (String(session?.codexThreadId || "").trim() === id) return true;
        }
      }
    }
    return false;
  }

  function threadIsActiveAnywhere(threadId) {
    return activeJobUsesThread(threadId) || persistedActiveRunUsesThread(threadId);
  }

  function removeThreadFromBridgeSessions(threadId) {
    const id = String(threadId || "").trim();
    let removed = 0;
    let changed = false;
    for (const chatState of Object.values(sessions.chats || {})) {
      if (!chatState || !Array.isArray(chatState.sessions)) continue;
      const before = chatState.sessions.length;
      chatState.sessions = chatState.sessions.filter((session) => String(session.codexThreadId || "").trim() !== id);
      removed += before - chatState.sessions.length;
      if (!chatState.sessions.some((session) => session.id === chatState.currentSessionId)) {
        chatState.currentSessionId = chatState.sessions[0]?.id || "";
      }
      if (before !== chatState.sessions.length) changed = true;
    }
    if (changed) saveSessions();
    return removed;
  }

  function removeDeletedThreadsFromBridgeSessions() {
    const deletedThreadIds = loadDeletedThreadIds(CONFIG.codexHome);
    if (CONFIG.desktopCodexHome) {
      for (const id of loadDeletedThreadIds(CONFIG.desktopCodexHome)) deletedThreadIds.add(id);
    }
    if (!deletedThreadIds.size) return 0;
    let removed = 0;
    for (const threadId of deletedThreadIds) removed += removeThreadFromBridgeSessions(threadId);
    return removed;
  }

  function deletePreviewMarkdown({ entry, record, index, expiresAt }) {
    const threadId = String(entry.codexThreadId || record.id || "").trim();
    const isLocalEmpty = !threadId && !entry.plan.history.length;
    const status = threadListStatusText(entry);
    const currentNote = entry._isCurrent ? "是。删除后会清理当前 Bridge 绑定，下一条普通消息会创建新会话。" : "否";
    return [
      `**${isLocalEmpty ? "Codex 本地空会话删除确认" : "Codex 会话删除确认"}**`,
      "",
      isLocalEmpty
        ? "这会仅移除飞书 Bridge 本地空会话记录（尚未创建 Codex 原生 thread，不影响 Codex 本地库与工作区文件）。"
        : "确认后将移除飞书绑定，并清理对应的 Codex 本地记录、会话原件和本机桌面索引。",
      "",
      `序号：${index}`,
      `标题：${entry.title || record.title || "未命名会话"}`,
      threadId ? `Thread：${codexThreadLink(threadId)}` : "",
      ...historyPreview([entry]),
      ...(!isLocalEmpty ? ["同时清理本机已关联的归档、回合记录、目标及线程记忆。保留工作区和飞书消息。"] : []),
      `本地会话：${entry.id || ""}`,
      `状态：${status}`,
      `是否当前会话：${currentNote}`,
      `来源：${threadSourcesText(entry)}`,
      ...(isLocalEmpty ? [] : [`Rollout：\`${record.rollout_path || "未记录"}\``]),
      `确认有效期：${formatTime(expiresAt)}`,
      "",
      `确认删除请输入：\`/confirm delete ${index}\``,
    ].join("\n");
  }

  function desktopScope(items, completed = false) {
    const homes = items.flatMap((item) => (item.plan.files || []).flat());
    const desktop = homes.filter((home) => home.desktop || home.desktopHints).length;
    const compressed = homes.flatMap((home) => home.files || []).filter(([file, stamp]) => stamp && /\.jsonl\.zst$/i.test(file)).length;
    if (!desktop && !compressed) return '';
    return `${completed ? '已清理并复核' : '本次包含'}本机桌面索引 ${desktop} 条、压缩原件 ${compressed} 份。${completed ? '若最近列表尚未刷新，请重开桌面端。' : '保留云端和其他设备的记录。'}`;
  }

  function historyPreview(items) {
    const ids = items.flatMap((item) => item.plan.history);
    const extra = items.reduce((n, item) => n + Math.max(0, item.plan.scopes.length - 1), 0);
    return [
      ...(ids.length ? [`**将一并删除 ${ids.length} 条历史线程及其本地记录**`,
        ids.slice(0, 12).map((id) => id.slice(0, 8)).join("、") + (ids.length > 12 ? "…" : "")] : []),
      ...(extra ? [`另有 ${extra} 条指向相同线程的共享绑定，将一并解除。`] : []),
      desktopScope(items),
    ].filter(Boolean);
  }

  async function codexDeletePlans(chatId, items, event) {
    const plans = planCodexDeletion({ chatId, items, sessions, config: CONFIG,
      registry: registeredCodexHomeRegistry(), activeJobs: activeCodexJobs,
      ownerDm: Boolean(deps.isOwnerDm?.(chatId, event)) });
    if (deps.previewCodexThreadFiles) {
      const forkSources = new Map();
      for (const [i, item] of items.entries()) {
        plans[i].files = [];
        for (const id of [...plans[i].history, item.threadId].filter(Boolean)) {
          plans[i].files.push(await deps.previewCodexThreadFiles(id, forkSources));
        }
      }
    }
    return plans;
  }

  async function resolveDeleteItemsByIndexes(chatId, indexes, exact) {
    const list = exact ? null : await listChatSessionsSynced(chatId);
    const items = [];
    const errors = [];
    for (const index of indexes) {
      if (!exact && (index < 1 || index > list.length)) {
        errors.push(`序号 ${index} 超出当前列表范围。`);
        continue;
      }

      const entry = exact || list[index - 1];
      const threadId = String(entry.codexThreadId || "").trim();
      if (!threadId) {
        if (!isDeletableLocalEmptyEntry(chatId, entry)) {
          errors.push(`序号 ${index} 还没有 Codex 原生 thread。`);
          continue;
        }
        if (activeJobUsesSession(entry.id)) {
          errors.push(`序号 ${index} 正在运行中。`);
          continue;
        }
        items.push({
          index,
          threadId: "",
          localOnly: true,
          sessionId: entry.id || "",
          title: entry.title || "",
          rolloutPath: "",
          sources: Array.isArray(entry._sources) ? [...entry._sources] : [],
          status: threadListStatusText(entry),
          group: threadListGroup(entry),
          isCurrent: Boolean(entry._isCurrent),
        });
        continue;
      }
      if (entry._deletable === false) {
        errors.push(`序号 ${index} 不可删除：${entry._deleteBlockReason || "来源信息不足"}`);
        continue;
      }
      if (threadIsActiveAnywhere(threadId)) {
        errors.push(`序号 ${index} 正在运行中。`);
        continue;
      }

      const record = await loadCodexThreadRecord(threadId);

      items.push({
        index,
        threadId,
        localOnly: false,
        bound: entry._codexOnly === false,
        sessionId: entry.id || "",
        title: entry.title || record?.title || "",
        rolloutPath: record?.rollout_path || entry._rolloutPath || "",
        sources: Array.isArray(entry._sources) ? [...entry._sources] : [],
        status: threadListStatusText(entry),
        group: threadListGroup(entry),
        isCurrent: Boolean(entry._isCurrent),
      });
    }

    return { items, errors, list };
  }

  function deleteBatchPreviewMarkdown({ items, expiresAt, confirmText }) {
    const groupCounts = new Map();
    for (const item of items) {
      groupCounts.set(item.group || "unknown", (groupCounts.get(item.group || "unknown") || 0) + 1);
    }
    const summary = ["current", "normal", "broken", "residue"]
      .map((group) => {
        const count = groupCounts.get(group) || 0;
        return count ? `${threadListGroupTitle(group)} ${count}` : "";
      })
      .filter(Boolean)
      .join("；");
    const allLocalOnly = items.length > 0 && items.every((item) => item.localOnly && !item.threadId && !item.plan.history.length);
    const lines = [
      "**Codex 会话批量删除确认**",
      "",
      allLocalOnly
        ? "这会仅移除所选飞书 Bridge 本地空会话记录（均尚未创建 Codex 原生 thread，不影响 Codex 本地库与工作区文件）。"
        : "确认后将移除飞书绑定，并清理对应的 Codex 本地记录、会话原件和本机桌面索引。空会话仅移除飞书记录。",
      "",
      `待删除：${items.length} 条`,
      ...historyPreview(items),
      ...(!allLocalOnly ? ["同时清理本机已关联的归档、回合记录、目标及线程记忆。保留工作区和飞书消息。"] : []),
      summary ? `分类：${summary}` : "",
      items.some((item) => item.isCurrent) ? "包含当前会话：是。确认后会清理当前 Bridge 绑定，下一条普通消息会创建新会话。" : "",
      `确认有效期：${formatTime(expiresAt)}`,
      "",
      ...items.map((item) => `${item.index}. ${item.title || "未命名会话"} · ${codexThreadLink(item.threadId)} · ${item.status || ""} · 来源：${threadSourcesText(item)}`),
      "",
      `确认删除请输入：\`/confirm delete ${confirmText}\``,
    ].filter((line) => line !== "");
    return lines.join("\n");
  }

  async function handleDeleteCommand(chatId, target, messageId, chatType = "", event = {}) {
    for (const [key, previous] of pendingDeleteConfirmations) {
      if (previous.chatId === chatId && previous.sender === (event.sender_id || '')) pendingDeleteConfirmations.delete(key);
    }
    const sendDeletePreview = async (markdownText, confirmSpec) => {
      const sentAsCard = await deps.interactionFeatures?.sendDeletePreviewCard?.({
        chatId,
        chatType,
        sourceMessageId: messageId,
        markdownText,
        confirmSpec: String(confirmSpec ?? ""),
      });
      if (!sentAsCard) await sendMarkdown(chatId, markdownText, "delete-preview", messageId);
    };
    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前聊天有任务正在运行，请先 /stop 或等待结束后再执行 /delete。", "delete-busy", messageId);
      return;
    }
    if (!target) {
      await sendText(chatId, "用法：/delete <序号或ID>、/delete 1 2 3、/delete 1-18、/delete 3-7 8-12。先发送 /list 查看会话；删除需要二次确认。", "delete-usage", messageId);
      return;
    }

    await syncChatSessionsWithCodex(chatId);
    const selection = parseDeleteSelectionSpec(target);
    if (selection.error) {
      await sendText(chatId, selection.error, "delete-selection-error", messageId);
      return;
    }

    const singleTarget = selection.target;
    const match = singleTarget ? await findSessionEntry(chatId, singleTarget, { forDeletion: true }) : null;
    if (singleTarget && !match) {
      await sendText(chatId, "未找到唯一匹配的会话。请用 /list 核对序号或提供完整 ID。", "delete-miss", messageId);
      return;
    }
    const indexes = match ? [match.index] : selection.indexes;
    const { items, errors } = await resolveDeleteItemsByIndexes(chatId, indexes, match?.entry);
    if (errors.length || items.length !== indexes.length) {
      await sendMarkdown(chatId, ["**Codex 会话删除预检失败**", ...errors, "请重新发送 /list 核对会话。"].join("\n"), "delete-precheck-error", messageId);
      return;
    }
    try {
      const plans = await codexDeletePlans(chatId, items, event);
      for (const [i, item] of items.entries()) item.plan = plans[i];
    } catch (error) {
      await sendText(chatId, error.message, "delete-precheck-error", messageId);
      return;
    }
    const expiresAt = Date.now() + CONFIG.deleteConfirmTtlMs;
    const confirmText = compressIndexes(items.map((item) => item.index));
    const key = deleteConfirmationKey(chatId, confirmText);
    cleanupPendingDeleteConfirmations();
    pendingDeleteConfirmations.set(key, {
      chatId, sender: event.sender_id || "", source: messageId, index: confirmText, items, createdAt: Date.now(), expiresAt,
    });
    const first = items[0];
    await sendDeletePreview(items.length === 1
      ? deletePreviewMarkdown({
          entry: { ...first, id: first.sessionId, codexThreadId: first.threadId, _isCurrent: first.isCurrent },
          record: { id: first.threadId, title: first.title, rollout_path: first.rolloutPath },
          index: first.index, expiresAt,
        })
      : deleteBatchPreviewMarkdown({ items, expiresAt, confirmText }), confirmText);
  }

  async function handleConfirmCommand(chatId, rest, messageId, event = {}) {
    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前聊天有任务正在运行，请先 /stop 或等待结束后再执行 /delete。", "confirm-busy", messageId);
      return;
    }
    const [actionRaw, ...targetParts] = String(rest || "").trim().split(/\s+/);
    const action = String(actionRaw || "").toLowerCase();
    const targetText = targetParts.join(" ").trim();
    const selection = parseDeleteSelectionSpec(targetText);
    const confirmText = selection.indexes ? compressIndexes(selection.indexes) : targetText;
    if (action !== "delete" || !confirmText || selection.error || selection.target) {
      await sendText(chatId, "用法：/confirm delete <序号或区间>。先用 /delete <序号或区间> 发起删除确认。", "confirm-usage", messageId);
      return;
    }

    cleanupPendingDeleteConfirmations();
    const key = deleteConfirmationKey(chatId, confirmText);
    const pending = pendingDeleteConfirmations.get(key);
    if (!pending || pending.chatId !== chatId || pending.sender !== (event.sender_id || "") ||
        (event.synthetic_source === "card" && (!pending.source || pending.source !== event.deletePreviewMessageId))) {
      await sendText(chatId, "删除确认不存在或已过期。请重新发送 /delete <序号或区间>。", "confirm-miss", messageId);
      return;
    }

    pendingDeleteConfirmations.delete(key);
    const items = pending.items;
    try {
      requireSamePlan(items.map((item) => item.plan), await codexDeletePlans(chatId, items, event));
    } catch (error) {
      await sendMarkdown(chatId, `**Codex 会话删除失败**\n\n${error.message}`, "delete-error", messageId);
      return;
    }

    const successes = [];
    const failures = [];
    let bridgeRemovedTotal = 0, deferredBindings = 0;
    for (const item of items) {
      try {
        if ((item.threadId && threadIsActiveAnywhere(item.threadId)) || (item.sessionId && activeJobUsesSession(item.sessionId))) {
          throw new Error(`会话已开始运行，已跳过删除：${item.threadId || item.sessionId}`);
        }
        const [currentPlan] = await codexDeletePlans(chatId, [item], event);
        requireSamePlan(item.plan, currentPlan);
        for (const [pos, id] of item.plan.history.entries()) {
          if (threadIsActiveAnywhere(id)) throw new Error("历史线程正在运行，请稍后重试。");
          await deleteCodexLocalThread(id, item.plan.files?.[pos]);
        }
        if (!item.threadId && item.localOnly && item.sessionId) {
          const bridgeRemoved = removeLocalEmptySessionFromBridge(chatId, item.sessionId);
          bridgeRemovedTotal += bridgeRemoved;
          forgetDeleteConfirmationsForSession(chatId, item.sessionId);
          successes.push({
            item,
            result: { localOnly: true, title: item.title || "" },
            bridgeRemoved,
          });
          log("INFO", "codex local empty session deleted", {
            chatId,
            sessionId: item.sessionId,
            bridgeRemoved,
          });
          continue;
        }
        if (threadIsActiveAnywhere(item.threadId)) throw new Error("会话已开始运行，请稍后重试。");
        const result = await deleteCodexLocalThread(item.threadId, item.plan.files?.at(-1));
        const registry = registeredCodexHomeRegistry();
        const sameHomeStateDirs = stateDirsForCodexHome(registry, CONFIG.codexHome);
        const externalBindings = removeThreadFromRegisteredBridgeSessions(
          sameHomeStateDirs,
          item.threadId,
          { excludeStateDirs: [CONFIG.stateDir] },
        );
        deferredBindings += externalBindings.deferred || 0;
        const bridgeRemoved = removeThreadFromBridgeSessions(item.threadId) + externalBindings.removed;
        bridgeRemovedTotal += bridgeRemoved;
        forgetDeleteConfirmationsForThread(item.threadId);
        successes.push({ item, result, bridgeRemoved });
        log("INFO", "codex local thread deleted", {
          chatId,
          threadId: item.threadId,
          rolloutDeleted: result.rolloutDeleted,
          rolloutMissing: result.rolloutMissing,
          rolloutError: result.rolloutError,
          bridgeRemoved,
        });
      } catch (error) {
        failures.push({ item, error });
      }
    }

    if (failures.length && !successes.length) {
      await sendMarkdown(
        chatId,
        [
          "**Codex 会话删除失败**",
          "",
          ...failures.map(({ item, error }) => `${item.index}. ${item.title || "未命名会话"} · ${codexThreadLink(item.threadId)}\n\`\`\`\n${String(error.message || error).slice(0, 1000)}\n\`\`\``),
        ].join("\n"),
        "delete-error",
        messageId,
      );
      return;
    }

    const deferredNote = deferredBindings ? "部分实例索引由各自的桥接进程在会话同步时核对，未覆盖其他实例的状态。" : "";
    const single = successes.length === 1 && failures.length === 0;
    const singleLocalOnly = single && Boolean(successes[0].result.localOnly);
    const status = singleLocalOnly
      ? (successes[0].item.plan.history.length ? "Codex 会话及关联历史已删除" : "Codex 本地空会话已删除")
      : single && successes[0].result.rolloutError
      ? "Codex 会话已从本地库删除，但 rollout 文件删除失败"
      : single && successes[0].result.sidebarIndexError
        ? "Codex 会话已从本地库删除，但侧边栏辅助索引清理失败"
      : single
        ? "Codex 会话已删除"
        : failures.length
          ? "Codex 会话批量删除部分完成"
          : "Codex 会话批量删除完成";
    await sendMarkdown(
      chatId,
      singleLocalOnly
        ? [
            `**${status}**`,
            "",
            `标题：${successes[0].item.title || "未命名会话"}`,
            `本地会话：${successes[0].item.sessionId || ""}`,
            `飞书绑定清理：${successes[0].bridgeRemoved} 条`,
            deferredNote,
            successes[0].item.isCurrent ? "当前会话绑定：已清理；下一条普通消息会创建新会话。" : "",
            successes[0].item.plan.history.length ? `已核对历史线程 ${successes[0].item.plan.history.length} 条。` : "说明：该会话尚未创建 Codex 原生 thread，未涉及本地原生文件。",
            desktopScope([successes[0].item], true),
          ].filter(Boolean).join("\n")
        : single
        ? [
            `**${status}**`,
            "",
            `标题：${successes[0].item.title || successes[0].result.title || "未命名会话"}`,
            `Thread：${codexThreadLink(successes[0].item.threadId)}`,
            successes[0].item.plan.history.length ? `已核对并清理历史线程 ${successes[0].item.plan.history.length} 条。` : "",
            desktopScope([successes[0].item], true),
            successes[0].item.status ? `删除前状态：${successes[0].item.status}` : "",
            `飞书绑定清理：${successes[0].bridgeRemoved} 条`,
            deferredNote,
            successes[0].item.isCurrent ? "当前会话绑定：已清理；下一条普通消息会创建新会话。" : "",
            `Rollout：${successes[0].result.rolloutDeleted ? "已删除" : successes[0].result.rolloutMissing ? "原本不存在" : successes[0].result.rolloutError ? "删除失败" : "未记录"}`,
            `侧边栏索引：session_index ${successes[0].result.sidebarIndexChanged ? "已清理" : "无对应项"}；global-state ${successes[0].result.globalStateChanged ? "已清理" : "无对应项"}`,
            successes[0].result.desktopMirror?.enabled ? `桌面端镜像：DB ${successes[0].result.desktopMirror.dbChanged ? "已清理" : "无对应项"}；session_index ${successes[0].result.desktopMirror.sessionIndexChanged ? "已清理" : "无对应项"}；global-state ${successes[0].result.desktopMirror.globalStateChanged ? "已清理" : "无对应项"}；rollout ${successes[0].result.desktopMirror.rolloutDeleted ? "已删除" : successes[0].result.desktopMirror.rolloutMissing ? "原本不存在" : "未记录"}` : "",
            successes[0].result.rolloutPath ? `路径：\`${successes[0].result.rolloutPath}\`` : "",
            successes[0].result.desktopMirror?.rolloutPath ? `桌面端镜像 Rollout：\`${successes[0].result.desktopMirror.rolloutPath}\`` : "",
            successes[0].result.rolloutError ? ["", "```", successes[0].result.rolloutError.slice(0, 1200), "```"].join("\n") : "",
            successes[0].result.sidebarIndexError ? ["", "```", successes[0].result.sidebarIndexError.slice(0, 1200), "```"].join("\n") : "",
            successes[0].result.desktopMirror?.error ? ["", "```", successes[0].result.desktopMirror.error.slice(0, 1200), "```"].join("\n") : "",
          ].filter(Boolean).join("\n")
        : [
            `**${status}**`,
            "",
            `成功：${successes.length} 条`,
            `其中关联历史线程 ${successes.reduce((n, s) => n + s.item.plan.history.length, 0)} 条`,
            desktopScope(successes.map(({ item }) => item), true),
            `失败：${failures.length} 条`,
            `飞书绑定清理：${bridgeRemovedTotal} 条`,
            deferredNote,
            successes.some(({ item }) => item.isCurrent) ? "当前会话绑定：已清理；下一条普通消息会创建新会话。" : "",
            `侧边栏索引清理：session_index ${successes.filter(({ result }) => result.sidebarIndexChanged).length} 条；global-state ${successes.filter(({ result }) => result.globalStateChanged).length} 条`,
            `桌面端镜像清理：DB ${successes.filter(({ result }) => result.desktopMirror?.dbChanged).length} 条；session_index ${successes.filter(({ result }) => result.desktopMirror?.sessionIndexChanged).length} 条；global-state ${successes.filter(({ result }) => result.desktopMirror?.globalStateChanged).length} 条；rollout ${successes.filter(({ result }) => result.desktopMirror?.rolloutDeleted).length} 条`,
            "",
            ...successes.map(({ item }) => `- 已删除 ${item.index}. ${item.title || "未命名会话"} · ${item.threadId ? compactThreadId(item.threadId) : `本地空会话 (${item.sessionId})`}`),
            failures.length ? "" : "",
            ...failures.map(({ item, error }) => `- 删除失败 ${item.index}. ${item.title || "未命名会话"} · ${item.threadId ? compactThreadId(item.threadId) : `本地空会话 (${item.sessionId})`}：${String(error.message || error).slice(0, 300)}`),
          ].filter(Boolean).join("\n"),
      "delete-done",
      messageId,
    );
  }

  async function handleGoalCommand(chatId, rest, messageId, chatType = "", source = {}) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const text = String(rest ?? "");
    const action = source.synthetic_source === "card" && source.sessionGuard ? "set" : text.toLowerCase();
    let activeRun = await refreshGoalRunForNativeState(chatId, session, activeGoalRunForChat(chatId, session));
    log("INFO", "codex goal command received", {
      chatId,
      sessionId: session.id,
      action: ["status", "view", "pause", "resume", "clear", "delete", "remove"].includes(action) ? action : text ? "set" : "status",
      hasActiveRun: Boolean(activeRun),
      textLength: text.length,
    });

    try {
      if (!text || action === "status" || action === "view") {
        const goal = activeRun ? await getGoalRunNativeState(activeRun) : await getAppServerGoal(session);
        await sendMarkdown(chatId, goalMarkdown(session, goal), "goal-status", messageId);
        return;
      }

      if (action === "clear" || action === "delete" || action === "remove") {
        const cleared = activeRun ? await clearGoalRun(activeRun) : await clearAppServerGoal(session);
        await sendText(chatId, cleared ? "已清除当前 Codex goal。" : "当前会话没有可清除的 Codex goal。", "goal-clear", messageId);
        return;
      }

      if (action === "pause") {
        const current = activeRun ? await getGoalRunNativeState(activeRun) : await getAppServerGoal(session);
        if (!current) {
          await sendText(chatId, "当前会话还没有 Codex goal，先用 /goal <目标> 设置。", "goal-pause-none", messageId);
          return;
        }
        const goal = activeRun
          ? await updateGoalRunGoal(activeRun, { status: "paused" })
          : await setAppServerGoal(session, { status: "paused" });
        await sendMarkdown(chatId, goalMarkdown(session, goal, "已暂停 Codex goal"), "goal-pause", messageId);
        return;
      }

      if (action === "resume") {
        const current = activeRun ? await getGoalRunNativeState(activeRun) : await getAppServerGoal(session);
        if (!current) {
          await sendText(chatId, "当前会话还没有 Codex goal，先用 /goal <目标> 设置。", "goal-resume-none", messageId);
          return;
        }
        const goal = activeRun
          ? await updateGoalRunGoal(activeRun, { status: "active" })
          : (await startGoalRun(chatId, { ...source, chat_id: chatId, ...(chatType ? { chat_type: chatType } : {}), message_id: messageId, id: messageId, content: JSON.stringify({ text: `/goal resume` }) }, session, { status: "active" })).goal;
        if (activeRun) await sendMarkdown(chatId, goalMarkdown(session, goal, "已恢复 Codex goal"), "goal-resume", messageId);
        return;
      }

      const job = activeCodexJobs.get(chatId);
      if (job && job.mode !== "app-server-goal") {
        await sendText(chatId, "当前 Codex 任务还在运行，等这一轮结束后再设置 goal，或先发送 /stop。", "goal-busy", messageId);
        return;
      }

      let goal = null;
      const tasks = deps.interactionFeatures?.tasks;
      if (tasks?.goalFiles) {
        let files;
        try { files = await tasks.goalFiles(source, session); }
        catch (error) {
          return await sendText(chatId, (error?.code === "SIDE_INPUT" ? error.message : "附件核对失败。") +
            "目标未提交，请核对附件后重新发送。", "goal-files-error", messageId);
        }
        if (!files) return await sendText(chatId, "目标附件或会话已变化，未执行。请重新核对。", "goal-files-stale", messageId);
        if (files.length) source = { ...source, attachments: files };
      }
      if (activeRun) {
        goal = await updateGoalRunGoal(activeRun, { objective: text, status: "active" }, source);
        if (!goal && activeRun.goalCleared) {
          if (activeGoalRuns.get(chatId) === activeRun) activeGoalRuns.delete(chatId);
          activeRun = null;
        }
      }
      if (!activeRun) {
        goal = (await startGoalRun(chatId, { ...source, chat_id: chatId, ...(chatType ? { chat_type: chatType } : {}), message_id: messageId, id: messageId, content: JSON.stringify({ text: `/goal ${text}` }) }, session, { objective: text, status: "active" })).goal;
      }
      if (activeRun) await sendMarkdown(chatId, goalMarkdown(session, goal, "已更新 Codex goal"), "goal-set", messageId);
      if (typeof goal?.objective === "string" && goal.objective !== text) {
        await sendText(chatId, "飞桥已提交原文，Codex 保存的目标与输入有差异。请用 /goal status 核对原生目标。", "goal-native-change", messageId);
      }
    } catch (error) {
      if (error?.goalNoticeDelivered) return;
      const failure = classifyCodexFailure(error);
      await sendMarkdown(
        chatId,
        [
          "**Codex goal 操作失败**",
          "",
          failureShortText(failure),
          "",
          "```",
          truncateCardText(errorText(error), 1500),
          "```",
        ].join("\n"),
        "goal-error",
        messageId,
      );
    }
  }

  const MODEL_LIST_TTL_MS = nativeOptions.CATALOG_TTL_MS;
  const modelListCache = new Map();
  let catalogGeneration = 0;

  function sourceKey(settings) {
    return settings.accountAlias ? "account:" + settings.accountAlias : settings.provider || "openai";
  }

  function catalogIdentity(settings) {
    const provider = deps.findCodexProvider?.(settings.provider) || settings;
    const apiKey = provider.envKey ? process.env[provider.envKey] : provider.apiKey;
    const credHash = apiKey ? createHash("sha256").update(apiKey).digest("hex").slice(0, 12) : "";
    return { provider, key: JSON.stringify([provider.id || settings.provider, provider.baseUrl, credHash,
      provider.envKey, settings.accountAlias, catalogGeneration]) };
  }

  async function getCachedProviderModels(targetSession, { forceRefresh = false } = {}) {
    const settings = effectiveSessionSettings(targetSession);
    const { key, provider } = catalogIdentity(settings);
    const cached = !forceRefresh && modelListCache.get(key);
    const hit = Boolean(cached && Date.now() - cached.fetchedAt < MODEL_LIST_TTL_MS);
    const result = hit ? cached.result : await listCurrentProviderModels(targetSession);
    if (!hit && Array.isArray(result?.models) && result.models.length) {
      modelListCache.set(key, { fetchedAt: Date.now(), result: { models: result.models, source: result.source } });
    }
    const models = Array.isArray(result?.models) ? result.models : [];
    return { result, hit, models, settings, provider };
  }

  function commandArgs(rest) {
    return String(rest || "").trim().split(/\s+/).filter(Boolean);
  }

  function codexModelCardData(session, listedModels = null) {
    const settings = effectiveSessionSettings(session);
    const entry = modelListCache.get(catalogIdentity(settings).key);
    const sourceModels = Array.isArray(listedModels) ? listedModels
      : entry && Date.now() - entry.fetchedAt < MODEL_LIST_TTL_MS ? entry.result.models : [];
    const seen = new Set();
    const modelOptions = [];
    for (const item of sourceModels) {
      const id = String(item?.id || item?.model || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      modelOptions.push({
        id,
        label: item?.displayName && item.displayName !== id ? item.displayName : "",
        efforts: extractLiveEffortsFromModel(item),
        current: id === settings.model,
      });
    }
    try {
      const verificationId = typeof deps.runtimeOptionsForSession === "function"
        ? deps.runtimeOptionsForSession(session)?.verificationIdentity
        : "";
      const extras = verificationId && verifiedModels?.list ? verifiedModels.list(verificationId) : [];
      for (const extra of extras) {
        const id = String(extra?.model || "").trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        modelOptions.unshift({
          id,
          label: "目录外实测",
          efforts: [],
          current: id === settings.model,
        });
      }
    } catch {}
    const liveCap = { efforts: extractLiveEffortsFromModel(sourceModels.find(item => (item.id || item.model) === settings.model)) };
    if (!liveCap.efforts.length) liveCap.efforts = settings.reasoningMapping?.liveEfforts;
    const cap = settings.reasoningMapping?.capability;
    const capEfforts = Array.isArray(liveCap?.efforts) && liveCap.efforts.length
      ? liveCap.efforts
      : (Array.isArray(cap?.selectableEfforts) && cap.selectableEfforts.length
        ? cap.selectableEfforts
        : (typeof acceptedEfforts === "function" && cap && MODEL_REASONING_REGISTRY
          ? acceptedEfforts(cap, MODEL_REASONING_REGISTRY)
          : []));
    const efforts = capEfforts.length ? capEfforts : ["low", "medium", "high", "xhigh", "max"];
    return {
      models: modelOptions,
      currentModel: settings.model || "",
      efforts,
      currentEffort: settings.requestedReasoning || "",
    };
  }

  async function sendModelCardOrMarkdown(chatId, session, markdownText, tag, messageId, chatType, {
    listedModels = null,
    title = "🤖 Codex 模型与思考强度",
    collapsibleTitle = "",
    collapsibleMarkdown = "",
    collapsibleExpanded = false,
    usageNote = MODEL_USAGE_NOTE,
  } = {}) {
    const data = codexModelCardData(session, listedModels);
    const sentAsCard = await deps.interactionFeatures?.sendModelControlCard?.({
      chatId,
      chatType: chatType || "",
      sourceMessageId: messageId,
      markdownText,
      ...data,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
    });
    if (!sentAsCard) await sendMarkdown(chatId, combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote), tag, messageId);
  }

  function codexProviderCardData(session) {
    const settings = effectiveSessionSettings(session);
    const providerOptions = [];
    const seen = new Set();
    for (const provider of (typeof listCodexProviders === "function" ? listCodexProviders() : [])) {
      if (!provider?.id || seen.has(provider.id)) continue;
      seen.add(provider.id);
      providerOptions.push({
        id: provider.id,
        label: provider.name && provider.name !== provider.id ? provider.name : "",
        current: !settings.accountAlias && !session.providerBundleOverride && provider.id === settings.provider,
      });
    }
    try {
      const accounts = openaiAccounts.listAccounts(openaiAccounts.accountsRoot());
      for (const account of accounts) {
        if (!account?.alias || seen.has(account.alias)) continue;
        seen.add(account.alias);
        providerOptions.push({
          id: account.alias,
          label: account.state === "saved" ? "OpenAI 官方" : "需重登",
          current: account.alias === settings.accountAlias,
        });
      }
    } catch {}
    for (const bundle of (Array.isArray(PROVIDER_BUNDLES) ? PROVIDER_BUNDLES : [])) {
      if (!bundle?.id || seen.has(bundle.id)) continue;
      seen.add(bundle.id);
      providerOptions.push({
        id: bundle.id,
        label: bundle.name || "快捷组合",
        current: bundle.id === session.providerBundleOverride,
      });
    }
    const { efforts, currentEffort } = codexModelCardData(session);
    return {
      providers: providerOptions,
      currentProvider: settings.accountAlias || session.providerBundleOverride || settings.provider || "",
      efforts,
      currentEffort,
    };
  }

  async function sendProviderCardOrMarkdown(chatId, session, markdownText, tag, messageId, chatType, {
    title = "🔌 Codex 渠道与默认设置",
    collapsibleTitle = "",
    collapsibleMarkdown = "",
    collapsibleExpanded = false,
    usageNote = PROVIDER_USAGE_NOTE,
  } = {}) {
    const data = codexProviderCardData(session);
    const sentAsCard = await deps.interactionFeatures?.sendProviderControlCard?.({
      chatId,
      chatType: chatType || "",
      sourceMessageId: messageId,
      markdownText,
      ...data,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
    });
    if (!sentAsCard) await sendMarkdown(chatId, combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote), tag, messageId);
  }

  function isUtilityCodexModelId(modelId) {
    const id = String(modelId || "").trim().toLowerCase();
    return !id
      || id === "codex-auto-review"
      || id.startsWith("gpt-image")
      || /(^|[-_/])(image|tts|whisper|transcribe|embedding|moderation|realtime|audio|search-preview|auto-review)($|[-_/])/.test(id);
  }

  function pickProviderFallbackModel(models) {
    if (!Array.isArray(models) || !models.length) return null;
    const explicitDefault = models.find((item) => item?.isDefault);
    if (explicitDefault) return explicitDefault;
    const general = models.filter((item) => !isUtilityCodexModelId(item?.id || item?.model));
    if (!general.length) return null;
    const scoreModel = (id) => {
      const lower = String(id || "").trim().toLowerCase();
      const match = lower.match(/^gpt-(\d+)(?:\.(\d+))?/);
      const major = match ? Number(match[1]) : 0;
      const minor = match && match[2] ? Number(match[2]) : 0;
      const tier = lower.includes("astra") ? 4 : (lower.includes("sol") ? 3 : (lower.includes("terra") ? 2 : (lower.includes("luna") ? 1 : 0)));
      const preferStandard = lower.endsWith("-pro") ? 0 : 1;
      return [major, minor, tier, preferStandard];
    };
    return [...general].sort((a, b) => {
      const idA = String(a?.id || a?.model || "");
      const idB = String(b?.id || b?.model || "");
      const sa = scoreModel(idA);
      const sb = scoreModel(idB);
      for (let i = 0; i < sa.length; i += 1) {
        if (sb[i] !== sa[i]) return sb[i] - sa[i];
      }
      return idA.localeCompare(idB);
    })[0] || models[0];
  }

  async function handleProviderCommand(chatId, rest, messageId, chatType = "") {
    const args = commandArgs(rest);
    const action = String(args[0] || '').toLowerCase();
    if (!args.length || ['status', 'view', 'check', 'list', 'shortcut', 'shortcuts', 'bundle', 'bundles'].includes(action)) {
      const session = getSession(chatId);
      if (action === 'list') {
        const shortcuts = ['shortcut', 'shortcuts', 'bundle', 'bundles'].includes(String(args[1] || '').toLowerCase());
        if (shortcuts) {
          await sendProviderCardOrMarkdown(chatId, session, providerShortcutListMarkdown(session), 'provider-shortcuts', messageId, chatType, {
            title: '🔌 Codex 快捷组合',
          });
        } else {
          const pv = providerListData(session);
          await sendProviderCardOrMarkdown(chatId, session, pv.bodyMarkdown, 'provider-list', messageId, chatType, {
            title: '🔌 Codex 渠道列表',
            collapsibleTitle: pv.collapsibleTitle,
            collapsibleMarkdown: pv.collapsibleMarkdown,
            collapsibleExpanded: false,
          });
        }
      }
      else if (['shortcut', 'shortcuts', 'bundle', 'bundles'].includes(action)) {
        await sendProviderCardOrMarkdown(chatId, session, providerShortcutListMarkdown(session), 'provider-shortcuts', messageId, chatType, {
          title: '🔌 Codex 快捷组合',
        });
      }
      else {
        const pv = providerListData(session);
        await sendProviderCardOrMarkdown(chatId, session, pv.bodyMarkdown, 'provider-status', messageId, chatType, {
          title: '🔌 Codex 渠道与默认设置',
          collapsibleTitle: pv.collapsibleTitle,
          collapsibleMarkdown: pv.collapsibleMarkdown,
          collapsibleExpanded: false,
        });
      }
      return;
    }
    if (activeCodexJobs.has(chatId) || eventDispatcher.isChatActive(chatId, messageId)) {
      await sendText(chatId, '当前会话有任务正在执行，请在任务结束后切换账号或 Provider。', 'provider-busy', messageId); return;
    }
    const cmdStartedAt = Date.now();
    await openaiAccounts.discoverAccount(openaiAccounts.accountsRoot(), CONFIG.codexHome);
    await syncChatSessionsWithCodex(chatId, { ensureRunnableCurrent: false });
    const session = getSession(chatId);
    const target = { ...session };
    const persist = action === 'save';
    const isClear = ['clear', 'default', 'reset'].includes(action);
    const restArgs = persist ? args.slice(1) : [...args];
    let explicitModel;
    try { explicitModel = nativeOptions.takeProviderModel(restArgs); }
    catch (error) { return sendText(chatId, error.message, "provider-form", messageId); }
    let requestedEffort = '';
    if (!isClear && restArgs.length >= 2) {
      const maybeEffort = normalizeReasoningEffort(restArgs[restArgs.length - 1]);
      if (maybeEffort && (REASONING_EFFORTS?.has(maybeEffort) || explicitModel || restArgs.length === 2 && !findCodexProvider(restArgs.join(" ")))) {
        requestedEffort = maybeEffort;
        restArgs.pop();
      }
    }
    let id = normalizeProviderTarget(restArgs.join(' '));
    if (persist && !id) {
      const currentSettings = effectiveSessionSettings(session);
      id = normalizeProviderTarget(currentSettings.accountAlias || session.providerBundleOverride || currentSettings.provider || '');
    }
    let defaults = null;
    let bundle = null;
    try {
      if (isClear) {
        target.providerOverride = ''; target.openaiAccountOverride = '';
        clearProviderBundleOverride(target);
      } else {
        const savedAccount = openaiAccounts.listAccounts(openaiAccounts.accountsRoot()).find(account => account.alias === id);
        bundle = savedAccount ? null : findProviderBundle(id);
        const provider = savedAccount ? { id: 'openai' } : findCodexProvider(bundle?.provider || id);
        if (!provider) { await sendProviderCardOrMarkdown(chatId, session, providerListMarkdown(session, '没有找到 provider：' + id), 'provider-miss', messageId, chatType); return; }
        if (savedAccount) openaiAccounts.readAccountAuth(openaiAccounts.accountsRoot(), savedAccount.alias);
        clearProviderBundleOverride(target);
        target.providerOverride = provider.id;
        target.openaiAccountOverride = savedAccount?.alias || '';
        if (bundle) {
          target.providerBundleOverride = bundle.id; target.modelOverride = bundle.model;
          if (bundle.reasoning) target.reasoningOverride = bundle.reasoning;
        }
        if (explicitModel) {
          if (bundle) throw new Error("模型组合与 --model 不能同时设置。");
          target.modelOverride = explicitModel;
        }
        if (persist) defaults = { values: { model_provider: provider.id, ...(explicitModel && { model: explicitModel }),
          ...(bundle ? { model: bundle.model, ...(bundle.reasoning ? { model_reasoning_effort: bundle.reasoning } : {}) } : {}) }, account: savedAccount?.alias || '' };
      }
      let catalogConfirmedModel = "";
      let listedForTarget = null;
      let catalogCacheHit = false;
      let routerProbed = false;
      let slowProbeNotified = false;
      const notifySlowProbeOnce = async () => {
        if (slowProbeNotified) return;
        slowProbeNotified = true;
        try {
          await sendText(chatId, "⏳ 正在验证目标渠道与模型可用性…", "provider-verifying", messageId);
        } catch {}
      };
      const hasCatalogFetcher = typeof deps !== "undefined"
        ? typeof deps.listCurrentProviderModels === "function"
        : typeof listCurrentProviderModels === "function";
      if (!bundle && !isClear && hasCatalogFetcher && typeof effectiveSessionSettings === "function") {
        try {
          // A saved login and a warm model list do not prove this account still works.
          const cached = await getCachedProviderModels(target, { forceRefresh: Boolean(effectiveSessionSettings(target).accountAlias) });
          listedForTarget = cached.result;
          catalogCacheHit = cached.hit;
          const models = cached.models;
          if (models.length) {
            const targetSettings = cached.settings;
            const currentModel = targetSettings.model;
            const matchedCurrent = models.find((item) => (item.id || item.model) === currentModel);
            let verifiedCurrent = false;
            if (currentModel && !matchedCurrent && listedForTarget?.source === "provider") {
              const targetVerificationId = typeof deps.runtimeOptionsForSession === "function"
                ? deps.runtimeOptionsForSession(target)?.verificationIdentity
                : "";
              if (targetVerificationId && verifiedModels?.has?.(targetVerificationId, currentModel)) {
                verifiedCurrent = true;
              } else if (typeof deps.testCurrentProviderModel === "function") {
                try {
                  await notifySlowProbeOnce();
                  await deps.testCurrentProviderModel(target, currentModel);
                  verifiedCurrent = true;
                  routerProbed = true;
                } catch (cause) {
                  const option = pickProviderFallbackModel(models);
                  const error = nativeOptions.missingProviderModel(id, currentModel, option?.id || option?.model);
                  error.cause = cause;
                  throw error;
                }
              }
            }
            if (currentModel && !matchedCurrent && !verifiedCurrent) {
              const fallbackModel = pickProviderFallbackModel(models);
              const nextModelId = fallbackModel?.id || fallbackModel?.model || "";
              if (!explicitModel || listedForTarget?.source === "openai-account") {
                throw nativeOptions.missingProviderModel(id, currentModel, nextModelId);
              }
            } else if (matchedCurrent) {
              catalogConfirmedModel = currentModel;
              const liveEfforts = extractLiveEffortsFromModel(matchedCurrent);
              if (liveEfforts.length) {
                nativeOptions.requireCompatibleEffort(currentModel, requestedEffort || targetSettings.requestedReasoning, liveEfforts);
                rememberLiveReasoningEfforts(target, sourceKey(targetSettings), currentModel, liveEfforts, listedForTarget.source);
              }
            }
          }
        } catch (error) {
          if (effectiveSessionSettings(target).accountAlias || ["OPENAI_ACCOUNT_AUTH", "NATIVE_MODEL_CONFLICT",
            "NATIVE_EFFORT_CONFLICT"].includes(error?.code)) throw error;
        }
      }
      if (!isClear && requestedEffort) {
        const nextSettings = effectiveSessionSettings(target);
        await validateReasoningSelectionLive(target, nextSettings.provider, nextSettings.model, requestedEffort, { listed: listedForTarget });
        target.reasoningOverride = requestedEffort;
        if (persist && defaults?.values) {
          defaults.values.model_reasoning_effort = requestedEffort;
        }
      }
      const switchBinding = await providerSwitcher.switch(session, target, defaults, {
        catalogConfirmedModel,
        validatedAccount: listedForTarget?.source === "openai-account" && !catalogCacheHit ? listedForTarget.settings?.accountAlias : "",
        onSlowProbeStart: notifySlowProbeOnce,
      });
      if (persist) {
        if (defaults?.values?.model) CONFIG.codexModel = defaults.values.model;
        if (defaults?.values?.model_reasoning_effort) CONFIG.codexReasoning = defaults.values.model_reasoning_effort;
        catalogGeneration += 1;
        modelListCache.clear();
      }
      if (target.liveReasoningCapabilities) {
        session.liveReasoningCapabilities = { ...(session.liveReasoningCapabilities || {}), ...target.liveReasoningCapabilities };
        saveSessions();
      }
      const switchTitle = switchBinding?.handoffMode === 'clean-handoff'
        ? (persist
          ? '已通过跨渠道上下文承接切换至新渠道，并保存默认设置。下轮仅附有限的历史文字摘录。'
          : '已通过跨渠道上下文承接切换至新渠道。下轮仅附有限的历史文字摘录，原生权限和附件上下文须重新确认。')
        : switchBinding?.handoffMode === 'restored-original'
          ? (persist
            ? '已切回原渠道并无损恢复原生会话，并保存默认设置。'
            : '已切回原渠道并无损恢复原生会话。')
          : (persist
            ? '已接续当前会话，并保存默认设置。'
            : '已接续当前会话，历史与工作区保留。');
      await sendProviderCardOrMarkdown(chatId, session, providerStatusMarkdown(session, switchTitle), 'provider-set', messageId, chatType);
      if (typeof log === "function" && typeof effectiveSessionSettings === "function") {
        const finalSettings = effectiveSessionSettings(session);
        log("INFO", "command completed", {
          command: "/provider",
          action: persist ? "save" : (isClear ? "clear" : "switch"),
          provider: finalSettings.accountAlias || finalSettings.provider || "",
          model: finalSettings.model || "",
          durationMs: Math.max(0, Date.now() - cmdStartedAt),
          cacheHit: catalogCacheHit,
          probed: Boolean(routerProbed || switchBinding?.probed),
        });
      }
      if (typeof deps !== "undefined" && typeof deps.prewarmAppServerPool === "function") {
        Promise.resolve(deps.prewarmAppServerPool(session)).catch(() => {});
      }
    } catch (error) {
      await sendMarkdown(chatId, runtimeCommandErrorMarkdown('Provider 切换未完成，原绑定保留', error), 'provider-error', messageId);
    }
  }

  function providerStatusMarkdown(session, notice = "") {
    const settings = effectiveSessionSettings(session);
    const provider = findCodexProvider(settings.provider);
    const bundle = findProviderBundle(session.providerBundleOverride);
    const activeId = settings.accountAlias || settings.provider || "默认";
    const extraLines = [];
    if (bundle) extraLines.push(`组合：\`${bundle.id}\`（${providerBundleLabel(bundle)}）`);
    if (session.providerSwitchTransaction) extraLines.push("⏳ 切换准备中；当前显示的仍是已生效设置。");
    if (session.codexThreadTransition?.phase === "uncertain") extraLines.push("⚠️ 此前接续结果尚待核实，原会话绑定保留。");
    if (!settings.accountAlias && !provider) {
      extraLines.push("⚠️ provider 未在当前 config.toml 中找到，请确认 Bridge 启动配置。");
    } else if (!settings.accountAlias && provider?.envKey && !provider.envVisible) {
      extraLines.push(`⚠️ 环境变量 \`${provider.envKey}\` 当前进程不可见，配置后需重启 Bridge。`);
    }
    return formatProviderStatusSummary({
      notice,
      sessionTitle: session.title || "未命名会话",
      sessionId: session.id,
      provider: activeId,
      providerLabel: settings.accountAlias ? "OpenAI 官方账号" : (provider?.name && provider.name !== activeId ? provider.name : ""),
      providerSource: session.providerOverride || session.openaiAccountOverride ? "会话覆盖" : "配置默认",
      model: settings.model || "默认",
      effort: settings.requestedReasoning || "默认",
      extraLines,
    });
  }

  function providerListData(session, notice = "") {
    const settings = effectiveSessionSettings(session);
    const activeId = settings.accountAlias || settings.provider || "";
    const items = [];
    for (const provider of listCodexProviders()) {
      const warning = provider.envKey && !provider.envVisible ? `${provider.envKey} 不可见` : "";
      items.push({
        id: provider.id,
        name: provider.name || provider.id,
        tag: provider.builtIn ? "内置" : (provider.requiresOpenaiAuth ? "OpenAI 鉴权" : "第三方渠道"),
        warning,
        current: !settings.accountAlias && provider.id === settings.provider,
      });
    }
    const accounts = openaiAccounts.listAccounts(openaiAccounts.accountsRoot());
    for (const account of accounts) {
      items.push({
        id: account.alias,
        name: "OpenAI 官方账号",
        tag: account.state === "saved" ? "已保存" : "",
        warning: account.state === "saved" ? "" : "需重登",
        current: account.alias === settings.accountAlias,
      });
    }
    if (settings.accountAlias && !accounts.some((item) => item.alias === settings.accountAlias)) {
      items.push({
        id: settings.accountAlias,
        name: "OpenAI 官方账号",
        warning: "已移除或不可用",
        current: true,
      });
    }
    const summaryMd = providerStatusMarkdown(session, notice);
    const catalogView = formatCompactProviderCatalog({
      providers: items,
      activeProviderId: activeId,
    });
    const bodyMarkdown = catalogView.inlineMarkdown ? `${summaryMd}\n\n${catalogView.inlineMarkdown}` : summaryMd;
    return {
      summaryMarkdown: summaryMd,
      bodyMarkdown,
      collapsibleTitle: catalogView.collapsibleTitle,
      collapsibleMarkdown: catalogView.collapsibleMarkdown,
    };
  }

  function providerListMarkdown(session, title = "Codex provider 列表") {
    const pv = providerListData(session, title);
    return combineFallbackMarkdown(pv.bodyMarkdown, pv.collapsibleMarkdown, PROVIDER_USAGE_NOTE);
  }

  function providerShortcutListMarkdown(session, title = "Codex provider 快捷组合") {
    const lines = [`**${title}**`, ""];
    if (!PROVIDER_BUNDLES.length) {
      lines.push("当前没有配置快捷组合。");
      return lines.join("\n");
    }
    for (const bundle of PROVIDER_BUNDLES) {
      const marker = bundle.id === session.providerBundleOverride ? " ← 当前" : "";
      const exists = findCodexProvider(bundle.provider);
      const availability = exists ? "" : "；底层 provider 未配置";
      lines.push(`- \`${bundle.id}\`${marker}：${bundle.name}；${providerBundleLabel(bundle)}${availability}`);
    }
    lines.push("");
    lines.push("快捷组合仍可直接使用，例如：`/provider m2c-kimi`。");
    lines.push("它会同时设置 provider、model 和 reasoning；默认 `/provider list` 只显示真实 Codex provider。");
    return lines.join("\n");
  }

  function providerDetailLine(provider) {
    if (!provider) return "";
    const parts = [];
    if (provider.baseUrl) parts.push(`base_url ${provider.baseUrl}`);
    if (provider.requiresOpenaiAuth) parts.push("使用 OpenAI 登录/API key");
    if (provider.envKey) {
      parts.push(`${provider.envKey} ${provider.envVisible ? "当前 Bridge 进程可见" : "当前 Bridge 进程不可见，设置环境变量后需要重启 Bridge"}`);
    } else if (!provider.requiresOpenaiAuth) {
      parts.push("未配置 env_key");
    }
    parts.push(serviceTierForProviderDetail(provider));
    if (provider.builtIn) parts.push("内置");
    return parts.join("；") || "无额外信息";
  }

  async function handleModelCommand(chatId, rest, messageId, chatType = "") {
    let args = commandArgs(rest);
    const action = String(args[0] || "").toLowerCase();
    if (!["", "status", "view", "list", "refresh"].includes(action)) await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);

    if (!args.length || action === "status" || action === "view") {
      await sendModelCardOrMarkdown(chatId, session, modelStatusMarkdown(session), "model-status", messageId, chatType);
      return;
    }

    if (action === "capability" || action === "capabilities") {
      let liveLookup = null;
      try {
        const listed = (await getCachedProviderModels(session)).result;
        const activeModel = effectiveSessionSettings(session).model;
        const matched = (listed.models || []).find((item) => (item.id || item.model) === activeModel) || null;
        liveLookup = {
          ok: true,
          source: listed.source,
          totalModels: (listed.models || []).length,
          matched,
        };
      } catch (error) {
        liveLookup = {
          ok: false,
          error: String(error?.message || error).slice(0, 160),
        };
      }
      await sendMarkdown(chatId, modelCapabilityMarkdown(session, { liveLookup }), "model-capability", messageId);
      return;
    }

    if (action === "list" || action === "refresh") {
      try {
        const listData = await modelListData(session, { forceRefresh: action === "refresh" });
        await sendModelCardOrMarkdown(chatId, session, listData.summaryMarkdown, "model-list", messageId, chatType, {
          listedModels: listData.models,
          title: "🤖 Codex 模型列表",
          collapsibleTitle: listData.collapsibleTitle,
          collapsibleMarkdown: listData.collapsibleMarkdown,
          collapsibleExpanded: false,
        });
      } catch (error) {
        await sendMarkdown(chatId, runtimeCommandErrorMarkdown("provider /models 查询失败", error), "model-list-error", messageId);
      }
      return;
    }

    if (action === "test" || action === "check") {
      if (activeCodexJobs.has(chatId)) {
        await sendText(chatId, "当前任务运行中不能测试模型，请等待完成或 /stop 后再执行 /model test。", "model-test-busy", messageId);
        return;
      }
      const model = cleanOverride(args[1]);
      if (!model) {
        await sendText(chatId, "用法：`/model test <模型ID>`，例如 `/model test gpt-5.5`。", "model-test-usage", messageId);
        return;
      }
      try {
        await sendMarkdown(chatId, modelTestMarkdown(await testCurrentProviderModel(session, model)), "model-test", messageId);
      } catch (error) {
        await sendMarkdown(chatId, runtimeCommandErrorMarkdown("Provider 原生模型验证失败", error), "model-test-error", messageId);
      }
      return;
    }

    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前任务运行中不能切换模型，请等待完成或 /stop 后再执行 /model。", "model-busy", messageId);
      return;
    }

    if (["clear", "default", "reset"].includes(action)) {
      session.modelOverride = "";
      session.reasoningOverride = "";
      session.updatedAt = Date.now();
      saveSessions();
      await sendModelCardOrMarkdown(chatId, session, modelStatusMarkdown(session, "已清除当前会话的 model/reasoning 覆盖。"), "model-clear", messageId, chatType);
      return;
    }

    const persist = action === "save";
    if (persist) args = args.slice(1);
    const first = String(args[0] || "").toLowerCase();

    try {
      if (persist && !args.length) {
        const curSettings = effectiveSessionSettings(session);
        if (!curSettings.model) {
          await sendText(chatId, "当前没有可保存的模型，请先指定：`/model save <模型ID> [推理强度]`。", "model-save-usage", messageId);
          return;
        }
        await writeCodexConfigValue("model", curSettings.model);
        CONFIG.codexModel = curSettings.model;
        if (curSettings.requestedReasoning) {
          await writeCodexConfigValue("model_reasoning_effort", curSettings.requestedReasoning);
          CONFIG.codexReasoning = curSettings.requestedReasoning;
        }
        session.modelOverride = "";
        session.reasoningOverride = "";
        session.providerBundleOverride = "";
        session.updatedAt = Date.now();
        saveSessions();
        await sendModelCardOrMarkdown(chatId, session, modelStatusMarkdown(session, "已将当前模型与推理强度保存为全局默认。"), "model-set", messageId, chatType);
        return;
      }

      if (first === "effort" || first === "reasoning") {
        const cmdStartedAt = Date.now();
        const effort = normalizeReasoningEffort(args[1]);
        if (!effort) {
          let liveLookup = null;
          try {
            const listed = (await getCachedProviderModels(session)).result;
            const activeModel = effectiveSessionSettings(session).model;
            const matched = (listed.models || []).find((item) => (item.id || item.model) === activeModel) || null;
            liveLookup = { ok: true, source: listed.source, totalModels: (listed.models || []).length, matched };
          } catch (err) {
            liveLookup = { ok: false, error: String(err?.message || err).slice(0, 160) };
          }
          await sendModelCardOrMarkdown(chatId, session, modelCapabilityMarkdown(session, { includeUsage: true, liveLookup }), "model-effort-usage", messageId, chatType);
          return;
        }
        const curSettings = effectiveSessionSettings(session);
        const liveCheck = await validateReasoningSelectionLive(session, curSettings.provider, curSettings.model, effort);
        if (persist) {
          await writeCodexConfigValue("model_reasoning_effort", effort);
          CONFIG.codexReasoning = effort;
        }
        setSessionOverride(session, "reasoningOverride", effort);
        await sendModelCardOrMarkdown(chatId, session, modelStatusMarkdown(session, persist ? "已切换并保存 reasoning。" : "已切换当前会话 reasoning。"), "model-effort", messageId, chatType);
        if (typeof log === "function") {
          log("INFO", "command completed", {
            command: "/effort",
            action: persist ? "save" : "set",
            effort,
            durationMs: Math.max(0, Date.now() - cmdStartedAt),
            cacheHit: Boolean(liveCheck?.cacheHit),
          });
        }
        return;
      }

      const cmdStartedAt = Date.now();
      const model = cleanOverride(args[0]);
      let effort = normalizeReasoningEffort(args[1]);
      if (!model) {
        await sendText(chatId, "用法：`/model <模型ID> [推理强度]`，例如 `/model gpt-5.6-sol max`。", "model-usage", messageId);
        return;
      }
      if (args[1] && !effort) {
        const supportedList = [...REASONING_EFFORTS].map((item) => `\`${item}\``).join("、");
        await sendText(chatId, `推理强度只能是：${supportedList}。`, "model-effort-invalid", messageId);
        return;
      }
      let cachedCatalog = null;
      if (args.length > 2) throw new Error("模型或强度参数有多余内容，原设置未更改。");
      if (model.toLowerCase() !== "default" && typeof deps !== "undefined" && typeof deps.listCurrentProviderModels === "function") {
        cachedCatalog = await getCachedProviderModels(session);
      }
      await assertCurrentProviderModelAvailable(session, model, { listed: cachedCatalog?.result || null });
      const cur = effectiveSessionSettings(session);
      if (effort) {
        await validateReasoningSelectionLive(session, cur.provider, model, effort, { listed: cachedCatalog?.result || null });
      } else if (model.toLowerCase() !== "default") {
        const matched = cachedCatalog?.models?.find(entry => (entry.id || entry.model) === model);
        const levels = extractLiveEffortsFromModel(matched);
        nativeOptions.requireCompatibleEffort(model, cur.requestedReasoning, levels);
        rememberLiveReasoningEfforts(session, sourceKey(cur), model, levels, cachedCatalog?.result?.source);
      }

      if (model.toLowerCase() === "default") {
        session.modelOverride = "";
      } else {
        session.modelOverride = model;
        if (persist) {
          await writeCodexConfigValue("model", model);
          CONFIG.codexModel = model;
        }
      }
      session.providerBundleOverride = "";
      if (effort) {
        session.reasoningOverride = effort;
        if (persist) {
          await writeCodexConfigValue("model_reasoning_effort", effort);
          CONFIG.codexReasoning = effort;
        }
      }
      session.updatedAt = Date.now();
      saveSessions();
      await sendModelCardOrMarkdown(
        chatId,
        session,
        modelStatusMarkdown(session, `${persist ? "已切换并保存全局默认模型设置。" : "已切换当前会话模型设置。"}`),
        "model-set",
        messageId,
        chatType,
      );
      if (typeof log === "function") {
        log("INFO", "command completed", {
          command: "/model",
          action: persist ? "save" : "set",
          model,
          effort: effort || "",
          durationMs: Math.max(0, Date.now() - cmdStartedAt),
          cacheHit: Boolean(cachedCatalog?.hit),
        });
      }
    } catch (error) {
      await sendMarkdown(chatId, runtimeCommandErrorMarkdown("model 操作失败", error), "model-error", messageId);
    }
  }

  async function handleEffortCommand(chatId, rest, messageId, chatType = "") {
    const trimmed = String(rest || "").trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed || lower === "status" || lower === "view") {
      const session = getSession(chatId);
      let liveLookup = null;
      let listedModels = null;
      try {
        const listed = (await getCachedProviderModels(session)).result;
        listedModels = listed.models || null;
        const cur = effectiveSessionSettings(session);
        const matched = (listed.models || []).find((item) => (item.id || item.model) === cur.model) || null;
        const liveEfforts = extractLiveEffortsFromModel(matched);
        if (liveEfforts.length) {
          rememberLiveReasoningEfforts(session, sourceKey(cur), cur.model, liveEfforts, listed.source || "live");
          saveSessions();
        }
        liveLookup = { ok: true, source: listed.source, totalModels: (listed.models || []).length, matched };
      } catch (err) {
        liveLookup = { ok: false, error: String(err?.message || err).slice(0, 160) };
      }
      await sendModelCardOrMarkdown(chatId, session, modelCapabilityMarkdown(session, { includeUsage: true, liveLookup }), "effort-status", messageId, chatType, { listedModels });
      return;
    }
    if (["clear", "default", "reset"].includes(lower)) {
      if (activeCodexJobs.has(chatId)) {
        await sendText(chatId, "当前任务运行中不能修改推理强度，请等待完成或 /stop 后再执行 /effort clear。", "effort-busy", messageId);
        return;
      }
      await syncChatSessionsWithCodex(chatId);
      const session = getSession(chatId);
      session.reasoningOverride = "";
      session.updatedAt = Date.now();
      saveSessions();
      await sendModelCardOrMarkdown(chatId, session, modelStatusMarkdown(session, "已清除当前会话的推理强度覆盖，恢复默认。"), "effort-clear", messageId, chatType);
      return;
    }
    await handleModelCommand(chatId, `effort ${trimmed}`, messageId, chatType);
  }

  function normalizeReasoningEffort(value) {
    const text = String(value || "").trim().toLowerCase();
    return nativeOptions.effortToken(text) ? text : "";
  }

  function extractLiveEffortsFromModel(modelEntry) {
    if (!modelEntry || !Array.isArray(modelEntry.supportedReasoningEfforts)) return [];
    return [...new Set(modelEntry.supportedReasoningEfforts
      .map((item) => String(typeof item === "string" ? item : item?.reasoningEffort || "").trim().toLowerCase())
      .filter(nativeOptions.effortToken))];
  }

  function rememberLiveReasoningEfforts(session, providerKey, model, efforts, source = "live") {
    if (!session || !model || !Array.isArray(efforts) || !efforts.length) return;
    session.liveReasoningCapabilities = {
      ...(session.liveReasoningCapabilities || {}),
      [`${providerKey || "openai"}\0${model}`]: { efforts: [...efforts], source, observedAt: Date.now() },
    };
  }

  function validateReasoningSelection(provider, model, effort) {
    const mapping = mapReasoningEffort({ provider, model, effort }, MODEL_REASONING_REGISTRY);
    if (!nativeOptions.effortToken(effort)) throw new Error("推理强度参数格式无效");
    return { ...mapping, requestedEffort: effort, effectiveEffort: effort,
      mapped: false, supported: true, upstreamValue: "", reason: "native_unverified" };
  }

  async function validateReasoningSelectionLive(session, provider, model, effort, { listed = null } = {}) {
    const normalized = String(effort || "").trim().toLowerCase();
    let cacheHit = Boolean(listed);
    try {
      let catalog = listed;
      if (!catalog && typeof deps.listCurrentProviderModels === "function") {
        const cached = await getCachedProviderModels(session);
        catalog = cached.result;
        cacheHit = cached.hit;
      }
      const matched = (catalog?.models || []).find((item) => (item.id || item.model) === model) || null;
      const liveEfforts = extractLiveEffortsFromModel(matched);
      if (liveEfforts.length) {
        const cur = effectiveSessionSettings(session);
        rememberLiveReasoningEfforts(session, sourceKey(cur), model, liveEfforts, catalog.source || "live");
        if (!liveEfforts.includes(normalized)) {
          throw new Error(`模型 ${model} 实时上游不支持推理强度 ${normalized}；实时支持档位：${liveEfforts.join("、")}`);
        }
        return { supported: true, requestedEffort: normalized, effectiveEffort: normalized, upstreamValue: normalized, liveVerified: true, liveEfforts, cacheHit };
      }
    } catch (error) {
      if (String(error?.message || "").includes("实时上游不支持推理强度")) throw error;
    }
    return { ...validateReasoningSelection(provider, model, normalized), cacheHit };
  }

  function modelStatusMarkdown(session, notice = "") {
    const settings = effectiveSessionSettings(session);
    const mapping = settings.reasoningMapping;
    const providerId = settings.accountAlias || settings.provider || "默认";
    const provider = settings.accountAlias ? null : findCodexProvider(settings.provider);
    const cardData = codexModelCardData(session);
    const extraLines = [];
    if (mapping && !mapping.supported) {
      extraLines.push(`⚠️ 当前强度 \`${settings.requestedReasoning}\` 不受该模型规则支持`);
    } else if (mapping?.mapped && mapping.upstreamValue && mapping.upstreamValue !== settings.requestedReasoning) {
      extraLines.push(`上游映射：实际参数 \`${mapping.effectiveEffort}\` → 上游语义 \`${mapping.upstreamValue}\``);
    }
    const speedLabel = displayServiceTier(settings.serviceTier) || "原生设置";
    const sandboxLabel = CONFIG.codexSandbox || CONFIG.sandbox || "默认";
    return formatModelStatusSummary({
      notice,
      sessionTitle: session.title || "未命名会话",
      sessionId: session.id,
      model: settings.model || "",
      modelSource: session.modelOverride ? "会话覆盖" : "配置默认",
      modelFallbackText: "`默认`",
      effort: settings.requestedReasoning || "",
      effortSource: session.reasoningOverride ? "会话覆盖" : "配置默认",
      effortFallbackText: "`默认`",
      efforts: cardData.efforts,
      provider: providerId,
      providerLabel: settings.accountAlias ? "OpenAI 官方账号" : (provider?.name && provider.name !== providerId ? provider.name : ""),
      permissionField: "速度与权限",
      permissionLabel: `\`${speedLabel}\` · \`${sandboxLabel}\``,
      extraLines,
    });
  }

  function modelCapabilityMarkdown(session, { includeUsage = false, liveLookup = null } = {}) {
    const settings = effectiveSessionSettings(session);
    const mapping = settings.reasoningMapping;
    const capability = mapping.capability;
    const review = reasoningReviewStatus(capability, MODEL_REASONING_REGISTRY);
    const supported = acceptedEfforts(capability, MODEL_REASONING_REGISTRY);
    const rows = capabilityOutcomeLines({
      provider: settings.provider,
      model: settings.model,
      currentEffort: settings.requestedReasoning,
    }, MODEL_REASONING_REGISTRY);
    const liveLines = [];
    if (liveLookup?.ok && liveLookup.matched) {
      const liveEfforts = Array.isArray(liveLookup.matched.supportedReasoningEfforts)
        ? liveLookup.matched.supportedReasoningEfforts
          .map((item) => (typeof item === "string" ? item : item?.reasoningEffort))
          .filter(Boolean)
        : [];
      const liveTiers = Array.isArray(liveLookup.matched.serviceTiers)
        ? liveLookup.matched.serviceTiers.map((tier) => `${tier.name || tier.id}(${tier.id})`).filter(Boolean)
        : [];
      if (liveEfforts.length) {
        const srcLabel = liveLookup.source === "openai-account"
          ? "官方账号实时查询"
          : (liveLookup.source === "provider-api" ? "渠道实时接口" : "Codex app-server 实时查询");
        liveLines.push(`实时上游支持档位：${liveEfforts.map((effort) => `\`${effort}\``).join("、")}（来源：${srcLabel}）· 目录声明，未确认本轮服务端实际应用值`);
        if (liveTiers.length) liveLines.push(`实时速度档：${liveTiers.join("、")}`);
      } else {
        liveLines.push(`实时渠道核验：\`${settings.model}\` 在当前渠道实时目录中可见（共 ${liveLookup.totalModels} 个模型；接口未返回档位元数据，下方本地规则仅供参考）`);
      }
    } else if (liveLookup?.ok && !liveLookup.matched && settings.model) {
      liveLines.push(`实时渠道核验：⚠️ \`${settings.model}\` 未出现在当前实时目录中（共 ${liveLookup.totalModels} 个模型）`);
    } else if (liveLookup && !liveLookup.ok) {
      liveLines.push(`实时核验：暂不可用（${liveLookup.error}），以下展示本地规则表`);
    }
    const lines = [
      "**当前模型推理能力**",
      "",
      `provider：\`${settings.provider || "默认"}\``,
      `模型：\`${settings.model || "默认"}\``,
      ...liveLines,
      `规则：\`${capability.name}\` (${capability.id})`,
      `状态：${capability.known ? `${review.stale ? "待复核" : "已收录"} · 核验 ${capability.verifiedAt} · 下次 ${review.reviewDueAt}` : "未收录 · 通用透传"}`,
      `可接受请求值：${supported.map((effort) => `\`${effort}\``).join("、")}`,
      "",
      "历史规则表仅供参考，飞桥不据此改写请求。",
      ...rows,
      "",
      `下次请求强度：\`${settings.requestedReasoning || "原生默认"}\`，服务端应用值未确认。`,
      capability.sourceUrl ? `来源：${capability.sourceUrl}` : "来源：暂无模型专属来源",
      capability.verificationNote ? `核验说明：${capability.verificationNote}` : "",
      `能力池版本：\`${MODEL_REASONING_REGISTRY.registryVersion}\``,
    ].filter(Boolean);
    if (includeUsage) {
      lines.push(
        "",
        "切换当前会话：`/model effort <请求值>`",
        `例如：\`/model effort ${settings.requestedReasoning || MODEL_REASONING_REGISTRY.defaultRequestedEffort}\``,
      );
    }
    return lines.join("\n");
  }

  function modelTestMarkdown(result) {
    return [
      "**模型测活成功**",
      "",
      `provider：\`${result.settings.provider || "默认"}\``,
      `model：\`${result.model}\``,
      `接口：\`${result.url}\``,
      result.provider?.envKey ? `鉴权：\`${result.provider.envKey}\`` : "",
      result.responseId ? `response id：\`${result.responseId}\`` : "",
      `耗时：${result.elapsedMs} ms`,
      "",
      "这次测试只确认当前 provider + model 能完成一次轻量 `/responses` 请求，不会切换会话模型，也不会写入 config.toml。",
    ].filter(Boolean).join("\n");
  }

  async function modelListData(session, { forceRefresh = false } = {}) {
    const { result, hit, models, settings } = await getCachedProviderModels(session, { forceRefresh });

    const listedIds = new Set(models.map((m) => m.id || m.model).filter(Boolean));
    const extraVerified = result.source === "provider"
      ? verifiedModels.list(runtimeOptionsForSession(session).verificationIdentity)
        .filter((item) => item?.model && !listedIds.has(item.model))
        .map((item) => ({
          id: item.model,
          current: item.model === settings.model,
          verifiedAt: item.verifiedAt,
        }))
      : [];

    const sourceLabel = result.source === "openai-account"
      ? "官方账号实时目录"
      : (result.source === "provider"
        ? `${settings.provider || "渠道"} 实时 /v1/models`
        : "Codex app-server 目录");

    const normalizedList = models
      .map((model) => {
        const id = String(model.id || model.model || "").trim();
        if (!id) return null;
        return {
          id,
          name: model.displayName && model.displayName !== id ? model.displayName : "",
          efforts: extractLiveEffortsFromModel(model),
          tiers: Array.isArray(model.serviceTiers) && model.serviceTiers.length
            ? model.serviceTiers.map((tier) => `${tier.name || tier.id}(${tier.id})`)
            : [],
          isDefault: Boolean(model.isDefault),
          current: id === settings.model,
        };
      })
      .filter(Boolean);

    const summaryMarkdown = modelStatusMarkdown(session);
    const catalogView = formatCompactModelCatalog({
      sourceLabel: hit ? sourceLabel + "（缓存）" : sourceLabel,
      models: normalizedList,
      currentModel: settings.model || "",
      extraVerifiedModels: extraVerified,
    });
    return {
      summaryMarkdown,
      collapsibleTitle: catalogView.collapsibleTitle,
      collapsibleMarkdown: catalogView.detailMarkdown,
      markdown: combineFallbackMarkdown(summaryMarkdown, catalogView.detailMarkdown, MODEL_USAGE_NOTE),
      models,
    };
  }

  async function modelListMarkdown(session) {
    return (await modelListData(session)).markdown;
  }

  async function handleFastCommand(chatId, rest, messageId) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const args = commandArgs(rest);
    let action = String(args[0] || "").toLowerCase();
    let persist = false;
    if (action === "save") {
      persist = true;
      action = String(args[1] || "").toLowerCase();
    }

    if (!action || action === "status" || action === "view") {
      await sendMarkdown(chatId, fastStatusMarkdown(session), "fast-status", messageId);
      return;
    }

    if (activeCodexJobs.has(chatId)) {
      await sendText(chatId, "当前任务运行中不能切换 Fast 模式，请等待完成或 /stop 后再执行 /fast。", "fast-busy", messageId);
      return;
    }

    try {
      if (action === "on") {
        if (persist) await writeCodexConfigValue("service_tier", FAST_SERVICE_TIER);
        setSessionOverride(session, "serviceTierOverride", FAST_SERVICE_TIER);
        await sendMarkdown(chatId, fastStatusMarkdown(session, persist ? "已开启并保存 Fast 模式。" : "已开启当前会话 Fast 模式。"), "fast-on", messageId);
        return;
      }

      if (action === "off") {
        if (persist) await writeCodexConfigValue("service_tier", STANDARD_SERVICE_TIER);
        setSessionOverride(session, "serviceTierOverride", STANDARD_SERVICE_TIER);
        await sendMarkdown(chatId, fastStatusMarkdown(session, persist ? "已关闭并保存 Fast 模式。" : "已关闭当前会话 Fast 模式。"), "fast-off", messageId);
        return;
      }

      if (action === "clear" || action === "default" || action === "reset") {
        setSessionOverride(session, "serviceTierOverride", "");
        await sendMarkdown(chatId, fastStatusMarkdown(session, "已清除当前会话速度覆盖，后续使用 Codex 配置默认值。"), "fast-clear", messageId);
        return;
      }

      if (action === "tier") {
        const tier = cleanOverride(args[persist ? 2 : 1]);
        if (!tier) {
          await sendText(chatId, "用法：`/fast tier <serviceTier>`，例如 `/fast tier priority`。", "fast-tier-usage", messageId);
          return;
        }
        setSessionOverride(session, "serviceTierOverride", tier);
        await sendMarkdown(chatId, fastStatusMarkdown(session, `已切换当前会话 serviceTier：\`${tier}\`。`), "fast-tier", messageId);
        return;
      }

      await sendText(chatId, "用法：`/fast on`、`/fast off`、`/fast status`、`/fast clear`。", "fast-usage", messageId);
    } catch (error) {
      await sendMarkdown(chatId, runtimeCommandErrorMarkdown("fast 操作失败", error), "fast-error", messageId);
    }
  }

  function fastStatusMarkdown(session, title = "Codex Fast 模式") {
    const settings = effectiveSessionSettings(session);
    const tier = displayServiceTier(settings.serviceTier);
    const fastOn = tier === "fast";
    return [
      `**${title}**`,
      "",
      `当前会话：\`${session.title || "未命名会话"}\` (${session.id})`,
      `速度：\`${tier || "默认"}\`${session.serviceTierOverride ? "（会话覆盖）" : "（配置默认）"}`,
      `状态：${fastOn ? "Fast 开启" : tier === "standard" ? "Standard 关闭 Fast" : "跟随 Codex 配置"}`,
      "说明：Fast 是 Codex 官方 1.5x 速度模式，会消耗更多额度；API key provider 走标准 API 计费，不能使用 ChatGPT Fast credits。",
      "",
      "用法：`/fast on`、`/fast off`、`/fast status`、`/fast save on`、`/fast clear`",
    ].join("\n");
  }

  function runtimeCommandErrorMarkdown(title, error) {
    return [
      `**${title}**`,
      "",
      "```",
      truncateCardText(errorText(error), 1500),
      "```",
    ].join("\n");
  }

  function stopClearMode(rest) {
    const text = String(rest || "").trim().toLowerCase();
    if (!text) return "";
    if (["queue", "queued", "clear", "current"].includes(text)) return "chat";
    if (["all", "queues", "clearall", "clear-all"].includes(text)) return "all";
    return "";
  }

  function clearQueuedWorkForChat(chatId, { all = false } = {}) {
    return clearQueuedWorkAndAdvanceGeneration({
      chatId,
      all,
      clearEvents: clearPendingEventsForChat,
      activeJobs: activeCodexJobs,
      activeGoalRuns,
      cleanupDownloads: cleanupClearedDownloads,
    });
  }

  async function clearQueueCommand(chatId, rest, messageId) {
    const all = stopClearMode(rest) === "all";
    const cleared = clearQueuedWorkForChat(chatId, { all });
    await sendText(
      chatId,
      formatClearQueueReply({
        all,
        ...cleared,
        queueSummaryText: all ? "" : queueSummary(chatId),
      }),
      "clearqueue",
      messageId,
    );
  }

  async function interruptSingleActiveJob(targetChatId, job) {
    if (activeCodexJobs.get(targetChatId) !== job) return true;
    stoppedJobs.add(job.messageId);
    if (job.rootMessageId) stoppedJobs.add(job.rootMessageId);

    if (['claude', 'antigravity'].includes(job.mode) && job.client) {
      job.client.interrupt();
      setTimeout(() => {
        if (activeCodexJobs.get(targetChatId) === job && job.pid) terminateProcessTree(job.pid, true);
      }, 5000).unref?.();
      if (job.finished) await Promise.race([job.finished, delay(15_000)]);
      return activeCodexJobs.get(targetChatId) !== job;
    }

    if (job.mode === "app-server-goal" && job.client && job.threadId) {
      try {
        const result = await job.client.request("thread/goal/set", { threadId: job.threadId, status: "paused" }, 15_000);
        const run = activeGoalRuns.get(targetChatId);
        if (run) applyGoalRunNativeState(run, result?.goal || null);
        else {
          const session = getSession(targetChatId);
          if (!job.sessionId || session.id === job.sessionId) updateSessionGoal(session, result?.goal || null);
        }
      } catch (error) {
        if (isNoGoalExistsError(error)) {
          const run = activeGoalRuns.get(targetChatId);
          if (run) applyGoalRunNativeState(run, null);
          else {
            const session = getSession(targetChatId);
            if (!job.sessionId || session.id === job.sessionId) updateSessionGoal(session, null);
          }
          log("INFO", "codex goal already absent during stop", {
            chatId: targetChatId,
            pid: job.pid,
            threadId: job.threadId,
          });
        } else {
          log("WARN", "codex goal pause during stop failed", {
            chatId: targetChatId,
            pid: job.pid,
            threadId: job.threadId,
            error: String(error.message || error).slice(0, 1000),
          });
        }
      }
    }

    if (["app-server", "app-server-goal"].includes(job.mode) && job.client && job.threadId && job.turnId) {
      try {
        await job.client.request("turn/interrupt", { threadId: job.threadId, turnId: job.turnId }, 15_000);
        setTimeout(() => {
          const current = activeCodexJobs.get(targetChatId);
          if (current === job && job.pid) terminateProcessTree(job.pid, true);
        }, 5000).unref?.();
        if (job.finished) await Promise.race([job.finished, delay(15_000)]);
        return activeCodexJobs.get(targetChatId) !== job;
      } catch (error) {
        log("WARN", "codex turn interrupt failed; falling back to process termination", {
          chatId: targetChatId,
          pid: job.pid,
          threadId: job.threadId,
          turnId: job.turnId,
          error: String(error.message || error).slice(0, 1000),
        });
      }
    }

    if (activeCodexJobs.get(targetChatId) !== job) return true;
    terminateProcessTree(job.pid, false);
    setTimeout(() => {
      if (activeCodexJobs.get(targetChatId) === job && job.pid) terminateProcessTree(job.pid, true);
    }, 5000).unref?.();
    if (job.finished) await Promise.race([job.finished, delay(15_000)]);
    return activeCodexJobs.get(targetChatId) !== job;
  }

  async function stopAllActiveJobs(chatId, messageId) {
    const cleared = clearQueuedWorkForChat(chatId, { all: true });
    const clearedTotal = cleared.removedQueued + cleared.cancelledPreflight + cleared.cancelledPendingSteers;
    const targets = [...activeCodexJobs.entries()];
    const stoppedBg = CONFIG.engine === "antigravity"
      ? Number((await antigravityBridge?.stopBackground?.(chatId, { all: true })) || 0)
      : (CONFIG.engine === "claude"
        ? Number((await claudeBridge?.stopBackground?.(chatId, { all: true })) || 0)
        : 0);
    if (!targets.length) {
      if (stoppedBg > 0) {
        await sendText(
          chatId,
          `已停止 ${stoppedBg} 个后台保活等待唤醒的 ${ENGINE_LABEL} 会话。已清空全部等待队列：${cleared.removedQueued} 条，取消尚未提交的任务：${cleared.cancelledPreflight} 条，取消尚未发送的补充指令：${cleared.cancelledPendingSteers} 条。`,
          "stopall-bg",
          messageId,
        );
        return;
      }
      if (CONFIG.engine === "codex") {
        try {
          await syncChatSessionsWithCodex(chatId);
          const session = getSession(chatId);
          const goal = await getAppServerGoal(session);
          if (goalStatusIsActive(goal?.status)) {
            const paused = await setAppServerGoal(session, { status: "paused" });
            await sendMarkdown(
              chatId,
              goalMarkdown(session, paused || goal, `已暂停 Codex goal，并清理全部等待队列 ${cleared.removedQueued} 条、未提交 ${cleared.cancelledPreflight} 条、未发送补充 ${cleared.cancelledPendingSteers} 条`),
              "stopall-goal-pause",
              messageId,
            );
            return;
          }
        } catch (error) {
          if (!isNoGoalExistsError(error)) {
            log("WARN", "native goal pause without active job failed", {
              chatId,
              error: String(error.message || error).slice(0, 1000),
            });
          }
        }
      }
      await sendText(
        chatId,
        `当前全实例没有运行中的 ${ENGINE_LABEL} 任务。已清空全部等待队列：${cleared.removedQueued} 条，取消尚未提交的任务：${cleared.cancelledPreflight} 条，取消尚未发送的补充指令：${cleared.cancelledPendingSteers} 条。`,
        "stopall-none",
        messageId,
      );
      return;
    }

    await sendText(chatId, `Stopping ${targets.length} active job(s)...`, "stopall-start", messageId);
    const results = await Promise.all(targets.map(async ([targetChatId, job]) => {
      try {
        const ended = await interruptSingleActiveJob(targetChatId, job);
        return { chatId: targetChatId, ended, error: "" };
      } catch (error) {
        return { chatId: targetChatId, ended: false, error: String(error?.message || error).slice(0, 300) };
      }
    }));
    const stoppedCount = results.filter((item) => item.ended).length;
    const failed = results.filter((item) => !item.ended);
    const clearText = `已清空全部等待队列：${cleared.removedQueued} 条，取消尚未提交：${cleared.cancelledPreflight} 条，取消未发送补充：${cleared.cancelledPendingSteers} 条（合计 ${clearedTotal} 条）。`;
    if (!failed.length) {
      await sendText(chatId, `已停止全部 ${stoppedCount} 个运行中聊天任务。${clearText}`, "stopall", messageId);
    } else {
      await sendText(
        chatId,
        `已停止 ${stoppedCount}/${targets.length} 个运行中聊天任务（仍有 ${failed.length} 个未结束：${failed.map((item) => item.chatId).join("、")}）。${clearText}`,
        "stopall-partial",
        messageId,
      );
    }
  }

  async function stopCurrentJob(chatId, messageId, { clearMode = "", target = "" } = {}) {
    const current = activeCodexJobs.get(chatId);
    const starting = deps.startingRuns?.get(chatId);
    const beforeSubmit = starting && (!target || target === starting.messageId) &&
      starting.state.terminal === "running" && starting.state.inputStage === "local";
    if (!current && beforeSubmit) {
      starting.state.stopRequested = true;
      stoppedJobs.add(starting.messageId);
      const cleared = clearMode ? clearQueuedWorkForChat(chatId, { all: clearMode === "all" }) : null;
      await sendText(chatId, "已登记停止，提交前会取消本条任务。" +
        (cleared ? `已移除等待队列 ${cleared.removedQueued} 条。` : ""), "stop-pending", messageId);
      return;
    }
    if (target && target !== current?.messageId && target !== current?.rootMessageId) {
      await sendText(chatId, "原任务已经结束，未停止其他任务。", "stop-stale", messageId);
      return;
    }
    const cleared = clearMode ? clearQueuedWorkForChat(chatId, { all: clearMode === "all" }) : null;
    const clearedText = cleared
      ? `等待队列 ${cleared.removedQueued} 条、未提交 ${cleared.cancelledPreflight} 条、未发送补充 ${cleared.cancelledPendingSteers} 条`
      : "";
    const job = activeCodexJobs.get(chatId);
    if (!job) {
      if (CONFIG.engine === "claude" && claudeBridge?.hasBackground?.(chatId)) {
        await claudeBridge.stopBackground(chatId);
        await sendText(
          chatId,
          `已停止后台保活等待唤醒的 Claude 会话。${clearMode ? `已清理${clearedText}。` : ""}`,
          "stop-bg",
          messageId,
        );
        return;
      }
      if (CONFIG.engine === "claude") await claudeBridge?.retireWarm?.(chatId);
      if (CONFIG.engine === "antigravity" && antigravityBridge?.hasBackground?.(chatId)) {
        await antigravityBridge.stopBackground(chatId);
        await sendText(
          chatId,
          `已停止后台保活等待唤醒的 Antigravity 会话。${clearMode ? `已清理${clearedText}。` : ""}`,
          "stop-bg",
          messageId,
        );
        return;
      }
      if (CONFIG.engine === "antigravity") await antigravityBridge?.retireWarm?.(chatId);
      if (CONFIG.engine === "codex") {
        try {
          await syncChatSessionsWithCodex(chatId);
          const session = getSession(chatId);
          const goal = await getAppServerGoal(session);
          if (goalStatusIsActive(goal?.status)) {
            const paused = await setAppServerGoal(session, { status: "paused" });
            await sendMarkdown(
              chatId,
              goalMarkdown(session, paused || goal, `已暂停 Codex goal${clearMode ? `，并清理${clearedText}` : ""}`),
              "stop-goal-pause",
              messageId,
            );
            return;
          }
        } catch (error) {
          if (!isNoGoalExistsError(error)) {
            log("WARN", "native goal pause without active job failed", {
              chatId,
              error: String(error.message || error).slice(0, 1000),
            });
          }
        }
      }
      await sendText(chatId, `当前没有运行中的 ${ENGINE_LABEL} 任务。${clearMode ? `已清理${clearedText}。` : ""}`, "stop-none", messageId);
      return;
    }
    if (beforeSubmit && (starting.messageId === job.messageId || starting.messageId === job.rootMessageId)) {
      starting.state.stopRequested = true;
    }
    // A failed progress message must never suppress cancellation.
    await Promise.resolve().then(() => sendText(chatId, "Stopping", "stop-start", messageId))
      .catch(() => log("WARN", "stop notification failed", { messageId }));
    if (activeCodexJobs.get(chatId) !== job) {
      await sendText(chatId, "原任务已经结束，未停止其他任务。", "stop-stale", messageId);
      return;
    }
    const ended = await interruptSingleActiveJob(chatId, job);
    await sendText(
      chatId,
      ended
        ? `Stopped${clearMode ? `；已清理${clearedText}。` : "。"}`
        : `停止失败：当前 ${job.mode === "app-server-goal" ? "Codex goal" : `${ENGINE_LABEL} 任务`}仍未结束。`,
      "stop",
      messageId,
    );
  }

  async function handleSteerCommand(event, rest, messageId) {
    const chatId = event.chat_id;
    const userContent = String(rest ?? "");
    const selected = hasSteerSelection(event);
    const directAttachments = Array.isArray(event.attachments) ? event.attachments : [];
    let delivery = "";
    const capturedJob = event._steerJob || activeCodexJobs.get(chatId);
    const steerEntry = capturedJob ? ensureSteerEntry({ event, job: capturedJob, chatId, messageId }) : null;

    // Checkpoint 1: cancelled before reaching steerInFlight (e.g. during prepareCommandAttachments)
    if (steerEntry && isSteerEntryCancelled(capturedJob, steerEntry)) {
      removeSteerEntry(capturedJob, steerEntry);
      if (!selected) cleanupClearedDownloads(directAttachments);
      await sendText(chatId, STEER_CANCELLED_BY_CLEARQUEUE_REPLY, "steer-cancelled", messageId);
      return;
    }

    const downloadFailures = Number(event.attachmentDownload?.failed?.image || 0)
      + Number(event.attachmentDownload?.failed?.file || 0);
    if (downloadFailures) {
      if (steerEntry) { steerEntry.state = "failed"; removeSteerEntry(capturedJob, steerEntry); }
      if (!selected && directAttachments.length) {
        await withAttachmentLock(chatId, () => addPendingAttachments(chatId, directAttachments));
      }
      const failedParts = [];
      if (event.attachmentDownload.failed.image) {
        failedParts.push(`${event.attachmentDownload.failed.image} 张图片`);
      }
      if (event.attachmentDownload.failed.file) {
        failedParts.push(`${event.attachmentDownload.failed.file} 个文件`);
      }
      await sendText(
        chatId,
        `附件下载不完整（${failedParts.join("、")}失败），本次补充指令没有追加。`
          + (!selected && directAttachments.length
            ? ` 已成功下载的${formatAttachmentCounts(directAttachments)}已暂存，重试 /steer 时会自动带上。`
            : " 请重新发送附件后再试。"),
        "steer-attachment-download-failed",
        messageId,
      );
      return;
    }

    const pendingPreview = selected ? [] : cleanupPendingAttachments(chatId);
    if (!userContent && !directAttachments.length && !pendingPreview.length) {
      if (steerEntry) { steerEntry.state = "failed"; removeSteerEntry(capturedJob, steerEntry); }
      await sendText(chatId, "用法：/steer <要追加到当前任务的补充指令>", "steer-usage", messageId);
      return;
    }

    const job = activeCodexJobs.get(chatId);
    if (!job || (capturedJob && job !== capturedJob)) {
      if (steerEntry) { steerEntry.state = "failed"; removeSteerEntry(capturedJob, steerEntry); }
      if (!selected && directAttachments.length) {
        await withAttachmentLock(chatId, () => addPendingAttachments(chatId, directAttachments));
      }
      await sendText(
        chatId,
        (capturedJob && job !== capturedJob
          ? "当前任务已结束，未追加任何内容。"
          : `当前没有正在运行的 ${ENGINE_LABEL} 任务，未追加任何内容。`) + steerFileHint(event),
        "steer-no-job",
        messageId,
      );
      return;
    }
    const gapGoal = () => {
      if (job.mode !== "app-server-goal" || !deps.queueGoalSteer) return null;
      const run = activeGoalRuns.get(chatId);
      return run && !run.done && !run.goalCleared && run.client === job.client && run.threadId === job.threadId
        && (!run.goal?.status || run.goal.status === "active") ? run : null;
    };
    if (
      !job.client
      || !job.threadId
      || (!job.turnId && !gapGoal())
      || !["app-server", "app-server-goal"].includes(job.mode)
    ) {
      if (steerEntry) { steerEntry.state = "failed"; removeSteerEntry(job, steerEntry); }
      if (!selected && directAttachments.length) {
        await withAttachmentLock(chatId, () => addPendingAttachments(chatId, directAttachments));
      }
      await sendText(
        chatId,
        "当前任务尚未进入可追加指令的原生 Codex turn，未追加任何内容。请稍后重试。"
          + (!selected && directAttachments.length ? " 已下载附件会为下次 /steer 暂存。" : steerFileHint(event)),
        "steer-not-ready",
        messageId,
      );
      return;
    }

    let steerAttachments = [];
    let sending = false;
    let accepted = false;
    let outcome = "sent";
    const previous = job.steerInFlight || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      // Checkpoint 2: inside serial steerInFlight slot, before touching pendingAttachments or RPC
      if (steerEntry && isSteerEntryCancelled(job, steerEntry)) {
        outcome = "cancelled";
        if (!selected) cleanupClearedDownloads(directAttachments);
        return;
      }
      if (
        activeCodexJobs.get(chatId) !== job
        || !job.client
        || job.client.closed
        || !job.threadId
        || (!job.turnId && !gapGoal())
      ) {
        outcome = "ended";
        if (!selected && directAttachments.length) {
          await withAttachmentLock(chatId, () => addPendingAttachments(chatId, directAttachments));
        }
        return;
      }

      if (!selected) await pendingAttachmentStore?.waitForDownloads?.(chatId, { maxSeq: event?.enqueueSeq });
      const pendingTaken = selected ? [] : await withAttachmentLock(chatId, () => (
        event?.enqueueSeq ? takePendingAttachments(chatId, { maxSeq: event.enqueueSeq }) : takePendingAttachments(chatId)
      ));
      steerAttachments = [...pendingTaken, ...directAttachments];
      event.attachments = steerAttachments;
      const inputOptions = steerAttachments.length && job.turnId
        ? await codexAudioOptions(job.client, job.model, steerAttachments, job.threadId) : {};
      await deps.interactionFeatures?.tasks?.beforeSteer?.(event, steerAttachments);

      // Re-check generation right before irreversible dispatch
      if (steerEntry && isSteerEntryCancelled(job, steerEntry)) {
        outcome = "cancelled";
        if (pendingTaken.length) {
          await withAttachmentLock(chatId, () => addPendingAttachments(chatId, pendingTaken));
        }
        if (!selected) cleanupClearedDownloads(directAttachments);
        steerAttachments = [];
        return;
      }

      const betweenTurns = !job.turnId && gapGoal();
      if (activeCodexJobs.get(chatId) !== job || !job.client || job.client.closed || (!job.turnId && !betweenTurns)) {
        outcome = "ended";
        if (!selected && steerAttachments.length) await withAttachmentLock(chatId, () => addPendingAttachments(chatId, steerAttachments));
        return;
      }
      if (betweenTurns) {
        markSteerEntryDispatched(job, steerEntry);
        sending = true;
        outcome = await deps.queueGoalSteer(betweenTurns, { event, messageId, userContent }, { quiet: true }) || "queued";
        accepted = outcome === "accepted";
        return;
      }
      // Irreversible point of no return: transition to dispatched synchronously right before RPC
      const params = appServerSteerParams(job.threadId, job.turnId, event, userContent, {
        ...inputOptions, onAttachments: label => { delivery = label; },
      });
      markSteerEntryDispatched(job, steerEntry);
      sending = true;
      const expected = job.turnId;
      const result = await job.client.request("turn/steer", params, 60_000);
      if (!result?.turnId || result.turnId !== expected) {
        throw Object.assign(new Error("原生回执与目标回合不匹配，未改绑任务。"), { code: "NATIVE_ACK_UNKNOWN" });
      }
      accepted = true;

      const session = sessions.chats[chatId]?.sessions?.find((item) => item.id === job.sessionId);
      if (session) {
        appendHistory(
          session,
          "user",
          userContent || `${event.attachments?.length || 0} attachment(s)`,
        );
      }

      const run = activeGoalRuns.get(chatId);
      if (job.mode === "app-server-goal" && run?.client === job.client) {
        run.currentTurnId = job.turnId;
        run.state.goalSteerCount += 1;
        run.state.footer = "thinking";
        await run.updateCard?.();
      }
    });
    job.steerInFlight = current;

    try {
      await current;
      if (outcome === "cancelled") {
        await sendText(chatId, STEER_CANCELLED_BY_CLEARQUEUE_REPLY, "steer-cancelled", messageId);
      } else if (outcome === "ended") {
        await sendText(chatId, `当前 ${ENGINE_LABEL} turn 已结束，未追加任何内容。` + steerFileHint(event), "steer-ended", messageId);
      } else if (outcome === "queued") {
        await sendText(chatId, "已进入当前目标的补充队列，尚未确认 Codex 接收。请留意目标卡上的补充计数。", "goal-steer-wait", messageId);
      } else if (outcome === "failed") {
        return; // The goal runner already sent the transport receipt.
      } else {
        await sendText(
          chatId,
          `已将补充指令${steerAttachments.length ? `（含${formatAttachmentCounts(steerAttachments)}）` : ""}`
            + `追加到当前正在运行的 ${ENGINE_LABEL} 任务，不会创建新任务。` + (delivery ? "\n" + delivery : ""),
          "steer-done",
          messageId,
        );
      }
    } catch (error) {
      if (outcome === "queued") {
        log("WARN", "goal steer queued but confirmation failed", { chatId, messageId });
        return;
      }
      if (accepted) {
        log("WARN", "steer accepted but confirmation failed", { chatId, messageId });
        await sendText(chatId, "Codex 已接收补充要求，但记录或回执异常，请勿重复提交。", "steer-accepted", messageId).catch(() => {});
        return;
      }
      if (steerEntry && steerEntry.state === "pending") steerEntry.state = "failed";
      const rejected = !sending || (error.method === "turn/steer" && typeof error.code === "number");
      const restored = rejected && !selected && steerAttachments.length > 0;
      if (restored) await withAttachmentLock(chatId, () => addPendingAttachments(chatId, steerAttachments));
      const detail = rejected && isActiveTurnRaceError(error)
        ? `当前 ${ENGINE_LABEL} turn 已经结束或正在切换，未追加任何内容。`
        : inputReceipt(sending ? "sending" : "local", error) + " " + errorText(error).slice(0, 500);
      log("WARN", "explicit turn steer failed", {
        chatId,
        messageId,
        threadId: job.threadId,
        turnId: job.turnId,
        error: errorText(error).slice(0, 1000),
      });
      await sendText(
        chatId,
        detail + (restored ? " 附件已暂存，可在下一次 /steer 中重试。" : rejected ? steerFileHint(event) : " 请先核对原任务，未自动重发或转存。"),
        "steer-error",
        messageId,
      );
    } finally {
      if (steerEntry) removeSteerEntry(job, steerEntry);
      delete event._steerEntry;
      delete event._steerJob;
      if (job.steerInFlight === current) job.steerInFlight = null;
    }
  }

  async function handleCompactCommand(chatId, messageId) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const job = activeCodexJobs.get(chatId);
    if (job) {
      await sendText(chatId, `当前 ${ENGINE_LABEL} 任务还在运行，等这一轮结束后再发送 /compact。`, "compact-busy", messageId);
      return;
    }

    if (CONFIG.runMode === "exec") {
      await sendText(chatId, "当前 runMode=exec，没有可压缩的 app-server 原生 thread。", "compact-exec-mode", messageId);
      return;
    }

    if (!session.codexThreadId) {
      await sendText(chatId, "当前会话还没有创建 Codex 原生 thread。先发送一条普通消息，再用 /compact。", "compact-no-thread", messageId);
      return;
    }

    await sendText(chatId, `开始压缩当前 Codex 原生 thread：${session.codexThreadId}`, "compact-start", messageId);
    try {
      const result = await compactAppServerThread(session);
      await sendMarkdown(
        chatId,
        [
          "**Codex 上下文已压缩**",
          "",
          `本地会话：${session.title || "未命名会话"} (${session.id})`,
          `原生 thread：\`${result.threadId}\``,
          `耗时：${formatDuration(result.durationMs)}`,
          `时间：${formatTime(session.lastCompactedAt)}`,
          "",
          contextStatusBlock(session).join("\n"),
        ].join("\n"),
        "compact-done",
        messageId,
      );
    } catch (error) {
      log("ERROR", "codex app-server compaction failed", {
        sessionId: session.id,
        threadId: session.codexThreadId,
        error: String(error.stack || error).slice(0, 2000),
      });
      await sendMarkdown(
        chatId,
        [
          "**Codex 上下文压缩失败**",
          "",
          "```",
          String(error.message || error).slice(0, 1500),
          "```",
        ].join("\n"),
        "compact-error",
        messageId,
      );
    }
  }

  function helpMarkdown() {
    return [
      "**Codex Bot 命令**",
      taskHelp("codex"),
      "",
      "`/help` — 显示帮助",
      "`/status` — 查看 bot、登录、事件监听、当前绑定状态",
      "`/new [标题]` — 创建新的本地会话上下文",
      "`/now` — 查看当前状态（工作区、会话、任务、队列）",
      "`/how` — 同 `/now`",
      "`/context` — 查看当前 Codex 原生 thread、token 和压缩状态",
      "`/goal [目标]` — 查看或启动原生 Codex Goal mode；运行中普通消息会作为当前 goal 的补充指令；支持 `/goal pause`、`/goal resume`、`/goal clear`",
      "`/provider [id]` — 查看或切换当前会话 provider；`/provider list` 列出真实 provider；`/provider shortcuts` 列出旧快捷组合",
      "`/model [模型ID] [推理强度]` — 查看或切换当前会话模型；`/model list` 查询当前 provider 的 /models；`/model test <id>` 测活",
      "`/effort [档位|clear]` — 查看、独立切换或清除当前会话推理强度（同 `/model effort`）",
      "`/fast on|off|status|clear` — 切换、查看或清除 Codex 速度设置。`/fast save on` 保存默认值",
      "`/compact` — 触发当前原生 thread 的上下文压缩",
      "`/steer <补充内容>` — 将补充指令追加到当前正在运行的 Codex turn；不会创建新任务",
      "`/sessions` / `/list [all]` — 列出飞书会话和 Codex 侧边栏会话（`/list all` 包含全部工作区与残留记录）",
      "`/switch <序号或ID>` — 切换到已有 Codex 会话",
      "`/rename 新标题` / `/rename <序号> 新标题` — 修改当前会话或 /list 指定会话标题",
      "`/delete <序号或ID>` — 预览当前和历史线程，支持 `1 2 3`、`1-18`、`3-7 8-12`，需 `/confirm delete <序号或区间>` 确认",
      "`/delete residue` — 主用户私聊预览已删除会话的历史缓存，另行确认清理",
      CONFIG.engine === "codex" ? "`/delete empty-cache` — 主用户私聊预览本 Bot 闲置空会话，保留当前会话，另行确认清理" : "`/delete empty-cache` — 主用户私聊单独预览受管空目录或空摘要，另行确认清理",
      "`/reset` — 清空当前会话上下文",
      "`/stop` — 停止当前 Codex 任务",
      "`/stop queue` — 停止当前任务，并清空当前聊天的等待队列",
      "`/stop all` / `/stopall` — 停止当前任务，并清空本 Bot 全部等待队列",
      "`/queue` — 查看等待队列",
      "`/clearqueue [all]` / `/clearqueueall` — 清空当前聊天或全部等待队列",
      "`/cron help` — 定时任务：例如 `/cron add 每天 09:00 <提示词>`、`/cron list`、`/cron del <编号>`",
      "`/list` — 同 `/sessions`",
      "",
      "直接发送文本会进入当前会话。群聊里可以 @codex助手 后发送文本。",
    ].join("\n");
  }

  function goalStatusLabel(status) {
    switch (String(status || "")) {
      case "active": return "进行中";
      case "paused": return "已暂停";
      case "blocked": return "受阻";
      case "usageLimited": return "使用量受限";
      case "budgetLimited": return "预算受限";
      case "complete": return "已完成";
      default: return status || "未知";
    }
  }

  function goalSummary(goal) {
    const item = normalizeGoal(goal);
    if (!item) return "未设置";
    const objective = item.objective.length > 80 ? `${item.objective.slice(0, 80)}...` : item.objective;
    const budget = item.tokenBudget ? ` · 预算 ${formatNumber(item.tokenBudget)} tokens` : "";
    const used = item.tokensUsed ? ` · 已用 ${formatNumber(item.tokensUsed)} tokens` : "";
    return `${goalStatusLabel(item.status)} · ${objective}${used}${budget}`;
  }

  function goalMarkdown(session, goal, title = "Codex goal") {
    const item = normalizeGoal(goal);
    if (!item) {
      return [
        `**${title}**`,
        "",
        "当前会话还没有设置 Codex goal。",
        "",
        `会话：${session.title || "未命名会话"} (${session.id})`,
        `原生 thread：${session.codexThreadId ? `\`${session.codexThreadId}\`` : "未创建"}`,
        "",
        "用法：`/goal <目标>`、`/goal pause`、`/goal resume`、`/goal clear`",
      ].join("\n");
    }

    return [
      `**${title}**`,
      "",
      `状态：${goalStatusLabel(item.status)}`,
      `目标：${item.objective}`,
      `原生 thread：\`${item.threadId || session.codexThreadId || ""}\``,
      item.tokenBudget ? `预算：${formatNumber(item.tokenBudget)} tokens` : "",
      item.tokensUsed ? `已用：${formatNumber(item.tokensUsed)} tokens` : "",
      item.updatedAt ? `更新：${formatTime(item.updatedAt)}` : "",
      "",
      "可用操作：`/goal pause`、`/goal resume`、`/goal clear`",
    ].filter(Boolean).join("\n");
  }

  async function statusMarkdown(chatId) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const [eventStatus, authStatus, codexRuntimeStatus, threadInfo] = await Promise.all([
      readEventStatus(),
      readAuthSummary(),
      readCodexRuntimeVersionStatus({ codexCli: CONFIG.codexCli, runTool }),
      session.codexThreadId ? loadCodexThreadResumeInfo(session.codexThreadId) : null,
    ]);
    const job = activeCodexJobs.get(chatId);
    const selected = effectiveSessionSettings(session);
    const threadMetrics = readThreadMetrics(threadInfo?.rolloutPath || "");
    const firstTokenSummary = threadMetrics.firstTokenSamplesMs.length
      ? threadMetrics.firstTokenSamplesMs.map((value) => formatDuration(value)).join("、")
      : "暂无";
    return [
      "**Codex Feishu Bot 状态**",
      "",
      ...sessionStatusLines(session, { threadInfo }),
      `渠道：\`${selected.accountAlias || selected.provider || '默认'}\``,
      `模型：\`${selected.model || '默认'}\``,
      `思考强度：\`${selected.requestedReasoning || selected.reasoning || "默认"}\`${selected.reasoningMapping?.mapped ? ` → ${selected.reasoning}` : ""}`,
      `任务：${job ? `运行中（${formatDuration(Date.now() - job.startedAt)}）` : "空闲"}`,
      `队列：${queueSummary(chatId)}`,
      "",
      `桥接进程：PID ${process.pid}，已运行 ${formatDuration(Date.now() - stats.startedAt)}`,
      `飞书事件：${eventStatus}`,
      `登录授权：${authStatus}`,
      `近 ${threadMetrics.firstTokenSamplesMs.length || 3} 次首 Token 延迟：${firstTokenSummary}`,
      `Goal：${goalSummary(session.lastGoal)}`,
      `最近失败：${session.lastFailure ? `${session.lastFailure.label} (${formatTime(session.lastFailure.at)})` : "无"}`,
      `失败统计：${failureStatsSummary()}`,
      "",
      `工作区：\`${CONFIG.workspace}\``,
      `Codex Home：\`${CONFIG.codexHome}\``,
      ...codexRuntimeVersionLines(codexRuntimeStatus),
      `速度：${displayServiceTier(selected.serviceTier) || "默认"}`,
      `运行模式：\`${CONFIG.runMode}\` · 沙箱：\`${CONFIG.codexSandbox}\` · MCP：${CONFIG.disableMcp ? "禁用" : "启用"}`,
      `超时：总时长 ${durationConfigLabel(CONFIG.codexTimeoutMs)} · 无进展 ${durationConfigLabel(CONFIG.codexIdleTimeoutMs)}`,
    ].join("\n");
  }

  function failureStatsSummary() {
    const entries = Object.entries(stats.failuresByKind || {}).filter(([, count]) => Number(count) > 0);
    if (!entries.length) return "无";
    return entries
      .map(([kind, count]) => `${failureKindLabel(kind)} ${count}`)
      .join(" · ");
  }

  function failureKindLabel(kind) {
    switch (kind) {
      case "auth": return "鉴权";
      case "quota": return "额度";
      case "rate_limit": return "限流";
      case "stream_disconnect": return "断流";
      case "feishu_card": return "飞书卡片";
      case "timeout": return "超时";
      case "app_server": return "app-server";
      case "empty_completion": return "empty";
      case "user_stop": return "用户停止";
      default: return kind || "未知";
    }
  }

  function sessionContextSummary(session) {
    const parts = [];
    const usage = renderContextUsage(session.lastContextUsage, "本轮");
    if (usage) parts.push(usage);
    const peak = renderContextUsage(session.lastContextPeakUsage, "压缩后峰值");
    if (peak) parts.push(peak);
    if (parts.length) return parts.join("；");
    if (session.lastCompactedAt) return `已压缩 (${formatTime(session.lastCompactedAt)})`;
    return "暂无 tokenUsage";
  }

  function compactThreadId(threadId) {
    return threadId ? `${threadId.slice(0, 8)}...${threadId.slice(-6)}` : "";
  }

  function tokenUsageSummary(tokenUsage) {
    const usage = normalizeTokenUsage(tokenUsage);
    if (!usage) return "暂无";
    const total = usage.total || {};
    const last = usage.last || {};
    const window = usage.modelContextWindow ? ` / window ${formatNumber(usage.modelContextWindow)}` : "";
    return `累计 ${formatNumber(total.totalTokens)}；本轮 ${formatNumber(last.totalTokens)}${window}`;
  }

  function contextStatusBlock(session, statusLines = null) {
    return [
      ...(statusLines || [`原生 thread：${session.codexThreadId ? `已绑定 (${compactThreadId(session.codexThreadId)})` : "未创建"}`]),
      `设置：${settingsSummary(session)}`,
      `模式：${CONFIG.runMode} · MCP：${CONFIG.disableMcp ? "禁用" : "启用"}`,
      `状态：${session.lastThreadStatus || "未知"}`,
      `Goal：${goalSummary(session.lastGoal)}`,
      ...(statusLines ? [] : [`上下文：${sessionContextSummary(session)}`]),
      `token：${tokenUsageSummary(session.lastTokenUsage)}`,
      `最近失败：${session.lastFailure ? `${session.lastFailure.label} (${formatTime(session.lastFailure.at)})` : "无"}`,
    ];
  }

  async function contextMarkdown(chatId) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const threadInfo = session.codexThreadId ? await loadCodexThreadResumeInfo(session.codexThreadId) : null;
    const lines = [
      "**Codex 会话上下文**",
      "",
      ...contextStatusBlock(session, sessionStatusLines(session, { threadInfo })),
    ];
    return lines.join("\n");
  }

  async function readEventStatus() {
    const result = await runLark(["event", "status", "--json"], { attempts: 1, timeoutMs: 15_000 });
    if (result.code !== 0) return `查询失败 (${result.code})`;
    try {
      const parsed = JSON.parse(result.stdout);
      const app = Array.isArray(parsed.apps) ? parsed.apps[0] : null;
      if (!app) return "未发现运行中的应用事件总线";
      const consumers = Array.isArray(app.consumers)
        ? app.consumers.map((item) => `${item.event_key || "unknown"}#${item.pid || "?"}`).join(", ")
        : "无 consumer";
      return `${app.status || (app.running ? "running" : "unknown")}，App ${app.app_id || "unknown"}，consumer：${consumers}`;
    } catch {
      return result.stdout.trim().slice(0, 300) || "未知";
    }
  }

  async function readAuthSummary() {
    const result = await runLark(["auth", "list"], { attempts: 1, timeoutMs: 15_000 });
    if (result.code !== 0) return `查询失败 (${result.code})`;
    try {
      const parsed = JSON.parse(result.stdout);
      const users = Array.isArray(parsed) ? parsed : [];
      if (!users.length) return "未发现已登录用户";
      return users
        .map((item) => {
          const name = item.userName || "未知用户";
          const token = item.tokenStatus || "unknown";
          const app = item.appId || "unknown-app";
          return `${name} / ${token} / ${app}`;
        })
        .join("; ");
    } catch {
      return result.stdout.trim().split(/\r?\n/).slice(0, 3).join(" ").slice(0, 300) || "未知";
    }
  }

  async function nowMarkdown(chatId) {
    await syncChatSessionsWithCodex(chatId);
    const session = getSession(chatId);
    const threadInfo = session.codexThreadId ? await loadCodexThreadResumeInfo(session.codexThreadId) : null;
    const job = activeCodexJobs.get(chatId);
    return [
      "**Codex Bot 状态**",
      "",
      ...sessionStatusLines(session, { threadInfo }),
      `设置：${settingsSummary(session)}`,
      `任务：${job ? `运行中（${formatDuration(Date.now() - job.startedAt)}）` : "空闲"}`,
      `队列：${queueSummary(chatId)}`,
      `工作区：\`${CONFIG.workspace}\``,
      `Codex Home：\`${CONFIG.codexHome}\``,
      `Goal：${goalSummary(session.lastGoal)}`,
      `历史：${session.messages.length} 条`,
      `运行模式：\`${CONFIG.runMode}\` · 沙箱：\`${CONFIG.codexSandbox}\` · MCP：${CONFIG.disableMcp ? "禁用" : "启用"}`,
      `超时：总时长 ${durationConfigLabel(CONFIG.codexTimeoutMs)} · 无进展 ${durationConfigLabel(CONFIG.codexIdleTimeoutMs)}`,
      "",
      `本轮启动后：事件 ${stats.events} · 命令 ${stats.commands} · 完成 ${stats.answered} · 失败 ${stats.failed} · 断流续跑 ${stats.recovered}`,
    ].join("\n");
  }

  function listMarkdown(chatId) {
    const session = getSession(chatId);
    return [
      "**当前 Codex 会话**",
      "",
      `标题：${session.title}`,
      `ID：\`${session.id}\``,
      `创建：${formatTime(session.createdAt)}`,
      `更新：${formatTime(session.updatedAt)}`,
      `历史：${session.messages.length} 条`,
      "",
      "当前桥接版本维护每个聊天一个本地上下文；发送 `/new [标题]` 可重置。",
    ].join("\n");
  }

  function parseSessionsListMode(rest = "") {
    const mode = String(rest || "").trim().split(/\s+/)[0]?.toLowerCase() || "";
    if (["all", "full"].includes(mode)) return "all";
    if (["residue", "residues", "trash"].includes(mode)) return "residue";
    return "default";
  }

  function visibleSessionItemsForListMode(list, mode) {
    return list
      .map((session, index) => ({ session, index: index + 1 }))
      .filter(({ session }) => {
        if (mode === "all") return true;
        if (mode === "residue") return threadListGroup(session) === "residue";
        return threadListGroup(session) !== "residue";
      });
  }

  async function sessionsListData(chatId, rest = "") {
    const mode = parseSessionsListMode(rest);
    const fullList = await listChatSessionsSynced(chatId, { includeAllWorkspaces: mode === "all", rememberView: true });
    const visibleItems = visibleSessionItemsForListMode(fullList, mode);
    const hiddenResidue = mode === "default" ? fullList.length - visibleItems.length : 0;
    const currentId = sessions.chats[chatId]?.currentSessionId || "";
    if (!fullList.length) {
      return {
        markdown: [
          "**Codex 会话列表**",
          "",
          "当前没有与 Codex 侧边栏同步的可见会话。",
          "直接发送普通消息，或使用 `/new [标题]` 创建新的飞书 Codex 会话。",
        ].join("\n"),
        switchOptions: [],
      };
    }
    if (!visibleItems.length) {
      return {
        markdown: [
          "**Codex 会话列表**",
          "",
          mode === "residue" ? "当前没有残留记录。" : "当前没有可显示的会话。",
          hiddenResidue ? `已隐藏 ${hiddenResidue} 条残留记录；发送 \`/list all\` 查看全部，或 \`/list residue\` 只看残留。` : "",
        ].filter(Boolean).join("\n"),
        switchOptions: [],
      };
    }
    const countText = hiddenResidue ? `共 ${visibleItems.length} 个，隐藏残留 ${hiddenResidue} 个` : `共 ${visibleItems.length} 个`;
    const lines = [`**Codex 会话列表（${countText}）**`, ""];
    if (mode === "all") lines.push("全部工作区，含侧边栏和镜像残留。跨渠道历史按会话合并列出。", "");
    if (mode === "residue") lines.push("模式：只看残留记录。", "");
    const page = sessionPage(visibleItems, { rest, limit: CONFIG.listLimit, mode: mode === "default" ? "" : mode });
    if (page.hint) lines.push(page.hint, "");
    let previousGroup = "";
    page.items.forEach(({ session, index }) => {
      const marker = session._isCurrent || session.id === currentId ? " ← 当前" : "";
      const history = historyCount(session, 'codex');
      const thread = codexThreadLink(session.codexThreadId) + (history ? ` · 历史 ${history} 条` : "");
      const group = threadListGroup(session);
      if (group !== previousGroup) {
        if (previousGroup) lines.push("");
        lines.push(`**${threadListGroupTitle(group)}**`);
        previousGroup = group;
      }
      lines.push(
        `${index}. ${session.title || "未命名会话"} (${session.id}) · ${thread} · ${threadListStatusText(session)} · 来源：${threadSourcesText(session)} · ${threadDeleteStateText(session)}${threadLocationText(session)} · ${threadListTimeLabelName(session)}：${threadListTimeLabel(session)} · ${session.messages.length} 条${sessionListDate(session)}${marker}`,
      );
    });
    lines.push("");
    if (hiddenResidue) {
      lines.push(`已隐藏 ${hiddenResidue} 条侧边栏/镜像残留；发送 \`/list all\` 查看全部，或 \`/list residue\` 只看残留。`);
      lines.push("");
    }
    lines.push("使用 `/switch <序号或ID>` 切换会话；使用 `/rename 新标题` 或 `/rename <序号> 新标题` 改名；使用 `/delete <序号或ID>`、`/delete 1 2 3`、`/delete 1-18`、`/delete 3-7 8-12` 删除会话；删除需按预览里的 `/confirm delete <序号或区间>` 确认；使用 `/new [标题]` 创建新会话。");
    return {
      markdown: lines.join("\n"),
      switchOptions: page.items.map(({ session, index }) => ({
        index,
        target: session.codexThreadId ? codexThreadLink(session.codexThreadId) : session.id,
        title: `${session.title || "未命名会话"} (${session.id})`,
        current: Boolean(session._isCurrent || session.id === currentId),
      })),
    };
  }

  async function sessionsMarkdown(chatId, rest = "") {
    return (await sessionsListData(chatId, rest)).markdown;
  }

  function formatAnswer(result, session, state) {
    const owner = state?.event?.chat_type === "p2p" && deps.isOwnerDm?.(state.event.chat_id, state.event);
    const meta = [
      formatDuration(result.durationMs),
      result.tokens ? `${result.tokens} tokens` : "",
      result.mode ? `mode ${result.mode}` : "",
      owner && result.threadId ? `thread ${result.threadId}` : "",
      owner && state?.meta?.selection,
      owner && `会话 ${session.id}`,
    ].filter(Boolean).join(" · ");
    return [
      `**${ENGINE_LABEL} ${completionLabel(state)}**`,
      "",
      ...[state?.meta?.stopNotice, state?.meta?.nativePolicy, state?.meta?.modelReroute,
        deliveryNotice(state?.attachmentDelivery, state?.inputStage, state?.fileReadNotice)].filter(Boolean),
      result.text,
      "",
      "---",
      meta,
    ].join("\n");
  }

  function formatDuration(ms) {
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  }

  function threadHealthThresholds() {
    return {
      warningBytes: CONFIG.threadHealthWarningBytes,
      criticalBytes: CONFIG.threadHealthCriticalBytes,
      warningResumeMs: CONFIG.threadHealthWarningResumeMs,
      persistentResumeMs: CONFIG.threadHealthPersistentResumeMs,
      criticalResumeMs: CONFIG.threadHealthCriticalResumeMs,
    };
  }

  function formatThreadHealthMegabytes(bytes) {
    if (bytes === null || bytes === undefined || bytes === "") return "未知";
    const value = Number(bytes);
    return Number.isFinite(value) && value >= 0 ? `${(value / 1_000_000).toFixed(1)} MB` : "未知";
  }

  function threadHealthReminderMarkdown(assessment) {
    const samples = assessment.samples.map((value) => `${Math.round(value / 1000)} 秒`).join("、");
    const urgent = assessment.level >= 2;
    const persistentOnly = assessment.reason === "warning_persistent_resume";
    return [
      urgent ? "**当前会话建议切换**" : "**会话健康提醒**",
      "",
      `线程记录：${formatThreadHealthMegabytes(assessment.rolloutBytes)}`,
      samples ? `最近 ${assessment.samples.length} 次本地线程恢复：${samples}` : "",
      "",
      urgent
        ? "当前线程已经达到建议切换的级别。这个时间只统计本地线程恢复，不包含模型生成和 Provider 网络耗时。"
        : persistentOnly
          ? "最近几次本地线程恢复持续偏慢，即使线程记录尚未达到大小阈值，也建议留意后续速度。"
          : "线程记录和本地线程恢复时间已同时达到提醒阈值，后续可能继续变慢。",
      "",
      "建议在合适的时候发送 `/new` 开启新会话。",
      "旧会话不会删除，之后仍可通过 `/list` 和 `/switch` 返回。",
      urgent ? "达到新的提醒级别前，本线程不会重复提示。" : "本线程进入更高提醒级别前不会重复提示。",
    ].filter(Boolean).join("\n");
  }

  async function maybeSendThreadHealthReminder(chatId, messageId, session, result, event, userContent) {
    if (!event?.synthetic && ["claude", "antigravity"].includes(CONFIG.engine)) {
      const objective = /^\/goal(?:\r\n|\s)([\s\S]+)$/i.exec(userContent)?.[1];
      if (objective && objective.trim() !== objective) {
        await sendText(chatId, "已将原文交给原生 CLI。目标命令可能调整首尾空白，需逐字保留时请用普通消息或文件。", "native-goal-spacing", messageId);
      }
    }
    if (!CONFIG.threadHealthReminder || result?.mode !== "app-server") return;
    const threadId = String(result?.threadId || session?.codexThreadId || "").trim();
    const resumeMs = Number(result?.threadResumeMs);
    if (!threadId || !Number.isFinite(resumeMs) || resumeMs < 0) return;

    let rolloutBytes;
    try {
      const info = await loadCodexThreadResumeInfo(threadId);
      if (info.rolloutPath && fs.existsSync(info.rolloutPath)) {
        rolloutBytes = fs.statSync(info.rolloutPath).size;
      }
    } catch (error) {
      log("WARN", "thread health rollout inspection failed", {
        messageId,
        sessionId: session.id,
        threadId,
        error: String(error?.message || error).slice(0, 1000),
      });
    }

    const thresholds = threadHealthThresholds();
    session.threadHealth = recordThreadHealthSample(session.threadHealth, {
      threadId,
      resumeMs,
      rolloutBytes,
    }, thresholds);
    saveSessions();
    const assessment = evaluateThreadHealth(session.threadHealth, thresholds);
    log("INFO", "thread health evaluated", {
      messageId,
      sessionId: session.id,
      threadId,
      rolloutBytes: assessment.rolloutBytes,
      resumeMs,
      medianResumeMs: assessment.medianResumeMs,
      level: assessment.level,
      notifiedLevel: assessment.notifiedLevel,
      reason: assessment.reason,
    });
    if (!assessment.shouldNotify) return;

    try {
      await sendMarkdown(
        chatId,
        threadHealthReminderMarkdown(assessment),
        `thread-health-${assessment.level}`,
        messageId,
      );
      session.threadHealth = markThreadHealthNotified(session.threadHealth, assessment.level);
      saveSessions();
      log("INFO", "thread health reminder sent", {
        messageId,
        sessionId: session.id,
        threadId,
        level: assessment.level,
        reason: assessment.reason,
      });
    } catch (error) {
      log("WARN", "thread health reminder failed", {
        messageId,
        sessionId: session.id,
        threadId,
        level: assessment.level,
        error: String(error?.message || error).slice(0, 1000),
      });
    }
  }

  function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString("en-US") : "";
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleString("zh-CN", { hour12: false });
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  return {
    handleCommand,
    handleSwitchCommand,
    parseRenameCommand,
    handleRenameCommand,
    cleanupPendingDeleteConfirmations,
    deleteConfirmationKey,
    forgetDeleteConfirmationsForThread,
    activeJobUsesThread,
    persistedActiveRunUsesThread,
    threadIsActiveAnywhere,
    removeThreadFromBridgeSessions,
    removeDeletedThreadsFromBridgeSessions,
    deletePreviewMarkdown,
    resolveDeleteItemsByIndexes,
    deleteBatchPreviewMarkdown,
    handleDeleteCommand,
    handleConfirmCommand,
    handleGoalCommand,
    commandArgs,
    handleProviderCommand,
    providerStatusMarkdown,
    providerListMarkdown,
    providerShortcutListMarkdown,
    providerDetailLine,
    handleModelCommand,
    normalizeReasoningEffort,
    validateReasoningSelection,
    modelStatusMarkdown,
    modelCapabilityMarkdown,
    modelTestMarkdown,
    modelListMarkdown,
    handleFastCommand,
    fastStatusMarkdown,
    runtimeCommandErrorMarkdown,
    stopClearMode,
    clearQueuedWorkForChat,
    clearQueueCommand,
    interruptSingleActiveJob,
    stopAllActiveJobs,
    stopCurrentJob,
    handleSteerCommand,
    handleCompactCommand,
    helpMarkdown,
    goalStatusLabel,
    goalSummary,
    goalMarkdown,
    statusMarkdown,
    failureStatsSummary,
    failureKindLabel,
    sessionContextSummary,
    compactThreadId,
    tokenUsageSummary,
    contextStatusBlock,
    contextMarkdown,
    readEventStatus,
    readAuthSummary,
    nowMarkdown,
    listMarkdown,
    parseSessionsListMode,
    visibleSessionItemsForListMode,
    sessionsMarkdown,
    formatAnswer,
    formatDuration,
    threadHealthThresholds,
    formatThreadHealthMegabytes,
    threadHealthReminderMarkdown,
    maybeSendThreadHealthReminder,
    formatNumber,
    formatTime,
    delay,
  };
}
