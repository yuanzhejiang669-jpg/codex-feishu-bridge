const fs = require("node:fs");
const { replaceChecked, parseUtf8Json } = require("./atomic-file.cjs");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { readManagedBots } = require("./bot-setup.cjs");
const { clearClaudePending } = require("./claude-reconfiguration.cjs");
const { clearCodexPendingReload } = require("./codex-reconfiguration.cjs");
const { inspectManagedBots, managedRuntimeRoot } = require("./supervisor.cjs");

function isolatedSpaces(dataRoot) {
  const groups = new Map();
  for (const bot of readManagedBots(dataRoot)) {
    if (bot.codexHomeMode !== "isolated" || !bot.codexHome || !bot.workspaceFactory) continue;
    const key = path.resolve(bot.codexHome).toLowerCase();
    if (!groups.has(key)) groups.set(key, {
      id: path.resolve(bot.codexHome),
      codexHome: path.resolve(bot.codexHome),
      spaceName: String(bot.workspaceFactory.spaceName || bot.label || bot.name),
      slug: String(bot.workspaceFactory.slug || ""),
      bots: [],
    });
    groups.get(key).bots.push(bot);
  }
  return [...groups.values()].sort((left, right) => left.spaceName.localeCompare(right.spaceName));
}

function publicBot(bot, runtime) {
  return {
    name: bot.name,
    label: bot.label || bot.name,
    profile: bot.profile,
    workspace: bot.workspace,
    codexHome: bot.codexHome,
    claudeHome: bot.claudeHome,
    antigravityHome: bot.antigravityHome || "",
    engine: bot.engine || 'codex',
    online: runtime?.online === true,
    activeRunCount: Number(runtime?.activeRunCount || 0),
  };
}

function previewManagedBotRemoval(name, options) {
  const bot = readManagedBots(options.dataRoot).find((item) => item.name === String(name || "").trim());
  if (!bot) throw new Error(`找不到客户端管理的 Bot：${name}`);
  const runtime = inspectManagedBots(options.dataRoot, options.localAppData).find((item) => item.name === bot.name);
  const allBots = readManagedBots(options.dataRoot);
  const shared = allBots.filter((item) => (
    bot.codexHome && item.codexHome && item.name !== bot.name && overlaps(item.codexHome, bot.codexHome)
  ));
  const sharedAntigravity = allBots.filter((item) => (
    bot.antigravityHome && item.antigravityHome && item.name !== bot.name
    && overlaps(item.antigravityHome, bot.antigravityHome)
  ));
  return {
    kind: "bot",
    id: bot.name,
    title: `删除 ${bot.label || bot.name}`,
    bots: [publicBot(bot, runtime)],
    sharedCodexHomeBotCount: shared.length,
    sharedAntigravityHomeBotCount: sharedAntigravity.length,
    paths: {
      workspace: bot.workspace,
      codexHome: bot.codexHome,
      claudeHome: bot.claudeHome,
      antigravityHome: bot.antigravityHome || "",
      managedRoot: path.dirname(bot.configPath),
      runtimeRoot: managedRuntimeRoot(options.localAppData, bot.name),
    },
    defaults: { deleteWorkspaces: false, deleteCodexHome: false, deleteAntigravityHome: false, deleteRuntime: true },
    cloudApplicationPreserved: true,
  };
}

function previewManagedSpaceRemoval(id, options) {
  const requested = path.resolve(String(id || ""));
  const space = isolatedSpaces(options.dataRoot).find((item) => item.codexHome.toLowerCase() === requested.toLowerCase());
  if (!space) throw new Error("找不到客户端管理的隔离空间");
  const runtimes = new Map(inspectManagedBots(options.dataRoot, options.localAppData).map((bot) => [bot.name, bot]));
  return {
    kind: "space",
    id: space.codexHome,
    title: `删除空间 ${space.spaceName}`,
    spaceName: space.spaceName,
    bots: space.bots.map((bot) => publicBot(bot, runtimes.get(bot.name))),
    paths: {
      codexHome: space.codexHome,
      workspaces: space.bots.map((bot) => bot.workspace),
    },
    defaults: { deleteWorkspaces: false, deleteCodexHome: true, deleteRuntime: true },
    cloudApplicationPreserved: true,
  };
}

function canonical(target) {
  const tail = [];
  let current = path.resolve(target);
  for (;;) {
    try { return path.resolve(fs.realpathSync.native(current), ...tail); }
    catch (error) {
      if (error.code !== "ENOENT" || current === path.dirname(current)) throw error;
      tail.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}

function within(parent, child) {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function overlaps(a, b) {
  if (!a || !b) return false;
  const left = path.resolve(a), right = path.resolve(b);
  if (within(left, right) || within(right, left)) return true;
  const x = canonical(left), y = canonical(right);
  return within(x, y) || within(y, x);
}

function assertOwnedChild(root, target, label) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || !within(resolvedRoot, resolvedTarget)) {
    throw new Error(`${label} 不在客户端允许删除的目录内：${resolvedTarget}`);
  }
  let cursor = resolvedRoot;
  for (const part of relative.split(path.sep)) {
    cursor = path.join(cursor, part);
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error(`${label} 路径包含目录链接，无法确认归属`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      break;
    }
  }
  const real = canonical(resolvedTarget), base = canonical(resolvedRoot);
  if (!path.relative(base, real) || !within(base, real)) throw new Error(`${label} 真实路径不在允许删除的目录内`);
  return resolvedTarget;
}

function pruneFactoryQueue(dataRoot, removedNames) {
  const queuePath = path.join(dataRoot, "workspace-factory.json");
  try {
    const original = fs.readFileSync(queuePath, "utf8");
    const queue = parseUtf8Json(original);
    queue.bots = (queue.bots || []).filter((bot) => !removedNames.has(bot.name));
    replaceChecked(queuePath, original, queue.bots.length ? JSON.stringify(queue, null, 2) + "\n" : null);
  } catch (error) {
    if (error?.code !== "ENOENT") throw new Error(`无法更新工作空间创建队列：${error.message}`);
  }
}

async function applyManagedRemoval(input, options) {
  const kind = input?.kind === "space" ? "space" : "bot";
  const preview = kind === "space"
    ? previewManagedSpaceRemoval(input?.id, options)
    : previewManagedBotRemoval(input?.id, options);
  const active = preview.bots.filter((bot) => bot.activeRunCount > 0);
  if (active.length) throw new Error(`以下 Bot 仍有活动任务，已拒绝删除：${active.map((bot) => bot.name).join("、")}`);

  const allBots = readManagedBots(options.dataRoot, { strict: true });
  const targets = new Set(preview.bots.map((bot) => bot.name));
  const selected = allBots.filter((bot) => targets.has(bot.name));
  if (selected.length !== targets.size) throw new Error("Bot 清单已变化，请重新预览。");
  const shouldDeleteAntigravityHome = kind === "bot" && input?.deleteAntigravityHome === true && Boolean(preview.paths.antigravityHome);
  const folders = [];
  if (input?.deleteWorkspaces === true) {
    for (const bot of selected) folders.push([options.workspaceRoot, bot.workspace, "工作空间"]);
  }
  if (kind === "space" && input?.deleteCodexHome === true) folders.push([options.codexHomeRoot, preview.paths.codexHome, "空间 Codex Home"]);
  if (shouldDeleteAntigravityHome) folders.push([options.dataRoot, preview.paths.antigravityHome, "Antigravity Home"]);

  function recheck(removedNames = []) {
    const current = readManagedBots(options.dataRoot, { strict: true });
    if (!isDeepStrictEqual(current.filter(b => targets.has(b.name)), selected.filter(b => !removedNames.includes(b.name)))) {
      throw new Error("删除目标的配置已变化，请重新预览。");
    }
    for (const [root, folder, label] of folders) {
      assertOwnedChild(root, folder, label);
      for (const bot of current) {
        const other = !targets.has(bot.name);
        for (const field of ["workspace", "codexHome", "claudeHome", "antigravityHome"]) {
          const location = bot[field];
          if (!location || (!other && folders.some(([, owned]) => !path.relative(owned, location)))) continue;
          if (overlaps(folder, location)) throw new Error(`${label} 与 ${bot.name} 的目录共用或重叠，不能删除`);
        }
      }
    }
    for (const bot of selected) {
      if (!removedNames.includes(bot.name)) assertOwnedChild(path.join(options.dataRoot, "managed-bots"), path.dirname(bot.configPath), "Bot 配置");
    }
  }
  recheck();
  const stopped = [];
  try {
    for (const bot of preview.bots.filter((item) => item.online)) {
      await options.stopBot(bot.name);
      stopped.push(bot.name);
    }
  } catch (error) {
    for (const name of stopped) await options.startBot(name).catch(() => {});
    throw new Error(`删除前停止 Bot 失败：${error.message}`);
  }

  const removed = [];
  try {
    recheck();
    for (const bot of selected) {
      await options.removeProfile(bot);
      recheck(removed);
      fs.rmSync(assertOwnedChild(path.join(options.dataRoot, "managed-bots"), path.dirname(bot.configPath), "Bot 配置"), { recursive: true, force: true });
      if (input?.deleteRuntime !== false) {
        fs.rmSync(assertOwnedChild(path.join(options.localAppData, "CodexFeishuBridge", "instances"), managedRuntimeRoot(options.localAppData, bot.name), "Bot 运行数据"), { recursive: true, force: true });
      }
      if (input?.deleteWorkspaces === true) {
        fs.rmSync(assertOwnedChild(options.workspaceRoot, bot.workspace, "工作空间"), { recursive: true, force: true });
      }
      removed.push(bot.name);
    }
    recheck(removed);
    if (kind === "space" && input?.deleteCodexHome === true) {
      fs.rmSync(assertOwnedChild(options.codexHomeRoot, preview.paths.codexHome, "空间 Codex Home"), { recursive: true, force: true });
    }
    if (shouldDeleteAntigravityHome) {
      fs.rmSync(assertOwnedChild(options.dataRoot, preview.paths.antigravityHome, "Antigravity Home"), { recursive: true, force: true });
    }
    pruneFactoryQueue(options.dataRoot, new Set(removed));
    clearClaudePending(options.dataRoot, removed, "claude");
    clearClaudePending(options.dataRoot, removed, "antigravity");
    clearCodexPendingReload(options.dataRoot, removed);
    return {
      ok: true,
      kind,
      removed,
      workspacesDeleted: input?.deleteWorkspaces === true,
      codexHomeDeleted: kind === "space" && input?.deleteCodexHome === true,
      antigravityHomeDeleted: shouldDeleteAntigravityHome,
      cloudApplicationsPreserved: true,
    };
  } catch (error) {
    for (const name of stopped.filter((name) => !removed.includes(name))) await options.startBot(name).catch(() => {});
    throw new Error(`删除未完成${removed.length ? `（已删除：${removed.join("、")}）` : ""}：${error.message}`);
  }
}

module.exports = {
  applyManagedRemoval,
  assertOwnedChild,
  isolatedSpaces,
  previewManagedBotRemoval,
  previewManagedSpaceRemoval,
};
