import crypto from "node:crypto";
import { codexAudioEncoder } from "./audio-input.mjs";
import { checkOwnerUpload } from "../attachments/native-upload.mjs";
import { attachmentSummary } from "../attachments/delivery.mjs";
import {
  formatAttachmentFailurePromptNote,
  formatDemotedVisionNotice,
  partitionVisionAttachments,
} from "../attachments/vision-guard.mjs";

export function createAppServerProtocol({
  config,
  applySessionThreadOverrides,
  applySessionTurnOverrides,
  userTextFromContent,
  attachmentPromptBlock,
} = {}) {
  function threadConfig() {
    const value = {};
    if (config.disableMcp) value.mcp_servers = {};
    return Object.keys(value).length ? value : null;
  }

  function startParams(session, options = {}) {
    const params = {
      cwd: session?.codexWorkspace || config.workspace,
      approvalPolicy: "never",
      sandbox: config.codexSandbox,
      threadSource: "user",
      config: threadConfig(),
      serviceName: "codex-feishu-bridge",
    };
    return applySessionThreadOverrides(params, session, options);
  }

  function resumeParams(session, options = {}) {
    const params = {
      threadId: session.codexThreadId,
      cwd: session?.codexWorkspace || config.workspace,
      approvalPolicy: "never",
      sandbox: config.codexSandbox,
      config: threadConfig(),
    };
    return applySessionThreadOverrides(params, session, options);
  }

  function inputItems(event, userContent, options = {}) {
    const input = [];
    const files = event.attachments || [];
    const { inlineImages, demotedImages, limits } = partitionVisionAttachments(files, { engine: "codex" });
    const pictures = new Map(inlineImages.map(x => [x.attachment, x.mimeType]));
    const modes = new Map();
    const encodeAudio = codexAudioEncoder(options);
    for (const file of files) {
      if (!file?.path) continue;
      checkOwnerUpload(file);
      if (pictures.has(file)) {
        input.push({ type: "localImage", path: file.path });
        modes.set(file, ["image/gif", "image/bmp"].includes(pictures.get(file)) ? "原生图片，可能转码" : "原生图片");
      } else {
        const audio = encodeAudio(file);
        if (audio) {
          input.push(audio);
          modes.set(file, "原生音频");
        }
      }
    }
    const text = userText(event, userContent, demotedImages, limits, modes);
    if (text) input.unshift({ type: "text", text, text_elements: [] });
    options.onAttachments?.(attachmentSummary(files, modes, options));
    if (!input.length) input.push({ type: "text", text: "(attachment only)", text_elements: [] });
    return input;
  }

  function turnParams(threadId, event, userContent, session, options = {}) {
    const params = {
      threadId,
      input: inputItems(event, userContent, options),
      clientUserMessageId: event.message_id || event.id || undefined,
      cwd: session?.codexWorkspace || config.workspace,
      approvalPolicy: "never",
      // Omit sandboxPolicy to inherit the actual thread policy. Codex can
      // return a stricter policy than the one requested at start or resume.
    };
    return applySessionTurnOverrides(params, session, options);
  }

  function steerParams(threadId, turnId, event, userContent, options = {}) {
    return {
      threadId,
      expectedTurnId: turnId,
      clientUserMessageId: event.message_id || event.id || crypto.randomUUID(),
      input: inputItems(event, userContent, options),
    };
  }

  function userText(event, userContent, demotedImages = null, limits = null, modes) {
    const text = String(userContent ?? userTextFromContent(event.content, event.message_type || event.msg_type) ?? "");
    const attachments = Array.isArray(event.attachments) ? event.attachments : [];
    const failures = Array.isArray(event.attachmentFailures) ? event.attachmentFailures : [];
    const effectiveDemoted = demotedImages ?? partitionVisionAttachments(attachments, { engine: "codex" }).demotedImages;
    const effectiveLimits = limits ?? partitionVisionAttachments(attachments).limits;
    if (!text && !attachments.length && !failures.length) return "";
    const parts = [];
    if (text) parts.push(text);
    if (attachments.length) parts.push(attachmentPromptBlock(attachments, modes));
    const demotedNotice = formatDemotedVisionNotice(effectiveDemoted, effectiveLimits);
    if (demotedNotice) parts.push(demotedNotice);
    const failureNote = formatAttachmentFailurePromptNote(failures, config?.maxFileAttachmentBytes);
    if (failureNote) parts.push(failureNote);
    return parts.join("\n\n");
  }

  return {
    inputItems,
    resumeParams,
    startParams,
    steerParams,
    threadConfig,
    turnParams,
    userText,
  };
}
