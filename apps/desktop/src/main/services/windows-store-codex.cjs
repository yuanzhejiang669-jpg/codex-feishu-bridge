const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { TOML } = require("./diagnostics.cjs");

const STORE_PACKAGES_REG_KEY = "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
const STORE_CODEX_PACKAGE_RE = /\b(OpenAI\.Codex_(\d+(?:\.\d+)*)_[A-Za-z0-9]+__[A-Za-z0-9]+)\b/gi;
const STORE_CODEX_PATH_RE = /WindowsApps(?:\\+|\/)(OpenAI\.Codex_\d+(?:\.\d+)*_[A-Za-z0-9]+__[A-Za-z0-9]+)/gi;

function compareDottedVersion(left, right) {
  const a = String(left || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = String(right || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function parseStoreCodexPackageNames(regOutput) {
  const seen = new Map();
  const text = String(regOutput || "");
  for (const match of text.matchAll(STORE_CODEX_PACKAGE_RE)) {
    const packageName = match[1];
    const version = match[2];
    const lower = packageName.toLowerCase();
    if (!seen.has(lower)) {
      seen.set(lower, { packageName, version });
    }
  }
  return [...seen.values()].sort((a, b) => compareDottedVersion(b.version, a.version));
}

function queryPackageRootFolder(packageName, { execFileSyncImpl = execFileSync } = {}) {
  try {
    const output = execFileSyncImpl(
      "reg.exe",
      ["query", `${STORE_PACKAGES_REG_KEY}\\${packageName}`, "/v", "PackageRootFolder"],
      { windowsHide: true, encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] },
    );
    const match = String(output || "").match(/PackageRootFolder\s+REG_\w+\s+(.+?)\r?$/im);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function storeNodeReplPath(installLocation) {
  return path.join(installLocation, "app", "resources", "cua_node", "bin", "node_repl.exe");
}

function discoverInstalledStoreCodexPackage(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== "win32") return null;

  const execFileSyncImpl = options.execFileSyncImpl || execFileSync;
  const fsImpl = options.fsImpl || fs;
  const windowsAppsRoot = options.windowsAppsRoot || "C:\\Program Files\\WindowsApps";

  let regOutput = "";
  try {
    regOutput = execFileSyncImpl(
      "reg.exe",
      ["query", STORE_PACKAGES_REG_KEY, "/k", "/f", "OpenAI.Codex_"],
      { windowsHide: true, encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }

  const candidates = parseStoreCodexPackageNames(regOutput);
  for (const candidate of candidates) {
    const defaultRoot = path.join(windowsAppsRoot, candidate.packageName);
    const roots = [defaultRoot];
    if (!fsImpl.existsSync(storeNodeReplPath(defaultRoot))) {
      const regRoot = queryPackageRootFolder(candidate.packageName, { execFileSyncImpl });
      if (regRoot && regRoot.toLowerCase() !== defaultRoot.toLowerCase()) {
        roots.push(regRoot);
      }
    }
    for (const installLocation of roots) {
      const nodeReplPath = storeNodeReplPath(installLocation);
      if (fsImpl.existsSync(nodeReplPath)) {
        return {
          packageName: candidate.packageName,
          version: candidate.version,
          installLocation,
          nodeReplPath,
        };
      }
    }
  }
  return null;
}

function isWindowsStoreCodexCommand(commandPath) {
  return /WindowsApps[\\/]+OpenAI\.Codex_\d+(?:\.\d+)*_[A-Za-z0-9]+__[A-Za-z0-9]+/i.test(String(commandPath || ""));
}

function extractReferencedStoreCodexPackages(configText) {
  const seen = new Map();
  for (const match of String(configText || "").matchAll(STORE_CODEX_PATH_RE)) {
    const pkg = match[1];
    const lower = pkg.toLowerCase();
    if (!seen.has(lower)) seen.set(lower, pkg);
  }
  return [...seen.values()];
}

function writeFileAtomically(filePath, content, fsImpl = fs) {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fsImpl.writeFileSync(tempPath, content, "utf8");
    fsImpl.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      if (fsImpl.existsSync(tempPath)) fsImpl.unlinkSync(tempPath);
    } catch {}
    throw error;
  }
}

function repairStaleStoreCodexConfig(codexHome, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== "win32") {
    return { repaired: false, reason: "unsupported_platform" };
  }
  const fsImpl = options.fsImpl || fs;
  const windowsAppsRoot = options.windowsAppsRoot || "C:\\Program Files\\WindowsApps";
  const configPath = path.join(String(codexHome || ""), "config.toml");
  if (!codexHome || !fsImpl.existsSync(configPath)) {
    return { repaired: false, reason: "config_missing", configPath };
  }

  let rawText = "";
  try {
    rawText = fsImpl.readFileSync(configPath, "utf8");
  } catch (error) {
    return { repaired: false, reason: "read_failed", error: error.message, configPath };
  }

  const referenced = extractReferencedStoreCodexPackages(rawText);
  if (referenced.length === 0) {
    return { repaired: false, reason: "no_store_reference", configPath };
  }

  const stalePackages = referenced.filter(
    (pkg) => !fsImpl.existsSync(storeNodeReplPath(path.join(windowsAppsRoot, pkg))),
  );
  if (stalePackages.length === 0) {
    return { repaired: false, reason: "already_valid", configPath, packages: referenced };
  }

  const installed = options.installedPackage !== undefined
    ? options.installedPackage
    : discoverInstalledStoreCodexPackage({
        platform,
        execFileSyncImpl: options.execFileSyncImpl,
        fsImpl,
        windowsAppsRoot,
      });

  if (!installed || !installed.packageName) {
    return {
      repaired: false,
      reason: "store_package_not_found",
      configPath,
      stalePackages,
    };
  }

  let updatedText = rawText;
  let replacements = 0;
  for (const stalePkg of stalePackages) {
    if (stalePkg.toLowerCase() === installed.packageName.toLowerCase()) continue;
    const escaped = stalePkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "gi");
    const matches = updatedText.match(regex);
    if (matches && matches.length > 0) {
      replacements += matches.length;
      updatedText = updatedText.replace(regex, installed.packageName);
    }
  }

  if (replacements === 0 || updatedText === rawText) {
    return { repaired: false, reason: "no_changes", configPath, stalePackages };
  }

  // Validate resulting TOML before persisting so we can never corrupt user config
  try {
    TOML.parse(updatedText.replace(/^\uFEFF/, ""));
  } catch (error) {
    return {
      repaired: false,
      reason: "toml_validation_failed",
      error: error.message,
      configPath,
    };
  }

  try {
    writeFileAtomically(configPath, updatedText, fsImpl);
  } catch (error) {
    return {
      repaired: false,
      reason: "write_failed",
      error: error.message,
      configPath,
    };
  }

  return {
    repaired: true,
    reason: "repaired",
    configPath,
    fromPackages: stalePackages,
    toPackage: installed.packageName,
    toVersion: installed.version,
    replacements,
  };
}

module.exports = {
  STORE_PACKAGES_REG_KEY,
  compareDottedVersion,
  discoverInstalledStoreCodexPackage,
  extractReferencedStoreCodexPackages,
  isWindowsStoreCodexCommand,
  parseStoreCodexPackageNames,
  repairStaleStoreCodexConfig,
};
