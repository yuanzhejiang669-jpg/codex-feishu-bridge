import assert from "node:assert/strict";
import test from "node:test";
import { createSessionInventory } from "../src/sessions/inventory.mjs";
import registry from "../src/config/model-reasoning.cjs";
import native from "../src/config/native-options.cjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { applyModelSelection } from "../src/antigravity/model-selection.mjs";
import { extractAntigravityModelCatalog } from "../src/antigravity/bridge-runner.mjs";
import { claudeArguments, lookupClaudeModelCapability, normalizeClaudeModelCapabilities } from "../src/claude/cli-client.mjs";
import { decodeEffort } from "../src/feishu/cards/action-cards.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";

test("static hints never translate a literal Codex session request and empty means inherit", () => {
  const inv = createSessionInventory({ CONFIG: {}, MODEL_REASONING_REGISTRY: registry.loadRegistry(),
    resolveCodexConfigValue: () => "", mapReasoningEffort: registry.mapReasoningEffort });
  const s = { providerOverride: "moonshot", modelOverride: "kimi-k2.6", reasoningOverride: "max" };
  assert.equal(registry.mapReasoningEffort({ provider: "moonshot", model: s.modelOverride, effort: "max" }).effectiveEffort, "high");
  assert.equal(inv.effectiveSessionSettings(s).reasoning, "max");
  assert.equal(inv.effectiveSessionSettings({ ...s, reasoningOverride: "" }).reasoning, "");
  assert.equal(inv.effectiveSessionSettings({ ...s, reasoningOverride: "future_2" }).reasoning, "future_2");
  assert.equal(inv.effectiveSessionSettings(s).reasoningMapping.upstreamValue, "");
  s.liveReasoningCapabilities = { ["moonshot\0" + s.modelOverride]: { observedAt: Date.now(), efforts: ["future_2"] } };
  assert.throws(() => inv.assertReasoningSupported(inv.effectiveSessionSettings(s)), /max/);
  const cached = Object.values(s.liveReasoningCapabilities)[0];
  cached.observedAt -= native.CATALOG_TTL_MS + 2000;
  assert.equal(inv.assertReasoningSupported(inv.effectiveSessionSettings(s)).reasoning, "max");
  assert.deepEqual(native.currentLevels({ observedAt: Date.now() + 60000, efforts: ["max"] }), []);
  assert.equal(decodeEffort("native@future_2"), "future_2");
  assert.equal(decodeEffort("native@high\n--flag"), null);
  assert.equal(decodeEffort("native@clear"), null);
});

test("Claude capability evidence is keyed by exact id or explicit alias, never a family guess", () => {
  const { modelCapabilities } = normalizeClaudeModelCapabilities([
    { value: "opus", resolvedModel: "opus-new", supportedEffortLevels: ["high", "future_2"] },
    { value: "default", resolvedModel: "default-v2", supportsEffort: false },
    { value: "plain" },
  ]);
  assert.deepEqual(lookupClaudeModelCapability("opus-new", modelCapabilities).supportedEffortLevels, ["high", "future_2"]);
  assert.equal(lookupClaudeModelCapability("opus", modelCapabilities), modelCapabilities["opus-new"]);
  assert.equal(lookupClaudeModelCapability("other-opus", modelCapabilities), null);
  assert.deepEqual(modelCapabilities.plain.supportedEffortLevels, []);
  assert.deepEqual(modelCapabilities.default.supportedEffortLevels, []);
  const args = { sessionId: "00000000-0000-4000-8000-000000000000", model: "opus-new" };
  assert.equal(claudeArguments(args).includes("--effort"), false);
  assert(claudeArguments({ ...args, effort: "future_2" }).includes("future_2"));
  assert.throws(() => claudeArguments({ ...args, effort: "--option" }));
});

const config = (model = "a", effort = "high") => [
  { id: "model-selector", category: "model", currentValue: model, options: [{ group: "test", options: [{ value: "a" }, { value: "b" }] }] },
  { id: "thought_level", currentValue: effort, options: [{ group: "allowed", options: ["high", "future_2"] }] },
];
test("ACP grouped catalogue and fresh selection echoes outrank stale defaults and guesses", async () => {
  const result = extractAntigravityModelCatalog({}, config());
  assert.deepEqual(result.baseModels.map(m => m.id), ["a", "b"]);
  assert.deepEqual(result.baseModels[0].efforts, ["high", "future_2"]);
  const calls = [];
  const c = { runtime: { configOptions: config() }, sessionId: "active", request: async (method, params) => {
    calls.push([method, params.configId, params.value]);
    return { configOptions: config("b", params.configId === "model-selector" ? "high" : params.value) };
  } };
  await applyModelSelection(c, "b", "future_2");
  assert.deepEqual(calls.map(r => r[1]), ["model-selector", "thought_level"]);
  assert.deepEqual(c.runtime.selection.observed, { model: "b", effort: "future_2" });
  c.request = async () => ({ configOptions: config("b", "high") });
  await assert.rejects(applyModelSelection(c, "a", "high"), e => classifyCodexFailure(e).kind === "model_unavailable");
  c.request = async () => ({});
  await applyModelSelection(c, "b", "future_2");
  assert.equal(c.runtime.selection.acknowledged.effort, "future_2");
  assert.equal(c.runtime.selection.observed.effort, undefined);
});

test("ACP incompatible mode or model prevents prompt, a foreign session cannot set the mode", async () => {
  const client = new AntigravityAcpClient({});
  client.initialize = async () => {};
  const methods = [];
  client.request = async method => {
    methods.push(method);
    if (method === "session/new") return { sessionId: "ours", modes: { currentModeId: "default" }, configOptions: config() };
    if (method === "session/set_mode") {
      client.handleNotification({ method: "session/update", params: { sessionId: "ours",
        update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } } });
      client.handleNotification({ method: "session/update", params: { sessionId: "other",
        update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } } });
    }
    return { configOptions: config() };
  };
  await assert.rejects(client.openSession({ mode: "plan" }), e => classifyCodexFailure(e).kind === "native_mode");
  await assert.rejects(client.openSession({ effort: "future_2" }), e => e.code === "ANTIGRAVITY_MODEL_UNAVAILABLE");
  assert(!methods.includes("session/prompt"));
});
