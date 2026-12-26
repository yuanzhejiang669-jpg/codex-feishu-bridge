const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ALIAS_RE = /^claude-[^\s`<>/\\]{1,120}$/;
const DEFAULT_OFFICIAL_MODELS = ['opus', 'fable', 'sonnet', 'haiku'];
const { effortToken } = require('../config/native-options.cjs');

function accountEffort(value) {
  const token = String(value ?? '').trim();
  if (token && !effortToken(token)) throw new Error('Claude 账号思考强度格式无效');
  return token;
}

function accountsRoot(dataRoot = '') {
  if (process.env.CLAUDE_FEISHU_ACCOUNTS_ROOT) {
    return path.resolve(process.env.CLAUDE_FEISHU_ACCOUNTS_ROOT);
  }
  if (dataRoot) {
    return path.resolve(dataRoot, 'claude-accounts');
  }
  return path.resolve(path.join(os.homedir(), '.claude', 'bridge-claude-accounts'));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error("Claude 官方账号存储不可读，请核对账号文件。");
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function envKeyForAccount(key) {
  return `CLAUDE_ACCOUNT_${String(key || '').slice(0, 24).toUpperCase()}_OAUTH_TOKEN`;
}

function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email) return '';
  if (!/^[^\s@`<>]+@[^\s@`<>]+\.[^\s@`<>]+$/.test(email) || email.length > 254) return '';
  return email;
}

function normalizeAliasBase({ email = '', label = '', key = '' }) {
  const cleanEmail = normalizeEmail(email);
  if (cleanEmail) return `claude-${cleanEmail}`;
  const cleanLabel = String(label || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (cleanLabel) {
    return cleanLabel.startsWith('claude-') ? cleanLabel : `claude-${cleanLabel}`;
  }
  return `claude-account-${String(key || '').slice(0, 12)}`;
}

function readCliLogin(authHome) {
  if (!authHome) return {};
  try {
    const data = readJson(path.join(authHome, '.credentials.json'));
    if (!data) return {};
    const login = data.claudeAiOauth || data;
    const token = String(login.accessToken || data.oauthToken || '').trim();
    const expiry = Number(login.expiresAt);
    const expiresAt = Number.isFinite(expiry) && expiry > 0 ? (expiry < 1e11 ? expiry * 1000 : expiry) : null;
    const expired = expiresAt !== null && expiresAt <= Date.now();
    return { token: expired ? '' : token, expired, renewable: Boolean(login.refreshToken || expiresAt),
      canRefresh: typeof login.refreshToken === 'string' && Boolean(login.refreshToken.trim()), file: true };
  } catch {
    return { invalid: true };
  }
}

function readCredentialsFileToken(authHome) {
  return readCliLogin(authHome).token || '';
}

function records(root) {
  if (!root || !fs.existsSync(root)) return [];
  const items = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    const record = readJson(path.join(root, entry.name, 'account.json'));
    if (!record) continue;
    if (record.key !== entry.name || !ALIAS_RE.test(String(record.alias || ''))) continue;
    items.push(record);
  }
  return items;
}

function accountRecord(root, alias) {
  const target = String(alias || '').trim();
  const matches = records(root).filter((item) => !item.removed && item.alias === target);
  if (matches.length !== 1) throw new Error(`Claude 官方账号不存在或已移除：${target}`);
  return matches[0];
}

function resolveAccountCredential(record, env = process.env, sessionHome = '') {
  if (!record) return { oauthToken: '', authHome: '', available: false };
  const fromEnv = record.envKey ? String(env?.[record.envKey] || '').trim() : '';
  const authHome = record.authHome && fs.existsSync(record.authHome) ? record.authHome : '';
  if (record.credentialSource === 'setup-token') {
    return { oauthToken: fromEnv, authHome: '', available: Boolean(fromEnv), source: 'setup-token' };
  }
  const login = readCliLogin(authHome);
  // Older browser records also cached an access token as an environment
  // variable. A rotating login must never be shadowed by that snapshot.
  const browser = record.credentialSource === 'browser' || record.authKind === 'config-dir' || login.renewable;
  if (browser) {
    const available = Boolean(authHome && !login.invalid && (!login.file || login.token));
    // Only the CLI using the original account directory can refresh it.
    // Never treat an expired token as available, or copy refresh material.
    const nativeRefresh = Boolean(login.expired && login.canRefresh && authHome && sessionHome &&
      !path.relative(sessionHome, authHome));
    return { oauthToken: login.token || '', authHome, available, source: 'browser', nativeRefresh,
      expired: Boolean(login.expired), invalid: Boolean(login.invalid) };
  }
  const oauthToken = fromEnv || login.token || '';
  return { oauthToken, authHome, available: Boolean(oauthToken), source: 'legacy' };
}

function normalizeModelCatalog(models = [], modelCapabilities = {}) {
  const list = Array.isArray(models)
    ? [...new Set(models.map((item) => String(item || '').trim()).filter(Boolean))]
    : [];
  const caps = modelCapabilities && typeof modelCapabilities === 'object' ? { ...modelCapabilities } : {};
  return {
    models: list.length ? list : [...DEFAULT_OFFICIAL_MODELS],
    modelCapabilities: caps,
  };
}

function accountToProviderEntry(record, env = process.env) {
  const cred = resolveAccountCredential(record, env);
  const { models, modelCapabilities } = normalizeModelCatalog(record.models, record.modelCapabilities);
  const defaultModel = String(record.defaultModel || '').trim();
  const defaultEffort = String(record.defaultEffort ?? '').trim();
  return {
    id: record.alias,
    name: record.email
      ? `Claude 官方 (${record.email})`
      : (record.label || record.alias),
    engine: 'claude',
    authMode: 'official',
    authKind: record.authKind || (cred.oauthToken ? 'oauth-token' : 'config-dir'),
    credentialSource: cred.source,
    accountAlias: record.alias,
    email: record.email || '',
    orgName: record.orgName || '',
    subscriptionType: record.subscriptionType || 'claudeai',
    baseUrl: 'https://claude.ai (官方订阅)',
    auth: 'oauth',
    wireApi: 'claude-official',
    envKey: record.envKey || envKeyForAccount(record.key),
    authHome: cred.authHome,
    oauthToken: cred.oauthToken,
    credentialAvailable: cred.available,
    model: defaultModel,
    effort: defaultEffort,
    models,
    modelCapabilities,
    updatedAt: record.updatedAt || record.savedAt || '',
  };
}

function listAccounts(root, env = process.env) {
  return records(root)
    .filter((record) => !record.removed)
    .map((record) => {
      const cred = resolveAccountCredential(record, env);
      const { models, modelCapabilities } = normalizeModelCatalog(record.models, record.modelCapabilities);
      return {
        alias: record.alias,
        key: record.key,
        email: record.email || '',
        label: record.label || '',
        orgName: record.orgName || '',
        subscriptionType: record.subscriptionType || 'claudeai',
        authKind: record.authKind || (cred.oauthToken ? 'oauth-token' : 'config-dir'),
        credentialSource: cred.source,
        envKey: record.envKey || envKeyForAccount(record.key),
        authHome: record.authHome || '',
        defaultModel: record.defaultModel || '',
        defaultEffort: String(record.defaultEffort ?? '').trim(),
        models,
        modelCapabilities,
        state: cred.available ? 'saved' : 'reauth-required',
        expired: Boolean(cred.expired),
        credentialAvailable: cred.available,
        savedAt: record.savedAt || '',
        updatedAt: record.updatedAt || record.savedAt || '',
      };
    })
    .sort((a, b) => a.alias.localeCompare(b.alias));
}

function listAccountProviders(root, env = process.env) {
  return records(root)
    .filter((record) => !record.removed)
    .map((record) => accountToProviderEntry(record, env))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function resolveAccountProvider(root, alias, env = process.env) {
  const record = accountRecord(root, alias);
  return accountToProviderEntry(record, env);
}

function allocateAccountHome(root) {
  const home = path.join(root, 'homes', crypto.randomUUID());
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

function saveAccount(root, input = {}) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const email = normalizeEmail(input.email);
  const label = String(input.label || '').trim().slice(0, 80);
  const orgName = String(input.orgName || '').trim().slice(0, 120);
  const subscriptionType = String(input.subscriptionType || 'claudeai').trim().slice(0, 64);
  const authKind = input.authKind === 'config-dir' ? 'config-dir' : 'oauth-token';
  const authHome = input.authHome ? path.resolve(input.authHome) : '';
  const identitySeed = String(input.accountUuid || email || input.identitySeed || authHome || label || crypto.randomUUID()).trim().toLowerCase();
  const key = input.key && /^[a-f0-9]{64}$/.test(input.key)
    ? input.key
    : crypto.createHash('sha256').update(`claude-official\0${identitySeed}`).digest('hex');

  const existingAll = records(root);
  const expectedAlias = String(input.expectedAlias || '').trim();
  if (expectedAlias) {
    const expected = existingAll.find((item) => !item.removed && item.alias === expectedAlias);
    if (expected && expected.key !== key && email && expected.email && expected.email !== email) {
      throw new Error(`登录了不同的 Claude 账号（${email}），原账号 ${expectedAlias} 未被覆盖，请使用“添加账号”`);
    }
  }

  const existing = existingAll.find((item) => item.key === key)
    || (expectedAlias ? existingAll.find((item) => !item.removed && item.alias === expectedAlias) : null);
  const finalKey = existing?.key || key;
  const baseAlias = normalizeAliasBase({ email, label, key: finalKey });
  let alias = existing?.alias || baseAlias;
  if (!existing && existingAll.some((item) => !item.removed && item.alias === alias)) {
    alias = `${baseAlias}--${finalKey.slice(0, 12)}`;
  }

  const { models, modelCapabilities } = normalizeModelCatalog(
    input.models?.length ? input.models : existing?.models,
    Object.keys(input.modelCapabilities || {}).length ? input.modelCapabilities : existing?.modelCapabilities,
  );
  const defaultModel = String(input.defaultModel ?? existing?.defaultModel ?? '').trim();
  const defaultEffort = accountEffort(input.defaultEffort ?? existing?.defaultEffort);
  const nowIso = new Date().toISOString();

  const record = {
    schemaVersion: 1,
    key: finalKey,
    alias,
    email: email || existing?.email || '',
    label: label || existing?.label || '',
    orgName: orgName || existing?.orgName || '',
    subscriptionType: subscriptionType || existing?.subscriptionType || 'claudeai',
    authKind,
    credentialSource: input.credentialSource || existing?.credentialSource || '',
    envKey: existing?.envKey || envKeyForAccount(finalKey),
    authHome: authHome || existing?.authHome || '',
    defaultModel,
    defaultEffort,
    models,
    modelCapabilities,
    removed: false,
    savedAt: existing?.savedAt || nowIso,
    updatedAt: nowIso,
  };
  writeJsonAtomic(path.join(root, finalKey, 'account.json'), record);
  return record;
}

function updateAccountCatalog(root, alias, { models, modelCapabilities, defaultModel, defaultEffort } = {}) {
  const existing = accountRecord(root, alias);
  const normalized = normalizeModelCatalog(
    models?.length ? models : existing.models,
    modelCapabilities && Object.keys(modelCapabilities).length ? modelCapabilities : existing.modelCapabilities,
  );
  const updated = {
    ...existing,
    models: normalized.models,
    modelCapabilities: normalized.modelCapabilities,
    ...(defaultModel ? { defaultModel: String(defaultModel).trim() } : {}),
    ...(defaultEffort !== undefined ? { defaultEffort: accountEffort(defaultEffort) } : {}),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(path.join(root, existing.key, 'account.json'), updated);
  return updated;
}

function removeAccount(root, alias) {
  const existing = accountRecord(root, alias);
  const updated = {
    ...existing,
    removed: true,
    removedAt: new Date().toISOString(),
  };
  writeJsonAtomic(path.join(root, existing.key, 'account.json'), updated);
  if (existing.authHome && existing.authHome.startsWith(path.resolve(root))) {
    try {
      fs.rmSync(existing.authHome, { recursive: true, force: true });
    } catch {}
  }
  return { removed: true, alias: existing.alias, envKey: existing.envKey };
}

module.exports = {
  ALIAS_RE,
  DEFAULT_OFFICIAL_MODELS,
  accountRecord,
  accountToProviderEntry,
  accountsRoot,
  allocateAccountHome,
  envKeyForAccount,
  listAccountProviders,
  listAccounts,
  readCredentialsFileToken,
  removeAccount,
  resolveAccountCredential,
  resolveAccountProvider,
  saveAccount,
  updateAccountCatalog,
};
