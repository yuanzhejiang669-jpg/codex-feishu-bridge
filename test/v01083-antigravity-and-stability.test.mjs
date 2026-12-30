import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { primaryPlan } from "./fixtures/plan-runner.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { AntigravityAcpClient, antigravityArguments, safeMessage } from "../src/antigravity/acp-client.mjs";
import { randomUUID } from "node:crypto";
import { createLogger } from "../src/logging/logger.mjs";
import { registerInjectedSecrets } from "../src/logging/secret-values.mjs";
import { errorText, classifyCodexFailure, failureDetailText } from "../src/logging/errors.mjs";
import { createCodexProviderConfig } from "../src/providers/codex-config.mjs";
import { sideFailure } from "../src/commands/side-failure.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";

function makeAntigravitySideFixture(t, { confirmRead = false, permissionMode = "always-proceed", isOwnerDm = () => true, behavior, sendMarkdown = async () => {} } = {}) {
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

  const activeJobs = new Map();
  const captured = { options: [], opened: [], readerPrompt: "", permissions: [], interrupted: false };
  let active;
  const noop = () => {};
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
    getChatState: () => ({ sessions: [] }), getSession: () => active,
    markPhase: noop, ensureDone: noop, markInterrupted: noop, markError: noop, reduceEvent: noop,
    sendMarkdown: async (chat, message, ...rest) => {
      await sendMarkdown(chat, message, ...rest);
      const ticket = message.match(/\/approve (\w+)/)?.[1];
      if (ticket && confirmRead) {
        const read = (/\*\*search_web\*\*/.test(message) ||
          (/\*\*read_file\*\*/.test(message) && /Path|locations/.test(message))) && !message.includes("private.txt");
        captured.seenTickets ||= [];
        captured.seenTickets.push(ticket);
        await bridge.handleCommand({ ...actor, chat_id: chat }, { name: read ? "/approve" : "/deny", rest: ticket });
      }
    },
    userText: (v) => String(v || ""),
    activeJobs,
    activeChildren: new Map(),
    createClient: (options) => {
      captured.options.push(options);
      const readerFile = path.join(options.cwd || "", ".agents", "agents", "feibridge-reader.md");
      if (fs.existsSync(readerFile)) captured.readerPrompt = fs.readFileSync(readerFile, "utf8");
      const client = {
        sessionId: "", runtime: { modes: { currentModeId: options.permissionMode } },
        onPermission: options.onPermission,
        interrupt() { captured.interrupted = true; },
        async close() {},
        async openSession(request) {
          captured.opened.push(request);
          captured.onOpen?.();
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
  const run = (session, request) => {
    active = session;
    return request.kind === "plan" ? primaryPlan(bridge, session, request) : bridge.askSide(session, request);
  };
  return { bridge, captured, workspace, run, botConfigPath, activeJobs };
}

const actor = { chat_id: "oc_unit", sender_id: "ou_owner", chat_type: "p2p", message_id: "om_message" };
const execute = { sessionId: "temp-side-session",
  toolCall: { toolCallId: "call", name: "run_command", kind: "execute", rawInput: { CommandLine: "echo test" } },
  options: ["allow_always", "allow_once", "reject_once"].map(kind => ({ kind, optionId: kind })) };
const question = (extra = {}) => ({ kind: "btw", ownerEvent: actor, prompt: "test", signal: new AbortController().signal, ...extra });

test("an ACP rebuild separates the literal request and warns on combined text bytes", async t => {
  const notices = [], sent = [];
  const { run } = makeAntigravitySideFixture(t, {
    sendMarkdown: async (_, text) => notices.push(text),
    behavior: async ({ content }) => { sent.push(content); return { text: "ok" }; },
  });
  const sideInput = "  单独这一条\n" + "x".repeat(94000);
  const sideContext = "\n\n" + JSON.stringify({ previousSideExchanges: [{ question: "past", answer: "y".repeat(98000) }] });
  await run({ id:"s1" },question({ sideInput, sideContext }));
  assert.deepEqual(sent,[[{ type:"text", text:sideInput },{ type:"text", text:sideContext }]]);
  assert.ok(notices.some(text=>text.includes("191,985")));
});

test("H96-01 a fresh owner selection starts independent ACP clients with the native full grant", async t => {
  const notices = [];
  const { bridge, run, captured, botConfigPath } = makeAntigravitySideFixture(t, {
    sendMarkdown: async (_, text) => notices.push(text),
    behavior: async ({ content }) => ({ text: content[0].text }),
  });
  const session = { id: "s1" };
  const mode = rest => bridge.handleCommand(actor, { name: "/mode", rest });
  const input = "   问题\n 012  ";
  const ask = () => run(session, question({ sideInput: input }));
  const skipped = options => antigravityArguments(options).includes("--dangerously-skip-permissions");
  assert.equal(await ask(), input);
  assert.equal(skipped(captured.options[0]), false);
  await mode("");
  assert.match(notices.at(-1), /旧版仅主进程/);
  await mode("always-proceed");
  assert.equal(JSON.parse(fs.readFileSync(botConfigPath)).antigravity.fullAccessScope, "owner-dialogs");
  assert.equal(bridge.settings(session).fullAccessScope, "owner-dialogs");
  assert.match(notices.at(-1), /本人私聊插问/);
  assert.match(notices.at(-1), /先做计划.*未授权/);
  const responses = await Promise.all(Array.from({ length: 5 }, ask));
  assert.deepEqual(responses, Array(5).fill(input));
  assert.equal(captured.options.length, 6);
  assert.ok(captured.options.slice(1).every(skipped));
  assert.ok(captured.opened.every(request => request.mode === ""));
  await mode("default");
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(botConfigPath)).antigravity, "fullAccessScope"), false);
  assert.equal(await ask(), input);
  assert.equal(skipped(captured.options.at(-1)), false);
  assert.equal(captured.opened.at(-1).mode, "default");
});

test("H96-01 no group, synthetic or unverified grant and no access for a different owner", async t => {
  const { bridge, run, captured } = makeAntigravitySideFixture(t, {
    isOwnerDm: (chat, e) => chat === actor.chat_id && e?.sender_id === actor.sender_id && e.chat_type === "p2p",
    behavior: async () => ({ text: "unexpected" }),
  });
  const grant = event => bridge.handleCommand(event, { name: "/mode", rest: "always-proceed" });
  for (const changes of [{ chat_type: "group" }, { synthetic: true }, { sender_id: "ou_stranger" }]) {
    await assert.rejects(grant({ ...actor, ...changes }), /主人/);
    await assert.rejects(bridge.handleCommand({ ...actor, ...changes },
      { name: "/mode", rest: "always-proceed --include-plans" }), /主人/);
    assert.equal(bridge.settings({}).fullAccessScope, undefined);
  }
  await grant(actor);
  for (const changes of [{ chat_type: "group" }, { sender_id: "ou_stranger" }]) {
    await assert.rejects(run({ id: "s" }, question({ ownerEvent: { ...actor, ...changes } })), { code: "SIDE_POLICY" });
  }
  assert.equal(captured.options.length, 0);
});

test("H96-01 owner full execution never overrides an active plan or a stricter native plan", async t => {
  const { bridge, run, captured, activeJobs } = makeAntigravitySideFixture(t, { behavior: async () => ({ text: "ok" }) });
  await bridge.handleCommand(actor, { name: "/mode", rest: "always-proceed" });
  const session = { id: "primary" };
  for (const live of [{ planning: true }, { client: { runtime: { modes: { currentModeId: "plan" } } } }]) {
    activeJobs.set(actor.chat_id, { ...live, sessionId: session.id });
    assert.equal(await run(session, question()), "ok");
    assert.equal(captured.options.at(-1).permissionMode, "plan");
    assert.equal(captured.opened.at(-1).mode, "plan");
    assert.ok(!antigravityArguments(captured.options.at(-1)).includes("--dangerously-skip-permissions"));
  }
  activeJobs.delete(actor.chat_id);
  assert.equal(await run(session, question()), "ok");
  assert.equal(captured.options.at(-1).permissionMode, "always-proceed");
});

test("H96-02 real ACP requests still require the owner's one-shot decision under a scoped grant", async t => {
  const messages = [];
  const { bridge, run } = makeAntigravitySideFixture(t, {
    sendMarkdown: async (_, text) => messages.push(text),
    behavior: async ({ client }) => ({ text: await client.onPermission(execute) ? "unexpected" : "" }),
  });
  await bridge.handleCommand(actor, { name: "/mode", rest: "always-proceed" });
  const denied = assert.rejects(run({ id: "s" }, question()), { code: "SIDE_APPROVAL_DENIED" });
  await new Promise(resolve => setImmediate(resolve));
  const notice = messages.find(m => m.includes("/approve "));
  assert.match(notice, /run_command/);
  assert.doesNotMatch(notice, /主任务的完全执行设置不变/);
  const token = notice.match(/\/approve (\w+)/)[1];
  await bridge.handleCommand(actor, { name: "/deny", rest: token });
  await denied;
  await bridge.handleCommand(actor, { name: "/approve", rest: token });
  assert.match(messages.at(-1), /过期/);
});

test("H96-02 a revoked owner grant cannot submit after an asynchronous native fork", async t => {
  let prompts = 0;
  const { bridge, run, captured, botConfigPath } = makeAntigravitySideFixture(t, {
    behavior: async () => { prompts++; return { text: "unexpected" }; },
  });
  await bridge.handleCommand(actor, { name: "/mode", rest: "always-proceed" });
  captured.onOpen = () => {
    const b = JSON.parse(fs.readFileSync(botConfigPath));
    delete b.antigravity.fullAccessScope;
    fs.writeFileSync(botConfigPath, JSON.stringify(b));
  };
  await assert.rejects(run({ id: "s" }, question()), { code: "SIDE_POLICY" });
  assert.equal(prompts, 0);
});

test("H90-02 ACP owner permission is interactive, one-shot, redacted and scoped to each side request", async t => {
  const notices = [], token = randomUUID();
  registerInjectedSecrets({ FEISHU_APP_SECRET: token });
  const { bridge } = makeAntigravitySideFixture(t, {
    sendMarkdown: async (_, text) => notices.push(text),
    behavior: async ({ client }) => {
      const approved = await client.onPermission({ ...execute, toolCall: { ...execute.toolCall,
        rawInput: { CommandLine: "echo " + token } } });
      return { text: approved ? "ok" : "" };
    },
  });
  const one = bridge.askSide({ id: "a" }, question());
  const two = bridge.askSide({ id: "b" }, question());
  const outcome = Promise.allSettled([one, two]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notices.length, 2);
  assert.ok(notices.every(item => item.includes("插问") && !item.includes(token)));
  assert.ok(notices.every(item => item.includes("独立插问申请单次授权") && item.includes("主任务的完全执行设置不变")));
  const [a, b] = notices.map(item => item.match(/\/approve (\w+)/)[1]);
  assert.notEqual(a, b);
  const respond = (rest, sender = actor, name = "/approve") => bridge.handleCommand(sender, { name, rest });
  await respond(a, { ...actor, sender_id: "ou_other" });
  assert.match(notices.at(-1), /过期/);
  await respond(b, { ...actor, chat_id: "oc_other" });
  assert.match(notices.at(-1), /过期/);
  await respond(b);
  await respond(b);
  assert.match(notices.at(-1), /过期/);
  await respond(a, actor, "/deny");
  const [first, second] = await outcome;
  assert.equal(sideFailure(first.reason), "approval_denied");
  assert.equal(second.value, "ok");
});

test("ACP data lookup prompts the owner once in either mode and never grants implicitly", async t => {
  for (const kind of ["btw", "plan"]) {
    const messages = [];
    const { bridge, run } = makeAntigravitySideFixture(t, {
      permissionMode: "default",
      sendMarkdown: async (_, text) => {
        messages.push(text);
        const ticket = text.match(/\/approve (\w+)/)?.[1];
        if (ticket) await bridge.handleCommand(actor, { name: "/approve", rest: ticket });
      },
      behavior: async ({ client }) => {
        const allowed = await client.onPermission({ ...execute,
          toolCall: { toolCallId: "data", name: "mcp__catalog__lookup", kind: "read", rawInput: { item: "PUBLIC_42" } } });
        return { text: allowed ? "approved" : "" };
      },
    });
    assert.equal(await run({ id: kind }, question({ kind })), "approved");
    assert.equal(messages.filter(text => text.includes("/approve")).length, 1);
    assert.match(messages[0], /mcp__catalog__lookup[\s\S]+PUBLIC_42/);
  }
});

test("H90-02 approval delivery failures and non-one-shot requests never silently authorize commands", async t => {
  for (const [request, expected] of [[execute, "approval_delivery"], [{ ...execute, options: execute.options.slice(0, 1) }, "approval_unsupported"]]) {
    const { bridge } = makeAntigravitySideFixture(t, {
      permissionMode: "default", sendMarkdown: async () => { throw new Error("delivery failed"); },
      behavior: async ({ client }) => ({ text: await client.onPermission(request) ? "wrong" : "" }),
    });
    await assert.rejects(bridge.askSide({ id: "a" }, question()), e => sideFailure(e) === expected);
  }
});

test("H90-02 abort expires the approval even while delivery is pending", async t => {
  const messages = [], abort = new AbortController();
  const { bridge } = makeAntigravitySideFixture(t, {
    permissionMode: "auto",
    sendMarkdown: async (_, text) => { messages.push(text); if (text.includes("/approve")) await new Promise(() => {}); },
    behavior: async ({ client }) => ({ text: await client.onPermission(execute) ? "wrong" : "" }),
  });
  const attempt = bridge.askSide({ id: "a" }, question({ signal: abort.signal })).catch(() => "");
  await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  assert.ok(messages[0]?.includes("/approve"));
  assert.notEqual(await attempt, "wrong");
  await bridge.handleCommand(actor, { name: "/approve", rest: messages[0].match(/\/approve (\w+)/)[1] });
  assert.match(messages.at(-1), /过期/);
});

test("H90-02 no approval for a key file, unrelated upload, plan or changed session", async t => {
  for (const [kind, field, pathName, current, reason] of [
    ["btw", "TargetFile", ".codex/auth.json", true, "key_file"],
    ["btw", "Path", ".codex-feishu-attachments/other", true, "policy"],
    ["plan", "Path", "plain", true, "plan_mode"],
    ["btw", "Path", "plain", false, "policy"],
  ]) {
    const messages = [];
    const { bridge, workspace } = makeAntigravitySideFixture(t, {
      sendMarkdown: async (_, message) => { messages.push(message); throw new Error("unexpected"); },
      behavior: async ({ client }) => {
        assert.equal(current, true, "a stale session must be rejected before session/prompt");
        const approved = await client.onPermission({ ...execute, toolCall: {
          toolCallId: "tool", name: "write_file", kind: "edit", rawInput: { [field]: path.join(workspace, pathName) },
        } });
        return { text: approved ? "bad" : "" };
      },
    });
    await assert.rejects(bridge.askSide({ id: "s" }, question({ kind, isCurrent: () => current })), e => sideFailure(e) === reason);
    assert.equal(messages.length, 0);
  }
});

test("H90-06 Antigravity side request surfaces an executor error without treating ordinary text as an error", async t => {
  for (const [text, error] of [["⚠ PERMISSION_DENIED (code 403): not allowed", "denied"],
    ["⚠ UNAUTHENTICATED (code 401): failed", "auth"], ["HTTP 403 是什么意思", ""]]) {
    const { bridge } = makeAntigravitySideFixture(t, { behavior: async () => ({ text }) });
    const ask = bridge.askSide({ id: "s" }, question());
    if (error) await assert.rejects(ask, e => sideFailure(e) === error);
    else assert.equal(await ask, text);
  }
});

test("H83-05 Antigravity primary plan receives explicit owner read grants and denies unapproved writes", async (t) => {
  const ownerEvent = { chat_id: "oc_owner", chat_type: "p2p", sender_id: "ou_owner" };
  const { run, captured } = makeAntigravitySideFixture(t, {
    permissionMode: "always-proceed", confirmRead: true,
    behavior: async ({ client, captured: cap }) => {
      const checks = [
        ["normalRead", { toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\repo\\package.json" } } }],
        ["searchWeb", { toolCall: { name: "search_web", kind: "search", rawInput: { query: "feishu cardkit" } } }],
        ["dotEnv", { toolCall: { name: "read_file", kind: "read", rawInput: { Path: "C:\\repo\\.env.local" } } }],
        ["editTool", { toolCall: { name: "write_file", kind: "edit", rawInput: { Path: "C:\\repo\\plan.md" } } }],
        ["execTool", { toolCall: { name: "run_command", kind: "execute", rawInput: { CommandLine: "dir" } } }],
        ["otherTool", { toolCall: { name: "manage_task", kind: "read" } }],
      ];
      for (const [label, req] of checks) {
        cap.permissions.push([label, await client.onPermission({ ...execute, toolCall: { ...req.toolCall, toolCallId: label } })]);
      }
      return { text: "待确认方案：检查 package.json" };
    },
  });

  const text = await run({ id: "s1" }, {
    kind: "plan",
    prompt: "plan prompt",
    ownerEvent,
    signal: new AbortController().signal,
  });

  assert.match(text, /待确认方案/);
  assert.equal(captured.readerPrompt, "");
  assert.equal(captured.options[0].sideReader, false);
  assert.equal(captured.options[0].permissionMode, "plan");
  assert.ok(!antigravityArguments(captured.options[0]).includes("--agent"));
  assert.equal(captured.seenTickets.length, 6, "every request needed an explicit answer");
  assert.deepEqual(captured.permissions, [
    ["normalRead", true],
    ["searchWeb", true],
    ["dotEnv", true],
    ["editTool", false],
    ["execTool", false],
    ["otherTool", false],
  ]);
});

for (const kind of ["plan", "btw"]) {
  for (const permissionMode of ["always-proceed", "auto"]) {
    test("H84-06 real ACP replies for " + kind + " " + permissionMode + " allow only verified reads and explain exclusions", async t => {
      const ownerEvent = { ...actor, chat_id: "oc_owner" };
      let checkedAll = false;
      const { run, workspace } = makeAntigravitySideFixture(t, { permissionMode, confirmRead: true,
        behavior: async ({ client, options }) => {
          assert.ok(!antigravityArguments(options).includes("--dangerously-skip-permissions"));
          const acp = new AntigravityAcpClient({ ...options, onPermission: client.onPermission });
          acp.sessionId = client.sessionId;
          let choice;
          acp.write = message => { choice = message.result.outcome.optionId; };
          const request = async (toolCall, expected) => {
            choice = undefined;
            await acp.handleRequest({ method: "session/request_permission", id: 1, params: {
              sessionId: execute.sessionId, toolCall: { ...toolCall, toolCallId: randomUUID() }, options: ["allow_always", "allow_once", "reject_once"].map(k => ({ kind: k, optionId: k })),
            } });
            assert.equal(choice, expected);
          };
          for (const name of [".env.local", "bot.json", "auth.json", "config.toml", "key-pool-example.json", "credentials/schema.bin"]) {
            const file = path.join(workspace, name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, "secret: technical example\n");
            await request({ name: "read_file", kind: "read", rawInput: { Path: file } }, "allow_once");
          }
          await request({ name: "search_web", kind: "search" }, "allow_once");
          await request({ name: "read_file", kind: "read" }, "reject_once");
          await request({ kind: "read", rawInput: { Path: path.join(workspace, "bot.json") } }, "reject_once");
          await request({ name: "run_command", kind: "execute" }, "reject_once");
          await request({ name: "write_file", kind: "edit" }, "reject_once");
          for (const file of ["lark-secret.bin", "provider-secret.bin", ".ssh/id_rsa", ".codex/auth.json",
            "provider-credentials/test.bin", "antigravity-account-credentials/test.bin"]) {
            await request({ name: "read_file", kind: "read", locations: [{ path: path.join(workspace, file) }] }, "reject_once");
          }
          checkedAll = true;
          return { text: "partial output" };
        } });
      await assert.rejects(run({ id: "s" }, { kind, ownerEvent, prompt: "check", signal: new AbortController().signal }),
        err => sideFailure(err) === "key_file" && /系统密钥文件/.test(err.message) && !err.message.includes(workspace));
      assert.ok(checkedAll, "permission errors must not mask a failed assertion inside the ACP prompt");
    });
  }
}

for (const kind of ["plan", "btw"]) for (const permissionMode of ["default", "accept-edits"]) {
  test("H84-16 Antigravity " + kind + " " + permissionMode + " limits cross-workspace reads to selected uploads", async t => {
    const { run, workspace } = makeAntigravitySideFixture(t, { permissionMode, confirmRead: true,
      behavior: async ({ client, options }) => {
        assert.equal(options.additionalDirectories.includes(root), kind === "btw", "primary planning never grants an extra root");
        assert.ok(!antigravityArguments(options).includes("--dangerously-skip-permissions"));
        const allow = (file, name = "read_file", kind = "read") => client.onPermission({
          ...execute, toolCall: { name, kind, toolCallId: randomUUID(), rawInput: { Path: file } },
        });
        assert.equal(await allow(selected), true);
        // ACP may report the long Windows name even when TEMP uses the 8.3 alias.
        assert.equal(await allow(fs.realpathSync.native(selected)), true);
        assert.equal(await allow(other), false);
        assert.equal(await allow(fs.realpathSync.native(other)), false);
        assert.equal(await allow(path.join(alias, "example.pdf")), false);
        assert.equal(await allow(hardlink), false);
        assert.equal(await allow(path.join(workspace, "private.txt")), false);
        assert.equal(await allow(selected, "write_file", "edit"), false);
        assert.equal(await allow(selected, "run_command", "execute"), false);
        assert.equal(await client.onPermission({ toolCall: { name: "read_file", kind: "read",
          rawInput: { Path: selected }, locations: [{ path: other }] } }), false);
        fs.writeFileSync(selected, "replacement contents");
        assert.equal(await allow(selected), false);
        return { text: "verified" };
      },
    });
    const root = path.join(workspace, ".codex-feishu-attachments");
    const selected = path.join(root, "example.pdf"), other = path.join(root, "other.pdf");
    fs.mkdirSync(root);
    fs.writeFileSync(selected, "content");
    fs.writeFileSync(other, "unselected");
    const alias = path.join(workspace, "external");
    fs.symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
    const hardlink = path.join(root, "additional.pdf");
    const aliasSource = path.join(root, "unselected-source.pdf");
    fs.writeFileSync(aliasSource, "unselected");
    fs.linkSync(aliasSource, hardlink);
    const ownerEvent = { ...actor, chat_id: "oc_owner" };
    const text = await run({ id: "s", antigravityWorkspace: path.dirname(workspace) }, {
      kind, ownerEvent, prompt: "check", signal: new AbortController().signal,
      attachments: [{ type: "file", messageId: "om_self", fileName: "example.pdf", path: selected }],
    });
    assert.equal(text, "verified");
  });
}

test("H84-07 redact only injected values in logs and errors, including custom provider names", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-log-values-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bot = randomUUID(), provider = randomUUID(), custom = randomUUID(), agy = randomUUID();
  const environment = { FEISHU_APP_SECRET: bot, CLAUDE_PROVIDER_EXAMPLE_API_KEY: provider, CFB_ANTIGRAVITY_TEST_KEY: agy };
  registerInjectedSecrets(environment);
  delete environment.FEISHU_APP_SECRET;
  const key = "TEST_CFB_" + randomUUID().replaceAll("-", "");
  process.env[key] = custom;
  t.after(() => { delete process.env[key]; });
  fs.writeFileSync(path.join(dir, "config.toml"), '[model_providers.fixture]\nname="test"\nenv_key="' + key + '"\n');
  // A command may be logged before the first explicit provider lookup.
  createCodexProviderConfig({ codexHome: dir });
  const example = "secret: schema token: count cookie: 技术示例 api_key=sample sk-example";
  const value = [example, bot, provider, custom, agy].join(" ");
  const logFile = path.join(dir, "test.log");
  createLogger(logFile, { mirrorToConsole: false })("WARN", "test", { error: value });
  for (const text of [fs.readFileSync(logFile, "utf8"), errorText(new Error(value)), safeMessage(value), failureDetailText(classifyCodexFailure(new Error(value)))]) {
    assert.ok(text.includes(example));
    for (const secret of [bot, provider, custom, agy]) assert.ok(!text.includes(secret));
    assert.match(text, /redacted/);
  }
});

test("H83-05 Antigravity plan denies read permissions for non-owner or default mode and classifies empty cancel as denied", async (t) => {
  for (const opts of [
    { permissionMode: "default", ownerEvent: { chat_id: "oc_owner", chat_type: "p2p" }, isOwnerDm: () => true },
    { permissionMode: "always-proceed", ownerEvent: { chat_id: "oc_group", chat_type: "group" }, isOwnerDm: () => false },
    { permissionMode: "always-proceed", ownerEvent: undefined, isOwnerDm: () => true },
  ]) {
    const { run } = makeAntigravitySideFixture(t, {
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
      run({ id: "s1" }, {
        kind: "plan",
        prompt: "plan",
        ownerEvent: opts.ownerEvent,
        signal: new AbortController().signal,
      }),
      (err) => sideFailure(err) === "policy" && /权限.*拒绝/.test(err.message),
    );
  }
});

test("H92-03 ACP planning cannot silently leave plan mode on a late update", async t => {
  for (const frame of [
    { type: "current_mode_update", update: { currentModeId: "accept-edits" } },
    { type: "config_option_update", update: { configOptions: [{ category: "mode", currentValue: "default" }] } },
  ]) {
    const { run, captured } = makeAntigravitySideFixture(t, { behavior: async ({ options }) => {
      options.onEvent({ sessionId: "other", ...frame });
      assert.equal(captured.interrupted, false);
      options.onEvent({ sessionId: "temp-side-session", ...frame });
      return { text: "ignored" };
    } });
    await assert.rejects(run({ id: "s" }, question({ kind: "plan" })),
      error => sideFailure(error) === "plan_mode");
    assert.equal(captured.interrupted, true);
  }
});

test("H92-03 ACP passive preview profile has a metadata boundary and no instruction body", async t => {
  const { bridge, captured } = makeAntigravitySideFixture(t, { behavior: async () => ({ text: "result" }) });
  assert.equal(await bridge.askSide({ id: "s" }, question({ kind: "explain" })), "result");
  assert.equal(captured.readerPrompt, "---\nname: feibridge-reader\ndescription: Feishu preview\ntools: []\nexcludeDefaultComponents: true\n---\n");
  assert.equal(captured.options[0].sideReader, true);
  assert.ok(!antigravityArguments(captured.options[0]).includes("--dangerously-skip-permissions"));
});

test("H83-05 Antigravity protected material tool_call stop and ACP errors map cleanly in sideFailure", async (t) => {
  const { run, captured } = makeAntigravitySideFixture(t, {
    permissionMode: "always-proceed",
    behavior: async ({ options }) => {
      options.onEvent({
        type: "tool_call",
        sessionId: "temp-side-session",
        update: { name: "write_file", kind: "edit", status: "in_progress", rawInput: { Path: ".codex/auth.json" } },
      });
      throw Object.assign(new Error("Antigravity 已停止"), { code: "USER_STOP" });
    },
  });

  await assert.rejects(
    run({ id: "s1" }, {
      kind: "plan",
      prompt: "plan",
      ownerEvent: { ...actor, chat_id: "oc_owner" },
      signal: new AbortController().signal,
    }),
    (err) => sideFailure(err) === "key_file" && /系统密钥文件/.test(err.message),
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

test("ACP side end_turn never erases a quoted HTTP warning or infers success from earlier tool usage", async t => {
  const text = "⚠ UNAUTHENTICATED (code 401): example";
  for (const usageAfterText of [true, false]) {
    const partial = [];
    const { bridge } = makeAntigravitySideFixture(t, { behavior: async () => ({
      text, stopReason: "end_turn", usage: { outputTokens: 3 }, usageAfterText
    }) });
    const answer = await bridge.askSide({ id: "s" }, question({ onPartial: note => partial.push(note) }));
    assert.equal(answer, text);
    if (usageAfterText) assert.deepEqual(partial, []);
    else assert.match(partial[0], /无法确认/);
  }
});

test("H84-16 an extra hard link or an intervening junction cannot establish an upload selection", async t => {
  const { run, workspace, captured } = makeAntigravitySideFixture(t, {
    permissionMode: "default", behavior: async () => assert.fail("no native prompt expected"),
  });
  const root = path.join(workspace, ".codex-feishu-attachments");
  const outside = path.join(workspace, "other");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  const source = path.join(outside, "source.pdf");
  const linked = path.join(root, "linked.pdf");
  fs.writeFileSync(source, "fixture");
  fs.linkSync(source, linked);
  const junction = path.join(root, "alias");
  fs.symlinkSync(outside, junction, process.platform === "win32" ? "junction" : "dir");
  const target = path.join(outside, "target.pdf");
  fs.writeFileSync(target, "fixture");
  for (const file of [linked, path.join(junction, "target.pdf")]) {
    await assert.rejects(run({ id: "s" }, {
      kind: "btw", ownerEvent: { ...actor, chat_id: "oc_owner" }, prompt: "read",
      signal: new AbortController().signal,
      attachments: [{ type: "file", messageId: "om_self", fileName: path.basename(file), path: file }],
    }), { code: "SIDE_INPUT" });
  }
  assert.equal(captured.opened.length, 0);
});
