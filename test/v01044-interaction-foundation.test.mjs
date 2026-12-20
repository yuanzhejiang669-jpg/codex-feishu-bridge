import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseCommand } from "../src/commands/parser.mjs";
import {
  FEATURE_DEFAULTS,
  applyFeatureConfig,
  isFeatureEventKey,
  needsGracefulStop,
  resolveFeatures,
  withFeatureEventKeys,
} from "../src/runtime/features.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createOwnerGuard, matchesOwner, readOwnerIdentity } from "../src/runtime/owner-guard.mjs";
import { buildSyntheticEvent, sendAnchorMessage } from "../src/runtime/synthetic-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function waitFor(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

test("v0.10.44 features: defaults, file layers and env overrides", (t) => {
  const dir = tempDir(t, "cfb-features-");
  assert.deepEqual({ ...resolveFeatures({ env: {} }) }, { ...FEATURE_DEFAULTS });
  assert.equal(FEATURE_DEFAULTS.cronJobs, true);
  assert.equal(FEATURE_DEFAULTS.cardButtons, false);

  const globalFile = path.join(dir, "bridge-features.json");
  const instanceFile = path.join(dir, "features.json");
  fs.writeFileSync(globalFile, JSON.stringify({ cardButtons: true, docComments: true, unknown: true }));
  fs.writeFileSync(instanceFile, `${String.fromCharCode(0xfeff)}${JSON.stringify({ docComments: false, botMenu: "yes" })}`);
  const fromFiles = resolveFeatures({ env: {}, globalFile, instanceFile });
  assert.equal(fromFiles.cardButtons, true);
  assert.equal(fromFiles.docComments, false, "per-bot file overrides the global file");
  assert.equal(fromFiles.botMenu, false, "non-boolean values are ignored");
  assert.equal(Object.isFrozen(fromFiles), true);

  const fromEnv = resolveFeatures({ env: { CODEX_FEISHU_FEATURE_CARD_BUTTONS: "off", CODEX_FEISHU_FEATURE_CRON_JOBS: "0" }, globalFile, instanceFile });
  assert.equal(fromEnv.cardButtons, false, "env overrides files");
  assert.equal(fromEnv.cronJobs, false);

  fs.writeFileSync(instanceFile, "{not json");
  assert.equal(resolveFeatures({ env: {}, instanceFile }).cronJobs, true, "broken files fall back to defaults");
});

test("v0.10.44 features: event keys are appended once and only for enabled features", (t) => {
  assert.deepEqual(withFeatureEventKeys(["im.message.receive_v1"], FEATURE_DEFAULTS), ["im.message.receive_v1"]);
  assert.deepEqual(
    withFeatureEventKeys(["im.message.receive_v1", "card.action.trigger"], { cardButtons: true, docComments: true, botMenu: false }),
    ["im.message.receive_v1", "card.action.trigger", "drive.notice.comment_add_v1"],
  );
  const dir = tempDir(t, "cfb-features-config-");
  fs.writeFileSync(path.join(dir, "features.json"), JSON.stringify({ botMenu: true }));
  const config = { stateDir: dir, eventKeys: ["im.message.receive_v1"] };
  const features = applyFeatureConfig(config, { dataRoot: "", env: {} });
  assert.equal(config.features, features);
  assert.deepEqual(config.eventKeys, ["im.message.receive_v1", "application.bot.menu_v6"]);
  assert.equal(isFeatureEventKey("card.action.trigger"), true);
  assert.equal(isFeatureEventKey("im.message.receive_v1"), false);
  assert.equal(isFeatureEventKey("im.message.recalled_v1"), false, "recall events must keep flowing to the dispatcher");
  assert.equal(needsGracefulStop("drive.notice.comment_add_v1"), true);
  assert.equal(needsGracefulStop("card.action.trigger"), false);
});

test("v0.10.44 owner guard is read-only and mirrors the bound-owner precedence", async (t) => {
  const dir = tempDir(t, "cfb-owner-");
  const ownerFile = path.join(dir, "owner.json");

  const noOwner = createOwnerGuard({ CONFIG: {}, activeOwnerFile: () => ownerFile });
  assert.equal(await noOwner({ openId: "ou_owner" }), false);
  assert.equal(fs.existsSync(ownerFile), false, "the guard must never bind an owner");

  fs.writeFileSync(ownerFile, JSON.stringify({ primaryOwnerOpenId: "ou_owner", boundAt: "x" }));
  const byOpenId = createOwnerGuard({ CONFIG: {}, activeOwnerFile: () => ownerFile });
  assert.equal(await byOpenId({ openId: "ou_owner" }), true);
  assert.equal(await byOpenId({ openId: "ou_other" }), false);
  assert.equal(await byOpenId({}), false);

  fs.writeFileSync(ownerFile, JSON.stringify({ primaryOwnerOpenId: "ou_otherapp", primaryOwnerUnionId: "on_owner" }));
  const resolved = [];
  const byUnion = createOwnerGuard({
    CONFIG: {},
    activeOwnerFile: () => ownerFile,
    resolveUserUnionId: async (openId) => { resolved.push(openId); return openId === "ou_thisapp" ? "on_owner" : "on_someone"; },
  });
  assert.equal(await byUnion({ openId: "ou_thisapp" }), true, "union_id is resolved when the event only has open_id");
  assert.equal(await byUnion({ openId: "ou_stranger" }), false);
  assert.equal(await byUnion({ openId: "ou_x", unionId: "on_owner" }), true);
  assert.deepEqual(resolved, ["ou_thisapp", "ou_stranger"]);

  assert.deepEqual(readOwnerIdentity({ configuredOwnerOpenId: "on_cfg", ownerFile }), { openId: "", unionId: "on_cfg" });
  assert.deepEqual(readOwnerIdentity({ configuredOwnerOpenId: "ou_cfg", configuredOwnerUnionId: "on_cfg", ownerFile }), { openId: "ou_cfg", unionId: "on_cfg" });
  assert.equal(matchesOwner({ openId: "", unionId: "" }, { openId: "ou_a" }), false);
});

test("v0.10.44 synthetic events carry a real anchor and skip enrichment", async () => {
  const event = buildSyntheticEvent({
    source: "cron",
    anchor: { messageId: "om_anchor", chatId: "oc_chat" },
    chatType: "p2p",
    senderOpenId: "ou_owner",
    senderUnionId: "on_owner",
    text: "  总结今天的新闻  ",
  });
  assert.equal(event.synthetic, true);
  assert.equal(event.event_id, "synthetic_cron_om_anchor");
  assert.equal(event.message_id, "om_anchor");
  assert.equal(event.chat_id, "oc_chat");
  assert.equal(event.chat_type, "p2p");
  assert.equal(event.sender_id, "ou_owner");
  assert.equal(event.message_type, "text");
  assert.deepEqual(JSON.parse(event.content), { text: "  总结今天的新闻  " });
  assert.equal(parseCommand(buildSyntheticEvent({ source: "card", anchor: { messageId: "om_b", chatId: "oc_chat" }, chatType: "group", senderOpenId: "ou_owner", text: "/stop" }).content, {
    extractText: (content) => JSON.parse(content).text,
    engine: "claude",
  }).name, "/stop");

  assert.throws(() => buildSyntheticEvent({ source: "x", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "ou", text: "a" }), /unknown synthetic source/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: {}, chatType: "p2p", senderOpenId: "ou", text: "a" }), /real anchor/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "topic", senderOpenId: "ou", text: "a" }), /chat_type/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "", text: "a" }), /open_id/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "ou", text: "" }), /empty/);
  assert.equal(JSON.parse(buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "ou", text: " \t " }).content).text, " \t ");

  const calls = [];
  const anchor = await sendAnchorMessage(async (args, data) => {
    calls.push({ args, data });
    return { code: 0, data: { message_id: "om_new", chat_id: "oc_dm", msg_type: "text" } };
  }, { receiveIdType: "open_id", receiveId: "ou_owner", text: "📝 文档评论任务", dedupeKey: "doc:evt1" });
  assert.deepEqual(anchor, { messageId: "om_new", chatId: "oc_dm" });
  assert.deepEqual(calls[0].args, ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: "open_id" })]);
  assert.equal(calls[0].data.receive_id, "ou_owner");
  assert.equal(calls[0].data.msg_type, "text");
  assert.equal(JSON.parse(calls[0].data.content).text, "📝 文档评论任务");
  assert.match(calls[0].data.uuid, /^[0-9a-f]{32}$/);

  await assert.rejects(sendAnchorMessage(async () => ({ data: { chat_id: "oc_x" } }), { receiveIdType: "chat_id", receiveId: "oc_x", text: "a" }), /message_id missing/);
  await assert.rejects(sendAnchorMessage(async () => ({}), { receiveIdType: "user_id", receiveId: "u", text: "a" }), /unsupported/);
});

function writeFakeLark(dir) {
  const script = path.join(dir, "fake-lark-events.mjs");
  fs.writeFileSync(script, `
import fs from "node:fs";
import path from "node:path";
const key = process.argv[4];
const samples = {
  "im.message.reaction.created_v1": { type: "im.message.reaction.created_v1", event_id: "evt_msg", message_id: "om_user", chat_id: "oc_chat", chat_type: "p2p", sender_id: "ou_owner", message_type: "text", content: "hi" },
  "card.action.trigger": { type: "card.action.trigger", event_id: "evt_card", message_id: "om_card", chat_id: "oc_chat", operator_id: "ou_owner", action_tag: "button", action_value: "{}" },
  "drive.notice.comment_add_v1": { type: "drive.notice.comment_add_v1", event_id: "evt_doc", file_token: "doc1", file_type: "docx", comment_id: "c1", is_mentioned: true },
};
process.stderr.write("[event] ready event_key=" + key + "\\n");
process.stdout.write(JSON.stringify(samples[key]) + "\\n");
process.stdin.on("end", () => {
  setTimeout(() => {
    fs.writeFileSync(path.join(${JSON.stringify(dir)}, key + ".graceful"), "ok");
    process.exit(0);
  }, 300);
});
process.stdin.resume();
setInterval(() => {}, 1000);
`, "utf8");
  return script;
}

test("v0.10.44 lifecycle routes feature events away from the message queue and stops PreConsume keys gracefully", { timeout: 30_000 }, async (t) => {
  const dir = tempDir(t, "cfb-lifecycle-");
  const script = writeFakeLark(dir);
  const enqueued = [];
  const routed = [];
  const deps = {
    CONFIG: {
      larkCli: { command: process.execPath, argsPrefix: [script] },
      workspace: dir,
      larkProfileHome: "",
      // Not im.message.receive_v1: closing the primary consumer would call process.exit() inside the test.
      eventKeys: ["im.message.reaction.created_v1", "card.action.trigger", "drive.notice.comment_add_v1"],
    },
    log: () => {},
    rememberEvent: () => false,
    eventReplayGuard: { inspect: () => ({ stale: false }) },
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeChildren: new Map(),
    shutdownCallbacks: new Set(),
    terminateProcessTree: () => {},
    releaseSingleInstanceLock: () => {},
    routeSideEvent: (eventKey, event) => { routed.push({ eventKey, eventId: event.event_id }); return true; },
  };
  const lifecycle = createBridgeLifecycle(deps);
  for (const key of deps.CONFIG.eventKeys) lifecycle.startEventConsumer(key);
  t.after(() => {
    for (const { child } of deps.activeChildren.values()) {
      try { child.kill(); } catch {}
    }
  });

  assert.equal(await waitFor(() => enqueued.length === 1 && routed.length === 2), true, `enqueued=${enqueued.length} routed=${routed.length}`);
  assert.equal(enqueued[0].event_id, "evt_msg");
  assert.deepEqual(routed.map((item) => item.eventKey).sort(), ["card.action.trigger", "drive.notice.comment_add_v1"]);

  for (const callback of deps.shutdownCallbacks) await callback();
  assert.equal(await waitFor(() => fs.existsSync(path.join(dir, "drive.notice.comment_add_v1.graceful")), 3000), true, "PreConsume key must exit via stdin EOF before any kill");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(fs.existsSync(path.join(dir, "card.action.trigger.graceful")), false, "other keys keep the old immediate kill");
});

test("v0.10.44 wiring: main, router, parser and run card contain the exact hooks", () => {
  const main = fs.readFileSync(path.join(ROOT, "codex-feishu-bridge.mjs"), "utf8");
  assert.ok(main.split(/\r?\n/).length <= 1500, "main file must stay <= 1500 lines");
  assert.match(main, /import \{ applyFeatureConfig, createInteractionFeatures \} from "\.\/src\/runtime\/interaction-features\.mjs";/);
  assert.match(main, /\};\napplyFeatureConfig\(CONFIG, \{ dataRoot: DEFAULT_DATA_ROOT \}\);\n/);
  assert.match(main, /const canSkipEnrich = rawEvent\?\.synthetic === true \|\| !dispatchControl\.wasQueued/);
  assert.match(main, /cleanupClearedDownloads, activeOwnerFile, routeSideEvent, handleCronCommand,\n\};/);
  assert.match(main, /bridgeRuntime\.interactionFeatures = createInteractionFeatures\(bridgeRuntime\);/);
  assert.match(main, /stats\.answered \+= 1;\n\s+bridgeRuntime\.interactionFeatures\?\.onRunAnswered\(\{ messageId, chatId, text: result\.text \}\);/);
  assert.match(main, /startConsumer\(\);\n\s+bridgeRuntime\.interactionFeatures\?\.start\(\);/);

  const router = fs.readFileSync(path.join(ROOT, "src/commands/router.mjs"), "utf8");
  assert.match(router, /const accessCtx = recordChatScope\(chatId, event\);\n\s+if \(command\.name === "\/cron"\) \{\n\s+await deps\.handleCronCommand\(event, command\);\n\s+return;\n\s+\}\n\s+if \([^\n]*await handleDeletedResidue\(event, command, accessCtx\)\) return;\n\s+if \(CONFIG\.engine === 'antigravity'/);

  const runCard = fs.readFileSync(path.join(ROOT, "src/feishu/cards/run-card.mjs"), "utf8");
  assert.match(runCard, /elements\.push\(\.\.\.runCardButtonElements\(state, CONFIG\)\);\n\s+state\.cardOverflowText = "";/);

  for (const engine of ["codex", "claude", "antigravity"]) {
    assert.deepEqual(parseCommand("/cron add 每天 09:00 早报", { engine }), { name: "/cron", rest: "add 每天 09:00 早报", text: "/cron add 每天 09:00 早报" });
  }
});
