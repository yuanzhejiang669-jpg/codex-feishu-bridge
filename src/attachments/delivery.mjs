import path from "node:path";

// Observe only structured read events that reference a selected absolute
// path. A successful call is not proof of a full read or model comprehension.
export function observeFileReads(files, onRead) {
  const paths = new Map();
  for (const [i, file] of (files || []).entries()) {
    if (file?.path && path.isAbsolute(file.path)) paths.set(path.normalize(file.path), i + 1);
  }
  const pending = new Map();
  const read = new Set();
  return event => {
    if (!paths.size || !onRead) return;
    const claude = ["tool_start", "tool_update", "tool_end"].includes(event.type);
    const acp = ["tool_call", "tool_call_update"].includes(event.type);
    if (!claude && !acp) return;
    const update = claude ? event : event.update || {};
    const id = claude ? update.id : update.toolCallId;
    if (!id) return;
    const input = update.input || update.rawInput || update.args;
    const recognized = claude ? update.name === "Read" : update.kind === "read" || update.name === "read_file";
    if (input && (recognized || pending.has(id))) {
      const file = input.file_path || input.path || input.Path || input.AbsolutePath;
      if (typeof file === "string") {
        pending.delete(id);
        const index = paths.get(path.normalize(file));
        if (index) pending.set(id, index);
      }
    }
    const status = claude ? (event.type === "tool_end" ? (event.error ? "failed" : "completed") : "") : update.status;
    if (!["completed", "failed", "cancelled", "canceled"].includes(status)) return;
    const index = pending.get(id);
    pending.delete(id);
    if (!index || status !== "completed" || update.error || update.rawOutput?.isError || read.has(index)) return;
    read.add(index);
    const which = read.size > 12 ? read.size + " 份" : "第 " + [...read].sort((a, b) => a - b).join(",") + " 份";
    onRead("本轮所选附件中，" + which + "的原生读取工具已成功返回，未确认读取范围或模型理解。");
  };
}

export function failedDeliveryStage(stage, error) {
  if (stage !== "sending") return stage;
  const item = error?.cause ?? error;
  if ([-32600, -32601, -32602].includes(error?.rpcCode ?? error?.code ?? item?.rpcCode ?? item?.code)) return "rejected";
  return "unconfirmed";
}

// Keep the payload description separate from the native acknowledgement.
// A CLI acknowledgement alone does not attest to a tool read or model use.
export function deliveryNotice(summary, stage, readNotice = "") {
  if (!summary) return readNotice;
  const label = readNotice || (stage === "accepted" || stage === "refused" ? "原生引擎已受理，读取情况未确认"
    : stage === "sending" ? "已尝试提交，等待原生回执"
    : stage === "unconfirmed" ? "已尝试提交，未确认原生引擎接收情况"
    : stage === "rejected" ? "原生接口拒绝此次提交" : "原件已下载，尚未提交");
  return label + "\n" + summary;
}

// This describes the payload we built, never attribution to a model. The
// normal run / independent / steer receipt supplies the actual request state.
export function attachmentSummary(files, modes, { toolFree = false, demotedImages = [] } = {}) {
  const entries = [];
  for (const file of files || []) {
    if (!file?.path) continue;
    const mode = modes.get(file) || "仅路径";
    const name = Array.from(path.basename(file.fileName || file.name || file.path)
      .replace(/[\p{Cc}\p{Cf}\x60*_~<>[\]{}|@\\]/gu, " ")).slice(-32).join("");
    entries.push({ mode, name });
  }
  if (!entries.length) return "";
  // A delivery note is not a second text input. The CLI already receives
  // the original path or native resource link. Keep reasons in the UI.
  let note = toolFree && entries.some(x => x.mode === "仅路径")
    ? "\nClaude 插问没有文件读取工具。需要读取仅路径的附件时，请在普通对话提交原件。" : "";
  if (demotedImages.length) {
    const reasons = { unsupported_format: "格式或当前接口", too_large: "单件大小",
      count_limit: "直传张数", total_size_limit: "直传总大小" };
    const types = new Set(demotedImages.map(d => reasons[d.reason] || "接口限制"));
    note += "\n" + demotedImages.length + " 张图片未直传，原件已保留（" + [...types].join("、") + "）。";
  }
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
