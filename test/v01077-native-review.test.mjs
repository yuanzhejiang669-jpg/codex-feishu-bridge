import assert from "node:assert/strict";
import test from "node:test";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { sidePrompt } from "../src/commands/task-context.mjs";

function fixture({ reject, change, run, events } = {}) {
  const calls = [], modes = [];
  const controller = new AbortController();
  const prompt = sidePrompt("review", { source: "本轮", patch: "+示例", partial: false }, { messages: [{ content: "无关聊天" }] });
  const thread = { id: "isolated", ephemeral: true };
  const setup = { thread, model: "configured", modelProvider: "current", sandbox: { type: "readOnly" }, approvalPolicy: "never" };
  const identity = { threadId: thread.id, turnId: "chosen" };
  const done = (status = "completed") => ({ method: "turn/completed", params: { ...identity, turn: { id: "chosen", status } } });
  const item = (value, overrides = {}) => ({ method: "item/completed", params: { ...identity, ...overrides, item: value } });
  const answer = text => ({ type: "agentMessage", text });
  const result = review => ({ type: "exitedReviewMode", review });
  const stream = events?.({ done, item, answer, result }) || [
    item(result("别的线程"), { threadId: "parent" }), item(result("另一次审查"), { turnId: "other" }),
    item(answer("中间输出")), item(result("结论与行号")), item(answer("结论与行号")), done(),
  ];
  const client = {
    async request(method, options) {
      calls.push({ method, options });
      if (method === "thread/start") return { ...setup, ...change };
      if (method === "review/start") {
        if (reject) throw Object.assign(new Error(reject.reason || "unavailable"), { method, ...reject });
        return run || { turn: { id: "chosen" }, reviewThreadId: thread.id };
      }
      assert.equal(method, "turn/start");
      return { turn: { id: "chosen" } };
    },
    async nextNotification() {
      assert.ok(stream.length, "unexpected read");
      return stream.shift();
    },
  };
  const invoke = extra => askCodexSide(client, {
    kind: "review", prompt, cwd: "isolated-dir", provider: "current", model: "configured", reasoning: "high",
    native: false, sourceId: "parent", signal: controller.signal, onReview: v => modes.push(v), ...extra,
  });
  return { client, prompt, calls, modes, invoke, controller };
}

test("H77-04 review/start uses the configured model, isolated read-only thread and only the visible patch", async () => {
  const { client, invoke, modes, calls, prompt } = fixture();
  assert.equal(await invoke(), "结论与行号");
  assert.deepEqual(modes, [true]);
  assert.deepEqual(calls.map(c => c.method), ["thread/start", "review/start"]);
  const [init, review] = calls.map(c => c.options);
  assert.equal(client.denyServerRequests, true);
  assert.equal(init.sandbox, "read-only");
  assert.equal(init.ephemeral, true);
  assert.equal(init.allowProviderModelFallback, false);
  assert.deepEqual(init.environments, []);
  assert.deepEqual(init.dynamicTools, []);
  assert.deepEqual(init.config.mcp_servers, {});
  assert.equal(init.config.web_search, "disabled");
  assert.equal(init.config.features.view_image, false);
  assert.equal(init.config.features.shell_tool, false);
  assert.equal(init.config.review_model, "configured");
  assert.equal(init.config.model_reasoning_effort, "high");
  assert.deepEqual(review, { threadId: "isolated", delivery: "inline", target: { type: "custom", instructions: prompt } });
  assert.match(prompt, /示例/);
  assert.doesNotMatch(prompt, /无关聊天/);
});

test("H77-04 unsupported review method falls back once before dispatch", async () => {
  for (const reject of [{ code: -32601 }, { code: -32600, reason: "This session policy does not support delegated reviews. Use turn/start." }]) {
    const { invoke, calls, modes } = fixture({ reject, events: ({ done, item, answer }) => [item(answer("文字审查")), done()] });
    assert.equal(await invoke(), "文字审查");
    assert.deepEqual(calls.map(c => c.method), ["thread/start", "review/start", "turn/start"]);
    assert.deepEqual(modes, [false]);
  }
});

test("H77-04 review never resends on cancellation, mismatched identity, timeout, incomplete review or access error", async () => {
  for (const options of [
    { reject: { code: -32600, reason: "forbidden" } }, { reject: { code: 401 } }, { reject: { code: "ETIMEDOUT" } },
    { change: { model: "wrong" } }, { change: { modelProvider: "changed" } },
    { change: { sandbox: { type: "dangerFullAccess" } } }, { change: { thread: { id: "parent", ephemeral: true } } },
    { change: { thread: { id: "other", ephemeral: false } } }, { change: { approvalPolicy: "on-request" } },
    { run: { reviewThreadId: "parent", turn: { id: "other" } } },
    { events: ({ done, item, answer }) => [item(answer("not a review")), done()] },
    { events: ({ done, item, result }) => [item(result("review")), done("failed")] },
    { events: ({ done, item, result }) => [item({ type: "commandExecution" }), item(result("review")), done()] },
    { cancel: true },
  ]) {
    const { controller, invoke, calls } = fixture(options);
    if (options.cancel) controller.abort();
    await assert.rejects(invoke());
    assert.ok(!calls.some(c => c.method === "turn/start"));
    assert.ok(calls.length <= 2);
  }
});
