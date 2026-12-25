import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { attachmentFingerprint } from "./native-upload.mjs";
import { sameResolvedPath } from "../config/paths.mjs";

const unsafe = () => Object.assign(new Error("下载回执或原件路径与本条飞书消息不一致。"), { code: "SIDE_INPUT" });

// Leave space in a 255-byte filename component for the sequence number,
// disambiguation and a signature-derived extension. Never slice an emoji.
export function attachmentName(name) {
  const clean = String(name || "").replace(/[\\/:*?"<>|\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "_").replace(/[ .]+$/u, "");
  if (Buffer.byteLength(clean) <= 220) return clean;
  const suffix = path.extname(clean);
  const ext = Buffer.byteLength(suffix) < 220 ? suffix : "";
  let remaining = 220 - Buffer.byteLength(ext), head = "";
  for (const ch of clean) {
    remaining -= Buffer.byteLength(ch);
    if (remaining < 0) break;
    head += ch;
  }
  return head + ext;
}

function targetPath(workspace, relative) {
  const parts = relative.replace(/\\/g, "/").split("/");
  if (path.isAbsolute(relative) || parts.some(p => !p || p === "." || p === "..")) throw unsafe();
  let dir = path.resolve(workspace);
  for (const p of parts.slice(0, -1)) {
    dir = path.join(dir, p);
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) throw unsafe();
  }
  return path.join(dir, parts.at(-1));
}

export function reserveDownloadPath(workspace, relative) {
  const dest = targetPath(workspace, relative);
  if (!fs.lstatSync(dest, { throwIfNoEntry: false })) return relative;
  // A previous receipt is not evidence that this file is ours to replace.
  const next = relative.replace(/\/(\d+)-([^/]+)$/u, "/$1-" + randomUUID().slice(0, 12) + "-$2");
  if (next === relative || fs.lstatSync(targetPath(workspace, next), { throwIfNoEntry: false })) throw unsafe();
  return next;
}

export function checkedDownload(workspace, relative, data) {
  const expected = targetPath(workspace, relative);
  const reported = data?.saved_path;
  if (reported && !sameResolvedPath(expected, path.resolve(workspace, reported))) throw unsafe();
  const stat = fs.lstatSync(expected, { throwIfNoEntry: false });
  if (!stat) return expected; // caller distinguishes a missing file
  if (!stat.isFile() || stat.nlink !== 1 || !sameResolvedPath(fs.realpathSync(expected),
      path.resolve(fs.realpathSync(workspace), relative))) throw unsafe();
  if (data?.size_bytes != null && Number(data.size_bytes) !== stat.size) throw unsafe();
  return expected;
}

// A recall/queue clear can only dispose the actual freshly downloaded
// object. A pasted path, a serialized card, a replaced file or a changed
// parent directory cannot authorize deletion.
const receipts = new WeakMap();

export function recordDownload(file) {
  const stat = fs.lstatSync(file.path);
  if (!stat.isFile() || stat.nlink !== 1) throw unsafe();
  receipts.set(file, { path: file.path, real: fs.realpathSync(file.path), fingerprint: attachmentFingerprint(stat) });
  return file;
}

export function discardDownloads(root, files, log = () => {}) {
  for (const file of files || []) {
    const receipt = receipts.get(file);
    if (!receipt || file.path !== receipt.path) continue;
    receipts.delete(file);
    try {
      const relative = path.relative(root, file.path).split(path.sep).join("/");
      const current = checkedDownload(root, relative, {});
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!sameResolvedPath(fs.realpathSync(current), receipt.real) ||
          receipt.fingerprint !== attachmentFingerprint(stat)) throw unsafe();
      fs.unlinkSync(current);
    } catch {
      log("WARN", "cleared message attachment retained: cleanup could not verify or remove original", {
        messageId: file.messageId,
      });
    }
  }
}

// On filesystems without hard links leave the original name and bytes
// intact. A file with the inferred extension may already belong to the user.
export function addDetectedSuffix(file, suffix) {
  const dest = file + suffix;
  try {
    fs.linkSync(file, dest);
    try { fs.unlinkSync(file); }
    catch (error) { fs.unlinkSync(dest); throw error; }
    return dest;
  } catch { return file; }
}
