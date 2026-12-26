const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const TOML = require("smol-toml");
const {
  addGlobalProvider,
  applyGlobalProviderRemoval,
  inspectProviderCatalog,
  listProviderModels,
  previewGlobalProviderRemoval,
  providerSyncPlan,
  removeProviderDefinition,
  replaceGlobalProviderKey,
} = require("../src/main/services/provider-manager.cjs");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-provider-manager-"));
  const codexHome = path.join(root, "global");
  const dataRoot = path.join(root, "data");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, "config.toml"), [
    'model = "gpt-test"',
    'model_provider = "existing"',
    '',
    '[mcp_servers.keep]',
    'command = "keep.exe"',
    '',
    '[model_providers.existing]',
    'name = "Existing"',
    'base_url = "https://existing.example/v1"',
    'wire_api = "responses"',
    'env_key = "EXISTING_API_KEY"',
    '',
  ].join("\n"));
  return { root, codexHome, dataRoot };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test("lists every global Provider without exposing key values", () => {
  const value = fixture();
  try {
    const catalog = inspectProviderCatalog(value.codexHome, { EXISTING_API_KEY: "top-secret" });
    assert.equal(catalog.providers.length, 1);
    assert.equal(catalog.providers[0].credentialAvailable, true);
    assert.equal(JSON.stringify(catalog).includes("top-secret"), false);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("removes one Provider block without rewriting unrelated TOML", () => {
  const value = fixture();
  try {
    const original = fs.readFileSync(path.join(value.codexHome, "config.toml"), "utf8");
    const next = removeProviderDefinition(original, "existing", true);
    assert.doesNotMatch(next, /model_providers\.existing|model_provider\s*=|model\s*=/);
    assert.match(next, /\[mcp_servers\.keep\]\ncommand = "keep\.exe"/);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("removes a quoted Provider and its nested tables without touching the next table", () => {
  const source = [
    '# keep this comment',
    '[model_providers."company.api"]',
    'name = "Company"',
    '[model_providers."company.api".http_headers]',
    'x-client = "desktop"',
    '[model_providers.other]',
    'name = "Other"',
    '',
  ].join("\n");
  const next = removeProviderDefinition(source, "company.api");
  assert.doesNotMatch(next, /company\.api|x-client/);
  assert.match(next, /# keep this comment/);
  assert.match(next, /\[model_providers\.other\]\nname = "Other"/);
});

test("deletes an unused Provider from global and managed-space configs with its exclusive key", async () => {
  const value = fixture();
  const targetHome = path.join(value.root, "target");
  const botRoot = path.join(value.dataRoot, "managed-bots", "assistant-1");
  const environmentWrites = [];
  try {
    fs.mkdirSync(targetHome, { recursive: true });
    fs.mkdirSync(botRoot, { recursive: true });
    fs.writeFileSync(path.join(targetHome, "config.toml"), [
      'model_provider = "other"',
      '[model_providers.existing]',
      'name = "Existing"',
      'base_url = "https://existing.example/v1"',
      'wire_api = "responses"',
      'env_key = "EXISTING_API_KEY"',
      '[mcp_servers.keep]',
      'command = "keep.exe"',
      '',
    ].join("\n"));
    fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({
      name: "assistant-1", codexHomeMode: "isolated", codexHome: targetHome,
      provider: { mode: "global", id: "other" },
    }));
    const preview = previewGlobalProviderRemoval("existing", {
      codexHome: value.codexHome,
      dataRoot: value.dataRoot,
    });
    assert.equal(preview.managedSpaces.length, 1);
    assert.equal(preview.canDeleteApiKey, true);
    assert.deepEqual(preview.blockers, []);
    const result = await applyGlobalProviderRemoval({
      id: "existing", removeFromManagedSpaces: true, deleteApiKey: true,
    }, {
      codexHome: value.codexHome,
      dataRoot: value.dataRoot,
      readUserEnvironmentVariable: async () => "old-secret",
      setUserEnvironmentVariable: async (name, secret) => environmentWrites.push([name, secret]),
    });
    assert.equal(result.removedFromManagedSpaces, 1);
    assert.equal(result.apiKeyDeleted, true);
    assert.deepEqual(environmentWrites, [["EXISTING_API_KEY", null]]);
    for (const configPath of [path.join(value.codexHome, "config.toml"), path.join(targetHome, "config.toml")]) {
      const content = fs.readFileSync(configPath, "utf8");
      assert.doesNotMatch(content, /model_providers\.existing/);
      assert.match(content, /mcp_servers\.keep/);
    }
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("blocks Provider removal while a managed Bot still references it", async () => {
  const value = fixture();
  const botRoot = path.join(value.dataRoot, "managed-bots", "assistant-1");
  try {
    fs.mkdirSync(botRoot, { recursive: true });
    fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({
      name: "assistant-1", codexHomeMode: "shared", codexHome: value.codexHome,
      provider: { mode: "current" },
    }));
    const preview = previewGlobalProviderRemoval("existing", { codexHome: value.codexHome, dataRoot: value.dataRoot });
    assert.equal(preview.referencedBots.length, 1);
    await assert.rejects(() => applyGlobalProviderRemoval({ id: "existing" }, {
      codexHome: value.codexHome, dataRoot: value.dataRoot,
    }), /仍有 1 个客户端 Bot 引用/);
    assert.match(fs.readFileSync(path.join(value.codexHome, "config.toml"), "utf8"), /model_providers\.existing/);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("does not delete an API key shared by another Provider", async () => {
  const value = fixture();
  try {
    fs.appendFileSync(path.join(value.codexHome, "config.toml"), [
      '[model_providers.other]',
      'name = "Other"',
      'base_url = "https://other.example/v1"',
      'wire_api = "responses"',
      'env_key = "EXISTING_API_KEY"',
      '',
    ].join("\n"));
    const preview = previewGlobalProviderRemoval("existing", { codexHome: value.codexHome, dataRoot: value.dataRoot });
    assert.equal(preview.canDeleteApiKey, false);
    assert.deepEqual(preview.otherEnvironmentReferences, ["other"]);
    await assert.rejects(() => applyGlobalProviderRemoval({ id: "existing", deleteApiKey: true }, {
      codexHome: value.codexHome, dataRoot: value.dataRoot,
    }), /仍被其他 Provider 引用/);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("rolls back global configuration when managed-space Provider removal fails", async () => {
  const value = fixture();
  const targetHome = path.join(value.root, "target");
  const botRoot = path.join(value.dataRoot, "managed-bots", "assistant-1");
  try {
    fs.mkdirSync(targetHome, { recursive: true });
    fs.mkdirSync(botRoot, { recursive: true });
    const targetText = [
      'model_provider = "other"',
      '[model_providers.existing]',
      'name = "Existing"',
      'base_url = "https://existing.example/v1"',
      'wire_api = "responses"',
      'env_key = "EXISTING_API_KEY"',
      '',
    ].join("\n");
    fs.writeFileSync(path.join(targetHome, "config.toml"), targetText);
    fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({
      name: "assistant-1", codexHomeMode: "isolated", codexHome: targetHome,
      provider: { mode: "global", id: "other" },
    }));
    const globalPath = path.join(value.codexHome, "config.toml");
    const globalText = fs.readFileSync(globalPath, "utf8");
    let writes = 0;
    await assert.rejects(() => applyGlobalProviderRemoval({ id: "existing" }, {
      codexHome: value.codexHome,
      dataRoot: value.dataRoot,
      writeTextAtomic: (destination, content) => {
        writes += 1;
        if (writes === 2) throw new Error("disk full");
        fs.writeFileSync(destination, content);
      },
    }), /已回滚/);
    assert.equal(fs.readFileSync(globalPath, "utf8"), globalText);
    assert.equal(fs.readFileSync(path.join(targetHome, "config.toml"), "utf8"), targetText);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("adds a Provider atomically and stores its key outside TOML", async () => {
  const value = fixture();
  const writes = [];
  try {
    const result = await addGlobalProvider({ id: "new", name: "New", baseUrl: "https://new.example/v1", envKey: "NEW_API_KEY", apiKey: "secret" }, {
      codexHome: value.codexHome,
      readUserEnvironmentVariable: async () => "",
      setUserEnvironmentVariable: async (name, secret) => writes.push([name, secret]),
    });
    const text = fs.readFileSync(path.join(value.codexHome, "config.toml"), "utf8");
    assert.match(text, /model_providers\.new/);
    assert.match(text, /mcp_servers\.keep/);
    assert.equal(text.includes("secret"), false);
    assert.deepEqual(writes, [["NEW_API_KEY", "secret"]]);
    assert.equal(JSON.stringify(result).includes("secret"), false);
    await assert.rejects(() => addGlobalProvider({ id: "new", baseUrl: "https://new.example/v1", envKey: "NEW_API_KEY", apiKey: "secret" }, {
      codexHome: value.codexHome,
      readUserEnvironmentVariable: async () => "",
      setUserEnvironmentVariable: async () => {},
    }), /已存在/);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("validates Chat Completions and stores a client-proxy Responses endpoint", async () => {
  const value = fixture();
  const writes = [];
  let committed = false;
  let preparedModels = [];
  try {
    const fetchImpl = async (url) => url.endsWith("/models")
      ? response(200, { data: [{ id: "qwen-test" }] })
      : response(200, { id: "chat_1", choices: [{ message: { content: "OK" } }] });
    const input = {
      id: "qwen", name: "Qwen", baseUrl: "https://chat.example/v1", envKey: "QWEN_API_KEY",
      apiKey: "secret", model: "qwen-test", wireApi: "chat",
    };
    const probe = await require("../src/main/services/provider-manager.cjs").probeProvider(input, { fetchImpl });
    assert.equal(probe.wireApi, "chat");
    await addGlobalProvider(input, {
      codexHome: value.codexHome,
      fetchImpl,
      readUserEnvironmentVariable: async () => "",
      setUserEnvironmentVariable: async (name, secret) => writes.push([name, secret]),
      prepareProtocolProxyProvider: (_provider, _defaultModel, models) => {
        preparedModels = models;
        return {
        codexProvider: { id: "qwen", name: "Qwen", baseUrl: "http://127.0.0.1:18788/v1", envKey: "QWEN_API_KEY", wireApi: "responses" },
        commit: async () => { committed = true; }, rollback: async () => {},
        };
      },
    });
    const text = fs.readFileSync(path.join(value.codexHome, "config.toml"), "utf8");
    assert.match(text, /base_url = "http:\/\/127\.0\.0\.1:18788\/v1"/);
    assert.match(text, /wire_api = "responses"/);
    assert.doesNotMatch(text, /chat\.example|secret/);
    assert.equal(committed, true);
    assert.deepEqual(preparedModels.map((item) => item.id), ["qwen-test"]);
    assert.deepEqual(writes, [["QWEN_API_KEY", "secret"]]);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("restores an absent user key when writing a new Provider fails", async () => {
  const value = fixture();
  const writes = [];
  try {
    await assert.rejects(() => addGlobalProvider({
      id: "broken",
      baseUrl: "https://broken.example/v1",
      envKey: "BROKEN_API_KEY",
      apiKey: "new-secret",
    }, {
      codexHome: value.codexHome,
      readUserEnvironmentVariable: async () => "",
      setUserEnvironmentVariable: async (name, secret) => writes.push([name, secret]),
      writeTextAtomic: () => { throw new Error("disk full"); },
    }), /disk full/);
    assert.deepEqual(writes, [["BROKEN_API_KEY", "new-secret"], ["BROKEN_API_KEY", null]]);
    assert.equal(fs.readFileSync(path.join(value.codexHome, "config.toml"), "utf8").includes("broken"), false);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("replaces a key directly without requiring a model request", async () => {
  const value = fixture();
  const writes = [];
  let calls = 0;
  try {
    const fetchImpl = async (url) => {
      calls += 1;
      return url.endsWith("/models")
        ? response(200, { data: [{ id: "gpt-test" }] })
        : response(200, { id: "resp_1" });
    };
    const result = await replaceGlobalProviderKey({ id: "existing", apiKey: "new-secret" }, {
      codexHome: value.codexHome,
      fetchImpl,
      readUserEnvironmentVariable: async () => "old-secret",
      setUserEnvironmentVariable: async (name, secret) => writes.push([name, secret]),
    });
    assert.equal(result.validation, "not-requested");
    assert.equal(result.requiresBotRestart, true);
    assert.equal(calls, 0);
    assert.deepEqual(writes, [["EXISTING_API_KEY", "new-secret"]]);
    assert.equal(JSON.stringify(result).includes("new-secret"), false);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("syncs definitions only to client-managed isolated Codex Homes", () => {
  const value = fixture();
  try {
    const botRoot = path.join(value.dataRoot, "managed-bots", "assistant-1");
    const targetHome = path.join(value.root, "target");
    fs.mkdirSync(botRoot, { recursive: true });
    fs.mkdirSync(targetHome, { recursive: true });
    fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({ name: "assistant-1", codexHomeMode: "isolated", codexHome: targetHome }));
    fs.writeFileSync(path.join(targetHome, "config.toml"), '[mcp_servers.keep]\ncommand = "keep.exe"\n');
    const preview = providerSyncPlan({ codexHome: value.codexHome, dataRoot: value.dataRoot }, false);
    assert.equal(preview.targetCount, 1);
    assert.equal(preview.addCount, 1);
    assert.equal(preview.writtenCount, 0);
    const applied = providerSyncPlan({ codexHome: value.codexHome, dataRoot: value.dataRoot }, true);
    assert.equal(applied.writtenCount, 1);
    const parsed = TOML.parse(fs.readFileSync(path.join(targetHome, "config.toml"), "utf8"));
    assert.equal(parsed.mcp_servers.keep.command, "keep.exe");
    assert.equal(parsed.model_providers.existing.env_key, "EXISTING_API_KEY");
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("rolls back earlier Provider targets when a later sync write fails", () => {
  const value = fixture();
  try {
    const homes = ["first", "second"].map((name) => path.join(value.root, name));
    homes.forEach((home, index) => {
      const botRoot = path.join(value.dataRoot, "managed-bots", `bot-${index}`);
      fs.mkdirSync(botRoot, { recursive: true });
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({ name: `bot-${index}`, codexHomeMode: "isolated", codexHome: home }));
      fs.writeFileSync(path.join(home, "config.toml"), `[mcp_servers.keep]\ncommand = "keep-${index}.exe"\n`);
    });
    const originals = homes.map((home) => fs.readFileSync(path.join(home, "config.toml"), "utf8"));
    let writes = 0;
    assert.throws(() => providerSyncPlan({
      codexHome: value.codexHome,
      dataRoot: value.dataRoot,
      writeTextAtomic: (destination, content) => {
        writes += 1;
        if (writes === 2) throw new Error("disk full");
        fs.writeFileSync(destination, content);
      },
    }, true), /已回滚先前写入/);
    assert.deepEqual(homes.map((home) => fs.readFileSync(path.join(home, "config.toml"), "utf8")), originals);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("skips nested inline Provider secrets and shared Codex Homes", () => {
  const value = fixture();
  try {
    fs.appendFileSync(path.join(value.codexHome, "config.toml"), [
      "[model_providers.unsafe]",
      'name = "Unsafe"',
      'base_url = "https://unsafe.example/v1"',
      'wire_api = "responses"',
      'env_key = "SAFE_REFERENCE"',
      'headers = { Authorization = "Bearer inline-secret" }',
      "",
    ].join("\n"));
    for (const [name, mode] of [["isolated", "isolated"], ["shared", "shared"]]) {
      const botRoot = path.join(value.dataRoot, "managed-bots", name);
      const home = path.join(value.root, name);
      fs.mkdirSync(botRoot, { recursive: true });
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({ name, codexHomeMode: mode, codexHome: home }));
      fs.writeFileSync(path.join(home, "config.toml"), "");
    }
    const result = providerSyncPlan({ codexHome: value.codexHome, dataRoot: value.dataRoot }, true);
    assert.equal(result.targetCount, 1);
    assert.equal(result.providerCount, 1);
    assert.equal(result.skippedProviderCount, 1);
    const target = fs.readFileSync(path.join(value.root, "isolated", "config.toml"), "utf8");
    assert.match(target, /model_providers\.existing/);
    assert.doesNotMatch(target, /unsafe|inline-secret/);
    assert.equal(fs.readFileSync(path.join(value.root, "shared", "config.toml"), "utf8"), "");
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("channel removal keeps unrelated arrays of tables and the previous line endings", () => {
  const input = ['model_provider = "p"', '[model_providers.p]', 'name = "P"', '[[skills.config]]', 'path = "unchanged"', 'enabled = false', ''].join("\r\n");
  const next = removeProviderDefinition(input, "p", true);
  assert.deepEqual(TOML.parse(next), TOML.parse('[[skills.config]]\npath = "unchanged"\nenabled = false\n'));
  assert.match(next, /\]\]\r\npath/);
  const misleading = 'text = """\n[model_providers.p]\n"""\n[model_providers.p]\nname="P"\n';
  assert.throws(() => removeProviderDefinition(misleading, "p"), /安全|范围|配置/);
});

test("channel removal rechecks revision before touching a newly affected space, proxy or selected model", async () => {
  const value = fixture();
  const targetHome = path.join(value.root, "target");
  const botRoot = path.join(value.dataRoot, "managed-bots", "assistant-1");
  const writes = [];
  const opts = { ...value, writeTextAtomic: destination => writes.push(destination) };
  try {
    const start = previewGlobalProviderRemoval("existing", opts);
    const guarded = { id: "existing", expectedRevision: start.revision };
    fs.mkdirSync(targetHome, { recursive: true });
    fs.mkdirSync(botRoot, { recursive: true });
    fs.writeFileSync(path.join(targetHome, "config.toml"), '[model_providers.existing]\nname = "Existing"\n');
    fs.writeFileSync(path.join(botRoot, "bot.json"), JSON.stringify({
      name: "assistant-1", codexHomeMode: "isolated", codexHome: targetHome,
      provider: { mode: "global", id: "other" },
    }));
    await assert.rejects(() => applyGlobalProviderRemoval(guarded, opts), /重新预览/);
    const current = previewGlobalProviderRemoval("existing", opts);
    guarded.expectedRevision = current.revision;
    await assert.rejects(() => applyGlobalProviderRemoval(guarded, {
      ...opts, decorateProviderCatalog: catalog => {
        catalog.providers[0].managedProxy = true;
        return catalog;
      },
    }), /重新预览/);
    const globalPath = path.join(value.codexHome, "config.toml");
    fs.writeFileSync(globalPath, fs.readFileSync(globalPath, "utf8").replace('gpt-test', 'updated'));
    await assert.rejects(() => applyGlobalProviderRemoval(guarded, opts), /重新预览/);
    assert.deepEqual(writes, []);
    guarded.expectedRevision = previewGlobalProviderRemoval("existing", opts).revision;
    const result = await applyGlobalProviderRemoval(guarded, opts);
    assert.equal(result.removedFromManagedSpaces, 1);
    assert.equal(result.apiKeyDeleted, false);
    assert.deepEqual(writes, [globalPath, path.join(targetHome, "config.toml")]);
  } finally { fs.rmSync(value.root, { recursive: true, force: true }); }
});

test("P3-07 provider sync detects nested changes but ignores key order", t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const isolated = path.join(f.root, "isolated");
  const bot = path.join(f.dataRoot, "managed-bots", "bot");
  fs.mkdirSync(bot, { recursive: true });
  fs.mkdirSync(isolated);
  fs.writeFileSync(path.join(bot, "bot.json"), JSON.stringify({ name: "bot", codexHomeMode: "isolated", codexHome: isolated }));
  const input = fs.readFileSync(path.join(f.codexHome, "config.toml"), "utf8");
  const write = (dir, q) => fs.writeFileSync(path.join(dir, "config.toml"), input + "query_params = { " + q + " }\n");
  write(f.codexHome, 'abc = "x", other = "1"');
  write(isolated, 'other = "1", abc = "x"');
  assert.equal(providerSyncPlan(f).updateCount, 0);
  write(isolated, 'other = "1", abc = "y"');
  assert.equal(providerSyncPlan(f).updateCount, 1);
  assert.equal(providerSyncPlan(f, true).writtenCount, 1);
  assert.equal(providerSyncPlan(f).updateCount, 0);
});
