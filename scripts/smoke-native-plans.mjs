// Run the shipped command path against installed CLIs and a loopback provider.
// Do not inherit a live provider, Bot, access token, home, or MCP configuration.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import * as zlib from "node:zlib";
import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { ClaudeCliClient } from "../src/claude/cli-client.mjs";
import { AppServerClient } from "../src/codex/app-server-client.mjs";
import { bindOwnerUpload } from "../src/attachments/native-upload.mjs";
import { resolveDefaultTools } from "../src/config/env.mjs";
import { environment, fixtures, png, reply } from "./native-smoke-fixtures.mjs";
import { planFixture } from "./native-plan-fixture.mjs";

const prompts = ["  BASE_中文\n 原始目标  ", "  GOAL_🌐\r\n   数据\t", "  CHANGE_二\n\t", "CHECK_MORE", "确认执行"];
const filesPerTurn = [0, 3, 1, 0, 0];
function media(cwd, count) {
  if (!count) return [];
  const messageId = "om_" + count;
  const dir = path.join(cwd, "2026-01-01", messageId);
  fs.mkdirSync(dir, { recursive: true });
  return Array.from({ length: count }, (_, i) => {
    const fileName = (i + 1) + "-原图 " + i + ".png", file = path.join(dir, fileName);
    if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(png, "base64"));
    return bindOwnerUpload({ fileName, path: file, type: "image", messageId }, cwd);
  });
}

function catalog(body) {
  const names = [];
  function visit(items, prefix = "") {
    for (const item of items || []) {
      const children = item.functionDeclarations || item.function_declarations || item.tools;
      if (children) visit(children, item.name ? prefix + item.name + "." : prefix);
      else names.push(prefix + (item.name || item.function?.name || item.type || "<unknown>"));
    }
  }
  visit(body.tools);
  for (const item of body.input || []) if (item.type === "additional_tools") visit(item.tools);
  return names.sort();
}

async function probe(engine, root, warm, cwd, key, direct) {
  const env = environment(path.join(root, "sandbox"));
  fs.mkdirSync(cwd, { recursive: true });
  const model = fixtures[engine], calls = [], modes = [], ids = [], requests = [], catalogs = [];
  const codex = engine === "codex", agy = engine === "antigravity";
  const bin = process.env[engine.toUpperCase() + "_CLI_BIN"] ||
    (codex ? resolveDefaultTools().codexCli.command : agy ? "agy" : "claude");
  let client, f, phase = 0, currentFiles = [];
  const server = createServer(async (req, res) => {
    try {
      const route = req.url.split("?")[0];
      if (!/\/responses$|\/messages$|:streamGenerateContent$/.test(route)) return res.writeHead(404).end("{}");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const decoder = { gzip: zlib.gunzipSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync }[req.headers["content-encoding"]];
      const raw = Buffer.concat(chunks), body = JSON.parse((decoder ? decoder(raw) : raw).toString("utf8"));
      const history = JSON.stringify(body.input ?? body.messages ?? body.contents ?? []);
      if (history.includes("BASE_") && (!agy || route.includes(model))) {
        const tools = catalog(body);
        catalogs.push({ count: tools.length, digest: createHash("sha256").update(JSON.stringify(tools)).digest("hex").slice(0, 16) });
        requests.push({ phase, priorAnswers: (history.match(/LOCAL_OK/g) || []).length, images: history.split(png).length - 1 });
      }
      const text = "LOCAL_OK_" + phase;
      reply(res, route, model, codex && phase > 0 && phase < 4 ? "<proposed_plan>\n" + text + "\n</proposed_plan>" : text);
    } catch { res.destroy(); }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  function record(content) {
    const input = typeof content === "string" ? [{ type: "text", text: content }] : content;
    const [text, ...extra] = input.filter(i => i.type === "text").map(i => i.text);
    const paths = currentFiles.map(x => x.path);
    const metadata = agy ? JSON.stringify({ attachmentPaths: paths }) : "[附件信息]\n" + JSON.stringify(paths.map(path => ({ path })));
    assert.deepEqual(extra, !direct && !codex && paths.length ? [metadata] : []);
    calls.push({ phase, text, metadataChars: extra.join("").length, images: input.filter(i => ["image", "localImage"].includes(i.type)).length });
  }
  function createClient(options) {
    assert.equal(options.provider.baseUrl, baseUrl);
    const C = agy ? AntigravityAcpClient : ClaudeCliClient;
    const c = new C({ ...options, environment: env });
    if (!agy) {
      const send = c.sendInput.bind(c);
      c.sendInput = (input, opts) => { record(input); return send(input, opts); };
      const handle = c.handleEvent.bind(c);
      c.handleEvent = msg => {
        if (msg.type === "system" && msg.subtype === "init") modes.push(msg.permissionMode);
        return handle(msg);
      };
    } else {
      const submit = c.prompt.bind(c);
      c.prompt = async input => {
        record(input);
        const result = await submit(input);
        modes.push(c.runtime?.modes?.currentModeId);
        return result;
      };
    }
    return c;
  }
  async function connect() {
    if (codex) {
      if (client && warm) return;
      await client?.stop?.();
      fs.writeFileSync(path.join(env.CODEX_HOME, "config.toml"), [
        'model_provider="fixture"', 'check_for_update_on_startup=false', 'web_search="disabled"',
        '[model_providers.fixture]', 'name="fixture"', 'base_url="' + baseUrl + '/v1"', 'wire_api="responses"',
        'requires_openai_auth=false', 'supports_websockets=false', 'request_max_retries=0',
      ].join("\n"));
      client = new AppServerClient({ tool: { command: bin }, codexHome: env.CODEX_HOME, workspace: cwd, cwd,
        spawnProcess: (cmd, args, opts) => spawn(cmd, args, { ...opts, env }) }).start();
      await client.request("initialize", { clientInfo: { name: "cfb-probe", version: "1" }, capabilities: { experimentalApi: true } });
      client.notify("initialized");
      const call = client.request.bind(client);
      client.request = (method, params, ms) => {
        if (method === "turn/start") {
          record(params.input);
          modes.push(params.collaborationMode?.mode || "default");
          assert.equal(params.collaborationMode?.settings?.developer_instructions ?? null, null);
        }
        return call(method, params, ms);
      };
    }
  }
  async function directTurns() {
    let current, id;
    try {
      for (phase = 0; phase < prompts.length; phase++) {
        const plan = phase > 0 && phase < 4;
        currentFiles = media(cwd, filesPerTurn[phase]);
        const input = [{ type: "text", text: prompts[phase] }, ...currentFiles.map(({ path }) => codex ? { type: "localImage", path }
          : agy ? { type: "image", mimeType: "image/png", data: png }
          : { type: "image", source: { type: "base64", media_type: "image/png", data: png } })];
        if (codex) {
          await connect();
          const thread = await client.request(id ? "thread/resume" : "thread/start", { cwd, model, modelProvider: "fixture",
            sandbox: "read-only", approvalPolicy: "on-request", ...(id && { threadId: id, excludeTurns: true }) });
          id = thread.thread.id;
          const { turn } = await client.request("turn/start", { threadId: id, input, cwd,
            ...(phase > 0 && { collaborationMode: { mode: plan ? "plan" : "default",
              settings: { model, reasoning_effort: thread.reasoningEffort || null, developer_instructions: null } } }) });
          for (;;) {
            const { method, params } = await client.nextNotification(30000) || {};
            assert.ok(method, "Codex did not finish");
            if (method === "turn/completed" && params?.turn?.id === turn.id) {
              assert.equal(params.turn.status, "completed");
              break;
            }
          }
        } else {
          if (!warm || !current || phase === 1 || phase === 4) {
            await current?.close();
            const mode = plan ? "plan" : agy ? "" : "manual";
            const provider = { id: "fixture", name: "local", model, baseUrl, mode: "gemini-api", apiKey: key, auth: "x-api-key" };
            const common = { command: bin, provider, cwd, permissionMode: mode, onPermission: async () => false };
            if (agy) {
              current = createClient({ ...common, geminiDir: env.GEMINI_CLI_HOME, logFile: path.join(root, "acp.log") });
              id = (await current.openSession({ model, mode, sessionId: id || "" })).sessionId;
            } else {
              current = createClient({ ...common, home: env.CLAUDE_CONFIG_DIR, model, persistSession: true,
                keepAlive: warm, resume: Boolean(id), sessionId: id || randomUUID() });
            }
          }
          if (agy) assert.equal((await current.prompt(input)).stopReason, "end_turn");
          else {
            const result = warm ? await current.runTurn(input) : await current.run(input);
            assert.equal(result.subtype, "success");
            id = current.sessionId;
          }
        }
        ids.push(id);
      }
    } finally { await current?.close(); }
  }
  async function bridgeTurns() {
    await connect();
    f = planFixture({ engine, model, bin, root, cwd, env, getClient: () => client, createClient, warm, baseUrl, key });
    const id = () => f.session[codex ? "codexThreadId" : engine + "SessionId"];
    await f.run(f.event(prompts[phase]));
    ids.push(id());
    for (phase = 1; phase <= 3; phase++) {
      await connect();
      currentFiles = media(cwd, filesPerTurn[phase]);
      const previous = f.token();
      await f.command((phase === 1 ? "/plan " : "/plan adjust ") + prompts[phase], currentFiles);
      if (f.errors.length) throw f.errors[0];
      assert.ok(f.token(), "missing confirmation " + phase + " " + f.replies.at(-1) + " " + JSON.stringify(f.cards.at(-1))?.slice(0, 570));
      assert.notEqual(f.token(), previous, "stale confirmation after revision");
      ids.push(id());
    }
    const token = f.token();
    await f.command("/plan confirm " + token);
    assert.equal(f.queue.length, 1, JSON.stringify(f.replies).slice(-360));
    await connect();
    await f.run(f.queue.shift());
    ids.push(id());
  }
  try {
    const started = performance.now();
    if (direct) await directTurns();
    else await bridgeTurns();
    const durationMs = Math.round(performance.now() - started);
    assert.ok(ids[0] && ids.every(x => x === ids[0]), "changed native session");
    assert.deepEqual(calls.map(c => c.text), prompts);
    assert.deepEqual(calls.map(c => c.images), filesPerTurn);
    assert.deepEqual(modes, ["default", "plan", "plan", "plan", "default"]);
    assert.deepEqual(requests.map(r => r.phase), [0, 1, 2, 3, 4]);
    assert.ok(requests.at(-1).priorAnswers >= 4, "lost native history");
    assert.ok(catalogs.every(c => c.count > 0), "empty fixture catalog cannot establish parity");
    return { modes, requestPhases: requests, catalogs, sentImages: calls.map(c => c.images), sameSession: true,
      exactInput: true, metadataChars: calls.map(c => c.metadataChars), durationMs };
  } catch (error) {
    console.error(engine, { phase, modes, requests, calls: calls.map(c => [c.phase, c.images, c.text.length]) });
    throw error;
  } finally {
    await f?.close();
    await client?.stop?.();
    server.closeAllConnections();
    server.close();
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-plans-"));
const report = { at: new Date().toISOString(), scope: "Real CLIs, simulated Feishu and loopback provider", checks: {} };
try {
  for (const engine of Object.keys(fixtures)) {
    if (process.argv.includes("--engine") && process.argv[process.argv.indexOf("--engine") + 1] !== engine) continue;
    for (const warm of [true, false]) {
      const tag = engine + (warm ? "-warm" : "-cold");
      try {
        const cwd = path.join(root, tag, "workspace"), key = randomUUID();
        const direct = await probe(engine, path.join(root, tag, "A"), warm, cwd, key, true);
        const bridge = await probe(engine, path.join(root, tag, "B"), warm, cwd, key, false);
        for (const field of ["modes", "sentImages", "requestPhases", "catalogs"]) assert.deepEqual(bridge[field], direct[field], field);
        report.checks[tag] = { direct, bridge };
      }
      catch (error) { process.exitCode = 1; console.error(tag, error.stack?.slice(0, 1300)); report.checks[tag] = { failed: true }; }
    }
  }
  assert.ok(Object.keys(report.checks).length);
} finally {
  if (process.argv.includes("--list-temp")) report.temporary = fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name));
  console.log(JSON.stringify(report, null, 2));
  // The Windows ACP worker may keep its log open briefly after router exit.
  // Retry only removal of this run's temporary profile, never an input.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
