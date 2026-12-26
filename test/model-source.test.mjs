import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  applyModelSourceSwitch,
  clearSessionOverrides,
  createLoginManager,
  discoverCodexHomes,
  inspectCodexHome,
  inspectLogin,
  inspectSessionOverrides,
  parseLoginState,
  previewModelSourceSwitch,
  restoreModelSourceSwitch,
  restoreSessionOverrides,
} = require("../src/codex/model-source.cjs");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-model-source-"));
  const globalHome = path.join(root, ".codex");
  const homesRoot = path.join(root, "codex-homes");
  const writing = path.join(homesRoot, "writing");
  const drawing = path.join(homesRoot, "drawing");
  fs.mkdirSync(globalHome, { recursive: true });
  fs.mkdirSync(writing, { recursive: true });
  fs.mkdirSync(drawing, { recursive: true });
  fs.writeFileSync(path.join(writing, "config.toml"), [
    'model = "gpt-test"',
    'model_provider = "deepseek" # keep comment',
    "",
    "[model_providers.deepseek]",
    'name = "DeepSeek"',
    'base_url = "https://example.test/v1"',
    'wire_api = "responses"',
    'env_key = "DEEPSEEK_API_KEY"',
    "",
    "[mcp_servers.example]",
    'name = "Must not replace provider name"',
    'command = "node"',
    "",
  ].join("\n"), "utf8");
  return { root, globalHome, homesRoot, writing, drawing };
}

test("discovers future Codex Homes and deduplicates Bot bindings", () => {
  const value = fixture();
  try {
    const homes = discoverCodexHomes({
      globalHome: value.globalHome,
      roots: [value.homesRoot],
      bindings: [
        { codexHome: value.writing, source: "script", bot: { name: "writer-1", owner: "script" } },
        { codexHome: value.writing, source: "script", bot: { name: "writer-1", owner: "script" } },
      ],
    });
    // Node's non-native realpath can retain a Windows 8.3 temp prefix.
    const writingHome = fs.realpathSync.native(value.writing);
    const drawingHome = fs.realpathSync.native(value.drawing);
    assert.equal(homes.length, 3);
    assert.equal(homes.find((item) => item.codexHome === writingHome).bots.length, 1);
    assert.ok(homes.some((item) => item.codexHome === drawingHome));
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("switches between any discovered third-party Provider and built-in OpenAI without rewriting other sections", () => {
  const value = fixture();
  try {
    const options = { envValue: (name) => name === "DEEPSEEK_API_KEY" ? "available" : "" };
    const before = fs.readFileSync(path.join(value.writing, "config.toml"), "utf8");
    const preview = previewModelSourceSwitch(value.writing, "openai", options);
    assert.equal(preview.currentProvider, "deepseek");
    assert.equal(preview.providers[0].name, "DeepSeek");
    assert.equal(preview.targetKind, "openai");
    const applied = applyModelSourceSwitch(value.writing, "openai", options);
    const switched = fs.readFileSync(applied.configPath, "utf8");
    assert.match(switched, /^model_provider = "openai"$/m);
    assert.match(switched, /\[model_providers\.deepseek\]/);
    assert.match(switched, /\[mcp_servers\.example\]/);
    assert.equal(inspectCodexHome(value.writing, options).sourceKind, "openai");
    assert.equal(restoreModelSourceSwitch(applied), true);
    assert.equal(fs.readFileSync(applied.configPath, "utf8"), before);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("rejects missing Providers or unavailable third-party credentials", () => {
  const value = fixture();
  try {
    assert.throws(() => previewModelSourceSwitch(value.writing, "missing"), /不存在/);
    assert.throws(() => previewModelSourceSwitch(value.writing, "deepseek", { envValue: () => "" }), /DEEPSEEK_API_KEY/);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("parses official Codex login status without exposing credentials", () => {
  assert.equal(parseLoginState("Logged in using ChatGPT", true), "signed-in");
  assert.equal(parseLoginState("Not logged in", false), "signed-out");
  assert.equal(parseLoginState("unexpected", false), "unknown");
});

test("login inspection degrades when the Codex process cannot be spawned", async () => {
  const value = fixture();
  const codexPath = path.join(value.root, "codex.exe");
  fs.writeFileSync(codexPath, "", "utf8");
  try {
    const result = await inspectLogin(codexPath, value.writing, {
      execFile: () => {
        const error = new Error("spawn EPERM");
        error.code = "EPERM";
        throw error;
      },
    });
    assert.equal(result.state, "unknown");
    assert.equal(typeof result.summary, "string");
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("clears and restores persisted Provider session overrides transactionally", () => {
  const value = fixture();
  const sessionPath = path.join(value.root, "sessions.json");
  const original = `${JSON.stringify({ chats: { chat: { sessions: [
    { id: "one", providerOverride: "deepseek", providerBundleOverride: "m2c-deepseek" },
    { id: "two", providerOverride: "", providerBundleOverride: "" },
  ] } } }, null, 2)}\n`;
  fs.writeFileSync(sessionPath, original, "utf8");
  try {
    assert.equal(inspectSessionOverrides([sessionPath]).overrideCount, 1);
    const result = clearSessionOverrides([sessionPath]);
    assert.equal(result.changed, 1);
    assert.equal(inspectSessionOverrides([sessionPath]).overrideCount, 0);
    restoreSessionOverrides(result);
    assert.equal(fs.readFileSync(sessionPath, "utf8"), original);
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("starts official login with the exact Codex Home and never handles token data", () => {
  const value = fixture();
  const codexPath = path.join(value.root, "codex.exe");
  fs.writeFileSync(codexPath, "", "utf8");
  let invocation = null;
  const child = new EventEmitter();
  child.pid = 321;
  child.unref = () => {};
  const manager = createLoginManager({
    spawn: (command, args, options) => {
      invocation = { command, args, options };
      return child;
    },
  });
  try {
    const job = manager.start(codexPath, value.writing);
    assert.equal(job.status, "running");
    assert.ok(job.warningAt);
    assert.ok(job.expiresAt);
    assert.equal(invocation.command, codexPath);
    assert.deepEqual(invocation.args, ["login"]);
    assert.equal(invocation.options.env.CODEX_HOME, fs.realpathSync.native(value.writing));
    assert.equal(fs.statSync(invocation.options.env.CODEX_HOME).ino, fs.statSync(value.writing).ino);
    assert.equal(JSON.stringify(job).includes("token"), false);
    child.emit("exit", 0);
    assert.equal(manager.get(value.writing).status, "completed");
  } finally {
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("restarting official login terminates the stale process and starts a fresh timeout", async () => {
  const value = fixture();
  const codexPath = path.join(value.root, "codex.exe");
  fs.writeFileSync(codexPath, "", "utf8");
  const children = [];
  const manager = createLoginManager({
    timeoutMs: 25,
    warningMs: 10,
    spawn: () => {
      const child = new EventEmitter();
      child.pid = 400 + children.length;
      child.killed = false;
      child.kill = () => { child.killed = true; };
      child.unref = () => {};
      children.push(child);
      return child;
    },
  });
  try {
    const first = manager.start(codexPath, value.writing);
    const second = manager.start(codexPath, value.writing);
    assert.equal(children.length, 2);
    assert.equal(children[0].killed, true);
    assert.notEqual(first.processId, second.processId);
    assert.equal(second.status, "running");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(manager.get(value.writing).status, "timed-out");
    assert.equal(children[1].killed, true);
  } finally {
    manager.stop(value.writing);
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

test("P3-26 quoted provider tables and keys retain TOML meaning and invalid input cannot masquerade as official", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-source-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "config.toml");
  fs.writeFileSync(file, '"model_provider" = "test.v2"\n[model_providers."test.v2"]\nname = "Quoted"\n[other]\nmodel = "nested"\n');
  const state = inspectCodexHome(home);
  assert.equal(state.currentProvider, "test.v2");
  assert.equal(state.currentModel, "");
  assert.equal(state.providers[0].name, "Quoted");
  applyModelSourceSwitch(home, "openai");
  assert.equal(inspectCodexHome(home).currentProvider, "openai");
  assert.match(fs.readFileSync(file, "utf8"), /model = "nested"/);
  fs.writeFileSync(file, "[broken");
  assert.equal(inspectCodexHome(home).sourceKind, "unknown");
  assert.throws(() => applyModelSourceSwitch(home, "openai"), /无法解析/);
  assert.equal(fs.readFileSync(file, "utf8"), "[broken");
});
