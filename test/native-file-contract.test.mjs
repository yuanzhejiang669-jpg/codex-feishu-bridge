import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { codexAudioOptions } from "../src/codex/audio-input.mjs";
import { discardDownloads } from "../src/attachments/download-path.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { acpAttachmentOptions, antigravityContent } from "../src/antigravity/acp-client.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { deliveryNotice, failedDeliveryStage, observeFileReads } from "../src/attachments/delivery.mjs";
import { bindOwnerUpload } from "../src/attachments/native-upload.mjs";
import { pdf, workbook } from "./fixtures/native-documents.mjs";

const image = fs.readFileSync(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const raw = "  原始请求\n\n\t@A  \r\n";
const caps = { audio: true, image: true, embeddedContext: true };
function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "native-path-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, "uploads");
  const downloads = [];
  const manager = createAttachmentManager({ CONFIG: { workspace, attachmentRelDir: "uploads" },
    isOwnerDm: () => true, safeFilePart: name => name, log() {},
    async runLark(args) {
      const f = path.join(workspace, args[args.indexOf("--output") + 1]);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      downloads.push(f);
      if (f.endsWith("empty")) fs.writeFileSync(f, "");
      else if (f.endsWith("large.bin")) { fs.writeFileSync(f, "x"); fs.truncateSync(f, 55 * 1024 * 1024); }
      else fs.writeFileSync(f, image);
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: f, size_bytes: fs.statSync(f).size + (f.endsWith("bad") ? 1 : 0) } }) };
    },
  });
  const protocol = createAppServerProtocol({ config: {}, attachmentPromptBlock: manager.attachmentPromptBlock });
  const add = (name, data, id, type = "file") => {
    const p = path.join(root, "2026-12-23", id, "01-" + name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
    return bindOwnerUpload({ type, messageId: id, path: p, fileName: name }, root);
  };
  return { protocol, manager, add, downloads, root };
}
const event = (id, file_name) => ({
  chat_type: "p2p", chat_id: "oc_1", message_id: id, message_type: "file", sender_id: "ou_test",
  content: JSON.stringify({ file_key: "file_" + id, file_name }),
});
test("concurrent receipt and send download once per event, preserve separate uploads and fail on a changed owner", async t => {
  const { manager, downloads } = fixture(t);
  const e = event("om_one", "a.png");
  const first = await Promise.all(Array.from({ length: 5 }, () => manager.downloadAllAttachments(e)));
  assert.equal(downloads.length, 1);
  for (const files of first) assert.deepEqual(fs.readFileSync(files[0].path), image);
  await manager.downloadAllAttachments(event("om_two", "a.png"));
  assert.equal(downloads.length, 2);
  e.sender_id = "ou_other";
  await assert.rejects(manager.downloadAllAttachments(e), { code: "SIDE_INPUT" });
});
test("a partial download is not repeated and recall never removes a replaced or copied path", async t => {
  const { manager, downloads, root } = fixture(t);
  const one = event("om_secure", "one.png");
  const [first] = await manager.downloadAllAttachments(one);
  assert.ok(fs.existsSync(first.path));
  discardDownloads(root, [{ ...first }]);
  assert.ok(fs.existsSync(first.path));
  fs.writeFileSync(first.path, "unrelated replacement");
  discardDownloads(root, [first]);
  assert.equal(fs.readFileSync(first.path, "utf8"), "unrelated replacement");
  const post = { ...event("om_partial", "x"), message_type: "post", content: JSON.stringify({
    content: [[{ tag: "file", file_key: "file_a", file_name: "a.txt" }, { tag: "file", file_key: "file_b", file_name: "bad" }]],
  }) };
  const [file] = await manager.downloadAllAttachments(post);
  assert.ok(file);
  assert.equal(post.attachmentFailures.length, 1);
  assert.equal((await manager.downloadAllAttachments(post))[0], file);
  assert.equal(downloads.length, 3);
  discardDownloads(root, [file]);
  assert.equal(fs.existsSync(file.path), false);
});

test("a large owner upload survives unchanged; empty and partial downloads never report success", async t => {
  const { manager, protocol } = fixture(t);
  const files = await manager.downloadAllAttachments(event("om_large", "large.bin"));
  assert.equal(files[0].sizeBytes, 55 * 1024 * 1024);
  const sent = protocol.inputItems({ attachments: files }, raw);
  assert.equal(sent[0].text, raw);
  assert.ok(sent[1].text.includes(files[0].path));
  for (const name of ["bad", "empty"]) {
    const e = event("om_" + name, name);
    assert.deepEqual(await manager.downloadAllAttachments(e), []);
    assert.equal(e.attachmentFailures.length, 1);
  }
});
for (const version of ["0.179.0", "0.180.0"]) test(version + " localImage supplies the path once and preserves original positions of path-only files", async t => {
  const { add, protocol } = fixture(t);
  const first = add("first.png", image, "om_origin_1", "image");
  const other = add("second.pdf", pdf("", "DO_NOT_EXTRACT"), "om_origin_2");
  const client = { nativeCliVersion: version, request: () => assert.fail("image-only catalog lookup") };
  for (const files of [[first], [first, other]]) {
    const opts = await codexAudioOptions(client, "example", files);
    for (const items of [protocol.inputItems({ attachments: files }, raw, opts),
      protocol.steerParams("t", "r", { attachments: files }, raw, opts).input]) {
      assert.deepEqual(items.at(-1), { type: "localImage", path: first.path });
      assert.equal(items[0].text, raw);
      assert.equal(items.length, files.length + 1);
      assert.ok(items.filter(b => b.type === "text").every(b => !b.text.includes(first.path)));
      if (files.length > 1) {
        assert.ok(items[1].text.includes(other.path));
        assert.match(items[1].text, /2\. second\.pdf/);
      }
    }
  }
  assert.deepEqual(protocol.inputItems({ attachments: [first] }, "", { version }),
    [{ type: "localImage", path: first.path }]);
  const unknown = protocol.inputItems({ attachments: [first] }, raw, {});
  assert.equal(unknown[0].text, raw);
  assert.ok(unknown[1].text.includes(first.path));
});

test("Claude inline content carries a single editable path without repeating names or bytes", t => {
  const { add } = fixture(t);
  const first = add("first.png", image, "om_photo", "image");
  const other = add("文档.pdf", pdf("", "CONTENT_067"), "om_paper");
  const cl = claudeContent(raw, [first, other]);
  assert.equal(cl[0].text, raw);
  assert.equal(cl.length, 4);
  assert.deepEqual(JSON.parse(cl[1].text.split("\n").slice(1).join("\n")), [{path:first.path}, {path:other.path}]);
  assert.deepEqual(cl.slice(2).map(b => b.type), ["image","document"]);
  const renamed = claudeContent(raw, [{...other, fileName:"other.pdf"}]);
  assert.match(renamed[1].text, /other\.pdf/);
});

test("verified uploads are deduplicated by origin, not identical bytes; mixed opaque files keep their original locations", t => {
  const { add, protocol } = fixture(t);
  const a = add("无扩展名", image, "om_img_1");
  const b = add("a.bin", image, "om_img_2");
  const x = add("公式 #1.xlsx", workbook("CELL_047"), "om_table");
  const paper = add("扫描(1).pdf", pdf("", "FORMULA_047"), "om_pdf");
  const code = add("中文 文件.c", "/* RAW_BODY_047 */", "om_code");
  const bad = add("unknown.jpg", Buffer.from([0, 0, 3, 4]), "om_binary", "image");
  const files = [x, a, paper, b, { ...a }, code, bad];
  const co = protocol.inputItems({ attachments: files }, raw);
  const cl = claudeContent(raw, files);
  let summary;
  const ag = antigravityContent(raw, files, { promptCapabilities: caps, onAttachments: s => { summary = s; } });
  assert.deepEqual(ag.slice(1).map(v => v.type), ["resource_link", "image", "resource", "image", "resource_link", "resource_link"]);
  assert.match(summary, /原生引用，ACP 传路径/);
  assert.equal(cl.filter(v => v.type === "document").length, 1);
  assert.deepEqual(cl.filter(v => v.type !== "text").map(v => v.type), ["image", "document", "image"]);
  for (const parts of [co, cl, ag]) {
    assert.equal(parts.filter(p => ["image", "localImage"].includes(p.type)).length, 2);
    const text = parts.filter(p => p.type === "text").map(p => p.text).join("\n");
    assert.ok(text.startsWith(raw));
    assert.doesNotMatch(text, /RAW_BODY_047|FORMULA_047|CELL_047|ffmpeg|read_file/);
    assert.ok(text.split("om_code").length <= 2);
    assert.ok(JSON.stringify(parts).includes("om_table"));
  }
  assert.deepEqual(Buffer.from(ag[3].resource.blob, "base64"), fs.readFileSync(paper.path));
  assert.deepEqual(Buffer.from(cl.find(x => x.type === "document").source.data, "base64"), fs.readFileSync(paper.path));
  assert.deepEqual(Buffer.from(ag[2].data, "base64"), image);
});
test("only successful native read events with a selected path can advance an attachment receipt", t => {
  const { add } = fixture(t);
  const one = add("英文 #1.pdf", pdf("", "A"), "om_first");
  const two = add("table.xlsx", workbook("B"), "om_second");
  const receipts = [];
  const event = observeFileReads([one, two], label => receipts.push(label));
  event({ type: "tool_start", name: "Read", id: "a", input: {} });
  event({ type: "tool_update", name: "Read", id: "a", input: { file_path: two.path } });
  event({ type: "tool_call", update: { toolCallId: "b", kind: "read", rawInput: { Path: one.path } } });
  event({ type: "tool_call_update", update: { toolCallId: "b", status: "failed" } });
  event({ type: "tool_call", update: { toolCallId: "c", kind: "execute", rawInput: { path: one.path }, status: "completed" } });
  event({ type: "tool_start", name: "Read", id: "bad", input: { file_path: two.path + ".other" } });
  event({ type: "tool_end", id: "bad", name: "Read", error: false });
  assert.equal(receipts.length, 0);
  event({ type: "tool_end", id: "a", name: "Read", error: false });
  event({ type: "tool_end", id: "a", name: "Read", error: false });
  assert.equal(receipts.length, 1);
  assert.match(receipts[0], /第 2 份/);
  event({ type: "tool_call", update: { toolCallId: "d", name: "read_file", rawInput: { path: one.path } } });
  event({ type: "tool_call_update", update: { toolCallId: "d", status: "completed" } });
  assert.equal(receipts.length, 2);
  assert.match(receipts[1], /第 1,2 份.*未确认/);
  assert.doesNotMatch(receipts[1], /xlsx|pdf|om_first/);
  assert.equal(deliveryNotice("", "accepted", receipts[1]), receipts[1]);
  assert.match(deliveryNotice("label", failedDeliveryStage("sending", { rpcCode: -32602 })), /拒绝/);
  assert.match(deliveryNotice("label", failedDeliveryStage("sending", { code: "EPIPE" })), /未确认/);
  assert.match(deliveryNotice("label", failedDeliveryStage("accepted", { code: "EPIPE" })), /已受理/);
});

test("Claude expands a verified UTF-16LE BOM reference without injecting the body or re-encoding bytes", t => {
  const { add } = fixture(t);
  const buf = Buffer.from("\ufeff中文正文 FIXTURE_UTF", "utf16le");
  const f = add("正文.txt", buf, "om_utfle");
  const be = add("be.txt", Buffer.from(buf).swap16(), "om_utfbe");
  const other = add("utf32.txt", Buffer.from([255, 254, 0, 0, 65, 0, 0, 0]), "om_utf32");
  const ctrl = add("C# 笔记.md", "不展开", "om_sharp");
  const old = process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
  t.after(() => { if (old === undefined) delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
    else process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = old; });
  const items = claudeContent(raw, [f, be, other, ctrl]);
  assert.equal(items.at(-1).text, '@"' + f.path + '"');
  assert.deepEqual(JSON.parse(items[1].text.split("\n")[1]).map(row => row.path), [be.path, other.path, ctrl.path]);
  assert.doesNotMatch(JSON.stringify(items), /FIXTURE_UTF|中文正文|不展开/);
  assert.deepEqual(fs.readFileSync(f.path), buf);
});

for (const version of ["1.6.3", "1.6.4", "1.6.6"]) test(`agy ${version} inline bounds cover all media, preserve order and leave other versions to the CLI`, t => {
  const { add } = fixture(t);
  const build = (size, name, header) => {
    const file = add(name, header, "om_bound_" + size);
    fs.truncateSync(file.path, size);
    return bindOwnerUpload({ path: file.path, messageId: file.messageId, type: "file" }, path.resolve(file.path, "../../.."));
  };
  const paper = build(20 << 20, "原稿.pdf", pdf("", "X"));
  const wav = build((10 << 20) + 1, "录音.wav", "RIFF....WAVE");
  const photo = build((20 << 20) + 1, "图.png", image);
  const movie = build(10 << 20, "短片.mp4", Buffer.from("\0\0\0\x18ftypisom"));
  const options = acpAttachmentOptions({ runtime: { agentInfo: { version }, agentCapabilities: { promptCapabilities: caps } } });
  let notice;
  const body = antigravityContent(raw, [paper, wav, photo, movie], { ...options, onAttachments: s => { notice = s; } });
  assert.deepEqual(body.map(x => x.type), ["text", "resource", "resource_link", "resource_link", "resource", "text"]);
  assert.equal(body[0].text, raw);
  assert.deepEqual(JSON.parse(body.at(-1).text).attachmentPaths, [paper.path, movie.path]);
  assert.match(notice, /合计直传上限 30 MiB/);
  assert.match(notice, /单件直传上限 20 MiB/);
  assert.equal(body[1].resource.blob, fs.readFileSync(paper.path).toString("base64"));
  assert.equal(body[2].name, path.basename(wav.path));
  assert.equal(antigravityContent(raw, [photo], { ...options, version: "future" })[1].type, "image");
});

for (const version of ["1.6.3", "1.6.4", "1.6.6"]) test(`H84-13 agy ${version} preserves editable addresses for inline uploads once without changing slash input`, t => {
  const { add } = fixture(t);
  const photo = add("图片 #1.png", image, "om_acp_photo", "image");
  const paper = add("论文.pdf", pdf("", "PRIVATE_ACP_SENTINEL"), "om_acp_pdf");
  const other = add("日程.xlsx", workbook("PRIVATE_ACP_CELL"), "om_acp_link");
  const command = "/goal " + raw;
  const options = acpAttachmentOptions({ runtime: { agentInfo: { version }, agentCapabilities: { promptCapabilities: caps } } });
  const result = antigravityContent(command, [photo, other, { ...photo }, paper], options);
  assert.deepEqual(result.map(x => x.type), ["text", "image", "resource_link", "resource", "text"]);
  assert.equal(result[0].text, command);
  assert.deepEqual(JSON.parse(result.at(-1).text), { attachmentPaths: [photo.path, paper.path] });
  assert.doesNotMatch(result.at(-1).text, /PRIVATE_ACP_|om_acp_link/);
  assert.equal(result[1].data, image.toString("base64"));
  assert.equal(result[3].resource.blob, fs.readFileSync(paper.path).toString("base64"));
  const unverified = antigravityContent(command, [JSON.parse(JSON.stringify(photo))], options);
  assert.deepEqual(unverified.filter(x => x.type === "text").map(x => x.text), [command]);
  assert.deepEqual(antigravityContent(raw, [], options), [{ type: "text", text: raw }]);
  for (const version of [undefined, "future"]) {
    const payload = antigravityContent(command, [photo, other, paper], { ...options, version });
    assert.deepEqual(payload.map(x => x.type), ["text", "image", "resource_link", "resource"]);
    assert.equal(payload[0].text, command);
  }
});

test("an unadvertised ACP image capability falls back to a native link, with no invented read evidence", t => {
  const { add } = fixture(t);
  const photo = add("原图.png", image, "om_photo", "image");
  for (const promptCapabilities of [{}, { image: false }]) {
    let label;
    const payload = antigravityContent(raw, [photo], { promptCapabilities, onAttachments: v => { label = v; } });
    assert.equal(payload[1].type, "resource_link");
    assert.match(deliveryNotice(label, "local"), /尚未提交/);
    assert.match(deliveryNotice(label, "sending"), /等待原生回执/);
    assert.match(deliveryNotice(label, "accepted"), /读取情况未确认/);
    assert.doesNotMatch(label, /已读取|已理解|已提取|原生图片/);
  }
});
