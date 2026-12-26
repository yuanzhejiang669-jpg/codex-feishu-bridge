#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { inspectBridgeState } from "./src/runtime/bridge-process-identity.cjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIMEOUT_SECONDS = 10 * 60;

const HELP = `
Usage:
  node register-codex-feishu-bot.mjs --name codex-assistant-1 [options]

Options:
  --name <name>                 Instance/profile name. Required.
  --profile <name>              lark-cli profile name. Defaults to --name.
  --display-name <name>         Feishu app/bot display name shown during QR registration.
  --description <text>          Feishu app description shown during QR registration.
  --avatar-url <url>            Feishu app avatar URL. Can be repeated, max 6.
  --avatar-urls <urls>          Comma-separated Feishu app avatar URLs, max 6.
  --workspace <path>            Bridge workspace. Defaults to Documents\\Codex\\workspaces\\feishu-bridge-<name>.
  --codex-home <path>           Codex home used by this bot. Defaults to the normal user Codex home.
  --desktop-codex-home <path>   Desktop Codex home used for sidebar mirror.
  --source <source>             Lark registerApp source. Defaults to codex.
  --brand <feishu|lark>         lark-cli profile brand. Defaults to feishu.
  --timeout-seconds <seconds>   Registration timeout. Defaults to 600.
  --no-open-qr                  Do not open the QR HTML page automatically.
  --no-start                    Register and add profile only; do not start bridge.
  --install-startup             Install a per-instance scheduled-task watchdog.
  --force-profile               Verify a new profile first, then replace the named profile and retain the original for recovery.
  --sandbox <value>             Passed to start script.
  --run-mode <app-server|auto|exec>
  --reasoning <value>           Passed to start script.
  --event-keys <keys>           Comma-separated EventKeys passed to start script.
  --codex-timeout-seconds <n>   Passed to start script.
  --codex-idle-timeout-seconds <n>
                                Passed to start script.
  --max-concurrent <n>          Passed to start script.
  --disable-mcp                 Passed to start script.
  --enable-mcp                  Passed to start script.
  --help                        Show this help.
`.trim();

main().catch((error) => {
  console.error(`\nERROR: ${error?.message || String(error)}`);
  process.exitCode = 1;
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const name = safeName(options.name || "");
  const profile = String(options.profile || name).trim();
  if (!profile) throw new Error("missing --profile");
  const workspace = path.resolve(options.workspace || defaultWorkspace(name));
  const codexHomeRaw = String(options.codexHome || "").trim();
  const codexHome = codexHomeRaw ? path.resolve(codexHomeRaw) : "";
  const desktopCodexHomeRaw = String(options.desktopCodexHome || "").trim();
  const desktopCodexHome = desktopCodexHomeRaw ? path.resolve(desktopCodexHomeRaw) : "";
  const brand = String(options.brand || "feishu").trim().toLowerCase();
  if (!["feishu", "lark"].includes(brand)) throw new Error("--brand must be feishu or lark");

  const source = String(options.source || process.env.CODEX_FEISHU_REGISTER_SOURCE || "codex").trim();
  if (!source) throw new Error("missing --source");

  const larkCli = resolveLarkCliTool();
  const previous = await assertProfileAvailable(larkCli, profile, options.forceProfile);

  fs.mkdirSync(workspace, { recursive: true });
  if (codexHome) fs.mkdirSync(codexHome, { recursive: true });
  if (desktopCodexHome) fs.mkdirSync(desktopCodexHome, { recursive: true });

  console.log(`Instance: ${name}`);
  console.log(`Lark profile: ${profile}`);
  console.log(`Workspace: ${workspace}`);
  console.log(`Codex home: ${codexHome || "default"}`);
  console.log(`Desktop Codex home: ${desktopCodexHome || "none"}`);
  console.log(`Register source: ${source}`);
  console.log("");

  const app = await registerFeishuApp({
    name,
    source,
    displayName: options.displayName,
    description: options.description,
    avatarUrls: normalizeAvatarUrls(options.avatarUrl, options.avatarUrls),
    timeoutSeconds: options.timeoutSeconds,
    openQr: !options.noOpenQr,
  });
  console.log("");
  console.log(`Registered Feishu app: ${app.appId}`);
  if (app.tenantBrand) console.log(`Tenant: ${app.tenantBrand}`);
  if (app.operatorOpenId) console.log(`Operator: ${app.operatorOpenId}`);

  await installLarkProfile(larkCli, { profile, appId: app.appId, appSecret: app.appSecret, brand }, previous);
  console.log(`Created lark-cli profile: ${profile}`);

  if (!options.noStart) {
    await startBridge({ name, profile, workspace, codexHome, desktopCodexHome, options });
  }

  if (options.installStartup) {
    await installStartup({ name, profile, workspace, codexHome, desktopCodexHome, options });
  }

  console.log("");
  console.log("Done.");
  console.log(`Try in Feishu: /status`);
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`unexpected argument: ${token}`);
    const key = token.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    if ([
      "noOpenQr",
      "noStart",
      "installStartup",
      "forceProfile",
      "disableMcp",
      "enableMcp",
    ].includes(key)) {
      options[key] = true;
      continue;
    }
    const value = argv[++i];
    if (value == null || value.startsWith("--")) throw new Error(`missing value for ${token}`);
    if (key === "avatarUrl") {
      options.avatarUrl = [...toArray(options.avatarUrl), value];
    } else {
      options[key] = value;
    }
  }
  return options;
}

function toArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeAvatarUrls(repeatedValues, csvValues) {
  const values = [
    ...toArray(repeatedValues),
    ...String(csvValues || "").split(","),
  ].map((value) => String(value || "").trim()).filter(Boolean);
  const unique = [];
  for (const value of values) {
    if (!/^https?:\/\//i.test(value)) throw new Error(`--avatar-url must be http(s): ${value}`);
    if (!unique.includes(value)) unique.push(value);
  }
  if (unique.length > 6) throw new Error("--avatar-url supports at most 6 URLs");
  return unique;
}

function safeName(raw) {
  const value = String(raw || "").trim();
  if (!value) throw new Error("missing --name");
  const safe = value.replace(/[^A-Za-z0-9_.-]/g, "-").replace(/^-+|-+$/g, "");
  if (!safe || safe === "." || safe === "..") throw new Error(`instance name contains no usable characters: ${raw}`);
  return safe;
}

function defaultWorkspace(name) {
  return path.join(os.homedir(), "Documents", "Codex", "workspaces", `feishu-bridge-${name}`);
}

function dataRootForRegistration(name) {
  const base = process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "CodexFeishuBridge")
    : path.join(os.homedir(), ".codex-feishu-bridge");
  return path.join(base, "registrations", name);
}

async function registerFeishuApp({ name, source, displayName, description, avatarUrls, timeoutSeconds, openQr }) {
  const lark = await import("@larksuiteoapi/node-sdk");
  const registerApp = lark.registerApp || lark.default?.registerApp;
  if (typeof registerApp !== "function") {
    throw new Error("@larksuiteoapi/node-sdk does not expose registerApp; run npm install in this tool directory and ensure the SDK is current");
  }
  const QRCode = (await import("qrcode")).default;
  const timeoutNumber = Number(timeoutSeconds || DEFAULT_TIMEOUT_SECONDS);
  if (!Number.isFinite(timeoutNumber)) throw new Error(`invalid --timeout-seconds: ${timeoutSeconds}`);
  const timeoutMs = Math.max(30, timeoutNumber) * 1000;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  timer.unref?.();

  try {
    console.log("Requesting Feishu QR code...");
    const appPreset = {};
    if (String(displayName || "").trim()) appPreset.name = String(displayName).trim();
    if (String(description || "").trim()) appPreset.desc = String(description).trim();
    if (avatarUrls?.length) appPreset.avatar = avatarUrls.length === 1 ? avatarUrls[0] : avatarUrls;

    const result = await registerApp({
      source,
      signal: abort.signal,
      ...(Object.keys(appPreset).length ? { appPreset } : {}),
      onQRCodeReady: async (info) => {
        await showQrCode({ name, info, QRCode, openQr });
      },
      onStatusChange: (info) => {
        const status = info?.status || "unknown";
        if (status === "polling") return;
        console.log(`Registration status: ${status}`);
      },
    });

    const appId = result?.client_id || result?.appId;
    const appSecret = result?.client_secret || result?.appSecret;
    if (!appId || !appSecret) throw new Error("registration completed but app id/secret was missing");
    return {
      appId,
      appSecret,
      tenantBrand: result?.user_info?.tenant_brand,
      operatorOpenId: result?.user_info?.open_id,
    };
  } catch (error) {
    if (abort.signal.aborted) throw new Error(`registration timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function showQrCode({ name, info, QRCode, openQr }) {
  const url = info?.url;
  if (!url) throw new Error("registerApp returned an empty QR URL");

  const dir = dataRootForRegistration(name);
  fs.mkdirSync(dir, { recursive: true });
  const pngPath = path.join(dir, "register-qr.png");
  const htmlPath = path.join(dir, "register-qr.html");
  const dataUrl = await QRCode.toDataURL(url, { width: 320, margin: 2, errorCorrectionLevel: "M" });
  await QRCode.toFile(pngPath, url, { width: 320, margin: 2, errorCorrectionLevel: "M" });
  const terminalQr = await QRCode.toString(url, { type: "terminal", small: true });
  fs.writeFileSync(htmlPath, qrHtml({ dataUrl, url, expireIn: info.expireIn }), "utf8");

  console.log(terminalQr);
  console.log("Scan this QR code with Feishu.");
  console.log(`QR page: ${htmlPath}`);
  console.log(`QR image: ${pngPath}`);
  if (info.expireIn) console.log(`Expires in: ${info.expireIn}s`);
  if (openQr && !await openPath(htmlPath)) console.warn("无法自动打开二维码页面，请手动打开 " + htmlPath);
}

function qrHtml({ dataUrl, url, expireIn }) {
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>Codex Feishu Bot Registration</title>
<body style="font-family: system-ui, sans-serif; margin: 40px; line-height: 1.5;">
  <h1>Codex Feishu Bot Registration</h1>
  <p>Scan with Feishu and follow the prompts to create the bot app.</p>
  <img src="${dataUrl}" alt="registration QR" width="320" height="320">
  <p>Fallback link: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>
  ${expireIn ? `<p>Expires in about ${Number(expireIn)} seconds.</p>` : ""}
</body>
</html>
`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  }[char]));
}

async function openPath(target) {
  try {
    if (process.platform === "win32") {
      await runRaw("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:CFB_QR_PATH"],
        { env: { ...process.env, CFB_QR_PATH: target }, timeoutMs: 10_000, exitOnly: true });
    } else {
      await runRaw(process.platform === "darwin" ? "open" : "xdg-open", [target], { timeoutMs: 10_000, exitOnly: true });
    }
    return true;
  } catch { return false; }
}

async function assertProfileAvailable(larkCli, profile, forceProfile) {
  const profiles = await readProfiles(larkCli);
  const existing = profiles.find((item) => item?.name === profile);
  if (!existing) return;
  if (!forceProfile) {
    throw new Error(`lark-cli profile already exists: ${profile}. Use --force-profile to replace it.`);
  }
  return existing;
}

const profileAppId = item => item?.appId || item?.app_id || item?.client_id;
async function installLarkProfile(tool, config, previous) {
  if (!previous) return addLarkProfile(tool, config);
  const { profile, appId } = config;
  const key = randomUUID().replaceAll("-", "");
  const staged = "cfb-next-" + key;
  const retained = "cfb-prev-" + key;
  const rename = (from, to) => runTool(tool, ["profile", "rename", from, to], { timeoutMs: 30_000 });
  const list = async () => new Map((await readProfiles(tool)).map(row => [row.name, row]));
  await addLarkProfile(tool, { ...config, profile: staged });
  let current = await list();
  const before = profileAppId(previous);
  if (!before || profileAppId(current.get(profile)) !== before || profileAppId(current.get(staged)) !== appId || current.has(retained)) {
    throw new Error(`无法核对替换范围，未切换原 Profile。请核对临时 Profile ${staged}。`);
  }
  try {
    await rename(profile, retained);
    await rename(staged, profile);
    current = await list();
    if (profileAppId(current.get(profile)) !== appId || profileAppId(current.get(retained)) !== before) {
      throw new Error("Profile replacement was not acknowledged");
    }
    if (previous.current === true || previous.isCurrent === true || previous.is_current === true) {
      await runTool(tool, ["profile", "use", profile], { timeoutMs: 30_000 });
    }
    console.log("原 Profile 已保留，恢复名称 " + retained);
  } catch {
    // A lost acknowledgement may follow a successful rename. Do not
    // overwrite an unknown identity or blindly repeat a profile mutation.
    current = await list().catch(() => null);
    if (current && !current.has(profile) && profileAppId(current.get(retained)) === before) {
      await rename(retained, profile).catch(() => {});
    }
    throw new Error(`Profile 替换未确认，未启动 Bot。请用 profile list 核对 ${profile}、${staged} 和 ${retained}。`);
  }
}

async function readProfiles(larkCli) {
  const result = await runTool(larkCli, ["profile", "list"], { timeoutMs: 30_000 });
  const text = result.stdout.trim();
  let rows;
  try { rows = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { /* diagnostics must never echo credentials */ }
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.name !== "string")) throw new Error("无法核对 Profile 清单，未修改已有登录。");
  return rows;
}

async function addLarkProfile(larkCli, { profile, appId, appSecret, brand }) {
  await runTool(larkCli, [
    "profile",
    "add",
    "--name",
    profile,
    "--app-id",
    appId,
    "--brand",
    brand,
    "--app-secret-stdin",
  ], {
    input: appSecret,
    timeoutMs: 60_000,
  });
}

async function startBridge({ name, profile, workspace, codexHome, desktopCodexHome, options }) {
  const script = path.join(ROOT, "start-codex-feishu-bridge.ps1");
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "-Name",
    name,
    "-LarkProfile",
    profile,
    "-Workspace",
    workspace,
  ];
  addOptionalPowerShellArg(args, "-CodexHome", codexHome);
  addOptionalPowerShellArg(args, "-DesktopCodexHome", desktopCodexHome);
  addOptionalPowerShellArg(args, "-Sandbox", options.sandbox);
  addOptionalPowerShellArg(args, "-RunMode", options.runMode);
  addOptionalPowerShellArg(args, "-Reasoning", options.reasoning);
  addOptionalPowerShellArg(args, "-EventKeys", options.eventKeys);
  addOptionalPowerShellArg(args, "-CodexTimeoutSeconds", options.codexTimeoutSeconds);
  addOptionalPowerShellArg(args, "-CodexIdleTimeoutSeconds", options.codexIdleTimeoutSeconds);
  addOptionalPowerShellArg(args, "-MaxConcurrent", options.maxConcurrent);
  if (options.disableMcp) args.push("-DisableMcp");
  if (options.enableMcp) args.push("-EnableMcp");

  console.log("Starting bridge...");
  const result = await runRaw("powershell.exe", args, { timeoutMs: 60_000, exitOnly: true });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);

  await waitForBridgeRunning(name, 30_000, profile);
  console.log(`Bridge started: ${name}`);
}

async function installStartup({ name, profile, workspace, codexHome, desktopCodexHome, options }) {
  const script = path.join(ROOT, "install-codex-feishu-watchdog.ps1");
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "-Name",
    name,
    "-LarkProfile",
    profile,
    "-Workspace",
    workspace,
  ];
  addOptionalPowerShellArg(args, "-CodexHome", codexHome);
  addOptionalPowerShellArg(args, "-DesktopCodexHome", desktopCodexHome);
  addOptionalPowerShellArg(args, "-CodexTimeoutSeconds", options.codexTimeoutSeconds);
  addOptionalPowerShellArg(args, "-CodexIdleTimeoutSeconds", options.codexIdleTimeoutSeconds);
  addOptionalPowerShellArg(args, "-EventKeys", options.eventKeys);
  addOptionalPowerShellArg(args, "-Sandbox", options.sandbox);
  addOptionalPowerShellArg(args, "-RunMode", options.runMode);
  addOptionalPowerShellArg(args, "-Reasoning", options.reasoning);
  addOptionalPowerShellArg(args, "-MaxConcurrent", options.maxConcurrent);
  if (options.disableMcp) args.push("-DisableMcp");
  else if (options.enableMcp) args.push("-EnableMcp");
  console.log("Installing startup watchdog...");
  const result = await runRaw("powershell.exe", args, { timeoutMs: 60_000 });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
}

function addOptionalPowerShellArg(args, name, value) {
  if (value == null || String(value).trim() === "") return;
  args.push(name, String(value));
}

async function waitForBridgeRunning(name, timeoutMs, profile) {
  const deadline = Date.now() + timeoutMs;
  const state = path.join(instanceDataRoot(name), "state");
  while (Date.now() < deadline) {
    const owner = inspectBridgeState(state);
    if (owner.status === "alive") {
      const lock = JSON.parse(fs.readFileSync(path.join(state, "bridge.lock.json"), "utf8").replace(/^\uFEFF/, ""));
      if (Number(lock.pid) === owner.pid && lock.larkProfile === profile && lock.entryPath &&
          path.relative(ROOT, path.dirname(lock.entryPath)) === "") return true;
      throw new Error("检测到其他实例的进程或登录配置，未确认新 Bot 就绪。");
    }
    await sleep(500);
  }
  throw new Error("启动器已结束，尚未确认对应进程就绪。请核对原实例与日志，不要重复注册。");
}

function instanceDataRoot(name) {
  const base = process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "CodexFeishuBridge")
    : path.join(os.homedir(), ".codex-feishu-bridge");
  return path.join(base, "instances", name);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveLarkCliTool() {
  if (process.platform !== "win32") return { command: "lark-cli", argsPrefix: [] };
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  for (const dir of [path.join(appData, "npm", "node_modules", "@larksuite", "cli", "bin"), path.join(appData, "npm"), ...(process.env.PATH || "").split(path.delimiter).filter(Boolean)]) {
    const exe = path.join(dir.replace(/^"|"$/g, ""), "lark-cli.exe");
    if (fs.existsSync(exe)) return { command: exe, argsPrefix: [] };
  }
  const script = path.join(appData, "npm", "node_modules", "@larksuite", "cli", "scripts", "run.js");
  if (fs.existsSync(script)) return { command: process.execPath, argsPrefix: [script] };
  return { command: "lark-cli.exe", argsPrefix: [] };
}

async function runTool(tool, args, options = {}) {
  return runRaw(tool.command, [...tool.argsPrefix, ...args], options);
}

function runRaw(command, args, { input = "", timeoutMs = 60_000, cwd = ROOT, env = process.env, exitOnly = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once(exitOnly ? "exit" : "close", (code, signal) => {
      clearTimeout(timer);
      if (exitOnly) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(`${command} exited with ${code ?? signal}: ${input ? "credential input failed" : stderr || stdout}`.trim()));
    });
    child.stdin.once("error", () => reject(new Error("工具未确认接收输入。")));
    child.stdin.end(input);
  });
}
