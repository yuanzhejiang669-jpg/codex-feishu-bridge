const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  queueAllManagedBotsReload,
  readDesktopSettings,
  settingsPath,
  writeDesktopSettings,
} = require("../src/main/services/desktop-settings.cjs");
const { processEnvironment } = require("../src/main/services/supervisor.cjs");

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cfb-settings-test-"));
}

test("uses safe desktop settings defaults", () => {
  const root = tempRoot();
  try {
    assert.deepEqual(readDesktopSettings(root), {
      launchAtLogin: false,
      closeToTray: true,
      releaseWindowInTray: false,
      ownerOpenId: "",
      idleTimeoutMinutes: 0,
      error: "",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writes desktop settings atomically and preserves unspecified values", () => {
  const root = tempRoot();
  try {
    writeDesktopSettings(root, { launchAtLogin: true });
    const result = writeDesktopSettings(root, { closeToTray: false, releaseWindowInTray: true });
    assert.deepEqual(result, {
      launchAtLogin: true,
      closeToTray: false,
      releaseWindowInTray: true,
      ownerOpenId: "",
      idleTimeoutMinutes: 0,
      error: "",
    });
    assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), "utf8")).launchAtLogin, true);
    assert.equal(JSON.parse(fs.readFileSync(settingsPath(root), "utf8")).releaseWindowInTray, true);
    assert.equal(fs.readdirSync(root).some((name) => /\.(tmp|bak)$/.test(name)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("supports configuring and disabling idleTimeoutMinutes and injects it into all three engines", () => {
  const root = tempRoot();
  try {
    assert.equal(writeDesktopSettings(root, { idleTimeoutMinutes: 0 }).idleTimeoutMinutes, 0);
    const disabledEnv = processEnvironment({
      dataRoot: root,
      localAppData: path.join(root, "local"),
      nodePath: path.join(root, "node"),
      larkCliPath: path.join(root, "lark-cli"),
    }, { engine: "claude", name: "claude-1" });
    assert.equal(disabledEnv.CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS, "0");

    assert.equal(writeDesktopSettings(root, { idleTimeoutMinutes: 120 }).idleTimeoutMinutes, 120);
    const twoHourEnv = processEnvironment({
      dataRoot: root,
      localAppData: path.join(root, "local"),
      nodePath: path.join(root, "node"),
      larkCliPath: path.join(root, "lark-cli"),
    }, { engine: "antigravity", name: "antigravity-1" });
    assert.equal(twoHourEnv.CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS, String(120 * 60_000));

    assert.throws(() => writeDesktopSettings(root, { idleTimeoutMinutes: -5 }), /无效/);
    assert.throws(() => writeDesktopSettings(root, { idleTimeoutMinutes: 1.5 }), /无效/);
    assert.equal(writeDesktopSettings(root, { idleTimeoutMinutes: 9999 }).idleTimeoutMinutes, 9999);
    assert.equal(writeDesktopSettings(root, { idleTimeoutMinutes: 36000 }).idleTimeoutMinutes, 36000);
    assert.throws(() => writeDesktopSettings(root, { idleTimeoutMinutes: Number.MAX_SAFE_INTEGER }), /无效/);
    assert.throws(() => writeDesktopSettings(root, { idleTimeoutMinutes: true }), /无效/);

    const queued = [];
    const summary = queueAllManagedBotsReload(root, {
      readManagedBots: () => [
        { name: "codex-1", engine: "codex" },
        { name: "claude-1", engine: "claude" },
        { name: "agy-1", engine: "antigravity" },
      ],
      queueClaude: (_root, names, engine) => queued.push([engine, names]),
      queueCodexBotReload: (_root, names) => queued.push(["codex", names]),
    });
    assert.deepEqual(summary, { codex: ["codex-1"], claude: ["claude-1"], antigravity: ["agy-1"] });
    assert.deepEqual(queued, [["claude", ["claude-1"]], ["antigravity", ["agy-1"]], ["codex", ["codex-1"]]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a damaged settings file instead of overwriting it", () => {
  const root = tempRoot();
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(settingsPath(root), "not-json", "utf8");
    assert.match(readDesktopSettings(root).error, /JSON/);
    assert.throws(() => writeDesktopSettings(root, { launchAtLogin: true }), /设置损坏/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
