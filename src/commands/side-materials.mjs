import fs from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { canSkipMessageEnrich } from "../feishu/message-enrich.mjs";
import { hasMessageAttachments, isAttachmentOnlyEvent } from "../attachments/intake.mjs";
import { downloadLimitNotice, feishuDownloadLimit, mediaKindFromFile, partitionVisionAttachments, verifiedBinaryFormat } from "../attachments/vision-guard.mjs";
import { isUtf8 } from "node:buffer";
import { documentText } from "../attachments/document-text.mjs";
import { attachmentFingerprint } from "../attachments/native-upload.mjs";
export { attachmentFingerprint };

// File bodies, absolute paths and engine ids never enter a button value.
// Only an owner's own upload event can create an input reference.
export const cancelBtw = /^cancel(?: ([a-f0-9]{16}))?$/;
export const isBtwControl = command => ["/btw", "/side"].includes(command?.name) &&
  (command.rest === "clear" || cancelBtw.test(command.rest));
const limitHint = downloadLimitNotice + "。请拆分原件或提供可信工作区路径。";
const fileError = (platformLimit = false) => Object.assign(new Error(platformLimit ? limitHint :
  "附件已撤回、失效或读取不完整。请重新发送附件和要求。"), { code: "SIDE_INPUT", platformLimit });
export const acceptsMaterials = kind => ["plan", "adjust", "btw", "follow", "steer", "goal", "answer"].includes(kind);
const accepts = acceptsMaterials;
const reservation = Symbol("owner input uploads");
const key = () => randomBytes(8).toString("hex");
const fingerprint = attachmentFingerprint;

export function materialNotice(notes, engine, kind) {
  const labels = notes.flatMap(note => {
    const status = note.warning || (note.extraction ? "已提取文字" : "");
    return status ? [Array.from(path.basename(note.name)).slice(-36).join("") + " · " + status] : [];
  });
  if (!labels.length) return "";
  if (notes.some(n => n.extraction)) labels.push("本地文档解析仅提取文字，未提取内嵌图片或对象。");
  if (notes.some(n => n.nativeCandidate)) labels.push(engine === "claude"
    ? "PDF 同时以原生文档块提交，是否解析成功取决于当前模型和渠道。"
    : engine === "codex" ? "按当前模型声明提交可用音频。仅路径的文件需要工具读取。"
    : "反重力按本次 ACP 能力附带音视频或 PDF 原件。未声明支持的类型保留路径，不能据此认定模型已读取。");
  if (notes.some(n => n.delivery)) labels.push(engine === "claude" && kind === "btw"
    ? "Claude 插问无法读取仅提供路径的附件。请提供文字、字幕或改用普通消息。"
    : "未解析的原件已提供路径，是否可读取取决于引擎和工具权限。");
  return labels.join("\n");
}

export function createSideMaterials(runtime, now, hasDraft = () => false) {
  const candidates = new Map();
  const inline = new WeakSet();
  const maxAge = runtime.CONFIG.attachmentPendingTtlMs || 30 * 60_000;
  const hasFile = event => hasMessageAttachments(event, runtime);
  const onlyFiles = event => runtime.attachmentIntake?.isAttachmentOnlyEvent?.(event) || isAttachmentOnlyEvent(event, runtime);
  const checked = async files => {
    return Promise.all(files.map(async file => {
      if (!file?.messageId || !path.isAbsolute(file.path || "") ||
          runtime.isMessageRecalled?.(file.messageId) || (file.receivedAt && now() - file.receivedAt > maxAge)) throw fileError();
      const st = await fs.lstat(file.path).catch(() => null);
      if (!st?.isFile() || !st.size || (file.sideStamp && fingerprint(st) !== file.sideStamp)) throw fileError();
      return { ...file, sideStamp: fingerprint(st) };
    }));
  };
  async function beforeSteer(event, files) {
    if (event.pendingSteerIncomplete || (!event.synthetic && runtime.attachmentIntake?.failuresForSelection?.(files)?.length)) {
      throw fileError();
    }
    if (files.length) {
      await warnDemotion(event, files);
      event.attachments = await checked(files);
    }
  }
  async function warnDemotion(event, files) {
    const count = partitionVisionAttachments(files, { engine: runtime.CONFIG.engine }).demotedImages.length;
    if (!count) return;
    try {
      await runtime.sendText(event.chat_id, count + " 张图片因格式、数量或大小限制只提供文件路径，未直接传入视觉通道。原文件保留。",
        "attachment-vision-notice", event.message_id);
    } catch {
      runtime.log?.("WARN", "attachment vision notice failed", { messageId: event.message_id, count });
    }
  }
  async function beforeMessage(event, ack = {}) {
    const files = event.attachments || [];
    if (!files.length && !event.attachmentFailures?.length && !ack.droppedCount) return true;
    if (!event.synthetic && event.chat_type === "p2p") {
      const store = runtime.pendingAttachmentStore;
      const scope = store?.sessionForChat?.(event.chat_id);
      const failures = [...new Set([...(event.attachmentFailures || []),
        ...(runtime.attachmentIntake?.failuresForSelection?.(files) || [])])];
      const rows = files.length ? await batch(files) : [];
      const valid = rows.filter(r => r.file && !runtime.isMessageRecalled?.(r.file.messageId)).map(r => r.file);
      const recalled = runtime.isMessageRecalled?.(event.message_id);
      const switched = scope && store.sessionForChat(event.chat_id) !== scope;
      if (recalled || switched || failures.length || ack.droppedCount || valid.length !== files.length) {
        // Return only valid siblings to the original selection. The next
        // instruction is a new, explicit submission after the warning.
        const keep = valid.filter(f => !recalled || f.messageId !== event.message_id);
        if (keep.length && store) {
          await store.withAttachmentLock(event.chat_id, () => store.add(event.chat_id, keep, scope));
          if (!switched && !candidates.has(event.chat_id) && event.sender_id) {
            candidates.set(event.chat_id, { sender: event.sender_id, ids: [...new Set(keep.map(f => f.messageId))], at: now() });
          }
        }
        const hint = switched ? "会话已切换，请切回原会话核对。" :
          keep.length && store ? "有效附件已暂存，请用 /queue files 核对后补发缺件并重新发送要求。" : "请重新发送附件和要求。";
        const detail = failures.length && runtime.formatAttachmentFailureNotice?.(failures);
        await runtime.sendText(event.chat_id, [detail, "附件不完整或已撤回，本次未提交。" + hint].filter(Boolean).join("\n"),
          "incomplete-attachments", event.message_id);
        return false;
      }
      event.attachments = valid;
    }
    if (files.length) await warnDemotion(event, files);
    return true;
  }
  // A single rich message may contain multiple files. Keep good siblings
  // selectable, but do not submit a partial batch without an explicit removal.
  async function batch(files, failures = []) {
    const results = await Promise.allSettled(files.map(file => checked([file])));
    const rows = results.map((result, index) => result.status === "fulfilled"
      ? { file: result.value[0] } : { failed: files[index] });
    for (const failure of failures) rows.push({ failed: failure || {} });
    if (!rows.length) throw fileError();
    return rows;
  }
  function complete(rows) {
    if (rows.some(row => row.failed)) throw fileError(rows.some(row => feishuDownloadLimit(row.failed)));
    return rows.map(row => row.file);
  }
  async function download(event) {
    if (runtime.isMessageRecalled?.(event.message_id)) throw fileError();
    try {
      const prepared = runtime.preparedGoalAttachments?.(event);
      if (prepared) {
        const missing = event.attachmentDownload?.failed || {};
        if (missing.image || missing.file || prepared.some(file => file.messageId !== event.message_id)) {
          throw fileError(event.attachmentFailures?.some(feishuDownloadLimit));
        }
        return await batch(prepared, event.attachmentFailures);
      }
      const source = !runtime.enrichEvent || canSkipMessageEnrich(event, { wasQueued: false }) ? event : await runtime.enrichEvent(event);
      if (source.recalled || source.sourceMismatch || source.chat_id !== event.chat_id || source.sender_id !== event.sender_id ||
          source.message_id !== event.message_id) throw fileError();
      const files = await runtime.downloadAllAttachments(source);
      if (!Array.isArray(files) || files.some(file => file?.messageId !== event.message_id)) throw fileError();
      return await batch(files, source.attachmentFailures);
    } catch (error) { throw fileError(error?.platformLimit === true); }
  }
  function preview(event, command) {
    return command?.name === "/plan" && (!command.rest || command.rest === "full") && hasDraft(event);
  }
  function acceptsCommand(event, command) {
    const rest = command.rest || "";
    switch (command.name) {
      case "/btw":
      case "/side": return !isBtwControl(command);
      case "/plan": return !preview(event, command) && !/^(?:cancel|confirm)(?:\s|$)/.test(rest);
      case "/goal": return Boolean(rest) && !/^(?:status|view|pause|resume|delete|remove|clear)$/i.test(rest);
      case "/cron": return /^\s*add(?:\s|$)/i.test(rest);
      case "/steer": return true;
      default: return false;
    }
  }
  // Observe contiguous attachment-only events before they enter ordinary
  // intake. A slash request must never steal a previous queued turn's files.
  function observe(event, command, form) {
    const chat = event.chat_id;
    if (isBtwControl(command)) return;
    if (event.synthetic) { candidates.delete(chat); return; }
    const previous = candidates.get(chat);
    const ids = previous?.sender === event.sender_id && now() - previous.at <= maxAge ? previous.ids : [];
    if (!form && runtime.pendingAttachmentStore && onlyFiles(event)) {
      if (candidates.size >= 100) candidates.delete(candidates.keys().next().value);
      // Keep the full sequence until the pending store reports actual
      // results. Trimming IDs here could silently orphan an earlier upload.
      candidates.set(chat, { sender: event.sender_id, ids: [...new Set([...ids, event.message_id])], at: now() });
      return;
    }
    if (!command && ids.length && !form && !hasFile(event) &&
        runtime.userTextFromContent?.(event.content, event.message_type || event.msg_type)?.trim() === "") return;
    if (["/queue", "/status", "/help", "/list", "/sessions", "/usage", "/actions", "/context", "/now", "/how", "/diff"].includes(command?.name) ||
        (command?.name === "/resume" && !command.rest) || preview(event, command) ||
        (command?.name === "/goal" && /^(?:status|view)?$/i.test(command.rest || "")) ||
        (command?.name === "/cron" && /^(?:list|ls|help|帮助)?$/i.test(command.rest?.trim() || "")) ||
        (["/model", "/provider", "/effort", "/mode", "/fast"].includes(command?.name) &&
          /^(?:list|status|view|refresh)?$/i.test(command.rest || ""))) return;
    candidates.delete(chat);
    if (!command || !acceptsCommand(event, command)) return;
    if (command.name === "/cron") {
      if (!form && ids.length) event[reservation] = { ids };
      return;
    }
    const goal = command?.name === "/goal";
    if (command.name === "/steer" || (command.name === "/plan" && /^answer(?:\s|$)/.test(command.rest))) return;
    const compatible = form?.sender === event.sender_id && (command.name === "/plan"
      ? ["plan", "adjust"].includes(form.kind) : goal ? form.kind === "goal" : ["btw", "follow"].includes(form.kind));
    if (compatible || ids.length) event[reservation] = compatible ? form : { ids };
  }
  function forget(chat, ids) {
    const entry = candidates.get(chat);
    if (!entry) return;
    entry.ids = entry.ids.filter(id => !ids.has(id));
    if (!entry.ids.length) candidates.delete(chat);
  }
  // Keep a stable handle per upload (or per file in a multi-file message).
  // Neither a delayed download nor a stale click may retarget a neighbour.
  function track(form, pending, inherited = false, messageCount = 1, submitting = false) {
    const part = { id: key(), state: "pending", inherited, messageCount };
    (form.uploads ||= []).push(part);
    const finished = pending.then(entries => {
      if (!entries?.length) throw fileError();
      part.files = entries.map(entry => ({ id: entries.length === 1 ? part.id : key(), ...entry }));
      part.state = "ready";
    }).catch(() => { part.state = "failed"; });
    part.wait = Promise.race([finished, new Promise(resolve => { part.release = resolve; })]);
    void part.wait.then(() => {
      if (!submitting && form.uploads.includes(part)) form.receipt?.refresh();
    });
    return part;
  }
  function rows(form) {
    return (form.uploads || []).flatMap(part => part.files
      ? part.files.map(({ id, file, failed }) => ({ id, file: file || failed, inherited: part.inherited,
        state: failed ? "failed" : runtime.isMessageRecalled?.(file.messageId) ? "recalled"
          : file.receivedAt && now() - file.receivedAt > maxAge ? "expired" : "ready" }))
      : [{ id: part.id, state: part.state, messageCount: part.messageCount }]);
  }
  function problem(form) {
    const selected = rows(form);
    if (selected.some(row => row.state === "failed" && feishuDownloadLimit(row.file))) return limitHint;
    if (selected.some(row => row.state !== "ready")) return "附件接收不完整、已撤回或已过期，请移除相应条目后按需重发。";
    return "";
  }
  function revision(form) {
    return createHash("sha256").update(rows(form).map(row => row.id + ":" + row.state).join(",")).digest("hex").slice(0, 16);
  }
  function dropAll(form, expected) {
    if (!form.uploads?.length || revision(form) !== expected) return false;
    for (const part of form.uploads.splice(0)) part.release();
    return true;
  }
  function drop(form, id) {
    const parts = form.uploads || [];
    for (const part of parts) {
      if (part.files) {
        const index = part.files.findIndex(entry => entry.id === id);
        if (index < 0) continue;
        part.files.splice(index, 1);
      } else if (part.id !== id) continue;
      if (!part.files?.length) {
        parts.splice(parts.indexOf(part), 1);
        part.release();
      }
      return true;
    }
    return false;
  }
  function reserve(event, form, prior = []) {
    if (!accepts(form.kind)) return;
    if (prior.length) {
      form.prior = prior;
      for (const file of prior) track(form, batch([file]), true);
    }
    const previous = candidates.get(event.chat_id);
    candidates.delete(event.chat_id);
    const selected = event[reservation] || (previous?.sender === event.sender_id && now() - previous.at <= maxAge ? previous : null);
    if (selected && (!selected.sessionId || selected.sessionId === form.sessionId)) {
      // Claim before waiting for text. Cancellation must not leave these
      // attachments in the ordinary conversation's next input.
      if (selected.ids?.length) track(form, takeUploads(event, selected), false, selected.ids.length);
      else if (selected.uploads) {
        for (const part of selected.uploads) {
          if (form.prior && part.inherited) continue;
          (form.uploads ||= []).push(part);
          if (part.state === "pending") void part.wait.then(() => form.receipt?.refresh());
        }
      }
    }
    // Bare /plan, /plan adjust and /btw may open a form from a rich post.
    if (!event.synthetic && hasFile(event)) track(form, download(event));
  }
  async function takeUploads(event, slot) {
    if (!slot?.ids?.length) return [];
    const ids = new Set(slot.ids);
    const store = runtime.pendingAttachmentStore;
    const options = { maxSeq: event.enqueueSeq, messageIds: ids };
    await store.waitForDownloads(event.chat_id, options);
    const ack = runtime.attachmentIntake.consumePendingAck?.(event.chat_id, options);
    const files = await store.withAttachmentLock(event.chat_id, () => {
      const selected = store.cleanup(event.chat_id).filter(file => ids.has(file.messageId));
      return store.dropSelected(event.chat_id, new Set(selected)) ? selected : [];
    });
    const missing = ids.size - new Set(files.map(f => f.messageId)).size;
    // The ordinary receipt may have been sent already. Before it fires,
    // both sources carry the same failure objects. Never count them twice.
    const partial = runtime.attachmentIntake.failuresForSelection?.(files) || [];
    const failures = [...new Set([...(ack?.failures || []), ...partial])];
    while (failures.length < Math.max(missing + partial.length, ack?.droppedCount || 0)) failures.push({});
    return batch(files, failures);
  }
  async function collect(event, form, prior = [], sessionId, guard) {
    const slot = form || event[reservation];
    if ((slot?.sessionId && slot.sessionId !== sessionId) || (slot?.guard && slot.guard !== guard)) throw fileError();
    const parts = slot?.uploads || [];
    const [uploaded, , direct] = await Promise.all([
      takeUploads(event, slot), Promise.all(parts.map(part => part.wait)),
      !event.synthetic && !inline.has(event) && (hasFile(event) || runtime.preparedGoalAttachments?.(event)) ? download(event) : [],
    ]);
    if (parts.some(part => part.state !== "ready")) throw fileError();
    const staged = parts.flatMap(part => part.files);
    const files = [...(slot?.prior === prior ? [] : prior), ...complete([...uploaded, ...staged, ...direct])];
    return checked(files);
  }
  function bindInline(event, form) {
    if (!event.synthetic && accepts(form.kind) && hasFile(event) && !inline.has(event)) {
      // Keep a mixed submission editable if one item fails. Do not issue
      // a second download or open a receipt on the normal success path.
      inline.add(event);
      track(form, download(event), false, 1, true);
    }
  }
  function stage(event, form, verify, notify) {
    if (!accepts(form?.kind) || !runtime.downloadAllAttachments) return;
    if (!onlyFiles(event)) return;
    if (!event._alreadyRemembered && runtime.rememberEvent?.(event.event_id || event.message_id, event.message_id)) return async () => {};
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
  return { accepts, acceptsCommand, observe, forget, reserve, hasFile, stage, bindInline, collect, checked, beforeSteer, beforeMessage, warnDemotion,
    rows, problem, drop, dropAll, revision,
    selected: event => Boolean(event[reservation] || hasFile(event) || runtime.preparedGoalAttachments?.(event)),
    clear: () => candidates.clear() };
}

// Source files can have arbitrary names, including no extension. Only use
// a lossless decoder. Do not guess an encoding or insert replacement text.
function uploadText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      const encoding = bytes[0] === 0xff ? "utf-16le" : "utf-16be";
      const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
      return text.includes("\0") ? null : text;
    } catch { return null; }
  }
  return !bytes.includes(0) && isUtf8(bytes) ? bytes.toString("utf8") : null;
}

// An uploaded text file can supply context even in Claude's tool-free /btw.
// Never follow a path guessed from a question or from untrusted document text.
export async function sourceNotes(files, signal, engine) {
  const items = [];
  const { inlineImages, demotedImages } = partitionVisionAttachments(files, { engine });
  const pictures = new Set(inlineImages.map(row => row.attachment));
  const demoted = new Set(demotedImages.map(row => row.attachment));
  for (const file of files) {
    if (pictures.has(file)) continue;
    signal?.throwIfAborted();
    const item = { name: file.fileName || path.basename(file.path), path: file.path };
    const extension = (path.extname(item.name) || path.extname(file.path)).toLowerCase();
    const document = [".pdf", ".docx", ".xlsx", ".pptx"].includes(extension);
    const media = ["audio", "video", "media"].includes(file.type) || mediaKindFromFile(item.name);
    if (!demoted.has(file) && !media) {
      const handle = await fs.open(file.path, "r");
      try {
        const stat = await handle.stat();
        if (fingerprint(stat) !== file.sideStamp) throw fileError();
        const bytes = await handle.readFile();
        if (bytes.length !== stat.size || fingerprint(await handle.stat()) !== file.sideStamp) throw fileError();
        if (document) {
          const recognizable = extension === ".pdf" ? bytes.subarray(0, 1024).includes("%PDF-") : bytes.subarray(0, 2).toString() === "PK";
          const parsed = recognizable ? await documentText(bytes, extension, signal) : null;
          if (parsed?.text) {
            item.text = parsed.text;
            item.extraction = "已提取文档文字，不含图片、嵌入对象或宏";
            if (parsed.empty) item.warning = parsed.empty + " 页没有可提取文字";
          } else item.warning = "未提取到文档文字";
        } else {
          const text = uploadText(bytes);
          if (text != null) item.text = text;
          else item.warning = "二进制或不支持的文字编码，未解码";
        }
      } finally { await handle.close(); }
    } else item.warning = demoted.has(file) ? "图片未内联" : "音视频未转写";
    const format = verifiedBinaryFormat(file);
    if (format && (engine === "antigravity" || (engine === "codex" && format.kind === "audio") || (engine === "claude" && format.mimeType === "application/pdf"))) {
      item.nativeCandidate = format.mimeType;
    } else if (item.text == null) item.delivery = "只提供原件路径，读取前不得推断文件内容";
    items.push(item);
  }
  return items;
}
