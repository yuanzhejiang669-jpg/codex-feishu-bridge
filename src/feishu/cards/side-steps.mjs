import { createRunCardRenderer } from "./run-card.mjs";
import { appServerToolStatus } from "../../runtime/run-activity.mjs";
import { redactSecrets } from "../../logging/secret-values.mjs";

const types = new Set(["commandExecution", "fileChange", "webSearch", "imageView",
  "imageGeneration", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "subAgentActivity"]);

// Titles, paths, raw inputs and outputs are not tool identifiers. Keep this
// projection separate even with debug cards enabled. Never mutate the main run.
function identifier(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value) ||
      /(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|(?:api[_-]?key|token|secret|password)[_.:-])/i.test(value)) return "";
  return redactSecrets(value) === value ? value : "";
}

export function createSideSteps(config) {
  const renderer = createRunCardRenderer({ CONFIG: { ...config, debugCards: false } });
  const tools = new Map();
  function record(item, completed) {
    if (!item?.id || !types.has(item.type)) return false;
    const prior = tools.get(item.id);
    const status = appServerToolStatus(item, { completed });
    if (prior && prior.status !== "running" && (!completed || prior.status !== "unconfirmed")) return false;
    const tool = { statusOnly: true, status, source: prior?.source || renderer.toolSourceFromAppServerItem(item),
      name: prior?.name || renderer.toolNameFromAppServerItem({ type: item.type,
        tool: identifier(item.tool), namespace: identifier(item.namespace), server: identifier(item.server) }) };
    if (item.type === "commandExecution") {
      if (!renderer.shouldShowToolInCard({ input: item.command })) return false;
      tool.commandLabel = item.command ? renderer.classifyCommandToolName(item.command) : prior?.commandLabel;
    }
    tools.set(item.id, tool);
    return !prior || prior.status !== status;
  }

  function decorate(view, finalized = false) {
    if (!tools.size || (finalized && config.showFinalSteps === false && !config.debugCards)) return view;
    const steps = [...tools.values()];
    const panels = renderer.renderToolGroup(steps, finalized);
    const rows = view.body.elements;
    const position = rows.at(-1)?.tag === "column_set" ? rows.length - 1 : rows.length;
    rows.splice(position, 0, ...panels);
    // Enforce the card budget on presentation alone. Preserve the answer
    // and actions, including a long answer already split out by the caller.
    if (Buffer.byteLength(JSON.stringify(view)) > 28000) {
      const counts = renderer.toolStatusCounts(steps);
      const summary = { tag: "div", text: { tag: "plain_text",
        content: "工具步骤 · 完成 " + counts.done + " · 失败 " + counts.error +
          " · 取消 " + counts.cancelled + " · 未确认 " + (counts.unknown + (finalized ? counts.running : 0)) +
          (finalized ? "" : " · 运行中 " + counts.running) } };
      rows.splice(position, panels.length, summary);
      if (Buffer.byteLength(JSON.stringify(view)) > 28000) rows.splice(position, 1);
    }
    return view;
  }
  return { record, decorate, hasRunning: () => [...tools.values()].some(tool => tool.status === "running") };
}
