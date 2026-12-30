export function fullAccessPatch(engine) {
  if (engine === "claude") return { permissionMode: "bypassPermissions" };
  if (engine === "antigravity") return { permissionMode: "always-proceed" };
  if (engine === "codex") return { codex: { sandbox: "danger-full-access", approvalPolicy: "never" } };
  throw new Error("无法确认 Bot 引擎");
}

export function newBotPermissions(engine, settings) {
  if (settings?.fullAccessForNewBots !== true) return {};
  const patch = fullAccessPatch(engine);
  return patch.codex || patch;
}

export function permissionReceipt(bot) {
  if (!bot.online) return "离线，启动后核对";
  const receipt = bot.executionStatus;
  if (!receipt) return "等待本次启动后的主会话回报";
  const label = receipt.mismatch ? "权限与设置不一致" : receipt.planning ? "最近规划会话" : "最近主会话";
  return `${label} · ${receipt.text}`;
}

export function codexPermissionFields(prefix, current = {}) {
  const options = (choices, selected) => choices.map(([value, label]) =>
    `<option value="${value}" ${(selected ?? "") === value ? "selected" : ""}>${label}</option>`).join("");
  return `
    <div class="field">
      <label for="${prefix}-sandbox">Codex 沙箱</label>
      <select class="select" id="${prefix}-sandbox" name="sandbox">${options([
        ["", "沿用 CLI 配置与启动参数"], ["read-only", "只读"], ["workspace-write", "工作区可写"],
        ["danger-full-access", "完全访问（danger-full-access）"],
      ], current.sandbox)}</select>
    </div>
    <div class="field">
      <label for="${prefix}-approval">Codex 审批</label>
      <select class="select" id="${prefix}-approval" name="approvalPolicy">${options([
        ["", "沿用 CLI 配置与启动参数"], ["on-request", "按需询问"], ["untrusted", "非受信命令需确认"],
        ["on-failure", "失败时询问（旧版）"], ["never", "不请求审批（never）"],
      ], current.approvalPolicy)}</select>
      <span class="field-hint">完全访问并关闭询问后，命令可直接修改工作区外的文件。原生强制限制仍生效。</span>
    </div>
  `;
}
