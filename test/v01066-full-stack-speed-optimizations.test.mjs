import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { AntigravityAcpClient } from "../src/antigravity/acp-client.mjs";
import { getAntigravityLastCompactedAt, isInAntigravityDesktopSidebar } from "../src/antigravity/native-sessions.mjs";
import { createAttachmentIntake } from "../src/attachments/intake.mjs";
import { createClaudeCommands } from "../src/claude/commands.mjs";
import { countClaudeNativeSessions } from "../src/claude/native-sessions.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { createCardActionHandler } from "../src/feishu/card-actions.mjs";
import { formulaCaptureHtml } from "../src/feishu/cards/formula-renderer.mjs";
import { RUN_BUTTON_MARKER } from "../src/feishu/cards/run-card-buttons.mjs";
import { createLarkClient } from "../src/feishu/lark-cli.mjs";
import { buildCrossProviderHandoff } from "../src/providers/context-handoff.mjs";
import { createVerifiedModelStore } from "../src/providers/verified-models.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("v0.10.66: Codex A -> B -> A restore uses local disk resume check without cold-spawning app-server", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-restore-");
  const verifiedModels = createVerifiedModelStore(path.join(dir, "verified.json"));
  let poolAcquireCalls = 0;
  const handoff = buildCrossProviderHandoff({
    messages: [{ role: "user", content: "Q1" }, { role: "assistant", content: "A1" }],
    fromProvider: "gocodex-api",
    fromAccount: "",
    toProvider: "codexes-api",
    toAccount: "",
    sourceNativeId: "thread-origin-a",
  });
  const session = {
    id: "sess-a-b-a",
    providerOverride: "codexes-api",
    openaiAccountOverride: "",
    modelOverride: "gpt-6.3-astra",
    codexThreadId: "",
    codexThreadProvider: "codexes-api",
    codexThreadAccount: "",
    pendingProviderHandoff: handoff,
  };
  const staged = { ...session, providerOverride: "gocodex-api" };

  const runner = createCodexRunner({
    CONFIG: {
      runMode: "app-server",
      workspace: dir,
      codexHome: dir,
      stateDir: dir,
      appServerIdleTtlMs: 30 * 60_000,
      codexTimeoutMs: 0,
      codexIdleTimeoutMs: 60_000,
      disableMcp: false,
      codexCli: { command: "codex-never", argsPrefix: [] },
    },
    activeChildren: new Map(),
    activeCodexJobs: new Map(),
    activeGoalRuns: new Map(),
    stoppedJobs: new Set(),
    log: () => {},
    errorText: (e) => String(e?.message || e || ""),
    terminateProcessTree: () => {},
    openaiAccounts: { accountsRoot: () => dir },
    codexProviderConfig: { readCodexConfigText: () => "" },
    findCodexProvider: (id) => ({ id, name: id }),
    appServerPool: {
      acquire: async () => {
        poolAcquireCalls += 1;
        throw new Error("must not spawn cold app-server when local rollout is resumeable");
      },
    },
    verifiedModels,
    appServerStartParams: (s) => ({ modelProvider: s.providerOverride || "openai", cwd: dir }),
    effectiveSessionSettings: (s) => ({
      provider: s.providerOverride || "openai",
      accountAlias: s.openaiAccountOverride || "",
      model: s.modelOverride || "gpt-6.3-astra",
      reasoning: "max",
      serviceTier: "standard",
    }),
    loadCodexThreadResumeInfo: async (threadId) => ({ threadId, resumeable: threadId === "thread-origin-a" }),
    registeredCodexHomeRegistry: () => ({}),
    cleanOverride: (v) => String(v || "").trim(),
    saveSessions: () => {},
    stats: {},
  });

  const binding = await runner.prepareProviderBinding(session, staged, { catalogConfirmedModel: "gpt-6.3-astra" });
  assert.equal(poolAcquireCalls, 0, "A -> B -> A restore must not cold-spawn app-server synchronously");
  assert.equal(binding.threadId, "thread-origin-a");
  assert.equal(binding.handoffMode, "restored-original");
  assert.equal(binding.pendingProviderHandoff, null);
  assert.equal(binding.probed, false);
});

test("v0.10.66: openai-accounts refreshWithCodex disables MCP servers", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "src", "codex", "openai-accounts.cjs"), "utf8");
  const start = src.indexOf("async function refreshWithCodex(");
  const end = src.indexOf("async function accountTokens(", start);
  assert.ok(start >= 0 && end > start);
  assert.match(src.slice(start, end), /mcp_servers=\{\}/);
});

test("v0.10.66: attachment intake skips redundant mget even when event carries enqueueSeq >= 1", async () => {
  let enrichCalls = 0;
  let downloadCalls = 0;
  const intake = createAttachmentIntake({
    userTextFromContent: () => "",
    isMessageRecalled: () => false,
    rememberRecalledMessage: () => {},
    rememberEvent: () => false,
    enrichEvent: async (e) => { enrichCalls += 1; return e; },
    downloadAllAttachments: async () => { downloadCalls += 1; return [{ kind: "image", path: "a.png" }]; },
    pendingAttachmentStore: {
      beginDownload: () => ({ finish: () => {} }),
      isDownloadCancelled: () => false,
      dropForMessage: () => {},
      withAttachmentLock: async (_c, fn) => fn(),
      add: () => ({ droppedCount: 0 }),
      cleanup: () => [{ kind: "image", path: "a.png" }],
    },
    sendText: async () => {},
    formatAttachmentCounts: () => "1 张图片",
    formatAttachmentFailureNotice: () => "",
    formatBytes: () => "1 KB",
    log: () => {},
    ackDebounceMs: 5,
  });

  await intake.ingestAttachmentEvent({
    event_id: "ev_att_1",
    message_id: "om_att_1",
    chat_id: "oc_att_1",
    chat_type: "p2p",
    sender_id: "ou_1",
    message_type: "image",
    content: JSON.stringify({ image_key: "img_v3_123" }),
    enqueueSeq: 7,
  });

  assert.equal(enrichCalls, 0, "complete attachment event with enqueueSeq >= 1 must skip mget");
  assert.equal(downloadCalls, 1);
  intake.dispose();
});

test("v0.10.66: confirm_delete, reset_confirm, new, and compact card actions dispatch directly without sendAnchor", async () => {
  const anchors = [];
  const dispatched = [];
  const handle = createCardActionHandler({
    isOwner: async () => true,
    isRunActive: () => false,
    sendAnchor: async (opts) => { anchors.push(opts); return { messageId: `om_a_${anchors.length}`, chatId: opts.receiveId }; },
    enqueueSynthetic: (item) => dispatched.push(item),
    notify: async () => {},
    sendResetConfirmCard: async () => true,
  });

  const click = (action, extra = {}) => handle({
    event_id: `ev_${action}_${dispatched.length}`,
    action_tag: "button",
    action_value: JSON.stringify({
      bridge: RUN_BUTTON_MARKER,
      v: 1,
      action,
      run_message_id: "om_run_1",
      chat_id: "oc_1",
      chat_type: "p2p",
      ...extra,
    }),
    chat_id: "oc_1",
    message_id: "om_card_1",
    operator_id: "ou_owner",
  });

  await click("new");
  await click("compact");
  await click("confirm_delete", { arg: "1-2" });
  await click("reset_request");
  await click("reset_confirm");

  assert.equal(anchors.length, 0, "new, compact, confirm_delete, reset_confirm must not send anchor messages");
  assert.deepEqual(dispatched.map((x) => x.text), ["/new", "/compact", "/confirm delete 1-2", "/reset"]);
});

test("v0.10.66: larkJsonWithData passes object directly to directApi without JSON round-trip", async () => {
  const receivedBodies = [];
  const client = createLarkClient({
    larkCli: { command: "lark-cli", argsPrefix: [] },
    directApi: {
      request: async (_route, opts) => {
        receivedBodies.push(opts.body);
        return { code: 0, stdout: JSON.stringify({ code: 0, data: { card_id: "c_1" } }), stderr: "" };
      },
    },
    runTool: async () => { throw new Error("must not invoke CLI"); },
    delay: async () => {},
    splitText: (t) => [t],
    idempotencyKey: () => "k",
    dataFileThreshold: 10,
  });

  const payloadObj = { type: "card_json", data: "x".repeat(50) };
  await client.larkJsonWithData(["api", "POST", "/open-apis/cardkit/v1/cards", "--as", "bot"], payloadObj);
  assert.equal(receivedBodies.length, 1);
  assert.equal(receivedBodies[0], payloadObj, "directApi must receive original object without stringify->parse");
});

test("v0.10.66: Antigravity getAntigravityLastCompactedAt scans incrementally and sidebar .pb is mtime-cached", (t) => {
  const dir = makeTempDir(t, "cfb-v01066-agy-");
  const convId = "11111111-2222-3333-4444-555555555555";
  const logDir = path.join(dir, "antigravity", "brain", convId, ".system_generated", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const transcript = path.join(logDir, "transcript.jsonl");

  const t1 = Date.parse("2026-12-15T01:00:00.000Z");
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "checkpoint", timestamp: "2026-12-15T01:00:00.000Z" })}\n`, "utf8");
  assert.equal(getAntigravityLastCompactedAt({ geminiDir: dir, appDataDir: "antigravity", conversationId: convId }), t1);

  // Append ordinary messages -> incremental tail scan preserves prior checkpoint timestamp.
  fs.appendFileSync(transcript, `${JSON.stringify({ type: "message", text: "a".repeat(2048) })}\n`, "utf8");
  assert.equal(getAntigravityLastCompactedAt({ geminiDir: dir, appDataDir: "antigravity", conversationId: convId }), t1);

  // Append a newer checkpoint -> incremental tail scan picks up newer timestamp.
  const t2 = Date.parse("2026-12-15T02:00:00.000Z");
  fs.appendFileSync(transcript, `${JSON.stringify({ type: "checkpoint", timestamp: "2026-12-15T02:00:00.000Z" })}\n`, "utf8");
  assert.equal(getAntigravityLastCompactedAt({ geminiDir: dir, appDataDir: "antigravity", conversationId: convId }), t2);

  // Sidebar proto cache hits and updates on file change.
  const pbPath = path.join(dir, "antigravity", "agyhub_summaries_proto.pb");
  fs.writeFileSync(pbPath, `header-${convId}-footer`, "utf8");
  assert.equal(isInAntigravityDesktopSidebar({ geminiDir: dir, appDataDir: "antigravity", conversationId: convId }), true);
  assert.equal(isInAntigravityDesktopSidebar({ geminiDir: dir, appDataDir: "antigravity", conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }), false);
  fs.writeFileSync(pbPath, "header-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-footer-longer", "utf8");
  assert.equal(isInAntigravityDesktopSidebar({ geminiDir: dir, appDataDir: "antigravity", conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }), true);
});

test("v0.10.66: Antigravity ACP openSession skips redundant set_config_option when model and effort already match", async () => {
  const requests = [];
  const child = new EventEmitter();
  child.pid = 77777;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  let closed = false;
  const emitClose = () => { if (!closed) { closed = true; child.emit("close", 0, null); } };
  child.kill = emitClose;
  child.stdin.on("finish", emitClose);
  const send = (obj) => child.stdout.write(`${JSON.stringify(obj)}\n`);
  let buf = "";
  child.stdin.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const req = JSON.parse(line);
      requests.push(req);
      if (req.method === "initialize") {
        send({ id: req.id, result: { agentInfo: { version: "1.5.30" }, agentCapabilities: { sessionCapabilities: { resume: {} } } } });
      } else if (req.method === "session/resume") {
        send({
          id: req.id,
          result: {
            sessionId: req.params.sessionId,
            configOptions: [
              { id: "model", currentValue: "gemini-3-pro", options: [{ value: "gemini-3-pro" }] },
              { id: "thought_level", currentValue: "high", options: [{ value: "high" }] },
            ],
            modes: { currentModeId: "plan" },
          },
        });
      } else {
        send({ id: req.id, result: {} });
      }
    }
  });

  const client = new AntigravityAcpClient({
    command: "agy",
    cwd: REPO_ROOT,
    spawnProcess: () => child,
  });
  await client.openSession({ sessionId: "conv-1", model: "gemini-3-pro", effort: "high", mode: "plan" });
  assert.deepEqual(requests.map((r) => r.method), ["initialize", "session/resume"], "matching model/effort/mode must skip 3 redundant RPC round-trips");
  await client.close();
});

test("v0.10.66: Claude countClaudeNativeSessions counts unseen transcripts without opening files, and /model capability runs concurrently", async (t) => {
  const dir = makeTempDir(t, "cfb-v01066-claude-");
  const projDir = path.join(dir, "projects", "demo");
  fs.mkdirSync(projDir, { recursive: true });
  const id1 = "11111111-1111-1111-1111-111111111111";
  const id2 = "22222222-2222-2222-2222-222222222222";
  fs.writeFileSync(path.join(projDir, `${id1}.jsonl`), "{}\n");
  fs.writeFileSync(path.join(projDir, `${id2}.jsonl`), "{}\n");
  fs.writeFileSync(path.join(projDir, "not-a-uuid.jsonl"), "{}\n");
  assert.equal(countClaudeNativeSessions({ claudeHome: dir, excludeIds: new Set([id1]) }), 1);

  let inFlight = 0;
  let maxInFlight = 0;
  const delay = async (ms, value) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, ms));
    inFlight -= 1;
    return value;
  };
  const session = { id: "c1", title: "C", providerOverride: "p1", modelOverride: "claude-opus-4-6", reasoningOverride: "high" };
  process.env.TEST_V01066_CLAUDE_KEY = "k1";
  t.after(() => { delete process.env.TEST_V01066_CLAUDE_KEY; });
  const cmds = createClaudeCommands({
    config: { claudeHome: dir, stateDir: dir, workspace: dir },
    settings: () => ({ provider: "p1", model: "claude-opus-4-6", reasoning: "high", permissionMode: "bypassPermissions" }),
    botConfiguration: () => ({}),
    providers: () => [{ id: "p1", name: "P1", authMode: "api-key", baseUrl: "https://p1.test", envKey: "TEST_V01066_CLAUDE_KEY", model: "claude-opus-4-6", models: ["claude-opus-4-6"], effort: "high" }],
    saveSessions: () => {},
    activeJobs: new Map(),
    getChatState: () => ({ sessions: [session], currentSessionId: session.id }),
    getSession: () => session,
    refreshModels: async () => delay(60, ["claude-opus-4-6"]),
    probeCapabilities: async () => delay(60, { ok: true, modelCapabilities: { "claude-opus-4-6": { supportedEffortLevels: ["high", "max"] } } }),
  });

  const replies = [];
  await cmds.handle({ chat_id: "oc_c", message_id: "om_c" }, { name: "/model", rest: "capability" }, async (txt) => replies.push(txt));
  assert.equal(maxInFlight, 2, "/model capability must fetch models and live capabilities concurrently");
  assert.match(replies[0], /渠道实时核验/);
});

test("v0.10.66: formula renderer strips legacy .woff/.ttf fonts (~70% CSS reduction) and reuses page shell", async () => {
  const { default: katex } = await import("katex");
  const html = formulaCaptureHtml(
    { mode: "block", formulas: [{ latex: "E = mc^2" }] },
    katex,
    null,
  );
  assert.match(html, /data:font\/woff2;base64,/);
  assert.doesNotMatch(html, /data:font\/woff;base64,/);
  assert.doesNotMatch(html, /format\("truetype"\)/);
  assert.ok(html.length < 1_800_000, `expected woff2-only formula HTML < 1.8 MB, got ${html.length}`);

  const src = fs.readFileSync(path.join(REPO_ROOT, "src", "feishu", "cards", "formula-renderer.mjs"), "utf8");
  assert.match(src, /formulaShellHtml\(\)/);
  assert.match(src, /runBoundedUpload/);
});

test("v0.10.66: lifecycle watches stop directory and runs shutdownCallbacks in parallel", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "src", "runtime", "lifecycle.mjs"), "utf8");
  assert.match(src, /fs\.watch\(stopDir/);
  assert.match(src, /Promise\.allSettled\(\[\.\.\.shutdownCallbacks\]/);
});
