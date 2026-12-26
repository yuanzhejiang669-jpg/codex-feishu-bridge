import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
function run(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb health "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prg = String.raw`
$ErrorActionPreference = "Stop"
$env:APPDATA = $env:CFB_TEST_DIR
function Import-Definitions([string]$File, [string[]]$Names) {
  $problems = $tokens = $null
  $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $env:CFB_ROOT $File), [ref]$tokens, [ref]$problems)
  if ($problems.Count) { throw [string]($problems | Out-String) }
  foreach ($item in $ast.FindAll({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $Names
  }, $true)) { . ([scriptblock]::Create($item.Extent.Text)) }
}
` + source;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(prg, "utf16le").toString("base64")], { timeout: 25000, encoding: "utf8", windowsHide: true,
    cwd: dir, env: { ...process.env, CFB_TEST_DIR: dir, CFB_ROOT: root, PSModuleAnalysisCachePath: path.join(dir, "cache") } });
  assert.equal(result.status, 0, String(result.error || "") + " " + result.stderr.slice(0, 1400));
}
const windows = { skip: process.platform !== "win32" };
test("activity records distinguish missing, idle, busy and unreadable states", windows, t => run(t, String.raw`
. (Join-Path $env:CFB_ROOT 'scripts\bridge-health.ps1')
. Import-Definitions "doctor-codex-feishu-bridge.ps1" @()
. Import-Definitions "apps\desktop\scripts\verify-installed-upgrade.ps1" @()
$file = Join-Path $env:CFB_TEST_DIR 'active.json'
if ((Get-ActiveRunCount $file) -ne -1 -or (Get-ActiveRunCount $file -AllowMissing) -ne 0) { throw 'missing state' }
foreach ($record in @('{','null','{"runs":[]}','{"foo":{}}','{}')) {
  [IO.File]::WriteAllText($file,$record)
  if ((Get-ActiveRunCount $file) -ne -1) { throw 'invalid state treated as idle' }
}
[IO.File]::WriteAllText($file,'{"runs":{},"pendingCardRepairs":{"a":{}}}')
if ((Get-ActiveRunCount $file) -ne 0) { throw 'empty' }
[IO.File]::WriteAllText($file,'{"runs":{"a":{},"b":{}}}')
if ((Get-ActiveRunCount $file) -ne 2) { throw 'busy' }
`));
test("watchdog drains both pipes, runs a script from a spaced path and limits probe time", windows, t => run(t, String.raw`
. Import-Definitions 'watch-codex-feishu-bridge.ps1' @('Invoke-ProcessWithTimeout','ConvertTo-ProcessArgument')
$exe = (Get-Command node.exe).Source
$r = Invoke-ProcessWithTimeout $exe @('-e', 'process.stdout.write("x".repeat(150000)); process.stderr.write("y".repeat(500000))') 5000
if ($r.TimedOut -or $r.Stdout.Length -ne 150000 -or $r.Stderr.Length -ne 500000) { throw 'pipe drain' }
$r = Invoke-ProcessWithTimeout $exe @('-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'a b\', 'x"z', '')
if ($r.Stdout -cne '["a b\\","x\"z",""]') { throw ('argument quoting ' + $r.Stdout) }
$r = Invoke-ProcessWithTimeout $exe @('-e','setTimeout(()=>{},10000)') 200
if (-not $r.TimedOut) { throw 'timeout' }
$batch = Join-Path $env:CFB_TEST_DIR 'sample wrapper.cmd'
[IO.File]::WriteAllText($batch, '@echo %~2')
$r = Invoke-ProcessWithTimeout $batch @('--profile','user profile') 10000
if ($r.Stdout.Trim() -cne 'user profile') { throw ('wrapper failure ' + $r.Stderr) }
$r = Invoke-ProcessWithTimeout $exe @('-e','process.exit(6)') 5000 -ExitOnly
if ($r.ExitCode -ne 6 -or $r.TimedOut) { throw 'launcher status' }
`));
test("an inconclusive consumer status is distinct from a confirmed missing subscription", windows, t => run(t, String.raw`
. Import-Definitions 'watch-codex-feishu-bridge.ps1' @('Test-LarkConsumer','Get-ExpectedEventKeys')
function Get-LarkCliCommand { return 'dummy' }
function Invoke-ProcessWithTimeout { return $response }
$LarkProfile = 'dummy'
$EventKeys = 'im.message.receive_v1'
$response = @{ ExitCode = 0; Stdout = '{"apps":[]}' }
$r = Test-LarkConsumer
if ($r.Ok -or $r.Unknown) { throw 'empty' }
$response.Stdout = '{"apps":[{"running":true,"consumers":[{"event_key":"im.message.receive_v1","pid":44}]}]}'
if (-not (Test-LarkConsumer).Ok) { throw 'running' }
foreach ($value in @('{}','invalid','{"apps":[{}]}')) {
  $response.Stdout = $value
  if (-not (Test-LarkConsumer).Unknown) { throw 'invalid' }
}
$response.Stdout = '{"apps":[]}'
$response.ExitCode = 2
if (-not (Test-LarkConsumer).Unknown) { throw 'exit' }
`));
test("the opt-in legacy provider patch is exact, unique, idempotent and retains CRLF or LF", windows, t => run(t, String.raw`
. Import-Definitions 'start-mimo2codex-proxies.ps1' @('Ensure-Mimo2CodexReasoningPolicy','Set-SingleReasoningBlock','Update-Mimo2CodexFileIfNeeded')
function Write-ProxyLog {}
$folder = Join-Path $env:APPDATA 'npm\node_modules\mimo2codex\dist\providers'
[void][IO.Directory]::CreateDirectory($folder)
$target = Join-Path $folder 'generic.js'
foreach ($sep in @([string][char]10, ([string][char]13 + [char]10))) {
  $content = @('    if (chat.reasoning_effort === "xhigh") {','        chat.reasoning_effort = "max";','    }') -join $sep
  [IO.File]::WriteAllText($target,$content)
  Ensure-Mimo2CodexReasoningPolicy
  $saved = [IO.File]::ReadAllText($target)
  if ($saved -notmatch '"medium"' -or -not $saved.Contains($sep) -or $saved.Contains('xhigh')) { throw 'unexpected patch' }
  Ensure-Mimo2CodexReasoningPolicy
  if ([IO.File]::ReadAllText($target) -cne $saved) { throw 'repeat' }
  [IO.File]::WriteAllText($target,$content + $sep + $content)
  $caught = $false
  try { Ensure-Mimo2CodexReasoningPolicy } catch { $caught = $true }
  if (-not $caught) { throw 'ambiguous' }
}
`));
