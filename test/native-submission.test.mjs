import assert from "node:assert/strict";
import test from "node:test";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { receiveNativeInput } from "../src/sessions/native-inputs.mjs";

const noop = () => {};
const text = " \n原样保留  \n";
function fixture(notifications, response = { turn: { id: "t" } }) {
  const calls = [], payloads = [], session = { id: "session" };
  const client = {
    child: { pid: 12345 }, drainNotifications: () => 0,
    async request(method, params) {
      calls.push(method);
      if (method === "thread/start" || method === "thread/resume") return { thread: { id: "thread" } };
      if (method === "turn/start") {
        payloads.push(params);
        if (response instanceof Error) throw response;
        return response;
      }
      assert.fail(method);
    },
    async nextNotification() {
      if (notifications.length) return notifications.shift();
      this.closed = true;
      return null;
    },
    stderrText: () => "stream disconnected before completion",
  };
  const runner = createCodexRunner({
    CONFIG: { runMode: "auto", codexCli: { command: "fixture" }, streamRecoveryEnabled: true },
    userTextFromContent: text => text, saveSessions: noop, providerSwitcher: { recover: async () => {} },
    effectiveSessionSettings: () => ({ provider: "openai" }), findCodexProvider: () => ({ id: "openai" }),
    codexProviderConfig: { readCodexConfigText: () => "" }, activeCodexJobs: new Map(), stoppedJobs: new Set(),
    log: noop, assertReasoningSupported: s => s, serviceTierPlanForTurnSettings: () => ({ serviceTier: "priority" }),
    appServerStartParams: () => ({}), loadCodexThreadResumeInfo: () => ({ resumeable: true }),
    appServerTurnParams: (_, e, body) => ({ body, files: e.attachments || [] }),
    shouldRetryWithoutServiceTier: () => true, shouldRecoverCodexRun: () => true,
    markRunError: noop, reduceAppServerEvent: () => false, stats: { recovered: 0 }, updateSessionFailure: noop,
    appServerPool: { stats: () => ({}), acquire: async () => ({ client,
      ensureInitialized: async () => ({ result: {}, durationMs: 0 }), release: async () => {} }) },
  });
  const state = { session, meta: {}, blocks: [], terminal: "running" };
  const run = () => runner.runCodex({ chat_id: "c", message_id: "new", content: text }, session, state);
  return { session, calls, payloads, state, run };
}

for (const [name, events, response, stage] of [
  ["accepted then disconnected", [], undefined, "accepted"],
  ["write outcome unknown", [], new Error("stream disconnected before completion"), "sending"],
  ["missing turn ID", [], {}, "sending"],
  ["native retry pending then lost", [{ method: "error", params: { willRetry: true, error: { message: "stream disconnected before completion" } } }], undefined, "accepted"],
  ["native exhausted retry", [{ method: "error", params: { willRetry: false, error: { message: "stream disconnected before completion" } } }], undefined, "accepted"],
  ["unsupported tier after submit", [{ method: "error", params: { error: { message: "unsupported parameter service_tier" } } }], undefined, "accepted"],
  ["history failure after submit", [{ method: "error", params: { error: { message: "API Error: 400 Invalid signature in thinking block" } } }], undefined, "accepted"],
]) {
  test("one native submission: " + name, async () => {
    const f = fixture(events, response);
    receiveNativeInput(f.session, "old", "unsubmitted", [{ path: "old.pdf" }]);
    await assert.rejects(f.run(), e => e.nativeTurnSubmitted === true && !(e instanceof TypeError));
    assert.deepEqual(f.calls, ["thread/start", "turn/start"]);
    assert.deepEqual(f.payloads, [{ body: text, files: [] }]);
    assert.equal(f.state.inputStage, stage);
    assert.equal(f.session.codexThreadId, "thread");
    assert.equal(f.session.pendingNativeInputs[0].messageId, "old");
  });
}
