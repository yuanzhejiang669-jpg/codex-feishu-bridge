import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
import { spawn } from 'node:child_process';
import path from 'node:path';
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import configuration from './configuration.cjs';
import { checkNativeMcpOff } from './mcp.mjs';
import { applyModelSelection } from './model-selection.mjs';
import { terminateProcessTree } from '../runtime/process-runner.mjs';
import { redactDiagnostics } from '../logging/secret-values.mjs';
import { mediaMimeType, partitionVisionAttachments, verifiedBinaryFormat } from '../attachments/vision-guard.mjs';
import { binaryEncoder, cardReferenceTexts, isOwnerUpload, uniqueUploads } from '../attachments/native-upload.mjs';
import { attachmentSummary } from '../attachments/delivery.mjs';

import { createNativeJsonl, lineLimit } from "../runtime/native-jsonl.mjs";
export { DEFAULT_MAX_LINE_BYTES, MAX_ALLOWED_LINE_BYTES } from "../runtime/native-jsonl.mjs";

export function antigravityArguments({ geminiDir, appDataDir = 'antigravity-cli', logFile, additionalDirectories = [], permissionMode = 'default', sideReader = false, ownerPlanExecution = false } = {}) {
  const args = ['acp', '--process-per-session'];
  if (sideReader) args.push('--agent', 'feibridge-reader');
  if (geminiDir) args.push('--gemini-dir', path.resolve(geminiDir));
  if (appDataDir) args.push('--app-data-dir', appDataDir);
  if (logFile) args.push('--log-file', path.resolve(logFile));
  for (const directory of additionalDirectories) if (directory) args.push('--add-dir', path.resolve(directory));
  // ACP session mode and the process permission switch are independent.
  if (!sideReader && (permissionMode === 'always-proceed' || (permissionMode === 'plan' && ownerPlanExecution === true))) {
    args.push('--dangerously-skip-permissions');
  }
  return args;
}

export function antigravityEnvironment(environment, provider = {}) {
  const env = { ...environment };
  for (const key of Object.keys(env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH'].includes(name)) delete env[key];
  }
  if (provider.mode === 'gemini-api') {
    if (!provider.apiKey) throw new Error('Antigravity Provider API Key 不可用');
    env.GEMINI_API_KEY = provider.apiKey;
    if (provider.baseUrl) env.GOOGLE_GEMINI_BASE_URL = provider.baseUrl;
  }
  return env;
}

export function acpPromptCapabilities(client) {
  const caps = client?.runtime?.agentCapabilities || client?.runtime?.agent_capabilities;
  return caps?.promptCapabilities || caps?.prompt_capabilities || {};
}

export function acpAttachmentOptions(client) {
  return {
    promptCapabilities: acpPromptCapabilities(client),
    version: client?.runtime?.agentInfo?.version ?? client?.runtime?.agent_info?.version,
  };
}

// ACP does not advertise these limits. Local agy 1.6.3, 1.6.4 and 1.6.6 reject the entire
// prompt at 20 MiB + 1 per block or 30 MiB + 1 combined (decoded bytes).
// Keep original order and link only the items that would not fit. Do not
// assume that another version has the same limits, or retry model requests.
const mediaContracts = new Map([
  ['1.6.3', { single: 20 << 20, total: 30 << 20, includePaths: true }],
  ['1.6.4', { single: 20 << 20, total: 30 << 20, includePaths: true }],
  ['1.6.6', { single: 20 << 20, total: 30 << 20, includePaths: true }],
]);

function inlineBudget(contract) {
  let used = 0;
  return bytes => {
    if (!contract) return '';
    if (bytes > contract.single) return `，超出单件直传上限 ${contract.single / (1 << 20)} MiB`;
    if (bytes + used > contract.total) return `，超出合计直传上限 ${contract.total / (1 << 20)} MiB`;
    used += bytes;
    return '';
  };
}

export function antigravityContent(text, attachments = [], options = {}) {
  attachments = uniqueUploads(attachments);
  const capabilities = options.promptCapabilities || {};
  const { inlineImages, demotedImages } = partitionVisionAttachments(attachments,
    { ...options, engine: 'antigravity', imagesSupported: capabilities.image === true });
  const modes = new Map();
  const content = text ? [{ type: 'text', text }] : [];
  for (const body of cardReferenceTexts(options.cardReferences, attachments)) content.push({ type: 'text', text: body });
  const encode = binaryEncoder();
  const pictures = new Map(inlineImages.map(item => [item.attachment, item]));
  const contract = mediaContracts.get(options.version);
  const reserve = inlineBudget(contract);
  const inlinePaths = [];
  for (const attachment of attachments) {
    if (!attachment?.path) continue;
    const picture = pictures.get(attachment);
    const filename = attachment.fileName || attachment.name || path.basename(attachment.path);
    const uri = pathToFileURL(path.resolve(attachment.path)).href;
    const binary = picture ? null : verifiedBinaryFormat(attachment);
    const audio = binary?.kind === 'audio' && capabilities.audio === true;
    const embedded = binary && (binary.mimeType === 'application/pdf' || binary.kind === 'video') &&
      (capabilities.embeddedContext === true || capabilities.embedded_context === true);
    const reason = picture || audio || embedded ? reserve(picture?.size ?? statSync(attachment.path).size) : '';
    if (!reason && picture) {
      modes.set(attachment, '原生图片');
      content.push({ type: 'image', mimeType: picture.mimeType, data: encode(attachment) });
    } else if (!reason && audio) {
      modes.set(attachment, '原生音频');
      content.push({ type: 'audio', mimeType: binary.mimeType, data: encode(attachment) });
    } else if (!reason && embedded) {
      const mimeType = ({ 'video/quicktime': 'video/mov', 'video/x-msvideo': 'video/avi' })[binary.mimeType] || binary.mimeType;
      modes.set(attachment, binary.kind === 'video' ? '原生视频' : '原生文档');
      content.push({ type: 'resource', resource: { uri, mimeType, blob: encode(attachment) } });
    } else {
      const mimeType = picture?.mimeType || binary?.mimeType || attachment.mimeType || mediaMimeType(attachment.path) || mediaMimeType(filename);
      modes.set(attachment, '原生引用，ACP 传路径' + reason);
      content.push({ type: 'resource_link', uri, name: filename, ...(mimeType ? { mimeType } : {}) });
      continue;
    }
    // Measured versions omit editable paths from image/audio and strip the
    // embedded resource URI on the model request. Links keep their own
    // path. Keep the command first and never duplicate the file content.
    if (contract?.includePaths && isOwnerUpload(attachment)) inlinePaths.push(attachment.path);
  }
  if (inlinePaths.length) content.push({ type: 'text', text: JSON.stringify({ attachmentPaths: inlinePaths }) });
  options.onAttachments?.(attachmentSummary(attachments, modes, { ...options, demotedImages }));
  return content.length ? content : [{ type: 'text', text: '(attachment only)' }];
}

export function safeMessage(value, secrets = []) {
  let text = redactDiagnostics(value);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[redacted]');
  // CLI diagnostics may contain a transport token acquired by the CLI itself.
  return text.replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [redacted]').slice(-3000);
}

// Antigravity 1.6.3 checkpoints the parent SQLite WAL during session/fork.
// Two workers cloning the same trajectory can return TRAJ_STORAGE_V1_BUSY.
// Protect only that RPC, not initialization, model selection or prompting.
const forkTails = new Map();
async function forkWhenAvailable(client, sessionId, send) {
  const root = path.resolve(client.geminiDir || '.', client.appDataDir || 'antigravity-cli');
  const key = JSON.stringify([process.platform === 'win32' ? root.toLowerCase() : root, sessionId]);
  const previous = forkTails.get(key);
  const stopped = () => { throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' }); };
  const invoke = () => client.closed || client.stopped || client.closeTimer ? stopped() : send();
  const result = previous ? previous.then(invoke) : invoke();
  const release = () => { if (forkTails.get(key) === tail) forkTails.delete(key); };
  // Cancellation can return immediately but must never let the next waiter
  // jump ahead of the still-running clone. Neither success nor error retries.
  const tail = result.then(release, release);
  forkTails.set(key, tail);
  return previous ? Promise.race([result, client.closedPromise.then(stopped)]) : result;
}

export class AntigravityAcpClient {
  constructor({ command, cwd, geminiDir, appDataDir, logFile, provider, environment = process.env,
    additionalDirectories = [], permissionMode = 'default', sideReader = false, ownerPlanExecution = false, spawnProcess = spawn,
    disableMcp = false, totalTimeoutMs = 0, requestTimeoutMs = 60_000, idleTimeoutMs = 0, maxLineBytes = undefined,
    onEvent = () => {}, onPermission = async () => false, onStarted = () => {}, onClosed = () => {} } = {}) {
    Object.assign(this, { command, cwd, geminiDir, appDataDir, logFile, provider, environment, additionalDirectories,
      permissionMode, sideReader, ownerPlanExecution, spawnProcess, disableMcp, totalTimeoutMs, requestTimeoutMs, idleTimeoutMs, onEvent, onPermission, onStarted, onClosed });
    this.pending = new Map(); this.permissions = new Map(); this.pendingTools = new Set(); this.pendingQuestions = new Set(); this.nextId = 1;
    this.maxLineBytes = lineLimit(maxLineBytes ?? process.env.CODEX_FEISHU_ANTIGRAVITY_MAX_LINE_BYTES);
    this.frames = createNativeJsonl("antigravity", this.maxLineBytes, bytes =>
      this.onEvent({ type: 'protocol_warning', bytes, message: 'CLI 返回了非协议诊断行' }));
    this.stderr = ''; this.closed = false; this.stopped = false;
    this.replaying = false; this.sessionId = ''; this.text = ''; this.runtime = {};
    this.closedPromise = new Promise((resolve) => { this.resolveClosed = resolve; });
  }

  write(message) {
    if (!this.child?.stdin?.writable || this.closed) throw new Error('Antigravity 控制通道已关闭');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    if (this.closed) return Promise.reject(new Error('Antigravity 已退出'));
    if (method === 'session/fork' && params?.sessionId) {
      return forkWhenAvailable(this, params.sessionId, () => this.sendRequest(method, params, timeoutMs));
    }
    return this.sendRequest(method, params, timeoutMs);
  }

  sendRequest(method, params, timeoutMs) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const armTimer = () => (timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`Antigravity ${method} 等待响应超时`), { code: 'ANTIGRAVITY_TIMEOUT' }));
      }, timeoutMs) : null);
      const timer = armTimer();
      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer, method, timeoutMs, armTimer });
      try { this.write({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  touchPendingRequests(methodFilter = null) {
    for (const pending of this.pending.values()) {
      if (methodFilter && !methodFilter.includes(pending.method)) continue;
      if (!(pending.timeoutMs > 0) || !pending.armTimer) continue;
      clearTimeout(pending.timer);
      pending.timer = pending.armTimer();
      pending.timer?.unref?.();
    }
  }

  activity() {
    cancelTimeout(this.idleTimer);
    if (this.idleTimeoutMs > 0 && !this.permissions.size && this.turnActive) {
      this.idleTimer = scheduleTimeout(() => {
        this.timeoutError = Object.assign(new Error('Antigravity 长时间没有返回进展'), { code: 'ANTIGRAVITY_TIMEOUT' });
        this.close();
      }, this.idleTimeoutMs);
      this.idleTimer.unref?.();
    }
  }

  async initialize() {
    if (this.initialized) return this.runtime;
    if (this.stopped) throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
    this.appDataDir = configuration.prepareNativeProfile(this.geminiDir, this.provider, {
      officialAppDataDir: this.appDataDir,
    });
    if (this.disableMcp) checkNativeMcpOff(this);
    const args = antigravityArguments(this);
    this.skipPermissionsArg = args.includes('--dangerously-skip-permissions');
    this.child = this.spawnProcess(this.command, args, {
      cwd: this.cwd, env: antigravityEnvironment(this.environment, this.provider),
      ...(process.platform !== 'win32' ? { detached: true } : {}),
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.onStarted(this.child);
    this.child.stdin.on('error', (error) => this.fail(error));
    this.child.stdout.on('data', (chunk) => this.read(chunk));
    this.child.stderr.on('data', (chunk) => { this.stderr = safeMessage(this.stderr + chunk, [this.provider?.apiKey]); });
    this.child.once('error', (error) => this.fail(error));
    this.child.once('close', (code, signal) => {
      this.closed = true;
      this.read(null);
      this.fail(this.timeoutError || Object.assign(new Error(this.stopped ? 'Antigravity 已停止' : safeMessage(this.stderr) || `Antigravity 退出 (${code ?? signal})`), { code: this.stopped ? 'USER_STOP' : 'ANTIGRAVITY_EXIT' }));
      this.onClosed(this.child);
      clearTimeout(this.closeTimer); this.resolveClosed();
    });
    const result = await this.request('initialize', {
      protocolVersion: 1, clientInfo: { name: 'Codex Feishu Bridge', version: '1.0.0' },
      // Antigravity executes its own filesystem and terminal tools. No host-side imitation.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    this.initialized = true;
    this.runtime = { ...result };
    return result;
  }

  read(chunk) {
    if (this.protocolError) return;
    try {
      for (const message of this.frames.read(chunk)) this.processMessage(message);
    } catch (error) {
      this.protocolError = error;
      this.fail(error);
      if (!this.closed) void this.close();
    }
  }

  processMessage(message) {
    this.activity();
    if (message.method) {
      if (message.id != null) void this.handleRequest(message);
      else {
        try { this.handleNotification(message); }
        catch (error) { this.fail(error); void this.close(); }
      }
    } else if (this.pending.has(message.id)) {
      const pending = this.pending.get(message.id); this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) {
        const text = safeMessage(message.error.message, [this.provider?.apiKey]);
        const forkFailure = pending.method === 'session/fork' && /TRAJ_STORAGE_V1_BUSY|failed to fork trajectory/i.test(text);
        pending.reject(Object.assign(new Error(text), {
          rpcCode: message.error.code, code: forkFailure ? 'ANTIGRAVITY_FORK_FAILED' : 'ANTIGRAVITY_RPC_ERROR',
        }));
      } else pending.resolve(message.result);
    }
  }

  async handleRequest(message) {
    if (message.method !== 'session/request_permission') {
      try { this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Unsupported host method: ${message.method}` } }); } catch {}
      return;
    }
    const params = message.params || {};
    if (this.stopped || this.closed || this.replaying || !this.sessionId || params.sessionId !== this.sessionId) {
      try { this.write({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } }); } catch {}
      return;
    }
    // ACP only asks for decisions still pending after native policy.
    // Never enlarge a one-shot request into allow_always.
    if (this.permissions.has(message.id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const cancelled = new Promise(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }));
    this.permissions.set(message.id, () => controller.abort());
    cancelTimeout(this.idleTimer);
    let outcome = { outcome: 'cancelled' };
    try {
      const options = Array.isArray(params.options) ? params.options : [];
      const unique = kind => {
        const offered = options.filter(item => item?.kind === kind);
        const id = offered[0]?.optionId;
        return offered.length === 1 && typeof id === 'string' && id && options.filter(o => o?.optionId === id).length === 1 ? id : '';
      };
      const once = unique('allow_once');
      if (!once) this.onEvent({ type: 'permission_unavailable', sessionId: this.sessionId });
      const approved = Boolean(once) && await Promise.race([
        Promise.resolve().then(() => !signal.aborted && this.onPermission({ ...params, signal })), cancelled,
      ]);
      const optionId = approved === true ? once : unique('reject_once');
      if (optionId && !signal.aborted && !this.stopped && !this.closed && this.sessionId === params.sessionId) {
        outcome = { outcome: 'selected', optionId };
      }
    } catch {}
    finally {
      this.permissions.delete(message.id); this.activity();
      try { this.write({ jsonrpc: '2.0', id: message.id, result: { outcome } }); } catch {}
    }
  }

  handleNotification(message) {
    if (message.method === '$/cancel_request') {
      // Only the originating ACP connection may revoke this request. The
      // AbortSignal also retires its Feishu approval ticket immediately.
      this.permissions.get(message.params?.requestId)?.();
      return;
    }
    if (message.method !== 'session/update') return;
    if (this.replaying) this.touchPendingRequests(['session/load', 'session/resume', 'session/fork']);
    const { sessionId, update = {} } = message.params || {};
    if (this.sessionId && sessionId !== this.sessionId) return;
    const type = update.sessionUpdate;
    if (type === 'usage_update') this.runtime.context = { usedTokens: update.used, contextWindow: update.size };
    if (type === 'config_option_update' && Array.isArray(update.configOptions)) this.runtime.configOptions = update.configOptions;
    if (type === 'current_mode_update' && typeof update.currentModeId === 'string') {
      this.runtime.modes = { ...this.runtime.modes, currentModeId: update.currentModeId };
    }
    if (type === 'available_commands_update') this.runtime.availableCommands = update.availableCommands;
    if (this.replaying) return;
    if ((type === 'tool_call' || type === 'tool_call_update') && update.toolCallId) {
      const id = update.toolCallId;
      if (['completed', 'failed', 'cancelled', 'canceled'].includes(update.status)) {
        this.pendingTools.delete(id);
        this.pendingQuestions.delete(id);
      } else {
        if (type === 'tool_call') this.pendingTools.add(id);
        // agy 1.6.3 sends a pending ask_question and ends this exchange.
        // Only the native tool event counts. Never interpret answer text or
        // an unrelated tool's pending state as a host question.
        if (update.name === 'ask_question' && update.status === 'pending') {
          this.pendingTools.add(id);
          this.pendingQuestions.add(id);
        }
      }
    }
    if (type === 'agent_message_chunk' && update.content?.type === 'text') {
      this.text += update.content.text;
      if (update.content.text) this.usageAfterText = false;
    } else if (type === 'usage_update' && this.turnActive && this.text) {
      this.usageAfterText = true;
    }
    this.onEvent({ type, update, sessionId });
  }

  hasPendingTools() {
    return this.pendingTools.size > 0;
  }

  supportsResume() {
    const caps = this.runtime?.agentCapabilities || this.runtime?.agent_capabilities || {};
    const sessionCaps = caps.sessionCapabilities || caps.session_capabilities || {};
    return Boolean(sessionCaps && Object.prototype.hasOwnProperty.call(sessionCaps, 'resume'));
  }

  async openSession({ sessionId, forkFrom, mcpServers = [], model, effort, mode } = {}, refresh = true) {
    await this.initialize();
    if (sessionId && forkFrom) throw new Error('不能同时恢复和派生会话');
    if (this.stopped) throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
    this.pendingQuestions.clear();
    this.sessionId = sessionId || '';
    // Session metadata is scoped to this open. Never carry a previous
    // conversation's catalog or current mode across a load or refresh.
    for (const key of ['models', 'configOptions', 'modes', 'selection', 'availableCommands', 'context']) delete this.runtime[key];
    this.replaying = true;
    const params = { cwd: this.cwd, mcpServers };
    const openTimeoutMs = Math.max(this.requestTimeoutMs || 60_000, 180_000);
    let result;
    try {
      if (forkFrom) {
        const caps = this.runtime.agentCapabilities || this.runtime.agent_capabilities;
        if (!(caps?.sessionCapabilities || caps?.session_capabilities)?.fork) throw new Error('ACP 不支持分支');
        result = await this.request('session/fork', { sessionId: forkFrom, ...params }, openTimeoutMs);
      } else if (sessionId) {
        if (this.supportsResume()) {
          try {
            result = await this.request('session/resume', { sessionId, ...params }, openTimeoutMs);
          } catch (error) {
            if (error?.rpcCode === -32601) {
              result = await this.request('session/load', { sessionId, ...params }, openTimeoutMs);
            } else {
              throw error;
            }
          }
        } else {
          result = await this.request('session/load', { sessionId, ...params }, openTimeoutMs);
        }
      } else {
        result = await this.request('session/new', params, openTimeoutMs);
      }
    } finally { this.replaying = false; }
    if (!result || typeof result !== 'object' || (forkFrom && (!result.sessionId || result.sessionId === forkFrom))) {
      throw Object.assign(new Error('Antigravity 未确认独立会话，未提交本轮输入。'), { code: 'ANTIGRAVITY_SESSION_MISMATCH' });
    }
    if (sessionId && result?.sessionId && result.sessionId !== sessionId) {
      throw Object.assign(new Error('Antigravity 恢复的会话与请求不匹配'), { code: 'ANTIGRAVITY_SESSION_MISMATCH' });
    }
    this.sessionId = result?.sessionId || sessionId;
    if (!this.sessionId) throw new Error('Antigravity 未返回会话标识');
    if (this.stopped) throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
    this.runtime = { ...this.runtime, ...result };
    try {
      await applyModelSelection(this, model, effort);
    } catch (error) {
      const caps = this.runtime.agentCapabilities || this.runtime.agent_capabilities;
      if (!refresh || error?.code !== 'ANTIGRAVITY_MODEL_CATALOG' || this.stopped || this.closed ||
          this.turnActive || !(this.supportsResume() || caps?.loadSession || caps?.load_session)) throw error;
      // An empty catalog plus "Unknown model ID" can follow a failed model
      // list fetch. Reopen just this session once. Never repeat new/fork or
      // user input, and do not replace the configured model or account.
      this.onEvent({ type: 'model_catalog_refresh', sessionId: this.sessionId });
      return this.openSession({ sessionId: this.sessionId, mcpServers, model, effort, mode }, false);
    }
    if (mode && mode !== 'always-proceed' && String(this.runtime.modes?.currentModeId || '').trim() !== mode) {
      const previous = this.runtime.modes;
      const previousOptions = this.runtime.configOptions;
      const result = await this.request('session/set_mode', { sessionId: this.sessionId, modeId: mode });
      const reported = result?.modes?.currentModeId ?? result?.currentModeId ??
        (previous !== this.runtime.modes ? this.runtime.modes?.currentModeId : undefined);
      const options = result?.configOptions ?? (previousOptions !== this.runtime.configOptions ? this.runtime.configOptions : null);
      const configured = Array.isArray(options) ? options.find(o => o.id === 'mode' || o.category === 'mode')?.currentValue : undefined;
      if ([configured, reported].some(value => value != null && value !== mode)) {
        throw Object.assign(new Error('Antigravity 返回的权限模式与选择不一致，尚未提交输入。'), { code: 'ANTIGRAVITY_MODE_MISMATCH' });
      }
      if (reported || configured) this.runtime.modes = { ...this.runtime.modes, currentModeId: reported || configured };
    }
    return {
      ...result,
      sessionId: this.sessionId,
      modes: this.runtime.modes || result.modes,
      configOptions: this.runtime.configOptions || result.configOptions,
      models: this.runtime.models || result.models,
    };
  }

  async prompt(content) {
    if (!this.sessionId) throw new Error('Antigravity 原生会话尚未创建');
    if (this.stopped) throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
    this.text = ''; this.usageAfterText = false; this.turnActive = true; this.activity();
    if (this.totalTimeoutMs > 0) {
      this.totalTimer = scheduleTimeout(() => {
        this.timeoutError = Object.assign(new Error('Antigravity 超过配置的总运行时限。'), { code: 'ANTIGRAVITY_TOTAL_TIMEOUT' });
        this.interrupt();
        this.fail(this.timeoutError);
        void this.close();
      }, this.totalTimeoutMs);
      this.totalTimer.unref?.();
    }
    this.turnPromise = this.request('session/prompt', { sessionId: this.sessionId, prompt: content }, 0);
    try {
      // Native steering: a session/prompt sent while a turn runs joins that turn. agy answers the
      // earlier request right away and the newest request carries the rest of the turn, so follow
      // the hand-over until the request that is current when it settles has finished.
      let result;
      for (;;) {
        const awaited = this.turnPromise;
        try { result = await awaited; } catch (error) {
          if (awaited !== this.turnPromise && !this.stopped) continue;
          throw error;
        }
        if (awaited === this.turnPromise || this.stopped) break;
      }
      if (!this.stopped && (typeof result?.stopReason !== 'string' || !result.stopReason ||
          (result.sessionId && result.sessionId !== this.sessionId))) {
        throw Object.assign(new Error('Antigravity 未返回匹配的结束回执。请核对原会话，避免重复提交。'), { code: 'NATIVE_ACK_UNKNOWN' });
      }
      if (this.stopped || result.stopReason === 'cancelled') throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
      const unknownStop = !['end_turn', 'max_tokens', 'max_turn_requests', 'refusal'].includes(result.stopReason);
      const awaitingAnswer = result.stopReason === 'end_turn' && this.pendingQuestions.size > 0;
      return { ...result, ...(unknownStop && { unconfirmedStop: true }), awaitingAnswer,
        text: this.text, usageAfterText: this.usageAfterText, sessionId: this.sessionId, runtime: this.runtime };
    } finally { this.turnActive = false; this.turnPromise = null; cancelTimeout(this.idleTimer); cancelTimeout(this.totalTimer); }
  }

  canSteer() {
    return Boolean(this.turnActive && this.turnPromise && this.sessionId && !this.stopped && !this.closed);
  }

  steer(content) {
    if (!this.canSteer()) {
      throw Object.assign(new Error('Antigravity 当前没有可追加指令的运行中回合'), { code: 'ANTIGRAVITY_NO_ACTIVE_TURN' });
    }
    const previous = this.turnPromise;
    const tracked = this.request('session/prompt', { sessionId: this.sessionId, prompt: content }, 0)
      .catch((error) => {
        // A rejected steer must not take the running turn down with it.
        if (this.turnPromise === tracked) this.turnPromise = previous;
        throw error;
      });
    tracked.catch(() => {});
    this.turnPromise = tracked;
    this.activity();
    return tracked;
  }

  interrupt() {
    this.stopped = true;
    for (const cancel of this.permissions.values()) cancel();
    if (this.sessionId) {
      try { this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }); } catch {}
    } else { this.fail(Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' })); void this.close(); }
  }

  fail(error) {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.pendingTools.clear();
    this.pendingQuestions.clear();
    for (const cancel of this.permissions.values()) cancel();
    cancelTimeout(this.idleTimer);
  }

  close() {
    cancelTimeout(this.totalTimer);
    cancelTimeout(this.idleTimer);
    this.pendingTools.clear();
    this.pendingQuestions.clear();
    for (const cancel of this.permissions.values()) cancel();
    if (!this.child) { this.closed = true; this.resolveClosed(); return this.closedPromise; }
    this.child?.stdin?.end();
    if (!this.closed && !this.closeTimer) {
      const child = this.child;
      this.closeTimer = setTimeout(() => {
        if (this.closed) return;
        if (child.pid && this.spawnProcess === spawn) terminateProcessTree(child.pid, true);
        else child.kill('SIGKILL');
      }, 2000);
      this.closeTimer.unref?.();
    }
    return this.closedPromise;
  }
}
