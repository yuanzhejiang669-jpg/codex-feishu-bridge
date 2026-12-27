// Component IDs are layout hints only. They never grant access to a message,
// an attachment, or a control. Mark the answer before appending any UI.
export function answerElement(element, index = 0) {
  return { ...element, element_id: "cfb_reply_" + index };
}

export const isAnswerElement = element => /^cfb_reply_\d+$/.test(element?.element_id || "");
const panelTitle = element => element?.tag === "collapsible_panel" && element.header?.title?.content;
const steps = element => /^\d+ 个步骤已(?:完成|记录)(?:$| · )/.test(panelTitle(element) || "");
const source = element => panelTitle(element) === "查看可复制的 LaTeX 源码";
const button = element => element?.tag === "button" && Array.isArray(element.behaviors) &&
  element.behaviors.some(b => b?.type === "callback");
const actions = element => button(element) || (element?.tag === "column_set" &&
  Array.isArray(element.columns) && element.columns.length && element.columns.every(column =>
    Array.isArray(column?.elements) && column.elements.length === 1 && button(column.elements[0])));

export function visibleCard(card) {
  const elements = card?.body?.elements;
  if (!Array.isArray(elements)) return card;
  if (elements.some(isAnswerElement)) {
    const note = elements.find(el => el?.element_id === "cfb_reply_page");
    const page = /^第 (\d+\/\d+) 段/.exec(note?.content || "")?.[1];
    return { elements: elements.filter(isAnswerElement), ...(page && { page }) };
  }
  // Older cards have no component IDs. Require multiple independent layout
  // cues. Never strip a paragraph or third-party panel by its wording alone.
  const hasSteps = elements.some(steps);
  const controls = elements.some(actions);
  const title = card.header?.title?.content || "";
  const run = /^(?:Codex|Claude(?: Code)?|Antigravity) (?:已完成|已停止|已结束|已回复)/.test(title) &&
    (hasSteps || elements.some(source) || controls);
  if (run) return { elements: elements.filter(el => !actions(el) && !steps(el) && !source(el) &&
    !(el?.tag === "markdown" && el.text_size === "notation")) };
  if (hasSteps && controls) {
    const tail = elements.findLastIndex(steps);
    const status = elements[tail + 1];
    if (status?.tag === "markdown" && /(?:^| · )当前窗口 \d+(?:\.\d+)?%/.test(status.content) &&
        elements.length > tail + 2 && elements.slice(tail + 2).every(actions)) return { body: { elements: elements.slice(0, tail) } };
  }
  return card;
}

// Extract only data used by an explicit encoding. In particular never forward
// arbitrary columns, private tooltips, transforms, callback values or URLs.
const encodings = ["xField", "yField", "seriesField", "categoryField", "valueField",
  "angleField", "radiusField", "colorField", "sizeField", "dimensionField", "measureField"];
const scalar = value => typeof value === "string" || typeof value === "number" || typeof value === "boolean";
export function chartContent(component, consume) {
  const spec = component.chart_spec;
  if (!spec || typeof spec !== "object" || spec.visible === false || spec.transform || spec.transforms ||
      spec.series || (Array.isArray(spec.data) && spec.data.length !== 1)) return null;
  const fields = new Set();
  const axes = {};
  for (const key of encodings) {
    const keys = Array.isArray(spec[key]) ? spec[key] : [spec[key]];
    const names = [];
    for (const name of keys) {
      if (typeof name !== "string" || !name) continue;
      if (!consume()) return null;
      fields.add(name);
      names.push(name);
    }
    if (names.length) axes[key] = names;
  }
  if (!fields.size) return null;
  const data = [];
  let partial = false;
  for (const set of Array.isArray(spec.data) ? spec.data : [spec.data]) {
    if (!consume()) return null;
    if (!Array.isArray(set?.values) || set.transforms || set.transform) { partial = true; continue; }
    const values = [];
    for (const row of set.values) {
      if (!consume()) return null;
      if (!row || typeof row !== "object") { partial = true; continue; }
      const entries = [];
      for (const [name, value] of Object.entries(row)) {
        if (!consume()) return null;
        if (fields.has(name) && (value === null || scalar(value))) entries.push([name, value]);
      }
      if (entries.length !== fields.size) partial = true;
      if (entries.length) values.push(Object.fromEntries(entries));
    }
    if (values.length) data.push(values);
  }
  if (!data.length) return null;
  const title = spec.title?.visible === false ? undefined : spec.title?.text;
  return { text: JSON.stringify({ chart: typeof spec.type === "string" ? spec.type : true,
    ...(scalar(title) && { title }), axes, data }), partial };
}
