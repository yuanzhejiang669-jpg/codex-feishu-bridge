import path from "node:path";

// This describes the payload we built, never attribution to a model. The
// normal run / independent / steer receipt supplies the actual request state.
export function attachmentSummary(files, modes, { notes } = {}) {
  const entries = [];
  const textFiles = new Set((notes || []).filter(n => n.text != null).map(n => n.path));
  for (const file of files || []) {
    if (!file?.path) continue;
    let mode = modes.get(file) || "仅路径";
    if (mode === "仅路径" && textFiles.has(file.path)) mode = "文字和路径";
    const name = Array.from(path.basename(file.fileName || file.name || file.path)
      .replace(/[\p{Cc}\p{Cf}\x60*_~<>[\]{}|@\\]/gu, " ")).slice(-32).join("");
    entries.push({ mode, name });
  }
  if (!entries.length) return "";
  if (entries.length <= 4) return "附件方式 · " + entries.map(x => x.name + "（" + x.mode + "）").join("、");
  const groups = new Map();
  for (const [i, e] of entries.entries()) {
    if (!groups.has(e.mode)) groups.set(e.mode, []);
    groups.get(e.mode).push(i + 1);
  }
  const items = [...groups].map(([mode, indices]) => {
    const index = indices.at(-1) - indices[0] + 1 === indices.length
      ? (indices.length === 1 ? indices[0] : indices[0] + "–" + indices.at(-1)) : indices.join(",");
    return mode + " " + (entries.length <= 64 ? "第 " + index + " 份" : indices.length + " 份");
  });
  return "附件 " + entries.length + " 份 · " + items.join("、");
}
