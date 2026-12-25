param(
  [string]$Name = "",
  [string]$LarkProfile = "",
  [string]$Workspace = "",
  [string]$CodexHome = "",
  [string]$DesktopCodexHome = "",
  [string]$Sandbox = "",
  [ValidateSet("app-server", "auto", "exec")]
  [string]$RunMode = "app-server",
  [string]$Reasoning = "",
  [string]$EventKeys = "im.message.receive_v1",
  [int]$CodexTimeoutSeconds = 0,
  [int]$CodexIdleTimeoutSeconds = 0,
  [int]$ListLimit = 100,
  [int]$MaxConcurrent = 1,
  [int]$CardThrottleMs = 400,
  [switch]$NoCard,
  [switch]$DebugCards,
  [switch]$ShowFinalSteps,
  [switch]$HideFinalSteps,
  [switch]$ReplyToMessage,
  [switch]$NoThreadReply,
  [switch]$ThreadReply,
  [switch]$EnableMcp,
  [switch]$DisableMcp,
  [switch]$Foreground,
  [ValidateSet('codex', 'claude', 'antigravity')][string]$AgentEngine = 'codex'
)

$ErrorActionPreference = "Stop"

$script = Join-Path $PSScriptRoot "codex-feishu-bridge.mjs"
$workspaceWasProvided = $Workspace.Trim().Length -gt 0
$codexHomeWasProvided = $CodexHome.Trim().Length -gt 0
$desktopCodexHomeWasProvided = $DesktopCodexHome.Trim().Length -gt 0
function Get-SafeInstanceName([string]$RawName) {
  $safe = ($RawName.Trim() -replace '[^A-Za-z0-9_.-]', '-').Trim('-')
  if (-not $safe) {
    throw "Instance name contains no usable characters: $RawName"
  }
  return $safe
}

$baseDataRoot = Join-Path $env:LOCALAPPDATA "CodexFeishuBridge"
if ($Name.Trim()) {
  $safeName = Get-SafeInstanceName $Name
  $dataRoot = Join-Path (Join-Path $baseDataRoot "instances") $safeName
  if (-not $Workspace.Trim()) {
    $Workspace = Join-Path (Join-Path $env:USERPROFILE "Documents\Codex\workspaces") ("feishu-bridge-" + $safeName)
  }
} else {
  $safeName = ""
  $dataRoot = $baseDataRoot
  if (-not $Workspace.Trim()) {
    $Workspace = Join-Path (Join-Path $env:USERPROFILE "Documents\Codex\workspaces") "feishu-bridge"
  }
}

$stateDir = Join-Path $dataRoot "state"
$logDir = Join-Path $dataRoot "logs"
$pidFile = Join-Path $stateDir "bridge.pid"
$lockFile = Join-Path $stateDir "bridge.lock.json"
$launchConfigFile = Join-Path $stateDir "launch-config.json"
$stdoutLog = Join-Path $logDir "bridge.stdout.log"
$stderrLog = Join-Path $logDir "bridge.stderr.log"

New-Item -ItemType Directory -Force -Path $stateDir, $logDir | Out-Null
if ([string]::IsNullOrWhiteSpace($env:PLAYWRIGHT_MCP_USER_DATA_DIR)) {
  $env:PLAYWRIGHT_MCP_USER_DATA_DIR = Join-Path $stateDir "browser-profiles\cloakbrowser"
}
if ([string]::IsNullOrWhiteSpace($env:PLAYWRIGHT_MCP_OUTPUT_DIR)) {
  $env:PLAYWRIGHT_MCP_OUTPUT_DIR = Join-Path $stateDir "browser-output\cloakbrowser"
}

function Read-JsonFile {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  try {
    return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Get-SavedLarkProfile {
  param([string]$InstanceName)

  $config = Read-JsonFile $launchConfigFile
  if ($config -and [string]$config.larkProfile -and ([string]$config.larkProfile).Trim()) {
    return ([string]$config.larkProfile).Trim()
  }

  $lock = Read-JsonFile $lockFile
  if ($lock -and [string]$lock.larkProfile) {
    $profile = ([string]$lock.larkProfile).Trim()
    if ($profile -and $profile -ne "default") {
      return $profile
    }
  }

  if ($InstanceName -match '^codex-assistant-(?:old\d+|\d+)$') {
    return $InstanceName
  }

  return ""
}

function Save-LaunchConfig {
  param(
    [string]$InstanceName,
    [string]$WorkspacePath,
    [string]$Profile,
    [string]$CodexHomePath,
    [string]$DesktopCodexHomePath
  )

  $payload = [ordered]@{
    instance = if ($InstanceName) { $InstanceName } else { "default" }
    workspace = $WorkspacePath
    larkProfile = $Profile
    codexHome = $CodexHomePath
    desktopCodexHome = $DesktopCodexHomePath
    updatedAt = (Get-Date).ToString("o")
  }
  $payload | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $launchConfigFile -Encoding UTF8
}

$savedLaunchConfig = Read-JsonFile $launchConfigFile
if (-not $workspaceWasProvided -and $savedLaunchConfig -and [string]$savedLaunchConfig.workspace -and ([string]$savedLaunchConfig.workspace).Trim()) {
  $Workspace = ([string]$savedLaunchConfig.workspace).Trim()
}
if (-not $codexHomeWasProvided -and $savedLaunchConfig -and [string]$savedLaunchConfig.codexHome -and ([string]$savedLaunchConfig.codexHome).Trim()) {
  $CodexHome = ([string]$savedLaunchConfig.codexHome).Trim()
}
if (-not $desktopCodexHomeWasProvided -and $savedLaunchConfig -and [string]$savedLaunchConfig.desktopCodexHome -and ([string]$savedLaunchConfig.desktopCodexHome).Trim()) {
  $DesktopCodexHome = ([string]$savedLaunchConfig.desktopCodexHome).Trim()
}
New-Item -ItemType Directory -Force -Path $Workspace | Out-Null

$resolvedLarkProfile = $LarkProfile.Trim()
if (-not $resolvedLarkProfile) {
  $resolvedLarkProfile = Get-SavedLarkProfile $safeName
}

$resolvedWorkspace = (Resolve-Path -LiteralPath $Workspace).Path
$resolvedCodexHome = ""
if ($CodexHome.Trim()) {
  New-Item -ItemType Directory -Force -Path $CodexHome | Out-Null
  $resolvedCodexHome = (Resolve-Path -LiteralPath $CodexHome).Path
} else {
  $defaultCodexHome = Join-Path $env:USERPROFILE ".codex"
  New-Item -ItemType Directory -Force -Path $defaultCodexHome | Out-Null
  $resolvedCodexHome = (Resolve-Path -LiteralPath $defaultCodexHome).Path
}

$resolvedDesktopCodexHome = ""
if ($DesktopCodexHome.Trim()) {
  New-Item -ItemType Directory -Force -Path $DesktopCodexHome | Out-Null
  $resolvedDesktopCodexHome = (Resolve-Path -LiteralPath $DesktopCodexHome).Path
}
Save-LaunchConfig -InstanceName $safeName -WorkspacePath $resolvedWorkspace -Profile $resolvedLarkProfile -CodexHomePath $resolvedCodexHome -DesktopCodexHomePath $resolvedDesktopCodexHome

function Resolve-OfficialCodexCliBin {
  $packages = @(Get-AppxPackage -Name "OpenAI.Codex" -ErrorAction SilentlyContinue)
  foreach ($package in ($packages | Sort-Object Version -Descending)) {
    if (-not $package.InstallLocation) {
      continue
    }
    $resourcesDir = Join-Path $package.InstallLocation "app\resources"
    $candidate = Join-Path $resourcesDir "codex.exe"
    if (Test-Path -LiteralPath $candidate) {
      $cacheRoot = Join-Path $env:LOCALAPPDATA "CodexFeishuBridge\official-codex-cli"
      $cacheDir = Join-Path $cacheRoot $package.PackageFullName
      $cacheCandidate = Join-Path $cacheDir "codex.exe"
      New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
      $resourceExecutables = @(Get-ChildItem -LiteralPath $resourcesDir -File -Filter "*.exe" -ErrorAction SilentlyContinue)
      foreach ($sourceItem in $resourceExecutables) {
        $cachedFile = Join-Path $cacheDir $sourceItem.Name
        $cacheItem = Get-Item -LiteralPath $cachedFile -ErrorAction SilentlyContinue
        if (-not $cacheItem -or $cacheItem.Length -ne $sourceItem.Length -or $cacheItem.LastWriteTimeUtc -lt $sourceItem.LastWriteTimeUtc) {
          Copy-Item -LiteralPath $sourceItem.FullName -Destination $cachedFile -Force
        }
      }
      return (Resolve-Path -LiteralPath $cacheCandidate).Path
    }
  }

  return $null
}

function Test-IsBridgeOfficialCodexCliCache([string]$PathValue) {
  if (-not $PathValue) { return $false }
  $cacheRoot = Join-Path $env:LOCALAPPDATA "CodexFeishuBridge\official-codex-cli"
  $cacheRootWithSlash = (Join-Path $cacheRoot "")
  try {
    $resolved = (Resolve-Path -LiteralPath $PathValue -ErrorAction Stop).Path
  } catch {
    $resolved = $PathValue
  }
  return $resolved.StartsWith($cacheRootWithSlash, [System.StringComparison]::OrdinalIgnoreCase)
}

function Resolve-CodexCliBin {
  $installed = & node (Join-Path $PSScriptRoot 'scripts/resolve-installed-codex.cjs')
  if ($LASTEXITCODE -eq 2) { throw 'Explicit Codex runtime is unavailable; correct CODEX_CLI_BIN before starting.' }
  if ($LASTEXITCODE -ne 0) { throw 'Codex CLI discovery failed.' }
  if ($installed) { return ([string]$installed).Trim() }
  $officialCandidate = Resolve-OfficialCodexCliBin

  if ($env:CODEX_CLI_BIN) {
    if (Test-Path -LiteralPath $env:CODEX_CLI_BIN) {
      $envCandidate = (Resolve-Path -LiteralPath $env:CODEX_CLI_BIN).Path
      if (-not (Test-IsBridgeOfficialCodexCliCache $envCandidate)) {
        return $envCandidate
      }
      if (-not $officialCandidate -or [string]::Equals($envCandidate, $officialCandidate, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $envCandidate
      }
      Write-Warning "Ignoring stale CODEX_CLI_BIN official cache: $envCandidate; using latest Codex app package: $officialCandidate"
    } else {
      Write-Warning "CODEX_CLI_BIN is set but not found: $env:CODEX_CLI_BIN"
    }
  }

  if ($officialCandidate) { return $officialCandidate }

  $pathCandidate = Get-Command "codex.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($pathCandidate) {
    return $pathCandidate.Source
  }

  $cmdCandidate = Get-Command "codex.cmd" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmdCandidate) {
    return $cmdCandidate.Source
  }

  return $null
}

if (Test-Path $pidFile) {
  $identityJson = & node.exe (Join-Path $PSScriptRoot 'src/runtime/bridge-process-identity.cjs') --state $stateDir
  $identityExit = $LASTEXITCODE
  $identity = $identityJson | ConvertFrom-Json
  if ($identityExit -eq 0) {
    Write-Host "Codex Feishu Bridge is already running. PID: $($identity.pid)"
    Write-Host "Log: $stdoutLog"
    exit 0
  }
  if ($identityExit -ne 3) { throw $identity.error }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

$env:CODEX_FEISHU_WORKSPACE = $resolvedWorkspace
$env:CODEX_FEISHU_ENGINE = $AgentEngine
$env:CODEX_FEISHU_INSTANCE_NAME = if ($safeName) { $safeName } else { "default" }
$env:CODEX_HOME = $resolvedCodexHome
if ($resolvedDesktopCodexHome) {
  $env:CODEX_FEISHU_DESKTOP_CODEX_HOME = $resolvedDesktopCodexHome
} else {
  Remove-Item Env:CODEX_FEISHU_DESKTOP_CODEX_HOME -ErrorAction SilentlyContinue
}
if ($resolvedLarkProfile) {
  $env:CODEX_FEISHU_LARK_PROFILE = $resolvedLarkProfile
} else {
  Remove-Item Env:CODEX_FEISHU_LARK_PROFILE -ErrorAction SilentlyContinue
}
if ($Sandbox) { $env:CODEX_FEISHU_SANDBOX = $Sandbox }
# Explicit switches win. Do not overwrite inherited user preferences with
# launcher defaults (including a configured MCP opt-out or time budget).
if ($PSBoundParameters.ContainsKey("RunMode") -or -not $env:CODEX_FEISHU_RUN_MODE) {
  $env:CODEX_FEISHU_RUN_MODE = $RunMode
}
if ($PSBoundParameters.ContainsKey("EventKeys") -or -not $env:CODEX_FEISHU_EVENT_KEYS) {
  $env:CODEX_FEISHU_EVENT_KEYS = $EventKeys.Trim()
}
if ($PSBoundParameters.ContainsKey("Reasoning")) {
  $env:CODEX_FEISHU_REASONING = $Reasoning.Trim()
}
if ($PSBoundParameters.ContainsKey("CodexTimeoutSeconds") -or -not $env:CODEX_FEISHU_CODEX_TIMEOUT_MS) {
  $env:CODEX_FEISHU_CODEX_TIMEOUT_MS = [string]([long]$CodexTimeoutSeconds * 1000)
}
if ($PSBoundParameters.ContainsKey("CodexIdleTimeoutSeconds") -or -not $env:CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS) {
  $env:CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS = [string]([long]$CodexIdleTimeoutSeconds * 1000)
}
if ($PSBoundParameters.ContainsKey("ListLimit") -or -not $env:CODEX_FEISHU_LIST_LIMIT) {
  $env:CODEX_FEISHU_LIST_LIMIT = [string]$ListLimit
}
if ($PSBoundParameters.ContainsKey("DisableMcp") -or $PSBoundParameters.ContainsKey("EnableMcp") -or -not $env:CODEX_FEISHU_DISABLE_MCP) {
  $env:CODEX_FEISHU_DISABLE_MCP = if ($DisableMcp) { "1" } else { "0" }
}
if ($PSBoundParameters.ContainsKey("MaxConcurrent")) {
  $env:CODEX_FEISHU_MAX_CONCURRENT = [string]$MaxConcurrent
}
if ($PSBoundParameters.ContainsKey("NoCard") -or -not $env:CODEX_FEISHU_CARD_MODE) {
  $env:CODEX_FEISHU_CARD_MODE = if ($NoCard) { "0" } else { "1" }
}
if ($PSBoundParameters.ContainsKey("CardThrottleMs") -or -not $env:CODEX_FEISHU_CARD_THROTTLE_MS) {
  $env:CODEX_FEISHU_CARD_THROTTLE_MS = [string]$CardThrottleMs
}
if ($PSBoundParameters.ContainsKey("DebugCards") -or -not $env:CODEX_FEISHU_CARD_DEBUG) {
  $env:CODEX_FEISHU_CARD_DEBUG = if ($DebugCards) { "1" } else { "0" }
}
if ($PSBoundParameters.ContainsKey("HideFinalSteps") -or $PSBoundParameters.ContainsKey("ShowFinalSteps") -or -not $env:CODEX_FEISHU_SHOW_FINAL_STEPS) {
  $env:CODEX_FEISHU_SHOW_FINAL_STEPS = if ($HideFinalSteps) { "0" } else { "1" }
}
if ($PSBoundParameters.ContainsKey("ReplyToMessage") -or -not $env:CODEX_FEISHU_REPLY_TO_MESSAGE) {
  $env:CODEX_FEISHU_REPLY_TO_MESSAGE = if ($ReplyToMessage) { "1" } else { "0" }
}
if ($PSBoundParameters.ContainsKey("ThreadReply") -or $PSBoundParameters.ContainsKey("NoThreadReply") -or -not $env:CODEX_FEISHU_REPLY_IN_THREAD) {
  $env:CODEX_FEISHU_REPLY_IN_THREAD = if ($ThreadReply -and -not $NoThreadReply) { "1" } else { "0" }
}
$env:CODEX_FEISHU_STATE_DIR = $stateDir
$env:CODEX_FEISHU_LOG_DIR = $logDir

function Import-UserEnvIfMissing {
  param([string[]]$Names)
  foreach ($rawName in $Names) {
    $name = ([string]$rawName).Trim()
    if (-not $name) {
      continue
    }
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

$envKeysToImport = @(
  "SUB2API_API_KEY",
  "LTHOME_API_KEY",
  "MUYUAN_API_KEY",
  "ANYROUTER_API_KEY",
  "ICOE_API_KEY",
  "CLIPROXY_API_KEY",
  "MIMO2CODEX_KEY",
  "DEEPSEEK_API_KEY",
  "DS_API_KEY",
  "APIDEEPSEEK_API_KEY",
  "KIMI_API_KEY",
  "GLM_API_KEY",
  "XAI_API_KEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_USE_ENV_PROXY"
)

$codexConfigFile = Join-Path $resolvedCodexHome "config.toml"
if (Test-Path -LiteralPath $codexConfigFile) {
  try {
    $configLines = Get-Content -LiteralPath $codexConfigFile -ErrorAction Stop
    foreach ($line in @($configLines)) {
      if ($line -match '^\s*env_key\s*=\s*["'']?([^"'']+)["'']?\s*$') {
        $envKeysToImport += $Matches[1]
      }
    }
  } catch {
    Write-Warning "Failed to read provider env_key values from Codex config: $($_.Exception.Message)"
  }
}

Import-UserEnvIfMissing ($envKeysToImport | Sort-Object -Unique)

$hasProxyEnv = -not [string]::IsNullOrWhiteSpace($env:HTTP_PROXY) -or -not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY) -or -not [string]::IsNullOrWhiteSpace($env:ALL_PROXY)
if ($hasProxyEnv -and [string]::IsNullOrWhiteSpace($env:NODE_USE_ENV_PROXY)) {
  $env:NODE_USE_ENV_PROXY = "1"
}

$resolvedCodexCli = if ($AgentEngine -eq 'codex') { Resolve-CodexCliBin } else { $null }
if ($resolvedCodexCli) {
  $env:CODEX_CLI_BIN = $resolvedCodexCli
}

if ($Foreground) {
  node $script
  exit $LASTEXITCODE
}

$process = Start-Process `
  -FilePath "node" `
  -ArgumentList ('"' + ($script -replace '"', '\"') + '"') `
  -WorkingDirectory $PSScriptRoot `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -WindowStyle Hidden `
  -PassThru

Start-Sleep -Seconds 2
if (Test-Path $pidFile) {
  $bridgePid = (Get-Content -LiteralPath $pidFile -Raw).Trim()
} else {
  $bridgePid = [string]$process.Id
}

Write-Host "Codex Feishu Bridge started. PID: $bridgePid"
Write-Host "Instance: $($env:CODEX_FEISHU_INSTANCE_NAME)"
Write-Host "Lark profile: $(if ($env:CODEX_FEISHU_LARK_PROFILE) { $env:CODEX_FEISHU_LARK_PROFILE } else { 'default/current' })"
Write-Host "Workspace: $($env:CODEX_FEISHU_WORKSPACE)"
Write-Host "Codex home: $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { 'default' })"
Write-Host "Desktop Codex home: $(if ($env:CODEX_FEISHU_DESKTOP_CODEX_HOME) { $env:CODEX_FEISHU_DESKTOP_CODEX_HOME } else { 'disabled' })"
Write-Host "Codex CLI: $($env:CODEX_CLI_BIN)"
Write-Host "Run mode: $($env:CODEX_FEISHU_RUN_MODE)"
Write-Host "Sandbox: $($env:CODEX_FEISHU_SANDBOX)"
Write-Host "Reasoning: $(if ($env:CODEX_FEISHU_REASONING) { $env:CODEX_FEISHU_REASONING } else { 'native default' })"
Write-Host "Event keys: $($env:CODEX_FEISHU_EVENT_KEYS)"
Write-Host "Total timeout (ms or duration, 0 = native): $($env:CODEX_FEISHU_CODEX_TIMEOUT_MS)"
Write-Host "Idle timeout (ms or duration, 0 = native): $($env:CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS)"
Write-Host "List limit: $($env:CODEX_FEISHU_LIST_LIMIT)"
Write-Host "MCP: $(if ($env:CODEX_FEISHU_DISABLE_MCP.Trim() -in @('0','false','off','no','')) { 'enabled' } elseif ($env:CODEX_FEISHU_DISABLE_MCP.Trim() -in @('1','true','on','yes')) { 'disabled' } else { 'invalid setting' })"
Write-Host "Card throttle: $($env:CODEX_FEISHU_CARD_THROTTLE_MS)ms"
Write-Host "Final steps: $($env:CODEX_FEISHU_SHOW_FINAL_STEPS)"
Write-Host "Main log: $(Join-Path $logDir 'codex-feishu-bridge.log')"
Write-Host "Stdout log: $stdoutLog"
Write-Host "Stderr log: $stderrLog"
