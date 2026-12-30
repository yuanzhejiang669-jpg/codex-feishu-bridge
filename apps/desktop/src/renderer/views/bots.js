import { fullAccessPatch, permissionReceipt } from "../execution-permissions.js";
import { api, escapeHtml, formatIpcError } from "../ipc.js";
import {
  engineLabel,
  getFilteredBots,
  getManagedBots,
  isBotFullAutoAuth,
  normalizeEngine,
  setState,
  store,
} from "../state.js";
import { openConfirmModal } from "../components/confirm-modal.js";
import { showToast } from "../components/toast.js";

function selectedManagedBotNames() {
  const valid = new Set(getManagedBots(store.desktopState).map((bot) => bot.name));
  return [...store.selectedBotNames].filter((name) => valid.has(name));
}

function shortWorkspaceLabel(fullPath) {
  const raw = String(fullPath || "").trim();
  if (!raw) return "—";
  if (raw.length <= 28) return raw;
  const sep = raw.includes("\\") ? "\\" : "/";
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 1) return raw;
  const last = parts[parts.length - 1];
  const prev = parts[parts.length - 2];
  if (last.length >= 22) return `…${sep}${last}`;
  return `…${sep}${prev}${sep}${last}`;
}

function unadoptedLegacyInstances(state) {
  const managed = new Set(getManagedBots(state).map((bot) => bot.name));
  return (state?.bridge?.instances || []).filter((item) => item?.name && !managed.has(item.name));
}

async function restartSelected(names, force, actions) {
  if (!names.length) return;
  try {
    const result = await api.restartBots({ names, force });
    const restarted = Array.isArray(result?.restarted) ? result.restarted.length : 0;
    const skippedActive = Array.isArray(result?.skippedActive) ? result.skippedActive.length : 0;
    const skippedOffline = Array.isArray(result?.skippedOffline) ? result.skippedOffline.length : 0;
    const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
    const parts = [`已重启 ${restarted} 个`];
    if (skippedActive) parts.push(`跳过 ${skippedActive} 个有在途任务`);
    if (skippedOffline) parts.push(`跳过 ${skippedOffline} 个未运行`);
    if (failed) parts.push(`失败 ${failed} 个`);
    showToast(
      parts.length > 1
        ? parts.join("，")
        : `已完成 ${restarted} 个 Bot 的${force ? "强制" : "安全"}重启`,
      failed ? "error" : (skippedActive || skippedOffline ? "warn" : "ok"),
    );
    store.selectedBotNames.clear();
    await actions.onRefresh?.({ force: false });
  } catch (error) {
    showToast(formatIpcError(error), "error");
  } finally {
    setState({ restartProgress: null });
  }
}

function restartLabel(value) {
  if (!value) return "";
  return "正在执行 Bot 重启：" + (value.message || (value.completed || 0) + "/" + (value.total || 0));
}

export function renderRestartProgress(value) {
  const band = document.getElementById("bot-restart-progress");
  if (!band) return;
  band.classList.toggle("hidden", !value);
  band.textContent = restartLabel(value);
}

export function renderBotsView(container, actions = {}) {
  if (!container) return;
  const state = store.desktopState;
  if (!state) {
    container.innerHTML = "";
    return;
  }

  const allBots = getManagedBots(state);
  const filteredBots = getFilteredBots(state, store.botFilters);
  const counts = {
    all: allBots.length,
    codex: allBots.filter((b) => normalizeEngine(b.engine) === "codex").length,
    claude: allBots.filter((b) => normalizeEngine(b.engine) === "claude").length,
    antigravity: allBots.filter((b) => normalizeEngine(b.engine) === "antigravity").length,
  };
  const idleOnlineBots = allBots.filter((b) => b.online && Number(b.activeRunCount || 0) === 0);
  const selectedNames = selectedManagedBotNames();
  const legacyInstances = unadoptedLegacyInstances(state);
  const queueBots = state.setup?.workspaceFactory?.bots || [];
  const pendingQueueCount = queueBots.filter((b) => b.status === "pending" || b.status === "failed").length;
  const allFilteredSelected = filteredBots.length > 0 && filteredBots.every((b) => store.selectedBotNames.has(b.name));

  const searchHadFocus = document.activeElement?.id === "bot-search";
  const searchCursor = searchHadFocus ? document.activeElement.selectionStart : null;

  container.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <div class="segmented" role="tablist" aria-label="按引擎筛选">
            ${[
              ["all", `全部 (${counts.all})`],
              ["codex", `Codex (${counts.codex})`],
              ["claude", `Claude (${counts.claude})`],
              ["antigravity", `Antigravity (${counts.antigravity})`],
            ].map(([val, label]) => `
              <button class="seg-btn ${store.botFilters.engine === val ? "active" : ""}" type="button" data-filter-engine="${val}">${label}</button>
            `).join("")}
          </div>
          <select class="select select-sm" id="bot-status-filter" aria-label="按状态筛选">
            <option value="all" ${store.botFilters.status === "all" ? "selected" : ""}>全部状态</option>
            <option value="idle" ${store.botFilters.status === "idle" ? "selected" : ""}>在线空闲</option>
            <option value="busy" ${store.botFilters.status === "busy" ? "selected" : ""}>运行中</option>
            <option value="offline" ${store.botFilters.status === "offline" ? "selected" : ""}>离线</option>
            <option value="non-full-auth" ${store.botFilters.status === "non-full-auth" ? "selected" : ""}>未明确配置完全授权</option>
            <option value="no-direct-api" ${store.botFilters.status === "no-direct-api" ? "selected" : ""}>未开飞书直连</option>
          </select>
          <input class="input input-sm input-search" id="bot-search" type="search" value="${escapeHtml(store.botFilters.search)}" placeholder="搜索名称 / ID / 渠道 / 目录" aria-label="搜索 Bot" />
        </div>
        <div class="toolbar-right">
          ${pendingQueueCount > 0 ? `<button class="btn btn-sm" type="button" id="btn-bots-open-queue">批量队列 (${pendingQueueCount})</button>` : ""}
          ${legacyInstances.length > 0 ? `<button class="btn btn-primary btn-sm" type="button" id="btn-adopt-legacy">接管现有 Bot (${legacyInstances.length})</button>` : `<button class="btn btn-sm" type="button" id="btn-adopt-legacy">接管现有 Bot</button>`}
          <button class="btn btn-sm" type="button" id="btn-restart-idle" ${idleOnlineBots.length === 0 ? "disabled" : ""}>重启全部空闲 (${idleOnlineBots.length})</button>
        </div>
      </div>

      ${selectedNames.length > 0 ? `
        <div class="selection-bar" id="bot-selection-bar">
          <span>已选择 <strong>${selectedNames.length}</strong> 个受管 Bot</span>
          <div class="inline-actions">
            <button class="btn btn-sm" type="button" id="select-all-bots-button">全选当前筛选</button>
            <button class="btn btn-sm" type="button" id="clear-all-bots-button">取消选择</button>
            <button class="btn btn-sm" type="button" id="batch-start-bots-button">批量启动所选</button>
            <button class="btn btn-sm" type="button" id="batch-stop-bots-button">批量停止所选</button>
            <button class="btn btn-sm" type="button" id="batch-access-bots-button">批量完全执行</button>
            <button class="btn btn-sm" type="button" id="batch-model-bots-button">批量改模型</button>
            <button class="btn btn-primary btn-sm" type="button" id="safe-restart-bots-button">安全重启所选 (${selectedNames.length})</button>
            <button class="btn btn-danger btn-sm" type="button" id="force-restart-bots-button">强制重启所选 (${selectedNames.length})</button>
          </div>
        </div>
      ` : ""}

      <div id="bot-restart-progress" role="status" class="loading-band ${store.restartProgress ? "" : "hidden"}">${escapeHtml(restartLabel(store.restartProgress))}</div>

      ${allBots.length === 0 ? `
        <div class="empty-state" id="bots-table">
          <div class="empty-state-title">尚未创建受管 Bot</div>
          <div class="empty-state-sub">可点击“+ 新建 Bot”向导创建 Codex、Claude Code 或 Antigravity 受管 Bot，或接管本机已存在的历史脚本 Bot。</div>
          <div class="inline-actions">
            <button class="btn btn-primary" type="button" id="btn-empty-create">+ 新建 Bot</button>
            <button class="btn" type="button" id="btn-empty-adopt">接管现有 Bot</button>
          </div>
        </div>
      ` : filteredBots.length === 0 ? `
        <div class="empty-state" id="bots-table">
          <div class="empty-state-title">没有匹配的 Bot</div>
          <div class="empty-state-sub">当前筛选条件下无结果，可清空筛选查看全部 ${allBots.length} 个受管 Bot。</div>
          <button class="btn btn-sm" type="button" id="btn-clear-bot-filters">清空筛选</button>
        </div>
      ` : `
        <table class="bot-table" id="bots-table">
          <thead>
            <tr>
              <th class="col-check">
                <input type="checkbox" id="bot-select-all" aria-label="全选当前筛选 Bot" ${allFilteredSelected ? "checked" : ""} />
              </th>
              <th class="col-bot">Bot / 引擎</th>
              <th class="col-status">运行状态</th>
              <th class="col-provider">渠道 / 模型 / 授权</th>
              <th class="col-workspace">工作空间</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${filteredBots.map((bot) => {
              const engine = normalizeEngine(bot.engine);
              const enginePillClass = engine === "claude" ? "pill-claude" : engine === "antigravity" ? "pill-agy" : "pill-codex";
              const runs = Number(bot.activeRunCount || 0);
              const fullAuth = isBotFullAutoAuth(bot);
              const checked = store.selectedBotNames.has(bot.name);
              const statusHtml = bot.online
                ? (runs > 0
                  ? `<span class="pill pill-busy"><span class="dot"></span>运行中 (${runs})</span>`
                  : `<span class="pill pill-ok"><span class="dot"></span>在线 · 空闲</span>`)
                : `<span class="pill pill-neutral">离线</span>`;
              const providerId = bot.provider?.id || (engine === "codex" ? (bot.openaiAccount || "全局配置") : "official");
              const modelName = bot.provider?.model || (engine === "antigravity" ? "原生默认" : "");
              const enabledFeatureTags = [
                bot.features?.cardButtons ? "卡片按钮" : "",
                bot.features?.docComments ? "文档评论" : "",
                bot.features?.botMenu ? "底部菜单" : "",
              ].filter(Boolean);
              return `
                <tr data-bot-row="${escapeHtml(bot.name)}">
                  <td class="col-check" data-stop-row-click="1">
                    <input type="checkbox" class="managed-bot-selection" value="${escapeHtml(bot.name)}" aria-label="选择 ${escapeHtml(bot.label || bot.name)}" ${checked ? "checked" : ""} />
                  </td>
                  <td class="col-bot">
                    <div class="bot-name-cell">
                      <div class="bot-name-top">
                        <span class="bot-title" title="${escapeHtml(bot.label || bot.name)}">${escapeHtml(bot.label || bot.name)}</span>
                        <span class="pill ${enginePillClass}">${escapeHtml(engineLabel(engine))}</span>
                      </div>
                      <span class="bot-id mono" title="${escapeHtml(bot.name)}">${escapeHtml(bot.name)}</span>
                    </div>
                  </td>
                  <td class="col-status">
                    <div class="cell-stack">
                      <div>${statusHtml}</div>
                      <span class="bot-id mono">${bot.processId ? `PID ${escapeHtml(bot.processId)}` : "未运行"}${bot.autoStart ? " · 自启" : ""}</span>
                    </div>
                  </td>
                  <td class="col-provider">
                    <div class="cell-stack">
                      <span class="truncate" title="${escapeHtml(`${providerId}${modelName ? ` / ${modelName}` : ""}`)}">${escapeHtml(providerId)}${modelName ? ` · <span class="mono">${escapeHtml(modelName)}</span>` : ""}</span>
                      <div class="inline-actions">${fullAuth ? `<span class="pill">已设主进程完全执行</span>` : `<span class="pill">按配置执行</span>`}${bot.directApiConfigured ? `<span class="pill pill-ok">飞书直连</span>` : ""}${enabledFeatureTags.map((tag) => `<span class="pill pill-busy">${escapeHtml(tag)}</span>`).join("")}</div>
                      <span class="truncate ${bot.executionStatus?.mismatch ? "text-danger" : ""}" title="${escapeHtml(permissionReceipt(bot))}">${escapeHtml(permissionReceipt(bot))}</span>
                    </div>
                  </td>
                  <td class="col-workspace">
                    <span class="mono truncate" title="${escapeHtml(bot.workspace || "")}">${escapeHtml(shortWorkspaceLabel(bot.workspace))}</span>
                  </td>
                  <td class="col-actions" data-stop-row-click="1">
                    <div class="cell-actions">
                      <button class="btn btn-sm" type="button" data-bot-toggle="${escapeHtml(bot.name)}" data-bot-online="${bot.online ? "1" : "0"}">${bot.online ? "停止" : "启动"}</button>
                      <button class="btn btn-sm" type="button" data-bot-detail="${escapeHtml(bot.name)}">详情</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      `}
    </div>
  `;

  if (searchHadFocus) {
    const searchEl = container.querySelector("#bot-search");
    if (searchEl) {
      searchEl.focus();
      if (typeof searchCursor === "number") searchEl.setSelectionRange(searchCursor, searchCursor);
    }
  }

  container.querySelectorAll("[data-filter-engine]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setState((s) => { s.botFilters.engine = btn.dataset.filterEngine; });
    });
  });

  container.querySelector("#bot-status-filter")?.addEventListener("change", (event) => {
    setState((s) => { s.botFilters.status = event.target.value; });
  });

  let searchDebounceTimer = null;
  container.querySelector("#bot-search")?.addEventListener("input", (event) => {
    const nextValue = event.target.value;
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      setState((s) => { s.botFilters.search = nextValue; });
    }, 150);
  });

  container.querySelector("#btn-clear-bot-filters")?.addEventListener("click", () => {
    setState((s) => {
      s.botFilters = { engine: "all", status: "all", search: "" };
    });
  });

  container.querySelector("#btn-empty-create")?.addEventListener("click", () => actions.onOpenWizard?.("single"));
  container.querySelector("#btn-bots-open-queue")?.addEventListener("click", () => actions.onOpenWizard?.("queue"));

  const handleAdoptLegacy = async () => {
    try {
      const preview = await api.previewLegacyAdoption({ names: legacyInstances.map((item) => item.name) });
      const items = Array.isArray(preview) ? preview : (preview?.bots || preview?.adoptable || []);
      if (!items.length) {
        showToast("当前未检测到需要接管的遗留脚本 Bot", "info");
        return;
      }
      const pending = items.filter(item => item.ready === false && item.queueable);
      const blocked = items.filter(item => item.ready === false && !item.queueable);
      const names = items.filter(item => item.ready !== false || item.queueable).map(item => item.name);
      openConfirmModal({
        title: `接管预览 · ${items.length} 个现有脚本 Bot`,
        description: `可立即接管 ${names.length - pending.length} 个，待空闲接管 ${pending.length} 个，阻断 ${blocked.length} 个。已接管的实例保留原工作空间和飞书凭据。`,
        warning: blocked.length ? "存在阻断项的 Bot 不会提交。其余实例执行前将重新检查。" : "",
        disabledReason: names.length ? "" : "当前没有可提交的 Bot。请先处理阻断项。",
        details: items.map((item) => [
          item.name,
          item.ready === false
            ? (item.queueable ? `待空闲接管（${(item.blockers || []).join("、")}）` : `阻断原因　${(item.blockers || []).join("、")}`)
            : item.workspace || item.status || "可接管",
        ]),
        confirmLabel: `确认提交 ${names.length} 个`,
        onConfirm: async () => {
          if (!names.length) return;
          const result = await api.applyLegacyAdoption({ names });
          const groups = [result?.adopted, result?.queued, result?.skipped, result?.failed];
          if (groups.every(Array.isArray) && groups.reduce((n, items) => n + items.length, 0) === names.length) {
            const [done, queued, skipped, failed] = groups.map(items => items.length);
            showToast(`已接管 ${done} 个，排队 ${queued} 个，跳过 ${skipped} 个，失败 ${failed} 个`,
              failed ? "error" : skipped || queued ? "info" : "ok");
          } else {
            showToast("提交后未收到完整的接管结果，请刷新并核对各实例。", "info");
          }
          await actions.onRefresh?.({ force: true });
        },
      });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  };
  container.querySelector("#btn-adopt-legacy")?.addEventListener("click", handleAdoptLegacy);
  container.querySelector("#btn-empty-adopt")?.addEventListener("click", handleAdoptLegacy);

  // Select all / checkboxes
  container.querySelector("#bot-select-all")?.addEventListener("change", (event) => {
    setState((s) => {
      if (event.target.checked) {
        for (const bot of filteredBots) s.selectedBotNames.add(bot.name);
      } else {
        for (const bot of filteredBots) s.selectedBotNames.delete(bot.name);
      }
    });
  });

  container.querySelector("#select-all-bots-button")?.addEventListener("click", () => {
    setState((s) => {
      for (const bot of filteredBots) s.selectedBotNames.add(bot.name);
    });
  });

  container.querySelector("#clear-all-bots-button")?.addEventListener("click", () => {
    setState((s) => { s.selectedBotNames.clear(); });
  });

  container.querySelectorAll(".managed-bot-selection").forEach((box) => {
    box.addEventListener("change", (event) => {
      setState((s) => {
        if (event.target.checked) s.selectedBotNames.add(event.target.value);
        else s.selectedBotNames.delete(event.target.value);
      });
    });
  });

  // Restart idle online bots
  container.querySelector("#btn-restart-idle")?.addEventListener("click", async (event) => {
    const names = idleOnlineBots.map((bot) => bot.name);
    if (!names.length) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = "处理中...";
    await restartSelected(names, false, actions);
  });

  // Safe restart selected
  container.querySelector("#batch-start-bots-button")?.addEventListener("click", async () => {
    const selected = allBots.filter((b) => selectedManagedBotNames().includes(b.name) && !b.online);
    let ok = 0, failed = 0;
    for (const bot of selected) { try { await api.startBot(bot.name); ok++; } catch { failed++; } }
    showToast(`批量启动完成：成功 ${ok}，失败 ${failed}，跳过在线 ${selectedManagedBotNames().length - selected.length}`, failed ? "error" : "ok");
    await actions.onRefresh?.({ force: false });
  });
  container.querySelector("#batch-stop-bots-button")?.addEventListener("click", () => {
    const names = selectedManagedBotNames().filter((name) => allBots.find((b) => b.name === name)?.online);
    if (!names.length) {
      showToast("所选 Bot 均已离线", "info");
      return;
    }
    const busy = allBots.filter((b) => names.includes(b.name) && Number(b.activeRunCount || 0) > 0).length;
    openConfirmModal({ dialogId: "batch-stop-dialog", confirmButtonId: "batch-stop-confirm", title: `批量停止所选 ${names.length} 个 Bot`, description: "停止所选在线 Bot。", warning: busy ? `其中 ${busy} 个 Bot 有活动任务。` : "", details: [["目标 Bot", names.join("、")]], danger: busy > 0, confirmLabel: "确认停止", onConfirm: async () => {
      let ok = 0, failed = 0; for (const name of names) { try { await api.stopBot(name); ok++; } catch { failed++; } }
      showToast(`批量停止完成：成功 ${ok}，失败 ${failed}`, failed ? "error" : "ok"); await actions.onRefresh?.({ force: false });
    } });
  });
  container.querySelector("#batch-access-bots-button")?.addEventListener("click", () => {
    const names = selectedManagedBotNames();
    const selected = allBots.filter(bot => names.includes(bot.name));
    if (!selected.length) return;
    openConfirmModal({
      dialogId: "batch-access-dialog", confirmButtonId: "batch-access-confirm", danger: true,
      title: `为所选 ${selected.length} 个 Bot 开启完全执行？`,
      description: "Codex 使用 danger-full-access 和 never，Claude 使用 bypassPermissions，Antigravity 使用 always-proceed，包含本人私聊插问。忙碌的 Bot 将等到空闲后重载。",
      warning: "命令可直接修改工作区外的文件。原生强制审批、计划限制和身份校验仍然有效。",
      details: [["仅限以下 Bot", selected.map(bot => bot.name).join("、")]],
      confirmLabel: "确认完全执行", onConfirm: async () => {
        let saved = 0, queued = 0;
        const failed = [];
        for (const bot of selected) {
          const engine = normalizeEngine(bot.engine);
          try {
            const result = await api.updateBotConfig({ name: bot.name, expectedEngine: engine, ...fullAccessPatch(engine) });
            if (result.applied === "queued-idle-reload") queued++;
            saved++;
          } catch (error) { failed.push(`${bot.name} ${formatIpcError(error)}`); }
        }
        showToast(`已保存 ${saved} 个，等待空闲 ${queued} 个${failed.length ? "。未完成 " + failed.join("、") : ""}`, failed.length ? "error" : "ok");
        await actions.onRefresh?.({ force: false });
      },
    });
  });

  container.querySelector("#batch-model-bots-button")?.addEventListener("click", async () => {
    const names = selectedManagedBotNames();
    const selected = allBots.filter((b) => names.includes(b.name));
    const engines = [...new Set(selected.map((b) => normalizeEngine(b.engine)))];
    if (engines.length !== 1) return showToast("请先筛选并选择同一引擎的 Bot，例如点击 Antigravity 筛选后全选。", "error");
    const desktopState = store.desktopState || {};
    const modelSuggestions = engines[0] === "claude"
      ? [...(desktopState.claudeProviders?.allProviders || []), ...(desktopState.claudeProviders?.providers || [])].flatMap((p) => p.models || [])
      : engines[0] === "antigravity"
        ? (desktopState.antigravityConfiguration?.providers || []).flatMap((p) => p.models || [])
        : (desktopState.modelSources?.accounts || []).flatMap((a) => a.models || []);
    openConfirmModal({ dialogId: "batch-model-dialog", confirmButtonId: "batch-model-confirm", title: `批量修改 ${engines[0]} 模型`, description: `将配置应用到 ${selected.length} 个所选 Bot（留空字段保持原值不变）。`, inputs: [
      { name: "model", label: "模型 ID（可选）", placeholder: "留空保持各 Bot 当前模型", autocomplete: "off", options: [...new Set(modelSuggestions.map((m) => typeof m === "string" ? m : m.id || m.modelId || "").filter(Boolean))] },
      { name: "reasoning", label: "思考强度（可选）", placeholder: "例如 low、medium、high、xhigh、ultra", autocomplete: "off" },
    ], confirmLabel: "应用配置", onConfirm: async (values) => {
      const model = String(values.model || "").trim();
      const reasoning = String(values.reasoning || "").trim();
      if (!model && !reasoning) {
        showToast("请至少填写模型 ID 或思考强度", "warn");
        return;
      }
      let ok = 0, failed = 0;
      for (const bot of selected) {
        const payload = { name: bot.name };
        if (model) payload.model = model;
        if (reasoning) payload.reasoning = reasoning;
        try { await api.updateBotConfig(payload); ok++; } catch { failed++; }
      }
      showToast(`批量改模型完成：成功 ${ok}，失败 ${failed}`, failed ? "error" : "ok"); await actions.onRefresh?.({ force: false });
    } });
  });

  // Safe restart selected
  container.querySelector("#safe-restart-bots-button")?.addEventListener("click", async (event) => {
    const names = selectedManagedBotNames();
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = "处理中...";
    await restartSelected(names, false, actions);
  });

  // Force restart selected (confirmation modal required)
  container.querySelector("#force-restart-bots-button")?.addEventListener("click", () => {
    const names = selectedManagedBotNames();
    const busyCount = allBots.filter((b) => names.includes(b.name) && Number(b.activeRunCount || 0) > 0).length;
    openConfirmModal({
      dialogId: "force-restart-dialog",
      confirmButtonId: "force-restart-confirm",
      title: `强制重启所选 ${names.length} 个 Bot`,
      description: "强制重启会立即终止所选 Bot 进程（包括在途任务），然后重新拉起。",
      warning: busyCount > 0 ? `注意：所选列表中包含 ${busyCount} 个有活动任务的 Bot，强制重启会中断其当前对话任务！` : "",
      details: [["目标 Bot", names.join("、")]],
      danger: true,
      confirmLabel: "确认强制重启",
      onConfirm: async () => {
        await restartSelected(names, true, actions);
      },
    });
  });

  // Row clicks & Start/Stop/Detail buttons
  container.querySelectorAll("[data-stop-row-click]").forEach((cell) => {
    cell.addEventListener("click", (event) => event.stopPropagation());
  });

  container.querySelectorAll("[data-bot-row]").forEach((row) => {
    row.addEventListener("click", () => {
      actions.onOpenBotDrawer?.(row.dataset.botRow, "config");
    });
  });

  container.querySelectorAll("[data-bot-detail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      actions.onOpenBotDrawer?.(btn.dataset.botDetail, "config");
    });
  });

  container.querySelectorAll("[data-bot-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const name = btn.dataset.botToggle;
      const online = btn.dataset.botOnline === "1";
      btn.disabled = true;
      btn.textContent = "处理中...";
      try {
        if (online) {
          await api.stopBot(name);
          showToast(`已停止 ${name}`, "ok");
        } else {
          await api.startBot(name);
          showToast(`已启动 ${name}`, "ok");
        }
        await actions.onRefresh?.({ force: false });
      } catch (error) {
        showToast(formatIpcError(error), "error");
        btn.disabled = false;
        btn.textContent = online ? "停止" : "启动";
      }
    });
  });
}
