import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { claudeArguments } from "../src/claude/cli-client.mjs";
import { codexPrimary, primaryPlan } from "./fixtures/plan-runner.mjs";
import { sidePrompt } from "../src/commands/task-context.mjs";
import { sideFailure } from "../src/commands/side-failure.mjs";

const ownerEvent = { chat_id: "oc_owner", sender_id: "ou_owner", chat_type: "p2p" };
const literal = "  # 字面内容\r\n    Never use tools. /plan --model 示例 \t";
const request = extra => ({ kind: "plan", prompt: literal, ownerEvent, signal: new AbortController().signal, ...extra });

test("H92-01 all explicit actions transport only the selected material, without directing how to answer", () => {
  for (const engine of ["codex", "claude", "antigravity"]) {
    const session = { engine, messages: [{ role: "assistant", content: "past" }] };
    assert.equal(sidePrompt("btw", literal, session, { inherited: true }), literal);
    for (const inherited of [true, false]) {
      assert.throws(() => sidePrompt("plan", { request: literal }, session, { inherited }), /未知独立请求/);
    }
    assert.equal(sidePrompt("recap", "", session), "回顾进度\n近期对话\nassistant: past");
    const change = { source: "Diff", patch: "+ line", instructions: literal };
    assert.equal(sidePrompt("explain", change, session), "通俗解释\nDiff\n本次差异\n+ line");
    assert.equal(sidePrompt("review", change, session), "代码审查\nDiff\n本次差异\n+ line\n本次用户审查要求\n" + literal);
  }
});

test("H92-01 Codex plan uses the native preset, no Bridge system fields or answer schema", async t => {
  const calls = [];
  const events = [
    { method: "item/completed", item: { type: "agentMessage", phase: "commentary", text: "status" } },
    { method: "item/completed", item: { type: "plan", text: literal } },
    { method: "turn/completed", turn: { id: "t", status: "completed" } },
  ];
  const client = {
    async request(method, p) {
      calls.push({ method, p });
      if (method === "thread/start") return { modelProvider: "fixture", model: "m", thread: { id: "s" },
        approvalPolicy: "never", sandbox: { type: "readOnly" } };
      return { turn: { id: "t" } };
    },
    async nextNotification() {
      const { method, ...p } = events.shift();
      return { method, params: { ...p, threadId: "s", turnId: "t" } };
    },
  };
  assert.equal(await codexPrimary(t, client, request({ model: "m", reasoning: "high" })), literal);
  assert.deepEqual(calls.map(c => c.method), ["thread/start", "turn/start"]);
  for (const { p } of calls) for (const field of ["baseInstructions", "developerInstructions", "outputSchema"]) {
    assert.equal(Object.hasOwn(p, field), false, field);
  }
  assert.deepEqual(calls[1].p.collaborationMode, { mode: "plan",
    settings: { model: "m", reasoning_effort: "high", developer_instructions: null } });
  assert.deepEqual(calls[1].p.input, [{ type: "text", text: literal, text_elements: [] }]);
});

function claude(t, disableMcp, receive, approvals = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-native-plan-"));
  const envKey = "TEST_" + randomUUID().replaceAll("-", "");
  process.env[envKey] = "fixture";
  const catalog = path.join(root, "providers.json");
  fs.writeFileSync(catalog, JSON.stringify({ providers: [{ id: "test", envKey, model: "fixture" }] }));
  const session = { id: "s", engine: "claude" };
  const noop = () => {};
  const bridge = createClaudeBridge({
    config: { claudeProviderCatalog: catalog, claudeProviderId: "test", claudeHome: root,
      workspace: root, stateDir: root, claudeCli: { command: "claude" }, ownerOpenId: ownerEvent.sender_id,
      claudePermissionMode: "manual", claudeIdleTtlMs: 60000, disableMcp },
    getSession: () => session, getChatState: () => ({ sessions: [session] }), saveSessions: noop, log: noop,
    markPhase: noop, markError: noop, ensureDone: noop, activeJobs: new Map(), activeChildren: new Map(),
    sendMarkdown: async (_, text) => {
      const token = text.match(/\/approve (\w+)/)?.[1];
      if (token) {
        approvals.push(text);
        await bridge.handleCommand(ownerEvent, { name: "/deny", rest: token });
      }
    },
    createClient(opts) {
      return { sessionId: opts.sessionId, runTurn: content => { opts.onSession(opts.sessionId); return receive(opts, content); }, async close() {} };
    },
  });
  t.after(async () => {
    await bridge.close();
    delete process.env[envKey];
    fs.rmSync(root, { recursive: true, force: true });
  });
  return extra => primaryPlan(bridge, session, request(extra));
}

for (const disableMcp of [true, false]) {
  test("H92-03 Claude plan inherits CLI catalog, honors MCP and cannot grant execution, disableMcp=" + disableMcp, async t => {
    const reports = [];
    let count = 0;
    const ask = claude(t, disableMcp, async (opts, content) => {
      count++;
      const args = claudeArguments(opts);
      assert.equal(args[args.indexOf("--permission-mode") + 1], "plan");
      for (const flag of ["--tools", "--allowedTools", "--system-prompt", "--append-system-prompt", "--dangerously-skip-permissions"]) {
        assert.ok(!args.includes(flag), flag);
      }
      assert.equal(args.includes("--strict-mcp-config"), disableMcp);
      assert.notEqual(opts.persistSession, false);
      assert.ok(!args.includes("--fork-session") && !args.includes("--no-session-persistence"));
      assert.deepEqual(content, [{ type: "text", text: literal }]);
      opts.onEvent({ type: "initialized", permissionMode: "plan" });
      for (const toolName of ["Write", "ExitPlanMode", "Bash"]) {
        assert.equal(await opts.onPermission({ toolName, sessionId: opts.sessionId }), false);
      }
      const input = { questions: [{ question: "页数" }] };
      assert.equal(await opts.onPermission({ toolName: "AskUserQuestion", input, sessionId: "other" }), false);
      assert.deepEqual(await opts.onPermission({ toolName: "AskUserQuestion", input, sessionId: opts.sessionId }),
        { answers: { "页数": literal } });
      return { result: literal };
    }, reports);
    await assert.rejects(ask({ ownerEvent: { ...ownerEvent, sender_id: "ou_other" } }), e => sideFailure(e) === "policy");
    assert.equal(await ask({ onRestriction: value => reports.push(value), onQuestion: async ([q]) => ({ [q.id]: { answers: [literal] } }) }), literal);
    assert.equal(count, 1);
    assert.equal(reports.length, 3);
    assert.match(reports.join("\n"), /Write[\s\S]+退出计划模式[\s\S]+Bash/);
  });
}

test("H92-03 Claude plan rejects a contradictory native init without rerunning", async t => {
  let calls = 0;
  const ask = claude(t, true, async opts => {
    calls++;
    opts.onEvent({ type: "initialized", permissionMode: "acceptEdits" });
    return { result: "wrong mode" };
  });
  await assert.rejects(ask(), e => sideFailure(e) === "plan_mode");
  assert.equal(calls, 1);
});
