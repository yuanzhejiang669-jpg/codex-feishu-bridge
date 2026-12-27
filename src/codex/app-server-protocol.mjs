import crypto from "node:crypto";
import { codexAudioEncoder } from "./audio-input.mjs";
import { cardReferenceTexts, checkOwnerUpload, uniqueUploads } from "../attachments/native-upload.mjs";
import { attachmentSummary } from "../attachments/delivery.mjs";
import {
  formatAttachmentFailurePromptNote,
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
      ...(config.codexApprovalPolicy && { approvalPolicy: config.codexApprovalPolicy }),
      ...(config.codexSandbox && { sandbox: config.codexSandbox }),
      allowProviderModelFallback: false,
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
      ...(config.codexApprovalPolicy && { approvalPolicy: config.codexApprovalPolicy }),
      ...(config.codexSandbox && { sandbox: config.codexSandbox }),
      config: threadConfig(),
    };
    return applySessionThreadOverrides(params, session, options);
  }

  function inputItems(event, userContent, options = {}) {
    const input = [];
    const files = uniqueUploads(event.attachments || []);
    const { inlineImages, demotedImages } = partitionVisionAttachments(files, { engine: "codex" });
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
    // Both verified CLIs include each original path in the image boundary sent to
    // the provider. Keep paths for audio, demotions and unverified versions.
    const nativePaths = ["0.179.0", "0.180.0"].includes(options.version) ? pictures : undefined;
    // All app-server modes support multiple text inputs. Keep the original
    // text block byte-for-byte intact even when a path or failure is needed.
    const parts = textParts({ ...event, attachments: files }, userContent, modes, nativePaths);
    for (const text of cardReferenceTexts(event.cardReferences, files)) parts.push(text);
    input.unshift(...parts.map(text => ({ type: "text", text, text_elements: [] })));
    options.onAttachments?.(attachmentSummary(files, modes, { ...options, demotedImages }));
    if (!input.length) input.push({ type: "text", text: "(attachment only)", text_elements: [] });
    return input;
  }

  function turnParams(threadId, event, userContent, session, options = {}) {
    const params = {
      threadId,
      input: inputItems(event, userContent, options),
      clientUserMessageId: event.message_id || event.id || undefined,
      cwd: session?.codexWorkspace || config.workspace,
      // Omit both approvalPolicy and sandboxPolicy to inherit the actual thread. Codex can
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

  function textParts(event, userContent, modes, nativePaths) {
    const text = String(userContent ?? userTextFromContent(event.content, event.message_type || event.msg_type) ?? "");
    const attachments = Array.isArray(event.attachments) ? event.attachments : [];
    const failures = Array.isArray(event.attachmentFailures) ? event.attachmentFailures : [];
    const metadata = attachments.length ? attachmentPromptBlock(attachments, modes, nativePaths) : "";
    const failure = formatAttachmentFailurePromptNote(failures, config?.maxFileAttachmentBytes);
    return [text, [metadata, failure].filter(Boolean).join("\n\n")].filter(Boolean);
  }

  function userText(...args) {
    return textParts(...args).join("\n\n");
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
