const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const TOML = require("smol-toml");

const {
  compareDottedVersion,
  discoverInstalledStoreCodexPackage,
  parseStoreCodexPackageNames,
  repairStaleStoreCodexConfig,
} = require("../src/main/services/windows-store-codex.cjs");
const { probeMcpHealth } = require("../src/main/services/mcp-health.cjs");

function createFakeStoreFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-store-codex-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, ".codex");
  const windowsAppsRoot = path.join(root, "WindowsApps");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(windowsAppsRoot, { recursive: true });
  return { root, codexHome, windowsAppsRoot };
}

function createFakeStorePackage(windowsAppsRoot, packageName) {
  const installDir = path.join(windowsAppsRoot, packageName);
  const binDir = path.join(installDir, "app", "resources", "cua_node", "bin");
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, "node_repl.exe"), "stub", "utf8");
  fs.writeFileSync(path.join(binDir, "node.exe"), "stub", "utf8");
  fs.writeFileSync(path.join(installDir, "app", "resources", "codex.exe"), "stub", "utf8");
  return installDir;
}

test("compareDottedVersion and parseStoreCodexPackageNames sort newest four-part version first", () => {
  assert.ok(compareDottedVersion("26.1201.5006.0", "26.1123.13983.0") > 0);
  assert.ok(compareDottedVersion("26.1123.13983.0", "26.999.1.0") > 0);
  assert.equal(compareDottedVersion("26.1201.5006.0", "26.1201.5006.0"), 0);

  const regOutput = [
    "HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_26.999.1.0_x64__2p2nqsd0c76g0",
    "HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_26.1123.13983.0_x64__2p2nqsd0c76g0",
    "HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0",
  ].join("\r\n");

  const parsed = parseStoreCodexPackageNames(regOutput);
  assert.deepEqual(parsed.map((item) => item.version), ["26.1201.5006.0", "26.1123.13983.0", "26.999.1.0"]);
});

test("repairStaleStoreCodexConfig updates stale WindowsApps package paths, preserves comments and browser cache version, and fixes probeMcpHealth", async (t) => {
  const { root, codexHome, windowsAppsRoot } = createFakeStoreFixture(t);
  const oldPkg = "OpenAI.Codex_26.1123.13983.0_x64__2p2nqsd0c76g0";
  const newPkg = "OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0";
  createFakeStorePackage(windowsAppsRoot, newPkg);

  const oldInstallDir = path.join(windowsAppsRoot, oldPkg);
  const oldNotifyExe = path.join(oldInstallDir, "app", "resources", "cua_node", "bin", "codex-computer-use.exe").replace(/\\/g, "\\\\");
  const oldNodeReplExe = path.join(oldInstallDir, "app", "resources", "cua_node", "bin", "node_repl.exe");
  const oldNodeModules = path.join(oldInstallDir, "app", "resources", "cua_node", "bin", "node_modules");
  const oldNodeExe = path.join(oldInstallDir, "app", "resources", "cua_node", "bin", "node.exe");
  const oldCodexExe = path.join(oldInstallDir, "app", "resources", "codex.exe");
  const initialConfig = [
    "# Keep user comment intact",
    'model = "gpt-6.2-astra"',
    `notify = [ "${oldNotifyExe}", "turn-ended" ]`,
    "",
    "[mcp_servers.node_repl]",
    "args = []",
    `command = '${oldNodeReplExe}'`,
    "",
    "[mcp_servers.node_repl.env]",
    `NODE_REPL_NODE_MODULE_DIRS = '${oldNodeModules}'`,
    `NODE_REPL_NODE_PATH = '${oldNodeExe}'`,
    `NODE_REPL_TRUSTED_CODE_PATHS = 'C:\\Users\\a\\.codex;${oldNodeModules}'`,
    'BROWSER_USE_CODEX_APP_VERSION = "26.1117.41037"',
    'NODE_REPL_TRUSTED_SERVICES = \'{"browser":"C:/Users/a/.codex/plugins/cache/openai-bundled/browser/26.1117.41037/scripts/browser-service.mjs"}\'',
    `CODEX_CLI_PATH = '${oldCodexExe}'`,
    "",
  ].join("\r\n");

  const configPath = path.join(codexHome, "config.toml");
  fs.writeFileSync(configPath, initialConfig, "utf8");

  // Before repair: probe reports error with Store update hint
  const beforeProbe = await probeMcpHealth({ userHome: root, codexHome, dataRoot: path.join(root, "data"), platform: "win32" });
  const beforeNodeRepl = beforeProbe.servers.find((s) => s.name === "node_repl");
  assert.equal(beforeNodeRepl.status, "error");
  assert.match(beforeNodeRepl.detail, /Microsoft Store/);

  const mockReg = () =>
    `HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\${newPkg}\r\n`;

  const result = repairStaleStoreCodexConfig(codexHome, {
    platform: "win32",
    windowsAppsRoot,
    execFileSyncImpl: mockReg,
  });

  assert.equal(result.repaired, true);
  assert.deepEqual(result.fromPackages, [oldPkg]);
  assert.equal(result.toPackage, newPkg);
  assert.equal(result.replacements, 6);

  const afterText = fs.readFileSync(configPath, "utf8");
  assert.match(afterText, /# Keep user comment intact/);
  assert.ok(!afterText.includes(oldPkg));
  assert.ok(afterText.includes("26.1117.41037"));
  const parsed = TOML.parse(afterText);
  assert.equal(
    parsed.mcp_servers.node_repl.command,
    path.join(windowsAppsRoot, newPkg, "app", "resources", "cua_node", "bin", "node_repl.exe"),
  );

  // Idempotent second run does nothing
  const second = repairStaleStoreCodexConfig(codexHome, {
    platform: "win32",
    windowsAppsRoot,
    execFileSyncImpl: mockReg,
  });
  assert.equal(second.repaired, false);
  assert.equal(second.reason, "already_valid");

  // After repair: probe reports ok
  const afterProbe = await probeMcpHealth({ userHome: root, codexHome, dataRoot: path.join(root, "data"), platform: "win32" });
  const afterNodeRepl = afterProbe.servers.find((s) => s.name === "node_repl");
  assert.equal(afterNodeRepl.status, "ok");
});

test("discoverInstalledStoreCodexPackage falls back to PackageRootFolder when installed outside default WindowsApps root", (t) => {
  const { root } = createFakeStoreFixture(t);
  const customApps = path.join(root, "CustomApps");
  const pkg = "OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0";
  const installDir = createFakeStorePackage(customApps, pkg);

  const discovered = discoverInstalledStoreCodexPackage({
    platform: "win32",
    windowsAppsRoot: path.join(root, "MissingWindowsApps"),
    execFileSyncImpl: (_cmd, args) => {
      if (args.includes("/f")) {
        return `HKEY_CURRENT_USER\\...\\Packages\\${pkg}\r\n`;
      }
      return `    PackageRootFolder    REG_SZ    ${installDir}\r\n`;
    },
  });

  assert.ok(discovered);
  assert.equal(discovered.packageName, pkg);
  assert.equal(discovered.installLocation, installDir);
});

test("repairStaleStoreCodexConfig is safe no-op on non-Windows or when Store app is absent", (t) => {
  const { codexHome, windowsAppsRoot } = createFakeStoreFixture(t);
  const oldPkg = "OpenAI.Codex_26.1123.13983.0_x64__2p2nqsd0c76g0";
  const configPath = path.join(codexHome, "config.toml");
  const original = `[mcp_servers.node_repl]\ncommand = 'C:\\Program Files\\WindowsApps\\${oldPkg}\\app\\resources\\cua_node\\bin\\node_repl.exe'\n`;
  fs.writeFileSync(configPath, original, "utf8");

  assert.equal(repairStaleStoreCodexConfig(codexHome, { platform: "darwin" }).repaired, false);

  const missingRes = repairStaleStoreCodexConfig(codexHome, {
    platform: "win32",
    windowsAppsRoot,
    execFileSyncImpl: () => { throw new Error("not found"); },
  });
  assert.equal(missingRes.repaired, false);
  assert.equal(missingRes.reason, "store_package_not_found");
  assert.equal(fs.readFileSync(configPath, "utf8"), original);
});
