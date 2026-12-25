#!/usr/bin/env node
// Offline upgrade check only. No user turns, no account selection, no project
// MCP configuration. A difference requests review, never blocks CLI routing.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolveDefaultTools } from "../src/config/env.mjs";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";

export const baseline = { codex: "0.179.0", claude: "2.1.355", antigravity: "1.6.3" };
const methods = {
  ClientRequest: ["thread/start", "thread/resume", "thread/fork", "thread/compact/start", "turn/start", "turn/steer", "turn/interrupt", "model/list",
    "review/start", "thread/turns/list", "collaborationMode/list"],
  ServerRequest: ["item/tool/requestUserInput", "item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval", "mcpServer/elicitation/request"],
  ServerNotification: ["item/started", "item/completed", "item/agentMessage/delta", "turn/started", "turn/completed", "error"],
};
const missing = (names, required) => required.filter(key => !names.includes(key));

export function codexShape(read) {
  const changes = [];
  for (const [group, names] of Object.entries(methods)) {
    const got = read(group).oneOf.flatMap(d => d.properties.method.enum);
    changes.push(...missing(got, names));
  }
  const inputs = {};
  for (const kind of ["Start", "Steer"]) {
    const schema = read("v2/Turn" + kind + "Params");
    const actual = schema.definitions.UserInput.oneOf.flatMap(d => d.properties.type.enum).sort();
    inputs[kind] = actual;
    if (actual.join(",") !== "audio,image,localAudio,localImage,mention,skill,text") changes.push(kind + ".UserInput");
    if (kind === "Start") {
      const { ReasoningEffort, ModeKind, Settings } = schema.definitions;
      if (!ModeKind?.enum?.includes("default")) changes.push("collaborationMode.default");
      if (ReasoningEffort?.type !== "string") changes.push("ReasoningEffort");
      if (!schema.properties.collaborationMode || !ModeKind?.enum?.includes("plan") ||
          !Settings?.properties?.developer_instructions?.type?.includes("null")) changes.push("collaborationMode.plan");
    }
    if (kind === "Steer" && !schema.properties.expectedTurnId) changes.push("expectedTurnId");
  }
  const page = read("v2/ThreadTurnsListParams");
  if (!page.properties?.itemsView || !page.definitions?.TurnItemsView?.oneOf?.some(item => item.enum?.includes("notLoaded"))) {
    changes.push("thread/turns/list.notLoaded");
  }
  const items = read("v2/ItemCompletedNotification").definitions?.ThreadItem?.oneOf;
  if (!items?.some(item => item.properties?.type?.enum?.includes("plan") && item.properties?.text)) changes.push("item/completed.plan");
  return { inputs, changes };
}

export function acpShape(init) {
  const caps = init.agentCapabilities || init.agent_capabilities || {};
  const p = caps.promptCapabilities || caps.prompt_capabilities || {};
  const s = caps.sessionCapabilities || caps.session_capabilities || {};
  const prompts = Object.keys(p).filter(key => p[key] === true).sort();
  const sessions = Object.keys(s).filter(key => s[key] && typeof s[key] === "object").sort();
  const changes = missing(sessions, ["fork", "resume", "load"]);
  if (prompts.join(",") !== "audio,embeddedContext,image") changes.push("promptCapabilities");
  if (init.protocolVersion !== 1) changes.push("protocolVersion");
  return { prompts, sessions, changes, optional: { systemPromptAppend: caps._meta?.antigravity?.systemPrompt?.append === true } };
}

export function claudeShape(help, response) {
  const flags = ["--input-format", "--output-format", "stream-json", "--permission-mode", "--permission-prompt-tool",
    "--effort", "--resume", "--replay-user-messages", "--include-partial-messages", "--no-session-persistence", "--fork-session", "--strict-mcp-config", "--tools"];
  const changes = flags.filter(f => !help.includes(f));
  const modes = help.split("--permission-mode")[1]?.split(/\n\s*--/)[0] || "";
  if (!/\bplan\b/.test(modes)) changes.push("permission-mode.plan");
  if (!/\bmanual\b/.test(modes)) changes.push("permission-mode.manual");
  if (typeof response?.response?.current_permission_mode !== "string") changes.push("initialize.current_permission_mode");
  if (response?.subtype !== "success" || !Array.isArray(response.response?.models)) changes.push("initialize.models");
  return { initialize: response?.subtype === "success", changes };
}

async function audit() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-native-"));
  const env = { NO_PROXY: "localhost,127.0.0.1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "ProgramFiles", "SystemDrive", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const report = { date: new Date().toISOString(), scope: "CLI interfaces, no model turns", checks: {} };
  try {
    for (const key of ["HOME", "USERPROFILE", "TMP", "TEMP", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
      env[key] = path.join(root, key);
      fs.mkdirSync(env[key]);
    }
    for (const [id, expected] of Object.entries(baseline)) {
      const entry = report.checks[id] = { expected, changes: [] };
      try {
        const bin = process.env[id.toUpperCase() + "_CLI_BIN"];
        const tool = bin ? { command: bin } : id === "codex" ? resolveDefaultTools().codexCli : { command: id === "claude" ? "claude" : "agy" };
        const run = (args, input = "") => {
          const r = spawnSync(tool.command, [...(tool.argsPrefix || []), ...args], { input, encoding: "utf8",
            env, cwd: root, timeout: 30000, windowsHide: true });
          if (r.error || r.status !== 0) throw Object.assign(new Error(), { code: r.error?.code || "CLI_EXIT_" + r.status });
          return r.stdout;
        };
        entry.actual = run(["--version"]).match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0] || "unknown";
        if (id === "codex") {
          const out = path.join(root, "schema");
          run(["app-server", "generate-json-schema", "--experimental", "--out", out]);
          Object.assign(entry, codexShape(key => JSON.parse(fs.readFileSync(path.join(out, key + ".json"), "utf8"))));
        } else if (id === "claude") {
          const help = run(["--help"]);
          const reply = run(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--permission-prompt-tool", "stdio", "--no-session-persistence", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'],
          JSON.stringify({ type: "control_request", request_id: "audit", request: { subtype: "initialize" } }) + "\n");
          const init = reply.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
            .find(m => m.type === "control_response" && m.response.request_id === "audit");
          Object.assign(entry, claudeShape(help, init?.response));
        } else {
          const client = new AntigravityAcpClient({ command: tool.command, cwd: root, geminiDir: path.join(root, "gemini"),
            environment: env, provider: { mode: "official", accountId: "current" }, logFile: path.join(root, "cli.log"), requestTimeoutMs: 15000 });
          try { Object.assign(entry, acpShape(await client.initialize())); }
          finally { await client.close(); }
        }
        if (entry.actual !== expected) entry.changes.push("version");
      } catch (err) {
        entry.changes.push("unverified");
        entry.error = /^[A-Z0-9_]+$/.test(err?.code || "") ? err.code : "SHAPE_OR_PROBE_ERROR";
      }
      if (entry.changes.length) process.exitCode = 1;
    }
  } finally {
    if (process.argv.includes("--list-temp")) report.temporary = fs.readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name));
    fs.rmSync(root, { recursive: true, maxRetries: 3, force: true });
  }
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await audit();
