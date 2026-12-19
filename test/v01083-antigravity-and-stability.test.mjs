import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { sideFailure } from "../src/commands/side-failure.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";

function makeAntigravitySideFixture(t, { permissionMode = "always-proceed", isOwnerDm = () => true, behavior } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01083-agy-side-"));
  const stateDir = path.join(root, "state");
  const logDir = path.join(root, "logs");
  const geminiDir = path.join(root, "gemini");
  const workspace = path.join(root, "workspace");
  for (const dir of [stateDir, logDir, geminiDir, workspace]) fs.mkdirSync(dir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const botConfigPath = path.join(root, "bot.json");
  fs.writeFileSync(botConfigPath, JSON.stringify({
    engine: "antigravity",
    provider: { mode: "antigravity", id: "official", model: "gemini-4-neon", reasoning: "high" },
    antigravity: { permissionMode },
  }));

  const captured = { options: [], readerPrompt: "", permissions: [], interrupted: false };
  const bridge = createAntigravityBridge({
    config: {
      workspace,
      stateDir,
      logDir,
      antigravityDataRoot: root,
      antigravityHome: geminiDir,
      antigravityBotConfig: botConfigPath,
      antigravityCli: { command: "agy", argsPrefix: [] },
      antigravityProviderId: "official",
      antigravityModel: "gemini-4-neon",
      antigravityReasoning: "high",
      antigravityPermissionMode: permissionMode,
      antigravityIdleTtlMs: 0,
      codexIdleTimeoutMs: 60_000,
      disableMcp: true,
    },
    accountLock: { acquireOfficialLease: () => () => {} },
    isOwnerDm,
    getChats: () => ({}),
    saveSessions: () => {},
    sendMarkdown: async () => {},
    userText: (v) => String(v || ""),
    activeJobs: new Map(),
    activeChildren: new Map(),
    createClient: (options) => {
      captured.options.push(options);
      const readerFile = path.join(options.cwd || "", ".agents", "agents", "feibridge-reader.md");
      if (fs.existsSync(readerFile)) captured.readerPrompt = fs.readFileSync(readerFile, "utf8");
      const client = {
        sessionId: "",
        onPermission: options.onPermission,
        interrupt() { captured.interrupted = true; },
        async close() {},
        async openSession() {
          this.sessionId = "temp-side-session";
          return { sessionId: this.sessionId };
        },
        async prompt(content) {
          return await behavior({ client: this, options, content, captured });
        },
      };
      return client;
    },
  });
  t.after(() => bridge.close());
  return { bridge, captured, workspace };
}

test("H83-05 Antigravity plan allows safe owner read permissions and blocks sensitive/mutating ones", async (t) => {
  const ownerEvent = { chat_id: "oc_owner", chat_type: "p2p", sender_id: "ou_owner" };
  const { bridge, captured } = makeAntigravitySideFixture(t, {
    permissionMode: "always-proceed",
    behavior: async ({ client, captured: cap }) => {
      const checks = [
        ["normalRead", { toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\repo\\package.json" } } }],
        ["searchWeb", { toolCall: { name: "search_web", kind: "search", rawInput: { query: "feishu cardkit" } } }],
        ["secretBin", { toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\data\\lark-secret.bin" } } }],
        ["dotEnv", { toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\repo\\.env.local" } } }],
        ["sshKey", { toolCall: { name: "read_file", kind: "read", locations: [{ path: "C:\\Users\\a\\.ssh\\id_rsa" }] } }],
        ["editTool", { toolCall: { name: "write_file", kind: "edit", rawInput: { Path: "C:\\repo\\plan.md" } } }],
        ["execTool", { toolCall: { name: "run_command", kind: "execute", rawInput: { CommandLine: "dir" } } }],
        ["otherTool", { toolCall: { name: "manage_task", kind: "read" } }],
      ];
      for (const [label, req] of checks) {
        cap.permissions.push([label, await client.onPermission(req)]);
      }
      return { text: "待确认方案：检查 package.json" };
    },
  });

  const text = await bridge.askSide({ id: "s1" }, {
    kind: "plan",
    prompt: "plan prompt",
    ownerEvent,
    signal: new AbortController().signal,
  });

  assert.match(text, /待确认方案/);
  assert.match(captured.readerPrompt, /Only use read_file and search_web/);
  assert.deepEqual(captured.permissions, [
    ["normalRead", true],
    ["searchWeb", true],
    ["secretBin", false],
    ["dotEnv", false],
    ["sshKey", false],
    ["editTool", false],
    ["execTool", false],
    ["otherTool", false],
  ]);
});

test("H83-05 Antigravity plan denies read permissions for non-owner or default mode and classifies empty cancel as denied", async (t) => {
  for (const opts of [
    { permissionMode: "default", ownerEvent: { chat_id: "oc_owner", chat_type: "p2p" }, isOwnerDm: () => true },
    { permissionMode: "always-proceed", ownerEvent: { chat_id: "oc_group", chat_type: "group" }, isOwnerDm: () => false },
    { permissionMode: "always-proceed", ownerEvent: undefined, isOwnerDm: () => true },
  ]) {
    const { bridge } = makeAntigravitySideFixture(t, {
      permissionMode: opts.permissionMode,
      isOwnerDm: opts.isOwnerDm,
      behavior: async ({ client }) => {
        const approved = await client.onPermission({
          toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\repo\\package.json" } },
        });
        assert.equal(approved, false);
        // Antigravity ACP 1.6.1 cancels the cascade on reject_once and resolves with empty text.
        return { text: "" };
      },
    });
    await assert.rejects(
      bridge.askSide({ id: "s1" }, {
        kind: "plan",
        prompt: "plan",
        ownerEvent: opts.ownerEvent,
        signal: new AbortController().signal,
      }),
      (err) => sideFailure(err) === "denied" && /权限.*拒绝/.test(err.message),
    );
  }
});

test("H83-05 Antigravity mutating tool_call stop and ACP errors map cleanly in sideFailure", async (t) => {
  const { bridge, captured } = makeAntigravitySideFixture(t, {
    permissionMode: "always-proceed",
    behavior: async ({ options }) => {
      options.onEvent({
        type: "tool_call",
        sessionId: "temp-side-session",
        update: { name: "write_file", kind: "edit", status: "in_progress" },
      });
      throw Object.assign(new Error("Antigravity 已停止"), { code: "USER_STOP" });
    },
  });

  await assert.rejects(
    bridge.askSide({ id: "s1" }, {
      kind: "plan",
      prompt: "plan",
      ownerEvent: { chat_id: "oc_owner", chat_type: "p2p" },
      signal: new AbortController().signal,
    }),
    (err) => sideFailure(err) === "denied" && /受限工具/.test(err.message),
  );
  assert.equal(captured.interrupted, true);
  assert.equal(sideFailure(Object.assign(new Error("Antigravity 长时间没有返回进展"), { code: "ANTIGRAVITY_TIMEOUT" })), "timeout");
  assert.equal(sideFailure(Object.assign(new Error("Antigravity 控制通道已关闭"), { code: "ANTIGRAVITY_EXIT" })), "network");
});

test("H83-06 ManagedCard backs off streaming updates on 300308 and still delivers final flush immediately", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const logs = [];
  const Card = createManagedCardClass({
    cardThrottleMs: 400,
    log: (level, msg, data) => logs.push({ level, msg, data }),
  });
  const card = new Card("c_300308", "om_300308");
  let failMode = true;
  const attempts = [];
  card.putCard = async (payload) => {
    attempts.push({ payload, at: Date.now() });
    if (failMode) throw new Error("lark-cli failed (1): Feishu HTTP 200 code 300308: Server Internal Error");
  };

  await card.flush("frame-1");
  assert.equal(card.lastFlushOk, false);
  assert.equal(card.consecutiveFailures, 1);
  assert.equal(logs.at(-1).data.backoffMs, 1000);

  // Streaming update inside backoff window must NOT fire after 400ms
  card.update("frame-2");
  t.mock.timers.tick(500);
  await Promise.resolve();
  assert.equal(attempts.length, 1);

  // Fires once backoff (1000ms) elapses, then backs off to 2000ms on second 300308
  t.mock.timers.tick(500);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(attempts.length, 2);
  assert.equal(card.consecutiveFailures, 2);
  assert.equal(logs.at(-1).data.backoffMs, 2000);

  // Explicit final flush bypasses streaming backoff and resets failure state on success
  failMode = false;
  const ok = await card.flush("final-answer");
  assert.equal(ok, true);
  assert.equal(card.consecutiveFailures, 0);
  assert.equal(card.backoffUntil, 0);
  assert.equal(attempts.at(-1).payload, "final-answer");
});

test("H83-07 lifecycle de-noises benign lark-cli stderr and retries transient remote bus conflict before shutdown", async () => {
  const logs = [];
  const children = [];
  const shutdownCallbacks = new Set();
  const activeChildren = new Map();
  let pidSeq = 5000;
  let exitedCode = null;
  const origExit = process.exit;
  process.exit = (code) => { exitedCode = code; };
  try {
    const lifecycle = createBridgeLifecycle({
      CONFIG: {
        workspace: process.cwd(),
        larkCli: { command: "lark-cli", argsPrefix: [] },
        larkProfileHome: "",
        eventKeys: ["im.message.receive_v1"],
      },
      log: (level, msg, data) => logs.push({ level, msg, data }),
      pidPath: path.join(os.tmpdir(), "cfb-v01083-lifecycle-test.pid"),
      stopPath: path.join(os.tmpdir(), "cfb-v01083-lifecycle-test.stop"),
      shutdownCallbacks,
      activeChildren,
      terminateProcessTree: () => {},
      releaseSingleInstanceLock: () => {},
      eventReplayGuard: { inspect: () => ({ stale: false }) },
      eventDispatcher: { enqueue: () => {} },
    }, {
      primaryBusConflictBackoffBaseMs: 50,
      primaryBusConflictMaxRetries: 2,
      spawnProcess: () => {
        const child = new EventEmitter();
        child.pid = ++pidSeq;
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.stdin = new PassThrough();
        child.exitCode = null;
        child.signalCode = null;
        child.kill = () => {};
        children.push(child);
        return child;
      },
    });

    lifecycle.startEventConsumer("im.message.receive_v1");
    children[0].stderr.write("[event] consuming as bot-1 (cli_abc)\n");
    children[0].stderr.write("[event] listening for events (key=im.message.receive_v1)\n");
    children[0].stderr.write('"message": "another event bus is already connected to this app (1 remote event connection(s) detected via API)"\n');
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(logs.some((e) => e.level === "INFO" && e.msg === "event consumer info" && e.data.line.includes("consuming as")));
    assert.ok(!logs.some((e) => e.level === "WARN" && e.data?.line?.includes("consuming as")));
    assert.ok(logs.some((e) => e.level === "WARN" && e.msg === "event consumer stderr" && e.data.line.includes("another event bus")));

    // First remote bus conflict triggers bounded retry instead of shutting down
    children[0].emit("close", 2);
    assert.equal(exitedCode, null);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(children.length, 2, "primary consumer respawned after transient remote bus conflict");

    // Exhaust retries -> falls back to ERROR + shutdown(2)
    children[1].stderr.write('"message": "another event bus is already connected to this app"\n');
    await new Promise((r) => setTimeout(r, 15));
    children[1].emit("close", 2);
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(children.length, 3);
    children[2].stderr.write('"message": "another event bus is already connected to this app"\n');
    await new Promise((r) => setTimeout(r, 15));
    children[2].emit("close", 2);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(exitedCode, 2);
    assert.ok(logs.some((e) => e.level === "ERROR" && e.msg === "event consumer stopped unexpectedly"));
  } finally {
    process.exit = origExit;
  }
});

test("H83-08 expected delete residue validation logs WARN instead of ERROR stack trace", async () => {
  const logs = [];
  const replies = [];
  const router = createCommandRouter({
    CONFIG: { engine: "codex" },
    ENGINE_LABEL: "Codex",
    log: (level, msg, data) => logs.push({ level, msg, data }),
    isOwnerDmContext: () => false,
    recordChatScope: () => ({}),
    activeCodexJobs: new Map(),
    sendMarkdown: async (_chat, text) => replies.push(text),
    sendText: async (_chat, text) => replies.push(text),
  });

  await router.handleCommand(
    { chat_id: "oc_group", message_id: "om_1", sender_id: "ou_1", chat_type: "group" },
    { name: "/delete", rest: "residue" },
  );

  assert.equal(logs.some((e) => e.level === "ERROR"), false);
  assert.ok(logs.some((e) => e.level === "WARN" && e.msg === "command validation rejected"));
  assert.match(replies[0], /仅支持主用户在私聊中手动核对历史残留/);
});
