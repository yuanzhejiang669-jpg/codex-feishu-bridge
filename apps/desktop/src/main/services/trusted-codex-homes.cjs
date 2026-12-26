const { writeAtomicFile } = require("./atomic-file.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { TOML } = require("./diagnostics.cjs");

const FILE_NAME = "trusted-codex-homes.json";

function registryPath(dataRoot) {
  return path.join(dataRoot, FILE_NAME);
}

function canonical(value) {
  return path.resolve(String(value || "").trim());
}

function readTrustedCodexHomes(dataRoot, { strict = false } = {}) {
  const file = registryPath(dataRoot);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.homes)
        || (strict && parsed.homes.some((row) => typeof row?.codexHome !== "string" || !row.codexHome.trim()))) {
      throw new Error("Invalid Codex Home registry");
    }
    return parsed.homes
      .filter((item) => String(item?.codexHome || "").trim())
      .map((item) => ({ codexHome: canonical(item.codexHome), trustedAt: String(item?.trustedAt || "") }))
      .filter((item) => item.codexHome);
  } catch (error) {
    if (strict && error.code !== "ENOENT") throw new Error("无法核对已有的 Codex Home 信任记录，未覆盖原文件");
    return [];
  }
}

function isTrustedCodexHome(codexHome, dataRoot) {
  const target = canonical(codexHome).toLowerCase();
  return readTrustedCodexHomes(dataRoot).some((item) => item.codexHome.toLowerCase() === target);
}

function writeRegistry(dataRoot, homes) {
  const destination = registryPath(dataRoot);
  writeAtomicFile(destination, JSON.stringify({ schemaVersion: 1, homes }, null, 2) + "\n");
  return destination;
}

function trustCodexHome(codexHome, options) {
  const resolved = canonical(codexHome);
  const discovered = (options.discoveredHomes || []).some((item) => canonical(item.codexHome).toLowerCase() === resolved.toLowerCase());
  if (!discovered) throw new Error("该 Codex Home 不在客户端已发现范围内");
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error("Codex Home 目录不存在");
  const configPath = path.join(resolved, "config.toml");
  if (!fs.statSync(configPath, { throwIfNoEntry: false })?.isFile()) throw new Error("Codex Home 缺少 config.toml");
  try {
    TOML.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Codex Home 的 config.toml 无法解析：${error.message}`);
  }
  const homes = readTrustedCodexHomes(options.dataRoot, { strict: true });
  if (homes.some((item) => item.codexHome.toLowerCase() === resolved.toLowerCase())) {
    return { codexHome: resolved, trusted: true, changed: false, registryPath: registryPath(options.dataRoot) };
  }
  homes.push({ codexHome: resolved, trustedAt: new Date().toISOString() });
  return { codexHome: resolved, trusted: true, changed: true, registryPath: writeRegistry(options.dataRoot, homes) };
}

module.exports = {
  isTrustedCodexHome,
  readTrustedCodexHomes,
  registryPath,
  trustCodexHome,
};
