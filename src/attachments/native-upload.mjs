import fs from "node:fs";
import path from "node:path";
import { constants as bufferConstants } from "node:buffer";

// Set only after the caller verified the private sender AND the managed file.
// Object spread keeps this internal marker. JSON, card fields and persisted
// job references cannot manufacture it. Cron revalidates the owner and path.
const upload = Symbol("verified private upload");
export const attachmentFingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("/");
export const isOwnerUpload = file => Boolean(file?.[upload]);
const changed = () => Object.assign(new Error("附件已变化或不可读，本次未提交。请重新发送原件。"), { code: "SIDE_INPUT" });

// Native text blocks carry only the selected card body and the correspondence
// to this turn's files. Private message IDs and resource keys stay local.
export function cardReferenceTexts(references, files) {
  if (!references?.length) return [];
  const positions = new Map();
  for (const [i, file] of files.entries()) {
    if (!file.fileKey) continue;
    if (!positions.has(file.messageId)) positions.set(file.messageId, new Map());
    positions.get(file.messageId).set(file.fileKey, i + 1);
  }
  return references.map(reference => {
    if (!reference.isCurrent?.()) throw changed();
    if (!reference.imageKeys.length) return reference.text;
    const local = positions.get(reference.messageId);
    return JSON.stringify({ ...JSON.parse(reference.text),
      imageAttachments: reference.imageKeys.map(key => local?.get(key) ?? null) });
  });
}

export function bindOwnerUpload(file, root) {
  if (!file?.path || !root || !file.messageId) throw changed();
  const target = path.resolve(file.path);
  const parts = path.relative(path.resolve(root), target).split(path.sep);
  if (parts.length !== 3 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0]) || parts[1] !== file.messageId ||
      !/^\d+-/.test(parts[2]) || fs.realpathSync(target) !== path.join(fs.realpathSync(root), ...parts)) throw changed();
  const st = fs.lstatSync(target);
  if (!st.isFile() || st.nlink !== 1 || !st.size) throw changed();
  const stamp = attachmentFingerprint(st);
  if (file.sideStamp && file.sideStamp !== stamp) throw changed();
  return { ...file, sizeBytes: st.size, sideStamp: stamp, [upload]: { target, stamp, realPath: fs.realpathSync(target) } };
}

// A queued reference is not proof that the same file is still there. Check
// the descriptor, including paths which Codex will read in another process.
export function checkOwnerUpload(file) {
  const record = file?.[upload];
  if (!record) return false;
  try {
    if (path.resolve(file.path) !== record.target) throw changed();
    const st = fs.lstatSync(record.target);
    if (!st.isFile() || st.nlink !== 1 || attachmentFingerprint(st) !== record.stamp ||
        fs.realpathSync(record.target) !== record.realPath) throw changed();
    return true;
  } catch { throw changed(); }
}

// One bridge representation per original upload within a submission.
// Do not merge separate messages by name or content hash. Selected files
// have already crossed the verified sender + real path boundary.
export function uniqueUploads(items = []) {
  const seen = new Set();
  return items.filter(file => {
    if (!checkOwnerUpload(file)) return true;
    const identity = file[upload].target;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

// On the base64 transports the JSON message itself must fit a JS string.
// Account for binary expansion before allocating a large buffer. Never split
// one user turn across several model requests or quietly omit an attachment.
export function binaryEncoder() {
  let encoded = 0;
  return file => {
    const record = file[upload];
    if (record) checkOwnerUpload(file);
    const fd = fs.openSync(file.path, "r");
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || (record && (st.nlink !== 1 || attachmentFingerprint(st) !== record.stamp))) throw changed();
      encoded += 4 * Math.ceil(st.size / 3);
      if (encoded > bufferConstants.MAX_STRING_LENGTH) {
        throw Object.assign(new Error("原件编码后超过当前运行时的单条消息容量，尚未提交。请分批发送。"), { code: "ATTACHMENT_TRANSPORT_SIZE" });
      }
      const bytes = fs.readFileSync(fd);
      if (bytes.length !== st.size || (record && attachmentFingerprint(fs.fstatSync(fd)) !== record.stamp)) throw changed();
      return bytes.toString("base64");
    } finally { fs.closeSync(fd); }
  };
}
