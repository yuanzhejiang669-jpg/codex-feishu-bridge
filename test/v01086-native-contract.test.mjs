import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCommand } from "../src/commands/parser.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { prepareCardEvent, extractCardContent } from "../src/feishu/card-content.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { isOwnerUpload } from "../src/attachments/native-upload.mjs";
import { attachmentFailureReason, partitionVisionAttachments } from "../src/attachments/vision-guard.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { antigravityContent, acpPromptCapabilities } from "../src/antigravity/acp-client.mjs";

const engines = ["codex", "claude", "antigravity"];
const content = fs.readFileSync(new URL("../docs/native-capability-matrix.md", import.meta.url), "utf8");
const parser = fs.readFileSync(new URL("../src/commands/parser.mjs", import.meta.url), "utf8");
const rows = [...content.matchAll(/^\| `\/(\w+)` \| (\S+) \| (\S+) \| (\S+) \|/gm)];
const names = [...new Set([...parser.matchAll(/["']\/(\w+)["']/g)].map(m => m[1]))].sort();

test("H86-06 matrix covers the actual Bridge command names, including aliases", () => {
  assert.deepEqual(rows.map(m => m[1]).sort(), names);
  assert.equal(rows.length * engines.length, 126);
});

for (const [i, engine] of engines.entries()) {
  test("H86-06 " + engine + " routing, collisions and unregistered skills match the documented boundary", () => {
    for (const row of rows) {
      const route = row[2 + i];
      assert.ok(["本地", "原生", "适配", "提示", "转交"].includes(route));
      const input = "/" + row[1];
      const parsed = parseCommand(input, { engine });
      assert.equal(parsed?.name || null, route === "转交" ? null : input, engine + " " + input);
    }
    const sections = [...content.matchAll(/^- 飞桥识别 (.+)\r?\n- 原样转交 (.+)/gm)];
    assert.equal(sections.length, 3);
    const sample = new Set();
    for (const kind of [1, 2]) {
      for (const [, cmd] of sections[i][kind].matchAll(/`(\/[a-zA-Z0-9_:-]+)`/g)) {
        assert.ok(!sample.has(cmd), cmd);
        sample.add(cmd);
        assert.equal(parseCommand(cmd + " 原文", { engine })?.name || null, kind === 1 ? cmd : null, cmd);
      }
    }
    assert.equal(sample.size, [72, 44, 12][i]);
    assert.equal(parseCommand("/user-skill:foo  @me\n\tsecret: OK ", { engine }), null);
  });
}

test("H86-07 unsupported Codex compact arguments cannot trigger a silent compaction", async () => {
  const replies = [];
  let ran = false;
  const router = createCommandRouter({
    CONFIG: { engine: "codex" }, recordChatScope: () => ({}), log() {},
    compactAppServerThread: () => { ran = true; }, sendText: async (_, text) => replies.push(text),
  });
  const e = { chat_id: "oc_fixture", message_id: "om_fixture", chat_type: "p2p", sender_id: "ou_fixture" };
  await router.handleCommand(e, parseCommand("/compact only these facts"));
  assert.equal(ran, false);
  assert.match(replies.join(" "), /未压缩.*未提交/);
});

function uploadFixture(t, options = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cfb86-native-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const CONFIG = { workspace, attachmentRelDir: "incoming", ...options };
  const bodies = new Map();
  const event = i => ({ message_id: "om_" + i, chat_id: "oc_fixture", chat_type: "p2p", sender_id: "ou_owner",
    message_type: "file", content: JSON.stringify({ file_key: "file_" + i, file_name: i + ".bin" }) });
  const runtime = { CONFIG, log() {}, safeFilePart: s => s, isOwnerDm: (_, e) => e.sender_id === "ou_owner",
    async runLark(args) {
      const field = flag => args[args.indexOf(flag) + 1];
      const filename = path.join(workspace, field("--output"));
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      const data = bodies.get(field("--file-key")) || Buffer.from("sample");
      fs.writeFileSync(filename, data.header || data);
      if (data.header) fs.truncateSync(filename, data.size);
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: filename } }) };
    },
    pendingAttachmentStore: createPendingAttachmentStore({ maxPendingAttachments: CONFIG.maxPendingAttachments }),
    attachmentIntake: {},
  };
  Object.assign(runtime, createAttachmentManager(runtime));
  const upload = async (key, data, extra = {}) => {
    if (data) bodies.set("file_" + key, data);
    const e = { ...event(key), ...extra };
    const files = await runtime.downloadAllAttachments(e);
    return { e, files };
  };
  return { runtime, upload, event, store: runtime.pendingAttachmentStore };
}

test("H86-08 61 private messages retain their original order through ordinary staging and side selection", async t => {
  const f = uploadFixture(t);
  const materials = createSideMaterials(f.runtime, Date.now);
  const chat = "oc_fixture";
  for (let i = 1; i <= 61; ++i) {
    const { e, files } = await f.upload(i, null, { enqueueSeq: i });
    assert.ok(isOwnerUpload(files[0]));
    materials.observe(e, null);
    assert.equal(f.store.add(chat, files).droppedCount, 0);
  }
  assert.equal(f.store.cleanup(chat).length, 61);
  const submit = { ...f.event(62), message_type: "text", content: "/btw test", enqueueSeq: 62 };
  materials.observe(submit, { name: "/btw", rest: "test" });
  const result = await materials.collect(submit, null);
  assert.deepEqual(result.map(x => x.enqueueSeq), Array.from({ length: 61 }, (_, i) => i + 1));
  assert.equal(f.store.cleanup(chat).length, 0);
});

test("H86-08 forwarded cards retain more than 24 pictures and adjacent image tags never supply a prompt", async t => {
  const f = uploadFixture(t);
  const keys = Array.from({ length: 31 }, (_, i) => "img_test_" + i);
  for (const content of [
    "<card>" + keys.map(key => '<img key="' + key + '"/>').join("") + "</card>",
    { body: { elements: keys.map(img_key => ({ tag: "img", img_key })) } },
  ]) {
    const e = { ...f.event("card"), message_type: "interactive", content };
    const prepared = prepareCardEvent(e, f.runtime.isOwnerDm);
    assert.deepEqual(prepared.cardImageKeys, keys);
    assert.equal(prepared.cardHasBody, false);
    assert.deepEqual((await f.runtime.downloadAllAttachments(e)).map(x => x.fileKey), keys);
    const group = prepareCardEvent({ ...e, chat_type: "group" }, f.runtime.isOwnerDm);
    assert.equal(group.cardImageKeys.length, 24);
    assert.equal(extractCardContent(content).truncated, true);
  }
});

test("H86-08 verified downloads do not inherit old count or size defaults, explicit limits still apply", async t => {
  const f = uploadFixture(t);
  const big = { header: Buffer.from("plain"), size: 51 * 1024 * 1024 };
  const { files } = await f.upload(1, big);
  assert.equal(files.length, 1);
  assert.equal(files[0].sizeBytes, big.size);
  const other = await f.upload(2, big, { sender_id: "ou_other" });
  const group = await f.upload(3, big, { chat_type: "group" });
  for (const result of [other, group]) {
    assert.equal(result.files.length, 0);
    assert.equal(result.e.attachmentFailures[0].reason, "too_large");
  }
  const explicit = uploadFixture(t, { maxFileAttachmentBytes: 16, maxPendingAttachments: 1 });
  const rejected = await explicit.upload(1, Buffer.alloc(17));
  assert.equal(rejected.files.length, 0);
  assert.equal(rejected.e.attachmentFailures[0].maxBytes, 16);
  const two = [...(await explicit.upload(2)).files, ...(await explicit.upload(3)).files];
  assert.equal(explicit.store.add("oc_fixture", two).droppedCount, 1);
  const spoof = Array.from({ length: 51 }, (_, i) => ({ ...JSON.parse(JSON.stringify(files[0])), messageId: "om_x" + i }));
  assert.equal(f.store.add("oc_spoof", spoof).droppedCount, 1);
  assert.match(attachmentFailureReason({ detail: "Feishu code 234037" }), /100 MB/);
});

test("H86-08 a large file-disguised PNG is promoted before native dispatch, with explicit budgets respected", async t => {
  const f = uploadFixture(t);
  const png = { header: Buffer.from("89504e470d0a1a0a0000000d", "hex"), size: 21 * 1024 * 1024 };
  const { files } = await f.upload(1, png);
  assert.equal(files[0].type, "image");
  assert.equal(partitionVisionAttachments(files).inlineImages.length, 1);
  assert.equal(partitionVisionAttachments(files, { maxSingleBytes: 1024 }).demotedImages[0].reason, "too_large");
  assert.equal(partitionVisionAttachments(files, { maxTotalBytes: 1024 }).demotedImages[0].reason, "total_size_limit");
  const copy = JSON.parse(JSON.stringify(files));
  assert.equal(partitionVisionAttachments(copy).demotedImages[0].reason, "too_large");
});

test("H86-08 a Feishu 234037 download rejection keeps its origin for ordinary and independent prompts", async t => {
  const f = uploadFixture(t);
  const e = f.event("blocked");
  const failure = { kind: "file", reason: "download_failed", detail: "234037 file size exceeds limit", fileName: "video" };
  f.runtime.downloadAllAttachments = async source => { source.attachmentFailures = [failure]; return []; };
  f.runtime.enrichEvent = async source => source;
  const m = createSideMaterials(f.runtime, Date.now);
  await assert.rejects(m.collect(e), error => error.platformLimit && /飞书.*100 MB.*未取得/.test(error.message));
  assert.match(f.runtime.formatAttachmentFailureNotice([failure]), /飞书.*100 MB.*拆分/);
});

test("H86-09 PDF, audio and MP4 use native blocks only for verified owners and matching transports", async t => {
  const f = uploadFixture(t);
  const bytes = [Buffer.from("%PDF-1.4\nfixture"), Buffer.from("OggS-sample"), Buffer.from("0000ftypisomAAAA")];
  const files = [];
  for (const [i, data] of bytes.entries()) files.push(...(await f.upload(i + 1, data)).files);
  const original = "/goal   preserve\n  @name\n";
  const blocks = claudeContent(original, files, { nativeCommand: true });
  assert.equal(blocks.at(-1).text, original);
  assert.equal(blocks.filter(b => b.type === "document").length, 1);
  assert.deepEqual(Buffer.from(blocks.find(b => b.type === "document").source.data, "base64"), bytes[0]);
  const promptCapabilities = acpPromptCapabilities({ runtime: { agentCapabilities: { promptCapabilities: { audio: true, embeddedContext: true } } } });
  const ag = antigravityContent("content", files, { promptCapabilities });
  const native = ag.filter(b => ["resource", "audio"].includes(b.type));
  assert.deepEqual(native.map(b => b.resource?.mimeType || b.mimeType), ["application/pdf", "audio/ogg", "video/mp4"]);
  assert.deepEqual(native.map(b => Buffer.from(b.resource?.blob || b.data, "base64")), bytes);
  assert.equal(ag.filter(b => b.type === "resource_link").length, 0);
  assert.equal(antigravityContent("test", files).filter(b => b.type === "resource_link").length, 3);
  assert.equal(antigravityContent("test", files, { promptCapabilities: { audio: true } }).filter(b => b.type === "resource_link").length, 2);
  const forged = JSON.parse(JSON.stringify(files));
  assert.ok(!claudeContent("test", forged).some(b => b.type === "document"));
  assert.equal(antigravityContent("test", forged, { promptCapabilities }).filter(b => b.type === "resource_link").length, 3);
  fs.appendFileSync(files[0].path, "changed");
  assert.throws(() => claudeContent("test", files), { code: "SIDE_INPUT" });
  assert.throws(() => antigravityContent("test", files, { promptCapabilities }), { code: "SIDE_INPUT" });
});
