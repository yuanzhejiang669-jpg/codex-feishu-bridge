const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { updateManagedBotConfig } = require("../src/main/services/bot-config-editor.cjs");
const { resolveReasoningSelection } = require("../src/main/services/reasoning-effort.cjs");
const { posixBridgeEnvironment } = require("../src/main/services/supervisor.cjs");

test("v0.10.60 (P1): supervisor directBridgeEnvironment forwards CODEX_FEISHU_MODEL alongside CODEX_FEISHU_REASONING", () => {
  const root = path.join(os.tmpdir(), "cfb-v01060-sup-env");
  const options = {
    dataRoot: path.join(root, "data"),
    localAppData: path.join(root, "runtime"),
    nodePath: path.join(root, "tools", "node.exe"),
    larkCliPath: path.join(root, "tools", "lark-cli.exe"),
    platform: "win32",
  };
  const bot = {
    name: "codex-1",
    profile: "codex-1",
    engine: "codex",
    workspace: path.join(root, "ws"),
    configPath: path.join(options.dataRoot, "managed-bots", "codex-1", "bot.json"),
    provider: { mode: "current", model: "gpt-6.3-astra", reasoning: "ultra" },
  };
  const env = posixBridgeEnvironment(bot, path.join(root, "codex-home"), options, {
    stateDir: path.join(root, "state"),
    logDir: path.join(root, "logs"),
  });
  assert.equal(env.CODEX_FEISHU_MODEL, "gpt-6.3-astra");
  assert.equal(env.CODEX_FEISHU_REASONING, "ultra");
});

test("v0.10.60 (P1): desktop bot-config-editor and reasoning-effort accept ultra and persistent for Codex GPT-6.3 Astra", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01060-cfg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dataRoot = path.join(root, "data");
  const localAppData = path.join(root, "local");
  const botDir = path.join(dataRoot, "managed-bots", "codex-1");
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(path.join(botDir, "bot.json"), JSON.stringify({
    name: "codex-1",
    label: "Codex 1",
    engine: "codex",
    profile: "codex-1",
    workspace: path.join(root, "ws"),
    provider: { mode: "current", model: "gpt-5.6-sol", reasoning: "high" },
  }, null, 2), "utf8");

  const r1 = await updateManagedBotConfig(
    { name: "codex-1", model: "gpt-6.3-astra", reasoning: "ultra" },
    { dataRoot, localAppData, inspectBots: async () => [] },
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.bot.provider.model, "gpt-6.3-astra");
  assert.equal(r1.bot.provider.reasoning, "ultra");

  const r2 = await updateManagedBotConfig(
    { name: "codex-1", reasoning: "persistent" },
    { dataRoot, localAppData, inspectBots: async () => [] },
  );
  assert.equal(r2.ok, true);
  assert.equal(r2.bot.provider.reasoning, "persistent");

  const ultraPlan = resolveReasoningSelection({ provider: "openai", model: "gpt-6.3-astra", effort: "ultra" });
  assert.equal(ultraPlan.effectiveEffort, "ultra");
  assert.equal(ultraPlan.upstreamValue, "", "server value is unconfirmed");

  const persistentPlan = resolveReasoningSelection({ provider: "openai", model: "gpt-6.3-astra", effort: "persistent" });
  assert.equal(persistentPlan.effectiveEffort, "persistent");
});
