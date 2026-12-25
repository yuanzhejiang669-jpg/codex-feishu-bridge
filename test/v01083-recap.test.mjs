import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { sideFailure } from "../src/commands/side-failure.mjs";

function codex({ historyError, answer, failed } = {}) {
  const calls = [], routes = [], phases = [];
  const notifications = [
    { method: "error", params: { threadId: "temp", turnId: "new", willRetry: true, error: { message: "429" } } },
    { method: "item/completed", params: { threadId: "temp", turnId: "new", item: { type: "agentMessage", text:
      answer ?? JSON.stringify({ summary: "决定", next_action: "检查" }) } } },
    { method: "turn/completed", params: { threadId: "temp", turn: { id: "new", status: failed ? "failed" : "completed", error: failed } } },
  ];
  const client = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "thread/turns/list") {
        if (historyError) throw historyError;
        return { data: Array.from({ length: 10 }, (_, i) => ({ items: [
          { type: "userMessage", content: [{ type: "text", text: "turn-" + i }, { type: "image", url: "NEVER_IMAGE" }] },
          { type: "commandExecution", command: "NEVER_COMMAND" },
          { type: "agentMessage", text: "NEVER_PRIVATE", phase: "commentary" },
          { type: "agentMessage", text: "reply-" + i + " secret: 示例 cookie: 字段说明" },
        ] })) };
      }
      if (method === "thread/start") return { thread: { id: "temp", ephemeral: true }, modelProvider: "p", model: "m",
        approvalPolicy: "never", sandbox: { type: "readOnly" } };
      if (method === "turn/start") return { turn: { id: "new" } };
      throw new Error(method);
    },
    nextNotification() { return notifications.shift(); },
  };
  return { calls, routes, phases, run: () => askCodexSide(client, {
    kind: "recap", sourceId: "source", provider: "p", model: "m", cwd: process.cwd(),
    prompt: "fallback", inheritedPrompt: "recap", onRecap: route => routes.push(route), onProgress: stage => phases.push(stage),
  }) };
}

test("H83-04 Codex recap reads recent text and preserves the isolated answer without prescribing JSON", async () => {
  const f = codex();
  assert.equal(await f.run(), JSON.stringify({ summary: "决定", next_action: "检查" }));
  assert.deepEqual(f.calls.map(x => x.method), ["thread/turns/list", "thread/start", "turn/start"]);
  const [read, start, turn] = f.calls.map(x => x.params);
  assert.deepEqual(read, { limit: 8, sortDirection: "desc", itemsView: "summary", threadId: "source" });
  assert.equal(start.ephemeral && start.isolatedDynamicTools, true);
  assert.equal(start.config.web_search, "disabled");
  assert.equal(start.sandbox, "read-only");
  assert.equal(Object.hasOwn(turn, "outputSchema"), false);
  assert.equal(Object.hasOwn(start, "baseInstructions"), false);
  assert.equal(Object.hasOwn(start, "developerInstructions"), false);
  assert.deepEqual(turn.input[0].text.split("\n").map((s, i) => i ? JSON.parse(s).history.length : s), ["recap", 16]);
  assert.match(turn.input[0].text, /turn-7.*reply-7.*turn-0/);
  assert.match(turn.input[0].text, /secret: 示例 cookie: 字段说明/);
  assert.doesNotMatch(turn.input[0].text, /turn-8|NEVER|fallback/);
  assert.deepEqual(f.routes, ["codex"]);
  assert.ok(f.phases.includes("retry"));
});

test("H83-04 unsupported read can use recent text, auth failures or bad responses do not replay", async () => {
  const f = codex({ historyError: Object.assign(new Error("unknown"), { code: -32601 }) });
  await f.run();
  assert.deepEqual(f.routes, ["recent"]);
  assert.match(f.calls.at(-1).params.input[0].text, /fallback/);
  for (const answer of ["invalid", JSON.stringify({ summary: "x".repeat(701), next_action: null }), "完整回顾".repeat(2000)]) {
    const trial = codex({ answer });
    assert.equal(await trial.run(), answer);
    assert.equal(trial.calls.filter(x => x.method === "turn/start").length, 1);
  }
  for (const [options, reason] of [
    [{ historyError: new Error("401") }, "auth"],
    [{ failed: { codexErrorInfo: "usageLimitExceeded" } }, "quota"],
  ]) {
    const trial = codex(options);
    await assert.rejects(trial.run(), error => sideFailure(error) === reason);
    assert.equal(trial.calls.filter(x => x.method === "turn/start").length, options.historyError ? 0 : 1);
  }
});

test("H83-04 Claude dispatches only the fixed /recap on a matching non-persistent fork", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-recap-"));
  const envKey = "TEST_" + randomUUID().replaceAll("-", "");
  process.env[envKey] = "fixture";
  t.after(() => { delete process.env[envKey]; fs.rmSync(root, { recursive: true, force: true }); });
  const catalog = path.join(root, "catalog.json");
  fs.writeFileSync(catalog, JSON.stringify({ providers: [{ id: "provider", envKey, model: "claude-test" }] }));
  const calls = [], routes = [];
  const bridge = createClaudeBridge({ config: { claudeProviderCatalog: catalog, claudeProviderId: "provider",
    claudeCli: { command: "claude" }, claudeHome: root, workspace: root, stateDir: root },
    createClient: options => ({ async runTurn(content, flags) {
      calls.push({ options, content, flags });
      return { result: "done" };
    } }),
  });
  const id = randomUUID();
  for (const provider of ["provider", "other"]) {
    await bridge.askSide({ claudeSessionId: id, claudeSessionProvider: provider }, {
      kind: "recap", prompt: "recent", inheritedPrompt: "injected", onRecap: r => routes.push(r),
      signal: new AbortController().signal,
    });
  }
  assert.deepEqual(routes, ["claude", "recent"]);
  assert.deepEqual(calls[0].content, [{ type: "text", text: "/recap" }]);
  assert.deepEqual(calls[0].flags, { dispatchCommand: true });
  assert.equal(calls[0].options.forkFrom, id);
  assert.notEqual(calls[0].options.sessionId, id);
  assert.equal(calls[0].options.persistSession, false);
  assert.equal(calls[0].options.tools, "");
  assert.equal(calls[0].options.disableMcp, true);
  assert.equal(calls[1].options.forkFrom, "");
  assert.equal(calls[1].content[0].text, "recent");
  assert.equal(calls[1].flags, undefined);
});
