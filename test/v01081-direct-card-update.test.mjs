import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDirectApi } from "../src/feishu/direct-api.mjs";
import { createLarkClient } from "../src/feishu/lark-cli.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { attachmentCard, waitingCard } from "../src/feishu/cards/task-controls.mjs";

const owner = { chat_id: "oc_test", chat_type: "p2p", sender_id: "ou_test", message_id: "om_from_owner" };
const route = "/open-apis/im/v1/messages/om_card_A-1";
const args = ["api", "PATCH", route, "--as", "bot"];
const data = { content: JSON.stringify(attachmentCard(owner, "a".repeat(16), "ordinary", [
  { id: "b".repeat(16), state: "ready", file: { fileName: '报告 "A".pdf' } },
], 0, "1".repeat(16))) };

function fixture(options = {}) {
  const seen = { writes: [], authentication: 0, cli: [] };
  const token = randomUUID();
  const directApi = options.noDirect ? null : createDirectApi({
    appId: randomUUID(), appSecret: randomUUID(), brand: options.brand, delay: async () => {},
    async fetchImpl(url, init) {
      const address = new URL(url);
      if (address.pathname.endsWith("/tenant_access_token/internal")) {
        seen.authentication++;
        if (options.noToken) throw Error("injected connection failure");
        return Response.json({ code: 0, tenant_access_token: token, expire: 7200 });
      }
      assert.equal(init.headers.Authorization, "Bearer " + token);
      const write = { host: address.hostname, path: address.pathname, method: init.method, body: JSON.parse(init.body) };
      seen.writes.push(write);
      return options.emit?.(write, seen.writes.length) || Response.json({ code: 0, data: { message_id: "om_card_A-1" } });
    },
  });
  const client = createLarkClient({ directApi, larkCli: "fixture", dataFileThreshold: 32000, delay: async () => {},
    async runTool(_, argv) {
      seen.cli.push(argv);
      return { code: 0, stdout: JSON.stringify({ ok: true, data: { message_id: "om_cli" } }), stderr: "" };
    } });
  return { client, seen, patch: () => client.larkJsonWithData(args, data, { attempts: 1, timeoutMs: 8000 }) };
}

for (const brand of ["feishu", "lark"]) {
  test(brand + " H81-01 a card update uses the bot transport, preserves JSON and shares authentication", async () => {
    const { patch, seen } = fixture({ brand });
    await Promise.all([patch(), patch()]);
    assert.equal(seen.cli.length, 0);
    assert.equal(seen.authentication, 1);
    assert.equal(seen.writes.length, 2);
    for (const w of seen.writes) assert.deepEqual(w, {
      host: brand === "feishu" ? "open.feishu.cn" : "open.larksuite.com",
      path: route, method: "PATCH", body: data,
    });
  });
}

test("H81-01 real private side card creation and completion use the same message with no subprocess", async t => {
  const { client, seen } = fixture();
  const session = { id: "12345678", engine: "codex", messages: [] };
  const tasks = createTaskInteractions({ ...client, CONFIG: { engine: "codex", features: { cardButtons: true } },
    activeCodexJobs: new Map(), isOwnerDm: () => true, getSession: () => session, effectiveSessionSettings: () => ({}),
    askSide: async () => "插问回答", sendMarkdown: async () => assert.fail("unexpected fallback"),
    sendText: async () => assert.fail("unexpected notice") });
  t.after(() => tasks.dispose());
  await tasks.handleCommand(owner, { name: "/btw", rest: "只问一次" });
  assert.equal(seen.cli.length, 0);
  assert.equal(seen.authentication, 1);
  assert.deepEqual(seen.writes.map(w => w.method), ["POST", "PATCH"]);
  assert.equal(seen.writes[1].path, route);
  assert.match(seen.writes[1].body.content, /插问回答/);
});

test("H81-01 fallback before dispatch, absent credentials, other identities and raw options keep CLI semantics", async () => {
  for (const config of [{ noDirect: true }, { noToken: true }]) {
    const { patch, seen } = fixture(config);
    await patch();
    assert.equal(seen.writes.length, 0);
    assert.equal(seen.cli.length, 1);
    assert.deepEqual(JSON.parse(seen.cli[0].at(-1)), data);
  }
  const { client, seen } = fixture();
  for (const argv of [
    [...args, "--dry-run"], ["api", "PATCH", route, "--as", "user"],
    ["api", "PATCH", route + "/reply", "--as", "bot"],
    ["api", "PATCH", "/open-apis/im/v1/messages/other", "--as", "bot"],
    ["api", "PATCH", route + "?extra=1", "--as", "bot"],
  ]) await client.larkJsonWithData(argv, data);
  await client.larkJsonWithData(args, { content: "{}", extra: 1 });
  await client.larkJson([...args, "--data", "@dry-run-data.json"]);
  assert.equal(seen.writes.length + seen.authentication, 0);
  assert.equal(seen.cli.length, 7);
});

test("H81-01 an uncertain write is never resent by CLI, rejected tokens refresh only once", async () => {
  const broken = fixture({ emit: () => { throw Error("after send"); } });
  await assert.rejects(broken.patch(), /outcome unknown/);
  assert.equal(broken.seen.writes.length, 1);
  assert.equal(broken.seen.cli.length, 0);
  const denied = fixture({ emit: () => Response.json({ code: 99991663 }, { status: 401 }) });
  await assert.rejects(denied.patch(), /401/);
  assert.equal(denied.seen.authentication, 2);
  assert.equal(denied.seen.writes.length, 2);
  assert.equal(denied.seen.cli.length, 0);
  const throttled = fixture({ emit: () => Response.json({ code: 99991400 }, { status: 429 }) });
  await assert.rejects(throttled.patch(), /429/);
  assert.equal(throttled.seen.writes.length, 1);
  assert.equal(throttled.seen.cli.length, 0);
});

test("H81-01 progress, multilingual text and a long card stay structured even above the CLI file threshold", async () => {
  const { client, seen } = fixture();
  const status = waitingCard(owner, "a".repeat(16), "正在规划", { field: "正在核对附件", note: "Codex · 已用 2 秒" });
  const final = { ...status, body: { elements: [{ tag: "markdown", content: '年度汇报 "🔎"\\\n'.repeat(880) }] } };
  const body = { content: JSON.stringify(final) };
  assert.ok(Buffer.byteLength(body.content) > 8000 && Buffer.byteLength(body.content) < 28000);
  await client.larkJsonWithData(args, { content: JSON.stringify(status) });
  await client.larkJsonWithData(args, body);
  assert.equal(seen.cli.length, 0);
  assert.deepEqual(JSON.parse(seen.writes[0].body.content), status);
  assert.deepEqual(JSON.parse(seen.writes[1].body.content), final);
});
