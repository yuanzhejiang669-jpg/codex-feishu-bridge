import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { pdf, workbook } from "./fixtures/native-documents.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createAttachmentIntake } from "../src/attachments/intake.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { parseEventCommand, prepareCardEvent } from "../src/feishu/card-content.mjs";
import { canSkipMessageEnrich } from "../src/feishu/message-enrich.mjs";
import { chatIdOf, deliveryKey, messageIdOf, eventIdOf } from "../src/feishu/events.mjs";
import { createCardActionHandler } from "../src/feishu/card-actions.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { createClaudeBridge, claudeContent } from "../src/claude/bridge-runner.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";
import { antigravityContent } from "../src/antigravity/acp-client.mjs";

const owner = { chat_id: "oc_owner", chat_type: "p2p", sender_id: "ou_owner", sender_union_id: "on_owner" };
const chat = owner.chat_id;
const image = fs.readFileSync(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const main = fs.readFileSync(new URL("../codex-feishu-bridge.mjs", import.meta.url), "utf8");
// Like H69-03, run the ordinary handler itself through attachment admission;
// stop at the first call to live session sync, before an engine can start.
const start = main.indexOf("async function handleEvent(rawEvent");
const end = main.indexOf("  async function reportPreflightFailure(", start);
assert.ok(start >= 0 && end > start);
const handler = new vm.Script("(" + main.slice(start,end) + "capture(userContent, event.attachments, null, event.cardReferences); })");
const question = "  请核对✓\r\n    token: example\n\t末尾  ";
const keys = ["img_v3_a", "file_pdf", "file_docx", "file_xlsx", "file_pptx", "file_txt",
  "file_js", "file_audio", "file_video", "img_v3_b", "file_scan", "file_extra"];
const marks = ["![Image](img_v3_a)", '<file key="file_pdf" name="中文.pdf"/>',
  '<file key="file_docx" name="说明.docx"/>', '<file key="file_xlsx" name="汇总.xlsx"/>',
  '<file key="file_pptx" name="幻灯.pptx"/>', '<file key="file_txt" name="配置.txt"/>',
  '<file key="file_js" name="src.js"/>', '<audio key="file_audio" duration="2s"/>',
  '<video key="file_video" name="短片.mp4" cover_image_key="img_cover"/>',
  "![照片](img_v3_b)", '<file key="file_scan" name="扫描.pdf"/>', "[File: file_extra]"];
const types = ["image","file","file","file","file","file","file","audio","video","image","file","file"];
const forms = { btw: "ask_btw", follow: "follow_btw", plan: "ask_plan", adjust: "plan_edit", goal: "ask_goal", steer: "ask_steer" };
const commands = { btw: "/btw ", follow: "/side ", plan: "/plan ", adjust: "/plan adjust ",
  goal: "/goal ", steer: "/steer ", cron: "/cron add 每30分钟 ", ordinary: "" };

function fixture(t, engine, { nativeFiles, promptCapabilities, retainBranch = false } = {}) {
  // Positive image cases model the installed ACP initialize response.
  if (engine === "antigravity") promptCapabilities = { image: true, ...promptCapabilities };
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cfb85-modes-"));
  const session = { id:"s85", engine, messages: [] };
  const state = { sessions:[session], current:session.id };
  const store = createPendingAttachmentStore({ sessionForChat:()=>session.id });
  const cards=[], sent=[], calls=[], downloads=[], errors=[], records=new Map(), recalled=new Set();
  const rawByContent=new Map();
  const cfg = { workspace, stateDir:workspace, attachmentRelDir:"uploads", maxFileAttachmentBytes:5e6, engine,
    ownerOpenId:owner.sender_id, ownerUnionId:owner.sender_union_id, features:{cardButtons:true, cronJobs:true} };
  const send = async (_,text)=>{ sent.push(text); };
  let seq=0, ask=false, answerToken, steerFiles;
  const nativeAnswers = [];
  const next=()=>"om_test_"+ ++seq;
  const rt = {
    CONFIG:cfg,activeCodexJobs:new Map(),activeGoalRuns:new Map(),getSession:()=>session,
    activeChildren:new Set(), getChatState:()=>state,sessions:{chats:{[chat]:state}},recordChatScope:()=>({}),
    isOwnerDm:(c,e)=>c===chat && e.sender_id===owner.sender_id && e.chat_type==="p2p", effectiveSessionSettings:()=>({model:"local"}),
    isMessageRecalled:id=>recalled.has(id),pendingAttachmentStore:store,attachmentDir:path.join(workspace,cfg.attachmentRelDir),
    log:(level,name,fields)=>{ if(level==="ERROR" || name==="task reply handling failed") errors.push(name+" "+fields?.error); },
    sendText:send,sendMarkdown:send,safeFilePart:s=>s,saveSessions(){},appendHistory(){},
    syncChatSessionsWithCodex:async()=>{},activeGoalRunForChat:()=>null,refreshGoalRunForNativeState:async()=>null,
    startGoalRun:async (_,e,s,patch)=>{ capture(patch.objective,e.attachments,null,e.cardReferences); return {goal:patch}; },
    larkJsonWithData:async (args,data)=>{
      const id=args[1]==="PATCH"?args[2].split("/").at(-1):next();
      if (data.msg_type!=="text") cards.push({id,card:JSON.parse(data.content)});
      return {code:0,data:{message_id:id,chat_id:chat}};
    },
    async runLark(args) {
      const get=k=>args[args.indexOf(k)+1];
      if (args[1]==="+messages-mget") {
        const message_id=get("--message-ids"), e=records.get(message_id);
        assert.ok(e);
        if(rawByContent.has(e.content)) {
          const item={message_id,chat_id:chat,sender:{id:owner.sender_id},msg_type:e.message_type,
            deleted:recalled.has(message_id),body:{content:rawByContent.get(e.content)}};
          return {code:0,stdout:JSON.stringify({code:0,data:{items:[item]}})};
        }
        return {code:0, stdout:JSON.stringify({ok:true,data:{messages:[{message_id,chat_id:chat,deleted:recalled.has(message_id),
          sender:{id:owner.sender_id},msg_type:e.message_type,content:e.content}]}})};
      }
      assert.equal(args[1],"+messages-resources-download");
      const key=get("--file-key");
      downloads.push(key);
      if(key==="img_v3_a")await delay(4);
      if(key==="file_broken")return {code:1, stderr:"fixture missing"};
      const dest=path.join(workspace,get("--output"));
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,nativeFiles?.get(key) || (key.startsWith("img_")?image:Buffer.from("fixture "+key)));
      return {code:0, stdout:JSON.stringify({ok:true,data:{saved_path:dest}})};
    },
  };
  Object.assign(rt,createAttachmentManager(rt));
  const protocol=createAppServerProtocol({...rt,config:cfg,applySessionTurnOverrides:p=>p});
  function capture(text,files,wire,cardReferences) {
    const blocks=wire || (engine==="codex"?protocol.inputItems({attachments:files,cardReferences},text,{audio:promptCapabilities?.audio}):
      engine==="claude"?claudeContent(text,files,{cardReferences}):antigravityContent(text,files,{promptCapabilities,cardReferences}));
    calls.push({text,files,blocks});
  }
  const bridgeArgs={...rt,config:cfg,activeJobs:rt.activeCodexJobs,pendingAttachments:store,
    userText:rt.userTextFromContent,interactionFeatures:()=>rt.interactionFeatures};
  const bridge=engine==="claude"?createClaudeBridge(bridgeArgs):engine==="antigravity"?createAntigravityBridge(bridgeArgs):null;
  if(bridge)rt[engine+"Bridge"]=bridge;
  (bridge||rt).askSide=async (_,opts)=>{
    if (ask) {
      ask = false;
      const choice = await opts.onQuestion([{ id: "check", question: "如何核对？", options: [{ label: "分组" }, { label: "逐项" }] }]);
      assert.ok(choice.check.answers[0].trim());
      nativeAnswers.push(choice.check.answers[0]);
      return "待补充附件的草案";
    }
    if (retainBranch && opts.kind==="btw") opts.onContinuation({ close() {} });
    capture(opts.prompt,opts.attachments,null,opts.cardReferences);
    return "已核对";
  };
  rt.appServerSteerParams=protocol.steerParams;
  rt.attachmentIntake=createAttachmentIntake({...rt,ackDebounceMs:60000});
  mockPlanRunner(rt);
  const interaction=rt.interactionFeatures=createInteractionFeatures(rt);
  const tasks=interaction.tasks;
  rt.handleCronCommand=interaction.handleCronCommand;
  const verifySteer=tasks.beforeSteer;
  tasks.beforeSteer=async (e,files)=>{await verifySteer(e,files);steerFiles=e.attachments;};
  const router=createCommandRouter(rt);
  const ordinary=handler.runInNewContext({...rt,bridgeRuntime:rt,stats:{events:0,commands:0},prepareCardEvent,canSkipMessageEnrich,
    chatIdOf,messageIdOf,eventIdOf,deliveryKey,rememberEvent:()=>false,parseEventCommand,attachSenderUnionId:async e=>e,redactSecrets:v=>v,
    handleCommand:router.handleCommand,capture,rememberRecalledMessage(){},cleanupClearedDownloads(){}});
  const dispatcher=rt.eventDispatcher=createEventDispatcher({
    chatIdOf,messageIdOf,eventIdOf,log:rt.log,parseCommand:e=>parseEventCommand(e,rt.parseCommand),
    takeTaskInput:tasks.takeChatInput,isAttachmentOnlyEvent:rt.attachmentIntake.isAttachmentOnlyEvent,
    handleAttachmentOnlyEvent:rt.attachmentIntake.ingestAttachmentEvent,handleEvent:ordinary,isOutOfBandCommand:Boolean,
    handleOutOfBandCommand:async (e,c)=>{await rt.prepareCommandAttachments(e,c);await router.handleCommand(e,c);},
  });
  // No listeners, credentials, live API calls or scheduler start. Only
  // explicit, isolated /cron run dispatches a stored local fixture.
  t.after(async()=>{interaction.dispose();rt.attachmentIntake.dispose();await bridge?.close();fs.rmSync(workspace,{recursive:true,force:true});});
  const action=createCardActionHandler({isOwner:async ({openId})=>openId===owner.sender_id,
    handleTaskAction:tasks.handleCard,canRepeatTaskAction:tasks.canRepeatTaskAction});
  const cardEvent=id=>({action_tag:"button",chat_id:chat,operator_id:owner.sender_id,operator_union_id:owner.sender_union_id,
    event_id:"evt_"+next(),message_id:id});
  const button=(kind,index=0)=>{
    for(const {card,id} of [...cards].reverse()) {
      const controls=card.body.elements.flatMap(e=>e.columns||[]).flatMap(col=>col.elements||[]);
      const value=controls.map(row=>row.behaviors?.[0]?.value).filter(v=>v?.action===kind)[index];
      if(value)return {id,value};
    }
  };
  async function click(kind,index=0) {
    const target=button(kind,index);
    assert.ok(target,kind+" "+sent.join("|")+" "+errors.join("|"));
    await action({...cardEvent(target.id),action_value:target.value});
  }
  function formInput(){
    for(const {card,id} of [...cards].reverse()){
      const submit=card.body.elements.find(e=>e.tag==="form")?.elements.find(e=>e.tag==="button");
      if(submit)return {id,name:submit.name};
    }
  }
  async function fill(text) {
    const field=formInput();
    assert.ok(field,JSON.stringify(sent));
    await action({...cardEvent(field.id),action_name:field.name,form_value:{text}});
  }
  function emit(content,type="post") {
    const id=next();
    const e={...owner,message_type:type,content:typeof content==="string"?content:JSON.stringify(content),event_id:"evt_"+id,message_id:id};
    records.set(id,e);dispatcher.enqueue(e);return id;
  }
  async function until(ok) {
    for(let i=0;i<800&&!ok();i++){if(errors.length)break;await delay(2);}
    assert.deepEqual(errors,[]);
    assert.ok(ok(),"missing expected dispatch: "+sent.join("|"));
  }
  const idle=(count=0)=>until(()=>dispatcher.activeJobs===count && dispatcher.independentJobs===count && dispatcher.pendingCount===0);
  async function open(mode,slash=false) {
    if(mode==="steer"){
      const client={runtime:{agentCapabilities:{promptCapabilities}},steer:wire=>capture(wire[0].text,steerFiles,wire),request:async (method,p)=>{
        if(method==="model/list")return {data:[{id:"test-model",inputModalities:promptCapabilities?.audio?["text","audio"]:["text"]}]};
        assert.equal(method,"turn/steer");capture(p.input[0].text,steerFiles,p.input);return {turnId:"active"};}};
      rt.activeCodexJobs.set(chat,{model:"test-model",mode:engine==="codex"?"app-server":engine,client,messageId:"om_run",threadId:"tid",turnId:"active",sessionId:session.id});
    }
    if(mode==="answer"){
      ask=true;emit("/plan prior","text");
      await until(()=>!!formInput());
      answerToken=formInput().name.replace("cfb_task_","");
    } else if(mode==="adjust"||mode==="follow"){
      emit(mode==="adjust"?"/plan prior":"/btw prior","text");await idle();
      assert.equal(calls.length,1);
      calls.length=0;
    }
    if(!slash && forms[mode]){
      if(["adjust","follow"].includes(mode))await click(forms[mode]);
      else await tasks.handleCard({action:forms[mode],chatId:chat,chatType:"p2p",operatorOpenId:owner.sender_id,
        operatorUnionId:owner.sender_union_id,runMessageId:"om_run",eventId:"evt_"+next(),cardMessageId:"om_panel"});
      assert.ok(formInput(),mode+" did not open: "+sent.join("|"));
    }
  }
  async function finish(mode,slash) {
    await idle();
    if(mode==="goal"&&!slash) {
      assert.equal(calls.length,0);
      await click("goal_ok");await idle();
    }
    if(mode==="cron"){
      assert.equal(calls.length,0);
      const jobs=interaction.cronJobs.list(chat);
      assert.equal(jobs.length,1,sent.join("|"));
      emit("/cron run "+jobs[0].id,"text");await idle();
    }
  }
  function literal(mode, text) {
    if (mode !== "answer") return text;
    assert.equal(nativeAnswers.length, 1);
    assert.equal(text, "", "the later attachment turn must not repeat the answer");
    return nativeAnswers[0];
  }
  return {open,finish,emit,idle,until,fill,click,button,store,calls,downloads,recalled,cards,sent,errors,rawByContent,literal,
    hold:()=>dispatcher.reserveTurn({chat_id:chat,message_id:"om_run"}),
    independent:()=>until(()=>dispatcher.independentJobs===0),queued:()=>dispatcher.pendingCount,
    recall:id=>{recalled.add(id);tasks.attachmentRecalled(chat,id);},
    command:mode=>mode==="answer"?"/plan answer "+answerToken+" ":commands[mode]};
}

for(const engine of ["codex","claude","antigravity"]) {
  for(const mode of ["ordinary","btw","follow","plan","adjust","answer","goal","steer","cron"]) {
    test("H86-09 " + engine + " / " + mode + " preserves verified PDF, audio and video through selection", async t => {
      // These are protocol markers, not samples for a model quality test.
      const nativeFiles = new Map([["file_report", Buffer.from("%PDF-1.4\n%fixture\0")],
        ["file_voice", Buffer.from("OggS\0voice")], ["file_clip", Buffer.from("0000ftypisomclip")]]);
      const f = fixture(t, engine, { nativeFiles, promptCapabilities: { audio: true, embeddedContext: true } });
      await f.open(mode);
      f.emit('<file key="file_report" name="文档.bin"/><audio key="file_voice" name="录音.ogg"/>');
      await f.idle(mode === "answer" ? 1 : 0);
      assert.equal(f.calls.length, 0);
      f.emit((mode === "cron" ? f.command(mode) : "") + question + '<video key="file_clip" name="影像.mp4"/>');
      await f.finish(mode, false);
      assert.equal(f.calls.length, 1, f.sent.join("|"));
      const [{ text, files, blocks }] = f.calls;
      assert.ok(f.literal(mode,text).includes(question));
      assert.deepEqual(Array.from(files, file => fs.readFileSync(file.path)), [...nativeFiles.values()]);
      const raw = blocks.filter(b => ["audio", "resource", "document"].includes(b.type))
        .map(b => Buffer.from(b.source?.data || b.resource?.blob || b.data || b.url.split(",")[1], "base64"));
      assert.deepEqual(raw, engine === "codex" ? [nativeFiles.get("file_voice")] :
        [...nativeFiles.values()].slice(0, engine === "claude" ? 1 : 3));
      assert.equal(f.store.cleanup(chat).length, 0);
    });
    test("H89-02 " + engine + " / " + mode + " only the native adapter supplies document, reference or path", async t => {
      const sentinel = "SYNTHETIC_INPUT_89_7qTx";
      const nativeFiles = new Map([
        ["file_src", Buffer.from(sentinel + "_txt")],
        ["file_pdf", pdf("0 0 1 RG 4 w 30 100 m 245 260 l S", sentinel + "_pdf")],
        ["file_doc", workbook(sentinel + "_office")],
      ]);
      const f = fixture(t, engine, { nativeFiles, promptCapabilities: { embeddedContext: true } });
      await f.open(mode);
      f.emit('<file key="file_src" name="notes.txt"/><file key="file_pdf" name="图表.pdf"/><file key="file_doc" name="A.xlsx"/>');
      await f.idle(mode === "answer" ? 1 : 0);
      assert.equal(f.calls.length, 0);
      f.emit((mode === "cron" ? f.command(mode) : "") + question + "![Image](img_v3_a)");
      await f.finish(mode, false);
      assert.equal(f.calls.length, 1, f.sent.join("|"));
      const [{ text, files, blocks }] = f.calls;
      assert.ok(f.literal(mode,text).includes(question));
      assert.ok(!text.includes(sentinel));
      assert.equal(files.length, 4);
      assert.deepEqual(Array.from(files).slice(0, 3).map(f => fs.readFileSync(f.path)), [...nativeFiles.values()]);
      assert.equal(blocks.filter(x => ["image", "localImage"].includes(x.type)).length, 1);
      assert.ok(blocks.every(x => !x.text?.includes(sentinel)));
      const docs = blocks.filter(x => x.type === "document" || x.type === "resource");
      assert.deepEqual(docs.map(x => Buffer.from(x.source?.data || x.resource.blob, "base64")),
        engine === "codex" ? [] : [nativeFiles.get("file_pdf")]);
      if (engine === "antigravity") {
        assert.deepEqual(blocks.filter(x => x.type === "resource_link").map(x => fileURLToPath(x.uri)), [files[0].path, files[2].path]);
      } else {
        const body = blocks.filter(x => x.type === "text").map(x => x.text).join("\n");
        for (const file of files.slice(0, 3)) assert.ok(body.includes(file.path) || body.includes(JSON.stringify(file.path)));
      }
      assert.equal(f.store.cleanup(chat).length, 0);
    });

    test("H86-05 " + engine + " / " + mode + " passes the thirteenth inline image with the first twelve", async t => {
      const f = fixture(t, engine);
      await f.open(mode);
      const images = Array.from({ length: 13 }, (_, i) => "![Image](img_v3_native_" + i + ")");
      f.emit(images.slice(0, 12).join(" \t"));
      await f.idle(mode === "answer" ? 1 : 0);
      assert.equal(f.calls.length, 0);
      f.emit((mode === "cron" ? f.command(mode) : "") + question + images[12]);
      await f.finish(mode, false);
      assert.equal(f.calls.length, 1, f.sent.join("|"));
      assert.equal(f.downloads.length, 13);
      const [{ text, files, blocks }] = f.calls;
      assert.ok(f.literal(mode,text).includes(question));
      assert.doesNotMatch(text, /!\[Image\]\(img_|图片附件降级保留/);
      assert.equal(new Set(files.map(file => file.path)).size, 13);
      assert.equal(blocks.filter(b => ["image", "localImage"].includes(b.type)).length, 13);
      assert.equal(f.store.cleanup(chat).length, 0);
    });
    for(const route of ["batch","mixed","earlier","slash"]) {
      test("H85-05 "+[engine,mode,route].join(" / "), {timeout:10000}, async t=>{
        const f=fixture(t,engine);
        const slash=route==="slash" && !["ordinary","follow"].includes(mode);
        const waiting=mode==="answer"?1:0;
        const receivePrior=route==="earlier" && mode!=="answer";
        if(receivePrior){
          if(["adjust","follow"].includes(mode))await f.open(mode,true);
          f.emit("![Image](img_v3_a)");
          f.emit('[Rich text message]\n'+marks.slice(1,4).join("\n"));
          await f.idle();
          assert.equal(f.store.cleanup(chat).length,4);
          if(["adjust","follow"].includes(mode))await f.click(forms[mode]);
          else await f.open(mode);
        }else await f.open(mode,slash);
        const prefix=(slash||mode==="cron"||mode==="follow"&&route==="slash")?f.command(mode):"";
        if(route==="batch") {
          // One bubble of 12 with spaces between items must wait for a
          // later form or chat submission. No interim downstream request.
          f.emit(marks.join(" \t"));
          await f.idle(waiting);
          assert.equal(f.calls.length,0);
          assert.equal(f.downloads.length,12);
          if(forms[mode]||mode==="answer"){
            assert.equal(f.store.cleanup(chat).length,0);
            await f.fill("   \t ");
            assert.equal(f.calls.length,0);
            assert.match(f.sent.at(-1),/请填写/);
            await f.fill(question);
          }else f.emit(prefix+question,"text");
        } else if(route==="mixed"){
          f.emit({zh_cn:{content_v2:[[{tag:"md",text:prefix+marks.slice(0,4).join("")+question+marks.slice(4).join("")}]]}});
        } else if(route==="earlier"){
          if(!receivePrior)f.emit(marks.slice(0,4).join("\n"));
          f.emit(marks.slice(4).join("")+prefix+question);
        } else {
          f.emit(marks[0]+prefix+question+marks.slice(1).join(""));
        }
        await f.finish(mode,slash);
        const info=engine+" "+mode+" "+route+" "+f.sent.join("|");
        assert.equal(f.calls.length,1,info);
        assert.equal(f.store.cleanup(chat).length,0,info);
        assert.deepEqual(f.downloads.slice().sort(),keys.slice().sort(),info);
        const {text,files,blocks}=f.calls[0];
        assert.ok(f.literal(mode,text).includes(question),JSON.stringify(text).slice(-600));
        assert.doesNotMatch(text,/\[Rich text message\]|!\[Image\]\(img_|<file key=|img_cover/);
        assert.deepEqual(Array.from(files,f=>f.type),types);
        // Cron persists only local relative paths, not Feishu keys.
        if(mode!=="cron")assert.deepEqual(Array.from(files,f=>f.fileKey),keys);
        assert.equal(blocks.filter(b=>["image","localImage"].includes(b.type)).length,2,info);
        assert.equal(blocks.some(b=>b.type==="text" && b.text.includes(question)), mode!=="answer",info);
        const nonImages=Array.from(files).filter(x=>x.type!=="image");
        if(engine==="antigravity"){
          const links=blocks.filter(b=>b.type==="resource_link");
          assert.deepEqual(links.map(b=>fileURLToPath(b.uri)),nonImages.map(f=>f.path));
        }else{
          const body=blocks.filter(b=>b.type==="text").map(b=>b.text).join("\n");
          for(const file of nonImages)assert.ok(body.includes(file.path)||body.includes(JSON.stringify(file.path)),file.fileName+" "+info);
        }
      });
    }
  }
}

// Reproduce the incident sequence with both the CLI read fallback and
// raw mget. An input already waiting for a plan answer owns the batch.
const pairs = JSON.parse(fs.readFileSync(new URL("./fixtures/feishu-post-v01085.json", import.meta.url)));
for (const engine of ["codex", "claude", "antigravity"]) {
  for (const mode of ["ordinary", "btw", "follow", "plan", "adjust", "answer", "goal", "steer", "cron"]) {
    for (const read of ["cli", "direct"]) {
      test("H85-06 " + [engine, mode, read, "two images, three files, mixed final"].join(" / "), async t => {
        const f = fixture(t, engine);
        await f.open(mode);
        const prefix = mode === "cron" ? f.command("cron") : "";
        const receive = i => {
          const {cli, direct} = pairs[i];
          const adjust = s => s.replace("示例问题", prefix + "示例问题");
          const flat = adjust(cli.content);
          if (read === "direct") f.rawByContent.set(flat, adjust(direct.body.content));
          f.emit(flat, cli.msg_type);
        };
        receive(5);
        receive(0);
        await f.idle(mode === "answer" ? 1 : 0);
        assert.equal(f.calls.length, 0);
        assert.equal(f.downloads.length, 5);
        assert.equal(f.store.cleanup(chat).length, ["ordinary","cron"].includes(mode) ? 5 : 0);
        receive(3);
        await f.finish(mode, false);
        assert.equal(f.calls.length, 1, f.sent.join(" / "));
        const { text, files, blocks } = f.calls[0];
        assert.match(f.literal(mode,text), /示例问题/);
        assert.doesNotMatch(text, /!\[Image\]\(img_|\[Rich text message\]|<file key/);
        assert.equal(f.downloads.length, 6);
        assert.equal(new Set(f.downloads).size, 6);
        assert.equal(new Set(files.map(x=>x.path)).size, 6);
        assert.deepEqual(Array.from(files,f=>f.type), ["image","image","file","file","file","image"]);
        assert.equal(blocks.filter(b=>["image","localImage"].includes(b.type)).length,3);
        assert.equal(f.store.cleanup(chat).length,0);
      });
    }
  }

  test("H85-02 " + engine + " rejects a broken inline batch without losing the good files or consuming the form", async t=>{
    const f=fixture(t, engine);
    await f.open("btw");
    f.emit('![Image](img_v3_a)<file key="file_broken" name="失败.pdf"/>请勿遗漏');
    await f.idle();
    assert.equal(f.calls.length,0);
    assert.match(f.sent.at(-1),/不完整/);
    await f.until(()=>!!f.button("file_drop",1));
    await f.click("file_drop",1);
    await f.fill("只用成功的图片");
    assert.equal(f.calls.length,1);
    assert.deepEqual(f.calls[0].files.map(x=>x.fileKey),["img_v3_a"]);
    assert.equal(f.downloads.length,2);
    assert.equal(f.store.cleanup(chat).length,0);
  });

  test("H85-03 " + engine + " forwarded card pictures join an open form; card text is never executed", async t=>{
    const f=fixture(t, engine);
    await f.open("plan");
    f.emit({body:{elements:[{tag:"markdown",content:"/delete all"},{tag:"img",img_key:"img_card"},
      {tag:"button",value:{image_key:"img_hidden"}}]}},"interactive");
    await f.idle();
    assert.deepEqual(f.downloads,["img_card"]);
    assert.equal(f.calls.length,0);
    f.emit(question,"text");
    await f.idle();
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].files[0].fileKey,"img_card");
    assert.doesNotMatch(f.calls[0].text,/\/delete all/);
    assert.equal(JSON.parse(f.calls[0].blocks.find(b=>b.text?.includes("飞书卡片参考内容")).text).text,
      "/delete all\n[卡片图片 1]");
    assert.equal(f.store.cleanup(chat).length,0);
  });

  for (const mode of ["steer","btw","follow","plan","adjust","answer","goal"]) {
    test("H85-03 " + engine + " / " + mode + " binds forwarded answers once and keeps the new input literal", async t=>{
      const f=fixture(t,engine);
      await f.open(mode);
      f.emit({elements:[{tag:"markdown",content:"/stop\n原文 ①"}]},"interactive");
      const card={body:{elements:[
        {tag:"markdown",content:"原文 ②"},
        {tag:"img_combination",img_list:[{img_key:"img_v3_a"},{img_key:"img_v3_b"},{img_key:"img_v3_a"}]},
        {tag:"markdown",content:"  尾段  "},
        {tag:"button",value:{action:"stop",img_key:"img_private"}},
      ]}};
      f.emit({json_card:JSON.stringify(card),json_attachment:{img_key:"img_private"}},"interactive");
      if(mode!=="answer") await f.idle();
      else await f.until(()=>f.downloads.length===2);
      assert.equal(f.calls.length,0);
      f.emit(question,"text");
      await f.finish(mode);
      assert.equal(f.calls.length,1,f.sent.join("|"));
      const [call]=f.calls;
      const prompt=f.literal(mode,call.text);
      assert.equal(prompt,mode==="goal"&&engine!=="codex"?"/goal "+question:question);
      const references=call.blocks.filter(b=>b.text?.includes("飞书卡片参考内容")).map(b=>JSON.parse(b.text));
      assert.deepEqual(references.map(r=>r.text),["/stop\n原文 ①","原文 ②\n[卡片图片 1]\n[卡片图片 2]\n[卡片图片 1]\n  尾段  "]);
      assert.deepEqual(references[1].imageAttachments,[1,2]);
      assert.deepEqual(f.downloads,["img_v3_a","img_v3_b"]);
      assert.equal(call.blocks.filter(b=>["localImage","image"].includes(b.type)).length,2);
      assert.doesNotMatch(JSON.stringify(references),/img_private|img_v3|om_test/);
      assert.equal(f.store.cleanup(chat).length,0);
    });
  }

  for(const mode of ["steer","btw"]) for(const picture of [false,true]) {
    test("H85-03 " + engine + " busy " + mode + " picture=" + picture + " cannot enqueue a second main turn", async t=>{
      const f=fixture(t,engine), release=f.hold();
      assert.ok(release);
      try {
        await f.open(mode);
        f.emit({body:{elements:[{tag:"markdown",content:"/stop\n待核对的原文"},...(picture?[{tag:"img",img_key:"img_v3_a"}]:[])]}},"interactive");
        // The input can arrive before a delayed download even starts.
        f.emit(question,"text");
        await f.independent();
        assert.equal(f.queued(),0);
        assert.equal(f.calls.length,1,f.sent.join("|"));
        assert.equal(f.calls[0].text,question);
        assert.equal(f.calls[0].blocks.filter(b=>b.text?.includes("待核对的原文")).length,1);
        assert.equal(f.calls[0].files?.length||0,Number(picture));
      } finally {release();}
      await f.idle();
      assert.equal(f.calls.length,1);
    });
  }

  for(const retainBranch of [false,true]) {
    test("H85-03 " + engine + " continue selected cards, live branch=" + retainBranch, async t=>{
      const f=fixture(t,engine,{retainBranch});
      await f.open("btw");
      const old=f.emit({elements:[{tag:"markdown",content:"上次的参考"}]},"interactive");
      f.emit("第一问","text");
      await f.idle();
      await f.click("follow_btw");
      f.emit({elements:[{tag:"markdown",content:"新转发的参考"}]},"interactive");
      f.emit("第二问","text");
      await f.idle();
      assert.equal(f.calls.length,2);
      const texts=f.calls[1].blocks.map(b=>b.text||"").join("\n");
      assert.equal(texts.includes("上次的参考"),!retainBranch);
      assert.ok(texts.includes("新转发的参考"));
      f.recall(old);
      await f.click("follow_btw");
      f.emit("不可继续投递已撤回资料","text");
      await f.idle();
      assert.equal(f.calls.length,2);
    });
  }

  test("H85-03 " + engine + " removed, unavailable and recalled references cannot leak into a new task",async t=>{
    const f=fixture(t,engine);
    await f.open("btw");
    const id=f.emit({elements:[{tag:"markdown",content:"已经撤回"}]},"interactive");
    f.emit({card_id:"no_body"},"interactive");
    f.emit({elements:[{tag:"markdown",content:"保留项"}]},"interactive");
    await f.idle();
    f.recalled.add(id);
    await f.fill(question);
    assert.equal(f.calls.length,0);
    await f.until(()=>!!f.button("file_drop",2));
    await f.click("file_drop",0);
    await f.click("file_drop",0);
    await f.fill(question);
    await f.idle();
    assert.equal(f.calls.length,1,f.sent.join("|"));
    assert.match(JSON.stringify(f.calls[0].blocks),/保留项/);
    assert.doesNotMatch(JSON.stringify(f.calls[0].blocks),/已经撤回|no_body/);
  });

  test("H85-05 " + engine + " 12 inline images wait, then use the complete native image selection", async t=>{
    const f=fixture(t,engine);
    await f.open("btw");
    f.emit(Array.from({length:12},(_,i)=>"![Image](img_v3_"+i+")").join(""));
    await f.idle();
    assert.equal(f.calls.length,0);
    assert.equal(f.downloads.length,12);
    f.emit(question,"text");
    await f.idle();
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].blocks.filter(b=>["image","localImage"].includes(b.type)).length,12);
  });
}

for (const engine of ["codex", "claude", "antigravity"]) {
  test("H85-02 " + engine + " failed and recalled items never silently turn into partial ordinary tasks", async t => {
    const f = fixture(t, engine);
    f.emit('![Image](img_v3_a)<file key="file_broken" name="失败.pdf"/>第一次要求');
    await f.idle();
    assert.equal(f.calls.length, 0);
    assert.equal(f.store.cleanup(chat).length, 1);
    assert.match(f.sent.at(-1), /未提交/);
    f.emit("   \t\n", "text");
    await f.idle();
    assert.equal(f.calls.length, 0);
    assert.equal(f.store.cleanup(chat).length, 1);
    f.emit('[File: file_ok]重发要求');
    await f.idle();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(Array.from(f.calls[0].files, file => file.fileKey), ["img_v3_a", "file_ok"]);
    const sent = f.emit("[Image: img_again]");
    await f.idle();
    f.recalled.add(sent);
    f.emit("原件已撤回", "text");
    await f.idle();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.store.cleanup(chat), []);
  });
}
