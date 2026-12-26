import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fromCliMessage } from "../feishu/message-content.mjs";
import { buildLarkCliEnv } from "../config/env.mjs";
import {
  deliveryKey,
  eventIdOf,
  isRecallEvent,
  messageIdOf,
} from "../feishu/events.mjs";
import { escalateChild, waitForActiveChildrenShutdown } from "./process-runner.mjs";
import { isFeatureEventKey, needsGracefulStop } from "./features.mjs";

// Resolves true when the child closes, false after timeoutMs.
function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
    child.once("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

// The supervisor's disk snapshot can be out of date by the time we see the
// request. Recheck inside the event loop immediately before entering shutdown.
export function canStopForUpgrade(deps, request) {
  return request === 'upgrade-if-idle:' + process.pid && Boolean(deps.eventDispatcher && deps.activeCodexJobs
    && deps.activeGoalRuns && deps.activeRuns?.runs && deps.sessions?.chats) && !hasUnfinishedWork(deps);
}

function hasUnfinishedWork(deps) {
  return Boolean(deps.eventDispatcher?.activeJobs || deps.eventDispatcher?.pendingCount
    || deps.eventDispatcher?.independentJobs || deps.chatCommandQueue?.pendingChats?.()
    || deps.activeCodexJobs?.size || deps.activeGoalRuns?.size
    || Object.values(deps.activeRuns?.runs || {}).some(run => run != null)
    || Object.keys(deps.sessions?.chats || {}).some(id =>
      deps.antigravityBridge?.hasBackground(id) || deps.claudeBridge?.hasBackground(id)));
}

// Both watches already have a polling path. A missing/replaced directory
// can fail asynchronously, after fs.watch has returned successfully.
export function superviseWatcher(watcher, callbacks, log, label) {
  const close = () => {
    callbacks.delete(close);
    try { watcher.close(); } catch {}
  };
  watcher.on("error", error => {
    close();
    log("WARN", "watcher failed; using existing poller", { label, code: error?.code });
  });
  callbacks.add(close);
}

export function createBridgeLifecycle(deps = {}, options = {}) {
  const {
    CONFIG,
    log,
    pidPath,
    stopPath,
    codexGlobalStatePath,
    desktopCodexGlobalStatePath,
    shouldMirrorDesktopCodexHome,
    rememberEvent,
    releaseSingleInstanceLock,
    shutdownCallbacks,
    activeChildren,
    terminateProcessTree,
    MIN_SIDEBAR_RECONCILE_INTERVAL_MS,
    codexReasoningLabel,
    eventReplayGuard,
    eventDispatcher,
  } = deps;

  const scheduleSidebarReconcile = (...args) => deps.scheduleSidebarReconcile(...args);

  let shuttingDown = false;

  function startConsumer() {
    log("INFO", "starting bridge", {
      workspace: CONFIG.workspace,
      codexHome: CONFIG.codexHome,
      desktopCodexHome: CONFIG.desktopCodexHome || "",
      eventKeys: CONFIG.eventKeys,
      larkProfile: CONFIG.larkProfile || "default",
      larkCli: toolLabel(CONFIG.larkCli),
      codexCli: toolLabel(CONFIG.codexCli),
      runMode: CONFIG.runMode,
      sandbox: CONFIG.codexSandbox,
      reasoning: codexReasoningLabel,
      codexTimeoutMs: CONFIG.codexTimeoutMs,
      codexIdleTimeoutMs: CONFIG.codexIdleTimeoutMs,
      appServerIdleTtlMs: CONFIG.appServerIdleTtlMs,
      appServerPoolSize: CONFIG.appServerPoolSize === Infinity ? "unlimited" : CONFIG.appServerPoolSize,
      listLimit: CONFIG.listLimit,
      disableMcp: CONFIG.disableMcp,
      maxConcurrent: CONFIG.maxConcurrent === Infinity ? "unlimited" : CONFIG.maxConcurrent,
      cardMode: CONFIG.useCards,
      cardThrottleMs: CONFIG.cardThrottleMs,
      debugCards: CONFIG.debugCards,
      showFinalSteps: CONFIG.showFinalSteps,
      maxRunningToolDetails: CONFIG.maxRunningToolDetails,
      larkDataFileThreshold: CONFIG.larkDataFileThreshold,
      replyToMessage: CONFIG.replyToMessage,
      replyInThread: CONFIG.useThreadReply,
      eventReplayGraceMs: CONFIG.eventReplayGraceMs,
      sidebarReconcileIntervalMs: CONFIG.sidebarReconcileIntervalMs,
    });

    startSidebarReconciler();
    for (const eventKey of CONFIG.eventKeys) startEventConsumer(eventKey);

    const checkStopFile = () => {
      if (shuttingDown) return;
      if (fs.existsSync(stopPath)) {
        let request;
        try {
          request = fs.readFileSync(stopPath, "utf8").trim();
          fs.rmSync(stopPath, { force: true });
        } catch { return; }
        if (request.startsWith("upgrade-if-idle:") && !canStopForUpgrade(deps, request)) {
          log("WARN", "declined upgrade stop: busy or different Bridge process");
          return;
        }
        log("INFO", "stop file detected");
        shutdown(0);
      }
    };
    const stopTimer = setInterval(checkStopFile, 1000);
    stopTimer.unref?.();
    shutdownCallbacks.add(() => clearInterval(stopTimer));
    try {
      const stopDir = path.dirname(stopPath);
      if (fs.existsSync(stopDir)) {
        const stopWatcher = fs.watch(stopDir, { persistent: false }, (_eventType, filename) => {
          if (!filename || String(filename) === path.basename(stopPath)) checkStopFile();
        });
        superviseWatcher(stopWatcher, shutdownCallbacks, log, "stop");
      }
    } catch {}
  }

  function startSidebarReconciler() {
    if (CONFIG.engine !== "codex" || !CONFIG.syncSidebar) return;
    scheduleSidebarReconcile("startup", 0);

    const intervalMs = Math.max(
      MIN_SIDEBAR_RECONCILE_INTERVAL_MS,
      Number(CONFIG.sidebarReconcileIntervalMs || 0),
    );
    if (intervalMs > 0) {
      const timer = setInterval(() => {
        scheduleSidebarReconcile("interval", 1000);
      }, intervalMs);
      timer.unref?.();
      shutdownCallbacks.add(() => clearInterval(timer));
    }

    watchCodexGlobalStateForSidebarReconcile(codexGlobalStatePath, "codex-home");
    if (shouldMirrorDesktopCodexHome) {
      watchCodexGlobalStateForSidebarReconcile(desktopCodexGlobalStatePath, "desktop-codex-home");
    }
  }

  function watchCodexGlobalStateForSidebarReconcile(globalStatePath, label) {
    if (!globalStatePath || !fs.existsSync(path.dirname(globalStatePath))) return;
    try {
      const watcher = fs.watch(globalStatePath, { persistent: false }, () => {
        scheduleSidebarReconcile(`global-state/${label}`, 500);
      });
      superviseWatcher(watcher, shutdownCallbacks, log, label);
    } catch (error) {
      log("WARN", "codex global state watcher unavailable", {
        label,
        globalStatePath,
        error: String(error?.stack || error),
      });
    }
  }

  const BENIGN_EVENT_CONSUMER_LINE_RE = /^\[event\]\s+(?:consuming as\b|listening for events\b|to stop gracefully:|local bus not found\b|remote connection check:\s*online_instance_cnt=0\b|started bus daemon\b|attached to\b|connected to\b|reusing\b)/i;
  const REMOTE_BUS_CONFLICT_RE = /another event bus is already connected|remote event connection\(s\) detected/i;

  function startEventConsumer(eventKey, attempt = 0) {
    if (shuttingDown) return;
    const spawnImpl = options.spawnProcess || spawn;
    const backoffBaseMs = Math.max(50, Number(options.optionalConsumerBackoffBaseMs ?? 2000));
    const healthyResetMs = Math.max(100, Number(options.optionalConsumerHealthyMs ?? 60_000));
    const primaryConflictBaseMs = Math.max(50, Number(options.primaryBusConflictBackoffBaseMs ?? 5000));
    const primaryConflictMaxRetries = Math.max(0, Number(options.primaryBusConflictMaxRetries ?? 3));
    const eventArgs = [...CONFIG.larkCli.argsPrefix, "event", "consume", eventKey, "--as", "bot"];
    const child = spawnImpl(CONFIG.larkCli.command, eventArgs, {
      cwd: CONFIG.workspace,
      env: buildLarkCliEnv(CONFIG.larkProfileHome, process.env),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const startedAt = Date.now();
    if (child.pid) {
      activeChildren.set(child.pid, { child, label: `${CONFIG.larkCli.command} ${eventArgs.join(" ")}` });
    }

    const stopChild = async () => {
      try {
        child.stdin?.end();
      } catch {}
      if (needsGracefulStop(eventKey)) await waitForChildClose(child, 4000);
      try {
        child.kill("SIGTERM");
      } catch {}
      escalateChild(child, terminateProcessTree);
    };
    shutdownCallbacks.add(stopChild);

    const stdoutRl = readline.createInterface({ input: child.stdout });
    stdoutRl.on("line", (line) => {
      if (shuttingDown) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const received = JSON.parse(trimmed);
        const event = eventKey === "im.message.receive_v1" ? fromCliMessage(received) : received;
        const replay = eventReplayGuard.inspect(event);
        if (replay.stale && !isRecallEvent(event)) {
          const messageId = messageIdOf(event);
          const dedupeId = deliveryKey(event, eventKey, messageId);
          if (dedupeId) rememberEvent(dedupeId, messageId);
          log("INFO", "stale startup replay ignored", {
            eventKey,
            eventId: eventIdOf(event),
            messageId,
            eventTimestampMs: replay.timestampMs,
            cutoffMs: replay.cutoffMs,
            ageMs: replay.ageMs,
          });
          return;
        }
        if (!isRecallEvent(event)) {
          const messageId = messageIdOf(event);
          const dedupeId = deliveryKey(event, eventKey, messageId);
          if (dedupeId) {
            const legacyId = eventKey === "im.message.receive_v1" ? eventIdOf(event) || messageId : "";
            if (rememberEvent(dedupeId, messageId, legacyId)) {
              log("INFO", "duplicate event ignored before enqueue", { eventKey, dedupeId, messageId });
              return;
            }
            event._alreadyRemembered = true;
          }
        }
        if (isFeatureEventKey(eventKey)) {
          if (typeof deps.routeSideEvent === "function") deps.routeSideEvent(eventKey, event);
          else log("WARN", "feature event dropped: no side-event router", { eventKey });
          return;
        }
        eventDispatcher.enqueue(event);
      } catch (error) {
        log("WARN", error instanceof SyntaxError ? "failed to parse event line" : "event intake failed", { eventKey, error: String(error) });
      }
    });

    let sawRemoteBusConflict = false;
    let connected = false;
    let lostNetwork = false;
    const stderrRl = readline.createInterface({ input: child.stderr });
    stderrRl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (REMOTE_BUS_CONFLICT_RE.test(trimmed)) sawRemoteBusConflict = true;
      if (/ENOTFOUND|ECONNRESET|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|no such host|network is unreachable|i\/o timeout|unexpected EOF|connection reset|proxyconnect|websocket.*(?:disconnect|1006)/i.test(trimmed)) lostNetwork = true;
      if (trimmed.includes("[event] ready")) {
        connected = true;
        log("INFO", "event consumer ready", { eventKey, line: trimmed });
      } else if (trimmed.includes("[event] exited")) {
        log("INFO", "event consumer exited", { eventKey, line: trimmed });
      } else if (BENIGN_EVENT_CONSUMER_LINE_RE.test(trimmed)) {
        log("INFO", "event consumer info", { eventKey, line: trimmed });
      } else {
        log("WARN", "event consumer stderr", { eventKey, line: trimmed });
      }
    });

    const isPrimaryEventKey = eventKey === "im.message.receive_v1" || (Array.isArray(CONFIG.eventKeys) && CONFIG.eventKeys.length <= 1);
    let restartScheduled = false;
    const scheduleConsumerRestart = (baseMs, nextAttempt) => {
      if (shuttingDown || restartScheduled) return;
      restartScheduled = true;
      const delayMs = Math.min(60_000, baseMs * (2 ** Math.min(nextAttempt, 5)));
      let timer = null;
      const cancelTimer = () => {
        if (timer) clearTimeout(timer);
        timer = null;
      };
      shutdownCallbacks.add(cancelTimer);
      timer = setTimeout(() => {
        timer = null;
        shutdownCallbacks.delete(cancelTimer);
        if (!shuttingDown) startEventConsumer(eventKey, nextAttempt + 1);
      }, delayMs);
      // A lost primary listener can be the last referenced event-loop handle.
      if (!isPrimaryEventKey) timer.unref?.();
      return delayMs;
    };
    const scheduleOptionalRestart = () => {
      const nextAttempt = (Date.now() - startedAt) >= healthyResetMs ? 0 : attempt;
      scheduleConsumerRestart(backoffBaseMs, nextAttempt);
    };

    // Network loss belongs to the subscription. Restart that listener only,
    // leaving accepted CLI work, the send queue and pending approvals alone.
    let failedSpawn = false;
    const primaryLoss = (code, retryable) => {
      if (shuttingDown || restartScheduled) return;
      const nextAttempt = (Date.now() - startedAt) >= healthyResetMs ? 0 : attempt;
      const busy = hasUnfinishedWork(deps);
      if (sawRemoteBusConflict && nextAttempt < primaryConflictMaxRetries) {
        const delayMs = scheduleConsumerRestart(primaryConflictBaseMs, nextAttempt);
        log("WARN", "primary event consumer hit remote bus conflict; retrying", {
          eventKey, code, attempt: nextAttempt + 1, maxRetries: primaryConflictMaxRetries, delayMs,
        });
        return;
      }
      if (!sawRemoteBusConflict && (busy || retryable)) {
        const delayMs = scheduleConsumerRestart(backoffBaseMs, nextAttempt);
        log("WARN", "primary event consumer disconnected; reconnecting listener", {
          eventKey, code, busy, attempt: nextAttempt + 1, delayMs,
        });
        return;
      }
      log("ERROR", "event consumer stopped unexpectedly", { eventKey, code, busy });
      if (!busy) return void shutdown(code || 1);
      // A competing consumer requires manual intervention after the bounded
      // retries. Do not terminate an accepted native task to release the bus.
      const waitIdle = setInterval(() => {
        if (hasUnfinishedWork(deps) || shuttingDown) return;
        cancel();
        void shutdown(code || 1);
      }, 1000);
      const cancel = () => { clearInterval(waitIdle); shutdownCallbacks.delete(cancel); };
      shutdownCallbacks.add(cancel);
    };

    child.on("error", (error) => {
      if (child.pid && child.exitCode == null && child.signalCode == null) {
        log("WARN", "event consumer process error; waiting for close", { eventKey, code: error.code });
        return;
      }
      failedSpawn = true;
      if (child.pid) activeChildren.delete(child.pid);
      shutdownCallbacks.delete(stopChild);
      if (isPrimaryEventKey) {
        log("ERROR", "event consumer spawn failed", { eventKey, error: String(error.stack || error) });
        primaryLoss(1, false);
      } else {
        log("WARN", "optional event consumer spawn failed; continuing with primary consumer", { eventKey, error: String(error.message || error) });
        scheduleOptionalRestart();
      }
    });

    child.on("close", (code) => {
      if (child.pid) activeChildren.delete(child.pid);
      shutdownCallbacks.delete(stopChild);
      if (!shuttingDown && !failedSpawn) {
        if (isPrimaryEventKey) {
          primaryLoss(code, connected || lostNetwork);
        } else {
          log("WARN", "optional event consumer exited; continuing with primary consumer", { eventKey, code });
          scheduleOptionalRestart();
        }
      }
    });
  }

  function toolLabel(tool) {
    return [tool.command, ...tool.argsPrefix].join(" ");
  }

  async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("INFO", "shutting down bridge", { code });
    await Promise.allSettled([...shutdownCallbacks].map((callback) => Promise.resolve().then(() => callback())));
    await waitForActiveChildrenShutdown({
      activeChildren,
      terminate: terminateProcessTree,
      totalTimeoutMs: 5000,
      escalateMs: 2500,
      pollMs: 100,
      log,
    });
    try {
      if (fs.existsSync(pidPath) && fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)) {
        fs.rmSync(pidPath, { force: true });
      }
    } catch {}
    try {
      fs.rmSync(stopPath, { force: true });
    } catch {}
    releaseSingleInstanceLock();
    process.exit(code);
  }

  return {
    startConsumer,
    startSidebarReconciler,
    watchCodexGlobalStateForSidebarReconcile,
    startEventConsumer,
    toolLabel,
    shutdown,
    isShuttingDown: () => shuttingDown,
  };
}
