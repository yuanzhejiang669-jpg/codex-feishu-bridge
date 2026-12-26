import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import vm from "node:vm";
import path from "node:path";

const code = readFileSync(new URL("../register-codex-feishu-bot.mjs", import.meta.url), "utf8");
const cut = (start, end) => code.slice(code.indexOf(start), end ? code.indexOf(end) : undefined);
const config = { profile: "target", appId: "new", appSecret: "dummy-input", brand: "feishu" };
function fixture(fail) {
  const records = new Map([["target", { app_id: "old", current: true }]]);
  const calls = [];
  async function runTool(_tool, args, options) {
    const [, action, a, b] = args;
    assert.ok(!args.includes(config.appSecret));
    calls.push(action);
    if (action === "list") {
      const rows = [...records].map(([name, record]) => ({ name, ...record }));
      return { stdout: fail === "empty" ? "" : "\uFEFF" + JSON.stringify(rows) };
    }
    if (action === "add") {
      assert.equal(options.input, config.appSecret);
      if (fail === "add") throw Error("not added");
      records.set(b, { appId: fail === "mismatch" ? "other" : config.appId });
    } else if (action === "rename") {
      if (fail === "rename" && a.startsWith("cfb-next-")) throw Error("not renamed");
      assert.ok(records.has(a) && !records.has(b));
      records.set(b, records.get(a));
      records.delete(a);
    } else if (action === "use") {
      assert.equal(a, "target");
    } else assert.fail(action);
  }
  const api = vm.runInNewContext(cut("async function assertProfileAvailable", "async function startBridge") +
    "\n({ assertProfileAvailable, installLarkProfile })", { runTool, randomUUID });
  return { ...api, records, calls };
}

test("registration does not remove an existing profile when consent or QR registration is absent", async () => {
  const t = fixture();
  await assert.rejects(t.assertProfileAvailable(null, "target", false), /already exists/);
  await t.assertProfileAvailable(null, "target", true);
  assert.deepEqual(t.calls, ["list", "list"]);
  await assert.rejects(fixture("empty").assertProfileAvailable(null, "target", true), /无法核对/);
});
for (const fail of ["add", "mismatch", "rename", "none"]) {
  test("staged replacement keeps the original profile on " + fail, async () => {
    const t = fixture(fail);
    const before = await t.assertProfileAvailable(null, "target", true);
    const change = t.installLarkProfile(null, config, before);
    if (fail === "none") {
      await change;
      assert.equal(t.records.get("target").appId, "new");
      assert.ok([...t.records.values()].some(p => p.app_id === "old"));
      assert.equal(t.calls.at(-1), "use");
    } else {
      await assert.rejects(change);
      assert.equal(t.records.get("target").app_id, "old");
    }
    assert.ok(!t.calls.includes("remove"));
  });
}
test("QR opener passes the original path through the environment", async () => {
  const target = "C:\\workspace name\\扫码 & (1).html";
  let invocation;
  const open = vm.runInNewContext(cut("async function openPath", "async function assertProfileAvailable") + "\nopenPath",
    { process: { platform: "win32", env: {} }, runRaw: async (...args) => { invocation = args; } });
  assert.equal(await open(target), true);
  assert.equal(invocation[2].env.CFB_QR_PATH, target);
  assert.ok(!invocation[1].join(" ").includes(target));
  assert.match(invocation[1].at(-1), /Start-Process -FilePath/);
});
test("launcher exit does not wait on descendant pipes or expose secret errors", async () => {
  let child;
  function spawn() {
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    return child;
  }
  const run = vm.runInNewContext(cut("function runRaw(") + "\nrunRaw", { ROOT: "", process, spawn, setTimeout, clearTimeout });
  const launch = run("launcher", [], { exitOnly: true, timeoutMs: 2000 });
  child.emit("exit", 0);
  assert.equal((await launch).stdout, "");
  assert.ok(child.stdout.destroyed && child.stderr.destroyed);
  const failed = run("launcher", [], { input: "synthetic-secret" });
  child.stderr.write("synthetic-secret");
  child.emit("close", 7);
  await assert.rejects(failed, err => err.message.includes("7") && !err.message.includes("synthetic-secret"));
});
test("readiness requires the intended entry, profile and verified lock owner", async () => {
  let owner = { pid: 12, status: "alive" };
  const lock = { pid: 12, larkProfile: "target", entryPath: path.resolve("codex-feishu-bridge.mjs") };
  const wait = vm.runInNewContext(cut("async function waitForBridgeRunning", "function instanceDataRoot") + "\nwaitForBridgeRunning",
    { ROOT: path.resolve("."), path, inspectBridgeState: () => owner, instanceDataRoot: () => "fake",
      fs: { readFileSync: () => JSON.stringify(lock) }, sleep: async () => {} });
  assert.equal(await wait("sample", 100, "target"), true);
  await assert.rejects(wait("sample", 100, "elsewhere"), /其他实例/);
  owner = { status: "unknown" };
  await assert.rejects(wait("sample", 0, "target"), /尚未确认/);
});
