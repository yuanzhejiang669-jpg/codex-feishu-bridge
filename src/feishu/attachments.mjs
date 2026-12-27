import fs from "node:fs";
import { createDownloadLimiter } from "../attachments/download-limiter.mjs";
import path from "node:path";
import { parseCommand as parseCommandInput } from "../commands/parser.mjs";
import { cliMessageContent, decodeXmlAttribute, isStructuredPost, messageParts, parseMessageContentJson, xmlAttribute } from "./message-content.mjs";
import { messageContentOf, messageIdOf, messageTypeOf } from "./events.mjs";
import { extractCardContent, ownerCardLimits } from "./card-content.mjs";
import { formatRecentHistory } from "../codex/prompt.mjs";
import { parseJsonLoose } from "../utils/json.mjs";
import { attachmentName, reserveDownloadPath, checkedDownload, addDetectedSuffix, recordDownload } from "../attachments/download-path.mjs";
import { bindOwnerUpload, cardReferenceTexts } from "../attachments/native-upload.mjs";
import {
  detectAttachmentFormatFromFile,
  detectImageFormatFromFile,
  formatAttachmentFailurePromptNote,
  attachmentFailureReason,
  feishuDownloadLimit,
  isPromotableImageFile,
  mediaKindFromFile,
  mediaMimeType,
  visionImageMimeType,
} from "../attachments/vision-guard.mjs";

const DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY = 6;
const DEFAULT_ATTACHMENT_DOWNLOAD_ATTEMPTS = 3;
const DEFAULT_MAX_MEDIA_ATTACHMENT_BYTES = 100 * 1024 * 1024;

async function mapWithLimiter(items, limiter, worker, onFailure) {
  const results = await Promise.allSettled(items.map((item, index) => limiter(() => worker(item, index))));
  return results.map((result, index) => {
    if (result.status === "fulfilled") return result.value;
    onFailure(items[index]);
    return null;
  });
}

export function createAttachmentManager(deps = {}) {
  const {
    CONFIG,
    log,
    runLark,
    safeFilePart,
  } = deps;

  function ownerUpload(event) {
    return event.chat_type === "p2p" && Boolean(event.chat_id && event.sender_id)
      && deps.isOwnerDm?.(event.chat_id, event) === true;
  }

  function downloaded(file, owner) {
    if (!owner) return recordDownload(file);
    const bound = bindOwnerUpload(file, path.resolve(CONFIG.workspace, CONFIG.attachmentRelDir));
    if (file.sizeBytes > 0 && file.sizeBytes !== bound.sizeBytes) {
      throw Object.assign(new Error("飞书下载回执与本地原件大小不一致"), { code: "SIDE_INPUT" });
    }
    return recordDownload(bound);
  }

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
    ], { timeoutMs: 45_000, attempts: 2, visibleCard: messageTypeOf(event) === "interactive" });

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
      if ((msg.message_id && msg.message_id !== messageId) ||
          (msg.chat_id && event.chat_id && msg.chat_id !== event.chat_id) ||
          (msg.sender?.id && event.sender_id && msg.sender.id !== event.sender_id)) {
        log?.("WARN", "message mget identity mismatch", { messageId });
        return { ...event, sourceMismatch: true };
      }
      if (messageRecordLooksRecalled(msg)) {
        return {
          ...event,
          chat_id: msg.chat_id || event.chat_id,
          recalled: true,
          recallReason: "message record is recalled",
        };
      }
      // +messages-mget flattens formatting. Still check recalls, edits and
      // identity, but do not replace a complete original with a display copy.
      const type = msg.msg_type || msg.message_type || messageTypeOf(event);
      if (messageTypeOf(event) === "interactive" && type !== "interactive") {
        return { ...event, sourceMismatch: true };
      }
      const original = parseMessageContentJson(event.content);
      const complete = (type === "text" && typeof original?.text === "string") ||
        (type === "post" && isStructuredPost(original));
      const edited = msg.updated === true || msg.edited === true || msg.is_edited === true ||
        Number(msg.update_time) > Number(msg.create_time || event.create_time || 0);
      const latest = msg.body?.content ??
        (typeof msg.content === "string" && /^\s*[\[{]/.test(msg.content) ? cliMessageContent(msg.content, type) : msg.content);
      const retain = complete && !edited && type === messageTypeOf(event);
      let content = retain ? event.content : latest ?? event.content;
      if (type === "interactive") {
        // Never combine revisions. A fresh structured body wins over the
        // display envelope. A flattened lookup must not erase a structured
        // event or turn a known edit with no readable body into the old card.
        const initial = messageContentOf(event);
        const flat = value => typeof value === "string" && /^\s*<card\b/i.test(value);
        content = latest ?? (edited ? "" : initial);
        if (!edited && initial && initial !== latest && (!flat(initial) || !flat(latest))) {
          const preview = extractCardContent(latest);
          if ((!preview.text && !preview.imageKeys.length && !preview.truncated) || (flat(latest) && !flat(initial))) {
            const earlier = extractCardContent(initial);
            if (earlier.text || earlier.imageKeys.length) content = initial;
          }
        }
      }
      return {
        ...event,
        chat_id: msg.chat_id || event.chat_id,
        content,
        mentions: retain ? event.mentions : msg.mentions ?? (edited ? [] : event.mentions),
        message_type: type,
        sender_id: msg.sender?.id || event.sender_id,
        sender_union_id: msg.sender?.union_id || event.sender_union_id || event.event?.sender?.sender_id?.union_id || "",
      };
    } catch (error) {
      log("WARN", "message mget parse failed", { messageId, error: String(error) });
      return event;
    }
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

  function imageKeysFromContent(content, messageType = "") {
    const { nodes } = messageParts(content, messageType);
    return [...new Set(nodes.filter(n => n.tag === "img").map(n => n.image_key))];
  }

  function fileEntriesFromContent(content, messageType = "") {
    const entries = [], seen = new Map();
    for (const node of messageParts(content, messageType).nodes) {
      if (!node.file_key) continue;
      const kind = node.tag === "audio" ? "audio" : ["media", "video"].includes(node.tag) ? "video" :
        mediaKindFromFile(node.file_name) || (node.cover_image_key ? "video" : node.duration != null ? "audio" : "");
      addFileEntry(entries, seen, node.file_key, node.file_name, {
        mediaKind: kind, duration: node.duration, coverImageKey: node.cover_image_key,
        sourceKind: kind === "audio" ? "audio" : kind === "video" ? "media" : "file",
      });
    }
    return entries;
  }

  function mediaEntriesFromContent(content, messageType = "") {
    return fileEntriesFromContent(content, messageType).filter(entry => entry.mediaKind);
  }

  function userTextFromContent(content, messageType = "") {
    return messageParts(content, messageType).text;
  }

  function relAttachmentPath(messageId, fileKey, index, fileName = "") {
    const date = new Date().toISOString().slice(0, 10);
    const namePart = attachmentName(fileName) || attachmentName(safeFilePart(fileKey)) || "file";
    const message = safeFilePart(messageId);
    if (!message || message === "." || message === ".." || /[\\/]/.test(message)) throw new Error("无效的附件消息标识");
    return path.posix.join(
      CONFIG.attachmentRelDir.replace(/\\/g, "/"),
      date,
      message,
      `${String(index + 1).padStart(2, "0")}-${namePart}`,
    );
  }

  function downloadedAttachmentPath(payload, relOutput) {
    return checkedDownload(CONFIG.workspace, relOutput, payload?.data);
  }

  const eventLimiters = new WeakMap();

  function createEventLimiter() {
    const raw = Number(CONFIG?.attachmentDownloadConcurrency ?? process.env.CODEX_FEISHU_ATTACHMENT_DOWNLOAD_CONCURRENCY ?? DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY);
    return createDownloadLimiter(raw, DEFAULT_ATTACHMENT_DOWNLOAD_CONCURRENCY);
  }

  function limiterForEvent(event) {
    if (event && typeof event === "object") {
      const existing = eventLimiters.get(event);
      if (existing) return existing;
    }
    return createEventLimiter();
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
    return { path: addDetectedSuffix(filePath, detected.ext), mimeType: detected.mimeType };
  }

  function ensureExtensionlessAttachmentExtension(filePath, expectedMediaKind = "") {
    if (path.extname(String(filePath || ""))) {
      return { path: filePath, mimeType: "", kind: "" };
    }
    const detected = detectAttachmentFormatFromFile(filePath, { expectedMediaKind });
    if (!detected?.ext) {
      return { path: filePath, mimeType: "", kind: "" };
    }
    return { path: addDetectedSuffix(filePath, detected.ext), mimeType: detected.mimeType, kind: detected.kind };
  }

  async function downloadImageAttachments(event, options = {}) {
    const messageId = event.message_id || event.id;
    const msgType = messageTypeOf(event);
    const enqueueSeq = Number(event?.enqueueSeq || 0);
    const keys = Array.isArray(options?.keys)
      ? [...new Set(options.keys.map((key) => String(key || "").trim()).filter((key) => /^img_[A-Za-z0-9_:-]+$/.test(key)))]
      : imageKeysFromContent(event.content, msgType);
    if (!messageId || !keys.length) return [];
    const owner = ownerUpload(event);
    if (event && typeof event === "object" && !Array.isArray(event.attachmentFailures)) {
      event.attachmentFailures = [];
    }

    const limiter = limiterForEvent(event);
    const settled = await mapWithLimiter(keys, limiter, async (fileKey, index) => {
      const relOutput = reserveDownloadPath(CONFIG.workspace, relAttachmentPath(messageId, fileKey, index));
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
      return downloaded({
        type: "image",
        sourceKind: "image",
        fileKey,
        messageId,
        path: savedPath,
        ...(normalizedImage.mimeType ? { mimeType: normalizedImage.mimeType } : {}),
        sizeBytes,
        receivedAt: Date.now(),
        ...(enqueueSeq > 0 ? { enqueueSeq } : {}),
      }, owner);
    }, fileKey => recordAttachmentFailure(event, { kind: "image", fileKey, fileName: fileKey, reason: "download_failed" }));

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

  function maxBytesForEntry(entry, savedPath = "", owner = false) {
    const mediaKind = entry?.mediaKind || mediaKindFromFile(savedPath) || mediaKindFromFile(entry?.fileName);
    if (mediaKind) {
      const configuredMedia = Number(CONFIG?.maxMediaAttachmentBytes);
      if (Number.isFinite(configuredMedia) && configuredMedia > 0) return configuredMedia;
      if (owner) return Infinity;
      return Math.max(Number(CONFIG?.maxFileAttachmentBytes || 0), DEFAULT_MAX_MEDIA_ATTACHMENT_BYTES);
    }
    const configuredFile = Number(CONFIG?.maxFileAttachmentBytes);
    return Number.isFinite(configuredFile) && configuredFile > 0 ? configuredFile : owner ? Infinity : 50 * 1024 * 1024;
  }

  async function downloadFileAttachments(event) {
    const messageId = event.message_id || event.id;
    const msgType = messageTypeOf(event);
    const enqueueSeq = Number(event?.enqueueSeq || 0);
    const entries = fileEntriesFromContent(event.content, msgType);
    if (!messageId || !entries.length) return [];
    const owner = ownerUpload(event);

    const limiter = limiterForEvent(event);
    const offset = msgType === "post" ? imageKeysFromContent(event.content, msgType).length : 0;
    const settled = await mapWithLimiter(entries, limiter, async (entry, index) => {
      const relOutput = reserveDownloadPath(CONFIG.workspace, relAttachmentPath(messageId, entry.fileKey, offset + index, entry.fileName));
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
      const limitBytes = maxBytesForEntry(entry, savedPath, owner);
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

      const binary = owner ? detectAttachmentFormatFromFile(savedPath, { expectedMediaKind: effectiveMediaKind }) : null;
      // WebM may carry only sound. The content takes precedence over the file
      // suffix and over the generic Feishu media kind.
      const detectedKind = binary ? (["audio", "video"].includes(binary.kind) ? binary.kind : "") : effectiveMediaKind;
      const detectedImage = !detectedKind ? detectImageFormatFromFile(savedPath) : null;
      const promotionLimit = owner ? Infinity : undefined;
      const promotedImage = !detectedKind && (!binary || detectedImage) && (
        isPromotableImageFile(savedPath, sizeBytes, promotionLimit)
        || isPromotableImageFile(entry.fileName, sizeBytes, promotionLimit)
        || (Boolean(detectedImage) && isPromotableImageFile(`file${detectedImage.ext}`, sizeBytes, promotionLimit))
      );
      let finalMediaKind = detectedKind;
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
      const effectiveMimeType = binary?.mimeType || finalMimeType;
      return downloaded({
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
      }, owner);
    }, entry => recordAttachmentFailure(event, { kind: entry.mediaKind || "file", fileKey: entry.fileKey,
      fileName: entry.fileName, reason: "download_failed" }));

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

  // Image and file downloads run concurrently. A receipt must follow the
  // original rich post, not the order of the two download batches.
  function orderedAttachments(event, items) {
    if (messageTypeOf(event) !== "post" || items.length < 2) return items;
    const positions = new Map();
    for (const node of messageParts(event.content, "post").nodes) {
      const key = node.file_key || node.image_key;
      if (key && !positions.has(key)) positions.set(key, positions.size);
    }
    const position = file => positions.get(file.fileKey) ?? positions.size;
    return items.sort((a, b) => position(a) - position(b));
  }

  // One event may reach both the input receipt and the actual dispatch.
  // Reuse its download only for this exact in-memory event, never by digest
  // across users or messages. The native boundary rechecks file identity.
  const downloadByEvent = new WeakMap();
  function downloadAllAttachments(event) {
    if (!event || typeof event !== "object") return Promise.resolve([]);
    const scope = [event.message_id, event.id, event.chat_id, event.sender_id, ownerUpload(event), event.content];
    const cached = downloadByEvent.get(event);
    if (cached) {
      if (cached.scope.every((value, index) => value === scope[index])) return cached.work;
      return Promise.reject(Object.assign(new Error("附件消息归属或内容已改变"), { code: "SIDE_INPUT" }));
    }
    const work = downloadEvent(event);
    downloadByEvent.set(event, { scope, work });
    // A partial receipt still owns the successfully downloaded files.
    // Preserve it for this event, including its failure details.
    work.catch(() => downloadByEvent.delete(event));
    return work;
  }

  async function downloadEvent(event) {
    event.attachmentFailures = [];
    // A retry's synthetic card anchor owns no Feishu resources. The dispatcher
    // revalidates and supplies the original local files immediately before use.
    if (event.synthetic && event.retryRunMessageId) return [];
    if (messageTypeOf(event) === "interactive") {
      const keys = event.cardImageKeys || extractCardContent(event.content, ownerUpload(event) ? ownerCardLimits : undefined).imageKeys || [];
      return downloadImageAttachments(event, { keys });
    }
    const sharedLimiter = createEventLimiter();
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
      return orderedAttachments(event, [...images, ...files]);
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
      const hint = feishuDownloadLimit(group[0]) ? "请拆分原件或提供可信工作区路径" : "请检查原消息后重发";
      reasons.push(group.length + " 个" + reason + "（" + previewNames(group) + "，" + hint + "）");
    }

    const prefix = partial
      ? `⚠️ 部分附件未成功下载（共失败 ${items.length} 个）：`
      : `⚠️ 本次消息中有 ${items.length} 个附件未能下载：`;
    const suffix = withText
      ? (partial ? "已对其余成功附件和文字继续处理。" : "以下仅基于文字继续处理，缺失附件需重发。")
      : "";
    return `${prefix}${reasons.join("；")}。${suffix}`;
  }

  const preparedGoals = new WeakMap();
  async function prepareCommandAttachments(event, command) {
    const goal = command?.name === "/goal" && CONFIG.engine === "codex";
    if (event?.synthetic || (!goal && command?.name !== "/steer")) return event;
    if (goal && (event.chat_type !== "p2p" || deps.isOwnerDm?.(event.chat_id, event) === false ||
        !command.rest || /^(?:status|view|pause|resume|clear|delete|remove)$/i.test(command.rest))) return event;
    const msgType = messageTypeOf(event);
    const requested = {
      image: imageKeysFromContent(event.content, msgType).length,
      file: fileEntriesFromContent(event.content, msgType).length,
    };
    if (!requested.image && !requested.file) return event;

    const downloadedAttachments = await downloadAllAttachments(event);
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
    if (goal) preparedGoals.set(event, downloadedAttachments);
    return event;
  }

  function formatBytes(bytes) {
    const value = Number(bytes || 0);
    if (!Number.isFinite(value) || value <= 0) return "";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  const parseCommand = (content, event) => parseCommandInput(content, {
    extractText: value => userTextFromContent(value, event?.message_type || event?.msg_type),
    engine: CONFIG.engine, group: event?.chat_type === "group",
    mentions: event?.mentions, botOpenId: event?.bot_open_id || CONFIG.botOpenId,
  });

  function attachmentPromptBlock(attachments, modes, nativePaths) {
    const all = Array.isArray(attachments) ? attachments : [];
    const position = new Map(all.map((item, i) => [item, i + 1]));
    const items = nativePaths?.size ? all.filter(item => !nativePaths.has(item)) : all;
    const imageLines = items
      .filter((item) => item?.type === "image" && item.path)
      .map(item => `${position.get(item)}. ${item.path}`);
    const mediaLines = items
      .filter(item => ["video", "audio", "media"].includes(item?.type) && item.path)
      .map(item => {
        const label = attachmentName(item.fileName) || path.basename(item.path);
        const size = formatBytes(item.sizeBytes);
        const meta = [item.type, item.duration || "", size || "", modes?.get(item) === "原生音频" ? "audio input attached" : ""].filter(Boolean).join(", ");
        return `${position.get(item)}. ${label}: ${item.path}${meta ? ` (${meta})` : ""}`;
      });
    const fileLines = items
      .filter(item => item?.path && !["image", "video", "audio", "media"].includes(item.type))
      .map(item => {
        const label = attachmentName(item.fileName) || path.basename(item.path);
        const size = formatBytes(item.sizeBytes);
        return `${position.get(item)}. ${label}: ${item.path}${size ? ` (${size})` : ""}`;
      });

    // Paths locate the original bytes for later tool use. Do not prescribe
    // a reader, shell command or content interpretation to the Agent.
    const blocks = [];
    if (imageLines.length) blocks.push(["Local image attachments:", ...imageLines].join("\n"));
    if (mediaLines.length) blocks.push(["Local media (video/audio) attachments:", ...mediaLines].join("\n"));
    if (fileLines.length) blocks.push(["Local file attachments:", ...fileLines].join("\n"));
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
    for (const text of cardReferenceTexts(event.cardReferences, attachments)) parts.push(text);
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
    preparedGoalAttachments: event => preparedGoals.get(event),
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
