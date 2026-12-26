const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  cancelClaudeAccountLogin,
  claudeAccountState,
  forgetClaudeAccount,
  getActiveClaudeLoginUrl,
  isAllowedClaudeAuthUrl,
  saveClaudeOAuthToken,
  startClaudeAccountLogin,
  waitForClaudeLoginUrl,
} = require('../src/main/services/claude-accounts.cjs');
const { cancelAccountLogin, startAccountLogin } = require('../src/main/services/openai-accounts.cjs');
const { inspectAntigravityClients, openAntigravityLogin } = require('../src/main/services/antigravity.cjs');
const {
  inspectClaudeProviders,
  probeClaudeLiveCapabilities,
} = require('../src/main/services/claude-providers.cjs');
const { assignClaudeProvider, providerReference } = require('../src/main/services/claude-bots.cjs');
const { updateManagedBotConfig } = require('../src/main/services/bot-config-editor.cjs');
const { checkBotReadiness } = require('../src/main/services/bot-readiness.cjs');
const { processEnvironment } = require('../src/main/services/supervisor.cjs');
const { probeCodexLiveCapabilities } = require('../src/main/services/model-source.cjs');

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfb-v01033-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const workspaceRoot = path.join(root, 'workspaces');
  const engineRoot = path.resolve(__dirname, '..', '..', '..');
  const env = {};
  const credentials = new Map();
  return {
    root,
    dataRoot,
    workspaceRoot,
    engineRoot,
    env,
    credentials,
    readCredential: async (key) => credentials.get(key) || '',
    setCredential: async (key, secret) => {
      if (secret) {
        credentials.set(key, secret);
        env[key] = secret;
      } else {
        credentials.delete(key);
        delete env[key];
      }
    },
  };
}

test('v0.10.33: saveClaudeOAuthToken validates live probe, encrypts token, redacts errors, and integrates with bots & readiness', async (t) => {
  const fx = createFixture(t);
  const fakeToken = 'sk-ant-oat01-super-secret-oauth-token-value-123456';

  await assert.rejects(
    saveClaudeOAuthToken(
      { oauthToken: fakeToken },
      {
        ...fx,
        probeCapabilities: async () => {
          throw new Error(`auth failed for ${fakeToken}`);
        },
      },
    ),
    (err) => !String(err.message).includes(fakeToken) && String(err.message).includes('[redacted]'),
  );

  const saved = await saveClaudeOAuthToken(
    { label: 'Max 主号', oauthToken: fakeToken },
    {
      ...fx,
      probeCapabilities: async ({ provider }) => {
        assert.equal(provider.authMode, 'official');
        assert.equal(provider.oauthToken, fakeToken);
        return {
          models: ['claude-opus-5-5', 'opus', 'sonnet'],
          modelCapabilities: {
            'claude-opus-5-5': {
              value: 'opus',
              resolvedModel: 'claude-opus-5-5',
              supportedEffortLevels: ['low', 'medium', 'high', 'max'],
              supportsAdaptiveThinking: true,
            },
          },
          account: { email: 'alice@example.com', subscriptionType: 'max' },
          claudeCodeVersion: '2.1.332',
        };
      },
    },
  );

  assert.equal(saved.account.alias, 'claude-alice@example.com');
  assert.equal(saved.account.credentialAvailable, true);
  assert.equal(fx.credentials.get(saved.account.envKey), fakeToken);

  // Saved account appears in claudeAccountState & inspectClaudeProviders().officialAccounts (without breaking providers[])
  const acctState = claudeAccountState(fx);
  assert.equal(acctState.accounts.length, 1);
  assert.equal(acctState.accounts[0].alias, 'claude-alice@example.com');
  const inspected = inspectClaudeProviders(fx.dataRoot, fx.env);
  assert.equal(inspected.providers.length, 0);
  assert.equal(inspected.officialAccounts.length, 1);
  assert.equal(inspected.officialAccounts[0].authMode, 'official');
  assert.equal(inspected.allProviders.length, 1);

  // providerReference, assignClaudeProvider, updateManagedBotConfig, supervisor, readiness all work with official account
  const ref = providerReference({ providerId: 'claude-alice@example.com', model: 'claude-opus-5-5', reasoning: 'max' }, fx);
  assert.equal(ref.authMode, 'official');
  assert.equal(ref.wireApi, 'claude-official');

  const botDir = path.join(fx.dataRoot, 'managed-bots', 'claude-1');
  const claudeHome = path.join(fx.dataRoot, 'claude-homes', 'claude-1');
  fs.mkdirSync(botDir, { recursive: true });
  fs.mkdirSync(claudeHome, { recursive: true });
  const botConfigPath = path.join(botDir, 'bot.json');
  fs.writeFileSync(botConfigPath, JSON.stringify({
    schemaVersion: 2,
    name: 'claude-1',
    label: 'Claude 1',
    profile: 'claude-1',
    engine: 'claude',
    appId: 'cli_test123',
    claudeHome,
    provider: { mode: 'claude', id: 'old-prov', model: 'claude-opus-5-5', reasoning: 'high' },
    claude: { permissionMode: 'bypassPermissions' },
  }, null, 2));

  assignClaudeProvider(
    { providerId: 'claude-alice@example.com', model: 'claude-opus-5-5', reasoning: 'max', botNames: ['claude-1'] },
    fx,
    [{ name: 'claude-1', engine: 'claude', configPath: botConfigPath }],
  );
  const afterAssign = JSON.parse(fs.readFileSync(botConfigPath, 'utf8'));
  assert.equal(afterAssign.provider.authMode, 'official');
  assert.equal(afterAssign.provider.id, 'claude-alice@example.com');

  const editRes = await updateManagedBotConfig(
    { name: 'claude-1', providerId: 'claude-alice@example.com', model: 'sonnet', reasoning: 'high' },
    { dataRoot: fx.dataRoot, env: fx.env, inspectBots: async () => [{ name: 'claude-1', online: false, activeRunCount: 0 }] },
  );
  assert.equal(editRes.applied, 'saved-offline');
  assert.equal(editRes.bot.provider.authMode, 'official');
  assert.equal(editRes.bot.provider.model, 'sonnet');

  const envOut = processEnvironment(
    { dataRoot: fx.dataRoot, localAppData: fx.root, nodePath: process.execPath, larkCliPath: 'lark', platform: 'win32' },
    { name: 'claude-1', engine: 'claude', claudeHome, configPath: botConfigPath, provider: afterAssign.provider },
  );
  assert.equal(envOut.CLAUDE_FEISHU_ACCOUNTS_ROOT, path.join(fx.dataRoot, 'claude-accounts'));

  const readiness = await checkBotReadiness('claude-1', {
    dataRoot: fx.dataRoot,
    larkCliPath: 'lark',
    claudeAvailable: true,
    claudeProviders: inspected,
    engineAvailable: true,
    runLarkCli: async (_cli, args) => ({
      stdout: JSON.stringify(
        args[0] === 'whoami'
          ? { identity: 'bot', available: true, tokenStatus: 'ready' }
          : args[0] === 'auth'
            ? { identities: { bot: { available: true, verified: true } } }
            : { code: 0, data: { scopes: [] } },
      ),
    }),
  });
  assert.equal(readiness.checks.find((c) => c.id === 'provider').status, 'good');

  // Cannot forget while bound to claude-1
  await assert.rejects(forgetClaudeAccount({ alias: 'claude-alice@example.com' }, fx), /切换到其他渠道/);

  // Rebind bot away, then forget succeeds and wipes credential
  fs.writeFileSync(botConfigPath, JSON.stringify({ ...afterAssign, provider: { id: 'other' } }, null, 2));
  const removed = await forgetClaudeAccount({ alias: 'claude-alice@example.com' }, fx);
  assert.equal(removed.removed, true);
  assert.equal(fx.credentials.has(saved.account.envKey), false);
});

test('v0.10.33: startClaudeAccountLogin settles credentials from CLAUDE_CONFIG_DIR and updates live catalog', async (t) => {
  const fx = createFixture(t);
  let spawnedChild = null;
  let capturedEnv = null;
  let savedCallbackAlias = '';

  const job = startClaudeAccountLogin(
    { label: 'Pro Work' },
    {
      ...fx,
      claudePath: 'claude',
      spawn: (_cmd, args, opts) => {
        assert.deepEqual(args, ['auth', 'login', '--claudeai']);
        capturedEnv = opts.env;
        spawnedChild = new EventEmitter();
        spawnedChild.kill = () => {};
        spawnedChild.unref = () => {};
        return spawnedChild;
      },
      inspectAuthStatus: async (authHome) => {
        fs.writeFileSync(
          path.join(authHome, '.credentials.json'),
          JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-browser-flow-token-999999' } }),
        );
        return { loggedIn: true, email: 'bob@example.com', subscriptionType: 'pro' };
      },
      probeCapabilities: async () => ({
        models: ['claude-sonnet-5-5', 'sonnet'],
        modelCapabilities: {
          'claude-sonnet-5-5': { supportedEffortLevels: ['low', 'medium', 'high'] },
        },
        claudeCodeVersion: '2.1.332',
      }),
      onAccountSaved: async (saved) => { savedCallbackAlias = saved.alias; },
    },
  );
  assert.equal(job.status, 'running');
  assert.ok(capturedEnv.CLAUDE_CONFIG_DIR.startsWith(path.join(fx.dataRoot, 'claude-accounts', 'homes')));
  spawnedChild.emit('exit', 0);
  await new Promise((r) => setTimeout(r, 50));

  const state = claudeAccountState(fx);
  assert.equal(state.accountLoginJob.status, 'completed');
  assert.equal(savedCallbackAlias, 'claude-bob@example.com');
  assert.equal(state.accounts.length, 1);
  assert.equal(state.accounts[0].credentialSource, 'browser');
  assert.equal(state.accounts[0].credentialAvailable, true);
  assert.equal(fx.credentials.has(state.accounts[0].envKey), false, "no frozen copy of a rotating browser credential");
  assert.equal(JSON.parse(fs.readFileSync(path.join(state.accounts[0].authHome, '.credentials.json'), 'utf8'))
    .claudeAiOauth.accessToken, 'sk-ant-oat01-browser-flow-token-999999');

  // probeClaudeLiveCapabilities refreshes official account catalog
  const live = await probeClaudeLiveCapabilities(
    { providerId: 'claude-bob@example.com', authMode: 'official' },
    {
      ...fx,
      probeCapabilities: async () => ({
        models: ['claude-opus-5-5', 'claude-sonnet-5-5'],
        modelCapabilities: { 'claude-opus-5-5': { supportedEffortLevels: ['low', 'high', 'max'] } },
        claudeCodeVersion: '2.1.333',
      }),
    },
  );
  assert.deepEqual(live.models, ['claude-opus-5-5', 'claude-sonnet-5-5']);
  const refreshed = claudeAccountState(fx).accounts[0];
  assert.deepEqual(refreshed.models, ['claude-opus-5-5', 'claude-sonnet-5-5']);
});

test('v0.10.33: probeCodexLiveCapabilities returns live upstream efforts for OpenAI accounts and fallback for third-party providers', async (t) => {
  const fx = createFixture(t);
  const liveOfficial = await probeCodexLiveCapabilities(
    { accountAlias: 'openai-demo@example.com' },
    {
      engineRoot: fx.engineRoot,
      defaultCodexHome: path.join(fx.root, '.codex'),
      clientVersion: '0.118.0',
      accountTokens: async () => ({ accessToken: 'tok-live', chatgptAccountId: 'acct-1' }),
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          models: [
            {
              slug: 'gpt-5.6-live',
              display_name: 'GPT-5.6 Live',
              visibility: 'list',
              default_reasoning_level: 'high',
              supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'xhigh' }],
            },
          ],
        }),
      }),
    },
  );
  assert.equal(liveOfficial.source, 'openai-account');
  assert.equal(liveOfficial.models[0].id, 'gpt-5.6-live');
  assert.equal(liveOfficial.models[0].liveEfforts, true);
  assert.deepEqual(liveOfficial.models[0].supportedReasoningEfforts, ['low', 'high', 'xhigh']);

  const codexHome = path.join(fx.root, 'codex-home');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), [
    'model_provider = "customprov"',
    '[model_providers.customprov]',
    'name = "Custom"',
    'base_url = "https://api.custom.invalid/v1"',
    'env_key = "CUSTOM_KEY"',
    'wire_api = "responses"',
  ].join('\n'));
  const liveThird = await probeCodexLiveCapabilities(
    { codexHome, providerId: 'customprov' },
    {
      engineRoot: fx.engineRoot,
      envValue: (k) => (k === 'CUSTOM_KEY' ? 'sk-custom' : ''),
      fetchImpl: async () => ({
        ok: true,
        text: async () => JSON.stringify({ data: [{ id: 'gpt-5.6-sol' }] }),
      }),
    },
  );
  assert.equal(liveThird.source, 'provider-api');
  assert.equal(liveThird.models[0].id, 'gpt-5.6-sol');
  assert.equal(liveThird.models[0].liveEfforts, false);
  assert.ok(liveThird.models[0].supportedReasoningEfforts.length > 0);
});

test('v0.10.33: desktop main, preload, and renderer ipc expose all 5 new account and live capability channels', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload', 'index.cjs'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ipc.js'), 'utf8');
  const required = [
    ['claudeAddAccount', 'desktop:claude-add-account'],
    ['claudeOpenLoginUrl', 'desktop:claude-open-login-url'],
    ['claudeCopyLoginUrl', 'desktop:claude-copy-login-url'],
    ['claudeCancelAccountLogin', 'desktop:claude-cancel-account-login'],
    ['claudeSaveOAuthToken', 'desktop:claude-save-oauth-token'],
    ['claudeForgetAccount', 'desktop:claude-forget-account'],
    ['claudeProbeCapabilities', 'desktop:claude-probe-capabilities'],
    ['codexProbeCapabilities', 'desktop:codex-probe-capabilities'],
    ['cancelOpenAiAccountLogin', 'desktop:cancel-openai-account-login'],
  ];
  for (const [method, channel] of required) {
    assert.ok(mainSrc.includes(`'${channel}'`) || mainSrc.includes(`"${channel}"`), `main missing ${channel}`);
    assert.ok(preloadSrc.includes(`${method}:`), `preload missing ${method}`);
    assert.ok(preloadSrc.includes(channel), `preload missing ${channel}`);
    assert.ok(ipcSrc.includes(`${method}:`), `renderer ipc missing ${method}`);
  }
});

test('v0.10.34: cancelClaudeAccountLogin, cancelAccountLogin, and inspectAntigravityClients handle cancellation and empty process lists cleanly', async (t) => {
  const fx = createFixture(t);
  let claudeKilled = false;
  let claudeHomeDir = '';
  startClaudeAccountLogin({}, {
    ...fx,
    claudePath: 'claude',
    spawn: (_cmd, _args, opts) => {
      claudeHomeDir = opts.env.CLAUDE_CONFIG_DIR;
      const child = new EventEmitter();
      child.kill = () => { claudeKilled = true; };
      child.unref = () => {};
      return child;
    },
  });
  const cancelledClaude = cancelClaudeAccountLogin(fx);
  assert.equal(cancelledClaude.cancelled, true);
  assert.equal(cancelledClaude.accountLoginJob.status, 'cancelled');
  assert.equal(claudeKilled, true);
  assert.equal(fs.existsSync(claudeHomeDir), false);

  let openaiKilled = false;
  const codexHome = path.join(fx.root, '.codex');
  fs.mkdirSync(codexHome, { recursive: true });
  const fakeCodex = path.join(fx.root, 'codex.exe');
  fs.writeFileSync(fakeCodex, 'stub');
  startAccountLogin({}, {
    engineRoot: fx.engineRoot,
    defaultCodexHome: codexHome,
    codexPath: fakeCodex,
    spawn: () => {
      const child = new EventEmitter();
      child.kill = () => { openaiKilled = true; };
      child.unref = () => {};
      return child;
    },
  });
  const cancelledOpenAi = cancelAccountLogin({ engineRoot: fx.engineRoot, defaultCodexHome: codexHome });
  assert.equal(cancelledOpenAi.cancelled, true);
  assert.equal(cancelledOpenAi.accountLoginJob.status, 'cancelled');
  assert.equal(openaiKilled, true);

  const emptyClients = await inspectAntigravityClients({
    platform: 'win32',
    execFile: (_cmd, args, _opts, cb) => {
      assert.match(args.join(' '), /exit 0/);
      cb(null, '[]');
    },
  });
  assert.deepEqual(emptyClients, []);
});

test('v0.10.35: Claude browser bridge captures localhost callback URL, invokes openExternal, validates origins, and cleans up bridge files', async (t) => {
  assert.equal(isAllowedClaudeAuthUrl('https://claude.com/cai/oauth/authorize?code=true'), true);
  assert.equal(isAllowedClaudeAuthUrl('https://claude.ai/oauth/authorize?code=true'), true);
  assert.equal(isAllowedClaudeAuthUrl('https://console.anthropic.com/oauth/authorize'), true);
  assert.equal(isAllowedClaudeAuthUrl('http://claude.ai/oauth/authorize'), false);
  assert.equal(isAllowedClaudeAuthUrl('https://evil.example.com/oauth/authorize'), false);
  assert.equal(isAllowedClaudeAuthUrl('javascript:alert(1)'), false);

  const fx = createFixture(t);
  const openedUrls = [];
  let capturedEnv = null;
  let spawnedChild = null;
  const oauthUrl = 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback&state=abc123';

  startClaudeAccountLogin({}, {
    ...fx,
    claudePath: 'claude',
    openExternal: async (url) => { openedUrls.push(url); },
    spawn: (_cmd, _args, opts) => {
      capturedEnv = opts.env;
      spawnedChild = new EventEmitter();
      spawnedChild.stdout = new EventEmitter();
      spawnedChild.stderr = new EventEmitter();
      spawnedChild.stdin = new EventEmitter();
      spawnedChild.kill = () => {};
      spawnedChild.unref = () => {};
      // Simulate Claude CLI invoking BROWSER bridge with localhost callback URL shortly after stdout prints manual URL
      setTimeout(() => {
        spawnedChild.stdout.emit('data', 'Opening browser to sign in...\nhttps://claude.ai/oauth/authorize?manual-only\n');
        fs.writeFileSync(opts.env.CFB_CLAUDE_LOGIN_URL_FILE, oauthUrl, 'utf8');
      }, 30);
      return spawnedChild;
    },
  });

  assert.ok(capturedEnv.BROWSER && fs.existsSync(capturedEnv.BROWSER));
  const waited = await waitForClaudeLoginUrl(fx, 1500);
  assert.equal(waited.authUrl, oauthUrl);
  assert.equal(getActiveClaudeLoginUrl(fx), oauthUrl);
  assert.deepEqual(openedUrls, [oauthUrl]);

  // Cancelling clears authUrl and removes bridge files cleanly
  const cancelled = cancelClaudeAccountLogin(fx);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.accountLoginJob.authUrl, '');
  assert.equal(getActiveClaudeLoginUrl(fx), '');
  assert.equal(fs.existsSync(capturedEnv.BROWSER), false);

  // Stdout fallback still works if BROWSER bridge does not fire
  const fallbackOpened = [];
  let fallbackChild = null;
  startClaudeAccountLogin({}, {
    ...fx,
    claudePath: 'claude',
    stdoutFallbackDelayMs: 60,
    openExternal: async (url) => { fallbackOpened.push(url); },
    spawn: () => {
      fallbackChild = new EventEmitter();
      fallbackChild.stdout = new EventEmitter();
      fallbackChild.stderr = new EventEmitter();
      fallbackChild.stdin = new EventEmitter();
      fallbackChild.kill = () => {};
      fallbackChild.unref = () => {};
      setTimeout(() => {
        fallbackChild.stdout.emit('data', 'If the browser did not open, visit:\nhttps://claude.ai/oauth/authorize?z-fallback123\n');
      }, 15);
      return fallbackChild;
    },
  });
  const fallbackJob = await waitForClaudeLoginUrl(fx, 1000);
  assert.equal(fallbackJob.authUrl, 'https://claude.ai/oauth/authorize?z-fallback123');
  assert.deepEqual(fallbackOpened, ['https://claude.ai/oauth/authorize?z-fallback123']);
  cancelClaudeAccountLogin(fx);
});

test('v0.10.35: openAntigravityLogin launches a real console window via Start-Process -PassThru instead of detached PowerShell', async (t) => {
  const fx = createFixture(t);
  let capturedCmd = '';
  let capturedArgs = null;
  let capturedEnv = null;

  const result = await openAntigravityLogin({
    dataRoot: fx.dataRoot,
    platform: 'win32',
    inspectRuntime: async () => ({ available: true, runtimePath: 'C:\\Tools\\agy.exe', version: '1.5.18' }),
    inspectExternalClients: async () => [],
    execFileSync: (cmd, args, opts) => {
      capturedCmd = cmd;
      capturedArgs = args;
      capturedEnv = opts.env;
      return `${process.pid}`;
    },
  });

  assert.equal(result.opened, true);
  assert.equal(result.pid, process.pid);
  assert.equal(capturedCmd, 'powershell.exe');
  assert.ok(capturedArgs.includes('-Command'));
  const launcher = capturedArgs[capturedArgs.indexOf('-Command') + 1];
  assert.match(launcher, /Start-Process -FilePath 'powershell\.exe'/);
  assert.match(launcher, /-PassThru/);
  assert.equal(capturedEnv.GEMINI_API_KEY, undefined);
  assert.equal(capturedEnv.GOOGLE_API_KEY, undefined);
  assert.equal(capturedEnv.GOOGLE_GEMINI_BASE_URL, undefined);

  const session = JSON.parse(fs.readFileSync(path.join(fx.dataRoot, 'antigravity-login-session.json'), 'utf8'));
  assert.equal(session.pid, process.pid);
  fs.rmSync(path.join(fx.dataRoot, 'antigravity-login-session.json'), { force: true });
});
