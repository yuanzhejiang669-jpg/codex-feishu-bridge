const question = "item/tool/requestUserInput";
const elicitation = "mcpServer/elicitation/request";
const permissions = "item/permissions/requestApproval";
const legacy = new Set(["applyPatchApproval", "execCommandApproval"]);
const approval = new Set(["item/commandExecution/requestApproval", "item/fileChange/requestApproval", permissions, ...legacy]);

export function isNativePrompt(method) {
  return approval.has(method) || method === question || method === elicitation;
}

// No implicit grants. Even a fully trusted host may receive a request for
// additional access, or a request after its thread has already completed.
export function closedPromptResult(method) {
  if (method === question) return { answers: {} };
  if (method === elicitation) return { action: "cancel", content: null, _meta: null };
  if (method === permissions) return { permissions: {}, scope: "turn" };
  if (legacy.has(method)) return { decision: "abort" };
  if (approval.has(method)) return { decision: "decline" };
}

export function codexPromptHandler(prompts, { event, valid, label = "Codex", waiting, onQuestion, onUnsupported }) {
  return async ({ method, params: p = {} }, signal) => {
    const deny = closedPromptResult(method);
    const unsupported = reason => { onUnsupported?.(reason); return deny; };
    if (!valid(p) || signal.aborted) return deny;
    const ask = options => prompts.ask({ event, valid: () => valid(p), signal, ...options });
    waiting?.(true, method);
    try {
      if (method === question) {
        if (onQuestion) {
          if (!Array.isArray(p.questions) || !p.questions.length || p.questions.some(q => !q?.id || !q.question || q.isSecret) ||
              new Set(p.questions.map(q => q.id)).size !== p.questions.length) {
            return unsupported("此问题要求敏感输入或格式不受支持，请在原生客户端处理。");
          }
          const answers = await onQuestion(p.questions, signal);
          return valid(p) && !signal.aborted ? { answers } : deny;
        }
        const answers = Object.create(null);
        for (const q of p.questions || []) {
          if (!q.id || !q.question || q.isSecret) return unsupported("此问题要求敏感输入或格式不受支持，请在原生客户端处理。");
          const value = await ask({ input: true, title: label + " 等待答复",
            details: { question: q.question, options: q.options }, timeoutMs: p.autoResolutionMs });
          if (!value) return deny;
          answers[q.id] = { answers: [value] };
        }
        return { answers };
      }
      if (method === elicitation) {
        const schema = p.requestedSchema;
        if (!["form", "openai/form"].includes(p.mode || "form") || !schema ||
            /password|credential|access[_-]?token|secret|private[_-]?key|api[_-]?key/i.test(JSON.stringify(schema))) {
          return unsupported("此 MCP 请求需要在原生端完成身份验证或填写敏感信息，已取消本次请求。");
        }
        const content = await ask({ title: label + " 的 MCP 表单，请按字段答复 JSON 对象",
          details: { server: p.serverName, message: p.message, schema }, input: true,
          parse: text => {
            const value = JSON.parse(text);
            if (!value || typeof value !== "object" || Array.isArray(value) ||
                (schema.required || []).some(key => !Object.hasOwn(value, key)) ||
                Object.keys(value).some(key => !Object.hasOwn(schema.properties || {}, key))) throw new Error("invalid form");
            return value;
          } });
        return content ? { action: "accept", content, _meta: null } : deny;
      }
      if (!approval.has(method)) return deny;
      if (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes("accept")) {
        return unsupported("原生请求未提供允许一次的选项，未授予长期权限。");
      }
      // Include all scope-bearing fields. Never append a policy amendment.
      const { threadId, turnId, conversationId, startedAtMs, proposedExecpolicyAmendment,
        proposedNetworkPolicyAmendments, availableDecisions, ...details } = p;
      const ok = await ask({ title: label + " 申请" + (method === permissions ? "本轮权限" :
        p.networkApprovalContext ? "网络访问" : /fileChange|Patch/.test(method) ? "修改文件" : "执行命令"), details });
      if (ok !== true || signal.aborted || !valid(p)) return deny;
      if (method === permissions) {
        const { network, fileSystem } = p.permissions || {};
        return { permissions: { ...(network && { network }), ...(fileSystem && { fileSystem }) }, scope: "turn" };
      }
      return { decision: legacy.has(method) ? "approved" : "accept" };
    } finally { waiting?.(false, method); }
  };
}
