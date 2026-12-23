import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import configuration from './configuration.cjs';
import { applyModelSelection } from './model-selection.mjs';
import { terminateProcessTree } from '../runtime/process-runner.mjs';
import { redactSecrets } from '../logging/secret-values.mjs';
import { formatDemotedVisionNotice, mediaMimeType, partitionVisionAttachments, verifiedBinaryFormat } from '../attachments/vision-guard.mjs';
import { binaryEncoder } from '../attachments/native-upload.mjs';
import { attachmentSummary } from '../attachments/delivery.mjs';

export const DEFAULT_MAX_LINE_BYTES = 128 * 1024 * 1024;
export const MAX_ALLOWED_LINE_BYTES = 450 * 1024 * 1024;

function resolveMaxLineBytes(value) {
  const envRaw = process.env.CODEX_FEISHU_ANTIGRAVITY_MAX_LINE_BYTES;
  const parsed = Number(value ?? (envRaw ? Number(envRaw) : DEFAULT_MAX_LINE_BYTES));
  const candidate = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_LINE_BYTES;
  return Math.min(MAX_ALLOWED_LINE_BYTES, Math.max(64 * 1024, Math.floor(candidate)));
}

export function antigravityArguments({ geminiDir, appDataDir = 'antigravity-cli', logFile, additionalDirectories = [], permissionMode = 'default', sideReader = false } = {}) {
  const args = ['acp', '--process-per-session'];
  if (sideReader) args.push('--agent', 'feibridge-reader');
  if (geminiDir) args.push('--gemini-dir', path.resolve(geminiDir));
  if (appDataDir) args.push('--app-data-dir', appDataDir);
  if (logFile) args.push('--log-file', path.resolve(logFile));
  for (const directory of additionalDirectories) if (directory) args.push('--add-dir', path.resolve(directory));
  if (!sideReader && permissionMode === 'always-proceed') args.push('--dangerously-skip-permissions');
  return args;
}

export function antigravityEnvironment(environment, provider = {}) {
  const env = { ...environment };
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_ADC_AUTH']) delete env[name];
  if (provider.mode === 'gemini-api') {
    if (!provider.apiKey) throw new Error('Antigravity Provider API Key 不可用');
    env.GEMINI_API_KEY = provider.apiKey;
    if (provider.baseUrl) env.GOOGLE_GEMINI_BASE_URL = provider.baseUrl;
  }
  return env;
}

function formatAntigravityMediaNotice(files = []) {
  const mediaEntries = files.filter(({ attachment }) => (
    attachment?.path && (attachment.type === 'video' || attachment.type === 'audio')
  ));
  if (!mediaEntries.length) return '';
  const lines = mediaEntries.map(({ attachment }, index) => {
    const filename = attachment.fileName || attachment.name || path.basename(attachment.path);
    const sizeMb = Number(attachment.sizeBytes || 0) > 0
      ? `${(Number(attachment.sizeBytes) / (1024 * 1024)).toFixed(1)} MB`
      : '';
    const meta = [attachment.type, attachment.duration || '', sizeMb].filter(Boolean).join(', ');
    return `${index + 1}. ${filename}: ${attachment.path}${meta ? ` (${meta})` : ''}`;
  });
  return [
    '[本地媒体附件] 下列路径对应已下载的原件。缺少内嵌内容且权限允许时可尝试 read_file。请以实际读取结果为准，不要从路径推测内容。',
    ...lines,
  ].join('\n');
}

export function acpPromptCapabilities(client) {
  const caps = client?.runtime?.agentCapabilities || client?.runtime?.agent_capabilities;
  return caps?.promptCapabilities || caps?.prompt_capabilities || {};
}

export function antigravityContent(text, attachments = [], options = {}) {
  const capabilities = options.promptCapabilities || {};
  const { inlineImages, demotedImages, files, limits } = partitionVisionAttachments(attachments,
    { ...options, engine: 'antigravity', imagesSupported: capabilities.image !== false });
  const modes = new Map();
  const demotedNotice = formatDemotedVisionNotice(demotedImages, limits);
  const mediaNotice = formatAntigravityMediaNotice(files);
  const combinedText = [text, mediaNotice, demotedNotice].filter(Boolean).join('\n\n');
  const content = combinedText ? [{ type: 'text', text: combinedText }] : [];
  const encode = binaryEncoder();
  for (const { attachment, mimeType } of inlineImages) {
    modes.set(attachment, '原生图片');
    content.push({ type: 'image', mimeType, data: encode(attachment) });
  }
  for (const { attachment } of files) {
    const filename = attachment.fileName || attachment.name || path.basename(attachment.path);
    const mimeType = attachment.mimeType || mediaMimeType(attachment.path) || mediaMimeType(filename);
    const binary = verifiedBinaryFormat(attachment);
    if (binary?.kind === 'audio' && capabilities.audio === true) {
      modes.set(attachment, '原生音频');
      content.push({ type: 'audio', mimeType: binary.mimeType, data: encode(attachment) });
      continue;
    }
    if (binary && (binary.mimeType === 'application/pdf' || binary.kind === 'video') &&
        (capabilities.embeddedContext === true || capabilities.embedded_context === true)) {
      const nativeMime = ({ 'video/quicktime': 'video/mov', 'video/x-msvideo': 'video/avi' })[binary.mimeType] || binary.mimeType;
      modes.set(attachment, binary.kind === 'video' ? '原生视频' : '原生文档');
      content.push({ type: 'resource', resource: { uri: pathToFileURL(path.resolve(attachment.path)).href,
        mimeType: nativeMime, blob: encode(attachment) } });
      continue;
    }
    content.push({
      type: 'resource_link',
      uri: pathToFileURL(path.resolve(attachment.path)).href,
      name: filename,
      ...(mimeType ? { mimeType } : {}),
    });
  }
  options.onAttachments?.(attachmentSummary(attachments, modes, options));
  return content.length ? content : [{ type: 'text', text: '(attachment only)' }];
}

export function safeMessage(value, secrets = []) {
  let text = redactSecrets(value);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[redacted]');
  // CLI diagnostics may contain a transport token acquired by the CLI itself.
  return text.replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [redacted]').slice(-3000);
}

export class AntigravityAcpClient {
  constructor({ command, cwd, geminiDir, appDataDir, logFile, provider, environment = process.env,
    additionalDirectories = [], permissionMode = 'default', sideReader = false, spawnProcess = spawn,
    requestTimeoutMs = 60_000, idleTimeoutMs = 60 * 60_000, maxLineBytes = undefined,
    onEvent = () => {}, onPermission = async () => false, onStarted = () => {}, onClosed = () => {} } = {}) {
    Object.assign(this, { command, cwd, geminiDir, appDataDir, logFile, provider, environment, additionalDirectories,
      permissionMode, sideReader, spawnProcess, requestTimeoutMs, idleTimeoutMs, onEvent, onPermission, onStarted, onClosed });
    this.pending = new Map(); this.permissions = new Map(); this.pendingTools = new Set(); this.nextId = 1;
    this.lineChunks = []; this.lineByteLength = 0;
    this.maxLineBytes = resolveMaxLineBytes(maxLineBytes);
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
    clearTimeout(this.idleTimer);
    if (this.idleTimeoutMs > 0 && !this.permissions.size && this.turnActive) {
      this.idleTimer = setTimeout(() => {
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
    this.child = this.spawnProcess(this.command, antigravityArguments(this), {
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
      if (this.lineByteLength > 0 && this.lineByteLength <= this.maxLineBytes) {
        const tail = Buffer.concat(this.lineChunks, this.lineByteLength).toString('utf8').trim();
        if (tail) this.processLine(tail);
      }
      this.lineChunks = []; this.lineByteLength = 0;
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
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) {
        const tail = offset === 0 ? buf : buf.subarray(offset);
        this.lineChunks.push(tail);
        this.lineByteLength += tail.length;
        if (this.lineByteLength > this.maxLineBytes) {
          this.lineChunks = []; this.lineByteLength = 0;
          this.fail(new Error(`Antigravity 单条事件超过上限 (${this.maxLineBytes} bytes)`));
          void this.close();
          return;
        }
        return;
      }
      const segment = buf.subarray(offset, nl);
      offset = nl + 1;
      const totalBytes = this.lineByteLength + segment.length;
      if (totalBytes > this.maxLineBytes) {
        this.lineChunks = []; this.lineByteLength = 0;
        this.fail(new Error(`Antigravity 单条事件超过上限 (${this.maxLineBytes} bytes)`));
        void this.close();
        return;
      }
      if (totalBytes === 0) {
        this.lineChunks = []; this.lineByteLength = 0;
        continue;
      }
      const rawLine = this.lineChunks.length
        ? Buffer.concat([...this.lineChunks, segment], totalBytes)
        : segment;
      this.lineChunks = []; this.lineByteLength = 0;
      const line = rawLine.toString('utf8').trim();
      if (!line) continue;
      this.processLine(line);
    }
  }

  processLine(line) {
    let message;
    try { message = JSON.parse(line); }
    catch { this.onEvent({ type: 'protocol_warning', message: '忽略了一条非 JSON 的 CLI 输出' }); return; }
    this.activity();
    if (message.method) {
      if (message.id != null) void this.handleRequest(message);
      else {
        try { this.handleNotification(message); }
        catch (error) { this.fail(error); void this.close(); }
      }
    } else if (this.pending.has(message.id)) {
      const pending = this.pending.get(message.id); this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) pending.reject(Object.assign(new Error(safeMessage(message.error.message, [this.provider?.apiKey])), { rpcCode: message.error.code, code: 'ANTIGRAVITY_RPC_ERROR' }));
      else pending.resolve(message.result);
    }
  }

  async handleRequest(message) {
    if (message.method !== 'session/request_permission') {
      try { this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Unsupported host method: ${message.method}` } }); } catch {}
      return;
    }
    const params = message.params || {};
    if (this.stopped || this.closed || this.replaying ||
        (params.sessionId && this.sessionId && params.sessionId !== this.sessionId)) {
      try { this.write({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } }); } catch {}
      return;
    }
    if (this.permissionMode === 'always-proceed') {
      const option = (params.options || []).find((item) => item.kind === 'allow_always')
        || (params.options || []).find((item) => item.kind === 'allow_once');
      const outcome = option && !this.stopped ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' };
      try { this.write({ jsonrpc: '2.0', id: message.id, result: { outcome } }); } catch {}
      return;
    }
    let cancel;
    const cancelled = new Promise((resolve) => { cancel = () => resolve(false); });
    this.permissions.set(message.id, cancel); clearTimeout(this.idleTimer);
    let outcome = { outcome: 'cancelled' };
    try {
      const approved = await Promise.race([Promise.resolve().then(() => this.onPermission(params)), cancelled]);
      const kind = approved ? 'allow_once' : 'reject_once';
      const option = (params.options || []).find((item) => item.kind === kind);
      if (option && !this.stopped) outcome = { outcome: 'selected', optionId: option.optionId };
    } catch {}
    finally {
      this.permissions.delete(message.id); this.activity();
      try { this.write({ jsonrpc: '2.0', id: message.id, result: { outcome } }); } catch {}
    }
  }

  handleNotification(message) {
    if (message.method !== 'session/update') return;
    if (this.replaying) this.touchPendingRequests(['session/load', 'session/resume', 'session/fork']);
    const { sessionId, update = {} } = message.params || {};
    if (this.sessionId && sessionId !== this.sessionId) return;
    const type = update.sessionUpdate;
    if (type === 'usage_update') this.runtime.context = { usedTokens: update.used, contextWindow: update.size };
    if (type === 'config_option_update') this.runtime.configOptions = update.configOptions;
    if (type === 'available_commands_update') this.runtime.availableCommands = update.availableCommands;
    if (this.replaying) return;
    if (type === 'tool_call' && update.toolCallId) {
      if (['completed', 'failed', 'cancelled'].includes(update.status)) this.pendingTools.delete(update.toolCallId);
      else this.pendingTools.add(update.toolCallId);
    } else if (type === 'tool_call_update' && update.toolCallId && ['completed', 'failed', 'cancelled'].includes(update.status)) {
      this.pendingTools.delete(update.toolCallId);
    }
    if (type === 'agent_message_chunk' && update.content?.type === 'text') this.text += update.content.text;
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
    this.sessionId = sessionId || '';
    // Session metadata is scoped to this open. Never carry a previous
    // conversation's catalog or current mode across a load or refresh.
    for (const key of ['models', 'configOptions', 'modes']) delete this.runtime[key];
    this.replaying = Boolean(sessionId || forkFrom);
    const openTimeoutMs = Math.max(this.requestTimeoutMs || 60_000, 180_000);
    let result;
    try {
      if (forkFrom) {
        const caps = this.runtime.agentCapabilities || this.runtime.agent_capabilities;
        if (!(caps?.sessionCapabilities || caps?.session_capabilities)?.fork) throw new Error('ACP 不支持分支');
        result = await this.request('session/fork', { sessionId: forkFrom, cwd: this.cwd, mcpServers }, openTimeoutMs);
        if (!result?.sessionId || result.sessionId === forkFrom) throw new Error('未返回独立的临时分支');
      } else if (sessionId) {
        if (this.supportsResume()) {
          try {
            result = await this.request('session/resume', { sessionId, cwd: this.cwd, mcpServers }, openTimeoutMs);
          } catch (error) {
            if (error?.rpcCode === -32601) {
              result = await this.request('session/load', { sessionId, cwd: this.cwd, mcpServers }, openTimeoutMs);
            } else {
              throw error;
            }
          }
        } else {
          result = await this.request('session/load', { sessionId, cwd: this.cwd, mcpServers }, openTimeoutMs);
        }
      } else {
        result = await this.request('session/new', { cwd: this.cwd, mcpServers }, openTimeoutMs);
      }
    } finally { this.replaying = false; }
    if (sessionId && result?.sessionId && result.sessionId !== sessionId) {
      throw new Error('Antigravity 恢复的会话与请求不匹配');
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
      await this.request('session/set_mode', { sessionId: this.sessionId, modeId: mode });
    }
    return {
      ...result,
      sessionId: this.sessionId,
      configOptions: this.runtime.configOptions || result.configOptions,
      models: this.runtime.models || result.models,
    };
  }

  async prompt(content) {
    if (!this.sessionId) throw new Error('Antigravity 原生会话尚未创建');
    if (this.stopped) throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
    this.text = ''; this.turnActive = true; this.activity();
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
      if (this.stopped || result.stopReason === 'cancelled') throw Object.assign(new Error('Antigravity 已停止'), { code: 'USER_STOP' });
      return { ...result, text: this.text, sessionId: this.sessionId, runtime: this.runtime };
    } finally { this.turnActive = false; this.turnPromise = null; clearTimeout(this.idleTimer); }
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
    for (const cancel of this.permissions.values()) cancel();
    clearTimeout(this.idleTimer);
  }

  close() {
    clearTimeout(this.idleTimer);
    this.pendingTools.clear();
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
