import test from "node:test";
import assert from "node:assert/strict";

import {
  bridgeTimeoutError,
  classifyCodexFailure,
  nativeRetryExhaustedFailure,
  shouldWaitForNativeRetry,
} from "../src/logging/errors.mjs";
import { createServiceTierPolicy } from "../src/config/service-tier.mjs";
import { createRunWatchdog } from "../src/runtime/run-watchdog.mjs";

test("response stream disconnect wins over request timed out and waits for native retry", () => {
  const params = {
    message: "Reconnecting... 2/5\nrequest timed out",
    codexErrorInfo: {
      responseStreamDisconnected: {
        httpStatusCode: null,
      },
    },
    willRetry: true,
  };

  const failure = classifyCodexFailure(params);
  assert.equal(failure.kind, "stream_disconnect");
  assert.equal(failure.recoverable, true);
  assert.equal(shouldWaitForNativeRetry(failure, params.willRetry), true);
});

test("stream disconnected before completion is recoverable", () => {
  const failure = classifyCodexFailure("stream disconnected before completion");
  assert.equal(failure.kind, "stream_disconnect");
  assert.equal(failure.recoverable, true);
});

test("a real Bridge total watchdog failure is timeout and not recoverable", async () => {
  const watchdog = createRunWatchdog("codex app-server", null, { totalMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const failure = classifyCodexFailure(
    bridgeTimeoutError(watchdog.reason, "total"),
  );
  watchdog.clear();
  assert.equal(watchdog.timedOut, true);
  assert.equal(failure.kind, "timeout");
  assert.equal(failure.recoverable, false);
  assert.match(failure.message, /总时长/);
});

test("a real Bridge idle watchdog failure is timeout and not recoverable", async () => {
  const watchdog = createRunWatchdog("codex app-server", null, { idleMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const failure = classifyCodexFailure(
    bridgeTimeoutError(watchdog.reason, "idle"),
  );
  watchdog.clear();
  assert.equal(watchdog.timedOut, true);
  assert.equal(failure.kind, "timeout");
  assert.equal(failure.recoverable, false);
  assert.match(failure.message, /无进展/);
});

test("stream disconnect with willRetry false does not wait for native retry", () => {
  const failure = classifyCodexFailure({
    message: "request timed out",
    codexErrorInfo: {
      responseStreamDisconnected: {
        httpStatusCode: null,
      },
    },
    willRetry: false,
  });
  assert.equal(failure.kind, "stream_disconnect");
  assert.equal(failure.recoverable, true);
  assert.equal(shouldWaitForNativeRetry(failure, false), false);
  const exhausted = nativeRetryExhaustedFailure(failure, false);
  assert.equal(exhausted.kind, "stream_disconnect");
  assert.equal(exhausted.recoverable, true);
  assert.equal(exhausted.label, "Codex 响应流重连失败");
});

test("a generic upstream request timeout is not mislabeled as Bridge timeout", () => {
  const failure = classifyCodexFailure("request timed out");
  assert.equal(failure.kind, "unknown");
});

for (const status of [502, 503, 524, 529]) test(`Claude upstream HTTP ${status} has an actionable provider failure`, () => {
  const failure = classifyCodexFailure(Object.assign(new Error(`API Error: ${status} gateway error`), { engine: 'claude' }));
  assert.equal(failure.kind, 'upstream_http');
  assert.match(failure.label, new RegExp(String(status)));
  assert.equal(failure.recoverable, false);
  assert.doesNotMatch(failure.message, /Codex/);
  assert.match(failure.suggestion, /会话/);
});

test('Claude upstream no-progress timeout is not a user stop or unknown error', () => {
  const error = Object.assign(new Error('upstream did not respond'), { code: 'CLAUDE_UPSTREAM_TIMEOUT', engine: 'claude' });
  const failure = classifyCodexFailure(error);
  assert.equal(failure.kind, 'upstream_timeout');
  assert.equal(failure.recoverable, false);
});

test("local Windows file locks never trigger service tier fallback", () => {
  const error = new Error("EPERM: operation not permitted, rename active-runs.json.tmp -> active-runs.json");
  error.code = "EPERM";
  const failure = classifyCodexFailure(error);
  assert.equal(failure.kind, "local_io");

  const policy = createServiceTierPolicy({
    findProvider: () => ({ serviceTierPassthrough: true }),
  });
  const tierPlan = policy.serviceTierPlanForTurnSettings({
    provider: "backup-api",
    serviceTier: "standard",
  });
  assert.equal(policy.shouldRetryWithoutServiceTier(failure, tierPlan), false);
});

test("v0.10.31: Upstream response stream was interrupted is classified as recoverable stream_disconnect, never user_stop", () => {
  const params = {
    message: "Reconnecting... 1/5\nstream disconnected before completion: Upstream response stream was interrupted",
    codexErrorInfo: {
      responseStreamDisconnected: {
        httpStatusCode: null,
      },
    },
    threadId: "01a220ff-5a12-7c93-b023-dea31285de2b",
    turnId: "01a226a0-6f2c-7812-9255-6aaf4e75f852",
    willRetry: true,
  };
  const failure = classifyCodexFailure(params);
  assert.equal(failure.kind, "stream_disconnect");
  assert.equal(failure.recoverable, true);
  assert.equal(shouldWaitForNativeRetry(failure, params.willRetry), true);

  // Also ensure non-Codex engines (Claude / Antigravity) never mislabel generic interrupted stream errors as user_stop.
  for (const engine of ["claude", "antigravity"]) {
    const streamErr = classifyCodexFailure(Object.assign(
      new Error("Upstream response stream was interrupted"),
      { engine },
    ));
    assert.equal(streamErr.kind, "stream_disconnect");
    assert.notEqual(streamErr.label, "用户停止");

    const genericInterrupted = classifyCodexFailure(Object.assign(
      new Error("connection interrupted by peer"),
      { engine },
    ));
    assert.notEqual(genericInterrupted.kind, "user_stop");
  }

  // Genuine user stops still classify as user_stop across all three engines.
  assert.equal(classifyCodexFailure(new Error("codex job stopped by user")).kind, "user_stop");
  assert.equal(classifyCodexFailure(Object.assign(new Error("Antigravity 已停止"), { code: "USER_STOP", engine: "antigravity" })).kind, "user_stop");
  assert.equal(classifyCodexFailure(Object.assign(new Error("Claude Code 已停止"), { code: "USER_STOP", engine: "claude" })).kind, "user_stop");
  assert.equal(classifyCodexFailure(new Error("turn interrupted by user")).kind, "user_stop");
});
