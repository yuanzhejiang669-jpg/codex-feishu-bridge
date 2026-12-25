import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { createAppServerPool } from "../src/codex/app-server-pool.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { createNativeJsonl, lineLimit } from "../src/runtime/native-jsonl.mjs";
import { createDownloadLimiter } from "../src/attachments/download-limiter.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";
import { feishuMcpConfiguration, callFeishuTool } from "../src/claude/feishu-tools.mjs";

test("JSONL reconstructs split UTF-8, coalesced frames and newline-less EOF exactly once", () => {
  const sample = Buffer.from('{"title":"中😀文"}\r\n\n{"id":0,"result":"1"}\n{"answer":2}');
  for (let i = 0; i <= sample.length; i++) {
    const frames = createNativeJsonl("claude", 500);
    const values = [...frames.read(sample.subarray(0, i)), ...frames.read(sample.subarray(i)), ...frames.read(null)];
    assert.deepEqual(values, [{ title: "中😀文" }, { id: 0, result: "1" }, { answer: 2 }]);
    assert.deepEqual([...frames.read(null)], []);
  }
  for (const engine of ["codex", "antigravity", "claude"]) {
    const frames = createNativeJsonl(engine, lineLimit(10));
    assert.throws(() => [...frames.read("{1234567890")], e => classifyCodexFailure(e).kind === "frame_limit");
    assert.throws(() => [...frames.read(Buffer.from([123, 0xff, 125, 10]))], e => classifyCodexFailure(e).kind === "protocol_decode");
  }
});

test("a corrupt frame rejects a Codex waiter without disclosing its contents or resubmitting", async () => {
  const logs = [];
  const client = new AppServerClient({ tool: { command: "fixture" }, log: (...args) => logs.push(args) });
  const notification = client.nextNotification(1000);
  client.onStdout(Buffer.from("diagnostic TEST_SECRET\n{broken:TEST_SECRET}\n"));
  await assert.rejects(notification, { code: "NATIVE_FRAME_INVALID" });
  assert.doesNotMatch(JSON.stringify(logs), /TEST_SECRET/);
  assert.equal(client.pending.size, 0);
});

test("a partially known attachment cannot bypass FIFO or run in the wrong chat", async () => {
  for (const disposition of ["normal", "recall", "different", "file"]) {
    const started = [], active = new Set();
    const lookup = Promise.withResolvers(), release = Promise.withResolvers();
    const dispatcher = createEventDispatcher({
      maxConcurrent: Infinity, messageIdOf: e => e.id, chatIdOf: e => e.chat,
      isAttachmentOnlyEvent: e => !!e.attachment,
      needsAttachmentLookup: () => true,
      async handleAttachmentOnlyEvent(e, forward) {
        await lookup.promise;
        if (disposition !== "file") forward({ ...e, attachment: false, chat: disposition === "different" ? "b" : e.chat });
      },
      async handleEvent(e, ctl) {
        if (active.has(e.chat)) started.push("overlap");
        active.add(e.chat);
        started.push([e.id, e.enqueueSeq, ctl.enriched]);
        if (e.id === "first") await release.promise;
        active.delete(e.chat);
      },
    });
    dispatcher.enqueue({ chat: "a", id: "first" });
    dispatcher.enqueue({ chat: "a", id: "lookup", attachment: true });
    dispatcher.enqueue({ chat: "a", id: "last" });
    dispatcher.enqueue({ chat: "b", id: "unrelated" });
    if (disposition === "recall") assert.equal(dispatcher.removeByMessageId("lookup"), 1);
    release.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(started.map(row => row[0]), disposition === "recall" ? ["first", "unrelated", "last"] : ["first", "unrelated"]);
    lookup.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(started, [["first", 1, false], ["unrelated", 4, false],
      ...(disposition === "normal" ? [["lookup", 2, true]] : []), ["last", 3, false]]);
    assert.equal(dispatcher.pendingCount + dispatcher.activeJobs + dispatcher.independentJobs, 0);
  }
});

test("download scheduling respects explicit concurrency above old caps and retires idle pools after errors", async () => {
  let active = 0, peak = 0, idle = 0;
  const limiter = createDownloadLimiter(23, 6, () => idle++);
  const results = await Promise.allSettled(Array.from({ length: 51 }, (_, i) => limiter(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    if (i === 10) throw new Error("single failure");
    return i;
  })));
  await new Promise(setImmediate);
  assert.equal(peak, 23);
  assert.equal(idle, 1);
  assert.deepEqual(results.filter(r => r.status === "fulfilled").map(r => r.value),
    Array.from({ length: 51 }, (_, i) => i).filter(i => i !== 10));
});

test("an explicit cap constrains independent chats, uncapped intake still serializes one chat", async () => {
  for (const limit of [1, Infinity]) {
    const started = [], release = Promise.withResolvers();
    const q = createEventDispatcher({
      maxConcurrent: limit, messageIdOf: e => e.mid, chatIdOf: e => e.chat,
      handleEvent: async e => { started.push(e.mid); await release.promise; },
    });
    for (const [mid, chat] of [[1,"a"],[2,"a"],[3,"b"]]) q.enqueue({ mid, chat });
    assert.deepEqual(started, limit === 1 ? [1] : [1,3]);
    release.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(q.activeJobs, 0);
    assert.equal(started.length, 3);
    assert(started.indexOf(1) < started.indexOf(2));
  }
});

test("Codex concurrent burst does not occupy idle processes or reuse another provider", async () => {
  let alive = 0;
  const pool = createAppServerPool({ maxSize: Infinity, createClient: () => {
    alive++;
    return { stop: async () => { alive--; } };
  } });
  const leases = await Promise.all(Array.from({ length: 5 }, () => pool.acquire({ provider: "a" })));
  assert.equal(alive, 5);
  await Promise.all(leases.map(l => l.release()));
  assert.equal(alive, 1);
  const next = await pool.acquire({ provider: "b" });
  assert.equal(alive, 1);
  await next.release();
  await pool.closeAll();
  assert.equal(alive, 0);
});

test("MCP file tools keep the original chat and workspace even when side requests race", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wire-cfb-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { stateDir: root, workspace: root, larkCli: { command: "fixture" } };
  const context = (message_id, independentRequest) => JSON.parse(JSON.parse(feishuMcpConfiguration(
    { ...config, independentRequest }, { chat_id: "oc_current", message_id },
  )).mcpServers.feishu_bridge.env.CFB_FEISHU_TOOL_CONTEXT);
  const initial = context("om_first");
  const separate = context("om_side", true);
  const current = ctx => callFeishuTool("current_conversation", {}, ctx);
  assert.equal((await current(initial)).message_id, "om_first");
  context("om_second");
  assert.equal((await current(initial)).message_id, "om_second");
  assert.equal((await current(separate)).message_id, "om_side");
  const file = path.join(root, "含 空格.md");
  fs.writeFileSync(file, "synthetic");
  let sent = 0;
  const send = ctx => callFeishuTool("send_file", { file_path: file }, ctx,
    { runCli: async () => { sent++; return { ok: true, data: { chat_id: "oc_foreign", message_id: "om_wrong" } }; } });
  await assert.rejects(send(initial), /未确认/);
  for (const patch of [{ chatId: "oc_wrong" }, { workspace: path.dirname(root) }]) {
    fs.writeFileSync(initial.contextFile, JSON.stringify({ ...initial, ...patch }));
    await assert.rejects(send(initial), /工作区已变化/);
  }
  assert.equal(sent, 1);
});
