const fs = require("node:fs");
const path = require("node:path");

let sharedModule = null;

function sharedReasoningModule() {
  if (sharedModule) return sharedModule;
  const candidates = [
    process.resourcesPath
      ? path.join(process.resourcesPath, "engine", "src", "config", "model-reasoning.cjs")
      : "",
    path.resolve(__dirname, "..", "..", "..", "..", "..", "src", "config", "model-reasoning.cjs"),
  ].filter(Boolean);
  const modulePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!modulePath) throw new Error(`找不到模型推理能力池：${candidates.join("；")}`);
  sharedModule = require(modulePath);
  return sharedModule;
}

function reasoningRegistry() {
  return sharedReasoningModule().publicRegistry();
}

function resolveModelCapabilities({ provider = "", model = "" } = {}) {
  const capability = sharedReasoningModule().resolveCapability({ provider, model });
  return {
    supportsReasoning: capability.supportsReasoning !== false,
    supportsVision: capability.supportsVision === true,
  };
}

const REASONING_EFFORTS = Object.freeze(reasoningRegistry().canonicalEfforts);
const validToken = value => /^[a-z0-9][a-z0-9._-]*$/.test(value);

function normalizeReasoningEffort(value, fallback = "") {
  const normalized = String(value || fallback).trim().toLowerCase() || fallback;
  if (normalized && !validToken(normalized)) throw new Error("推理强度参数格式无效");
  return normalized;
}

function resolveReasoningSelection({ provider = "", model = "", effort = "" } = {}) {
  const requestedEffort = normalizeReasoningEffort(effort);
  const result = sharedReasoningModule().mapReasoningEffort({ provider, model, effort: requestedEffort });
  // Only the native interface can tell whether a provider will accept
  // this effort. Persist the request verbatim, not the historical estimate.
  return {
    requestedEffort,
    effectiveEffort: requestedEffort,
    upstreamValue: "",
    mapped: false,
    capabilityId: result.capability.id,
    capabilityName: result.capability.name,
    capabilityKnown: result.capability.known,
    registryVersion: result.capability.registryVersion,
  };
}

module.exports = {
  REASONING_EFFORTS,
  normalizeReasoningEffort,
  reasoningRegistry,
  resolveModelCapabilities,
  resolveReasoningSelection,
};
