import { answerElement, isAnswerElement } from "../card-body.mjs";
import { noteMd, splitText } from "./primitives.mjs";

const size = value => Buffer.byteLength(JSON.stringify(value));
const pageNote = (index, count) => ({ ...noteMd(`第 ${index}/${count} 段 · 转发时请选取所需的各段`), element_id: "cfb_reply_page" });

// Only for a terminal answer with inline images. Moving just the text into
// an ordinary Markdown continuation would detach every remaining picture.
export function paginateReply(card, budget) {
  const body = card.body.elements.filter(isAnswerElement);
  const controls = card.body.elements.filter(el => !isAnswerElement(el));
  const empty = { schema: "2.0", body: { elements: [] } };
  const pages = [];
  const reserve = size(pageNote(999999999, 999999999)) + 1;
  const capacity = budget - size(empty) - reserve;
  let left = budget - size({ ...card, body: { elements: controls } }) - reserve;
  if (left < 0) throw new Error("卡片操作区超出展示预算");
  let current = [];
  function nextPage() {
    pages.push(current);
    current = [];
    left = capacity;
  }
  let index = 0;
  const items = [];
  for (const el of body) {
    if (size(el) + 1 <= capacity) {
      items.push(answerElement(el, index++));
      continue;
    }
    if (el.tag !== "markdown") throw new Error("单张图片组件超出展示预算");
    // A JSON-escaped UTF-16 code unit takes at most six bytes.
    const limit = Math.floor((capacity - size({ ...el, content: "" }) - 16) / 6);
    for (const content of splitText(el.content, limit)) items.push(answerElement({ ...el, content }, index++));
  }
  for (let i = 0; i < items.length; ++i) {
    const item = items[i];
    const bytes = size(item) + 1;
    const next = items[i + 1];
    const pair = item.tag === "markdown" && next?.tag === "img" ? bytes + size(next) + 1 : 0;
    if (bytes > left || (pair > left && pair <= capacity && current.length)) nextPage();
    if (bytes > left) throw new Error("卡片内容超出展示预算");
    current.push(item);
    left -= bytes;
  }
  nextPage();
  return pages.map((elements, i) => {
    const note = pageNote(i + 1, pages.length);
    const page = { ...(i ? empty : card), body: { elements: [note, ...elements, ...(i ? [] : controls)] } };
    if (size(page) > budget) throw new Error("卡片分页超出展示预算");
    return page;
  });
}
