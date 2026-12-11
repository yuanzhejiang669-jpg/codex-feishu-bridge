const REF_EXPR_RE = /^\$(\d+)\.(.+)$/;

function lookupPath(root, dottedPath) {
  let current = root;
  const tokens = [];
  for (const segment of String(dottedPath || "").split(".")) {
    if (!segment) continue;
    const re = /([^\[\]]+)|\[(\d+)\]/g;
    let m;
    while ((m = re.exec(segment)) !== null) {
      tokens.push(m[2] !== undefined ? Number(m[2]) : m[1]);
    }
  }
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined;
    current = current[token];
  }
  return current;
}

export function resolveWorkflowRefs(value, stepOutputs) {
  if (typeof value === "string") {
    const exact = REF_EXPR_RE.exec(value);
    if (exact) {
      const idx = Number(exact[1]);
      const base = stepOutputs[idx];
      const resolved = lookupPath(base, exact[2]);
      if (resolved !== undefined) return resolved;
      return value;
    }
    if (value.includes("$")) {
      return value.replace(/\$(\d+)\.([A-Za-z0-9_.\[\]]+)/g, (full, idxStr, pathExpr) => {
        const resolved = lookupPath(stepOutputs[Number(idxStr)], pathExpr);
        return resolved === undefined || resolved === null ? full : String(resolved);
      });
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveWorkflowRefs(item, stepOutputs));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveWorkflowRefs(v, stepOutputs);
    }
    return out;
  }
  return value;
}

export async function runAndroidWorkflow(steps, dispatchTool, options = {}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("workflow steps 必须是非空数组");
  }
  if (steps.length > 40) {
    throw new Error("单次 workflow 最多支持 40 步");
  }
  const stopOnError = options.stopOnError !== false;
  const stepDelayMs = Math.max(0, Math.min(10_000, Number(options.stepDelayMs || 0)));
  const onFailure = typeof options.onFailure === "function" ? options.onFailure : null;
  const startedAt = Date.now();
  const results = [];
  const stepOutputs = [];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] || {};
    const toolName = String(step.tool || step.action || "").trim();
    if (!toolName || toolName === "android_workflow") {
      throw new Error(`第 ${i + 1} 步工具名无效：${toolName || "(空)"}`);
    }
    const rawArgs = step.args && typeof step.args === "object" ? step.args : {};
    const resolvedArgs = resolveWorkflowRefs(rawArgs, stepOutputs);
    const stepStart = Date.now();
    try {
      const payload = await dispatchTool(toolName, resolvedArgs);
      const blocked = payload?.blocked === true;
      const failed = payload?.ok === false;
      const entry = {
        index: i,
        tool: toolName,
        ok: !failed && !blocked,
        blocked,
        elapsed_ms: Date.now() - stepStart,
        result: payload,
      };
      results.push(entry);
      stepOutputs.push(entry);
      if ((blocked || failed) && stopOnError) {
        let evidence = null;
        if (onFailure && !blocked) {
          try { evidence = await onFailure(entry); } catch {}
        }
        return {
          ok: false,
          blocked,
          completed_steps: i + 1,
          total_steps: steps.length,
          stopped_at: i,
          elapsed_ms: Date.now() - startedAt,
          reason: payload?.reason || payload?.error || `第 ${i + 1} 步 (${toolName}) 未成功`,
          ...(evidence ? { failure_evidence: evidence } : {}),
          steps: results,
        };
      }
    } catch (error) {
      const entry = {
        index: i,
        tool: toolName,
        ok: false,
        blocked: false,
        elapsed_ms: Date.now() - stepStart,
        error: String(error?.message || error),
      };
      results.push(entry);
      stepOutputs.push(entry);
      if (stopOnError) {
        let evidence = null;
        if (onFailure) {
          try { evidence = await onFailure(entry); } catch {}
        }
        return {
          ok: false,
          blocked: false,
          completed_steps: i + 1,
          total_steps: steps.length,
          stopped_at: i,
          elapsed_ms: Date.now() - startedAt,
          error: entry.error,
          ...(evidence ? { failure_evidence: evidence } : {}),
          steps: results,
        };
      }
    }
    if (stepDelayMs > 0 && i < steps.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, stepDelayMs));
    }
  }

  return {
    ok: results.every((r) => r.ok),
    blocked: results.some((r) => r.blocked),
    completed_steps: results.length,
    total_steps: steps.length,
    elapsed_ms: Date.now() - startedAt,
    steps: results,
  };
}
