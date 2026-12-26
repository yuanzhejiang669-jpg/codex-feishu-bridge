import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";
import { canStopForUpgrade } from "../src/runtime/lifecycle.mjs";
import { createSeenEventsStore } from "../src/runtime/seen-events.mjs";
import { createCardActionHandler } from "../src/feishu/card-actions.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";
import { createAttachmentIntake } from "../src/attachments/intake.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { createCronJobs, startCronScheduler } from "../src/runtime/cron-jobs.mjs";

const settle = () => new Promise(resolve => setImmediate(resolve));
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-68-"));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return dir;
}

for (const kind of ["attachment", "command"]) {
  test("conditional shutdown waits for independent " + kind, async () => {
    const gate = Promise.withResolvers();
    const eventDispatcher = createEventDispatcher({
      chatIdOf:e=>e.chat_id, messageIdOf:e=>e.message_id,
      isOutOfBandCommand:()=>kind==="command", handleOutOfBandCommand:()=>gate.promise,
      isAttachmentOnlyEvent:()=>kind==="attachment",handleAttachmentOnlyEvent:()=>gate.promise,
    });
    const deps = { eventDispatcher, activeRuns:{runs:{}},activeCodexJobs:new Map(),
      activeGoalRuns:new Map(),sessions:{chats:{}} };
    eventDispatcher.enqueue({chat_id:"c",message_id:"m"});
    const request = "upgrade-if-idle:" + process.pid;
    assert.equal(canStopForUpgrade(deps, request), false);
    gate.reject(Error("simulated"));
    await settle();
    assert.equal(canStopForUpgrade(deps, request), true);
  });
}

test("a failed seen snapshot cannot suppress an undelivered event", t => {
  const root = temp(t);
  const seenPath = path.join(root,"seen.json");
  fs.mkdirSync(seenPath);
  const store = createSeenEventsStore({seenPath,eventLocksDir:root});
  const delivered = [];
  const receive = id => { if (!store.rememberEvent(id)) delivered.push(id); };
  receive("A");
  fs.rmdirSync(seenPath);
  receive("A");
  receive("B");
  assert.deepEqual(delivered,["A","B"]);
  assert.equal(createSeenEventsStore({seenPath,eventLocksDir:root}).rememberEvent("A"),true);
});

function card(action) {
  return { event_id:"click",action_tag:"button",operator_id:"ou_test",chat_id:"c",message_id:"card",
    action_value: JSON.stringify({bridge:"codex_bridge_run",v:1,chat_id:"c",chat_type:"p2p",run_message_id:"A",action}) };
}
test("delayed stop and stop_queue cannot interrupt a successor or clear its queue", async () => {
  for (const action of ["stop","stop_queue"]) {
    let command, interrupted = 0, cleared = 0;
    const handle = createCardActionHandler({isOwner:async()=>true,isRunActive:()=>true,
      enqueueSynthetic:opts=>{command=buildSyntheticEvent(opts)}});
    await handle(card(action));
    const job = {mode:"claude",messageId:"B",client:{interrupt:()=>interrupted++}};
    const router = createCommandRouter({ CONFIG:{engine:"codex"}, stoppedJobs:new Set(),
      activeCodexJobs:new Map([["c",job]]),recordChatScope:()=>{},log:()=>{},sendText:async()=>{},
      clearPendingEventsForChat:()=>{cleared++;return {}}, activeGoalRuns:new Map() });
    await router.handleCommand(command,{name:"/stop",rest:action==="stop"?"":"queue"});
    assert.equal(interrupted,0);
    assert.equal(cleared,0);
  }
});

test("a retry keeps original attachments and rejects missing or recalled originals", t => {
  const stateDir = temp(t);
  const pathA = path.join(stateDir,"a.jpg");
  fs.writeFileSync(pathA,"a");
  const runtime = { CONFIG:{stateDir, features:{cardButtons:true}},log:()=>{},isMessageRecalled:()=>false };
  const ctrl = createInteractionFeatures(runtime);
  t.after(()=>ctrl.dispose());
  ctrl.rememberRunPrompt("A","c","describe",[{path:pathA,messageId:"image",receivedAt:Date.now()}]);
  assert.equal(ctrl.getRetryInput("A","c").attachments[0].path,pathA);
  runtime.isMessageRecalled = id => id==="image";
  assert.equal(ctrl.getRetryInput("A","c"),null);
  runtime.isMessageRecalled = ()=>false;
  fs.unlinkSync(pathA);
  assert.equal(ctrl.getRetryInput("A","c"),null);
});

test("attachment acknowledgements stay with their own enqueue sequence", async t => {
  const store = createPendingAttachmentStore();
  const intake = createAttachmentIntake({pendingAttachmentStore:store,ackDebounceMs:10000,
    enrichEvent:async e=>e,userTextFromContent:()=>"",downloadAllAttachments:async e=>{
      e.attachmentFailures=[{key:e.enqueueSeq}];return [];
    }});
  t.after(()=>intake.dispose());
  for(const seq of [3,1]) await intake.ingestAttachmentEvent({chat_id:"c",message_id:"p"+seq,enqueueSeq:seq,message_type:"image"});
  assert.deepEqual(intake.consumePendingAck("c",{maxSeq:2}).failures,[{key:1}]);
  assert.deepEqual(intake.consumePendingAck("c").failures,[{key:3}]);
});

function cronFixture(t) {
  const file = path.join(temp(t), "jobs.json");
  let now = new Date(2026, 11, 14, 8).getTime();
  const store = createCronJobs({ file, now: () => now });
  const add = (schedule = { kind: "daily", hour: 9, minute: 0 }) =>
    store.add({ chatId: "c", chatType: "p2p", creatorOpenId: "ou", prompt: "run", schedule });
  return { file, store, add, setTime: value => { now = value; } };
}

test("a malformed cron table or one broken entry blocks mutations without overwriting valid jobs", t => {
  const { file, add, store } = cronFixture(t);
  const valid = add();
  const bad = { ...valid, id: 2, schedule: { kind: "interval", minutes: 0 } };
  for (const raw of ["{", "null", "{}", JSON.stringify({ version: 1, nextId: 3, jobs: [valid, bad] }),
    JSON.stringify({ version: 1, nextId: 3, jobs: [valid, valid] })]) {
    fs.writeFileSync(file, raw);
    assert.throws(() => add(), /定时任务/);
    assert.throws(() => store.takeDue(), /定时任务/);
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
});

test("only the latest eligible occurrence catches up and the original interval is preserved", t => {
  const { add, store, setTime } = cronFixture(t);
  add();
  add({ kind: "interval", minutes: 60 });
  add({ kind: "weekdays", hour: 9, minute: 0 });
  add({ kind: "weekly", weekday: 2, hour: 9, minute: 0 });
  const at = hour => new Date(2026, 11, 22, hour).getTime();
  setTime(at(10) + 30000);
  assert.deepEqual([...store.takeDue(), ...store.takeDue()].map(j => j.scheduledAt), [at(9), at(10), at(9), at(9)]);
  assert.equal(store.get("c", 2).nextRunAt, at(11));
  assert.deepEqual(store.takeDue(), []);
});

for (const action of ["pause", "delete", "shutdown", "write failure"]) {
  test("cron claims only the job being dispatched during " + action, async t => {
    const { add, store, setTime } = cronFixture(t);
    add(); add(); add();
    setTime(new Date(2026, 11, 14, 10).getTime());
    let stopping = false;
    const sent = [], logs = [];
    const record = store.markResult;
    const timer = startCronScheduler({
      cronJobs: store, isShuttingDown: () => stopping, log: (_, msg) => logs.push(msg),
      fire: async job => {
        sent.push(job.id);
        if (job.id !== 1) return;
        if (action === "pause") store.setEnabled("c", 2, false);
        if (action === "delete") store.remove("c", 2);
        if (action === "shutdown") stopping = true;
        if (action === "write failure") store.markResult = () => { throw Error("ENOSPC"); };
      },
    });
    t.after(() => timer.stop());
    await timer.tick();
    if (action === "shutdown") {
      assert.deepEqual(sent, [1]);
      assert.equal(store.get("c", 2).runCount, 0);
    }
    if (action === "write failure") {
      assert.ok(logs.includes("cron result write failed"));
      store.markResult = record;
    }
    stopping = false;
    await timer.tick();
    assert.deepEqual(sent, action === "pause" || action === "delete" ? [1, 3] : [1, 2, 3]);
  });
}

test("retry uses original images and scheduled inputs leave the next user's files and replies alone", async () => {
  const source = fs.readFileSync(new URL("../codex-feishu-bridge.mjs",import.meta.url), "utf8");
  const start = source.indexOf("  const retry = event.synthetic");
  const end = source.indexOf("  async function reportPreflightFailure(", start);
  assert.ok(start > 0 && end > start);
  const { runInNewContext } = await import("node:vm");
  const queued = ["next"], notices = [], acks = [];
  const assemble = runInNewContext("(async event => {const attachmentFailures = [], downloadedAttachments = [];\n"
    + source.slice(start,end) + "\nreturn event.attachments;})", {
    chatId:"c",messageId:"m",userContent:"retry",attachmentScope:"",bridgeRuntime:{interactionFeatures:{getRetryInput:id=>id==="original"?{attachments:["original"]}:null}},
    sendText: async (_, msg) => notices.push(msg),
    pendingAttachmentStore: {waitForDownloads: async () => {}},
    withAttachmentLock: (_,fn) => fn(), takePendingAttachments: () => queued.splice(0),
    attachmentIntake: {consumePendingAck: (_, opts) => { acks.push(opts.maxSeq); return {failures:[]}; }},
  });
  assert.deepEqual(Array.from(await assemble({synthetic:true, retryRunMessageId:"original"})), ["original"]);
  assert.deepEqual(Array.from(await assemble({synthetic:true, synthetic_source:"cron"})), []);
  assert.equal(await assemble({synthetic:true, retryRunMessageId:"expired"}),undefined);
  assert.equal(notices.length,1);
  assert.deepEqual(acks,[]);
  assert.deepEqual(Array.from(await assemble({enqueueSeq:7})),["next"]);
  assert.deepEqual(acks,[7]);
});

test("card creation and delivery times are separate, and the first assistant text is logged once without content", async () => {
  const { createManagedCardClass } = await import("../src/feishu/cards/managed-card.mjs");
  const Card = createManagedCardClass({
    larkJsonWithData: async () => ({card_id:"card"}),
    larkJson: async () => ({message_id:"reply"}),
    idempotencyKey: () => "k", findDeepKey: (obj,key) => obj[key],
  });
  const opened = await Card.open("c","m",{},"base");
  assert.ok(opened.cardCreateMs >= 0 && opened.cardSendMs >= 0);
  assert.equal(opened.lastFlushAt,0);
  const runner = fs.readFileSync(new URL("../src/codex/runner.mjs",import.meta.url),"utf8");
  const snippet = runner.slice(runner.indexOf("if (!firstTextSeen"), runner.indexOf("if (reduceAppServerEvent(liveState, message))"));
  const { runInNewContext } = await import("node:vm");
  const logs = [];
  const send = runInNewContext("let firstTextSeen = false; message => {" + snippet + "}", {
    log: (...args) => logs.push(args), messageId: "m", turnStartedAt: 100, Date: {now:()=>150},
  });
  send({method:"item/commandExecution/outputDelta",params:{delta:"ignore"}});
  send({method:"item/agentMessage/delta",params:{delta:" "}});
  assert.equal(logs.length,0);
  send({method:"item/agentMessage/delta",params:{delta:"private"}});
  send({method:"item/completed",params:{item:{type:"agentMessage",text:"private"}}});
  assert.equal(logs.length,1);
  assert.equal(logs[0][2].firstAgentTextMs,50);
  assert.equal(JSON.stringify(logs).includes("private"),false);
});

test("contended shared locks retry a transient read and never ignore a persistent error", async () => {
  const {runInNewContext} = await import("node:vm");
  const {createRequire} = await import("node:module");
  const require = createRequire(import.meta.url);
  const code = fs.readFileSync(new URL("../src/sessions/native-lock.cjs",import.meta.url),"utf8");
  for (const asyncMode of [false, true]) {
    let reads = 0, acquired = false, owner = "";
    const err = code => Object.assign(Error(code),{code});
    const fake = {
      readdirSync: () => [],
      mkdirSync: (_,opts) => { if (!opts && reads < 1) throw err("EEXIST"); acquired = !opts; },
      writeFileSync: (_,data) => { owner = data; }, renameSync() {},
      readFileSync: () => { reads++; if(!acquired) throw err("EPERM"); return owner; },
      rmSync: () => { acquired = false; },
    };
    fake.promises = Object.fromEntries(Object.entries(fake).map(([k,fn])=>[k.replace("Sync",""),async (...args)=>fn(...args)]));
    const module = {};
    runInNewContext(code, { module, require: name => name === "node:fs" ? fake : require(name), process, setTimeout });
    const lock = asyncMode ? module.exports.lockDirectoryAsync : module.exports.lockDirectory;
    const release = await lock("test", {}, 500);
    assert.equal(acquired,true);
    release();
    reads=0;
    await assert.rejects(async()=>lock("test",{},0), /EPERM/);
    assert.equal(acquired,false);
  }
});

test("targeted stop works on matching tasks and rechecks after sending feedback", async () => {
  for (const mode of ["claude", "antigravity", "app-server"]) {
    for (const replace of [false, true]) {
      let interruptions = 0;
      const jobs = new Map();
      const interrupt = () => { interruptions++; jobs.delete("c"); };
      const job = {mode, messageId:"A", threadId:"t",turnId:"r",client:{interrupt,request:interrupt}};
      jobs.set("c",job);
      const router = createCommandRouter({CONFIG:{engine:"codex"}, stoppedJobs:new Set(),
        activeCodexJobs:jobs, recordChatScope:()=>{},log:()=>{}, sendText:async (_,text,tag)=>{
          if(replace && tag==="stop-start") jobs.set("c",{messageId:"B"});
        }, activeGoalRuns:new Map()});
      await router.handleCommand({chat_id:"c",message_id:"m",synthetic_source:"card",targetRunMessageId:"A"},
        {name:"/stop",rest:""});
      assert.equal(interruptions, replace ? 0 : 1);
    }
  }
});
