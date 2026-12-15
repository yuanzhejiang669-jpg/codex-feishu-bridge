const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createOperationCoordinator } = require("../src/main/services/operation-coordinator.cjs");
const { createRecoverySupervisor } = require("../src/main/services/recovery-supervisor.cjs");
const { createUpdaterService } = require("../src/main/services/updater.cjs");
const source = fs.readFileSync(path.join(__dirname, "../src/main/index.cjs"), "utf8");
const cut = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test("overlapping operations cannot wait on recovery queued behind them", async () => {
  const events = [];
  const ctx = { createOperationCoordinator, isQuitting: false };
  vm.createContext(ctx);
  vm.runInContext(cut("let updateInstallPending", "async function applyPendingAntigravityConfiguration")
    + "this.ops = operationCoordinator", ctx);
  const { ops } = ctx;
  ctx.recoverySupervisor = createRecoverySupervisor({
    wrapTick: fn => ops.runExclusive("tick", fn, { pause: false }),
    inspectBots: async () => { events.push("check"); return []; },
  });
  const work = Promise.all(["restart", "save"].map(name => ops.runExclusive(name, async () => events.push(name))));
  const ok = await Promise.race([work.then(() => true), delay(300).then(() => false)]);
  assert.equal(ok, true);
  await ctx.recoverySupervisor.tick();
  await ctx.recoverySupervisor.stop();
  assert.deepEqual(events.slice(0, 2), ["restart", "save"]);
  assert.ok(events.includes("check"));
  assert.equal(ops.snapshot().queuedCount, 0);
});

function updaterFixture(t, inspect, launch) {
  const updater = new EventEmitter();
  const calls = { prepare: 0, launch: 0, rollback: 0 };
  updater.quitAndInstall = () => { calls.launch++; return launch?.(updater); };
  const svc = createUpdaterService({
    supported: true, updater, inspectBots: inspect,
    prepareInstall: async () => {
      calls.prepare++;
      return { rollback: async () => { calls.rollback++; } };
    },
  });
  svc.start();
  t.after(() => svc.stop());
  const download = () => updater.emit("update-downloaded", { version: "test" });
  download();
  return { calls, svc, download, updater };
}

test("reserve the install before asynchronous inspection and release it on failure", async t => {
  let n = 0;
  const { svc, calls } = updaterFixture(t, async () => {
    if (++n === 1) throw new Error("unreadable");
    await delay(10);
    return [];
  });
  await assert.rejects(svc.install(), /unreadable/);
  await Promise.all([svc.install(), svc.install()]);
  assert.deepEqual(calls, { prepare: 1, launch: 1, rollback: 0 });
});

test("an installer error event rolls back once and permits a retry", async t => {
  let fail = true;
  const { svc, calls, download } = updaterFixture(t, async () => [], u => {
    if (fail) u.emit("error", new Error("launch failed"));
  });
  await assert.rejects(svc.install(), /launch failed/);
  assert.equal(calls.rollback, 1);
  fail = false;
  download();
  await svc.install();
  assert.equal(calls.launch, 2);
});

test("late installer errors use the same rollback and do not fire twice", async t => {
  const { svc, calls, updater } = updaterFixture(t, async () => []);
  await svc.install();
  updater.emit("error", new Error("late"));
  updater.emit("error", new Error("duplicate"));
  await delay(10);
  assert.equal(calls.rollback, 1);
  assert.equal(svc.snapshot().status, "downloaded");
});

const os = require("node:os");
const { inspectDesktopUpgrade } = require("../src/main/services/upgrade-guard.cjs");
const recovery = require("../src/main/services/update-recovery.cjs");
const { posixRuntimePaths } = require("../src/main/services/supervisor.cjs");
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-68-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("desktop installer handles a fresh install but rejects unreadable task state", async t => {
  const root = temp(t);
  const inspect = async owners => owners.map(o => ({ pid:o.pid, status:"alive" }));
  assert.deepEqual(await inspectDesktopUpgrade(root, inspect), []);
  const cfg = path.join(root, "managed-bots", "B");
  const state = path.join(root, "runtime-localappdata", "CodexFeishuBridge", "instances", "B", "state");
  for (const dir of [cfg, state]) fs.mkdirSync(dir, { recursive:true });
  fs.writeFileSync(path.join(cfg, "bot.json"), '{"name":"B","autoStart":true}');
  fs.writeFileSync(path.join(state, "bridge.pid"), "42");
  fs.writeFileSync(path.join(state,"bridge.lock.json"), '{"instance":"B","entryPath":"bridge","pid":42,"tracksActiveRuns":true}');
  const file = path.join(state, "active-runs.json");
  await assert.rejects(inspectDesktopUpgrade(root, inspect));
  for (const value of ["", "{", "{}", '{"runs":[]}']) {
    fs.writeFileSync(file, value);
    await assert.rejects(inspectDesktopUpgrade(root, inspect));
  }
  fs.writeFileSync(file, '{"runs":{"a":{}}}');
  assert.equal((await inspectDesktopUpgrade(root, inspect))[0].activeRunCount,1);
  await assert.rejects(inspectDesktopUpgrade(root, async () => []));
});

test("an upgrade rejection is never escalated to a forced stop", async t => {
  const root = temp(t);
  const opts = { dataRoot:root, localAppData:root, idleStopTimeoutMs:60 };
  const {stateDir} = posixRuntimePaths(opts, "fake");
  const file = path.join(stateDir, "bridge.stop");
  // No real PID, fs or process methods in the simulated supervisor.
  const s = fs.readFileSync(path.join(__dirname, "../src/main/services/supervisor.cjs"), "utf8");
  let payload = "", forced = false;
  const stop = vm.runInNewContext(s.slice(s.indexOf("async function stopManagedBotDirect"), s.indexOf("function findManagedBot")) + "\nstopManagedBotDirect", {
    posixRuntimePaths, path, process:{platform:"win32"}, isProcessAlive:()=>true,
    crypto:require("node:crypto"),
    fs:{mkdirSync(){},writeFileSync(p,text){assert.notEqual(p,file);payload=text.trim();},
      linkSync(_,p){assert.equal(p,file);assert.equal(payload,"upgrade-if-idle:123");},readFileSync:()=>payload,rmSync(){}},
    require:()=>{forced=true;throw Error("unexpected force")}, setTimeout
  });
  await assert.rejects(stop({name:"fake",processId:123},opts), /空闲|拒绝|busy/);
  assert.equal(payload,"upgrade-if-idle:123");
  assert.equal(forced,false);
});

function installContext(t, overrides) {
  const root = temp(t);
  const ctx = { ...recovery, operationCoordinator:{runExclusive:(_,fn)=>fn()},
    managedDataRoot:()=>root,supervisorOptions:()=>({}),updateInstallPending:false,
    isQuitting:false,recoverySupervisor:null,protocolProxyService:null,
    inspectDesktopUpgrade:async()=>[{name:"A",processId:1},{name:"B",processId:2}],
    ...overrides };
  ctx.prepare = vm.runInNewContext(cut("async function prepareUpdateInstall", "function createDesktopUpdater") + "\nprepareUpdateInstall",ctx);
  return ctx;
}
test("rollback waits for slow stops, restores manual bots and retains failed names", async t => {
  const online = new Set(["A","B"]);
  const ctx = installContext(t, {
    stopManagedBot:async name => { if(name==="A")throw Error("busy");await delay(15);online.delete(name); },
    startManagedBot:async name => { online.add(name); },
  });
  await assert.rejects(ctx.prepare(["A","B"],"test",{A:1,B:2}),/busy/);
  await delay(25);
  assert.equal(online.size,2);
  assert.equal(recovery.readRecoveryMarker(ctx.managedDataRoot()),null);
  ctx.startManagedBot = async name => { if(name==="B") throw Error("offline"); };
  await assert.rejects(ctx.prepare(["A","B"],"test",{A:1,B:2}),/B/);
  assert.deepEqual(recovery.readRecoveryMarker(ctx.managedDataRoot()).botNames,["B"]);
  assert.equal(ctx.updateInstallPending,false);
});

function quitFixture(opts = {}) {
  const events = [];
  const ctx = {
    ...require("../src/main/services/lifecycle-helpers.cjs"), events, isQuitting: false,
    quitMode: null, quitInProgress: false, quitCleanupDone: false, updateInstallPending: false,
    smokeTest: false, capturePath: "", startupError: "", proxyStoppedForQuit: false, tray: {},
    mainWindow: { isDestroyed: () => false, isVisible: () => true, hide: () => events.push("hide") },
    app: { quit: () => events.push("quit") },
    protocolProxyService: { snapshot: () => ({ providerCount: 1 }), stop: async () => events.push("stop proxy") },
    recoverySupervisor: null, updaterService: null, operationCoordinator: createOperationCoordinator(),
    dialog: { showMessageBox: async (_, options) => { events.push(options?.detail || ""); return {response: 1}; },
      showErrorBox: (_, detail) => events.push(detail) },
    managedDataRoot: () => "", runtimeLocalAppData: () => "", supervisorOptions: () => ({}),
    inspectManagedBotsAsync: async () => [{ name: "A", online: true, activeRunCount: 1 }],
    cancelTrayWindowReleaseTimer() {}, scheduleTrayWindowRelease() {}, stopLegacyAdoptionTimer() {}, stopProviderConfigurationTimer() {},
    startManagedBot: async name => events.push("start " + name),
    ...opts,
  };
  ctx.request = vm.runInNewContext(cut("async function requestDesktopQuit", "function revealMainWindow") + "\nrequestDesktopQuit", ctx);
  return ctx;
}

test("both UI-only paths keep the provider proxy alive and the tray accessible", async () => {
  for (const mode of ["full", "ui-only"]) {
    const ctx = quitFixture();
    await ctx.request(mode);
    assert.ok(ctx.events.includes("hide"));
    assert.equal(ctx.events.includes("quit"), false);
    assert.equal(ctx.isQuitting, false);
  }
  const ctx = quitFixture({ protocolProxyService: null });
  await ctx.request("ui-only");
  assert.ok(ctx.events.includes("quit"));
});

test("failed inspection and partial stops cancel exit and restore stopped manual bots", async () => {
  const broken = quitFixture({ inspectManagedBotsAsync: async () => { throw Error("unreadable"); } });
  assert.equal((await broken.request()).cancelled, true);
  assert.ok(broken.events.join(" ").includes("unreadable"));
  const ctx = quitFixture({
    inspectManagedBotsAsync: async () => ["A", "B"].map(name => ({ name, online: true })),
    stopManagedBot: async name => { if (name === "B") throw Error("busy"); },
  });
  assert.equal((await ctx.request()).cancelled, true);
  assert.ok(ctx.events.includes("start A"));
  assert.match(ctx.events.join(" "), /B.*busy/);
  assert.equal(ctx.events.includes("stop proxy"), false);
  assert.equal(ctx.events.includes("quit"), false);
  assert.equal(ctx.quitInProgress, false);
});

test("a slow background refresh preserves edits and coalesces one stronger follow-up", async () => {
  const js = fs.readFileSync(path.join(__dirname, "../src/renderer/main.js"), "utf8");
  const block = (a,b) => js.slice(js.indexOf(a), js.indexOf(b,js.indexOf(a)));
  const document = { getElementById: () => null, querySelector: () => null };
  const calls = [], renders = [];
  const gate = Promise.withResolvers();
  let poll;
  const ctx = {
    document, isBotDrawerOpen: () => false, isCreateWizardOpen: () => false, isConfirmModalOpen: () => false,
    setInterval: cb => { poll = cb; }, store: {}, setState: s => renders.push(s.desktopState.value),
    api: { getState: async ({ force }) => { calls.push(force); if (!force) await gate.promise; return { value: force ? 2 : 1 }; } },
  };
  const refresh = vm.runInNewContext(block("let refreshInFlight", "function navigateTo")
    + block("export async function refreshState", "const sharedActions").replace("export ", "")
    + block("function isUserEditingForm", "export async function initApp") + "\nscheduleBackgroundPoll();refreshState", ctx);
  poll();
  document.activeElement = { tagName: "INPUT", id: "owner" };
  gate.resolve();
  await delay(5);
  assert.deepEqual(renders, []);
  document.activeElement = null;
  poll();
  const results = await Promise.all([refresh({force:true}), refresh({force:true})]);
  assert.deepEqual(calls, [false,false,true]);
  assert.equal(results[0].value,2);
  assert.equal(results[1].value,2);
  assert.equal(renders.at(-1),2);
});

test("only the cancelled script's own recovery id can restore stopped bots in an open desktop", async t => {
  const root = temp(t);
  recovery.writeRecoveryMarker(root, ["Manual", "Auto"], "test", { exclusive: true, recoveryId: "id1" });
  assert.throws(() => recovery.writeRecoveryMarker(root, [], "next", { exclusive: true }));
  const started = [];
  let listener;
  const coordinator = createOperationCoordinator();
  vm.runInNewContext(cut('app.on("second-instance"', "app.whenReady().then"), {
    ...recovery, app: { on: (_, fn) => { listener = fn; } },
    operationCoordinator: coordinator, managedDataRoot: () => root, supervisorOptions: () => ({}),
    startManagedBot: async name => { started.push(name); if (name === "Manual") throw Error("busy"); },
    isQuitting:false, updateInstallPending:false, startupError:"", console:{warn(){}},
  });
  listener({}, ["--restore-update-bots=id2"]);
  await coordinator.runExclusive("wait",async()=>{});
  assert.deepEqual(started,[]);
  listener({}, ["--restore-update-bots=id1"]);
  await coordinator.runExclusive("wait",async()=>{});
  assert.deepEqual(started,["Manual","Auto"]);
  const pending = recovery.readRecoveryMarker(root, true);
  assert.equal(pending.recoveryId, "id1");
  assert.deepEqual(pending.botNames, ["Manual"]);
});

test("Windows cancellation asks the running client to restore only after outstanding conditional stops", {
  skip: process.platform !== "win32",
}, () => {
  const ps = fs.readFileSync(path.join(__dirname, "../scripts/verify-installed-upgrade.ps1"), "utf8");
  const block = ps.slice(ps.indexOf("function Restore-CancelledUpgrade"), ps.indexOf("\ntry {", ps.indexOf("function Restore-CancelledUpgrade")));
  const cmd = [
    "$ErrorActionPreference = 'Stop'",
    "$requestedStops=@{'mock-stop'=90};$before=@{Manual=90;Other=91};$recoveryId='id1';$DataRoot='mock';$installedFullPath='mock'",
    "$script:check=0;$script:steps=@()",
    "function Get-Process($Id,$ErrorAction) { $script:steps+='settled' }",
    "function Test-Path($LiteralPath) { return $false }",
    "function Start-Sleep($Seconds,$Milliseconds) {}",
    "$launcher='Invoke-TestDesktopLauncher'",
    "function Invoke-TestDesktopLauncher($InstalledExecutable,$RecoveryId) { $script:steps+=\"restore:$InstalledExecutable/$RecoveryId\" }",
    "function Get-UpgradeSnapshot { $script:check++; if($script:check -gt 2){throw 'extra attempts'}; if ($script:check -eq 1){ return $null }; return [pscustomobject]@{bots=@([pscustomobject]@{name='Manual'},[pscustomobject]@{name='Other'})} }",
    block, "Restore-CancelledUpgrade", "$script:steps -join ';'",
  ].join("\n");
  const value = require("node:child_process").execFileSync("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(cmd,"utf16le").toString("base64")],
    {encoding:"utf8", windowsHide:true, timeout:12000});
  assert.equal(value.trim(),"settled;restore:mock/id1");
});

test("an installer failure surfaces any bots still awaiting recovery", async () => {
  const updater = new EventEmitter();
  updater.quitAndInstall = () => { throw Error("installer unavailable"); };
  const service = createUpdaterService({
    supported: true, updater, inspectBots: async () => [],
    prepareInstall: async () => ({ rollback: async () => { throw Error("manual-bot pending"); } }),
  });
  service.start();
  try {
    updater.emit("update-downloaded", {version:"test"});
    await assert.rejects(service.install(), /installer unavailable.*manual-bot pending/);
    assert.match(service.snapshot().error, /manual-bot pending/);
  } finally { service.stop(); }
});

test("a new process or task blocks installation before the proxy is stopped", async t => {
  const { ensureStopped } = require("../src/main/services/upgrade-guard.cjs");
  let proxyStops = 0;
  const ctx = installContext(t, {
    ensureStopped, protocolProxyService: {stop: async () => { proxyStops++; }},
    stopManagedBot: async () => {}, startManagedBot: async () => {},
  });
  const state = path.join(ctx.managedDataRoot(),"runtime-localappdata","CodexFeishuBridge","instances","later","state");
  fs.mkdirSync(state, {recursive:true});
  const active = path.join(state, "active-runs.json");
  fs.writeFileSync(active, '{"runs":{"new":{}}}');
  await assert.rejects(ctx.prepare(["A","B"],"test",{A:1,B:2}), /later/);
  fs.writeFileSync(active, '{"runs":{}}');
  fs.writeFileSync(path.join(state,"bridge.pid"), "5");
  await assert.rejects(ctx.prepare(["A","B"],"test",{A:1,B:2}), /later/);
  await assert.rejects(ctx.prepare(["A","B"],"test",{A:1,B:4}), /变化/);
  assert.equal(proxyStops,0);
});
