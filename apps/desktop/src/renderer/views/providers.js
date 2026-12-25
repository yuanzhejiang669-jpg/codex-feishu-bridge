import { api, escapeHtml, formatIpcError } from "../ipc.js";
import { getManagedBots, normalizeEngine, setState, store } from "../state.js";
import { openConfirmModal } from "../components/confirm-modal.js";
import { showToast } from "../components/toast.js";

import { checkedModelProbe, CLAUDE_HINTS, effortOptions, lookupClaudeEfforts, updateEffortSelectOptions } from "../effort-options.js";

const AGY_HINTS = ["none", "low", "medium", "high", "xhigh", "max"];

// A delayed result for a different identity must not populate this form.
function sameDiscoveryTarget(form, initial) {
  if (!form?.isConnected) return false;
  const now = formValues(form);
  return ["id", "baseUrl", "mode", "auth", "apiKey", "accountId"].every(k => initial[k] === now[k]);
}

function formValues(form) {
  return Object.fromEntries(new FormData(form));
}

function updateDatalistOptions(container, listId, items) {
  const datalist = container.querySelector(`#${listId}`);
  if (!datalist) return;
  datalist.innerHTML = (items || [])
    .map((m) => {
      const value = typeof m === "string" ? m : (m?.modelId || m?.id || "");
      const label = typeof m === "string" ? "" : (m?.name || "");
      return `<option value="${escapeHtml(value)}">${label ? escapeHtml(label) : ""}</option>`;
    })
    .join("");
}

function showCatalogNotice(res) {
  const source = res.source ? `（${res.source}）` : "";
  const result = res.models.length ? `目录返回 ${res.models.length} 个模型${source}` : "模型目录为空";
  showToast(res.catalogWarning ? `${res.catalogWarning}。${result}` : result,
    res.catalogWarning || !res.models.length ? "warn" : "ok");
}

function renderCodexProvidersTab(state) {
  const modelSources = state.modelSources || { homes: [], accounts: [] };
  const accounts = modelSources.accounts || [];
  const homes = modelSources.homes || [];
  const catalog = state.providerCatalog || { providers: [] };
  const providers = catalog.providers || [];
  const proxy = state.setup?.protocolProxy || {};
  const loginInProgress = ["running", "finishing"].includes(modelSources.accountLoginJob?.status);

  return `
    <div class="two-col">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">OpenAI 官方账号池</h2>
            <div class="card-sub">多账号独立凭据快照，可在 Bot 抽屉按需绑定</div>
          </div>
          <div class="inline-actions">
            ${loginInProgress ? `<button class="btn btn-danger btn-sm" type="button" id="btn-cancel-openai-account">取消登录</button>` : ""}
            <button class="btn btn-primary btn-sm" type="button" id="btn-add-openai-account" ${loginInProgress ? "disabled" : ""}>
              ${loginInProgress ? "登录进行中..." : "+ 添加官方账号"}
            </button>
          </div>
        </div>
        <div class="item-list">
          ${accounts.length ? accounts.map((acc) => `
            <div class="item-row">
              <div class="item-main">
                <div class="item-title">
                  <span>${escapeHtml(acc.email || acc.alias)}</span>
                  <span class="pill ${acc.valid !== false ? "pill-ok" : "pill-warn"}">${acc.valid !== false ? "已授权" : "需重新登录"}</span>
                </div>
                <div class="item-sub mono">${escapeHtml(acc.alias)}${acc.boundBots?.length ? ` · 绑定：${escapeHtml(acc.boundBots.join("、"))}` : ""}</div>
              </div>
              <div class="inline-actions">
                <button class="btn btn-sm" type="button" data-probe-openai="${escapeHtml(acc.alias)}">实时模型</button>
                <button class="btn btn-sm" type="button" data-relogin-openai="${escapeHtml(acc.alias)}" ${loginInProgress ? "disabled" : ""}>重登</button>
                <button class="btn btn-danger btn-sm" type="button" data-forget-openai="${escapeHtml(acc.alias)}">解绑</button>
              </div>
            </div>
          `).join("") : `<div class="empty-state"><div class="empty-state-sub">尚未添加独立 OpenAI 账号快照；Codex 默认复用所属 Codex Home 的登录状态。</div></div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">本机协议转换代理</h2>
            <div class="card-sub">将 Chat Completions 渠道安全桥接至 Codex Responses 协议</div>
          </div>
          <span class="pill ${proxy.status === "online" ? "pill-ok" : "pill-neutral"}">${escapeHtml(proxy.status || "inactive")}</span>
        </div>
        <div class="card-body">
          <dl class="kv-grid">
            <dt>监听范围</dt><dd class="mono">127.0.0.1（仅本机回环 + Bearer 鉴权）</dd>
            <dt>在线代理端口数</dt><dd class="mono">${escapeHtml(proxy.providerCount ?? 0)}</dd>
            <dt>当前默认渠道</dt><dd class="mono">${escapeHtml(catalog.selectedId || "OpenAI 官方")} / ${escapeHtml(catalog.selectedModel || "默认")}</dd>
          </dl>
          <div class="inline-actions">
            <button class="btn btn-sm" type="button" id="btn-codex-sync-preview">预览并同步到隔离空间</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Codex 配置空间与登录状态</h2>
          <div class="card-sub">支持一键触发 CLI 登录、纳入信任管理或切换空间当前渠道</div>
        </div>
      </div>
      <div class="item-list">
        ${homes.map((home) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(home.label || home.codexHome)}</span>
                <span class="pill ${home.login?.status === "signed-in" ? "pill-ok" : "pill-neutral"}">${escapeHtml(home.login?.email || home.login?.status || "未登录")}</span>
              </div>
              <div class="item-sub mono">${escapeHtml(home.codexHome)} · 当前：${escapeHtml(home.currentProvider || "openai")} / ${escapeHtml(home.currentModel || "默认")}</div>
            </div>
            <div class="inline-actions">
              ${!home.manageable ? `<button class="btn btn-sm" type="button" data-trust-home="${escapeHtml(home.codexHome)}">信任空间</button>` : ""}
              <button class="btn btn-sm" type="button" data-login-home="${escapeHtml(home.codexHome)}" ${!home.manageable ? "disabled" : ""}>OpenAI 登录</button>
            </div>
          </div>
        `).join("") || `<div class="empty-state"><div class="empty-state-sub">未发现 Codex 配置空间。</div></div>`}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Codex 全局第三方 Provider</h2>
          <div class="card-sub">保存在 ~/.codex/config.toml，密钥通过系统安全凭据写入用户环境</div>
        </div>
      </div>
      <div class="item-list">
        ${providers.length ? providers.map((prov) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(prov.name || prov.id)}</span>
                <span class="pill ${prov.credentialAvailable === false ? "pill-warn" : "pill-ok"}">${prov.credentialAvailable === false ? "缺少密钥" : "密钥可用"}</span>
                ${prov.selected ? `<span class="pill pill-busy">全局当前</span>` : ""}
              </div>
              <div class="item-sub mono">${escapeHtml(prov.id)} · ${escapeHtml(prov.wireApi || "responses")} · ${escapeHtml(prov.baseUrl || "")} · ENV ${escapeHtml(prov.envKey || "-")}</div>
            </div>
            <div class="inline-actions">
              <button class="btn btn-sm" type="button" data-codex-refresh-cap="${escapeHtml(prov.id)}">刷新容量</button>
              <button class="btn btn-sm" type="button" data-codex-replace-key="${escapeHtml(prov.id)}">替换 Key</button>
              <button class="btn btn-danger btn-sm provider-remove" type="button" data-codex-remove-prov="${escapeHtml(prov.id)}">删除</button>
            </div>
          </div>
        `).join("") : `<div class="empty-state"><div class="empty-state-sub">尚未添加全局第三方 Codex Provider。</div></div>`}
      </div>
      <div class="card-body">
        <details class="details-box" id="codex-provider-details">
          <summary>+ 添加全局 Codex Provider</summary>
          <div class="details-body">
            <form id="codex-provider-form" class="form-grid-2">
              <div class="field">
                <label>Provider 标识 <span class="req-mark">*</span></label>
                <input class="input" name="id" required placeholder="例如 my-provider" />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input class="input" name="name" placeholder="我的渠道" />
              </div>
              <div class="field form-span-2">
                <label>Base URL <span class="req-mark">*</span></label>
                <input class="input" name="baseUrl" type="url" required placeholder="https://api.example.com/v1" />
              </div>
              <div class="field">
                <label>接口协议</label>
                <select class="select" name="wireApi">
                  <option value="responses">Responses API</option>
                  <option value="chat">Chat Completions（走本机协议代理）</option>
                </select>
              </div>
              <div class="field">
                <label>环境变量名 <span class="req-mark">*</span></label>
                <input class="input" name="envKey" required placeholder="MY_PROVIDER_API_KEY" />
              </div>
              <div class="field">
                <label>API Key <span class="req-mark">*</span></label>
                <input class="input" name="apiKey" type="password" autocomplete="new-password" required />
              </div>
              <div class="field">
                <label>默认测试模型</label>
                <input class="input" name="model" list="codex-model-list" placeholder="可点击拉取模型" />
                <datalist id="codex-model-list"></datalist>
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-sm" type="button" id="btn-codex-list-models">拉取模型</button>
                <button class="btn btn-sm" type="button" id="btn-codex-probe">测试连接</button>
                <button class="btn btn-primary btn-sm" type="submit">验证并保存 Provider</button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </div>
  `;
}

function renderClaudeProvidersTab(state) {
  const providers = state.claudeProviders?.providers || [];
  const officialAccounts = state.claudeAccounts?.accounts || [];
  const allAssignProviders = [
    ...(state.claudeProviders?.officialAccounts || []),
    ...providers,
  ].filter((p) => p.credentialAvailable);
  const claudeBots = getManagedBots(state).filter((b) => normalizeEngine(b.engine) === "claude");
  const pending = Object.keys(state.claudePendingConfiguration?.bots || {});
  const loginJob = state.claudeAccounts?.accountLoginJob || null;
  const loginInProgress = ["running", "finishing"].includes(loginJob?.status);
  const firstAssign = allAssignProviders[0] || null;
  const assignModels = firstAssign?.models || [];
  const assignEfforts = lookupClaudeEfforts(firstAssign?.model, firstAssign?.modelCapabilities);

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Claude 官方订阅账号池</h2>
          <div class="card-sub">支持 Pro / Max 官方订阅浏览器登录或导入 setup-token；切换官方账号与第三方渠道自动保留共享会话上下文</div>
        </div>
        <div class="inline-actions">
          <button class="btn btn-sm" type="button" id="btn-import-claude-token">导入 setup-token</button>
          ${loginInProgress ? `<button class="btn btn-danger btn-sm" type="button" id="btn-cancel-claude-account">取消登录</button>` : ""}
          <button class="btn btn-primary btn-sm" type="button" id="btn-add-claude-account" ${loginInProgress ? "disabled" : ""}>
            ${loginInProgress ? "登录进行中..." : "+ 浏览器登录官方账号"}
          </button>
        </div>
      </div>
      ${loginInProgress ? `
        <div class="loading-band" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <span>${loginJob?.authUrl ? "已生成 Claude 官方授权页，请在浏览器中完成授权（完成后自动读取账号信息与实时模型目录）..." : "正在启动 Claude 官方授权页，请稍候..."}</span>
          ${loginJob?.authUrl ? `
            <span class="inline-actions">
              <button class="btn btn-sm" type="button" id="btn-open-claude-login-url">重新打开浏览器</button>
              <button class="btn btn-sm" type="button" id="btn-copy-claude-login-url">复制授权链接</button>
            </span>
          ` : ""}
        </div>
      ` : ""}
      ${loginJob?.status === "failed" || loginJob?.status === "timed-out" ? `<div class="alert-row danger"><div class="alert-text">上次官方登录未完成：${escapeHtml(loginJob.error || loginJob.status)}</div></div>` : ""}
      <div class="item-list">
        ${officialAccounts.length ? officialAccounts.map((acc) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(acc.email || acc.label || acc.alias)}</span>
                <span class="pill ${acc.credentialAvailable ? "pill-ok" : "pill-warn"}">${acc.credentialAvailable ? "已授权" : "需重新登录"}</span>
                <span class="pill pill-neutral">${escapeHtml(acc.authKind === "config-dir" ? "CLI 凭据目录" : "加密 OAuth Token")}</span>
              </div>
              <div class="item-sub mono">${escapeHtml(acc.alias)} · 模型 ${escapeHtml(acc.defaultModel || "跟随原生")}（${(acc.models || []).length} 个）${acc.boundBots?.length ? ` · 绑定：${escapeHtml(acc.boundBots.join("、"))}` : ""}</div>
            </div>
            <div class="inline-actions">
              <button class="btn btn-sm" type="button" data-probe-claude-account="${escapeHtml(acc.alias)}">探测实时模型</button>
              <button class="btn btn-sm" type="button" data-relogin-claude="${escapeHtml(acc.alias)}" ${loginInProgress ? "disabled" : ""}>重登</button>
              <button class="btn btn-sm" type="button" data-update-claude-token="${escapeHtml(acc.alias)}">更新 Token</button>
              <button class="btn btn-danger btn-sm" type="button" data-forget-claude="${escapeHtml(acc.alias)}">解绑</button>
            </div>
          </div>
        `).join("") : `<div class="empty-state"><div class="empty-state-sub">尚未添加 Claude 官方订阅账号；可点击右上角通过浏览器登录，或在终端执行 <span class="mono">claude setup-token</span> 后粘贴导入。</div></div>`}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Claude Code 第三方 API 渠道</h2>
          <div class="card-sub">支持 Anthropic Messages API；修改渠道或 Key 后，忙碌 Bot 自动等任务结束后应用</div>
        </div>
      </div>
      ${pending.length ? `<div class="loading-band">等待空闲重载配置的 Claude Bot：${escapeHtml(pending.join("、"))}</div>` : ""}
      <div class="item-list">
        ${providers.length ? providers.map((prov) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(prov.name || prov.id)}</span>
                <span class="pill ${prov.credentialAvailable ? "pill-ok" : "pill-warn"}">${prov.credentialAvailable ? "密钥已保存" : "缺少密钥"}</span>
              </div>
              <div class="item-sub mono">${escapeHtml(prov.id)} · ${escapeHtml(prov.baseUrl)} · 模型 ${escapeHtml(prov.model)} · 强度 ${escapeHtml(prov.effort)}</div>
            </div>
            <div class="inline-actions">
              <button class="btn btn-sm" type="button" data-claude-replace-key="${escapeHtml(prov.id)}">替换 Key</button>
              <button class="btn btn-sm" type="button" data-claude-edit="${escapeHtml(prov.id)}">编辑</button>
            </div>
          </div>
        `).join("") : `<div class="empty-state"><div class="empty-state-sub">尚未配置第三方 Claude Code API 渠道。</div></div>`}
      </div>
      <div class="card-body">
        <details class="details-box" id="claude-provider-details">
          <summary>+ 添加或编辑第三方 Claude 渠道</summary>
          <div class="details-body">
            <form id="claude-provider-form" class="form-grid-2">
              <div class="field">
                <label>渠道标识 <span class="req-mark">*</span></label>
                <input class="input" name="id" required pattern="[a-z0-9_-]+" placeholder="my-claude-provider" />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input class="input" name="name" placeholder="我的 Claude 渠道" />
              </div>
              <div class="field form-span-2">
                <label>Base URL <span class="req-mark">*</span></label>
                <input class="input" name="baseUrl" type="url" required placeholder="https://api.example.com" />
              </div>
              <div class="field">
                <label>鉴权方式</label>
                <select class="select" name="auth">
                  <option value="bearer">Bearer Token</option>
                  <option value="x-api-key">x-api-key</option>
                </select>
              </div>
              <div class="field">
                <label>API Key（编辑时留空保留原 Key）</label>
                <input class="input" name="apiKey" type="password" autocomplete="new-password" />
              </div>
              <div class="field">
                <label>默认模型 <span class="req-mark">*</span></label>
                <input class="input" name="model" id="claude-form-model" required list="claude-model-list" placeholder="例如 claude-opus-5-5" />
                <datalist id="claude-model-list"></datalist>
              </div>
              <div class="field">
                <label>默认思考强度（随实时探测动态更新）</label>
                <select class="select" name="effort" id="claude-form-effort">
                  ${effortOptions(CLAUDE_HINTS)}
                </select>
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-sm" type="button" id="btn-claude-list-models">拉取实时模型与强度</button>
                <button class="btn btn-sm" type="button" id="btn-claude-probe">测试连接</button>
                <button class="btn btn-primary btn-sm" type="submit">验证并保存</button>
              </div>
            </form>
          </div>
        </details>

        <details class="details-box">
          <summary>批量分配账号或渠道到 Claude Bot（共 ${claudeBots.length} 个）</summary>
          <div class="details-body">
            <form id="claude-assign-form" class="form-grid-2">
              <div class="field">
                <label>Claude 官方账号或渠道 <span class="req-mark">*</span></label>
                <select class="select" name="providerId" id="claude-assign-provider" required>
                  ${allAssignProviders.map((p) => `<option value="${escapeHtml(p.id)}">${p.authMode === "official" ? "[官方] " : ""}${escapeHtml(p.name || p.id)}</option>`).join("") || `<option value="">请先添加官方账号或 API 渠道</option>`}
                </select>
              </div>
              <div class="field">
                <label>模型 <span class="req-mark">*</span></label>
                <input class="input" name="model" id="claude-assign-model" list="claude-assign-model-list" placeholder="官方账号可留空" value="${escapeHtml(firstAssign?.model || "")}" />
                <datalist id="claude-assign-model-list">${assignModels.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("")}</datalist>
              </div>
              <div class="field">
                <label>思考强度</label>
                <select class="select" name="reasoning" id="claude-assign-reasoning">
                  ${effortOptions(assignEfforts, firstAssign?.effort)}
                </select>
              </div>
              <div class="field">
                <label>实时能力刷新</label>
                <button class="btn btn-sm" type="button" id="btn-claude-assign-probe" ${!allAssignProviders.length ? "disabled" : ""}>拉取所选渠道实时模型与强度</button>
              </div>
              <div class="field form-span-2">
                <label>选择目标 Claude Bot</label>
                <div class="checkbox-list">
                  ${claudeBots.map((bot) => `
                    <label class="checkbox-row">
                      <input type="checkbox" name="botNames" value="${escapeHtml(bot.name)}" />
                      <span>${escapeHtml(bot.label || bot.name)} <span class="mono text-muted">(${escapeHtml(bot.provider?.id || "未配置")})</span></span>
                    </label>
                  `).join("") || `<span class="field-hint">尚未创建 Claude Bot。</span>`}
                </div>
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-sm" type="button" id="btn-claude-select-all">全选</button>
                <button class="btn btn-primary btn-sm" type="submit" ${!claudeBots.length || !allAssignProviders.length ? "disabled" : ""}>应用到所选 Bot</button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </div>
  `;
}

function renderAntigravityProvidersTab(state) {
  const config = state.antigravityConfiguration || {};
  const accounts = config.accounts?.accounts || [];
  const activeAccountId = config.accounts?.activeId || "";
  const providers = config.providers || [];
  const agyBots = getManagedBots(state).filter((b) => normalizeEngine(b.engine) === "antigravity");
  const busyAgy = agyBots.filter((b) => Number(b.activeRunCount || 0) > 0);

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Antigravity 官方 Google 账号</h2>
          <div class="card-sub">全 Antigravity Bot 自动复用本机当前官方登录；仅需换号登录或切换快照时，先退出 Antigravity App 和 CLI 且确保无在途任务</div>
        </div>
        <button class="btn btn-sm" type="button" id="btn-agy-open-login">打开官方登录窗口</button>
      </div>
      ${busyAgy.length ? `<div class="alert-row"><div class="alert-text">当前有 ${busyAgy.length} 个 Antigravity Bot 正在执行任务（存在活动官方租约），建议任务结束后再切换官方账号。</div></div>` : ""}
      <div class="item-list">
        ${accounts.length ? accounts.map((acc) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(acc.name || acc.id)}</span>
                ${activeAccountId === acc.id ? `<span class="pill pill-ok">当前保存账号</span>` : ""}
              </div>
              <div class="item-sub mono">${escapeHtml(acc.id)}</div>
            </div>
            <button class="btn btn-sm" type="button" data-agy-switch="${escapeHtml(acc.id)}" ${activeAccountId === acc.id ? "disabled" : ""}>
              ${activeAccountId === acc.id ? "使用中" : "切换到此账号"}
            </button>
          </div>
        `).join("") : `<div class="empty-state"><div class="empty-state-sub">尚未保存官方账号快照；可直接使用系统当前官方登录，或在下方捕获保存。</div></div>`}
      </div>
      <div class="card-body">
        <details class="details-box">
          <summary>+ 捕获并加密保存当前官方登录</summary>
          <div class="details-body">
            <form id="agy-account-form" class="form-grid-2">
              <div class="field">
                <label>账号别名 <span class="req-mark">*</span></label>
                <input class="input" name="id" required pattern="[a-z0-9][a-z0-9_.-]{0,63}" placeholder="google-main" />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input class="input" name="name" placeholder="我的 Ultra 官方账号" />
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-primary btn-sm" type="submit">保存当前官方登录</button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Antigravity 渠道（官方 / Gemini API 兼容）</h2>
          <div class="card-sub">第三方端点须兼容 Gemini GenerateContent 流式协议</div>
        </div>
      </div>
      <div class="item-list">
        ${providers.map((prov) => `
          <div class="item-row">
            <div class="item-main">
              <div class="item-title">
                <span>${escapeHtml(prov.name || prov.id)}</span>
                <span class="pill ${prov.mode === "official" || prov.credentialAvailable ? "pill-ok" : "pill-warn"}">${prov.mode === "official" ? "官方登录" : (prov.credentialAvailable ? "密钥已保存" : "缺少密钥")}</span>
              </div>
              <div class="item-sub mono">${escapeHtml(prov.id)} · ${escapeHtml(prov.mode)} · 模型 ${escapeHtml(prov.model || "原生默认")}</div>
            </div>
            <div class="inline-actions">
              ${prov.id !== "official" && prov.mode === "gemini-api" ? `<button class="btn btn-sm" type="button" data-agy-replace-key="${escapeHtml(prov.id)}">替换 Key</button>` : ""}
              ${prov.id !== "official" ? `<button class="btn btn-sm" type="button" data-agy-edit="${escapeHtml(prov.id)}">编辑</button>` : ""}
            </div>
          </div>
        `).join("")}
      </div>
      <div class="card-body">
        <details class="details-box" id="agy-provider-details">
          <summary>+ 添加或编辑 Antigravity 渠道</summary>
          <div class="details-body">
            <form id="agy-provider-form" class="form-grid-2">
              <div class="field">
                <label>渠道 ID <span class="req-mark">*</span></label>
                <input class="input" name="id" required pattern="[a-z0-9][a-z0-9_.-]{0,63}" placeholder="my-gemini" />
              </div>
              <div class="field">
                <label>显示名称</label>
                <input class="input" name="name" placeholder="Gemini API 渠道" />
              </div>
              <div class="field">
                <label>来源模式</label>
                <select class="select" name="mode">
                  <option value="gemini-api">Gemini API 兼容渠道</option>
                  <option value="official">已保存官方账号</option>
                </select>
              </div>
              <div class="field">
                <label>官方账号</label>
                <select class="select" name="accountId">
                  <option value="current">系统当前登录</option>
                  ${accounts.map((acc) => `<option value="${escapeHtml(acc.id)}">${escapeHtml(acc.name || acc.id)}</option>`).join("")}
                </select>
              </div>
              <div class="field form-span-2">
                <label>Gemini Base URL</label>
                <input class="input" name="baseUrl" type="url" placeholder="https://generativelanguage.googleapis.com" />
              </div>
              <div class="field">
                <label>API Key（留空保留原密钥）</label>
                <input class="input" name="apiKey" type="password" autocomplete="new-password" />
              </div>
              <div class="field">
                <label>默认模型（可选）</label>
                <input class="input" name="model" list="agy-model-list" placeholder="留空使用原生默认" />
                <datalist id="agy-model-list"></datalist>
              </div>
              <div class="field">
                <label>思考强度</label>
                <select class="select" name="effort">
                  ${effortOptions(AGY_HINTS)}
                </select>
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-sm" type="button" id="btn-agy-list-models">读取原生模型目录</button>
                <button class="btn btn-sm" type="button" id="btn-agy-probe">测试生成</button>
                <button class="btn btn-primary btn-sm" type="submit">验证并保存</button>
              </div>
            </form>
          </div>
        </details>

        <details class="details-box">
          <summary>批量分配渠道到 Antigravity Bot（共 ${agyBots.length} 个）</summary>
          <div class="details-body">
            <form id="agy-assign-form" class="form-grid-2">
              <div class="field">
                <label>目标渠道</label>
                <select class="select" name="providerId">
                  ${providers.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || p.id)}</option>`).join("")}
                </select>
              </div>
              <div class="field">
                <label>默认模型（可选）</label>
                <input class="input" name="model" list="agy-model-list" placeholder="原生默认" />
              </div>
              <div class="field">
                <label>思考强度</label>
                <select class="select" name="reasoning">
                  ${effortOptions(AGY_HINTS)}
                </select>
              </div>
              <div class="field form-span-2">
                <label>选择目标 Antigravity Bot</label>
                <div class="checkbox-list">
                  ${agyBots.map((bot) => `
                    <label class="checkbox-row">
                      <input type="checkbox" name="botNames" value="${escapeHtml(bot.name)}" />
                      <span>${escapeHtml(bot.label || bot.name)} <span class="mono text-muted">(${escapeHtml(bot.provider?.id || "official")})</span></span>
                    </label>
                  `).join("") || `<span class="field-hint">尚未创建 Antigravity Bot。</span>`}
                </div>
              </div>
              <div class="inline-actions form-span-2">
                <button class="btn btn-primary btn-sm" type="submit" ${!agyBots.length ? "disabled" : ""}>应用到所选 Bot</button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </div>
  `;
}

export function renderProvidersView(container, actions = {}) {
  if (!container) return;
  const state = store.desktopState;
  if (!state) {
    container.innerHTML = "";
    return;
  }

  const activeTab = store.providerEngineTab || "codex";
  container.innerHTML = `
    <div class="toolbar card">
      <div class="segmented" role="tablist" aria-label="渠道与账号引擎切换">
        <button class="seg-btn ${activeTab === "codex" ? "active" : ""}" type="button" data-provider-tab="codex">Codex 渠道与 OpenAI 账号</button>
        <button class="seg-btn ${activeTab === "claude" ? "active" : ""}" type="button" data-provider-tab="claude">Claude Code 账号与渠道</button>
        <button class="seg-btn ${activeTab === "antigravity" ? "active" : ""}" type="button" data-provider-tab="antigravity">Antigravity 账号与渠道</button>
      </div>
    </div>

    ${activeTab === "codex" ? renderCodexProvidersTab(state) : ""}
    ${activeTab === "claude" ? renderClaudeProvidersTab(state) : ""}
    ${activeTab === "antigravity" ? renderAntigravityProvidersTab(state) : ""}
  `;

  container.querySelectorAll("[data-provider-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setState({ providerEngineTab: btn.dataset.providerTab });
    });
  });

  // Codex bindings
  container.querySelector("#btn-add-openai-account")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.addOpenAiAccount({});
      showToast("已启动 OpenAI 浏览器登录，请在浏览器中完成授权", "info");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector("#btn-cancel-openai-account")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.cancelOpenAiAccountLogin();
      showToast("已取消 OpenAI 官方登录", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelectorAll("[data-probe-openai]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const alias = btn.dataset.probeOpenai;
      btn.disabled = true;
      try {
        const reply = await api.codexProbeCapabilities({ accountAlias: alias });
        if (!btn.isConnected) return;
        const res = checkedModelProbe(reply, "codex", { accountAlias: alias, providerId: "openai" });
        const count = (res?.models || []).length;
        if (!count) return showToast(`${alias} 模型目录为空`, "warn");
        const sample = res.models.slice(0, 3).map((m) => m.liveEfforts
          ? `${m.id}[${(m.supportedReasoningEfforts || []).join("/")}]` : m.id).join("，");
        showToast(`实时探测 ${alias}：${count} 个模型${sample ? `（${sample}）` : ""}`, "ok");
      } catch (error) {
        if (btn.isConnected) showToast(formatIpcError(error), "error");
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll("[data-relogin-openai]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.addOpenAiAccount({ alias: btn.dataset.reloginOpenai });
        showToast("已启动该账号重新登录流程", "info");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelectorAll("[data-forget-openai]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const alias = btn.dataset.forgetOpenai;
      openConfirmModal({
        title: `解绑并忘记账号 ${alias}`,
        description: "将删除本机保存的该 OpenAI 账号凭据快照；如仍有 Bot 绑定此账号，需先在 Bot 抽屉解绑。",
        danger: true,
        confirmLabel: "确认忘记账号",
        onConfirm: async () => {
          await api.forgetOpenAiAccount({ alias });
          showToast(`已移除账号：${alias}`, "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    });
  });

  container.querySelectorAll("[data-trust-home]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.trustCodexHome(btn.dataset.trustHome);
        showToast("已将该 Codex Home 纳入客户端管理", "ok");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelectorAll("[data-login-home]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.startOpenAiLogin(btn.dataset.loginHome);
        showToast("已启动该空间的 OpenAI 登录", "info");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelector("#btn-codex-sync-preview")?.addEventListener("click", async () => {
    try {
      const plan = await api.previewProviderSync();
      const targets = (plan?.targets || []).filter((t) => (t.added || []).length > 0 || (t.updated || []).length > 0);
      if (!targets.length) {
        showToast("当前所有隔离空间的 Provider 定义已与全局同步", "ok");
        return;
      }
      openConfirmModal({
        title: "同步全局 Provider 定义至隔离空间",
        description: `将把全局 Provider 元数据同步至 ${targets.length} 个隔离 Codex Home（不覆盖各空间当前选用的模型）。`,
        details: targets.map((t) => [t.name || t.label || t.codexHome, `${(t.added || []).length} 新增 / ${(t.updated || []).length} 更新`]),
        confirmLabel: "确认同步",
        onConfirm: async () => {
          await api.applyProviderSync();
          showToast("隔离空间 Provider 已同步完成", "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });

  container.querySelectorAll("[data-codex-refresh-cap]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api.refreshProviderCapacity({ id: btn.dataset.codexRefreshCap });
        showToast("已刷新渠道模型容量信息", "ok");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll("[data-codex-replace-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.codexReplaceKey;
      const prov = (state.providerCatalog?.providers || []).find((item) => item.id === id);
      openConfirmModal({
        title: `替换 API Key：${prov?.name || id}`,
        description: "新密钥将直接提交至本机主进程安全存储，不会写入配置文件或日志；保存后相关受管 Bot 将在空闲时自动重载。",
        details: [
          ["Provider ID", id],
          ...(prov?.envKey ? [["环境变量", prov.envKey]] : []),
          ...(prov?.baseUrl ? [["Base URL", prov.baseUrl]] : []),
        ],
        inputs: [
          {
            name: "apiKey",
            label: "新的 API Key",
            type: "password",
            required: true,
            autocomplete: "new-password",
            placeholder: "粘贴新的 API Key（如 sk-...）",
          },
        ],
        confirmLabel: "保存新 Key",
        onConfirm: async (values) => {
          const apiKey = String(values.apiKey || "").trim();
          if (!apiKey) throw new Error("新 API Key 不能为空");
          await api.replaceGlobalProviderKey({ id, apiKey });
          showToast("新密钥已安全保存，相关 Bot 将在空闲时重载", "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    });
  });

  container.querySelectorAll("[data-codex-remove-prov]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.codexRemoveProv;
      try {
        const preview = await api.previewGlobalProviderRemoval({ id });
        if (!btn.isConnected) return;
        const referenced = Array.isArray(preview?.referencedBots)
          ? preview.referencedBots : (Array.isArray(preview?.affectedBots) ? preview.affectedBots : []);
        const names = referenced.map((bot) => {
          if (typeof bot === "string") return bot;
          return bot?.label && bot.label !== bot.name ? `${bot.label}（${bot.name}）` : bot?.name;
        }).filter(Boolean);
        const spaces = Array.isArray(preview?.managedSpaces) ? preview.managedSpaces : [];
        const valid = preview?.id === id && preview?.revision && preview.configPath &&
          Array.isArray(preview.managedSpaces) && Array.isArray(preview.referencedBots) &&
          Array.isArray(preview.blockers) && spaces.every((entry) => entry?.configPath && Array.isArray(entry.bots));
        const disabledReason = !valid ? "删除预览不完整，请刷新后重新预览。"
          : preview.blockers.join("；") || (names.length ? "仍有 Bot 在使用此渠道，请先迁移。" : "");
        const details = [
          ["全局配置", preview?.configPath || "未返回路径"],
          ["引用 Bot", names.join("、") || (valid ? "无" : "待确认")],
          ...spaces.map((space, i) => [`隔离空间 ${i + 1}`, `${space?.configPath || "未知"}（${space?.bots?.join?.("、") || "无 Bot"}）`]),
          ...(preview?.selected ? [["默认选择", "一并清除全局 model_provider 和 model"]] : []),
          ...(preview?.managedProxy ? [["托管代理", "一并移除此渠道对应的托管代理"]] : []),
        ];
        openConfirmModal({
          title: `删除全局 Provider：${id}`,
          description: `将从全局配置及 ${spaces.length} 个隔离空间移除此渠道。本次保留 API Key。`,
          details,
          disabledReason,
          danger: true,
          confirmLabel: "确认删除 Provider",
          onConfirm: async () => {
            if (disabledReason) return;
            await api.applyGlobalProviderRemoval({
              id, expectedRevision: preview.revision, removeFromManagedSpaces: true, deleteApiKey: false,
            });
            showToast(`已删除全局 Provider：${id}`, "ok");
            await actions.onRefresh?.({ force: true });
          },
        });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  const codexForm = container.querySelector("#codex-provider-form");
  container.querySelector("#btn-codex-list-models")?.addEventListener("click", async (event) => {
    if (!codexForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    const initial = formValues(codexForm);
    try {
      const res = await api.listProviderModels(initial);
      if (!sameDiscoveryTarget(codexForm, initial)) return;
      const codexModelSuggestions = res.models || [];
      updateDatalistOptions(container, "codex-model-list", codexModelSuggestions);
      showToast(`读取到 ${codexModelSuggestions.length} 个模型`, "ok");
    } catch (error) {
      if (sameDiscoveryTarget(codexForm, initial)) showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector("#btn-codex-probe")?.addEventListener("click", async (event) => {
    if (!codexForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.probeProvider(formValues(codexForm));
      showToast(`连接探测成功：${res.model || "OK"}`, "ok");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  codexForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitBtn = event.submitter;
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api.addGlobalProvider(formValues(codexForm));
      showToast("全局 Provider 已验证并保存", "ok");
      codexForm.reset();
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Claude official account bindings
  container.querySelector("#btn-add-claude-account")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.claudeAddAccount({});
      showToast("已启动 Claude 官方浏览器登录，请在浏览器中完成授权", "info");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector("#btn-cancel-claude-account")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.claudeCancelAccountLogin();
      showToast("已取消 Claude 官方登录", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector("#btn-open-claude-login-url")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.claudeOpenLoginUrl();
      showToast("已在系统默认浏览器中打开 Claude 官方授权页", "info");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector("#btn-copy-claude-login-url")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api.claudeCopyLoginUrl();
      showToast("已复制 Claude 官方授权链接，可直接粘贴到浏览器打开", "ok");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });

  const openImportClaudeTokenModal = (alias = "") => {
    openConfirmModal({
      title: alias ? `更新 Claude 官方 Token：${alias}` : "导入 Claude 官方 OAuth Token",
      description: "在终端执行 `claude setup-token` 获取长期官方订阅 Token；保存前会实时调用本机 Claude CLI 校验并拉取可用模型与思考强度，凭据以系统 DPAPI 加密存储。",
      inputs: [
        ...(!alias ? [{
          name: "label",
          label: "显示备注（可选，未识别邮箱时用于命名）",
          type: "text",
          required: false,
          placeholder: "例如 Max 主号",
        }] : []),
        {
          name: "oauthToken",
          label: "Claude OAuth Token",
          type: "password",
          required: true,
          autocomplete: "new-password",
          placeholder: "粘贴 sk-ant-oat01-... 完整 Token",
        },
      ],
      confirmLabel: "实时校验并保存",
      onConfirm: async (values) => {
        const oauthToken = String(values.oauthToken || "").trim();
        if (!oauthToken) throw new Error("OAuth Token 不能为空");
        const res = await api.claudeSaveOAuthToken({
          alias: alias || undefined,
          label: values.label || "",
          oauthToken,
        });
        const count = (res?.models || []).length;
        showToast(`Claude 官方账号已校验并保存（${res?.account?.alias || ""} · ${count} 个模型）`, "ok");
        await actions.onRefresh?.({ force: true });
      },
    });
  };

  container.querySelector("#btn-import-claude-token")?.addEventListener("click", () => openImportClaudeTokenModal(""));
  container.querySelectorAll("[data-update-claude-token]").forEach((btn) => {
    btn.addEventListener("click", () => openImportClaudeTokenModal(btn.dataset.updateClaudeToken));
  });

  container.querySelectorAll("[data-relogin-claude]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api.claudeAddAccount({ alias: btn.dataset.reloginClaude });
        showToast("已启动该 Claude 官方账号重新登录流程", "info");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
      }
    });
  });

  container.querySelectorAll("[data-probe-claude-account]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const alias = btn.dataset.probeClaudeAccount;
      btn.disabled = true;
      try {
        const reply = await api.claudeProbeCapabilities({ providerId: alias, authMode: "official" });
        if (!btn.isConnected) return;
        const res = checkedModelProbe(reply, "claude", { providerId: alias });
        const count = (res?.models || []).length;
        if (!count) return showToast(`${alias} 模型目录为空`, "warn");
        const firstCap = res.modelCapabilities?.[res.models[0]]?.supportedEffortLevels || [];
        showToast(`实时探测 ${alias}：${count} 个模型${firstCap.length ? `（档位：${firstCap.join("/")}）` : ""}`, "ok");
        await actions.onRefresh?.({ force: false });
      } catch (error) {
        if (btn.isConnected) showToast(formatIpcError(error), "error");
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll("[data-forget-claude]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const alias = btn.dataset.forgetClaude;
      openConfirmModal({
        title: `解绑并移除 Claude 官方账号 ${alias}`,
        description: "将删除本机保存的该 Claude 官方账号配置及加密 Token；如仍有 Claude Bot 绑定此账号，需先切换到其他渠道。",
        danger: true,
        confirmLabel: "确认移除账号",
        onConfirm: async () => {
          await api.claudeForgetAccount({ alias });
          showToast(`已移除 Claude 官方账号：${alias}`, "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    });
  });

  // Claude provider bindings
  const claudeForm = container.querySelector("#claude-provider-form");
  let claudeLiveCapabilities = {};
  let claudeAssignModels = [];
  let claudeAssignCapabilities = {};
  claudeForm?.addEventListener("input", event => {
    if (!["id", "baseUrl", "auth", "apiKey"].includes(event.target.name)) return;
    claudeLiveCapabilities = {};
    updateDatalistOptions(container, "claude-model-list", []);
    updateEffortSelectOptions(claudeForm.elements.effort, CLAUDE_HINTS);
  });
  container.querySelectorAll("[data-claude-replace-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.claudeReplaceKey;
      const prov = (state.claudeProviders?.providers || []).find((item) => item.id === id);
      openConfirmModal({
        title: `替换 Claude API Key：${prov?.name || id}`,
        description: "替换前会先验证新密钥连通性，通过后写入加密安全存储；忙碌 Bot 将在空闲时自动重载。",
        details: [
          ["渠道 ID", id],
          ...(prov?.baseUrl ? [["Base URL", prov.baseUrl]] : []),
          ...(prov?.model ? [["默认模型", prov.model]] : []),
        ],
        inputs: [
          {
            name: "apiKey",
            label: "新的 API Key",
            type: "password",
            required: true,
            autocomplete: "new-password",
            placeholder: "粘贴新的 Claude 渠道 API Key",
          },
        ],
        confirmLabel: "验证并保存新 Key",
        onConfirm: async (values) => {
          const apiKey = String(values.apiKey || "").trim();
          if (!apiKey) throw new Error("新 API Key 不能为空");
          await api.claudeReplaceKey({ id, apiKey });
          showToast("Claude 新密钥已验证并保存，相关 Bot 将在空闲时重载", "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    });
  });
  container.querySelectorAll("[data-claude-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prov = (state.claudeProviders?.providers || []).find((item) => item.id === btn.dataset.claudeEdit);
      if (!prov || !claudeForm) return;
      for (const field of ["id", "name", "baseUrl", "auth", "model", "effort"]) {
        if (claudeForm.elements[field]) claudeForm.elements[field].value = prov[field] || "";
      }
      claudeLiveCapabilities = prov.modelCapabilities || {};
      updateDatalistOptions(container, "claude-model-list", prov.models);
      updateEffortSelectOptions(claudeForm.elements.effort, lookupClaudeEfforts(prov.model, claudeLiveCapabilities), prov.effort || "");
      if (claudeForm.elements.apiKey) claudeForm.elements.apiKey.value = "";
      const details = container.querySelector("#claude-provider-details");
      if (details) {
        details.open = true;
        details.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  });
  container.querySelector("#btn-claude-list-models")?.addEventListener("click", async (event) => {
    if (!claudeForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    const values = formValues(claudeForm);
    try {
      const reply = await api.claudeProbeCapabilities(values);
      if (!sameDiscoveryTarget(claudeForm, values)) return;
      const res = checkedModelProbe(reply, "claude", { providerId: values.id });
      const claudeModelSuggestions = res.models;
      claudeLiveCapabilities = res.modelCapabilities || {};
      updateDatalistOptions(container, "claude-model-list", claudeModelSuggestions);
      const modelInput = container.querySelector("#claude-form-model");
      const effortSelect = container.querySelector("#claude-form-effort");
      updateEffortSelectOptions(effortSelect, lookupClaudeEfforts(modelInput?.value, claudeLiveCapabilities));
      showCatalogNotice(res);
    } catch (error) {
      if (sameDiscoveryTarget(claudeForm, values)) showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector("#claude-form-model")?.addEventListener("change", (event) => {
    updateEffortSelectOptions(container.querySelector("#claude-form-effort"), lookupClaudeEfforts(event.target.value, claudeLiveCapabilities));
  });
  container.querySelector("#btn-claude-probe")?.addEventListener("click", async (event) => {
    if (!claudeForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.claudeProbeProvider(formValues(claudeForm));
      showToast(`Claude 渠道连通：${res.model} (${res.elapsedMs || 0} ms)`, "ok");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  claudeForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitBtn = event.submitter;
    if (submitBtn) submitBtn.disabled = true;
    try {
      const saved = await api.claudeSaveProvider(formValues(claudeForm));
      claudeForm.elements.apiKey.value = "";
      if (saved?.modelListed === false) showToast("渠道已保存。目录未列出此模型，将按原值传入 CLI，实际可用性待确认。", "warn");
      else showToast("Claude 渠道已保存，相关 Bot 将在空闲时重载", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const claudeAssignForm = container.querySelector("#claude-assign-form");
  const allClaudeAssignTargets = [
    ...(state.claudeProviders?.officialAccounts || []),
    ...(state.claudeProviders?.providers || []),
  ];
  container.querySelector("#btn-claude-select-all")?.addEventListener("click", () => {
    claudeAssignForm?.querySelectorAll('input[name="botNames"]').forEach((box) => { box.checked = true; });
  });
  container.querySelector("#claude-assign-provider")?.addEventListener("change", (event) => {
    const prov = allClaudeAssignTargets.find((p) => p.id === event.target.value);
    const modelInput = container.querySelector("#claude-assign-model");
    const effortSelect = container.querySelector("#claude-assign-reasoning");
    if (prov) {
      claudeAssignModels = Array.isArray(prov.models) ? prov.models : [];
      claudeAssignCapabilities = prov.modelCapabilities || {};
      updateDatalistOptions(container, "claude-assign-model-list", claudeAssignModels);
      if (modelInput) modelInput.value = prov.model || "";
      updateEffortSelectOptions(effortSelect, lookupClaudeEfforts(modelInput?.value || "", claudeAssignCapabilities), prov.effort || "");
    }
  });
  container.querySelector("#claude-assign-model")?.addEventListener("change", (event) => {
    updateEffortSelectOptions(container.querySelector("#claude-assign-reasoning"), lookupClaudeEfforts(event.target.value, claudeAssignCapabilities));
  });
  container.querySelector("#btn-claude-assign-probe")?.addEventListener("click", async (event) => {
    const providerId = container.querySelector("#claude-assign-provider")?.value || "";
    if (!providerId) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const prov = allClaudeAssignTargets.find((p) => p.id === providerId);
      const reply = await api.claudeProbeCapabilities({ providerId, authMode: prov?.authMode || undefined });
      if (!btn.isConnected || container.querySelector("#claude-assign-provider")?.value !== providerId) return;
      const res = checkedModelProbe(reply, "claude", { providerId });
      claudeAssignModels = res.models;
      claudeAssignCapabilities = res.modelCapabilities || {};
      updateDatalistOptions(container, "claude-assign-model-list", claudeAssignModels);
      const modelInput = container.querySelector("#claude-assign-model");
      const effortSelect = container.querySelector("#claude-assign-reasoning");

      updateEffortSelectOptions(effortSelect, lookupClaudeEfforts(modelInput?.value || "", claudeAssignCapabilities));
      showCatalogNotice(res);
    } catch (error) {
      if (btn.isConnected && container.querySelector("#claude-assign-provider")?.value === providerId) showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  claudeAssignForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = formValues(claudeAssignForm);
    input.botNames = [...new FormData(claudeAssignForm).getAll("botNames")];
    if (!input.botNames.length) {
      showToast("请至少选择一个 Claude Bot", "warn");
      return;
    }
    try {
      const res = await api.claudeAssignProvider(input);
      showToast(`已分配给 ${res.botNames?.length || input.botNames.length} 个 Claude Bot`, "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });

  // Antigravity bindings
  container.querySelector("#btn-agy-open-login")?.addEventListener("click", async () => {
    try {
      const res = await api.antigravityOpenLogin();
      showToast(res?.instruction || "已打开 Antigravity 官方登录窗口", "info");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  container.querySelector("#agy-account-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api.antigravityCaptureAccount(formValues(event.target));
      showToast("当前官方登录已加密保存为账号快照", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
  container.querySelectorAll("[data-agy-switch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api.antigravitySwitchAccount({ id: btn.dataset.agySwitch });
        showToast("已切换系统官方账号，下一轮会话生效", "ok");
        await actions.onRefresh?.({ force: true });
      } catch (error) {
        showToast(formatIpcError(error), "error");
        btn.disabled = false;
      }
    });
  });

  const agyForm = container.querySelector("#agy-provider-form");
  const agyPayload = () => {
    const input = formValues(agyForm);
    if (input.mode === "official") {
      delete input.baseUrl;
      delete input.apiKey;
    }
    return input;
  };
  container.querySelectorAll("[data-agy-replace-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.agyReplaceKey;
      const prov = (state.antigravityConfiguration?.providers || []).find((item) => item.id === id);
      if (!prov) return;
      openConfirmModal({
        title: `替换 Antigravity 渠道 API Key：${prov.name || id}`,
        description: "替换前将通过原生 CLI 校验新密钥，通过后写入加密凭据存储。",
        details: [
          ["渠道 ID", id],
          ...(prov.baseUrl ? [["Base URL", prov.baseUrl]] : []),
          ...(prov.model ? [["默认模型", prov.model]] : []),
        ],
        inputs: [
          {
            name: "apiKey",
            label: "新的 API Key",
            type: "password",
            required: true,
            autocomplete: "new-password",
            placeholder: "粘贴新的 Gemini API 兼容密钥",
          },
        ],
        confirmLabel: "验证并保存新 Key",
        onConfirm: async (values) => {
          const apiKey = String(values.apiKey || "").trim();
          if (!apiKey) throw new Error("新 API Key 不能为空");
          await api.antigravitySaveProvider({
            id: prov.id,
            name: prov.name,
            mode: prov.mode,
            baseUrl: prov.baseUrl,
            model: prov.model,
            effort: prov.effort,
            apiKey,
          });
          showToast("Antigravity 渠道新密钥已验证并保存", "ok");
          await actions.onRefresh?.({ force: true });
        },
      });
    });
  });
  container.querySelectorAll("[data-agy-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prov = (state.antigravityConfiguration?.providers || []).find((item) => item.id === btn.dataset.agyEdit);
      if (!prov || !agyForm) return;
      for (const field of ["id", "name", "mode", "accountId", "baseUrl", "model", "effort"]) {
        if (agyForm.elements[field]) agyForm.elements[field].value = prov[field] || "";
      }
      updateEffortSelectOptions(agyForm.elements.effort, AGY_HINTS, prov.effort || "");
      if (agyForm.elements.apiKey) agyForm.elements.apiKey.value = "";
      const details = container.querySelector("#agy-provider-details");
      if (details) {
        details.open = true;
        details.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  });
  container.querySelector("#btn-agy-list-models")?.addEventListener("click", async (event) => {
    if (!agyForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    const initial = formValues(agyForm);
    try {
      const res = await api.antigravityListModels(agyPayload());
      if (!sameDiscoveryTarget(agyForm, initial)) return;
      const agyModelSuggestions = res.models || [];
      updateDatalistOptions(container, "agy-model-list", agyModelSuggestions);
      showToast(`读取到 ${agyModelSuggestions.length} 个原生模型`, "ok");
    } catch (error) {
      if (sameDiscoveryTarget(agyForm, initial)) showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector("#btn-agy-probe")?.addEventListener("click", async (event) => {
    if (!agyForm) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const res = await api.antigravityProbeProvider(agyPayload());
      showToast(`原生生成验证通过：${res.model} (${res.elapsedMs || 0} ms)`, "ok");
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      btn.disabled = false;
    }
  });
  agyForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitBtn = event.submitter;
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api.antigravitySaveProvider(agyPayload());
      agyForm.elements.apiKey.value = "";
      showToast("Antigravity 渠道已保存", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  container.querySelector("#agy-assign-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = formValues(event.target);
    input.botNames = [...new FormData(event.target).getAll("botNames")];
    if (!input.botNames.length) {
      showToast("请至少选择一个 Antigravity Bot", "warn");
      return;
    }
    try {
      await api.antigravityAssignProvider(input);
      showToast("已更新所选 Antigravity Bot 默认渠道", "ok");
      await actions.onRefresh?.({ force: true });
    } catch (error) {
      showToast(formatIpcError(error), "error");
    }
  });
}
