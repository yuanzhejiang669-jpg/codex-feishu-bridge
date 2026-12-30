#!/usr/bin/env node
// Opt-in local comparison. A is hand-built CLI input. B uses the production
// attachment builders. Share the transport and an empty synthetic workspace.
// Neither a real account nor Feishu nor a model is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as zlib from "node:zlib";
import { antigravityContent, AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { bindOwnerUpload } from "../src/attachments/native-upload.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { ClaudeCliClient } from "../src/claude/cli-client.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { codexAudioOptions } from "../src/codex/audio-input.mjs";
import { resolveDefaultTools } from "../src/config/env.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";

import { environment, fixtures, png, reply } from "./native-smoke-fixtures.mjs";

const texts = ["  CHECK_MAIN_中文 🌐\n  line two \r\n", "  CHECK_STEER_追加\n\tend  "];
const protocol = createAppServerProtocol({ config: {}, applySessionTurnOverrides: p => p,
  attachmentPromptBlock: createAttachmentManager().attachmentPromptBlock });

async function probe(root, cwd, engine, direct, planning = false) {
  const model = fixtures[engine];
  const env = environment(path.join(root, engine, planning ? "plan" : "steer", direct ? "a" : "b"));
  const token = randomUUID();
  const bin = process.env[engine.toUpperCase() + "_CLI_BIN"];
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  const result = { sent: [], extraCharacters: [], media: [], tools: [], mainRequests: 0, auxiliaryRequests: 0 };
  let client, threadId, turnId;
  const server = createServer(async (req, res) => {
    try {
      const route = req.url.split("?")[0];
      if (!/\/responses$|\/messages$|:streamGenerateContent$/.test(route)) return res.writeHead(404).end("{}");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const uncompress = { gzip: zlib.gunzipSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync }[req.headers["content-encoding"]];
      const raw = Buffer.concat(chunks);
      const body = JSON.parse((uncompress ? uncompress(raw) : raw).toString("utf8"));
      const items = JSON.stringify(body.input ?? body.messages ?? body.contents ?? []);
      if (items.includes("CHECK_MAIN") && (engine !== "antigravity" || route.includes(model))) {
        result.mainRequests++;
        result.media.push(items.split(png).length - 1);
        if (engine === "codex") {
          (result.imagePaths ??= []).push([..."ABCD"].map(id => items.split("01-图 " + id + ".png").length - 1));
        }
        result.tools.push(Boolean(body.tools?.length || items.includes('"additional_tools"')));
        if (items.includes("CHECK_STEER")) result.steer = true;
        if (planning) result.planMarker = /plan.mode|planning.mode|plan_mode/i.test(JSON.stringify(body));
        if (!planning && result.mainRequests === 1) {
          first.resolve();
          await release.promise;
        }
      } else result.auxiliaryRequests++;
      if (!res.destroyed) reply(res, route, body.model || model);
    } catch { res.destroy(); }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const codex = engine === "codex", agy = engine === "antigravity";
  async function payload(index) {
    const original = texts[index];
    const text = original;
    assert.equal(text, original);
    const attachments = (index ? ["D"] : ["A", "B", "C"]).map(suffix => {
      const messageId = "om_probe_" + suffix;
      const fileName = "01-图 " + suffix + ".png";
      const file = path.join(cwd, "2026-01-01", messageId, fileName);
      return bindOwnerUpload({ path: file, type: "image", fileName, messageId }, cwd);
    });
    let items;
    if (direct) {
      items = [{ type: "text", text }, ...attachments.map(({ path }) => codex ? { type: "localImage", path }
        : agy ? { type: "image", mimeType: "image/png", data: png }
        : { type: "image", source: { type: "base64", media_type: "image/png", data: png } })];
    } else if (codex) {
      const options = await codexAudioOptions(client, model, attachments, threadId);
      items = index ? protocol.steerParams(threadId, turnId, { attachments }, text, options).input
        : protocol.turnParams(threadId, { attachments }, text, {}, options).input;
    } else if (agy) {
      items = antigravityContent(text, attachments, { promptCapabilities: client.runtime.agentCapabilities.promptCapabilities,
        version: client.runtime.agentInfo?.version });
      if (["1.6.3", "1.6.4", "1.6.6"].includes(client.runtime.agentInfo?.version)) {
        assert.equal(items[0].text, text);
        assert.deepEqual(JSON.parse(items.at(-1).text).attachmentPaths, attachments.map(a => a.path));
      }
    } else items = claudeContent(text, attachments);
    const allText = items.filter(i => i.type === "text").map(i => i.text).join("\n");
    result.sent.push(items.filter(i => ["image", "localImage"].includes(i.type)).length);
    result.extraCharacters.push(allText.length - text.length);
    assert.equal(items[0]?.text, original);
    const metadata = items.slice(1).filter(item => item.type === "text").map(item => item.text);
    if (direct || codex) assert.deepEqual(metadata, []);
    else if (agy) assert.deepEqual(metadata, [JSON.stringify({ attachmentPaths: attachments.map(file => file.path) })]);
    else assert.deepEqual(metadata, ["[附件信息]\n" + JSON.stringify(attachments.map(({ path }) => ({ path })))]);
    assert.ok(!allText.includes(texts[1 - index]));
    assert.doesNotMatch(allText, /不要调用工具|只读模式|You are a temporary|Never use tools/);
    if (codex) assert.equal(allText, text);
    return items;
  }

  async function openCodex() {
    client = new AppServerClient({ tool: bin ? { command: bin } : resolveDefaultTools().codexCli, codexHome: env.CODEX_HOME,
      workspace: cwd, cwd, spawnProcess: (cmd, args, opts) => spawn(cmd, args, { ...opts, env }) }).start();
    client.denyServerRequests = true;
    await client.request("initialize", { clientInfo: { name: "cfb-probe", version: "1" }, capabilities: { experimentalApi: true } });
    client.notify("initialized");
  }

  async function perform() {
    if (codex) {
      fs.writeFileSync(path.join(env.CODEX_HOME, "config.toml"),
        ['model_provider="fixture"', 'check_for_update_on_startup=false', 'web_search="disabled"',
          '[model_providers.fixture]', 'name="fixture"', 'base_url="' + baseUrl + '/v1"', 'wire_api="responses"',
          'requires_openai_auth=false', 'supports_websockets=false', 'request_max_retries=0'].join("\n"));
      await openCodex();
      if (planning) {
        const available = (await client.request("collaborationMode/list", {})).data;
        assert.ok(available.some(item => (item.mode || item.name) === "plan"));
      }
      const started = await client.request("thread/start", { cwd, modelProvider: "fixture", model,
        approvalPolicy: "on-request", sandbox: "read-only" });
      threadId = started.thread.id;
      assert.equal(started.sandbox?.type, "readOnly");
      assert.equal(started.approvalPolicy, "on-request");
    } else if (agy) {
      client = new AntigravityAcpClient({ command: bin || "agy", cwd, geminiDir: env.GEMINI_CLI_HOME,
        logFile: path.join(env.HOME, "local.log"), environment: env, onPermission: async () => false,
        provider: { id: "testprobe", name: "local", mode: "gemini-api", apiKey: token, baseUrl } });
      threadId = (await client.openSession({ model, mode: planning ? "plan" : "default" })).sessionId;
    } else {
      client = new ClaudeCliClient({ command: bin || "claude", cwd, home: env.CLAUDE_CONFIG_DIR, environment: env,
        provider: { apiKey: token, baseUrl, auth: "x-api-key", model }, model, permissionMode: planning ? "plan" : "manual", persistSession: false,
        onEvent: e => { if (planning && e.type === "initialized") result.reportedMode = e.permissionMode; } });
    }
    const input = await payload(0);
    async function main() {
      if (agy) return (await client.prompt(input)).stopReason;
      if (!codex) return (await client.runTurn(input)).subtype;
      const collaborationMode = { mode: "plan", settings: { model, reasoning_effort: null, developer_instructions: null } };
      turnId = (await client.request("turn/start", { threadId, input, ...(planning && { collaborationMode }) })).turn.id;
      while (!client.closed) {
        const { method, params } = await client.nextNotification(1000) || {};
        if (method === "turn/completed" && params.threadId === threadId && params.turn?.id === turnId) return params.turn.status;
      }
    }
    if (planning) {
      // This smoke compares the public CLI entry point and the production
      // input builders. Unit tests separately inspect the runner's launch
      // policy and consent handlers. A keyword is not proof of enforcement.
      assert.equal(await main(), codex ? "completed" : agy ? "end_turn" : "success");
      if (agy) result.reportedMode = client.runtime.modes?.currentModeId;
      if (!codex) assert.equal(result.reportedMode, "plan");
      assert.deepEqual(result.sent, [3]);
      assert.deepEqual(result.media, [3]);
      if (codex) assert.deepEqual(result.imagePaths, [[1, 1, 1, 0]]);
      return result;
    }
    const done = main();
    await Promise.race([first.promise, done.then(() => { throw Error("Missing first request"); })]);
    await delay(100);
    const next = await payload(1);
    let follow;
    if (codex) {
      const reply = await client.request("turn/steer", { threadId, expectedTurnId: turnId, input: next });
      assert.equal(reply.turnId, turnId);
    } else follow = client.steer(next);
    await delay(150);
    release.resolve();
    const [status] = await Promise.all([done, follow]);
    assert.equal(status, codex ? "completed" : agy ? "end_turn" : "success");
    assert.deepEqual(result.sent, [3, 1]);
    assert.equal(result.steer, true);
    assert.deepEqual(result.media, [3, 4]);
    if (codex) assert.deepEqual(result.imagePaths, [[1, 1, 1, 0], [1, 1, 1, 1]]);
    if (codex) {
      // H102: Reopen this synthetic read-only conversation in a new CLI.
      // Check only policy replies. Submit no input while full access is set.
      await client.stop();
      await openCodex();
      const explicit = { sandbox: "danger-full-access", approvalPolicy: "never" };
      const binding = createAppServerProtocol({
        config: { workspace: cwd, codexSandbox: explicit.sandbox, codexApprovalPolicy: explicit.approvalPolicy },
        applySessionThreadOverrides: params => ({ ...params, modelProvider: "fixture", model }),
      });
      const check = async (method, params) => {
        const reply = await client.request(method, params);
        assert.equal(reply.sandbox?.type, "dangerFullAccess");
        assert.equal(reply.approvalPolicy, "never");
        if (method === "thread/resume") assert.equal(reply.thread.id, threadId);
        return [reply.sandbox.type, reply.approvalPolicy];
      };
      const params = { cwd, modelProvider: "fixture", model, ...explicit };
      result.execution = {
        resumed: await check("thread/resume", direct ? { threadId, ...params } : binding.resumeParams({ codexThreadId: threadId })),
        fresh: await check("thread/start", direct ? params : binding.startParams({})),
      };
    }
    assert.deepEqual(result.tools, [true, true]);
    return result;
  }
  let timer;
  try {
    return await Promise.race([perform(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(Error("Timeout"), { code: "PROBE_TIMEOUT" })), 45000);
    })]);
  } finally {
    clearTimeout(timer);
    release.resolve();
    if (client) await (codex ? client.stop() : client.close());
    server.closeAllConnections();
    server.close();
  }
}

const report = { at: new Date().toISOString(), scope: "Installed CLI, A/B input builders, local simulated provider", checks: {} };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-input-"));
try {
  const cwd = path.join(root, "workspace");
  for (const suffix of "ABCD") {
    const dir = path.join(cwd, "2026-01-01", "om_probe_" + suffix);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "01-图 " + suffix + ".png"), Buffer.from(png, "base64"));
  }
  for (const engine of Object.keys(fixtures)) {
    const entry = report.checks[engine] = {};
    for (const arm of ["direct", "bridge", "directPlan", "bridgePlan"]) {
      try { entry[arm] = await probe(root, cwd, engine, arm.startsWith("direct"), arm.endsWith("Plan")); }
      catch (e) {
        entry[arm] = { error: /^[A-Z0-9_]+$/.test(e.code || "") ? e.code : "UNVERIFIED" };
        process.exitCode = 1;
      }
    }
  }
} finally {
  if (process.argv.includes("--list-temp")) report.temporary = fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
console.log(JSON.stringify(report, null, 2));
