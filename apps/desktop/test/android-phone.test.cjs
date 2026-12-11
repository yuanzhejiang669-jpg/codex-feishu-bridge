const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const TOML = require("smol-toml");

const {
  MCP_SERVER_NAME,
  configureAndroidMcp,
  connectAndroidWirelessDevice,
  inspectAndroidPhoneStatus,
  pairAndroidWirelessDevice,
} = require("../src/main/services/android-phone.cjs");
const { probeMcpHealth } = require("../src/main/services/mcp-health.cjs");

test("android-phone: inspects ADB/devices, validates & runs wireless pair/connect, and configures MCP across all 3 engines", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-android-phone-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dataRoot = path.join(root, "data");
  const codexHome = path.join(root, ".codex");
  const fakeAdb = path.join(root, process.platform === "win32" ? "adb.exe" : "adb");
  const fakeEntry = path.join(root, "tools", "codex-android-control-mcp", "src", "server.mjs");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(path.join(dataRoot, "claude-tools"), { recursive: true });
  fs.mkdirSync(path.join(dataRoot, "antigravity-tools"), { recursive: true });
  fs.mkdirSync(path.dirname(fakeEntry), { recursive: true });
  fs.writeFileSync(fakeAdb, "mock-adb");
  fs.writeFileSync(fakeEntry, "// mock android mcp\n");
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'model = "gpt-5"\n', "utf8");

  const calls = [];
  const execAdbImpl = async (_adbPath, args) => {
    calls.push(args);
    if (args[0] === "version") return { stdout: "Android Debug Bridge version 1.0.41\n", stderr: "" };
    if (args[0] === "devices") {
      return {
        stdout: "List of devices attached\n192.168.1.88:38241 device product:rothko model:2407FRK8EC device:rothko\n",
        stderr: "",
      };
    }
    if (args[0] === "pair") return { stdout: `Successfully paired to ${args[1]} [guid=adb-test]\n`, stderr: "" };
    if (args[0] === "connect") return { stdout: `connected to ${args[1]}\n`, stderr: "" };
    if (args[0] === "disconnect") return { stdout: `disconnected ${args[1]}\n`, stderr: "" };
    if (args.includes("addr") && args.includes("show")) {
      return { stdout: "24: wlan0:\n    inet 10.22.53.174/16\n31: tun0:\n    inet 100.116.142.55/32\n", stderr: "" };
    }
    if (args.includes("tcpip")) return { stdout: "restarting in TCP mode port: 5555\n", stderr: "" };
    return { stdout: "", stderr: "" };
  };

  const baseOpts = {
    userHome: root,
    codexHome,
    dataRoot,
    adbPath: fakeAdb,
    entryPath: fakeEntry,
    nodePath: process.execPath,
    endpointsFile: path.join(root, "endpoints.json"),
    tcpipDelayMs: 0,
    execAdbImpl,
  };

  // 1. Inspect status
  const status = await inspectAndroidPhoneStatus(baseOpts);
  assert.equal(status.adbAvailable, true);
  assert.equal(status.adbVersion, "1.0.41");
  assert.equal(status.onlineCount, 1);
  assert.equal(status.devices[0].model, "2407FRK8EC");
  assert.equal(status.devices[0].wireless, true);
  assert.deepEqual(status.registered, { codex: false, claude: false, antigravity: false });

  // 2. Pair validation & execution with auto-connect
  await assert.rejects(() => pairAndroidWirelessDevice({ host: "192.168.1.88", port: 37123, pairingCode: "123" }, baseOpts), /6 位数字/);
  await assert.rejects(() => pairAndroidWirelessDevice({ host: ";rm -rf", port: 37123, pairingCode: "482910" }, baseOpts), /无效/);

  const pairRes = await pairAndroidWirelessDevice(
    { host: "192.168.1.88", port: 37123, pairingCode: "482910", connectPort: 38241 },
    baseOpts,
  );
  assert.equal(pairRes.ok, true);
  assert.equal(pairRes.connected.ok, true);
  assert.equal(pairRes.connected.endpoint, "192.168.1.88:38241");

  const discRes = await connectAndroidWirelessDevice({ serial: "192.168.1.88:38241", action: "disconnect" }, baseOpts);
  assert.equal(discRes.ok, true);
  assert.ok(calls.some((c) => c[0] === "disconnect" && c[1] === "192.168.1.88:38241"));

  // 2b. Persistent tcpip 5555 activation & saved-endpoint reconnect
  const tcpRes = await connectAndroidWirelessDevice({ action: "enable_tcpip", port: 5555 }, baseOpts);
  assert.equal(tcpRes.ok, true);
  assert.equal(tcpRes.endpoint, "100.116.142.55:5555");
  assert.equal(tcpRes.savedEndpoints[0], "100.116.142.55:5555");
  const recRes = await connectAndroidWirelessDevice({ action: "reconnect" }, baseOpts);
  assert.equal(recRes.ok, true);
  assert.equal(recRes.endpoint, "100.116.142.55:5555");

  // 3. Configure MCP install across all 3 engines
  const installed = configureAndroidMcp({ action: "install", engines: ["codex", "claude", "antigravity"], guardMode: "strict" }, baseOpts);
  assert.equal(installed.ok, true);
  assert.deepEqual(installed.updated.sort(), ["antigravity", "claude", "codex"]);
  assert.deepEqual(installed.registered, { codex: true, claude: true, antigravity: true });

  const codexToml = TOML.parse(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8"));
  assert.equal(codexToml.model, "gpt-5");
  assert.equal(codexToml.mcp_servers[MCP_SERVER_NAME].env.ANDROID_CONTROL_GUARD_MODE, "strict");
  assert.equal(codexToml.mcp_servers[MCP_SERVER_NAME].args[0], fakeEntry);

  const claudeMcp = JSON.parse(fs.readFileSync(path.join(dataRoot, "claude-tools", ".mcp.json"), "utf8"));
  assert.equal(claudeMcp.mcpServers[MCP_SERVER_NAME].args[0], fakeEntry);
  const agyMcp = JSON.parse(fs.readFileSync(path.join(dataRoot, "antigravity-tools", ".mcp.json"), "utf8"));
  assert.equal(agyMcp.mcpServers[MCP_SERVER_NAME].args[0], fakeEntry);

  // 4. mcp-health recognizes codex_android_control cleanly without external calls
  const health = await probeMcpHealth({
    userHome: root,
    codexHome,
    dataRoot,
    env: { ...process.env, ANDROID_ADB_PATH: fakeAdb },
    platform: process.platform,
    skipAdbProbe: true,
    skipPythonCompile: true,
    fetchImpl: async () => { throw new Error("unexpected network fetch"); },
  });
  const androidServer = health.servers.find((s) => s.name === MCP_SERVER_NAME);
  assert.ok(androidServer);
  assert.equal(androidServer.status, "ok");
  assert.deepEqual(androidServer.engines.sort(), ["antigravity", "claude", "codex"]);

  // 5. Remove MCP from all 3 engines
  const removed = configureAndroidMcp({ action: "remove", engines: ["codex", "claude", "antigravity"] }, baseOpts);
  assert.deepEqual(removed.registered, { codex: false, claude: false, antigravity: false });
});

test("android-phone: IPC channels wired cleanly across preload, main, renderer ipc, and capabilities view", () => {
  const preloadSrc = fs.readFileSync(path.join(__dirname, "..", "src", "preload", "index.cjs"), "utf8");
  const mainSrc = fs.readFileSync(path.join(__dirname, "..", "src", "main", "index.cjs"), "utf8");
  const rendererIpcSrc = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "ipc.js"), "utf8");
  const capViewSrc = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "views", "capabilities.js"), "utf8");

  for (const [method, channel] of [
    ["androidPhoneStatus", "desktop:android-phone-status"],
    ["androidPhonePair", "desktop:android-phone-pair"],
    ["androidPhoneConnect", "desktop:android-phone-connect"],
    ["androidPhoneConfigureMcp", "desktop:android-phone-configure-mcp"],
  ]) {
    assert.ok(preloadSrc.includes(`${method}:`), `preload missing ${method}`);
    assert.ok(preloadSrc.includes(channel), `preload missing ${channel}`);
    assert.ok(mainSrc.includes(`"${channel}"`), `main missing ${channel}`);
    assert.ok(rendererIpcSrc.includes(`${method}:`), `renderer ipc missing ${method}`);
  }
  assert.ok(capViewSrc.includes('data-cap-tab="android"'));
  assert.ok(capViewSrc.includes('id="android-pair-form"'));
  assert.ok(capViewSrc.includes('id="btn-android-install-mcp"'));
  assert.ok(capViewSrc.includes('id="btn-android-reconnect"'));
  assert.ok(capViewSrc.includes('data-android-tcpip='));
});
