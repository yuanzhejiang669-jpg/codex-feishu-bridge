import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  detectAttachmentFormatFromBuffer,
  detectImageFormatFromBuffer,
  detectImageFormatFromFile,
  partitionVisionAttachments,
} from "../src/attachments/vision-guard.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_BYTES = Buffer.from("RIFF\x12\x00\x00\x00WEBPVP8 ", "latin1");
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00", "latin1");

test("v0.10.62: detectImageFormatFromBuffer identifies JPEG, PNG, WebP, GIF and rejects plain text", () => {
  assert.deepEqual(detectImageFormatFromBuffer(JPEG_BYTES), { ext: ".jpg", mimeType: "image/jpeg" });
  assert.deepEqual(detectImageFormatFromBuffer(PNG_BYTES), { ext: ".png", mimeType: "image/png" });
  assert.deepEqual(detectImageFormatFromBuffer(WEBP_BYTES), { ext: ".webp", mimeType: "image/webp" });
  assert.deepEqual(detectImageFormatFromBuffer(GIF_BYTES), { ext: ".gif", mimeType: "image/gif" });
  assert.equal(detectImageFormatFromBuffer(Buffer.from('{"ok":true}')), null);
});

test("v0.10.62: downloadImageAttachments adds real image extension from magic bytes and feeds native vision across Codex, Claude, and Antigravity", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01062-img-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const samples = {
    img_v3_0218c_jpegkeyg: JPEG_BYTES,
    img_v3_0218c_pngkeyg: PNG_BYTES,
    img_v3_0218c_webpkeyg: WEBP_BYTES,
  };

  const manager = createAttachmentManager({
    CONFIG: { workspace: dir, attachmentRelDir: ".att", maxFileAttachmentBytes: 10_000_000 },
    log: () => {},
    safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]/g, "_"),
    runLark: async (args) => {
      const fileKey = args[args.indexOf("--file-key") + 1];
      const relOut = args[args.indexOf("--output") + 1];
      const absOut = path.resolve(dir, relOut);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, samples[fileKey]);
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: absOut } }), stderr: "" };
    },
  });

  const event = {
    message_id: "om_v01062_1",
    message_type: "post",
    content: JSON.stringify({
      title: "",
      content: [[
        { tag: "img", image_key: "img_v3_0218c_jpegkeyg" },
        { tag: "img", image_key: "img_v3_0218c_pngkeyg" },
        { tag: "img", image_key: "img_v3_0218c_webpkeyg" },
      ]],
    }),
  };

  const attachments = await manager.downloadAllAttachments(event);
  assert.equal(attachments.length, 3);
  assert.match(attachments[0].path, /\.jpg$/);
  assert.equal(attachments[0].mimeType, "image/jpeg");
  assert.match(attachments[1].path, /\.png$/);
  assert.equal(attachments[1].mimeType, "image/png");
  assert.match(attachments[2].path, /\.webp$/);
  assert.equal(attachments[2].mimeType, "image/webp");
  assert.ok(attachments.every((a) => fs.existsSync(a.path)));

  // Codex app-server protocol emits localImage for all 3
  const protocol = createAppServerProtocol({
    config: { workspace: dir, codexSandbox: "danger-full-access" },
    effectiveSessionSettings: () => ({ model: "gpt-6.3-astra", provider: "openai", reasoning: "high" }),
    serviceTierForThreadSettings: () => "",
    serviceTierForTurnSettings: () => "",
    userTextFromContent: (v) => String(v || ""),
    attachmentPromptBlock: () => "",
  });
  const codexItems = protocol.inputItems({ ...event, attachments }, "看这三张图");
  const codexImages = codexItems.filter((item) => item.type === "localImage");
  assert.equal(codexImages.length, 3);
  assert.deepEqual(codexImages.map((i) => i.path), attachments.map((a) => a.path));

  // Claude emits base64 image blocks with accurate media_type
  const claudeBlocks = claudeContent("看这三张图", attachments);
  const claudeImages = claudeBlocks.filter((b) => b.type === "image");
  assert.equal(claudeImages.length, 3);
  assert.deepEqual(claudeImages.map((b) => b.source.media_type), ["image/jpeg", "image/png", "image/webp"]);

  // Antigravity emits native ACP image blocks with accurate mimeType
  const agBlocks = antigravityContent("看这三张图", attachments, { promptCapabilities: { image: true } });
  const agImages = agBlocks.filter((b) => b.type === "image");
  assert.equal(agImages.length, 3);
  assert.deepEqual(agImages.map((b) => b.mimeType), ["image/jpeg", "image/png", "image/webp"]);
});

test("v0.10.62: partitionVisionAttachments handles pre-existing extensionless images and corrects mislabeled extensions via magic bytes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01062-magic-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const extensionlessJpg = path.join(dir, "01-img_v3_0218c_noextg");
  const mislabeledPng = path.join(dir, "actually-png.jpg");
  fs.writeFileSync(extensionlessJpg, JPEG_BYTES);
  fs.writeFileSync(mislabeledPng, PNG_BYTES);

  assert.deepEqual(detectImageFormatFromFile(extensionlessJpg), { ext: ".jpg", mimeType: "image/jpeg" });

  const part = partitionVisionAttachments([
    { type: "image", path: extensionlessJpg },
    { type: "image", path: mislabeledPng },
  ]);
  assert.equal(part.inlineImages.length, 2);
  assert.equal(part.files.length, 0);
  assert.equal(part.inlineImages[0].mimeType, "image/jpeg");
  assert.equal(part.inlineImages[1].mimeType, "image/png");
});

test("v0.10.62: downloadFileAttachments promotes extensionless image files via magic bytes and appends extension", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01062-fileimg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const manager = createAttachmentManager({
    CONFIG: { workspace: dir, attachmentRelDir: ".att", maxFileAttachmentBytes: 10_000_000 },
    log: () => {},
    safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]/g, "_"),
    runLark: async (args) => {
      const relOut = args[args.indexOf("--output") + 1];
      const absOut = path.resolve(dir, relOut);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, PNG_BYTES);
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: absOut } }), stderr: "" };
    },
  });

  const items = await manager.downloadAllAttachments({
    message_id: "om_v01062_file",
    message_type: "file",
    content: JSON.stringify({ file_key: "file_v3_rawimg", file_name: "raw_upload" }),
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].type, "image");
  assert.equal(items[0].promotedFromFile, true);
  assert.equal(items[0].mimeType, "image/png");
  assert.match(items[0].path, /\.png$/);
  assert.equal(fs.existsSync(items[0].path), true);
});

test("v0.10.62: extensionless Feishu audio, video, and PDF attachments get real extensions and MIME types via magic bytes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-v01062-media-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const OGG_BYTES = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00", "latin1");
  const MP4_BYTES = Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00", "latin1");
  const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n", "latin1");
  const M4A_BYTES = Buffer.from("\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00", "latin1");

  assert.deepEqual(detectAttachmentFormatFromBuffer(OGG_BYTES), { ext: ".ogg", mimeType: "audio/ogg", kind: "audio" });
  assert.deepEqual(detectAttachmentFormatFromBuffer(MP4_BYTES), { ext: ".mp4", mimeType: "video/mp4", kind: "video" });
  assert.deepEqual(detectAttachmentFormatFromBuffer(PDF_BYTES), { ext: ".pdf", mimeType: "application/pdf", kind: "document" });
  assert.deepEqual(detectAttachmentFormatFromBuffer(M4A_BYTES), { ext: ".m4a", mimeType: "audio/mp4", kind: "audio" });

  const payloads = {
    file_v3_voice: OGG_BYTES,
    file_v3_clip: MP4_BYTES,
    file_v3_paper: PDF_BYTES,
  };
  const manager = createAttachmentManager({
    CONFIG: { workspace: dir, attachmentRelDir: ".att", maxFileAttachmentBytes: 10_000_000 },
    log: () => {},
    safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]/g, "_"),
    runLark: async (args) => {
      const fileKey = args[args.indexOf("--file-key") + 1];
      const relOut = args[args.indexOf("--output") + 1];
      const absOut = path.resolve(dir, relOut);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, payloads[fileKey]);
      return { code: 0, stdout: JSON.stringify({ data: { saved_path: absOut } }), stderr: "" };
    },
  });

  const voice = await manager.downloadAllAttachments({
    message_id: "om_voice_1",
    message_type: "audio",
    content: JSON.stringify({ file_key: "file_v3_voice", file_name: "voice_note", duration: 4200 }),
  });
  assert.equal(voice.length, 1);
  assert.equal(voice[0].type, "audio");
  assert.equal(voice[0].mimeType, "audio/ogg");
  assert.match(voice[0].path, /\.ogg$/);
  assert.equal(fs.existsSync(voice[0].path), true);

  const video = await manager.downloadAllAttachments({
    message_id: "om_video_1",
    message_type: "media",
    content: JSON.stringify({ file_key: "file_v3_clip", file_name: "raw_clip", duration: 9000 }),
  });
  assert.equal(video.length, 1);
  assert.equal(video[0].type, "video");
  assert.equal(video[0].mimeType, "video/mp4");
  assert.match(video[0].path, /\.mp4$/);
  assert.equal(fs.existsSync(video[0].path), true);

  const pdf = await manager.downloadAllAttachments({
    message_id: "om_pdf_1",
    message_type: "file",
    content: JSON.stringify({ file_key: "file_v3_paper", file_name: "downloaded_doc" }),
  });
  assert.equal(pdf.length, 1);
  assert.equal(pdf[0].type, "file");
  assert.equal(pdf[0].mimeType, "application/pdf");
  assert.match(pdf[0].path, /\.pdf$/);
  assert.equal(fs.existsSync(pdf[0].path), true);
});
