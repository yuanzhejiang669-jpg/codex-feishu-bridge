import test from "node:test";
import assert from "node:assert/strict";
import { claudeArguments } from "../src/claude/cli-client.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { taskHelp } from "../src/commands/task-context.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { taskForm } from "../src/feishu/cards/task-controls.mjs";
import { SIDE_FORK_ACTION, sideForkAction } from "../src/runtime/side-question.mjs";
import { threadPolicies, threadScope, inheritFork, respectStricterReply } from "../src/codex/thread-policy.mjs";

test("Claude independent questions never append a system prompt or preset permission mode", () => {
  const args = claudeArguments({ sessionId:"abcdbbbb-1111-1111-1111-aaaaaaaa0000", model:"claude-test",
    disableMcp:true, tools:"", persistSession:false, permissionMode:"" });
  for (const key of ["--append-system-prompt", "--system-prompt", "--permission-mode", "--allowedTools"]) {
    assert.ok(!args.includes(key), key);
  }
  assert.ok(args.includes("--strict-mcp-config"));
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--no-session-persistence"));
});

test("ACP new, fork, resume and load do not inject behavior even if systemPrompt.append is advertised", async () => {
  for (const requested of [false, true]) for (const declared of [true, false]) {
    for (const mode of ["new", "fork", "load", "resume"]) {
      const client = new AntigravityAcpClient({});
      client.initialized = true;
      client.runtime = { agentCapabilities: {
        sessionCapabilities: { fork: {}, ...(mode === 'resume' && { resume:{} }) },
        _meta:{ antigravity: { systemPrompt: { append: declared } } },
      } };
      let calls = 0;
      client.request = async (method, args) => {
        calls++;
        assert.equal(method, "session/" + mode);
        assert.equal(args._meta, undefined);
        assert.doesNotMatch(JSON.stringify(args), /NEVER_INLINE|systemPrompt/);
        return { sessionId: "side" };
      };
      const opened = await client.openSession({ sideQuestion: requested, text: "NEVER_INLINE",
        ...(mode === "fork" && { forkFrom: "parent" }), ...(["resume","load"].includes(mode) && { sessionId:"side" }) });
      assert.equal(opened.sessionId, "side");
      assert.equal(calls, 1);
    }
  }
});

function setup(change = {}, errorCode) {
  const scope = {
    thread: { id: "parent" }, model: "model", modelProvider: "p", cwd: process.cwd(),
    activePermissionProfile: { id: "reading" }, approvalPolicy: "untrusted", approvalsReviewer: "user",
    sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [process.cwd()],
  };
  const child = { ...scope, thread: { id: "side", forkedFromId: "parent", ephemeral: true }, ...change };
  const log = [];
  const client = {
    nativeCliVersion: "0.179.0",
    async request(method, params) {
      log.push([method, params]);
      if (method === "thread/fork") {
        if (errorCode) throw Object.assign(new Error("control rejected"), { code: errorCode });
        return this.sideThread = child;
      }
      if (method === "turn/start") return { turn: { id: "ok" } };
      throw new Error(method);
    },
    async nextNotification() {
      return { method: "turn/completed", params: { threadId: "side", turn: { id: "ok", status: "completed" } } };
    },
  };
  const ask = sideInput => askCodexSide(client, {
    kind: "btw", sourceId: scope.thread.id, native: true, inheritTools: true, onThread() {},
    parentScope: threadScope(scope), sandbox: "workspace-write", approvalPolicy: "on-request",
    model: "model", provider: "p", sideInput, inheritedPrompt: "side-with-compatibility-instructions", prompt: "old context",
  });
  return { client, ask, log, scope };
}

test("H101-01 the single fork action is visible in all three forms and help, with no model instructions", () => {
  assert.equal(SIDE_FORK_ACTION, "【临时插问｜主会话仅供参考】");
  assert.deepEqual(sideForkAction(), { type: "text", text: SIDE_FORK_ACTION + "\n" });
  for (const engine of ["codex", "claude", "antigravity"]) {
    assert.ok(taskHelp(engine).includes(SIDE_FORK_ACTION));
    for (const kind of ["btw", "follow", "steer", "plan", "adjust", "answer", "goal"]) {
      const card = JSON.stringify(taskForm(kind, "test", "", null, engine));
      assert.equal(card.split(SIDE_FORK_ACTION).length - 1, ["btw", "follow"].includes(kind) ? 1 : 0);
    }
  }
});

test("H101-02 neither pasted action labels nor slash examples become a second command", () => {
  const example = SIDE_FORK_ACTION + "\n/steer change the main task\n  ";
  for (const engine of ["codex", "claude", "antigravity"]) {
    assert.equal(parseCommand(example, { engine }), null);
    for (const command of ["/btw", "/side", "/steer"]) {
      const result = parseCommand(command + " " + example, { engine });
      assert.equal(result.name, command);
      assert.equal(result.rest, example);
    }
  }
});

test("H101-01 Codex forks using saved scope, labels a new fork once and preserves each literal input", async () => {
  const { ask, log } = setup();
  const one = "  新问题\n不要动代码 #2 \r\n \t";
  await ask(one);
  await ask("follow");
  assert.deepEqual(log.map(x => x[0]), ["thread/fork", "turn/start", "turn/start"]);
  for (const name of ["developerInstructions", "sandbox", "approvalPolicy", "permissions", "cwd"]) {
    assert.ok(!Object.hasOwn(log[0][1], name), name);
  }
  assert.equal(log[1][1].threadId, "side");
  assert.ok(!JSON.stringify(log[0][1]).includes("新问题"));
  assert.deepEqual(log[1][1].input, [{ ...sideForkAction(), text_elements: [] },
    { type: "text", text: one, text_elements: [] }]);
  assert.deepEqual(log[2][1].input, [{ type: "text", text: "follow", text_elements: [] }]);
  assert.doesNotMatch(JSON.stringify(log), /instructions|compatibility|inject_items|delegate|仅作背景/i);
});

test("permission or root mismatch prevents a side query before user text or boundary is injected", async () => {
  for (const diff of [{ activePermissionProfile: { id: "other" } }, { runtimeWorkspaceRoots: [] }, { cwd: "/" },
    { approvalsReviewer: "auto_review" }, { approvalPolicy: "never" }]) {
    const f = setup(diff);
    await assert.rejects(f.ask("private"), { code: "NATIVE_POLICY_UNKNOWN" });
    assert.deepEqual(f.log.map(x => x[0]), ["thread/fork"]);
  }
});

test("an unsupported fork or an unconfirmed RPC cannot trigger a second request or a preset fallback", async () => {
  for (const code of [-32601, "ETIMEDOUT"]) {
    const f = setup({}, code);
    await assert.rejects(f.ask("question"), { code });
    assert.deepEqual(f.log.map(x => x[0]), ["thread/fork"]);
  }
});

test("retain stricter native scope on the same source only", () => {
  const map = threadPolicies();
  const s = { id: "one" }, f = setup();
  const scope = threadScope(f.scope);
  map.remember(s, { lastThreadPolicy: { id: "parent", scope } }, "parent");
  assert.equal(map.source(s, "other"), undefined);
  assert.equal(map.source({ ...s }, "parent"), undefined);
  const requested = { sandbox: "workspace-write", approvalPolicy: "on-request", model: "a" };
  assert.deepEqual(respectStricterReply(requested, map.source(s, "parent")),
    { sandbox: "read-only", approvalPolicy: "untrusted", model: "a" });
  assert.equal(inheritFork(requested), requested);
  assert.equal(requested.sandbox, "workspace-write");
});
