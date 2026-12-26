const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { TOML } = require("./diagnostics.cjs");
const { readMcp, saveClaudeMcp } = require("./claude-capabilities.cjs");

const execFileAsync = promisify(execFile);

const MCP_SERVER_NAME = "codex_android_control";

function discoverAdbBinary(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const homeDir = options.userHome || os.homedir();
  const fsImpl = options.fsImpl || fs;
  const exe = platform === "win32" ? "adb.exe" : "adb";

  const explicit = [options.adbPath, env.ANDROID_ADB_PATH, env.ADB_PATH]
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  for (const candidate of explicit) {
    if (fsImpl.existsSync(candidate)) return path.resolve(candidate);
  }

  const localAppDataDirs = platform === "win32"
    ? [...new Set([env.LOCALAPPDATA, path.join(homeDir, "AppData", "Local")].filter(Boolean))]
    : [];

  const sdkRoots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    ...localAppDataDirs.map((dir) => path.join(dir, "Android", "Sdk")),
    platform === "darwin" ? path.join(homeDir, "Library", "Android", "sdk") : "",
    path.join(homeDir, "Android", "Sdk"),
  ].filter(Boolean);

  const knownCandidates = [
    path.join(homeDir, ".codex", "tools", "platform-tools", exe),
    ...sdkRoots.map((root) => path.join(root, "platform-tools", exe)),
    ...(platform === "win32"
      ? [
          ...localAppDataDirs.map((dir) => path.join(dir, "Microsoft", "WinGet", "Links", "adb.exe")),
          path.join("C:", "platform-tools", "adb.exe"),
          path.join(homeDir, "scoop", "shims", "adb.exe"),
          path.join(env.ProgramData || "C:\\ProgramData", "chocolatey", "bin", "adb.exe"),
        ]
      : ["/opt/homebrew/bin/adb", "/usr/local/bin/adb", "/usr/bin/adb"]),
  ];

  if (platform === "win32") {
    for (const localDir of localAppDataDirs) {
      const wingetPkgs = path.join(localDir, "Microsoft", "WinGet", "Packages");
      try {
        if (fsImpl.existsSync(wingetPkgs) && typeof fsImpl.readdirSync === "function") {
          for (const entry of fsImpl.readdirSync(wingetPkgs)) {
            if (/^Google\.PlatformTools/i.test(String(entry))) {
              knownCandidates.push(path.join(wingetPkgs, String(entry), "platform-tools", "adb.exe"));
            }
          }
        }
      } catch {}
    }
  }

  for (const candidate of knownCandidates) {
    if (candidate && fsImpl.existsSync(candidate)) return path.resolve(candidate);
  }

  const pathDirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, exe);
    if (fsImpl.existsSync(candidate)) return path.resolve(candidate);
  }
  return "";
}

function resolveAndroidMcpEntry(options = {}) {
  const env = options.env || process.env;
  const homeDir = options.userHome || os.homedir();
  const fsImpl = options.fsImpl || fs;
  const desktopRoot = options.desktopRoot || path.resolve(__dirname, "..", "..", "..");
  const candidates = [
    options.entryPath,
    env.CODEX_ANDROID_CONTROL_MCP_ENTRY,
    path.resolve(desktopRoot, "..", "..", "tools", "codex-android-control-mcp", "src", "server.mjs"),
    options.engineRoot ? path.resolve(options.engineRoot, "tools", "codex-android-control-mcp", "src", "server.mjs") : "",
    path.join(homeDir, "Documents", "Codex", "tools", "codex-feishu-bridge", "tools", "codex-android-control-mcp", "src", "server.mjs"),
    path.join(homeDir, "Codex", "tools", "codex-feishu-bridge", "tools", "codex-android-control-mcp", "src", "server.mjs"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fsImpl.existsSync(candidate)) return path.resolve(candidate);
  }
  return "";
}

function validateHost(host) {
  const value = String(host || "").trim();
  if (!value || value.length > 253 || !/^[A-Za-z0-9._:-]+$/.test(value) || value.startsWith("-")) {
    throw new Error(`无效的手机 IP/主机地址：${value || "(空)"}`);
  }
  return value;
}

function validatePort(port, label = "端口") {
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`无效的${label}（需为 1~65535 整数）：${port}`);
  }
  return num;
}

function validatePairingCode(code) {
  const value = String(code || "").trim();
  if (!/^\d{6}$/.test(value)) {
    throw new Error("无线调试配对码必须为 6 位数字");
  }
  return value;
}

function parseAdbDevicesOutput(stdout) {
  const devices = [];
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const meta = {};
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(":");
      if (idx > 0) meta[token.slice(0, idx)] = token.slice(idx + 1);
    }
    const wireless = serial.includes(":") || serial.includes("_adb-tls-connect._tcp");
    devices.push({
      serial,
      state,
      online: state === "device",
      wireless,
      transport: wireless ? "wireless" : "usb",
      model: meta.model || "",
      device: meta.device || "",
    });
  }
  return devices;
}

function defaultExecAdb(adbPath, args, timeout = 12_000) {
  return execFileAsync(adbPath, args, {
    windowsHide: true,
    timeout,
    encoding: "utf8",
  }).then((res) => ({ stdout: String(res.stdout || ""), stderr: String(res.stderr || "") }));
}

function readCodexConfigSafe(codexHome) {
  const configPath = path.join(codexHome, "config.toml");
  try {
    if (!fs.existsSync(configPath)) return { configPath, exists: false, parsed: {} };
    const text = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    return { configPath, exists: true, parsed: text.trim() ? TOML.parse(text) : {} };
  } catch (error) {
    return { configPath, exists: true, parsed: {}, error: error.message };
  }
}

function writeCodexConfigAtomic(configPath, parsed) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const temp = `${configPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, `${TOML.stringify(parsed).trim()}\n`, "utf8");
  fs.renameSync(temp, configPath);
}

function inspectMcpRegistration({ codexHome, dataRoot }) {
  const codex = readCodexConfigSafe(codexHome);
  const codexEntry = codex.parsed?.mcp_servers?.[MCP_SERVER_NAME] || null;
  let claudeEntry = null;
  let agyEntry = null;
  if (dataRoot) {
    try { claudeEntry = readMcp(dataRoot, "claude").mcpServers?.[MCP_SERVER_NAME] || null; } catch {}
    try { agyEntry = readMcp(dataRoot, "antigravity").mcpServers?.[MCP_SERVER_NAME] || null; } catch {}
  }
  return {
    codex: Boolean(codexEntry && codexEntry.disabled !== true),
    claude: Boolean(claudeEntry && claudeEntry.disabled !== true),
    antigravity: Boolean(agyEntry && agyEntry.disabled !== true),
  };
}

function endpointsFilePath(options = {}) {
  if (options.endpointsFile) return path.resolve(options.endpointsFile);
  const env = options.env || process.env;
  const userHome = options.userHome || os.homedir();
  const root = env.ANDROID_CONTROL_OUTPUT_DIR || path.join(userHome, ".codex", "tmp", "android-control");
  return path.resolve(root, "endpoints.json");
}

function readSavedEndpoints(options = {}) {
  const filePath = endpointsFilePath(options);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    return (Array.isArray(parsed?.endpoints) ? parsed.endpoints : [])
      .map((item) => String(item || "").trim())
      .filter((ep) => /^[A-Za-z0-9._-]+:\d{1,5}$/.test(ep))
      .slice(0, 6);
  } catch {
    return [];
  }
}

function rememberSavedEndpoint(endpoint, options = {}) {
  const ep = String(endpoint || "").trim();
  if (!/^[A-Za-z0-9._-]+:\d{1,5}$/.test(ep)) return readSavedEndpoints(options);
  const existing = readSavedEndpoints(options).filter((item) => item !== ep);
  const merged = [ep, ...existing].sort((a, b) => {
    const score = (val) => (val.endsWith(":5555") ? 4 : 0) + (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(val) ? 2 : 0);
    return score(b) - score(a);
  }).slice(0, 6);
  const filePath = endpointsFilePath(options);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify({ updatedAt: new Date().toISOString(), lastEndpoint: merged[0] || "", endpoints: merged }, null, 2)}\n`, "utf8");
  } catch {}
  return merged;
}

function parsePhoneIpAddresses(ipOutput) {
  let currentIface = "";
  let tailscale = "";
  let wifi = "";
  for (const rawLine of String(ipOutput || "").split(/\r?\n/)) {
    const ifaceMatch = /^\d+:\s+([^:@\s]+)/.exec(rawLine);
    if (ifaceMatch) {
      currentIface = ifaceMatch[1].toLowerCase();
      continue;
    }
    const inetMatch = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\//.exec(rawLine);
    if (!inetMatch) continue;
    const ip = inetMatch[1];
    if (ip.startsWith("127.") || ip.startsWith("169.254.")) continue;
    const octets = ip.split(".").map(Number);
    const isTailscale = octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
    if (!tailscale && (isTailscale || /tun|tailscale/.test(currentIface))) {
      tailscale = ip;
    } else if (!wifi && (/wlan|wifi/.test(currentIface) || octets[0] === 192 || octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31))) {
      wifi = ip;
    }
  }
  return { tailscale, wifi };
}

async function inspectAndroidPhoneStatus(options = {}) {
  const userHome = options.userHome || os.homedir();
  const codexHome = options.codexHome || path.join(userHome, ".codex");
  const dataRoot = options.dataRoot || "";
  const execImpl = options.execAdbImpl || defaultExecAdb;

  const adbPath = discoverAdbBinary({ ...options, userHome });
  const mcpEntry = resolveAndroidMcpEntry({ ...options, userHome });
  const registered = inspectMcpRegistration({ codexHome, dataRoot });
  const savedEndpoints = readSavedEndpoints({ ...options, userHome });

  let adbVersion = "";
  let devices = [];
  let adbError = "";
  if (adbPath) {
    try {
      const verRes = await execImpl(adbPath, ["version"], 4_000);
      const match = verRes.stdout.match(/Android Debug Bridge version\s+([0-9.]+)/i);
      adbVersion = match ? match[1] : verRes.stdout.trim().split(/\r?\n/)[0] || "";
    } catch (error) {
      adbError = String(error?.message || error).slice(0, 180);
    }
    try {
      const devRes = await execImpl(adbPath, ["devices", "-l"], 5_000);
      devices = parseAdbDevicesOutput(devRes.stdout);
    } catch (error) {
      adbError = adbError || String(error?.message || error).slice(0, 180);
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    serverName: MCP_SERVER_NAME,
    adbAvailable: Boolean(adbPath),
    adbPath,
    adbVersion,
    adbError,
    mcpEntry,
    mcpAvailable: Boolean(mcpEntry),
    registered,
    devices,
    savedEndpoints,
    onlineCount: devices.filter((item) => item.online).length,
    installCommandHint: (options.platform || process.platform) === "win32"
      ? "winget install Google.PlatformTools"
      : (options.platform || process.platform) === "darwin"
        ? "brew install android-platform-tools"
        : "sudo apt install android-tools-adb",
  };
}

async function pairAndroidWirelessDevice(input = {}, options = {}) {
  const adbPath = discoverAdbBinary(options);
  if (!adbPath) {
    throw new Error("未检测到 ADB (platform-tools)。请先安装 Google Platform-Tools（Windows 可运行 winget install Google.PlatformTools）。");
  }
  const host = validateHost(input.host);
  const port = validatePort(input.port, "配对端口");
  const pairingCode = validatePairingCode(input.pairingCode ?? input.pairing_code);
  const connectPort = input.connectPort || input.connect_port ? validatePort(input.connectPort ?? input.connect_port, "连接端口") : null;
  const execImpl = options.execAdbImpl || defaultExecAdb;

  const endpoint = `${host}:${port}`;
  const res = await execImpl(adbPath, ["pair", endpoint, pairingCode], 20_000);
  const output = `${res.stdout}\n${res.stderr}`.trim();
  const ok = /successfully paired/i.test(output);
  if (!ok) {
    throw new Error(`无线配对未成功：${output || "请确认 6 位配对码与配对端口是否仍有效"}`);
  }

  let connectResult = null;
  if (connectPort) {
    connectResult = await connectAndroidWirelessDevice({ host, port: connectPort, action: "connect" }, options);
  }
  return { ok: true, endpoint, output, connected: connectResult };
}

async function connectAndroidWirelessDevice(input = {}, options = {}) {
  const adbPath = discoverAdbBinary(options);
  if (!adbPath) {
    throw new Error("未检测到 ADB (platform-tools)。请先安装 Google Platform-Tools。");
  }
  const action = String(input.action || "connect").trim().toLowerCase();
  if (!["connect", "disconnect", "reconnect", "enable_tcpip"].includes(action)) {
    throw new Error(`不支持的操作类型：${action}`);
  }
  const execImpl = options.execAdbImpl || defaultExecAdb;

  if (action === "reconnect") {
    const saved = readSavedEndpoints(options);
    if (!saved.length) {
      throw new Error("暂无已记住的无线端点，请先配对或通过 USB 激活持久 5555 端口。");
    }
    const attempts = [];
    for (const ep of saved) {
      try {
        const res = await execImpl(adbPath, ["connect", ep], 5_000);
        const output = `${res.stdout}\n${res.stderr}`.trim();
        const ok = /connected to|already connected/i.test(output) && !/cannot connect|failed to connect|unable to connect/i.test(output);
        attempts.push({ endpoint: ep, ok, output });
        if (ok) return { ok: true, action, endpoint: ep, output, attempts };
      } catch (error) {
        attempts.push({ endpoint: ep, ok: false, output: String(error?.message || error).slice(0, 160) });
      }
    }
    throw new Error(`自动重连失败（已尝试 ${saved.join(" / ")}）：请确认手机持久 5555 或无线调试处于开启状态`);
  }

  if (action === "enable_tcpip") {
    const port = validatePort(input.port || 5555, "持久端口");
    const devRes = await execImpl(adbPath, ["devices", "-l"], 5_000);
    const online = parseAdbDevicesOutput(devRes.stdout).filter((d) => d.online);
    const targetSerial = input.serial
      ? validateHost(input.serial)
      : (online.find((d) => !d.wireless)?.serial || online[0]?.serial || "");
    if (!targetSerial) {
      throw new Error("未检测到在线设备，请先插上 USB 线或连上无线调试后再激活持久 5555 端口。");
    }
    const viaUsb = online.some((d) => d.serial === targetSerial && !d.wireless);
    let detected = { tailscale: "", wifi: "" };
    try {
      const ipRes = await execImpl(adbPath, ["-s", targetSerial, "shell", "ip", "-f", "inet", "addr", "show"], 6_000);
      detected = parsePhoneIpAddresses(ipRes.stdout);
    } catch {}
    const tcpRes = await execImpl(adbPath, ["-s", targetSerial, "tcpip", String(port)], 10_000);
    const sleepMs = Number(options.tcpipDelayMs ?? 1_500);
    if (sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));

    const hosts = [input.host ? validateHost(input.host) : "", detected.tailscale, detected.wifi]
      .filter((h, i, arr) => h && arr.indexOf(h) === i);
    const connectedEndpoints = [];
    for (const h of hosts) {
      const ep = `${h}:${port}`;
      rememberSavedEndpoint(ep, options);
      try {
        const res = await execImpl(adbPath, ["connect", ep], 5_000);
        const out = `${res.stdout}\n${res.stderr}`.trim();
        if (/connected to|already connected/i.test(out) && !/cannot connect|failed to connect|unable to connect/i.test(out)) {
          connectedEndpoints.push(ep);
        }
      } catch {}
    }
    return {
      ok: true,
      action,
      port,
      serial: targetSerial,
      viaUsb,
      endpoint: connectedEndpoints[0] || (hosts[0] ? `${hosts[0]}:${port}` : ""),
      detectedIps: detected,
      connectedEndpoints,
      savedEndpoints: readSavedEndpoints(options),
      output: `${tcpRes.stdout}\n${tcpRes.stderr}`.trim(),
    };
  }

  let endpoint = "";
  if (input.serial) {
    endpoint = validateHost(input.serial);
  } else {
    const host = validateHost(input.host);
    const port = input.port ? validatePort(input.port, "连接端口") : null;
    if (action === "connect" && !port) throw new Error("连接无线设备必须提供连接端口");
    endpoint = port ? `${host}:${port}` : host;
  }

  const res = await execImpl(adbPath, [action, endpoint], 15_000);
  const output = `${res.stdout}\n${res.stderr}`.trim();
  if (action === "connect") {
    const ok = /connected to|already connected/i.test(output) && !/cannot connect|failed to connect|unable to connect/i.test(output);
    if (!ok) {
      throw new Error(`连接手机失败：${output || "请确认手机无线调试已开启且在同一局域网或 Tailscale 网络"}`);
    }
    rememberSavedEndpoint(endpoint, options);
  }
  return { ok: true, action, endpoint, output, savedEndpoints: readSavedEndpoints(options) };
}

function configureAndroidMcp(input = {}, options = {}) {
  const userHome = options.userHome || os.homedir();
  const codexHome = options.codexHome || path.join(userHome, ".codex");
  const dataRoot = options.dataRoot || "";
  const action = String(input.action || "install").trim().toLowerCase();
  if (!["install", "remove"].includes(action)) {
    throw new Error(`不支持的 MCP 配置动作：${action}`);
  }
  const requestedEngines = Array.isArray(input.engines) && input.engines.length
    ? input.engines.map((e) => String(e).trim().toLowerCase())
    : ["codex", "claude", "antigravity"];
  const validEngines = requestedEngines.filter((e) => ["codex", "claude", "antigravity"].includes(e));
  if (!validEngines.length) throw new Error("请至少选择一个目标引擎（codex / claude / antigravity）");

  const updated = [];
  if (action === "install") {
    const mcpEntry = resolveAndroidMcpEntry({ ...options, userHome, entryPath: input.entryPath || options.entryPath });
    if (!mcpEntry) {
      throw new Error("未找到 codex-android-control-mcp 入口脚本（tools/codex-android-control-mcp/src/server.mjs）");
    }
    const nodeCmd = String(input.nodePath || options.nodePath || "node").trim();
    const adbPath = discoverAdbBinary({ ...options, userHome, adbPath: input.adbPath || options.adbPath });
    const guardMode = input.guardMode === "balanced" ? "balanced" : "strict";
    const envObj = {
      ANDROID_CONTROL_GUARD_MODE: guardMode,
      ...(adbPath ? { ANDROID_ADB_PATH: adbPath } : {}),
    };

    if (validEngines.includes("codex")) {
      const codex = readCodexConfigSafe(codexHome);
      if (codex.error) throw new Error(`无法解析 Codex config.toml：${codex.error}`);
      const next = structuredClone(codex.parsed || {});
      next.mcp_servers ||= {};
      next.mcp_servers[MCP_SERVER_NAME] = {
        command: nodeCmd,
        args: [mcpEntry],
        env: envObj,
      };
      writeCodexConfigAtomic(codex.configPath, next);
      updated.push("codex");
    }

    for (const engine of ["claude", "antigravity"]) {
      if (!validEngines.includes(engine) || !dataRoot) continue;
      const current = readMcp(dataRoot, engine);
      current.mcpServers[MCP_SERVER_NAME] = {
        command: nodeCmd,
        args: [mcpEntry],
        env: envObj,
      };
      saveClaudeMcp(current, { dataRoot, toolEngine: engine });
      updated.push(engine);
    }
  } else {
    if (validEngines.includes("codex")) {
      const codex = readCodexConfigSafe(codexHome);
      if (!codex.error && codex.parsed?.mcp_servers && Object.hasOwn(codex.parsed.mcp_servers, MCP_SERVER_NAME)) {
        const next = structuredClone(codex.parsed);
        delete next.mcp_servers[MCP_SERVER_NAME];
        writeCodexConfigAtomic(codex.configPath, next);
        updated.push("codex");
      }
    }
    for (const engine of ["claude", "antigravity"]) {
      if (!validEngines.includes(engine) || !dataRoot) continue;
      const current = readMcp(dataRoot, engine);
      if (Object.hasOwn(current.mcpServers, MCP_SERVER_NAME)) {
        delete current.mcpServers[MCP_SERVER_NAME];
        saveClaudeMcp(current, { dataRoot, toolEngine: engine });
        updated.push(engine);
      }
    }
  }

  return {
    ok: true,
    action,
    serverName: MCP_SERVER_NAME,
    updated,
    registered: inspectMcpRegistration({ codexHome, dataRoot }),
    applies: "next-turn",
  };
}

module.exports = {
  MCP_SERVER_NAME,
  configureAndroidMcp,
  connectAndroidWirelessDevice,
  discoverAdbBinary,
  inspectAndroidPhoneStatus,
  inspectMcpRegistration,
  pairAndroidWirelessDevice,
  parseAdbDevicesOutput,
  resolveAndroidMcpEntry,
};
