const fs = require("node:fs");
const path = require("node:path");

function isStrictlyInside(parentDir, candidatePath) {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const relative = path.relative(parent, candidate);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function buildSafeCacheTargets({ dataRoot, runtimeLocalAppData }) {
  const resolvedDataRoot = path.resolve(String(dataRoot || ""));
  const resolvedRuntimeRoot = path.resolve(String(runtimeLocalAppData || path.join(resolvedDataRoot, "runtime-localappdata")));
  return [
    {
      id: "updater-cache",
      label: "更新安装包缓存",
      description: "自动更新下载的历史安装程序与待安装缓存文件",
      parentRoot: resolvedDataRoot,
      path: path.join(resolvedDataRoot, "profile-home", "AppData", "Local", "codex-feishu-bridge-desktop-updater"),
    },
    {
      id: "npm-cache",
      label: "npm 运行缓存",
      description: "子进程临时拉取包时产生的 npm 缓存",
      parentRoot: resolvedRuntimeRoot,
      path: path.join(resolvedRuntimeRoot, "npm-cache"),
    },
    {
      id: "node-gyp-cache",
      label: "node-gyp 头文件缓存",
      description: "原生模块构建遗留的临时缓存",
      parentRoot: resolvedRuntimeRoot,
      path: path.join(resolvedRuntimeRoot, "node-gyp"),
    },
    {
      id: "electron-cache",
      label: "Electron 下载缓存",
      description: "临时下载的 Electron 缓存文件",
      parentRoot: resolvedRuntimeRoot,
      path: path.join(resolvedRuntimeRoot, "electron"),
    },
    {
      id: "electron-builder-cache",
      label: "electron-builder 缓存",
      description: "构建工具产生的临时缓存文件",
      parentRoot: resolvedRuntimeRoot,
      path: path.join(resolvedRuntimeRoot, "electron-builder"),
    },
  ];
}

function measurePathSafe(targetPath) {
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (error) {
    if (error?.code === "ENOENT") return { exists: false, bytes: 0, fileCount: 0, isSymlink: false };
    return { exists: false, bytes: 0, fileCount: 0, isSymlink: false, error: String(error?.message || error) };
  }
  if (stat.isSymbolicLink()) {
    return { exists: true, bytes: 0, fileCount: 0, isSymlink: true };
  }
  if (stat.isFile()) {
    return { exists: true, bytes: stat.size, fileCount: 1, isSymlink: false };
  }
  if (!stat.isDirectory()) {
    return { exists: true, bytes: 0, fileCount: 0, isSymlink: false };
  }

  let bytes = 0;
  let fileCount = 0;
  const stack = [targetPath];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          bytes += fs.lstatSync(fullPath).size;
          fileCount += 1;
        } catch {}
      }
    }
  }
  return { exists: true, bytes, fileCount, isSymlink: false };
}

function assertSafeTarget(target) {
  if (!isStrictlyInside(target.parentRoot, target.path)) {
    throw new Error(`拒绝访问越界缓存目录：${target.path}`);
  }
  let stat;
  try {
    stat = fs.lstatSync(target.path);
  } catch (error) {
    if (error?.code === "ENOENT") return { exists: false };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`拒绝清理符号链接路径：${target.path}`);
  }
  if (fs.existsSync(target.parentRoot)) {
    const realParent = fs.realpathSync(target.parentRoot);
    const realTarget = fs.realpathSync(target.path);
    if (!isStrictlyInside(realParent, realTarget)) {
      throw new Error(`拒绝清理真实路径越界的缓存目录：${target.path}`);
    }
  }
  return { exists: true };
}

function inspectSafeCaches(options = {}) {
  const targets = buildSafeCacheTargets(options);
  const items = targets.map((target) => {
    const inside = isStrictlyInside(target.parentRoot, target.path);
    const stats = inside ? measurePathSafe(target.path) : { exists: false, bytes: 0, fileCount: 0, isSymlink: false };
    return {
      id: target.id,
      label: target.label,
      description: target.description,
      path: target.path,
      exists: Boolean(stats.exists && !stats.isSymlink),
      bytes: stats.isSymlink ? 0 : stats.bytes,
      fileCount: stats.isSymlink ? 0 : stats.fileCount,
    };
  });
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const totalFiles = items.reduce((sum, item) => sum + item.fileCount, 0);
  const existingCount = items.filter((item) => item.exists).length;
  return {
    items,
    totalBytes,
    totalFiles,
    existingCount,
    scannedAt: new Date().toISOString(),
  };
}

function clearSafeCaches(options = {}) {
  const targets = buildSafeCacheTargets(options);
  const allowedIds = Array.isArray(options.ids) && options.ids.length
    ? new Set(options.ids.map((item) => String(item || "").trim()).filter(Boolean))
    : null;
  const selected = allowedIds ? targets.filter((target) => allowedIds.has(target.id)) : targets;

  let freedBytes = 0;
  let removedFiles = 0;
  const cleared = [];
  const skipped = [];
  const failed = [];

  for (const target of selected) {
    try {
      const check = assertSafeTarget(target);
      if (!check.exists) {
        skipped.push({ id: target.id, path: target.path, reason: "not-found" });
        continue;
      }
      const before = measurePathSafe(target.path);
      fs.rmSync(target.path, { recursive: true, force: true });
      const after = measurePathSafe(target.path);
      const deltaBytes = Math.max(0, before.bytes - after.bytes);
      const deltaFiles = Math.max(0, before.fileCount - after.fileCount);
      freedBytes += deltaBytes;
      removedFiles += deltaFiles;
      cleared.push({
        id: target.id,
        label: target.label,
        path: target.path,
        freedBytes: deltaBytes,
        removedFiles: deltaFiles,
      });
    } catch (error) {
      failed.push({
        id: target.id,
        label: target.label,
        path: target.path,
        error: String(error?.message || error),
      });
    }
  }

  return {
    freedBytes,
    removedFiles,
    cleared,
    skipped,
    failed,
    remaining: inspectSafeCaches(options),
  };
}

module.exports = {
  buildSafeCacheTargets,
  clearSafeCaches,
  inspectSafeCaches,
};
