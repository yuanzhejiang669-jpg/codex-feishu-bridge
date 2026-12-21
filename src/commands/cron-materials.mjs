import fs from "node:fs/promises";
import path from "node:path";
import { bindOwnerUpload } from "../attachments/native-upload.mjs";

// A scheduled attachment is a reference to an existing managed download.
// Do not copy its bytes or accept arbitrary paths from the persisted job.
const invalid = () => new Error("定时附件或来源消息无法核实，请检查原私聊、会话及文件。");

export function createCronMaterials({ runtime, materials, current, allowed }) {
  const config = runtime.CONFIG;
  function scope(event, session) {
    const settings = runtime.effectiveSessionSettings(session);
    return JSON.stringify([config.engine, config.larkProfile, event.chat_id, event.sender_id,
      session.id, settings.provider, settings.accountAlias || ""]);
  }

  async function localPath(messageId, relative) {
    const root = runtime.attachmentDir;
    if (!root || typeof relative !== "string" || !/^om_[a-zA-Z0-9_-]+$/.test(messageId)) throw invalid();
    const parts = relative.split(/[\\/]/);
    if (parts.length !== 3 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0]) ||
        parts[1] !== messageId || !/^\d+-[^:/\\\0]+$/.test(parts[2])) throw invalid();
    const file = path.join(root, ...parts);
    if (await fs.realpath(file) !== path.join(await fs.realpath(root), ...parts)) throw invalid();
    const st = await fs.lstat(file);
    if (!st.isFile() || st.nlink !== 1) throw invalid();
    return file;
  }

  async function capture(event) {
    if (!materials.selected(event)) {
      // Files before another turn or a scope change must not be claimed
      // implicitly. Do not create a text-only job on a misleading receipt.
      const store = runtime.pendingAttachmentStore;
      if (store?.cleanup?.(event.chat_id).some(file => !event.enqueueSeq || !file.enqueueSeq || file.enqueueSeq <= event.enqueueSeq) ||
          store?.hasInFlightDownloads?.(event.chat_id, { maxSeq: event.enqueueSeq })) throw invalid();
      return;
    }
    if (!allowed(event) || event.synthetic) throw invalid();
    const session = current(event);
    const expected = scope(event, session);
    const files = await materials.collect(event, null, [], session.id);
    const references = await Promise.all(files.map(async file => {
      const { messageId, fileName, type, mimeType, mediaKind, duration, sizeBytes, sideStamp } = file;
      const relative = path.relative(runtime.attachmentDir, file.path);
      if (await localPath(messageId, relative) !== path.resolve(file.path)) throw invalid();
      return { messageId, fileName, type, mimeType, mediaKind, duration, sizeBytes, sideStamp, relative };
    }));
    if (!references.length || scope(event, current(event)) !== expected) throw invalid();
    return { scope: expected, references };
  }

  async function resolveScheduledFiles(job) {
    const { scope: expected, references } = job.materials;
    const event = { chat_id: job.chatId, chat_type: job.chatType, sender_id: job.creatorOpenId, sender_union_id: job.creatorUnionId };
    if (!allowed(event) || !Array.isArray(references) || !references.length ||
        scope(event, current(event)) !== expected) throw invalid();
    // A recall may have occurred while the Bot was offline. A lookup which
    // returns only its fallback argument cannot establish ownership.
    const files = [];
    for (const ref of references) {
      if (!ref.sideStamp || runtime.isMessageRecalled?.(ref.messageId)) throw invalid();
      const file = await localPath(ref.messageId, ref.relative);
      files.push({ ...ref, path: file, receivedAt: Date.now() });
    }
    for (const message_id of new Set(files.map(f => f.messageId))) {
      const source = await runtime.enrichEvent({ message_id });
      if (source.recalled || source.message_id !== message_id || source.chat_id !== job.chatId ||
          source.sender_id !== job.creatorOpenId) throw invalid();
    }
    const verified = await materials.checked(files);
    const session = current(event);
    if (scope(event, session) !== expected) throw invalid();
    return { files: verified.map(file => bindOwnerUpload(file, runtime.attachmentDir)), session };
  }
  return { capture, resolveScheduledFiles };
}
