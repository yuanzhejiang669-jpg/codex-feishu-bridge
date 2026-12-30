import { api, escapeHtml, formatIpcError } from "../ipc.js";
import { store } from "../state.js";
import { openConfirmModal } from "../components/confirm-modal.js";
import { showToast } from "../components/toast.js";

let safeCacheSnapshot = null;

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes || 0));
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function renderSafeCacheBody(snapshot) {
  if (!snapshot) {
    return `<div class="field-hint">点击“扫描缓存”查看可安全清理的更新包与临时缓存体积。不会触碰 Bot 配置、登录凭据、会话记录、工作区与浏览器数据。</div>`;
  }
  const existing = (snapshot.items || []).filter((item) => item.exists);
  if (!existing.length) {
    return `<div class="field-hint">扫描完成：当前没有可清理的更新安装包或临时运行缓存（0 MB）。</div>`;
  }
  return `
    <div class="field-hint">扫描完成：共发现 ${existing.length} 项可安全清理缓存，合计 <strong>${escapeHtml(formatBytes(snapshot.totalBytes))}</strong>（${snapshot.totalFiles} 个文件）。</div>
    <div class="item-list">
      ${existing.map((item) => `
        <div class="item-row">
          <div class="item-main">
            <div class="item-title">
              <span>${escapeHtml(item.label)}</span>
              <span class="pill pill-neutral">${escapeHtml(formatBytes(item.bytes))}</span>
            </div>
            <div class="item-sub mono">${escapeHtml(item.path)}</div>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderPathRow(label, filePath) {
  if (!filePath) return "";
  return `
    <div class="path-row">
      <div class="path-row-main">
        <span class="path-label">${escapeHtml(label)}</span>
        <span class="path-value" title="${escapeHtml(filePath)}">${escapeHtml(filePath)}</span>
      </div>
      <div class="inline-actions">
        <button class="btn btn-sm" type="button" data-open-path="${escapeHtml(filePath)}">打开</button>
        <button class="btn btn-sm" type="button" data-copy-path="${escapeHtml(filePath)}">复制</button>
      </div>
    </div>
  `;
}

export function renderSystemView(container, actions = {}) {
  if (!container) return;
  const state = store.desktopState;
  if (!state) {
    container.innerHTML = "";
    return;
  }

  const appInfo = state.app || {};
  const engineInfo = state.engine || {};
  const update = state.update || {};
  const settings = state.settings || {};
  const setup = state.setup || {};
  const spaces = setup.managedSpaces || [];
  const activeRuns = (setup.managedBots || []).reduce((sum, bot) => sum + Number(bot.activeRunCount || 0), 0);
  const canInstallUpdate = ["downloaded", "blocked"].includes(update.status);
  const updateBusy = ["checking", "downloading", "installing"].includes(update.status);
  const progressValue = update.progress ?? update.percent;
  const updateStatusText = update.status === "downloading" && Number.isFinite(Number(progressValue))
    ? `${update.message || "正在下载更新"} (${Math.round(Number(progressValue))}%)`
    : update.status === "installing"
      ? "正在停止 Bot 并准备安装..."
      : update.status === "blocked" && update.error
        ? `已暂停安装：${update.error}`
        : ["error", "downloaded"].includes(update.status) && update.error
          ? `更新失败：${update.error}`
          : (update.message || update.status || "未检查");
  const ownerHintText = !settings.ownerOpenId && settings.autoBoundOwnerOpenId
    ? `已通过首次私聊自动绑定：${settings.autoBoundOwnerOpenId}${/^on_/.test(settings.autoBoundOwnerOpenId) ? "（跨 Bot 统一 Union ID）" : ""}（留空将继续沿用自动绑定；如需显式指定请填写 on_ 开头的 Union ID）。`
    : "留空则自动通过首次私聊绑定跨 Bot 统一 Union ID；如需手动覆盖建议填写 on_ 开头的 Union ID（全引擎通用），保存后同步至所有共享库并重载空闲 Bot。";
  const currentIdleTimeoutMinutes = Number.isInteger(settings.idleTimeoutMinutes) ? settings.idleTimeoutMinutes : 0;
  const idleTimeoutPresets = [
    { value: 60, label: "60 分钟" },
    { value: 120, label: "120 分钟（2 小时）" },
    { value: 240, label: "240 分钟（4 小时）" },
    { value: 0, label: "关闭（默认，沿用原生超时）" },
  ];
  const hasCustomIdleTimeout = !idleTimeoutPresets.some((item) => item.value === currentIdleTimeoutMinutes);

  container.innerHTML = `
    <div class="two-col">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">客户端版本与更新</h2>
            <div class="card-sub">打包运行时、引擎版本及系统安全存储状态</div>
          </div>
          <span class="pill ${appInfo.credentialStorageAvailable ? "pill-ok" : "pill-danger"}">
            ${appInfo.credentialStorageAvailable ? "安全存储就绪" : "存储异常"}
          </span>
        </div>
        <div class="card-body">
          <dl class="kv-grid">
            <dt>客户端版本</dt><dd class="mono">v${escapeHtml(appInfo.version || "")} (${escapeHtml(appInfo.platform || "")}/${escapeHtml(appInfo.arch || "")})</dd>
            <dt>引擎提交</dt><dd class="mono">${escapeHtml(engineInfo.sourceCommit || engineInfo.manifest?.sourceCommit || "开发态源码")}</dd>
            <dt>内置 Node / Lark</dt><dd class="mono">${escapeHtml(engineInfo.nodeVersion || "-")} · lark-cli ${escapeHtml(engineInfo.larkCliVersion || "-")}</dd>
            <dt>安全凭据后端</dt><dd>${escapeHtml(appInfo.credentialStorage || "未知")}</dd>
            <dt>更新状态</dt><dd>${escapeHtml(updateStatusText)}${update.latestVersion ? `（最新 v${escapeHtml(update.latestVersion)}）` : ""}</dd>
          </dl>
          ${activeRuns > 0 ? `<div class="field-hint text-warn">当前有 ${activeRuns} 个活跃任务；安装更新会自动保护在途任务并在空闲时滚动恢复。</div>` : ""}
          <div class="inline-actions">
            <button class="btn btn-sm" type="button" id="btn-sys-check-update" ${update.supported === false || updateBusy ? "disabled" : ""}>${update.status === "downloading" ? "下载中..." : update.status === "checking" ? "检查中..." : "检查更新"}</button>
            <button class="btn btn-primary btn-sm" type="button" id="btn-sys-install-update" ${!canInstallUpdate ? "disabled" : ""}>${update.status === "installing" ? "安装中..." : "安装并重启"}</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">客户端偏好与主用户身份归属</h2>
            <div class="card-sub">控制后台驻留策略及跨 Bot 私聊共享会话归属边界</div>
          </div>
        </div>
        <div class="card-body">
          <label class="checkbox-row">
            <input type="checkbox" id="sys-launch-at-login" ${settings.launchAtLogin ? "checked" : ""} />
            <span>
              <strong>系统登录时后台启动</strong>
              <div class="field-hint">开机后静默拉起桌面端并自动恢复已开启自启的受管 Bot。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="sys-new-bot-access" ${settings.fullAccessForNewBots ? "checked" : ""} />
            <span>
              <strong>新建 Bot 时预选完全执行</strong>
              <div class="field-hint">适用于三个引擎的单个和批量创建。创建前可调整，现有 Bot 与待注册队列保持原设置。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="sys-close-to-tray" ${settings.closeToTray ? "checked" : ""} />
            <span>
              <strong>关闭主窗口时最小化到托盘</strong>
              <div class="field-hint">保持受管 Bot 持续在线，可通过系统托盘随时恢复窗口；右键托盘选择“退出客户端”会统一关闭所有受管 Bot（有活动任务时先弹出保护确认）。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="sys-release-window-in-tray" ${settings.releaseWindowInTray ? "checked" : ""} ${settings.closeToTray ? "" : "disabled"} />
            <span>
              <strong>托盘隐藏 3 分钟后释放界面进程（省内存）</strong>
              <div class="field-hint">默认关闭以保持托盘秒开体验；开启后隐藏到托盘满 3 分钟将释放约 150~250 MB 界面内存，再次打开需约 0.5 秒重新载入，不影响后台 Bot 运行。</div>
            </span>
          </label>

          <div class="field">
            <label for="sys-idle-timeout-minutes">空闲无进展自动中止（三引擎通用）</label>
            <select class="select" id="sys-idle-timeout-minutes">
              ${idleTimeoutPresets.map((item) => `<option value="${item.value}" ${currentIdleTimeoutMinutes === item.value ? "selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}
              ${hasCustomIdleTimeout ? `<option value="${currentIdleTimeoutMinutes}" selected>自定义：${currentIdleTimeoutMinutes} 分钟</option>` : ""}
            </select>
            <span class="field-hint">适用于三种引擎。关闭时飞桥不会因静默结束任务，原生超时和手动 /stop 仍然生效。保存后仅重载空闲 Bot。</span>
          </div>

          <form id="sys-owner-form" class="field">
            <label for="input-owner-open-id">主用户飞书 Union ID / Open ID（跨 Bot 私聊共享归属）</label>
            <div class="inline-actions">
              <input
                class="input mono"
                id="input-owner-open-id"
                name="ownerOpenId"
                value="${escapeHtml(settings.ownerOpenId || "")}"
                pattern="^$|^(?:on|ou)_[A-Za-z0-9]+$"
                placeholder="on_xxxxxxxxxxxxxxxx（推荐全 Bot 通用）"
              />
              <button class="btn btn-primary btn-sm" type="submit" id="btn-save-owner-open-id">保存归属 ID</button>
            </div>
            <span class="field-hint">${escapeHtml(ownerHintText)}</span>
          </form>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">数据 Schema 与本机目录</h2>
          <div class="card-sub">Schema v${escapeHtml(setup.dataSchema?.version ?? 1)} · 模式：${escapeHtml(setup.mode === "production" ? "生产模式" : "开发沙箱")}</div>
        </div>
      </div>
      <div class="card-body">
        ${renderPathRow("持久数据目录 (dataRoot)", setup.dataRoot)}
        ${renderPathRow("工作空间根目录 (workspaceRoot)", setup.workspaceRoot)}
        ${renderPathRow("隔离 Codex Home 根目录", setup.codexHomeRoot)}
        ${renderPathRow("运行态数据目录 (runtimeLocalAppData)", setup.runtimeLocalAppData)}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">安全缓存维护</h2>
          <div class="card-sub">仅清理白名单内的更新包与临时运行缓存，绝不触碰 Bot 配置、凭据、对话记录与工作区</div>
        </div>
        <div class="inline-actions">
          <button class="btn btn-sm" type="button" id="btn-sys-inspect-cache">扫描缓存</button>
          <button class="btn btn-sm" type="button" id="btn-sys-clear-cache" ${safeCacheSnapshot && safeCacheSnapshot.existingCount === 0 ? "disabled" : ""}>安全清理缓存</button>
        </div>
      </div>
      <div class="card-body" id="sys-safe-cache-body">
        ${renderSafeCacheBody(safeCacheSnapshot)}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">受管隔离空间（${spaces.length}）</h2>
          <div class="card-sub">管理由批量空间工厂创建的独立 Codex Home 隔离空间</div>
        </div>
      </div>
      <div class="item-list">
        ${spaces.length ? spaces.map((sp) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(sp.spaceName)}</span>
                <span class="pill pill-neutral">${(sp.bots || []).length} 个 Bot</span>
              </div>
              <div class="item-sub mono">${escapeHtml(sp.codexHome)}</div>
            </div>
            <button class="btn btn-danger btn-sm" type="button" data-remove-space="${escapeHtml(sp.id)}">删除空间</button>
          </div>
        `).join("") : `<div class="empty-state"><div class="empty-state-sub">当前没有由空间工厂创建的隔离 Codex 空间。</div></div>`}
      </div>
    </div>
  `;

  container.querySelector("#btn-sys-check-update")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = "检查中...";
    try {
      await api.checkUpdate();
      showToast("已完成更新检查", "info");
      await actions.onRefresh?.({ force: false });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "检查更新";
    }
  });

  container.querySelector("#btn-sys-install-update")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = "准备安装...";
    try {
      const result = await api.installUpdate();
      if (result?.status === "blocked") {
        showToast(result.error || "请等待活动任务结束后再安装", "warn");
        await actions.onRefresh?.({ force: false });
      }
    } catch (error) {
      showToast(formatIpcError(error), "error");
      btn.disabled = false;
      btn.textContent = "安装并重启";
    }
  });

  container.querySelector("#sys-launch-at-login")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    input.disabled = true;
    try {
      await api.setSettings({ launchAtLogin: input.checked });
      showToast(input.checked ? "已启用系统登录启动" : "已关闭系统登录启动", "ok");
      await actions.onRefresh?.({ force: false });
    } catch (error) {
      input.checked = !input.checked;
      showToast(formatIpcError(error), "error");
    } finally {
      input.disabled = false;
    }
  });

  container.querySelector("#sys-new-bot-access")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    const enable = input.checked;
    input.checked = !enable;
    const save = async () => {
      await api.setSettings({ fullAccessForNewBots: enable });
      input.checked = enable;
      showToast(enable ? "新建 Bot 将预选完全执行" : "新建 Bot 将默认沿用原生设置", "ok");
      await actions.onRefresh?.({ force: false });
    };
    if (enable) {
      openConfirmModal({
        title: "为新建 Bot 预选完全执行？", danger: true,
        description: "Codex 预选完全访问且不请求审批，Claude 预选 bypassPermissions，Antigravity 预选主会话及本人私聊插问完全执行。",
        warning: "命令可直接更改工作区外的文件。仅对你信任的环境启用，原生强制审批仍然有效。",
        confirmLabel: "启用预选", onConfirm: save,
      });
    } else {
      try { await save(); } catch (error) { showToast(formatIpcError(error), "error"); }
    }
  });

  container.querySelector("#sys-close-to-tray")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    input.disabled = true;
    try {
      await api.setSettings({ closeToTray: input.checked });
      showToast(input.checked ? "关闭窗口将最小化到托盘" : "关闭窗口将直接退出客户端", "ok");
      await actions.onRefresh?.({ force: false });
    } catch (error) {
      input.checked = !input.checked;
      showToast(formatIpcError(error), "error");
    } finally {
      input.disabled = false;
    }
  });

  container.querySelector("#sys-release-window-in-tray")?.addEventListener("change", async (event) => {
    const input = event.currentTarget;
    input.disabled = true;
    try {
      await api.setSettings({ releaseWindowInTray: input.checked });
      showToast(
        input.checked
          ? "已开启托盘 3 分钟后自动释放界面进程（省内存）"
          : "已关闭自动释放界面进程（保持托盘秒开）",
        "ok",
      );
      await actions.onRefresh?.({ force: false });
    } catch (error) {
      input.checked = !input.checked;
      showToast(formatIpcError(error), "error");
    } finally {
      input.disabled = false;
    }
  });

  container.querySelector("#btn-sys-inspect-cache")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = "扫描中...";
    try {
      safeCacheSnapshot = await api.inspectSafeCache();
      const body = container.querySelector("#sys-safe-cache-body");
      if (body) body.innerHTML = renderSafeCacheBody(safeCacheSnapshot);
      const clearBtn = container.querySelector("#btn-sys-clear-cache");
      if (clearBtn) clearBtn.disabled = safeCacheSnapshot.existingCount === 0;
      showToast(
        safeCacheSnapshot.existingCount > 0
          ? `扫描完成：可安全释放 ${formatBytes(safeCacheSnapshot.totalBytes)}`
          : "扫描完成：当前没有可清理的缓存",
        "info",
      );
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "扫描缓存";
    }
  });

  container.querySelector("#btn-sys-clear-cache")?.addEventListener("click", async () => {
    try {
      const preview = await api.inspectSafeCache();
      safeCacheSnapshot = preview;
      const body = container.querySelector("#sys-safe-cache-body");
      if (body) body.innerHTML = renderSafeCacheBody(preview);
      const existing = (preview.items || []).filter((item) => item.exists);
      if (!existing.length) {
        showToast("当前没有可清理的缓存", "info");
        return;
      }
      openConfirmModal({
        title: "安全清理缓存",
        description: `将删除 ${existing.length} 项白名单缓存目录，预计释放 ${formatBytes(preview.totalBytes)}（${preview.totalFiles} 个文件）。不会影响 Bot 配置、凭据、对话记录、工作区与浏览器数据。`,
        details: existing.map((item) => [`${item.label} (${formatBytes(item.bytes)})`, item.path]),
        danger: false,
        confirmLabel: "确认清理缓存",
        onConfirm: async () => {
          const result = await api.clearSafeCache({});
          safeCacheSnapshot = result.remaining || null;
          const nextBody = container.querySelector("#sys-safe-cache-body");
          if (nextBody) nextBody.innerHTML = renderSafeCacheBody(safeCacheSnapshot);
          const clearBtn = container.querySelector("#btn-sys-clear-cache");
          if (clearBtn) clearBtn.disabled = !safeCacheSnapshot || safeCacheSnapshot.existingCount === 0;
          if (Array.isArray(result.failed) && result.failed.length) {
            showToast(`已释放 ${formatBytes(result.freedBytes)}，另有 ${result.failed.length} 项清理失败`, "warn");
          } else {
            showToast(`缓存清理完成，共释放 ${formatBytes(result.freedBytes)}`, "ok");
          }
        },
      });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });

  container.querySelector("#sys-idle-timeout-minutes")?.addEventListener("change", async (event) => {
    const select = event.currentTarget;
    const prevValue = String(currentIdleTimeoutMinutes);
    const minutes = Number(select.value);
    select.disabled = true;
    try {
      await api.setSettings({ idleTimeoutMinutes: minutes });
      showToast(
        minutes === 0
          ? "已关闭飞桥空闲自动中止，保留原生限制。空闲 Bot 将自动重载"
          : `已将三引擎空闲自动中止设为 ${minutes} 分钟，空闲 Bot 将自动重载`,
        "ok",
      );
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      select.value = prevValue;
      showToast(formatIpcError(error), "error");
    } finally {
      select.disabled = false;
    }
  });

  container.querySelector("#sys-owner-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const ownerOpenId = String(form.elements.ownerOpenId.value || "").trim();
    const btn = container.querySelector("#btn-save-owner-open-id");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "处理中...";
    }
    try {
      await api.setOwnerOpenId({ ownerOpenId });
      showToast(ownerOpenId ? "主用户归属 ID 已保存并同步至全部引擎共享库" : "已清空主用户归属 ID", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "保存归属 ID";
      }
    }
  });

  container.querySelectorAll("[data-open-path]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await api.openPath(btn.dataset.openPath);
        if (res && res.ok === false) showToast(res.error || "无法打开路径", "error");
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelectorAll("[data-copy-path]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.copyPath(btn.dataset.copyPath);
        showToast("路径已复制", "ok");
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelectorAll("[data-remove-space]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const spaceId = btn.dataset.removeSpace;
      try {
        const preview = await api.previewManagedRemoval({ kind: "space", id: spaceId });
        const activeCount = (preview.bots || []).reduce((sum, b) => sum + Number(b.activeRunCount || 0), 0);
        openConfirmModal({
          title: preview.title || "删除隔离空间",
          description: `将移除该空间内的 ${(preview.bots || []).length} 个受管 Bot 配置（不删除飞书云端应用）。`,
          warning: activeCount > 0 ? `空间内仍有 ${activeCount} 个活动任务，已阻断删除。` : "",
          disabledReason: activeCount > 0 ? "存在活动任务，请等待完成后再删除空间。" : "",
          details: [
            ["空间名称", preview.spaceName || ""],
            ["Codex Home", preview.paths?.codexHome || ""],
          ],
          checkboxes: [
            { name: "deleteCodexHome", label: "同时删除隔离 Codex Home 目录", hint: preview.paths?.codexHome || "", checked: true },
            { name: "deleteWorkspaces", label: "同时删除关联工作空间目录", checked: false },
            { name: "deleteRuntime", label: "清理运行态日志与会话状态", checked: true },
          ],
          danger: true,
          confirmLabel: "确认删除空间",
          onConfirm: async (values) => {
            await api.applyManagedRemoval({
              kind: "space",
              id: spaceId,
              deleteCodexHome: values.deleteCodexHome === true,
              deleteWorkspaces: values.deleteWorkspaces === true,
              deleteRuntime: values.deleteRuntime !== false,
            });
            showToast("隔离空间已删除", "ok");
            await actions.onRefresh?.({ force: true });
          },
        });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });
}
