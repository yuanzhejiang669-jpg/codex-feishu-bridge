import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { ClaudeCliClient, claudeArguments, claudeEnvironment } from '../src/claude/cli-client.mjs';
import fs from 'node:fs';
import { claudeContent } from '../src/claude/bridge-runner.mjs';
import { classifyCodexFailure, inputReceipt } from '../src/logging/errors.mjs';
import { sideFailure, sideNotice } from '../src/commands/side-failure.mjs';
import { claudeStopNotice } from '../src/runtime/native-outcome.mjs';
import { parseCommand } from '../src/commands/parser.mjs';

const sessionId = '7507f65c-a17f-4c14-b2d8-5badb5a0aa80';
const provider = { apiKey: 'private-test-credential', baseUrl: 'https://provider.example/v1', model: 'custom-claude-model', auth: 'bearer' };
function fakeProcess(handle) {
  const child = new EventEmitter();
  child.pid = 45; child.exitCode = null; child.killed = false;
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.send = (event) => child.stdout.write(JSON.stringify(event)+'\n');
  child.finish = (code = 0) => {
    if (child.exitCode !== null) return;
    child.exitCode = code; child.stdout.end(); child.stderr.end();
    setImmediate(() => child.emit('close', code, null));
  };
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const line of chunk.toString().trim().split('\n')) setImmediate(() => handle(JSON.parse(line), child));
    done();
  }, final(done) { child.finish(); done(); } });
  child.kill = () => { child.killed = true; child.finish(1); };
  return child;
}
function client(handle, overrides = {}) {
  return new ClaudeCliClient({ command: 'claude', cwd: process.cwd(), home: 'isolated-home',
    provider, sessionId, idleTimeoutMs: 2_000, ...overrides, spawnProcess: (_command, _args, options) => {
      assert.equal(options.windowsHide, true); return fakeProcess(handle);
    } });
}

test('omitting a Claude policy leaves it native and never silently extends a user wait budget', () => {
  const instance = client(() => {}, { upstreamTimeoutMs: 12_000 });
  for (const argv of [claudeArguments({ sessionId, model: provider.model }), claudeArguments(instance)]) {
    assert.equal(argv.includes('--permission-mode'), false);
    assert.equal(argv.includes('--dangerously-skip-permissions'), false);
    assert.equal(argv.includes('--permission-prompt-tool'), true);
  }
  assert.equal(instance.compactionTimeoutMs, 0);
  assert.equal(instance.upstreamTimeoutMs, 12_000);
});

test('generated MCP configs never appear in argv and are released on exit and failed launch', async () => {
  const raw = JSON.stringify({ mcpServers: { one: { command: 'one', env: { TEST: 'SYNTHETIC_ARGV_DETAIL' } } } });
  for (const fail of [false, true]) {
    let generated;
    const c = new ClaudeCliClient({ provider, command: 'fixture', sessionId, home: 'test', mcpConfigs: [raw],
      spawnProcess: (_, args) => {
        assert.ok(!args.join(' ').includes('SYNTHETIC_ARGV_DETAIL'));
        generated = args[args.indexOf('--mcp-config') + 1];
        assert.equal(fs.readFileSync(generated, 'utf8'), raw);
        if (fail) throw new Error('startup test');
        return fakeProcess((m, child) => child.send({ type: 'result', result: 'ok', is_error: false }));
      } });
    if (fail) await assert.rejects(c.run('fixture'), /startup test/);
    else assert.equal((await c.run('fixture')).result, 'ok');
    assert.ok(generated && !fs.existsSync(generated));
  }
});

test('Claude launch isolates authentication, leaves tool credentials intact and never places keys in argv', () => {
  const source = { ANTHROPIC_API_KEY: 'other', CLAUDE_CODE_OAUTH_TOKEN: 'old-login',
    CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_PROVIDER_OTHER_API_KEY: 'other-provider', TOOL_ACCESS_TOKEN: 'tool', PATH: 'path' };
  const env = claudeEnvironment(source, { home: 'per-bot-home', toolHome: 'current-bot-tools', provider });
  assert.equal(env.CLAUDE_CONFIG_DIR, 'per-bot-home');
  assert.equal(env.CFB_CLAUDE_BOT_HOME, 'current-bot-tools');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, provider.apiKey);
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://provider.example');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(env.CLAUDE_PROVIDER_OTHER_API_KEY, undefined);
  assert.equal(env.TOOL_ACCESS_TOKEN, 'tool');
  assert.equal(env.CLAUDE_CODE_MAX_RETRIES, undefined);
  assert.equal(claudeEnvironment({ CLAUDE_CODE_MAX_RETRIES: "7" }, { home: "x", provider }).CLAUDE_CODE_MAX_RETRIES, "7");
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(source.ANTHROPIC_API_KEY, 'other');
  const inherited = claudeArguments({ sessionId, model: '', permissionMode: '' });
  for (const flag of ['--model', '--effort', '--permission-mode']) assert.ok(!inherited.includes(flag));
  const nativeEnv = claudeEnvironment({ ANTHROPIC_MODEL:'my-alias', CLAUDE_CODE_EFFORT_LEVEL:'medium',
    ANTHROPIC_API_KEY:'another', ANTHROPIC_BASE_URL:'https://another.invalid' }, { home:'x',provider });
  assert.equal(nativeEnv.ANTHROPIC_MODEL, 'my-alias');
  assert.equal(nativeEnv.CLAUDE_CODE_EFFORT_LEVEL, 'medium');
  assert.equal(nativeEnv.ANTHROPIC_BASE_URL, 'https://provider.example');
  assert.equal(nativeEnv.ANTHROPIC_API_KEY, undefined);
  const args = claudeArguments({ sessionId, model: provider.model, effort: 'high' });
  assert.equal(args.includes(provider.apiKey), false);
  assert.equal(args.includes('--append-system-prompt'), false);
  assert.equal(args.includes('--dangerously-skip-permissions'), false);
  assert.equal(args[args.indexOf('--effort') + 1], 'high');
  assert.throws(() => claudeArguments({ sessionId: '-'.repeat(36), model: 'model' }), /session ID/);
});

test('Claude reports failures, model fallback and attribution without guessing retries or rebinding sessions', async () => {
  const events = [];
  const instance = client(() => {}, { onEvent: e => events.push(e) });
  await instance.handleEvent({ type: 'system', subtype: 'api_error', error_status: 530 });
  await instance.handleEvent({ type: 'assistant', isApiErrorMessage: true, message: { content: 'HTTP 503' } });
  await instance.handleEvent({ type: 'system', subtype: 'model_refusal_fallback', original_model: 'old', fallback_model: 'new' });
  assert.equal(events.filter(e => e.type === 'api_retry').length, 0);
  assert.deepEqual(events.filter(e => e.type === 'api_error').map(e => e.statusCode), [530, 503]);
  assert.deepEqual(events.find(e => e.type === 'model_refusal'), { type: 'model_refusal', original: 'old', fallback: 'new' });
  for (const packet of [{ type: 'system', subtype: 'init' }, { type: 'result' }, { type: 'control_request' }]) {
    await assert.rejects(instance.handleEvent({ ...packet, session_id: 'foreign' }), { code: 'CLAUDE_SESSION_MISMATCH' });
    assert.equal(instance.sessionId, sessionId);
  }
});

test('Claude local runner limits, terminal API status and deferred results retain their meaning', async () => {
  for (const [subtype, terminal_reason, kind] of [
    ['error_max_turns', 'max_turns', 'native_turn_limit'],
    ['error_max_budget_usd', 'budget_exhausted', 'native_budget_limit'],
    ['error_max_structured_output_retries', 'structured_output_retry_exhausted', 'native_output_limit'],
  ]) {
    let writes = 0;
    const instance = client((msg, child) => {
      if (msg.type !== 'user') return;
      writes++;
      child.send({ type: 'system', subtype: 'api_retry', error_status: 429 });
      child.send({ type: 'result', subtype, terminal_reason, is_error: true, errors: ['budget exhausted'] });
    });
    await assert.rejects(instance.run('test'), error => {
      assert.equal(classifyCodexFailure(error).kind, kind);
      assert.equal(sideFailure(error), kind);
      assert.doesNotMatch(sideNotice(kind, '检查', '0001'), /undefined|额度不足/);
      assert.match(inputReceipt('sending', error), /已受理.*限制/);
      assert.equal(error.statusCode, undefined);
      return true;
    });
    assert.equal(writes, 1);
  }
  const api = client((msg, child) => {
    if (msg.type !== 'user') return;
    child.send({ type: 'result', subtype: 'success', is_error: true, result: 'blocked', api_error_status: 403,
      terminal_reason: 'api_error', stop_reason: 'stop_sequence' });
  });
  await assert.rejects(api.run('test'), { statusCode: 403 });
  assert.equal(claudeStopNotice({ terminal_reason: 'completed', stop_reason: 'end_turn' }), '');
  assert.equal(claudeStopNotice({ stop_reason: 'refusal' }), '');
  for (const terminal_reason of ['tool_deferred', 'background_requested', 'hook_stopped', 'aborted_tools', 'future_stop']) {
    assert.match(claudeStopNotice({ terminal_reason }), /未确认|不完整/);
  }
});

test('Claude retry events expose upstream status without forwarding raw secrets', async () => {
  const events = [];
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 2,
      retry_delay_ms: 60_000, error_status: 502, error: `server_error ${provider.apiKey}` });
    child.send({ type: 'system', subtype: 'api_error', retryAttempt: 2, maxRetries: 2,
      retryInMs: 10_000, error: { message: `API Error: 524 ${provider.apiKey}` } });
    child.send({ type: 'result', is_error: false, result: 'recovered' });
  }, { onEvent: (event) => events.push(event) });
  await instance.run('message');
  const retries = events.filter((e) => e.type === 'api_retry');
  assert.deepEqual(retries.map((e) => [e.statusCode, e.attempt, e.maxRetries, e.delayMs]),
    [[502, 1, 2, 60_000], [524, 2, 2, 10_000]]);
  assert.equal(JSON.stringify(retries).includes(provider.apiKey), false);
});

test('native slash dispatch is explicit while normal messages retain verbatim delivery', async () => {
  for (const dispatchCommand of [false, true]) {
    const instance = client((message, child) => {
      if (message.type !== 'user') return;
      assert.equal(message.client_composed, !dispatchCommand);
      assert.equal(message.message.content, '/compact keep facts');
      child.send({ type: 'result', is_error: false, result: 'done' });
    }, { dispatchCommand });
    assert.equal((await instance.run('/compact keep facts')).result, 'done');
  }
});

test('steering waits for every submitted input UUID before closing the native session', async () => {
  let initial; let instance;
  instance = client((message, child) => {
    if (message.type !== 'user') return;
    if (!initial) {
      initial = message.uuid;
      child.send({ type: 'system', subtype: 'init', session_id: sessionId });
      setTimeout(() => instance.steer('change course'), 5);
    } else {
      assert.equal(message.priority, 'next');
      assert.equal(message.client_composed, true);
      child.send({ type: 'result', is_error: false, result: 'first', user_message_uuids: [initial] });
      setTimeout(() => child.send({ type: 'result', is_error: false, result: 'steered', user_message_uuids: [message.uuid] }), 10);
    }
  });
  assert.equal((await instance.run('initial')).result, 'steered');
  assert.equal(instance.pendingInputs.size, 0);
  assert.throws(() => instance.steer('too late'), /已结束/);
});

test('retry notifications and stderr heartbeats cannot extend the upstream no-progress deadline', async () => {
  let interval;
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    interval = setInterval(() => {
      child.stderr.write('waiting\n');
      child.send({ type: 'system', subtype: 'api_retry', attempt: 1, error: { status: 502 } });
    }, 4);
    child.once('close', () => clearInterval(interval));
  }, { upstreamTimeoutMs: 30 });
  try {
    await assert.rejects(instance.run('message'), { code: 'CLAUDE_UPSTREAM_TIMEOUT' });
  } finally { clearInterval(interval); }
});

test('parallel tools may run longer than the upstream wait limit', async () => {
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'one', name: 'Bash', input: {} },
      { type: 'tool_use', id: 'two', name: 'Bash', input: {} },
    ] } });
    setTimeout(() => child.send({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'one', content: 'one done' },
    ] } }), 10);
    setTimeout(() => {
      child.send({ type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'two', content: 'two done' },
      ] } });
      child.send({ type: 'result', is_error: false, result: 'done' });
    }, 70);
  }, { upstreamTimeoutMs: 30 });
  assert.equal((await instance.run('message')).result, 'done');
});

test('auto-compaction gets its own longer deadline and resumes normal response waiting', async () => {
  const events = [];
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'system', subtype: 'status', status: 'compacting' });
    setTimeout(() => {
      child.send({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } });
      child.send({ type: 'result', is_error: false, result: 'compacted' });
    }, 70);
  }, { upstreamTimeoutMs: 30, compactionTimeoutMs: 150, onEvent: (e) => events.push(e) });
  assert.equal((await instance.run('message')).result, 'compacted');
  assert.ok(events.some((e) => e.type === 'compacting_started'));
  assert.ok(events.some((e) => e.type === 'compacted'));
});

test('thinking deltas count as progress without exposing reasoning as answer text', async () => {
  const events = []; let interval;
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    interval = setInterval(() => child.send({ type: 'stream_event', event: {
      type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private reasoning' },
    } }), 8);
    setTimeout(() => {
      clearInterval(interval);
      child.send({ type: 'result', is_error: false, result: 'done' });
    }, 70);
  }, { upstreamTimeoutMs: 30, onEvent: (e) => events.push(e) });
  try {
    assert.equal((await instance.run('message')).result, 'done');
    assert.ok(events.some((e) => e.type === 'model_progress'));
    assert.equal(JSON.stringify(events).includes('private reasoning'), false);
  } finally { clearInterval(interval); }
});

test('native Claude skills stay queued while compact and Bridge approval are managed commands', () => {
  assert.equal(parseCommand('/my-skill exact original words', { engine: 'claude' }), null);
  assert.equal(parseCommand('/compact', { engine: 'claude' }).name, '/compact');
  for (const engine of ['claude', 'antigravity', 'codex']) {
    assert.equal(parseCommand('/approve abc', { engine }), null);
    assert.equal(parseCommand('/approve 0123456789abcdef 答复', { engine }).name, '/approve');
  }
  assert.equal(parseCommand('/unknown', { engine: 'codex' }), null);
  assert.equal(parseCommand('/effort high', { engine: 'codex' }).name, '/effort');
});

test('explicit full authorization uses the native bypass mode while manual approval remains available', () => {
  const full = claudeArguments({ sessionId, model: provider.model, permissionMode: 'bypassPermissions' });
  assert.equal(full[full.indexOf('--permission-mode') + 1], 'bypassPermissions');
  assert.equal(full.includes('--dangerously-skip-permissions'), true);
  const manual = claudeArguments({ sessionId, model: provider.model, permissionMode: 'manual' });
  assert.equal(manual[manual.indexOf('--permission-mode') + 1], 'manual');
  assert.equal(manual.includes('--dangerously-skip-permissions'), false);
  assert.throws(() => claudeArguments({ sessionId, model: provider.model, permissionMode: 'unknown' }), /权限模式/);
});

test('Claude content preserves user text and sends attachment metadata separately', () => {
  const text = '  原话\n不要增加要求。\u200b';
  const content = claudeContent(text, [{ name: 'report.pdf', type: 'file', path: '/data/report.pdf' }]);
  assert.deepEqual(content[0], { type: 'text', text });
  assert.match(content[1].text, /report\.pdf/);
  assert.equal(content.length, 2);
});

test('stream text appears once, tools receive final input, and resume uses the exact native session', async () => {
  const events = []; const original = [{ type: 'text', text: '  unchanged\nmessage  ' }];
  let sent;
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    sent = message;
    child.send({ type: 'system', subtype: 'init', session_id: sessionId, model: provider.model });
    child.send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1', usage: { input_tokens: 5, cache_read_input_tokens: 10 } } } });
    child.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello\u200b' } } });
    child.send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} } } });
    child.send({ type: 'assistant', message: { id: 'msg-1', content: [{ type: 'text', text: 'Hello\u200b' }, { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/file' } }] } });
    child.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'contents' }] } });
    child.send({ type: 'result', is_error: false, result: 'Hello\u200b' });
  }, { resume: true, onEvent: (event) => events.push(event) });
  const result = await instance.run(original);
  assert.deepEqual(sent.message.content, original);
  assert.equal(sent.client_composed, true);
  assert.equal(events.filter((event) => event.type === 'text_delta').map((event) => event.text).join(''), result.result);
  assert.equal(events.filter((event) => event.type === 'tool_start').length, 1);
  assert.equal(events.find((event) => event.type === 'tool_update').input.file_path, '/file');
  assert.equal(events.find((event) => event.type === 'tool_end').output, 'contents');
  assert.equal(events.find((event) => event.type === 'context').usedTokens, 15);
  assert.equal(claudeArguments(instance).includes('--resume'), true);
});

test('AskUserQuestion requires real answers. A generic grant cannot impersonate the user', async () => {
  for (const result of [true, { answers: { Color: 'Green' } }, { answers: { Color: 'Green', Size: 'L', Extra: 'not requested' } }]) {
    const questions = [{ question: 'Color' }, { question: 'Size' }];
    let response;
    const instance = client((m, child) => {
      if (m.type === 'user') child.send({ type: 'control_request', request_id: 'req', request: {
        subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } });
      else if (m.type === 'control_response') {
        response = m.response.response;
        child.send({ type: 'result', is_error: false, result: 'done' });
      }
    }, { onPermission: async () => result });
    await instance.run('question');
    if (result?.answers?.Size) assert.deepEqual(response, { behavior: 'allow', updatedInput: { questions, answers: { Color: 'Green', Size: 'L' } } });
    else assert.equal(response.behavior, 'deny');
  }
});

test('a cancelled control and recycled id cannot answer the next question', async () => {
  const requests = [], replies = [];
  const c = client(() => {}, { onPermission: p => {
    const ack = Promise.withResolvers(); requests.push({ ...ack, signal: p.signal }); return ack.promise;
  } });
  c.write = value => replies.push(value);
  const request = { request_id: 'same', request: { subtype: 'can_use_tool', tool_name: 'Write' } };
  const old = c.handleControl(request);
  await c.handleEvent({ type: 'control_cancel_request', request_id: 'same' });
  const next = c.handleControl(request);
  requests[0].resolve(true); await old;
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(replies.length, 0);
  requests[1].resolve(false); await next;
  assert.equal(replies[0].response.response.behavior, 'deny');
  assert.equal(c.pendingControls.size, 0);
});

test('stream-json reports gateway error 530 despite subtype success. Never retry another turn', async () => {
  for (const keepAlive of [false, true]) {
    let sent = 0;
    const c = client((m, child) => {
      if (m.type !== 'user') return;
      sent++;
      child.send({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 530 fixture' });
    }, { keepAlive });
    try {
      await assert.rejects(keepAlive ? c.runTurn('fixture') : c.run('fixture'), { statusCode: 530 });
      assert.equal(sent, 1);
    } finally { await c.close(); }
  }
});

test('nested agent text and stop reason stay out of the foreground answer and usage', async () => {
  const events = [];
  const c = client(() => {}, { onEvent: e => events.push(e) });
  c.turnActive = true;
  const nested = { parent_tool_use_id: 'worker' };
  await c.handleEvent({ type: 'stream_event', event: { type: 'message_start', message: { id: 'foreground' } } });
  for (const event of [{ type: 'message_start', message: { id: 'child' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hidden child' } }]) {
    await c.handleEvent({ ...nested, type: 'stream_event', event });
  }
  await c.handleEvent({ ...nested, type: 'assistant', message: { id: 'child', usage: { input_tokens: 9000 },
    content: [{ type: 'text', text: 'hidden child' }, { type: 'tool_use', name: 'Read', id: 't' }] } });
  await c.handleEvent({ ...nested, type: 'result', result: 'private', stop_reason: 'refusal' });
  assert.equal(c.messageId, 'foreground');
  assert.ok(events.some(e => e.type === 'tool_start' && e.name === 'Read'));
  assert.ok(!events.some(e => ['text_delta', 'context', 'result'].includes(e.type)));
  c.pauseUpstreamWait();
});

for (const allowed of [true, false]) test(`tool permission waits for a host answer (${allowed ? 'allow' : 'deny'})`, async () => {
  let response;
  const instance = client((message, child) => {
    if (message.type === 'user') child.send({ type: 'control_request', request_id: 'permission-1',
      request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/file', content: 'value' } } });
    if (message.type === 'control_response') {
      response = message.response; child.send({ type: 'result', result: 'done', is_error: false });
    }
  }, { onPermission: async (request) => { assert.equal(request.toolName, 'Write'); return allowed; } });
  await instance.run('message');
  assert.equal(response.response.behavior, allowed ? 'allow' : 'deny');
  if (allowed) assert.equal(response.response.updatedInput.content, 'value');
});

test('interruption uses native control and reports USER_STOP', async () => {
  let instance;
  instance = client((message, child) => {
    if (message.type === 'user') instance.interrupt();
    if (message.type === 'control_request' && message.request.subtype === 'interrupt') child.finish();
  });
  await assert.rejects(instance.run('message'), { code: 'USER_STOP' });
});

test('provider errors redact credentials and child startup failures settle cleanly', async () => {
  const failure = client((message, child) => { if (message.type === 'user') {
    child.stderr.write(`upstream rejected ${provider.apiKey}`); child.finish(1);
  } });
  await assert.rejects(failure.run('message'), (error) => error.message.includes('[redacted]') && !error.message.includes(provider.apiKey));
  const missing = client(() => {}, { command: 'missing' });
  missing.spawnProcess = () => {
    const child = fakeProcess(() => {});
    setImmediate(() => { child.emit('error', new Error('ENOENT')); child.finish(1); });
    return child;
  };
  await assert.rejects(missing.run('message'), /ENOENT/);
});

test('v0.10.39: normal turn ignores orphan task-notification empty result and waits for matching user_message_uuid', async () => {
  const events = [];
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'system', subtype: 'init', session_id: sessionId, model: provider.model });
    // Orphan unfinished_at_resume notification emits an empty zero-turn result ahead of our user prompt
    child.send({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'bn85z3p2v',
      reason: 'unfinished_at_resume',
      status: 'stopped',
    });
    child.send({
      type: 'result',
      is_error: false,
      result: '',
      num_turns: 0,
      queued_turn_count: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    setTimeout(() => {
      child.send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '真实进度：9/21' } } });
      child.send({
        type: 'result',
        is_error: false,
        result: '真实进度：9/21',
        num_turns: 1,
        queued_turn_count: 0,
        user_message_uuids: [message.uuid],
        usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 30 },
        modelUsage: { [provider.model]: { contextWindow: 1_000_000 } },
      });
    }, 10);
  }, { keepAlive: true, onEvent: (e) => events.push(e) });
  try {
    const result = await instance.runTurn([{ type: 'text', text: '好了没' }]);
    assert.equal(result.result, '真实进度：9/21');
    assert.equal(instance.pendingInputs.size, 0);
    assert.equal(events.filter((e) => e.type === 'result').length, 1);
  } finally {
    await instance.close();
  }
});

test('v0.10.39: ignores empty zero-turn unattributed result even without queued_turn_count and waits for queued wakeup turns', async () => {
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    // 1) Empty unattributed zero-turn result without queued_turn_count
    child.send({ type: 'result', is_error: false, result: '', num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } });
    // 2) Preceding background-wakeup turn finished with non-empty text, but our user turn is still queued
    setTimeout(() => {
      child.send({ type: 'result', is_error: false, result: '后台任务刚跑完', num_turns: 1, queued_turn_count: 1, usage: { input_tokens: 10, output_tokens: 5 } });
    }, 5);
    // 3) Actual answer to our user message
    setTimeout(() => {
      child.send({ type: 'result', is_error: false, result: '回答你的问题', num_turns: 1, queued_turn_count: 0, user_message_uuids: [message.uuid] });
    }, 15);
  }, { keepAlive: true });
  try {
    const result = await instance.runTurn([{ type: 'text', text: '好了没' }]);
    assert.equal(result.result, '回答你的问题');
    assert.equal(instance.pendingInputs.size, 0);
  } finally {
    await instance.close();
  }
});

test('v0.10.39: tracks background_tasks_changed, task_started, and task_notification accurately', async () => {
  const bgEvents = [];
  const instance = client((message, child) => {
    if (message.type !== 'user') return;
    child.send({ type: 'system', subtype: 'task_started', task_id: 't1', task_type: 'local_bash', description: 'run semisup' });
    child.send({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 't1', run_id: 'r1', task_type: 'local_bash', description: 'run semisup' }],
    });
    child.send({ type: 'result', is_error: false, result: 'Waiting in background', user_message_uuids: [message.uuid] });
  }, {
    keepAlive: true,
    onEvent: (e) => {
      if (e.type === 'background_tasks' || e.type === 'background_result') bgEvents.push(e);
    },
  });
  try {
    const r = await instance.runTurn([{ type: 'text', text: 'start job' }]);
    assert.equal(r.result, 'Waiting in background');
    assert.equal(instance.hasBackgroundTasks(), true);
    assert.equal(instance.backgroundTaskCount(), 1);
    // Simulate out-of-turn background completion
    instance.child.send({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' });
    instance.child.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    instance.child.send({ type: 'result', is_error: false, result: 'All done!' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(instance.hasBackgroundTasks(), false);
    assert.equal(instance.backgroundTaskCount(), 0);
    assert.equal(bgEvents.some((e) => e.type === 'background_result' && e.result?.result === 'All done!'), true);
  } finally {
    await instance.close();
  }
});
