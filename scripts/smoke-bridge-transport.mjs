// Opt-in regression using installed binaries with synthetic files, simulated
// Feishu and a local provider. Never inherit an owner's agent home or cookies.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import * as zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { environment, fixtures, png, reply } from "./native-smoke-fixtures.mjs";
import { SIDE_FORK_ACTION } from "../src/runtime/side-question.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const lark = fileURLToPath(new URL("./bridge-transport-fixture.mjs", import.meta.url));

const cases = ["plain", "files", "forward", "side", "path", "failed", "unknown", "diagnostic"];
const [engineFilter, caseFilter] = process.argv.slice(2);
if (engineFilter) assert.ok(Object.hasOwn(fixtures, engineFilter));
if (caseFilter) assert.ok(cases.includes(caseFilter));
if (caseFilter === "diagnostic") assert.equal(engineFilter, "antigravity");
for (const engine of engineFilter ? [engineFilter] : Object.keys(fixtures)) {
  const botVar = engine.toUpperCase() + "_CLI_BIN";
  const bin = process.env[botVar];
  assert.ok(bin && path.isAbsolute(bin) && fs.statSync(bin).isFile(), botVar + " must be an absolute path to the installed CLI.");
  for (const testCase of caseFilter ? [caseFilter] : cases) {
    if (testCase === "diagnostic" && engine !== "antigravity") continue;
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-chain-"));
    try {
      await exercise(sandbox, engine, botVar, bin, testCase);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 4 });
    }
  }
}

async function exercise(sandbox, engine, botVar, bin, testCase) {
  const model = fixtures[engine];
  const question = testCase === "side" || testCase === "forward";
  const imageCounts = { files: [3, 1, 0], forward: [0, 2, 0], side: [0, 0, 1, 0] }[testCase] ?? [0, 0, 0];
  const state = path.join(sandbox, "state"), home = path.join(sandbox, "home"), cwd = path.join(sandbox, "work");
  const env = environment(home);
  for (const p of [state, cwd]) fs.mkdirSync(p, {recursive: true});
  // Running Node with "event", "api" or "im" as its script name keeps every
  // argument separate on Windows as well. No shell or installed lark-cli.
  const launcher = process.execPath;
  const apiTemp = path.join(state, "tmp");
  fs.mkdirSync(apiTemp);
  for (const file of [path.join(apiTemp, "api"), ...["api","event","im"].map(name => path.join(cwd, name))]) {
    fs.writeFileSync(file, "import(" + JSON.stringify(pathToFileURL(lark).href) + ");\n", { flag: "wx" });
  }
  const data = (name, value) => {
    const p = path.join(sandbox, name);
    fs.writeFileSync(p, JSON.stringify(value), { flag: "wx" });
    return p;
  };
  const events = path.join(state, "effects.jsonl");
  const effects = () => {
    if (!fs.existsSync(events)) return [];
    const data = fs.readFileSync(events, "utf8");
    // Ignore a last line which is still being written by the CLI fixture.
    return data.slice(0, data.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map(s => JSON.parse(s));
  };
  const wire = [], prompts = new Map();
  let lastPhase = "", extra = 0, heldMain;
  const server = createServer(async (req, res) => {
    try {
      const route = req.url.split("?")[0];
      if (!/\/responses$|\/messages$|:streamGenerateContent$/.test(route)) return res.writeHead(404).end("{}");
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const unpack = { gzip: zlib.gunzipSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync }[req.headers["content-encoding"]];
      const buf = Buffer.concat(chunks);
      const body = JSON.parse((unpack ? unpack(buf) : buf).toString("utf8"));
      const parts = body.input || body.messages || body.contents || [];
      const history = JSON.stringify(parts);
      const current = prompts.get(lastPhase);
      const main = current && (engine !== "antigravity" || route.includes(model)) && history.includes("CHECK_CASE_" + lastPhase);
      const t = Date.now();
      if (main) {
        const part = parts.findLast(v => JSON.stringify(v).includes("CHECK_CASE_" + lastPhase));
        const item = JSON.stringify(part);
        const originalBlock = Array.isArray(part?.content) && part.content.some(block => block.text === current);
        wire.push({ at: t, phase: lastPhase, text: item.includes(JSON.stringify(current).slice(1, -1)),
          ...(question && {
            actions: history.split(SIDE_FORK_ACTION).length - 1,
            actionBeforeQuestion: item.includes(SIDE_FORK_ACTION) && item.indexOf(SIDE_FORK_ACTION) < item.indexOf("CHECK_CASE_" + lastPhase),
            sideAnswer: history.includes("OK_CASE_FIGURE"),
          }),
          ...(testCase === "forward" && { references: ["VISIBLE_CARD_FIRST", "VISIBLE_CARD_SECOND", "VISIBLE_P99"]
            .map(marker => item.split(marker).length - 1), hidden: history.includes("PRIVATE_CARD_VALUE"),
            chartValue: /VISIBLE_P99.{0,80}310/.test(item) }),
          originalBlock, hasPath: history.includes("opaque.bin"), exposed: history.includes("DO_NOT_INLINE_SYNTHETIC_BYTES"),
          images: item.split(png).length - 1, totalImages: history.split(png).length - 1,
          turns: [...prompts.keys()].filter(k => history.includes("CHECK_CASE_" + k)), bytes: buf.length });
      } else extra++;
      if (main && testCase === "side" && lastPhase === "TWO") {
        assert.ok(!heldMain);
        heldMain = { res, finish: () => reply(res, route, model, "OK_CASE_TWO") };
        return;
      }
      if (main && testCase === "diagnostic") {
        const message = "OK_CASE_" + lastPhase;
        const diagnostic = "\n⚠ agent executor error: generating and executing: Error 401, Message: " + message
          + ", Status: UNAUTHENTICATED, Details: []\n";
        if (lastPhase === "ONE") return reply(res, route, model, diagnostic);
        if (lastPhase === "TWO") {
          res.writeHead(401, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ error: { code: 401, status: "UNAUTHENTICATED", message } }));
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.end("data: " + JSON.stringify({ candidates: [{
          content: { role: "model", parts: [{ text: diagnostic }] }, finishReason: "STOP", index: 0
        }], modelVersion: model }) + "\n\n");
      }
      reply(res, route, model, main ? "OK_CASE_" + lastPhase : "LOCAL_NOTE");
    } catch (e) { console.error(e.name); res.destroy(); }
  });
  await new Promise(r => server.once("error", r).listen(0, "127.0.0.1", r));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const envKey = "CFB_FIXTURE_" + randomUUID().replaceAll("-", "");
  const provider = { id: "fixture", name: "local", mode: "gemini-api", auth: "x-api-key", model, baseUrl, envKey };
  data("antigravity-providers.json", { schemaVersion: 1, providers: [provider] });
  fs.writeFileSync(path.join(env.CODEX_HOME, "config.toml"), [
    'model_provider="fixture"', 'check_for_update_on_startup=false', 'web_search="disabled"',
    '[model_providers.fixture]', 'name="fixture"', 'base_url="'+baseUrl+'/v1"', 'wire_api="responses"',
    'requires_openai_auth=false', 'supports_websockets=false', 'request_max_retries=0'
  ].join("\n"));
  fs.writeFileSync(path.join(state, "image.png"), Buffer.from(png, "base64"));
  const opaque = Buffer.from("\x00DO_NOT_INLINE_SYNTHETIC_BYTES\x00", "utf8");
  fs.writeFileSync(path.join(state, "opaque.bin"), opaque);
  Object.assign(env, {
    [envKey]: randomUUID(), CODEX_FEISHU_WORKSPACE: cwd, CODEX_FEISHU_LOG_DIR: path.join(sandbox, "logs"),
    CODEX_FEISHU_STATE_DIR: state, CODEX_FEISHU_LARK_PROFILE_HOME: path.join(sandbox, "profiles"),
    CODEX_FEISHU_ENGINE: engine, CODEX_FEISHU_OWNER_OPEN_ID: "ou_demo", CODEX_FEISHU_EVENT_KEYS: "im.message.receive_v1",
    LARK_CLI_BIN: launcher, CODEX_CLI_BIN: process.execPath, CLAUDE_CLI_BIN: process.execPath, ANTIGRAVITY_CLI_BIN: process.execPath,
    [botVar]: bin, CODEX_FEISHU_SANDBOX: "read-only", CODEX_FEISHU_APPROVAL_POLICY: "on-request",
    CODEX_FEISHU_MODEL: model, CODEX_FEISHU_CARD_MODE: ["plain", "diagnostic", "path"].includes(testCase) ? "0" : "1",
    CODEX_FEISHU_LARK_DATA_FILE_THRESHOLD: "0", SIMULATE_PUT_FAILURE: testCase,
    CODEX_FEISHU_FEATURE_CARD_BUTTONS: question ? "1" : "0",
    CLAUDE_FEISHU_PROVIDER_ID: "fixture", CLAUDE_FEISHU_PROVIDER_CATALOG: data("claude.json", { providers: [provider] }),
    CLAUDE_FEISHU_BOT_CONFIG: data("claude-bot.json", { provider, claude: { permissionMode: "manual" } }),
    ANTIGRAVITY_BRIDGE_DATA_ROOT: sandbox, ANTIGRAVITY_CONFIG_DIR: env.GEMINI_CLI_HOME,
    ANTIGRAVITY_BOT_CONFIG: data("antigravity-bot.json", { provider, antigravity: { permissionMode: "default" } }),
    ANTIGRAVITY_DESKTOP_GEMINI_DIR: "", CLAUDE_DESKTOP_HOME: "", CODEX_FEISHU_DESKTOP_CODEX_HOME: "",
  });
  const origin = Date.now();
  const log = fs.openSync(path.join(sandbox, "bridge.log"), "wx");
  const child = spawn(process.execPath, [path.join(root, "codex-feishu-bridge.mjs")], { cwd, env, windowsHide: true, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  const closed = new Promise(resolve => {
    child.once("close", resolve);
    child.once("error", () => resolve(-1));
  });
  const waitFor = async (check, label, limit=25000) => {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      assert.equal(child.exitCode, null, "bridge exited");
      const value = check();
      if (value) return value;
      await delay(85);
    }
    throw new Error("timeout " + label);
  };
  const timings = [];
  try {
    await waitFor(() => effects().find(x => x.kind === "start"), "start");
    for (const phase of ["ONE", "TWO", "THREE"]) {
      lastPhase = phase;
      const text = testCase === "side" && phase === "TWO" ? "CHECK_CASE_TWO 把研究计划做成 HTML 文件。"
        : "  CHECK_CASE_" + phase + " 测试 👋\n  原样发送 \\{}  ";
      prompts.set(phase, text);
      const inbox = path.join(state, "inbox.jsonl");
      const emit = (id, type, content) => {
        const line = JSON.stringify({ sender_id:"ou_demo", chat_id:"oc_demo", chat_type:"p2p",
          message_type:type, content, create_time:String(Date.now()), event_id:"ev_" + id, message_id:"om_" + id }) + "\n";
        fs.appendFileSync(inbox, line + line);
      };
      const before = effects().length;
      const enqueued = Date.now();
      if (testCase === "files") {
        for (const name of (phase === "ONE" ? ["A", "B", "C"] : phase === "TWO" ? ["D"] : [])) {
          emit("file" + name, "image", {image_key:"img_v3_0218_" + name});
        }
      }
      if (testCase === "path" && phase === "ONE") {
        emit("binary", "file", { file_name: "原件 A opaque.bin", file_key: "file_synthetic" });
      }
      if (testCase === "forward" && phase === "TWO") {
        emit("ask", "text", "/btw");
        await waitFor(() => effects().slice(before).find(row => row.form), "open side form");
        emit("ref", "interactive", { card_id: "text-snapshot" });
        emit("grid", "interactive", { card_id: "mixed-snapshot" });
      }
      emit(phase, "text", text);
      if (testCase === "side" && phase === "TWO") {
        // Hold a real provider connection open. The child must finish before
        // the parent can return, and the next main turn must not see it.
        await waitFor(() => heldMain, "active HTML task");
        lastPhase = "FIGURE";
        prompts.set(lastPhase, "  这是啥？\nCHECK_CASE_FIGURE  ");
        emit("ask", "text", "/btw");
        await waitFor(() => effects().slice(before).some(row => row.form), "side form");
        emit("fileA", "image", { image_key: "img_v3_0218_A" });
        emit(lastPhase, "text", prompts.get(lastPhase));
        await waitFor(() => effects().slice(before).some(row => row.answer?.includes("OK_CASE_FIGURE")), "figure answer");
        assert.ok(!heldMain.res.destroyed && !heldMain.res.writableEnded, "main task was interrupted");
        lastPhase = phase;
        heldMain.finish();
      }
      if (testCase === "unknown") {
        const notice = await waitFor(() => effects().slice(before).find(row => row.ticket), "receipt " + phase);
        assert.equal(effects().slice(before).filter(row => row.command?.[1] === "POST" && row.answer?.length).length, 0);
        emit("fetch" + phase, "text", "/status result " + notice.ticket);
      }
      const done = await waitFor(() => effects().slice(before).find(row => row.answer?.includes("OK_CASE_" + phase)
        && (question || testCase === "files" || row.command[1] !== "PUT")), phase);
      const event = wire.find(x => x.phase === phase);
      timings.push({ phase, untilProvider: event?.at - enqueued, untilLark: done.at - enqueued });
      await delay(300);
      if (phase === "TWO") {
        fs.appendFileSync(inbox, "disconnect\n");
        await waitFor(() => effects().filter(x => x.kind === "start").length === 2, "reconnect");
      }
    }
    await waitFor(() => {
      const file = path.join(state, "active-runs.json");
      return fs.existsSync(file) && Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).runs).length === 0;
    }, "release");
    await delay(500);
    const calls = effects();
    assert.equal(calls.filter(x => x.kind === "start").length, 2);
    assert.deepEqual(wire.map(x => x.phase), [...prompts.keys()]);
    assert.ok(wire.every(x => x.text));
    assert.deepEqual(wire.map(x => x.images), imageCounts);
    if (question) {
      const side = testCase === "side" ? "FIGURE" : "TWO";
      for (const row of wire) {
        assert.equal(row.actions, Number(row.phase === side));
        assert.equal(row.actionBeforeQuestion, row.phase === side);
        if (engine === "codex") assert.ok(row.originalBlock);
      }
      if (testCase === "side") {
        assert.deepEqual(wire[2].turns, ["ONE", "TWO", "FIGURE"]);
        assert.deepEqual(wire[3].turns, ["ONE", "TWO", "THREE"]);
        assert.equal(wire[3].sideAnswer, false);
        assert.equal(wire[3].totalImages, 0);
      }
    }
    if (testCase === "forward") {
      assert.deepEqual(wire.map(x => x.references), [[0,0,0],[1,1,1],[0,0,0]]);
      assert.ok(wire[1].chartValue && wire.every(x => !x.hidden));
      assert.deepEqual(calls.filter(x => x.kind === "card").map(x => x.id).sort(), ["om_grid", "om_ref"]);
    }
    const originals = fs.readdirSync(cwd, { recursive: true, withFileTypes: true }).filter(x =>
      x.isFile() && x.parentPath.includes(".codex-feishu-attachments") && x.name.endsWith(".png"));
    const expectedFiles = imageCounts.reduce((sum, count) => sum + count, 0);
    assert.equal(originals.length, expectedFiles);
    for (const f of originals) assert.equal(fs.readFileSync(path.join(f.parentPath, f.name)).toString("base64"), png);
    const keys = calls.filter(x => x.kind === "download").map(x => x.key).sort();
    if (testCase === "path") {
      assert.deepEqual(keys, ["file_synthetic"]);
      const names = fs.readdirSync(cwd, { recursive: true }).filter(name => name.endsWith("opaque.bin"));
      assert.equal(names.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(cwd, names[0])), opaque);
      assert.ok(wire[0].hasPath && wire.every(item => !item.exposed));
      if (engine === "codex") assert.ok(wire.every(item => item.originalBlock));
    } else assert.deepEqual(keys, ["A", "B", "C", "D"].slice(0, expectedFiles).map(k => "img_v3_0218_" + k));
    const sent = calls.filter(x => x.command?.[1] === "POST" && x.answer?.length);
    const tickets = calls.filter(x => x.ticket);
    if (testCase === "failed" || testCase === "unknown") {
      for (const phase of prompts.keys()) assert.ok(calls.some(x => x.command?.[1] === "PUT" && x.answer.includes("OK_CASE_" + phase)));
    }
    assert.equal(tickets.length, testCase === "unknown" ? prompts.size : 0);
    if (question) {
      for (const phase of prompts.keys()) assert.ok(calls.some(x => x.answer?.includes("OK_CASE_" + phase)));
    } else if (testCase === "files") {
      assert.equal(sent.length, 0);
      for (const phase of prompts.keys()) assert.ok(calls.some(x => x.command?.[1] === "PUT" && x.answer.includes("OK_CASE_" + phase)));
    } else {
      assert.deepEqual(sent.map(x => x.answer[0]), [...prompts.keys()].map(x => "OK_CASE_" + x));
      assert.ok(sent.every(x => x.dest === "oc_demo"));
      if (testCase === "diagnostic") {
        assert.deepEqual(sent.map(x => x.ambiguous), [false, true, true]);
        assert.ok(sent.every(x => x.hasDiagnostic));
      }
    }
  } finally {
    fs.writeFileSync(path.join(state, "bridge.stop"),"stop\n");
    const code = await Promise.race([closed, delay(12500, null, { ref:false })]);
    if (code === null && child.exitCode === null) {
      child.kill();
      await closed;
    }
    server.closeAllConnections();
    server.close();
    const rows = effects();
    console.log(JSON.stringify({ engine, testCase, wire, extra, timings, code,
      readyMs: rows[0]?.at - origin, operations: rows.map(x => [x.kind, x.command?.[1], x.answer?.[0], x.key].filter(Boolean)) }));
    assert.equal(code, 0, "bridge exit");
  }
}
