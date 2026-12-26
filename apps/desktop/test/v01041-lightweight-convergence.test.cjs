const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  directBridgeEnvironment,
  parseWindowsRegQueryOutput,
  windowsProviderEnvironment,
} = require("../src/main/services/supervisor.cjs");
const { writeDesktopSettings } = require("../src/main/services/desktop-settings.cjs");

const desktopRoot = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(desktopRoot, relative), "utf8");

test("parses Windows HKCU\\Environment reg query output cleanly", () => {
  const raw = [
    "",
    "HKEY_CURRENT_USER\\Environment",
    "    SUB2API_API_KEY    REG_SZ    sk-sub2-secret-value",
    "    HTTP_PROXY    REG_EXPAND_SZ    http://127.0.0.1:7897",
    "    EMPTY_VAR    REG_SZ    ",
    "    BINARY_SKIP    REG_DWORD    0x1",
  ].join("\r\n");
  assert.deepEqual(parseWindowsRegQueryOutput(raw), {
    SUB2API_API_KEY: "sk-sub2-secret-value",
    HTTP_PROXY: "http://127.0.0.1:7897",
  });
});

test("windowsProviderEnvironment imports missing provider env_keys and proxy vars without overriding inherited env", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-win-env-test-"));
  const codexHome = path.join(root, "codex-home");
  try {
    fs.mkdirSync(codexHome, { recursive: true });
    const resolved = windowsProviderEnvironment(codexHome, { engine: "codex" }, {
      platform: "win32",
      environment: {
        HTTP_PROXY: "http://127.0.0.1:9000",
        MY_CUSTOM_PROVIDER_KEY: "",
      },
      inspectProviderCatalog: () => ({
        providers: [{ envKey: "MY_CUSTOM_PROVIDER_KEY" }, { envKey: "ALREADY_SET_KEY" }],
      }),
      readWindowsUserEnvironment: () => ({
        HTTP_PROXY: "http://127.0.0.1:7897",
        HTTPS_PROXY: "http://127.0.0.1:7897",
        MY_CUSTOM_PROVIDER_KEY: "sk-from-hkcu",
        UNRELATED_VAR: "ignored",
      }),
    });
    assert.equal(resolved.HTTP_PROXY, undefined, "must not override existing non-empty inherited env");
    assert.equal(resolved.HTTPS_PROXY, "http://127.0.0.1:7897");
    assert.equal(resolved.MY_CUSTOM_PROVIDER_KEY, "sk-from-hkcu");
    assert.equal(resolved.UNRELATED_VAR, undefined, "must not leak unrelated user env keys");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("H90-04 direct launcher preserves explicit sandbox and MCP restrictions", t => {
  const keys = ["CODEX_FEISHU_SANDBOX", "CODEX_FEISHU_DISABLE_MCP", "CODEX_FEISHU_BRIDGE", "CODEX_FEISHU_INSTANCE_NAME", "CODEX_FEISHU_OWNER_UNION_ID", "CLAUDE_FEISHU_PERMISSION_MODE"];
  for (const key of keys) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-launch-sandbox-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { dataRoot: root, localAppData: root, platform: "win32", nodePath: process.execPath,
    larkCliPath: process.execPath, readWindowsUserEnvironment: () => ({}) };
  const bot = { name: "x", engine: "codex", workspace: root, profile: "x", configPath: path.join(root, "bot.json") };
  delete process.env.CODEX_FEISHU_BRIDGE;
  delete process.env.CODEX_FEISHU_INSTANCE_NAME;
  for (const level of ["read-only", "workspace-write", "danger-full-access"]) {
    process.env.CODEX_FEISHU_SANDBOX = level;
    process.env.CODEX_FEISHU_DISABLE_MCP = "1";
    const env = directBridgeEnvironment(bot, root, options, { stateDir: root, logDir: root });
    assert.equal(env.CODEX_FEISHU_SANDBOX, level);
    assert.equal(env.CODEX_FEISHU_DISABLE_MCP, "1");
  }
  process.env.CODEX_FEISHU_BRIDGE = "1";
  process.env.CODEX_FEISHU_INSTANCE_NAME = "caller";
  process.env.CODEX_FEISHU_OWNER_UNION_ID = "on_previous";
  process.env.CLAUDE_FEISHU_PERMISSION_MODE = "bypassPermissions";
  const nested = directBridgeEnvironment(bot, root, options, { stateDir: root, logDir: root });
  assert.equal(nested.CODEX_FEISHU_INSTANCE_NAME, "x");
  assert.equal(nested.CODEX_FEISHU_SANDBOX, undefined);
  assert.equal(nested.CODEX_FEISHU_OWNER_UNION_ID, undefined);
  assert.equal(nested.CLAUDE_FEISHU_PERMISSION_MODE, undefined);
  assert.equal(nested.CODEX_FEISHU_DISABLE_MCP, "0");
});

test("directBridgeEnvironment preserves desktopSettings.idleTimeoutMinutes instead of clobbering with 3600000", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-direct-env-test-"));
  const dataRoot = path.join(root, "data");
  try {
    writeDesktopSettings(dataRoot, { idleTimeoutMinutes: 0 });
    const bot = {
      name: "codex-1",
      profile: "codex-1",
      workspace: path.join(root, "ws"),
      engine: "codex",
      configPath: path.join(dataRoot, "managed-bots", "codex-1", "bot.json"),
    };
    const options = {
      dataRoot,
      localAppData: path.join(root, "runtime"),
      nodePath: path.join(root, "tools", "node.exe"),
      larkCliPath: path.join(root, "tools", "lark-cli.exe"),
      platform: "win32",
      readWindowsUserEnvironment: () => ({}),
    };
    const paths = { stateDir: path.join(root, "state"), logDir: path.join(root, "logs") };
    const envDisabled = directBridgeEnvironment(bot, path.join(root, "codex-home"), options, paths);
    assert.equal(envDisabled.CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS, "0");

    writeDesktopSettings(dataRoot, { idleTimeoutMinutes: 120 });
    const envTwoHours = directBridgeEnvironment(bot, path.join(root, "codex-home"), options, paths);
    assert.equal(envTwoHours.CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS, String(120 * 60_000));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("packaging config excludes duplicate node and @larksuite/cli binaries from app.asar", () => {
  const builderYml = read("electron-builder.yml");
  assert.match(builderYml, /"!node_modules\/node\/\*\*\/\*"/);
  assert.match(builderYml, /"!node_modules\/@larksuite\/cli\/\*\*\/\*"/);

  const verifyWin = read("scripts/verify-release.cjs");
  assert.match(verifyWin, /Duplicate binary package leaked/);
});

test("wires clean quit, cold-start bootstrap, releaseWindowInTray, and safe cache IPC across all desktop layers", () => {
  const main = read("src/main/index.cjs");
  const preload = read("src/preload/index.cjs");
  const ipc = read("src/renderer/ipc.js");
  const systemView = read("src/renderer/views/system.js");

  assert.match(main, /requestDesktopQuit/);
  assert.match(main, /bootstrapAutoStartBots/);
  assert.match(main, /stopAllManagedBotsOnQuit/);
  assert.match(main, /仅退出界面（保持后台 Bot 运行）/);
  assert.match(main, /releaseWindowInTray/);
  assert.match(main, /desktop:inspect-safe-cache/);
  assert.match(main, /desktop:clear-safe-cache/);
  assert.match(preload, /inspectSafeCache/);
  assert.match(preload, /clearSafeCache/);
  assert.match(ipc, /inspectSafeCache/);
  assert.match(ipc, /clearSafeCache/);
  assert.match(systemView, /sys-release-window-in-tray/);
  assert.match(systemView, /btn-sys-inspect-cache/);
  assert.match(systemView, /btn-sys-clear-cache/);
});

test("P3-30 registry expansion uses the original value type and is case insensitive", () => {
  const env = parseWindowsRegQueryOutput([
    "    TOOL_ROOT    REG_EXPAND_SZ    %UserProfile%\\tools\\%MISSING%",
    "    LITERAL    REG_SZ    %UserProfile%\\tools",
  ].join("\r\n"), { USERPROFILE: "C:\\测试 空格" });
  assert.equal(env.TOOL_ROOT, "C:\\测试 空格\\tools\\%MISSING%");
  assert.equal(env.LITERAL, "%UserProfile%\\tools");
});
