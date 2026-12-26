import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const APP_ALIASES = Object.freeze({
  "微信": "com.tencent.mm",
  "wechat": "com.tencent.mm",
  "飞书": "com.ss.android.lark",
  "lark": "com.ss.android.lark",
  "feishu": "com.ss.android.lark",
  "小红书": "com.xingin.xhs",
  "xhs": "com.xingin.xhs",
  "抖音": "com.ss.android.ugc.aweme",
  "douyin": "com.ss.android.ugc.aweme",
  "淘宝": "com.taobao.taobao",
  "taobao": "com.taobao.taobao",
  "京东": "com.jingdong.app.mall",
  "jd": "com.jingdong.app.mall",
  "拼多多": "com.xunmeng.pinduoduo",
  "pdd": "com.xunmeng.pinduoduo",
  "美团": "com.sankuai.meituan",
  "meituan": "com.sankuai.meituan",
  "高德地图": "com.autonavi.minimap",
  "高德": "com.autonavi.minimap",
  "百度地图": "com.baidu.BaiduMap",
  "哔哩哔哩": "tv.danmaku.bili",
  "b站": "tv.danmaku.bili",
  "bilibili": "tv.danmaku.bili",
  "知乎": "com.zhihu.android",
  "微博": "com.sina.weibo",
  "设置": "com.android.settings",
  "settings": "com.android.settings",
  "相机": "com.android.camera",
  "相册": "com.miui.gallery",
  "图库": "com.miui.gallery",
  "浏览器": "com.android.browser",
  "chrome": "com.android.chrome",
  "edge": "com.microsoft.emmx",
  "支付宝": "com.eg.android.AlipayGphone",
  "alipay": "com.eg.android.AlipayGphone",
  "网易云音乐": "com.netease.cloudmusic",
  "qq音乐": "com.tencent.qqmusic",
  "qq": "com.tencent.mobileqq",
  "钉钉": "com.alibaba.android.rimet",
  "wps": "cn.wps.moffice_eng",
  "小米笔记": "com.miui.notes",
  "笔记": "com.miui.notes",
  "日历": "com.android.calendar",
  "时钟": "com.android.deskclock",
  "电话": "com.android.contacts",
  "短信": "com.android.mms",
});

export const KEY_ALIASES = Object.freeze({
  home: "KEYCODE_HOME",
  back: "KEYCODE_BACK",
  recents: "KEYCODE_APP_SWITCH",
  app_switch: "KEYCODE_APP_SWITCH",
  overview: "KEYCODE_APP_SWITCH",
  enter: "KEYCODE_ENTER",
  return: "KEYCODE_ENTER",
  delete: "KEYCODE_DEL",
  backspace: "KEYCODE_DEL",
  forward_delete: "KEYCODE_FORWARD_DEL",
  escape: "KEYCODE_ESCAPE",
  esc: "KEYCODE_ESCAPE",
  tab: "KEYCODE_TAB",
  space: "KEYCODE_SPACE",
  up: "KEYCODE_DPAD_UP",
  down: "KEYCODE_DPAD_DOWN",
  left: "KEYCODE_DPAD_LEFT",
  right: "KEYCODE_DPAD_RIGHT",
  center: "KEYCODE_DPAD_CENTER",
  volume_up: "KEYCODE_VOLUME_UP",
  volume_down: "KEYCODE_VOLUME_DOWN",
  mute: "KEYCODE_VOLUME_MUTE",
  power: "KEYCODE_POWER",
  wakeup: "KEYCODE_WAKEUP",
  wake: "KEYCODE_WAKEUP",
  sleep: "KEYCODE_SLEEP",
  menu: "KEYCODE_MENU",
  search: "KEYCODE_SEARCH",
  paste: "KEYCODE_PASTE",
  copy: "KEYCODE_COPY",
  cut: "KEYCODE_CUT",
  select_all: "KEYCODE_A",
  media_play_pause: "KEYCODE_MEDIA_PLAY_PAUSE",
  media_next: "KEYCODE_MEDIA_NEXT",
  media_prev: "KEYCODE_MEDIA_PREVIOUS",
});

export function discoverAdbBinary({ env = process.env, platform = process.platform, homeDir = os.homedir(), fsImpl = fs } = {}) {
  const exe = platform === "win32" ? "adb.exe" : "adb";
  const explicit = [env.ANDROID_ADB_PATH, env.ADB_PATH].map((v) => String(v || "").trim()).filter(Boolean);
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

export function validateEndpointHost(host) {
  const trimmed = String(host || "").trim();
  if (!trimmed || trimmed.length > 253) {
    throw new Error("无效的主机地址（host 不能为空）");
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed) || trimmed.startsWith("-")) {
    throw new Error(`无效的主机地址格式：${trimmed}`);
  }
  return trimmed;
}

export function validatePort(port, label = "port") {
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`无效的 ${label}（必须为 1~65535 的整数）：${port}`);
  }
  return num;
}

export function validatePairingCode(code) {
  const trimmed = String(code || "").trim();
  if (!/^\d{6}$/.test(trimmed)) {
    throw new Error("无效的无线调试配对码（Android 无线调试配对码必须为 6 位数字）");
  }
  return trimmed;
}

export function parseAdbDevicesOutput(stdout) {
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
      product: meta.product || "",
      transport_id: meta.transport_id || "",
    });
  }
  return devices;
}

export function parseForegroundActivity(dumpsysText) {
  const text = String(dumpsysText || "");
  const patterns = [
    /mCurrentFocus=Window\{[^}]*\s+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.$-]+)\}/,
    /mFocusedApp=ActivityRecord\{[^}]*\s+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.$-]+)/,
    /topResumedActivity=ActivityRecord\{[^}]*\s+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.$-]+)/,
    /mResumedActivity:\s*ActivityRecord\{[^}]*\s+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.$-]+)/,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const pkg = m[1];
      const act = m[2].startsWith(".") ? `${pkg}${m[2]}` : m[2];
      return { package_name: pkg, activity: act };
    }
  }
  return { package_name: "", activity: "" };
}

export function isHyperOsInjectPermissionError(message) {
  const text = String(message || "");
  return /INJECT_EVENTS|SecurityException|Injecting input events requires|permission.*inject/i.test(text);
}

export function formatAdbError(error, context = "") {
  const raw = String(error?.stderr || error?.stdout || error?.message || error || "ADB 命令执行失败").trim();
  if (isHyperOsInjectPermissionError(raw)) {
    return [
      "手机拒绝了模拟点击/输入（INJECT_EVENTS 权限受限）。",
      "小米 / 红米（HyperOS / MIUI）请在手机「设置 -> 更多设置 -> 开发者选项」中同时开启：",
      "1) 无线调试（或 USB 调试）",
      "2) USB 调试（安全设置）【必须开启，否则只能看屏不能点】",
      "OPPO/一加/真我请开启「禁止权限监控」，vivo/iQOO 请开启「USB 模拟点击」。",
      `原始错误：${raw.slice(0, 200)}`,
    ].join("\n");
  }
  if (/device unauthorized/i.test(raw)) {
    return "设备未授权：请在手机弹出的「允许 USB/无线调试」对话框中点击「一律允许」。";
  }
  if (/device offline/i.test(raw)) {
    return "设备处于 offline 状态：请重新开关手机「无线调试」并重新执行 android_connect。";
  }
  return context ? `${context}: ${raw}` : raw;
}

// execFile protects host argv. Android's adb shell joins the remote argv with spaces.
// Keep the device-side command structure by separately quoting nontrivial words.
export function encodeRemoteWord(value) {
  const word = String(value);
  if (word.includes("\0")) throw new Error("ADB 参数含 NUL，无法无损传递。");
  return /^[A-Za-z0-9_+.,:/@%=-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'";
}

function adbArgv(args) {
  if (args[0] !== "-s" || !["shell", "exec-out"].includes(args[2])) return args;
  return [...args.slice(0, 3), ...args.slice(3).map(encodeRemoteWord)];
}

function errorForCommand(args, error) {
  if (args[0] === "pair" || args.includes("text") || args.includes("ADB_INPUT_B64") || args.includes("-d")) {
    return new Error("ADB 未确认接收输入，已隐藏包含私密参数的错误详情。");
  }
  return new Error(formatAdbError(error));
}

export function validatedLink(url) {
  const value = String(url).trim();
  if (!/^(?:mailto:|tel:|[a-z][a-z0-9+.-]*:\/\/)/i.test(value) || /[\0\r\n]/.test(value)) {
    throw new Error("无效的 URL / DeepLink");
  }
  return value;
}

export function isPurePrintableAscii(text) {
  return /^[\x20-\x7E]+$/.test(String(text || ""));
}

export function resolveAppAlias(appOrPackage) {
  const raw = String(appOrPackage || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (APP_ALIASES[raw]) return APP_ALIASES[raw];
  if (APP_ALIASES[lower]) return APP_ALIASES[lower];
  return raw;
}

export function resolveKeyCode(key) {
  const raw = String(key || "").trim();
  if (!raw) throw new Error("按键名称不能为空");
  if (/^\d+$/.test(raw)) return raw;
  if (/^KEYCODE_[A-Z0-9_]+$/i.test(raw)) return raw.toUpperCase();
  const mapped = KEY_ALIASES[raw.toLowerCase()];
  if (mapped) return mapped;
  throw new Error(`不支持的按键名：${raw}（常用值：home, back, recents, enter, delete, wakeup, volume_up, volume_down）`);
}

export function parsePhoneIpAddresses(ipOutput) {
  const text = String(ipOutput || "");
  let currentIface = "";
  let tailscale = "";
  let wifi = "";
  const all = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const ifaceMatch = /^\d+:\s+([^:@\s]+)/.exec(rawLine);
    if (ifaceMatch) {
      currentIface = ifaceMatch[1].toLowerCase();
      continue;
    }
    const inetMatch = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\//.exec(rawLine);
    if (!inetMatch) continue;
    const ip = inetMatch[1];
    if (ip.startsWith("127.") || ip.startsWith("169.254.")) continue;
    if (!all.includes(ip)) all.push(ip);
    const octets = ip.split(".").map(Number);
    const isTailscaleRange = octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
    if (!tailscale && (isTailscaleRange || /tun|tailscale/.test(currentIface))) {
      tailscale = ip;
    } else if (!wifi && (/wlan|wifi/.test(currentIface) || octets[0] === 192 || octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31))) {
      wifi = ip;
    }
  }
  return { tailscale, wifi, all };
}

export function createAdbClient(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const fsImpl = options.fsImpl || fs;
  const outputRoot = path.resolve(options.outputRoot || env.ANDROID_CONTROL_OUTPUT_DIR || path.join(homeDir, ".codex", "tmp", "android-control"));
  const endpointsFile = options.endpointsFile || path.join(outputRoot, "endpoints.json");
  const autoReconnectEnabled = options.autoReconnect !== false && env.ANDROID_CONTROL_AUTO_RECONNECT !== "0";
  const sleepFn = options.sleepImpl || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const execText = options.execFileImpl || (async (file, args, opts = {}) => {
    const res = await execFileAsync(file, args, {
      windowsHide: true,
      timeout: opts.timeout ?? 20_000,
      maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
      encoding: "utf8",
    });
    return { stdout: String(res.stdout || ""), stderr: String(res.stderr || "") };
  });
  const execBuffer = options.execFileBufferImpl || (async (file, args, opts = {}) => {
    const res = await execFileAsync(file, args, {
      windowsHide: true,
      timeout: opts.timeout ?? 25_000,
      maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
      encoding: "buffer",
    });
    return {
      stdout: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout || ""),
      stderr: Buffer.isBuffer(res.stderr) ? res.stderr.toString("utf8") : String(res.stderr || ""),
    };
  });

  function getAdbPath() {
    if (options.adbPath) return options.adbPath;
    return discoverAdbBinary({ env, platform, homeDir, fsImpl });
  }

  function requireAdbPath() {
    const adbPath = getAdbPath();
    if (!adbPath) {
      throw new Error(
        "未找到 Android ADB (platform-tools)。请先安装 Google Platform-Tools（Windows 可运行 `winget install Google.PlatformTools`，或在环境变量中设置 ANDROID_ADB_PATH）。",
      );
    }
    return adbPath;
  }

  async function runAdb(args, opts = {}) {
    const adbPath = requireAdbPath();
    try {
      return await execText(adbPath, adbArgv(args), opts);
    } catch (error) {
      throw errorForCommand(args, error);
    }
  }

  async function runAdbBuffer(args, opts = {}) {
    const adbPath = requireAdbPath();
    try {
      return await execBuffer(adbPath, adbArgv(args), opts);
    } catch (error) {
      throw errorForCommand(args, error);
    }
  }

  async function version() {
    const adbPath = getAdbPath();
    if (!adbPath) return { available: false, adb_path: "", version: "" };
    try {
      const { stdout } = await execText(adbPath, ["version"], { timeout: 5_000 });
      const verMatch = stdout.match(/Android Debug Bridge version\s+([0-9.]+)/i);
      return {
        available: true,
        adb_path: adbPath,
        version: verMatch ? verMatch[1] : stdout.trim().split(/\r?\n/)[0] || "",
      };
    } catch (error) {
      return { available: false, adb_path: adbPath, version: "", error: String(error?.message || error) };
    }
  }

  async function listDevices() {
    const adbPath = getAdbPath();
    if (!adbPath) return [];
    const { stdout } = await runAdb(["devices", "-l"], { timeout: 8_000 });
    return parseAdbDevicesOutput(stdout);
  }

  function readSavedEndpoints() {
    const list = [];
    const envDefault = String(env.ANDROID_DEFAULT_ENDPOINT || "").trim();
    if (envDefault && /^[A-Za-z0-9._-]+:\d{1,5}$/.test(envDefault)) {
      list.push(envDefault);
    }
    try {
      if (fsImpl.existsSync(endpointsFile)) {
        const raw = fsImpl.readFileSync(endpointsFile, "utf8");
        const parsed = JSON.parse(raw);
        for (const item of Array.isArray(parsed?.endpoints) ? parsed.endpoints : []) {
          const ep = String(item || "").trim();
          if (ep && /^[A-Za-z0-9._-]+:\d{1,5}$/.test(ep) && !list.includes(ep)) {
            list.push(ep);
          }
        }
      }
    } catch {}
    return list.slice(0, 6);
  }

  function writeSavedEndpoints(endpoints) {
    try {
      const unique = [];
      for (const item of endpoints) {
        const ep = String(item || "").trim();
        if (ep && /^[A-Za-z0-9._-]+:\d{1,5}$/.test(ep) && !unique.includes(ep)) {
          unique.push(ep);
        }
      }
      // Prioritize fixed port 5555 and Tailscale 100.x endpoints first for reliable auto-reconnect
      unique.sort((a, b) => {
        const score = (ep) => (ep.endsWith(":5555") ? 4 : 0) + (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ep) ? 2 : 0);
        return score(b) - score(a);
      });
      const trimmed = unique.slice(0, 6);
      fsImpl.mkdirSync(path.dirname(endpointsFile), { recursive: true });
      fsImpl.writeFileSync(
        endpointsFile,
        `${JSON.stringify({ updatedAt: new Date().toISOString(), lastEndpoint: trimmed[0] || "", endpoints: trimmed }, null, 2)}\n`,
        "utf8",
      );
      return trimmed;
    } catch {
      return [];
    }
  }

  function rememberEndpoint(endpoint) {
    const ep = String(endpoint || "").trim();
    if (!ep || !/^[A-Za-z0-9._-]+:\d{1,5}$/.test(ep)) return readSavedEndpoints();
    const existing = readSavedEndpoints().filter((item) => item !== ep);
    return writeSavedEndpoints([ep, ...existing]);
  }

  const failedEndpoints = new Map();
  async function reconnectSavedEndpoints({ timeoutMs = 3_500 } = {}) {
    const allCandidates = readSavedEndpoints();
    const cooling = allCandidates.filter(ep => (failedEndpoints.get(ep) || 0) > Date.now());
    const candidates = allCandidates.filter(ep => !cooling.includes(ep));
    if (!candidates.length) candidates.push(...allCandidates);
    const attempts = [];
    for (const ep of candidates) {
      const idx = ep.lastIndexOf(":");
      const host = ep.slice(0, idx);
      const port = Number(ep.slice(idx + 1));
      try {
        const { stdout, stderr } = await runAdb(["connect", ep], { timeout: timeoutMs });
        const output = `${stdout}\n${stderr}`.trim();
        const ok = /connected to|already connected/i.test(output) && !/cannot connect|failed to connect|unable to connect/i.test(output);
        attempts.push({ endpoint: ep, ok, output: output.replace(/[\r\n]+/g, " ").slice(0, 320) });
        if (ok) {
          failedEndpoints.delete(ep);
          rememberEndpoint(ep);
          return { ok: true, connected_endpoint: ep, host, port, attempts };
        }
        failedEndpoints.set(ep, Date.now() + 60_000);
      } catch (error) {
        const output = String(error?.message || error).replace(/[\r\n]+/g, " ").slice(0, 320);
        attempts.push({ endpoint: ep, ok: false, output });
        failedEndpoints.set(ep, Date.now() + 60_000);
      }
    }
    return { ok: false, connected_endpoint: "", attempts };
  }

  async function resolveSerial(requestedSerial = "") {
    let devices = await listDevices();
    let online = devices.filter((d) => d.online);
    let reconnectResult = null;
    if (requestedSerial) {
      let exact = devices.find((d) => d.serial === requestedSerial);
      if ((!exact || !exact.online) && autoReconnectEnabled && requestedSerial.includes(":")) {
        const idx = requestedSerial.lastIndexOf(":");
        await connect({ host: requestedSerial.slice(0, idx), port: Number(requestedSerial.slice(idx + 1)), timeoutMs: 4_000 }).catch(() => {});
        devices = await listDevices();
        online = devices.filter((d) => d.online);
        exact = devices.find((d) => d.serial === requestedSerial);
      }
      if (!exact) throw new Error(`未找到指定设备：${requestedSerial}（当前在线：${online.map((d) => d.serial).join(", ") || "无"}）`);
      if (!exact.online) throw new Error(`设备 ${requestedSerial} 当前状态为 ${exact.state}，无法操作`);
      return exact.serial;
    }
    if (online.length === 0 && autoReconnectEnabled) {
      reconnectResult = await reconnectSavedEndpoints();
      if (reconnectResult.ok) {
        devices = await listDevices();
        online = devices.filter((d) => d.online);
      }
    }
    if (online.length === 0) {
      if (devices.length > 0) {
        throw new Error(`发现 ${devices.length} 台设备但均未就绪：${devices.map((d) => `${d.serial}(${d.state})`).join(", ")}`);
      }
      const saved = readSavedEndpoints();
      const hint = saved.length
        ? `（自动重连失败：${(reconnectResult?.attempts || []).map(a => `${a.endpoint}: ${a.output}`).join("; ") || saved.join(", ")}；请确认手机无线调试或 5555 持久端口已开启，或插一下 USB 线重新激活 5555）`
        : "请先通过 USB 或 android_pair / android_connect 连接手机。";
      throw new Error(`未检测到在线 Android 设备。${hint}`);
    }
    if (online.length === 1) return online[0].serial;
    // If the exact same phone is attached over both USB and wireless tcpip, prefer low-latency USB cleanly
    const usbOnline = online.filter((d) => !d.wireless);
    if (usbOnline.length === 1 && online.length === 2) {
      const wireless = online.find(d => d.wireless);
      try {
        const a = (await runAdb(["-s", usbOnline[0].serial, "shell", "getprop", "ro.serialno"], { timeout: 3000 })).stdout.trim();
        const b = (await runAdb(["-s", wireless.serial, "shell", "getprop", "ro.serialno"], { timeout: 3000 })).stdout.trim();
        if (a && b && a === b) return usbOnline[0].serial;
      } catch {}
    }
    throw new Error(`检测到多台在线设备（${online.map((d) => d.serial).join(", ")}），请通过 device_id 参数明确指定目标设备。`);
  }

  async function pair({ host, port, pairingCode, connectPort }) {
    const cleanHost = validateEndpointHost(host);
    const cleanPort = validatePort(port, "port");
    const cleanCode = validatePairingCode(pairingCode);
    const endpoint = `${cleanHost}:${cleanPort}`;
    const { stdout, stderr } = await runAdb(["pair", endpoint, cleanCode], { timeout: 20_000 });
    const output = `${stdout}\n${stderr}`.trim();
    const paired = /successfully paired/i.test(output);
    let connectResult = null;
    if (paired && connectPort) {
      connectResult = await connect({ host: cleanHost, port: connectPort });
    }
    return {
      ok: paired,
      endpoint,
      output,
      connected: connectResult,
    };
  }

  async function connect({ host, port, timeoutMs = 15_000 }) {
    const cleanHost = validateEndpointHost(host);
    const cleanPort = validatePort(port, "port");
    const endpoint = `${cleanHost}:${cleanPort}`;
    const { stdout, stderr } = await runAdb(["connect", endpoint], { timeout: timeoutMs });
    const output = `${stdout}\n${stderr}`.trim();
    const ok = /connected to|already connected/i.test(output) && !/cannot connect|failed to connect|unable to connect/i.test(output);
    const savedEndpoints = ok ? rememberEndpoint(endpoint) : readSavedEndpoints();
    return { ok, endpoint, output, saved_endpoints: savedEndpoints };
  }

  async function enableTcpip({ serial = "", port = 5555, rememberHost = "" } = {}) {
    const cleanPort = validatePort(port, "port");
    const devices = await listDevices();
    const online = devices.filter((d) => d.online);
    let targetSerial = serial;
    if (!targetSerial) {
      const usbOnline = online.filter(d => !d.wireless);
      if (usbOnline.length > 1) throw new Error(`检测到多台 USB 设备（${usbOnline.map(d => d.serial).join(", ")}），请通过 device_id 明确指定目标设备。`);
      targetSerial = usbOnline.length === 1 ? usbOnline[0].serial : await resolveSerial("");
    }
    const targetDevice = online.find((d) => d.serial === targetSerial);
    const viaUsb = Boolean(targetDevice && !targetDevice.wireless);

    // Detect phone's Tailscale & Wi-Fi IP before switching adbd into tcpip mode
    let detectedIps = { tailscale: "", wifi: "", all: [] };
    try {
      const { stdout } = await runAdb(["-s", targetSerial, "shell", "ip", "-f", "inet", "addr", "show"], { timeout: 8_000 });
      detectedIps = parsePhoneIpAddresses(stdout);
    } catch {}

    const { stdout, stderr } = await runAdb(["-s", targetSerial, "tcpip", String(cleanPort)], { timeout: 12_000 });
    const tcpipOutput = `${stdout}\n${stderr}`.trim();
    await sleepFn(1_500);

    const candidateHosts = [];
    if (rememberHost) candidateHosts.push(validateEndpointHost(rememberHost));
    if (detectedIps.tailscale && !candidateHosts.includes(detectedIps.tailscale)) candidateHosts.push(detectedIps.tailscale);
    if (detectedIps.wifi && !candidateHosts.includes(detectedIps.wifi)) candidateHosts.push(detectedIps.wifi);
    if (targetSerial.includes(":")) {
      const prevHost = targetSerial.slice(0, targetSerial.lastIndexOf(":"));
      if (prevHost && !candidateHosts.includes(prevHost)) candidateHosts.push(prevHost);
    }

    const connectedEndpoints = [];
    for (const h of candidateHosts) {
      const ep = `${h}:${cleanPort}`;
      rememberEndpoint(ep);
      try {
        const conn = await connect({ host: h, port: cleanPort, timeoutMs: 6_000 });
        if (conn.ok) connectedEndpoints.push(ep);
      } catch {}
    }

    return {
      ok: true,
      port: cleanPort,
      source_serial: targetSerial,
      via_usb: viaUsb,
      persistent_until_reboot: viaUsb,
      output: tcpipOutput,
      detected_ips: detectedIps,
      connected_endpoints: connectedEndpoints,
      saved_endpoints: readSavedEndpoints(),
      note: viaUsb
        ? `已通过 USB 激活持久端口 ${cleanPort}（拔掉数据线后、手机重启前均可通过无线/Tailscale 自动重连）。`
        : `已在无线会话下切换至端口 ${cleanPort}（注意：若要息屏/切网后长期不掉线，建议插一次 USB 线执行本操作）。`,
    };
  }

  async function disconnect({ host, port }) {
    const args = host ? ["disconnect", port ? `${validateEndpointHost(host)}:${validatePort(port, "port")}` : validateEndpointHost(host)] : ["disconnect"];
    const { stdout, stderr } = await runAdb(args, { timeout: 10_000 });
    return { ok: true, output: `${stdout}\n${stderr}`.trim() };
  }

  async function getScreenSize(serial) {
    const { stdout } = await runAdb(["-s", serial, "shell", "wm", "size"], { timeout: 8_000 });
    const override = stdout.match(/Override size:\s*(\d+)x(\d+)/i);
    const physical = stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    const m = override || physical;
    return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1080, height: 2400 };
  }

  async function getForegroundInfo(serial) {
    try {
      const { stdout } = await runAdb(["-s", serial, "shell", "dumpsys", "window", "windows"], { timeout: 8_000 });
      const parsed = parseForegroundActivity(stdout);
      const locked = /mShowingLockscreen=true|isStatusBarKeyguard=true|mDreamingLockscreen=true/i.test(stdout);
      if (parsed.package_name) return { ...parsed, screen_locked: locked };
    } catch {
      // fallback to activity dumpsys below
    }
    try {
      const { stdout } = await runAdb(["-s", serial, "shell", "dumpsys", "activity", "activities"], { timeout: 8_000 });
      const parsed = parseForegroundActivity(stdout);
      return { ...parsed, screen_locked: false };
    } catch {
      return { package_name: "", activity: "", screen_locked: false };
    }
  }

  async function getDeviceInfo(serial) {
    const props = [
      ["manufacturer", "ro.product.manufacturer"],
      ["brand", "ro.product.brand"],
      ["model", "ro.product.model"],
      ["market_name", "ro.product.marketname"],
      ["android_version", "ro.build.version.release"],
      ["sdk_int", "ro.build.version.sdk"],
      ["hyperos_version", "ro.mi.os.version.name"],
      ["miui_version", "ro.miui.ui.version.name"],
    ];
    const info = { serial };
    const [screen, fg, propRes, imeRes] = await Promise.all([
      getScreenSize(serial).catch(() => ({ width: 0, height: 0 })),
      getForegroundInfo(serial).catch(() => ({ package_name: "", activity: "", screen_locked: false })),
      runAdb(["-s", serial, "shell", "getprop"], { timeout: 8_000 }).catch(() => ({ stdout: "" })),
      runAdb(["-s", serial, "shell", "ime", "list", "-s"], { timeout: 6_000 }).catch(() => ({ stdout: "" })),
    ]);
    const propMap = new Map();
    for (const line of String(propRes.stdout || "").split(/\r?\n/)) {
      const m = /^\[([^\]]+)\]:\s*\[([^\]]*)\]/.exec(line.trim());
      if (m) propMap.set(m[1], m[2]);
    }
    for (const [key, propKey] of props) {
      info[key] = propMap.get(propKey) || "";
    }
    info.screen_size = screen;
    info.foreground_package = fg.package_name;
    info.foreground_activity = fg.activity;
    info.screen_locked = fg.screen_locked;
    info.is_xiaomi_hyperos = /xiaomi|redmi|poco/i.test(`${info.manufacturer} ${info.brand}`) || Boolean(info.hyperos_version || info.miui_version);
    const imes = String(imeRes.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    info.adb_keyboard_installed = imes.some((ime) => /adbkeyboard/i.test(ime));
    info.imes = imes;
    return info;
  }

  async function dumpUiXml(serial) {
    // Fast path: stream directly from /dev/tty without touching /sdcard
    try {
      const { stdout } = await runAdb(["-s", serial, "exec-out", "uiautomator", "dump", "/dev/tty"], { timeout: 15_000 });
      const idx = stdout.indexOf("<hierarchy");
      if (idx >= 0) {
        const endIdx = stdout.lastIndexOf("</hierarchy>");
        if (endIdx > idx) return stdout.slice(idx, endIdx + "</hierarchy>".length);
      }
    } catch {
      // Fallback below
    }
    const remotePath = `/data/local/tmp/codex_android_ui_${randomUUID()}.xml`;
    let stdout;
    try {
      await runAdb(["-s", serial, "shell", "uiautomator", "dump", remotePath], { timeout: 15_000 });
      ({ stdout } = await runAdb(["-s", serial, "exec-out", "cat", remotePath], { timeout: 10_000 }));
    } finally {
      await runAdb(["-s", serial, "shell", "rm", "-f", remotePath], { timeout: 5_000 }).catch(() => {});
    }
    const idx = stdout.indexOf("<hierarchy");
    if (idx < 0) {
      throw new Error("uiautomator 无法获取当前界面的控件树（可能正处于锁屏、视频播放或 FLAG_SECURE 安全页面）。");
    }
    return stdout.slice(idx);
  }

  async function screencap(serial) {
    const { stdout } = await runAdbBuffer(["-s", serial, "exec-out", "screencap", "-p"], { timeout: 20_000 });
    if (!stdout || stdout.length < 32 || stdout[0] !== 0x89 || stdout[1] !== 0x50) {
      throw new Error("手机截屏返回空数据（可能处于锁屏或银行/支付类 FLAG_SECURE 防截屏页面）。");
    }
    return stdout;
  }

  async function tap(serial, x, y) {
    const rx = Math.round(Number(x));
    const ry = Math.round(Number(y));
    await runAdb(["-s", serial, "shell", "input", "tap", String(rx), String(ry)], { timeout: 10_000 });
    return { x: rx, y: ry };
  }

  async function longPress(serial, x, y, durationMs = 700) {
    const rx = Math.round(Number(x));
    const ry = Math.round(Number(y));
    const dur = Math.max(250, Math.min(5000, Math.round(Number(durationMs || 700))));
    await runAdb(["-s", serial, "shell", "input", "swipe", String(rx), String(ry), String(rx), String(ry), String(dur)], { timeout: 10_000 });
    return { x: rx, y: ry, duration_ms: dur };
  }

  async function swipe(serial, x1, y1, x2, y2, durationMs = 300) {
    const coords = [x1, y1, x2, y2].map((v) => Math.round(Number(v)));
    const dur = Math.max(50, Math.min(5000, Math.round(Number(durationMs || 300))));
    await runAdb(["-s", serial, "shell", "input", "swipe", ...coords.map(String), String(dur)], { timeout: 10_000 });
    return { from: [coords[0], coords[1]], to: [coords[2], coords[3]], duration_ms: dur };
  }

  async function keyEvent(serial, key) {
    const keycode = resolveKeyCode(key);
    await runAdb(["-s", serial, "shell", "input", "keyevent", keycode], { timeout: 10_000 });
    return { keycode };
  }

  async function clearFocusedInput(serial, count = 24) {
    const n = Math.max(1, Math.min(80, Math.round(Number(count || 24))));
    try {
      await runAdb(["-s", serial, "shell", "input", "keycombination", "113", "29"], { timeout: 6_000 });
    } catch {
      try {
        await runAdb(["-s", serial, "shell", "input", "keyevent", "KEYCODE_CTRL_LEFT", "KEYCODE_A"], { timeout: 6_000 });
      } catch {
        await runAdb(["-s", serial, "shell", "input", "keyevent", "KEYCODE_MOVE_END"], { timeout: 6_000 }).catch(() => {});
        await runAdb(["-s", serial, "shell", "input", "keyevent", ...Array(n).fill("KEYCODE_DEL")], { timeout: 10_000 });
        return;
      }
    }
    await runAdb(["-s", serial, "shell", "input", "keyevent", "KEYCODE_DEL"], { timeout: 6_000 });
  }

  async function inputText(serial, text, { clearFirst = false, pressEnter = false } = {}) {
    const value = String(text ?? "");
    if (value.includes("\0") || (value.isWellFormed && !value.isWellFormed())) {
      throw new Error("文本无法无损传递，未清除原输入。");
    }
    if (clearFirst) {
      await clearFocusedInput(serial, 32);
    }
    let method = "adb_input_text";
    if (value.length > 0) {
      if (isPurePrintableAscii(value)) {
        // The native input command translates %s into a space. A literal %s must span two inputs.
        for (const part of value.split(/(?<=%)(?=s)/)) {
          await runAdb(["-s", serial, "shell", "input", "text", part.replaceAll(" ", "%s")], { timeout: 12_000 });
        }
      } else {
        // Unicode / Chinese input path: prefer ADBKeyboard broadcast if installed
        const imeList = await runAdb(["-s", serial, "shell", "ime", "list", "-s"], { timeout: 6_000 }).catch(() => ({ stdout: "" }));
        const hasAdbKeyboard = /com\.android\.adbkeyboard\/\.AdbIME/i.test(imeList.stdout);
        if (hasAdbKeyboard) {
          const prevIme = (await runAdb(["-s", serial, "shell", "settings", "get", "secure", "default_input_method"], { timeout: 5_000 }).catch(() => ({ stdout: "" }))).stdout.trim();
          if (!prevIme || prevIme === "null") throw new Error("无法确认原输入法，未切换。");
          const needSwitch = !/^com\.android\.adbkeyboard\//i.test(prevIme);
          if (needSwitch) {
            await runAdb(["-s", serial, "shell", "ime", "set", "com.android.adbkeyboard/.AdbIME"], { timeout: 5_000 });
          }
          const b64 = Buffer.from(value, "utf8").toString("base64");
          try {
            await runAdb(["-s", serial, "shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "-p", "com.android.adbkeyboard", "--es", "msg", b64], { timeout: 10_000 });
          } finally {
            if (needSwitch) await runAdb(["-s", serial, "shell", "ime", "set", prevIme], { timeout: 5_000 }).catch(() => { throw new Error("输入法恢复未确认，请检查手机输入法。"); });
          }
          method = "adb_keyboard_b64";
        } else {
          // Android 12+ cmd clipboard fallback attempt (verify output didn't fail silently on Android 15/16)
          try {
            const clipRes = await runAdb(["-s", serial, "shell", "cmd", "clipboard", "set", "text", value], { timeout: 8_000 });
            const clipOut = `${clipRes.stdout}\n${clipRes.stderr}`.trim();
            if (/unknown\s+command|can'?t\s+find|exception|error|denied|not\s+found|usage:/i.test(clipOut)) {
              throw new Error(clipOut || "clipboard command unsupported");
            }
            await runAdb(["-s", serial, "shell", "input", "keyevent", "KEYCODE_PASTE"], { timeout: 8_000 });
            method = "clipboard_paste";
          } catch {
            throw new Error(
              "Android 原生 `adb shell input text` 仅支持英文/数字，当前手机未安装 ADBKeyboard 且系统剪贴板命令不可用。若需稳定输入中文，建议在手机安装开源 ADBKeyboard（com.android.adbkeyboard）并启用输入法，或改为先输入英文/拼音关键词。",
            );
          }
        }
      }
    }
    if (pressEnter) {
      await keyEvent(serial, "enter");
    }
    return { method, length: value.length, pressed_enter: Boolean(pressEnter) };
  }

  async function resolveLink(serial, url) {
    const { stdout } = await runAdb(["-s", serial, "shell", "cmd", "package", "resolve-activity", "--brief",
      "-a", "android.intent.action.VIEW", "-d", validatedLink(url)], { timeout: 8_000 });
    const match = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\/([A-Za-z0-9_.$-]+)$/m.exec(stdout.trim());
    return match ? { package_name: match[1], activity: match[2] } : null;
  }

  async function openApp(serial, { app = "", activity = "", url = "", resolvedTarget = null }) {
    if (url) {
      const cleanUrl = validatedLink(url);
      await runAdb(["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", cleanUrl,
        ...(resolvedTarget ? ["-p", resolvedTarget.package_name] : [])], { timeout: 12_000 });
      return { launched: cleanUrl, mode: "url" };
    }
    const pkg = resolveAppAlias(app);
    if (!pkg || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(pkg)) {
      throw new Error(`无效的应用名或包名：${app}`);
    }
    if (activity) {
      const cleanAct = String(activity).trim();
      if (!/^[A-Za-z0-9_.$-]+$/.test(cleanAct)) throw new Error(`无效的 Activity 名：${cleanAct}`);
      await runAdb(["-s", serial, "shell", "am", "start", "-n", `${pkg}/${cleanAct}`], { timeout: 12_000 });
      return { launched: `${pkg}/${cleanAct}`, package_name: pkg, mode: "component" };
    }
    await runAdb(["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], { timeout: 12_000 });
    return { launched: pkg, package_name: pkg, mode: "launcher" };
  }

  async function listPackages(serial, { filter = "", thirdPartyOnly = true } = {}) {
    const args = ["-s", serial, "shell", "pm", "list", "packages"];
    if (thirdPartyOnly) args.push("-3");
    const { stdout } = await runAdb(args, { timeout: 12_000 });
    const needle = String(filter || "").trim().toLowerCase();
    return stdout
      .split(/\r?\n/)
      .map((line) => line.replace(/^package:/, "").trim())
      .filter(Boolean)
      .filter((pkg) => !needle || pkg.toLowerCase().includes(needle))
      .sort();
  }

  return {
    getAdbPath,
    version,
    listDevices,
    readSavedEndpoints,
    rememberEndpoint,
    reconnectSavedEndpoints,
    resolveSerial,
    pair,
    connect,
    enableTcpip,
    disconnect,
    getScreenSize,
    getForegroundInfo,
    getDeviceInfo,
    dumpUiXml,
    screencap,
    tap,
    longPress,
    swipe,
    keyEvent,
    clearFocusedInput,
    inputText,
    resolveLink,
    openApp,
    listPackages,
  };
}
