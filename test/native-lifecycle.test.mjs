import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { nativeRunOptions } from "../src/config/env.mjs";
import { cancelTimeout, scheduleTimeout } from "../src/runtime/duration-timer.mjs";
import { escalateChild } from "../src/runtime/process-runner.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { prepareThreadContinuation } from "../src/codex/thread-continuity.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";

test("Long configured timeouts are split into monotonic slices and remain cancellable", () => {
  const max = 0x7fffffff;
  const options = nativeRunOptions({ CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS: "720h" });
  assert.equal(options.codexIdleTimeoutMs, 2_592_000_000);
  let now = 0, fired = 0, timer;
  const start = () => scheduleTimeout(() => fired++, options.codexIdleTimeoutMs,
    { now: () => now }, (check, ms) => (timer = { check, ms, unref() { this.idle = true; } }), () => { timer.cleared = true; });
  const first = start().unref();
  assert.equal(timer.ms, max);
  now += max;
  timer.check();
  assert.ok(timer.idle);
  assert.equal(timer.ms, options.codexIdleTimeoutMs - max);
  cancelTimeout(first);
  assert.ok(timer.cleared);
  now += timer.ms;
  timer.check();
  assert.equal(fired, 0);
  start();
  now += max;
  timer.check();
  now += timer.ms;
  timer.check();
  assert.equal(fired, 1);
});

test("Only a still-running original child is eligible for termination escalation", async () => {
  const killed = [];
  const children = [1, 2, 3, 4].map(pid => Object.assign(new EventEmitter(), { pid, exitCode: null }));
  for (const child of children) escalateChild(child, pid => killed.push(pid), 5);
  children[0].emit("exit", 0);
  children[1].exitCode = 1;
  children[2].pid = 22;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(killed, [4]);
});

test("A missing index lets Codex decide, deleted/archived sessions are never resumed", async () => {
  const calls = [];
  let archived = false, deleted = false;
  const client = { request: async method => {
    calls.push(method);
    return { thread: { id: "known" }, modelProvider: "openai" };
  } };
  const runner = createCodexRunner({ CONFIG: {}, activeCodexJobs: new Map(), saveSessions() {},
    appServerStartParams: () => ({ modelProvider: "openai" }),
    isCodexThreadDeletedForBridge: () => deleted, markSessionResumeFailure() {},
    missingRolloutFailureForThread: () => ({ kind: "missing_rollout", message: "gone" }),
    loadCodexThreadResumeInfo: async () => ({ resumeable: false, archived, reason: "missing-db" }) });
  const attempt = () => runner.startOrResumeAppServerThread(client,
    { id: "one", codexThreadId: "known", codexThreadProvider: "openai" }, { settings: { provider: "openai" } });
  assert.equal(await attempt(), "known");
  archived = true;
  await assert.rejects(attempt);
  archived = false; deleted = true;
  await assert.rejects(attempt);
  assert.deepEqual(calls, ["thread/resume"]);
  assert.equal(classifyCodexFailure(new Error("thread 01 already has an active writer")).kind, "native_writer_busy");
});

test("No new thread after denial, mismatched resume, busy or removed source, even with a pending handoff", async () => {
  for (const failure of ["denied", "mismatch", "busy", "deleted"]) {
    const calls = [];
    await assert.rejects(prepareThreadContinuation({
      params: { modelProvider: "target" },
      session: { codexThreadId: "requested", codexThreadProvider: "target",
        pendingProviderHandoff: { text: "old", fromProvider: "old", toProvider: "target" } },
      isBusy: () => failure === "busy", isDeleted: () => failure === "deleted",
      client: { request(method) {
        calls.push(method);
        if (failure === "denied") throw new Error("401 unauthorized");
        return { thread: { id: "other", modelProvider: "target" } };
      } },
    }));
    assert.deepEqual(calls, ["busy", "deleted"].includes(failure) ? [] : ["thread/resume"]);
  }
});

test("Codex binding validates requested identity and sandbox and keeps a stricter outcome visible", async () => {
  const client = new AppServerClient({ tool: { command: "fixture" } });
  let result;
  client.write = ({ id }) => client.handleMessage({ id, result });
  const resume = () => client.request("thread/resume", { threadId: "x", sandbox: "workspace-write", approvalPolicy: "on-request" });
  result = { thread: { id: "y" } };
  await assert.rejects(resume(), { code: "CODEX_SESSION_MISMATCH" });
  result = { thread: { id: "x" } };
  await assert.rejects(resume(), { code: "NATIVE_POLICY_UNKNOWN" });
  result = { ...result, sandbox: { type: "readOnly" }, approvalPolicy: "never" };
  await assert.rejects(resume(), { code: "NATIVE_POLICY_UNKNOWN" });
  result.approvalPolicy = "on-request";
  await resume();
  assert.match(client.lastThreadPolicy.notice, /readOnly/);
});

test("H102-03 Codex permission evidence excludes private fields and cannot accept or replay a rejected binding", async () => {
  const client = new AppServerClient({ tool: { command: "fixture" } });
  const calls = [];
  client.write = ({ id, method }) => {
    calls.push(method);
    client.handleMessage({ id, result: {
      thread: { id: "private" }, sandbox: { type: "workspaceWrite", writableRoots: ["private"] },
      cwd: "private", approvalPolicy: method === "thread/start" ? "never" : { granular: { private: true } },
    } });
  };
  await client.request("thread/start", { sandbox: "danger-full-access", approvalPolicy: "never" });
  assert.deepEqual(client.lastPermissionReceipt, { method: "thread/start", sandbox: "workspaceWrite", approvalPolicy: "never" });
  await assert.rejects(client.request("thread/resume", { threadId: "private", approvalPolicy: "never" }),
    { code: "NATIVE_POLICY_UNKNOWN" });
  assert.deepEqual(client.lastPermissionReceipt, { method: "thread/resume", sandbox: "workspaceWrite", approvalPolicy: "" });
  assert.deepEqual(calls, ["thread/start", "thread/resume"]);
});

test("manual compaction ignores unrelated thread errors and waits through a native retry", async () => {
  const runner = createCodexRunner({ CONFIG: {} });
  const updates = [
    { method: "error", params: { threadId: "other", willRetry: false } },
    { method: "error", params: { threadId: "ours", willRetry: true } },
    { method: "thread/compacted", params: { threadId: "other" } },
    { method: "thread/compacted", params: { threadId: "ours" } },
  ];
  const result = await runner.waitForAppServerNotification({ nextNotification: () => updates.shift() },
    e => e.method === "thread/compacted", 250, "ours");
  assert.equal(result.params.threadId, "ours");
  assert.equal(updates.length, 0);
});
