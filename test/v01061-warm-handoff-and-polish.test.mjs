import assert from "node:assert/strict";
import EventEmitter from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import test from "node:test";

import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { buildModelControlCard } from "../src/feishu/cards/action-cards.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";

const require = createRequire(import.meta.url);
const modelReasoning = require("../src/config/model-reasoning.cjs");

function makeAcpFixture(handler) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const child = new EventEmitter();
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = stdin;
  child.pid = 40000 + Math.floor(Math.random() * 10000);
  child.exitCode = null;
  child.kill = () => {
    if (child.exitCode !== null) return;
    child.exitCode = 0;
    stdout.end();
    stderr.end();
    child.emit("close", 0, null);
  };
  const send = (payload) => stdout.write(`${JSON.stringify(payload)}\n`);
  stdin.on("end", () => child.kill());
  let buffer = "";
  stdin.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const idx = buffer.indexOf("\n");
      if (idx < 0) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const req = JSON.parse(line);
      if (handler(req, send)) continue;
      if (req.method === "initialize") send({ id: req.id, result: { protocolVersion: 1 } });
      else if (req.method === "session/new") send({ id: req.id, result: { sessionId: "native-warm-1", models: { availableModels: [{ modelId: "gemini-4-neon" }], currentModelId: "gemini-4-neon" } } });
      else if (req.method === "session/load" || req.method === "session/resume") send({ id: req.id, result: {} });
      else if (req.method === "session/set_model" || req.method === "session/set_config_option" || req.method === "session/set_mode") send({ id: req.id, result: {} });
    }
  });
  return { child, send };
}

test("v0.10.61: Antigravity demoteBackgroundToWarm preserves live worker across background completion and avoids cold start", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01061-agy-warm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const stateDir = path.join(root, "state");
  const logDir = path.join(root, "logs");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  const botConfigPath = path.join(root, "bot.json");
  fs.writeFileSync(botConfigPath, JSON.stringify({
    engine: "antigravity",
    provider: { mode: "antigravity", id: "official", model: "gemini-4-neon", reasoning: "xhigh" },
    antigravity: { permissionMode: "always-proceed" },
  }));

  const session = { id: "s-warm", title: "Warm Handoff", engine: "antigravity", messages: [], antigravitySessionId: "" };
  const chat = { currentSessionId: session.id, sessions: [session] };
  let spawnCount = 0;
  let promptIndex = 0;
  let activeFixture = null;

  const bridge = createAntigravityBridge({
    config: {
      stateDir, logDir, workspace: root, antigravityDataRoot: root, antigravityHome: root,
      antigravityBotConfig: botConfigPath, antigravityCli: { command: "fixture" },
      antigravityIdleTtlMs: 60_000,
      antigravityBackgroundPollMs: 30,
      antigravityBackgroundFlushMs: 40,
      antigravityBackgroundUsageFlushMs: 25,
      antigravityBackgroundTimeoutMs: 10_000,
    },
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ "chat-warm": chat }),
    saveSessions: () => {},
    sendMarkdown: async () => {},
    userText: (v) => String(v || ""),
    activeJobs: new Map(),
    activeChildren: new Map(),
    createClient: (options) => {
      spawnCount += 1;
      const fx = makeAcpFixture((request, send) => {
        if (request.method !== "session/prompt") return false;
        promptIndex += 1;
        if (promptIndex === 1) {
          send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "tool_call", toolCallId: "bg-1", title: "Quick check", status: "in_progress" } } });
          send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Turn 1 done" } } } });
          send({ id: request.id, result: { stopReason: "end_turn" } });
          return true;
        }
        send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Turn 2 reused warm worker" } } } });
        send({ id: request.id, result: { stopReason: "end_turn" } });
        return true;
      });
      const client = new AntigravityAcpClient({ ...options, spawnProcess: () => fx.child });
      activeFixture = { ...fx, client };
      return client;
    },
  });
  t.after(() => bridge.close());

  // Turn 1 enters background observation because bg-1 is still in_progress at turn end
  const r1 = await bridge.run({ chat_id: "chat-warm", message_id: "m1", content: "hi" }, session);
  assert.equal(r1.text, "Turn 1 done");
  assert.equal(spawnCount, 1);
  assert.equal(bridge.hasBackground("chat-warm"), true);

  // Background tool finishes -> demotes cleanly to 30-min warm session instead of killing worker
  activeFixture.send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "tool_call_update", toolCallId: "bg-1", status: "completed" } } });
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && bridge.hasBackground("chat-warm")) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(bridge.hasBackground("chat-warm"), false);
  assert.equal(bridge.hasWarm("chat-warm"), true);
  assert.equal(activeFixture.client.closed, false);

  // Turn 2 after demotion reuses the exact same warm process (no cold start!)
  const r2 = await bridge.run({ chat_id: "chat-warm", message_id: "m2", content: "follow-up" }, session);
  assert.equal(r2.text, "Turn 2 reused warm worker");
  assert.equal(spawnCount, 1);
  assert.equal(bridge.hasWarm("chat-warm"), true);
});

test("v0.10.61: Antigravity closes worker on background completion when antigravityIdleTtlMs is 0", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01061-agy-nowarm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const stateDir = path.join(root, "state");
  const logDir = path.join(root, "logs");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  const botConfigPath = path.join(root, "bot.json");
  fs.writeFileSync(botConfigPath, JSON.stringify({
    engine: "antigravity",
    provider: { mode: "antigravity", id: "official", model: "gemini-4-neon", reasoning: "xhigh" },
    antigravity: { permissionMode: "always-proceed" },
  }));
  const session = { id: "s-nowarm", title: "No Warm", engine: "antigravity", messages: [], antigravitySessionId: "" };
  const chat = { currentSessionId: session.id, sessions: [session] };
  let activeFixture = null;

  const bridge = createAntigravityBridge({
    config: {
      stateDir, logDir, workspace: root, antigravityDataRoot: root, antigravityHome: root,
      antigravityBotConfig: botConfigPath, antigravityCli: { command: "fixture" },
      antigravityIdleTtlMs: 0,
      antigravityBackgroundPollMs: 30,
      antigravityBackgroundFlushMs: 40,
      antigravityBackgroundUsageFlushMs: 25,
      antigravityBackgroundTimeoutMs: 10_000,
    },
    getSession: () => session,
    getChatState: () => chat,
    getChats: () => ({ "chat-nowarm": chat }),
    saveSessions: () => {},
    sendMarkdown: async () => {},
    userText: (v) => String(v || ""),
    activeJobs: new Map(),
    activeChildren: new Map(),
    createClient: (options) => {
      const fx = makeAcpFixture((request, send) => {
        if (request.method !== "session/prompt") return false;
        send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "tool_call", toolCallId: "bg-2", title: "Task", status: "in_progress" } } });
        send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
        send({ id: request.id, result: { stopReason: "end_turn" } });
        return true;
      });
      const client = new AntigravityAcpClient({ ...options, spawnProcess: () => fx.child });
      activeFixture = { ...fx, client };
      return client;
    },
  });
  t.after(() => bridge.close());

  await bridge.run({ chat_id: "chat-nowarm", message_id: "m1", content: "hi" }, session);
  assert.equal(bridge.hasBackground("chat-nowarm"), true);
  activeFixture.send({ method: "session/update", params: { sessionId: "native-warm-1", update: { sessionUpdate: "tool_call_update", toolCallId: "bg-2", status: "completed" } } });
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && (bridge.hasBackground("chat-nowarm") || !activeFixture.client.closed)) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(bridge.hasBackground("chat-nowarm"), false);
  assert.equal(bridge.hasWarm("chat-nowarm"), false);
  assert.equal(activeFixture.client.closed, true);
});

test("v0.10.61: Codex GPT-6.3 Astra /model card prefers selectableEfforts (7 levels) so persistent gets its own full-width row", async () => {
  const registry = modelReasoning.loadRegistry();
  const capturedCards = [];
  const session = {
    id: "s-astra",
    title: "Astra",
    modelOverride: "gpt-6.3-astra",
    reasoningOverride: "max",
    liveReasoningCapabilities: {},
  };
  const router = createCommandRouter({
    CONFIG: { engine: "codex", codexModel: "gpt-6.3-astra", codexReasoning: "max", codexSandbox: "danger-full-access" },
    ENGINE_LABEL: "Codex",
    MODEL_REASONING_REGISTRY: registry,
    REASONING_EFFORTS: new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]),
    acceptedEfforts: modelReasoning.acceptedEfforts,
    capabilityOutcomeLines: modelReasoning.capabilityOutcomeLines,
    mapReasoningEffort: modelReasoning.mapReasoningEffort,
    reasoningReviewStatus: modelReasoning.reasoningReviewStatus,
    effectiveSessionSettings: () => {
      const mapping = modelReasoning.mapReasoningEffort({ provider: "codexes-api", model: "gpt-6.3-astra", effort: "max" }, registry);
      return {
        provider: "codexes-api",
        model: "gpt-6.3-astra",
        reasoning: mapping.effectiveEffort,
        requestedReasoning: "max",
        reasoningMapping: mapping,
        serviceTier: "standard",
      };
    },
    getSession: () => session,
    saveSessions: () => {},
    sessions: { chats: {} },
    recordChatScope: () => ({}),
    syncChatSessionsWithCodex: async () => {},
    findCodexProvider: () => ({ id: "codexes-api", name: "Codexes API" }),
    findProviderBundle: () => null,
    listCodexProviders: () => [],
    PROVIDER_BUNDLES: [],
    displayServiceTier: (v) => v,
    interactionFeatures: {
      sendModelControlCard: async (payload) => {
        capturedCards.push(payload);
        return true;
      },
    },
    sendMarkdown: async () => {},
    sendText: async () => {},
    log: () => {},
    activeCodexJobs: new Map(),
  });

  await router.handleCommand({ chat_id: "oc_astra", chat_type: "p2p", message_id: "om_1" }, { name: "/model", rest: "" });
  assert.equal(capturedCards.length, 1);
  assert.deepEqual(capturedCards[0].efforts, ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);

  const card = buildModelControlCard({
    ...capturedCards[0],
    chatId: "oc_astra",
    chatType: "p2p",
    sourceMessageId: "om_1",
  });
  const effortRows = card.body.elements.filter((el) => el.tag === "column_set" && el.columns?.some((c) => c.elements?.[0]?.behaviors?.[0]?.value?.action === "set_effort"));
  assert.equal(effortRows.length, 3);
  assert.equal(effortRows[2].columns.length, 1);
  assert.equal(effortRows[2].columns[0].elements[0].text.content, "persistent");
});

test("v0.10.61: classifyCodexFailure recognizes relay upstream_error / Upstream request failed instead of unknown", () => {
  const failure = classifyCodexFailure('{"error":{"message":"Upstream request failed","type":"upstream_error"}}');
  assert.equal(failure.kind, "upstream_http");
  assert.match(failure.label, /上游服务\/中转异常/);
  assert.match(failure.suggestion, /重试|渠道列表/);
});
