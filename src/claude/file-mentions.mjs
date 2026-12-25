import fs from 'node:fs';
import { checkOwnerUpload } from '../attachments/native-upload.mjs';

// Let Claude Code handle explicit references under its own settings, including
// file mention opt-out, ignored paths and context budget. Never generate a
// mention from arbitrary prompt text or from a serialized attachment object.
function textMention(file) {
  if (!checkOwnerUpload(file) || /["\r\n#\0]/.test(file.path) ||
      /^(?:1|true|yes|on)$/i.test(process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS || "")) return "";
  if (["image", "audio", "video", "media"].includes(file.type)) return "";
  const fd = fs.openSync(file.path, "r");
  try {
    const buf = Buffer.allocUnsafe(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    if (!n || bytes.subarray(0, 5).toString() === "%PDF-") return "";
    // 2.1.355 expands UTF-16LE with BOM. BE, UTF-32 and legacy code pages
    // can lose text at the CLI, so leave those originals for native tools.
    const le = bytes[0] === 0xff && bytes[1] === 0xfe;
    if (le) {
      if (n < 4 || fs.fstatSync(fd).size % 2) return "";
      for (let i = 2; i < n; i += 2) if (!bytes[i] && !bytes[i + 1]) return "";
    } else if (bytes.includes(0)) return "";
    try { new TextDecoder(le ? "utf-16le" : "utf-8", { fatal: true }).decode(bytes, { stream: n === buf.length }); }
    catch { return ""; }
    return '@"' + file.path + '"';
  } finally { fs.closeSync(fd); }
}

// A pre-composed stream-json message bypasses Claude Code's reference parser.
// Authority travels with this exact in-memory array and its final block only.
const references = new WeakMap();

export function appendFileMentions(content, candidates, modes) {
  const files = [];
  const lines = [];
  for (const file of candidates) {
    const ref = textMention(file);
    if (!ref) continue;
    files.push(file);
    lines.push(ref);
    modes.set(file, '原生引用');
  }
  if (!lines.length) return;
  const block = Object.freeze({ type: 'text', text: lines.join('\n') });
  content.push(block);
  references.set(content, { block, files });
}

export function hasNativeFileMentions(content) {
  const record = references.get(content);
  if (!record || content.at(-1) !== record.block) return false;
  return record.files.every(checkOwnerUpload);
}
