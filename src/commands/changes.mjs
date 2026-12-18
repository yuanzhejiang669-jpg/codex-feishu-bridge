import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { sliceSafeUtf16 } from "../feishu/cards/primitives.mjs";

// Never crawl a workspace at message intake. Only an explicit /diff git reads Git.
const MAX_BYTES = 384 * 1024;
const MAX_FILES = 64;
const require = createRequire(import.meta.url);
const PAGE = 3600;
const protectedName = /(?:^|[\\/])(?:\.env(?:\..*)?|\.ssh|\.aws|\.codex|\.claude|\.gemini|\.git|\.npmrc|\.netrc|\.pypirc|\.codex-feishu-attachments|(?:auth|config|bot|credentials?|secrets?|sessions|launch-config|settings\.local)\.(?:json|toml|ya?ml)|id_(?:rsa|ecdsa|ed25519)|[^\\/]*\.(?:key|p12|pfx|pem|kdbx|sqlite|db|bin))(?=$|[\\/])/i;
const secret = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:Bearer\s+\S{8,}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,})|(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|password|secret|authorization|cookie)["']?\s*[:=]\s*\S|:\/\/[^/\s:]+:[^/\s@]+@/i;

export function safeSummary(value) {
  return String(value || "").split(/\r?\n/).map(line => secret.test(line) ? "（已隐藏可能含凭据的内容）" : line).join("\n");
}

function pages(text) {
  const result = [];
  while (text.length > PAGE) {
    const cut = text.lastIndexOf("\n", PAGE);
    const part = cut < PAGE / 3 ? sliceSafeUtf16(text, PAGE) : text.slice(0, cut + 1);
    result.push(part);
    text = text.slice(part.length);
  }
  if (text) result.push(text);
  return result;
}

function fileName(line) {
  return line.replace(/^[+-]{3}\s+/, "").split("\t")[0].trim().replace(/^"|"$/g, "").replace(/^[ab]\//, "");
}

export function parseChanges(raw, source = "本轮原生变更") {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const snapshot = { source, files: [], hidden: 0, bytes: 0, partial: false };
  if (Buffer.byteLength(raw) > MAX_BYTES) return { ...snapshot, partial: true };
  const blocks = raw.split(raw.includes("diff --git ") ? /(?=^diff --git )/m : /(?=^--- [^\n]*\n\+\+\+ )/m);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const head = block.split(/^@@ /m, 1)[0];
    const names = (head.match(/^(?:---|\+\+\+) .+$/gm) || []).map(fileName).filter(name => name !== "/dev/null");
    const filename = names.at(-1) || head.match(/^diff --git .* b\/(.+)$/m)?.[1]?.trim();
    if (!filename) { snapshot.partial = true; continue; }
    if (snapshot.files.length >= MAX_FILES) { snapshot.partial = true; break; }
    if (names.concat(filename).some(name => protectedName.test(name) || /\\\d{3}/.test(name))
        || secret.test(block) || /^(?:GIT binary patch|Binary files )/m.test(block)
        || /[\0\u202a-\u202e\u2066-\u2069]/.test(block)) {
      snapshot.hidden++;
      continue;
    }
    const body = block.slice(head.length);
    snapshot.bytes += Buffer.byteLength(block);
    snapshot.files.push({ name: filename, added: (body.match(/^\+/gm) || []).length,
      removed: (body.match(/^-/gm) || []).length, pages: pages(block) });
  }
  return snapshot.files.length || snapshot.hidden || snapshot.partial ? snapshot : null;
}

// Claude returns structuredPatch for successful edits. ACP exposes before/after text.
// Neither edits in progress nor failed tool calls are evidence of a change.
export function createChangeCollector() {
  const pending = new Map();
  const chunks = [];
  let bytes = 0, partial = false;
  const record = (name, chunk) => {
    if (!name || !chunk || /[\r\n\t\0]/.test(name)) { partial = true; return; }
    const size = Buffer.byteLength(chunk);
    if (bytes + size > MAX_BYTES || chunks.length >= MAX_FILES) { partial = true; return; }
    chunks.push(chunk);
    bytes += size;
  };
  function pair(name, before, after) {
    if (typeof before !== "string" || typeof after !== "string" || !name || before === after) return;
    if (before.length + after.length > MAX_BYTES || chunks.length >= MAX_FILES) { partial = true; return; }
    const { createTwoFilesPatch } = require("diff");
    const patch = createTwoFilesPatch("a/" + name, "b/" + name, before, after, "", "",
      { timeout: 25, maxEditLength: 5000, context: 3 });
    if (patch) record(name, `diff --git a/${name} b/${name}\n` + patch.slice(patch.indexOf("--- ")));
    else partial = true;
  }
  return {
    claude(item) {
      if (item.type !== "tool_end" || item.error) return;
      const data = item.change;
      const name = data?.filePath;
      if (!name || typeof name !== "string") return;
      if (Array.isArray(data.structuredPatch) && data.structuredPatch.length) {
        const hunks = [];
        let size = 0;
        for (const h of data.structuredPatch) {
          if (!Array.isArray(h.lines) || ![h.oldStart, h.oldLines, h.newStart, h.newLines].every(Number.isInteger)) { partial = true; return; }
          size += h.lines.reduce((n, line) => n + String(line).length + 1, 0) + 100;
          if (size > MAX_BYTES) { partial = true; return; }
          hunks.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join("\n")}`);
        }
        record(name, `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n${hunks.join("\n")}\n`);
      } else if (data.type === "create" || typeof data.originalFile === "string") {
        pair(name, data.originalFile ?? "", data.content);
      }
    },
    acp(update) {
      const id = update?.toolCallId;
      if (!id) return;
      const parts = Array.isArray(update.content) ? update.content.filter(x => x?.type === "diff") : [];
      if (parts.length && !["failed", "cancelled", "completed"].includes(update.status)) {
        const n = parts.reduce((total, p) => total + (p.oldText?.length || 0) + (p.newText?.length || 0), 0);
        if (n > MAX_BYTES || pending.size >= 8) { partial = true; pending.delete(id); }
        else pending.set(id, parts);
      }
      if (update.status === "completed") {
        for (const part of parts.length ? parts : pending.get(id) || []) pair(part.path, part.oldText ?? "", part.newText);
      }
      if (["completed", "cancelled", "failed"].includes(update.status)) pending.delete(id);
    },
    finish() {
      const value = parseChanges(chunks.join(""), "本轮工具回传的编辑片段");
      if (partial) return { ...(value || { source: "本轮变更", files: [], hidden: 0, bytes: 0 }), partial: true };
      return value;
    },
  };
}

export async function gitChanges(cwd, run = promisify(execFile)) {
  const options = { cwd, windowsHide: true, timeout: 6000, maxBuffer: MAX_BYTES, encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_EXTERNAL_DIFF"]) delete options.env[key];
  const git = (...args) => run("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], options);
  const { stdout: root } = await git("rev-parse", "--show-toplevel");
  if (!cwd || path.relative(path.resolve(cwd), path.resolve(root.trim()))) throw new Error("workspace-root");
  const { stdout } = await git("diff", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all", "HEAD", "--", ".");
  return parseChanges(stdout, "工作区已跟踪文件与 HEAD 的差异，可能含其他任务");
}

export function changeText(snapshot) {
  return snapshot.files.map(file => file.pages.join("")).join("");
}
