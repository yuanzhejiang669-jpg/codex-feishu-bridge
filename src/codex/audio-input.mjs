import { verifiedBinaryFormat } from "../attachments/vision-guard.mjs";
import { binaryEncoder, isOwnerUpload } from "../attachments/native-upload.mjs";

const audioTypes = new Set(["audio/wav", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm"]);
function candidate(file) {
  if (!isOwnerUpload(file) || file.type === "image") return "";
  const type = verifiedBinaryFormat(file)?.mimeType;
  return audioTypes.has(type) ? type : "";
}

// A catalog is specific to this client, account and model. Resolve only on
// turns containing eligible audio. Never rely on a previous channel's model.
export async function codexAudioOptions(client, model, files, threadId = "") {
  // Also pass the negotiated CLI version on image-only turns. Some CLI
  // versions emit the localImage path themselves, without a model lookup.
  const version = client?.nativeCliVersion ? { version: client.nativeCliVersion } : {};
  if (!files?.some(candidate)) return version;
  const id = String(model || (threadId && client?.lastThreadModel?.id === threadId
    ? client.lastThreadModel.model : "") || "").trim();
  if (!id || !client?.request) return { ...version, audio: false };
  const cursors = new Set();
  let cursor = "";
  try {
    do {
      cursors.add(cursor);
      const page = await client.request("model/list", { includeHidden: true, limit: 100, ...(cursor && { cursor }) }, 10_000);
      const item = page?.data?.find(m => m.id === id || m.model === id);
      if (item) {
        const inputs = item.inputModalities ?? item.input_modalities;
        return { audio: Array.isArray(inputs) && inputs.includes("audio"), ...version };
      }
      cursor = page?.nextCursor;
    } while (cursor && !cursors.has(cursor));
  } catch {
    // The local catalog may be unavailable on older CLIs. Keep the full file
    // reference. No model request has been made and nothing is replayed.
  }
  return { ...version, audio: false };
}

export function codexAudioEncoder(options) {
  const encode = binaryEncoder();
  return file => {
    if (options.audio !== true) return null;
    const type = candidate(file);
    if (!type) return null;
    // rust-v0.179.0 and rust-v0.180.0, protocol/src/models.rs MAX_PROMPT_AUDIO_INPUT_BYTES.
    // A larger clip would be silently replaced with text in the user turn.
    if (["0.179.0", "0.180.0"].includes(options.version) && Number(file.sizeBytes) > 50 * 1024 * 1024) return null;
    // An Ogg stream named .opus is rejected by localAudio. Use the detected
    // container MIME and the verified bytes, without changing the recording.
    return { type: "audio", url: "data:" + type + ";base64," + encode(file) };
  };
}
