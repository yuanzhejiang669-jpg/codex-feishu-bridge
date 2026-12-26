param(
  [string]$HostName = "127.0.0.1",
  [int]$DefaultPort = 8788,
  [int]$ApiDeepSeekPort = 8789,
  [int]$StartupWaitSeconds = 20,
  [switch]$ApplyLegacyReasoningPatch
)

$ErrorActionPreference = "Stop"

$dataRoot = Join-Path $env:LOCALAPPDATA "CodexFeishuBridge\mimo2codex-proxies"
$logDir = Join-Path $dataRoot "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-ProxyLog {
  param([string]$Message)
  $line = "{0} {1}" -f (Get-Date).ToString("o"), $Message
  Add-Content -LiteralPath (Join-Path $logDir "watchdog.log") -Value $line -Encoding UTF8
}

function Import-UserEnvIfMissing {
  param([string[]]$Names)
  foreach ($name in $Names) {
    $current = [Environment]::GetEnvironmentVariable($name, "Process")
    if (-not [string]::IsNullOrWhiteSpace($current)) {
      continue
    }
    $userValue = [Environment]::GetEnvironmentVariable($name, "User")
    if ([string]::IsNullOrWhiteSpace($userValue)) {
      continue
    }
    [Environment]::SetEnvironmentVariable($name, $userValue, "Process")
  }
}

function ConvertTo-ProcessArgument {
  param([string]$Value)
  if ($Value -notmatch '[\s"]') { return $Value }
  return '"' + ($Value -replace '\\', '\\' -replace '"', '\"') + '"'
}

function Get-Mimo2CodexLaunch {
  $node = Get-Command "node.exe" -ErrorAction SilentlyContinue
  $moduleCli = Join-Path $env:APPDATA "npm\node_modules\mimo2codex\dist\cli.js"
  if ($node -and (Test-Path -LiteralPath $moduleCli)) {
    return @{
      FilePath = $node.Source
      PrefixArgs = @($moduleCli)
      Kind = "node"
    }
  }

  $cmd = Get-Command "mimo2codex.cmd" -ErrorAction SilentlyContinue
  if (-not $cmd) {
    $cmdPath = Join-Path $env:APPDATA "npm\mimo2codex.cmd"
    if (Test-Path -LiteralPath $cmdPath) {
      $cmd = @{ Source = $cmdPath }
    }
  }
  if ($cmd) {
    return @{
      FilePath = "cmd.exe"
      PrefixArgs = @("/d", "/s", "/c", "`"$($cmd.Source)`"")
      Kind = "cmd"
    }
  }

  throw "mimo2codex was not found. Install it with: npm install -g mimo2codex"
}

function Update-Mimo2CodexFileIfNeeded {
  param(
    [string]$Path,
    [scriptblock]$Patch
  )

  if (-not (Test-Path -LiteralPath $Path)) {
    Write-ProxyLog "mimo2codex patch skipped missing file: $Path"
    return
  }

  $raw = [IO.File]::ReadAllBytes($Path)
  $bom = $raw.Length -ge 3 -and $raw[0] -eq 239 -and $raw[1] -eq 187 -and $raw[2] -eq 191
  $encoding = [Text.UTF8Encoding]::new($bom, $true)
  $original = $encoding.GetString($raw).TrimStart([char]0xFEFF)
  $eol = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }
  $normalized = $original.Replace("`r`n", "`n")
  if ($eol.Length -eq 2 -and $original -cne $normalized.Replace("`n", $eol)) {
    Write-ProxyLog "mimo2codex patch skipped mixed line endings: $Path"
    return
  }
  $updated = & $Patch $normalized
  if ($updated -ceq $normalized) {
    Write-ProxyLog "mimo2codex unchanged (already patched or unknown layout): $Path"
    return
  }
  $tmp = $Path + "." + [guid]::NewGuid().ToString("N") + ".tmp"
  try {
    [IO.File]::WriteAllText($tmp, $updated.Replace("`n", $eol), $encoding)
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Path)) -cne [Convert]::ToBase64String($raw)) {
      throw "mimo2codex provider changed during patch"
    }
    [IO.File]::Replace($tmp, $Path, [NullString]::Value)
  } finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
  }
  Write-ProxyLog "mimo2codex patched: $Path"
}

function Set-SingleReasoningBlock {
  param([string]$Text, [string]$From, [string]$To)
  $from = $From.Replace("`r`n", "`n")
  $to = $To.Replace("`r`n", "`n")
  $count = [regex]::Matches($Text, [regex]::Escape($from)).Count
  if ($count -gt 1) { throw "mimo2codex provider layout ambiguous, skipped" }
  return $Text.Replace($from, $to)
}

function Ensure-Mimo2CodexReasoningPolicy {
  $moduleRoot = Join-Path $env:APPDATA "npm\node_modules\mimo2codex"
  $deepseekProvider = Join-Path $moduleRoot "dist\providers\deepseek.js"
  $genericProvider = Join-Path $moduleRoot "dist\providers\generic.js"

  Update-Mimo2CodexFileIfNeeded -Path $deepseekProvider -Patch {
    param([string]$text)
    $text = Set-SingleReasoningBlock -Text $text -From @'
    if (chat.reasoning_effort === "xhigh") {
        chat.reasoning_effort = "max";
    }
'@ -To ""
    $text = Set-SingleReasoningBlock -Text $text -From @'
    if (chat.thinking?.type === "disabled") {
        if (chat.reasoning_effort === "none") {
            delete chat.reasoning_effort;
        }
    }
    else if (chat.reasoning_effort === undefined) {
        chat.reasoning_effort = "high";
    }
'@ -To @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
    }
    else if (chat.reasoning_effort === undefined) {
        chat.reasoning_effort = "medium";
    }
'@
    $text = Set-SingleReasoningBlock -Text $text -From @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
    }
    else {
        chat.reasoning_effort = "max";
    }
'@ -To @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
    }
    else if (chat.reasoning_effort === undefined) {
        chat.reasoning_effort = "medium";
    }
'@
    return $text
  }

  Update-Mimo2CodexFileIfNeeded -Path $genericProvider -Patch {
    param([string]$text)
    $text = Set-SingleReasoningBlock -Text $text -From @'
    if (chat.reasoning_effort === "xhigh") {
        chat.reasoning_effort = "max";
    }
'@ -To @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
        return chat;
    }
    if (chat.reasoning_effort === undefined) {
        chat.reasoning_effort = "medium";
    }
'@
    $text = Set-SingleReasoningBlock -Text $text -From @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
        return chat;
    }
    chat.reasoning_effort = "max";
'@ -To @'
    if (chat.thinking?.type === "disabled") {
        delete chat.reasoning_effort;
        return chat;
    }
    if (chat.reasoning_effort === undefined) {
        chat.reasoning_effort = "medium";
    }
'@
    return $text
  }
}

function Test-TcpPort {
  param(
    [string]$HostValue,
    [int]$Port
  )
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect($HostValue, $Port, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(1000, $false)) {
      return $false
    }
    $client.EndConnect($async)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Get-Mimo2CodexProcessesByPort {
  param([int]$Port)
  $pattern = "(?i)mimo2codex"
  $portPattern = "(?i)(?:--port\s+|--port=)$Port(?:\s|$)"
  $processes = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='cmd.exe'" -ErrorAction SilentlyContinue
  @($processes | Where-Object {
    $cmd = [string]$_.CommandLine
    $cmd -match $pattern -and $cmd -match $portPattern
  })
}

function Stop-DuplicateProxyProcesses {
  param(
    [int]$Port,
    [object[]]$Processes
  )
  if (@($Processes).Count -le 1) { return @($Processes) }

  $ordered = @($Processes | Sort-Object CreationDate)
  $keep = $ordered[0]
  foreach ($duplicate in @($ordered | Select-Object -Skip 1)) {
    try {
      Stop-Process -Id ([int]$duplicate.ProcessId) -Force -ErrorAction Stop
      Write-ProxyLog "stopped duplicate mimo2codex process port=$Port pid=$($duplicate.ProcessId)"
    } catch {
      Write-ProxyLog "failed to stop duplicate process port=$Port pid=$($duplicate.ProcessId): $($_.Exception.Message)"
    }
  }
  return @($keep)
}

function Stop-StaleProxyProcesses {
  param(
    [int]$Port,
    [object[]]$Processes
  )
  foreach ($processInfo in @($Processes)) {
    try {
      Stop-Process -Id ([int]$processInfo.ProcessId) -Force -ErrorAction Stop
      Write-ProxyLog "stopped stale mimo2codex process port=$Port pid=$($processInfo.ProcessId)"
    } catch {
      Write-ProxyLog "failed to stop stale process port=$Port pid=$($processInfo.ProcessId): $($_.Exception.Message)"
    }
  }
}

function Start-Mimo2CodexProxy {
  param(
    [string]$Name,
    [int]$Port,
    [string[]]$Arguments
  )

  $matching = @(Get-Mimo2CodexProcessesByPort -Port $Port)
  if (Test-TcpPort -HostValue $HostName -Port $Port) {
    $pidText = if (@($matching).Count -gt 0) { (@($matching | Select-Object -ExpandProperty ProcessId) -join ",") } else { "unknown" }
    Write-ProxyLog "healthy $Name port=$Port pid=$pidText"
    return
  }

  if (@($matching).Count -gt 0) {
    Stop-StaleProxyProcesses -Port $Port -Processes $matching
  }

  $launch = Get-Mimo2CodexLaunch
  $allArgs = @($launch.PrefixArgs) + @($Arguments)
  $stdout = Join-Path $logDir "$Name.out.log"
  $stderr = Join-Path $logDir "$Name.err.log"

  $process = Start-Process `
    -FilePath $launch.FilePath `
    -ArgumentList (($allArgs | ForEach-Object { ConvertTo-ProcessArgument $_ }) -join " ") `
    -WorkingDirectory $PSScriptRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdout `
    -RedirectStandardError $stderr `
    -PassThru

  Write-ProxyLog "started $Name port=$Port pid=$($process.Id)"

  $deadline = (Get-Date).AddSeconds($StartupWaitSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-TcpPort -HostValue $HostName -Port $Port) {
      Write-ProxyLog "ready $Name port=$Port pid=$($process.Id)"
      return
    }
    Start-Sleep -Milliseconds 500
  }

  Write-ProxyLog "start timeout $Name port=$Port pid=$($process.Id)"
}

Import-UserEnvIfMissing @(
  "MIMO2CODEX_KEY",
  "DEEPSEEK_API_KEY",
  "DS_API_KEY",
  "APIDEEPSEEK_API_KEY",
  "KIMI_API_KEY",
  "GLM_API_KEY",
  "XAI_API_KEY"
)

if ($ApplyLegacyReasoningPatch) { Ensure-Mimo2CodexReasoningPolicy }

Start-Mimo2CodexProxy `
  -Name "mimo2codex-8788" `
  -Port $DefaultPort `
  -Arguments @("--model", "ds", "--host", $HostName, "--port", [string]$DefaultPort)

Start-Mimo2CodexProxy `
  -Name "mimo2codex-apideepseek-8789" `
  -Port $ApiDeepSeekPort `
  -Arguments @(
    "--no-load-env",
    "--data-dir",
    (Join-Path $env:USERPROFILE ".mimo2codex-apideepseek"),
    "--model",
    "apideepseek",
    "--host",
    $HostName,
    "--port",
    [string]$ApiDeepSeekPort
  )
