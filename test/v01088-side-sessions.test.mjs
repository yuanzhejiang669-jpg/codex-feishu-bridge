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
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createSideSteps } from "../src/feishu/cards/side-steps.mjs";
import { attachmentCard, waitingCard, resultCard } from "../src/feishu/cards/task-controls.mjs";
import { createClaudeBridge } from "../src/claude/bridge-runner.mjs";
import { createAntigravityBridge } from "../src/antigravity/bridge-runner.mjs";

const icon = fileURLToPath(new URL("../apps/desktop/src/renderer/icon.png", import.meta.url));
const owner = { chat_id: "oc_test", chat_type: "p2p", sender_id: "ou_me" };
const button = (card, action) => card.body.elements.flatMap(e => e.columns || []).flatMap(c => c.elements)
  .map(b => b.behaviors?.[0]?.value).find(v => v?.action === action)?.arg;
function setup(t, askSide, engine = "codex", hooks = {}) {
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
  mockPlanRunner(rt);
  const tasks = createTaskInteractions(rt, { now:()=>now, ...hooks });
  t.after(() => tasks.dispose());
  return { cards, notices, session, tasks, runtime:rt, latest:()=>cards.at(-1),
    command:rest => tasks.handleCommand(event("text","/btw "+rest),{name:"/btw",rest}),
    plan:rest => tasks.handleCommand(event("text","/plan "+rest),{name:"/plan",rest}),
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

test("unknown terminal PATCH never overwrites or duplicates a result. The owner can recover the cached reply once", async t => {
  let submitted = 0;
  const f = setup(t, async () => { submitted++; return "only-result"; });
  const send = f.runtime.larkJsonWithData;
  let tries = 0;
  f.runtime.larkJsonWithData = async (args, data) => {
    if (data.content.includes("only-result")) {
      tries++;
      throw new Error("ECONNRESET");
    }
    return send(args, data);
  };
  await f.command("test delivery");
  assert.equal(tries, 1);
  const token = f.notices.join(" ").match(/\/btw result ([a-f0-9]{16})/)?.[1];
  assert.ok(token);
  assert.ok(!f.notices.some(m => m.includes("only-result")));
  f.session.id = "elsewhere";
  await f.command("result " + token);
  assert.ok(!f.notices.some(m => m.includes("only-result")));
  f.session.id = "main";
  await f.command("result " + token);
  await f.command("result " + token);
  assert.equal(f.notices.filter(m => m.includes("only-result")).length, 1);
  assert.equal(submitted, 1);
});

for (const engine of ["codex","claude","antigravity"]) {
  for (const error of [false, true]) test(engine + " question with new upload uses a fresh receipt, failure=" + error, async t => {
    const entered = Promise.withResolvers(), turns = [];
    let response;
    const f = setup(t, async (_, req) => {
      turns.push(req);
      if (turns.length === 1) {
        req.onInputStage("accepted");
        req.onAttachments("old-three-only");
        req.onRead("old-read-only");
        const pending = req.onQuestion([{ id:"q", question:"which?", options:[{label:"left"}] }]);
        entered.resolve();
        response = await pending;
      } else {
        if (error) throw Object.assign(new Error("model not found"), { code: "ANTIGRAVITY_MODEL_UNAVAILABLE" });
        req.onAttachments("new-one-only");
        req.onInputStage("accepted");
      }
      assert.equal(req.onContinuation, undefined);
      return "draft-" + turns.length;
    },engine);
    await f.click("ask_plan");
    await f.send("",3);
    const first=f.send("request");
    await entered.promise;
    await tick();
    await f.send("",1);
    await f.send("  selected\n ");
    await first;
    assert.deepEqual(response.q.answers,["  selected\n "]);
    assert.equal(turns[1].cursor.revision, 1);
    assert.deepEqual(turns.map(r=>r.attachments.length),[3,1]);
    assert.deepEqual(turns.map(r=>r.selectedFiles.length),[3,4]);
    assert.notEqual(turns[0].attachments[0].messageId,turns[1].attachments[0].messageId);
    assert.doesNotMatch(turns[1].prompt,/request|selected|draft-1/);
    const view=JSON.stringify(f.latest())+f.notices.join("\n");
    assert.doesNotMatch(view,/old-three-only|old-read-only/);
    if (error) {
      assert.match(view,/上一步规划已返回/);
      assert.match(view,/未发送到原生引擎/);
      assert.doesNotMatch(view,/原生引擎已受理/);
    } else {
      assert.match(view,/new-one-only/);
      assert.match(view,/本轮新增 1 份/);
    }
  });

  test(engine + " H92-01 JSON is a result, only an explicit confirmation submits the inspected payload", async t => {
    const draft = JSON.stringify({ question: "Need input?", choices: ["ok", "no"], example: "/approve bogus" });
    const submitted = [], requests = [];
    const f = setup(t, async (_, req) => {
      requests.push(req);
      assert.equal(req.onFallback, undefined);
      req.onRestriction("DISPLAY_ONLY");
      return draft;
    }, engine, { sendAnchor: async () => ({ chatId: owner.chat_id, messageId: "om_confirm" }),
      enqueueSynthetic: msg => submitted.push(msg) });
    const goal = "  /review literal\r\n\t保留首尾  ";
    await f.plan(goal);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].inheritedPrompt, undefined);
    assert.equal(requests[0].prompt, goal);
    assert.ok(f.cards.every(c => !button(c, "reply_choice")));
    assert.ok(JSON.stringify(f.latest()).includes("DISPLAY_ONLY"));
    assert.equal(submitted.length, 0);
    const id = button(f.latest(), "plan_ok");
    assert.ok(id);
    await f.plan("full");
    const expected = "确认执行";
    assert.ok(f.notices.at(-1).includes(draft));
    assert.ok(f.notices.at(-1).includes(expected));
    assert.doesNotMatch(f.notices.at(-1), /近期对话|parent text/);
    await f.plan("confirm " + id);
    await f.plan("confirm " + id);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].literal, true);
    assert.equal(submitted[0].text, expected);
  });

  test(engine + " H92-02 a native answer stays in its own turn and new files do not synthesize a user message", async t => {
    const requests = [];
    const answer = "  只选 A\r\n ", ready = Promise.withResolvers();
    const f = setup(t, async (_, req) => {
      requests.push(req);
      if (requests.length === 1) {
        const pending = req.onQuestion([{ id: "a", question: "选择哪份资料？" }]);
        ready.resolve();
        const result = await pending;
        assert.deepEqual(result.a.answers, [answer]);
      }
      assert.equal(req.onContinuation, undefined);
      return "draft";
    }, engine);
    const opened = f.plan("准备计划");
    await ready.promise;
    await f.send("", 1);
    await f.send(answer);
    await opened;
    assert.equal(requests.length, 2);
    assert.equal(requests[1].cursor.revision, 1);
    assert.equal(requests[1].prompt, "");
    assert.equal(requests[1].inheritedPrompt, undefined);
    assert.equal(requests[1].attachments.length, 1);
    assert.ok(button(f.latest(), "plan_ok"));
  });

  test(engine + " plan stays in the main session, confirmation revalidates without sending selected files twice", async t => {
    const requests = [], delivered = [];
    const f = setup(t, async (_, req) => {
      assert.equal(req.kind,"plan");
      requests.push(req);
      assert.equal(req.onContinuation, undefined);
      return "draft-" + requests.length;
    }, engine, {
      sendAnchor: async () => ({chatId:owner.chat_id, messageId:"om_anchor"}),
      enqueueSynthetic: data => delivered.push(data),
    });
    await f.click("ask_plan"); await f.send("",3); await f.send("request");
    await f.plan("adjust"); await f.send("",1); await f.send("  first revision\n ");
    await f.plan("adjust second revision");
    assert.deepEqual(requests.map(r=>r.attachments.length),[3,1,0]);
    assert.deepEqual(requests.map(r=>r.selectedFiles.length),[3,4,4]);
    assert.deepEqual(requests.slice(1).map(r=>r.prompt),["  first revision\n ","second revision"]);
    assert.deepEqual(requests.slice(1).map(r=>r.cursor.revision),[1,2]);
    assert.equal(new Set(requests.slice(1).map(r=>r.cursor.id)).size, 1);
    const id=button(f.latest(),"plan_ok");
    assert.ok(id);
    await f.plan("confirm "+id);
    await f.plan("confirm "+id);
    await tick();
    assert.equal(requests.length,3);
    assert.equal(delivered.length,1);
    const out=delivered[0];
    assert.equal(out.text, "确认执行");
    assert.equal(out.literal, true);
    const event={...owner,synthetic:true,synthetic_source:"card",sessionGuard:out.sessionGuard,planInputId:out.planInputId,
      literalPrompt:out.literal,content:JSON.stringify({text:out.text})};
    assert.deepEqual(await f.tasks.takePlanFiles(event), []);
    assert.equal(await f.tasks.takePlanFiles(event),null);
  });

  test(engine + " removed files, cancellation and a revoked source cannot revive a planning context", async t => {
    const calls=[];
    const f=setup(t,async(_,r)=>{
      const n=calls.length;
      calls.push(r);
      assert.equal(r.onContinuation, undefined);
      return "draft-"+n;
    },engine);
    await f.click("ask_plan");await f.send("",2);await f.send("start");
    await f.plan("adjust");
    let card;
    for (let i=0;i<200 && !card;i++) {
      await new Promise(resolve => setTimeout(resolve,5));
      card=f.cards.findLast(c=>button(c,"file_clear") && JSON.stringify(c).includes("调整方案 · 上次 2 份"));
    }
    assert.ok(card);
    await f.click("file_clear",button(card,"file_clear"),card);
    await f.send("",1);await f.send("use new selection");
    assert.equal(calls.length,2);
    assert.match(JSON.stringify(f.latest()), /原会话仍保留历史/);
    assert.equal(calls[1].prompt, "use new selection");
    assert.equal(calls[1].attachments.length, 1);
    assert.notEqual(calls[0].attachments[0].messageId, calls[1].attachments[0].messageId);
    const old = button(f.latest(),"plan_ok");
    f.tasks.attachmentRecalled(owner.chat_id,calls[1].attachments[0].messageId);
    await f.plan("cancel"); await tick();
    await f.plan("fresh draft");
    const next = button(f.latest(),"plan_ok");
    assert.ok(old && next && next !== old);
    await f.plan("cancel"); await tick();
    await f.plan("confirm " + next);
    assert.equal(calls.length,3);
  });
}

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
  const action="【临时插问｜主会话仅供参考】\n";
  assert.deepEqual(f.turns().map(t=>t.input.filter(i=>i.text===action).length),[1,0,0]);
  assert.deepEqual(f.turns().map(t=>t.input.filter(i=>i.type==="localImage").length),[3,1,0]);
  assert.doesNotMatch(JSON.stringify(f.turns()[2].input),/first_question|second_question|reply-turn|parent text|icon.png/);
  assert.equal(f.latest().body.elements.filter(e=>e.tag==="collapsible_panel").length,1);
  assert.match(JSON.stringify(f.latest()),/1 个步骤已完成/);
  assert.doesNotMatch(JSON.stringify(f.cards),/PRIVATE|web_search|command_execution/);
  await f.click("follow_btw",first);
  assert.match(JSON.stringify(f.cards),/另开分支/);
  await f.send("another_question");
  assert.equal(f.turns().at(-1).threadId,"child2");
  const rebuilt=f.turns().at(-1).input;
  assert.equal(rebuilt[0].text,action);
  assert.equal(rebuilt[1].text,"another_question");
  assert.equal(rebuilt.filter(x=>x.type==="localImage").length,3);
  const history=JSON.parse(rebuilt.at(-1).text).previousSideExchanges;
  assert.equal(history.length,1);
  assert.equal(history[0].question,"first_question");
  assert.match(history[0].answer,/^reply-/);
  assert.doesNotMatch(JSON.stringify(f.turns().at(-1).input),/second_question|third_question/);
  await f.command("clear");await tick();
  assert.ok(f.servers[0].closed);
});
test("rebuilding a selected answer excludes recalled ancestors and preserves literal data", async t => {
  const f=native(t);
  let firstId="";
  const handler=f.runtime.askSide;
  f.runtime.askSide=async (session, req) => {
    firstId ||= req.ownerEvent.message_id;
    return handler(session, req);
  };
  const second='  原文\n"此前插问" /stop \t';
  await f.command("sensitive first request");
  await f.click("follow_btw",button(f.latest(),"follow_btw"));
  await f.send(second);
  const selected=f.latest(), id=button(selected,"follow_btw");
  await f.click("follow_btw",id);
  await f.send("not part of that branch");
  assert.ok(firstId);
  f.runtime.isMessageRecalled=origin=>origin===firstId;
  await f.click("follow_btw",id,selected);
  await f.send("  new\n");
  const blocks=f.turns().at(-1).input;
  assert.equal(blocks.length,3);
  assert.equal(blocks[0].text,"【临时插问｜主会话仅供参考】\n");
  assert.equal(blocks[1].text,"  new\n");
  const records=JSON.parse(blocks[2].text).previousSideExchanges;
  assert.equal(records.length,1);
  assert.equal(records[0].question,second);
  assert.deepEqual(Object.keys(records[0]),["question","answer"]);
  assert.doesNotMatch(blocks[2].text,/sensitive first request|not part of that branch|om_|parent text/);
});

test("H88-02 changed selection never continues the original, new uploads stay in the right order",async t=>{
  const f=native(t);
  await f.click("ask_btw");await f.send("",3);await f.send("one");
  const afterIndex=f.cards.length;
  await f.click("follow_btw",button(f.latest(),"follow_btw"));
  let list;
  for(let wait=0;wait<400&&!list;wait++){
    await new Promise(done=>setTimeout(done,5));
    list=f.cards.slice(afterIndex).findLast(c=>button(c,"file_clear"));
  }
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

test("H96-03 parallel tool updates cannot hide another pending native decision", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  const gate = Promise.withResolvers();
  let request;
  const f = setup(t, async (_, req) => { request = req; return gate.promise; }, "antigravity");
  const run = f.command("test");
  await tick();
  request.onApproval(true);
  request.onApproval(true);
  request.onProgress("toolDone");
  t.mock.timers.tick(1500);
  await tick();
  assert.match(JSON.stringify(f.latest()), /待处理的原生请求 2 项/);
  request.onApproval(false);
  request.onProgress("approved");
  t.mock.timers.tick(1500);
  await tick();
  assert.match(JSON.stringify(f.latest()), /待处理的原生请求 1 项/);
  request.onApproval(false);
  request.onProgress("toolDone");
  t.mock.timers.tick(1500);
  await tick();
  assert.doesNotMatch(JSON.stringify(f.latest()), /待处理的原生请求/);
  gate.resolve("ok");
  await run;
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
test("H88-04 Claude keeps a private no-tools stream past the overlay boundary and releases it on close", async t=>{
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
    signal: new AbortController().signal,continuation,
    onContinuation:c=>{continuation=c;return true;},
  });
  await run();assert.ok(continuation);await run(1);
  await assert.rejects(run(2,{...owner,sender_id:"other"}),/expired/);
  await run(20);
  assert.equal(clients.length,1);assert.notEqual(clients[0].closed,true);
  await continuation.close();
  assert.equal(clients[0].closed,true);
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

function claudeSideFixture(t) {
  const { root, key } = testFiles(t);
  const catalog = path.join(root, "catalog.json");
  fs.writeFileSync(catalog, JSON.stringify({ providers: [{ id: "provider", envKey: key, model: "test" }] }));
  const clients = [], inputs = [];
  const bridge = createClaudeBridge({
    config: { claudeProviderCatalog: catalog, claudeProviderId: "provider", claudeHome: root,
      workspace: root, stateDir: root, claudeCli: { command: "claude" }, ownerOpenId: owner.sender_id },
    createClient(opts) {
      assert.equal(opts.tools, "");
      assert.equal(opts.disableMcp, true);
      assert.equal(opts.persistSession, false);
      const client = {
        closed: false,
        async runTurn(content) {
          assert.equal(this.closed, false);
          inputs.push(content);
          return { result: "answer-" + inputs.length };
        },
        async close() { this.closed = true; },
      };
      clients.push(client);
      return client;
    },
  });
  t.after(() => bridge.close());
  const f = setup(t, bridge.askSide, "claude");
  f.session.claudeSessionId = randomUUID();
  f.session.claudeSessionProvider = "provider";
  return { ...f, inputs, clients };
}

function afterForkAction(blocks) {
  assert.deepEqual(blocks[0], { type: "text", text: "【临时插问｜主会话仅供参考】\n" });
  return blocks.slice(1);
}

for (const photos of [false, true]) {
  test("H94-01 Claude continues the selected native leaf for 24 turns " + (photos ? "with images" : "with text only"), async t => {
    const f = claudeSideFixture(t);
    const answers = [];
    for (let n = 1; n <= 24; n++) {
      if (n === 1) await f.click("ask_btw");
      else await f.click("follow_btw", answers.at(-1));
      if (photos && n <= 2) await f.send("", n === 1 ? 3 : 1);
      const text = "  问题-" + n + "\n\t";
      await f.send(text);
      const token = button(f.latest(), "follow_btw");
      assert.ok(token);
      answers.push(token);
      const blocks = n === 1 ? afterForkAction(f.inputs.at(-1)) : f.inputs.at(-1);
      assert.equal(blocks[0].text, text);
      assert.equal(blocks.filter(b => b.type === "image").length, photos && n <= 2 ? n === 1 ? 3 : 1 : 0);
      assert.doesNotMatch(JSON.stringify(blocks), /parent text|此前插问|此前回复|本次用户输入|answer-/);
      assert.equal(f.clients.length, 1);
      assert.equal(f.clients[0].closed, false);
    }
    assert.equal(f.inputs.length, 24);
    // A new question follows the terminal's 20-exchange overlay. It must
    // never take the active leaf's files or mutate that leaf.
    await f.command("new question");
    const overlay = afterForkAction(f.inputs.at(-1));
    assert.equal(overlay.length, 2);
    assert.equal(overlay[0].text, "new question");
    const { previousSideExchanges } = JSON.parse(overlay[1].text);
    assert.equal(previousSideExchanges.length, 20);
    assert.deepEqual(previousSideExchanges, Array.from({ length: 20 }, (_, i) =>
      ({ question: "  问题-" + (i + 5) + "\n\t", answer: "answer-" + (i + 5) })));
    assert.doesNotMatch(overlay[1].text, /answer-4\b|parent text|此前插问|本次用户输入/);
    assert.match(overlay[1].text, /answer-5\b/);
    assert.match(overlay[1].text, /answer-24\b/);
    assert.match(JSON.stringify(f.latest()), /附带 20 组/);
    await f.click("follow_btw", answers.at(-1));
    await f.send("continue that one");
    assert.equal(f.clients.length, 2);
    assert.deepEqual(f.inputs.at(-1), [{ type: "text", text: "continue that one" }]);
    await f.command("clear");
    await tick();
    assert.ok(f.clients.every(c => c.closed));
    await f.click("follow_btw", answers.at(-1));
    assert.match(f.notices.at(-1), /过期/);
    assert.equal(f.inputs.length, 26);
  });
}

test("H94-01 a text-only client is released on expiry and its old button cannot start another call", async t => {
  const f = claudeSideFixture(t);
  await f.command("q");
  const id = button(f.latest(), "follow_btw");
  assert.equal(f.clients[0].closed, false);
  f.advance();
  await f.click("follow_btw", id);
  await tick();
  assert.ok(f.clients[0].closed);
  assert.equal(f.inputs.length, 1);
  assert.match(f.notices.at(-1), /过期/);
});

test("H94-02 missing Claude ID never turns stored main messages into a side prompt", async t => {
  const f = claudeSideFixture(t);
  delete f.session.claudeSessionId;
  f.session.messages = Array.from({ length: 16 }, () => ({ role: "user", content: "PRIVATE_MAIN".repeat(300) }));
  await f.command("  test\n");
  assert.deepEqual(f.inputs[0], [{ type: "text", text: "  test\n" }]);
  assert.match(JSON.stringify(f.latest()), /未继承原生主会话/);
  assert.doesNotMatch(JSON.stringify(f.cards), /PRIVATE_MAIN/);
  await f.click("follow_btw", button(f.latest(), "follow_btw"));
  await f.send("still local");
  assert.deepEqual(f.inputs[1], [{ type: "text", text: "still local" }]);
  assert.doesNotMatch(JSON.stringify(f.latest()), /未继承原生主会话/);
});

for (const engine of ["codex", "antigravity", "claude"]) {
  test("H94-02 " + engine + " never constructs an implicit main transcript on a side request", async t => {
    let submitted;
    const f = setup(t, async (_, req) => {
      submitted = req;
      if (req.needsParentHistory) req.onFallback();
      return "answer";
    }, engine);
    await f.command("  原文\n");
    assert.equal(submitted.sideInput, "  原文\n");
    assert.equal(submitted.prompt, submitted.sideInput);
    assert.equal(submitted.inheritedPrompt, submitted.sideInput);
    assert.equal(submitted.needsParentHistory, true);
    assert.match(JSON.stringify(f.latest()), /未附加主对话文字/);
    assert.doesNotMatch(JSON.stringify(f.latest()), /parent text/);
    await f.command("clear");
    f.session.messages = [{ role: "user", content: "unaccepted", awaitingAcceptance: true }];
    await f.command("new input");
    assert.equal(submitted.needsParentHistory, false);
    assert.doesNotMatch(JSON.stringify(f.latest()), /未继承原生主会话/);
  });
}

test("H94-01 fresh Claude questions include each completed sibling once and stay isolated on follow-up", async t => {
  const f = claudeSideFixture(t);
  await Promise.all([1,2,3,4,5].map(i => f.command("sibling-"+i)));
  assert.equal(f.inputs.length, 5);
  for (const input of f.inputs) {
    const items = afterForkAction(input);
    assert.equal(items.length, 1);
    assert.match(items[0].text, /^sibling-\d$/);
  }
  const branch = f.cards.find(c => button(c, "follow_btw") && JSON.stringify(c).includes("answer-2"));
  assert.ok(branch);
  await f.command("fresh");
  const fresh = afterForkAction(f.inputs.at(-1));
  assert.equal(fresh.length, 2);
  assert.equal(fresh[0].text, "fresh");
  const overlay = fresh[1].text;
  assert.equal(JSON.parse(overlay).previousSideExchanges.length, 5);
  for (let i=1; i<=5; i++) {
    assert.equal(overlay.split("sibling-"+i).length, 2);
    assert.equal(overlay.split("answer-"+i).length, 2);
  }
  assert.doesNotMatch(overlay, /parent text/);
  await f.click("follow_btw", button(branch, "follow_btw"), branch);
  await f.send("just this one");
  assert.deepEqual(f.inputs.at(-1), [{ type: "text", text: "just this one" }]);
  await f.command("clear");
  await f.command("after clear");
  assert.deepEqual(afterForkAction(f.inputs.at(-1)), [{ type: "text", text: "after clear" }]);
});
