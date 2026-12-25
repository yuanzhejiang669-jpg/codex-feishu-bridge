import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import installedRuntime from '../codex/installed-runtime.cjs';

export function resolveDefaultTools() {
  const skipProbe = process.env.CODEX_CLI_BIN?.trim() || /^(antigravity|claude)$/i.test(process.env.CODEX_FEISHU_ENGINE?.trim());
  const installed = skipProbe ? null : installedRuntime.resolveInstalledRuntime();
  const installedTool = installed?.runtimeFound ? { command: installed.runtimePath, argsPrefix: [] } : null;
  if (process.platform !== "win32") {
    return {
      larkCli: { command: "lark-cli", argsPrefix: [] },
      codexCli: installedTool || { command: "codex", argsPrefix: [] },
    };
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const npmRoot = path.join(appData, "npm", "node_modules");
  const larkEntry = path.join(npmRoot, "@larksuite", "cli", "scripts", "run.js");
  const codexEntry = path.join(npmRoot, "@openai", "codex", "bin", "codex.js");
  const larkExe = [path.dirname(process.execPath), ...(process.env.PATH || "").split(path.delimiter)]
    .filter(Boolean).map(dir => path.join(dir.replace(/^"|"$/g, ""), "lark-cli.exe")).find(fs.existsSync);
  return {
    larkCli: larkExe ? { command: larkExe, argsPrefix: [] } : fs.existsSync(larkEntry)
      ? { command: process.execPath, argsPrefix: [larkEntry] }
      : { command: "cmd.exe", argsPrefix: ["/d", "/s", "/c", "lark-cli.cmd"] },
    codexCli: installedTool || (fs.existsSync(codexEntry)
      ? { command: process.execPath, argsPrefix: [codexEntry] }
      : { command: "cmd.exe", argsPrefix: ["/d", "/s", "/c", "codex.cmd"] }),
  };
}

export function resolveDefaultDataRoot() {
  if (process.platform === "win32") {
    return path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "CodexFeishuBridge",
    );
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "CodexFeishuBridge");
  }

  return path.join(
    process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"),
    "codex-feishu-bridge",
  );
}

export function parseToolEnv(envName, fallback) {
  const value = process.env[envName];
  if (!value) return fallback;
  if (process.platform === "win32") {
    const lower = value.toLowerCase();
    if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
      return { command: "cmd.exe", argsPrefix: ["/d", "/s", "/c", value] };
    }
    if (lower.endsWith(".ps1")) {
      return {
        command: "powershell.exe",
        argsPrefix: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", value],
      };
    }
  }
  return { command: value, argsPrefix: [] };
}

export function parseEventKeys(value) {
  const keys = String(value || "")
    .split(/[,\s;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const unique = [...new Set(keys)];
  return unique.length ? unique : ["im.message.receive_v1"];
}

export function parseDurationMs(value, fallbackMs) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return fallbackMs;
  if (["0", "none", "never", "infinite", "infinity", "off", "disabled", "false"].includes(raw)) return 0;
  const match = raw.match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|m|h)?$/);
  if (!match) return fallbackMs;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number < 0) return fallbackMs;
  const unit = match[2] || "ms";
  const factor = unit === "h" ? 60 * 60_000 : unit === "m" ? 60_000 : unit === "s" ? 1000 : 1;
  return Math.round(number * factor);
}

export function hasDuration(ms) {
  return Number.isFinite(ms) && ms > 0;
}

export function durationConfigLabel(ms) {
  return hasDuration(ms) ? `${Math.round(ms / 1000)}s` : "disabled";
}

export function clearTimer(timer) {
  if (timer) clearTimeout(timer);
}

export function withLarkProfile(tool, profile) {
  const name = String(profile || "").trim();
  if (!name) return tool;
  return { ...tool, argsPrefix: [...(tool.argsPrefix || []), "--profile", name] };
}

export function resolveLarkProfileHome(env = process.env) {
  return String(env?.CODEX_FEISHU_LARK_PROFILE_HOME || "").trim();
}

export function applyDefaultLarkCliRuntimeEnv(targetEnv = process.env) {
  if (!targetEnv || typeof targetEnv !== "object") return targetEnv;
  if (!String(targetEnv.LARKSUITE_CLI_NO_UPDATE_NOTIFIER ?? "").trim()) {
    targetEnv.LARKSUITE_CLI_NO_UPDATE_NOTIFIER = "1";
  }
  if (!String(targetEnv.LARKSUITE_CLI_NO_SKILLS_NOTIFIER ?? "").trim()) {
    targetEnv.LARKSUITE_CLI_NO_SKILLS_NOTIFIER = "1";
  }
  return targetEnv;
}

export function buildLarkCliEnv(larkProfileHome, baseEnv = process.env) {
  const home = String(larkProfileHome || "").trim();
  if (!home) return baseEnv;
  return {
    ...baseEnv,
    USERPROFILE: home,
    HOME: home,
  };
}

export function resolveLarkEventLockScope(profile, options = {}) {
  const appId = resolveLarkConfigAppId(profile, options);
  const raw = appId ? `app-${appId}` : `profile-${String(profile || "default").trim() || "default"}`;
  return raw.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 96) || "default";
}

export function resolveLarkConfigAppId(profile, options = {}) {
  const wanted = String(profile || "").trim();
  const larkProfileHome = String(
    options?.larkProfileHome ?? resolveLarkProfileHome(options?.env || process.env)
  ).trim();
  const homeDir = larkProfileHome || String(options?.homeDir || os.homedir());
  try {
    const configPath = path.join(homeDir, ".lark-cli", "config.json");
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
    const apps = Array.isArray(parsed?.apps) ? parsed.apps : [];
    const app = wanted
      ? apps.find((item) => String(item?.name || "").trim() === wanted)
      : (apps.find((item) => !String(item?.name || "").trim()) || apps[0]);
    return String(app?.appId || app?.app_id || "").trim();
  } catch {
    return "";
  }
}

// Never treat an absent preference as a request to change the CLI's model,
// effort, permission or lifetime. Chat/rollout writer locks stay independent.
export function nativeRunOptions(env = process.env) {
  const measured = key => {
    if (!String(env[key] ?? "").trim()) return 0;
    const ms = parseDurationMs(env[key], NaN);
    if (!Number.isSafeInteger(ms)) throw new Error(key + " 须为毫秒数或带 ms、s、m、h 的时长。");
    return ms;
  };
  const positive = (key, fallback) => {
    const raw = env[key];
    if (raw == null || String(raw).trim() === "") return fallback;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(key + " 须为正整数，留空使用原生调度。");
    return n;
  };
  const maxConcurrent = positive("CODEX_FEISHU_MAX_CONCURRENT", Infinity);
  // Legacy zero means no explicit upload override. Reject malformed limits
  // instead of silently allowing an unlimited private-owner transfer.
  const limit = key => String(env[key] ?? "").trim() === "0" ? undefined : positive(key);
  for (const key of ["MAX_INLINE_VISION_IMAGES", "MAX_SINGLE_VISION_IMAGE_BYTES", "MAX_TOTAL_VISION_IMAGE_BYTES",
    "APP_SERVER_MAX_LINE_BYTES", "CLAUDE_MAX_LINE_BYTES", "ANTIGRAVITY_MAX_LINE_BYTES"]) limit("CODEX_FEISHU_" + key);
  const disabled = String(env.CODEX_FEISHU_DISABLE_MCP ?? "").trim().toLowerCase();
  if (disabled && !["0", "1", "true", "false", "on", "off", "yes", "no"].includes(disabled)) {
    throw new Error("CODEX_FEISHU_DISABLE_MCP 无法识别，请明确使用 0 或 1。");
  }
  return {
    runMode: normalizeRunMode(env.CODEX_FEISHU_RUN_MODE || "app-server"),
    codexSandbox: env.CODEX_FEISHU_SANDBOX || undefined,
    codexApprovalPolicy: env.CODEX_FEISHU_APPROVAL_POLICY || undefined,
    codexModel: env.CODEX_FEISHU_MODEL || "",
    codexReasoning: env.CODEX_FEISHU_REASONING || "",
    codexTimeoutMs: measured("CODEX_FEISHU_CODEX_TIMEOUT_MS"),
    codexIdleTimeoutMs: measured("CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS"),
    claudeBackgroundMaxMs: measured("CODEX_FEISHU_CLAUDE_BACKGROUND_TIMEOUT_MS"),
    antigravityBackgroundTimeoutMs: measured("CODEX_FEISHU_ANTIGRAVITY_BACKGROUND_TIMEOUT_MS"),
    claudeApiTimeoutMs: measured("CODEX_FEISHU_CLAUDE_API_TIMEOUT_MS"),
    claudeUpstreamTimeoutMs: measured("CODEX_FEISHU_CLAUDE_UPSTREAM_TIMEOUT_MS"),
    claudeUpstreamNoticeMs: parseDurationMs(env.CODEX_FEISHU_CLAUDE_UPSTREAM_NOTICE_MS, 3 * 60_000),
    appServerPoolSize: positive("CODEX_FEISHU_APP_SERVER_POOL_SIZE", maxConcurrent),
    disableMcp: ["1", "true", "on", "yes"].includes(disabled),
    maxConcurrent,
    maxPendingAttachments: limit("CODEX_FEISHU_MAX_PENDING_ATTACHMENTS"),
    maxFileAttachmentBytes: limit("CODEX_FEISHU_MAX_FILE_ATTACHMENT_BYTES"),
    maxFileDeliveryBytes: limit("CODEX_FEISHU_MAX_FILE_DELIVERY_BYTES"),
    maxMediaAttachmentBytes: limit("CODEX_FEISHU_MAX_MEDIA_ATTACHMENT_BYTES"),
  };
}

export function normalizeRunMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  if (["exec", "cli"].includes(mode)) return "exec";
  if (["app-server", "appserver", "native", "native-app"].includes(mode)) return "app-server";
  if (["auto", "fallback"].includes(mode)) return "auto";
  if (!mode) return "app-server";
  throw new Error("CODEX_FEISHU_RUN_MODE 无法识别，请核对 app-server、exec 或 auto。");
}
