#!/usr/bin/env node

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { APP_ALIASES, createAdbClient, resolveAppAlias } from "./adb-client.mjs";
import { evaluateActionGuard, inspectSensitiveContext, normalizeGuardMode } from "./guard.mjs";
import { AndroidSnapshotCache, extractCompactElements } from "./ui-parser.mjs";
import { createActionCheck } from "./action-context.mjs";
import { runAndroidWorkflow } from "./workflow.mjs";

const execFileAsync = promisify(execFile);

const SERVER_NAME = "codex-android-control";
const SERVER_VERSION = "0.1.0";
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const SOM_SCRIPT = path.join(SRC_DIR, "som-annotate.py");
const OUTPUT_ROOT = path.resolve(process.env.ANDROID_CONTROL_OUTPUT_DIR || path.join(os.homedir(), ".codex", "tmp", "android-control"));
const SCREENSHOT_DIR = path.join(OUTPUT_ROOT, "screenshots");

const ALLOWED_OUTPUT_ROOTS = [...new Set([
  OUTPUT_ROOT,
  path.resolve(os.tmpdir()),
  ...String(process.env.ANDROID_CONTROL_ALLOWED_OUTPUT_DIRS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => path.resolve(s)),
])];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isPathWithin(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

function resolveSafeOutputPath(requestedPath, defaultFileName) {
  const target = requestedPath
    ? path.resolve(path.isAbsolute(String(requestedPath)) ? String(requestedPath) : path.join(SCREENSHOT_DIR, String(requestedPath)))
    : path.resolve(path.join(SCREENSHOT_DIR, defaultFileName));
  if (!ALLOWED_OUTPUT_ROOTS.some((root) => isPathWithin(target, root))) {
    throw new Error(`输出路径必须在允许目录内：${ALLOWED_OUTPUT_ROOTS.join(", ")}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  return target;
}

async function tryRenderSomPng(inputPng, outputPng, elements, maxWidth = 960) {
  if (!fs.existsSync(SOM_SCRIPT) || !elements.length) return null;
  const tempJson = path.join(OUTPUT_ROOT, `som_elements_${Date.now()}_${Math.random().toString(16).slice(2, 8)}.json`);
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });
  fs.writeFileSync(tempJson, JSON.stringify(elements), "utf8");
  const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  try {
    for (const cmd of candidates) {
      const args = cmd === "py"
        ? ["-3", SOM_SCRIPT, inputPng, outputPng, tempJson, String(maxWidth)]
        : [SOM_SCRIPT, inputPng, outputPng, tempJson, String(maxWidth)];
      try {
        const { stdout } = await execFileAsync(cmd, args, { windowsHide: true, timeout: 12_000, encoding: "utf8" });
        const parsed = JSON.parse(String(stdout || "").trim());
        if (parsed?.ok && fs.existsSync(outputPng)) return parsed;
      } catch {
        // try next python candidate
      }
    }
    return null;
  } finally {
    fs.rmSync(tempJson, { force: true });
  }
}

export const TOOLS = [
  {
    name: "android_status",
    description: "Check ADB availability, connected Android devices, guard mode, and HyperOS/Android setup tips.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "android_devices",
    description: "List all connected USB and wireless Android devices visible to ADB.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "android_pair",
    description: "Pair an Android 11+ device over Wireless Debugging using its 6-digit pairing code (optionally connecting immediately).",
    inputSchema: {
      type: "object",
      properties: {
        host: { type: "string", description: "Phone IP address (LAN or Tailscale IP)." },
        port: { type: "number", description: "Wireless Debugging pairing port shown next to the 6-digit code." },
        pairing_code: { type: "string", description: "6-digit Wireless Debugging pairing code." },
        connect_port: { type: "number", description: "Optional main Wireless Debugging port to connect immediately after pairing." },
      },
      required: ["host", "port", "pairing_code"],
    },
  },
  {
    name: "android_connect",
    description: "Connect, disconnect, auto-reconnect saved endpoints, or enable persistent TCP/IP port 5555 (best via USB so it survives Wi-Fi/5G switches until reboot).",
    inputSchema: {
      type: "object",
      properties: {
        host: { type: "string", description: "Phone IP address (required for connect; optional for enable_tcpip as preferred host)." },
        port: { type: "number", description: "Wireless Debugging connection port (or TCP/IP port for enable_tcpip, default 5555)." },
        device_id: { type: "string", description: "Target device serial (used with enable_tcpip)." },
        action: {
          type: "string",
          enum: ["connect", "disconnect", "reconnect", "enable_tcpip"],
          description: "Defaults to connect. Use enable_tcpip (ideally while USB-connected) to pin port 5555 and auto-save Tailscale/Wi-Fi IPs; use reconnect to retry saved endpoints.",
        },
      },
    },
  },
  {
    name: "android_snapshot",
    description: "Capture a T0 compact Android UI snapshot with pruned [e1..eN] element refs, password redaction, sensitive-screen detection, incremental diff, and optional Set-of-Marks annotated screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        device_id: { type: "string", description: "Target ADB serial (optional when only 1 device is online)." },
        include_screenshot: { type: "boolean", description: "Capture PNG screenshot (default false for fast XML-only snapshot)." },
        annotate: { type: "boolean", description: "Render Set-of-Marks [e1..eN] overlay when include_screenshot is true (default true)." },
        include_image_data: { type: "boolean", description: "Return base64 PNG image block in MCP response (default false)." },
        diff_only: { type: "boolean", description: "If true and screen is unchanged since last snapshot, omit full element list." },
        max_elements: { type: "number", description: "Max elements to return (10-250, default 120)." },
        max_width: { type: "number", description: "Max width for annotated SoM PNG (default 960)." },
      },
    },
  },
  {
    name: "android_act",
    description: "Act on an element ref (e.g. e12) from android_snapshot: tap, double_tap, long_press, input, or clear_and_input. Automatically enforces payment/bank/password/destructive guardrails.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from android_snapshot, e.g. e12." },
        snapshot_id: { type: "string", description: "Snapshot id. Required when the ref has changed meaning on this device." },
        device_id: { type: "string" },
        action: {
          type: "string",
          enum: ["tap", "double_tap", "long_press", "input", "clear_and_input"],
          description: "Action to perform (default tap).",
        },
        text: { type: "string", description: "Text to input when action is input or clear_and_input." },
        press_enter: { type: "boolean", description: "Press Enter after typing." },
        duration_ms: { type: "number", description: "Duration in ms for long_press (default 700)." },
        confirm_sensitive: { type: "boolean", description: "Only set true AFTER explicit user confirmation on a guarded action." },
        confirm_reason: { type: "string", description: "Short summary of user confirmation when confirm_sensitive is true." },
      },
      required: ["ref"],
    },
  },
  {
    name: "android_tap",
    description: "Tap, double-tap, or long-press physical pixel coordinates (x, y) with security guard enforcement.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        device_id: { type: "string" },
        action: { type: "string", enum: ["tap", "double_tap", "long_press"] },
        duration_ms: { type: "number" },
        confirm_sensitive: { type: "boolean" },
        confirm_reason: { type: "string" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "android_swipe",
    description: "Scroll in a direction (up/down/left/right) or swipe between explicit pixel coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        device_id: { type: "string" },
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Directional scroll (down = drag finger up to reveal lower content)." },
        distance_ratio: { type: "number", description: "Swipe span ratio 0.15-0.85 (default 0.55)." },
        x1: { type: "number" },
        y1: { type: "number" },
        x2: { type: "number" },
        y2: { type: "number" },
        duration_ms: { type: "number" },
        confirm_sensitive: { type: "boolean" },
        confirm_reason: { type: "string" },
      },
    },
  },
  {
    name: "android_type",
    description: "Type ASCII or Unicode/Chinese text into the currently focused field (supports ADBKeyboard and Android clipboard fallback).",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        device_id: { type: "string" },
        clear_first: { type: "boolean" },
        press_enter: { type: "boolean" },
        confirm_sensitive: { type: "boolean" },
        confirm_reason: { type: "string" },
      },
      required: ["text"],
    },
  },
  {
    name: "android_key",
    description: "Send an Android key event (home, back, recents, enter, delete, wakeup, sleep, volume_up, volume_down, etc.).",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        confirm_sensitive: { type: "boolean" },
        confirm_reason: { type: "string" },
        device_id: { type: "string" },
      },
      required: ["key"],
    },
  },
  {
    name: "android_open_app",
    description: "Launch an Android app by Chinese/English alias (e.g. 微信, 飞书, 小红书, 设置), package name, component, or URL deep link. Guarded for payment/banking apps.",
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", description: "App alias or Android package name." },
        activity: { type: "string", description: "Optional activity class." },
        url: { type: "string", description: "Optional URL or app deep link." },
        device_id: { type: "string" },
        confirm_sensitive: { type: "boolean" },
        confirm_reason: { type: "string" },
      },
    },
  },
  {
    name: "android_list_apps",
    description: "List installed Android app package names (default third-party apps only).",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string" },
        third_party_only: { type: "boolean" },
        device_id: { type: "string" },
      },
    },
  },
  {
    name: "android_wait_for",
    description: "Wait until a text, resource_id, or package appears or disappears in the Android UI hierarchy.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Substring to match in element name/text/content_desc." },
        resource_id: { type: "string", description: "Substring to match in element resource_id." },
        package_name: { type: "string", description: "Expected foreground package name." },
        state: { type: "string", enum: ["visible", "hidden"], description: "Default visible." },
        timeout_ms: { type: "number", description: "Max wait time in ms (default 10000)." },
        interval_ms: { type: "number", description: "Poll interval in ms (default 500)." },
        device_id: { type: "string" },
      },
    },
  },
  {
    name: "android_screenshot",
    description: "Capture a PNG screenshot from the Android device to the allowed output directory.",
    inputSchema: {
      type: "object",
      properties: {
        device_id: { type: "string" },
        path: { type: "string", description: "Optional output PNG path inside allowed output root." },
        include_data: { type: "boolean", description: "Also include base64 PNG image block in response." },
      },
    },
  },
  {
    name: "android_device_info",
    description: "Read device model, brand, HyperOS/MIUI/Android version, screen size, foreground app, lock status, and IME status.",
    inputSchema: {
      type: "object",
      properties: {
        device_id: { type: "string" },
      },
    },
  },
  {
    name: "android_workflow",
    description: "Run a chained multi-step Android workflow supporting $0.result.xxx references, per-step security guardrails, and automatic failure screenshot capture.",
    inputSchema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              tool: { type: "string" },
              args: { type: "object" },
            },
            required: ["tool"],
          },
        },
        stop_on_error: { type: "boolean" },
        step_delay_ms: { type: "number" },
        device_id: { type: "string" },
      },
      required: ["steps"],
    },
  },
];

export function createAndroidMcpRuntime(options = {}) {
  const adb = options.adbClient || createAdbClient(options.adbOptions || {});
  const cache = options.snapshotCache || new AndroidSnapshotCache(30);
  const guardMode = normalizeGuardMode(options.guardMode);
  const checkAction = createActionCheck(adb, guardMode);

  async function dispatch(name, args = {}) {
    switch (name) {
      case "android_status": {
        const ver = await adb.version();
        const devices = ver.available ? await adb.listDevices().catch(() => []) : [];
        const savedEndpoints = typeof adb.readSavedEndpoints === "function" ? adb.readSavedEndpoints() : [];
        return {
          ok: true,
          server: SERVER_NAME,
          version: SERVER_VERSION,
          adb: ver,
          guard_mode: guardMode,
          device_count: devices.length,
          online_count: devices.filter((d) => d.online).length,
          devices,
          saved_endpoints: savedEndpoints,
          output_root: OUTPUT_ROOT,
          setup_hints: {
            xiaomi_hyperos: "红米/小米需在「开发者选项」同时开启：1) 无线调试  2) USB 调试（安全设置）",
            persistent_5555: "长期无线不断线：插一次 USB 数据线执行 android_connect(action='enable_tcpip') 激活 5555 端口后拔线，手机重启前掉线自动重连",
            oppo_vivo: "OPPO/一加开启「禁止权限监控」；vivo/iQOO 开启「USB 模拟点击」",
            chinese_input: "纯中文输入推荐手机安装开源 ADBKeyboard（com.android.adbkeyboard）",
          },
        };
      }

      case "android_devices": {
        const ver = await adb.version();
        if (!ver.available) {
          return { ok: false, error: "未安装 ADB (platform-tools)", devices: [] };
        }
        const devices = await adb.listDevices();
        return { ok: true, count: devices.length, online_count: devices.filter((d) => d.online).length, devices };
      }

      case "android_pair": {
        return adb.pair({
          host: args.host,
          port: args.port,
          pairingCode: args.pairing_code,
          connectPort: args.connect_port,
        });
      }

      case "android_connect": {
        const act = String(args.action || "connect").toLowerCase();
        if (act === "disconnect") {
          return adb.disconnect({ host: args.host, port: args.port });
        }
        if (act === "reconnect") {
          return adb.reconnectSavedEndpoints();
        }
        if (act === "enable_tcpip") {
          return adb.enableTcpip({
            serial: args.device_id || "",
            port: args.port || 5555,
            rememberHost: args.host || "",
          });
        }
        if (!args.host) throw new Error("连接无线 ADB 时必须提供 host");
        if (!args.port) throw new Error("连接无线 ADB 时必须提供 port");
        return adb.connect({ host: args.host, port: args.port });
      }

      case "android_device_info": {
        const serial = await adb.resolveSerial(args.device_id);
        const info = await adb.getDeviceInfo(serial);
        return { ok: true, ...info };
      }

      case "android_list_apps": {
        const serial = await adb.resolveSerial(args.device_id);
        const packages = await adb.listPackages(serial, {
          filter: args.filter || "",
          thirdPartyOnly: args.third_party_only !== false,
        });
        return { ok: true, device_id: serial, count: packages.length, packages, aliases: APP_ALIASES };
      }

      case "android_screenshot": {
        const serial = await adb.resolveSerial(args.device_id);
        const png = await adb.screencap(serial);
        const target = resolveSafeOutputPath(args.path, `android_${Date.now()}.png`);
        fs.writeFileSync(target, png);
        const payload = { ok: true, device_id: serial, path: target, bytes: png.length };
        if (args.include_data === true) {
          payload._image_base64 = png.toString("base64");
        }
        return payload;
      }

      case "android_snapshot": {
        const serial = await adb.resolveSerial(args.device_id);
        const [screen, fg, xml] = await Promise.all([
          adb.getScreenSize(serial),
          adb.getForegroundInfo(serial),
          adb.dumpUiXml(serial),
        ]);
        const parsed = extractCompactElements(xml, {
          maxElements: args.max_elements || 120,
          screenWidth: screen.width,
          screenHeight: screen.height,
        });
        const packageName = fg.package_name || parsed.package_name;
        const activity = fg.activity || "";
        let screenshotPath = "";
        let somPath = "";
        let imageBase64 = "";

        if (args.include_screenshot === true) {
          try {
            const png = await adb.screencap(serial);
            screenshotPath = resolveSafeOutputPath("", `snap_${Date.now()}.png`);
            fs.writeFileSync(screenshotPath, png);
            if (args.annotate !== false) {
              const candidateSom = resolveSafeOutputPath("", `som_${Date.now()}.png`);
              const somRes = await tryRenderSomPng(screenshotPath, candidateSom, parsed.elements, Number(args.max_width || 960));
              if (somRes?.ok) {
                somPath = candidateSom;
                if (args.include_image_data === true) {
                  imageBase64 = fs.readFileSync(somPath).toString("base64");
                }
              }
            }
            if (!imageBase64 && args.include_image_data === true) {
              imageBase64 = png.toString("base64");
            }
          } catch (capErr) {
            screenshotPath = "";
            somPath = "";
            parsed.screenshot_warning = String(capErr?.message || capErr);
          }
        }

        const { entry, diff } = cache.store({
          deviceId: serial,
          packageName,
          activity,
          screenSize: screen,
          elements: parsed.elements,
          screenshotPath,
          somPath,
        });

        const unchanged = args.diff_only === true && diff.has_previous && !diff.changed;
        const payload = {
          ok: true,
          device_id: serial,
          snapshot_id: entry.snapshot_id,
          package_name: packageName,
          activity,
          screen_locked: fg.screen_locked,
          screen_size: screen,
          sensitive_screen: entry.guard_context.sensitive,
          sensitive_findings: entry.guard_context.findings,
          screenshot_path: screenshotPath || undefined,
          som_path: somPath || undefined,
          screenshot_warning: parsed.screenshot_warning,
          count: entry.elements.length,
          total_candidates: parsed.total_candidates,
          truncated: parsed.truncated,
          diff: {
            has_previous: diff.has_previous,
            changed: diff.changed,
            package_changed: diff.package_changed,
            added_count: diff.added_count,
            removed_count: diff.removed_count,
          },
          elements: unchanged ? [] : (args.diff_only === true && diff.has_previous ? diff.added : entry.elements),
          omitted_unchanged: unchanged,
        };
        if (imageBase64) payload._image_base64 = imageBase64;
        return payload;
      }

      case "android_act": {
        const requested = args.snapshot_id && !args.device_id ? "" : await adb.resolveSerial(args.device_id);
        const snap = cache.get(args.snapshot_id, requested);
        if (!snap) {
          if (args.snapshot_id) throw new Error("快照已过期或不属于当前设备，请重新调用 android_snapshot。");
          throw new Error("未找到可用的手机快照，请先调用 android_snapshot 获取界面元素 [e1..eN]。");
        }
        const ref = String(args.ref || "").trim();
        if (!args.snapshot_id && snap.reused?.has(ref)) throw new Error("控件编号已改变，请指定最新 snapshot_id。");
        const element = snap.by_ref.get(ref);
        if (!element) {
          throw new Error(`快照 ${snap.snapshot_id} 中不存在元素 ${args.ref}，请重新调用 android_snapshot。`);
        }
        const serial = requested || await adb.resolveSerial(snap.device_id);
        const action = String(args.action || "tap").toLowerCase();
        const guard = await checkAction(serial, action, args, { snapshot: snap, element });
        if (!guard.allowed) {
          return { ok: false, ...guard, device_id: serial, ref: element.ref, element_name: element.name };
        }

        const [cx, cy] = element.center;
        if (action === "tap") {
          await adb.tap(serial, cx, cy);
        } else if (action === "double_tap") {
          await adb.tap(serial, cx, cy);
          await sleep(110);
          await adb.tap(serial, cx, cy);
        } else if (action === "long_press") {
          await adb.longPress(serial, cx, cy, args.duration_ms || 700);
        } else if (action === "input" || action === "clear_and_input") {
          await adb.tap(serial, cx, cy);
          await sleep(220);
          const focused = await checkAction(serial, "type", args, { snapshot: snap, expected: element, focus: true });
          if (!focused.allowed) return { ok: false, ...focused, device_id: serial, tapped: true };
          const typeRes = await adb.inputText(serial, args.text ?? "", {
            clearFirst: action === "clear_and_input",
            pressEnter: args.press_enter === true,
          });
          return {
            ok: true,
            device_id: serial,
            snapshot_id: snap.snapshot_id,
            ref: element.ref,
            action,
            center: [cx, cy],
            input: typeRes,
            guard_confirmed: guard.confirmedByUser === true,
          };
        } else {
          throw new Error(`不支持的 android_act 动作：${action}`);
        }
        return {
          ok: true,
          device_id: serial,
          snapshot_id: snap.snapshot_id,
          ref: element.ref,
          element_name: element.name,
          action,
          center: [cx, cy],
          guard_confirmed: guard.confirmedByUser === true,
        };
      }

      case "android_tap": {
        const serial = await adb.resolveSerial(args.device_id);
        const action = String(args.action || "tap").toLowerCase();
        if (!["tap", "long_press", "double_tap"].includes(action)) throw new Error("未知点击类型。");
        const guard = await checkAction(serial, action, args, { point: [args.x, args.y] });
        if (!guard.allowed) {
          return { ok: false, ...guard, device_id: serial, x: args.x, y: args.y };
        }
        if (action === "long_press") {
          return { ok: true, device_id: serial, action, ...(await adb.longPress(serial, args.x, args.y, args.duration_ms || 700)) };
        }
        if (action === "double_tap") {
          const r1 = await adb.tap(serial, args.x, args.y);
          await sleep(110);
          await adb.tap(serial, args.x, args.y);
          return { ok: true, device_id: serial, action, ...r1 };
        }
        return { ok: true, device_id: serial, action: "tap", ...(await adb.tap(serial, args.x, args.y)) };
      }

      case "android_swipe": {
        const serial = await adb.resolveSerial(args.device_id);
        let { x1, y1, x2, y2 } = args;
        if (args.direction) {
          const { width, height } = await adb.getScreenSize(serial);
          const ratio = Math.max(0.15, Math.min(0.85, Number(args.distance_ratio || 0.55)));
          const cx = Math.round(width / 2);
          const cy = Math.round(height / 2);
          const dy = Math.round((height * ratio) / 2);
          const dx = Math.round((width * ratio) / 2);
          const dir = String(args.direction).toLowerCase();
          if (dir === "down") { x1 = cx; y1 = cy + dy; x2 = cx; y2 = cy - dy; }
          else if (dir === "up") { x1 = cx; y1 = cy - dy; x2 = cx; y2 = cy + dy; }
          else if (dir === "right") { x1 = cx + dx; y1 = cy; x2 = cx - dx; y2 = cy; }
          else if (dir === "left") { x1 = cx - dx; y1 = cy; x2 = cx + dx; y2 = cy; }
          else throw new Error(`不支持的滑动方向：${args.direction}`);
        }
        if ([x1, y1, x2, y2].some((v) => v === undefined || v === null || !Number.isFinite(Number(v)))) {
          throw new Error("请提供 direction 或完整坐标 (x1, y1, x2, y2)");
        }
        const guard = await checkAction(serial, "swipe", args, { point: [Number(x1), Number(y1)] });
        if (!guard.allowed) return { ok: false, ...guard, device_id: serial };
        return { ok: true, device_id: serial, ...(await adb.swipe(serial, x1, y1, x2, y2, args.duration_ms || 300)) };
      }

      case "android_type": {
        const serial = await adb.resolveSerial(args.device_id);
        const guard = await checkAction(serial, "type", args, { focus: true });
        if (!guard.allowed) return { ok: false, ...guard, device_id: serial };
        const res = await adb.inputText(serial, args.text ?? "", {
          clearFirst: args.clear_first === true,
          pressEnter: args.press_enter === true,
        });
        return { ok: true, device_id: serial, ...res };
      }

      case "android_key": {
        const serial = await adb.resolveSerial(args.device_id);
        const guard = await checkAction(serial, "key", args, { focus: true });
        if (!guard.allowed) return { ok: false, ...guard, device_id: serial };
        return { ok: true, device_id: serial, ...(await adb.keyEvent(serial, args.key)) };
      }

      case "android_open_app": {
        const serial = await adb.resolveSerial(args.device_id);
        const resolution = args.url ? await adb.resolveLink(serial, args.url) : null;
        if (args.url && !resolution?.package_name) {
          return { ok: false, blocked: true, device_id: serial, reason: "无法核实链接将交给哪个应用。请明确目标应用。" };
        }
        const resolvedPkg = resolution?.package_name || (args.app ? resolveAppAlias(args.app) : "");
        const guard = evaluateActionGuard({
          action: "open_app",
          targetPackage: resolvedPkg,
          activity: resolution?.activity || args.activity || "",
          confirmSensitive: args.confirm_sensitive === true,
          confirmReason: args.confirm_reason || "",
          guardMode,
        });
        if (!guard.allowed) return { ok: false, ...guard, device_id: serial, target_package: resolvedPkg };
        return { ok: true, device_id: serial, ...(await adb.openApp(serial, { app: args.app, activity: args.activity, url: args.url, resolvedTarget: resolution })) };
      }

      case "android_wait_for": {
        const serial = await adb.resolveSerial(args.device_id);
        const wantState = String(args.state || "visible").toLowerCase();
        const timeoutMs = Math.max(500, Math.min(60_000, Number(args.timeout_ms || 10_000)));
        const intervalMs = Math.max(150, Math.min(5_000, Number(args.interval_ms || 500)));
        const textNeedle = String(args.text || "").toLowerCase();
        const idNeedle = String(args.resource_id || "").toLowerCase();
        const pkgNeedle = String(args.package_name || "").toLowerCase();
        if (!textNeedle && !idNeedle && !pkgNeedle) {
          throw new Error("android_wait_for 至少需要提供 text、resource_id 或 package_name 之一");
        }
        const deadline = Date.now() + timeoutMs;
        let attempts = 0;
        let unknown = false;
        while (Date.now() <= deadline) {
          attempts += 1;
          const [fg, xml] = await Promise.all([
            adb.getForegroundInfo(serial).catch(() => ({ package_name: "", activity: "" })),
            textNeedle || idNeedle ? adb.dumpUiXml(serial).catch(() => "") : "",
          ]);
          const needsTree = Boolean(textNeedle || idNeedle);
          const valid = /<hierarchy\b[^>]*>[\s\S]*?<node\b[\s\S]*?<\/hierarchy>/.test(xml);
          const parsed = valid ? extractCompactElements(xml, { forGuard: true }) : { elements: [], package_name: "" };
          unknown = (needsTree && !valid) || Boolean(pkgNeedle && !fg.package_name && !parsed.package_name);
          if (unknown) {
            await sleep(Math.max(0, Math.min(intervalMs, deadline - Date.now())));
            continue;
          }
          const curPkg = (fg.package_name || parsed.package_name || "").toLowerCase();
          let matchedElement = null;
          let matched = true;
          if (pkgNeedle && !curPkg.includes(pkgNeedle)) matched = false;
          if (matched && (textNeedle || idNeedle)) {
            matchedElement = parsed.elements.find((el) => {
              const hayText = `${el.name} ${el.text} ${el.content_desc}`.toLowerCase();
              const hayId = `${el.resource_id} ${el.full_resource_id}`.toLowerCase();
              const okText = !textNeedle || hayText.includes(textNeedle);
              const okId = !idNeedle || hayId.includes(idNeedle);
              return okText && okId;
            }) || null;
            matched = Boolean(matchedElement);
          }
          if ((wantState === "visible" && matched) || (wantState === "hidden" && !matched)) {
            return {
              ok: true,
              device_id: serial,
              matched: true,
              state: wantState,
              attempts,
              package_name: fg.package_name || parsed.package_name,
              element: matchedElement,
            };
          }
          await sleep(Math.max(0, Math.min(intervalMs, deadline - Date.now())));
        }
        return {
          ok: false,
          device_id: serial,
          observation: unknown ? "unknown" : "not_matched",
          matched: false,
          state: wantState,
          attempts,
          error: unknown ? "读取当前界面失败，无法确认目标可见性。" : `等待超时（${timeoutMs}ms）：未满足 ${wantState} 条件`,
        };
      }

      case "android_workflow": {
        return runAndroidWorkflow(
          args.steps,
          (toolName, stepArgs) => dispatch(toolName, args.device_id && !stepArgs.device_id ? { ...stepArgs, device_id: args.device_id } : stepArgs),
          {
            stopOnError: args.stop_on_error !== false,
            stepDelayMs: args.step_delay_ms || 0,
            onFailure: async () => {
              try {
                const serial = await adb.resolveSerial(args.device_id);
                const png = await adb.screencap(serial);
                const failPath = resolveSafeOutputPath("", `workflow_fail_${Date.now()}.png`);
                fs.writeFileSync(failPath, png);
                return { screenshot_path: failPath };
              } catch {
                return null;
              }
            },
          },
        );
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return { dispatch, adb, cache, guardMode };
}

function formatToolResult(payload) {
  const copy = { ...payload };
  const imageBase64 = copy._image_base64;
  delete copy._image_base64;
  const content = [{ type: "text", text: JSON.stringify(copy, null, 2) }];
  if (imageBase64) {
    content.push({ type: "image", data: imageBase64, mimeType: "image/png" });
  }
  return { content, isError: copy.ok === false && copy.blocked !== true };
}

export function startStdioServer(runtime = createAndroidMcpRuntime()) {
  function send(msg) {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }
  function rpcError(id, code, message) {
    send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  }

  async function handleMessage(message) {
    const { id, method, params } = message || {};
    if (!method) return rpcError(id, -32600, "Invalid request: missing method");
    if (method.startsWith("notifications/")) return;
    try {
      if (method === "initialize") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          },
        });
        return;
      }
      if (method === "ping") {
        send({ jsonrpc: "2.0", id, result: {} });
        return;
      }
      if (method === "tools/list") {
        send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        return;
      }
      if (method === "tools/call") {
        const payload = await runtime.dispatch(params?.name, params?.arguments || {});
        send({ jsonrpc: "2.0", id, result: formatToolResult(payload) });
        return;
      }
      if (method === "resources/list") {
        send({ jsonrpc: "2.0", id, result: { resources: [] } });
        return;
      }
      if (method === "prompts/list") {
        send({ jsonrpc: "2.0", id, result: { prompts: [] } });
        return;
      }
      rpcError(id, -32601, `Method not found: ${method}`);
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(error?.message || error) }, null, 2) }],
          isError: true,
        },
      });
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (error) {
      rpcError(null, -32700, `Parse error: ${error.message}`);
      return;
    }
    handleMessage(msg).catch((error) => rpcError(msg.id, -32603, String(error?.message || error)));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  startStdioServer();
}
