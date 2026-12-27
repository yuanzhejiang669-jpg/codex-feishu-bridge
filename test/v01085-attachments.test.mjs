import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createAttachmentIntake, isAttachmentOnlyEvent } from "../src/attachments/intake.mjs";
import { createSideMaterials } from "../src/commands/side-materials.mjs";
import { parseEventCommand, prepareCardEvent } from "../src/feishu/card-content.mjs";

// Same six received messages as rendered by lark-cli 1.0.101 and returned
// by the raw message API. IDs, text, names and dimensions are substituted.
const pairs = JSON.parse(fs.readFileSync(new URL("./fixtures/feishu-post-v01085.json", import.meta.url)));
const actor = { chat_id: "oc_test", chat_type: "p2p", sender_id: "ou_test", message_id: "om_test" };
const asEvent = (content, message_type = "post") => ({ ...actor, message_type, content });
const reader = createAttachmentManager({ CONFIG: { engine: "codex" } });
const side = createSideMaterials({ ...reader, CONFIG: {} }, Date.now);
function expectParts(content, text, images, files, type = "post") {
  const event = asEvent(content, type);
  assert.equal(reader.userTextFromContent(content, type), text);
  assert.deepEqual(reader.imageKeysFromContent(content, type), images);
  assert.deepEqual(reader.fileEntriesFromContent(content, type).map(f => f.fileKey), files);
  const present = images.length + files.length > 0;
  assert.equal(side.hasFile(event), present);
  assert.equal(isAttachmentOnlyEvent(event, reader), present && !text.trim());
}

test("H85-01 paired CLI and raw Feishu messages have identical resources, text, and wait decisions", async () => {
  const expected = [
    ["", [], ["file_v3_demo_1", "file_v3_demo_2", "file_v3_demo_3"]],
    ["", [], ["file_v3_demo_4"]], ["", ["img_v3_demo_5"], []],
    ["示例问题", ["img_v3_demo_6"], []], ["", ["img_v3_demo_7"], []],
    ["", ["img_v3_demo_8", "img_v3_demo_9"], []],
  ];
  assert.equal(pairs.length, expected.length);
  for (const [i, { cli, direct }] of pairs.entries()) {
    const inbound = { ...asEvent(cli.content, cli.msg_type), message_id: cli.message_id };
    for (const data of [{ messages: [cli] }, { items: [direct] }]) {
      const lookup = createAttachmentManager({ CONFIG: {}, runLark: async args => {
        assert.equal(args[1], "+messages-mget");
        return { code: 0, stdout: JSON.stringify({ ok: true, data }) };
      } });
      const event = await lookup.enrichEvent(inbound);
      assert.equal(event.message_id, cli.message_id);
      expectParts(event.content, ...expected[i], cli.msg_type);
    }
    expectParts(JSON.parse(direct.body.content), ...expected[i], cli.msg_type);
    expectParts(cli.content, ...expected[i], cli.msg_type);
  }
});

test("H85-01 inline markdown/labels/XML, rich md, locale files, single v2, covers and native media", () => {
  const body = '/btw \t提问![图 1](img_a)<file name="a &amp; b.pdf" key="file_a"/>[Image: img_b]文字' +
    '<audio duration="3400" file_key="file_voice"/><video key="file_clip" cover_image_key="img_cover"/>[File: file_b][Audio: file_next][Video: file_movie]  ';
  const files = ["file_a", "file_voice", "file_clip", "file_b", "file_next", "file_movie"];
  for (const content of [body, JSON.stringify({content: body}), {post:{zh_cn:{content:[[{tag:"md",text:body}]]}}}]) {
    expectParts(content, "/btw \t提问文字  ", ["img_a","img_b"], files);
    const entries = reader.fileEntriesFromContent(content,"post");
    assert.equal(entries[0].fileName, "a & b.pdf");
    assert.equal(entries[1].duration,"3s");
    assert.equal(entries[2].coverImageKey,"img_cover");
    assert.equal(parseEventCommand(asEvent(content), reader.parseCommand).rest, "\t提问文字  ");
  }
  const post = {post: {
    zh_cn: {content: [[{tag:"file",file_key:"file_old"}]], content_v2: [
      [{tag:"img",image_key:"img_one"},{tag:"md",text:"![alt](img_two)![same](img_one)"}],
      [{tag:"media",file_key:"file_video",image_key:"img_cover"},{tag:"audio",file_key:"file_audio"}],
      [{tag:"file",fileKey:"file_doc",text:"甲.docx",fileName:"甲.docx"}],
      [{tag:"text",text:"  核对\r\n    end\n"}],
    ]},
    en_us: {content:[[{tag:"img",image_key:"img_other"}]]},
    files:[{file_key:"file_doc",file_name:"甲.docx"},{file_key:"file_pdf",file_name:"乙.pdf"}],
  }};
  expectParts(post,"  核对\r\n    end\n",["img_one","img_two"],["file_video","file_audio","file_doc","file_pdf"]);
  expectParts('[Image: img_a]  文字  ', "  文字  ", ["img_a"], [], "image");
  expectParts('<video key="file_vid" cover_image_key="img_cover"/>看这个', "看这个", [], ["file_vid"], "media");
  expectParts('[Audio: file_voice]', "", [], ["file_voice"], "audio");
  expectParts('<file key="file_voice" name="访谈.opus"/>', "", [], ["file_voice"], "file");
});

test("H85-01 literal syntax, code fences and user whitespace remain byte-exact", () => {
  const q = "  token: ![example](https://example.com/img_x)\r\n\t\x60![literal](img_quoted)\x60 \\![x](img_escape) \r\n";
  const fenced = "\x60\x60\x60\x60md\r\n![Image](img_no) <file key='file_no'/>\r\n\x60\x60\x60\r\n[File: file_no]\r\n\x60\x60\x60\x60\r\n~~~\n[Audio: file_none]\n~~~";
  const real = "![Image](img_yes)<file key='file_yes'/>";
  expectParts(q+fenced+"\n"+real, q+fenced, ["img_yes"],["file_yes"]);
  expectParts({content: [...fenced.split(/\r?\n/).map(text=>[{tag:"md",text}]),[{tag:"md",text:real}]]},
    fenced.replace(/\r\n/g,"\n"),["img_yes"],["file_yes"]);
  for (const text of [q+fenced+real,real,"[Rich text message]"," \n\t ","<file key=\"file_1\"/>"]) {
    expectParts({content:[[{tag:"text",text}]]},text,[],[]);
    expectParts({content:[[{tag:"code_block",text}]]},text,[],[]);
    expectParts(text,text,[],[],"text");
  }
  const literal = "[Rich text message]";
  expectParts({content:[[{tag:"text",text:literal}]], files:[{file_key:"file_ok"}]},literal,[],["file_ok"]);
  expectParts(literal+"\n说明\n<file key='file_ok'/>",literal+"\n说明",[],["file_ok"]);
  expectParts(" \t   \r\n  "," \t   \r\n  ",[],[]);
  for(let count=2;count<=12;count++){
    const ids=Array.from({length:count},(_,i)=>"file_"+i);
    const content=ids.map((file_key,i)=>[{tag:"file",file_key,file_name:"同名.pdf"},{tag:"text",text:i%2?"":" \t"}]);
    expectParts({content},content.map(row=>row[1].text).join("\n"),[],ids);
    expectParts(ids.map(key=>"<file key='"+key+"'/>").join(" \t"),"",[],ids);
  }
});

function setup(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"cfb85-post-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const calls=[], messages=[], pendingAttachmentStore=createPendingAttachmentStore();
  const runtime={CONFIG:{workspace,attachmentRelDir:"uploads",maxFileAttachmentBytes:1e6,engine:"codex"},log(){},
    safeFilePart:s=>s,pendingAttachmentStore,sendText:async(_,text)=>messages.push(text),
    runLark:async args=>{
      const key=args[args.indexOf("--file-key")+1], output=args[args.indexOf("--output")+1];
      calls.push(key);
      if(key==="file_fail")throw Error("test failure");
      if(key==="file_bug")return null; // exception outside runLark, after await
      const dest=path.join(workspace,output);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,key);
      return {code:0,stdout:'{"ok":true}'};
    }};
  Object.assign(runtime,createAttachmentManager(runtime));
  return {runtime,workspace,calls,messages};
}

test("H85-02 mixed order, partial batch, repeated keys and independent downloads",async t=>{
  const {runtime,calls}=setup(t);
  const event=asEvent("![1](img_first)<file key='file_a' name='中文.pdf'/><video key='file_movie' cover_image_key='img_cover'/>" +
    "![2](img_second)[Audio: file_voice]![again](img_second)<file key='file_bug'/><file key='file_fail'/>[File: file_last]");
  const files=await runtime.downloadAllAttachments(event);
  assert.deepEqual(files.map(x=>x.fileKey),["img_first","file_a","file_movie","img_second","file_voice","file_last"]);
  assert.deepEqual(event.attachmentFailures.map(e=>e.fileKey).sort(),["file_bug","file_fail"]);
  assert.equal(calls.length,8);
  assert.ok(!calls.includes("img_cover"));
  const materials=createSideMaterials(runtime,Date.now);
  event.attachments=files;
  assert.equal(await materials.beforeMessage(event),false);
  assert.deepEqual(runtime.pendingAttachmentStore.cleanup(event.chat_id).map(f=>f.fileKey),files.map(f=>f.fileKey));
});

test("H85-02 re-fetch can turn a pending upload into a real message exactly once, without consuming whitespace",async t=>{
  const {runtime}=setup(t);
  const seen=new Set(),received=[];
  const intake=createAttachmentIntake({...runtime,ackDebounceMs:5000,
    rememberEvent:id=>{const old=seen.has(id);seen.add(id);return old},
    enrichEvent:async e=>({...e,content:JSON.stringify({content:[[{tag:"img",image_key:"img_a"},{tag:"text",text:e.message_id==="om_1"?" \t\n":" 原问题 "}]]})}),
    onTextFallback:async e=>{assert.equal(e._alreadyRemembered,true);received.push(reader.userTextFromContent(e.content,"post"))}});
  t.after(()=>intake.dispose());
  for(const message_id of ["om_1","om_2","om_2"])await intake.ingestAttachmentEvent({...asEvent("![Image](img_a)"),message_id});
  assert.deepEqual(received,[" 原问题 "]);
  assert.equal(runtime.pendingAttachmentStore.cleanup(actor.chat_id).length,1);
});

test("H85-03 an image-only forwarded card stages only real image elements and cannot run an embedded command",async t=>{
  const {runtime,calls}=setup(t);
  const raw=asEvent(JSON.stringify({header:{title:{tag:"plain_text",content:"/delete all"}},body:{elements:[
    {tag:"img",img_key:"img_photo"},{tag:"button",value:{tag:"img",img_key:"img_hidden"}}]}}),"interactive");
  const prepared=prepareCardEvent(raw);
  assert.equal(parseEventCommand(raw,reader.parseCommand),null);
  assert.ok(isAttachmentOnlyEvent(raw,reader));
  assert.ok(isAttachmentOnlyEvent(prepared,reader));
  await runtime.downloadAllAttachments(raw);
  assert.deepEqual(calls,["img_photo"]);
});

test("H85-01 CLI fallbacks, empty v2 paragraphs and file previews cannot manufacture a prompt or an image", () => {
  for (const [type,label] of [["image","[Image]"],["file","[File]"],["audio","[Voice: 4s]"],["media","[Video]"]]) {
    assert.equal(isAttachmentOnlyEvent(asEvent(label,type),reader),true);
    assert.equal(reader.userTextFromContent(label,"text"),label);
  }
  const doc={tag:"file",file_key:"file_document",file_name:"报价.pdf",image_key:"img_preview"};
  const content={content_v2:[[]],content:[[doc,{tag:"md",text:"[Media: file_video]中文"}]]};
  expectParts(content,"中文",[],["file_document","file_video"]);
  assert.deepEqual(reader.fileEntriesFromContent(content,"post").map(x=>x.sourceKind),["file","media"]);
});

test("H85-02 clearing or switching while downloading does not rebind the original files",async t=>{
  const {runtime,messages}=setup(t);
  let scope="original";
  const store=createPendingAttachmentStore({sessionForChat:()=>scope});
  const intake=createAttachmentIntake({...runtime,pendingAttachmentStore:store,isMessageRecalled:id=>id==="om_recalled"});
  t.after(()=>intake.dispose());
  const e={...asEvent("  ","text"),enqueueSeq:3};
  const files=await runtime.downloadAllAttachments(asEvent("[File: file_snapshot]"));
  store.add(e.chat_id,files);
  assert.equal(await intake.canConsume(e," \t\n",scope),false);
  assert.equal(await intake.canConsume({...e,message_id:"om_recalled"},"question",scope),false);
  scope="next";
  assert.equal(await intake.canConsume(e,"question","original"),false);
  assert.equal(store.cleanup(e.chat_id).length,0);
  scope="original";
  assert.equal(await intake.canConsume(e,"  question  ",scope),true);
  assert.equal(store.cleanup(e.chat_id).length,1);
  assert.equal(messages.length,2);
});

test("H85-01 attachment layout rows cannot swallow a slash command in the next paragraph", () => {
  const text = "/btw   \t逐字保留\n  ";
  for (const sep of ["", "  ", "\t", "\r\n"]) {
    const content = { content: [
      [{tag:"img",image_key:"img_inserted"},{tag:"text",text:sep}],
      [{tag:"file",file_key:"file_inserted"},{tag:"text",text:sep}],
      [{tag:"text",text}],
    ]};
    expectParts(content,text,["img_inserted"],["file_inserted"]);
    const cmd = parseEventCommand(asEvent(content),reader.parseCommand);
    assert.equal(cmd.name,"/btw");
    assert.equal(cmd.rest,text.slice(5));
    content.content[2][0].text = "   /help";
    assert.equal(parseEventCommand(asEvent(content),reader.parseCommand),null);
  }
});

test("H85-01 captions strip only their own repeated resource, and leading resource gaps do not hide commands", () => {
  expectParts({ content: [[{tag:"img", image_key:"img_a", text:"![Image](img_a)请读图"}]] }, "请读图", ["img_a"], []);
  expectParts({ image_key:"img_only", text:"[Image: img_only]" }, "", ["img_only"], []);
  expectParts({ file_key:"file_a", text:'<file key="file_a"/>请核对' }, "请核对", [], ["file_a"]);
  expectParts({ file_key:"file_a", text:'<file key="file_b"/>示例' }, '<file key="file_b"/>示例', [], ["file_a"]);
  const markers = "![A](img_a) \t <file key='file_b'/> [Image: img_c]";
  const command = parseEventCommand(asEvent(markers+"/btw   请比较"),reader.parseCommand);
  assert.equal(command.name,"/btw");
  assert.equal(command.rest,"  请比较");
  expectParts(markers+"   请比较","   请比较",["img_a","img_c"],["file_b"]);
  assert.equal(parseEventCommand(asEvent("   "+markers+"/help"),reader.parseCommand),null);
});

test("H85-03 forwarded image tags preserve their display order without passing resource IDs to the prompt", () => {
  const card=asEvent('<card title="材料">\n示例\n<img key="img_first"/>\n🖼️ 第二张(img_key:img_second)\n</card>',"interactive");
  const prepared=prepareCardEvent(card);
  assert.deepEqual(prepared.cardImageKeys,["img_first","img_second"]);
  assert.doesNotMatch(JSON.parse(prepared.content).text,/img_first|img_second/);
  assert.match(JSON.parse(prepared.content).text,/示例/);
});

test("H85-03 a picture preview with a richer lookup returns to its original queue position exactly once",async t=>{
  const {runtime,calls}=setup(t);
  const seen=new Set(), received=[];
  const original={body:{elements:[{tag:"img",img_key:"img_a"}]}};
  const fresh={text:"",body:{elements:[{tag:"markdown",content:"实际正文"},{tag:"img",img_key:"img_a"}]}};
  const intake=createAttachmentIntake({...runtime,
    rememberEvent:key=>{if(seen.has(key))return true;seen.add(key);return false;},
    enrichEvent:async e=>({...e,content:JSON.stringify(fresh)}),
    onTextFallback:e=>{assert.equal(e._alreadyRemembered,true);received.push(JSON.parse(e.content));}});
  t.after(()=>intake.dispose());
  const e=asEvent(JSON.stringify(original),"interactive");
  assert.equal(intake.isAttachmentOnlyEvent(e),true);
  await intake.ingestAttachmentEvent(e);
  await intake.ingestAttachmentEvent(e);
  assert.deepEqual(received,[fresh]);
  assert.equal(calls.length,0);
});

test("H85-02 a conflicting lookup cannot change the sender, chat or message of an upload",async t=>{
  const {runtime,calls,messages}=setup(t);
  for (const mismatch of [{message_id:"om_wrong"},{chat_id:"oc_wrong"},{sender:{id:"ou_wrong"}}]) {
    const m=createAttachmentManager({...runtime,runLark:async()=>({code:0,stdout:JSON.stringify({data:{items:[{
      msg_type:"post",body:{content:"![Image](img_wrong)"},...mismatch,
    }]}})})});
    const intake=createAttachmentIntake({...runtime,enrichEvent:m.enrichEvent});
    const e=asEvent("![Image](img_test)");
    await intake.ingestAttachmentEvent(e);
    assert.match(messages.at(-1),/来源/);
    assert.equal(calls.length,0);
    assert.deepEqual(runtime.pendingAttachmentStore.cleanup(actor.chat_id),[]);
    intake.dispose();
  }
});
