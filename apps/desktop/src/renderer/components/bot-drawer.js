import { codexPermissionFields, permissionReceipt } from "../execution-permissions.js";
import { api, escapeHtml, formatIpcError } from "../ipc.js";
import { checkedModelProbe, CODEX_HINTS, effortOptions, lookupClaudeEfforts, missingProviderOption, updateEffortSelectOptions } from "../effort-options.js";
import { engineLabel, getManagedBots, normalizeEngine, setState, store } from "../state.js";
import { openConfirmModal } from "./confirm-modal.js";
import { showToast } from "./toast.js";

let previousFocus = null;
// One open drawer owns the draft. Never capture passwords, account bindings
// or auto-start, which have their own immediate save operations.
const draftFields = ["cfg-label", "cfg-model", "cfg-reasoning", "cfg-provider", "cfg-perm-mode", "cfg-sandbox", "cfg-approval",
  "cfg-feature-cron", "cfg-feature-card-buttons", "cfg-feature-doc-comments", "cfg-feature-bot-menu"];
let draft = new Map();
let drawerIdentity = "";
let refreshCallback = null;
let larkAuthBotName = "";
let logRefreshTimer = null;
const readinessCache = new Map();

const logState = {
  stream: "main",
  lines: 200,
  loading: false,
  data: null,
  error: "",
  autoRefresh: false,
  filterText: "",
};

const ANTIGRAVITY_EFFORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max"];
const ANTIGRAVITY_EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;

export function extractAntigravityDrawerCatalog(res) {
  const flatItems = Array.isArray(res?.models) ? res.models : [];
  const optionsList = Array.isArray(res?.configOptions) ? res.configOptions : [];
  const matches = (item, keys) => [item?.id, item?.category, item?.name]
    .some(value => keys.includes(String(value || "").toLowerCase()));
  const modelOpt = optionsList.find(item => matches(item, ["model"]));
  const effortOpt = optionsList.find(item => matches(item, ["thought_level", "reasoning_effort", "effort"]));
  const expanded = items => items.flatMap(item => Array.isArray(item?.options) ? expanded(item.options) : [item]);
  const thoughtLevels = Array.isArray(effortOpt?.options)
    ? [...new Set(expanded(effortOpt.options)
        .map((item) => (typeof item === "string" ? item : String(item?.value || item?.id || "")).trim().toLowerCase())
        .filter(lvl => /^[a-z0-9][a-z0-9._-]*$/.test(lvl)))]
    : [];
  const flatIdOf = (m) => (typeof m === "string" ? m : String(m?.id || m?.modelId || m?.model || "")).trim();
  const modelEfforts = new Map();
  const models = [];

  if (Array.isArray(modelOpt?.options) && modelOpt.options.length) {
    const currentBaseModel = String(modelOpt.currentValue || "").trim();
    for (const opt of expanded(modelOpt.options)) {
      const id = (typeof opt === "string" ? opt : String(opt?.value || opt?.id || "")).trim();
      if (!id || modelEfforts.has(id)) continue;
      const matched = new Set();
      for (const flat of flatItems) {
        const fid = flatIdOf(flat);
        if (!fid.startsWith(`${id}-`)) continue;
        const suffix = fid.slice(id.length + 1).toLowerCase();
        if (ANTIGRAVITY_EFFORT_ORDER.includes(suffix) || thoughtLevels.includes(suffix)) matched.add(suffix);
      }
      if (!matched.size && id === currentBaseModel) {
        for (const lvl of thoughtLevels) matched.add(lvl);
      }
      const ordered = [...new Set([...ANTIGRAVITY_EFFORT_ORDER, ...matched])].filter((lvl) => matched.has(lvl));
      modelEfforts.set(id, ordered);
      models.push(id);
    }
  } else {
    for (const flat of flatItems) {
      const id = flatIdOf(flat);
      if (!id || modelEfforts.has(id)) continue;
      const explicit = Array.isArray(flat?.supportedEfforts) && flat.supportedEfforts.length
        ? flat.supportedEfforts
        : Array.isArray(flat?.supportedReasoningEfforts) && flat.supportedReasoningEfforts.length
          ? flat.supportedReasoningEfforts
          : Array.isArray(flat?.efforts) && flat.efforts.length
            ? flat.efforts
            : [];
      const normalized = explicit.map((lvl) => String(lvl || "").trim().toLowerCase()).filter(Boolean);
      modelEfforts.set(id, normalized);
      models.push(id);
    }
  }

  const defaultLevels = thoughtLevels.length ? thoughtLevels : [...ANTIGRAVITY_EFFORT_ORDER];
  const levelsForModel = (rawModelId) => {
    const trimmed = String(rawModelId || "").trim();
    if (!trimmed) return defaultLevels;
    const direct = modelEfforts.get(trimmed);
    if (direct && direct.length) return direct;
    const stripped = trimmed.replace(ANTIGRAVITY_EFFORT_SUFFIX_RE, "");
    const base = stripped && stripped !== trimmed ? modelEfforts.get(stripped) : null;
    if (base && base.length) return base;
    return defaultLevels;
  };
  return { models, defaultLevels, levelsForModel };
}


function formatFilteredLogText(data, filterText) {
  if (!data) return "";
  if (!data.exists) return "（日志文件尚未生成）";
  const raw = data.text || "";
  if (!raw) return "（日志文件当前为空）";
  const query = String(filterText || "").trim().toLowerCase();
  if (!query) return raw;
  return raw.split(/\r?\n/).filter((line) => line.toLowerCase().includes(query)).join("\n");
}

export function configureBotDrawer({ onRefresh } = {}) {
  refreshCallback = onRefresh || null;
}

export function isBotDrawerOpen() {
  return Boolean(store.activeDrawerBotName);
}

export function openBotDrawer(botName, tab = "config", focusField = "") {
  if (!botName) return;
  draft = new Map();
  drawerIdentity = "";
  invalidateDrawerRead();
  readinessCache.clear();
  stopLogRefresh();
  logState.autoRefresh = false;
  previousFocus = document.activeElement;
  logState.data = null;
  logState.error = "";
  logState.stream = "main";
  logState.filterText = "";
  setState({
    activeDrawerBotName: botName,
    drawerTab: ["config", "readiness", "logs"].includes(tab) ? tab : "config",
    drawerFocusField: focusField || "",
  });
  if (store.drawerTab === "readiness") {
    void loadReadiness(botName);
  } else if (store.drawerTab === "logs") {
    void loadLogs(botName);
  }
}

export function closeBotDrawer() {
  draft = new Map();
  drawerIdentity = "";
  invalidateDrawerRead();
  readinessCache.clear();
  logState.data = null;
  stopLogRefresh();
  logState.autoRefresh = false;
  const backdrop = document.getElementById("bot-drawer");
  if (backdrop) {
    backdrop.classList.remove("open");
    backdrop.innerHTML = "";
  }
  setState({ activeDrawerBotName: "", drawerFocusField: "" });
  if (previousFocus && typeof previousFocus.focus === "function") {
    try {
      previousFocus.focus();
    } catch {
      // ignore
    }
  }
  previousFocus = null;
}

function stopLogRefresh() {
  if (logRefreshTimer) clearInterval(logRefreshTimer);
  logRefreshTimer = null;
}

// One drawer, one active tab. A previous IPC reply must never repaint
// another Bot, even after closing and reopening a drawer with the same name.
let activeRead;
function invalidateDrawerRead() {
  activeRead = undefined;
  logState.loading = false;
}
function beginDrawerRead(botName, tab) {
  const ticket = Symbol();
  activeRead = ticket;
  return () => activeRead === ticket && store.activeDrawerBotName === botName && store.drawerTab === tab;
}

async function loadReadiness(botName) {
  if (store.activeDrawerBotName !== botName || store.drawerTab !== "readiness") return;
  const current = beginDrawerRead(botName, "readiness");
  readinessCache.set(botName, { loading: true, result: null, error: "" });
  renderBotDrawer();
  try {
    const result = await api.checkBotReadiness(botName);
    if (!current()) return;
    readinessCache.set(botName, { loading: false, result, error: "" });
  } catch (error) {
    if (!current()) return;
    readinessCache.set(botName, { loading: false, result: null, error: formatIpcError(error) });
  }
  renderBotDrawer();
}

async function loadLogs(botName) {
  if (store.activeDrawerBotName !== botName || store.drawerTab !== "logs") return;
  const current = beginDrawerRead(botName, "logs");
  logState.loading = true;
  logState.error = "";
  if (!refreshLogPane()) renderBotDrawer();
  try {
    const result = await api.readBotLogs({
      name: botName,
      stream: logState.stream,
      lines: logState.lines,
    });
    if (!current()) return;
    logState.data = result;
  } catch (error) {
    if (!current()) return;
    logState.error = formatIpcError(error);
  }
  logState.loading = false;
  if (!refreshLogPane()) renderBotDrawer();
}

function refreshLogPane() {
  const root = globalThis.document?.getElementById("drawer-panel-logs");
  const box = root?.querySelector("#log-viewer-box");
  if (!box) return false;
  const refresh = root.querySelector("#btn-log-refresh");
  refresh.disabled = logState.loading;
  refresh.textContent = logState.loading ? "读取中..." : "刷新日志";
  const warning = root.querySelector("#log-read-error");
  warning.textContent = logState.error || "";
  warning.classList.toggle("hidden", !logState.error);
  const { data, filterText } = logState;
  root.querySelector("#btn-log-copy").disabled = !data?.text;
  root.querySelector("#log-read-meta").textContent = logDescription(data);
  const atEnd = box.scrollHeight - box.clientHeight - box.scrollTop <= 2;
  const offset = box.scrollTop;
  const text = data ? formatFilteredLogText(data, filterText) : logState.loading ? "正在加载并脱敏日志..." : "";
  if (box.textContent !== text) {
    box.textContent = text;
    box.scrollTop = atEnd ? box.scrollHeight : offset;
  }
  return true;
}

function logDescription(data) {
  return data ? [data.filePath, data.updatedAt && "更新于 " + data.updatedAt, data.truncated && "已截断至末尾 256 KiB"]
    .filter(Boolean).join(" · ") : "";
}

function renderPathRow(label, filePath, extraHint = "") {
  if (!filePath) return "";
  return `
    <div class="path-row">
      <div class="path-row-main">
        <span class="path-label">${escapeHtml(label)}${extraHint ? ` <span class="text-muted">（${escapeHtml(extraHint)}）</span>` : ""}</span>
        <span class="path-value" title="${escapeHtml(filePath)}">${escapeHtml(filePath)}</span>
      </div>
      <div class="inline-actions">
        <button class="btn btn-sm" type="button" data-open-path="${escapeHtml(filePath)}">打开</button>
        <button class="btn btn-sm" type="button" data-copy-path="${escapeHtml(filePath)}">复制</button>
      </div>
    </div>
  `;
}

function resolveDrawerFeatures(bot) {
  return {
    cronJobs: bot?.features?.cronJobs !== false,
    cardButtons: bot?.features?.cardButtons === true,
    docComments: bot?.features?.docComments === true,
    botMenu: bot?.features?.botMenu === true,
  };
}

function formatFeatureResourceSummary(features) {
  const extraCount = [features.cardButtons, features.docComments, features.botMenu].filter(Boolean).length;
  if (extraCount === 0) {
    return {
      pillClass: "pill-ok",
      pillText: "0 额外进程",
      hintText: "当前不增加额外 lark-cli 常驻进程（0 MB 额外内存）。",
    };
  }
  return {
    pillClass: "pill-busy",
    pillText: `+${extraCount} 个 lark-cli`,
    hintText: `已勾选 ${extraCount} 项额外监听，将为该 Bot 多常驻 ${extraCount} 个 lark-cli 进程（约 +${extraCount * 15} ~ ${extraCount * 30} MB）；点击底部“保存配置”生效。`,
  };
}

function renderConfigTab(bot, state) {
  const engine = normalizeEngine(bot.engine);

  let authSection = "";
  let providerSection = "";

  if (engine === "antigravity") {
    const currentMode = bot.antigravity?.permissionMode || "";
    const legacyGrant = currentMode === "always-proceed" && bot.antigravity?.fullAccessScope !== "owner-dialogs";
    const selectedMode = !legacyGrant && currentMode === "always-proceed" && bot.antigravity?.ownerPlanExecution === true
      ? "always-proceed-with-plans" : currentMode;
    const providers = state?.antigravityConfiguration?.providers || [];
    const currentProviderId = bot.provider?.id || "official";
    const currentModel = bot.provider?.model || "";
    const currentReasoning = bot.provider?.reasoning || "";
    const modeOptions = [
      ["", "沿用 Antigravity 设置"], ["auto", "原生自动审批（需 CLI 支持）"],
      ["always-proceed", "均完全执行（主会话、追加要求、本人私聊插问）"],
      ["always-proceed-with-plans", "完全执行并单独授权本人「先做计划」"],
      ["default", "交互审批（default · 敏感工具需飞书内 /approve）"],
      ["accept-edits", "自动接受编辑（accept-edits）"],
      ["plan", "只规划（plan）"],
    ];
    authSection = `
      <div class="field">
        <label for="cfg-perm-mode">工具授权模式</label>
        <select class="select" id="cfg-perm-mode" name="permissionMode">
          ${legacyGrant ? '<option disabled hidden selected>旧版授权仅限主进程，重新选择可更新</option>' : ""}
          ${modeOptions.map(([val, text]) => `<option value="${escapeHtml(val)}" ${!legacyGrant && val === selectedMode ? "selected" : ""}>${escapeHtml(text)}</option>`).join("")}
        </select>
        <span class="field-hint">单独授权规划后，确认方案前也可能执行命令、修改文件。原生额外审批仍需本人处理。Bot 空闲时重载。</span>
      </div>
    `;
    providerSection = `
      <div class="form-grid-2">
        <div class="field">
          <label for="cfg-provider">默认渠道</label>
          <select class="select" id="cfg-provider" name="providerId">
            ${missingProviderOption(providers, currentProviderId)}
            ${providers.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === currentProviderId ? "selected" : ""}>${escapeHtml(p.name || p.id)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="cfg-reasoning">默认思考强度</label>
          <select class="select" id="cfg-reasoning" name="reasoning">
            ${effortOptions(ANTIGRAVITY_EFFORT_ORDER, currentReasoning)}
          </select>
        </div>
        <div class="field form-span-2">
          <label for="cfg-model">默认模型（留空使用原生默认）</label>
          <div class="inline-actions"><input class="input" id="cfg-model" name="model" list="cfg-agy-model-list" value="${escapeHtml(currentModel)}" placeholder="例如 gemini-4-neon 或留空" /><button class="btn btn-sm" type="button" id="btn-drawer-probe-antigravity">刷新实时模型与强度</button></div>
          <datalist id="cfg-agy-model-list"></datalist>
        </div>
      </div>
    `;
  } else if (engine === "claude") {
    const currentMode = bot.claude?.permissionMode || "";
    const providers = state?.claudeProviders?.allProviders || [
      ...(state?.claudeProviders?.officialAccounts || []),
      ...(state?.claudeProviders?.providers || []),
    ];
    const currentProviderId = bot.provider?.id || "";
    const selectedProv = providers.find((p) => p.id === currentProviderId) || null;
    const currentModel = bot.provider?.model || "";
    const currentReasoning = bot.provider?.reasoning ?? selectedProv?.effort ?? "";
    const modelList = selectedProv?.models || [];
    const levels = lookupClaudeEfforts(currentModel, selectedProv?.modelCapabilities);
    authSection = `
      <div class="field">
        <label for="cfg-perm-mode">工具授权模式</label>
        <select class="select" id="cfg-perm-mode" name="permissionMode">
          ${[["", "沿用 Claude Code 设置"], ["auto", "原生自动审批（需 CLI 支持）"],
            ["acceptEdits", "允许编辑（acceptEdits）"], ["plan", "规划模式（plan）"],
            ["dontAsk", "拒绝需审批的操作（dontAsk）"], ["bypassPermissions", "完全授权（bypassPermissions）"]]
            .map(([val, text]) => `<option value="${val}" ${val === currentMode ? "selected" : ""}>${text}</option>`).join("")}
          <option value="manual" ${currentMode === "manual" ? "selected" : ""}>交互审批（manual · 敏感工具需飞书内 /approve）</option>
        </select>
        <span class="field-hint">原生返回的额外审批会交给当前主人私聊处理。</span>
      </div>
    `;
    providerSection = `
      <div class="form-grid-2">
        <div class="field">
          <label for="cfg-provider">Claude 官方账号或渠道</label>
          <select class="select" id="cfg-provider" name="providerId">
            ${missingProviderOption(providers, currentProviderId)}
            ${providers.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === currentProviderId ? "selected" : ""}>${p.authMode === "official" ? "[官方] " : ""}${escapeHtml(p.name || p.id)}${p.credentialAvailable ? "" : "（凭据不可用）"}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="cfg-reasoning">默认思考强度</label>
          <select class="select" id="cfg-reasoning" name="reasoning">
            ${effortOptions(levels, currentReasoning)}
          </select>
        </div>
        <div class="field form-span-2">
          <label for="cfg-model">默认模型</label>
          <div class="inline-actions">
            <input class="input" id="cfg-model" name="model" list="cfg-claude-model-list" value="${escapeHtml(currentModel)}" placeholder="填写所选账号或渠道支持的模型 ID" />
            <button class="btn btn-sm" type="button" id="btn-drawer-probe-claude">刷新实时模型与强度</button>
          </div>
          <datalist id="cfg-claude-model-list">${modelList.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("")}</datalist>
          <span class="field-hint" id="cfg-live-hint">可刷新当前渠道的模型与档位建议。刷新不更改已选值。</span>
        </div>
      </div>
    `;
  } else {
    const accounts = state?.modelSources?.accounts || [];
    const currentAlias = bot.openaiAccount || "";
    const currentModel = bot.provider?.model || "";
    const currentReasoning = bot.provider?.reasoning || "";

    authSection = `<div class="form-grid-2">${codexPermissionFields("cfg", bot.codex)}</div>`;
    providerSection = `
      <div class="form-grid-2">
        <div class="field">
          <label>配置归属</label>
          <input class="input" value="${escapeHtml(bot.codexHomeMode === "isolated" ? `隔离空间（${bot.workspaceFactory?.spaceName || "独立空间"}）` : "全局 Codex 配置")}" readonly />
        </div>
        <div class="field">
          <label for="cfg-openai-account">绑定 OpenAI 官方账号</label>
          <select class="select" id="cfg-openai-account">
            <option value="" ${!currentAlias ? "selected" : ""}>跟随所属 Codex Home 默认</option>
            ${currentAlias ? missingProviderOption(accounts.map(acc => ({ id: acc.alias })), currentAlias) : ""}
            ${accounts.map((acc) => `<option value="${escapeHtml(acc.alias)}" ${acc.alias === currentAlias ? "selected" : ""}>${escapeHtml(acc.email || acc.alias)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="cfg-model">默认模型（可选，留空跟随配置）</label>
          <input class="input" id="cfg-model" name="model" list="cfg-codex-model-list" value="${escapeHtml(currentModel)}" placeholder="例如 gpt-6.3-astra 或留空" />
          <datalist id="cfg-codex-model-list"></datalist>
        </div>
        <div class="field">
          <label for="cfg-reasoning">默认推理强度</label>
          <select class="select" id="cfg-reasoning" name="reasoning">
            ${effortOptions(CODEX_HINTS, currentReasoning)}
          </select>
        </div>
        <div class="field form-span-2">
          <div class="inline-actions">
            <button class="btn btn-sm" type="button" id="btn-drawer-probe-codex">刷新实时模型与强度</button>
            <span class="field-hint" id="cfg-live-hint">可刷新当前账号或渠道的模型与档位建议。刷新不更改已选值。</span>
          </div>
        </div>
      </div>
    `;
  }

  const features = resolveDrawerFeatures(bot);
  const featureSummary = formatFeatureResourceSummary(features);
  const envOverrides = Array.isArray(bot.featureEnvOverrides) ? bot.featureEnvOverrides : [];

  return `
    <form id="drawer-config-form" class="item-list">
      <div class="field">
        <label for="cfg-label">Bot 显示名称</label>
        <input class="input" id="cfg-label" name="label" value="${escapeHtml(bot.label || bot.name)}" required maxlength="100" />
      </div>
      ${authSection}
      <div class="field-hint ${bot.executionStatus?.mismatch ? "text-danger" : ""}">
        ${escapeHtml(permissionReceipt(bot))}
        ${bot.executionStatus?.observedAt ? ` · ${escapeHtml(new Date(bot.executionStatus.observedAt).toLocaleString())}` : ""}
      </div>
      ${providerSection}
      <label class="checkbox-row">
        <input type="checkbox" id="cfg-autostart" ${bot.autoStart ? "checked" : ""} />
        <span>
          <strong>开机自动恢复运行</strong>
          <div class="field-hint">桌面端启动后自动拉起并在异常退出时按退避策略恢复此 Bot。</div>
        </span>
      </label>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">飞书交互能力开关</h3>
            <div class="card-sub" id="cfg-features-summary-hint">${escapeHtml(featureSummary.hintText)}</div>
          </div>
          <span class="pill ${featureSummary.pillClass}" id="cfg-features-summary-pill">${escapeHtml(featureSummary.pillText)}</span>
        </div>
        <div class="card-body item-list">
          <label class="checkbox-row">
            <input type="checkbox" class="cfg-feature-toggle" id="cfg-feature-cron" ${features.cronJobs ? "checked" : ""} />
            <span>
              <strong>定时任务（<code>/cron</code>）</strong>
              <div class="field-hint">不增加常驻进程（0 MB），无需配置飞书后台；在聊天里发 <code>/cron add 每天 09:00 &lt;提示词&gt;</code> 即可使用。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" class="cfg-feature-toggle" id="cfg-feature-card-buttons" ${features.cardButtons ? "checked" : ""} />
            <span>
              <strong>运行卡片交互按钮（停止 / 重试 / 快捷面板 / 切会话与删除确认）</strong>
              <div class="field-hint">需多常驻 1 个 lark-cli 进程；在飞书后台“事件与回调”开启长连接卡片回调（<code>card.action.trigger</code>）后即可点击生效。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" class="cfg-feature-toggle" id="cfg-feature-doc-comments" ${features.docComments ? "checked" : ""} />
            <span>
              <strong>云文档评论 @机器人</strong>
              <div class="field-hint">需多常驻 1 个 lark-cli 进程；需在飞书后台订阅 <code>drive.notice.comment_add_v1</code> 事件。</div>
            </span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" class="cfg-feature-toggle" id="cfg-feature-bot-menu" ${features.botMenu ? "checked" : ""} />
            <span>
              <strong>底部固定菜单（快捷操作栏）</strong>
              <div class="field-hint">需多常驻 1 个 lark-cli 进程；需在飞书后台“机器人”配置自定义菜单并订阅 <code>application.bot.menu_v6</code>。</div>
            </span>
          </label>
          ${envOverrides.length ? `<div class="field-hint text-warn">注意：当前进程环境变量覆盖了以下开关：${escapeHtml(envOverrides.join("、"))}。</div>` : ""}
          <div class="inline-actions">
            <button class="btn btn-sm" type="button" id="btn-cfg-console-event">打开事件与回调</button>
            <button class="btn btn-sm" type="button" id="btn-cfg-console-bot">打开机器人菜单</button>
            <button class="btn btn-sm" type="button" id="btn-cfg-console-perm">打开权限管理</button>
            <button class="btn btn-sm" type="button" id="btn-cfg-console-baseinfo">打开飞书凭证页</button>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-header">
          <div><h3 class="card-title">飞书直连加速</h3><div class="card-sub">仅使用系统安全存储本地加密保存，不落盘明文，新 Bot 自动启用。</div></div>
          <span class="pill ${bot.directApiConfigured ? "pill-ok" : "pill-neutral"}">${bot.directApiConfigured ? "已启用（15x 提速）" : "未配置（走 lark-cli）"}</span>
        </div>
        <div class="card-body item-list">
          <div class="field"><input class="input" id="cfg-lark-secret" type="password" autocomplete="off" placeholder="粘贴飞书 App Secret（留空不改）" /></div>
          <div class="inline-actions">
            <button class="btn btn-sm btn-primary" type="button" id="btn-lark-secret-save">校验并启用</button>
            <button class="btn btn-sm" type="button" id="btn-lark-console-baseinfo">打开飞书凭证页</button>
            ${bot.directApiConfigured ? '<button class="btn btn-sm" type="button" id="btn-lark-secret-clear">清除密钥</button>' : ""}
          </div>
        </div>
      </div>
    </form>

    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">真实工作目录与数据路径</h3>
          <div class="card-sub">来自受管实例真实配置，支持一键打开或复制</div>
        </div>
      </div>
      <div class="card-body">
        ${renderPathRow("工作空间", bot.workspace)}
        ${engine === "codex" ? renderPathRow("Codex Home", bot.codexHome) : ""}
        ${engine === "claude" ? renderPathRow("Claude Home", bot.claudeHome) : ""}
        ${engine === "antigravity" ? renderPathRow("Antigravity Home", bot.antigravityHome || state?.antigravityConfiguration?.home, "全 Antigravity 共享登录目录") : ""}
        ${renderPathRow("运行态目录", bot.runtimeRoot)}
        ${bot.featureFilePath && bot.featureFileExists ? renderPathRow("能力开关文件", bot.featureFilePath, "与桥接引擎共用 state/features.json") : ""}
      </div>
    </div>
  `;
}

function renderReadinessTab(bot) {
  const entry = readinessCache.get(bot.name);
  const checks = entry?.result?.checks || [];
  const authInFlight = larkAuthBotName === bot.name;
  return `
    <div class="inline-actions">
      <button class="btn btn-sm btn-primary" type="button" id="btn-drawer-check-readiness" ${entry?.loading ? "disabled" : ""}>
        ${entry?.loading ? "检查中..." : "重新检查"}
      </button>
      <button class="btn btn-sm" type="button" id="btn-drawer-copy-policy">复制推荐权限 JSON</button>
      <button class="btn btn-sm" type="button" id="btn-drawer-console-perm">打开权限管理</button>
      <button class="btn btn-sm" type="button" id="btn-drawer-console-event">打开事件配置</button>
      <button class="btn btn-sm" type="button" id="btn-drawer-lark-auth" ${authInFlight ? "disabled" : ""}>
        ${authInFlight ? "等待浏览器授权..." : "登录 Lark CLI 用户身份"}
      </button>
      ${authInFlight ? `<button class="btn btn-sm btn-danger" type="button" id="btn-drawer-lark-auth-cancel">取消授权</button>` : ""}
    </div>
    ${entry?.error ? `<div class="alert-row danger"><div class="alert-text">${escapeHtml(entry.error)}</div></div>` : ""}
    ${entry?.loading ? `<div class="loading-band">正在检查飞书应用、事件订阅、Lark CLI 身份与模型渠道...</div>` : ""}
    ${checks.length ? `
      <div class="card">
        <div class="item-list">
          ${checks.map((item) => {
            const pillClass = item.status === "good" ? "pill-ok" : item.status === "warn" ? "pill-warn" : "pill-danger";
            const statusText = item.status === "good" ? "就绪" : item.status === "warn" ? "提示" : "未就绪";
            return `
              <div class="item-row">
                <div class="item-main">
                  <div class="item-title">
                    <span>${escapeHtml(item.label || item.id)}</span>
                    <span class="pill ${pillClass}">${statusText}</span>
                  </div>
                  <div class="item-sub-wrap">${escapeHtml(item.detail || "")}</div>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    ` : (!entry?.loading && !entry?.error ? `<div class="empty-state"><div class="empty-state-sub">点击“重新检查”执行飞书与运行环境实时就绪核验。</div></div>` : "")}
  `;
}

function renderLogsTab(bot) {
  const engine = normalizeEngine(bot.engine);
  const streams = [
    ["main", "桥接运行日志"],
    ["stdout", "标准输出 (stdout)"],
    ["stderr", "错误输出 (stderr)"],
    ...(engine === "antigravity" ? [["acp", "Antigravity ACP 日志"]] : []),
  ];
  const data = logState.data;
  return `
    <div class="inline-actions">
      <select class="select select-sm" id="log-stream-select" aria-label="日志流">
        ${streams.map(([val, label]) => `<option value="${val}" ${val === logState.stream ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>
      <select class="select select-sm" id="log-lines-select" aria-label="读取行数">
        ${[100, 200, 500].map((n) => `<option value="${n}" ${n === logState.lines ? "selected" : ""}>最近 ${n} 行</option>`).join("")}
      </select>
      <button class="btn btn-sm btn-primary" type="button" id="btn-log-refresh" ${logState.loading ? "disabled" : ""}>
        ${logState.loading ? "读取中..." : "刷新日志"}
      </button>
      <button class="btn btn-sm" type="button" id="btn-log-copy" ${!data?.text ? "disabled" : ""}>复制日志</button>
      <input class="input" id="log-filter-input" aria-label="筛选日志" value="${escapeHtml(logState.filterText || "")}" placeholder="筛选关键词或级别" />
      <label class="checkbox-row"><input type="checkbox" id="log-auto-refresh" ${logState.autoRefresh ? "checked" : ""} /><span>自动刷新 (3s)</span></label>
    </div>
    <div id="log-read-error" class="alert-row danger ${logState.error ? "" : "hidden"}">${escapeHtml(logState.error || "")}</div>
    <div class="field-hint mono" id="log-read-meta">${escapeHtml(logDescription(data))}</div>
    <pre class="log-box" id="log-viewer-box">${data ? escapeHtml(formatFilteredLogText(data, logState.filterText)) : logState.loading ? "正在加载并脱敏日志..." : "点击“刷新日志”读取最近运行日志（自动脱敏密钥）。"}</pre>
  `;
}

export function renderBotDrawer() {
  const liveProbeCache = new Map(); // Only this drawer and this render.
  const backdrop = document.getElementById("bot-drawer");
  if (!backdrop) return;
  const botName = store.activeDrawerBotName;
  if (!botName) {
    backdrop.classList.remove("open");
    backdrop.innerHTML = "";
    return;
  }

  const state = store.desktopState;
  const bot = getManagedBots(state).find((item) => item.name === botName);
  if (!bot) {
    closeBotDrawer();
    return;
  }

  const engine = normalizeEngine(bot.engine);
  const enginePillClass = engine === "claude" ? "pill-claude" : engine === "antigravity" ? "pill-agy" : "pill-codex";
  const runs = Number(bot.activeRunCount || 0);
  const statusPill = bot.online
    ? (runs > 0 ? `<span class="pill pill-busy"><span class="dot"></span>运行中 (${runs})</span>` : `<span class="pill pill-ok"><span class="dot"></span>在线 · 空闲</span>`)
    : `<span class="pill pill-neutral">离线</span>`;
  const tab = store.drawerTab || "config";
  const identity = JSON.stringify([botName, engine, bot.profile, bot.workspace]);
  if (identity !== drawerIdentity) {
    draft = new Map();
    drawerIdentity = identity;
  }
  const ownedDraft = draft;
  const field = document.activeElement;
  const focus = tab === "config" && draftFields.includes(field?.id) && backdrop.contains(field)
    ? { id: field.id, start: field.selectionStart, end: field.selectionEnd } : null;
  const previousTab = backdrop.querySelector("[data-dtab].active")?.dataset.dtab;
  const scroll = previousTab === tab ? backdrop.querySelector(".drawer-body")?.scrollTop : 0;
  const oldLog = tab === "logs" && backdrop.querySelector("#log-viewer-box");
  const logScroll = oldLog && oldLog.scrollHeight - oldLog.clientHeight - oldLog.scrollTop > 2
    ? oldLog.scrollTop : null;
  const filterHadFocus = document.activeElement?.id === "log-filter-input";
  const filterSelStart = filterHadFocus ? document.activeElement.selectionStart : null;
  const filterSelEnd = filterHadFocus ? document.activeElement.selectionEnd : null;

  backdrop.innerHTML = `
    <div class="drawer">
      <div class="drawer-head">
        <div class="item-main">
          <div class="item-title">
            <h2 class="card-title" id="drawer-title">${escapeHtml(bot.label || bot.name)}</h2>
            <span class="pill ${enginePillClass}">${escapeHtml(engineLabel(engine))}</span>
            ${statusPill}
          </div>
          <div class="item-sub mono">${escapeHtml(bot.name)}${bot.processId ? ` · PID ${escapeHtml(bot.processId)}` : ""} · 活动任务 ${runs}</div>
        </div>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-drawer-close" aria-label="关闭抽屉">✕</button>
      </div>

      <div class="drawer-tabs" role="tablist">
        <button class="dtab ${tab === "config" ? "active" : ""}" type="button" data-dtab="config" role="tab">配置与授权</button>
        <button class="dtab ${tab === "readiness" ? "active" : ""}" type="button" data-dtab="readiness" role="tab">飞书就绪检查</button>
        <button class="dtab ${tab === "logs" ? "active" : ""}" type="button" data-dtab="logs" role="tab">实时日志</button>
      </div>

      <div class="drawer-body">
        <div id="drawer-panel-config" class="${tab === "config" ? "" : "hidden"}">${tab === "config" ? renderConfigTab(bot, state) : ""}</div>
        <div id="drawer-panel-readiness" class="${tab === "readiness" ? "" : "hidden"}">${tab === "readiness" ? renderReadinessTab(bot) : ""}</div>
        <div id="drawer-panel-logs" class="${tab === "logs" ? "" : "hidden"}">${tab === "logs" ? renderLogsTab(bot) : ""}</div>
      </div>

      <div class="drawer-foot">
        <button class="btn btn-danger btn-sm" type="button" id="btn-drawer-delete">删除 Bot</button>
        <div class="inline-actions">
          <button class="btn btn-sm" type="button" id="btn-drawer-toggle-run">${bot.online ? "停止" : "启动"}</button>
          <button class="btn btn-sm" type="button" id="btn-drawer-safe-restart" ${!bot.online || runs > 0 ? "disabled" : ""} title="${runs > 0 ? "有在途任务，跳过安全重启" : "仅在空闲时平滑重启"}">安全重启</button>
          ${tab === "config" ? `<button class="btn btn-primary btn-sm" type="button" id="btn-drawer-save">保存配置</button>` : ""}
        </div>
      </div>
    </div>
  `;

  backdrop.classList.add("open");
  backdrop.onclick = (event) => {
    if (event.target === backdrop) closeBotDrawer();
  };

  backdrop.querySelector("#btn-drawer-close")?.addEventListener("click", closeBotDrawer);

  backdrop.querySelectorAll("[data-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.dataset.dtab;
      invalidateDrawerRead();
      if (nextTab !== "logs") { stopLogRefresh(); logState.autoRefresh = false; }
      setState({ drawerTab: nextTab, drawerFocusField: "" });
      if (nextTab === "readiness") void loadReadiness(bot.name);
      if (nextTab === "logs") void loadLogs(bot.name);
    });
  });

  // Path open/copy buttons
  backdrop.querySelectorAll("[data-open-path]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await api.openPath(btn.dataset.openPath);
        if (res && res.ok === false) showToast(res.error || "无法打开路径", "error");
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });
  backdrop.querySelectorAll("[data-copy-path]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.copyPath(btn.dataset.copyPath);
        showToast("路径已复制到剪贴板", "ok");
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  // Config tab interactions
  for (const id of draftFields) {
    const control = backdrop.querySelector("#" + id);
    if (!control || control.readOnly || control.type === "password") continue;
    const checkbox = control.type === "checkbox";
    const read = () => checkbox ? control.checked : control.value;
    const initial = read();
    const pending = ownedDraft.get(id);
    if (pending) {
      if (checkbox) control.checked = pending.value;
      else if (!control.options || Array.from(control.options).some(o => !o.disabled && o.value === pending.value)) {
        control.value = pending.value;
      } else if (id === "cfg-reasoning") {
        control.add(new Option(pending.value, pending.value, false, true));
      }
    }
    const remember = () => {
      if (read() === initial) ownedDraft.delete(id);
      else ownedDraft.set(id, { value: read() });
    };
    control.addEventListener("input", remember);
    control.addEventListener("change", remember);
  }
  const autostartInput = backdrop.querySelector("#cfg-autostart");
  autostartInput?.addEventListener("change", async () => {
    autostartInput.disabled = true;
    try {
      await api.setBotAutoStart({ name: bot.name, enabled: autostartInput.checked });
      showToast(autostartInput.checked ? "已开启开机自动恢复" : "已关闭开机自动恢复", "ok");
      await refreshCallback?.({ force: false });
    } catch (error) {
      autostartInput.checked = !autostartInput.checked;
      showToast(formatIpcError(error), "error");
    } finally {
      autostartInput.disabled = false;
    }
  });

  const openaiSelect = backdrop.querySelector("#cfg-openai-account");
  openaiSelect?.addEventListener("change", async () => {
    openaiSelect.disabled = true;
    try {
      await api.setBotOpenAiAccount({ name: bot.name, alias: openaiSelect.value });
      showToast("已更新 OpenAI 绑定账号", "ok");
      await refreshCallback?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
      await refreshCallback?.({ force: false });
    } finally {
      openaiSelect.disabled = false;
    }
  });

  const probeButton = backdrop.querySelector(`#btn-drawer-probe-${engine}`);
  const probeTarget = backdrop.querySelector(engine === "codex" ? "#cfg-openai-account" : "#cfg-provider");
  let currentProbe;
  const resetProbe = () => {
    currentProbe = null;
    if (!probeButton) return;
    probeButton.disabled = false;
    probeButton.textContent = "刷新实时模型与强度";
  };
  probeTarget?.addEventListener("change", () => {
    resetProbe();
    for (const list of backdrop.querySelectorAll("datalist")) list.innerHTML = "";
    const hint = backdrop.querySelector("#cfg-live-hint");
    if (hint) hint.textContent = "切换后可重新刷新目录。";
    if (engine === "antigravity" || engine === "codex") {
      updateEffortSelectOptions(backdrop.querySelector("#cfg-reasoning"),
        engine === "codex" ? CODEX_HINTS : ANTIGRAVITY_EFFORT_ORDER);
    }
  });
  probeButton?.addEventListener("click", async () => {
    const selection = probeTarget?.value || "";
    if (!selection && engine !== "codex") return;
    const ticket = Symbol();
    currentProbe = ticket;
    const current = () => currentProbe === ticket && probeButton.isConnected && (probeTarget?.value || "") === selection;
    probeButton.disabled = true;
    probeButton.textContent = "探测中...";
    const accountAlias = engine === "codex" ? selection : undefined;
    const providerId = engine === "codex" ? (accountAlias ? "openai" : bot.provider?.id || "") : selection;
    try {
      let reply;
      if (engine === "codex") {
        reply = await api.codexProbeCapabilities({ accountAlias, codexHome: bot.codexHome || "", providerId });
      } else if (engine === "claude") {
        const providers = state?.claudeProviders?.allProviders || [
          ...(state?.claudeProviders?.officialAccounts || []), ...(state?.claudeProviders?.providers || []),
        ];
        const target = providers.find((p) => p.id === providerId);
        reply = await api.claudeProbeCapabilities({ providerId, authMode: target?.authMode || undefined });
      } else {
        reply = await api.antigravityListModels({ id: providerId });
      }
      if (!current()) return;
      const res = checkedModelProbe(reply, engine, { accountAlias, providerId });
      const agy = engine === "antigravity" ? extractAntigravityDrawerCatalog(res) : null;
      const models = agy ? agy.models : res.models;
      const chosen = backdrop.querySelector("#cfg-model")?.value.trim() || "";
      const levels = agy ? agy.levelsForModel(chosen) : engine === "claude"
        ? lookupClaudeEfforts(chosen, res.modelCapabilities)
        : models.find((item) => item.id === chosen)?.supportedReasoningEfforts ?? CODEX_HINTS;
      const key = engine === "codex" ? accountAlias || bot.codexHome || "default" : providerId;
      liveProbeCache.set(`${engine}:${key}`, res);
      const listId = engine === "antigravity" ? "agy" : engine;
      const datalist = backdrop.querySelector(`#cfg-${listId}-model-list`);
      if (datalist) datalist.innerHTML = models.map((item) => (
        `<option value="${escapeHtml(item.id || item)}">${escapeHtml(item.displayName || "")}</option>`
      )).join("");
      updateEffortSelectOptions(backdrop.querySelector("#cfg-reasoning"), levels);
      const hint = backdrop.querySelector("#cfg-live-hint");
      const msg = models.length ? `${engineLabel(engine)} 目录返回 ${models.length} 个模型${res.source ? `（${res.source}）` : ""}`
        : "模型目录为空，已保留当前选择";
      const notice = res.catalogWarning ? `${res.catalogWarning}。${msg}` : msg;
      if (hint) hint.textContent = `${notice}。档位建议供参考，实际以 CLI 回报为准。`;
      showToast(notice, models.length && !res.catalogWarning ? "ok" : "warn");
    } catch (error) {
      if (current()) showToast(formatIpcError(error), "error");
    } finally {
      if (currentProbe === ticket) resetProbe();
    }
  });

  if (engine === "claude") {
    const provSelect = backdrop.querySelector("#cfg-provider");
    const modelInput = backdrop.querySelector("#cfg-model");
    const reasoningSelect = backdrop.querySelector("#cfg-reasoning");
    provSelect?.addEventListener("change", () => {
      const all = state?.claudeProviders?.allProviders || [
        ...(state?.claudeProviders?.officialAccounts || []),
        ...(state?.claudeProviders?.providers || []),
      ];
      const target = all.find((p) => p.id === provSelect.value);
      if (target && modelInput) {
        modelInput.value = target.model || "";
        updateEffortSelectOptions(reasoningSelect, lookupClaudeEfforts(target.model, target.modelCapabilities), target.effort || "");
        const hint = backdrop.querySelector("#cfg-live-hint");
        if (hint) hint.textContent = "切换渠道后可重新刷新目录。";
        const datalist = backdrop.querySelector("#cfg-claude-model-list");
        if (datalist && Array.isArray(target.models)) {
          datalist.innerHTML = target.models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");
        }
      }
    });
    modelInput?.addEventListener("change", () => {
      const cached = liveProbeCache.get(`claude:${provSelect?.value || bot.provider?.id || ""}`);
      updateEffortSelectOptions(reasoningSelect, lookupClaudeEfforts(modelInput.value, cached?.modelCapabilities));
    });
  } else if (engine === "codex") {
    const modelInput = backdrop.querySelector("#cfg-model");
    const reasoningSelect = backdrop.querySelector("#cfg-reasoning");
    modelInput?.addEventListener("change", () => {
      const accountAlias = backdrop.querySelector("#cfg-openai-account")?.value || "";
      const cached = liveProbeCache.get(`codex:${accountAlias || bot.codexHome || "default"}`);
      const matched = (cached?.models || []).find((m) => m.id === modelInput.value.trim());
      updateEffortSelectOptions(reasoningSelect, matched?.supportedReasoningEfforts ?? CODEX_HINTS);
    });
  } else if (engine === "antigravity") {
    const modelInput = backdrop.querySelector("#cfg-model");
    const reasoningSelect = backdrop.querySelector("#cfg-reasoning");
    modelInput?.addEventListener("change", () => {
      const providerId = backdrop.querySelector("#cfg-provider")?.value || bot.provider?.id || "official";
      const cached = liveProbeCache.get(`antigravity:${providerId}`);
      if (!cached) return;
      const catalog = extractAntigravityDrawerCatalog(cached);
      updateEffortSelectOptions(reasoningSelect, catalog.levelsForModel(modelInput.value.trim()));
    });
  }

  const updateFeatureSummaryUi = () => {
    const summary = formatFeatureResourceSummary({
      cronJobs: Boolean(backdrop.querySelector("#cfg-feature-cron")?.checked),
      cardButtons: Boolean(backdrop.querySelector("#cfg-feature-card-buttons")?.checked),
      docComments: Boolean(backdrop.querySelector("#cfg-feature-doc-comments")?.checked),
      botMenu: Boolean(backdrop.querySelector("#cfg-feature-bot-menu")?.checked),
    });
    const pillEl = backdrop.querySelector("#cfg-features-summary-pill");
    const hintEl = backdrop.querySelector("#cfg-features-summary-hint");
    if (pillEl) {
      pillEl.className = `pill ${summary.pillClass}`;
      pillEl.textContent = summary.pillText;
    }
    if (hintEl) hintEl.textContent = summary.hintText;
  };
  backdrop.querySelectorAll(".cfg-feature-toggle").forEach((checkbox) => {
    checkbox.addEventListener("change", updateFeatureSummaryUi);
  });
  backdrop.querySelector("#btn-cfg-console-event")?.addEventListener("click", async () => {
    try {
      await api.openFeishuConsole({ name: bot.name, section: "event" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  backdrop.querySelector("#btn-cfg-console-bot")?.addEventListener("click", async () => {
    try {
      await api.openFeishuConsole({ name: bot.name, section: "bot" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  backdrop.querySelector("#btn-cfg-console-perm")?.addEventListener("click", async () => {
    try {
      await api.openFeishuConsole({ name: bot.name, section: "permission" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  for (const selector of ["#btn-cfg-console-baseinfo", "#btn-lark-console-baseinfo"]) backdrop.querySelector(selector)?.addEventListener("click", async () => {
    try { await api.openFeishuConsole({ name: bot.name, section: "baseinfo" }); }
    catch (error) { showToast(formatIpcError(error), "error"); }
  });

  const saveBtn = backdrop.querySelector("#btn-drawer-save");
  if (ownedDraft.size) updateFeatureSummaryUi();
  backdrop.querySelector("#btn-lark-secret-save")?.addEventListener("click", async (event) => {
    const secretInput = backdrop.querySelector("#cfg-lark-secret");
    if (!secretInput?.value) return showToast("请输入飞书 App Secret。", "error");
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const res = await api.saveLarkSecret({ name: bot.name, appSecret: secretInput.value });
      secretInput.value = "";
      const msg = res?.applied === "queued-idle-reload"
        ? "飞书直连密钥已保存；Bot 当前有在途任务，将在空闲后自动重启生效。"
        : res?.applied === "restarted"
          ? "飞书直连已启用并已平滑重启 Bot。"
          : "飞书直连已启用（Bot 下次启动时生效）。";
      showToast(msg, "ok");
      await refreshCallback?.({ force: false });
    } catch (error) { showToast(formatIpcError(error), "error"); }
    finally { button.disabled = false; }
  });
  backdrop.querySelector("#btn-lark-secret-clear")?.addEventListener("click", async () => {
    try {
      const res = await api.clearLarkSecret({ name: bot.name });
      const msg = res?.applied === "queued-idle-reload"
        ? "飞书直连密钥已清除；Bot 将在空闲后自动重启回退 lark-cli。"
        : res?.applied === "restarted"
          ? "飞书直连密钥已清除并已平滑重启 Bot。"
          : "飞书直连密钥已清除。";
      showToast(msg, "ok");
      await refreshCallback?.({ force: false });
    } catch (error) { showToast(formatIpcError(error), "error"); }
  });
  saveBtn?.addEventListener("click", async () => {
    const form = backdrop.querySelector("#drawer-config-form");
    if (!form) return;
    const payload = { name: bot.name };
    const labelInput = form.querySelector("#cfg-label");
    if (labelInput) payload.label = labelInput.value.trim();
    const autoStartInput = form.querySelector("#cfg-autostart");
    if (autoStartInput) payload.autoStart = Boolean(autoStartInput.checked);
    if (engine === "antigravity" || engine === "claude") {
      const perm = form.querySelector("#cfg-perm-mode");
      const prov = form.querySelector("#cfg-provider");
      const model = form.querySelector("#cfg-model");
      const reasoning = form.querySelector("#cfg-reasoning");
      // A saved main-only grant requires a fresh selection. Saving a label,
      // or a stale drawer after revocation, must not grant tool access.
      const option = perm?.selectedOptions?.[0];
      if (perm && option && !option.disabled && !option.defaultSelected) {
        const includePlans = engine === "antigravity" && perm.value === "always-proceed-with-plans";
        payload.permissionMode = includePlans ? "always-proceed" : perm.value;
        if (engine === "antigravity" && payload.permissionMode === "always-proceed") payload.ownerPlanExecution = includePlans;
      }
      if (prov && prov.value) payload.providerId = prov.value;
      if (model) payload.model = model.value.trim();
      if (reasoning) payload.reasoning = reasoning.value;
    } else {
      const codex = {};
      for (const id of ["cfg-sandbox", "cfg-approval"]) {
        const field = form.querySelector("#" + id);
        if (field?.selectedOptions?.[0]?.defaultSelected === false) codex[field.name] = field.value;
      }
      if (Object.keys(codex).length) payload.codex = codex;
      const model = form.querySelector("#cfg-model");
      const reasoning = form.querySelector("#cfg-reasoning");
      if (model) payload.model = model.value.trim();
      if (reasoning) payload.reasoning = reasoning.value;
    }
    const cronInput = form.querySelector("#cfg-feature-cron");
    const cardButtonsInput = form.querySelector("#cfg-feature-card-buttons");
    const docCommentsInput = form.querySelector("#cfg-feature-doc-comments");
    const botMenuInput = form.querySelector("#cfg-feature-bot-menu");
    if (cronInput || cardButtonsInput || docCommentsInput || botMenuInput) {
      payload.features = {
        cronJobs: cronInput ? Boolean(cronInput.checked) : true,
        cardButtons: cardButtonsInput ? Boolean(cardButtonsInput.checked) : false,
        docComments: docCommentsInput ? Boolean(docCommentsInput.checked) : false,
        botMenu: botMenuInput ? Boolean(botMenuInput.checked) : false,
      };
    }
    saveBtn.disabled = true;
    saveBtn.textContent = "处理中...";
    try {
      const pending = new Map(ownedDraft);
      const res = await api.updateBotConfig(payload);
      for (const [key, item] of pending) if (ownedDraft.get(key) === item) ownedDraft.delete(key);
      const statusMsg = res.applied === "restarted"
        ? "配置已保存并自动平滑重启 Bot。"
        : res.applied === "queued-idle-reload"
          ? "配置已保存；Bot 当前有在途任务，已加入空闲重载队列。"
          : res.applied === "saved-metadata"
            ? "显示设置已保存，无需重启 Bot。"
          : "配置已保存（Bot 当前离线，下次启动时生效）。";
      showToast(statusMsg, "ok");
      await refreshCallback?.({ force: res.applied !== "saved-metadata" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
      saveBtn.disabled = false;
      saveBtn.textContent = "保存配置";
    }
  });

  // Footer Start/Stop, Safe Restart, Delete
  const toggleBtn = backdrop.querySelector("#btn-drawer-toggle-run");
  toggleBtn?.addEventListener("click", async () => {
    toggleBtn.disabled = true;
    toggleBtn.textContent = "处理中...";
    try {
      if (bot.online) {
        await api.stopBot(bot.name);
        showToast(`已停止 ${bot.label || bot.name}`, "ok");
      } else {
        await api.startBot(bot.name);
        showToast(`已启动 ${bot.label || bot.name}`, "ok");
      }
      await refreshCallback?.({ force: false });
    } catch (error) {
      showToast(formatIpcError(error), "error");
      toggleBtn.disabled = false;
      toggleBtn.textContent = bot.online ? "停止" : "启动";
    }
  });

  const safeRestartBtn = backdrop.querySelector("#btn-drawer-safe-restart");
  safeRestartBtn?.addEventListener("click", async () => {
    safeRestartBtn.disabled = true;
    safeRestartBtn.textContent = "处理中...";
    try {
      const result = await api.restartBots({ names: [bot.name], force: false });
      const label = bot.label || bot.name;
      if (result?.failed?.length) {
        showToast(`重启 ${label} 失败：${result.failed[0]?.error || "未知错误"}`, "error");
      } else if (result?.skippedActive?.length) {
        showToast(`${label} 当前有活跃任务，已跳过安全重启`, "warn");
      } else if (result?.skippedOffline?.length) {
        showToast(`${label} 当前未运行，无需重启`, "warn");
      } else {
        showToast(`已安全重启 ${label}`, "ok");
      }
      await refreshCallback?.({ force: false });
    } catch (error) {
      showToast(formatIpcError(error), "error");
      safeRestartBtn.disabled = false;
      safeRestartBtn.textContent = "安全重启";
    }
  });

  const deleteBtn = backdrop.querySelector("#btn-drawer-delete");
  deleteBtn?.addEventListener("click", async () => {
    deleteBtn.disabled = true;
    try {
      const preview = await api.previewManagedRemoval({ kind: "bot", id: bot.name });
      const activeRuns = (preview.bots || []).reduce((sum, item) => sum + Number(item.activeRunCount || 0), 0);
      const boxes = [
        {
          name: "deleteWorkspaces",
          label: "同时删除工作空间目录",
          hint: preview.paths?.workspace || "",
          checked: false,
        },
        {
          name: "deleteRuntime",
          label: "清理运行态日志与会话状态",
          hint: preview.paths?.runtimeRoot || "",
          checked: true,
        },
      ];
      if (engine === "antigravity" && preview.paths?.antigravityHome) {
        const sharedCount = Number(preview.sharedAntigravityHomeBotCount || 0);
        boxes.push({
          name: "deleteAntigravityHome",
          label: "删除 Antigravity 共享登录目录",
          hint: sharedCount > 0
            ? `仍有其他 ${sharedCount} 个 Antigravity Bot 共用此目录，已锁定禁止删除。`
            : preview.paths.antigravityHome,
          checked: false,
          disabled: sharedCount > 0,
        });
      }
      openConfirmModal({
        title: preview.title || `删除 ${bot.label || bot.name}`,
        description: "此操作仅移除本机受管 Bot 配置与运行状态，不会删除飞书云端应用。",
        warning: activeRuns > 0 ? `该 Bot 当前有 ${activeRuns} 个活动任务正在运行，请等待任务结束后再删除。` : "",
        disabledReason: activeRuns > 0 ? "存在活动任务，已阻断删除操作。" : "",
        details: [
          ["Bot 标识", bot.name],
          ["引擎", engineLabel(engine)],
          ["工作空间", preview.paths?.workspace || ""],
        ],
        checkboxes: boxes,
        danger: true,
        confirmLabel: "确认删除 Bot",
        onConfirm: async (values) => {
          await api.applyManagedRemoval({
            kind: "bot",
            id: bot.name,
            deleteWorkspaces: values.deleteWorkspaces === true,
            deleteRuntime: values.deleteRuntime !== false,
            deleteAntigravityHome: values.deleteAntigravityHome === true,
          });
          showToast(`已删除 ${bot.label || bot.name}`, "ok");
          closeBotDrawer();
          await refreshCallback?.({ force: true });
        },
      });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      deleteBtn.disabled = false;
    }
  });

  // Readiness tab actions
  backdrop.querySelector("#btn-drawer-check-readiness")?.addEventListener("click", () => void loadReadiness(bot.name));
  backdrop.querySelector("#btn-drawer-copy-policy")?.addEventListener("click", async () => {
    try {
      await api.copyPermissionPolicy(bot.name);
      showToast("推荐权限与事件配置 JSON 已复制", "ok");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  backdrop.querySelector("#btn-drawer-console-perm")?.addEventListener("click", async () => {
    try {
      await api.openFeishuConsole({ name: bot.name, section: "permission" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  backdrop.querySelector("#btn-drawer-console-event")?.addEventListener("click", async () => {
    try {
      await api.openFeishuConsole({ name: bot.name, section: "event" });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  backdrop.querySelector("#btn-drawer-lark-auth")?.addEventListener("click", async () => {
    if (larkAuthBotName === bot.name) return;
    larkAuthBotName = bot.name;
    renderBotDrawer();
    try {
      await api.authorizeLarkUser(bot.name);
      if (larkAuthBotName === bot.name) larkAuthBotName = "";
      showToast("Lark CLI 用户身份授权完成", "ok");
      await loadReadiness(bot.name);
    } catch (error) {
      const msg = formatIpcError(error);
      if (msg.includes("已取消飞书用户授权")) {
        showToast("已取消飞书用户授权", "info");
      } else {
        showToast(msg, "error");
      }
    } finally {
      if (larkAuthBotName === bot.name) {
        larkAuthBotName = "";
        renderBotDrawer();
      }
    }
  });
  backdrop.querySelector("#btn-drawer-lark-auth-cancel")?.addEventListener("click", async () => {
    try {
      await api.cancelLarkUserAuth();
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      if (larkAuthBotName === bot.name) {
        larkAuthBotName = "";
        renderBotDrawer();
      }
    }
  });

  // Logs tab actions
  backdrop.querySelector("#log-stream-select")?.addEventListener("change", (event) => {
    logState.data = null;
    logState.stream = event.target.value;
    void loadLogs(bot.name);
  });
  backdrop.querySelector("#log-lines-select")?.addEventListener("change", (event) => {
    logState.lines = Number(event.target.value) || 200;
    void loadLogs(bot.name);
  });
  backdrop.querySelector("#log-filter-input")?.addEventListener("input", (event) => {
    logState.filterText = event.target.value;
    const box = backdrop.querySelector("#log-viewer-box");
    if (!box || !logState.data) return;
    box.textContent = formatFilteredLogText(logState.data, logState.filterText);
  });
  backdrop.querySelector("#log-auto-refresh")?.addEventListener("change", (event) => {
    logState.autoRefresh = event.target.checked;
    stopLogRefresh();
    if (event.target.checked) logRefreshTimer = setInterval(() => {
      if (store.drawerTab === "logs" && store.activeDrawerBotName === bot.name) void loadLogs(bot.name);
      else stopLogRefresh();
    }, 3000);
  });
  backdrop.querySelector("#btn-log-refresh")?.addEventListener("click", () => void loadLogs(bot.name));
  backdrop.querySelector("#btn-log-copy")?.addEventListener("click", async () => {
    if (!logState.data?.text) return;
    try {
      await navigator.clipboard.writeText(logState.data.text);
      showToast("脱敏日志已复制到剪贴板", "ok");
    } catch {
      showToast("浏览器剪贴板写入失败", "error");
    }
  });

  if (focus && !store.drawerFocusField) {
    const input = backdrop.querySelector("#" + focus.id);
    input?.focus({ preventScroll: true });
    if (input && focus.start != null) input.setSelectionRange(focus.start, focus.end);
  }
  const body = backdrop.querySelector(".drawer-body");
  if (body && scroll) body.scrollTop = scroll;
  const box = backdrop.querySelector("#log-viewer-box");
  if (box) box.scrollTop = logScroll ?? box.scrollHeight;
  if (filterHadFocus && tab === "logs") {
    const filterEl = backdrop.querySelector("#log-filter-input");
    if (filterEl) {
      filterEl.focus();
      if (typeof filterSelStart === "number" && typeof filterSelEnd === "number") {
        try { filterEl.setSelectionRange(filterSelStart, filterSelEnd); } catch {}
      }
    }
  } else if (store.drawerFocusField) {
    const target = backdrop.querySelector(`#${store.drawerFocusField}`);
    if (target && typeof target.focus === "function") {
      target.focus();
      store.drawerFocusField = "";
    }
  }
}
