const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("../src/main/services/lark-secret-store.cjs");
const { redactLogText } = require("../src/main/services/bot-logs.cjs");
const { processEnvironment, directBridgeEnvironment, probeRuntime } = require("../src/main/services/supervisor.cjs");
const { restartSelectedManagedBots } = require("../src/main/services/supervisor.cjs");
const { updateManagedBotConfig } = require("../src/main/services/bot-config-editor.cjs");

test("encrypted Feishu secret round trips and deletes without writing plaintext", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-secret-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const encrypt = (value) => Buffer.from(Buffer.from(value, "utf8").toString("base64"));
  const decrypt = (value) => Buffer.from(value.toString(), "base64").toString("utf8");
  store.writeLarkSecret(dir, "secret-value", encrypt);
  assert.equal(store.hasLarkSecret(dir), true);
  assert.equal(store.readLarkSecret(dir, decrypt), "secret-value");
  assert.equal(fs.readFileSync(store.larkSecretPath(dir), "utf8").includes("secret-value"), false);
  store.deleteLarkSecret(dir);
  assert.equal(store.readLarkSecret(dir, decrypt), "");
  assert.throws(() => store.writeLarkSecret(dir, "secret-value", null), /安全存储/);
});

test("Feishu verification handles success, rejection and timeout without exposing secrets", async () => {
  const base = { appId: "cli_test", appSecret: "sensitive-value" };
  assert.equal(await store.verifyFeishuAppSecret({ ...base, fetchImpl: async () => ({ ok: true, json: async () => ({ code: 0, tenant_access_token: "token" }) }) }), true);
  await assert.rejects(store.verifyFeishuAppSecret({ ...base, fetchImpl: async () => ({ ok: false, json: async () => ({ code: 1, msg: "invalid" }) }) }), (e) => !e.message.includes(base.appSecret) && !e.message.includes("token"));
  await assert.rejects(store.verifyFeishuAppSecret({ ...base, timeoutMs: 1, fetchImpl: (_u, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("abort")))) }), /超时/);
});

test("all Bot engines receive direct Feishu credentials from memory only", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  store.writeLarkSecret(dir, "sensitive-value", (s) => Buffer.from(Buffer.from(s).toString("base64")));
  const options = { dataRoot: dir, localAppData: dir, nodePath: process.execPath, larkCliPath: process.execPath, decryptSecret: (b) => Buffer.from(b.toString(), "base64").toString("utf8"), platform: "win32" };
  for (const engine of ["codex", "claude", "antigravity"]) {
    const env = processEnvironment(options, { name: "x", configPath: path.join(dir, "bot.json"), appId: "cli_123", brand: "lark", engine });
    assert.equal(env.FEISHU_APP_ID, "cli_123");
    assert.equal(env.FEISHU_APP_SECRET, "sensitive-value");
    assert.equal(env.FEISHU_BRAND, "lark");
    assert.equal(env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER, "1");
  }
  assert.equal(processEnvironment(options, { name: "x", appId: "cli_123" }).FEISHU_APP_SECRET, undefined);
  assert.equal(directBridgeEnvironment({ name: "x", engine: "codex", workspace: dir, appId: "cli_123", configPath: path.join(dir, "bot.json") }, dir, options, { stateDir: dir, logDir: dir }).FEISHU_APP_SECRET, "sensitive-value");
});

test("log redaction replaces exact known secrets", () => {
  assert.equal(redactLogText("app secret sensitive-value", ["sensitive-value"]), "app secret [REDACTED]");
});

test("runtime probes use a shared short cache and failed probes can retry", async (t) => {
  const file = path.join(os.tmpdir(), "cfb-runtime-probe-" + process.pid);
  fs.writeFileSync(file, "runtime");
  t.after(() => fs.rmSync(file, { force: true }));
  let calls = 0;
  const options = { dataRoot: file, codexPath: file, resolveCodex: async () => { calls++; return { runtimePath: file, runtimeFound: true }; } };
  await Promise.all([probeRuntime("codex", options), probeRuntime("codex", options)]);
  assert.equal(calls, 1);
  await probeRuntime("codex", options);
  assert.equal(calls, 1);
  const broken = { ...options, resolveCodex: async () => { calls++; throw new Error("probe failed"); } };
  broken.codexPath = file + "-missing";
  await assert.rejects(probeRuntime("codex", broken), /probe failed/);
  await assert.rejects(probeRuntime("codex", broken), /probe failed/);
  assert.equal(calls, 3);
});

test("batch restart is bounded and keeps each Bot stop before its start", async () => {
  let active = 0;
  let peak = 0;
  const bots = Array.from({ length: 5 }, (_, i) => ({ name: "b" + i, online: true, activeRunCount: 0 }));
  const result = await restartSelectedManagedBots({
    names: bots.map((b) => b.name), concurrency: 2, inspectBots: () => bots,
    stopBot: async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); },
    startBot: async () => { await new Promise((r) => setTimeout(r, 5)); active--; },
  });
  assert.equal(peak, 2);
  assert.equal(result.restarted.length, 5);
  assert.deepEqual(result.failed, []);
});

test("metadata only saves do not restart an online Bot", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bot-metadata-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const botDir = path.join(root, "managed-bots", "demo");
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(path.join(botDir, "bot.json"), JSON.stringify({ name: "demo", engine: "codex", label: "Old", provider: { model: "m1" } }));
  let restarts = 0;
  const options = { dataRoot: root, localAppData: root, inspectBots: async () => [{ name: "demo", online: true, activeRunCount: 0 }],
    stopBot: async () => { restarts++; }, startBot: async () => { restarts++; } };
  const metadata = await updateManagedBotConfig({ name: "demo", label: "New", autoStart: true }, options);
  assert.equal(metadata.applied, "saved-metadata");
  assert.equal(metadata.bot.autoStart, true);
  assert.equal(restarts, 0);
  const runtime = await updateManagedBotConfig({ name: "demo", model: "m2" }, options);
  assert.equal(runtime.applied, "restarted");
  assert.equal(restarts, 2);
});
