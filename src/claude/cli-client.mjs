import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
import { redactDiagnostics } from '../logging/secret-values.mjs';
import claudeDefaults from './defaults.cjs';
import { claudeLimitCode } from '../runtime/native-outcome.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import { hasNativeFileMentions } from './file-mentions.mjs';
import { terminateProcessTree } from '../runtime/process-runner.mjs';

import { createNativeJsonl, lineLimit } from "../runtime/native-jsonl.mjs";
export { DEFAULT_MAX_LINE_BYTES, MAX_ALLOWED_LINE_BYTES } from "../runtime/native-jsonl.mjs";

function extractUsageInputTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const total = Number(usage.input_tokens || 0)
    + Number(usage.cache_creation_input_tokens || 0)
    + Number(usage.cache_read_input_tokens || 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}

// Zero means leave Claude's own API timeout policy intact.
export const DEFAULT_CLAUDE_API_TIMEOUT_MS = 0;
export const DEFAULT_CLAUDE_UPSTREAM_NOTICE_MS = 3 * 60_000;

export function claudeEnvironment(environment, { home, provider, toolHome = home, apiTimeoutMs = DEFAULT_CLAUDE_API_TIMEOUT_MS }) {
  const env = { ...environment };
  for (const key of Object.keys(env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (name === 'ANTHROPIC_MODEL') continue; // CLI preference, never a credential or a routing key.
    if (/^(ANTHROPIC_|CLAUDE_PROVIDER_|CLAUDE_ACCOUNT_)/i.test(key)
        || ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
          'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CONFIG_DIR'].includes(name)) delete env[key];
  }
  const resolvedApiTimeoutMs = Number(apiTimeoutMs);
  if (Number.isFinite(resolvedApiTimeoutMs) && resolvedApiTimeoutMs > 0) {
    env.API_TIMEOUT_MS ??= String(Math.round(resolvedApiTimeoutMs));
  }
  if (provider?.authMode === 'official') {
    const authHome = String(provider.authHome || '').trim();
    const nativeLogin = provider.credentialSource === 'browser' && authHome && !path.relative(home, authHome);
    const oauthToken = nativeLogin ? '' : String(provider.oauthToken || '').trim();
    if (!oauthToken && !authHome) throw new Error('Claude 官方账号凭据不可用，请重新登录');
    // Keep CLAUDE_CONFIG_DIR on the session home when oauthToken is available so shared sessions stay intact across account switches.
    env.CLAUDE_CONFIG_DIR = oauthToken ? home : authHome;
    env.CFB_CLAUDE_BOT_HOME = toolHome;
    if (oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = oauthToken;
    env.PYTHONUTF8 ??= '1';
    env.PYTHONIOENCODING ??= 'utf-8';
    return env;
  }
  if (!provider?.apiKey) throw new Error('Claude Provider API Key 不可用');
  env.CLAUDE_CONFIG_DIR = home;
  env.CFB_CLAUDE_BOT_HOME = toolHome;
  env.ANTHROPIC_BASE_URL = String(provider.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, '');
  env[provider.auth === 'x-api-key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = provider.apiKey;
  env.PYTHONUTF8 ??= '1';
  env.PYTHONIOENCODING ??= 'utf-8';
  return env;
}

export function normalizeClaudeModelCapabilities(models = []) {
  const map = {};
  const list = [];
  const seen = new Set();
  const pushModel = (id) => {
    const clean = String(id || '').trim();
    if (!clean || clean === 'default' || seen.has(clean)) return;
    seen.add(clean);
    list.push(clean);
  };
  for (const item of Array.isArray(models) ? models : []) {
    if (!item || typeof item !== 'object') continue;
    const value = String(item.value || '').trim();
    const resolvedModel = String(item.resolvedModel || '').trim();
    const supportedEffortLevels = Array.isArray(item.supportedEffortLevels)
      ? item.supportedEffortLevels.map((e) => String(e || '').trim().toLowerCase()).filter(claudeDefaults.effortToken)
      : [];
    const cap = {
      value,
      resolvedModel,
      displayName: String(item.displayName || value || resolvedModel).trim(),
      description: String(item.description || '').trim(),
      supportsEffort: item.supportsEffort !== false,
      supportedEffortLevels: item.supportsEffort === false ? [] : [...new Set(supportedEffortLevels)],
      supportsAdaptiveThinking: item.supportsAdaptiveThinking === true,
      supportsThinkingOff: item.supportsThinkingOff === true,
      supportsFastMode: item.supportsFastMode === true,
      supportsAutoMode: item.supportsAutoMode === true,
    };
    if (resolvedModel) {
      map[resolvedModel] = cap;
      pushModel(resolvedModel);
    }
    if (value && value !== 'default') {
      map[value] = cap;
      pushModel(value);
    }
    if (value === 'default' && !map.default) {
      map.default = cap;
    }
  }
  return { models: list, modelCapabilities: map };
}

export function lookupClaudeModelCapability(modelId, modelCapabilities = {}) {
  const target = String(modelId || '').trim();
  if (!target || !modelCapabilities || typeof modelCapabilities !== 'object') return null;
  if (Object.hasOwn(modelCapabilities, target)) return modelCapabilities[target];
  const lower = target.toLowerCase();
  for (const [key, cap] of Object.entries(modelCapabilities)) {
    if (key.toLowerCase() === lower) return cap;
  }
  // A family substring or the default model cannot vouch for a custom id.
  return null;
}

export function launchArguments(command, prefix = [], args = []) {
  const argv = [...prefix, ...args];
  if (/^(?:cmd|cmd\.exe)$/iu.test(path.win32.basename(command)) &&
      argv.some(value => /[%!&|<>^\r\n\0]/u.test(value))) {
    throw new Error('当前批处理入口无法原样传递参数，请选择原生 Claude 程序。');
  }
  return argv;
}

export async function probeClaudeCapabilities({
  command,
  argsPrefix = [],
  cwd,
  home,
  provider,
  environment = process.env,
  spawnProcess = spawn,
  timeoutMs = 15_000,
} = {}) {
  if (!command) throw new Error('Claude CLI 路径未配置');
  const env = claudeEnvironment(environment, { home, provider, toolHome: home });
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--no-session-persistence',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  ];
  return new Promise((resolve, reject) => {
    const child = spawnProcess(command, launchArguments(command, argsPrefix, args), {
      cwd: cwd || os.tmpdir(),
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const requestId = `cap-${crypto.randomUUID()}`;
    let settled = false;
    let exited = false;
    let stderr = '';
    const secrets = [provider?.apiKey, provider?.oauthToken].filter(Boolean);
    const redact = (value) => secrets.reduce((acc, s) => acc.replaceAll(s, '[redacted]'), redactDiagnostics(value));
    const finalize = (error, result) => {
      if (error) reject(error);
      else resolve(result);
    };
    const cleanupAndResolve = (error, result) => {
      clearTimeout(timer);
      try { rl.close(); } catch {}
      try { child.stdin?.end?.(); } catch {}
      if (exited || spawnProcess !== spawn) {
        try { child.kill?.(); } catch {}
        finalize(error, result);
        return;
      }
      // The probe owns its working directory on Windows. Wait for exit
      // before handing control back to a caller that can release that dir.
      // Only signal this process handle. No user turn was started.
      const reap = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, 300);
      reap.unref?.();
      const released = () => {
        clearTimeout(reap);
        child.off('exit', released);
        child.off('close', released);
        finalize(error, result);
      };
      child.once('exit', released);
      child.once('close', released);
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      cleanupAndResolve(error, result);
    };
    const timer = setTimeout(() => {
      finish(new Error(`Claude CLI 实时能力探测超时（${Math.round(timeoutMs / 1000)}s）`));
    }, Math.max(2000, Number(timeoutMs) || 15_000));
    timer.unref?.();

    child.stdin?.on?.('error', () => finish(new Error('Claude CLI 能力探测输入通道已关闭')));
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4096);
    });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }
      if (msg?.type !== 'control_response' || msg.response?.request_id !== requestId) return;
      const resp = msg.response || {};
      if (resp.subtype !== 'success') {
        finish(new Error(redact(resp.error || 'Claude CLI initialize 返回失败')));
        return;
      }
      const payload = resp.response || {};
      const { models, modelCapabilities } = normalizeClaudeModelCapabilities(payload.models || []);
      finish(null, {
        models,
        rawModels: Array.isArray(payload.models) ? payload.models : [],
        modelCapabilities,
        account: payload.account || null,
        claudeCodeVersion: String(payload.claude_code_version || ''),
        fastModeState: String(payload.fast_mode_state || ''),
        capabilities: Array.isArray(payload.capabilities) ? payload.capabilities : [],
        observedAt: new Date().toISOString(),
      });
    });
    child.once('error', (error) => {
      exited = true;
      finish(new Error(redact(error?.message || '无法启动 Claude CLI')));
    });
    child.once('close', (code) => {
      exited = true;
      if (!settled) {
        finish(new Error(redact(stderr.trim() || `Claude CLI 能力探测异常退出（code ${code}）`)));
      }
    });
    try {
      child.stdin.write(`${JSON.stringify({
        type: 'control_request',
        request_id: requestId,
        request: { subtype: 'initialize' },
      })}\n`);
    } catch (error) {
      finish(new Error(redact(error?.message || '无法向 Claude CLI 发送 initialize 请求')));
    }
  });
}

export function claudeArguments({ sessionId, resume, forkFrom = '', model, effort = '', permissionMode = '',
  mcpConfigs = [], disableMcp = false, allowedTools = [], tools, additionalDirectories = [], persistSession = true }) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId || '')) throw new Error('Claude session ID 无效');
  if (model && !claudeDefaults.validModel(model)) throw new Error('Claude 模型无效');
  if (effort && !claudeDefaults.effortToken(effort)) throw new Error('Claude 思考强度无效');
  if (!claudeDefaults.CLAUDE_PERMISSION_MODES.has(permissionMode)) throw new Error('Claude 权限模式无效');
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--permission-prompt-tool', 'stdio', ...(permissionMode ? ['--permission-mode', permissionMode] : []),
    ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), resume ? '--resume' : '--session-id', sessionId];
  if (forkFrom) {
    if (resume || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(forkFrom) || forkFrom === sessionId) {
      throw new Error('Claude 分支源无效');
    }
    args.push('--resume', forkFrom, '--fork-session');
  }
  if (permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  if (!persistSession) args.push('--no-session-persistence');
  if (allowedTools.length) args.push('--allowedTools', allowedTools.join(','));
  if (tools !== undefined) args.push('--tools', tools);
  if (additionalDirectories.length) args.push('--add-dir', ...additionalDirectories);
  if (disableMcp) args.push('--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}');
  else if (mcpConfigs.length) args.push('--mcp-config', ...mcpConfigs);
  return args;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).map((item) => item.text || `[${item.type || 'content'}]`).join('\n');
}

function apiRetryEvent(message) {
  const error = message.error || {};
  const text = typeof error === 'string' ? error : String(error.message || JSON.stringify(error));
  const status = Number(message.api_error_status || message.error_status || message.status_code || message.statusCode || error.status || error.status_code
    || text.match(/(?:API Error:|HTTP|"status"\s*:)\s*(\d{3})/i)?.[1]) || null;
  const retry = message.subtype === 'api_retry' || message.willRetry === true || message.will_retry === true ||
    (message.willRetry !== false && message.will_retry !== false && Number(message.retry_delay_ms ?? message.retryInMs) > 0);
  return { type: retry ? 'api_retry' : 'api_error', statusCode: status,
    attempt: Math.max(0, Number(message.attempt ?? message.retryAttempt) || 0),
    maxRetries: Math.max(0, Number(message.max_retries ?? message.maxRetries) || 0),
    delayMs: Math.max(0, Number(message.retry_delay_ms ?? message.retryInMs) || 0),
    message: status ? `上游 API 返回 HTTP ${status}` : '上游 API 请求失败' };
}

// A generated config can contain other servers' credentials. Do not expose
// its JSON or chat context in a command line. Files live only for this child.
function launchWithMcpFiles(client, env) {
  const created = [];
  let dir;
  const release = () => {
    if (!dir) return;
    for (const file of created) {
      try { fs.unlinkSync(file); } catch (error) {
        if (error.code !== 'ENOENT') {
          try { client.onEvent({ type: 'protocol_warning', message: '临时 MCP 配置未能清理。' }); }
          catch { /* A display failure must not interrupt child cleanup. */ }
        }
      }
    }
    try { fs.rmdirSync(dir); } catch { /* Never remove an unexpected file. */ }
    dir = undefined;
  };
  try {
    const mcpConfigs = client.disableMcp ? [] : client.mcpConfigs.map((entry, index) => {
      if (typeof entry !== 'string' || !entry.trimStart().startsWith('{')) return entry;
      dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-claude-mcp-'));
      const file = path.join(dir, index + '.json');
      const fd = fs.openSync(file, 'wx', 0o600);
      created.push(file);
      try { fs.writeFileSync(fd, entry, 'utf8'); } finally { fs.closeSync(fd); }
      return file;
    });
    const args = claudeArguments({ ...client, mcpConfigs });
    const child = client.spawnProcess(client.command, launchArguments(client.command, client.argsPrefix, args), { cwd: client.cwd, env,
      ...(process.platform !== 'win32' ? { detached: true } : {}),
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    if (dir) {
      child.once('close', release);
      child.once('error', () => { if (!child.pid) release(); });
    }
    return child;
  } catch (error) {
    release();
    throw error;
  }
}

export class ClaudeCliClient {
  constructor({ command, argsPrefix = [], cwd, home, toolHome = home, provider, sessionId = crypto.randomUUID(), resume = false, forkFrom = '',
    model = provider?.model, effort = '', permissionMode = '', mcpConfigs = [],
    disableMcp = false, allowedTools = [], tools, additionalDirectories = [], environment = process.env, spawnProcess = spawn,
    persistSession = true, dispatchCommand = false, keepAlive = false, maxLineBytes = undefined,
    onEvent = () => {}, onPermission = async () => false, onSession = () => {},
    onStarted = () => {}, onClosed = () => {}, totalTimeoutMs = 0, idleTimeoutMs = 0,
    upstreamTimeoutMs = 0, upstreamNoticeMs = DEFAULT_CLAUDE_UPSTREAM_NOTICE_MS,
    compactionTimeoutMs = 0, apiTimeoutMs = DEFAULT_CLAUDE_API_TIMEOUT_MS }) {
    Object.assign(this, { command, argsPrefix, cwd, home, toolHome, provider, sessionId, resume, forkFrom, model, effort, permissionMode,
      mcpConfigs, disableMcp, allowedTools, tools, additionalDirectories, environment, spawnProcess, persistSession, dispatchCommand, keepAlive, onEvent, onPermission,
      onSession, onStarted, onClosed, totalTimeoutMs, idleTimeoutMs, upstreamTimeoutMs, upstreamNoticeMs, compactionTimeoutMs, apiTimeoutMs });
    this.maxLineBytes = lineLimit(maxLineBytes ?? process.env.CODEX_FEISHU_CLAUDE_MAX_LINE_BYTES);
    this.pendingControls = new Map();
    this.seenTools = new Map();
    this.pendingTools = new Set();
    this.streamedMessages = new Set();
    this.pendingInputs = new Set();
    this.backgroundTasks = new Map();
    this.turnHasModelOutput = false;
    this.messageId = '';
    this.stopped = false;
    this.closed = false;
    this.turnActive = false;
    this.turnResolve = null;
    this.turnReject = null;
    this.idleTimer = null;
    this.totalTimer = null;
    this.closeTimer = null;
    this.upstreamTimer = null;
    this.upstreamNoticeTimer = null;
    this.upstreamWaitStartedAt = 0;
    this.stderr = '';
    this.streamError = null;
    this.timedOut = '';
    this.timedOutCode = '';
    this.timedOutMs = 0;
    this.closedPromise = new Promise((resolve) => { this.resolveClosed = resolve; });
  }

  hasBackgroundTasks() {
    return this.backgroundTasks.size > 0;
  }

  backgroundTaskCount() {
    return this.backgroundTasks.size;
  }

  redact(text) {
    const secrets = [this.provider?.apiKey, this.provider?.oauthToken].filter(Boolean);
    return secrets.reduce((value, secret) => value.replaceAll(secret, '[redacted]'), redactDiagnostics(text));
  }

  killChildTree(force = true) {
    if (!this.child) return;
    if (this.child.pid && this.spawnProcess === spawn) terminateProcessTree(this.child.pid, force);
    try { this.child.kill?.(); } catch {}
  }

  abortTurnWithTimeout() {
    cancelTimeout(this.idleTimer);
    cancelTimeout(this.totalTimer);
    this.pauseUpstreamWait();
    try { this.write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } }); }
    catch {}
    if (this.keepAlive && this.turnReject) {
      const reject = this.turnReject;
      this.turnResolve = null;
      this.turnReject = null;
      reject(this.buildTurnFailure(this.closeStatus));
      void this.close();
    }
    this.killChildTree(true);
  }

  waitForUpstream() {
    cancelTimeout(this.upstreamTimer);
    cancelTimeout(this.upstreamNoticeTimer);
    this.upstreamTimer = null;
    this.upstreamNoticeTimer = null;
    if (this.pendingTools.size || !this.turnActive) return;
    this.upstreamWaitStartedAt = Date.now();
    if (this.upstreamNoticeMs > 0 && !this.compacting) {
      const noticeMs = this.upstreamNoticeMs;
      const startedAt = this.upstreamWaitStartedAt;
      this.upstreamNoticeTimer = scheduleTimeout(() => {
        if (!this.turnActive || this.pendingTools.size || this.compacting || this.closed || this.stopped) return;
        this.onEvent({ type: 'upstream_silent', silentMs: Math.max(noticeMs, Date.now() - startedAt), waitingSince: startedAt });
      }, noticeMs);
      this.upstreamNoticeTimer.unref?.();
    }
    if (!(this.upstreamTimeoutMs > 0)) return;
    const waitMs = this.compacting ? Math.max(this.compactionTimeoutMs, this.upstreamTimeoutMs) : this.upstreamTimeoutMs;
    this.upstreamTimer = scheduleTimeout(() => {
      this.upstreamTimedOut = true;
      this.upstreamTimedOutMs = waitMs;
      this.abortTurnWithTimeout();
    }, waitMs);
    this.upstreamTimer.unref?.();
  }

  pauseUpstreamWait() {
    cancelTimeout(this.upstreamTimer);
    cancelTimeout(this.upstreamNoticeTimer);
    this.upstreamTimer = null;
    this.upstreamNoticeTimer = null;
  }

  touchTurnIdle() {
    cancelTimeout(this.idleTimer);
    if (this.idleTimeoutMs > 0 && this.turnActive && !this.pendingControls.size) {
      this.idleTimer = scheduleTimeout(() => {
        this.timedOut = `Claude Code 空闲连续 ${Math.round(this.idleTimeoutMs / 1000)} 秒未收到新进展，本轮已自动中止。`;
        this.timedOutCode = 'CLAUDE_IDLE_TIMEOUT';
        this.timedOutMs = this.idleTimeoutMs;
        this.abortTurnWithTimeout();
      }, this.idleTimeoutMs);
      this.idleTimer.unref?.();
    }
  }

  write(message) {
    if (!this.child?.stdin?.writable || this.child.stdin.writableEnded || this.closed) throw new Error('Claude Code 控制通道已关闭');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  sendInput(content, { nativeCommand = false, priority } = {}) {
    const uuid = crypto.randomUUID();
    this.write({ type: 'user', session_id: this.sessionId, parent_tool_use_id: null,
      uuid, client_composed: !nativeCommand && !hasNativeFileMentions(content), ...(priority ? { priority } : {}), message: { role: 'user', content } });
    this.pendingInputs.add(uuid);
    return uuid;
  }

  steer(content) {
    if (!this.initialized || !this.turnActive || this.result || this.stopped || this.closed) throw new Error('当前 Claude 任务尚未就绪或已结束，请稍后重试');
    this.hasSteered = true;
    return this.sendInput(content, { priority: 'next' });
  }

  buildTurnFailure(status = null) {
    if (status?.error) return new Error(this.redact(status.error.message));
    if (this.streamError) return this.streamError;
    if (this.timedOut) return Object.assign(
      new Error(this.timedOut),
      { ...(this.timedOutCode ? { code: this.timedOutCode } : {}), engine: 'claude', timeoutMs: this.timedOutMs });
    if (this.upstreamTimedOut) return Object.assign(
      new Error(`上游连续 ${Math.round(this.upstreamTimedOutMs / 1000)} 秒没有产生新响应，本轮等待已结束。`),
      { code: 'CLAUDE_UPSTREAM_TIMEOUT', engine: 'claude', statusCode: this.lastUpstreamError?.statusCode });
    if (this.stopped) return Object.assign(new Error('Claude Code 已停止'), { code: 'USER_STOP' });
    const error = new Error(this.redact(this.result?.errors?.join('; ') || this.result?.result
      || this.stderr || `Claude Code 未正常完成（${status?.code ?? status?.signal ?? 'closed'}）`));
    const limit = claudeLimitCode(this.result);
    if (limit) return Object.assign(error, { code: limit, engine: 'claude' });
    if (this.result?.stop_reason === 'refusal') error.code = 'MODEL_REFUSAL';
    else if (this.result?.is_error) error.code = 'CLAUDE_INPUT_REJECTED';
    const statusCode = apiRetryEvent({ api_error_status: this.result?.api_error_status,
      error: { message: error.message } }).statusCode || this.lastUpstreamError?.statusCode;
    if (statusCode) error.statusCode = statusCode;
    return error;
  }

  // Read only the native mode from initialize. Never capture the account,
  // model list or other fields of the control response in the plan ticket.
  async enterPlanMode(signal) {
    if (this.child || this.stopped || this.closed) throw new Error('Claude 规划需要尚未启动的控制通道');
    signal.throwIfAborted();
    this.ensureStarted();
    const control = async request => {
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const { promise, resolve, reject } = Promise.withResolvers();
      const fail = () => reject(Object.assign(new Error('Claude 没有确认规划权限。'), { code: 'PLAN_MODE' }));
      const timeout = setTimeout(fail, 15000);
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      this.modeRequest = { id, resolve, fail };
      try {
        this.write({ type: 'control_request', request_id: id, request });
        return await promise;
      } finally {
        this.modeRequest = null;
        signal.removeEventListener('abort', abort);
        clearTimeout(timeout);
      }
    };
    const previous = await control({ subtype: 'initialize' });
    if (!previous) throw Object.assign(new Error('Claude 没有返回当前权限模式。'), { code: 'PLAN_MODE' });
    if (previous !== 'plan') await control({ subtype: 'set_permission_mode', mode: 'plan' });
    return previous;
  }

  interrupt() {
    this.modeRequest?.fail();
    this.stopped = true;
    try { this.write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } }); }
    catch {}
    if (this.keepAlive && this.turnReject) {
      const reject = this.turnReject;
      this.turnResolve = null;
      this.turnReject = null;
      reject(Object.assign(new Error('Claude Code 已停止'), { code: 'USER_STOP' }));
      void this.close();
    }
  }

  cancelControls() {
    for (const control of this.pendingControls.values()) control.abort();
    this.pendingControls.clear();
  }

  async handleControl(message) {
    const request = message.request || {};
    const requestId = message.request_id;
    if (request.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId,
        error: `Unsupported host request: ${request.subtype}` } });
      return;
    }
    // An explicit can_use_tool is a pending native decision in any mode.
    // Rules already approved by Claude do not send this callback.
    if (this.pendingControls.has(requestId)) return;
    this.pauseUpstreamWait();
    if (request.tool_use_id) this.pendingTools.add(request.tool_use_id);
    const control = new AbortController();
    this.pendingControls.set(requestId, control);
    cancelTimeout(this.idleTimer);
    try {
      let allowed = false;
      try {
        allowed = await this.onPermission({ id: requestId, signal: control.signal, toolName: request.tool_name,
          input: request.input || {}, toolUseId: request.tool_use_id, sessionId: this.sessionId });
      } catch {
        this.onEvent({ type: 'host_error', message: '工具许可未能送达，已拒绝本次调用。' });
      }
      if (this.closed || this.stopped || this.pendingControls.get(requestId) !== control) return;
      const question = request.tool_name === 'AskUserQuestion';
      const list = request.input?.questions;
      const answered = question && Array.isArray(list) && list.length > 0 &&
        list.every(q => typeof q?.question === 'string' && Object.hasOwn(allowed?.answers || {}, q.question) &&
          typeof allowed.answers[q.question] === 'string' && allowed.answers[q.question].trim());
      const updatedInput = answered ? { ...request.input,
        answers: Object.fromEntries(list.map(q => [q.question, allowed.answers[q.question]])) } : request.input || {};
      this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId,
        response: answered || (!question && allowed === true)
          ? { behavior: 'allow', updatedInput }
          : { behavior: 'deny', message: 'The user did not approve this tool call.' } } });
    } finally { if (this.pendingControls.get(requestId) === control && this.pendingControls.delete(requestId)) this.touchTurnIdle(); }
  }

  async handleEvent(message) {
    if (this.modeRequest && message.type === 'control_response' && message.response?.request_id === this.modeRequest.id) {
      const response = message.response;
      if (response.subtype === 'success') this.modeRequest.resolve(response.response?.current_permission_mode);
      else this.modeRequest.fail();
      return;
    }
    const binding = message.type === 'system' && message.subtype === 'init';
    if (message.session_id && !message.parent_tool_use_id &&
        (binding || message.type === 'control_request' || message.type === 'result') && message.session_id !== this.sessionId) {
      throw Object.assign(new Error('Claude 返回的会话与本次启动目标不一致，已停止接收。'), { code: 'CLAUDE_SESSION_MISMATCH' });
    }
    this.onEvent({ type: 'activity', rawType: message.type });
    if (message.type === 'control_request') {
      // Do not block stdout while waiting for the user to answer in Feishu.
      this.handleControl(message).catch((error) => this.onEvent({ type: 'host_error', message: error.message }));
      return;
    }
    if (message.type === 'control_cancel_request') {
      this.pendingControls.get(message.request_id)?.abort();
      if (this.pendingControls.delete(message.request_id)) this.touchTurnIdle();
      this.onEvent({ type: 'permission_cancelled', id: message.request_id });
      return;
    }
    if (message.type === 'system' && !message.parent_tool_use_id &&
        ['model_refusal_fallback', 'model_refusal_no_fallback'].includes(message.subtype)) {
      const fallback = message.subtype === 'model_refusal_fallback';
      this.lastStopReason = fallback ? null : 'refusal';
      this.onEvent({ type: 'model_refusal', original: message.original_model, fallback: fallback ? message.fallback_model || '?' : '' });
      return;
    }
    if (message.type === 'system' && ['api_retry', 'api_error'].includes(message.subtype)) {
      this.lastUpstreamError = apiRetryEvent(message);
      this.onEvent(this.lastUpstreamError);
      return;
    }
    if (message.type === 'system' && message.subtype === 'status') {
      if (message.status === 'compacting' && !this.compacting) {
        this.compacting = true;
        this.waitForUpstream();
        this.onEvent({ type: 'compacting_started' });
      } else if (message.status == null && this.compacting) {
        this.compacting = false;
        this.waitForUpstream();
      }
      return;
    }
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      this.backgroundTasks.clear();
      for (const task of Array.isArray(message.tasks) ? message.tasks : []) {
        const taskId = String(task?.task_id || task?.taskId || '').trim();
        if (!taskId) continue;
        this.backgroundTasks.set(taskId, {
          taskId,
          runId: String(task?.run_id || task?.runId || ''),
          taskType: String(task?.task_type || task?.taskType || ''),
          description: String(task?.description || ''),
        });
      }
      this.onEvent({ type: 'background_tasks', tasks: [...this.backgroundTasks.values()] });
      return;
    }
    if (message.type === 'rate_limit_event') {
      this.onEvent({ type: 'rate_limit', info: message.rate_limit_info });
      return;
    }
    if (message.type === 'system' && message.subtype === 'task_started') {
      const taskId = String(message.task_id || message.taskId || '').trim();
      if (taskId) {
        this.backgroundTasks.set(taskId, {
          taskId,
          runId: String(message.run_id || message.runId || ''),
          taskType: String(message.task_type || message.taskType || ''),
          description: String(message.description || ''),
        });
        this.onEvent({ type: 'background_tasks', tasks: [...this.backgroundTasks.values()] });
      }
      return;
    }
    if (message.type === 'system' && message.subtype === 'task_notification') {
      const taskId = String(message.task_id || message.taskId || '').trim();
      if (taskId && message.reason !== 'unfinished_at_resume') {
        this.backgroundTasks.delete(taskId);
        this.onEvent({ type: 'background_tasks', tasks: [...this.backgroundTasks.values()] });
      }
      return;
    }
    if (message.type === 'system' && message.subtype === 'init') {
      this.initialized = true;
      if (message.session_id) this.sessionId = message.session_id;
      await this.onSession(this.sessionId);
      this.onEvent({ type: 'initialized', sessionId: this.sessionId, model: message.model,
        version: message.claude_code_version || '', permissionMode: message.permissionMode || '',
        tools: message.tools || [], mcpServers: message.mcp_servers || [], skills: message.skills || [] });
    } else if (message.type === 'system' && message.subtype === 'compact_boundary') {
      this.compacting = false;
      this.waitForUpstream();
      this.onEvent({ type: 'compacted', at: Date.now(), metadata: message.compact_metadata });
    } else if (message.type === 'stream_event') {
      const event = message.event || {};
      if (this.turnActive && !message.parent_tool_use_id && event.type === 'message_delta' && event.delta?.stop_reason) {
        this.lastStopReason = event.delta.stop_reason;
      }
      // A nested agent's answer is for its caller. Keep its tool lifecycle
      // visible without overwriting the foreground stream's message id.
      if (message.parent_tool_use_id && event.type !== 'content_block_start') return;
      if (event.type === 'message_start') {
        this.waitForUpstream();
        this.onEvent({ type: 'model_progress' });
        this.messageId = event.message?.id || crypto.randomUUID();
        const usedTokens = extractUsageInputTokens(event.message?.usage);
        if (usedTokens !== null) this.onEvent({ type: 'context', usedTokens });
      } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        if (this.turnActive && event.delta.text) this.turnHasModelOutput = true;
        this.waitForUpstream();
        this.streamedMessages.add(this.messageId);
        this.onEvent({ type: 'text_delta', text: event.delta.text || '' });
      } else if (event.type === 'content_block_delta'
          && ['thinking_delta', 'input_json_delta'].includes(event.delta?.type)) {
        this.waitForUpstream();
        this.onEvent({ type: 'model_progress' });
      } else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        if (this.turnActive) this.turnHasModelOutput = true;
        const tool = event.content_block;
        if (!this.seenTools.has(tool.id)) {
          this.seenTools.set(tool.id, tool.name);
          this.onEvent({ type: 'tool_start', id: tool.id, name: tool.name, input: tool.input || {} });
        }
      }
    } else if (message.type === 'assistant') {
      if (!message.parent_tool_use_id && (message.isApiErrorMessage || (message.error && message.message?.model === '<synthetic>'))) {
        this.lastUpstreamError = apiRetryEvent({ error: { message: toolResultText(message.message?.content) } });
        this.onEvent(this.lastUpstreamError);
        return;
      }
      this.waitForUpstream();
      const assistantUsedTokens = extractUsageInputTokens(message.message?.usage);
      if (this.turnActive && !message.parent_tool_use_id && message.message?.stop_reason) {
        this.lastStopReason = message.message.stop_reason;
      }
      if (!message.parent_tool_use_id && assistantUsedTokens !== null) this.onEvent({ type: 'context', usedTokens: assistantUsedTokens });
      for (const block of message.message?.content || []) {
        if (block.type === 'text' && !message.parent_tool_use_id && !this.streamedMessages.has(message.message?.id)) {
          if (this.turnActive && block.text) this.turnHasModelOutput = true;
          this.onEvent({ type: 'text_delta', text: block.text || '' });
        } else if (block.type === 'tool_use') {
          if (this.turnActive) this.turnHasModelOutput = true;
          this.pendingTools.add(block.id);
          this.pauseUpstreamWait();
          const exists = this.seenTools.has(block.id);
          this.seenTools.set(block.id, block.name);
          this.onEvent({ type: exists ? 'tool_update' : 'tool_start', id: block.id, name: block.name, input: block.input || {} });
        }
      }
    } else if (message.type === 'user') {
      for (const block of Array.isArray(message.message?.content) ? message.message.content : []) {
        if (block.type === 'tool_result') {
          this.pendingTools.delete(block.tool_use_id);
          this.waitForUpstream();
          this.onEvent({ type: 'tool_end', id: block.tool_use_id,
            name: this.seenTools.get(block.tool_use_id) || 'tool',
            ...(message.tool_use_result?.filePath && { change: message.tool_use_result }),
            output: toolResultText(block.content), error: Boolean(block.is_error) });
        }
      }
    } else if (message.type === 'result') {
      if (message.parent_tool_use_id) return;
      if (/^error(?:_|$)/.test(message.subtype || '') || claudeLimitCode(message)
          || message.terminal_reason === 'api_error' || (message.api_error_status >= 400 && message.api_error_status < 600)) {
        message = { ...message, is_error: true };
      }
      if (!this.turnActive) {
        this.streamedMessages.clear();
        this.seenTools.clear();
        this.pendingTools.clear();
        this.onEvent({ type: 'background_result', result: message });
        return;
      }
      const rawAnswered = Array.isArray(message.user_message_uuids)
        ? message.user_message_uuids
        : (message.user_message_uuid ? [message.user_message_uuid] : []);
      const answered = rawAnswered.map((uuid) => String(uuid || '').trim()).filter(Boolean);
      if (this.hasSteered && !answered.length && !message.is_error) {
        throw new Error('Claude CLI 未返回补充消息的处理标识，无法确认补充指令已处理；请更新 CLI 后重试');
      }
      for (const uuid of answered) this.pendingInputs.delete(uuid);
      const queuedTurns = Number(message.queued_turn_count || 0);
      const emptyUnattributedResult = !answered.length
        && !message.is_error
        && !String(message.result || '').trim()
        && Number(message.num_turns || 0) === 0
        && extractUsageInputTokens(message.usage) === null
        && Number(message.usage?.output_tokens || 0) === 0
        && !this.turnHasModelOutput;
      if (!message.is_error && this.pendingInputs.size > 0 && (
        answered.length > 0
        || queuedTurns > 0
        || emptyUnattributedResult
      )) {
        this.waitForUpstream();
        return;
      }
      this.pauseUpstreamWait();
      if (!message.stop_reason && this.lastStopReason) message = { ...message, stop_reason: this.lastStopReason };
      this.result = message;
      this.onEvent({ type: 'result', result: message });
      if (this.keepAlive) {
        if (this.turnResolve) {
          const resolve = this.turnResolve;
          this.turnResolve = null;
          this.turnReject = null;
          resolve(message);
        }
      } else {
        this.child.stdin.end();
      }
    }
  }

  ensureStarted() {
    if (this.child) return;
    // Claude decides precedence between the explicit argument and its environment.
    this.child = launchWithMcpFiles(this, claudeEnvironment(this.environment, this));
    this.onStarted(this.child);
    this.child.stderr.on('data', (chunk) => {
      if (this.turnActive) this.touchTurnIdle();
      this.stderr = (this.stderr + chunk).slice(-1_048_576);
    });
    const frames = createNativeJsonl('claude', this.maxLineBytes, bytes => this.onEvent({ type: 'protocol_warning', bytes }));
    this.child.stdin.on('error', error => {
      if (!this.stopped && this.turnActive && !this.result) {
        this.streamError ||= error;
        this.killChildTree(true);
      }
    });
    this.streamPromise = (async () => {
      for await (const chunk of this.child.stdout) {
        for (const message of frames.read(chunk)) {
          if (this.turnActive) this.touchTurnIdle();
          await this.handleEvent(message);
        }
      }
      for (const message of frames.read(null)) await this.handleEvent(message);
    })().catch((error) => {
      this.streamError = error;
      if (this.turnReject) {
        const reject = this.turnReject;
        this.turnResolve = null;
        this.turnReject = null;
        reject(error);
      }
      this.killChildTree(true);
    });

    const onProcessSettled = async (status) => {
      if (this.closeStatus) return;
      this.closeStatus = status;
      // Drain pending events before deciding a result is missing.
      if (!this.child.stdout.readableEnded && !this.child.stdout.destroyed) this.child.stdout.push(null);
      await this.streamPromise;
      this.closed = true;
      this.modeRequest?.fail();
      cancelTimeout(this.idleTimer);
      cancelTimeout(this.totalTimer);
      clearTimeout(this.closeTimer);
      this.pauseUpstreamWait();
      this.cancelControls();
      this.pendingTools.clear();
      this.backgroundTasks.clear();
      if (this.turnReject) {
        const reject = this.turnReject;
        this.turnResolve = null;
        this.turnReject = null;
        reject(this.streamError || this.buildTurnFailure(status));
      }
      this.onClosed(this.child);
      this.resolveClosed(status);
    };
    this.child.once('error', (error) => onProcessSettled({ error }));
    this.child.once('close', (code, signal) => onProcessSettled({ code, signal }));
  }

  async runTurn(content, { dispatchCommand = this.dispatchCommand, onEvent, onPermission, onSession } = {}) {
    this.keepAlive = true;
    if (this.closed || this.stopped) throw new Error('Claude Code 控制通道已关闭');
    if (this.turnActive) throw new Error('Claude Code 上一轮尚未结束');
    if (onEvent) this.onEvent = onEvent;
    if (onPermission) this.onPermission = onPermission;
    if (onSession) this.onSession = onSession;
    this.result = null;
    this.lastStopReason = null;
    this.hasSteered = false;
    this.turnHasModelOutput = false;
    this.pendingInputs.clear();
    this.seenTools.clear();
    this.pendingTools.clear();
    this.streamedMessages.clear();
    this.lastUpstreamError = null;
    this.upstreamTimedOut = false;
    this.upstreamTimedOutMs = 0;
    this.compacting = false;
    this.timedOut = '';
    this.timedOutCode = '';
    this.timedOutMs = 0;
    this.stderr = '';
    this.ensureStarted();
    this.turnActive = true;
    this.touchTurnIdle();
    if (this.totalTimeoutMs > 0) {
      this.totalTimer = scheduleTimeout(() => {
        this.timedOut = `Claude Code 总运行时长超过 ${Math.round(this.totalTimeoutMs / 1000)} 秒，本轮已自动中止。`;
        this.timedOutCode = 'CLAUDE_TOTAL_TIMEOUT';
        this.timedOutMs = this.totalTimeoutMs;
        this.abortTurnWithTimeout();
      }, this.totalTimeoutMs);
      this.totalTimer.unref?.();
    }
    this.waitForUpstream();
    const turnPromise = new Promise((resolve, reject) => {
      this.turnResolve = resolve;
      this.turnReject = reject;
    });
    try {
      if (dispatchCommand && /^\/compact(?:\s|$)/.test(typeof content === 'string' ? content : content.at(-1)?.text || '')) {
        this.compacting = true;
        this.waitForUpstream();
      }
      this.sendInput(content, { nativeCommand: dispatchCommand });
      const result = await turnPromise;
      if (this.streamError) throw this.streamError;
      if (this.timedOut || this.upstreamTimedOut || this.stopped || !result || result.is_error) {
        throw this.buildTurnFailure(this.closeStatus);
      }
      return result;
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      this.turnActive = false;
      this.turnResolve = null;
      this.turnReject = null;
      cancelTimeout(this.idleTimer);
      cancelTimeout(this.totalTimer);
      this.pauseUpstreamWait();
      this.cancelControls();
      this.pendingTools.clear();
    }
  }

  close() {
    cancelTimeout(this.idleTimer);
    cancelTimeout(this.totalTimer);
    this.pauseUpstreamWait();
    this.cancelControls();
    this.pendingTools.clear();
    this.backgroundTasks.clear();
    if (!this.child) {
      this.closed = true;
      this.resolveClosed({ code: 0, signal: null });
      return this.closedPromise;
    }
    try { this.child.stdin?.end(); } catch {}
    if (!this.closed && !this.closeTimer) {
      this.closeTimer = setTimeout(() => {
        if (this.closed) return;
        this.killChildTree(true);
      }, 2000);
      this.closeTimer.unref?.();
    }
    return this.closedPromise;
  }

  async run(content) {
    this.keepAlive = false;
    this.turnHasModelOutput = false;
    this.ensureStarted();
    this.turnActive = true;
    this.touchTurnIdle();
    if (this.totalTimeoutMs > 0) {
      this.totalTimer = scheduleTimeout(() => {
        this.timedOut = `Claude Code 总运行时长超过 ${Math.round(this.totalTimeoutMs / 1000)} 秒，本轮已自动中止。`;
        this.timedOutCode = 'CLAUDE_TOTAL_TIMEOUT';
        this.timedOutMs = this.totalTimeoutMs;
        this.abortTurnWithTimeout();
      }, this.totalTimeoutMs);
      this.totalTimer.unref?.();
    }
    this.waitForUpstream();
    try {
      // This is the native CLI's SDK control protocol, not a replacement agent loop.
      if (this.dispatchCommand && /^\/compact(?:\s|$)/.test(typeof content === 'string' ? content : content.at(-1)?.text || '')) {
        this.compacting = true;
        this.waitForUpstream();
      }
      this.sendInput(content, { nativeCommand: this.dispatchCommand });
      const status = await this.closedPromise;
      await this.streamPromise;
      if (status.error) throw new Error(this.redact(status.error.message));
      if (this.streamError) throw this.streamError;
      if (this.timedOut) throw this.buildTurnFailure(status);
      if (this.upstreamTimedOut) throw this.buildTurnFailure(status);
      if (this.stopped) throw Object.assign(new Error('Claude Code 已停止'), { code: 'USER_STOP' });
      if (!this.result || this.result.is_error || status.code !== 0) {
        throw this.buildTurnFailure(status);
      }
      return this.result;
    } finally {
      this.turnActive = false;
      this.closed = true;
      if (!this.child.killed && this.child.exitCode === null) this.killChildTree(true);
      cancelTimeout(this.idleTimer); cancelTimeout(this.totalTimer); clearTimeout(this.closeTimer);
      this.pauseUpstreamWait();
      this.cancelControls();
      this.pendingTools.clear();
      this.backgroundTasks.clear();
    }
  }
}
