// Omitted fields inherit the launch environment and native CLI independently.
function codexPermissions(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Codex 权限配置无效");
  const { sandbox = "", approvalPolicy = "" } = value;
  if (!["", "read-only", "workspace-write", "danger-full-access"].includes(sandbox)) {
    throw new Error("Codex 沙箱模式无效");
  }
  if (!["", "untrusted", "on-request", "on-failure", "never"].includes(approvalPolicy)) {
    throw new Error("Codex 审批策略无效");
  }
  return { ...(sandbox && { sandbox }), ...(approvalPolicy && { approvalPolicy }) };
}

function codexBotFields(value) {
  const codex = codexPermissions(value);
  return Object.keys(codex).length ? { codex } : {};
}

function codexPermissionEnv(value) {
  const { sandbox, approvalPolicy } = codexPermissions(value);
  return {
    ...(sandbox && { CODEX_FEISHU_SANDBOX: sandbox }),
    ...(approvalPolicy && { CODEX_FEISHU_APPROVAL_POLICY: approvalPolicy }),
  };
}

module.exports = { codexPermissions, codexBotFields, codexPermissionEnv };
