import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { setImmediate as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createSideThreads } from "../src/codex/side-threads.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createSideSteps } from "../src/feishu/cards/side-steps.mjs";
import { attachmentCard, waitingCard, resultCard } from "../src/feishu/cards/task-controls.mjs";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";

const icon = fileURLToPath(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const owner = { chat_id: "oc_test", chat_type: "p2p", sender_id: "ou_me" };
const button = (card, action) => card.body.elements.flatMap(e => e.columns || []).flatMap(c => c.elements)
  .map(b => b.behaviors?.[0]?.value).find(v => v?.action === action)?.arg;
function setup(t, askSide, engine = "codex") {
  const cards = [], notices = [], session = { id: "main", engine, messages: [{ role: "user", content: "parent text" }] };
  let n = 0, now = Date.now();
  const event = (message_type, content) => ({ ...owner, message_type, message_id: "om_" + ++n, event_id: "ev_" + n, content });
  const rt = {
    CONFIG: { engine, features: { cardButtons: true } },
    getSession: () => session, isOwnerDm: (_, e) => e.sender_id === owner.sender_id,
    effectiveSessionSettings: () => ({ provider:"test", model:"model" }),
    recordChatScope: () => ({}), userTextFromContent: text => text,
    sendText: async (_, text) => notices.push(text), sendMarkdown: async (_, text) => notices.push(text),
    askSide, claudeBridge:{askSide}, antigravityBridge:{askSide},
    attachmentIntake: { isAttachmentOnlyEvent: e => e.message_type === "image" },
    downloadAllAttachments: async e => Array.from({ length: Number(e.content) }, (_, i) => ({
      type:"image", path:icon, messageId:e.message_id, fileName:"sample-"+i+".png", receivedAt:now,
    })),
    async larkJsonWithData(args, data) {
      assert.ok(Buffer.byteLength(data.content) <= 28000);
      const id = args[1] === "POST" ? "om_card_" + ++n : args[2].split("/").pop();
      cards.push({ id, ...JSON.parse(data.content) });
      return { code:0, data:{message_id:id} };
    },
  };
  const tasks = createTaskInteractions(rt, { now:()=>now });
  t.after(() => tasks.dispose());
  return { cards, notices, session, tasks, runtime:rt, latest:()=>cards.at(-1),
    command:rest => tasks.handleCommand(event("text","/btw "+rest),{name:"/btw",rest}),
    click:(action,arg,card=cards.at(-1))=>tasks.handleCard({action,arg,operatorOpenId:owner.sender_id,chatType:"p2p",
      chatId:owner.chat_id,runMessageId:"om_base",cardMessageId:card?.id,eventId:"ev_click_"+ ++n}),
    async send(text, count=0) {
      const callback = tasks.takeChatInput(event(count?"image":"text",count?String(count):text),null);
      assert.equal(typeof callback,"function");
      await callback();
    },
    advance:()=>{ now+=1_800_001; },
  };
}
const protocol = createAppServerProtocol({ config:{}, attachmentPromptBlock:createAttachmentManager().attachmentPromptBlock });

function mockServer() {
  let threads=0, turns=0;
  const history=[], closed=Promise.withResolvers();
  const server = { history, exitPromise:closed.promise, closed:false,
    async stop() { this.closed=true;closed.resolve(); },
    async request(method,params) {
      history.push([method,params]);
      if(method==="thread/fork" || method==="thread/start") return {
        thread:{ id:"child"+ ++threads,ephemeral:true,forkedFromId:params.threadId },model:"model",modelProvider:"test",
        sandbox:{type:"dangerFullAccess"},approvalPolicy:"never",
      };
      if(method!=="turn/start")return {};
      const id="turn"+ ++turns,threadId=params.threadId;
      setImmediate(()=>{
        const send=(method,item,turnId=id,target=threadId)=>this.onThreadNotification({method,params:{item,turnId,threadId:target,
          turn:{id,status:"completed"}}});
        send("item/completed",{id:"invalid",type:"webSearch"},"wrong");
        send("item/started",{id:"leak",type:"commandExecution"},id,"parent");
        send("item/completed",{id:"status",type:"agentMessage",phase:"commentary",text:"PRIVATE_COMMENT"});
        send("item/started",{id:"step",type:"mcpToolCall",server:"local",tool:"read",arguments:{q:"PRIVATE"}});
        send("item/completed",{id:"step",type:"mcpToolCall",server:"local",tool:"read",result:"PRIVATE_OUTPUT"});
        send("item/completed",{id:"final",type:"agentMessage",phase:"final_answer",text:"reply-"+id});
        send("turn/completed");
      });
      return {turn:{id}};
    },
  };
  return server;
}
function native(t) {
  const pool=createSideThreads(),servers=[];
  const f=setup(t,async (_,req)=>{
    const channel=req.continuation || pool.open("owner",()=>{const server=mockServer(); servers.push(server);return server;},async()=>{});
    channel.active=true;
    const text=await askCodexSide(channel,{...req,model:"model",provider:"test",native:true,inheritTools:true,sourceId:"parent",protocol});
    channel.park();
    assert.equal(req.onContinuation(channel),true);
    return text;
  });
  const turns=()=>servers.flatMap(server=>server.history.filter(([m])=>m==="turn/start").map(([,params])=>params));
  return {...f,servers,turns};
}

test("H88-01 same side thread submits 3/1/0 new images, no question replay or extra tool rows",async t=>{
  const f=native(t);
  await f.click("ask_btw");await f.send("",3);assert.equal(f.turns().length,0);
  await f.send("first_question");
  const first=button(f.latest(),"follow_btw");
  await f.click("follow_btw",first);await f.send("",1);await f.send("second_question");
  assert.match(JSON.stringify(f.latest()),/沿用原插问中的 3 份附件，本轮新增 1 份/);
  await f.click("follow_btw",button(f.latest(),"follow_btw"));await f.send("third_question");
  assert.deepEqual(f.turns().map(t=>t.threadId),["child1","child1","child1"]);
  assert.deepEqual(f.turns().map(t=>t.input.filter(i=>i.type==="localImage").length),[3,1,0]);
  assert.doesNotMatch(JSON.stringify(f.turns()[2].input),/first_question|second_question|reply-turn|parent text|icon.png/);
  assert.equal(f.latest().body.elements.filter(e=>e.tag==="collapsible_panel").length,1);
  assert.match(JSON.stringify(f.latest()),/1 个步骤已完成/);
  assert.doesNotMatch(JSON.stringify(f.cards),/PRIVATE|web_search|command_execution/);
  await f.click("follow_btw",first);
  assert.match(JSON.stringify(f.cards),/另开分支/);
  await f.send("another_question");
  assert.equal(f.turns().at(-1).threadId,"child2");
  assert.doesNotMatch(JSON.stringify(f.turns().at(-1).input),/second_question|third_question/);
  await f.command("clear");await tick();
  assert.ok(f.servers[0].closed);
});
test("H88-02 changed selection never continues the original, new uploads stay in the right order",async t=>{
  const f=native(t);
  await f.click("ask_btw");await f.send("",3);await f.send("one");
  await f.click("follow_btw",button(f.latest(),"follow_btw"));await tick();
  const list=f.cards.findLast(c=>button(c,"file_clear"));
  assert.ok(list);
  await f.click("file_clear",button(list,"file_clear"),list);
  await f.send("",1);await f.send("two");
  assert.deepEqual(f.turns().map(t=>t.threadId),["child1","child2"]);
  assert.equal(f.turns()[1].input.filter(i=>i.type==="localImage").length,1);
});
test("H88-02 owner, session, expiry and cancellation release exactly the requested side",async t=>{
  const f=native(t);
  await f.command("left");const left=button(f.latest(),"follow_btw");
  await f.command("right");const right=button(f.latest(),"follow_btw");
  assert.equal(f.servers.length,1);
  f.session.id="different";
  await f.click("follow_btw",left);
  assert.match(f.notices.at(-1),/过期/);
  f.session.id="main";
  await f.click("follow_btw",right);await f.send("continue right");
  assert.deepEqual(f.turns().map(t=>t.threadId),["child1","child2","child2"]);
  f.advance();await f.click("follow_btw",left);await tick();
  assert.equal(f.servers[0].closed,true);
  assert.equal(f.turns().length,3);
});

test("H88-03 two side channels share one transport, cancel only the selected native turn",async()=>{
  const pool=createSideThreads(),s=mockServer();
  const a=pool.open("same",()=>s,async()=>{}), b=pool.open("same",()=>assert.fail(),async()=>{});
  const other=pool.open("different",mockServer,async()=>{});
  await Promise.all([a.request("thread/start",{}),b.request("thread/start",{})]);
  await a.request("turn/start",{threadId:"child1"});
  const wait=a.nextNotification();
  await a.close();
  assert.equal(await wait,null);
  assert.equal(s.closed,false);
  assert.deepEqual(s.history.slice(-2),[["turn/interrupt",{threadId:"child1",turnId:"turn1"}],["thread/unsubscribe",{threadId:"child1"}]]);
  await assert.rejects(b.request("turn/start",{threadId:"child1"}));
  s.onThreadNotification({method:"event",params:{threadId:"child2"}});
  assert.equal((await b.nextNotification()).method,"event");
  await b.close(); assert.equal(s.closed,true); assert.equal(other.closed,false); await other.close();
});

test("H88-03 expanded running steps and a single folded final panel use native names, never tool data",()=>{
  const s=createSideSteps({showFinalSteps:true,debugCards:true});
  const mcp={type:"mcpToolCall",id:"opaqueID",server:"inventory",tool:"query",arguments:{text:"PRIVATE_ARGS"}};
  s.record({type:"reasoning",id:"piece",text:"PRIVATE_THOUGHT"},true);
  s.record({type:"commandExecution",id:"internal",command:"Get-Content .codex-feishu-runtime/codex-prompts/file"},true);
  assert.equal(s.record(mcp,false),true);
  assert.equal(s.record(mcp,false),false);
  const running=s.decorate(waitingCard(owner,"abc","插问",{field:"正在调用工具",note:"1"}));
  assert.equal(running.body.elements.filter(x=>x.tag==="collapsible_panel" && x.expanded).length,1);
  assert.equal(button(running,"cancel_side"),"abc");
  assert.match(JSON.stringify(running),/inventory\.query/);
  s.record({...mcp,status:"completed",result:"PRIVATE_RESULT"},true);
  s.record({type:"commandExecution",id:"2",command:"Get-Content PRIVATE_PATH",exitCode:7,aggregatedOutput:"PRIVATE_OUTPUT"},true);
  s.record({type:"imageView",id:"3",path:"PRIVATE_PATH"},true);
  s.record({type:"webSearch",id:"4",query:"PRIVATE_SEARCH"},true);
  s.record({type:"dynamicToolCall",id:"5",tool:"sk-PRIVATE_TOKEN",namespace:"api_key=PRIVATE_TOKEN"},true);
  s.record({type:"fileChange",id:"6",changes:[{path:"PRIVATE_FILE"}]},true);
  s.record({type:"collabAgentToolCall",id:"7",tool:"wait",prompt:"PRIVATE_PROMPT"},true);
  const done=s.decorate(resultCard("临时插问","reply",owner,"abc"),true);
  const panels=done.body.elements.filter(el=>el.tag==="collapsible_panel");
  assert.equal(panels.length,1);
  assert.equal(panels[0].expanded,false);
  assert.equal(button(done,"follow_btw"),"abc");
  assert.match(JSON.stringify(done),/完成 6 个，失败 1 个/);
  assert.doesNotMatch(JSON.stringify([running,done]),/PRIVATE|opaqueID|\\.codex-feishu-runtime|本机日志/);
  const hidden=createSideSteps({showFinalSteps:false});
  hidden.record(mcp,true);
  assert.equal(hidden.decorate(resultCard("t","reply"),true).body.elements.length,1);
});

test("H88-03 large step bursts cannot displace answers, continue or cancel actions",()=>{
  const s=createSideSteps({showFinalSteps:true,maxRunningToolDetails:500});
  for(let i=0;i<1100;i++)s.record({type:"dynamicToolCall",id:String(i),namespace:"engine",tool:"long_"+i+"x".repeat(75)},true);
  const reply="正文".repeat(4350);
  const final=s.decorate(resultCard("临时插问",reply,owner,"job"),true);
  assert.ok(Buffer.byteLength(JSON.stringify(final))<=28000);
  assert.ok(JSON.stringify(final).includes(reply));
  assert.equal(button(final,"follow_btw"),"job");
  const running=s.decorate(waitingCard(owner,"active","插问",{field:"正在执行",note:"t"}));
  assert.ok(Buffer.byteLength(JSON.stringify(running))<=28000);
  assert.equal(button(running,"cancel_side"),"active");
});

test("H88-03 same phase tool changes refresh the right waiting cards, each result folds independently",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1700000000000});
  const pending=[];
  const f=setup(t,async(_,req)=>{ const gate=Promise.withResolvers();pending.push({req,gate});return gate.promise; });
  const a=f.command("question A"),b=f.command("question B");await tick();
  assert.equal(pending.length,2);
  function step(index,id){
    const req=pending[index].req;
    req.onProgress("tool");req.onTool({type:"mcpToolCall",server:"branch"+index,tool:"op"+id,id},false);
  }
  step(0,"one");step(1,"two");
  t.mock.timers.tick(1500);await tick();
  const left=f.cards.findLast(c=>JSON.stringify(c).includes("branch0"));
  const right=f.cards.findLast(c=>JSON.stringify(c).includes("branch1"));
  assert.notEqual(left.id,right.id);
  step(0,"three");t.mock.timers.tick(1500);await tick();
  assert.match(JSON.stringify(f.latest()),/opthree/);
  for(const [index,{req,gate}] of pending.entries()){
    for(const id of (index?["two"]:["one","three"]))req.onTool({type:"mcpToolCall",id},true);
    gate.resolve("answer"+index);
  }
  await Promise.all([a,b]);
  for(const [i,{id}] of [left,right].entries()){
    const related=f.cards.filter(c=>c.id===id);
    assert.ok(!JSON.stringify(related).includes("branch"+(1-i)));
    assert.match(JSON.stringify(related.at(-1)),/个步骤已完成/);
    assert.ok(button(related.at(-1),"follow_btw"));
  }
});

test("H88-02 closed while entering and clear never resend old attachments implicitly",async t=>{
  const f=native(t);
  await f.click("ask_btw");await f.send("",1);await f.send("first");
  const origin=button(f.latest(),"follow_btw");
  await f.click("follow_btw",origin);
  await f.servers[0].stop();await tick();
  await f.send("do not replay");
  assert.equal(f.turns().length,1);
  assert.match(JSON.stringify(f.latest()),/已变化|过期/);
  await f.command("clear");
  await f.click("follow_btw",origin);
  assert.match(f.notices.at(-1),/过期/);
});

test("H89-02 the follow-up selection separates previous and new files without promising a submission", () => {
  const items = Array.from({length: 6}, (_,i) => ({
    id: String(i), state: "ready", inherited: i < 5,
    file: { type: "image", fileName: "pic" + i + ".png" },
  }));
  const render = (rows, page = 0, kind = "follow") => JSON.stringify(attachmentCard(owner, "token", kind, rows, page));
  for (const page of [0, 1]) {
    assert.match(render(items, page), /上次 5 份 · 新增 1 份/);
    assert.match(render(items, page), /另开分支/);
  }
  assert.match(render([items[0],items[5]]), /上次 1 份 · 新增 1 份/);
  assert.match(render([items[0]]), /上次 1 份 · 新增 0 份/);
  assert.match(render([{...items[0],state:"pending"},items[5]]), /正在接收/);
  assert.match(render([items[0],{...items[5],state:"failed"}]), /接收失败/);
  assert.doesNotMatch(render(items,0,"ordinary"), /另开分支|上次 5 份/);
});

test("H88-01 document reference is submitted once with no automatic text extraction",async t=>{
  let latest;
  const sample=fileURLToPath(new URL("../LICENSE",import.meta.url));
  const session=setup(t,async(_,req)=>{
    latest=req;
    req.onContinuation({closed:false,async close(){}});
    return "first answer";
  });
  session.runtime.downloadAllAttachments=async e=>[{messageId:e.message_id,path:sample,type:"file",fileName:"license.txt"}];
  await session.click("ask_btw");await session.send("",1);await session.send("initial");
  assert.equal(latest.notes,undefined);
  assert.equal(latest.attachments.length,1);
  assert.equal(latest.attachments[0].path,sample);
  assert.doesNotMatch(latest.prompt,/License/);
  await session.click("follow_btw",button(session.latest(),"follow_btw"));await session.send("please continue");
  assert.equal(latest.notes,undefined);
  assert.equal(latest.selectedFiles.length,1);
  assert.equal(latest.attachments.length,0);
  assert.doesNotMatch(latest.prompt,/license\.txt|first answer|initial/);
});

test("H88-02 recall retires the matching branch without affecting a second card",async t=>{
  const f=native(t);
  await f.click("ask_btw");await f.send("",1);await f.send("look at this");
  const first=button(f.latest(),"follow_btw");
  await f.command("other"); const second=button(f.latest(),"follow_btw");
  const srv=f.servers[0];
  f.tasks.attachmentRecalled(owner.chat_id,"om_3");
  await tick();
  assert.equal(srv.closed,false);
  await f.click("follow_btw",second);await f.send("next");
  assert.equal(f.turns().at(-1).threadId,"child2");
  assert.equal(srv.history.filter(([name])=>name==="thread/unsubscribe").length,1);
  assert.notEqual(first,second);
});

function testFiles(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"cfb-questions-"));
  const key="SIDE_TEST_"+randomUUID().replaceAll("-","");
  process.env[key]="fixture";
  t.after(()=>{delete process.env[key];fs.rmSync(root,{recursive:true,force:true,maxRetries:4});});
  return {root,key};
}
test("H88-04 Claude keeps the native no-tools stream private, stops at its history boundary", async t=>{
  const {root,key}=testFiles(t);
  const catalog=path.join(root,"catalog.json");
  fs.writeFileSync(catalog,JSON.stringify({providers:[{id:"provider",envKey:key,model:"test"}]}));
  const clients=[],calls=[];
  const bridge=createClaudeBridge({
    config:{claudeProviderCatalog:catalog,claudeProviderId:"provider",claudeHome:root,workspace:root,stateDir:root,
      claudeCli:{command:"claude"},ownerOpenId:owner.sender_id},
    createClient(opts){
      assert.equal(opts.persistSession,false);assert.equal(opts.tools,"");assert.equal(opts.disableMcp,true);
      const client={async runTurn(content,{onEvent}=opts){
        onEvent({type:"text_delta"});calls.push(content);return {result:"ok"};
      },async close(){this.closed=true;}};
      clients.push(client);return client;
    },
  });
  const file={type:"image",path:icon,fileName:"icon.png"};
  let continuation;
  const run=(depth=0,who=owner)=>bridge.askSide({id:"s"},{
    kind:"btw",ownerEvent:who,prompt:"test",inheritedPrompt:"test",attachments:depth?[]:[file],selectedFiles:[file],
    signal: new AbortController().signal,continuation,previousCount:depth,
    onContinuation:c=>{continuation=c;return true;},
  });
  await run();assert.ok(continuation);await run(1);
  await assert.rejects(run(2,{...owner,sender_id:"other"}),/expired/);
  await run(20);
  assert.equal(clients.length,1);assert.equal(clients[0].closed,true);
  assert.deepEqual(calls.map(list=>list.filter(x=>x.type==="image").length),[1,0,0]);
  bridge.close();
});

test("H88-04 ACP resumes a managed temporary session only, ignores replay and foreign calls",async t=>{
  const {root}=testFiles(t);
  const bot=path.join(root,"bot.json");
  fs.writeFileSync(bot,JSON.stringify({engine:"antigravity",provider:{mode:"antigravity",id:"official",model:"test"}}));
  const starts=[],steps=[],closed=[],clientTurns=[],id=randomUUID();
  const transcript=path.join(root,"antigravity-cli","brain",id,".system_generated","logs","transcript.jsonl");
  const bridge=createAntigravityBridge({
    config:{workspace:root,stateDir:root,logDir:root,antigravityDataRoot:root,antigravityHome:root,antigravityBotConfig:bot,
      antigravityCli:{command:"agy"},antigravityProviderId:"official",antigravityModel:"test",disableMcp:true},
    accountLock:{acquireOfficialLease:()=>()=>{}},isOwnerDm:()=>true,getChats:()=>({}),activeJobs:new Map(),activeChildren:new Map(),
    createClient(opts){return {
      runtime:{agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}},
      async openSession({sessionId}){starts.push(sessionId);this.sessionId=id;return {sessionId:id};},
      async prompt(content){
        fs.mkdirSync(path.dirname(transcript),{recursive:true});
        fs.appendFileSync(transcript,"test\n");
        clientTurns.push(content.filter(x=>x.type==="image").length);
        opts.onEvent({type:"tool_call",sessionId:"different",update:{toolCallId:"alien",kind:"edit"}});
        opts.onEvent({type:"tool_call",sessionId:id,update:{toolCallId:"native",kind:"search",title:"search_web PRIVATE"}});
        opts.onEvent({type:"tool_call_update",sessionId:id,update:{toolCallId:"native",status:"completed"}});
        return {text:"result"};
      },
      async close(){closed.push(id);},
    };},
  });
  t.after(()=>bridge.close());
  const file={type:"image",path:icon,fileName:"image.png"};
  let continuation;
  async function run(files){
    return bridge.askSide({id:"main"},{kind:"btw",ownerEvent:owner,prompt:"look",inheritedPrompt:"next",
      attachments:files,selectedFiles:[file],continuation,signal:new AbortController().signal,
      onContinuation:link=>{continuation=link;return true;},onTool:(item,done)=>steps.push([item.id,done])});
  }
  await run([file]);assert.ok(continuation);await run([]);
  assert.deepEqual(starts,["",id]);assert.equal(closed.length,2);
  assert.deepEqual(clientTurns,[1,0]);
  assert.deepEqual(steps,[["native",false],["native",true],["native",false],["native",true]]);
  fs.appendFileSync(transcript,"changed externally");
  await assert.rejects(run([]),/expired/);await continuation.close();
  assert.ok(fs.existsSync(transcript));
});
