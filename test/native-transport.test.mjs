import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDirectApi } from "../src/feishu/direct-api.mjs";
import { createLarkClient } from "../src/feishu/lark-cli.mjs";
import { createManagedCardClass } from "../src/feishu/cards/managed-card.mjs";
import { canRetryLarkCall } from "../src/feishu/write-outcome.mjs";

const client = fetchFile => createDirectApi({
  appId: randomUUID(), appSecret: "fixture", delay: async () => {},
  fetchImpl: (url, request) => url.endsWith("/internal")
    ? Response.json({ tenant_access_token: "test-token", expire: 7200 }) : fetchFile(url, request),
});
function dir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feishu-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("resource responses retain JSON datasets containing a code, including BOM and scientific values", async t => {
  const root = dir(t);
  for (const data of ['{"code":42,"msg":"sample","data":[1.5,2e-3]}',
    '{"code":234001,"results":[1.20,3]}', '{"code":234001,"msg":"ok","sample":3}',
    '  { "code": -3, "series": [1.003] }\r\n', '\uFEFF{"code":12}\n']) {
    const file = path.join(root, randomUUID() + ".json");
    const api = client(() => new Response(data, { headers: { "content-type": "application/json" } }));
    assert.equal((await api.request("/download", { output: file })).code, 0);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(data));
  }
  const output = path.join(root, "rejected");
  const api = client(() => Response.json({ code: 234037, msg: "size exceeded" }));
  assert.match((await api.request("/download", { output })).stderr, /234037/);
  assert.equal(fs.existsSync(output), false);
});
test("incomplete downloads cannot replace previous bytes, including temporary .part files", async t => {
  const root = dir(t);
  const output = path.join(root, "scan.pdf");
  fs.writeFileSync(output, "old");
  const api = client(() => new Response("short", { headers: { "content-length": "100" } }));
  assert.equal(await api.request("/download", { output, attempts: 1 }), null);
  assert.deepEqual(fs.readdirSync(root), ["scan.pdf"]);
  assert.equal(fs.readFileSync(output, "utf8"), "old");
});
test("ambiguous markdown delivery does not post another format with a new UUID", async () => {
  for (const stderr of ["HTTP 503", "write ECONNRESET", "unexpected EOF", "i/o timeout", "Feishu write outcome unknown"]) {
    const sent = [];
    const lark = createLarkClient({ directApi: null, splitText: s => [s], idempotencyKey: (a,b) => a+b, delay: async () => {},
      runTool: async (_, args, options) => {
        sent.push(JSON.parse(options.stdin));
        return { code: 1, stderr };
      } });
    await assert.rejects(lark.sendMarkdown("c", "~~~\ntext\n~~~\n\x60\x60\x60\ntext\n\x60\x60\x60", "answer"), { code: "FEISHU_DELIVERY_UNKNOWN" });
    assert.equal(new Set(sent.map(item => item.uuid)).size, 1);
    assert.ok(sent.length && sent.every(item => item.msg_type === "interactive"));
  }
});
test("S15 retain Feishu and HTTP retry instructions, one bounded replay sequence per request", async () => {
  const waits = [];
  let calls = 0, fail = false;
  const api = createDirectApi({
    appId: randomUUID(), appSecret: "fixture", delay: async ms => waits.push(ms),
    fetchImpl: async url => {
      if (url.endsWith("/internal")) return Response.json({ tenant_access_token: "test-token", expire: 7200 });
      calls++;
      if (fail) throw new Error("timeout");
      if (calls === 1) return Response.json({ code: 99991400 }, {
        status: 400, headers: { "retry-after": "2", "x-ogw-ratelimit-reset": "5" } });
      if (calls === 2) return Response.json({ code: 1 }, { status: 503, headers: { "retry-after": "1" } });
      if (calls === 4) return Response.json({ code: 99991400 }, { status: 429, headers: { "x-ogw-ratelimit-reset": "52" } });
      return Response.json({ code: 0, data: { message_id: "om_ok" } });
    },
  });
  assert.equal((await api.request("/item")).code, 0);
  assert.deepEqual(waits, [5000, 1000]);
  const result = await api.request("/item", { timeoutMs: 2000 });
  assert.equal(result.code, 1);
  assert.equal(result.retryAfterMs, 52000);
  assert.equal(calls, 4);
  fail = true;
  assert.equal(await api.request("/item"), null);
  assert.equal(calls, 7);
  assert.equal(waits.length, 4);
  fail = false;
  assert.equal((await api.request("/item")).code, 0);
  assert.equal(calls, 8);
});

test("S15 a throttled card is never immediately resent under a new format or chat address", async () => {
  const waits = [], writes = [];
  const lark = createLarkClient({ directApi: null, splitText: s => [s], idempotencyKey: (a,b) => a+b,
    delay: async ms => waits.push(ms),
    runTool: async (_, args, options) => {
      writes.push(JSON.parse(options.stdin));
      return { code: 1, stderr: "HTTP 429\nx-ogw-ratelimit-reset: 2" };
    } });
  await assert.rejects(lark.sendMarkdown("c", "```\ncode\n```", "chunk"), { code: "FEISHU_RATE_LIMITED" });
  assert.deepEqual(waits, [2000, 2000]);
  assert.equal(writes.length, 3);
  assert.equal(new Set(writes.map(w => w.uuid)).size, 1);
  let sends = 0;
  const ManagedCard = createManagedCardClass({
    larkJsonWithData: async () => ({ card_id: 'card' }),
    findDeepKey: (v, k) => v[k], idempotencyKey: (a, b) => a+b,
    larkJson: async () => { sends++; throw Error("Feishu HTTP 400 code 99991400"); }
  });
  await assert.rejects(ManagedCard.open("c", "msg", {}, "base"), /99991400/);
  assert.equal(sends, 1);
});

test("direct and CLI writes require an idempotent operation or real message UUID to replay", async () => {
  for (const body of [new FormData(), { type: "card_json" }]) {
    for (const error of [true, false]) {
      let count = 0;
      const api = client(() => { count++; if (error) throw new Error("read ECONNRESET"); return new Response(null, { status: 503 }); });
      const result = await api.request("/upload", { method: "POST", body });
      assert.equal(result.code, 1);
      assert.equal(count, 1);
    }
  }
  const post = ["api", "POST", "/open-apis/im/v1/messages", "--data", "-"];
  assert.equal(canRetryLarkCall(post, { stdin: "{}" }), false);
  assert.equal(canRetryLarkCall(post, { stdin: JSON.stringify({ uuid: "same" }) }), true);
  assert.equal(canRetryLarkCall(["im", "images", "create"], {}), false);
  assert.equal(canRetryLarkCall(["api", "POST", "/open-apis/cardkit/v1/cards"], {}), false);
});
