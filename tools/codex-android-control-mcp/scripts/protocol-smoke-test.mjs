import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(SCRIPT_DIR, "..", "src", "server.mjs");

const child = spawn(process.execPath, [SERVER_PATH], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});

const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
const pending = new Map();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

let nextId = 1;
function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 10_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

try {
  const init = await rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "smoke", version: "1.0" }, capabilities: {} });
  assert.equal(init.result.serverInfo.name, "codex-android-control");

  const ping = await rpc("ping");
  assert.deepEqual(ping.result, {});

  const list = await rpc("tools/list");
  const names = (list.result.tools || []).map((t) => t.name);
  assert.equal(names.length, 16, `Expected 16 Android MCP tools, got ${names.length}`);
  for (const required of ["android_status", "android_pair", "android_connect", "android_snapshot", "android_act", "android_workflow"]) {
    assert.ok(names.includes(required), `Missing required tool: ${required}`);
  }

  const statusCall = await rpc("tools/call", { name: "android_status", arguments: {} });
  assert.equal(statusCall.result.isError, false);
  const parsed = JSON.parse(statusCall.result.content[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.guard_mode, "strict");

  console.log(JSON.stringify({ ok: true, tool_count: names.length, adb_available: parsed.adb.available }));
} finally {
  rl.close();
  child.kill();
}
