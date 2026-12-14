const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const sourceEngineRoot = process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'engine', 'src', 'sessions', 'native-lock.cjs'))
  ? path.join(process.resourcesPath, 'engine') : path.resolve(__dirname, '../../../../..');
const { lockDirectoryAsync } = require(path.join(sourceEngineRoot, 'src', 'sessions', 'native-lock.cjs'));
const claudeAccounts = require(path.join(sourceEngineRoot, 'src', 'claude', 'accounts.cjs'));
const { inspectClaudeRuntime } = require('./agent-engines.cjs');
const { desktopFetch } = require('./proxy-fetch.cjs');

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function engineRootFor(options = {}) {
  if (options.engineRoot && fs.existsSync(path.join(options.engineRoot, 'src', 'claude', 'cli-client.mjs'))) {
    return options.engineRoot;
  }
  return sourceEngineRoot;
}

function catalogPath(dataRoot) { return path.join(dataRoot, 'claude-providers.json'); }

function readCatalog(dataRoot) {
  try {
    const data = JSON.parse(fs.readFileSync(catalogPath(dataRoot), 'utf8').replace(/^\uFEFF/, ''));
    if (data.schemaVersion !== 1 || !Array.isArray(data.providers)) throw new Error('配置格式无效');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { schemaVersion: 1, providers: [] };
    throw new Error(`Claude Provider 配置无法读取：${error.message}`);
  }
}

function writeCatalog(dataRoot, value) {
  fs.mkdirSync(dataRoot, { recursive: true });
  const target = catalogPath(dataRoot);
  const temporary = `${target}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, target);
}

function normalizeClaudeProvider(raw = {}) {
  const id = String(raw.id || '').trim();
  if (!ID.test(id)) throw new Error('Claude Provider 标识只能包含小写字母、数字、下划线和短横线');
  const url = new URL(String(raw.baseUrl || '').trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Claude Provider 地址必须是不含凭据或查询参数的 HTTP(S) 地址');
  }
  const baseUrl = url.toString().replace(/\/+$/, '').replace(/\/v1$/, '');
  const auth = String(raw.auth || 'bearer');
  if (!['bearer', 'x-api-key'].includes(auth)) throw new Error('Claude 鉴权方式无效');
  const effort = String(raw.effort || 'high');
  if (!EFFORTS.has(effort)) throw new Error('Claude 思考强度无效');
  const model = String(raw.model || '').trim();
  if (!model || /[\r\n\0]/.test(model)) throw new Error('Claude 默认模型不能为空');
  return { id, name: String(raw.name || id).trim().slice(0, 120), baseUrl, auth, model, effort,
    envKey: `CLAUDE_PROVIDER_${crypto.createHash('sha256').update(id).digest('hex').slice(0, 24).toUpperCase()}_API_KEY`,
    models: Array.isArray(raw.models) ? raw.models.filter((m) => typeof m === 'string') : [] };
}

function listOfficialClaudeProviders(dataRoot, env = process.env) {
  try {
    return claudeAccounts.listAccountProviders(claudeAccounts.accountsRoot(dataRoot), env);
  } catch {
    return [];
  }
}

function inspectClaudeProviders(dataRoot, env = process.env) {
  const officialAccounts = listOfficialClaudeProviders(dataRoot, env);
  try {
    const providers = readCatalog(dataRoot).providers.map((provider) => ({
      ...provider, engine: 'claude', authMode: 'api-key', wireApi: 'anthropic-messages', credentialAvailable: Boolean(env[provider.envKey]),
    }));
    return {
      configPath: catalogPath(dataRoot),
      providers,
      officialAccounts,
      allProviders: [...officialAccounts, ...providers],
      error: '',
    };
  } catch (error) {
    return { configPath: catalogPath(dataRoot), providers: [], officialAccounts, allProviders: [...officialAccounts], error: error.message };
  }
}

function resolveClaudeProvider(dataRoot, id, env = process.env) {
  const official = listOfficialClaudeProviders(dataRoot, env).find((item) => item.id === id);
  if (official) {
    if (!official.credentialAvailable) throw new Error(`Claude 官方账号 ${id} 凭据不可用，请重新登录或重新导入 Token`);
    return official;
  }
  const provider = readCatalog(dataRoot).providers.find((item) => item.id === id);
  if (!provider) throw new Error(`Claude Provider 不存在：${id}`);
  const apiKey = String(env[provider.envKey] || '');
  if (!apiKey) throw new Error(`Claude Provider ${id} 的 API Key 不可用`);
  return { ...provider, authMode: 'api-key', apiKey };
}

async function request(provider, apiKey, endpoint, body, options = {}) {
  if (!apiKey || /[\r\n]/.test(apiKey)) throw new Error('Claude API Key 不能为空或含换行');
  const headers = { 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
  headers[provider.auth === 'x-api-key' ? 'x-api-key' : 'authorization'] = provider.auth === 'x-api-key' ? apiKey : `Bearer ${apiKey}`;
  let response;
  try {
    response = await (options.fetchImpl || desktopFetch)(`${provider.baseUrl}/v1/${endpoint}`, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs || 30_000),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 1200)}`);
    return JSON.parse(text);
  } catch (error) {
    throw new Error(String(error.message || error).replaceAll(apiKey, '[redacted]').slice(0, 1500));
  }
}

async function probeClaudeLiveCapabilities(raw = {}, options = {}) {
  const env = options.env || process.env;
  const dataRoot = options.dataRoot || '';
  const claudePath = String(options.claudePath || (await inspectClaudeRuntime({ userHome: options.userHome })).runtimePath || '').trim();
  const targetId = String(raw.providerId || raw.id || '').trim();
  let runtimeProvider = null;
  let officialAccount = null;

  if (raw.authMode === 'official' || raw.oauthToken || (targetId && dataRoot && listOfficialClaudeProviders(dataRoot, env).some((item) => item.id === targetId))) {
    officialAccount = dataRoot && targetId
      ? listOfficialClaudeProviders(dataRoot, env).find((item) => item.id === targetId) || null
      : null;
    const oauthToken = String(raw.oauthToken || officialAccount?.oauthToken || '').trim();
    const authHome = String(raw.authHome || officialAccount?.authHome || '').trim();
    if (!oauthToken && !authHome) throw new Error('Claude 官方账号凭据不可用，请重新登录');
    runtimeProvider = {
      id: targetId || officialAccount?.id || 'claude-official',
      authMode: 'official',
      oauthToken,
      authHome,
      model: String(raw.model || officialAccount?.model || 'opus').trim(),
    };
  } else {
    const saved = dataRoot && targetId ? readCatalog(dataRoot).providers.find((item) => item.id === targetId) : null;
    const merged = saved ? { ...saved, ...raw, id: saved.id, baseUrl: raw.baseUrl || saved.baseUrl, model: raw.model || saved.model || 'claude-opus-5-5' } : { ...raw, model: raw.model || 'claude-opus-5-5' };
    const normalized = normalizeClaudeProvider(merged);
    const apiKey = String(raw.apiKey || env[normalized.envKey] || (options.readCredential ? await options.readCredential(normalized.envKey).catch(() => '') : '') || '');
    if (!apiKey) throw new Error('Claude API Key 不可用，请先填写或保存密钥');
    runtimeProvider = { ...normalized, authMode: 'api-key', apiKey };
  }

  let httpModels = [];
  if (runtimeProvider.authMode !== 'official') {
    try {
      const body = await request(runtimeProvider, runtimeProvider.apiKey, 'models', null, options);
      httpModels = [...new Set((Array.isArray(body.data) ? body.data : []).map((item) => String(item.id || '')).filter(Boolean))];
    } catch {
      httpModels = Array.isArray(runtimeProvider.models) ? runtimeProvider.models : [];
    }
  }

  let cliProbe = null;
  if (typeof options.probeCapabilities === 'function') {
    cliProbe = await options.probeCapabilities({ claudePath, provider: runtimeProvider });
  } else if (claudePath && fs.existsSync(claudePath)) {
    const probeHome = dataRoot ? path.join(dataRoot, 'claude-accounts', '.probe') : path.join(require('node:os').tmpdir(), 'cfb-claude-probe');
    fs.mkdirSync(probeHome, { recursive: true, mode: 0o700 });
    const modUrl = pathToFileURL(path.join(engineRootFor(options), 'src', 'claude', 'cli-client.mjs')).href;
    const { probeClaudeCapabilities } = await import(modUrl);
    try {
      cliProbe = await probeClaudeCapabilities({
        command: claudePath,
        cwd: probeHome,
        home: probeHome,
        provider: runtimeProvider,
        environment: env,
        timeoutMs: Number(options.probeTimeoutMs || 15_000),
      });
    } catch (error) {
      if (runtimeProvider.authMode === 'official') throw error;
      cliProbe = null;
    }
  } else if (runtimeProvider.authMode === 'official') {
    throw new Error('Claude Code CLI 不可用，无法探测官方账号实时模型与思考强度');
  }

  const models = runtimeProvider.authMode === 'official'
    ? (cliProbe?.models?.length ? cliProbe.models : (officialAccount?.models || []))
    : (httpModels.length ? httpModels : (cliProbe?.models || runtimeProvider.models || []));
  const modelCapabilities = cliProbe?.modelCapabilities || officialAccount?.modelCapabilities || {};

  if (officialAccount && dataRoot && (models.length || Object.keys(modelCapabilities).length)) {
    try {
      claudeAccounts.updateAccountCatalog(claudeAccounts.accountsRoot(dataRoot), officialAccount.id, {
        models,
        modelCapabilities,
      });
    } catch {}
  }

  return {
    providerId: runtimeProvider.id,
    authMode: runtimeProvider.authMode,
    models,
    modelCapabilities,
    account: cliProbe?.account || null,
    claudeCodeVersion: cliProbe?.claudeCodeVersion || '',
    source: runtimeProvider.authMode === 'official'
      ? 'claude-cli-live'
      : (cliProbe ? 'provider-api+cli-live' : 'provider-api'),
    observedAt: cliProbe?.observedAt || new Date().toISOString(),
  };
}

async function listClaudeModels(raw = {}, options = {}) {
  const targetId = String(raw.providerId || raw.id || '').trim();
  const isOfficial = raw.authMode === 'official'
    || Boolean(raw.oauthToken)
    || Boolean(targetId && options.dataRoot && listOfficialClaudeProviders(options.dataRoot, options.env || process.env).some((item) => item.id === targetId));
  if (isOfficial) {
    const probed = await probeClaudeLiveCapabilities(raw, options);
    return {
      provider: probed.providerId,
      models: probed.models,
      modelCapabilities: probed.modelCapabilities,
      source: probed.source,
    };
  }
  const provider = normalizeClaudeProvider(raw);
  const apiKey = String(raw.apiKey || options.env?.[provider.envKey] || process.env[provider.envKey] || '');
  const body = await request(provider, apiKey, 'models', null, options);
  const models = (Array.isArray(body.data) ? body.data : []).map((item) => String(item.id || '')).filter(Boolean);
  return { provider: provider.id, models: [...new Set(models)] };
}

async function probeClaudeProvider(raw = {}, options = {}) {
  const targetId = String(raw.providerId || raw.id || '').trim();
  const isOfficial = raw.authMode === 'official'
    || Boolean(raw.oauthToken)
    || Boolean(targetId && options.dataRoot && listOfficialClaudeProviders(options.dataRoot, options.env || process.env).some((item) => item.id === targetId));
  if (isOfficial) {
    const startedAt = Date.now();
    const probed = await probeClaudeLiveCapabilities(raw, options);
    return {
      ok: true,
      provider: probed.providerId,
      model: raw.model || probed.models?.[0] || 'opus',
      elapsedMs: Date.now() - startedAt,
      responseId: '',
      scope: 'official-initialize',
      models: probed.models,
      modelCapabilities: probed.modelCapabilities,
    };
  }
  const provider = normalizeClaudeProvider(raw);
  const apiKey = String(raw.apiKey || options.env?.[provider.envKey] || process.env[provider.envKey] || '');
  const startedAt = Date.now();
  const body = await request(provider, apiKey, 'messages', {
    model: provider.model, max_tokens: 128, messages: [{ role: 'user', content: 'Reply with OK only.' }],
  }, options);
  if (body.type !== 'message' || body.role !== 'assistant' || !Array.isArray(body.content)
      || !body.content.some((item) => item.type === 'text' && item.text)) throw new Error('Claude 测试没有收到有效的模型回复');
  return { ok: true, provider: provider.id, model: body.model || provider.model,
    elapsedMs: Date.now() - startedAt, responseId: String(body.id || ''), scope: 'text' };
}

const mutations = new Map();
function saveClaudeProvider(raw, options) {
  const key = path.resolve(options.dataRoot);
  const previous = mutations.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => saveClaudeProviderOnce(raw, options));
  mutations.set(key, pending);
  const clear = () => { if (mutations.get(key) === pending) mutations.delete(key); };
  pending.then(clear, clear);
  return pending;
}

async function saveClaudeProviderOnce(raw, options) {
  const provider = normalizeClaudeProvider(raw);
  const catalog = readCatalog(options.dataRoot);
  const previous = catalog.providers.find((item) => item.id === provider.id);
  if (previous && previous.envKey !== provider.envKey) throw new Error('Provider 凭据引用不一致');
  const apiKey = String(raw.apiKey || await options.readCredential(provider.envKey) || '');
  const discovery = await listClaudeModels({ ...provider, apiKey }, options);
  if (!discovery.models.includes(provider.model)) throw new Error('默认模型不在该密钥的模型列表中');
  const oldKey = await options.readCredential(provider.envKey);
  await options.setCredential(provider.envKey, apiKey);
  provider.models = discovery.models;
  provider.updatedAt = new Date().toISOString();
  const lockDir = path.join(options.dataRoot, 'claude-providers.lock');
  const releaseLock = await lockDirectoryAsync(lockDir, { purpose: 'claude-providers', bot: 'desktop' }, 3000);
  try {
    const latestCatalog = readCatalog(options.dataRoot);
    latestCatalog.providers = [...latestCatalog.providers.filter((item) => item.id !== provider.id), provider];
    writeCatalog(options.dataRoot, latestCatalog);
  } catch (error) {
    await options.setCredential(provider.envKey, oldKey || null);
    throw error;
  } finally {
    releaseLock();
  }
  return { provider: { ...provider, credentialAvailable: true }, keyChanged: oldKey !== apiKey };
}

async function replaceClaudeProviderKey(raw, options) {
  const provider = readCatalog(options.dataRoot).providers.find((item) => item.id === raw.id);
  if (!provider) throw new Error('Claude Provider 不存在');
  if (!raw.apiKey) throw new Error('新 API Key 不能为空');
  return saveClaudeProvider({ ...provider, apiKey: raw.apiKey }, options);
}

module.exports = { EFFORTS, catalogPath, inspectClaudeProviders, listClaudeModels, listOfficialClaudeProviders,
  normalizeClaudeProvider, probeClaudeLiveCapabilities, probeClaudeProvider, readCatalog,
  replaceClaudeProviderKey, resolveClaudeProvider, saveClaudeProvider, writeCatalog };
