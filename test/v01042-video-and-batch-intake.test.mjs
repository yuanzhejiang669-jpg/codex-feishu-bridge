import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createAttachmentIntake } from "../src/attachments/intake.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { chatIdOf, eventIdOf, isRecallEvent, messageIdOf, messageTypeOf } from "../src/feishu/events.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";
import { claudeContent } from "../src/claude/bridge-runner.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";

function makeTmpDir(prefix = "v01042-video-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeLarkRunner(dir, { delayMs = 15, sizesByKey = {}, failKeys = new Set(), onCall = null } = {}) {
  return async (args) => {
    onCall?.(args);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const key = args[args.indexOf("--file-key") + 1];
    const type = args[args.indexOf("--type") + 1];
    if (failKeys.has(key)) {
      return { code: 1, stdout: "", stderr: "i/o timeout" };
    }
    const out = args[args.indexOf("--output") + 1];
    const abs = path.join(dir, out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const byteLen = Number(sizesByKey[key] ?? 256);
    fs.writeFileSync(abs, Buffer.alloc(byteLen, type === "image" ? 0x22 : 0x55));
    return {
      code: 0,
      stdout: JSON.stringify({ data: { saved_path: abs, size_bytes: byteLen } }),
      stderr: "",
    };
  };
}

test("v0.10.42: parses real Feishu <video> XML without downloading cover thumbnail or treating XML as user text", async () => {
  const dir = makeTmpDir();
  try {
    const larkCalls = [];
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 50 * 1024 * 1024,
        maxMediaAttachmentBytes: 100 * 1024 * 1024,
        attachmentDownloadConcurrency: 6,
        engine: "antigravity",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: createFakeLarkRunner(dir, {
        delayMs: 5,
        onCall: (args) => larkCalls.push(args),
      }),
    });

    const realVideoXml = '<video key="file_v3_00186_1dcd083f-7518-4ba7-9296-0653e2724b8g" name="Screenrecorder-2026-12-08-08-08-14-783.mp4" duration="12s" cover_image_key="img_v3_02186_59f30faa-ef7c-4d67-aee7-9c1fdcb8fb7g"/>';
    const event = {
      message_id: "om_video_real_1",
      message_type: "media",
      content: realVideoXml,
    };

    assert.equal(mgr.userTextFromContent(realVideoXml, "media"), "");
    assert.equal(mgr.userTextFromContent(realVideoXml), "");
    assert.deepEqual(mgr.imageKeysFromContent(realVideoXml, "media"), []);
    assert.deepEqual(mgr.imageKeysFromContent(realVideoXml), []);

    const downloaded = await mgr.downloadAllAttachments(event);
    assert.equal(downloaded.length, 1);
    assert.equal(larkCalls.length, 1, "must download ONLY the video file, never cover_image_key");
    assert.equal(larkCalls[0][larkCalls[0].indexOf("--type") + 1], "file");
    assert.equal(larkCalls[0][larkCalls[0].indexOf("--file-key") + 1], "file_v3_00186_1dcd083f-7518-4ba7-9296-0653e2724b8g");

    const item = downloaded[0];
    assert.equal(item.type, "video");
    assert.equal(item.sourceKind, "media");
    assert.equal(item.mediaKind, "video");
    assert.equal(item.duration, "12s");
    assert.equal(item.mimeType, "video/mp4");
    assert.equal(item.fileName, "Screenrecorder-2026-12-08-08-08-14-783.mp4");
    assert.equal(fs.existsSync(item.path), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: parses raw JSON media/audio and rich-text post mixing text, real image, and embedded <video>", async () => {
  const dir = makeTmpDir();
  try {
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 50 * 1024 * 1024,
        maxMediaAttachmentBytes: 100 * 1024 * 1024,
        engine: "codex",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: createFakeLarkRunner(dir, { delayMs: 5 }),
    });

    const jsonMedia = JSON.stringify({
      file_key: "file_v3_json_vid",
      image_key: "img_v3_cover_skip",
      file_name: "demo.mp4",
      duration: 19000,
    });
    assert.equal(mgr.userTextFromContent(jsonMedia, "media"), "");
    assert.deepEqual(mgr.imageKeysFromContent(jsonMedia, "media"), []);
    assert.deepEqual(mgr.imageKeysFromContent(jsonMedia), []);
    const mediaDownloaded = await mgr.downloadAllAttachments({
      message_id: "om_json_media",
      message_type: "media",
      content: jsonMedia,
    });
    assert.equal(mediaDownloaded.length, 1);
    assert.equal(mediaDownloaded[0].type, "video");
    assert.equal(mediaDownloaded[0].duration, "19s");

    const xmlAudio = '<audio key="file_v3_voice_1" duration="5s"/>';
    assert.equal(mgr.userTextFromContent(xmlAudio, "audio"), "");
    const audioDownloaded = await mgr.downloadAllAttachments({
      message_id: "om_xml_audio",
      message_type: "audio",
      content: xmlAudio,
    });
    assert.equal(audioDownloaded.length, 1);
    assert.equal(audioDownloaded[0].type, "audio");
    assert.equal(audioDownloaded[0].duration, "5s");
    assert.match(audioDownloaded[0].fileName, /\.opus$/);

    const mixedPost = '帮我对比这张图和这个视频\n[Image: img_v3_real_pic]\n<video key="file_v3_embed_vid" name="clip.mov" duration="7s" cover_image_key="img_v3_embed_cover"/>';
    assert.equal(mgr.userTextFromContent(mixedPost, "post"), "帮我对比这张图和这个视频");
    assert.deepEqual(mgr.imageKeysFromContent(mixedPost, "post"), ["img_v3_real_pic"]);
    const mixed = await mgr.downloadAllAttachments({
      message_id: "om_post_mix",
      message_type: "post",
      content: mixedPost,
    });
    assert.deepEqual(mixed.map((x) => `${x.type}:${x.fileKey}`), [
      "image:img_v3_real_pic",
      "video:file_v3_embed_vid",
    ]);
    assert.equal(mgr.formatAttachmentCounts([
      { type: "image" }, { type: "image" }, { type: "image" },
      { type: "video" }, { type: "video" },
      { type: "file" },
    ]), "3 张图片、2 个视频和 1 个文件");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: applies separate maxMediaAttachmentBytes threshold vs maxFileAttachmentBytes", async () => {
  const dir = makeTmpDir();
  try {
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 1024,
        maxMediaAttachmentBytes: 4096,
        engine: "antigravity",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: createFakeLarkRunner(dir, {
        delayMs: 5,
        sizesByKey: {
          file_ok_vid: 2048,
          file_huge_vid: 5000,
          file_huge_zip: 2048,
        },
      }),
    });

    const event = {
      message_id: "om_limit_1",
      message_type: "post",
      content: [
        '<video key="file_ok_vid" name="ok.mp4" duration="10s"/>',
        '<video key="file_huge_vid" name="huge.mp4" duration="90s"/>',
        '<file key="file_huge_zip" name="huge.zip"/>',
      ].join("\n"),
    };
    const items = await mgr.downloadAllAttachments(event);
    assert.equal(items.length, 1);
    assert.equal(items[0].fileKey, "file_ok_vid");
    assert.equal(event.attachmentFailures.length, 2);

    const notice = mgr.formatAttachmentFailureNotice(event.attachmentFailures, { partial: true });
    assert.match(notice, /4\.0 KB 限制（huge\.mp4/);
    assert.match(notice, /1\.0 KB 限制（huge\.zip/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: 6-video burst emits ZERO fake queue spam, downloads concurrently, and sends 1 coalesced ack", async () => {
  const dir = makeTmpDir();
  try {
    let activeDownloads = 0;
    let peakDownloads = 0;
    const ackSent = [];
    const queueAcks = [];
    const handleEventCalls = [];

    const pendingStore = createPendingAttachmentStore();
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 50 * 1024 * 1024,
        maxMediaAttachmentBytes: 100 * 1024 * 1024,
        engine: "antigravity",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: async (args) => {
        activeDownloads += 1;
        peakDownloads = Math.max(peakDownloads, activeDownloads);
        try {
          return await createFakeLarkRunner(dir, { delayMs: 40 })(args);
        } finally {
          activeDownloads -= 1;
        }
      },
      pendingAttachmentStore: pendingStore,
    });

    const intake = createAttachmentIntake({
      CONFIG: { maxPendingAttachments: 50, maxMediaAttachmentBytes: 100 * 1024 * 1024 },
      pendingAttachmentStore: pendingStore,
      enrichEvent: async (ev) => ev,
      downloadAllAttachments: mgr.downloadAllAttachments,
      userTextFromContent: mgr.userTextFromContent,
      formatAttachmentCounts: mgr.formatAttachmentCounts,
      formatAttachmentFailureNotice: mgr.formatAttachmentFailureNotice,
      formatBytes: mgr.formatBytes,
      sendText: async (chatId, text, tag, msgId) => {
        ackSent.push({ chatId, text, tag, msgId });
      },
      perChatConcurrency: 4,
      ackDebounceMs: 80,
    });

    const dispatcher = createEventDispatcher({
      maxConcurrent: 1,
      chatIdOf,
      messageIdOf,
      eventIdOf,
      isRecallEvent,
      isAttachmentOnlyEvent: (ev) => intake.isAttachmentOnlyEvent(ev),
      handleAttachmentOnlyEvent: (ev) => intake.ingestAttachmentEvent(ev),
      handleEvent: async (ev) => { handleEventCalls.push(ev); },
      acknowledgeQueued: async (ev, ahead) => { queueAcks.push({ messageId: messageIdOf(ev), ahead }); },
    });

    for (let i = 1; i <= 6; i += 1) {
      dispatcher.enqueue({
        event_id: `ev_v${i}`,
        message_id: `om_v${i}`,
        chat_id: "oc_chat1",
        message_type: "media",
        content: `<video key="file_v3_clip_${i}" name="clip_${i}.mp4" duration="${i * 5}s" cover_image_key="img_v3_cov_${i}"/>`,
      });
    }

    await pendingStore.waitForDownloads("oc_chat1");
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(queueAcks.length, 0, "must NEVER spam '已加入等待队列' for pure attachment uploads");
    assert.equal(handleEventCalls.length, 0, "must NEVER trigger AI turn before user sends text");
    assert.ok(peakDownloads >= 2 && peakDownloads <= 4, `expected concurrent download peak 2..4, got ${peakDownloads}`);
    assert.equal(ackSent.length, 1, "expected exactly ONE coalesced acknowledgement");
    assert.equal(ackSent[0].text, "已收到 6 个视频，请继续发送文字消息来触发处理。");
    assert.equal(pendingStore.cleanup("oc_chat1").length, 6);
    intake.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: immediate text after 6-video burst waits for all downloads, cancels redundant ack, and respects enqueueSeq isolation", { timeout: 15_000 }, async () => {
  const dir = makeTmpDir();
  try {
    const ackSent = [];
    const executedTurns = [];
    const sixthStarted = Promise.withResolvers();
    const allowSixth = Promise.withResolvers();
    const fastHandled = Promise.withResolvers();
    const lastHandled = Promise.withResolvers();
    const downloaded = [];
    const fetchAttachment = createFakeLarkRunner(dir, { delayMs: 45 });
    let releaseTurnA;
    const turnABlocked = new Promise((resolve) => { releaseTurnA = resolve; });

    const pendingStore = createPendingAttachmentStore();
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 50 * 1024 * 1024,
        maxMediaAttachmentBytes: 100 * 1024 * 1024,
        engine: "antigravity",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: async args => {
        const key = args[args.indexOf("--file-key") + 1];
        if (key === "file_fast_6") {
          sixthStarted.resolve();
          await allowSixth.promise;
        }
        const result = await fetchAttachment(args);
        downloaded.push(key);
        return result;
      },
      pendingAttachmentStore: pendingStore,
    });

    const intake = createAttachmentIntake({
      CONFIG: { maxPendingAttachments: 50, maxMediaAttachmentBytes: 100 * 1024 * 1024 },
      pendingAttachmentStore: pendingStore,
      enrichEvent: async (ev) => ev,
      downloadAllAttachments: mgr.downloadAllAttachments,
      userTextFromContent: mgr.userTextFromContent,
      formatAttachmentCounts: mgr.formatAttachmentCounts,
      formatAttachmentFailureNotice: mgr.formatAttachmentFailureNotice,
      formatBytes: mgr.formatBytes,
      sendText: async (chatId, text) => { ackSent.push({ chatId, text }); },
      perChatConcurrency: 4,
      ackDebounceMs: 120,
    });

    const dispatcher = createEventDispatcher({
      maxConcurrent: 1,
      chatIdOf,
      messageIdOf,
      eventIdOf,
      isRecallEvent,
      isAttachmentOnlyEvent: (ev) => intake.isAttachmentOnlyEvent(ev),
      handleAttachmentOnlyEvent: (ev) => intake.ingestAttachmentEvent(ev),
      handleEvent: async (ev) => {
        const chatId = chatIdOf(ev);
        const text = mgr.userTextFromContent(ev.content, messageTypeOf(ev));
        if (text === "TURN_HOLD") {
          await turnABlocked;
        }
        await pendingStore.waitForDownloads(chatId, { maxSeq: ev.enqueueSeq });
        const taken = await pendingStore.withAttachmentLock(chatId, () => pendingStore.take(chatId, { maxSeq: ev.enqueueSeq }));
        intake.consumePendingAck(chatId);
        executedTurns.push({ text, files: taken.map((x) => x.fileName) });
        if (chatId === "oc_fast") fastHandled.resolve();
        if (text === "TEXT_B") lastHandled.resolve();
      },
    });

    // Scenario A: 6 videos followed immediately by text while still downloading
    for (let i = 1; i <= 6; i += 1) {
      dispatcher.enqueue({
        event_id: `ev_a${i}`,
        message_id: `om_a${i}`,
        chat_id: "oc_fast",
        message_type: "media",
        content: `<video key="file_fast_${i}" name="v${i}.mp4" duration="10s"/>`,
      });
    }
    dispatcher.enqueue({
      event_id: "ev_a_txt",
      message_id: "om_a_txt",
      chat_id: "oc_fast",
      message_type: "text",
      content: JSON.stringify({ text: "总结这6个视频" }),
    });

    // Exercise the ordering contract even on a slow runner. The only fixed
    // observation window starts after consumption and covers the 120ms ack.
    await sixthStarted.promise;
    const prematureTurns = executedTurns.length;
    allowSixth.resolve();
    await fastHandled.promise;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(prematureTurns, 0, "no turn can start with the last download held");
    assert.deepEqual(downloaded.slice().sort(), [1, 2, 3, 4, 5, 6].map(i => "file_fast_" + i));
    assert.equal(executedTurns.length, 1);
    assert.equal(executedTurns[0].text, "总结这6个视频");
    assert.deepEqual(executedTurns[0].files, ["v1.mp4", "v2.mp4", "v3.mp4", "v4.mp4", "v5.mp4", "v6.mp4"]);
    assert.equal(ackSent.length, 0, "redundant pending ack must be cancelled when text consumes all videos");

    // Scenario B: Busy turn -> queued Text A -> 2 videos -> queued Text B
    // Text A must NOT steal videos uploaded after Text A!
    dispatcher.enqueue({
      event_id: "ev_b0",
      message_id: "om_b0",
      chat_id: "oc_iso",
      message_type: "text",
      content: JSON.stringify({ text: "TURN_HOLD" }),
    });
    dispatcher.enqueue({
      event_id: "ev_b1",
      message_id: "om_b1",
      chat_id: "oc_iso",
      message_type: "text",
      content: JSON.stringify({ text: "TEXT_A" }),
    });
    dispatcher.enqueue({
      event_id: "ev_b2",
      message_id: "om_b2",
      chat_id: "oc_iso",
      message_type: "media",
      content: '<video key="file_iso_1" name="later1.mp4" duration="8s"/>',
    });
    dispatcher.enqueue({
      event_id: "ev_b3",
      message_id: "om_b3",
      chat_id: "oc_iso",
      message_type: "media",
      content: '<video key="file_iso_2" name="later2.mp4" duration="9s"/>',
    });
    dispatcher.enqueue({
      event_id: "ev_b4",
      message_id: "om_b4",
      chat_id: "oc_iso",
      message_type: "text",
      content: JSON.stringify({ text: "TEXT_B" }),
    });

    await pendingStore.waitForDownloads("oc_iso");
    releaseTurnA();
    await lastHandled.promise;
    assert.deepEqual(executedTurns.map(turn => turn.text), ["总结这6个视频", "TURN_HOLD", "TEXT_A", "TEXT_B"]);

    const turnA = executedTurns.find((t) => t.text === "TEXT_A");
    const turnB = executedTurns.find((t) => t.text === "TEXT_B");
    assert.deepEqual(turnA?.files, [], "queued earlier text must NEVER steal later videos");
    assert.deepEqual(turnB?.files, ["later1.mp4", "later2.mp4"]);
    intake.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: mid-download recall discards downloaded video file and excludes it from pending store", async () => {
  const dir = makeTmpDir();
  try {
    const ackSent = [];
    const cleanedPaths = [];
    const pendingStore = createPendingAttachmentStore();
    const mgr = createAttachmentManager({
      CONFIG: {
        workspace: dir,
        attachmentRelDir: ".codex-feishu-attachments",
        maxFileAttachmentBytes: 50 * 1024 * 1024,
        maxMediaAttachmentBytes: 100 * 1024 * 1024,
        engine: "antigravity",
      },
      log: () => {},
      safeFilePart: (v) => String(v || "").replace(/[^A-Za-z0-9._-]+/g, "_"),
      runLark: createFakeLarkRunner(dir, { delayMs: 60 }),
      pendingAttachmentStore: pendingStore,
    });

    const intake = createAttachmentIntake({
      CONFIG: { maxPendingAttachments: 50, maxMediaAttachmentBytes: 100 * 1024 * 1024 },
      pendingAttachmentStore: pendingStore,
      enrichEvent: async (ev) => ev,
      downloadAllAttachments: mgr.downloadAllAttachments,
      userTextFromContent: mgr.userTextFromContent,
      formatAttachmentCounts: mgr.formatAttachmentCounts,
      formatAttachmentFailureNotice: mgr.formatAttachmentFailureNotice,
      formatBytes: mgr.formatBytes,
      cleanupClearedDownloads: (items) => {
        for (const item of items || []) {
          if (item?.path) {
            cleanedPaths.push(item.path);
            fs.rmSync(item.path, { force: true });
          }
        }
      },
      sendText: async (chatId, text) => { ackSent.push({ chatId, text }); },
      perChatConcurrency: 4,
      ackDebounceMs: 60,
    });

    const p1 = intake.ingestAttachmentEvent({
      event_id: "ev_r1",
      message_id: "om_r1",
      chat_id: "oc_rec",
      enqueueSeq: 1,
      message_type: "media",
      content: '<video key="file_keep" name="keep.mp4" duration="5s"/>',
    });
    const p2 = intake.ingestAttachmentEvent({
      event_id: "ev_r2",
      message_id: "om_r2",
      chat_id: "oc_rec",
      enqueueSeq: 2,
      message_type: "media",
      content: '<video key="file_drop" name="drop.mp4" duration="5s"/>',
    });

    await new Promise((r) => setTimeout(r, 15));
    await pendingStore.dropByMessageId("om_r2", "oc_rec");
    await Promise.all([p1, p2]);
    await new Promise((r) => setTimeout(r, 120));

    const remaining = pendingStore.cleanup("oc_rec");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].fileName, "keep.mp4");
    assert.equal(cleanedPaths.length, 1);
    assert.equal(fs.existsSync(cleanedPaths[0]), false);
    assert.equal(ackSent.length, 1);
    assert.equal(ackSent[0].text, "已收到 1 个视频，请继续发送文字消息来触发处理。");
    intake.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.10.42: all three engines receive video metadata, mimeType, and local paths cleanly", () => {
  const dir = makeTmpDir();
  try {
    const videoPath = path.join(dir, "clip.mp4");
    fs.writeFileSync(videoPath, Buffer.alloc(1024, 0x11));
    const attachments = [{
      type: "video",
      sourceKind: "media",
      mediaKind: "video",
      duration: "12s",
      mimeType: "video/mp4",
      fileName: "clip.mp4",
      path: videoPath,
      sizeBytes: 1024,
    }];

    // Antigravity
    const agBlocks = antigravityContent("帮我分析这个视频", attachments);
    assert.equal(agBlocks[0].text, "帮我分析这个视频");
    assert.equal(agBlocks.filter(block => block.type === "resource_link").length, 1);
    assert.match(agBlocks[1].uri, /clip\.mp4/);
    const link = agBlocks.find((b) => b.type === "resource_link");
    assert.ok(link);
    assert.equal(link.mimeType, "video/mp4");
    assert.equal(link.name, "clip.mp4");

    // Claude
    const clBlocks = claudeContent("帮我分析这个视频", attachments);
    const metaBlock = clBlocks.find((b) => b.type === "text" && b.text.includes("[附件信息]"));
    assert.ok(metaBlock);
    assert.match(metaBlock.text, /"type": "video"/);
    assert.match(metaBlock.text, /"duration": "12s"/);
    assert.match(metaBlock.text, /"mimeType": "video\/mp4"/);

    // Codex
    const mgr = createAttachmentManager({
      CONFIG: { workspace: dir, attachmentRelDir: ".codex-feishu-attachments", maxFileAttachmentBytes: 50 * 1024 * 1024, engine: "codex" },
      log: () => {},
      safeFilePart: (v) => String(v || ""),
      runLark: async () => ({ code: 0, stdout: "", stderr: "" }),
    });
    const proto = createAppServerProtocol({
      config: { workspace: dir, codexSandbox: "danger-full-access", maxFileAttachmentBytes: 50 * 1024 * 1024 },
      applySessionThreadOverrides: (p) => p,
      applySessionTurnOverrides: (p) => p,
      userTextFromContent: mgr.userTextFromContent,
      attachmentPromptBlock: mgr.attachmentPromptBlock,
    });
    const input = proto.inputItems({ content: "分析视频", attachments }, "分析视频");
    assert.equal(input[0].text, "分析视频");
    assert.match(input[1].text, /Local media \(video\/audio\) attachments:/);
    assert.match(input[1].text, /clip\.mp4/);
    assert.match(input[1].text, /12s/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
