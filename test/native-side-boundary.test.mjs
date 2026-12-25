import test from "node:test";
import assert from "node:assert/strict";
import { claudeArguments } from "../src/claude/cli-client.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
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

test("Codex forks using saved scope. Only the current literal user input is sent on each side turn", async () => {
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
  assert.equal(log[1][1].input[0].text, one);
  assert.equal(log[2][1].input[0].text, "follow");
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
