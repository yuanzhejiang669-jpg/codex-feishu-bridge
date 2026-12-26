$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Server = Join-Path $Root "src\server.mjs"
$Node = (Get-Command node).Source
$PortText = $env:BROWSER_CONTROL_EXTENSION_PORT
if (-not $PortText) { $PortText = "18795" }
$Port = [int]$PortText
if ($env:BROWSER_CONTROL_EXTENSION_BRIDGE -eq '0') { throw 'Extension bridge disabled by user configuration.' }
$bindAddress = $env:BROWSER_CONTROL_EXTENSION_HOST
if (-not $bindAddress) { $bindAddress = "127.0.0.1" }
# Never send the readiness token to an arbitrary host or follow a redirect.
$probeHost = switch ($bindAddress) {
    { $_ -in '127.0.0.1','localhost','0.0.0.0' } { '127.0.0.1'; break }
    { $_ -in '::1','::' } { '[::1]'; break }
    default { throw 'Cannot confirm extension ownership over a loopback endpoint.' }
}
function Get-VerifiedBridgeProcess([int]$ProcessId) {
    $info = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    $scriptPath = [regex]::Escape([string]$Server)
    if (-not $info -or $info.Name -ne 'node.exe' -or $info.ExecutablePath -ne $Node -or
        $info.CommandLine -notmatch ('^\s*(?:"[^"]*"|\S+)\s+(?:"' + $scriptPath + '"|' + $scriptPath + ')(?:\s|$)')) {
        throw "Cannot verify ownership of process $ProcessId."
    }
    $handle = Get-Process -Id $ProcessId -ErrorAction Stop
    if ([math]::Abs(($handle.StartTime - $info.CreationDate).TotalMilliseconds) -gt 1) { throw 'Process identity changed.' }
    return $handle
}
$CodexConfig = Join-Path $env:USERPROFILE ".codex\config.toml"
if (-not $env:BROWSER_CONTROL_EXTENSION_TOKEN -and (Test-Path $CodexConfig)) {
    $tokenLine = Select-String -Path $CodexConfig -Pattern 'BROWSER_CONTROL_EXTENSION_TOKEN\s*=' | Select-Object -First 1
    if ($tokenLine -and $tokenLine.Line -match 'BROWSER_CONTROL_EXTENSION_TOKEN\s*=\s*"([^"]+)"') {
        $env:BROWSER_CONTROL_EXTENSION_TOKEN = $Matches[1]
    }
}

$listeningAddresses = if ($bindAddress -eq 'localhost') { @('127.0.0.1','::1') } else { @($bindAddress) }
$connections = Get-NetTCPConnection -LocalAddress $listeningAddresses -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
foreach ($ownerId in @($connections | Select-Object -ExpandProperty OwningProcess -Unique)) {
    $process = Get-VerifiedBridgeProcess $ownerId
    try {
        $process.Kill()
        if (-not $process.WaitForExit(5000)) { throw 'Previous extension bridge has not stopped.' }
        Write-Output "Stopped browser-control-mcp bridge process $ownerId on port $Port"
    } finally { $process.Dispose() }
}

function Test-BridgeReady {
    try {
        $response = Invoke-RestMethod -MaximumRedirection 0 -Method Get "http://${probeHost}:$Port/" -TimeoutSec 2
        if (-not $response) { return $false }
        if ($env:BROWSER_CONTROL_EXTENSION_TOKEN) {
            $body = @{ id = "restart-health"; cmd = "get_health" } | ConvertTo-Json -Compress
            $headers = @{ "x-codex-browser-token" = $env:BROWSER_CONTROL_EXTENSION_TOKEN }
            $health = Invoke-RestMethod -MaximumRedirection 0 -Method Post "http://${probeHost}:$Port/link" -ContentType "application/json" -Headers $headers -Body $body -TimeoutSec 2
            return [bool]$health
        }
        return $true
    } catch {
        return $false
    }
}

function Start-BridgeProcess {
    $commandLine = "`"$Node`" `"$Server`""
    # WMI does not inherit the calling MCP's process environment. Forward only
    # the runtime paths and the bridge settings used by our readiness check.
    $environment = @{}
    $names = @(
        'SystemRoot','USERPROFILE','PATH','TEMP','TMP','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)',
        'BROWSER_CONTROL_HOST','BROWSER_CONTROL_PORT','BROWSER_CONTROL_EXTENSION_BRIDGE',
        'BROWSER_CONTROL_EXTENSION_HOST','BROWSER_CONTROL_EXTENSION_PORT','BROWSER_CONTROL_EXTENSION_REQUIRE_TOKEN',
        'BROWSER_CONTROL_EXTENSION_TOKEN','BROWSER_CONTROL_ALLOW_EXTENSION_CONTENT_SETTINGS',
        'BROWSER_CONTROL_ALLOW_EXTENSION_MANAGEMENT','BROWSER_CONTROL_ALLOW_UNSAFE_CSP',
        'BROWSER_CONTROL_OUTPUT_DIR','BROWSER_CONTROL_ALLOWED_OUTPUT_DIRS','BROWSER_CONTROL_BROWSER_HOME',
        'BROWSER_CONTROL_BROWSER_PATH','BROWSER_CONTROL_ALLOWED_BROWSER_PATHS'
    )
    foreach ($name in $names) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { $environment[$name] = $value }
    }
    try {
        $startup = New-CimInstance -ClientOnly -ClassName Win32_ProcessStartup -Property @{
            ShowWindow = [uint16]0
            CreateFlags = [uint32]8
            EnvironmentVariables = [string[]]@(foreach ($key in $environment.Keys) { '{0}={1}' -f $key, $environment[$key] })
        }
        $arguments = @{ CommandLine = $commandLine; CurrentDirectory = [string]$Root; ProcessStartupInformation = $startup }
        $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $arguments
        if (!$result.ReturnValue -and $result.ProcessId) { return [int]$result.ProcessId }
        Write-Warning "Browser service process unavailable. Trying a hidden launch."
    } catch {
        Write-Warning "Browser service startup could not be confirmed. Trying a hidden launch."
    }
    $child = Start-Process -FilePath $Node -ArgumentList ('"{0}"' -f $Server) -WorkingDirectory $Root -WindowStyle Hidden -PassThru
    try { return [int]$child.Id } finally { $child.Dispose() }
}

function Test-ProcessRunning($ProcessId) {
    return [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

$attempts = 3
for ($attempt = 1; $attempt -le $attempts; $attempt++) {
    $childId = Start-BridgeProcess
    Write-Output "Started browser-control-mcp bridge process $childId on port $Port (attempt $attempt/$attempts)"

    $deadline = (Get-Date).AddSeconds(10)
    do {
        Start-Sleep -Milliseconds 250
        if (-not (Test-ProcessRunning $childId)) { break }
        if (Test-BridgeReady) {
            if ($env:BROWSER_CONTROL_EXTENSION_TOKEN) {
                Write-Output "Bridge HTTP endpoint and token-authenticated link are reachable."
            } else {
                Write-Output "Bridge HTTP endpoint is reachable."
            }
            exit 0
        }
    } while ((Get-Date) -lt $deadline)

    if (-not (Test-ProcessRunning $childId)) {
        Write-Output "Bridge process $childId exited early"
    } else {
        $owned = Get-VerifiedBridgeProcess $childId
        try { $owned.Kill() } finally { $owned.Dispose() }
        Write-Output "Stopped unreachable browser-control-mcp bridge process $childId"
    }
    Start-Sleep -Seconds $attempt
}

throw "Bridge did not become reachable on port $Port after $attempts attempts"
