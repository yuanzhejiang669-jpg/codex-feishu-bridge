import fs from "node:fs";
import path from "node:path";
import { checkOwnerUpload, isOwnerUpload } from "./native-upload.mjs";
import { extraMediaHeader } from "./media-header.mjs";

export const VISION_IMAGE_MIME_TYPES = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
});

export const MEDIA_VIDEO_MIME_TYPES = Object.freeze({
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".m4v": "video/x-m4v",
  ".3gp": "video/3gpp",
  ".mpeg": "video/mpeg", ".mpg": "video/mpeg", ".wmv": "video/wmv", ".flv": "video/x-flv",
});

export const MEDIA_AUDIO_MIME_TYPES = Object.freeze({
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".amr": "audio/amr",
});

// An operator may opt into a count limit. Byte defaults apply only outside
// verified owner uploads. Individual transports enforce their actual bounds.
export const DEFAULT_MAX_INLINE_VISION_IMAGES = Number.POSITIVE_INFINITY;
export const DEFAULT_MAX_SINGLE_VISION_IMAGE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_VISION_IMAGE_BYTES = 20 * 1024 * 1024;

function positiveInt(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function visionImageMimeType(filePathOrName = "") {
  const ext = path.extname(String(filePathOrName || "")).toLowerCase();
  return VISION_IMAGE_MIME_TYPES[ext] || "";
}

export function detectImageFormatFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null;
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { ext: ".png", mimeType: "image/png" };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: ".jpg", mimeType: "image/jpeg" };
  }
  if (
    buffer.length >= 6
    && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38
    && (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    return { ext: ".gif", mimeType: "image/gif" };
  }
  if (
    buffer.length >= 12
    && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return { ext: ".webp", mimeType: "image/webp" };
  }
  return null;
}

export function detectImageFormatFromFile(filePath = "") {
  const target = String(filePath || "").trim();
  if (!target) return null;
  let fd = null;
  try {
    fd = fs.openSync(target, "r");
    const header = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, header, 0, 12, 0);
    return detectImageFormatFromBuffer(header.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function detectAttachmentFormatFromBuffer(buffer, { expectedMediaKind = "" } = {}) {
  const image = detectImageFormatFromBuffer(buffer);
  if (image) return { ...image, kind: "image" };
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;

  // PDF: %PDF-
  if (
    buffer.length >= 5
    && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46 && buffer[4] === 0x2d
  ) {
    return { ext: ".pdf", mimeType: "application/pdf", kind: "document" };
  }
  // Ogg / Opus (Feishu voice messages)
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    if (buffer.subarray(0, 128).includes(Buffer.from("theora"))) return null;
    return { ext: ".ogg", mimeType: "audio/ogg", kind: "audio" };
  }
  // WAV: RIFF....WAVE
  if (
    buffer.length >= 12
    && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x41 && buffer[10] === 0x56 && buffer[11] === 0x45
  ) {
    return { ext: ".wav", mimeType: "audio/wav", kind: "audio" };
  }
  // FLAC: fLaC
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) {
    return { ext: ".flac", mimeType: "audio/flac", kind: "audio" };
  }
  // AMR: #!AMR
  if (
    buffer.length >= 5
    && buffer[0] === 0x23 && buffer[1] === 0x21 && buffer[2] === 0x41 && buffer[3] === 0x4d && buffer[4] === 0x52
  ) {
    return { ext: ".amr", mimeType: "audio/amr", kind: "audio" };
  }
  // MP3: ID3 tag or MPEG audio sync word (only when expected audio or ID3 header)
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    return { ext: ".mp3", mimeType: "audio/mpeg", kind: "audio" };
  }
  if (
    expectedMediaKind === "audio"
    && buffer[0] === 0xff && (buffer[1] === 0xfb || buffer[1] === 0xf3 || buffer[1] === 0xf2)
  ) {
    return { ext: ".mp3", mimeType: "audio/mpeg", kind: "audio" };
  }
  return extraMediaHeader(buffer);
}

export function detectAttachmentFormatFromFile(filePath = "", options = {}) {
  const target = String(filePath || "").trim();
  if (!target) return null;
  let fd = null;
  try {
    fd = fs.openSync(target, "r");
    const header = Buffer.alloc(32);
    const bytes = fs.readSync(fd, header, 0, header.length, 0);
    // Inspect track headers only for containers that need them.
    const prefix = header.readUInt32BE(0);
    if ([0x1a45dfa3, 0x4f676753, 0x49492a00, 0x4d4d002a, 0x3026b275].includes(prefix) ||
        /^\uFEFF?\s*</.test(header.toString("utf8", 0, bytes))) {
      const max = prefix === 0x1a45dfa3 ? 256 * 1024 : 64 * 1024;
      const buf = Buffer.allocUnsafe(Math.min(max, fs.fstatSync(fd).size));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return detectAttachmentFormatFromBuffer(buf.subarray(0, n), options);
    }
    return detectAttachmentFormatFromBuffer(header.subarray(0, bytes), options);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function resolveVisionImageMimeType(filePath = "", fileName = "") {
  const detected = filePath ? detectImageFormatFromFile(filePath) : null;
  if (detected?.mimeType) return detected.mimeType;
  return visionImageMimeType(filePath) || visionImageMimeType(fileName);
}

// Only a verified upload can introduce new binary content. A request from
// a card, persisted JSON, CLI output or an arbitrary local path cannot.
export function verifiedBinaryFormat(file) {
  if (!isOwnerUpload(file) || file.type === "image") return null;
  checkOwnerUpload(file);
  const detected = detectAttachmentFormatFromFile(file.path, { expectedMediaKind: file.mediaKind || file.type });
  if (detected?.mimeType === "application/pdf" || detected?.kind === "audio" ||
      detected?.kind === "video") return detected;
  return null;
}

const moreImageTypes = {
  codex: new Set(["image/bmp"]),
  // Claude Code 2.1.355 converts these to PNG. Leave conversion to the CLI.
  claude: new Set(["image/bmp", "image/avif", "image/heic", "image/heif", "image/tiff"]),
  antigravity: new Set(["image/bmp", "image/svg+xml", "image/tiff", "image/avif", "image/heic", "image/heif"]),
};

// Resolve nonstandard pictures from bytes rather than a user-controlled
// suffix. These must still pass the same configured count/size budgets.
function nativePictureType(file, engine) {
  if (!checkOwnerUpload(file)) return "";
  const type = detectAttachmentFormatFromFile(file.path)?.mimeType;
  if (moreImageTypes[engine]?.has(type)) return type;
  // A JPEG suffix cannot turn known AVIF, HEIC, PDF or video bytes into JPEG.
  return type && !Object.values(VISION_IMAGE_MIME_TYPES).includes(type) ? null : "";
}

export function mediaMimeType(filePathOrName = "") {
  const ext = path.extname(String(filePathOrName || "")).toLowerCase();
  return MEDIA_VIDEO_MIME_TYPES[ext] || MEDIA_AUDIO_MIME_TYPES[ext] || "";
}

export function mediaKindFromFile(filePathOrName = "") {
  const ext = path.extname(String(filePathOrName || "")).toLowerCase();
  if (MEDIA_VIDEO_MIME_TYPES[ext]) return "video";
  if (MEDIA_AUDIO_MIME_TYPES[ext]) return "audio";
  return "";
}

export function isPromotableImageFile(filePathOrName = "", sizeBytes = 0, maxBytes = DEFAULT_MAX_SINGLE_VISION_IMAGE_BYTES) {
  const mime = visionImageMimeType(filePathOrName);
  if (!mime) return false;
  const bytes = Number(sizeBytes || 0);
  return Number.isFinite(bytes) && bytes > 0 && bytes <= maxBytes;
}

export function partitionVisionAttachments(attachments = [], options = {}) {
  const privateBatch = Array.isArray(attachments) && attachments.length && attachments.every(isOwnerUpload);
  const singleDefault = privateBatch ? Infinity : DEFAULT_MAX_SINGLE_VISION_IMAGE_BYTES;
  const totalDefault = privateBatch ? Infinity : DEFAULT_MAX_TOTAL_VISION_IMAGE_BYTES;
  const maxImages = options.maxImages != null
    ? positiveInt(options.maxImages, DEFAULT_MAX_INLINE_VISION_IMAGES)
    : positiveInt(process.env.CODEX_FEISHU_MAX_INLINE_VISION_IMAGES, DEFAULT_MAX_INLINE_VISION_IMAGES);
  const maxSingleBytes = options.maxSingleBytes != null
    ? positiveInt(options.maxSingleBytes, singleDefault)
    : positiveInt(process.env.CODEX_FEISHU_MAX_SINGLE_VISION_IMAGE_BYTES, singleDefault);
  const maxTotalBytes = options.maxTotalBytes != null
    ? positiveInt(options.maxTotalBytes, totalDefault)
    : positiveInt(process.env.CODEX_FEISHU_MAX_TOTAL_VISION_IMAGE_BYTES, totalDefault);

  const inlineImages = [];
  const demotedImages = [];
  const files = [];
  let totalInlineBytes = 0;

  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    if (!attachment?.path) continue;
    const extra = nativePictureType(attachment, options.engine);
    const isImage = attachment.type === "image" || !!extra;
    const exists = isImage && fs.existsSync(attachment.path);
    const mimeType = exists && extra !== null && options.imagesSupported !== false
      ? (extra || resolveVisionImageMimeType(attachment.path, attachment.fileName) || (attachment.mimeType && Object.values(VISION_IMAGE_MIME_TYPES).includes(attachment.mimeType) ? attachment.mimeType : ""))
      : "";
    if (isImage && mimeType && exists) {
      let size = 0;
      try {
        size = fs.statSync(attachment.path).size;
      } catch {
        size = Number(attachment.sizeBytes || 0);
      }
      if (size > maxSingleBytes) {
        demotedImages.push({ attachment, mimeType, size, reason: "too_large" });
        files.push({ attachment, demoted: true, reason: "too_large", size });
        continue;
      }
      if (inlineImages.length >= maxImages) {
        demotedImages.push({ attachment, mimeType, size, reason: "count_limit" });
        files.push({ attachment, demoted: true, reason: "count_limit", size });
        continue;
      }
      if (totalInlineBytes + size > maxTotalBytes) {
        demotedImages.push({ attachment, mimeType, size, reason: "total_size_limit" });
        files.push({ attachment, demoted: true, reason: "total_size_limit", size });
        continue;
      }
      inlineImages.push({ attachment, mimeType, size });
      totalInlineBytes += size;
      continue;
    }
    if (isImage && exists) {
      demotedImages.push({ attachment, mimeType, reason: "unsupported_format" });
      files.push({ attachment, demoted: true, reason: "unsupported_format" });
    } else files.push({ attachment, demoted: false });
  }

  return {
    inlineImages,
    demotedImages,
    files,
    totalInlineBytes,
    limits: { maxImages, maxSingleBytes, maxTotalBytes },
  };
}

export function formatDemotedVisionNotice(demotedImages = [], limits = {}) {
  if (!Array.isArray(demotedImages) || !demotedImages.length) return "";
  const maxImages = limits.maxImages || DEFAULT_MAX_INLINE_VISION_IMAGES;
  const maxTotalMb = Math.round((limits.maxTotalBytes || DEFAULT_MAX_TOTAL_VISION_IMAGE_BYTES) / (1024 * 1024));
  const lines = demotedImages.map((entry, idx) => {
    const label = entry.attachment?.fileName || entry.attachment?.name || path.basename(entry.attachment?.path || "");
    const reasonText = entry.reason === "unsupported_format" ? "格式无法直接识图" : entry.reason === "too_large"
      ? "单张超限"
      : entry.reason === "count_limit"
        ? `超出单轮直传张数上限(${maxImages}张)`
        : `超出单轮直传总大小上限(${maxTotalMb}MiB)`;
    return `${idx + 1}. ${label}: ${entry.attachment?.path || ""} (${reasonText})`;
  });
  return [
    `[图片附件降级保留] 以下 ${demotedImages.length} 张图片未直接内联进视觉通道，已完整保存在本地路径，如需查看请使用文件读取工具打开：`,
    ...lines,
  ].join("\n");
}

export const feishuDownloadLimit = item => /\b234037\b/.test(String(item?.detail || ""));
export const downloadLimitNotice = "超过飞书消息资源下载上限（100 MB，234037），尚未取得原件";

export function attachmentFailureReason(item = {}) {
  const detail = String(item.detail || "");
  if (feishuDownloadLimit(item)) return downloadLimitNotice;
  if (item.reason === "missing_file") return "下载后未落盘";
  if (/\b234003\b|file not in (?:msg|message)/i.test(detail)) return "附件与原消息不匹配";
  if (/\b(?:401|403|unauthorized|forbidden)\b|permission denied|无权限/i.test(detail)) return "无权读取附件";
  if (/\b(?:EOF|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|timeout)\b|timed out|network error|连接超时/i.test(detail)) return "因网络波动下载失败";
  return "下载失败";
}

export function formatAttachmentFailurePromptNote(failures = [], maxFileBytes = 50 * 1024 * 1024) {
  if (!Array.isArray(failures) || !failures.length) return "";
  const fallbackMaxBytes = Number(maxFileBytes || 50 * 1024 * 1024);
  const kindFallback = (kind) => (
    kind === "image"
      ? "图片附件"
      : kind === "video"
        ? "视频附件"
        : kind === "audio"
          ? "语音附件"
          : "文件附件"
  );
  const lines = failures.map((item, idx) => {
    const name = item.fileName || item.fileKey || kindFallback(item.kind);
    const maxMb = (Number(item.maxBytes || fallbackMaxBytes) / (1024 * 1024)).toFixed(0);
    const reason = item.reason === "too_large"
      ? `超过 ${maxMb}MB 大小限制`
      : attachmentFailureReason(item);
    return `${idx + 1}. ${name}（${reason}）`;
  });
  return [
    `[附件下载缺失提示] 用户本条消息中共有 ${failures.length} 个附件未能成功下载，请勿假设已看到这些附件，并在回复中必要时提示用户重发：`,
    ...lines,
  ].join("\n");
}
