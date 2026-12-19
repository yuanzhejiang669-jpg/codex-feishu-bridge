import fs from "node:fs";
import path from "node:path";
import {
  normalizeUserContent,
  parseCommand as parseCommandInput,
} from "../commands/parser.mjs";
import { messageIdOf, messageTypeOf } from "./events.mjs";
import { formatRecentHistory } from "../codex/prompt.mjs";
import { parseJsonLoose } from "../utils/json.mjs";
import {
  detectAttachmentFormatFromFile,
  detectImageFormatFromFile,
  formatAttachmentFailurePromptNote,
  attachmentFailureReason,
  isPromotableImageFile,
  mediaKindFromFile,
  mediaMimeType,
  visionImageMimeType,
} from "../attachments/vision-guard.mjs";

const DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY = 6;
const DEFAULT_ATTACHMENT_DOWNLOAD_ATTEMPTS = 3;
const DEFAULT_MAX_MEDIA_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MEDIA_ONLY_JSON_KEYS = new Set([
  "file_key",
  "fileKey",
  "file_name",
  "fileName",
  "name",
  "image_key",
  "imageKey",
  "cover_image_key",
  "duration",
  "width",
  "height",
]);

function createConcurrencyLimiter(limit) {
  const max = Math.max(1, Math.min(16, Number(limit) || DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY));
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < max && queue.length) {
      const task = queue.shift();
      active += 1;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          next();
        });
    }
  };
  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    next();
  });
}

async function mapWithLimiter(items, limiter, worker) {
  const results = new Array(items.length);
  await Promise.all(items.map((item, index) => limiter(async () => {
    results[index] = await worker(item, index);
  })));
  return results;
}

export function createAttachmentManager(deps = {}) {
  const {
    CONFIG,
    log,
    runLark,
    safeFilePart,
  } = deps;

  function larkTextIndicatesRecalled(text) {
    return /recalled|message\s+is\s+recalled|230011|撤回|已撤回/i.test(String(text || ""));
  }

  function messageRecordLooksRecalled(message) {
    if (!message || typeof message !== "object") return false;
    const status = String(
      message.status
        || message.msg_status
        || message.message_status
        || message.state
        || "",
    ).toLowerCase();
    if (["recalled", "recall", "deleted", "removed"].includes(status)) return true;
    return Boolean(message.recalled || message.is_recalled || message.is_recalled_message || message.deleted || message.is_deleted);
  }

  async function enrichEvent(event) {
    const messageId = messageIdOf(event);
    if (!messageId) return event;

    const result = await runLark([
      "im",
      "+messages-mget",
      "--no-reactions",
      "--as",
      "bot",
      "--message-ids",
      messageId,
    ], { timeoutMs: 45_000, attempts: 2 });

    if (result.code !== 0) {
      const detail = `${result.stderr || ""}\n${result.stdout || ""}`;
      if (larkTextIndicatesRecalled(detail)) {
        return {
          ...event,
          recalled: true,
          recallReason: detail.slice(0, 500),
        };
      }
      log("WARN", "message mget failed; using event payload", {
        messageId,
        error: (result.stderr || result.stdout).slice(0, 1000),
      });
      return event;
    }

    try {
      const parsed = JSON.parse(result.stdout);
      const msg = parsed?.data?.messages?.[0] ?? parsed?.data?.items?.[0] ?? parsed?.messages?.[0];
      if (!msg) return event;
      if (messageRecordLooksRecalled(msg)) {
        return {
          ...event,
          chat_id: msg.chat_id || event.chat_id,
          recalled: true,
          recallReason: "message record is recalled",
        };
      }
      return {
        ...event,
        chat_id: msg.chat_id || event.chat_id,
        content: msg.content ?? msg.body?.content ?? event.content,
        message_type: msg.msg_type || event.message_type,
        sender_id: msg.sender?.id || event.sender_id,
        sender_union_id: msg.sender?.union_id || event.sender_union_id || event.event?.sender?.sender_id?.union_id || "",
      };
    } catch (error) {
      log("WARN", "message mget parse failed", { messageId, error: String(error) });
      return event;
    }
  }

  function parseMessageContentJson(content) {
    if (content && typeof content === "object") return content;
    const raw = String(content || "").trim();
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // The event stream and a subsequent message lookup can deliver differently
  // wrapped versions of the same rich post. Read one locale, not all copies.
  function postBody(value) {
    const post = value?.post || value;
    if (post?.content || post?.content_v2 || post?.text || !post || typeof post !== "object") return post;
    return post.zh_cn || post.en_us || post.ja_jp ||
      Object.entries(post).find(([key, body]) => /^[a-z]{2}_[a-z]{2}$/i.test(key) && (body?.content || body?.content_v2))?.[1] || post;
  }

  function formatMediaDuration(raw) {
    if (raw == null) return "";
    const text = String(raw).trim();
    if (!text) return "";
    if (/^\d+(?:\.\d+)?\s*(?:ms|s|m|h)$/i.test(text) || /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) {
      return text;
    }
    const ms = Number(text);
    if (Number.isFinite(ms) && ms > 0) {
      const secs = Math.max(1, Math.round(ms / 1000));
      return `${secs}s`;
    }
    return text;
  }

  function isMediaPayloadObject(value, messageType = "") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const type = String(messageType || "").trim().toLowerCase();
    const hasFileKey = Boolean(value.file_key || value.fileKey);
    if (!hasFileKey) return false;
    if (type === "media" || type === "audio") return true;
    const fileName = String(value.file_name || value.fileName || value.name || "").trim();
    if (value.duration != null || value.cover_image_key) return true;
    if (value.image_key && mediaKindFromFile(fileName)) return true;
    return false;
  }

  function stripMediaTagsForImageScan(text) {
    return String(text || "")
      .replace(/<video\b[^>]*\/?>/gi, " ")
      .replace(/<audio\b[^>]*\/?>/gi, " ");
  }

  function imageKeysFromContent(content, messageType = "") {
    const type = String(messageType || "").trim().toLowerCase();
    if (type === "media" || type === "audio") return [];
    const keys = new Set();
    const parsed = parseMessageContentJson(content);
    if (parsed && isMediaPayloadObject(parsed, type)) {
      return [];
    }
    if (parsed?.image_key) keys.add(String(parsed.image_key));
    if (parsed?.content && typeof parsed.content === "string") {
      for (const key of imageKeysFromContent(parsed.content)) keys.add(key);
    }
    const scanTarget = stripMediaTagsForImageScan(type === "post" && parsed ? JSON.stringify(postBody(parsed)) : content);
    for (const match of scanTarget.matchAll(/\b(img_[A-Za-z0-9_:-]+)\b/g)) {
      keys.add(match[1]);
    }
    return [...keys];
  }

  function decodeXmlAttribute(value) {
    return String(value || "")
      .replace(/&quot;/g, "\"")
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  function xmlAttribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? decodeXmlAttribute(match[1] ?? match[2] ?? "") : "";
  }

  function defaultMediaFileName(fileKey, mediaKind) {
    const base = String(fileKey || "").trim();
    if (!base) return "";
    if (path.extname(base)) return base;
    if (mediaKind === "video") return `${base}.mp4`;
    if (mediaKind === "audio") return `${base}.opus`;
    return base;
  }

  function addFileEntry(entries, seen, fileKey, fileName = "", extra = {}) {
    const key = String(fileKey || "").trim();
    if (!key) return;
    const rawName = String(fileName || "").trim();
    const inferredKind = extra.mediaKind || mediaKindFromFile(rawName);
    const resolvedName = rawName || defaultMediaFileName(key, inferredKind) || key;
    const duration = formatMediaDuration(extra.duration);
    const sourceKind = extra.sourceKind || (inferredKind === "audio" ? "audio" : inferredKind === "video" ? "media" : "file");
    if (seen.has(key)) {
      const existing = seen.get(key);
      if (!existing.mediaKind && inferredKind) existing.mediaKind = inferredKind;
      if (!existing.duration && duration) existing.duration = duration;
      if (existing.fileName === key && resolvedName !== key) existing.fileName = resolvedName;
      if (existing.sourceKind === "file" && extra.sourceKind) existing.sourceKind = extra.sourceKind;
      return;
    }
    const entry = {
      fileKey: key,
      fileName: resolvedName,
      mediaKind: inferredKind || "",
      duration,
      sourceKind,
      ...(extra.coverImageKey ? { coverImageKey: String(extra.coverImageKey).trim() } : {}),
    };
    seen.set(key, entry);
    entries.push(entry);
  }

  function mediaEntriesFromContent(content, messageType = "") {
    const type = String(messageType || "").trim().toLowerCase();
    const entries = [];
    const seen = new Map();
    const visit = (value) => {
      if (value == null) return;
      if (typeof value === "string") {
        const parsed = parseMessageContentJson(value);
        if (parsed && parsed !== value) visit(parsed);
        for (const match of value.matchAll(/<video\b[^>]*\/?>/gi)) {
          const tag = match[0];
          addFileEntry(entries, seen, xmlAttribute(tag, "key") || xmlAttribute(tag, "file_key"), xmlAttribute(tag, "name") || xmlAttribute(tag, "file_name"), {
            mediaKind: "video",
            duration: xmlAttribute(tag, "duration"),
            coverImageKey: xmlAttribute(tag, "cover_image_key") || xmlAttribute(tag, "image_key"),
            sourceKind: "media",
          });
        }
        for (const match of value.matchAll(/<audio\b[^>]*\/?>/gi)) {
          const tag = match[0];
          addFileEntry(entries, seen, xmlAttribute(tag, "key") || xmlAttribute(tag, "file_key"), xmlAttribute(tag, "name") || xmlAttribute(tag, "file_name"), {
            mediaKind: "audio",
            duration: xmlAttribute(tag, "duration"),
            sourceKind: "audio",
          });
        }
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (typeof value !== "object") return;
      if (isMediaPayloadObject(value, type)) {
        const fileKey = value.file_key || value.fileKey;
        const fileName = value.file_name || value.fileName || value.name || "";
        const detectedKind = type === "audio"
          ? "audio"
          : type === "media"
            ? "video"
            : (mediaKindFromFile(fileName) || (value.image_key || value.cover_image_key ? "video" : "audio"));
        addFileEntry(entries, seen, fileKey, fileName, {
          mediaKind: detectedKind,
          duration: value.duration,
          coverImageKey: value.cover_image_key || value.image_key || "",
          sourceKind: detectedKind === "audio" ? "audio" : "media",
        });
      }
      if (value.content) visit(value.content);
      if (value.content_v2) visit(value.content_v2);
      if (value.media) visit(value.media);
      if (value.video) visit(value.video);
      if (value.audio) visit(value.audio);
    };
    visit(type === "post" ? postBody(parseMessageContentJson(content)) || content : content);
    return entries;
  }

  function fileEntriesFromContent(content, messageType = "") {
    const type = String(messageType || "").trim().toLowerCase();
    const entries = [];
    const seen = new Map();
    for (const mediaEntry of mediaEntriesFromContent(content, type)) {
      addFileEntry(entries, seen, mediaEntry.fileKey, mediaEntry.fileName, mediaEntry);
    }
    const visit = (value) => {
      if (value == null) return;
      if (typeof value === "string") {
        const parsed = parseMessageContentJson(value);
        if (parsed && parsed !== value) visit(parsed);
        for (const match of value.matchAll(/<file\b[^>]*\/?>/gi)) {
          const tag = match[0];
          addFileEntry(entries, seen, xmlAttribute(tag, "key"), xmlAttribute(tag, "name"), {
            sourceKind: "file",
          });
        }
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (typeof value !== "object") return;
      const fileKey = value.file_key || value.fileKey;
      const fileName = value.file_name || value.fileName || value.name;
      if (fileKey) {
        addFileEntry(entries, seen, fileKey, fileName, {
          sourceKind: isMediaPayloadObject(value, type)
            ? (type === "audio" ? "audio" : "media")
            : "file",
          ...(value.duration != null ? { duration: value.duration } : {}),
        });
      }
      if (value.content) visit(value.content);
      if (value.content_v2) visit(value.content_v2);
      if (value.file) visit(value.file);
      if (value.files) visit(value.files);
    };
    visit(type === "post" ? postBody(parseMessageContentJson(content)) || content : content);
    return entries;
  }

  function userTextFromContent(content, messageType = "") {
    const type = String(messageType || "").trim().toLowerCase();
    const payload = parseMessageContentJson(content);
    const parsed = type === "post" ? postBody(payload) : payload;
    if (typeof parsed?.text === "string") return normalizeUserContent(parsed.text);
    // A Feishu post may contain the same paragraphs in content and content_v2.
    const rows = parsed?.content_v2?.length ? parsed.content_v2 : parsed?.content;
    if (Array.isArray(rows) && rows.length && rows.every(Array.isArray)) {
      const lines = rows.map(row => row.map(node => {
        if (typeof node === "string") return node;
        if (["file", "media", "audio", "img"].includes(node?.tag) &&
            (node.file_key || node.fileKey || node.image_key) &&
            (!node.text || node.text === (node.file_name || node.fileName || node.name) ||
              /^\[(?:File|Image|Audio|Video):\s*(?:img|file)_[^\]]+\]$/i.test(node.text))) return "";
        if (node?.tag === "a") return [node.text, node.href !== node.text && node.href].filter(Boolean).join(" ");
        if (node?.tag === "at") return "@" + (node.user_name || node.user_id || "");
        if (node?.tag === "emotion") return node.emoji_type || "";
        if (node?.tag === "hr") return "---";
        return node?.text || "";
      }).join(""));
      const body = [parsed.title, ...lines].filter(line => typeof line === "string").join("\n").trim();
      if (body || rows.flat().every(n => ["img", "media", "file", "audio", "text"].includes(n?.tag))) return normalizeUserContent(body);
    }
    if (parsed?.image_key && Object.keys(parsed).every((key) => key === "image_key")) return "";
    if (parsed && !parsed.text && !parsed.content) {
      if (isMediaPayloadObject(parsed, type)) return "";
      const keys = Object.keys(parsed);
      if (keys.length && keys.every((key) => MEDIA_ONLY_JSON_KEYS.has(key))) return "";
      if (fileEntriesFromContent(content, type).length) return "";
    }

    let text = normalizeUserContent(content);
    text = text.replace(/^\s*\[Image:\s+img_[^\]]+\]\s*/gmi, "");
    text = text.replace(/^\s*\[File:\s+file_[^\]]+\]\s*/gmi, "");
    text = text.replace(/^\s*\[Video:\s+[^\]]+\]\s*/gmi, "");
    text = text.replace(/^\s*\[Audio:\s+[^\]]+\]\s*/gmi, "");
    text = text.replace(/<file\b[^>]*\/?>/gi, "");
    text = text.replace(/<video\b[^>]*\/?>/gi, "");
    text = text.replace(/<audio\b[^>]*\/?>/gi, "");
    if (parsed?.image_key && !text.includes(parsed.image_key)) return text.trim();
    if (parsed?.image_key && text === JSON.stringify(parsed)) return "";
    return text.trim();
  }

  function relAttachmentPath(messageId, fileKey, index, fileName = "") {
    const date = new Date().toISOString().slice(0, 10);
    const namePart = safeFilePart(fileName || fileKey) || safeFilePart(fileKey);
    return path.posix.join(
      CONFIG.attachmentRelDir.replace(/\\/g, "/"),
      date,
      safeFilePart(messageId),
      `${String(index + 1).padStart(2, "0")}-${namePart}`,
    );
  }

  function downloadedAttachmentPath(payload, relOutput) {
    const reported = String(payload?.data?.saved_path || "").trim();
    if (!reported) return path.join(CONFIG.workspace, relOutput);
    return path.isAbsolute(reported) ? reported : path.join(CONFIG.workspace, reported);
  }

  const eventLimiters = new WeakMap();

  function downloadConcurrency() {
    const raw = Number(CONFIG?.attachmentDownloadConcurrency ?? process.env.CODEX_FEISHU_ATTACHMENT_DOWNLOAD_CONCURRENCY ?? DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY);
    return Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.min(16, Math.floor(raw))) : DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY;
  }

  function limiterForEvent(event) {
    if (event && typeof event === "object") {
      const existing = eventLimiters.get(event);
      if (existing) return existing;
    }
    return createConcurrencyLimiter(downloadConcurrency());
  }

  function recordAttachmentFailure(event, failure) {
    if (!event || typeof event !== "object") return;
    if (!Array.isArray(event.attachmentFailures)) event.attachmentFailures = [];
    event.attachmentFailures.push(failure);
  }

  function ensureImageFileExtension(filePath) {
    const detected = detectImageFormatFromFile(filePath);
    const existingMime = visionImageMimeType(filePath);
    if (existingMime) {
      return { path: filePath, mimeType: detected?.mimeType || existingMime };
    }
    if (!detected?.ext) {
      return { path: filePath, mimeType: "" };
    }
    const targetPath = `${filePath}${detected.ext}`;
    try {
      fs.renameSync(filePath, targetPath);
      return { path: targetPath, mimeType: detected.mimeType };
    } catch {
      return { path: filePath, mimeType: detected.mimeType };
    }
  }

  function ensureExtensionlessAttachmentExtension(filePath, expectedMediaKind = "") {
    if (path.extname(String(filePath || ""))) {
      return { path: filePath, mimeType: "", kind: "" };
    }
    const detected = detectAttachmentFormatFromFile(filePath, { expectedMediaKind });
    if (!detected?.ext) {
      return { path: filePath, mimeType: "", kind: "" };
    }
    const targetPath = `${filePath}${detected.ext}`;
    try {
      fs.renameSync(filePath, targetPath);
      return { path: targetPath, mimeType: detected.mimeType, kind: detected.kind };
    } catch {
      return { path: filePath, mimeType: detected.mimeType, kind: detected.kind };
    }
  }

  async function downloadImageAttachments(event, options = {}) {
    const messageId = event.message_id || event.id;
    const msgType = messageTypeOf(event);
    const enqueueSeq = Number(event?.enqueueSeq || 0);
    const keys = Array.isArray(options?.keys)
      ? [...new Set(options.keys.map((key) => String(key || "").trim()).filter((key) => /^img_[A-Za-z0-9_:-]+$/.test(key)))]
      : imageKeysFromContent(event.content, msgType);
    if (!messageId || !keys.length) return [];
    if (event && typeof event === "object" && !Array.isArray(event.attachmentFailures)) {
      event.attachmentFailures = [];
    }

    const limiter = limiterForEvent(event);
    const settled = await mapWithLimiter(keys, limiter, async (fileKey, index) => {
      const relOutput = relAttachmentPath(messageId, fileKey, index);
      let result;
      try {
        result = await runLark([
          "im",
          "+messages-resources-download",
          "--as",
          "bot",
          "--message-id",
          messageId,
          "--file-key",
          fileKey,
          "--type",
          "image",
          "--output",
          relOutput,
        ], { timeoutMs: 120_000, attempts: DEFAULT_ATTACHMENT_DOWNLOAD_ATTEMPTS });
      } catch (error) {
        const detail = String(error?.message || error).slice(0, 1200);
        log("WARN", "image download threw unexpectedly", { messageId, fileKey, error: detail });
        recordAttachmentFailure(event, { kind: "image", fileKey, fileName: fileKey, reason: "download_failed", detail: detail.slice(0, 300) });
        return null;
      }

      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || "").slice(0, 1200);
        log("WARN", "image download failed", {
          messageId,
          fileKey,
          error: detail,
        });
        recordAttachmentFailure(event, {
          kind: "image",
          fileKey,
          fileName: fileKey,
          reason: "download_failed",
          detail: detail.slice(0, 300),
        });
        return null;
      }

      const payload = parseJsonLoose(result.stdout);
      let savedPath = downloadedAttachmentPath(payload, relOutput);
      if (!fs.existsSync(savedPath)) {
        log("WARN", "image download reported success without a saved file", {
          messageId,
          fileKey,
          savedPath,
        });
        recordAttachmentFailure(event, {
          kind: "image",
          fileKey,
          fileName: fileKey,
          reason: "missing_file",
        });
        return null;
      }
      const normalizedImage = ensureImageFileExtension(savedPath);
      savedPath = normalizedImage.path;
      let sizeBytes = Number(payload?.data?.size_bytes || 0);
      if (!sizeBytes) {
        try {
          sizeBytes = fs.statSync(savedPath).size;
        } catch {
          sizeBytes = 0;
        }
      }
      return {
        type: "image",
        sourceKind: "image",
        fileKey,
        messageId,
        path: savedPath,
        ...(normalizedImage.mimeType ? { mimeType: normalizedImage.mimeType } : {}),
        sizeBytes,
        receivedAt: Date.now(),
        ...(enqueueSeq > 0 ? { enqueueSeq } : {}),
      };
    });

    const attachments = settled.filter(Boolean);
    if (attachments.length) {
      log("INFO", "image attachments downloaded", {
        messageId,
        count: attachments.length,
        paths: attachments.map((item) => item.path),
      });
    }
    return attachments;
  }

  function maxBytesForEntry(entry, savedPath = "") {
    const mediaKind = entry?.mediaKind || mediaKindFromFile(savedPath) || mediaKindFromFile(entry?.fileName);
    if (mediaKind) {
      const configuredMedia = Number(CONFIG?.maxMediaAttachmentBytes);
      if (Number.isFinite(configuredMedia) && configuredMedia > 0) return configuredMedia;
      return Math.max(Number(CONFIG?.maxFileAttachmentBytes || 0), DEFAULT_MAX_MEDIA_ATTACHMENT_BYTES);
    }
    return Number(CONFIG?.maxFileAttachmentBytes || 50 * 1024 * 1024);
  }

  async function downloadFileAttachments(event) {
    const messageId = event.message_id || event.id;
    const msgType = messageTypeOf(event);
    const enqueueSeq = Number(event?.enqueueSeq || 0);
    const entries = fileEntriesFromContent(event.content, msgType);
    if (!messageId || !entries.length) return [];

    const limiter = limiterForEvent(event);
    const settled = await mapWithLimiter(entries, limiter, async (entry, index) => {
      const relOutput = relAttachmentPath(messageId, entry.fileKey, index, entry.fileName);
      const isMediaEntry = Boolean(entry.mediaKind || mediaKindFromFile(entry.fileName));
      const failureKind = entry.mediaKind || mediaKindFromFile(entry.fileName) || "file";
      let result;
      try {
        result = await runLark([
          "im",
          "+messages-resources-download",
          "--as",
          "bot",
          "--message-id",
          messageId,
          "--file-key",
          entry.fileKey,
          "--type",
          "file",
          "--output",
          relOutput,
        ], { timeoutMs: isMediaEntry ? 300_000 : 180_000, attempts: DEFAULT_ATTACHMENT_DOWNLOAD_ATTEMPTS });
      } catch (error) {
        const detail = String(error?.message || error).slice(0, 1200);
        log("WARN", "file download threw unexpectedly", {
          messageId,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          mediaKind: entry.mediaKind || "",
          error: detail,
        });
        recordAttachmentFailure(event, {
          kind: failureKind,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          reason: "download_failed",
          detail: detail.slice(0, 300),
        });
        return null;
      }

      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || "").slice(0, 1200);
        log("WARN", "file download failed", {
          messageId,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          mediaKind: entry.mediaKind || "",
          error: detail,
        });
        recordAttachmentFailure(event, {
          kind: failureKind,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          reason: "download_failed",
          detail: detail.slice(0, 300),
        });
        return null;
      }

      const payload = parseJsonLoose(result.stdout);
      let savedPath = downloadedAttachmentPath(payload, relOutput);
      if (!fs.existsSync(savedPath)) {
        log("WARN", "file download reported success without a saved file", {
          messageId,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          savedPath,
        });
        recordAttachmentFailure(event, {
          kind: failureKind,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          reason: "missing_file",
        });
        return null;
      }
      let sizeBytes = Number(payload?.data?.size_bytes || 0);
      if (!sizeBytes) {
        try {
          sizeBytes = fs.statSync(savedPath).size;
        } catch {
          sizeBytes = 0;
        }
      }
      const effectiveMediaKind = entry.mediaKind || mediaKindFromFile(savedPath) || mediaKindFromFile(entry.fileName) || "";
      const limitBytes = maxBytesForEntry(entry, savedPath);
      if (sizeBytes > limitBytes) {
        try {
          fs.rmSync(savedPath, { force: true });
        } catch {}
        log("WARN", "file attachment skipped because it is too large", {
          messageId,
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          mediaKind: effectiveMediaKind,
          sizeBytes,
          maxBytes: limitBytes,
        });
        recordAttachmentFailure(event, {
          kind: effectiveMediaKind || "file",
          fileKey: entry.fileKey,
          fileName: entry.fileName,
          reason: "too_large",
          sizeBytes,
          maxBytes: limitBytes,
        });
        return null;
      }

      const detectedImage = !effectiveMediaKind ? detectImageFormatFromFile(savedPath) : null;
      const promotedImage = !effectiveMediaKind && (
        isPromotableImageFile(savedPath, sizeBytes)
        || isPromotableImageFile(entry.fileName, sizeBytes)
        || (Boolean(detectedImage) && isPromotableImageFile(`file${detectedImage.ext}`, sizeBytes))
      );
      let finalMediaKind = effectiveMediaKind;
      let finalMimeType = finalMediaKind
        ? (mediaMimeType(savedPath) || mediaMimeType(entry.fileName) || (finalMediaKind === "video" ? "video/mp4" : "audio/ogg"))
        : "";
      if (promotedImage) {
        const normalizedImage = ensureImageFileExtension(savedPath);
        savedPath = normalizedImage.path;
        if (normalizedImage.mimeType) finalMimeType = normalizedImage.mimeType;
      } else {
        const normalizedOther = ensureExtensionlessAttachmentExtension(savedPath, finalMediaKind);
        savedPath = normalizedOther.path;
        if (normalizedOther.mimeType) finalMimeType = normalizedOther.mimeType;
        if (!finalMediaKind && (normalizedOther.kind === "audio" || normalizedOther.kind === "video")) {
          finalMediaKind = normalizedOther.kind;
        }
      }
      const effectiveMimeType = finalMimeType;
      return {
        type: promotedImage ? "image" : (finalMediaKind || "file"),
        sourceKind: entry.sourceKind || "file",
        ...(promotedImage ? { promotedFromFile: true } : {}),
        ...(finalMediaKind ? { mediaKind: finalMediaKind } : {}),
        ...(entry.duration ? { duration: entry.duration } : {}),
        ...(effectiveMimeType ? { mimeType: effectiveMimeType } : {}),
        fileKey: entry.fileKey,
        fileName: entry.fileName,
        messageId,
        path: savedPath,
        sizeBytes,
        receivedAt: Date.now(),
        ...(enqueueSeq > 0 ? { enqueueSeq } : {}),
      };
    });

    const attachments = settled.filter(Boolean);
    if (attachments.length) {
      log("INFO", "file attachments downloaded", {
        messageId,
        count: attachments.length,
        paths: attachments.map((item) => item.path),
      });
    }
    return attachments;
  }

  async function downloadAllAttachments(event) {
    if (!event || typeof event !== "object") return [];
    event.attachmentFailures = [];
    // A retry's synthetic card anchor owns no Feishu resources. The dispatcher
    // revalidates and supplies the original local files immediately before use.
    if (event.synthetic && event.retryRunMessageId) return [];
    const sharedLimiter = createConcurrencyLimiter(downloadConcurrency());
    eventLimiters.set(event, sharedLimiter);
    try {
      const [imageRes, fileRes] = await Promise.allSettled([
        downloadImageAttachments(event),
        downloadFileAttachments(event),
      ]);
      const images = imageRes.status === "fulfilled" ? imageRes.value : [];
      const files = fileRes.status === "fulfilled" ? fileRes.value : [];
      if (imageRes.status === "rejected") {
        const detail = String(imageRes.reason?.message || imageRes.reason || "").slice(0, 300);
        log("WARN", "image attachment batch failed unexpectedly", { messageId: event.message_id || event.id, error: detail });
        recordAttachmentFailure(event, { kind: "image", reason: "download_failed", detail });
      }
      if (fileRes.status === "rejected") {
        const detail = String(fileRes.reason?.message || fileRes.reason || "").slice(0, 300);
        log("WARN", "file attachment batch failed unexpectedly", { messageId: event.message_id || event.id, error: detail });
        recordAttachmentFailure(event, { kind: "file", reason: "download_failed", detail });
      }
      return [...images, ...files];
    } finally {
      eventLimiters.delete(event);
    }
  }

  function attachmentCounts(attachments, { bySourceKind = false } = {}) {
    if (bySourceKind) {
      const counts = { image: 0, file: 0 };
      for (const attachment of attachments || []) {
        const kind = attachment?.sourceKind || attachment?.type;
        if (kind === "image") counts.image += 1;
        else if (kind === "file" || kind === "media" || kind === "audio" || kind === "video") counts.file += 1;
      }
      return counts;
    }
    const counts = { image: 0, video: 0, audio: 0, file: 0 };
    for (const attachment of attachments || []) {
      const kind = attachment?.type;
      if (kind === "image") counts.image += 1;
      else if (kind === "video") counts.video += 1;
      else if (kind === "audio") counts.audio += 1;
      else if (kind === "file") counts.file += 1;
    }
    return counts;
  }

  function formatAttachmentCounts(attachments) {
    const counts = attachmentCounts(attachments);
    const parts = [];
    if (counts.image) parts.push(`${counts.image} 张图片`);
    if (counts.video) parts.push(`${counts.video} 个视频`);
    if (counts.audio) parts.push(`${counts.audio} 段语音`);
    if (counts.file) parts.push(`${counts.file} 个文件`);
    if (!parts.length) return "附件";
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return `${parts[0]}和 ${parts[1]}`;
    return `${parts.slice(0, -1).join("、")}和 ${parts[parts.length - 1]}`;
  }

  function formatAttachmentFailureNotice(failures, { partial = false, withText = false } = {}) {
    const items = Array.isArray(failures) ? failures : [];
    if (!items.length) return "";
    const defaultMaxLabel = formatBytes(CONFIG.maxFileAttachmentBytes) || "50.0 MB";
    const tooLarge = items.filter((item) => item.reason === "too_large");
    const byReason = new Map();
    for (const item of items) {
      if (item.reason === "too_large") continue;
      const reason = attachmentFailureReason(item);
      if (!byReason.has(reason)) byReason.set(reason, []);
      byReason.get(reason).push(item);
    }

    const kindLabel = (kind) => (
      kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "语音" : "文件"
    );
    const previewNames = (list) => {
      const names = list.map((item) => item.fileName || item.fileKey || kindLabel(item.kind));
      if (names.length <= 3) return names.join("、");
      return `${names.slice(0, 3).join("、")} 等 ${names.length} 个`;
    };

    const reasons = [];
    if (tooLarge.length) {
      const groups = new Map();
      for (const item of tooLarge) {
        const label = formatBytes(item.maxBytes) || defaultMaxLabel;
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(item);
      }
      for (const [maxLabel, group] of groups) {
        reasons.push(`${group.length} 个超过 ${maxLabel} 限制（${previewNames(group)}，超大文件请改发本机路径）`);
      }
    }
    for (const [reason, group] of byReason) {
      reasons.push(group.length + " 个" + reason + "（" + previewNames(group) + "，请检查原消息后重发）");
    }

    const prefix = partial
      ? `⚠️ 部分附件未成功下载（共失败 ${items.length} 个）：`
      : `⚠️ 本次消息中有 ${items.length} 个附件未能下载：`;
    const suffix = withText
      ? (partial ? "已对其余成功附件和文字继续处理。" : "以下仅基于文字继续处理，缺失附件需重发。")
      : "";
    return `${prefix}${reasons.join("；")}。${suffix}`;
  }

  async function prepareCommandAttachments(event, command) {
    if (command?.name !== "/steer" || event?.synthetic) return event;
    const msgType = messageTypeOf(event);
    const requested = {
      image: imageKeysFromContent(event.content, msgType).length,
      file: fileEntriesFromContent(event.content, msgType).length,
    };
    if (!requested.image && !requested.file) return event;

    event.attachmentFailures = [];
    const sharedLimiter = createConcurrencyLimiter(downloadConcurrency());
    eventLimiters.set(event, sharedLimiter);
    let downloadedAttachments;
    try {
      const [images, files] = await Promise.all([
        downloadImageAttachments(event),
        downloadFileAttachments(event),
      ]);
      downloadedAttachments = [...images, ...files];
    } finally {
      eventLimiters.delete(event);
    }
    const downloaded = attachmentCounts(downloadedAttachments, { bySourceKind: true });
    event.attachments = [
      ...(Array.isArray(event.attachments) ? event.attachments : []),
      ...downloadedAttachments,
    ];
    event.attachmentDownload = {
      requested,
      downloaded,
      failed: {
        image: Math.max(0, requested.image - downloaded.image),
        file: Math.max(0, requested.file - downloaded.file),
      },
      failures: Array.isArray(event.attachmentFailures) ? [...event.attachmentFailures] : [],
    };
    return event;
  }

  function formatBytes(bytes) {
    const value = Number(bytes || 0);
    if (!Number.isFinite(value) || value <= 0) return "";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  const parseCommand = (content) => parseCommandInput(content, { extractText: userTextFromContent, engine: CONFIG.engine });

  function attachmentPromptBlock(attachments) {
    const items = Array.isArray(attachments) ? attachments : [];
    const imageLines = items
      .filter((item) => item?.type === "image" && item.path)
      .map((item, index) => `${index + 1}. ${item.path}`);
    const mediaLines = items
      .filter((item) => (item?.type === "video" || item?.type === "audio") && item.path)
      .map((item, index) => {
        const label = item.fileName || path.basename(item.path);
        const size = formatBytes(item.sizeBytes);
        const meta = [item.type, item.duration || "", size || ""].filter(Boolean).join(", ");
        return `${index + 1}. ${label}: ${item.path}${meta ? ` (${meta})` : ""}`;
      });
    const fileLines = items
      .filter((item) => item?.type === "file" && item.path)
      .map((item, index) => {
        const label = item.fileName || path.basename(item.path);
        const size = formatBytes(item.sizeBytes);
        return `${index + 1}. ${label}: ${item.path}${size ? ` (${size})` : ""}`;
      });

    const blocks = [
      imageLines.length
        ? [
            "Local image attachments:",
            ...imageLines,
            "",
            "Use the attached images directly. The image files above were already downloaded locally.",
          ].join("\n")
        : "Local image attachments: none",
    ];
    if (mediaLines.length) {
      blocks.push([
        "Local media (video/audio) attachments:",
        ...mediaLines,
        "",
        "The video/audio files above were already downloaded locally. Read them directly with multimodal file-reading tools (e.g. read_file on supported engines) or inspect them with local CLI tools (e.g. ffmpeg/ffprobe) when needed.",
      ].join("\n"));
    }
    blocks.push(
      fileLines.length
        ? [
            "Local file attachments:",
            ...fileLines,
            "",
            "The files above were already downloaded locally. Read these local paths with filesystem tools when needed.",
          ].join("\n")
        : "Local file attachments: none",
    );
    return blocks.join("\n\n");
  }

  function buildPrompt(event, session) {
    const content = userTextFromContent(event.content, messageTypeOf(event));
    const attachments = Array.isArray(event.attachments) ? event.attachments : [];
    const failures = Array.isArray(event.attachmentFailures) ? event.attachmentFailures : [];
    const history = formatRecentHistory(session);

    const parts = [];
    if (history) parts.push(`最近上下文：\n${history}`);
    else if (session?.pendingProviderHandoff?.text) parts.push(session.pendingProviderHandoff.text);
    parts.push(content || (attachments.length ? "(attachment only)" : "(empty message)"));
    if (attachments.length) parts.push(attachmentPromptBlock(attachments));
    if (failures.length) parts.push(formatAttachmentFailurePromptNote(failures, CONFIG.maxFileAttachmentBytes));
    return parts.join("\n\n");
  }

  const pendingStore = deps.pendingAttachmentStore || null;
  const withAttachmentLockImpl = pendingStore?.withAttachmentLock
    ? (...args) => pendingStore.withAttachmentLock(...args)
    : deps.withAttachmentLock;
  const addPendingAttachmentsImpl = pendingStore?.add
    ? (...args) => pendingStore.add(...args)
    : deps.addPendingAttachments;
  const takePendingAttachmentsImpl = pendingStore?.take
    ? (...args) => pendingStore.take(...args)
    : deps.takePendingAttachments;
  const restorePendingAttachmentsImpl = pendingStore?.restore
    ? (...args) => pendingStore.restore(...args)
    : addPendingAttachmentsImpl;
  const cleanupPendingAttachmentsImpl = pendingStore?.cleanup
    ? (...args) => pendingStore.cleanup(...args)
    : deps.cleanupPendingAttachments;
  const dropPendingAttachmentsForMessageImpl = pendingStore?.dropForMessage
    ? (...args) => pendingStore.dropForMessage(...args)
    : deps.dropPendingAttachmentsForMessage;
  const dropPendingAttachmentsByMessageIdImpl = pendingStore?.dropByMessageId
    ? (...args) => pendingStore.dropByMessageId(...args)
    : deps.dropPendingAttachmentsByMessageId;
  const cleanupClearedDownloadsImpl = deps.cleanupClearedDownloads;

  return {
    larkTextIndicatesRecalled,
    messageRecordLooksRecalled,
    enrichEvent,
    parseMessageContentJson,
    imageKeysFromContent,
    decodeXmlAttribute,
    xmlAttribute,
    addFileEntry,
    mediaEntriesFromContent,
    fileEntriesFromContent,
    userTextFromContent,
    relAttachmentPath,
    downloadedAttachmentPath,
    downloadImageAttachments,
    downloadFileAttachments,
    downloadAllAttachments,
    attachmentCounts,
    formatAttachmentCounts,
    formatAttachmentFailureNotice,
    formatAttachmentFailurePromptNote,
    prepareCommandAttachments,
    formatBytes,
    parseCommand,
    attachmentPromptBlock,
    buildPrompt,
    withAttachmentLock: (...args) => withAttachmentLockImpl?.(...args),
    addPendingAttachments: (...args) => addPendingAttachmentsImpl?.(...args),
    takePendingAttachments: (...args) => takePendingAttachmentsImpl?.(...args),
    restorePendingAttachments: (...args) => restorePendingAttachmentsImpl?.(...args),
    cleanupPendingAttachments: (...args) => cleanupPendingAttachmentsImpl?.(...args),
    dropPendingAttachmentsForMessage: (...args) => dropPendingAttachmentsForMessageImpl?.(...args),
    dropPendingAttachmentsByMessageId: (...args) => dropPendingAttachmentsByMessageIdImpl?.(...args),
    cleanupClearedDownloads: (...args) => cleanupClearedDownloadsImpl?.(...args),
  };
}
