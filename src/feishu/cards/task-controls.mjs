import { buttonRow, RUN_BUTTON_MARKER } from "./run-card-buttons.mjs";
import { answerElement } from "../card-body.mjs";
import { markdown, noteMd, sliceSafeUtf16, wrapCodeBlock } from "./primitives.mjs";
import { omittedChanges } from "../../commands/changes.mjs";
import { acceptsMaterials } from "../../commands/side-materials.mjs";
import { SIDE_FORK_ACTION } from "../../runtime/side-question.mjs";

export const TASK_ACTIONS = new Set([
  "ask_steer", "ask_btw", "ask_plan", "ask_goal", "plan_edit", "plan_ok", "plan_cancel",
  "reply_choice", "changes", "explain_changes", "check_changes", "get_patch",
  "branch", "recap", "usage", "cancel_side", "follow_btw",
  "input_cancel", "file_drop", "file_page", "file_clear", "goal_ok", "queue_drop", "queue_page", "queue_confirm", "queue_cancel",
  "ask_clear", "ask_chat_clear", "ask_stop_clear", "failure_info", "goal_text",
]);
const TOKEN = /^[a-f0-9]{16}$/;

export function parseTaskSubmit(event) {
  const id = /^cfb_task_([a-f0-9]{16})$/.exec(event?.action_name || "")?.[1];
  if (!id || !event.chat_id || !event.message_id || !event.operator_id) return null;
  if (event.chat_type && event.chat_type !== "p2p") return null;
  let input = event.form_value;
  if (typeof input === "string") { try { input = JSON.parse(input); } catch { return null; } }
  if (!input || typeof input.text !== "string" || !input.text) return null;
  return { action: "task_input", arg: id, input: input.text, chatId: event.chat_id, chatType: "p2p",
    runMessageId: event.message_id, cardMessageId: event.message_id, eventId: event.event_id || "",
    operatorOpenId: event.operator_id, operatorUnionId: event.operator_union_id || event.operator?.union_id || "" };
}

export function taskArg(action, arg) {
  if (action === "file_drop" || action === "file_clear") return /^[a-f0-9]{16}\.[a-f0-9]{16}$/.test(arg || "") ? arg : null;
  if (action === "file_page") {
    const page = /^[a-f0-9]{16}\.(0|[1-9]\d*)$/.exec(arg || "")?.[1];
    return Number.isSafeInteger(Number(page)) ? arg : null;
  }
  if (["input_cancel", "goal_ok", "goal_text", "queue_drop", "queue_page", "queue_confirm", "queue_cancel", "failure_info"].includes(action)) {
    return TOKEN.test(arg || "") ? arg : null;
  }
  if (action === "changes" && arg) return /^[a-f0-9]{16}(?:\.\d{1,3}\.\d{1,4})?$/.test(arg) ? arg : null;
  if (["check_changes", "explain_changes", "get_patch"].includes(action) && arg) return TOKEN.test(arg) ? arg : null;
  if (["reply_choice", "plan_edit", "plan_ok", "plan_cancel", "cancel_side", "follow_btw"].includes(action)) return TOKEN.test(arg) ? arg : null;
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
  btw: ["临时插问", "独立回答，主任务继续。", "提问", "例如，这次改动会影响哪些人？"],
  follow: ["继续插问", "接着这条插问和原附件聊，主任务继续。", "继续提问", "例如，能举个例子吗？"],
  plan: ["先做计划", "在当前会话规划，沿用原生审批。批准退出计划可能直接开始执行。", "生成计划", "希望完成什么？有什么限制？"],
  adjust: ["调整方案", "只提交这次修改和新增附件，旧确认按钮失效。", "更新计划", "例如，保留第一步，换掉第二步"],
  goal: ["持续执行", "先核对目标，确认后交给当前引擎执行，可能持续消耗额度。", "预览目标", "写下目标与完成条件"],
  answer: ["需要你选择", "只回复这次提问，不授权工具操作。", "回复", "输入你的选择"],
};
export function taskForm(kind, id, description = "", event = null, engine = "codex") {
  const [title, note, submit, placeholder] = INPUTS[kind];
  const chatInput = Boolean(event);
  const question = kind === "btw" || kind === "follow";
  const materials = acceptsMaterials(kind);
  const scope = engine === "claude" ? "可结合图片和资料文字。Claude 插问不联网、不调用工具，无法直接播放音视频或打开仅提供路径的文件。"
    : "可参考已有对话、读文件并按渠道能力联网。仍共用工作区，明确要求修改会影响实际文件。" +
      (engine === "antigravity" ? "独立插问可能单独请求授权。要让主任务执行，请用「追加要求」。" : "");
  return card(chatInput ? title + " · 等待输入" : title, [
    ...(description ? [{ tag: "div", text: plain(sliceSafeUtf16(description, 1800) + (description.length > 1800 ? "…（预览）" : "")) }] : []),
    noteMd(question ? note + "从主会话新开分支时，问题原文前另列操作名" + SIDE_FORK_ACTION + "。" + scope : note),
    ...(chatInput ? [noteMd((kind === "answer"
      ? "可先发图片或文件并核对清单，再直接回答本次提问。\n"
      : (materials ? "先在底部聊天框转发卡片或单独发图片、文件，核对清单后再发要求。普通图文一起发会直接提交。下方小框只填文字。\n" : "") +
        "10 分钟内有效，只接收一次文字。\n") +
        "飞书表单最多 1000 字。长文本可直接发到底部聊天框（不限字数）。飞桥不额外限字，实际以飞书和引擎为准。")] : []),
    { tag: "form", name: "cfb_task_form", direction: "vertical", elements: [
      { tag: "input", name: "text", input_type: "multiline_text", placeholder: plain(placeholder), required: true, max_length: 1000, width: "fill" },
      { tag: "button", name: "cfb_task_" + id, text: plain(submit), form_action_type: "submit",
        type: "primary_filled", width: "fill", size: "small" },
    ] },
    ...(chatInput ? [buttonRow([buttons(event)(kind === "answer" ? "取消规划" : "取消输入", "input_cancel", id)])] : []),
  ]);
}

// Filenames are untrusted. Render plain basenames, never paths or resource keys.
function attachmentName(file, index) {
  const name = String(file?.fileName || "").split(/[\\/]/).at(-1)
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  if (!name || (file.fileKey && name.includes(file.fileKey)) || /^(?:\d+-)?(?:img|file)_v?\d+_/i.test(name)) {
    return (file.type === "image" ? "图片 " : "文件 ") + (index + 1);
  }
  if (name.length <= 48) return name;
  const suffix = name.match(/\.[a-z0-9]{1,10}$/i)?.[0] || "";
  return sliceSafeUtf16(name, 46 - suffix.length) + "…" + suffix;
}

export function attachmentList(files) {
  return (files || []).map((file, i) => `${i + 1}. ${attachmentName(file, i)}`).join("\n");
}

function attachmentPreview(files) {
  const names = attachmentList(files);
  const preview = sliceSafeUtf16(names, 1800);
  return preview === names ? names : preview + "…\n仅预览部分文件名，仍会提交全部 " + files.length + " 份附件。";
}

export const ATTACHMENTS_PER_PAGE = 4;
export function attachmentCard(event, token, kind, rows, page = 0, revision = "") {
  const btn = buttons(event);
  const ordinary = kind === "ordinary";
  const offset = page * ATTACHMENTS_PER_PAGE;
  const pages = Math.ceil(rows.length / ATTACHMENTS_PER_PAGE);
  const nav = [];
  if (page > 0) nav.push(btn("上一页", "file_page", token + "." + (page - 1)));
  if (page + 1 < pages) nav.push(btn("下一页", "file_page", token + "." + (page + 1)));
  const ready = rows.filter(row => row.state === "ready").length;
  const cards = rows.filter(row => row.reference && row.state === "ready").length;
  const failed = rows.some(row => ["failed", "recalled", "expired"].includes(row.state));
  const prior = rows.filter(row => row.inherited && row.state === "ready").length;
  // This card knows which files were selected. Only the actual submission
  // can confirm whether the client continued or forked the conversation.
  const title = ordinary ? `普通聊天 · 已暂存 ${ready} 份附件`
    : cards ? `${INPUTS[kind][0]} · ${cards} 份卡片正文 · ${ready - cards} 份附件`
    : ["follow", "adjust"].includes(kind) && prior > 0 && ready === rows.length
      ? `${kind === "adjust" ? "调整方案" : "继续插问"} · 上次 ${prior} 份 · 新增 ${ready - prior} 份`
      : INPUTS[kind][0] + " · " + (rows.length ? `已接收 ${ready} 份附件` : "未选附件");
  const note = failed ? "有附件无法使用，请移除后按需重发。"
    : ready < rows.length ? "正在接收，完成后自动更新。"
    : rows.length ? "可继续发文件。移除只影响本次输入，原文件保留。" : "可以重新发文件，也可以直接提交文字。";
  return card(title, [
    ...(pages > 1 ? [noteMd(`第 ${page + 1} / ${pages} 页`)] : []),
    ...rows.slice(offset, offset + ATTACHMENTS_PER_PAGE).map(({ id, file, state, inherited, messageCount, reference, page }, position) => {
      const i = offset + position;
      const batch = messageCount > 1;
      const receiving = batch ? `接收中（前 ${messageCount} 条消息，完成后可逐份移除）` : "接收中（整条消息）";
      const label = state === "pending" ? receiving : state === "failed" ? "接收失败" + (file?.fileName ? " · " + attachmentName(file, i) : "")
        : state === "recalled" ? "已撤回" : state === "expired" ? "已过期"
        : (reference ? "转发卡片正文" + (page ? " · 第 " + page + " 段" : "") : attachmentName(file, i)) + (inherited ? "（沿用）" : "");
      return { tag: "column_set", flex_mode: "none", horizontal_spacing: "small", columns: [
        { tag: "column", width: "weighted", weight: 3, elements: [{ tag: "div", text: plain(`${i + 1}. ${label}`) }] },
        ...buttonRow([btn(batch ? "移除整批" : "移除", "file_drop", token + "." + id)]).columns,
      ] };
    }),
    ...(nav.length ? [buttonRow(nav)] : []),
    ...(ordinary ? [
      noteMd("还没提交。发普通文字会带上暂存附件。移除只取消选用，原消息和文件保留。发 /queue files 可重看。"),
      buttonRow([btn(`移除全部（${ready} 份）`, "file_clear", token + "." + revision)]),
    ] : [
      noteMd(note + "\n" + (cards ? "正文和图片可单独移除，提交时作为参考资料。" : "") + (kind === "adjust" ? "只提交新增内容。移除不清除原会话历史，需要排除旧资料请新建会话。"
      : kind === "follow" && prior
      ? "续接时只提交新增附件。另开分支会重新提交保留的附件。"
      : "接收表示已下载。提交后可查看附件方式，是否读到内容以实际结果为准。") +
      "回到上方卡片点「" + INPUTS[kind][2] + "」，或在聊天框发送要求。"),
      buttonRow([...(rows.length && revision ? [btn("移除全部（" + rows.length + " 份）", "file_clear", token + "." + revision)] : []),
        btn("取消输入", "input_cancel", token)]),
    ]),
  ]);
}

export function confirmGoalCard(event, token, text, files = [], cards = 0) {
  const btn = buttons(event);
  const preview = sliceSafeUtf16(text, 1800);
  return card("持续执行 · 待确认", [
    { tag: "div", text: plain(preview) },
    ...(cards ? [noteMd("另含 " + cards + " 份转发卡片正文。")] : []),
    ...(preview !== text ? [noteMd("这里只显示开头预览。确认后将向当前引擎提交完整原文。")] : []),
    ...(text.trim() !== text ? [noteMd("原生目标命令可能调整首尾空白。若这些字符有意义，请用普通消息或文件。")] : []),
    ...(files.length ? [noteMd("含 " + files.length + " 份附件。请核对清单，确认时将再次检查文件。"),
      { tag: "div", text: plain(attachmentPreview(files)) }] : []),
    noteMd("按当前渠道和权限持续执行，可能持续消耗额度。确认页不再接收新附件，需修改请先取消。10 分钟内有效。"),
    buttonRow([btn("开始执行", "goal_ok", token, "primary_filled"), btn("取消目标", "input_cancel", token)]),
  ]);
}

export function queueCard(event, { entries, count, previous, next, removed = false }) {
  const btn = buttons(event);
  const nav = [];
  if (previous) nav.push(btn("上一页", "queue_page", previous));
  if (next) nav.push(btn("下一页", "queue_page", next));
  return card(`${removed ? "已移除 1 条 · " : ""}等待执行 ${count} 条`, [
    ...entries.map(({ index, preview, token }) => ({
      tag: "column_set", flex_mode: "none", horizontal_spacing: "small",
      columns: [
        { tag: "column", width: "weighted", weight: 2,
          elements: [{ tag: "div", text: plain(`${index}. ${preview}`) }] },
        ...buttonRow([btn("移除", "queue_drop", token)]).columns,
      ],
    })),
    ...(nav.length ? [buttonRow(nav)] : []),
    noteMd("只移除选中的等待消息，不中断正在进行的任务。"),
  ]);
}

export function confirmQueueCard(event, token, count, stop) {
  const btn = buttons(event);
  return card(stop ? "停止并清空" : "清空等待队列", [
    noteMd(`${stop ? "停止当前任务" : "保留正在运行的任务"}，清除本聊天的 ${count} 条等待消息和尚未提交的补充要求。其他聊天不受影响。`),
    buttonRow([btn(stop ? "停并清空" : "确认清空", "queue_confirm", token, "danger"), btn("取消", "queue_cancel", token)]),
  ]);
}

export function choiceCard(event, question, formId, choices, acceptText = false, more = false) {
  const btn = buttons(event);
  const text = [question.question, ...choices.map((c, i) => `${i + 1}. ${c.label}  ${c.description || ""}`)].join("\n");
  const view = taskForm("answer", formId, text, acceptText ? event : null);
  const rows = [];
  if (more) rows.push(noteMd("卡片只预览部分选项。请核对另发的完整问题，在本卡填写所选内容。"));
  if (!acceptText) rows.push(noteMd("请在本卡回答，或发 `/plan answer " + formId + " 你的答复`。聊天框仍对应原来打开的输入。"));
  for (let n = 0; n < choices.length; n += 3) {
    rows.push(buttonRow(choices.slice(n, n + 3).map((c, i) =>
      btn(`选项 ${n + i + 1}`, "reply_choice", c.token))));
  }
  view.body.elements.splice(1, 0, ...rows);
  return view;
}

export function waitingCard(event, id, label, progress) {
  const rows = progress ? [
    { tag: "div", text: plain(progress.field) },
    noteMd(progress.note),
  ] : [];
  if (id) rows.push(buttonRow([buttons(event)("取消", "cancel_side", id)]));
  return card(label, rows);
}

export function resultCard(label, text, event = null, id = "", searched = false, notice = "") {
  return card(label, [...(notice ? [noteMd(notice)] : []), answerElement(markdown(text)),
    ...(searched ? [noteMd("引擎已调用网页搜索，请核对回答中的来源。")] : []), ...(event && id
    ? [buttonRow([buttons(event)("继续插问", "follow_btw", id)])] : [])]);
}

export function sideFailureCard(title, text) {
  const view = card(title, [markdown(text)]);
  view.header.template = "red";
  return view;
}

export function planCard(event, plan) {
  const btn = buttons(event);
  const ready = plan.proposed !== false;
  const view = card(ready ? "计划待确认" : "规划回复", [
    answerElement(markdown(plan.text)),
    ...(plan.fileNotice ? [noteMd(plan.fileNotice.length > 900 ? sliceSafeUtf16(plan.fileNotice, 900) +
      "…（发送 /plan full 查看完整附件说明）" : plan.fileNotice)] : []),
    ...(plan.files?.length ? [{ tag: "hr" }, noteMd(`本次计划含 ${plan.files.length} 份附件，确认时核对原件，不再附加。`),
      { tag: "div", text: plain(attachmentPreview(plan.files)) }] : []),
    noteMd(ready
      ? "确认后只向原会话发送「确认执行」，工具仍按原生权限处理。发 /plan full 核对全文。30 分钟内有效，切换会话或提交新任务后失效。"
      : "当前没有可确认的执行方案。可点「调整方案」在原会话继续，或发 /plan full 核对全文。"),
    buttonRow([...(ready ? [btn("确认执行", "plan_ok", plan.id, "primary_filled")] : []),
      btn("调整方案", "plan_edit", plan.id), btn("取消计划", "plan_cancel", plan.id)]),
  ]);
  if (Buffer.byteLength(JSON.stringify(view), "utf8") > 28000) {
    view.body.elements[0] = answerElement({ tag: "div", text: plain(sliceSafeUtf16(plan.text, 1800) +
      "…\n（发送 /plan full 查看全文。）") });
  }
  return view;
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
  const note = [source, omittedChanges(snapshot)].filter(Boolean).join(" · ");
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
