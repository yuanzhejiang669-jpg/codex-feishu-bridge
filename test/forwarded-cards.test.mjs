import assert from "node:assert/strict";
import test from "node:test";
import { extractCardContent, ownerCardLimits, prepareCardEvent, parseEventCommand } from "../src/feishu/card-content.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createLarkClient } from "../src/feishu/lark-cli.mjs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";
import { planCard, resultCard } from "../src/feishu/cards/task-controls.mjs";
import { deliverTerminalCard } from "../src/feishu/cards/terminal-delivery.mjs";
import { idempotencyKey } from "../src/feishu/cards/primitives.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { cardReferenceTexts } from "../src/attachments/native-upload.mjs";

const event = { message_id: "om_selected", chat_id: "oc_here", chat_type: "p2p", sender_id: "ou_owner", message_type: "interactive" };
const md = content => ({ tag: "markdown", content });
const image = img_key => ({ tag: "img", img_key });
const card = (...elements) => ({ schema: "2.0", body: { elements } });
const extract = content => extractCardContent(content, ownerCardLimits);
const read = content => JSON.parse(JSON.parse(prepareCardEvent({ ...event, content }, () => true).content).text);
const chart = (latency, hidden) => ({ tag: "chart", chart_spec: {
  type: "bar", title: { text: "尾延迟" }, xField: ["site"], yField: "ms", seriesField: "run",
  data: [{ values: [{ site: "A", ms: latency, run: 1, hidden }, { site: "B", ms: 0, run: 2, hidden }] }],
} });

test("W02 raw card envelopes expose visible values, repeated positions and no callback metadata", () => {
  const body = card(md("  /stop\n```text\n(img_key:img_A)\n```"), image("img_A"),
    { tag: "img_combination", img_list: [{ img_key: "img_B" }, { img_key: "img_A" }] },
    { tag: "table", columns: [{ name: "n" }, { name: "hidden", visible: false }],
      rows: [{ n: 0, hidden: "PRIVATE" }] },
    { tag: "button", text: { content: "PRIVATE" }, behaviors: [{ type: "callback", value: { img_key: "img_PRIVATE" } }] },
    { tag: "column", visible: false, elements: [md("PRIVATE"), image("img_PRIVATE")] }, md("原文末尾  "));
  const raw = JSON.stringify({ json_card: JSON.stringify(body), json_attachment: { img_key: "img_PRIVATE" }, text: "PRIVATE" });
  assert.deepEqual(extract(raw), extract(body));
  assert.deepEqual(extract(raw).imageKeys, ["img_A","img_B"]);
  const ref = read(raw);
  assert.match(ref.text, /^  \/stop\n[\s\S]*\(img_key:img_A\)/);
  assert.match(ref.text, /\[卡片图片 1\]\n\[卡片图片 2\]\n\[卡片图片 1\]/);
  assert.match(ref.text, /"n":"0".*\n原文末尾  $/);
  assert.doesNotMatch(ref.text, /PRIVATE/);
  assert.equal(parseEventCommand({ ...event, content: raw }, () => assert.fail("unexpected command")), null);
  assert.equal(extract({ json_card: "{bad", text: "PRIVATE" }).text,"");
  assert.equal(extract({ json_card: { type: "template", data: { text: "PRIVATE" } } }).text,"");
});

test("W02 changing a plotted value changes the reference while changing an unbound field has no effect", () => {
  const a = read(card(chart(310,"PRIVATE")));
  const b = read(card(chart(190,"PRIVATE")));
  assert.notEqual(a.text,b.text);
  assert.deepEqual(a,read(card(chart(310,"UNUSED"))));
  assert.deepEqual(JSON.parse(a.text).data[0], [{ site: "A", ms: 310, run: 1 }, { site: "B", ms: 0, run: 2 }]);
  assert.doesNotMatch(a.text,/hidden|PRIVATE/);
  const bad = { tag: "chart", chart_spec: { data: { values: [{ token: "PRIVATE" }] } } };
  for (const item of [bad, { tag: "img_combination", img_list: [{}] },
    { tag: "chart", chart_spec: { ...chart(310).chart_spec, transform: [{ type: "filter" }] } }]) {
    const partial = read(card(md("保留"),item));
    assert.equal(partial.partial,true);
    assert.doesNotMatch(partial.text,/PRIVATE|310/);
  }
});

test("W02 only visible Markdown images are resources, with code, paths, URLs and plain text kept literal", () => {
  const body = ["前 ![曲线](img_a) ![图](img_b) ![重复](img_a) 后",
    "`![样例](img_in_code)` \\![转义](img_escape) ![链接](https://example.org/img_external)",
    "~~~md", "![示例](img_example)", "~~~", "文档 C:\\data\\demo.pdf"].join("\r\n");
  const sample = card(md(body), { tag: "plain_text", content: "![原文](img_literal)" });
  assert.deepEqual(extract(sample).imageKeys,["img_a","img_b"]);
  const { text }=read(sample);
  assert.match(text,/前 \[卡片图片 1：曲线\] \[卡片图片 2：图\] \[卡片图片 1：重复\] 后/);
  assert.ok(text.includes(body.slice(body.indexOf("\r\n"))));
  assert.match(text,/img_literal/);
  assert.equal(extract(card(md("![图片](img_only)"))).imageOnly,true);
  const flat='<card title="测试">\n![样例](img_literal)\n(img_key:img_quoted)\n`<img key="img_skip"/>`\n🖼️ 图(img_key:img_real)\n</card>';
  assert.deepEqual(extract(flat).imageKeys,["img_real"]);
});

test("W02 grouped images obey preview budgets without imposing them on a verified owner", () => {
  const keys = Array.from({ length: 100 },(_,i)=>"img_"+i);
  const source = card(...Array.from({length:25},(_,i)=>({ tag:"img_combination",
    img_list: keys.slice(i*4, i*4+4).map(img_key=>({img_key})) })));
  assert.deepEqual(extractCardContent(source).imageKeys,keys.slice(0,24));
  assert.equal(extractCardContent(source).truncated,true);
  assert.equal(extractCardContent(source,{maxNodes:8}).truncated,true);
  assert.deepEqual(extract(source).imageKeys,keys);
  assert.equal(extract(source).imageOnly,true);
});

test("W02 direct mget requests the visible card and never fuses stale text with edited or recalled resources", async () => {
  const original = JSON.stringify(card(md("原文"),image("img_a")));
  const flat = '<card title="标题">预览</card>';
  let item, reads = 0;
  const client = createLarkClient({directApi:{async request(route) {
    const url = new URL(route,"https://invalid.test");
    assert.equal(url.searchParams.get("card_msg_content_type"),"user_card_content");
    assert.equal(url.searchParams.get("message_ids"),event.message_id);
    reads++;
    return { code:0, stdout:JSON.stringify({code:0,data:{items:[{...event, msg_type:"interactive", ...item}]}}) };
  }}});
  const manager = createAttachmentManager({ CONFIG:{},runLark:client.runLark,log:()=>{} });
  const resolve = async (initial, latest, other={}) => {
    item = {body:{content:latest},...other};
    return manager.enrichEvent({...event, content:initial});
  };
  assert.equal((await resolve(flat,original)).content,original);
  assert.equal((await resolve(original,flat)).content,original);
  assert.equal((await resolve(original,flat,{edited:true})).content,flat);
  assert.equal((await resolve(original,undefined,{updated:true})).content,"");
  assert.equal((await resolve(original,"/stop",{msg_type:"text"})).sourceMismatch,true);
  assert.equal((await resolve(original,original,{sender:{id:"ou_wrong"}})).sourceMismatch,true);
  assert.equal((await resolve(original,original,{deleted:true})).recalled,true);
  assert.equal(reads,7);
});

test("W02 legacy panels require matching layout, third-party panels and ordinary examples survive", () => {
  const steps = {tag:"collapsible_panel",header:{title:{content:"13 个步骤已完成"}},elements:[md("工具明细")]};
  const panel = {tag:"collapsible_panel",header:{title:{content:"研究数据"}},elements:[md("独立结论")]};
  const source = {tag:"collapsible_panel",header:{title:{content:"查看可复制的 LaTeX 源码"}},elements:[md("公式副本")]};
  const legacy = { ...card({...md("旧回执"),text_size:"notation"}, md("引用 13 个步骤已完成"),image("img_f"),
    panel,steps,source,{...md("当前窗口 35%"),text_size:"notation"}),header:{title:{content:"Antigravity 已完成"}} };
  const ref = read(legacy).text;
  assert.match(ref,/引用 13 个步骤已完成/);
  assert.match(ref,/独立结论/);
  assert.doesNotMatch(ref,/工具明细|公式副本|旧回执|当前窗口/);
  assert.match(read(card(steps)).text,/工具明细/);
  assert.equal(read(resultCard("临时插问","原回复",event,"123",true,"旧回执")).text,"原回复");
  assert.equal(read(planCard(event,{id:"test",text:"原计划",files:[]})).text,"原计划");
});

test("H85-03 missing image can be removed without losing the body, a late recall invalidates the reference", async () => {
  const form = { kind:"steer" };
  let recalled=false;
  const materials = createSideMaterials({ CONFIG:{},isOwnerDm:()=>true,isMessageRecalled:()=>recalled,
    downloadAllAttachments:async()=>{throw new Error("missing");} },Date.now);
  const source = {...event,content:card(md("原文"),image("img_1"))};
  await materials.stage(source,form,async()=>source,assert.fail)();
  const rows = materials.rows(form);
  assert.deepEqual(rows.map(r=>r.state),["ready","failed"]);
  assert.ok(materials.problem(form));
  assert.ok(materials.drop(form,rows[1].id));
  assert.equal(materials.problem(form),"");
  const references=materials.references(form);
  const [ref]=cardReferenceTexts(references,[{messageId:"om_another",fileKey:"img_1"}]);
  assert.deepEqual(JSON.parse(ref).imageAttachments,[null]);
  recalled=true;
  assert.equal(materials.rows(form)[0].state,"recalled");
  assert.throws(()=>cardReferenceTexts(references,[]),{code:"SIDE_INPUT"});
});

function rendererFixture(budget = 28000) {
  const renderer = createRunCardRenderer({ CONFIG: { engine:"codex", maxCardJsonBytes:budget },
    isOwnerDm:()=>true, log:()=>{}, effectiveSessionSettings:()=>({}), resultTextFromState:()=>"",
    codexModelLabel:()=>"", formatDuration:()=>"", formatTime:()=>"", formatNumber:String });
  const state = renderer.createRunState({id:"session"},event,"原要求");
  state.terminal="done";
  state.inputStage="accepted";
  state.meta.selection="PRIVATE_SELECTION";
  state.formulaSources=["PRIVATE_COPY"];
  return { renderer, state };
}

test("W02 100 image/text pairs stay adjacent across deterministic pages, only chosen pages are received", async () => {
  const {renderer,state}=rendererFixture();
  const labels=Array.from({length:100},(_,i)=>"CAPTION_"+i+"_"+("数据 🧭 ".repeat(125)));
  state.blocks=labels.flatMap((content,i)=>[{kind:"text",content},{kind:"formula_image",imgKey:"img_"+i}]);
  const first=renderer.renderRunCard(state);
  const pages=[first,...state.cardOverflowPages];
  assert.ok(pages.length>1);
  assert.equal(state.cardOverflowText,"");
  const seen=[];
  for(const [index,page] of pages.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(page))<=28000);
    const items=page.body.elements.filter(el=>/^cfb_reply_\d+$/.test(el.element_id));
    const reference=read(page);
    assert.equal(reference.page,(index+1)+"/"+pages.length);
    assert.doesNotMatch(reference.text,/PRIVATE_|当前窗口|转发时|上次压缩|未观察到压缩/);
    assert.ok(reference.text.isWellFormed());
    assert.equal(items.length%2,0);
    for(let i=0;i<items.length;i+=2){
      assert.equal(items[i].content.trim(),labels[seen.length].trim());
      assert.equal(items[i+1].img_key,"img_"+seen.length);
      seen.push(items[i+1].img_key);
    }
  }
  assert.equal(seen.length,100);
  assert.deepEqual(pages.flatMap(p=>extract(p).imageKeys),seen);
  assert.doesNotMatch(read(first).text,/CAPTION_99_/);
  const sent=[];
  const client=createLarkClient({idempotencyKey,directApi:{request:async(url,{body})=>{
    assert.equal(body.receive_id,event.chat_id);
    assert.equal(body.msg_type,"interactive");
    sent.push(body);
    return {code:0,stdout:JSON.stringify(sent.length%2
      ? {code:0,data:{message_id:"om_result"+sent.length}} : {ok:true,message_id:"om_result"+sent.length})};
  }}});
  await client.sendReplyPages(event.chat_id,state.cardOverflowPages,event.message_id);
  assert.equal(sent.length,pages.length-1);
  assert.equal(new Set(sent.map(b=>b.uuid)).size,sent.length);
  assert.deepEqual(sent.map(b=>JSON.parse(b.content)),pages.slice(1));
  state.blocks=[{kind:"text",content:"短回复"}];
  assert.equal(read(renderer.renderRunCard(state)).text,"短回复");
  assert.deepEqual(state.cardOverflowPages,[]);
});

test("W02 missing continuation receipt stops subsequent sends, and late rendering cannot replace committed text with more pages",async()=>{
  let sends=0;
  const client=createLarkClient({idempotencyKey,directApi:{request:async()=>{sends++;return {code:0,stdout:'{"code":0}'};}}});
  await assert.rejects(client.sendReplyPages("oc_test",[card(image("img_1")),card(image("img_2"))],"om_target"),
    {code:"FEISHU_DELIVERY_UNKNOWN"});
  assert.equal(sends,1);
  const denied=createLarkClient({idempotencyKey,directApi:{request:async()=>{sends++;return {code:0,stdout:'{"ok":false}'};}}});
  await assert.rejects(denied.sendReplyPages("oc_test",[card(image("img_1")),card(image("img_2"))],"om_target"),/拒绝第 2 段/);
  assert.equal(sends,2);
  const {renderer,state}=rendererFixture(4096);
  state.blocks=[{kind:"text",content:"公式原文"}];
  const rendered=Array.from({length:50},(_,i)=>({kind:"formula_image",imgKey:"img_"+i}));
  const flushed=[];
  const channel={closed:false,flush:async view=>{flushed.push(view);return true;},close(){this.closed=true;}};
  assert.equal(await deliverTerminalCard({state,card:channel,messageId:"om_target",log:()=>{},renderRunCard:renderer.renderRunCard,
    formulaImageService:{hasPlannedFormulas:()=>true,enrichBlocks:async()=>({blocks:rendered,sources:[],stats:{rendered:50}})}}),true);
  await state.formulaRenderPromise;
  assert.equal(flushed.length,1);
  assert.equal(read(flushed[0]).text,"公式原文");
  assert.equal(channel.closed,true);
});
