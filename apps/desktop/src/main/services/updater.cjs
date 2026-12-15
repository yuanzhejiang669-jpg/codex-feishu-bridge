const { buildInstallPlan } = require("./update-policy.cjs");

function createUpdaterService(options) {
  const supported = options.supported === true;
  const updater = options.updater;
  const checkDelayMs = Math.max(0, Number(options.checkDelayMs ?? 10_000));
  const checkIntervalMs = Math.max(60_000, Number(options.checkIntervalMs ?? 4 * 60 * 60_000));
  let timer = null;
  let interval = null;
  let installation = null;
  let state = {
    supported,
    status: supported ? "idle" : "unsupported",
    unsupportedReason: supported ? "" : String(options.unsupportedReason || "当前环境不支持客户端内更新"),
    currentVersion: String(options.currentVersion || ""),
    latestVersion: "",
    progress: 0,
    error: "",
    activeBots: [],
  };

  function publish(patch) {
    state = { ...state, ...patch };
    options.onState?.({ ...state });
    return { ...state };
  }

  function snapshot() {
    return { ...state, activeBots: [...(state.activeBots || [])] };
  }

  async function check() {
    if (!supported) return snapshot();
    if (installation || ["checking", "downloading", "installing"].includes(state.status)) return snapshot();
    publish({ status: "checking", error: "", activeBots: [] });
    try {
      await updater.checkForUpdates();
    } catch (error) {
      publish({ status: "error", error: String(error?.message || error) });
    }
    return snapshot();
  }

  // electron-updater reports some launch failures via "error" without throwing.
  // Keep the transaction until exit, even after quitAndInstall has returned.
  function failInstall(attempt, error) {
    if (attempt.failure) return attempt.failure;
    attempt.error = error;
    attempt.failure = Promise.resolve().then(async () => {
      let message = String(error?.message || error);
      try {
        await attempt.transaction?.rollback?.();
      } catch (recoveryError) {
        message += "。恢复异常：" + String(recoveryError?.message || recoveryError);
      } finally {
        if (installation === attempt) installation = null;
        publish({ status: "downloaded", error: message, activeBots: [] });
      }
    });
    return attempt.failure;
  }

  async function install() {
    if (!supported) throw new Error(state.unsupportedReason);
    if (installation || state.status === "installing") return snapshot();
    if (!["downloaded", "blocked"].includes(state.status)) throw new Error("更新尚未下载完成");
    const attempt = { version: state.latestVersion };
    installation = attempt;
    try {
      const plan = buildInstallPlan(await options.inspectBots());
      if (attempt.error) throw attempt.error;
      if (!plan.allowed) {
        installation = null;
        return publish({ status: "blocked", activeBots: plan.activeBots, error: "请等待活动任务结束后再安装" });
      }
      publish({ status: "installing", progress: 100, error: "", activeBots: [] });
      attempt.transaction = await options.prepareInstall(plan.restartNames, attempt.version, plan.identities);
      await new Promise(resolve => setImmediate(resolve));
      if (attempt.error) throw attempt.error;
      attempt.launching = true;
      const started = await updater.quitAndInstall(true, true);
      if (attempt.error) throw attempt.error;
      if (started === false) throw new Error("安装器未启动");
      return snapshot();
    } catch (error) {
      await failInstall(attempt, error);
      if (state.error && state.error !== String(error?.message || error)) throw Error(state.error, { cause: error });
      throw error;
    }
  }

  function start() {
    if (!supported || timer || interval) return;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.on("checking-for-update", () => publish({ status: "checking", error: "" }));
    updater.on("update-available", (info) => publish({
      status: "available",
      latestVersion: String(info?.version || ""),
      releaseNotes: typeof info?.releaseNotes === "string" ? info.releaseNotes : "",
      error: "",
    }));
    updater.on("download-progress", (progress) => publish({
      status: "downloading",
      progress: Math.max(0, Math.min(100, Number(progress?.percent || 0))),
    }));
    updater.on("update-downloaded", (info) => publish({
      status: "downloaded",
      latestVersion: String(info?.version || state.latestVersion || ""),
      progress: 100,
      error: "",
    }));
    updater.on("update-not-available", (info) => publish({
      status: "not-available",
      latestVersion: String(info?.version || state.currentVersion || ""),
      progress: 0,
      error: "",
    }));
    updater.on("error", (error) => {
      if (installation) {
        installation.error ||= error;
        if (installation.launching) void failInstall(installation, installation.error);
        return;
      }
      publish({ status: "error", error: String(error?.message || error) });
    });
    timer = setTimeout(() => {
      timer = null;
      void check();
    }, checkDelayMs);
    timer.unref?.();
    interval = setInterval(() => { void check(); }, checkIntervalMs);
    interval.unref?.();
  }

  function stop() {
    if (timer) clearTimeout(timer);
    if (interval) clearInterval(interval);
    timer = null;
    interval = null;
  }

  return { check, install, snapshot, start, stop };
}

module.exports = { createUpdaterService };
