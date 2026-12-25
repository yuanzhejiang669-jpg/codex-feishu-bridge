import { isDeepStrictEqual } from "node:util";

// Thread replies carry effective settings, including named profiles. Do not
// reconstruct them from the three legacy sandbox names. No policy is written
// to disk, attached to another session, or sent as prompt text.
export function threadScope(result) {
  const { approvalPolicy, approvalsReviewer, activePermissionProfile, sandbox, cwd, runtimeWorkspaceRoots } = result;
  return { approvalPolicy, approvalsReviewer, activePermissionProfile, sandbox, cwd, runtimeWorkspaceRoots };
}

export function threadPolicies() {
  const known = new WeakMap();
  return {
    remember(session, client, id) {
      const policy = client.lastThreadPolicy;
      if (policy?.id === id && policy.scope?.sandbox) known.set(session, policy);
      else known.delete(session);
    },
    source(session, id) {
      const policy = known.get(session);
      return id && id === policy?.id ? policy.scope : undefined;
    },
  };
}

export function inheritFork(params, scope) {
  if (!scope) return params;
  // Codex 0.179.0 ForkPermissionMode::InheritSaved. Compare the ACK before
  // sending any input or attaching an approval handler to the fork.
  const { sandbox, permissions, approvalPolicy, approvalsReviewer, cwd, ...inherited } = params;
  return inherited;
}

export function checkForkScope(scope, child) {
  if (scope && !isDeepStrictEqual(scope, threadScope(child))) {
    throw Object.assign(new Error("Codex 分支的权限、审批或工作目录与原会话不一致，未提交输入。"),
      { code: "NATIVE_POLICY_UNKNOWN" });
  }
}

export function respectStricterReply(params, scope) {
  if (!scope) return params;
  const next = { ...params };
  if (scope.sandbox?.type === "readOnly" && ["workspace-write", "danger-full-access"].includes(params.sandbox)) {
    next.sandbox = "read-only";
  } else if (scope.sandbox?.type === "workspaceWrite" && params.sandbox === "danger-full-access") {
    next.sandbox = "workspace-write";
  }
  if (scope.approvalPolicy === "untrusted" && ["on-request", "on-failure"].includes(params.approvalPolicy)) {
    next.approvalPolicy = "untrusted";
  }
  return next;
}
