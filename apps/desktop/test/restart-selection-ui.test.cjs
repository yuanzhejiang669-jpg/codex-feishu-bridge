const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { inspectUpgradeState } = require("../scripts/upgrade-state.cjs");

const desktopRoot = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(desktopRoot, relative), "utf8");

test("ships selected safe and forced Bot restart controls through every desktop layer", () => {
  const html = read("src/renderer/index.html");
  const botsView = read("src/renderer/views/bots.js");
  const confirmModal = read("src/renderer/components/confirm-modal.js");
  const preload = read("src/preload/index.cjs");
  const main = read("src/main/index.cjs");

  for (const id of [
    "select-all-bots-button",
    "clear-all-bots-button",
    "safe-restart-bots-button",
    "force-restart-bots-button",
    "force-restart-dialog",
    "force-restart-confirm",
  ]) assert.match(botsView, new RegExp(id));
  assert.match(confirmModal, /openConfirmModal/);
  assert.match(botsView, /managed-bot-selection/);
  assert.match(botsView, /selectedManagedBotNames/);
  assert.match(botsView, /restartBots\(\{ names, force \}\)/);
  assert.match(preload, /desktop:restart-bots/);
  assert.match(main, /restartSelectedManagedBots/);
  assert.doesNotMatch(html, /restart-online-bots-button/);
  assert.doesNotMatch(botsView, /restart-online-bots-button/);
});

test("installed-upgrade verification scales its recovery window with managed Bot count", () => {
  const script = read("scripts/verify-installed-upgrade.ps1");
  assert.match(script, /\$recoveryTimeoutSeconds\s*=\s*\[Math\]::Max\(300, \(\$before\.Count \* 120\) \+ 90\)/);
  assert.match(script, /AddSeconds\(\$recoveryTimeoutSeconds\)/);
  assert.match(script, /\$notRestartedCount\s*=/);
  assert.match(script, /Where-Object \{ -not \$_\.restarted \}/);
  assert.match(script, /\$offlineCount -eq 0 -and \$notRestartedCount -eq 0/);
  assert.match(script, /\$stableSignature\s*=\s*\$null/);
  assert.doesNotMatch(script, /\$stableSignature\s*=\s*''/);
  assert.doesNotMatch(script, /AddMinutes\(5\)/);
});

test("installed-upgrade verification waits for idle, never force kills Bot PIDs and uses desktop recovery", () => {
  const script = read("scripts/verify-installed-upgrade.ps1");
  assert.match(script, /Idle wait timed out\. Upgrade cancelled/);
  assert.match(script, /Get-UpgradeSignature \$latest/);
  assert.match(script, /upgrade-if-idle:/);
  assert.match(script, /writeRecoveryMarker/);
  assert.doesNotMatch(script, /Stop-Process -Id \$processId -Force/);
  assert.match(script, /foreach \(\$name in \$before\.Keys \| Sort-Object\)/);
  const refused = script.indexOf("if ($remainingBots.Count) { throw");
  assert.ok(refused > 0 && refused < script.indexOf("Start-Process -FilePath $InstallerPath"));
});

test("Windows upgrade checks Explorer before shutdown and verifies the same independent desktop after recovery", () => {
  const ps = read("scripts/verify-installed-upgrade.ps1");
  const preflight = ps.indexOf("& $launcher -InstalledExecutable $installedFullPath -CheckOnly");
  assert.ok(preflight > 0 && preflight < ps.indexOf("writeRecoveryMarker"));
  assert.doesNotMatch(ps, /Start-Process[^\n]*\$installedFullPath/);
  assert.match(ps, /\$desktopMain = \(& \$launcher -InstalledExecutable \$installedFullPath\)/);
  assert.ok(ps.lastIndexOf("-VerifyOnly") > ps.indexOf("TotalSeconds -ge 60"));
  assert.match(ps, /\$desktopProcessHandle\.HasExited/);
  assert.match(ps, /\$confirmed\.pid -ne \$desktopMain\.pid/);
  assert.match(ps, /\$confirmed\.parentPid -ne \$desktopMain\.parentPid/);
});

test("interactive Windows launch survives exit of PowerShell without a console or background flags", {
  skip: process.platform !== "win32" || process.env.CFB_TEST_EXPLORER !== "1",
}, async t => {
  // Use a short-lived windowless test binary. Never launch or close a real client.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb desktop launch-"));
  const target = path.join(root, "Codex Feishu Bridge.exe");
  const launcher = path.join(desktopRoot, "scripts", "launch-installed-client.ps1");
  const source = path.join(root, "probe.cs");
  const options = { cwd: root, windowsHide: true, encoding: "utf8", timeout: 30000 };
  const launch = (...args) => execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-File", launcher, "-InstalledExecutable", target, ...args,
  ], options);
  t.after(async () => {
    fs.writeFileSync(path.join(root, "done"), "");
    for (let i = 0; i < 100 && fs.existsSync(target); i++) {
      try { fs.unlinkSync(target); } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(source, `
    using System;
    using System.IO;
    using System.Threading;
    class Probe {
      [System.Runtime.InteropServices.DllImport("kernel32.dll")]
      static extern IntPtr GetConsoleWindow();
      static void Main(string[] args) {
        if (args.Length != 0 || GetConsoleWindow() != IntPtr.Zero) return;
        File.WriteAllText("ready", System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
        for (int i = 0; i < 300 && !File.Exists("done"); ++i) Thread.Sleep(100);
      }
    }`);
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  execFileSync(compiler, ["/nologo", "/target:winexe", "/out:" + target, source], options);
  assert.equal(launch("-CheckOnly").trim(), "");
  assert.ok(!fs.existsSync(path.join(root, "ready")));
  const started = JSON.parse(launch());
  // The first PowerShell process has exited. Check from another process.
  const after = JSON.parse(launch("-VerifyOnly"));
  assert.equal(after.pid, Number(fs.readFileSync(path.join(root, "ready"), "utf8")));
  assert.ok(after.parentPid > 0);
  assert.deepEqual(after, started);
});

test("upgrade inspects real instance paths, non-null runs and verified Bridge owners", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-upgrade-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "managed-bots", "bot");
  const state = path.join(root, "runtime-localappdata", "CodexFeishuBridge", "instances", "bot", "state");
  const active = path.join(state, "active-runs.json");
  const lock = path.join(state, "bridge.lock.json");
  const inspect = () => inspectUpgradeState(root, () => [{ pid: 104, status: "alive" }]);
  fs.mkdirSync(config, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(config, "bot.json"), JSON.stringify({ name: "bot", autoStart: true, runtimeRoot: config }));
  fs.writeFileSync(path.join(state, "bridge.pid"), "104");
  const owner = { pid: 104, entryPath: "codex-feishu-bridge.mjs", instance: "bot" };
  fs.writeFileSync(lock, JSON.stringify(owner));
  assert.throws(inspect, /Missing active/);
  fs.writeFileSync(path.join(state, "launch-config.json"), "{}");
  assert.equal(inspect().bots[0].firstRun, true);
  fs.writeFileSync(lock, JSON.stringify({ ...owner, tracksActiveRuns: true }));
  assert.throws(inspect, /Missing active/);
  fs.writeFileSync(active, '\uFEFF{"runs":{"active":{},"empty":null}}');
  assert.equal(inspect().active, 1);
  assert.throws(() => inspectUpgradeState(root, () => [{ pid: 104, status: "unknown" }]), /Cannot verify/);
  fs.writeFileSync(active, '{"runs":{}}');
  assert.equal(inspect().active, 0);
  for (const content of ["bad", "{}", '{"runs":[]}', '{"runs":null}']) {
    fs.writeFileSync(active, content);
    assert.throws(inspect);
  }
  fs.writeFileSync(active, '{"runs":{}}');
  fs.writeFileSync(lock, JSON.stringify({ ...owner, pid: 105 }));
  assert.throws(inspect, /identity/);
});

test("S33 standalone upgrade fences desktop auto-recovery while preserving the final idle and restart checks", () => {
  const ps = read("scripts/verify-installed-upgrade.ps1");
  const lock = ps.indexOf("Lock-BridgeLaunchConfigs $latest");
  const inspect = ps.indexOf("$locked = Get-UpgradeSnapshot");
  const stop = ps.indexOf("foreach ($bot in $locked.bots)");
  const desktopExited = ps.indexOf("Installed desktop client did not exit");
  const release = ps.indexOf("Unlock-BridgeLaunchConfigs $launchGuards");
  const installer = ps.indexOf("Start-Process -FilePath $InstallerPath");
  assert.ok(lock > ps.indexOf("$latest = Get-UpgradeSnapshot") && lock < inspect && inspect < stop);
  assert.match(ps.slice(inspect, stop), /\$locked\.active -or \(Get-UpgradeSignature \$locked\) -ne \$idleSignature/);
  assert.match(ps.slice(stop, desktopExited), /A Bridge restarted during shutdown/);
  assert.ok(desktopExited < release && release < installer);
  assert.match(ps.slice(release, installer), /Installer changed during shutdown/);
  assert.match(ps.slice(release, installer), /Assert-BotsStopped/);
  assert.match(ps.slice(installer), /finally\s*\{\s*Unlock-BridgeLaunchConfigs \$launchGuards/);
});

test("S33 a concurrent desktop launch is blocked before spawn and works after cancellation, including a partial guard", {
  skip: process.platform !== "win32",
}, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb guard "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = path.join(desktopRoot, "src/main/services/supervisor.cjs");
  const probe = path.join(root, "probe.cjs");
  const instances = path.join(root, "CodexFeishuBridge", "instances");
  const file = name => path.join(instances, name, "state", "launch-config.json");
  for (const name of ["one", "two"]) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), JSON.stringify({ instance: name, sample: 7 }));
  }
  fs.writeFileSync(probe, [
    'const {startManagedBotDirect}=require(process.env.CFB_TEST_SERVICE);',
    'const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");',
    'const blocked=process.argv[2]==="locked";',
    '(async()=>{for(const name of ["one","two"]){',
    '  const file=path.join(__dirname,"CodexFeishuBridge","instances",name,"state","launch-config.json");',
    '  let spawns=0;',
    '  const options={localAppData:__dirname,dataRoot:__dirname,larkCliPath:"fixture",platform:"linux",nodePath:"fixture",engineRoot:__dirname,',
    '    spawnProcess:()=>{spawns++;throw Error("spawn-test-only")}};',
    '  const launch=()=>startManagedBotDirect({name,workspace:__dirname,engine:"codex"},__dirname,options);',
    '  if(blocked){',
    '    await assert.rejects(launch,err=>["EPERM","EBUSY","EACCES"].includes(err.code));',
    '    assert.equal(spawns,0); assert.equal(JSON.parse(fs.readFileSync(file)).sample,7);',
    '    assert.throws(()=>fs.rmSync(file),err=>["EPERM","EACCES","EBUSY"].includes(err.code));',
    '  }else{await assert.rejects(launch,/spawn-test-only/);assert.equal(spawns,1)}',
    '}})().catch(e=>{console.error(e);process.exitCode=1})',
  ].join("\n"));
  const script = read("scripts/verify-installed-upgrade.ps1");
  const block = script.slice(script.indexOf("function Lock-BridgeLaunchConfigs"), script.indexOf("function Restore-CancelledUpgrade"));
  const cmd = [
    "$ErrorActionPreference='Stop'",
    block,
    "$ProgressPreference='SilentlyContinue'; $env:NODE_TEST_CONTEXT=$null",
    "$handles=[System.Collections.Generic.List[IO.FileStream]]::new()",
    "$one=[pscustomobject]@{name='one'}; $two=[pscustomobject]@{name='two'}",
    "$both=[pscustomobject]@{bots=@($one,$two)}",
    "try { Lock-BridgeLaunchConfigs $both $env:CFB_TEST_ROOT $handles",
    "  & $env:CFB_TEST_NODE $env:CFB_TEST_PROBE locked; if($LASTEXITCODE){throw 'guard failed'}",
    "} finally { Unlock-BridgeLaunchConfigs $handles }",
    "$broken=[pscustomobject]@{bots=@($one,[pscustomobject]@{name='missing'})}",
    "$failed=$false",
    "try { Lock-BridgeLaunchConfigs $broken $env:CFB_TEST_ROOT $handles } catch { $failed=$true } finally { Unlock-BridgeLaunchConfigs $handles }",
    "if(!$failed -or $handles.Count){throw 'partial guard failure'}",
    "& $env:CFB_TEST_NODE $env:CFB_TEST_PROBE released; if($LASTEXITCODE){throw 'blocked recovery'}",
  ].join("\n");
  execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(cmd, "utf16le").toString("base64"),
  ], { windowsHide: true, timeout: 20000, cwd: root, env: {
    ...process.env, CFB_TEST_ROOT: instances, CFB_TEST_PROBE: probe, CFB_TEST_NODE: process.execPath, CFB_TEST_SERVICE: service,
  } });
  for (const name of ["one","two"]) assert.equal(JSON.parse(fs.readFileSync(file(name))).instance, name);
});
