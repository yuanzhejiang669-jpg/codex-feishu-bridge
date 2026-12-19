import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { canSkipMessageEnrich } from "../feishu/message-enrich.mjs";
import { partitionVisionAttachments } from "../attachments/vision-guard.mjs";
import { safeSummary } from "./changes.mjs";

// File bodies, absolute paths and engine ids never enter a button value.
// Only an owner's own upload event can create an input reference.
const LIMIT = 12;
const PLAIN = /\.(?:txt|md|markdown|csv|tsv|log|js|mjs|cjs|tsx?|jsx|css|html?|py|rs|java|go|xml|ya?ml|json|sql|tex|srt|diff|patch)$/i;
const fileError = () => Object.assign(new Error("附件已撤回、失效或读取不完整。请重新发送附件和要求。"), { code: "SIDE_INPUT" });
const accepts = kind => ["plan", "adjust", "btw", "follow", "steer"].includes(kind);
const reservation = Symbol("owner input uploads");
const key = () => randomBytes(8).toString("hex");
const fingerprint = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join("/");

export function createSideMaterials(runtime, now) {
  const candidates = new Map();
  const maxAge = runtime.CONFIG.attachmentPendingTtlMs || 30 * 60_000;
  const hasFile = event => {
    if ((event.message_type || event.msg_type) !== "post") return false;
    const content = typeof event.content === "string" ? event.content : JSON.stringify(event.content || {});
    return Boolean(runtime.imageKeysFromContent?.(content, "post")?.length ||
      runtime.fileEntriesFromContent?.(content, "post")?.length || /"(?:image_key|file_key)"\s*:/.test(content));
  };
  const checked = async files => {
    if (files.length > LIMIT) throw Object.assign(fileError(), { message: "一次最多使用 12 份资料，请减少附件后重新发送。" });
    return Promise.all(files.map(async file => {
      if (!file?.messageId || !path.isAbsolute(file.path || "") ||
          runtime.isMessageRecalled?.(file.messageId) || (file.receivedAt && now() - file.receivedAt > maxAge)) throw fileError();
      const st = await fs.lstat(file.path).catch(() => null);
      if (!st?.isFile() || !st.size || (file.sideStamp && fingerprint(st) !== file.sideStamp)) throw fileError();
      return { ...file, sideStamp: fingerprint(st) };
    }));
  };
  async function download(event) {
    if (runtime.isMessageRecalled?.(event.message_id)) throw fileError();
    try {
      const source = !runtime.enrichEvent || canSkipMessageEnrich(event, { wasQueued: false }) ? event : await runtime.enrichEvent(event);
      if (source.recalled || source.chat_id !== event.chat_id || source.sender_id !== event.sender_id ||
          source.message_id !== event.message_id) throw fileError();
      const files = await runtime.downloadAllAttachments(source);
      if (!files?.length || source.attachmentFailures?.length || files.some(file => file.messageId !== event.message_id)) throw fileError();
      return await checked(files);
    } catch { throw fileError(); }
  }
  // Observe contiguous attachment-only events before they enter ordinary
  // intake. A slash request must never steal a previous queued turn's files.
  function observe(event, command, form) {
    const chat = event.chat_id;
    if (event.synthetic) { candidates.delete(chat); return; }
    const previous = candidates.get(chat);
    const ids = previous?.sender === event.sender_id && now() - previous.at <= maxAge ? previous.ids : [];
    if (!form && runtime.pendingAttachmentStore && runtime.attachmentIntake?.isAttachmentOnlyEvent(event)) {
      if (candidates.size >= 100) candidates.delete(candidates.keys().next().value);
      candidates.set(chat, { sender: event.sender_id, ids: [...ids, event.message_id].slice(-LIMIT - 1), at: now() });
      return;
    }
    candidates.delete(chat);
    if (!["/btw", "/side", "/plan"].includes(command?.name) ||
        /^(?:cancel|confirm|answer|clear)(?:\s|$)/i.test(command.rest || "")) return;
    const compatible = form?.sender === event.sender_id && (command.name === "/plan"
      ? ["plan", "adjust"].includes(form.kind) : ["btw", "follow"].includes(form.kind));
    if (compatible || ids.length) event[reservation] = compatible ? form : { ids };
  }
  // Keep a stable handle per upload (or per file in a multi-file message).
  // Neither a delayed download nor a stale click may retarget a neighbour.
  function track(form, pending, inherited = false) {
    const part = { id: key(), state: "pending", inherited };
    (form.uploads ||= []).push(part);
    part.wait = pending.then(files => {
      if (!files?.length) throw fileError();
      part.files = files.map(file => ({ id: files.length === 1 ? part.id : key(), file }));
      part.state = "ready";
    }).catch(() => { part.state = "failed"; });
    void part.wait.then(() => {
      if (form.uploads.includes(part)) form.receipt?.refresh();
    });
    return part;
  }
  function rows(form) {
    return (form.uploads || []).flatMap(part => part.files
      ? part.files.map(({ id, file }) => ({ id, file, inherited: part.inherited,
        state: runtime.isMessageRecalled?.(file.messageId) ? "recalled" : "ready" }))
      : [{ id: part.id, state: part.state }]);
  }
  function drop(form, id) {
    const parts = form.uploads || [];
    for (const part of parts) {
      if (part.files) {
        const index = part.files.findIndex(entry => entry.id === id);
        if (index < 0) continue;
        part.files.splice(index, 1);
      } else if (part.id !== id) continue;
      if (!part.files?.length) parts.splice(parts.indexOf(part), 1);
      return true;
    }
    return false;
  }
  function reserve(event, form, prior = []) {
    if (!accepts(form.kind)) return;
    if (prior.length) {
      form.prior = prior;
      for (const file of prior) track(form, checked([file]), true);
    }
    if (form.kind === "steer") return;
    const previous = candidates.get(event.chat_id);
    candidates.delete(event.chat_id);
    const selected = event[reservation] || (previous?.sender === event.sender_id && now() - previous.at <= maxAge ? previous : null);
    if (selected && (!selected.sessionId || selected.sessionId === form.sessionId)) {
      // Claim before waiting for text. Cancellation must not leave these
      // attachments in the ordinary conversation's next input.
      if (selected.ids?.length) track(form, takeUploads(event, selected).then(checked));
      else if (selected.uploads) {
        for (const part of selected.uploads) {
          if (form.prior && part.inherited) continue;
          (form.uploads ||= []).push(part);
          if (part.state === "pending") void part.wait.then(() => form.receipt?.refresh());
        }
      }
    }
  }
  async function takeUploads(event, slot) {
    if (!slot?.ids?.length) return [];
    const ids = new Set(slot.ids);
    const store = runtime.pendingAttachmentStore;
    const options = { maxSeq: event.enqueueSeq, messageIds: ids };
    await store.waitForDownloads(event.chat_id, options);
    const ack = runtime.attachmentIntake.consumePendingAck?.(event.chat_id, options);
    const files = await store.withAttachmentLock(event.chat_id, () => {
      const selected = [];
      for (const id of ids) selected.push(...store.dropItemsForMessage(id, event.chat_id));
      return selected;
    });
    if (ack?.failures?.length || ack?.droppedCount || new Set(files.map(f => f.messageId)).size !== ids.size) throw fileError();
    return files;
  }
  async function collect(event, form, prior = [], sessionId, guard) {
    const slot = form || event[reservation];
    if ((slot?.sessionId && slot.sessionId !== sessionId) || (slot?.guard && slot.guard !== guard)) throw fileError();
    const parts = slot?.uploads || [];
    const [uploaded, , direct] = await Promise.all([
      takeUploads(event, slot), Promise.all(parts.map(part => part.wait)),
      !event.synthetic && hasFile(event) ? download(event) : [],
    ]);
    if (parts.some(part => part.state !== "ready")) throw fileError();
    const staged = parts.flatMap(part => part.files.map(entry => entry.file));
    const files = await checked([...(slot?.prior === prior ? [] : prior), ...uploaded, ...staged, ...direct]);
    if (files.length && partitionVisionAttachments(files).demotedImages.length) {
      throw Object.assign(fileError(), { message: "图片过多、过大或格式不支持。请缩小图片或分批发送，尚未提交。" });
    }
    return files;
  }
  function stage(event, form, verify, notify) {
    if (!accepts(form?.kind) || !runtime.downloadAllAttachments) return;
    if (!runtime.attachmentIntake?.isAttachmentOnlyEvent(event) && !(hasFile(event) && !runtime.userTextFromContent?.(event.content, "post"))) return;
    if (!event._alreadyRemembered && runtime.rememberEvent?.(event.event_id || event.message_id, event.message_id)) return async () => {};
    if (rows(form).length >= LIMIT) {
      return async () => { await notify("本次最多 12 份附件。这条没有加入，请移除不需要的附件后再发。"); };
    }
    // Reserve a position synchronously, even if downloads finish out of order.
    const part = track(form, Promise.resolve().then(async () => {
      const source = await verify();
      if (!source) throw fileError();
      form.receipt?.pending();
      return download(source);
    }));
    return async () => {
      await part.wait;
      if (!form.receipt && part.state === "failed") await notify("附件没有成功加入，请取消本次输入后重发。");
    };
  }
  return { accepts, observe, reserve, hasFile, stage, collect, checked, rows, drop, clear: () => candidates.clear() };
}

// An uploaded text file can supply context even in Claude's tool-free /btw.
// Never follow a path guessed from a question or from untrusted document text.
export async function sourceNotes(files) {
  const items = [];
  let remaining = 48_000;
  for (const file of files) {
    if (file.type === "image") continue;
    const item = { name: file.fileName || path.basename(file.path), path: file.path };
    if (PLAIN.test(item.name) && remaining > 0) {
      const handle = await fs.open(file.path, "r");
      try {
        const stat = await handle.stat();
        if (fingerprint(stat) !== file.sideStamp) throw fileError();
        const buf = Buffer.alloc(Math.min(stat.size, remaining * 4));
        const { bytesRead } = await handle.read(buf);
        const text = buf.subarray(0, bytesRead).toString("utf8");
        if (!text.includes("\0") && !text.includes("\ufffd")) {
          item.text = safeSummary(text.slice(0, remaining));
          item.partial = bytesRead < stat.size || text.length > remaining;
          remaining -= Math.min(text.length, remaining);
        }
      } finally { await handle.close(); }
    }
    items.push(item);
  }
  return items;
}
