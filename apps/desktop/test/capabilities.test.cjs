const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { inspectCapabilityHomes, listSkills, parseMcpServerIds, parseMcpServers } = require("../src/main/services/capabilities.cjs");
const { inspectClaudeCapabilities } = require("../src/main/services/claude-capabilities.cjs");

test("same MCP name retains each engine's own disabled state, status and private endpoint", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-engine-probe-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "config.toml"), '[mcp_servers.local]\ncommand="binary"\nenabled=false');
  assert.equal(parseMcpServers(fs.readFileSync(path.join(root, "config.toml"), "utf8"))[0].disabled, true);
  for (const [dir, local] of [
    ["claude-tools", { command: process.execPath }],
    ["antigravity-tools", { command: path.join(root, "does-not-exist") }],
  ]) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, ".mcp.json"), JSON.stringify({ mcpServers: {
      local, urlTool: { type: "http", url: "https://example.invalid/PRIVATE_FIXTURE/?key=OMIT_TEST" }
    } }));
  }
  const { probeMcpHealth } = require("../src/main/services/mcp-health.cjs");
  const report = await probeMcpHealth({ userHome: root, codexHome: root, dataRoot: root,
    fetchImpl: () => assert.fail("must stay offline") });
  const local = report.servers.find(x => x.name === "local");
  assert.equal(local.status, "error");
  assert.deepEqual(local.perEngine.map(x => [x.engine, x.status]),
    [["codex","disabled"],["claude","ok"],["antigravity","error"]]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_FIXTURE|OMIT_TEST/);
  assert.match(report.servers.find(s => s.name === "urlTool").detail, /未连接验证/);
});

test("parseMcpServerIds lists server headers without reading secret values", () => {
  const text = `
[model]
name = "example"

[mcp_servers.browser]
command = "node"

[mcp_servers."desktop-control"]
env = { TOKEN = "secret" }

[mcp_servers.browser.tools.status]
description = "nested tool metadata"
`;
  assert.deepEqual(parseMcpServerIds(text), ["browser", "desktop-control"]);
  const servers = parseMcpServers(text, "C:\\Users\\test\\.codex\\config.toml");
  assert.equal(servers.length, 2);
  assert.equal(servers[0].configSection, "[mcp_servers.browser]");
  assert.deepEqual(servers[1].envKeys, ["TOKEN"]);
  assert.equal(JSON.stringify(servers).includes("secret"), false);
});

test("listSkills follows valid directory symlinks and reports their real source", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-capabilities-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source", "writing");
  const skills = path.join(root, "skills");
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(skills, { recursive: true });
  fs.writeFileSync(path.join(source, "SKILL.md"), "# Writing\n", "utf8");
  const alias = path.join(skills, "writing");
  fs.symlinkSync(source, alias, process.platform === "win32" ? "junction" : "dir");

  assert.deepEqual(listSkills(skills), [{
    name: "writing",
    path: alias,
    realPath: fs.realpathSync(alias),
    sourceType: "symlink",
    skillFile: path.join(alias, "SKILL.md"),
  }]);
});

test("listSkills ignores broken symlinks and non-directories", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-capabilities-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "file"), "not a skill", "utf8");
  fs.symlinkSync(path.join(root, "missing"), path.join(root, "broken"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(listSkills(root), []);
});

test("inspectCapabilityHomes reports each shared Codex Home once", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-capability-homes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  fs.mkdirSync(first, { recursive: true });
  fs.mkdirSync(second, { recursive: true });
  const result = inspectCapabilityHomes([first, second, first]);
  assert.deepEqual(result.map((item) => item.codexHome), [first, second]);
});

test("inspectClaudeCapabilities exposes disabled MCP entries without counting them as active", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-claude-disabled-mcp-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = path.join(root, "claude-tools");
  fs.mkdirSync(tools, { recursive: true });
  fs.writeFileSync(path.join(tools, ".mcp.json"), JSON.stringify({ mcpServers: {
    active: { command: "node" },
    disabled: { command: "not-a-real-server", disabled: true },
  } }));
  const result = inspectClaudeCapabilities({ dataRoot: root, toolEngine: "claude", sourceCodexHome: root });
  assert.equal(result.activeMcpCount, 1);
  assert.deepEqual(result.mcpServers.map((item) => [item.name, item.disabled, item.configured]),
    [["active", false, true], ["disabled", true, false]]);
});
