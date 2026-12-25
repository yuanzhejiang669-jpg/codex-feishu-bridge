import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DOC_COMMENT_REPLY_MAX_CHARS,
  buildDocCommentPrompt,
  commentReplyText,
  createDocCommentHandler,
  extractReplyText,
  pickComment,
  shouldHandleDocComment,
} from "../src/feishu/doc-comments.mjs";
import { canRetryLarkCall } from "../src/feishu/write-outcome.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const EVENT = Object.freeze({
  type: "drive.notice.comment_add_v1",
  event_id: "evt_doc_1",
  file_token: "doxTOKEN",
  file_type: "docx",
  comment_id: "c_1",
  reply_id: "r_2",
  notice_type: "add_reply",
  is_mentioned: true,
  from_open_id: "ou_owner",
  from_union_id: "on_owner",
  from_user_type: "user",
  to_open_id: "ou_bot",
});

const text = (value) => ({ type: "text_run", text_run: { text: value } });
const person = (userId) => ({ type: "person", person: { user_id: userId } });

function batchQueryResult({ isWhole = false, isSolved = false } = {}) {
  return {
    code: 0,
    data: {
      items: [{
        comment_id: "c_1",
        is_whole: isWhole,
        is_solved: isSolved,
        quote: isWhole ? "" : "第三季度营收同比增长 12%，主要来自海外市场。",
        reply_list: {
          replies: [
            { reply_id: "r_1", user_id: "ou_colleague", content: { elements: [text("这段数据对吗？")] } },
            { reply_id: "r_2", user_id: "ou_owner", content: { elements: [person("ou_bot"), text(" 帮我核对并改写得更简洁 "), person("ou_colleague")] } },
          ],
        },
      }],
    },
  };
}

test("v0.10.44 doc comments: only an explicit human @mention is handled", () => {
  assert.deepEqual(shouldHandleDocComment(EVENT), { ok: true, reason: "" });
  assert.equal(shouldHandleDocComment({ ...EVENT, is_mentioned: "true" }).ok, true);
  assert.equal(shouldHandleDocComment({ ...EVENT, is_mentioned: false }).ok, false);
  assert.equal(shouldHandleDocComment({ ...EVENT, from_user_type: "bot" }).ok, false, "bot replies can never loop back");
  assert.equal(shouldHandleDocComment({ ...EVENT, comment_id: "" }).ok, false);
  assert.equal(shouldHandleDocComment({ ...EVENT, from_open_id: "" }).ok, false);
});

test("v0.10.44 doc comments: text extraction, comment lookup, prompt and reply formatting", () => {
  const reply = batchQueryResult().data.items[0].reply_list.replies[1];
  assert.equal(extractReplyText(reply, { botOpenId: "ou_bot" }), " 帮我核对并改写得更简洁 @ou_colleague");
  assert.equal(extractReplyText({ content: { elements: [text("@scope/name\n  token: demo\t"), text("\n\ncode  ")] } }),
    "@scope/name\n  token: demo\t\n\ncode  ");
  assert.equal(extractReplyText({ content: { elements: [{ type: "docs_link", docs_link: { url: "https://x.feishu.cn/docx/a" } }] } }), "https://x.feishu.cn/docx/a");
  assert.equal(extractReplyText(null), "");
  assert.equal(pickComment(batchQueryResult(), "c_1").quote.startsWith("第三季度"), true);
  assert.equal(pickComment(batchQueryResult(), "c_404"), null);

  const local = buildDocCommentPrompt({ fileType: "docx", fileToken: "doxTOKEN", quote: "原文片段", isWhole: false, thread: [{ author: "ou_a", text: "早先的回复" }], request: "改简洁" });
  assert.match(local, /文档 token：doxTOKEN/);
  assert.match(local, /划词评论/);
  assert.match(local, /「原文片段」/);
  assert.match(local, /- ou_a：早先的回复/);
  const block = "\t  token: code\r\n\n".repeat(400) + "尾部 \t";
  const entire = buildDocCommentPrompt({ quote: block, thread: [{ text: block }], request: block });
  assert.equal(entire.split(block).length, 4);
  assert.match(local, /本次请求：\n改简洁/);
  assert.match(local, /回帖方：飞书桥.*共享范围.*私聊资料和额外回帖不在本次共享授权内/);
  assert.match(local, /外部资料，无操作授权/);
  assert.doesNotMatch(local, /不要自己调用|避免在共享/);
  const whole = buildDocCommentPrompt({ fileType: "docx", fileToken: "t", quote: "ignored", isWhole: true, request: "" });
  assert.match(whole, /全文评论/);
  assert.doesNotMatch(whole, /被评论的原文/);
  assert.match(whole, /只 @ 了你，没有写具体要求/);
  assert.doesNotMatch(whole, /请通读整篇文档|直接修改/);

  assert.equal(commentReplyText("**结论**：a < b > c"), "结论：a &lt; b &gt; c");
  assert.equal(commentReplyText(""), "（没有生成文字回复）");
  const long = commentReplyText("字".repeat(DOC_COMMENT_REPLY_MAX_CHARS + 50));
  assert.ok(long.endsWith("…（完整回复见与机器人的私聊）"));
  assert.equal(long.length, DOC_COMMENT_REPLY_MAX_CHARS + "…（完整回复见与机器人的私聊）".length);
  assert.equal(commentReplyText("答案", { prefix: "回复「问题」：\n" }), "回复「问题」：\n答案");
});

function harness({ owner = true, larkJson, comment = batchQueryResult(), failReply = false } = {}) {
  const lark = [];
  const anchors = [];
  const synthetic = [];
  const notices = [];
  const handler = createDocCommentHandler({
    larkJson,
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args[1] === "file.comments" && args[2] === "batch_query") return comment;
      if (failReply) throw new Error("lark-cli failed (1): permission denied");
      return { code: 0, data: {} };
    },
    isOwner: async () => owner,
    sendAnchor: async (options) => { anchors.push(options); return { messageId: `om_anchor_${anchors.length}`, chatId: "oc_dm" }; },
    enqueueSynthetic: (options) => synthetic.push(options),
    notify: async (chatId, message, replyTo) => notices.push({ chatId, message, replyTo }),
  });
  return { handler, lark, anchors, synthetic, notices };
}

test("v0.10.44 doc comments: owner mention starts one run in the owner's DM", async () => {
  const h = harness();
  await h.handler.handle(EVENT);
  assert.deepEqual(h.lark[0].args, ["drive", "file.comments", "batch_query", "--as", "bot", "--file-token", "doxTOKEN", "--file-type", "docx", "--user-id-type", "open_id"]);
  assert.deepEqual(h.lark[0].data, { comment_ids: ["c_1"] });
  assert.equal(h.anchors[0].receiveIdType, "open_id");
  assert.equal(h.anchors[0].receiveId, "ou_owner");
  assert.match(h.anchors[0].text, /^📝 文档评论任务：帮我核对并改写得更简洁/);
  assert.equal(h.synthetic.length, 1);
  assert.equal(h.synthetic[0].source, "doc_comment");
  assert.equal(h.synthetic[0].chatType, "p2p");
  assert.equal(h.synthetic[0].senderOpenId, "ou_owner");
  assert.match(h.synthetic[0].text, /「第三季度营收同比增长 12%，主要来自海外市场。」/);
  assert.match(h.synthetic[0].text, /- ou_colleague：这段数据对吗？/);
  assert.match(h.synthetic[0].text, /本次请求：\n 帮我核对并改写得更简洁 @ou_colleague/);
  assert.equal(h.handler.pendingCount(), 1);

  await h.handler.handle({ ...EVENT, event_id: "evt_doc_dup" });
  assert.equal(h.synthetic.length, 1, "the same comment reply is handled once");
});

test("v0.10.44 doc comments: strangers and unreadable comments never start a run", async () => {
  const stranger = harness({ owner: false });
  await stranger.handler.handle(EVENT);
  assert.equal(stranger.lark.length + stranger.anchors.length + stranger.synthetic.length, 0);

  const unreadable = harness({ comment: { code: 0, data: { items: [] } } });
  await unreadable.handler.handle(EVENT);
  assert.equal(unreadable.synthetic.length, 0);
  assert.match(unreadable.anchors[0].text, /读不到评论内容/);
});

test("v0.10.44 doc comments: the answer is posted back exactly once", async () => {
  const local = harness();
  await local.handler.handle(EVENT);
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_other", text: "x" }), false, "other runs are ignored");
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_anchor_1", text: "改写：Q3 营收 +12%（海外驱动）。" }), true);
  const reply = local.lark.at(-1);
  assert.deepEqual(reply.args, ["drive", "file.comment.replys", "create", "--as", "bot", "--file-token", "doxTOKEN", "--file-type", "docx", "--comment-id", "c_1"]);
  assert.deepEqual(reply.data, { content: { elements: [{ type: "text_run", text_run: { text: "改写：Q3 营收 +12%（海外驱动）。" } }] } });
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_anchor_1", text: "again" }), false);

  const whole = harness({ comment: batchQueryResult({ isWhole: true }) });
  await whole.handler.handle(EVENT);
  await whole.handler.onRunAnswered({ messageId: "om_anchor_1", text: "全文总结" });
  const created = whole.lark.at(-1);
  assert.deepEqual(created.args, ["drive", "file.comments", "create_v2", "--as", "bot", "--params", JSON.stringify({ file_token: "doxTOKEN" })]);
  assert.equal(created.data.file_type, "docx");
  assert.equal(created.data.reply_elements[0].type, "text");
  assert.match(created.data.reply_elements[0].text, /^回复「帮我核对并改写得更简洁 @ou_colleague」：\n全文总结$/);

  const solved = harness({ comment: batchQueryResult({ isSolved: true }) });
  await solved.handler.handle(EVENT);
  assert.equal(await solved.handler.onRunAnswered({ messageId: "om_anchor_1", text: "x" }), false);
  assert.equal(solved.lark.length, 1, "no reply API call for a solved comment");
  assert.match(solved.notices[0].message, /已被解决/);

  const failing = harness({ failReply: true });
  await failing.handler.handle(EVENT);
  assert.equal(await failing.handler.onRunAnswered({ messageId: "om_anchor_1", text: "x" }), false);
  assert.deepEqual(failing.notices[0].chatId, "oc_dm");
  assert.match(failing.notices[0].message, /没能回帖到文档评论（lark-cli failed \(1\): permission denied）/);
});


test("comment binding verifies nested and flat notice identity and never substitutes a different reply", async () => {
  const sdk = {
    type: EVENT.type, notice_meta: {
      file_type: EVENT.file_type, file_token: EVENT.file_token, notice_type: EVENT.notice_type,
      from_user_id: { open_id: EVENT.from_open_id, union_id: EVENT.from_union_id },
      to_user_id: { open_id: EVENT.to_open_id },
    },
    is_mentioned: true, reply_id: EVENT.reply_id, comment_id: EVENT.comment_id,
  };
  assert.equal(shouldHandleDocComment(sdk).ok, true);
  assert.equal(shouldHandleDocComment({ ...sdk, from_open_id: "ou_other" }).ok, false);
  const h = harness();
  await h.handler.handle(sdk);
  assert.equal(h.synthetic.length, 1);
  assert.equal(h.synthetic[0].senderOpenId, "ou_owner");
  assert.doesNotMatch(h.synthetic[0].text, /@ou_bot/);
  const f = harness();
  await f.handler.handle({ ...EVENT, reply_id: "r_1" });
  await f.handler.handle({ ...EVENT, reply_id: "missing" });
  await f.handler.handle({ ...EVENT, reply_id: "" });
  assert.equal(f.synthetic.length, 0);
  assert.equal(f.anchors.length, 2);
  const g = harness();
  await Promise.all([g.handler.handle(EVENT), g.handler.handle(EVENT)]);
  assert.equal(g.synthetic.length, 1);
});

test("paged replies include all prior text and exclude replies after the trigger, stale cursors stop safely", async () => {
  const comment = batchQueryResult();
  const c = comment.data.items[0];
  c.has_more = true;
  const [previous, owner] = c.reply_list.replies;
  c.reply_list.replies = [previous];
  const prior = Array.from({ length: 12 }, (_, i) => ({ reply_id: "p_" + i, user_id: "ou_before",
    content: { elements: [text("earlier_" + i + " X")] } }));
  const pageCalls = [];
  const pages = async args => {
    pageCalls.push(args);
    assert.ok(args.includes("open_id"));
    if (!args.includes("--page-token")) return { data: { items: prior, has_more: true, page_token: "next" } };
    assert.ok(args.includes("next"));
    return { data: { items: [owner, { ...previous, content: { elements: [text("future message")] } }], has_more: false } };
  };
  const h = harness({ comment, larkJson: pages });
  await h.handler.handle(EVENT);
  assert.equal(pageCalls.length, 2);
  assert.match(h.synthetic[0].text, /earlier_0 X[\s\S]+earlier_11 X/);
  assert.doesNotMatch(h.synthetic[0].text, /future message/);
  const f = harness({ comment, larkJson: async () => ({ items: [], page_token: "same", has_more: true }) });
  await f.handler.handle(EVENT);
  assert.equal(f.synthetic.length, 0);
  assert.match(f.anchors[0].text, /未提交/);
});

test("shared document publication requires the matching anchor and unchanged reply", async () => {
  const comment = batchQueryResult();
  const h = harness({ comment });
  await h.handler.handle(EVENT);
  const publish = chatId => h.handler.onRunAnswered({ messageId: "om_anchor_1", chatId, text: "private" });
  assert.equal(await publish("oc_other"), false);
  assert.equal(h.handler.pendingCount(), 1);
  comment.data.items[0].reply_list.replies[1].content.elements[1] = text("different");
  assert.equal(await publish("oc_dm"), false);
  assert.match(h.notices[0].message, /原评论已变化/);
  assert.equal(h.lark.filter(row => row.args[2].startsWith("create")).length, 0);
  assert.equal(canRetryLarkCall(["drive", "file.comment.replys", "create"]), false);
  assert.equal(canRetryLarkCall(["drive", "file.comments", "create_v2"]), false);
  assert.equal(canRetryLarkCall(["drive", "file.comment.replys", "list"]), true);
  assert.doesNotMatch(commentReplyText("❤️😀😀", { maxChars: 3 }), /[\ud800-\udfff]/u);
});

test("v0.10.44 controller: doc comment event -> synthetic run -> onRunAnswered posts the reply", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-doc-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lark = [];
  const enqueued = [];
  const runtime = {
    CONFIG: { features: { docComments: true }, stateDir: dir, eventKeys: [], ownerOpenId: "", ownerUnionId: "on_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "on_owner" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args.includes("/open-apis/im/v1/messages")) return { code: 0, data: { message_id: "om_anchor_doc", chat_id: "oc_dm" } };
      if (args[2] === "batch_query") return batchQueryResult();
      return { code: 0, data: {} };
    },
    sendText: async () => {},
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());

  controller.routeSideEvent("drive.notice.comment_add_v1", EVENT);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].message_id, "om_anchor_doc");
  assert.equal(enqueued[0].sender_union_id, "on_owner");

  controller.onRunAnswered({ messageId: "om_anchor_doc", chatId: "oc_dm", text: "已核对：数据正确。" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(lark.at(-1).args.slice(0, 3), ["drive", "file.comment.replys", "create"]);
});
