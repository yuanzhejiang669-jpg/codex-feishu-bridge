import path from "node:path";

// This describes the payload we built, never attribution to a model. The
// normal run / independent / steer receipt supplies the actual request state.
export function attachmentSummary(files, modes, { toolFree = false } = {}) {
  const entries = [];
  for (const file of files || []) {
    if (!file?.path) continue;
    const mode = modes.get(file) || "仅路径";
    const name = Array.from(path.basename(file.fileName || file.name || file.path)
      .replace(/[\p{Cc}\p{Cf}\x60*_~<>[\]{}|@\\]/gu, " ")).slice(-32).join("");
    entries.push({ mode, name });
  }
  if (!entries.length) return "";
  const note = toolFree && entries.some(x => x.mode === "仅路径")
    ? "\nClaude 插问没有文件读取工具。需要读取仅路径的附件时，请在普通对话提交原件。" : "";
  if (entries.length <= 4) return "附件方式 · " + entries.map(x => x.name + "（" + x.mode + "）").join("、") + note;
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
  return "附件 " + entries.length + " 份 · " + items.join("、") + note;
}
