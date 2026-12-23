import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { hasDuration } from "../config/env.mjs";
import { sameResolvedPath } from "../config/paths.mjs";
import { codexCloakBrowserArgs } from "../config/cloakbrowser.mjs";
import { partitionVisionAttachments } from "../attachments/vision-guard.mjs";
import { observeRunText } from "../feishu/cards/managed-card.mjs";
import {
  markdown,
  truncateCardText,
} from "../feishu/cards/primitives.mjs";
import { AppServerClient } from "./app-server-client.mjs";
import { rejectedFinishedTurn, setGoalWithFiles } from "./goal-input.mjs";
import { codexAudioOptions } from "./audio-input.mjs";
import openaiAccounts from "./openai-accounts.cjs";
import {
  prepareThreadContinuation,
  commitThreadBinding,
} from "./thread-continuity.mjs";
import { probeAppServerModel } from "./model-probe.mjs";
import { askCodexSide } from "./side-turn.mjs";
import { createSideThreads } from "./side-threads.mjs";
import {
  receiveNativeInput,
  nativeInputContext,
  markNativeInputSubmitting,
  acknowledgeNativeInput,
} from "../sessions/native-inputs.mjs";
import { parseCodexCliVersion } from "./runtime-version.mjs";
import { fetchOpenaiModelCatalog } from "../providers/openai-model-catalog.mjs";
import {
  buildCrossProviderHandoff,
  extractPlainTurnsFromCodexRollout,
  isCrossProviderHistoryIncompatibleError,
  normalizePendingProviderHandoff,
  prependProviderHandoff,
} from "../providers/context-handoff.mjs";
import { createRunWatchdog as createBaseRunWatchdog } from "../runtime/run-watchdog.mjs";
import {
  markModelEvent,
  markRunPhase,
} from "../runtime/run-activity.mjs";
import { flushGoalSteersWithGeneration, steerFileHint } from "../runtime/steer-generation.mjs";
import { normalizeGoal } from "../sessions/normalize.mjs";
import { resetThreadUsage } from "../sessions/session-status.mjs";
import {
  loadRegisteredBridgeBindings,
  stateDirsForCodexHome,
} from "../sessions/codex-home-registry.mjs";
import { readJsonFile } from "../utils/json.mjs";
import {
  bridgeTimeoutError,
  classifyCodexFailure,
  codexTurnFailure,
  emptyCompletionError,
  errorFromFailure,
  errorText,
  failureDetailText,
  failureShortText,
  inputReceipt,
  isNoGoalExistsError,
  nativeRetryExhaustedFailure,
  shouldWaitForNativeRetry,
} from "../logging/errors.mjs";

export function createCodexRunner(deps = {}) {
  const {
    CONFIG,
    log,
    outputDir,
    activeChildren,
    activeCodexJobs,
    activeGoalRuns,
    stoppedJobs,
    runTool,
    terminateProcessTree,
    sendMarkdown,
    sendText,
    ManagedCard,
    PROVIDER_MODEL_LIST_TIMEOUT_MS,
    PROVIDER_MODEL_TEST_TIMEOUT_MS,
    codexProviderConfig,
    findCodexProvider,
    providerModelsUrl,
    providerResponsesUrl,
    writeTopLevelCodexConfigValue,
    serviceTierFallbackFailure,
    serviceTierPlanForExecSettings,
    serviceTierPlanForTurnSettings,
    shouldRetryWithoutServiceTier,
    saveSessions,
    stats,
    clearActiveRunSafely,
    recordActiveRunSafely,
    touchActiveRunSafely,
    parseTokens,
    safeFilePart,
  } = deps;
  const appServerStartParams = (...args) => deps.appServerStartParams(...args);
  const appServerSteerParams = (...args) => deps.appServerSteerParams(...args);
  const appServerTurnParams = (...args) => deps.appServerTurnParams(...args);
  const appServerPool = deps.appServerPool;
  const verifiedModels = deps.verifiedModels;
  const providerSwitcher = deps.providerSwitcher;
  const claudeBridge = deps.claudeBridge;
  const antigravityBridge = deps.antigravityBridge;

  const userTextFromContent = (...args) => deps.userTextFromContent(...args);
  const buildPrompt = (...args) => deps.buildPrompt(...args);
  const registeredCodexHomeRegistry = (...args) => deps.registeredCodexHomeRegistry(...args);
  const scheduleAppServerThreadMaintenance = (...args) => deps.scheduleAppServerThreadMaintenance(...args);
  const syncCodexSidebarThread = (...args) => deps.syncCodexSidebarThread(...args);
  const cleanOverride = (...args) => deps.cleanOverride(...args);
  const effectiveSessionSettings = (...args) => deps.effectiveSessionSettings(...args);
  const assertReasoningSupported = (...args) => deps.assertReasoningSupported(...args);
  const recordFailureStats = (...args) => deps.recordFailureStats(...args);
  const normalizeSessionData = (...args) => deps.normalizeSessionData(...args);
  const updateSessionTokenUsage = (...args) => deps.updateSessionTokenUsage(...args);
  const updateSessionThreadStatus = (...args) => deps.updateSessionThreadStatus(...args);
  const updateSessionGoal = (...args) => deps.updateSessionGoal(...args);
  const updateSessionFailure = (...args) => deps.updateSessionFailure(...args);
  const markSessionCompacted = (...args) => deps.markSessionCompacted(...args);
  const loadCodexThreadResumeInfo = (...args) => deps.loadCodexThreadResumeInfo(...args);
  const missingRolloutFailureForThread = (...args) => deps.missingRolloutFailureForThread(...args);
  const markSessionResumeFailure = (...args) => deps.markSessionResumeFailure(...args);
  const appendHistory = (...args) => deps.appendHistory(...args);
  const createRunState = (...args) => deps.createRunState(...args);
  const reduceCodexJsonEvent = (...args) => deps.reduceCodexJsonEvent(...args);
  const reduceAppServerEvent = (...args) => deps.reduceAppServerEvent(...args);
  const markRunError = (...args) => deps.markRunError(...args);
  const markRunRecovering = (...args) => deps.markRunRecovering(...args);
  const markRunInterrupted = (...args) => deps.markRunInterrupted(...args);
  const ensureRunDone = (...args) => deps.ensureRunDone(...args);
  const shouldRecoverCodexRun = (...args) => deps.shouldRecoverCodexRun(...args);
  const recoveryEventFromFailure = (...args) => deps.recoveryEventFromFailure(...args);
  const renderRunCard = (...args) => deps.renderRunCard(...args);
  const goalStatusLabel = (...args) => deps.goalStatusLabel(...args);
  const goalMarkdown = (...args) => deps.goalMarkdown(...args);
  const formatNumber = (...args) => deps.formatNumber(...args);

  function startAppServerClient({ cwd = CONFIG.workspace, label = "codex-app-server", accountAlias = "", provider = "", environment = {}, disableMcp = false } = {}) {
    let previousToken = "";
    const root = openaiAccounts.accountsRoot();
    const suppressMcp = Boolean(disableMcp || CONFIG.disableMcp);
    const cloakArgs = suppressMcp ? [] : codexCloakBrowserArgs(codexProviderConfig.readCodexConfigText(), CONFIG, process.env);
    return new AppServerClient({
      tool: {
        ...CONFIG.codexCli,
        argsPrefix: [
          ...CONFIG.codexCli.argsPrefix,
          ...(provider ? ["-c", `model_provider=${JSON.stringify(provider)}`] : []),
          ...(accountAlias ? ["-c", 'cli_auth_credentials_store="ephemeral"'] : []),
          ...(suppressMcp ? ["-c", "mcp_servers={}"] : []),
          ...cloakArgs,
        ],
      },
      codexHome: CONFIG.codexHome,
      workspace: CONFIG.workspace,
      sandbox: CONFIG.codexSandbox,
      cwd,
      label,
      activeChildren,
      log,
      formatError: errorText,
      terminateProcessTree,
      accountAlias,
      environment: { ...environment, ...(accountAlias ? { OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined } : {}) },
      refreshAccountTokens: accountAlias ? async (params) => {
        const identity = openaiAccounts.readAccountAuth(root, accountAlias).identity;
        if (params.previousAccountId && params.previousAccountId !== identity.accountId) throw new Error("账号身份不匹配");
        const tokens = await openaiAccounts.accountTokens(root, accountAlias, { codexPath: CONFIG.codexCli.command, force: true, previousToken: params.previousToken || previousToken });
        previousToken = tokens.accessToken;
        return tokens;
      } : null,
    }).start();
  }

  function runtimeOptionsForSession(session) {
    const settings = effectiveSessionSettings(session);
    const provider = findCodexProvider(settings.provider);
    if (!provider) throw new Error('model provider ' + settings.provider + ' not configured');
    const credential = provider.envKey ? process.env[provider.envKey] || '' : '';
    if (provider.envKey && !credential) throw new Error('Provider 凭据环境变量不可用：' + provider.envKey);
    const accountIdentity = settings.accountAlias ? openaiAccounts.readAccountAuth(openaiAccounts.accountsRoot(), settings.accountAlias).identity.key : '';
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    const credentialIdentity = hash(credential + '\0' + accountIdentity);
    const codexConfigText = codexProviderConfig.readCodexConfigText();
    const cloakArgsKey = codexCloakBrowserArgs(codexConfigText, CONFIG, process.env).join('\0');
    return { cwd: CONFIG.workspace, codexHome: CONFIG.codexHome, provider: settings.provider,
      accountAlias: settings.accountAlias, settings, credentialIdentity,
      configIdentity: hash(CONFIG.codexCli.command + '\0' + codexConfigText + '\0' + cloakArgsKey),
      verificationIdentity: hash(JSON.stringify(provider) + '\0' + credentialIdentity + '\0' + settings.accountAlias),
      environment: provider.envKey ? { [provider.envKey]: credential } : {} };
  }

  function assertDefaultValuesUnchanged(expected, alternate) {
    const current = codexProviderConfig.readTopLevelValues(Object.keys(expected));
    for (const key of Object.keys(expected)) if (current[key] !== expected[key] && current[key] !== alternate[key]) {
      throw new Error('默认配置已被其他操作修改，已保留当前设置：' + key);
    }
  }

  async function loadCodexFallbackTurns(threadId) {
    if (!threadId || typeof deps.loadCodexThreadResumeInfo !== "function") return [];
    try {
      const info = await loadCodexThreadResumeInfo(threadId);
      const rolloutPath = String(info?.rolloutPath || info?.record?.rollout_path || "").trim();
      if (!rolloutPath) return [];
      return extractPlainTurnsFromCodexRollout(rolloutPath);
    } catch {
      return [];
    }
  }

  async function prepareProviderBinding(session, staged, context = {}) {
    const snapshot = runtimeOptionsForSession(staged);
    // Default restoration and interrupted transactions may bypass the command router.
    if (snapshot.accountAlias && context?.validatedAccount !== snapshot.accountAlias) {
      const catalog = await listCurrentProviderModels(staged);
      if (catalog?.source !== "openai-account") throw new Error("无法验证目标 OpenAI 账号，已保留原会话。");
    }
    let model = snapshot.settings.model;
    if (!model) {
      const models = await listCodexModels(staged);
      const selected = models.find(x => x.isDefault) || models[0];
      model = selected?.model || selected?.id;
      if (!model) throw new Error('目标渠道没有可用于验证的模型；请明确选择模型');
    }
    const current = effectiveSessionSettings(session);
    const targetChanged = current.provider !== snapshot.provider || current.accountAlias !== snapshot.accountAlias
      || Boolean(session.codexThreadId && (session.codexThreadProvider !== snapshot.provider || (session.codexThreadAccount || '') !== (snapshot.accountAlias || '')));
    const previousFailure = ['auth', 'quota', 'model_provider_mismatch', 'configuration'].includes(session.lastFailure?.kind);
    const previousFailureOnTarget = Boolean(previousFailure && !targetChanged);
    const verifiedInStore = verifiedModels.has(snapshot.verificationIdentity, model);
    const freshlyVerified = verifiedModels.list(snapshot.verificationIdentity)
      .some((entry) => entry.model === model && (Date.now() - Number(entry.verifiedAt || 0)) < 60_000);
    const catalogConfirmed = Boolean(context?.catalogConfirmedModel && context.catalogConfirmedModel === model);
    const needsProbe = previousFailureOnTarget
      ? !freshlyVerified
      : (!verifiedInStore && !catalogConfirmed);
    let probed = false;
    if (needsProbe) {
      if (typeof context?.onSlowProbeStart === 'function') {
        try {
          await context.onSlowProbeStart({
            provider: snapshot.provider,
            accountAlias: snapshot.accountAlias,
            model,
            reason: previousFailureOnTarget ? 'previous-failure' : 'unverified-model',
          });
        } catch {}
      }
      await testCurrentProviderModel(staged, model);
      probed = true;
    }
    if (runtimeOptionsForSession(staged).configIdentity !== snapshot.configIdentity) throw new Error('Provider 配置在准备期间发生变化，原会话保持不变');
    const targetAccount = snapshot.accountAlias || '';
    const existingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);
    const wantsRestoreOriginal = Boolean(
      existingHandoff
      && existingHandoff.sourceNativeId
      && existingHandoff.fromProvider === snapshot.provider
      && existingHandoff.fromAccount === targetAccount
      && (existingHandoff.toProvider !== snapshot.provider || existingHandoff.toAccount !== targetAccount),
    );
    const sourceThreadId = String(session.codexThreadId || '').trim();
    const sourceProvider = String(session.codexThreadProvider || '').trim();
    const sourceAccount = String(session.codexThreadAccount || '').trim();
    let canRestoreOriginalDeferred = false;
    if (wantsRestoreOriginal && typeof deps.loadCodexThreadResumeInfo === 'function') {
      try {
        const info = await loadCodexThreadResumeInfo(existingHandoff.sourceNativeId);
        canRestoreOriginalDeferred = Boolean(info?.resumeable);
      } catch {}
    }
    const needsClient = (wantsRestoreOriginal && !canRestoreOriginalDeferred)
      || Boolean(sourceThreadId && (!sourceProvider || (sourceProvider === snapshot.provider && sourceAccount === targetAccount)));
    const continuationOptions = {
      session,
      params: { ...appServerStartParams(staged), model },
      save: saveSessions,
      targetAccount,
      isBusy: sourceThreadIsBusy,
      loadFallbackTurns: loadCodexFallbackTurns,
      targetKey: snapshot.verificationIdentity + ':' + model,
      deferNewThread: true,
      canRestoreOriginal: canRestoreOriginalDeferred,
    };
    if (!needsClient) {
      const binding = await prepareThreadContinuation({ client: null, ...continuationOptions });
      return { ...binding, probed };
    }
    const lease = await acquireSessionAppServerLease(snapshot);
    const client = lease.client;
    let discardClient = false;
    try {
      const initialization = await lease.ensureInitialized(initializeAppServerClient);
      if (initialization.warm) await synchronizeAppServerAccount(client);
      client.drainNotifications?.();
      const binding = await prepareThreadContinuation({ client, ...continuationOptions });
      return { ...binding, probed };
    } catch (error) {
      discardClient = true;
      throw error;
    } finally {
      await lease.release({
        discard: discardClient || client.closed,
        reason: discardClient ? "continuation-failed" : "continuation-completed",
      });
    }
  }

  function sourceThreadIsBusy(threadId) {
    if ([...activeCodexJobs.values()].some(job => job.threadId === threadId)) return true;
    const registry = registeredCodexHomeRegistry();
    for (const binding of loadRegisteredBridgeBindings(stateDirsForCodexHome(registry, CONFIG.codexHome))) {
      if (binding.threadId !== threadId || sameResolvedPath(binding.stateDir, CONFIG.stateDir)) continue;
      const runs = readJsonFile(path.join(binding.stateDir, 'active-runs.json'))?.runs || {};
      if (Object.values(runs).some(run => run && run.sessionId === binding.session.id)) return true;
    }
    return false;
  }

  function normalizeSessionIdentity(session) {
    const normalized = normalizeSessionData(session);
    return session && typeof session === 'object' ? Object.assign(session, normalized) : normalized;
  }

  function resultTextFromState(state) {
    return state.blocks
      .filter((block) => block.kind === "text")
      .map((block) => block.content)
      .join("")
      .trim();
  }

  function tokenStringFromState(state) {
    if (!state?.meta) return "";
    if (state.meta.inputTokens === undefined && state.meta.outputTokens === undefined) return "";
    const parts = [
      `input ${formatNumber(state.meta.inputTokens || 0)}`,
      `output ${formatNumber(state.meta.outputTokens || 0)}`,
    ];
    if (state.meta.reasoningOutputTokens) parts.push(`reasoning ${formatNumber(state.meta.reasoningOutputTokens)}`);
    return parts.join(" / ");
  }

  async function initializeAppServerClient(client) {
    const initialized = await client.request("initialize", {
      clientInfo: { name: "codex-feishu-bridge", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    }, 60_000);
    client.notify("initialized");
    await synchronizeAppServerAccount(client);
    // Record the server's own handshake, not --version from a possibly upgraded disk file.
    try {
      const target = path.join(CONFIG.stateDir, 'runtime-backends.json');
      let previous;
      try { previous = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, "")); } catch {}
      const backends = previous?.bridgePid === process.pid ? (previous.backends || []) : [];
      const live = backends.filter((item) => {
        if (item.pid === client.child?.pid) return false;
        try { process.kill(item.pid, 0); return true; } catch { return false; }
      });
      live.push({ pid: client.child?.pid, path: client.tool.command,
        source: process.env.CODEX_BRIDGE_RUNTIME_SOURCE || 'configured',
        userAgent: initialized.userAgent || '',
        version: String(initialized.userAgent || '').match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] || '',
        initializedAt: new Date().toISOString() });
      const temporary = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify({ bridgePid: process.pid, backends: live }), 'utf8');
      fs.renameSync(temporary, target);
    } catch (error) { log('WARN', 'Could not record backend handshake', { error: String(error) }); }
    return initialized;
  }

  async function synchronizeAppServerAccount(client) {
    if (!client.accountAlias) return;
    // Revalidate even a warm client: a removed or reauthenticated account must not
    // keep using credentials cached in its process on the next turn.
    const tokens = await openaiAccounts.accountTokens(openaiAccounts.accountsRoot(), client.accountAlias, { codexPath: CONFIG.codexCli.command });
    if (client.currentAccountToken !== tokens.accessToken) {
      await client.request("account/login/start", { type: "chatgptAuthTokens", ...tokens }, 15_000);
      client.currentAccountToken = tokens.accessToken;
    }
  }

  function observeAppServerSessionEvent(session, message) {
    if (!session || !message?.method) return;
    const params = message.params || {};
    if (message.method === "thread/status/changed") {
      updateSessionThreadStatus(session, params.status?.type || "");
    } else if (message.method === "thread/tokenUsage/updated") {
      updateSessionTokenUsage(session, params.tokenUsage);
    } else if (message.method === "thread/goal/updated") {
      updateSessionGoal(session, params.goal || null);
    } else if (message.method === "thread/goal/cleared") {
      updateSessionGoal(session, null);
    }
  }

  async function waitForAppServerNotification(client, predicate, timeoutMs) {
    const useDeadline = hasDuration(timeoutMs);
    const deadline = Date.now() + (useDeadline ? timeoutMs : 0);
    while (!useDeadline || Date.now() < deadline) {
      const remaining = useDeadline ? Math.max(1, deadline - Date.now()) : 1000;
      const message = await client.nextNotification(Math.min(1000, remaining));
      if (!message) {
        if (client.closed) break;
        continue;
      }
      if (message.method === "error") {
        throw errorFromFailure(classifyCodexFailure(message.params, "codex app-server error"));
      }
      if (predicate(message)) return message;
    }
    return null;
  }

  function createRunWatchdog(label, onTimeout, {
    totalMs = CONFIG.codexTimeoutMs,
    idleMs = CONFIG.codexIdleTimeoutMs,
  } = {}) {
    return createBaseRunWatchdog(label, onTimeout, { totalMs, idleMs });
  }

  async function acquireSessionAppServerLease(snapshot) {
    if (appServerPool && typeof appServerPool.acquire === "function") {
      return await appServerPool.acquire(snapshot);
    }
    const client = startAppServerClient(snapshot);
    let initialized = false;
    let initializationResult = null;
    let released = false;
    return {
      client,
      initializedBeforeAcquire: false,
      get initialized() {
        return initialized;
      },
      get initializationResult() {
        return initializationResult;
      },
      async ensureInitialized(initialize) {
        if (initialized) {
          return { result: initializationResult, warm: true, durationMs: 0 };
        }
        const startedAt = Date.now();
        initializationResult = await initialize(client);
        initialized = true;
        return {
          result: initializationResult,
          warm: false,
          durationMs: Math.max(0, Date.now() - startedAt),
        };
      },
      async release() {
        if (released) return;
        released = true;
        await client.stop();
      },
    };
  }

  let prewarmInFlight = null;
  async function prewarmAppServerPool(session) {
    if (CONFIG.runMode !== "app-server" || !appServerPool || typeof appServerPool.acquire !== "function") {
      return { skipped: true, reason: "unsupported" };
    }
    if (!(Number(CONFIG.appServerIdleTtlMs) > 0)) {
      return { skipped: true, reason: "idle-ttl-disabled" };
    }
    if (activeCodexJobs.size > 0) {
      return { skipped: true, reason: "active-jobs" };
    }
    const poolStats = typeof appServerPool.stats === "function" ? appServerPool.stats() : null;
    if (poolStats && (poolStats.busy > 0 || poolStats.waiting > 0)) {
      return { skipped: true, reason: "pool-busy" };
    }
    let snapshot;
    try {
      snapshot = runtimeOptionsForSession(session);
    } catch (error) {
      return { skipped: true, reason: "invalid-runtime", error: errorText(error) };
    }
    const prewarmKey = JSON.stringify([snapshot.provider, snapshot.accountAlias, snapshot.configIdentity, snapshot.credentialIdentity]);
    if (prewarmInFlight) {
      if (prewarmInFlight.key === prewarmKey) return prewarmInFlight.promise;
      return { skipped: true, reason: "prewarm-busy" };
    }
    const startedAt = Date.now();
    const task = (async () => {
      let lease = null;
      let discard = false;
      try {
        lease = await appServerPool.acquire(snapshot);
        const init = await lease.ensureInitialized(initializeAppServerClient);
        if (init.warm) await synchronizeAppServerAccount(lease.client);
        const durationMs = Math.max(0, Date.now() - startedAt);
        log("INFO", "app-server prewarm ready", {
          provider: snapshot.provider,
          accountAlias: snapshot.accountAlias || "",
          warm: Boolean(init.warm),
          durationMs,
        });
        return { skipped: false, warm: Boolean(init.warm), durationMs };
      } catch (error) {
        discard = true;
        const durationMs = Math.max(0, Date.now() - startedAt);
        log("WARN", "app-server prewarm failed", {
          provider: snapshot.provider,
          accountAlias: snapshot.accountAlias || "",
          error: errorText(error),
          durationMs,
        });
        return { skipped: false, error: errorText(error), durationMs };
      } finally {
        if (lease) {
          try {
            await lease.release({
              discard: discard || Boolean(lease.client?.closed),
              reason: discard ? "prewarm-failed" : "prewarm-completed",
            });
          } catch {}
        }
        if (prewarmInFlight?.promise === task) prewarmInFlight = null;
      }
    })();
    prewarmInFlight = { key: prewarmKey, promise: task };
    return task;
  }

  async function compactAppServerThread(session) {
    const snapshot = runtimeOptionsForSession(session);
    const lease = await acquireSessionAppServerLease(snapshot);
    const client = lease.client;
    const startedAt = Date.now();
    let discardClient = false;
    const watchdog = createRunWatchdog("codex app-server compaction", () => {
      discardClient = true;
      void client.stop();
      setTimeout(() => terminateProcessTree(client.child?.pid, true), 5000).unref?.();
    });

    try {
      log("INFO", "starting codex app-server compaction", {
        sessionId: session.id,
        threadId: session.codexThreadId || "",
        appServerWarm: lease.initializedBeforeAcquire,
        timeoutMs: CONFIG.codexTimeoutMs,
        idleTimeoutMs: CONFIG.codexIdleTimeoutMs,
      });

      const initialization = await lease.ensureInitialized(initializeAppServerClient);
      if (initialization.warm) await synchronizeAppServerAccount(client);
      client.drainNotifications?.();
      watchdog.touch();
      const resumed = { thread: { id: await startOrResumeAppServerThread(client, session) } };
      watchdog.touch();
      const threadId = resumed?.thread?.id || session.codexThreadId;
      if (threadId && threadId !== session.codexThreadId) {
        session.codexThreadId = threadId;
        session.updatedAt = Date.now();
        saveSessions();
      }

      await client.request("thread/compact/start", { threadId }, 60_000);
      watchdog.touch();
      const compacted = await waitForAppServerNotification(
        client,
        (message) => {
          watchdog.touch();
          observeAppServerSessionEvent(session, message);
          if (message.method === "thread/compacted") {
            return !message.params?.threadId || message.params.threadId === threadId;
          }
          return message.method === "item/completed" && message.params?.item?.type === "contextCompaction";
        },
        hasDuration(CONFIG.codexTimeoutMs) ? CONFIG.codexTimeoutMs : CONFIG.codexIdleTimeoutMs,
      );

      if (watchdog.timedOut || !compacted) {
        throw bridgeTimeoutError(
          watchdog.reason || `codex app-server compaction idle timed out after ${Math.round(CONFIG.codexIdleTimeoutMs / 1000)}s`,
          "idle",
        );
      }

      markSessionCompacted(session);
      return { threadId, durationMs: Date.now() - startedAt };
    } catch (error) {
      discardClient = true;
      throw error;
    } finally {
      watchdog.clear();
      await lease.release({
        discard: discardClient || client.closed,
        reason: discardClient ? "compact-failed" : "compact-completed",
      });
    }
  }

  async function withAppServerThread(session, { createIfMissing = true, timeoutMs = 60_000 } = {}, fn) {
    if (CONFIG.runMode === "exec") {
      throw new Error("当前 runMode=exec，没有可管理的 app-server 原生 thread。");
    }
    if (!createIfMissing && !session.codexThreadId) {
      throw new Error("当前会话还没有创建 Codex 原生 thread。");
    }

    const snapshot = runtimeOptionsForSession(session);
    const lease = await acquireSessionAppServerLease(snapshot);
    const client = lease.client;
    let discardClient = false;
    try {
      const initialization = await lease.ensureInitialized(initializeAppServerClient);
      if (initialization.warm) await synchronizeAppServerAccount(client);
      client.drainNotifications?.();
      const threadId = await startOrResumeAppServerThread(client, session);
      if (threadId && threadId !== session.codexThreadId) {
        session.codexThreadId = threadId;
        session.updatedAt = Date.now();
        saveSessions();
      }
      return await fn(client, threadId);
    } catch (error) {
      discardClient = true;
      throw error;
    } finally {
      await lease.release({
        discard: discardClient || client.closed,
        reason: discardClient ? "thread-op-failed" : "thread-op-completed",
      });
    }
  }

  async function getAppServerGoal(session) {
    if (!session.codexThreadId) return null;
    try {
      return await withAppServerThread(session, { createIfMissing: false }, async (client, threadId) => {
        const result = await client.request("thread/goal/get", { threadId }, 60_000);
        updateSessionGoal(session, result?.goal || null);
        return session.lastGoal;
      });
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      updateSessionGoal(session, null);
      return null;
    }
  }

  async function setAppServerGoal(session, goalPatch) {
    try {
      return await withAppServerThread(session, { createIfMissing: true }, async (client, threadId) => {
        const result = await client.request("thread/goal/set", { threadId, ...goalPatch }, 60_000);
        return updateSessionGoal(session, result?.goal || null);
      });
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      updateSessionGoal(session, null);
      return null;
    }
  }

  async function clearAppServerGoal(session) {
    if (!session.codexThreadId) return false;
    try {
      return await withAppServerThread(session, { createIfMissing: false }, async (client, threadId) => {
        const result = await client.request("thread/goal/clear", { threadId }, 60_000);
        updateSessionGoal(session, null);
        return Boolean(result?.cleared);
      });
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      updateSessionGoal(session, null);
      return false;
    }
  }

  function applyGoalRunNativeState(run, goal) {
    const next = normalizeGoal(goal);
    if (next) {
      run.goalCleared = false;
      run.goal = setRunGoalState(run.state, next);
      updateSessionGoal(run.session, run.goal);
      return run.goal;
    }

    run.goalCleared = true;
    run.goal = null;
    setRunGoalState(run.state, null);
    updateSessionGoal(run.session, null);
    return null;
  }

  async function getGoalRunNativeState(run) {
    if (run?.settingGoal) await run.settingGoal.catch(() => {});
    if (!run?.client || !run.threadId) return normalizeGoal(run?.goal || run?.session?.lastGoal);
    try {
      const result = await run.client.request("thread/goal/get", { threadId: run.threadId }, 60_000);
      return applyGoalRunNativeState(run, result?.goal || null);
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      if (goalStatusIsTerminal(normalizeGoal(run.goal)?.status)) {
        updateSessionGoal(run.session, run.goal);
        return run.goal;
      }
      return applyGoalRunNativeState(run, null);
    }
  }

  function activeGoalRunForChat(chatId, session = null) {
    const run = activeGoalRuns.get(chatId);
    if (!run || run.done) return null;
    if (session && run.sessionId !== session.id) return null;
    return run;
  }

  async function refreshGoalRunForNativeState(chatId, session, run) {
    if (!run) return null;
    if (run.done || run.client?.closed) {
      if (activeGoalRuns.get(chatId) === run) activeGoalRuns.delete(chatId);
      return null;
    }
    const nativeGoal = await getGoalRunNativeState(run);
    if (!nativeGoal && run.goalCleared) {
      if (activeGoalRuns.get(chatId) === run) activeGoalRuns.delete(chatId);
      return null;
    }
    if (session && run.sessionId !== session.id) return null;
    return run;
  }

  function goalStatusIsTerminal(status) {
    const value = String(status || "").trim();
    return Boolean(value && value !== "active");
  }

  function goalStatusIsActive(status) {
    return String(status || "").trim() === "active";
  }

  function goalRunTerminal(run) {
    if (run.goalCleared) return true;
    return goalStatusIsTerminal(normalizeGoal(run.goal || run.session.lastGoal)?.status);
  }

  function goalRunSettled(run) {
    // The RPC response may reflect a newer state than turn/started and
    // item/completed notifications already buffered on the same client.
    return !run.settingGoal && goalRunTerminal(run) && !run.turnActive && !run.client.hasQueuedNotifications?.();
  }

  function previewGoalFromPatch(session, patch) {
    const current = normalizeGoal(session.lastGoal) || {};
    const objective = String(patch.objective ?? current.objective ?? "");
    if (!objective) return null;
    return normalizeGoal({
      ...current,
      ...patch,
      objective,
      status: patch.status || current.status || "active",
      threadId: current.threadId || session.codexThreadId || "",
      updatedAt: Date.now(),
    });
  }

  function setRunGoalState(state, goal) {
    state.goalMode = true;
    state.goal = normalizeGoal(goal);
    return state.goal;
  }

  function settleGoalRunReady(run, error = null) {
    if (run.readySettled) return;
    run.readySettled = true;
    if (error) run.readyReject(error);
    else run.readyResolve(run);
  }

  function nativeGoalRunFinalText(run) {
    const goal = normalizeGoal(run.goal || run.session.lastGoal);
    if (run.goalCleared || !goal) return "Codex goal 已清除。";
    switch (goal.status) {
      case "active":
        return "Codex goal 仍在进行中。后续消息会继续作为当前 goal 的补充指令处理。";
      case "complete":
        return "Codex goal 已完成。";
      case "paused":
        return "Codex goal 已暂停。后续可用 `/goal resume` 继续。";
      case "blocked":
        return "Codex goal 已受阻。";
      case "usageLimited":
        return "Codex goal 因使用量限制停止。";
      case "budgetLimited":
        return "Codex goal 因 token 预算限制停止。";
      default:
        return `Codex goal 当前状态：${goalStatusLabel(goal.status)}。`;
    }
  }

  function nativeGoalRunHeading(run) {
    const goal = normalizeGoal(run.goal || run.session.lastGoal);
    if (run.goalCleared || !goal) return "Codex goal 已清除";
    if (goal.status === "active") return "Codex goal 进行中";
    if (goal.status === "complete") return "Codex goal 已完成";
    if (goal.status === "paused") return "Codex goal 已暂停";
    if (goal.status === "blocked") return "Codex goal 受阻";
    if (goal.status === "usageLimited") return "Codex goal 使用量受限";
    if (goal.status === "budgetLimited") return "Codex goal 预算受限";
    return "Codex goal 状态";
  }

  function nativeGoalRunResultMarkdown(run) {
    const text = resultTextFromState(run.state) || nativeGoalRunFinalText(run);
    return [
      `**${nativeGoalRunHeading(run)}**`,
      "",
      run.goal ? goalMarkdown(run.session, run.goal).replace(/^.*?\n\n/s, "") : "当前 goal 已清除。",
      "",
      "---",
      text,
    ].join("\n");
  }

  function goalRunFinalText(run) {
    return nativeGoalRunFinalText(run);
  }

  function goalRunResultMarkdown(run) {
    return nativeGoalRunResultMarkdown(run);
  }

  async function openGoalRunCard(chatId, messageId, state) {
    if (!CONFIG.useCards) return null;
    return await ManagedCard.open(
      chatId,
      CONFIG.replyToMessage || CONFIG.useThreadReply ? messageId : "",
      renderRunCard(state),
      messageId,
    );
  }

  async function startGoalRun(chatId, event, session, goalPatch, options = {}) {
    const existing = await refreshGoalRunForNativeState(chatId, session, activeGoalRunForChat(chatId, session));
    if (existing) {
      const goal = await updateGoalRunGoal(existing, goalPatch, event);
      if (options.initialSteer) await queueGoalSteer(existing, options.initialSteer, { quiet: true });
      return { run: existing, goal, started: false };
    }

    const messageId = event.message_id || event.id || crypto.randomUUID();
    const userContent = userTextFromContent(event.content, event.message_type || event.msg_type) || goalPatch.objective || session.lastGoal?.objective || "Codex goal";
    const state = createRunState(session, event, userContent);
    state.goalMode = true;
    state.submittedObjective = goalPatch.objective;
    deps.interactionFeatures?.tasks?.prepareRun(state);
    setRunGoalState(state, previewGoalFromPatch(session, goalPatch));

    let card = null;
    // A goal owns a run even while a card is opening or in text-only mode.
    const activeRecord = { chatId, messageId, sessionId: session.id, startedAt: state.startedAt };
    let activeRunRecorded = recordActiveRunSafely(activeRecord, "goal-start");
    let finalCardFlushOk = true;
    try {
      card = await openGoalRunCard(chatId, messageId, state);
      if (card) {
        activeRunRecorded = recordActiveRunSafely({ ...activeRecord, cardId: card.cardId,
          cardMessageId: card.messageId }, "goal-card-open") || activeRunRecorded;
      }
    } catch (error) {
      log("WARN", "goal card open failed; falling back to markdown", {
        messageId,
        error: String(error.message || error).slice(0, 1200),
      });
    }

    if (!card) {
      try {
        await sendMarkdown(chatId, goalMarkdown(session, state.goal, "Codex goal 正在启动"), "goal-start", messageId);
      } catch (error) {
        if (activeRunRecorded) clearActiveRunSafely(messageId, "goal-open-failed");
        throw error;
      }
    }

    const run = {
      chatId,
      messageId,
      rootMessageId: messageId,
      sessionId: session.id,
      session,
      event,
      state,
      card,
      activeRunRecorded,
      finalCardFlushOk,
      client: null,
      threadId: "",
      currentTurnId: "",
      turnActive: false,
      goal: state.goal,
      goalCleared: false,
      detached: false,
      clearGeneration: 0,
      pendingSteers: options.initialSteer ? [{ ...options.initialSteer, capturedGeneration: 0 }] : [],
      steeringInFlight: null,
      done: false,
      readySettled: false,
      readyResolve: null,
      readyReject: null,
    };
    run.ready = new Promise((resolve, reject) => {
      run.readyResolve = resolve;
      run.readyReject = reject;
    });
    let lastRenderAt = Date.now();
    run.updateCard = async () => {
      if (run.activeRunRecorded && run.state.terminal === "running") touchActiveRunSafely(run.messageId);
      if (!run.card || run.card.closed) return;
      lastRenderAt = Date.now();
      observeRunText(run.state, run.card);
      const rendered = renderRunCard(run.state);
      if (run.state.terminal === "running") {
        run.card.update(rendered);
      } else {
        const ok = await run.card.flush(rendered);
        run.finalCardFlushOk = ok !== false;
        run.card.close();
      }
    };

    activeGoalRuns.set(chatId, run);
    // Use the normal card cadence, without manufacturing model progress or
    // resetting the engine's idle watchdog. ManagedCard serializes the PUTs.
    const heartbeatMs = Number(CONFIG.cardHeartbeatMs || 0);
    const heartbeat = heartbeatMs > 0 && card ? setInterval(() => {
      if (run.done || card.closed || state.terminal !== "running" || activeGoalRuns.get(chatId) !== run) return;
      if (Date.now() - lastRenderAt < heartbeatMs - 500) return;
      void run.updateCard().catch(() => log("WARN", "goal card heartbeat failed"));
    }, Math.min(4000, Math.max(1000, Math.floor(heartbeatMs / 2)))) : null;
    heartbeat?.unref?.();
    run.promise = runGoalLoop(run, goalPatch).catch(async (error) => {
      if (!run.readySettled) {
        // Snapshot/lease failures happen before the loop can signal readiness.
        settleGoalRunReady(run, error);
        markRunError(state, error);
        await run.updateCard?.();
      }
      log("ERROR", "goal runner failed unexpectedly", {
        chatId,
        messageId,
        kind: classifyCodexFailure(error).kind,
      });
    }).finally(async () => {
      clearInterval(heartbeat);
      run.done = true;
      if (activeGoalRuns.get(chatId) === run) activeGoalRuns.delete(chatId);
      if (run.activeRunRecorded) clearActiveRunSafely(messageId, "goal-finally");
      // A refused turn/start can still be queued when the transport closes.
      // Keep the original uploads and explicitly account for unsent requests.
      const waiting = run.pendingSteers.splice(0);
      if (waiting.length) {
        for (const steer of waiting) steer.outcome = "failed";
        const count = waiting.reduce((sum, steer) => sum + (steer.event?.attachments?.length || 0), 0);
        await sendMarkdown(chatId, "目标跟踪已结束，队列中还有 " + waiting.length + " 条补充要求未提交。" +
          (count ? "涉及 " + count + " 份附件，原消息和文件保留。" : "") + "请核对原任务后按需重发。",
        "goal-steer-unsent", messageId).catch(() => log("WARN", "unsent goal steer notice failed", { messageId }));
      }
    });

    await run.ready;
    return { run, goal: run.goal, started: true };
  }

  async function submitGoal(run, patch, event) {
    if (run.settingGoal) throw new Error("正在提交上一份目标及附件，本次未提交。");
    if (!patch.objective || !event?.attachments?.length) {
      return run.client.request("thread/goal/set", { threadId: run.threadId, ...patch }, 60_000);
    }
    run.settingGoal = setGoalWithFiles(run, patch, event, {
      turnParams: appServerTurnParams, steerParams: appServerSteerParams,
      onAttachments: label => { run.state.attachmentDelivery = label; },
      validate: files => deps.interactionFeatures.tasks.checkedFiles(files),
      ensureLive: () => {
        if (run.done || stoppedJobs.has(run.messageId) || stoppedJobs.has(run.rootMessageId) ||
            deps.isMessageRecalled?.(event.message_id)) throw new Error("目标已停止或消息已撤回。");
      },
    });
    try { return await run.settingGoal; }
    finally { run.settingGoal = null; }
  }

  async function updateGoalRunGoal(run, goalPatch, event) {
    await run.ready.catch(() => {});
    if (!run.client || !run.threadId || run.done) throw new Error("当前 Codex goal runner 不可用。");
    let result = null;
    try {
      result = await submitGoal(run, goalPatch, event);
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      applyGoalRunNativeState(run, null);
      await run.updateCard?.();
      return null;
    }
    applyGoalRunNativeState(run, result?.goal || previewGoalFromPatch(run.session, goalPatch));
    run.state.footer = "thinking";
    await run.updateCard?.();
    return run.goal;
  }

  async function clearGoalRun(run) {
    await run.ready.catch(() => {});
    if (!run.client || !run.threadId || run.done) throw new Error("当前 Codex goal runner 不可用。");
    let result = null;
    try {
      result = await run.client.request("thread/goal/clear", { threadId: run.threadId }, 60_000);
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
    }
    applyGoalRunNativeState(run, null);
    run.state.footer = "thinking";
    await run.updateCard?.();
    return Boolean(result?.cleared);
  }

  async function queueGoalSteer(run, steer, { quiet = false } = {}) {
    if (run.done || run.goalCleared || run.client?.closed) return "ended";
    const pending = {
      ...steer,
      capturedGeneration: Number(run.clearGeneration || 0),
    };
    run.pendingSteers.push(pending);
    if (!quiet) {
      await sendText(
        run.chatId,
        "飞桥已收到补充要求，正在提交给当前目标。Codex 接收后，卡片上的补充指令数会增加。",
        "goal-steer-ack",
        steer.messageId || steer.event?.message_id || run.messageId,
      ).catch(error => log("WARN", "goal steer acknowledgement failed", { messageId: steer.messageId, error: errorText(error).slice(0, 500) }));
    }
    await flushGoalSteers(run);
    return pending.outcome || (pending.capturedGeneration !== Number(run.clearGeneration || 0) ? "cancelled" : "queued");
  }

  async function maybeRouteMessageToGoal(chatId, event, session, userContent, messageId) {
    if (CONFIG.runMode === "exec") return false;
    const steer = { event, userContent, messageId };
    const run = await refreshGoalRunForNativeState(chatId, session, activeGoalRunForChat(chatId, session));
    if (run) {
      const nativeGoal = await getGoalRunNativeState(run);
      if (nativeGoal?.status !== "active") return false;
      await queueGoalSteer(run, steer);
      return true;
    }

    const cachedGoal = normalizeGoal(session.lastGoal);
    if (!goalStatusIsActive(cachedGoal?.status)) return false;

    let goal = null;
    try {
      goal = await getAppServerGoal(session);
    } catch (error) {
      const failure = classifyCodexFailure(error);
      log("WARN", "goal state preflight failed; continuing as normal message", {
        chatId,
        messageId,
        sessionId: session.id,
        kind: failure.kind,
        detail: failure.detail.slice(0, 1000),
      });
      return false;
    }
    if (goal?.status !== "active") return false;
    const job = activeCodexJobs.get(chatId);
    if (job && job.mode !== "app-server-goal") return false;

    try {
      await startGoalRun(chatId, event, session, { status: "active" }, { initialSteer: steer });
    } catch (error) {
      if (!isNoGoalExistsError(error)) throw error;
      updateSessionGoal(session, null);
      return false;
    }
    return true;
  }

  async function flushGoalSteers(run) {
    return flushGoalSteersWithGeneration(run, submitGoalSteer);
  }

  async function submitGoalSteer(run, steer) {
    const event = steer.event;
    const userContent = steer.userContent ?? userTextFromContent(event.content, event.message_type || event.msg_type);
    const messageId = steer.messageId || event.message_id || event.id || crypto.randomUUID();
    let submitted = false;
    const report = async error => {
      steer.outcome = "failed";
      const receipt = inputReceipt("sending", error);
      await sendMarkdown(run.chatId, [
        "**Codex goal 补充要求未确认**", receipt, "未自动重发，请先核对原会话。" + steerFileHint(event),
        truncateCardText(errorText(error), 500),
      ].join("\n\n"), "goal-steer-error", messageId).catch(() => log("WARN", "goal steer notice failed", { messageId }));
    };

    const inputOptions = { onAttachments: label => { if (label) run.state.attachmentDelivery = label; } };
    if (event.attachments?.length) {
      try {
        Object.assign(inputOptions, await codexAudioOptions(run.client, run.model, event.attachments, run.threadId));
        await deps.interactionFeatures?.tasks?.checkedFiles?.(event.attachments);
      }
      catch (error) { await report(error); return true; }
      if (steer.capturedGeneration != null && steer.capturedGeneration !== Number(run.clearGeneration || 0)) {
        steer.outcome = "cancelled";
        return true;
      }
    }
    if (run.done || run.goalCleared || (run.goal?.status && run.goal.status !== "active")) {
      steer.outcome = "failed";
      await sendText(run.chatId, "目标已结束，补充要求未发送。" + steerFileHint(event), "goal-steer-ended", messageId).catch(() => {});
      return true;
    }
    if (run.turnActive && run.currentTurnId) {
      try {
        const result = await run.client.request(
          "turn/steer",
          appServerSteerParams(run.threadId, run.currentTurnId, event, userContent, inputOptions),
          60_000,
        );
        if (!result?.turnId) throw new Error("未收到追加要求的回合标识");
        run.currentTurnId = result.turnId;
        submitted = true;
      } catch (error) {
        // A timeout may follow actual acceptance. Only the explicit native
        // rejection of a steer to a finished turn permits another submission.
        if (!rejectedFinishedTurn(error)) {
          await report(error);
          return true;
        }
        log("WARN", "goal turn steer failed; falling back to turn/start", {
          messageId,
          threadId: run.threadId,
          turnId: run.currentTurnId,
          error: errorText(error).slice(0, 1000),
        });
      }
    }

    if (!submitted) {
      try {
        const turn = await run.client.request(
          "turn/start",
          appServerTurnParams(run.threadId, event, userContent, run.session, inputOptions),
          60_000,
        );
        if (!turn?.turn?.id) throw new Error("未收到补充要求的回合标识");
        run.currentTurnId = turn.turn.id;
        run.turnActive = Boolean(run.currentTurnId);
        submitted = true;
      } catch (error) {
        if (isNoGoalExistsError(error)) {
          applyGoalRunNativeState(run, null);
          await run.updateCard?.();
          await report(error);
          return true;
        }
        if (!run.done && !run.turnActive && error.method === "turn/start" && typeof error.code === "number" && isActiveTurnRaceError(error)) {
          log("INFO", "goal steer deferred until active turn notification", {
            messageId,
            threadId: run.threadId,
            error: String(error.message || error).slice(0, 500),
          });
          return false;
        }
        await report(error);
        return true;
      }
    }

    if (submitted) {
      steer.outcome = "accepted";
      run.state.goalSteerCount += 1;
      run.state.footer = "thinking";
      appendHistory(run.session, "user", userContent || `${event.attachments?.length || 0} attachment(s)`);
      await run.updateCard?.();
    }
    return true;
  }

  function isActiveTurnRaceError(error) {
    const text = errorText(error).toLowerCase();
    return text.includes("active turn")
      || text.includes("in-flight")
      || text.includes("in flight")
      || text.includes("not idle")
      || text.includes("already running")
      || text.includes("turn is active");
  }

  async function runGoalLoop(run, goalPatch) {
    const { chatId, messageId, session, state } = run;
    const startedAt = Date.now();
    const snapshot = runtimeOptionsForSession(session);
    const lease = await acquireSessionAppServerLease(snapshot);
    const client = lease.client;
    run.client = client;
    const activeJob = {
      pid: client.child.pid,
      client,
      messageId,
      rootMessageId: run.rootMessageId,
      startedAt,
      sessionId: session.id,
      threadId: "",
      turnId: "",
      mode: "app-server-goal",
      clearGeneration: 0,
      pendingSteerEntries: [],
      steerInFlight: null,
    };
    let finishJob;
    activeJob.finished = new Promise((resolve) => { finishJob = resolve; });
    activeCodexJobs.set(chatId, activeJob);

    let discardClient = false;
    const watchdog = createRunWatchdog("codex app-server goal", () => {
      discardClient = true;
      void client.stop();
      setTimeout(() => terminateProcessTree(client.child?.pid, true), 5000).unref?.();
    });

    try {
      const initialization = await lease.ensureInitialized(initializeAppServerClient);
      if (initialization.warm) await synchronizeAppServerAccount(client);
      const initialized = initialization.result;
      client.drainNotifications?.();
      watchdog.touch();
      state.meta.runtimeUserAgent = initialized.userAgent || "";

      const threadId = await startOrResumeAppServerThread(client, session);
      if (stoppedJobs.has(messageId) || stoppedJobs.has(run.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }
      watchdog.touch();
      run.threadId = threadId;
      run.model = activeJob.model = client.lastThreadModel?.id === threadId
        ? client.lastThreadModel.model : snapshot.settings.model;
      state.threadId = threadId;
      activeJob.threadId = threadId;

      if (stoppedJobs.has(messageId) || stoppedJobs.has(run.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }
      state.inputStage = "sending";
      const result = await submitGoal(run, goalPatch, run.event);
      state.inputStage = "accepted";
      watchdog.touch();
      applyGoalRunNativeState(run, result?.goal || previewGoalFromPatch(session, goalPatch));
      appendHistory(session, "user", "/goal " + (goalPatch.objective || run.goal?.objective || ""));
      log("INFO", "codex goal native state set", {
        chatId,
        messageId,
        threadId,
        status: run.goal?.status || "",
        objectiveLength: String(run.goal?.objective || "").length,
      });
      settleGoalRunReady(run);
      await run.updateCard?.();
      await flushGoalSteers(run);

      while (!watchdog.timedOut) {
        if (stoppedJobs.has(messageId) || stoppedJobs.has(run.rootMessageId)) {
          throw new Error("codex job stopped by user");
        }

        const message = await client.nextNotification(1000);
        if (!message) {
          if (client.closed) {
            if (!goalRunSettled(run)) {
              run.detached = true;
              throw errorFromFailure({
                kind: "app_server", label: "Codex 目标连接中断", recoverable: false,
                message: "尚未收到目标的完整收尾结果，进度跟踪已停止。",
                suggestion: "请用 /goal status 核对原生目标状态，再决定是否继续。",
              });
            }
            break;
          }
          await flushGoalSteers(run);
          if (goalRunSettled(run)) break;
          continue;
        }

        const params = message.params || {};
        const goalEvent = message.method === "thread/goal/updated" || message.method === "thread/goal/cleared";
        const checkTurn = goalEvent || message.method === "turn/started" ? "" : run.currentTurnId;
        if (!appServerNotificationMatchesRun(message, threadId, checkTurn) ||
            (params.goal?.threadId && params.goal.threadId !== threadId)) continue;
        watchdog.touch();
        if (message.method === "turn/started") {
          const startedId = params.turn?.id || params.turnId || run.currentTurnId;
          if (startedId && state.goalTurnId !== startedId) {
            state.goalTurnId = startedId;
            state.goalTurnCount = (state.goalTurnCount || 0) + 1;
            state.goalPlan = null;
          }
          run.currentTurnId = startedId;
          run.turnActive = Boolean(run.currentTurnId);
          activeJob.turnId = run.currentTurnId;
        }

        let stateChanged = false;
        if (goalEvent) {
          // On resume, Codex can queue the old cleared/paused snapshot before
          // goal/set returns active. Verify terminal notices BEFORE releasing
          // the writer or publishing the old snapshot to the card/session.
          if (message.method === "thread/goal/cleared" || !goalStatusIsActive(params.goal?.status) || goalRunTerminal(run)) {
            await getGoalRunNativeState(run);
          } else {
            applyGoalRunNativeState(run, params.goal);
          }
          stateChanged = true;
        } else if (message.method === "turn/completed") {
          const completedTurnId = params.turn?.id || params.turnId || "";
          if (!completedTurnId || !run.currentTurnId || completedTurnId === run.currentTurnId) {
            const failure = codexTurnFailure(params.turn);
            if (failure && !stoppedJobs.has(messageId) && !stoppedJobs.has(run.rootMessageId)) throw errorFromFailure(failure);
            run.turnActive = false;
            run.currentTurnId = "";
            activeJob.turnId = "";
          }
        } else if (message.method === "error") {
          const failure = nativeRetryExhaustedFailure(
            classifyCodexFailure(params, "codex app-server goal error"),
            params.willRetry,
          );
          if (shouldWaitForNativeRetry(failure, params.willRetry)) {
            if (reduceAppServerEvent(state, message)) await run.updateCard?.();
            continue;
          }
          throw errorFromFailure(failure);
        }

        if (message.method === "turn/diff/updated" && params.threadId === threadId) {
          state.captureChange?.(params.diff, params.turnId || run.currentTurnId);
        }
        if (!goalEvent && reduceAppServerEvent(state, message)) stateChanged = true;
        if (stateChanged) await run.updateCard?.();

        await flushGoalSteers(run);
        if (goalRunSettled(run)) break;
      }

      if (watchdog.timedOut) {
        const reason = watchdog.reason || "codex app-server goal timed out";
        throw bridgeTimeoutError(reason, reason.includes(" idle timed out ") ? "idle" : "total");
      }
      if (stoppedJobs.has(messageId) || stoppedJobs.has(run.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }

      const finalText = resultTextFromState(state) || goalRunFinalText(run);
      ensureRunDone(state, finalText);
      deps.interactionFeatures?.tasks?.finishRun(state);
      state.meta.durationMs = Date.now() - startedAt;
      await run.updateCard?.();
      appendHistory(session, "assistant", finalText);
      try {
        if (!run.card || !run.finalCardFlushOk) {
          await sendMarkdown(chatId, goalRunResultMarkdown(run), "goal-done", messageId);
        } else if (state.cardOverflowText) {
          await sendMarkdown(chatId, state.cardOverflowText, "goal-overflow", messageId);
        }
      } catch (error) {
        stats.failed += 1;
        const receipt = inputReceipt("delivery", error);
        log("ERROR", "goal answer delivery failed", { messageId, receipt, error: errorText(error).slice(0, 500) });
        await sendText(chatId, receipt + " 请先用 /goal status 核对，避免重复执行。", "goal-delivery-error", messageId).catch(() => {});
        return;
      }
      stats.answered += 1;
    } catch (error) {
      discardClient = true;
      const notifyBeforeReject = ["goal_limit", "goal_input"].includes(classifyCodexFailure(error).kind);
      if (!notifyBeforeReject) settleGoalRunReady(run, error);
      if (stoppedJobs.has(messageId) || stoppedJobs.has(run.rootMessageId)) {
        markRunInterrupted(state);
        await run.updateCard?.();
        log("INFO", "codex goal stopped by user", { messageId, chatId });
      } else {
        stats.failed += 1;
        markRunError(state, error);
        const failure = state.failure || classifyCodexFailure(error);
        recordFailureStats(failure);
        await run.updateCard?.();
        if (!run.card || !run.finalCardFlushOk) {
          await sendMarkdown(
            chatId,
            [
              "**Codex goal 运行失败**",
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
        if (notifyBeforeReject) error.goalNoticeDelivered = true;
      }
      settleGoalRunReady(run, error);
    } finally {
      watchdog.clear();
      run.done = true;
      const job = activeCodexJobs.get(chatId);
      if (job?.pid === client.child?.pid) activeCodexJobs.delete(chatId);
      try {
        await lease.release({
          discard: discardClient || client.closed || run.detached,
          reason: discardClient ? "goal-failed" : "goal-completed",
        });
      } finally {
        finishJob();
      }
    }
  }

  async function withConfigClient(fn, session = null) {
    const client = startAppServerClient({ ...runtimeOptionsForSession(session), disableMcp: true });
    try {
      await initializeAppServerClient(client);
      return await fn(client);
    } finally {
      await client.stop();
    }
  }

  let cachedCodexCliVersion = { command: "", value: "" };
  async function resolveCodexCliVersion() {
    const command = String(CONFIG.codexCli?.command || "");
    if (command && cachedCodexCliVersion.command === command && cachedCodexCliVersion.value) {
      return cachedCodexCliVersion.value;
    }
    const runtime = await runTool(CONFIG.codexCli, ["--version"], { timeoutMs: 5_000 });
    const version = runtime.code === 0 ? parseCodexCliVersion(runtime.stdout) : "";
    if (command && version) cachedCodexCliVersion = { command, value: version };
    return version;
  }

  async function writeCodexConfigValue(keyPath, value) {
    return writeTopLevelCodexConfigValue(keyPath, value);
  }

  async function listCodexModels(session = null) {
    return await withConfigClient(async (client) => {
      const models = [];
      let cursor;
      do {
        const result = await client.request("model/list", { includeHidden: false, limit: 100, ...(cursor ? { cursor } : {}) }, 60_000);
        if (Array.isArray(result?.data)) models.push(...result.data);
        cursor = result?.nextCursor;
      } while (cursor);
      return models;
    }, session);
  }

  async function listCurrentProviderModels(session) {
    const settings = effectiveSessionSettings(session);
    const provider = findCodexProvider(settings.provider);
    if (!provider) {
      throw new Error(`当前 provider 未在 config.toml 中找到：${settings.provider || "默认"}`);
    }
    const url = providerModelsUrl(provider);
    if (provider.id === "openai" && !url && settings.accountAlias) {
      const tokens = await openaiAccounts.accountTokens(openaiAccounts.accountsRoot(), settings.accountAlias, { codexPath: CONFIG.codexCli.command });
      const clientVersion = await resolveCodexCliVersion();
      return { ...await fetchOpenaiModelCatalog({ tokens, clientVersion, timeoutMs: PROVIDER_MODEL_LIST_TIMEOUT_MS }), provider, settings };
    }
    if (!url) {
      if (provider.builtIn || provider.requiresOpenaiAuth) {
        return {
          source: "codex",
          provider,
          settings,
          models: await listCodexModels(session),
        };
      }
      throw new Error(`provider ${provider.id} 未配置 base_url，无法查询 /models。`);
    }
    if (provider.envKey && !process.env[provider.envKey]) {
      throw new Error(`当前 Bridge 进程看不到环境变量 ${provider.envKey}；设置后需要重启对应 Bridge。`);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PROVIDER_MODEL_LIST_TIMEOUT_MS);
    try {
      const headers = { Accept: "application/json" };
      if (provider.envKey) headers.Authorization = `Bearer ${process.env[provider.envKey]}`;
      const response = await fetch(url, { method: "GET", headers, signal: controller.signal });
      const bodyText = await response.text();
      let body = null;
      if (bodyText.trim()) {
        try {
          body = JSON.parse(bodyText);
        } catch {
          throw new Error(`provider ${provider.id} /models 返回的不是 JSON：${bodyText.slice(0, 300)}`);
        }
      }
      if (!response.ok) {
        const message = body?.error?.message || body?.message || bodyText.slice(0, 300) || response.statusText;
        throw new Error(`provider ${provider.id} /models 失败：HTTP ${response.status} ${message}`);
      }
      return {
        source: "provider",
        provider,
        settings,
        url,
        models: normalizeProviderModels(body),
        rawCount: Array.isArray(body?.data) ? body.data.length : 0,
      };
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new Error(`provider ${provider.id} /models 查询超时（${Math.round(PROVIDER_MODEL_LIST_TIMEOUT_MS / 1000)} 秒）。`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  function normalizeProviderModels(body) {
    const data = Array.isArray(body?.data) ? body.data : [];
    const models = [];
    const seen = new Set();
    for (const item of data) {
      const id = String(
        typeof item === "string"
          ? item
          : item?.id || item?.model || item?.name || "",
      ).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const rawEfforts = item?.supportedReasoningEfforts || item?.supported_reasoning_efforts || item?.reasoning_efforts || item?.reasoningEfforts;
      const supportedReasoningEfforts = Array.isArray(rawEfforts)
        ? rawEfforts.map((entry) => {
          const effort = typeof entry === "string" ? entry : (entry?.reasoningEffort || entry?.effort || entry?.value || "");
          return effort ? { reasoningEffort: String(effort).trim().toLowerCase() } : null;
        }).filter(Boolean)
        : [];
      models.push({
        id,
        displayName: String(item?.displayName || item?.display_name || item?.name || id).trim(),
        ownedBy: String(item?.owned_by || item?.ownedBy || "").trim(),
        object: String(item?.object || "").trim(),
        ...(supportedReasoningEfforts.length ? { supportedReasoningEfforts } : {}),
      });
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }

  const sideThreads = createSideThreads();
  async function askSide(session, request) {
    const snapshot = runtimeOptionsForSession(session);
    const native = request.kind === "btw" || request.kind === "plan";
    const cwd = native ? session.codexWorkspace || CONFIG.workspace : path.join(CONFIG.stateDir, "side-requests");
    if (!native) fs.mkdirSync(cwd, { recursive: true });
    const recap = request.kind === "recap";
    const sourceId = (native || (recap && session.codexThreadProvider === snapshot.provider)) &&
      !session.pendingProviderHandoff && session.codexThreadId &&
      (!session.codexThreadProvider || session.codexThreadProvider === snapshot.provider) &&
      (session.codexThreadAccount || "") === (snapshot.accountAlias || "") ? session.codexThreadId : "";
    request.signal.throwIfAborted();
    const owner = request.ownerEvent;
    // Only an independently authenticated private question may reuse this Bot's
    // existing tool configuration. Planning and passive previews stay isolated.
    const inheritTools = request.kind === "btw" && ["danger-full-access", "workspace-write"].includes(CONFIG.codexSandbox) &&
      owner?.chat_type === "p2p" && deps.isOwnerDm?.(owner.chat_id, owner) === true;
    if (native && session.codexThreadId && !sourceId) request.onFallback?.();
    const connect = () => startAppServerClient({ ...snapshot, cwd, disableMcp: !inheritTools, label: "codex-side" });
    const reusable = request.kind === "btw" && request.onContinuation && owner?.chat_type === "p2p" &&
      deps.isOwnerDm?.(owner.chat_id, owner) === true;
    const binding = JSON.stringify([session.id, owner?.chat_id, owner?.sender_id, cwd, snapshot.codexHome,
      snapshot.provider, snapshot.accountAlias, snapshot.configIdentity, snapshot.credentialIdentity,
      snapshot.settings.model, snapshot.settings.reasoning, snapshot.settings.serviceTier, inheritTools, CONFIG.codexSandbox, CONFIG.disableMcp]);
    if (request.continuation && (!reusable || request.continuation.binding !== binding ||
        request.continuation.closed || request.continuation.active)) throw new Error("expired");
    const client = reusable ? request.continuation || sideThreads.open(binding, connect, initializeAppServerClient) : connect();
    if (reusable) client.active = true;
    const close = () => reusable ? client.close() : client.stop();
    const stop = () => { void close().catch(() => {}); };
    let retained = false;
    request.signal.addEventListener("abort", stop, { once: true });
    try {
      if (reusable) await client.ready;
      else await initializeAppServerClient(client);
      request.signal.throwIfAborted();
      if (request.kind === "quota") return await client.request("account/rateLimits/read", {}, 12000);
      const result = await askCodexSide(client, { ...request, ...snapshot.settings, provider: snapshot.provider, cwd,
        native, sourceId, protocol: deps.appServerProtocol, inheritTools, sandbox: CONFIG.codexSandbox, disableMcp: CONFIG.disableMcp,
        threadTier: deps.serviceTierForThreadSettings?.(snapshot.settings),
        turnTier: deps.serviceTierForTurnSettings?.(snapshot.settings),
        webSearch: deps.resolveCodexConfigValue?.("web_search") });
      if (reusable && !request.signal.aborted && !client.closed && result?.trim()) {
        client.park();
        retained = request.onContinuation(client) === true;
      }
      request.onResult?.(result);
      return result;
    } finally {
      request.signal.removeEventListener("abort", stop);
      if (!retained) await close();
    }
  }

  async function forkCodexSession(session) {
    if (sourceThreadIsBusy(session.codexThreadId)) throw new Error("源会话忙，请在任务结束后再分支");
    return withAppServerThread(session, { createIfMissing: false }, async (client, threadId) => {
      const params = deps.appServerResumeParams(session);
      // Serialize durable forks with the locked deletion snapshot across Bots.
      const fork = await deps.withCodexSidebarLock(async () => {
        if (deps.isCodexThreadDeletedForBridge(threadId) || !(await loadCodexThreadResumeInfo(threadId)).resumeable) {
          throw new Error("源会话已变化，未创建分支。");
        }
        return client.request("thread/fork", { ...params, threadId }, 60000);
      });
      const id = fork?.thread?.id;
      if (!id || id === threadId) throw new Error("没有返回独立的原生分支");
      return { codexThreadId: id, codexWorkspace: session.codexWorkspace || CONFIG.workspace,
        codexThreadProvider: session.codexThreadProvider, codexThreadAccount: session.codexThreadAccount };
    });
  }

  async function testCurrentProviderModel(session, modelId) {
    const model = cleanOverride(modelId);
    if (!model) throw new Error('缺少模型 ID。用法：/model test <模型ID>');
    const snapshot = runtimeOptionsForSession(session);
    const provider = findCodexProvider(snapshot.provider);
    const cwd = path.join(CONFIG.stateDir, 'model-verification');
    fs.mkdirSync(cwd, { recursive: true });
    const client = startAppServerClient({ ...snapshot, cwd, disableMcp: true });
    const startedAt = Date.now();
    try {
      await initializeAppServerClient(client);
      const result = await probeAppServerModel(client, { provider: snapshot.provider, model, cwd, timeoutMs: PROVIDER_MODEL_TEST_TIMEOUT_MS });
      verifiedModels.record(snapshot.verificationIdentity, result);
      return { provider, settings: snapshot.settings, model, url: providerResponsesUrl(provider) || 'Codex app-server',
        elapsedMs: Date.now() - startedAt, responseId: '', source: 'native-probe', verifiedAt: result.verifiedAt };
    } finally { await client.stop(); }
  }

  async function assertCurrentProviderModelAvailable(session, modelId, { listed = null } = {}) {
    const model = cleanOverride(modelId);
    if (!model || model.toLowerCase() === 'default') return;
    const result = listed && Array.isArray(listed.models) ? listed : await listCurrentProviderModels(session);
    if (result.source !== 'provider' || result.models.some(item => item.id === model)) return;
    const snapshot = runtimeOptionsForSession(session);
    if (!verifiedModels.has(snapshot.verificationIdentity, model)) await testCurrentProviderModel(session, model);
  }

  async function startOrResumeAppServerThread(client, session, options = {}) {
    const effective = options.settings || effectiveSessionSettings(session);
    const targetProvider = effective.provider || 'openai';
    const targetAccount = effective.accountAlias || '';
    const sameBinding = Boolean(
      session.codexThreadId
      && (!session.codexThreadProvider || session.codexThreadProvider === targetProvider)
      && (session.codexThreadAccount || '') === targetAccount,
    );
    if (session.codexThreadId && sameBinding) {
      const info = await loadCodexThreadResumeInfo(session.codexThreadId);
      if (!info.resumeable) {
        if (normalizePendingProviderHandoff(session.pendingProviderHandoff)) {
          // Unmaterialized pre-created handoff thread: clear threadId so
          // prepareThreadContinuation starts a live thread on the active client
          // while preserving pendingProviderHandoff for the first turn.
          session.codexThreadId = '';
        } else {
          markSessionResumeFailure(session, info);
          throw errorFromFailure(missingRolloutFailureForThread(session.codexThreadId, info.reason || ''));
        }
      }
    }
    const binding = await prepareThreadContinuation({ client, session,
      params: appServerStartParams(session, options), save: saveSessions,
      targetAccount,
      isBusy: sourceThreadIsBusy,
      loadFallbackTurns: loadCodexFallbackTurns,
      targetKey: targetAccount ? `${targetProvider}:${targetAccount}` : targetProvider });
    return commitThreadBinding(session, binding, saveSessions);
  }

  async function runCodexAppServer(event, session, state = null, onState = null, options = {}) {
    const chatId = event.chat_id;
    const messageId = event.message_id || event.id || crypto.randomUUID();
    const startedAt = Date.now();
    const inputId = event.retryOriginalMessageId || messageId;
    const recoveryAttempt = Number(options.recoveryAttempt || 0);
    const userContent = userTextFromContent(event.content, event.message_type || event.msg_type);
    const liveState = state || createRunState(session, event, userContent);
    const poolWaitStartedAt = Date.now();
    const snapshot = runtimeOptionsForSession(session);
    options = { ...options, settings: snapshot.settings };
    const lease = await appServerPool.acquire(snapshot);
    const poolWaitMs = Date.now() - poolWaitStartedAt;
    const client = lease.client;
    const activeJob = {
      pid: client.child.pid,
      client,
      messageId,
      rootMessageId: options.rootMessageId || messageId,
      startedAt,
      sessionId: session.id,
      threadId: "",
      turnId: "",
      mode: "app-server",
      clearGeneration: 0,
      pendingSteerEntries: [],
      steerInFlight: null,
    };
    let finishJob;
    activeJob.finished = new Promise((resolve) => { finishJob = resolve; });
    activeCodexJobs.set(chatId, activeJob);

    const flushState = async () => {
      if (state && onState) await onState(state);
    };

    const watchdog = createRunWatchdog("codex app-server", () => {
      void client.stop();
      setTimeout(() => terminateProcessTree(client.child?.pid, true), 5000).unref?.();
    });
    let serviceTierPlan = null;
    let discardClient = false;
    let consumedProviderHandoff = null;

    try {
      const settings = assertReasoningSupported(effectiveSessionSettings(session));
      serviceTierPlan = serviceTierPlanForTurnSettings(settings, options);
      const serviceTier = serviceTierPlan.serviceTier;
      log("INFO", "starting codex app-server turn", {
        messageId,
        sessionId: session.id,
        existingThreadId: session.codexThreadId || "",
        model: settings.model || "",
        provider: settings.provider || "",
        reasoning: settings.reasoning || "",
        serviceTier,
        requestedServiceTier: settings.serviceTier || "",
        serviceTierPolicy: serviceTierPlan.policy,
        serviceTierAutoFallback: Boolean(serviceTierPlan.autoFallback),
        timeoutMs: CONFIG.codexTimeoutMs,
        idleTimeoutMs: CONFIG.codexIdleTimeoutMs,
        appServerWarm: lease.initializedBeforeAcquire,
        appServerPoolWaitMs: poolWaitMs,
        appServerPool: appServerPool.stats(),
        disableMcp: CONFIG.disableMcp,
      });

      const initialization = await lease.ensureInitialized(initializeAppServerClient);
      if (initialization.warm) await synchronizeAppServerAccount(client);
      const initialized = initialization.result;
      const initializedAt = Date.now();
      const initializeStartedAt = initializedAt - initialization.durationMs;
      const drainedNotifications = client.drainNotifications();
      if (drainedNotifications) {
        log("INFO", "drained stale app-server notifications before turn", {
          messageId,
          sessionId: session.id,
          count: drainedNotifications,
        });
      }
      watchdog.touch();
      markRunPhase(liveState, "initializing", { connection: "connected" });
      liveState.meta.runtimeUserAgent = initialized.userAgent || "";

      const threadId = await startOrResumeAppServerThread(client, session, options);
      const threadReadyAt = Date.now();
      watchdog.touch();
      liveState.threadId = threadId;
      activeJob.threadId = threadId;

      if (stoppedJobs.has(messageId) || stoppedJobs.has(activeJob.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }
      const carried = nativeInputContext(session, inputId);
      const pendingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);
      const inputEvent = { ...event, attachments: [...carried.attachments, ...(event.attachments || [])] };
      const turnText = prependProviderHandoff(carried.text + userContent, pendingHandoff);
      activeJob.model = settings.model || (client.lastThreadModel?.id === threadId ? client.lastThreadModel.model : "");
      const audioOptions = inputEvent.attachments.length
        ? await codexAudioOptions(client, activeJob.model, inputEvent.attachments, threadId) : {};
      if (stoppedJobs.has(messageId) || stoppedJobs.has(activeJob.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }
      const turnParams = appServerTurnParams(threadId, inputEvent, turnText, session, {
        ...options, ...audioOptions, onAttachments: label => { liveState.attachmentDelivery = label; },
      });
      markNativeInputSubmitting(session, inputId);
      saveSessions();
      activeJob.turnRequestSubmitted = true;
      liveState.inputStage = "sending";
      const turn = await client.request("turn/start", turnParams, 60_000);
      liveState.inputStage = "accepted";
      if (pendingHandoff) {
        consumedProviderHandoff = pendingHandoff;
        session.pendingProviderHandoff = null;
      }
      acknowledgeNativeInput(session, inputId, carried.messageIds);
      saveSessions();
      const turnStartedAt = Date.now();
      watchdog.touch();
      markModelEvent(liveState, "model_thinking");
      const turnId = turn?.turn?.id || "";
      activeJob.turnId = turnId;
      log("INFO", "codex app-server turn accepted", {
        messageId,
        sessionId: session.id,
        threadId,
        turnId,
        initializeMs: initializedAt - initializeStartedAt,
        appServerWarm: initialization.warm,
        appServerPoolWaitMs: poolWaitMs,
        threadMs: threadReadyAt - initializedAt,
        turnStartMs: turnStartedAt - threadReadyAt,
        preTurnMs: turnStartedAt - startedAt,
      });
      if (state) {
        await flushState();
      }

      let firstTextSeen = false;
      let completed = false;
      let lastWaitingUpdateAt = Date.now();
      while (!completed && !watchdog.timedOut) {
        const message = await client.nextNotification(1000);
        if (!message) {
          if (client.closed) break;
          if (
            state
            && Date.now() - lastWaitingUpdateAt > 60_000
          ) {
            liveState.footer = "waiting";
            liveState.meta.durationMs = Date.now() - startedAt;
            lastWaitingUpdateAt = Date.now();
            await flushState();
          }
          continue;
        }
        if (!appServerNotificationMatchesRun(message, threadId, turnId)) {
          log("INFO", "ignored app-server notification for another run", {
            messageId,
            sessionId: session.id,
            method: message.method || "",
            expectedThreadId: threadId,
            expectedTurnId: turnId,
            actualThreadId: appServerNotificationThreadId(message),
            actualTurnId: appServerNotificationTurnId(message),
          });
          continue;
        }
        watchdog.touch();
        if (message.method === "turn/diff/updated") liveState.captureChange?.(message.params?.diff);
        if (!firstTextSeen && (
          (message.method === "item/agentMessage/delta" && message.params?.delta?.trim())
          || (message.method === "item/completed" && message.params?.item?.type === "agentMessage"
            && message.params.item.text?.trim())
        )) {
          firstTextSeen = true;
          log("INFO", "codex first assistant text observed", {
            messageId, firstAgentTextMs: Date.now() - turnStartedAt,
          });
        }
        if (reduceAppServerEvent(liveState, message)) await flushState();
        if (message.method === "turn/completed" && (!turnId || message.params?.turn?.id === turnId)) {
          const failure = codexTurnFailure(message.params?.turn);
          if (failure && !stoppedJobs.has(messageId) && !stoppedJobs.has(activeJob.rootMessageId)) throw errorFromFailure(failure);
          completed = true;
        }
        if (message.method === "error") {
          const failure = nativeRetryExhaustedFailure(
            classifyCodexFailure(message.params, "codex app-server error"),
            message.params?.willRetry,
          );
          if (shouldWaitForNativeRetry(failure, message.params?.willRetry)) {
            log("WARN", "codex app-server transient error; waiting for native retry", {
              messageId,
              sessionId: session.id,
              kind: failure.kind,
              detail: failure.detail.slice(0, 1000),
            });
            continue;
          }
          throw errorFromFailure(failure);
        }
      }

      if (watchdog.timedOut) {
        const reason = watchdog.reason || "codex app-server timed out";
        throw bridgeTimeoutError(reason, reason.includes(" idle timed out ") ? "idle" : "total");
      }
      if (!completed) {
        const error = new Error(`codex app-server ended before turn completed: ${client.stderrText().slice(-2000)}`);
        if (liveState.failure?.recoverable) error.codexFailure = liveState.failure;
        throw error;
      }
      if (stoppedJobs.has(messageId) || stoppedJobs.has(activeJob.rootMessageId)) {
        throw new Error("codex job stopped by user");
      }

      const durationMs = Date.now() - startedAt;
      const finalText = resultTextFromState(liveState);
      if (!finalText) {
        const context = {
          messageId,
          sessionId: session.id,
          threadId,
          turnId,
          durationMs,
          tokens: tokenStringFromState(liveState),
        };
        log("WARN", "codex app-server completed without assistant output", context);
        throw emptyCompletionError(context);
      }
      ensureRunDone(liveState, finalText);
      liveState.meta.durationMs = durationMs;
      if (consumedProviderHandoff?.sourceNativeId && deps.archiveAfterHandoff) {
        try {
          await deps.archiveAfterHandoff(client, session, consumedProviderHandoff);
        } catch (error) {
          log("WARN", "previous thread archive deferred", { threadId, code: error?.code || "unavailable" });
        }
      }
      scheduleAppServerThreadMaintenance(threadId, "turn/completed");
      if (state) {
        await flushState();
      }
      return {
        text: finalText || resultTextFromState(liveState) || "(Codex 没有返回内容)",
        durationMs,
        tokens: tokenStringFromState(liveState),
        mode: "app-server",
        threadId,
        threadResumeMs: threadReadyAt - initializedAt,
      };
    } catch (error) {
      discardClient = true;
      error.nativeTurnSubmitted = Boolean(activeJob.turnRequestSubmitted);
      if (!activeJob.turnId && typeof error.code === 'number' && error.method === 'turn/start') {
        const pending = session.pendingNativeInputs?.find(input => input.messageId === inputId);
        if (pending) pending.state = 'received';
        saveSessions();
      }
      if (stoppedJobs.has(messageId) || stoppedJobs.has(activeJob.rootMessageId)) {
        markRunInterrupted(liveState);
      } else {
        const failure = classifyCodexFailure(error);
        if (failure.kind === "empty_completion") {
          liveState.terminal = "running";
          liveState.footer = "thinking";
          liveState.failure = failure;
          liveState.errorMsg = failureDetailText(failure).slice(0, 1500);
          updateSessionFailure(liveState.session, failure);
        } else if (
          !options.crossProviderHistoryFallbackAttempt
          && !liveState.blocks.some((block) => block.kind === "tool")
          && (failure.kind === "cross_provider_history_incompatible" || isCrossProviderHistoryIncompatibleError(error))
          && session.codexThreadId
        ) {
          const brokenThreadId = session.codexThreadId;
          const currentSettings = effectiveSessionSettings(session);
          let handoff = consumedProviderHandoff || normalizePendingProviderHandoff(session.pendingProviderHandoff);
          if (!handoff) {
            const fallbackTurns = (Array.isArray(session.messages) ? session.messages.length : 0) < 2
              ? await loadCodexFallbackTurns(brokenThreadId)
              : [];
            handoff = buildCrossProviderHandoff({
              messages: session.messages,
              initialGoal: session.initialGoal,
              fallbackTurns,
              fromProvider: session.codexThreadProvider || 'previous',
              fromAccount: session.codexThreadAccount || '',
              toProvider: currentSettings.provider || 'openai',
              toAccount: currentSettings.accountAlias || '',
              sourceNativeId: '',
            });
          }
          const lineage = [...(session.codexThreadLineage || [])];
          if (!lineage.some((item) => item.threadId === brokenThreadId)) {
            lineage.push({
              threadId: brokenThreadId,
              provider: session.codexThreadProvider || '',
              account: session.codexThreadAccount || '',
              fromThreadId: '',
              at: Date.now(),
            });
          }
          session.codexThreadLineage = lineage;
          resetThreadUsage(session);
          session.codexThreadId = '';
          session.codexThreadProvider = '';
          session.codexThreadAccount = '';
          session.codexThreadTransition = null;
          session.pendingProviderHandoff = handoff;
          saveSessions();
          markRunRecovering(liveState, failure, 1);
          if (state) await flushState();
          log("WARN", "retrying codex app-server on clean thread after cross-provider history incompatibility", {
            messageId,
            sessionId: session.id,
            brokenThreadId,
            provider: currentSettings.provider || "",
            accountAlias: currentSettings.accountAlias || "",
            detail: failure.detail.slice(0, 1000),
          });
          await lease.release({ discard: true, reason: "cross-provider-history-fallback" });
          return await runCodexAppServer(event, session, liveState, onState, {
            ...options,
            crossProviderHistoryFallbackAttempt: true,
            rootMessageId: activeJob.rootMessageId,
          });
        } else if (shouldRetryWithoutServiceTier(failure, serviceTierPlan, { ...options, hasExecutedTools: liveState.blocks.some(block => block.kind === "tool") })) {
          const fallbackFailure = serviceTierFallbackFailure(failure, serviceTierPlan);
          markRunRecovering(liveState, fallbackFailure, 1);
          if (state) await flushState();
          log("WARN", "retrying codex app-server turn without service_tier", {
            messageId,
            sessionId: session.id,
            provider: effectiveSessionSettings(session).provider || "",
            requestedServiceTier: serviceTierPlan?.requestedServiceTier || "",
            serviceTierPolicy: serviceTierPlan?.policy || "",
            kind: failure.kind,
            detail: failure.detail.slice(0, 1000),
          });
          await lease.release({ discard: true, reason: "service-tier-fallback" });
          return await runCodexAppServer(event, session, liveState, onState, {
            ...options,
            disableServiceTier: true,
            serviceTierFallbackAttempt: true,
            rootMessageId: activeJob.rootMessageId,
          });
        } else if (shouldRecoverCodexRun(failure, recoveryAttempt)) {
          stats.recovered += 1;
          markRunRecovering(liveState, failure, recoveryAttempt + 1);
          if (state) await flushState();
          log("WARN", "attempting codex stream recovery", {
            messageId,
            sessionId: session.id,
            attempt: recoveryAttempt + 1,
            kind: failure.kind,
            detail: failure.detail.slice(0, 1000),
          });
          await lease.release({ discard: true, reason: "stream-recovery" });
          const recoveryEvent = recoveryEventFromFailure(event, liveState, failure, recoveryAttempt + 1);
          return await runCodexAppServer(recoveryEvent, session, liveState, onState, {
            recoveryAttempt: recoveryAttempt + 1,
            rootMessageId: activeJob.rootMessageId,
          });
        }
        markRunError(liveState, error);
      }
      if (state) {
        await flushState();
      }
      throw error;
    } finally {
      watchdog.clear();
      const job = activeCodexJobs.get(chatId);
      if (job?.pid === client.child?.pid) activeCodexJobs.delete(chatId);
      await lease.release({
        discard: discardClient || client.closed,
        reason: discardClient ? "turn-failed" : "turn-completed",
      });
      finishJob();
    }
  }

  function appServerNotificationThreadId(message) {
    return String(
      message?.params?.threadId
        || message?.params?.thread?.id
        || message?.params?.turn?.threadId
        || message?.params?.item?.threadId
        || "",
    );
  }

  function appServerNotificationTurnId(message) {
    return String(
      message?.params?.turnId
        || message?.params?.turn?.id
        || message?.params?.item?.turnId
        || "",
    );
  }

  function appServerNotificationMatchesRun(message, threadId, turnId) {
    const actualThreadId = appServerNotificationThreadId(message);
    const actualTurnId = appServerNotificationTurnId(message);
    if (actualThreadId && threadId && actualThreadId !== threadId) return false;
    if (actualTurnId && turnId && actualTurnId !== turnId) return false;
    return true;
  }

  function syncWarmSessionStamp(chatId, session) {
    if (CONFIG.engine === 'antigravity') return antigravityBridge?.syncWarmSessionStamp?.(chatId, session) || false;
    if (CONFIG.engine === 'claude') return claudeBridge?.syncWarmSessionStamp?.(chatId, session) || false;
    return false;
  }

  async function runCodex(event, session, state = null, onState = null, options = {}) {
    if (CONFIG.engine === 'antigravity') return antigravityBridge.run(event, session, state, onState, undefined, options);
    if (CONFIG.engine === 'claude') return claudeBridge.run(event, session, state, onState, undefined, options);
    await providerSwitcher.recover(session);
    const inputId = event.retryOriginalMessageId || event.message_id || event.id;
    receiveNativeInput(session, inputId, userTextFromContent(event.content, event.message_type || event.msg_type), event.attachments || []);
    saveSessions();
    const selectedAccount = effectiveSessionSettings(session).accountAlias;
    if (selectedAccount || CONFIG.runMode === "app-server" || CONFIG.runMode === "auto") {
      try {
        return await runCodexAppServer(event, session, state, onState);
      } catch (error) {
        const failure = classifyCodexFailure(error);
        // A rejected login or incomplete fork cannot accept this request.
        // Never silently attach it to the next unrelated message.
        // An explicit turn/start RPC rejection also returns the input to 'received'.
        // A transport timeout stays 'submitting' because acceptance is unknown.
        if (["auth", "fork_history_missing"].includes(failure.kind) && session.pendingNativeInputs?.some(input =>
          input.messageId === inputId && input.state === 'received')) {
          acknowledgeNativeInput(session, inputId);
          saveSessions();
        }
        const canFallback = !selectedAccount && CONFIG.runMode === "auto" && !session.codexThreadId && !error.nativeTurnSubmitted && failure.kind === "app_server";
        if (!canFallback) throw error;
        if (["auth", "quota", "rate_limit", "user_stop"].includes(failure.kind)) throw error;
        log("WARN", "app-server mode failed; falling back to codex exec", {
          messageId: event.message_id || event.id,
          sessionId: session.id,
          kind: failure.kind,
          error: errorText(error).slice(0, 1500),
        });
        if (state?.terminal === "running") {
          state.blocks.push({
            kind: "tool",
            tool: {
              id: crypto.randomUUID(),
              name: "app_server_fallback",
              input: "codex app-server",
              output: errorText(error).slice(0, 1200),
              status: "error",
            },
          });
          state.footer = "thinking";
          await onState?.(state);
        }
      }
    }

    const chatId = event.chat_id;
    const messageId = event.message_id || event.id || crypto.randomUUID();
    const outFile = path.join(outputDir, `${Date.now()}-${safeFilePart(messageId)}.txt`);
    const prompt = buildPrompt(event, session);
    const settings = assertReasoningSupported(effectiveSessionSettings(session));
    const serviceTierPlan = serviceTierPlanForExecSettings(settings);
    const serviceTier = serviceTierPlan.serviceTier;

    const args = [
      "exec",
      "-C",
      CONFIG.workspace,
      "--skip-git-repo-check",
      "--sandbox",
      CONFIG.codexSandbox,
      "-c",
      "approval_policy=\"never\"",
      "--json",
      "--output-last-message",
      outFile,
    ];
    if (settings.model) args.push("-m", settings.model);
    if (settings.provider) args.push("-c", `model_provider="${settings.provider}"`);
    if (settings.reasoning) args.push("-c", `model_reasoning_effort="${settings.reasoning}"`);
    if (serviceTier) args.push("-c", `service_tier="${serviceTier}"`);
    const { inlineImages } = partitionVisionAttachments(event.attachments);
    for (const { attachment } of inlineImages) {
      args.push("--image", attachment.path);
    }
    if (CONFIG.disableMcp) args.push("-c", "mcp_servers={}");
    else args.push(...codexCloakBrowserArgs(codexProviderConfig.readCodexConfigText(), CONFIG, process.env));
    args.push("--");
    // codex exec accepts the complete UTF-8 prompt via stdin. Do not put it
    // in argv, or substitute instructions asking the model to open a file.
    args.push("-");

    const startedAt = Date.now();
    log("INFO", "starting codex", {
      messageId,
      sessionId: session.id,
      outFile,
      model: settings.model || "",
      provider: settings.provider || "",
      reasoning: settings.reasoning || "",
      serviceTier,
      requestedServiceTier: settings.serviceTier || "",
      serviceTierPolicy: serviceTierPlan.policy,
      serviceTierAutoFallback: Boolean(serviceTierPlan.autoFallback),
      timeoutMs: CONFIG.codexTimeoutMs,
      idleTimeoutMs: CONFIG.codexIdleTimeoutMs,
      disableMcp: CONFIG.disableMcp,
    });

    const finalArgs = [...CONFIG.codexCli.argsPrefix, ...args];
    markNativeInputSubmitting(session, inputId);
    saveSessions();
    const child = spawn(CONFIG.codexCli.command, finalArgs, {
      cwd: CONFIG.workspace,
      env: {
        ...process.env,
        CODEX_FEISHU_BRIDGE: "1",
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let inputError, spawnError;
    child.once("error", error => { spawnError = error; });
    child.stdin.on("error", error => { inputError = error; });
    const closePromise = new Promise(resolve => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    if (state) state.inputStage = "sending";
    child.stdin.end(prompt, "utf8");

    activeChildren.set(child.pid, { child, label: `${CONFIG.codexCli.command} ${finalArgs.join(" ")}` });
    activeCodexJobs.set(chatId, {
      pid: child.pid,
      messageId,
      startedAt,
      sessionId: session.id,
      mode: "exec",
      clearGeneration: 0,
      pendingSteerEntries: [],
      steerInFlight: null,
    });

    let timedOut = false;
    let timeoutReason = "";
    let stdoutRaw = "";
    const stderrChunks = [];
    const watchdog = createRunWatchdog("codex exec", (reason) => {
      timedOut = true;
      timeoutReason = reason;
      terminateProcessTree(child.pid, false);
      setTimeout(() => terminateProcessTree(child.pid, true), 5000).unref?.();
    });

    child.stderr.on("data", (chunk) => {
      watchdog.touch();
      stderrChunks.push(chunk);
    });

    const flushState = async () => {
      if (state && onState) await onState(state);
    };

    if (state) {
      markRunPhase(state, "model_thinking", { connection: "connected" });
      await flushState();
    }

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const streamPromise = (async () => {
      for await (const line of rl) {
        watchdog.touch();
        stdoutRaw += `${line}\n`;
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (state && parsed.type === "turn.started") state.inputStage = "accepted";
        if (state && reduceCodexJsonEvent(state, parsed)) {
          await flushState();
        }
      }
    })();

    let closeResult;
    try {
      closeResult = await closePromise;
      await streamPromise.catch(() => {});
    } finally {
      watchdog.clear();
      rl.close();
      activeChildren.delete(child.pid);
      const job = activeCodexJobs.get(chatId);
      if (job?.pid === child.pid) activeCodexJobs.delete(chatId);
    }

    if (spawnError) throw spawnError;
    if (inputError && !timedOut && closeResult.code === 0) throw inputError;
    let finalText = "";
    try {
      finalText = fs.readFileSync(outFile, "utf8").trim();
    } catch {
      finalText = "";
    }

    if (timedOut) {
      const reason = timeoutReason || "codex exec timed out";
      const timeoutError = bridgeTimeoutError(reason, reason.includes(" idle timed out ") ? "idle" : "total");
      if (state) {
        markRunError(state, timeoutError);
        await flushState();
      }
      throw timeoutError;
    }
    if (closeResult.code !== 0) {
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      const tail = (stderr || stdoutRaw || "").slice(-3000);
      if (state) {
        if (stoppedJobs.has(messageId)) {
          markRunInterrupted(state);
        } else {
          markRunError(state, `codex exec failed (${closeResult.code}): ${tail}`);
        }
        await flushState();
      }
      throw new Error(`codex exec failed (${closeResult.code}): ${tail}`);
    }

    const durationMs = Date.now() - startedAt;
    const tokens = state?.meta?.inputTokens !== undefined || state?.meta?.outputTokens !== undefined
      ? `${state.meta.inputTokens || 0}↑ ${state.meta.outputTokens || 0}↓`
      : parseTokens(stdoutRaw);
    if (state) {
      ensureRunDone(state, finalText);
      state.meta.durationMs = durationMs;
      await flushState();
    }
    acknowledgeNativeInput(session, inputId);
    if (session.pendingProviderHandoff) session.pendingProviderHandoff = null;
    saveSessions();
    await syncCodexSidebarThread({ event, session, outFile, stdoutRaw });
    return {
      text: finalText || extractFinalTextFromJsonl(stdoutRaw) || "(Codex 没有返回内容)",
      durationMs,
      tokens,
    };
  }

  function extractFinalTextFromJsonl(stdout) {
    let text = "";
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed?.type === "item.completed" && parsed.item?.type === "agent_message" && typeof parsed.item.text === "string") {
          text = parsed.item.text;
        }
      } catch {}
    }
    return text.trim();
  }

  return {
    startAppServerClient,
    askSide,
    forkCodexSession,
    runtimeOptionsForSession,
    assertDefaultValuesUnchanged,
    prepareProviderBinding,
    sourceThreadIsBusy,
    normalizeSessionIdentity,
    resultTextFromState,
    tokenStringFromState,
    initializeAppServerClient,
    synchronizeAppServerAccount,
    observeAppServerSessionEvent,
    waitForAppServerNotification,
    createRunWatchdog,
    compactAppServerThread,
    withAppServerThread,
    getAppServerGoal,
    setAppServerGoal,
    clearAppServerGoal,
    applyGoalRunNativeState,
    getGoalRunNativeState,
    activeGoalRunForChat,
    refreshGoalRunForNativeState,
    goalStatusIsTerminal,
    goalStatusIsActive,
    goalRunTerminal,
    previewGoalFromPatch,
    setRunGoalState,
    settleGoalRunReady,
    nativeGoalRunFinalText,
    nativeGoalRunHeading,
    nativeGoalRunResultMarkdown,
    goalRunFinalText,
    goalRunResultMarkdown,
    openGoalRunCard,
    startGoalRun,
    updateGoalRunGoal,
    clearGoalRun,
    queueGoalSteer,
    maybeRouteMessageToGoal,
    flushGoalSteers,
    submitGoalSteer,
    isActiveTurnRaceError,
    runGoalLoop,
    withConfigClient,
    resolveCodexCliVersion,
    prewarmAppServerPool,
    writeCodexConfigValue,
    listCodexModels,
    listCurrentProviderModels,
    normalizeProviderModels,
    testCurrentProviderModel,
    assertCurrentProviderModelAvailable,
    startOrResumeAppServerThread,
    runCodexAppServer,
    appServerNotificationThreadId,
    appServerNotificationTurnId,
    appServerNotificationMatchesRun,
    runCodex,
    syncWarmSessionStamp,
    extractFinalTextFromJsonl,
  };
}
