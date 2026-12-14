import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRequire } from "node:module";

import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { buildQuickActionsCard, buildSessionListCard } from "../src/feishu/cards/action-cards.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import {
  cardMarkdownContent,
  containsMarkdownTable,
  splitText,
  truncateWithOverflowByBytes,
} from "../src/feishu/cards/primitives.mjs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";
import { createDirectApi } from "../src/feishu/direct-api.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createSharedClaudeSessionStore } from "../src/claude/shared-sessions.mjs";

const require = createRequire(import.meta.url);
const {
  acceptedEfforts,
  capabilityOutcomeLines,
  loadRegistry,
  mapReasoningEffort,
} = require("../src/config/model-reasoning.cjs");

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("v0.10.60 (P1): primitives hoists indented blockquotes inside lists so Feishu Card 2.0 never swallows them", () => {
  const input = [
    "- **推荐回复**：",
    "  > 第一行引用内容",
    "  > 第二行引用内容",
    "- **备选回复**：",
    "  > 第三行引用",
    "",
    "1. 第一步：",
    "   > 列表里的引用说明",
    "2. 第二步继续",
  ].join("\n");

  const out = cardMarkdownContent(input);
  assert.match(out, /- \*\*推荐回复\*\*：\n\n> 第一行引用内容\n> 第二行引用内容\n\n- \*\*备选回复\*\*：/);
  assert.match(out, /\n\n> 第三行引用\n/);
  assert.match(out, /1\. 第一步：\n\n> 列表里的引用说明\n\n\*\*2\.\*\* 第二步继续/);
  assert.doesNotMatch(out, /^[ ]+>/m);
});

test("v0.10.60: primitives fixes UTF-16 emoji split, code continuation indent, narrow tables, tilde backtick info, file:/// parens, Setext guard, and 4-space nested list", () => {
  // 1) Emoji surrogate safety in truncateWithOverflowByBytes & splitText
  const emojiWall = "🚀".repeat(80);
  const cut = truncateWithOverflowByBytes(emojiWall, 140);
  assert.equal(cut.truncated, true);
  assert.equal(hasLoneSurrogate(cut.text), false, "truncated head must have zero lone surrogates");
  assert.equal(hasLoneSurrogate(cut.overflow), false, "overflow tail must have zero lone surrogates");
  assert.ok(Buffer.byteLength(cut.text, "utf8") <= 140, `head exceeded budget: ${Buffer.byteLength(cut.text, "utf8")}`);

  const chunks = splitText(emojiWall, 51);
  for (const chunk of chunks) {
    assert.equal(hasLoneSurrogate(chunk), false, "splitText chunk must not split surrogate pair");
  }

  // 2) Code continuation indent preserved inside fenced code block
  const indentedPy = "```python\ndef demo():\n" + "    x = 1\n".repeat(40) + "```";
  const pyCut = truncateWithOverflowByBytes(indentedPy, 220);
  assert.match(pyCut.overflow, /^```python\n    x = 1/m, "overflow tail preserves 4-space Python indentation");
  const pyParts = splitText(indentedPy, 180);
  assert.match(pyParts[1], /^```python\n    x = 1/m, "splitText continuation preserves Python indentation");

  // 3) Narrow GFM table delimiter |-|:-:|
  const narrowTable = "| A | B |\n|-|:-:|\n| 1 | 2 |";
  assert.equal(containsMarkdownTable(narrowTable), true);
  assert.match(cardMarkdownContent(`1. 看表\n   ${narrowTable.replace(/\n/g, "\n   ")}`), /\n\n\| A \| B \|\n\|-\|:-\:\|\n\| 1 \| 2 \|/);

  // 4) Tilde fence with backtick in info keeps ~~~
  const tildeWithTick = "~~~ a`b\necho ok\n~~~";
  const tildeOut = cardMarkdownContent(tildeWithTick);
  assert.match(tildeOut, /^~~~a`b\necho ok\n~~~$/);

  // 5) file:/// links with balanced parens and angle brackets
  const parenLink = "文件：[app.exe](file:///C:/Program%20Files%20(x86)/Demo/app.exe) 与 [说明](<file:///C:/My Docs/readme.md>)";
  const linkOut = cardMarkdownContent(parenLink);
  assert.match(linkOut, /`C:\\Program Files \(x86\)\\Demo\\app\.exe`/);
  assert.match(linkOut, /`说明` \(`C:\\My Docs\\readme\.md`\)/);
  assert.doesNotMatch(linkOut, /file:\/\/\//);

  // 6) 4-space nested list after hoisted fence does not become an indented code block
  const afterFence = [
    "- 主项",
    "    ```js",
    "    const a = 1;",
    "    ```",
    "    - 子项一",
  ].join("\n");
  const afterFenceOut = cardMarkdownContent(afterFence);
  assert.match(afterFenceOut, /```\n\n  - 子项一/);

  // 7) 1-2 char `-` / `==` under prose gets guarded against accidental Setext heading
  const setextOut = cardMarkdownContent("第一行\n==\n第二行\n-");
  assert.match(setextOut, /第一行\n\n==\n第二行\n\n-/);
});

test("v0.10.60: run-card enforces strict JSON-escaped 28KB budget and renders engine-aware footer text", () => {
  const renderer = createRunCardRenderer({
    CONFIG: { engine: "antigravity", workspace: "C:\\work", debugCards: false, showFinalSteps: true, maxCardJsonBytes: 4000 },
    log: () => {},
    activeRuns: { runs: {} },
    saveActiveRuns: () => {},
    larkJsonWithData: async () => ({}),
    codexModelLabel: "gemini-4-neon",
    userTextFromContent: (c) => String(c || ""),
    effectiveSessionSettings: () => ({ model: "gemini-4-neon" }),
    updateSessionTokenUsage: () => {},
    updateSessionThreadStatus: () => {},
    updateSessionGoal: () => {},
    updateSessionFailure: () => {},
    clearSessionFailure: () => {},
    markSessionCompacted: () => {},
    resultTextFromState: () => "",
    goalStatusLabel: (s) => s,
    formatDuration: (ms) => `${ms}ms`,
    formatNumber: (n) => String(n),
    formatTime: () => "12:00",
  });

  // Heavy JSON escaping (quotes + backslashes + newlines double in JSON size)
  const state = renderer.createRunState({ id: "s1", title: "heavy-escape" }, {}, "prompt");
  state.blocks.push({ kind: "text", content: `\"\\\n`.repeat(1200), streaming: false });
  state.terminal = "done";
  const card = renderer.renderRunCard(state);
  const bytes = Buffer.byteLength(JSON.stringify(card), "utf8");
  assert.ok(bytes <= 4000, `JSON-escaped card bytes ${bytes} must stay <= 4000`);
  assert.ok(state.cardOverflowText.length > 0);

  // Engine-aware footer text
  assert.equal(renderer.renderFooterText("waiting", "12s", "antigravity"), "Antigravity 仍在处理，暂无新输出 · 12s");
  assert.equal(renderer.renderFooterText("reconnecting", "5s", "claude"), "Claude Code 连接中断，正在重连 · 5s");
  assert.equal(renderer.renderFooterText("waiting", "3s", "codex"), "Codex 仍在处理，暂无新输出 · 3s");
});

test("v0.10.60: action-cards clipOptionText preserves emojis and buildSessionListCard trims >28KB markdown instead of returning null", () => {
  const hugeMd = "**会话列表**\n\n" + Array.from({ length: 400 }, (_, i) => `${i + 1}. 超长会话描述内容_${"测".repeat(30)}_${i}`).join("\n");
  const switchOptions = Array.from({ length: 10 }, (_, i) => ({
    index: i + 1,
    title: `${"A".repeat(42)}🚀会话${i + 1}`,
    current: i === 0,
  }));
  const card = buildSessionListCard({
    markdownText: hugeMd,
    switchOptions,
    chatId: "oc_1",
    chatType: "p2p",
    sourceMessageId: "om_1",
  });
  assert.ok(card, "oversized session list must shrink markdown instead of returning null");
  assert.ok(Buffer.byteLength(JSON.stringify(card), "utf8") <= 28_000);
  const select = card.body.elements.find((e) => e.tag === "select_static");
  assert.ok(select && select.options.length > 0);
  for (const opt of select.options) {
    assert.equal(hasLoneSurrogate(opt.text.content), false);
  }
});

test("v0.10.60 (P1): direct-api downloads .json attachments cleanly and retries transient network errors on idempotent requests", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01060-direct-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let putAttempts = 0;
  let postNoUuidAttempts = 0;
  const api = createDirectApi({
    appId: "v01060-app",
    appSecret: "v01060-secret",
    delay: async () => {},
    fetchImpl: async (url, init) => {
      if (url.endsWith("/internal")) {
        return Response.json({ code: 0, tenant_access_token: "tok_60", expire: 7200 });
      }
      if (url.includes("/json-file-disp")) {
        return new Response('{"mcpServers":{"demo":{}}}', {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": 'attachment; filename="mcp_config.json"',
          },
        });
      }
      if (url.includes("/json-file-nodisp")) {
        return new Response('{"name":"pkg","version":"1.0.0"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/json-api-error")) {
        return new Response('{"code":234001,"msg":"resource not found"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/card-put")) {
        putAttempts += 1;
        if (putAttempts === 1) throw new Error("read ECONNRESET");
        return Response.json({ code: 0, data: { ok: true } });
      }
      if (url.includes("/card-create")) {
        postNoUuidAttempts += 1;
        throw new Error("socket hang up");
      }
      return Response.json({ code: 0, data: {} });
    },
  });

  const out1 = path.join(dir, "mcp_config.json");
  const r1 = await api.request("/open-apis/im/v1/messages/m1/resources/json-file-disp?type=file", { output: out1 });
  assert.equal(r1.code, 0);
  assert.equal(fs.readFileSync(out1, "utf8"), '{"mcpServers":{"demo":{}}}');

  const out2 = path.join(dir, "package.json");
  const r2 = await api.request("/open-apis/im/v1/messages/m1/resources/json-file-nodisp?type=file", { output: out2 });
  assert.equal(r2.code, 0);
  assert.equal(fs.readFileSync(out2, "utf8"), '{"name":"pkg","version":"1.0.0"}');

  const outErr = path.join(dir, "missing.json");
  const rErr = await api.request("/open-apis/im/v1/messages/m1/resources/json-api-error?type=file", { output: outErr });
  assert.equal(rErr.code, 1);
  assert.match(rErr.stderr, /234001/);
  assert.equal(fs.existsSync(outErr), false);

  const rPut = await api.request("/open-apis/cardkit/v1/cards/card-put", { method: "PUT", body: { sequence: 2 }, attempts: 3 });
  assert.equal(rPut.code, 0);
  assert.equal(putAttempts, 2, "idempotent PUT retries after ECONNRESET");

  const rCreate = await api.request("/open-apis/cardkit/v1/cards/card-create", { method: "POST", body: { type: "card_json" }, attempts: 3 });
  assert.equal(rCreate.code, 1);
  assert.equal(rCreate.stderr, "Feishu write outcome unknown");
  assert.equal(postNoUuidAttempts, 1, "non-idempotent POST without uuid never retries blindly");
});

test("v0.10.60: ManagedCard serializes concurrent flushPending/close and blocks double-send fallback on ambiguous reply timeout", async () => {
  let inFlightNow = 0;
  let maxConcurrent = 0;
  let replyFallbackCalls = 0;

  const ManagedCard = createManagedCardClass({
    cardThrottleMs: 10,
    larkJson: async (args) => {
      if (args.includes("+messages-reply")) throw new Error("request timed out after 12000ms");
      if (args.includes("+messages-send")) {
        replyFallbackCalls += 1;
        return { data: { message_id: "om_dup" } };
      }
      return {};
    },
    larkJsonWithData: async (args) => {
      if (args.includes("/open-apis/cardkit/v1/cards")) {
        return { data: { card_id: "c_1" } };
      }
      inFlightNow += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlightNow);
      await new Promise((r) => setTimeout(r, 20));
      inFlightNow -= 1;
      return {};
    },
    findDeepKey: (obj, key) => obj?.data?.[key] || "",
    idempotencyKey: (b, s) => `${b}:${s}`,
  });

  await assert.rejects(
    () => ManagedCard.open("oc_1", { schema: "2.0" }, "base", { replyToMessageId: "om_parent" }),
    /timed out/,
  );
  assert.equal(replyFallbackCalls, 0, "ambiguous reply timeout must not fall back to +messages-send");

  const card = new ManagedCard("c_1", "om_1");
  card.update({ step: 1 });
  await new Promise((r) => setTimeout(r, 2));
  card.pendingCard = { step: 2 };
  await Promise.all([card.flushPending(), card.close({ step: 3 })]);
  assert.equal(maxConcurrent, 1, "putCard calls must remain strictly serialized");
});

test("v0.10.60 (P1): lifecycle auto-restarts optional card.action.trigger consumer on exit and cleans up on shutdown", async () => {
  const spawned = [];
  const children = [];
  const shutdownCallbacks = new Set();
  const activeChildren = new Map();
  let pidSeq = 9000;

  const lifecycle = createBridgeLifecycle({
    CONFIG: {
      workspace: process.cwd(),
      larkProfileHome: "",
      larkCli: { command: "lark-cli", argsPrefix: [] },
      eventKeys: ["im.message.receive_v1", "card.action.trigger"],
    },
    log: () => {},
    pidPath: "",
    stopPath: "",
    rememberEvent: () => false,
    releaseSingleInstanceLock: () => {},
    shutdownCallbacks,
    activeChildren,
    terminateProcessTree: () => {},
    eventReplayGuard: { inspect: () => ({ stale: false }) },
    eventDispatcher: { enqueue: () => {} },
    routeSideEvent: () => true,
  }, {
    optionalConsumerBackoffBaseMs: 50,
    optionalConsumerHealthyMs: 5000,
    spawnProcess: (_cmd, args) => {
      const child = new EventEmitter();
      child.pid = ++pidSeq;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => {};
      spawned.push(args[2]);
      children.push(child);
      return child;
    },
  });

  lifecycle.startEventConsumer("card.action.trigger");
  assert.deepEqual(spawned, ["card.action.trigger"]);
  assert.equal(shutdownCallbacks.size, 1);

  children[0].emit("close", 1);
  assert.equal(activeChildren.size, 0);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(spawned.length, 2, "optional card.action.trigger consumer automatically respawned");
  assert.equal(shutdownCallbacks.size, 1, "old shutdown callback was cleaned up before registering new child");

  for (const cb of [...shutdownCallbacks]) await cb();
});

test("v0.10.60: attachments downloadAllAttachments keeps sibling files when one download throws", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01060-att-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const manager = createAttachmentManager({
    CONFIG: { workspace: dir, attachmentRelDir: ".att", maxFileAttachmentBytes: 10_000_000 },
    log: () => {},
    safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]/g, "_"),
    runLark: async (args) => {
      const key = args[args.indexOf("--file-key") + 1];
      const out = path.resolve(dir, args[args.indexOf("--output") + 1]);
      if (key === "img_boom") throw new Error("unexpected socket crash");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, "ok-content", "utf8");
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: out } }), stderr: "" };
    },
  });

  const event = {
    message_id: "om_multi",
    message_type: "post",
    content: JSON.stringify({
      content: [
        [{ tag: "img", image_key: "img_boom" }, { tag: "img", image_key: "img_ok" }],
        [{ tag: "file", file_key: "file_v3_ok", file_name: "note.txt" }],
      ],
    }),
  };

  const results = await manager.downloadAllAttachments(event);
  assert.equal(results.length, 2, "sibling image and file must be preserved");
  assert.equal(event.attachmentFailures.length, 1);
  assert.equal(event.attachmentFailures[0].fileKey, "img_boom");
});

test("v0.10.60 (P1): quick panel stop targets active chat run, reset_request uses distinct dedupeKey, and isOwner receives unionId", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01060-panel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const card = buildQuickActionsCard({ chatId: "oc_1", chatType: "p2p", runMessageId: "om_old_finished" });
  const stopBtn = card.body.elements[0].columns[0].elements[0];
  assert.equal(stopBtn.behaviors[0].value.action, "stop");
  assert.equal(stopBtn.behaviors[0].value.scope, "chat");

  const parsedPanelStop = parseRunButtonAction({
    event_id: "e_stop_1",
    action_tag: "button",
    action_value: JSON.stringify(stopBtn.behaviors[0].value),
    chat_id: "oc_1",
    message_id: "om_panel",
    operator_id: "ou_owner123",
    operator_union_id: "on_ownerShared123",
  });
  assert.equal(parsedPanelStop.chatScoped, true);
  assert.equal(parsedPanelStop.operatorUnionId, "on_ownerShared123");

  let contactLookups = 0;
  const larkCalls = [];
  const enqueued = [];
  const notices = [];
  const runtime = {
    CONFIG: {
      features: { cardButtons: true },
      stateDir: dir,
      eventKeys: [],
      ownerOpenId: "on_ownerShared123",
    },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: {
      resolveUserUnionId: async () => {
        contactLookups += 1;
        return "";
      },
    },
    larkJsonWithData: async (_args, data) => {
      larkCalls.push(data);
      return { code: 0, data: { message_id: `om_msg_${larkCalls.length}`, chat_id: "oc_1" } };
    },
    sendText: async (chatId, text) => notices.push({ chatId, text }),
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (ev) => enqueued.push(ev) },
    activeRuns: { runs: { om_current_running: { messageId: "om_current_running", chatId: "oc_1" } } },
    shutdownCallbacks: new Set(),
  };

  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());

  // 1) Quick panel stop with old run_message_id stops the active chat run AND authenticates via unionId with 0 contact lookups
  controller.routeSideEvent("card.action.trigger", {
    event_id: "e_stop_panel",
    action_tag: "button",
    action_value: JSON.stringify(stopBtn.behaviors[0].value),
    chat_id: "oc_1",
    message_id: "om_panel",
    operator_id: "ou_owner123",
    operator_union_id: "on_ownerShared123",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(contactLookups, 0, "unionId passed to isOwner must avoid extra contact lookup");
  assert.equal(enqueued.length, 1);
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/stop" });

  // 2) Stale run card stop (without scope: "chat") still refuses to stop a newer run
  const staleStopVal = { ...stopBtn.behaviors[0].value };
  delete staleStopVal.scope;
  controller.routeSideEvent("card.action.trigger", {
    event_id: "e_stop_stale",
    action_tag: "button",
    action_value: JSON.stringify(staleStopVal),
    chat_id: "oc_1",
    message_id: "om_old_card",
    operator_id: "ou_owner123",
    operator_union_id: "on_ownerShared123",
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(enqueued.length, 1);
  assert.match(notices[0].text, /已经结束/);

  // 3) reset_request uses distinct eventId-based uuid on repeat click (no Feishu uuid collision)
  let clock = 10_000;
  const resetSends = [];
  const resetHandler = createCardActionHandler({
    isOwner: async ({ unionId }) => unionId === "on_ownerShared123",
    isRunActive: () => false,
    sendAnchor: async () => ({ messageId: "om_a", chatId: "oc_1" }),
    enqueueSynthetic: () => {},
    notify: async () => {},
    sendResetConfirmCard: async (opts) => { resetSends.push(opts); return true; },
    now: () => clock,
  });
  const resetVal = JSON.stringify({
    bridge: "codex_bridge_run", v: 1, action: "reset_request", run_message_id: "om_panel", chat_id: "oc_1", chat_type: "p2p",
  });
  await resetHandler({ event_id: "e_r1", action_tag: "button", action_value: resetVal, chat_id: "oc_1", message_id: "om_panel", operator_id: "ou_1", operator_union_id: "on_ownerShared123" });
  clock += 4_000;
  await resetHandler({ event_id: "e_r2", action_tag: "button", action_value: resetVal, chat_id: "oc_1", message_id: "om_panel", operator_id: "ou_1", operator_union_id: "on_ownerShared123" });
  assert.equal(resetSends.length, 2);
  assert.notEqual(resetSends[0].eventId, resetSends[1].eventId);
});

test("v0.10.60 (P1): model-reasoning supports ultra/persistent for GPT-6.3 Astra while keeping legacy 7-effort tables clean", () => {
  const registry = loadRegistry();
  const ultra = mapReasoningEffort({ provider: "openai", model: "gpt-6.3-astra", effort: "ultra" }, registry);
  assert.equal(ultra.supported, true);
  assert.equal(ultra.effectiveEffort, "ultra");
  assert.equal(ultra.upstreamValue, "ultra");

  const persistent = mapReasoningEffort({ provider: "openai", model: "gpt-6.3-astra", effort: "persistent" }, registry);
  assert.equal(persistent.supported, true);
  assert.equal(persistent.effectiveEffort, "persistent");

  const accepted = acceptedEfforts(ultra.capability, registry);
  assert.ok(accepted.includes("ultra"));
  assert.ok(accepted.includes("persistent"));

  const lines = capabilityOutcomeLines({ provider: "openai", model: "gpt-6.3-astra", currentEffort: "ultra" }, registry);
  assert.ok(lines.some((line) => line.includes("`ultra` → `ultra` ← 当前")));

  const legacyRejected = mapReasoningEffort({ provider: "xai", model: "grok-4.5", effort: "ultra" }, registry);
  assert.equal(legacyRejected.supported, false);
});

test("v0.10.60: Codex router syncs CONFIG on /model save, displays codexSandbox, and passes chat_type to /goal", async () => {
  const config = {
    engine: "codex",
    codexSandbox: "danger-full-access",
    codexModel: "gpt-5.6-sol",
    codexReasoning: "high",
  };
  const session = {
    id: "s_1",
    title: "Test",
    modelOverride: "gpt-6.3-astra",
    reasoningOverride: "ultra",
    messages: [],
  };
  const written = [];
  let goalStartEvent = null;
  let lastMarkdown = "";
  const router = createCommandRouter({
    CONFIG: config,
    ENGINE_LABEL: "Codex",
    log: () => {},
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    pendingDeleteConfirmations: new Map(),
    stoppedJobs: new Set(),
    REASONING_EFFORTS: new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]),
    MODEL_REASONING_REGISTRY: loadRegistry(),
    PROVIDER_BUNDLES: [],
    findCodexProvider: () => ({ id: "openai", name: "OpenAI" }),
    findProviderBundle: () => null,
    listCodexProviders: () => [],
    displayServiceTier: () => "标准",
    getSession: () => session,
    saveSessions: () => {},
    sessions: { chats: {} },
    recordChatScope: () => ({}),
    syncChatSessionsWithCodex: async () => {},
    effectiveSessionSettings: (s) => ({
      model: s.modelOverride || config.codexModel,
      provider: "openai",
      accountAlias: "",
      requestedReasoning: s.reasoningOverride || config.codexReasoning,
      reasoning: s.reasoningOverride || config.codexReasoning,
      reasoningMapping: { supported: true, mapped: false },
      serviceTier: "",
    }),
    writeCodexConfigValue: async (k, v) => { written.push([k, v]); },
    sendMarkdown: async (_chatId, md) => { lastMarkdown = md; },
    sendText: async () => {},
    refreshGoalRunForNativeState: async () => null,
    activeGoalRunForChat: () => null,
    startGoalRun: async (_chatId, ev) => { goalStartEvent = ev; return { goal: { status: "active", objective: "ship" } }; },
  });

  await router.handleCommand(
    { chat_id: "oc_1", chat_type: "p2p", message_id: "om_1" },
    { name: "/model", rest: "save" },
  );
  assert.deepEqual(written, [["model", "gpt-6.3-astra"], ["model_reasoning_effort", "ultra"]]);
  assert.equal(config.codexModel, "gpt-6.3-astra");
  assert.equal(config.codexReasoning, "ultra");
  assert.match(lastMarkdown, /danger-full-access/, "Codex /model status card shows CONFIG.codexSandbox");
  assert.match(lastMarkdown, /ultra/, "saving global keeps ultra instead of reverting to stale startup env");

  await router.handleCommand(
    { chat_id: "oc_1", chat_type: "p2p", message_id: "om_goal_1" },
    { name: "/goal", rest: "完成回归验证" },
  );
  assert.equal(goalStartEvent?.chat_type, "p2p", "/goal must pass chat_type so run-card buttons render");
});

test("v0.10.60: shared-sessions bindNativeSession dynamically trusts newly created sibling Bot homes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01060-shared-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sharedRoot = path.join(root, "claude-shared-sessions");
  const managedRoot = path.join(root, "managed-bots");
  const bot1Home = path.join(root, "claude-homes", "claude-1");
  const bot2Home = path.join(root, "claude-homes", "claude-2");
  const bot1State = path.join(root, "instances", "claude-1", "state");
  fs.mkdirSync(bot1Home, { recursive: true });
  fs.mkdirSync(bot2Home, { recursive: true });
  fs.mkdirSync(bot1State, { recursive: true });

  const store = createSharedClaudeSessionStore({
    config: {
      engine: "claude",
      larkProfile: "claude-1",
      claudeHome: bot1Home,
      workspace: path.join(root, "ws-1"),
      stateDir: bot1State,
      claudeSharedSessionsRoot: sharedRoot,
      ownerOpenId: "ou_owner",
    },
    sessionsPath: path.join(bot1State, "sessions.json"),
    createSessionData: (title) => ({ id: `s_${Math.random().toString(16).slice(2, 8)}`, title, createdAt: Date.now() }),
  });

  // Simulate creating claude-2 AFTER claude-1 already started
  fs.mkdirSync(path.join(managedRoot, "claude-2"), { recursive: true });
  fs.writeFileSync(path.join(managedRoot, "claude-2", "bot.json"), JSON.stringify({
    name: "claude-2",
    engine: "claude",
    claudeHome: bot2Home,
    workspace: path.join(root, "ws-2"),
  }), "utf8");

  const bound = store.shared.bindNativeSession("oc_1", {
    title: "新 Bot 原生会话",
    claudeSessionId: "native-uuid-2",
    claudeSessionHome: bot2Home,
    claudeWorkspace: path.join(root, "ws-2"),
  }, { chatId: "oc_1", chatType: "p2p", senderId: "ou_owner" });

  assert.equal(bound.claudeSessionId, "native-uuid-2");
  assert.equal(path.resolve(bound.claudeSessionHome), path.resolve(bot2Home));
});
