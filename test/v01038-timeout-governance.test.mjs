import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';

import {
  ClaudeCliClient,
  DEFAULT_CLAUDE_API_TIMEOUT_MS,
  claudeEnvironment,
} from '../src/claude/cli-client.mjs';
import { classifyCodexFailure } from '../src/logging/errors.mjs';
import { createRunActivity, markRunPhase, renderRunActivityMarkdown, runActivityView } from '../src/runtime/run-activity.mjs';

const sessionId = '9507f65c-a17f-4c14-b2d8-5badb5a0aa81';
const provider = {
  apiKey: 'private-test-credential',
  baseUrl: 'https://provider.example/v1',
  model: 'claude-opus-5-5',
  auth: 'bearer',
};

function fakeProcess(handle) {
  const child = new EventEmitter();
  child.pid = 77;
  child.exitCode = null;
  child.killed = false;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.send = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
  child.finish = (code = 0) => {
    if (child.exitCode !== null) return;
    child.exitCode = code;
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit('close', code, null));
  };
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      for (const line of chunk.toString().trim().split('\n')) {
        if (!line.trim()) continue;
        setImmediate(() => handle(JSON.parse(line), child));
      }
      done();
    },
    final(done) {
      child.finish();
      done();
    },
  });
  child.kill = () => {
    child.killed = true;
    child.finish(1);
  };
  return child;
}

function makeClient(handle, overrides = {}) {
  return new ClaudeCliClient({
    command: 'claude',
    cwd: process.cwd(),
    home: 'isolated-home',
    provider,
    sessionId,
    idleTimeoutMs: 5_000,
    ...overrides,
    spawnProcess: () => fakeProcess(handle),
  });
}

test('v0.10.38: claudeEnvironment defers to native timeout and respects explicit overrides', () => {
  const envDefault = claudeEnvironment({ PATH: 'p' }, { home: 'h', provider });
  assert.equal(envDefault.API_TIMEOUT_MS, undefined);
  assert.equal(DEFAULT_CLAUDE_API_TIMEOUT_MS, 0);
  assert.equal(claudeEnvironment({}, { home: 'h', provider, apiTimeoutMs: 1200000 }).API_TIMEOUT_MS, '1200000');

  const envExplicit = claudeEnvironment({ PATH: 'p', API_TIMEOUT_MS: '999000' }, { home: 'h', provider });
  assert.equal(envExplicit.API_TIMEOUT_MS, '999000');

  const envOfficial = claudeEnvironment({ PATH: 'p' }, {
    home: 'h',
    provider: { authMode: 'official', oauthToken: 'tok-123' },
  });
  assert.equal(envOfficial.API_TIMEOUT_MS, undefined);
});

test('v0.10.38: ClaudeCliClient defaults upstreamTimeoutMs to 0 and emits non-killing upstream_silent notice', async () => {
  const events = [];
  const client = makeClient((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
    setTimeout(() => {
      child.send({ type: 'result', is_error: false, result: 'deep-thought-done' });
    }, 90);
  }, {
    upstreamNoticeMs: 25,
    onEvent: (event) => events.push(event),
  });

  assert.equal(client.upstreamTimeoutMs, 0);
  const res = await client.runTurn('think deeply');
  assert.equal(res.result, 'deep-thought-done');
  const notice = events.find((e) => e.type === 'upstream_silent');
  assert.ok(notice, 'expected upstream_silent notice event without killing process');
  assert.ok(notice.silentMs >= 25);
  await client.close();
});

test('v0.10.38: keepAlive runTurn reports real timeout errors instead of masking them as USER_STOP', async () => {
  const upstreamClient = makeClient((message) => {
    if (message.type !== 'user') return;
    // Stay silent to trigger upstreamTimeoutMs
  }, { upstreamTimeoutMs: 35, upstreamNoticeMs: 0 });
  await assert.rejects(
    upstreamClient.runTurn('silent upstream'),
    (err) => err?.code === 'CLAUDE_UPSTREAM_TIMEOUT' && !/已停止/.test(err.message),
  );

  const idleClient = makeClient((message) => {
    if (message.type !== 'user') return;
  }, { idleTimeoutMs: 35, upstreamTimeoutMs: 0, upstreamNoticeMs: 0 });
  await assert.rejects(
    idleClient.runTurn('idle forever'),
    (err) => err?.code === 'CLAUDE_IDLE_TIMEOUT' && err?.code !== 'USER_STOP',
  );

  const totalClient = makeClient((message) => {
    if (message.type !== 'user') return;
  }, { totalTimeoutMs: 35, idleTimeoutMs: 5_000, upstreamTimeoutMs: 0, upstreamNoticeMs: 0 });
  await assert.rejects(
    totalClient.runTurn('exceed total'),
    (err) => err?.code === 'CLAUDE_TOTAL_TIMEOUT' && err?.code !== 'USER_STOP',
  );

  // Genuine user interrupt must still produce USER_STOP
  const stopClient = makeClient((message) => {
    if (message.type !== 'user') return;
    setTimeout(() => stopClient.interrupt(), 20);
  }, { upstreamTimeoutMs: 0, upstreamNoticeMs: 0 });
  await assert.rejects(
    stopClient.runTurn('manual stop'),
    (err) => err?.code === 'USER_STOP',
  );
});

test('v0.10.38: run-activity renders gentle silent-wait status note after 3m and clears during streaming', () => {
  const startedAt = 1_000_000;
  const state = {
    startedAt,
    meta: { engine: 'claude' },
    activity: createRunActivity(startedAt),
    blocks: [],
  };
  markRunPhase(state, 'model_thinking', { connection: 'connected' }, startedAt);

  // Before 3 minutes and without upstreamSilent meta -> no silent note
  const early = runActivityView(state, startedAt + 60_000);
  assert.equal(early.statusNote, '');

  // After 3 minutes -> gentle hint with /stop guidance
  const silentMd = renderRunActivityMarkdown(state, startedAt + 185_000);
  assert.match(silentMd, /状态提示：上游已静默等待 3分5秒/);
  assert.match(silentMd, /\/stop/);

  // Explicit upstreamSilent metadata triggers immediately
  state.meta.upstreamSilent = { at: startedAt + 180_000, silentMs: 180_000, waitingSince: startedAt };
  const fromMeta = runActivityView(state, startedAt + 181_000);
  assert.match(fromMeta.statusNote, /上游已静默等待/);

  // Switching to streaming clears the silent-wait notice
  delete state.meta.upstreamSilent;
  markRunPhase(state, 'model_streaming', { connection: 'connected' }, startedAt + 190_000);
  const streaming = runActivityView(state, startedAt + 195_000);
  assert.equal(streaming.statusNote, '');
});

test('v0.10.38: classifyCodexFailure classifies CLAUDE_IDLE_TIMEOUT and CLAUDE_TOTAL_TIMEOUT accurately', () => {
  const idle = classifyCodexFailure(Object.assign(new Error('Claude Code 空闲连续 3600 秒未收到新进展'), {
    code: 'CLAUDE_IDLE_TIMEOUT',
    engine: 'claude',
  }));
  assert.equal(idle.kind, 'timeout');
  assert.match(idle.label, /自动中止/);

  const total = classifyCodexFailure(Object.assign(new Error('Claude Code 总运行时长超时'), {
    code: 'CLAUDE_TOTAL_TIMEOUT',
    engine: 'claude',
  }));
  assert.equal(total.kind, 'timeout');
  assert.match(total.label, /总时长超时/);
});
