const assert = require("node:assert/strict");
const test = require("node:test");
const {
  REASONING_EFFORTS,
  reasoningRegistry,
  resolveModelCapabilities,
  resolveReasoningSelection,
} = require("../src/main/services/reasoning-effort.cjs");

test("loads the shared reasoning registry in the desktop backend", () => {
  const registry = reasoningRegistry();
  assert.equal(registry.registryVersion, "2026-11-23");
  assert.equal(registry.defaultRequestedEffort, "medium");
  assert.deepEqual(REASONING_EFFORTS, registry.canonicalEfforts);
});

test("marks verified Jiuuij Gemini models as reasoning and vision capable", () => {
  assert.deepEqual(resolveModelCapabilities({
    provider: "jiuuij-api",
    model: "gemini-3.5-flash",
  }), { supportsReasoning: true, supportsVision: true });
});

test("stores literal efforts including historical floor and ceiling cases", () => {
  assert.equal(resolveReasoningSelection({ provider: "jiuuij-api", model: "gemini-3.5-flash", effort: "max" }).effectiveEffort, "max");
  assert.equal(resolveReasoningSelection({ provider: "jiuuij-api", model: "gemini-3.1-flash-lite", effort: "none" }).effectiveEffort, "none");
  assert.equal(resolveReasoningSelection({ provider: "jiuuij-api", model: "gemini-3.1-pro", effort: "minimal" }).effectiveEffort, "minimal");
});

test("maps a model-specific request without losing the requested effort", () => {
  const result = resolveReasoningSelection({
    provider: "deepseek",
    model: "deepseek-v4-preview",
    effort: "medium",
  });
  assert.equal(result.requestedEffort, "medium");
  assert.equal(result.effectiveEffort, "medium");
  assert.equal(result.upstreamValue, "");
  assert.equal(result.capabilityId, "deepseek-v4");
});

test("historical tables cannot override the CLI or a new provider version", () => {
  assert.equal(resolveReasoningSelection({
    provider: "xai",
    model: "grok-4.5",
    effort: "none",
  }).effectiveEffort, "none");
  const generic = resolveReasoningSelection({ provider: "custom", model: "future-model", effort: "xhigh" });
  assert.equal(generic.effectiveEffort, "xhigh");
  assert.equal(generic.capabilityKnown, false);
});
