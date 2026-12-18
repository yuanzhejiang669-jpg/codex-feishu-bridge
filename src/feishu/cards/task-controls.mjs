import { buttonRow, RUN_BUTTON_MARKER } from "./run-card-buttons.mjs";
import { markdown, noteMd, sliceSafeUtf16, wrapCodeBlock } from "./primitives.mjs";

export const TASK_ACTIONS = new Set([
  "ask_steer", "ask_btw", "ask_plan", "ask_goal", "plan_edit", "plan_ok", "plan_cancel",
  "reply_choice", "changes", "explain_changes", "check_changes", "get_patch",
  "branch", "recap", "usage", "cancel_side",
]);
const TOKEN = /^[a-f0-9]{16}$/;

export function parseTaskSubmit(event) {
  const id = /^cfb_task_([a-f0-9]{16})$/.exec(event?.action_name || "")?.[1];
  if (!id || !event.chat_id || !event.message_id || !event.operator_id) return null;
  let input = event.form_value;
  if (typeof input === "string") { try { input = JSON.parse(input); } catch { return null; } }
  if (!input || typeof input.text !== "string" || !input.text.trim() || input.text.length > 2000 || input.text.includes("\0")) return null;
  return { action: "task_input", arg: id, input: input.text.trim(), chatId: event.chat_id, chatType: "p2p",
    runMessageId: event.message_id, cardMessageId: event.message_id, eventId: event.event_id || "",
    operatorOpenId: event.operator_id, operatorUnionId: event.operator_union_id || event.operator?.union_id || "" };
}

export function taskArg(action, arg) {
  if (action === "changes" && arg) return /^[a-f0-9]{16}(?:\.\d{1,3}\.\d{1,4})?$/.test(arg) ? arg : null;
  if (["check_changes", "explain_changes", "get_patch"].includes(action) && arg) return TOKEN.test(arg) ? arg : null;
  if (["reply_choice", "plan_edit", "plan_ok", "plan_cancel", "cancel_side"].includes(action)) return TOKEN.test(arg) ? arg : null;
  if (action === "branch") return /^[a-f0-9-]{8,36}$/i.test(arg) ? arg : null;
  return arg ? null : "";
}

const plain = content => ({ tag: "plain_text", content });
function card(title, elements) {
  return { schema: "2.0", config: { update_multi: true, summary: { content: title } },
    header: { template: "blue", title: plain(title) }, body: { elements } };
}
function buttons(event) {
  const base = { bridge: RUN_BUTTON_MARKER, v: 1, chat_type: "p2p", chat_id: event.chat_id, run_message_id: event.message_id };
  return (name, action, arg = "", type = "default") => [name, type, { ...base, action, ...(arg && { arg }) }];
}
const INPUTS = {
  steer: ["补充要求", "追加到正在运行的任务，任务结束后自动失效。", "追加要求", "例如，把结论放到第一页"],
  btw: ["临时插问", "独立回答，主任务继续。只参考最近的对话文字。", "提问", "例如，什么是消融实验？"],
  plan: ["先做计划", "先预览方案，确认后再交给当前会话执行。", "生成计划", "希望完成什么？有什么限制？"],
  adjust: ["调整方案", "提交后重新规划，旧方案将失效。", "更新计划", "例如，保留第一步，换掉第二步"],
  goal: ["持续执行", "提交后交给当前引擎的 /goal，可能持续消耗额度。", "开始执行", "写下目标与完成条件"],
  answer: ["需要你选择", "只回复这次提问，不授权工具操作。", "回复", "输入你的选择"],
};
export function taskForm(kind, id, description = "") {
  const [title, note, submit, placeholder] = INPUTS[kind];
  return card(title, [
    ...(description ? [{ tag: "div", text: plain(sliceSafeUtf16(description, 1800)) }] : []),
    noteMd(note),
    { tag: "form", name: "cfb_task_form", direction: "vertical", elements: [
      { tag: "input", name: "text", placeholder: plain(placeholder), required: true, max_length: 1000, width: "fill" },
      { tag: "button", name: "cfb_task_" + id, text: plain(submit), form_action_type: "submit",
        type: "primary_filled", width: "fill", size: "small" },
    ] },
  ]);
}

export function choiceCard(event, question, formId, choices) {
  const btn = buttons(event);
  const text = [question.question, ...choices.map((c, i) => `${i + 1}. ${c.label}  ${c.description || ""}`)].join("\n");
  const view = taskForm("answer", formId, text);
  const rows = [];
  for (let n = 0; n < choices.length; n += 3) {
    rows.push(buttonRow(choices.slice(n, n + 3).map((c, i) =>
      btn(`选项 ${n + i + 1}`, "reply_choice", c.token))));
  }
  view.body.elements.splice(1, 0, ...rows);
  return view;
}

export function waitingCard(event, id, label) {
  return card(label, [buttonRow([buttons(event)("取消", "cancel_side", id)])]);
}

export function resultCard(label, text) {
  return card(label, [markdown(text)]);
}

export function planCard(event, plan) {
  const btn = buttons(event);
  return card("计划待确认", [
    markdown(plan.text), noteMd("确认后按当前权限和渠道执行。30 分钟内有效，切换会话或提交新任务后请重新规划。"),
    buttonRow([btn("确认执行", "plan_ok", plan.id, "primary_filled"),
      btn("调整方案", "plan_edit", plan.id), btn("取消计划", "plan_cancel", plan.id)]),
  ]);
}

export function changeCard(event, snapshot, fileIndex, pageIndex) {
  const { files, id, hidden, partial, source } = snapshot;
  const file = files[fileIndex];
  const page = file?.pages[pageIndex];
  if (!page) return null;
  const btn = buttons(event);
  const link = (name, i, j = 0) => btn(name, "changes", `${id}.${i}.${j}`);
  const nav = [];
  if (fileIndex > 0) nav.push(link("上个文件", fileIndex - 1));
  if (fileIndex + 1 < files.length) nav.push(link("下个文件", fileIndex + 1));
  const pages = [];
  if (pageIndex > 0) pages.push(link("上一页", fileIndex, pageIndex - 1));
  if (pageIndex + 1 < file.pages.length) pages.push(link("下一页", fileIndex, pageIndex + 1));
  const details = [btn("通俗解释", "explain_changes", id), btn("代码审查", "check_changes", id)];
  if (!hidden && !partial) details.push(btn("下载补丁", "get_patch", id));
  const note = [source, hidden ? `已保护 ${hidden} 项` : "", partial ? "部分内容过大或无法解析" : ""].filter(Boolean).join(" · ");
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const view = card(`代码变化  ·  ${files.length} 项  +${added}  −${removed}`, [
    noteMd(note), { tag: "div", text: plain(sliceSafeUtf16(file.name, 320)) },
    noteMd(`第 ${fileIndex + 1}/${files.length} 项  ·  第 ${pageIndex + 1}/${file.pages.length} 页  ·  +${file.added}  −${file.removed}`),
    { tag: "markdown", content: wrapCodeBlock(page, "diff") },
    ...(pages.length ? [buttonRow(pages)] : []), ...(nav.length ? [buttonRow(nav)] : []), buttonRow(details),
  ]);
  if (files.length > 1) {
    const selector = {
      tag: "select_static", width: "fill", placeholder: plain("跳转到文件 · 查看增删行数"),
      behaviors: [{ type: "callback", value: btn("", "changes", id)[2] }],
      options: files.map((f, i) => ({
        text: plain(`${i + 1}. ${sliceSafeUtf16(f.name.split(/[\\/]/).at(-1), 24)}  +${f.added} −${f.removed}`), value: `${id}.${i}.0`,
      })),
    };
    if (Buffer.byteLength(JSON.stringify(view)) + Buffer.byteLength(JSON.stringify(selector)) < 27900) view.body.elements.splice(1, 0, selector);
  }
  return view;
}
