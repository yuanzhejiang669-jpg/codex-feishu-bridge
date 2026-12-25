import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { nativeMcpServers, checkNativeMcpOff } from "../src/antigravity/mcp.mjs";
import { processBinding } from "../src/runtime/native-identity.mjs";
import { withPendingPrompt } from "../src/runtime/native-prompts.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";
import { nativeRunOptions } from "../src/config/env.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-policy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("codex MCP off applies the effective cwd names to start/resume/fork without forwarding secrets", async () => {
  for (const disableMcp of [false, true]) {
    const client = new AppServerClient({ tool: { command: "test" }, disableMcp });
    const sent = [];
    client.write = ({ id, method, params }) => {
      sent.push({ method, params });
      client.handleMessage({ id, result: method === "config/read" ? { config: { mcp_servers: {
        [params.cwd]: { command: "sensitive", headers: { token: "private" } },
        second: { enabled: false },
      } } } : { thread: { id: "new-id" } } });
    };
    for (const method of ["thread/start", "thread/fork", "thread/resume"]) {
      const cwd = method.split("/")[1];
      const config = { features: { multi_agent: true }, ...(!disableMcp && { mcp_servers: {} }) };
      await client.request(method, { cwd, config });
      assert.equal(sent.at(-2).method, "config/read");
      assert.deepEqual(sent.at(-1), { method, params: { cwd, config: {
        features: { multi_agent: true }, mcp_servers: { [cwd]: { enabled: false }, second: { enabled: false } },
      } } });
    }
    assert.doesNotMatch(JSON.stringify(sent), /private|sensitive/);
    if (!disableMcp) {
      await client.request("thread/start", { config: null });
      assert.equal(sent.length, 7);
      assert.equal(sent.at(-1).params.config, null);
    }
    client.write = ({ id, method }) => {
      assert.equal(method, "config/read");
      client.handleMessage({ id, result: {} });
    };
    await assert.rejects(client.request("thread/start", { config: { mcp_servers: {} } }), { code: "NATIVE_MCP_POLICY" });
  }
});

test("ACP host passes explicit tools only, never duplicates native names or imports foreign project commands", t => {
  const root = fixture(t);
  const config = { antigravityMcpConfig: path.join(root, "tools.json"), antigravityHome: root, workspace: root };
  const opts = { geminiDir: root, cwd: root };
  const write = (p, mcpServers) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ mcpServers }));
  };
  write(path.join(root, ".mcp.json"), { foreign: { command: "untrusted", args: ["$\x7bSECRET}"] } });
  write(config.antigravityMcpConfig, { allowed: { command: "host" }, duplicate: { command: "host" }, disabled: { enabled: false, command: "off" } });
  const project = path.join(root, ".agents", "mcp_config.json");
  write(project, { duplicate: { command: "native" } });
  assert.deepEqual(nativeMcpServers(config, null, {}).map(t => t.name), ["allowed"]);
  assert.deepEqual(nativeMcpServers({ ...config, disableMcp: true }), []);
  assert.throws(() => checkNativeMcpOff(opts), { code: "NATIVE_MCP_POLICY" });
  write(project, { duplicate: { disabled: true, command: "native" } });
  checkNativeMcpOff(opts);
  write(config.antigravityMcpConfig, { limited: { command: "host", disabledTools: ["write"] } });
  assert.throws(() => nativeMcpServers(config), { code: "NATIVE_MCP_POLICY" });
  assert.equal(classifyCodexFailure({ code: "NATIVE_MCP_POLICY" }).kind, "mcp_policy");
});

test("time budget is a user choice for ACP. Expiry cancels once and clears pending requests", async () => {
  assert.equal(nativeRunOptions({}).codexIdleTimeoutMs, 0);
  assert.equal(nativeRunOptions({}).maxConcurrent, Infinity);
  for (const value of ["0", "off", "FALSE", "no"]) assert.equal(nativeRunOptions({ CODEX_FEISHU_DISABLE_MCP: value }).disableMcp, false);
  for (const value of ["1", "on", "YES", "true"]) assert.equal(nativeRunOptions({ CODEX_FEISHU_DISABLE_MCP: value }).disableMcp, true);
  assert.throws(() => nativeRunOptions({ CODEX_FEISHU_DISABLE_MCP: "unknown" }), /DISABLE_MCP/);
  assert.throws(() => nativeRunOptions({ CODEX_FEISHU_MAX_CONCURRENT: "-1" }), /MAX_CONCURRENT/);
  const opts = nativeRunOptions({ CODEX_FEISHU_CODEX_TIMEOUT_MS: "40", CODEX_FEISHU_MAX_CONCURRENT: "3" });
  assert.equal(opts.maxConcurrent, 3);
  assert.equal(opts.codexTimeoutMs, 40);
  const calls = [];
  const client = new AntigravityAcpClient({ totalTimeoutMs: opts.codexTimeoutMs });
  client.sessionId = "native";
  client.write = msg => calls.push(msg.method);
  await Promise.all([assert.rejects(client.prompt([{ type: "text", text: "x" }]), { code: "ANTIGRAVITY_TOTAL_TIMEOUT" }), wait(60)]);
  assert.equal(client.pending.size, 0);
  assert.deepEqual(calls, ["session/prompt", "session/cancel"]);
  assert.equal(client.turnActive, false);
});

test("runtime bindings rotate on credential or file change, even for identical path and equal byte count", t => {
  const f = path.join(fixture(t), "settings.json");
  const key = () => processBinding(["fake value"], [f]);
  const empty = key();
  fs.writeFileSync(f, "1");
  const first = key();
  assert.equal(first, key());
  assert.notEqual(first, empty);
  assert.notEqual(first, processBinding(["different value"], [f]));
  fs.writeFileSync(f, "2");
  fs.utimesSync(f, new Date(0), new Date(0));
  assert.notEqual(key(), first);
  assert.doesNotMatch(key(), /fake/);
});

test("operator typos never silently remove a timeout, a transfer cap or select a different engine mode", () => {
  for (const name of ["MAX_FILE_ATTACHMENT_BYTES", "MAX_FILE_DELIVERY_BYTES", "MAX_MEDIA_ATTACHMENT_BYTES",
    "MAX_INLINE_VISION_IMAGES", "MAX_SINGLE_VISION_IMAGE_BYTES", "MAX_TOTAL_VISION_IMAGE_BYTES",
    "MAX_PENDING_ATTACHMENTS", "CLAUDE_MAX_LINE_BYTES", "APP_SERVER_MAX_LINE_BYTES", "ANTIGRAVITY_MAX_LINE_BYTES"]) {
    const key = "CODEX_FEISHU_" + name;
    for (const value of ["12.5","unavailable","-8","200MB"]) assert.throws(() => nativeRunOptions({ [key]: value }), new RegExp(key));
    assert.doesNotThrow(() => nativeRunOptions({ [key]: "0" }));
  }
  const config = nativeRunOptions({ CODEX_FEISHU_MAX_FILE_ATTACHMENT_BYTES: "15", CODEX_FEISHU_MAX_FILE_DELIVERY_BYTES: "18",
    CODEX_FEISHU_CODEX_TIMEOUT_MS: "1.5h", CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS: "off" });
  assert.deepEqual([config.maxFileAttachmentBytes,config.maxFileDeliveryBytes,config.codexTimeoutMs,config.codexIdleTimeoutMs], [15,18,5400000,0]);
  assert.throws(() => nativeRunOptions({ CODEX_FEISHU_RUN_MODE: "some-other" }), /RUN_MODE/);
  assert.throws(() => nativeRunOptions({ CODEX_FEISHU_CLAUDE_UPSTREAM_TIMEOUT_MS: "10min" }), /TIMEOUT_MS/);
});

test("two prompts retain separate wait states across delivery errors, completion and card failure", async () => {
  const state = {}, a = Promise.withResolvers(), b = Promise.withResolvers();
  const show = () => { throw new Error("display only"); };
  const p = withPendingPrompt(state, show, () => a.promise);
  const q = withPendingPrompt(state, show, () => b.promise);
  assert.equal(state.pendingNativePrompts, 2);
  b.resolve(true);
  assert.equal(await q, true);
  assert.equal(state.pendingNativePrompts, 1);
  a.reject(new Error("delivery failed"));
  await assert.rejects(p, /delivery failed/);
  assert.equal(state.pendingNativePrompts, 0);
});
