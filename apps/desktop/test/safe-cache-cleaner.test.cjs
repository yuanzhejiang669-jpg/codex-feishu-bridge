const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { clearSafeCaches, inspectSafeCaches } = require("../src/main/services/safe-cache-cleaner.cjs");

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cfb-safe-cache-test-"));
}

function writeSizedFile(filePath, byteLength) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(byteLength, 0x61));
}

test("inspects and clears only whitelisted caches while preserving all user and bot data", () => {
  const root = tempRoot();
  const dataRoot = path.join(root, "CodexFeishuBridgeDesktop");
  const runtimeLocalAppData = path.join(dataRoot, "runtime-localappdata");
  try {
    // Disposable whitelisted caches
    writeSizedFile(
      path.join(dataRoot, "profile-home", "AppData", "Local", "codex-feishu-bridge-desktop-updater", "pending", "Setup.exe"),
      4096,
    );
    writeSizedFile(path.join(runtimeLocalAppData, "npm-cache", "_cacache", "entry.bin"), 2048);
    writeSizedFile(path.join(runtimeLocalAppData, "node-gyp", "headers.tar"), 1024);

    // Protected data that MUST NEVER be touched
    const protectedFiles = [
      path.join(dataRoot, "managed-bots", "bot-1", "bot.json"),
      path.join(dataRoot, "profile-home", ".lark-cli", "config.json"),
      path.join(dataRoot, "profile-home", ".cloakbrowser", "chromium-145", "chrome.exe"),
      path.join(dataRoot, "claude-shared-sessions", "sessions.json"),
      path.join(runtimeLocalAppData, "CodexFeishuBridge", "instances", "bot-1", "state", "sessions.json"),
    ];
    for (const file of protectedFiles) {
      writeSizedFile(file, 512);
    }

    const scanned = inspectSafeCaches({ dataRoot, runtimeLocalAppData });
    assert.equal(scanned.existingCount, 3);
    assert.equal(scanned.totalBytes, 4096 + 2048 + 1024);
    assert.equal(scanned.totalFiles, 3);

    const partial = clearSafeCaches({ dataRoot, runtimeLocalAppData, ids: ["npm-cache"] });
    assert.equal(partial.freedBytes, 2048);
    assert.equal(partial.cleared.length, 1);
    assert.equal(partial.remaining.existingCount, 2);
    assert.equal(partial.remaining.totalBytes, 4096 + 1024);

    const full = clearSafeCaches({ dataRoot, runtimeLocalAppData });
    assert.equal(full.freedBytes, 4096 + 1024);
    assert.equal(full.cleared.length, 2);
    assert.equal(full.failed.length, 0);
    assert.equal(full.remaining.existingCount, 0);
    assert.equal(full.remaining.totalBytes, 0);

    for (const file of protectedFiles) {
      assert.equal(fs.existsSync(file), true, `protected file must remain untouched: ${file}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
