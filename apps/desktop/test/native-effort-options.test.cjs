const test = require('node:test');
const assert = require('node:assert/strict');

test('desktop discovery keeps explicit selections and does not borrow a similar model\'s levels', async t => {
  const previous = global.window;
  global.window = { bridgeDesktop: {} };
  t.after(() => { if (previous === undefined) delete global.window; else global.window = previous; });
  const { lookupClaudeEfforts, updateEffortSelectOptions, effortOptions, CLAUDE_HINTS, missingProviderOption } =
    await import('../src/renderer/effort-options.js');
  const caps = { opus: { supportedEffortLevels: ['novel'] }, default: { supportedEffortLevels: ['mid'] },
    fixed: { supportsEffort:false } };
  assert.equal(lookupClaudeEfforts('opus-experiment', caps), CLAUDE_HINTS);
  assert.deepEqual(lookupClaudeEfforts('OPUS', caps), ['novel']);
  assert.deepEqual(lookupClaudeEfforts('fixed', caps), []);
  const select = { value: 'saved_2' };
  updateEffortSelectOptions(select, ['high', 'medium']);
  assert.match(select.innerHTML, /value="saved_2" selected.*保留/);
  assert.equal(select.value, 'saved_2');
  updateEffortSelectOptions(select, ['high'], '');
  assert.equal(select.value, '');
  assert.match(select.innerHTML, /value="" selected/);
  assert.doesNotMatch(effortOptions(['<img>'], '"><b>'), /<img>|<b>/);
  assert.match(missingProviderOption([{ id:'second' }], 'first'), /value="first" selected/);
  assert.equal(missingProviderOption([{ id:'second' }], 'second'), '');
});

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { probeCodexLiveCapabilities } = require('../src/main/services/model-source.cjs');
const { probeClaudeLiveCapabilities } = require('../src/main/services/claude-providers.cjs');

test('Codex drawer refuses a broken custom channel without querying an unrelated official catalog', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-probe-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const stub = 'sample.' + Buffer.from(JSON.stringify({ sub: 'synthetic' })).toString('base64url') + '.sample';
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: {
    access_token: stub, id_token: stub, account_id: 'test-identity',
  }}));
  let requests = 0;
  const opts = { defaultCodexHome: home, clientVersion: '0.1.0', fetchImpl: async () => {
    requests++;
    return { ok: true, json: async () => ({ models: [{ slug: 'official-only', visibility: 'list' }] }) };
  } };
  await assert.rejects(probeCodexLiveCapabilities({ providerId: 'missing' }, opts), /missing/);
  fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "broken\n');
  await assert.rejects(probeCodexLiveCapabilities({}, opts), /配置/);
  fs.writeFileSync(path.join(home, 'config.toml'), 'model_provider = "custom"\n[model_providers.custom]\nname = "custom"\n');
  await assert.rejects(probeCodexLiveCapabilities({}, opts), /custom/);
  assert.equal(requests, 0);
  const success = await probeCodexLiveCapabilities({ providerId: 'openai' }, opts);
  assert.equal(success.providerId, 'openai');
  assert.equal(requests, 1);
});

test('Codex probe never impersonates a fixed CLI version or mistakes a malformed upstream result for an empty catalog', async () => {
  let count = 0;
  const opts = { defaultCodexHome: os.tmpdir(), accountTokens: async () => ({ accessToken: 'test', chatgptAccountId: 'test' }),
    fetchImpl: async () => { count++; return { ok: true, text: async () => '{}', json: async () => ({ models: [] }) }; } };
  await assert.rejects(probeCodexLiveCapabilities({ accountAlias: 'alias' }, opts), /版本/);
  assert.equal(count, 0);
  const raw = { providerId: 'fixture', baseUrl: 'https://fixture.invalid', apiKey: 'fixture' };
  await assert.rejects(probeCodexLiveCapabilities(raw, opts), /格式/);
  assert.equal(count, 1);
});

test('Claude distinguishes cached, empty, failed, and live model directories', async () => {
  const raw = { id: 'example', apiKey: 'sample', model: 'current', models: ['old'], baseUrl: 'https://fixture.invalid' };
  const opts = { claudePath: 'no-staged-binary', fetchImpl: async () => { throw new Error('down'); } };
  await assert.rejects(probeClaudeLiveCapabilities(raw, opts), /目录|模型/);
  const models = await probeClaudeLiveCapabilities(raw, { ...opts,
    probeCapabilities: async () => ({ models: ['from-cli'] }) });
  assert.deepEqual(models.models, ['from-cli']);
  assert.equal(models.source, 'claude-cli-live');
  const empty = await probeClaudeLiveCapabilities(raw, {
    ...opts, fetchImpl: async () => ({ ok: true, text: async () => '{"data":[]}' }),
  });
  assert.deepEqual(empty.models, []);
  await assert.rejects(probeClaudeLiveCapabilities(raw, {
    ...opts, fetchImpl: async () => ({ ok: true, text: async () => '{"other":1}' }),
  }), /格式|目录/);
});

test('S24 model replies preserve identity, distinguish genuine empty data and allow old valid shapes', async t => {
  const previous = global.window;
  global.window = { bridgeDesktop: {} };
  t.after(() => { if (previous === undefined) delete global.window; else global.window = previous; });
  const { checkedModelProbe } = await import('../src/renderer/effort-options.js');
  assert.throws(() => checkedModelProbe({ items: [] }, 'claude'), /格式无效/);
  assert.throws(() => checkedModelProbe({ models: [null] }, 'codex'), /格式无效/);
  assert.throws(() => checkedModelProbe({ models: [], ok: false }, 'antigravity'), /读取失败/);
  assert.throws(() => checkedModelProbe({ models: [], accountAlias: 'B' }, 'codex', { accountAlias: 'A' }), /不一致/);
  assert.throws(() => checkedModelProbe({ models: [], providerId: 'B' }, 'claude', { providerId: 'A' }), /不一致/);
  assert.deepEqual(checkedModelProbe({ models: [] }, 'codex').models, []);
  assert.deepEqual(checkedModelProbe({ models: ['new'] }, 'codex').models, [{ id: 'new' }]);
  assert.deepEqual(checkedModelProbe({ models: [{ id: 'new' }] }, 'claude').models, ['new']);
  assert.deepEqual(checkedModelProbe({ configOptions: [{ id: 'model' }] }, 'antigravity').models, []);
});

test('desktop Claude status returns a credential flag, never the credential, and ignores a late account catalog', async t => {
  const accounts = require('../../../src/claude/accounts.cjs');
  const { inspectClaudeProviders, resolveClaudeProvider } = require('../src/main/services/claude-providers.cjs');
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-public-state-'));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const root = accounts.accountsRoot(dataRoot);
  const account = accounts.saveAccount(root, { email: 'test@example.invalid', authKind: 'oauth-token', models: ['initial'] });
  const sentinel = require('node:crypto').randomUUID();
  const env = { [account.envKey]: sentinel };
  fs.writeFileSync(path.join(dataRoot, 'claude-providers.json'), JSON.stringify({ schemaVersion: 1, providers: [
    { id: 'test-channel', name: 'fixture', apiKey: sentinel, envKey: 'DEMO' },
  ] }));
  const inspected = inspectClaudeProviders(dataRoot, env);
  assert.equal(inspected.officialAccounts[0].credentialAvailable, true);
  assert.equal(resolveClaudeProvider(dataRoot, account.alias, env).oauthToken === sentinel, true);
  assert.equal(JSON.stringify(inspected).includes(sentinel), false);
  assert.equal(Object.hasOwn(inspected.officialAccounts[0], 'oauthToken'), false);
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const pending = probeClaudeLiveCapabilities({ providerId: account.alias }, {
    dataRoot, env, claudePath: 'synthetic', probeCapabilities: async () => {
      entered.resolve();
      await gate.promise;
      return { models: ['old'] };
    },
  });
  await entered.promise;
  env[account.envKey] = require('node:crypto').randomUUID();
  accounts.updateAccountCatalog(root, account.alias, { models: ['current'] });
  gate.resolve();
  await assert.rejects(pending, /变化/);
  assert.deepEqual(inspectClaudeProviders(dataRoot, env).officialAccounts[0].models, ['current']);
});
