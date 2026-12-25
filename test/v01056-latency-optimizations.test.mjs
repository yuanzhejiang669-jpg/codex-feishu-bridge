import test from "node:test";
import assert from "node:assert/strict";
import { canSkipMessageEnrich } from "../src/feishu/message-enrich.mjs";
import { createDirectApi } from "../src/feishu/direct-api.mjs";
import { createCardActionHandler } from "../src/feishu/card-actions.mjs";
import { RUN_BUTTON_MARKER } from "../src/feishu/cards/run-card-buttons.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { createSeenEventsStore } from "../src/runtime/seen-events.mjs";
import { createClaudeCommands } from "../src/claude/commands.mjs";
import { createAntigravityBridge, pendingProbeCleanups } from "../src/antigravity/bridge-runner.mjs";
import { createSessionInventory } from "../src/sessions/inventory.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyDefaultLarkCliRuntimeEnv, resolveDefaultTools, buildLarkCliEnv } from "../src/config/env.mjs";

test("message enrich fast path validates message keys and queue state", () => {
  const base = { message_id: "om_1", chat_id: "oc_1", chat_type: "group", sender_id: "ou_1" };
  assert.equal(canSkipMessageEnrich({ ...base, message_type: "image", content: JSON.stringify({ image_key: "img_1" }) }), true);
  assert.equal(canSkipMessageEnrich({ ...base, message_type: "image", content: "{}" }), false);
  assert.equal(canSkipMessageEnrich({ ...base, message_type: "text", content: '{"text":"hi"}', parent_id: "om_2" }), false);
  assert.equal(canSkipMessageEnrich({ ...base, message_type: "text", content: '{"text":"hi"}' }, { wasQueued: true }), false);
});

test("direct API stays disabled without both credentials", () => {
  assert.equal(createDirectApi({ appId: "id", appSecret: "" }), null);
});

test("direct API single-flights token acquisition", async () => {
  let tokens = 0;
  const api = createDirectApi({
    appId: "app", appSecret: "secret",
    fetchImpl: async (url) => {
      if (url.endsWith("/internal")) {
        tokens += 1;
        await new Promise(resolve => setTimeout(resolve, 10));
        return Response.json({ code: 0, tenant_access_token: "hidden", expire: 7200 });
      }
      return Response.json({ code: 0, data: {} });
    },
  });
  await Promise.all([api.request("/x"), api.request("/x")]);
  assert.equal(tokens, 1);
});

test("direct API retries auth once, backs off on 429, and redacts credentials", async () => {
  let tokenCalls = 0, calls = 0, delays = [];
  const api = createDirectApi({
    appId: "latency-auth", appSecret: "secret-auth", delay: async ms => delays.push(ms),
    fetchImpl: async (url) => {
      if (url.endsWith("/internal")) {
        tokenCalls++;
        return Response.json({ code: 0, tenant_access_token: `token-${tokenCalls}`, expire: 7200 });
      }
      calls++;
      if (calls === 1) return Response.json({ code: 99991663, msg: "bad token" });
      if (calls === 2) return new Response(JSON.stringify({ code: 0, msg: "rate" }), { status: 429, headers: { "retry-after": "0.01" } });
      return Response.json({ code: 9999, msg: "secret-auth leaked" });
    },
  });
  const result = await api.request("/retry");
  assert.equal(tokenCalls, 2);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10]);
  assert.match(result.stderr, /\[redacted\]/);
});

test("direct API isolates credentials and handles multipart upload and binary download", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init]);
    if (url.endsWith("/internal")) return Response.json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (url.includes("upload")) return Response.json({ code: 0, data: { file_key: "f" } });
    return new Response(new Uint8Array([0, 1, 255]), { headers: { "content-type": "application/octet-stream" } });
  };
  const a = createDirectApi({ appId: "isolate", appSecret: "a", fetchImpl });
  const b = createDirectApi({ appId: "isolate", appSecret: "b", fetchImpl });
  await a.request("/upload", { method: "POST", body: new FormData() });
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const output = path.join(os.tmpdir(), `latency-${Date.now()}.bin`);
  try {
    await b.request("/download", { output });
    assert.deepEqual([...await fs.readFile(output)], [0, 1, 255]);
  } finally { await fs.rm(output, { force: true }); }
  assert.equal(seen.filter(([url]) => url.endsWith("/internal")).length, 2);
  assert.equal(seen.find(([url]) => url.includes("upload"))[1].body instanceof FormData, true);
});

test("Lark environment injects notifier flags and skips runtime probing for other engines", () => {
  const runtimeEnv = applyDefaultLarkCliRuntimeEnv({});
  assert.equal(runtimeEnv.LARKSUITE_CLI_NO_UPDATE_NOTIFIER, "1");
  assert.equal(runtimeEnv.LARKSUITE_CLI_NO_SKILLS_NOTIFIER, "1");
  const env = buildLarkCliEnv("/tmp/lark-home", runtimeEnv);
  assert.equal(env.USERPROFILE, "/tmp/lark-home");
  assert.equal(env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER, "1");
  assert.equal(env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER, "1");
  const oldEngine = process.env.CODEX_FEISHU_ENGINE;
  try {
    process.env.CODEX_FEISHU_ENGINE = "claude";
    assert.ok(resolveDefaultTools().codexCli.command);
  } finally {
    if (oldEngine === undefined) delete process.env.CODEX_FEISHU_ENGINE;
    else process.env.CODEX_FEISHU_ENGINE = oldEngine;
  }
});

test("card controls dispatch directly with distinct click identities while continue and retry use anchors", async () => {
  const dispatched = [], anchors = [];
  const handler = createCardActionHandler({
    isOwner: async ({ openId }) => openId === "ou_owner",
    isRunActive: () => false,
    sendAnchor: async data => { anchors.push(data); return { messageId: `om_anchor_${anchors.length}`, chatId: "oc" }; },
    enqueueSynthetic: data => dispatched.push(data), notify: async () => {},
    getRunPrompt: () => "again",
  });
  const click = (action, eventId, messageId, operator = "ou_owner") => handler({
    action_tag: "button", action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER, v: 1, action, run_message_id: "om_card", chat_id: "oc", chat_type: "p2p",
    }), chat_id: "oc", message_id: messageId, operator_id: operator, operator_union_id: "on_owner", event_id: eventId,
  });
  await click("model_list", "e1", "om_card");
  await click("model_refresh", "e2", "om_card");
  assert.equal(dispatched.length, 2);
  assert.notEqual(dispatched[0].eventId, dispatched[1].eventId);
  const directBuilt = buildSyntheticEvent({
    source: "card",
    anchor: dispatched[0].anchor,
    eventId: dispatched[0].eventId,
    replyToMessageId: dispatched[0].replyToMessageId,
    chatType: "p2p",
    senderOpenId: "ou_owner",
    senderUnionId: "on_owner",
    text: "/model list",
  });
  assert.equal(directBuilt.sender_union_id, "on_owner");
  assert.equal(directBuilt.event_id, "synthetic_card_e1", "prefixed synthetic event_id must never collide with raw card.action.trigger event_id in rememberEvent");
  assert.notEqual(directBuilt.event_id, "e1");
  const count = dispatched.length;
  await click("status", "e3", "om_card", "ou_other");
  assert.equal(dispatched.length, count);
  await click("continue", "e4", "om_card");
  await click("retry", "e5", "om_card");
  assert.equal(anchors.length, 2);
});

test("ManagedCard sends its first packet immediately and drains pending state on close", async () => {
  const sends = [];
  const ManagedCard = createManagedCardClass({
    cardThrottleMs: 35,
    larkJson: async () => ({}),
    larkJsonWithData: async (_args, body) => { sends.push(body); },
    findDeepKey: () => "", idempotencyKey: () => "key",
  });
  const card = new ManagedCard("card", "msg");
  const first = card.update({ first: true });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(sends.length, 1);
  card.update({ second: true });
  assert.equal(sends.length, 1);
  const draining = card.close();
  assert.equal(card.closed, true);
  await draining;
  await first;
  assert.equal(sends.length, 2);
});

test("Claude /model list caches results and /model refresh runs at most 1 parallel capability probe", async () => {
  let probeCalls = 0;
  let listCalls = 0;
  const provider = {
    id: "ccapi",
    name: "CCAPI",
    authMode: "custom",
    baseUrl: "https://example.invalid/v1",
    envKey: "V01056_TEST_CLAUDE_KEY",
    model: "claude-opus-5-5",
    models: ["claude-opus-5-5"],
  };
  const session = { id: "s1", title: "Demo" };
  const replies = [];
  const commands = createClaudeCommands({
    config: { larkProfile: "claude-test" },
    settings: () => ({ provider: provider.id, model: provider.model, reasoning: "high" }),
    botConfiguration: () => ({ defaultProvider: provider.id }),
    providers: () => [provider],
    findProvider: (id) => (id === provider.id ? provider : null),
    isProviderReady: () => true,
    refreshModels: async () => {
      listCalls += 1;
      return ["claude-opus-5-5", "claude-sonnet-5-5"];
    },
    probeCapabilities: async () => {
      probeCalls += 1;
      return {
        models: ["claude-opus-5-5"],
        modelCapabilities: { "claude-opus-5-5": { supportedEffortLevels: ["low", "high", "max"] } },
      };
    },
    changed: () => {},
    saveGlobalProvider: () => {},
    sendMarkdown: async (_chatId, text) => replies.push(text),
    getSession: () => session,
    getChatState: () => ({ sessions: [session], currentSessionId: "s1" }),
    saveSessions: () => {},
    resetSession: () => {},
    listSessions: () => [session],
  });
  const ev = { chat_id: "oc_1", chat_type: "p2p", sender_id: "ou_1", message_id: "om_1" };
  const reply = async (text) => replies.push(text);
  await commands.handle(ev, { name: "/model", rest: "list" }, reply);
  assert.equal(listCalls, 1);
  assert.equal(probeCalls, 1);

  await commands.handle(ev, { name: "/model", rest: "list" }, reply);
  assert.equal(listCalls, 1, "second /model list hits 5m cache with 0 model fetches");
  assert.equal(probeCalls, 1, "second /model list hits 5m cache with 0 CLI probes");

  await commands.handle(ev, { name: "/model", rest: "refresh" }, reply);
  assert.equal(listCalls, 2);
  assert.equal(probeCalls, 2, "/model refresh triggers at most 1 capability probe, never 2");
});

test("Antigravity probeModelsReadOnly returns before slow close finishes and bridge.close drains cleanup", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01056-agy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let releaseClose;
  let closed = false;
  let createCalls = 0;
  const session = { id: "s1", title: "Demo", antigravitySessionId: "" };
  const bridge = createAntigravityBridge({
    config: {
      engine: "antigravity",
      antigravityCli: { command: "agy", argsPrefix: [] },
      workspace: dir,
      stateDir: dir,
      logDir: dir,
      antigravityHome: dir,
      antigravityDataRoot: dir,
      antigravityBotConfig: path.join(dir, "bot.json"),
      larkProfile: "agy-test",
    },
    getSession: () => session,
    getChatState: () => ({ sessions: [session], currentSessionId: "s1" }),
    getChats: () => ({}),
    resetSession: () => {},
    saveSessions: () => {},
    sendText: async () => {},
    sendMarkdown: async () => {},
    log: () => {},
    createClient: () => {
      createCalls += 1;
      return {
        runtime: { agentInfo: { version: "1.0.0" } },
        async openSession() {
          return {
            sessionId: "ephemeral-1",
            models: { availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }] },
            configOptions: [{ id: "thought_level", options: [{ value: "low" }, { value: "high" }] }],
          };
        },
        close: () => new Promise((resolve) => {
          releaseClose = () => { closed = true; resolve(); };
        }),
        interrupt() {},
      };
    },
  });
  const ev = { chat_id: "oc_1", chat_type: "p2p", sender_id: "ou_1", message_id: "om_1" };
  // A configured but missing bot file must not switch to the official account.
  await assert.rejects(bridge.handleCommand(ev, { name: "/model", rest: "list" }), { code: "NATIVE_CONFIG_INVALID" });
  assert.equal(createCalls, 0);
  fs.writeFileSync(path.join(dir, "bot.json"), JSON.stringify({ engine:"antigravity", provider:{id:"official"} }));
  await bridge.handleCommand(ev, { name: "/model", rest: "list" });
  assert.equal(createCalls, 1);
  assert.equal(closed, false, "/model list returned without blocking on slow client.close()");
  assert.ok(pendingProbeCleanups.size >= 1, "background cleanup is tracked");

  await bridge.handleCommand(ev, { name: "/model", rest: "list" });
  assert.equal(createCalls, 1, "second /model list hits cache");

  const drainPromise = bridge.close();
  releaseClose();
  await drainPromise;
  assert.equal(closed, true, "bridge.close() drained background probe cleanup");
});

test("Codex loadCodexThreadResumeInfoMap batches SQLite queries and read-only /model skips session sync", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01056-codex-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "state_5.sqlite");
  const rollout = path.join(dir, "r1.jsonl");
  fs.writeFileSync(dbPath, "placeholder", "utf8");
  fs.writeFileSync(rollout, "{}", "utf8");

  let batchCalls = 0;
  let singleCalls = 0;
  const inv = createSessionInventory({
    CONFIG: { syncSessionsFromCodex: true, listLimit: 100 },
    codexStateDbPath: dbPath,
    log: () => {},
    sessions: { chats: {} },
    saveSessions: () => {},
    loadCodexThreadRecordsMap: async (ids) => {
      batchCalls += 1;
      const out = new Map();
      for (const id of ids) out.set(id, { id, archived: 0, rollout_path: rollout });
      return out;
    },
    loadCodexThreadRecord: async () => {
      singleCalls += 1;
      return null;
    },
  });
  const res = await inv.loadCodexThreadResumeInfoMap(["t1", "t2", "t3"]);
  assert.equal(batchCalls, 1, "3 threads fetched in 1 batched SQLite query");
  assert.equal(singleCalls, 0);
  assert.equal(res.get("t2").resumeable, true);

  let syncCalls = 0;
  const session = { id: "s1", title: "Demo" };
  const router = createCommandRouter({
    CONFIG: { engine: "codex", codexModel: "gpt-6.3-astra", codexReasoning: "high" },
    getSession: () => session,
    getChatState: () => ({ sessions: [session], currentSessionId: "s1" }),
    syncChatSessionsWithCodex: async () => { syncCalls += 1; return [session]; },
    effectiveSessionSettings: () => ({
      provider: "codexes-api",
      model: "gpt-6.3-astra",
      requestedReasoning: "high",
      reasoning: "high",
      supportedEfforts: ["low", "medium", "high", "max"],
      modelSource: "默认配置",
      reasoningSource: "默认配置",
      providerSource: "默认配置",
    }),
    listCurrentProviderModels: async () => ({
      models: [{ id: "gpt-6.3-astra", displayName: "GPT-6.3 Astra" }],
      source: "codexes-api",
    }),
    sendMarkdown: async () => {},
    sendText: async () => {},
    log: () => {},
  });
  await router.handleCommand({ chat_id: "oc_1", chat_type: "p2p", message_id: "om_1" }, { name: "/model", rest: "" });
  assert.equal(syncCalls, 0, "read-only /model skips heavy syncChatSessionsWithCodex");
});

test("v0.10.57 regression: direct card button synthetic event never self-dedupes against raw card.action.trigger event_id", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01057-dedupe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const locksDir = path.join(dir, "locks");
  fs.mkdirSync(locksDir, { recursive: true });
  const { rememberEvent } = createSeenEventsStore({
    seenPath: path.join(dir, "seen.json"),
    eventLocksDir: locksDir,
    instanceName: "v01057-test",
  });
  const enqueued = [];
  const controller = createInteractionFeatures({
    CONFIG: { features: { cardButtons: true }, stateDir: dir, eventKeys: [], ownerOpenId: "ou_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async () => { throw new Error("direct control button must not send anchor"); },
    sendText: async () => {},
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (ev) => enqueued.push(ev) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
  });
  t.after(() => controller.dispose());

  const rawEventId = "evt_live_click_001";
  // Step 1: lifecycle.mjs records raw card.action.trigger event_id before calling routeSideEvent
  assert.equal(rememberEvent(rawEventId, "om_card"), false);
  // Step 2: routeSideEvent dispatches direct synthetic command without anchor
  const value = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "model_list" };
  assert.equal(controller.routeSideEvent("card.action.trigger", {
    event_id: rawEventId,
    action_tag: "button",
    action_value: JSON.stringify(value),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
    operator_union_id: "on_owner",
  }), true);
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].event_id, `synthetic_card_${rawEventId}`);
  assert.equal(enqueued[0].sender_union_id, "on_owner");
  // Step 3: handleOutOfBandCommand checks rememberEvent on the synthetic event — MUST NOT self-dedupe!
  assert.equal(rememberEvent(enqueued[0].event_id, enqueued[0].message_id), false);
  // Step 4: genuine replay of the same synthetic event IS deduped
  assert.equal(rememberEvent(enqueued[0].event_id, enqueued[0].message_id), true);
});
