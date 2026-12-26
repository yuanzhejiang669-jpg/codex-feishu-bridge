import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createAdbClient,
  formatAdbError,
  parseAdbDevicesOutput,
  parseForegroundActivity,
  parsePhoneIpAddresses,
  resolveAppAlias,
  resolveKeyCode,
  validatePairingCode,
} from "../src/adb-client.mjs";
import { evaluateActionGuard, inspectSensitiveContext } from "../src/guard.mjs";
import { createAndroidMcpRuntime } from "../src/server.mjs";
import { AndroidSnapshotCache, extractCompactElements } from "../src/ui-parser.mjs";

const SAMPLE_WECHAT_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.tencent.mm" content-desc="" clickable="false" enabled="true" bounds="[0,0][1220,2712]">
    <node index="0" text="" resource-id="com.tencent.mm:id/search_bar" class="android.widget.LinearLayout" package="com.tencent.mm" content-desc="" clickable="true" enabled="true" bounds="[40,140][1180,240]">
      <node index="0" text="搜索 &amp; 聊天" resource-id="com.tencent.mm:id/search_text" class="android.widget.TextView" package="com.tencent.mm" content-desc="" clickable="false" enabled="true" bounds="[80,160][400,220]" />
    </node>
    <node index="1" text="" resource-id="com.tencent.mm:id/chat_item" class="android.widget.LinearLayout" package="com.tencent.mm" content-desc="" clickable="true" enabled="true" bounds="[0,300][1220,460]">
      <node index="0" text="产品研发群" resource-id="com.tencent.mm:id/title" class="android.widget.TextView" package="com.tencent.mm" content-desc="" clickable="false" enabled="true" bounds="[180,320][600,380]" />
      <node index="1" text="10:30 收到" resource-id="com.tencent.mm:id/msg" class="android.widget.TextView" package="com.tencent.mm" content-desc="" clickable="false" enabled="true" bounds="[180,390][600,440]" />
    </node>
    <node index="2" text="123456" resource-id="com.tencent.mm:id/pay_pwd_input" class="android.widget.EditText" package="com.tencent.mm" content-desc="" clickable="true" enabled="true" password="true" focused="true" bounds="[100,600][1120,720]" />
    <node index="3" text="确认支付" resource-id="com.tencent.mm:id/pay_btn" class="android.widget.Button" package="com.tencent.mm" content-desc="" clickable="true" enabled="true" bounds="[100,800][1120,920]" />
  </node>
</hierarchy>`;

test("ui-parser: extracts compact refs, propagates clickable container labels, decodes XML entities, and redacts password fields", () => {
  const res = extractCompactElements(SAMPLE_WECHAT_XML, { screenWidth: 1220, screenHeight: 2712 });
  assert.equal(res.package_name, "com.tencent.mm");
  assert.equal(res.elements.length, 4);

  assert.equal(res.elements[0].ref, "e1");
  assert.equal(res.elements[0].name, "搜索 & 聊天");
  assert.equal(res.elements[0].resource_id, "search_bar");
  assert.deepEqual(res.elements[0].center, [610, 190]);

  assert.equal(res.elements[1].ref, "e2");
  assert.equal(res.elements[1].name, "产品研发群 | 10:30 收到");

  // Password value must NEVER leak in plain text
  const pwd = res.elements[2];
  assert.equal(pwd.role, "input");
  assert.equal(pwd.is_password, true);
  assert.equal(pwd.text, "••••");
  assert.equal(pwd.name, "••••");
  assert.equal(JSON.stringify(pwd).includes("123456"), false);

  assert.equal(res.elements[3].name, "确认支付");
});

test("guard: blocks Alipay, WeChat Pay activity, banking apps, package installer, password fields, and payment buttons unless explicitly confirmed", () => {
  // 1. Alipay app launch blocked
  const alipay = evaluateActionGuard({ action: "open_app", targetPackage: "com.eg.android.AlipayGphone" });
  assert.equal(alipay.allowed, false);
  assert.equal(alipay.blocked, true);
  assert.equal(alipay.guard_category, "payment_app");
  assert.equal(alipay.requires_user_confirmation, true);

  // 2. WeChat Pay activity blocked even inside com.tencent.mm
  const wxPay = evaluateActionGuard({
    action: "tap",
    packageName: "com.tencent.mm",
    activity: "com.tencent.mm.plugin.wallet.pay.ui.WalletPayUI",
  });
  assert.equal(wxPay.allowed, false);
  assert.equal(wxPay.guard_category, "payment_screen");

  // 3. Banking app blocked
  const bank = evaluateActionGuard({ action: "tap", packageName: "com.icbc" });
  assert.equal(bank.allowed, false);
  assert.equal(bank.guard_category, "banking_or_finance_app");

  // 4. MIUI package installer blocked
  const installer = evaluateActionGuard({ action: "tap", packageName: "com.miui.packageinstaller" });
  assert.equal(installer.allowed, false);
  assert.equal(installer.guard_category, "system_installer_or_security");

  // 5. Payment button text blocked on regular shopping app
  const buyBtn = evaluateActionGuard({
    action: "tap",
    packageName: "com.taobao.taobao",
    targetElement: { ref: "e9", name: "立即支付", text: "立即支付" },
  });
  assert.equal(buyBtn.allowed, false);
  assert.equal(buyBtn.guard_category, "payment_confirmation");

  // 6. Explicit user confirmation allows with audit flag
  const allowedWithConfirm = evaluateActionGuard({
    action: "tap",
    packageName: "com.taobao.taobao",
    targetElement: { ref: "e9", name: "立即支付", text: "立即支付" },
    confirmSensitive: true,
    confirmReason: "用户在飞书回复确认支付",
  });
  assert.equal(allowedWithConfirm.allowed, true);
  assert.equal(allowedWithConfirm.confirmedByUser, true);

  // 7. Benign app action allowed
  const benign = evaluateActionGuard({
    action: "tap",
    packageName: "com.xingin.xhs",
    targetElement: { ref: "e3", name: "搜索笔记", text: "搜索笔记" },
  });
  assert.equal(benign.allowed, true);
  assert.equal(benign.sensitive, false);

  // 8. Sensitive screen summary detects password field
  const ctx = inspectSensitiveContext({
    packageName: "com.example.app",
    elements: [{ ref: "e1", is_password: true }],
  });
  assert.equal(ctx.sensitive, true);
  assert.equal(ctx.category, "password_field_present");
});

test("adb-client: parses devices, foreground activity, HyperOS INJECT_EVENTS hint, pairing validation, and fallback dump", async () => {
  const devices = parseAdbDevicesOutput([
    "List of devices attached",
    "192.168.1.88:38241     device product:rothko model:2407FRK8EC device:rothko transport_id:2",
    "ABCDEF123456           unauthorized transport_id:1",
    "",
  ].join("\n"));
  assert.equal(devices.length, 2);
  assert.equal(devices[0].online, true);
  assert.equal(devices[0].wireless, true);
  assert.equal(devices[0].model, "2407FRK8EC");
  assert.equal(devices[1].online, false);
  assert.equal(devices[1].wireless, false);

  const fg = parseForegroundActivity("  mCurrentFocus=Window{a1b2c3 u0 com.tencent.mm/.ui.LauncherUI}\n");
  assert.deepEqual(fg, { package_name: "com.tencent.mm", activity: "com.tencent.mm.ui.LauncherUI" });

  assert.equal(resolveAppAlias("微信"), "com.tencent.mm");
  assert.equal(resolveAppAlias("飞书"), "com.ss.android.lark");
  assert.equal(resolveKeyCode("back"), "KEYCODE_BACK");
  assert.throws(() => validatePairingCode("12345"), /6 位数字/);

  const hyperErr = formatAdbError(new Error("java.lang.SecurityException: Injecting input events requires INJECT_EVENTS permission"));
  assert.match(hyperErr, /USB 调试（安全设置）/);

  // Mocked ADB calls: pairing + connect + /dev/tty fallback + ADBKeyboard Chinese input
  const calls = [];
  const client = createAdbClient({
    adbPath: "mock-adb",
    execFileImpl: async (_file, args) => {
      calls.push(args);
      if (args[0] === "pair") return { stdout: "Successfully paired to 192.168.1.88:37123", stderr: "" };
      if (args[0] === "connect") return { stdout: "connected to 192.168.1.88:38241", stderr: "" };
      if (args.includes("/dev/tty")) throw new Error("dump /dev/tty failed");
      if (args.includes("cat") && /^\/data\/local\/tmp\/codex_android_ui_[a-f0-9-]+\.xml$/.test(args.at(-1))) {
        return { stdout: SAMPLE_WECHAT_XML, stderr: "" };
      }
      if (args.includes("ime") && args.includes("-s")) {
        return { stdout: "com.sohu.inputmethod.sogou.xiaomi/.SogouIME\ncom.android.adbkeyboard/.AdbIME\n", stderr: "" };
      }
      if (args.includes("default_input_method")) {
        return { stdout: "com.sohu.inputmethod.sogou.xiaomi/.SogouIME\n", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });

  const pairRes = await client.pair({ host: "192.168.1.88", port: 37123, pairingCode: "482910", connectPort: 38241 });
  assert.equal(pairRes.ok, true);
  assert.equal(pairRes.connected.ok, true);

  const xml = await client.dumpUiXml("192.168.1.88:38241");
  assert.ok(xml.includes("<hierarchy"));

  const inputRes = await client.inputText("192.168.1.88:38241", "你好红米K70", { pressEnter: true });
  assert.equal(inputRes.method, "adb_keyboard_b64");
  assert.equal(inputRes.pressed_enter, true);
  assert.ok(calls.some((c) => c.includes("ADB_INPUT_B64")));
});

test("runtime & workflow: snapshot diff cache, ref action, $0.result chaining, and guard halt inside workflow", async () => {
  const actionsSent = [];
  const fakeAdb = {
    version: async () => ({ available: true, adb_path: "mock-adb", version: "1.0.41" }),
    listDevices: async () => [{ serial: "192.168.1.88:38241", state: "device", online: true, wireless: true, model: "2407FRK8EC" }],
    resolveSerial: async () => "192.168.1.88:38241",
    getScreenSize: async () => ({ width: 1220, height: 2712 }),
    getForegroundInfo: async () => ({ package_name: "com.tencent.mm", activity: "com.tencent.mm.ui.LauncherUI", screen_locked: false }),
    dumpUiXml: async () => SAMPLE_WECHAT_XML,
    tap: async (_s, x, y) => { actionsSent.push(["tap", x, y]); return { x, y }; },
    inputText: async (_s, text) => { actionsSent.push(["input", text]); return { method: "adb_input_text", length: text.length }; },
    screencap: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(40).fill(0)]),
  };

  const runtime = createAndroidMcpRuntime({ adbClient: fakeAdb, snapshotCache: new AndroidSnapshotCache(10) });

  // First snapshot
  const s1 = await runtime.dispatch("android_snapshot", {});
  assert.equal(s1.ok, true);
  assert.equal(s1.count, 4);
  assert.equal(s1.sensitive_screen, true); // password field present
  const cacheCheck = new AndroidSnapshotCache(1);
  const firstEntry = cacheCheck.store({ deviceId: "device-a" }).entry;
  assert.equal(cacheCheck.get(firstEntry.snapshot_id, "device-b"), null);
  cacheCheck.store({ deviceId: "device-a" });
  assert.equal(cacheCheck.get(firstEntry.snapshot_id, "device-a"), null);
  assert.equal(cacheCheck.get("", "device-a").device_id, "device-a");

  // Second snapshot with diff_only=true -> unchanged omits elements
  const s2 = await runtime.dispatch("android_snapshot", { diff_only: true });
  assert.equal(s2.diff.changed, false);
  assert.equal(s2.omitted_unchanged, true);
  assert.equal(s2.elements.length, 0);

  // Workflow: snapshot -> tap benign e1 ($0.result.snapshot_id & $0.result.elements[0].ref) -> try tapping e4 ("确认支付") -> guard halts!
  const wf = await runtime.dispatch("android_workflow", {
    steps: [
      { tool: "android_snapshot", args: {} },
      { tool: "android_act", args: { snapshot_id: "$0.result.snapshot_id", ref: "$0.result.elements[0].ref", action: "tap" } },
      { tool: "android_act", args: { snapshot_id: "$0.result.snapshot_id", ref: "e4", action: "tap" } },
    ],
  });
  assert.equal(wf.ok, false);
  assert.equal(wf.blocked, true);
  assert.equal(wf.stopped_at, 2);
  assert.equal(wf.steps[1].ok, true);
  assert.equal(wf.steps[2].blocked, true);
  assert.deepEqual(actionsSent, [["tap", 610, 190]]);
});

test("adb-client: enableTcpip auto-detects Tailscale & Wi-Fi IPs, prioritizes 5555 endpoints, auto-reconnects on resolveSerial, and rejects silent clipboard failures", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "android-mcp-reconnect-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const endpointsFile = path.join(tmpDir, "endpoints.json");

  const ipDump = [
    "1: lo: <LOOPBACK,UP> mtu 65536",
    "    inet 127.0.0.1/8 scope host lo",
    "24: wlan0: <BROADCAST,MULTICAST,UP> mtu 1500",
    "    inet 10.22.53.174/16 brd 10.22.255.255 scope global wlan0",
    "31: tun0: <POINTOPOINT,UP> mtu 1280",
    "    inet 100.116.142.55/32 scope global tun0",
  ].join("\n");
  assert.deepEqual(parsePhoneIpAddresses(ipDump), {
    tailscale: "100.116.142.55",
    wifi: "10.22.53.174",
    all: ["10.22.53.174", "100.116.142.55"],
  });

  let connectedSerials = ["USB12345"];
  const client = createAdbClient({
    adbPath: "mock-adb",
    endpointsFile,
    sleepImpl: async () => {},
    execFileImpl: async (_file, args) => {
      if (args[0] === "devices") {
        const rows = connectedSerials.map((s) => `${s} device model:2407FRK8EC device:rothko`);
        return { stdout: ["List of devices attached", ...rows].join("\n"), stderr: "" };
      }
      if (args.includes("addr") && args.includes("show")) {
        return { stdout: ipDump, stderr: "" };
      }
      if (args.includes("tcpip")) {
        return { stdout: "restarting in TCP mode port: 5555", stderr: "" };
      }
      if (args[0] === "connect") {
        const ep = args[1];
        if (!connectedSerials.includes(ep)) connectedSerials.push(ep);
        return { stdout: `connected to ${ep}`, stderr: "" };
      }
      if (args.includes("ime")) {
        return { stdout: "com.sohu.inputmethod.sogou.xiaomi/.SogouIME\n", stderr: "" };
      }
      if (args.includes("clipboard")) {
        return { stdout: "Unknown command: set", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });

  const tcpRes = await client.enableTcpip({ port: 5555 });
  assert.equal(tcpRes.ok, true);
  assert.equal(tcpRes.via_usb, true);
  assert.equal(tcpRes.persistent_until_reboot, true);
  assert.equal(tcpRes.saved_endpoints[0], "100.116.142.55:5555");
  assert.ok(tcpRes.saved_endpoints.includes("10.22.53.174:5555"));

  // Simulate cable unplugged + Wi-Fi disconnect -> adb devices is empty -> resolveSerial silently auto-reconnects Tailscale:5555!
  connectedSerials = [];
  const resolved = await client.resolveSerial("");
  assert.equal(resolved, "100.116.142.55:5555");

  // Silent Android 16 `cmd clipboard` error must NOT report false success
  await assert.rejects(() => client.inputText("100.116.142.55:5555", "中文测试"), /ADBKeyboard/);
});

test("device command words preserve punctuation, literal %s, clipboard content and URL query arguments", async () => {
  const calls = [];
  const adb = createAdbClient({ adbPath: "mock", execFileImpl: async (_, args) => {
    calls.push(args);
    if (args.includes("resolve-activity")) return { stdout: "com.test.browser/.Main\n" };
    return { stdout: "", stderr: "" };
  } });
  await adb.inputText("dummy", "a %s b");
  assert.deepEqual(calls.map(a => a.at(-1)), ["a%s%", "s%sb"]);
  await adb.inputText("dummy", "hello '世界' & a");
  assert.equal(calls.find(a => a.includes("clipboard")).at(-1), "'hello '\\''世界'\\'' & a'");
  const url = "https://example.invalid/?a=1&b=two%20words";
  const resolvedTarget = await adb.resolveLink("dummy", url);
  assert.equal(resolvedTarget.package_name, "com.test.browser");
  await adb.openApp("dummy", { url, resolvedTarget });
  assert.equal(calls.at(-2).at(-1), "'" + url + "'");
  assert.deepEqual(calls.at(-1).slice(-3), ["'" + url + "'", "-p", "com.test.browser"]);
  const before = calls.length;
  await assert.rejects(adb.inputText("dummy", "a\0b", { clearFirst: true }), /未清除/);
  assert.equal(calls.length, before);
});

test("each UI entry binds the actual foreground, current ref and resolved deep link", async () => {
  const events = [];
  let pkg = "com.tencent.mm";
  let xml = SAMPLE_WECHAT_XML;
  const fake = {
    resolveSerial: async () => "dummy",
    getScreenSize: async () => ({ width: 1220, height: 2712 }),
    getForegroundInfo: async () => ({ package_name: pkg, activity: "Launcher" }),
    dumpUiXml: async () => xml,
    resolveLink: async () => ({ package_name: "com.icbc", activity: ".Main" }),
    keyEvent: async () => { events.push("key"); },
    tap: async () => { events.push("tap"); },
    swipe: async () => { events.push("swipe"); },
    inputText: async () => { events.push("type"); },
    openApp: async () => { events.push("open"); },
  };
  const { dispatch } = createAndroidMcpRuntime({ adbClient: fake });
  const snap = await dispatch("android_snapshot");
  for (const [tool, args] of [
    ["android_tap", { x: 600, y: 660 }],
    ["android_swipe", { x1: 600, y1: 660, x2: 600, y2: 800 }],
    ["android_key", { key: "enter" }],
    ["android_type", { text: "ignored" }],
    ["android_act", { snapshot_id: snap.snapshot_id, ref: "e3", action: "input", text: "ignored" }],
    ["android_open_app", { app: "com.example", url: "https://example.invalid/" }],
  ]) {
    const result = await dispatch(tool, args);
    assert.equal(result.blocked, true, tool);
    assert.equal(result.requires_user_confirmation, true, tool);
  }
  assert.deepEqual(events, []);
  await dispatch("android_key", { key: "enter", confirm_sensitive: true, confirm_reason: "fixture" });
  assert.deepEqual(events, ["key"]);
  const old = { snapshot_id: snap.snapshot_id, ref: "e1" };
  pkg = "other.app";
  assert.equal((await dispatch("android_act", old)).needs_new_snapshot, true);
  pkg = "com.tencent.mm";
  xml = SAMPLE_WECHAT_XML.replace("搜索", "新页面");
  assert.equal((await dispatch("android_act", old)).needs_new_snapshot, true);
  xml = "";
  assert.equal((await dispatch("android_tap", { x: 5, y: 3 })).blocked, true);
  assert.deepEqual(events, ["key"]);
});

test("temporary UI dump is unique and cleaned even when the read fails", async () => {
  const paths = [];
  const adb = createAdbClient({ adbPath: "mock", execFileImpl: async (_, args) => {
    if (args.includes("rm")) paths.push(args.at(-1));
    if (args.includes("cat") || args.includes("/dev/tty")) throw Error("failed");
    return { stdout: "", stderr: "" };
  } });
  await assert.rejects(adb.dumpUiXml("dummy"));
  await assert.rejects(adb.dumpUiXml("dummy"));
  assert.equal(new Set(paths).size, 2);
  assert.ok(paths.every(p => p.startsWith("/data/local/tmp/codex_android_ui_")));
});

test("a recycled bare ref requires the matching snapshot, and failure is not proof of absence", async () => {
  let xml = SAMPLE_WECHAT_XML;
  let clicks = 0;
  const { dispatch } = createAndroidMcpRuntime({ adbClient: {
    resolveSerial: async () => "demo",
    getScreenSize: async () => ({ width: 1220, height: 2712 }),
    getForegroundInfo: async () => ({ package_name: "com.tencent.mm", activity: "Demo" }),
    dumpUiXml: async () => { if (!xml) throw Error("not ready"); return xml; },
    tap: async () => { clicks++; },
  } });
  await dispatch("android_snapshot");
  xml = xml.replace("搜索", "更多");
  const current = await dispatch("android_snapshot");
  await assert.rejects(dispatch("android_act", { ref: "e1" }), /snapshot_id/);
  assert.equal(clicks, 0);
  assert.equal((await dispatch("android_act", { ref: "e1", snapshot_id: current.snapshot_id })).ok, true);
  const query = { state: "hidden", text: "not in the visible tree", timeout_ms: 500 };
  assert.equal((await dispatch("android_wait_for", query)).ok, true);
  xml = "";
  const reply = await dispatch("android_wait_for", query);
  assert.equal(reply.ok, false);
  assert.equal(reply.observation, "unknown");
});
