import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import test from "node:test";
import accounts from "../src/codex/openai-accounts.cjs";
import { createSessionInventory } from "../src/sessions/inventory.mjs";
import { createSessionStore } from "../src/sessions/store.mjs";
import { createCodexRunner } from "../src/codex/runner.mjs";
import { createAppServerProtocol } from "../src/codex/app-server-protocol.mjs";
import { createAppServerPool } from "../src/codex/app-server-pool.mjs";
import { fetchOpenaiModelCatalog } from "../src/providers/openai-model-catalog.mjs";
import reasoning from "../src/config/model-reasoning.cjs";

// Offline test identities only. The mock endpoint never receives real credentials.
const token = (v) => "test." + Buffer.from(JSON.stringify(v)).toString("base64url") + ".test";
test("S21 same model, two synthetic accounts and two chat histories survive interleaved list, reload and resume", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"bridge-histories-"));
  const old = process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT;
  process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT = path.join(dir,"fixture-only");
  t.after(() => {
    if (old === undefined) delete process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT;
    else process.env.CODEX_FEISHU_OPENAI_ACCOUNTS_ROOT = old;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const root=accounts.accountsRoot(), model="same-name";
  const records={},requests=[],clients=[],activated=[];
  for(const id of ["a","b"]){
    const home=path.join(dir,"home-"+id);
    fs.mkdirSync(home);
    const email=id+"@example.invalid";
    const tokens={id_token:token({email,sub:email}),access_token:token({sub:id,exp:Math.floor(Date.now()/1000)+1800}),account_id:id};
    fs.writeFileSync(path.join(home,"auth.json"),JSON.stringify({tokens}));
    const record=await accounts.saveAccount(root,home);
    records[id]={home,alias:record.alias,effort:id==="a"?"low":"high",sandbox:id==="a"?"read-only":"workspace-write"};
  }
  const pool=createAppServerPool({maxSize:2,createClient(opts){
    const entry={alias:opts.accountAlias,cwd:opts.cwd,serial:clients.length};
    clients.push(entry);
    return {...entry,async request(method,params){
      assert.equal(method,"thread/resume");
      requests.push({alias:entry.alias,serial:entry.serial,params});
      return {thread:{id:params.threadId,modelProvider:"openai"}};
    }};
  }});
  t.after(()=>pool.closeAll());
  const storeFor=()=>createSessionStore({
      sessionsPath:path.join(dir,"sessions.json"),
      createSessionData:()=>{throw Error("unintended blank session")},
      normalizeSessionData:s=>s,dedupeSessions:a=>a,preserveSessionIdentity:true
  });
  const saved=storeFor();
  for (const [id,acct] of Object.entries(records)){
    const thread="thread-"+id;
    const active={id:"session-"+id,openaiAccountOverride:acct.alias,providerOverride:"openai",modelOverride:model,
          reasoningOverride:acct.effort,codexThreadId:thread,codexThreadAccount:acct.alias,codexThreadProvider:"openai",
          codexWorkspace:acct.home,messages:[{role:"user",content:"only-"+id}],title:"title-"+id};
    saved.sessions.chats["chat-"+id]={currentSessionId:active.id,sessions:[active]};
  }
  saved.saveSessions();
  const history=storeFor();
  let gate=Promise.withResolvers();
  async function select(id,slow){
    const acct=records[id],key="chat-"+id;
    const CONFIG={engine:"codex",codexHome:acct.home,workspace:acct.home,codexSandbox:acct.sandbox,
        codexApprovalPolicy:"on-request",codexCli:{command:"unused",argsPrefix:[]},syncSessionsFromCodex:false};
    const inv=createSessionInventory({...history,CONFIG,isOwnerDm:()=>false,chatEventContexts:new Map(),normalizeSessionIdentity:s=>s,
      loadDeletedThreadIds:()=>new Set(),resolveCodexConfigValue:()=>"",serviceTierForThreadSettings:()=>"",serviceTierForTurnSettings:()=>"",
      mapReasoningEffort:reasoning.mapReasoningEffort,MODEL_REASONING_REGISTRY:reasoning.loadRegistry()});
    const current=history.getSession(key);
    const proto=createAppServerProtocol({config:CONFIG,...inv,userTextFromContent:s=>s,attachmentPromptBlock:()=>""});
    const runner=createCodexRunner({CONFIG,...inv,saveSessions:history.saveSessions,appServerStartParams:proto.startParams,
      activeCodexJobs:new Map(),loadCodexThreadResumeInfo:async()=>({archived:false}),log:()=>{},
      codexProviderConfig:{readCodexConfigText:()=>""},findCodexProvider:id=>({id})});
    const snapshot=runner.runtimeOptionsForSession(current);
    const tokens=await accounts.accountTokens(root,snapshot.accountAlias);
    const consume=async()=>{
      const lease=await pool.acquire(snapshot);
      try {
        const thread=await runner.startOrResumeAppServerThread(lease.client,current);
        const turn=proto.turnParams(thread,{message_id:"msg-"+id},"test",current);
        assert.equal(turn.cwd,acct.home);
        assert.equal(turn.model,model);
        assert.equal(turn.effort,acct.effort);
        assert.equal(lease.client.alias,acct.alias);
        assert.equal(lease.client.cwd,acct.home);
      } finally { await lease.release(); }
    };
    const [list,catalog]=await Promise.all([inv.listChatSessionsSynced(key),fetchOpenaiModelCatalog({
      tokens,clientVersion:"0.179.0",fetchImpl:async(_,opts)=>{
        assert.equal(opts.headers["ChatGPT-Account-ID"],id);
        if(slow) await gate.promise;
        return Response.json({models:[{slug:model,visibility:"list",supported_reasoning_levels:[{effort:acct.effort}]},{slug:"unique-"+id,visibility:"list"}]});
      }
    }),consume()]);
    assert.deepEqual(list.map(x=>[x.id,x.messages[0]?.content]),[["session-"+id,"only-"+id]]);
    assert.deepEqual(catalog.models.map(x=>x.id),[model,"unique-"+id]);
    assert.deepEqual(catalog.models[0].supportedReasoningEfforts.map(e=>e.reasoningEffort),[acct.effort]);
    activated.push(id);
    if(!slow) gate.resolve();
  }
  await Promise.all([select("a",true),select("b",false)]);
  gate=Promise.withResolvers();
  await Promise.all([select("b",true),select("a",false)]);
  assert.deepEqual(activated,["b","a","a","b"]);
  assert.equal(requests.length,4);
  assert.equal(clients.length,2);
  for(const [id,acct]of Object.entries(records)){
      const items=requests.filter(r=>r.alias===acct.alias);
      assert.equal(items.length,2);
      assert.equal(items[0].serial,items[1].serial);
      assert(items.every(({params:p})=>p.threadId==="thread-"+id&&p.cwd===acct.home&&p.sandbox===acct.sandbox&&p.approvalPolicy==="on-request"));
      assert.deepEqual(storeFor().getSession("chat-"+id).messages.map(m=>m.content),["only-"+id]);
  }
});
