// Only compare evidence from the current Bridge lifetime. Plan modes are
// deliberate per-turn restrictions and must not trigger a Bot drift warning.
function executionStatus(bot, runtime, owner, pid, online) {
  const engine = bot.engine || "codex";
  const stamp = Date.parse(runtime?.observedAt);
  if (!online || !pid || pid !== owner?.pid || owner.instance !== bot.name ||
      !(Number(owner.startedAt) > 0) || !(stamp >= Number(owner.startedAt)) || stamp > Date.now() ||
      runtime?.bridgePid !== pid || runtime.engine !== engine) return null;
  const planning = runtime.planning === true;
  const base = { planning, observedAt: new Date(stamp).toISOString() };
  if (engine === "codex") {
    const sandbox = new Map([["readOnly", "read-only"], ["workspaceWrite", "workspace-write"],
      ["dangerFullAccess", "danger-full-access"], ["externalSandbox", "external"]]).get(runtime.sandbox);
    const approval = ["untrusted", "never", "on-request", "on-failure"].includes(runtime.approvalPolicy)
      ? runtime.approvalPolicy : "";
    const mismatch = (bot.codex?.sandbox && sandbox && bot.codex.sandbox !== sandbox)
      || (bot.codex?.approvalPolicy && approval && bot.codex.approvalPolicy !== approval);
    return { ...base, mismatch: Boolean(mismatch), verified: Boolean(sandbox && approval),
      text: [sandbox || "沙箱未确认", approval || "审批未确认"].join(" / ") };
  }
  const mode = engine === "claude" ? runtime.permissionMode : runtime.modes?.currentModeId;
  const reported = typeof mode === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(mode) ? mode : "";
  if (engine === "antigravity" && typeof runtime.skipPermissionsArg === "boolean" &&
      (bot.antigravity?.permissionMode === "always-proceed" || runtime.skipPermissionsArg)) {
    const expected = bot.antigravity?.permissionMode === "always-proceed" && (!planning ||
      (bot.antigravity?.fullAccessScope === "owner-dialogs" && bot.antigravity?.ownerPlanExecution === true));
    return { ...base, verified: false,
      mismatch: runtime.skipPermissionsArg !== expected,
      text: (runtime.skipPermissionsArg ? "已带完全执行参数" : "未带完全执行参数") + " · 原生权限未确认" };
  }
  const configured = bot[engine]?.permissionMode;
  return { ...base, mismatch: Boolean(!planning && reported && configured && reported !== configured),
    verified: Boolean(reported), text: reported || "原生权限未确认" };
}

module.exports = { executionStatus };
