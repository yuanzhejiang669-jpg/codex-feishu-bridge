import { threadScope } from "./thread-policy.mjs";
import { closedPromptResult, isNativePrompt } from "./native-requests.mjs";
import { spawn } from "node:child_process";

export const DEFAULT_MAX_STDERR_BYTES = 1024 * 1024;
import { createNativeJsonl, lineLimit } from "../runtime/native-jsonl.mjs";
export { DEFAULT_MAX_LINE_BYTES, MAX_ALLOWED_LINE_BYTES } from "../runtime/native-jsonl.mjs";

export class AppServerRpcError extends Error {
  constructor(error, method, formatError = defaultErrorText) {
    super(formatError(error, "codex app-server request failed"), { cause: error });
    this.name = "AppServerRpcError";
    this.code = error?.code;
    this.data = error?.data;
    this.method = method;
  }
}

export class AppServerClient {
  constructor({
    tool,
    codexHome,
    workspace,
    cwd = workspace,
    label = "codex-app-server",
    activeChildren = new Map(),
    log = () => {},
    formatError = defaultErrorText,
    terminateProcessTree = () => {},
    spawnProcess = spawn,
    maxStderrBytes = DEFAULT_MAX_STDERR_BYTES,
    maxLineBytes = undefined,
    stopGraceMs = 5000,
    environment = {},
    sandbox,
    disableMcp = false,
    accountAlias = "",
    refreshAccountTokens = null,
  } = {}) {
    if (!tool?.command) throw new Error("Codex app-server command is required");
    this.tool = tool;
    this.codexHome = codexHome;
    this.workspace = workspace;
    this.cwd = cwd;
    this.label = label;
    this.activeChildren = activeChildren;
    this.log = log;
    this.formatError = formatError;
    this.terminateProcessTree = terminateProcessTree;
    this.spawnProcess = spawnProcess;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.maxLineBytes = lineLimit(maxLineBytes ?? process.env.CODEX_FEISHU_APP_SERVER_MAX_LINE_BYTES);
    this.frames = createNativeJsonl("codex", this.maxLineBytes, bytes => {
      this.log("WARN", "app-server emitted non-json line", { bytes });
    });
    this.exitPromise = null;
    this.notifications = [];
    this.notificationWaiters = [];
    this.maxStderrBytes = Math.max(1024, Number(maxStderrBytes) || DEFAULT_MAX_STDERR_BYTES);
    this.stderrBuffer = Buffer.alloc(0);
    this.stopGraceMs = Math.max(0, Number(stopGraceMs) || 0);
    this.stopEscalationTimer = null;
    this.closed = false;
    this.environment = environment;
    this.disableMcp = disableMcp;
    this.restrictApprovals = Boolean(sandbox && sandbox !== "danger-full-access");
    this.restrictedThreads = new Set();
    this.promptHandlers = new Map();
    this.pendingPrompts = new Map();
    this.accountAlias = accountAlias;
    this.refreshAccountTokens = refreshAccountTokens;
  }

  start() {
    const args = [...(this.tool.argsPrefix || []), "app-server", "--listen", "stdio://"];
    this.child = this.spawnProcess(this.tool.command, args, {
      cwd: this.cwd,
      env: {
        ...process.env,
        CODEX_HOME: this.codexHome,
        CODEX_FEISHU_BRIDGE: "1",
        ...this.environment,
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.activeChildren.set(this.child.pid, {
      child: this.child,
      label: `${this.tool.command} ${args.join(" ")}`,
    });
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk) => this.appendStderr(chunk));
    this.child.stdin.on("error", (error) => this.rejectAll(error));
    this.child.on("error", (error) => this.rejectAll(error));
    this.exitPromise = new Promise((resolve) => {
      this.child.once("close", (code, signal) => resolve({ code, signal }));
    });
    this.child.on("close", (code, signal) => {
      this.closed = true;
      this.onStdout(null);
      this.cancelPrompts();
      clearTimeout(this.stopEscalationTimer);
      this.stopEscalationTimer = null;
      this.activeChildren.delete(this.child?.pid);
      const error = new Error(`codex app-server exited (${code ?? signal ?? "unknown"})`);
      this.rejectAll(error);
      for (const waiter of this.notificationWaiters.splice(0)) waiter(null);
    });
    return this;
  }

  onStdout(chunk) {
    if (this.protocolError) return;
    try {
      for (const message of this.frames.read(chunk)) this.handleMessage(message);
    } catch (error) {
      this.protocolError = error;
      this.log("ERROR", error.code === "NATIVE_FRAME_LIMIT" ? "app-server stdout line limit exceeded"
        : "app-server protocol error", { code: error.code, maxLineBytes: this.maxLineBytes });
      this.rejectAll(error);
      for (const waiter of this.notificationWaiters.splice(0)) waiter(null);
      void this.stop();
    }
  }

  handleMessage(message) {
    // Each JSON-RPC direction has its own id space. A simultaneous server
    // approval can have the same id as our still-pending turn/start.
    if (message.id !== undefined && !message.method && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (Object.prototype.hasOwnProperty.call(message, "error")) {
        pending.reject(new AppServerRpcError(message.error, pending.method, this.formatError));
      } else {
        if (pending.method === "initialize") {
          this.nativeCliVersion = /\/(\d+\.\d+\.\d+)(?:\s|$)/.exec(message.result?.userAgent || "")?.[1] || "";
        } else if (["thread/start", "thread/resume", "thread/fork"].includes(pending.method)) {
          const id = message.result?.thread?.id;
          const actual = message.result?.sandbox?.type;
          if (!id || (pending.method === "thread/resume" && pending.threadId && id !== pending.threadId) ||
              (pending.method === "thread/fork" && (id === pending.threadId ||
                (message.result.thread.forkedFromId && message.result.thread.forkedFromId !== pending.threadId)))) {
            pending.reject(Object.assign(new Error("Codex 返回的会话与请求不匹配"), { code: "CODEX_SESSION_MISMATCH" }));
            return;
          }
          // This diagnostic projection is never reused to construct a native request.
          const approval = message.result?.approvalPolicy;
          this.lastPermissionReceipt = {
            sandbox: ["readOnly", "workspaceWrite", "dangerFullAccess", "externalSandbox"].includes(actual) ? actual : "",
            approvalPolicy: ["never", "untrusted", "on-request", "on-failure"].includes(approval) ? approval : "",
            method: pending.method,
          };
          if (pending.sandbox && !actual) {
            pending.reject(Object.assign(new Error("Codex 未确认指定的沙箱权限，未提交输入。"), { code: "NATIVE_POLICY_UNKNOWN" }));
            return;
          }
          if (actual && ((pending.sandbox === "read-only" && actual !== "readOnly") ||
              (pending.sandbox === "workspace-write" && !["workspaceWrite", "readOnly"].includes(actual)))) {
            if (id) this.restrictedThreads.add(id);
            pending.reject(new Error("Codex 返回的沙箱权限超出本次请求，未提交输入"));
            return;
          }
          if (id && actual && actual !== "dangerFullAccess") this.restrictedThreads.add(id);
          if (id && actual === "dangerFullAccess") this.restrictedThreads.delete(id);
          const requested = { "read-only": "readOnly", "workspace-write": "workspaceWrite", "danger-full-access": "dangerFullAccess" }[pending.sandbox];
          const notices = [];
          if (requested && requested !== actual) notices.push("Codex 本轮沙箱为 " + actual + "，沿用原生返回值。");
          if (pending.approvalPolicy && message.result?.approvalPolicy !== pending.approvalPolicy) {
            const returned = message.result?.approvalPolicy;
            // "untrusted" can ask for more confirmations. For incomparable
            // policies do not infer that an unconfirmed change is safe.
            if (!(returned === "untrusted" && ["on-request", "on-failure"].includes(pending.approvalPolicy))) {
              pending.reject(Object.assign(new Error("Codex 未确认指定的审批策略，未提交输入。"), { code: "NATIVE_POLICY_UNKNOWN" }));
              return;
            }
            notices.push("Codex 返回了不同的审批策略，仍按原生请求逐项确认。");
          }
          this.lastThreadPolicy = { id, notice: notices.join(" "), scope: threadScope(message.result) };
          this.lastThreadModel = { id, model: message.result?.model,
            reasoningEffort: message.result?.reasoningEffort, serviceTier: message.result?.serviceTier };
        } else if (pending.method === "thread/unsubscribe" && pending.threadId) {
          this.restrictedThreads.delete(pending.threadId);
        }
        pending.resolve(message.result);
      }
      return;
    }

    if (message.id !== undefined && message.method) {
      this.respondToServerRequest(message);
      return;
    }

    if (message.method) {
      const p = message.params || {};
      if (message.method === "serverRequest/resolved") this.cancelPrompts(p.threadId, p.requestId);
      if (message.method === "turn/completed") this.cancelPrompts(p.threadId, undefined, p.turn?.id);
      if (message.method === "thread/closed") this.cancelPrompts(p.threadId);
      if (this.onThreadNotification) return this.onThreadNotification(message);
      if (this.notificationWaiters.length) {
        const waiter = this.notificationWaiters.shift();
        waiter(message);
      } else {
        this.notifications.push(message);
      }
    }
  }

  // Server requests and client RPCs use independent id spaces. Bind to one
  // active thread, including when several forks share this transport.
  bindRequests(threadId, handler, { questionsOnly = false } = {}) {
    if (!threadId || this.promptHandlers.has(threadId)) throw new Error("Codex 问答通道已占用");
    const binding = { handler, questionsOnly };
    this.promptHandlers.set(threadId, binding);
    return () => {
      if (this.promptHandlers.get(threadId) !== binding) return;
      this.promptHandlers.delete(threadId);
      this.cancelPrompts(threadId);
    };
  }

  // Text answers, including on shared transports, never imply a tool grant.
  // Bind this exception to a single active thread and the one question RPC.
  bindPlanQuestions(threadId, ask) {
    return this.bindRequests(threadId, async ({ params }, signal) => {
      const list = params?.questions;
      if (!Array.isArray(list) || !list.length || signal.aborted ||
          list.some(q => !q?.id || q.isSecret || q.type === "password" || typeof q.question !== "string") ||
          new Set(list.map(q => q.id)).size !== list.length) return null;
      return { answers: await ask(list, signal, params) };
    }, { questionsOnly: true });
  }

  cancelPrompts(threadId, id, turnId) {
    for (const [key, entry] of this.pendingPrompts) {
      if ((threadId && entry.threadId !== threadId) || (id !== undefined && key !== id) ||
          (turnId && entry.turnId && entry.turnId !== turnId)) continue;
      this.pendingPrompts.delete(key);
      entry.abort.abort();
    }
  }

  respondToServerRequest(message) {
    // Plan questions are ordinary revocable server requests. Unlike tool
    // approvals, the dedicated handler can only return text answers.
    if (message.method === "account/chatgptAuthTokens/refresh") {
      void Promise.resolve().then(async () => {
        if (!this.refreshAccountTokens) throw new Error("该进程没有可刷新的独立账号");
        const result = await this.refreshAccountTokens({ ...(message.params || {}), previousToken: this.currentAccountToken || "" });
        this.currentAccountToken = result.accessToken;
        this.write({ id: message.id, result });
      }).catch(() => {
        try { this.write({ id: message.id, error: { code: -32000, message: "账号刷新失败，请在 Bridge 客户端重新登录所选账号" } }); } catch {}
      });
      return;
    }
    const target = message.params?.threadId || message.params?.conversationId;
    const restricted = this.restrictApprovals || (target ? this.restrictedThreads.has(target) : this.restrictedThreads.size > 0);
    const binding = this.promptHandlers.get(target);
    const textOnly = binding?.questionsOnly === true && message.method === "item/tool/requestUserInput";
    if (binding && isNativePrompt(message.method) &&
        (textOnly || (!binding.questionsOnly && !this.denyServerRequests))) {
      const handle = binding.handler;
      if (this.pendingPrompts.has(message.id)) return;
      const abort = new AbortController();
      const entry = { threadId: target, turnId: message.params?.turnId, abort };
      this.pendingPrompts.set(message.id, entry);
      const finish = result => {
        if (this.pendingPrompts.get(message.id) !== entry) return;
        this.pendingPrompts.delete(message.id);
        if (!this.closed) {
          try { this.write({ id: message.id, result: result || closedPromptResult(message.method) }); }
          catch { void this.stop(); }
        }
      };
      void Promise.resolve().then(() => abort.signal.aborted ? null : handle(message, abort.signal)).then(finish, () => finish());
      return;
    }
    if (binding?.questionsOnly || this.denyServerRequests || (restricted && /(?:requestApproval|applyPatchApproval|execCommandApproval)$/.test(message.method))) {
      this.write({ id: message.id, error: { code: -32000, message: "This session cannot grant additional permissions" } });
      return;
    }
    this.write({
      id: message.id,
      result: appServerRequestResult(message.method, this.workspace),
    });
  }

  write(message) {
    if (!this.child || this.closed || this.child.stdin.destroyed) {
      throw new Error("codex app-server is not running");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`, "utf8");
  }

  // A TOML/JSON empty table merges with, rather than erases, inherited
  // servers in Codex 0.179. Resolve the native layers for *this* cwd on
  // each open, without caching config values or putting them in diagnostics.
  async mcpDisabledFor(cwd, timeoutMs) {
    const result = await this.sendRequest("config/read", { includeLayers: false, cwd: cwd || this.cwd }, timeoutMs);
    const servers = result?.config?.mcp_servers ?? {};
    if (!result?.config || typeof result.config !== "object" || Array.isArray(result.config) ||
        typeof servers !== "object" || Array.isArray(servers)) {
      throw Object.assign(new Error("Codex 未返回可验证的 MCP 设置，未打开线程。"), { code: "NATIVE_MCP_POLICY" });
    }
    return Object.fromEntries(Object.keys(servers).map(key => [key, { enabled: false }]));
  }

  request(method, params = undefined, timeoutMs = 60_000) {
    const table = params?.config?.mcp_servers;
    if (["thread/start", "thread/resume", "thread/fork"].includes(method) &&
        (this.disableMcp || (table && !Object.keys(table).length))) {
      return this.mcpDisabledFor(params?.cwd, timeoutMs).then(disabled => this.sendRequest(method, {
        ...params, config: { ...params?.config, mcp_servers: disabled },
      }, timeoutMs));
    }
    return this.sendRequest(method, params, timeoutMs);
  }

  sendRequest(method, params, timeoutMs = 60_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(`codex app-server request timed out: ${method}`);
        error.code = "APP_SERVER_REQUEST_TIMEOUT";
        error.method = method;
        reject(error);
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method, sandbox: params?.sandbox, approvalPolicy: params?.approvalPolicy, threadId: params?.threadId });
      try {
        this.write(params === undefined ? { id, method } : { id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params = undefined) {
    this.write(params === undefined ? { method } : { method, params });
  }

  hasQueuedNotifications() {
    return this.notifications.length > 0;
  }

  nextNotification(timeoutMs = 1000) {
    if (this.notifications.length) return Promise.resolve(this.notifications.shift());
    if (this.protocolError) return Promise.reject(this.protocolError);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const index = this.notificationWaiters.indexOf(waiter);
        if (index >= 0) this.notificationWaiters.splice(index, 1);
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
      const waiter = (message) => {
        clearTimeout(timer);
        resolve(this.protocolError && !message ? Promise.reject(this.protocolError) : message);
      };
      this.notificationWaiters.push(waiter);
    });
  }

  drainNotifications() {
    const drained = this.notifications.length;
    this.notifications.length = 0;
    return drained;
  }

  async stop() {
    this.cancelPrompts();
    this.promptHandlers.clear();
    if (!this.child || this.closed) return;
    try {
      this.child.stdin.end();
    } catch {}
    try {
      this.child.kill("SIGTERM");
    } catch {}
    if (this.closed) return;
    clearTimeout(this.stopEscalationTimer);
    this.stopEscalationTimer = setTimeout(() => {
      this.stopEscalationTimer = null;
      if (!this.closed && this.child?.exitCode == null && this.child?.signalCode == null) this.terminateProcessTree(this.child?.pid, true);
    }, this.stopGraceMs);
    this.stopEscalationTimer.unref?.();
    if (this.exitPromise) {
      let waitTimer = null;
      try {
        await Promise.race([
          this.exitPromise,
          new Promise((resolve) => {
            waitTimer = setTimeout(resolve, this.stopGraceMs + 1000);
            waitTimer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(waitTimer);
      }
    }
  }

  rejectAll(error) {
    this.cancelPrompts();
    this.promptHandlers.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  appendStderr(chunk) {
    const next = Buffer.concat([this.stderrBuffer, Buffer.from(chunk)]);
    this.stderrBuffer = next.length > this.maxStderrBytes
      ? next.subarray(next.length - this.maxStderrBytes)
      : next;
  }

  stderrText() {
    return this.stderrBuffer.toString("utf8");
  }
}

export function appServerRequestResult(method) {
  if (isNativePrompt(method)) return closedPromptResult(method);
  if (method === "item/tool/call") {
    return {
      contentItems: [{ type: "inputText", text: "Dynamic tool calls are not handled by the Feishu bridge client." }],
      success: false,
    };
  }
  return {};
}

function defaultErrorText(value, fallback) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value?.message) return String(value.message);
  return fallback;
}
