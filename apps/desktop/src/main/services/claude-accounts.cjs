const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { readManagedBots } = require('./bot-setup.cjs');

const jobs = new Map();

function resolveEngineRoot(options = {}) {
  if (options.engineRoot && fs.existsSync(path.join(options.engineRoot, 'src', 'claude', 'accounts.cjs'))) {
    return options.engineRoot;
  }
  if (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'engine', 'src', 'claude', 'accounts.cjs'))) {
    return path.join(process.resourcesPath, 'engine');
  }
  return path.resolve(__dirname, '../../../../..');
}

function accountStore(options = {}) {
  return require(path.join(resolveEngineRoot(options), 'src', 'claude', 'accounts.cjs'));
}

function rootDir(options = {}) {
  return accountStore(options).accountsRoot(options.dataRoot || '');
}

function publicJob(job) {
  return job
    ? {
        status: job.status,
        alias: job.alias || '',
        label: job.label || '',
        error: job.error || '',
        expiresAt: job.expiresAt || '',
      }
    : null;
}

function cleanOfficialEnv(baseEnv = process.env, authHome = '') {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (
      /^(ANTHROPIC_|CLAUDE_PROVIDER_|CLAUDE_ACCOUNT_)/.test(key)
      || ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_EFFORT_LEVEL'].includes(key)
    ) {
      delete env[key];
    }
  }
  if (authHome) env.CLAUDE_CONFIG_DIR = authHome;
  return env;
}

function runClaudeAuthStatus(claudePath, authHome, options = {}) {
  if (typeof options.inspectAuthStatus === 'function') {
    return Promise.resolve(options.inspectAuthStatus(authHome));
  }
  return new Promise((resolve) => {
    execFile(
      claudePath,
      ['auth', 'status', '--json'],
      {
        windowsHide: true,
        timeout: Number(options.authStatusTimeoutMs || 15_000),
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
        env: cleanOfficialEnv(options.env || process.env, authHome),
      },
      (error, stdout) => {
        const text = String(stdout || '').trim();
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end >= start) {
          try {
            resolve(JSON.parse(text.slice(start, end + 1)));
            return;
          } catch {}
        }
        resolve({ loggedIn: false, error: error?.message || '无法读取 claude auth status' });
      },
    );
  });
}

async function probeOfficialCapabilities({ claudePath, home, provider, options = {} }) {
  if (typeof options.probeCapabilities === 'function') {
    return options.probeCapabilities({ claudePath, home, provider });
  }
  if (!claudePath) return null;
  const modUrl = pathToFileURL(path.join(resolveEngineRoot(options), 'src', 'claude', 'cli-client.mjs')).href;
  const { probeClaudeCapabilities } = await import(modUrl);
  return probeClaudeCapabilities({
    command: claudePath,
    cwd: home,
    home,
    provider,
    environment: options.env || process.env,
    timeoutMs: Number(options.probeTimeoutMs || 15_000),
  });
}

function claudeAccountState(options = {}) {
  const store = accountStore(options);
  const root = rootDir(options);
  const env = options.env || process.env;
  const bots = options.dataRoot
    ? readManagedBots(options.dataRoot).filter((bot) => bot.engine === 'claude')
    : [];
  const accounts = store.listAccounts(root, env).map((acc) => ({
    ...acc,
    boundBots: bots.filter((bot) => bot.provider?.id === acc.alias).map((bot) => bot.name),
  }));
  return {
    accountsRoot: root,
    accounts,
    accountLoginJob: publicJob(jobs.get(root)),
  };
}

function startClaudeAccountLogin(input = {}, options = {}) {
  const store = accountStore(options);
  const root = rootDir(options);
  const current = jobs.get(root);
  if (current?.status === 'running' || current?.status === 'finishing') {
    throw new Error('已有 Claude 官方账号正在登录，请先完成该登录');
  }
  const claudePath = String(options.claudePath || '').trim();
  if (!options.spawn && (!claudePath || !fs.existsSync(claudePath))) {
    throw new Error('Claude Code CLI 不可用，无法启动官方账号登录');
  }
  const expectedAlias = String(input.alias || '').trim();
  const label = String(input.label || '').trim().slice(0, 80);
  let existingRecord = null;
  if (expectedAlias) {
    existingRecord = store.accountRecord(root, expectedAlias);
  }
  // Keep CLAUDE_CONFIG_DIR path stable from creation so OS credential stores tied to configDir keep working.
  const reusedHome = existingRecord?.authHome && existingRecord.authHome.startsWith(path.resolve(root));
  const authHome = reusedHome
    ? (fs.mkdirSync(existingRecord.authHome, { recursive: true, mode: 0o700 }), existingRecord.authHome)
    : store.allocateAccountHome(root);

  const child = (options.spawn || spawn)(claudePath, ['auth', 'login', '--claudeai'], {
    windowsHide: true,
    stdio: 'ignore',
    env: cleanOfficialEnv(options.env || process.env, authHome),
  });

  const job = {
    authHome,
    reusedHome,
    alias: expectedAlias,
    label,
    status: 'running',
    error: '',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    child,
    timer: null,
  };
  jobs.set(root, job);

  const cleanupNewHome = () => {
    if (!reusedHome) {
      try { fs.rmSync(authHome, { recursive: true, force: true }); } catch {}
    }
  };

  const timer = setTimeout(() => {
    if (job.status !== 'running') return;
    job.status = 'timed-out';
    job.error = '官方浏览器登录超时（10 分钟），请重试';
    try { child.kill(); } catch {}
    job.child = null;
    cleanupNewHome();
  }, Number(options.loginTimeoutMs || 600_000));
  timer.unref?.();
  job.timer = timer;

  child.once('error', (error) => {
    clearTimeout(timer);
    job.child = null;
    if (job.status !== 'running') return;
    job.status = 'failed';
    job.error = `无法启动 Claude 官方登录：${error?.message || '未知错误'}`;
    cleanupNewHome();
  });

  child.once('exit', async (code) => {
    clearTimeout(timer);
    job.child = null;
    if (job.status !== 'running') return;
    if (code !== 0) {
      job.status = 'failed';
      job.error = `Claude 官方登录未完成（退出码 ${code}）`;
      cleanupNewHome();
      return;
    }
    job.status = 'finishing';
    try {
      const status = await runClaudeAuthStatus(claudePath, authHome, options);
      const token = store.readCredentialsFileToken(authHome);
      if (!status?.loggedIn && !token) {
        throw new Error('未检测到有效的 Claude 官方登录会话，请确认已在浏览器中完成授权');
      }
      let probed = null;
      try {
        probed = await probeOfficialCapabilities({
          claudePath,
          home: authHome,
          provider: {
            authMode: 'official',
            oauthToken: token,
            authHome,
          },
          options,
        });
      } catch {
        probed = null;
      }
      const email = String(status?.email || probed?.account?.email || existingRecord?.email || '').trim();
      const orgName = String(status?.orgName || probed?.account?.organizationName || existingRecord?.orgName || '').trim();
      const subscriptionType = String(status?.subscriptionType || probed?.account?.subscriptionType || 'claudeai').trim();
      const accountUuid = String(status?.accountUuid || status?.userId || '').trim();
      const models = probed?.models?.length ? probed.models : existingRecord?.models;
      const modelCapabilities = probed?.modelCapabilities && Object.keys(probed.modelCapabilities).length
        ? probed.modelCapabilities
        : existingRecord?.modelCapabilities;
      const defaultModel = existingRecord?.defaultModel || models?.[0] || 'opus';

      const saved = store.saveAccount(root, {
        email,
        label: label || existingRecord?.label || '',
        orgName,
        subscriptionType,
        accountUuid,
        authKind: token ? 'oauth-token' : 'config-dir',
        authHome,
        expectedAlias,
        models,
        modelCapabilities,
        defaultModel,
        defaultEffort: existingRecord?.defaultEffort || 'high',
      });
      if (token && typeof options.setCredential === 'function') {
        await options.setCredential(saved.envKey, token);
      }
      job.alias = saved.alias;
      job.status = 'completed';
      try { await options.onAccountSaved?.(saved); } catch {}
    } catch (error) {
      job.status = 'failed';
      job.error = String(error?.message || error || '保存 Claude 官方账号失败');
      cleanupNewHome();
    }
  });

  child.unref?.();
  return publicJob(job);
}

async function saveClaudeOAuthToken(input = {}, options = {}) {
  const store = accountStore(options);
  const root = rootDir(options);
  const oauthToken = String(input.oauthToken || '').trim();
  if (!oauthToken || /[\r\n\0]/.test(oauthToken)) {
    throw new Error('Claude OAuth Token 不能为空或包含换行');
  }
  if (oauthToken.length < 16) {
    throw new Error('Claude OAuth Token 格式过短，请粘贴完整的 `claude setup-token` 输出');
  }
  const expectedAlias = String(input.alias || '').trim();
  const label = String(input.label || '').trim().slice(0, 80);
  const existingRecord = expectedAlias ? store.accountRecord(root, expectedAlias) : null;
  const probeHome = path.join(root, '.probe');
  fs.mkdirSync(probeHome, { recursive: true, mode: 0o700 });

  const claudePath = String(options.claudePath || '').trim();
  if (!options.probeCapabilities && (!claudePath || !fs.existsSync(claudePath))) {
    throw new Error('Claude Code CLI 不可用，无法校验 OAuth Token');
  }

  let probed;
  try {
    probed = await probeOfficialCapabilities({
      claudePath,
      home: probeHome,
      provider: { authMode: 'official', oauthToken, authHome: probeHome },
      options,
    });
  } catch (error) {
    const clean = String(error?.message || error).replaceAll(oauthToken, '[redacted]');
    throw new Error(`Claude OAuth Token 校验失败：${clean}`);
  }
  if (!probed || (!probed.models?.length && !probed.account)) {
    throw new Error('Claude OAuth Token 未通过实时能力校验，请确认 Token 有效');
  }

  const email = String(input.email || probed.account?.email || existingRecord?.email || '').trim();
  const orgName = String(probed.account?.organizationName || existingRecord?.orgName || '').trim();
  const subscriptionType = String(probed.account?.subscriptionType || 'claudeai').trim();
  const defaultModel = String(input.defaultModel || existingRecord?.defaultModel || probed.models?.[0] || 'opus').trim();
  const defaultEffort = String(input.defaultEffort || existingRecord?.defaultEffort || 'high').trim();

  const saved = store.saveAccount(root, {
    email,
    label: label || existingRecord?.label || (!email ? 'Claude 官方订阅' : ''),
    orgName,
    subscriptionType,
    authKind: 'oauth-token',
    authHome: existingRecord?.authHome || '',
    expectedAlias,
    identitySeed: email || label || oauthToken.slice(0, 24),
    models: probed.models,
    modelCapabilities: probed.modelCapabilities,
    defaultModel,
    defaultEffort,
  });

  if (typeof options.setCredential !== 'function') {
    throw new Error('安全凭据存储不可用，无法加密保存 OAuth Token');
  }
  try {
    await options.setCredential(saved.envKey, oauthToken);
  } catch (error) {
    if (!existingRecord) {
      try { store.removeAccount(root, saved.alias); } catch {}
    }
    throw new Error(`保存加密凭据失败：${String(error?.message || error).replaceAll(oauthToken, '[redacted]')}`);
  }

  const envWithToken = { ...(options.env || process.env), [saved.envKey]: oauthToken };
  return {
    account: store.listAccounts(root, envWithToken).find((item) => item.alias === saved.alias) || saved,
    models: probed.models || [],
    modelCapabilities: probed.modelCapabilities || {},
    claudeCodeVersion: probed.claudeCodeVersion || '',
  };
}

async function forgetClaudeAccount(input = {}, options = {}) {
  const store = accountStore(options);
  const root = rootDir(options);
  const alias = String(input?.alias || '').trim();
  if (!alias) throw new Error('请指定要移除的 Claude 官方账号');
  const bots = options.dataRoot
    ? readManagedBots(options.dataRoot).filter((bot) => bot.engine === 'claude')
    : [];
  const bound = bots.filter((bot) => bot.provider?.id === alias);
  if (bound.length) {
    throw new Error(`请先将使用该账号的 Claude Bot 切换到其他渠道：${bound.map((b) => b.name).join('、')}`);
  }
  const removed = store.removeAccount(root, alias);
  if (removed.envKey && typeof options.setCredential === 'function') {
    await options.setCredential(removed.envKey, null).catch(() => {});
  }
  return removed;
}

function cancelClaudeAccountLogin(options = {}) {
  const root = rootDir(options);
  const job = jobs.get(root);
  if (!job || !['running', 'finishing'].includes(job.status)) {
    return { cancelled: false, accountLoginJob: publicJob(job) };
  }
  clearTimeout(job.timer);
  job.status = 'cancelled';
  job.error = '';
  const child = job.child;
  job.child = null;
  if (child) {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).unref?.();
      }
      child.kill?.();
    } catch {}
  }
  if (!job.reusedHome && job.authHome) {
    try { fs.rmSync(job.authHome, { recursive: true, force: true }); } catch {}
  }
  return { cancelled: true, accountLoginJob: publicJob(job) };
}

module.exports = {
  cancelClaudeAccountLogin,
  claudeAccountState,
  forgetClaudeAccount,
  saveClaudeOAuthToken,
  startClaudeAccountLogin,
};
