[CmdletBinding(DefaultParameterSetName='Install')]
param(
    [Parameter(Mandatory = $true, ParameterSetName='Install')]
    [string]$InstallerPath,
    [Parameter(Mandatory = $true, ParameterSetName='Install')]
    [string]$ExpectedVersion,
    [Parameter(Mandatory = $true, ParameterSetName='Install')]
    [ValidatePattern('^[a-fA-F0-9]{64}$')]
    [string]$ExpectedSha256,
    [Parameter(Mandatory = $true, ParameterSetName='Inspect')]
    [switch]$CheckOnly,
    [ValidateRange(0, 86400)]
    [int]$WaitForIdleSeconds = 0,
    [string]$InstalledExecutable,
    [string]$DataRoot
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# A managed Bot inherits a private LOCALAPPDATA inside the real data root.
$localRoot = $env:LOCALAPPDATA
if ((Split-Path $localRoot -Leaf) -eq 'runtime-localappdata' -and
    (Split-Path (Split-Path $localRoot -Parent) -Leaf) -eq 'CodexFeishuBridgeDesktop') {
    $localRoot = Split-Path (Split-Path $localRoot -Parent) -Parent
}
if (-not $DataRoot) { $DataRoot = Join-Path $localRoot 'CodexFeishuBridgeDesktop' }
if (-not $InstalledExecutable) {
    $InstalledExecutable = Join-Path $localRoot 'Programs\Codex Feishu Bridge\Codex Feishu Bridge.exe'
}
$installedFullPath = (Resolve-Path -LiteralPath $InstalledExecutable).Path
$node = Join-Path (Split-Path $installedFullPath -Parent) 'resources\tools\node.exe'
$inspector = Join-Path $PSScriptRoot 'upgrade-state.cjs'
$launcher = Join-Path $PSScriptRoot 'launch-installed-client.ps1'
$runtimeRoot = Join-Path $DataRoot 'runtime-localappdata\CodexFeishuBridge\instances'

function Get-UpgradeSnapshot {
    $json = if ($CheckOnly) { & $node $inspector $DataRoot --coverage-only } else { & $node $inspector $DataRoot }
    if ($LASTEXITCODE -ne 0 -or -not $json) { throw 'Cannot verify runtime state. Upgrade blocked.' }
    $snapshot = $json | ConvertFrom-Json
    if ($snapshot.bots -isnot [array] -or $null -eq $snapshot.active) { throw 'Incomplete runtime snapshot' }
    if (-not $CheckOnly -and -not $snapshot.bots.Count) { throw 'Cannot verify restart without online Bots' }
    if ($snapshot.executionFingerprint -notmatch '^[0-9a-f]{64}$') { throw 'Missing Bot execution permissions fingerprint' }
    return $snapshot
}

function Get-UpgradeSignature($Snapshot) {
    return $Snapshot.executionFingerprint + '|' + ((@($Snapshot.bots | Sort-Object name | ForEach-Object { "$($_.name):$($_.pid)" })) -join '|')
}

if (-not $CheckOnly) {
    $InstallerPath = (Resolve-Path -LiteralPath $InstallerPath).Path
    if ((Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash -ne $ExpectedSha256) {
        throw 'Installer checksum mismatch'
    }
}
$deadline = (Get-Date).AddSeconds($WaitForIdleSeconds)
$idleSignature = $null
while ($true) {
    $snapshot = Get-UpgradeSnapshot
    if ($CheckOnly -and $WaitForIdleSeconds -eq 0) {
        $snapshot | ConvertTo-Json -Depth 4
        return
    }
    if ($WaitForIdleSeconds -gt 0 -and (Get-Date) -ge $deadline) { throw 'Idle wait timed out. Upgrade cancelled.' }
    if ($snapshot.active -eq 0) {
        $signature = Get-UpgradeSignature $snapshot
        if ($signature -eq $idleSignature) { break }
        $idleSignature = $signature
    } else {
        $idleSignature = $null
        if ($WaitForIdleSeconds -eq 0) { throw "Upgrade blocked by $($snapshot.active) active run(s)" }
    }
    Start-Sleep -Seconds 2
}
if ($CheckOnly) { $snapshot | ConvertTo-Json -Depth 4; return }
$before = @{}
foreach ($bot in $snapshot.bots) { $before[$bot.name] = $bot.pid }
if ((Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash -ne $ExpectedSha256) {
    throw 'Installer changed while waiting'
}
# Confirm the interactive desktop is reachable before creating a recovery marker or stopping any Bot.
& $launcher -InstalledExecutable $installedFullPath -CheckOnly
$desktopSession = (Get-Process -Id $PID).SessionId
if (Get-Process -Name 'Codex Feishu Bridge' -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -eq $installedFullPath -and $_.SessionId -ne $desktopSession
}) { throw 'The desktop client is running in another session. Upgrade cancelled.' }
$latest = Get-UpgradeSnapshot
if ($latest.active -or (Get-UpgradeSignature $latest) -ne $idleSignature) {
    throw 'Bot activity or identity changed before shutdown. Upgrade cancelled.'
}

# Use the same recovery marker as the desktop updater, including manually started Bots.
$recovery = Join-Path $PSScriptRoot '..\src\main\services\update-recovery.cjs'
$recoveryId = [guid]::NewGuid().ToString('N')
$prepare = "const r=require(process.argv[1]);const [root,version,recoveryId,...names]=process.argv.slice(2);if(r.readRecoveryMarker(root,true))throw Error('Previous update pending');r.writeRecoveryMarker(root,names,version,{exclusive:true,recoveryId})"
$names = @($before.Keys)
& $node -e $prepare $recovery $DataRoot $ExpectedVersion $recoveryId @names
if ($LASTEXITCODE -ne 0) { throw 'Could not prepare managed Bot recovery' }

$requestedStops = @{}
$launchGuards = [System.Collections.Generic.List[IO.FileStream]]::new()
$installVerified = $false
$guard = Join-Path $PSScriptRoot '..\src\main\services\upgrade-guard.cjs'
function Assert-BotsStopped {
    & $node -e "require(process.argv[1]).ensureStopped(process.argv[2])" $guard $DataRoot
    if ($LASTEXITCODE -ne 0) { throw 'Bot state changed during shutdown. Upgrade cancelled.' }
}
# Both legacy and current desktop supervisors replace launch-config.json
# before spawning a detached Bridge. Pin the existing file against replacement
# during the stop window. Readers and the Bot's own idle check remain available.
function Lock-BridgeLaunchConfigs($Snapshot, $Root, $Handles) {
    foreach ($item in $Snapshot.bots) {
        $state = Join-Path (Join-Path $Root $item.name) 'state'
        $file = Join-Path $state 'launch-config.json'
        if ((Get-Item -LiteralPath $state -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
            (Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Linked launch configuration: $($item.name)"
        }
        $Handles.Add([IO.File]::Open($file, 'Open', 'Read', 'Read'))
        $launch = [IO.File]::ReadAllText($file) | ConvertFrom-Json
        if ($launch.instance -cne $item.name) {
            throw "Launch configuration identity mismatch: $($item.name)"
        }
    }
}
function Unlock-BridgeLaunchConfigs($Handles) {
    foreach ($handle in $Handles) { $handle.Dispose() }
    $Handles.Clear()
}
function Restore-CancelledUpgrade {
    # A later Bot may have refused while an earlier stop was still in flight.
    $settleUntil = (Get-Date).AddSeconds(15)
    foreach ($file in $requestedStops.Keys) {
        $botPid = $requestedStops[$file]
        while ((Get-Date) -lt $settleUntil -and (Get-Process -Id $botPid -ErrorAction SilentlyContinue)) {
            Start-Sleep -Milliseconds 250
        }
        if ((Test-Path -LiteralPath $file) -and [IO.File]::ReadAllText($file).Trim() -ceq "upgrade-if-idle:$botPid") {
            Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
        }
    }
    $clear = "const r=require(process.argv[1]);const [root,id]=process.argv.slice(2);if(r.readRecoveryMarker(root,true)?.recoveryId===id)r.clearRecoveryMarker(root)"
    $checkUntil = (Get-Date).AddSeconds([Math]::Max(90, $before.Count * 30))
    $notified = $false
    do {
        $check = $null
        try { $check = Get-UpgradeSnapshot } catch { }
        if ($check -and -not @($before.Keys | Where-Object { $_ -notin $check.bots.name }).Count) {
            if (-not $notified) {
                & $node -e $clear $recovery $DataRoot $recoveryId
                if ($LASTEXITCODE -ne 0) { throw 'Cannot clear completed recovery marker' }
            }
            if (-not (Test-Path -LiteralPath (Join-Path $DataRoot 'pending-update-recovery.json'))) { return }
        }
        if (-not $notified) {
            & $launcher -InstalledExecutable $installedFullPath -RecoveryId $recoveryId
            $notified = $true
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $checkUntil)
    throw 'Bot recovery could not be confirmed. Check pending-update-recovery.json and the installed client.'
}
try {
    Lock-BridgeLaunchConfigs $latest $runtimeRoot $launchGuards
    $locked = Get-UpgradeSnapshot
    if ($locked.active -or (Get-UpgradeSignature $locked) -ne $idleSignature) {
        throw 'Bot activity or identity changed while reserving launch configurations.'
    }
    foreach ($bot in $locked.bots) {
        $stateDir = Join-Path (Join-Path $runtimeRoot $bot.name) 'state'
        $pidText = [IO.File]::ReadAllText((Join-Path $stateDir 'bridge.pid')).Trim()
        if ($pidText -ne [string]$bot.pid) { throw "Bot changed before stop: $($bot.name)" }
        $activeFile = Join-Path $stateDir 'active-runs.json'
        if (-not $bot.firstRun -or (Test-Path -LiteralPath $activeFile)) {
            $active = [IO.File]::ReadAllText($activeFile) | ConvertFrom-Json
            if ($active.runs -isnot [pscustomobject] -or
                @($active.runs.PSObject.Properties | Where-Object { $null -ne $_.Value }).Count) {
                throw "Bot became busy before stop: $($bot.name)"
            }
        }
        $stop = Join-Path $stateDir 'bridge.stop'
        $request = [Text.Encoding]::ASCII.GetBytes("upgrade-if-idle:$($bot.pid)")
        $pendingStop = Join-Path $stateDir ("bridge.stop." + $recoveryId + ".tmp")
        $stream = [IO.File]::Open($pendingStop, 'CreateNew', 'Write', 'None')
        try {
            try { $stream.Write($request, 0, $request.Length) } finally { $stream.Dispose() }
            [IO.File]::Move($pendingStop, $stop)
            $requestedStops[$stop] = $bot.pid
        } finally {
            if (Test-Path -LiteralPath $pendingStop) { Remove-Item -LiteralPath $pendingStop -ErrorAction SilentlyContinue }
        }
    }
    $stopDeadline = (Get-Date).AddSeconds(15)
    do {
        $remainingBots = @(Get-Process -Id ([int[]]$before.Values) -ErrorAction SilentlyContinue)
        if (-not $remainingBots.Count) { break }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $stopDeadline)
    if ($remainingBots.Count) { throw 'At least one Bridge declined to stop. Upgrade cancelled.' }
    foreach ($bot in $latest.bots) {
        $stateDir = Join-Path (Join-Path $runtimeRoot $bot.name) 'state'
        if (Test-Path -LiteralPath (Join-Path $stateDir 'bridge.pid')) { throw 'A Bridge restarted during shutdown' }
    }
    Assert-BotsStopped
    $desktopProcesses = Get-CimInstance Win32_Process | Where-Object {
        $_.SessionId -eq $desktopSession -and $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath).Equals($installedFullPath, [StringComparison]::OrdinalIgnoreCase)
    }
    foreach ($desktopProcess in $desktopProcesses) {
        Stop-Process -Id $desktopProcess.ProcessId -Force -ErrorAction SilentlyContinue
    }

    $deadline = (Get-Date).AddSeconds(15)
    do {
        $remaining = Get-CimInstance Win32_Process | Where-Object {
            $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath).Equals($installedFullPath, [StringComparison]::OrdinalIgnoreCase)
        }
        if (-not $remaining) { break }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if ($remaining) { throw 'Installed desktop client did not exit before upgrade' }

    Assert-BotsStopped
    Unlock-BridgeLaunchConfigs $launchGuards
    if ((Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash -ne $ExpectedSha256) {
        throw 'Installer changed during shutdown'
    }
    Assert-BotsStopped
    $installer = Start-Process -FilePath $InstallerPath -ArgumentList @('/S') -WindowStyle Hidden -Wait -PassThru
    if ($installer.ExitCode -ne 0) {
        throw "Installer failed with exit code $($installer.ExitCode)"
    }

    function Normalize-ReleaseVersion([string]$Value) {
        if ($Value -match '^(\d+)\.(\d+)(?:\.(\d+))?(?:\.0)?$') {
            $patch = if ($null -ne $Matches[3] -and $Matches[3] -ne '') { [int]$Matches[3] } else { 0 }
            return "$([int]$Matches[1]).$([int]$Matches[2]).$patch"
        }
        return $Value.Trim()
    }

    $installedVersion = (Get-Item -LiteralPath $InstalledExecutable).VersionInfo.ProductVersion
    if ((Normalize-ReleaseVersion $installedVersion) -ne (Normalize-ReleaseVersion $ExpectedVersion)) {
        throw "Installed executable version mismatch: expected $ExpectedVersion, actual $installedVersion"
    }

    # The NSIS appId (and therefore its uninstall key) stays fixed across the rename.
    $uninstall = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\b45c75ab-9460-5829-bd9d-6c299cca9287' -ErrorAction SilentlyContinue
    if ($uninstall -and (($uninstall.DisplayIcon -replace ',0$', '').Trim('"') -ne $installedFullPath)) {
        throw 'Windows uninstall registry points at a different executable'
    }
    if ($null -eq $uninstall -or (Normalize-ReleaseVersion $uninstall.DisplayVersion) -ne (Normalize-ReleaseVersion $ExpectedVersion)) {
        throw "Windows uninstall registry version mismatch: $($uninstall.DisplayVersion)"
    }
    $installVerified = $true
} finally {
    Unlock-BridgeLaunchConfigs $launchGuards
    # If the install failed after closing the desktop, relaunch the current version.
    $stillRunning = Get-CimInstance Win32_Process -Filter "Name='Codex Feishu Bridge.exe'" | Where-Object {
        $_.SessionId -eq $desktopSession -and $_.ExecutablePath -eq $installedFullPath -and $_.CommandLine -notmatch '--type='
    }
    if (-not $stillRunning -and (Test-Path -LiteralPath $installedFullPath)) {
        $desktopMain = (& $launcher -InstalledExecutable $installedFullPath) | ConvertFrom-Json
    } elseif (-not $installVerified -and $stillRunning) {
        Restore-CancelledUpgrade
    } elseif ($installVerified) {
        $desktopMain = (& $launcher -InstalledExecutable $installedFullPath -VerifyOnly) | ConvertFrom-Json
    }
}
if (-not $desktopMain.pid) { throw 'Upgraded desktop client did not start' }
$desktopProcessHandle = Get-Process -Id $desktopMain.pid -ErrorAction Stop

$recoveryTimeoutSeconds = [Math]::Max(300, ($before.Count * 120) + 90)
$recoveryDeadline = (Get-Date).AddSeconds($recoveryTimeoutSeconds)
$stableSince = $null
$stableSignature = $null
do {
    if ($desktopProcessHandle.HasExited) { throw 'Desktop client exited during Bot recovery' }
    try { $restarted = Get-UpgradeSnapshot } catch {
        $stableSince = $null
        $stableSignature = $null
        Start-Sleep -Seconds 2
        continue
    }
    if ($restarted.executionFingerprint -ne $snapshot.executionFingerprint) { throw 'Bot execution permissions changed during upgrade' }
    $botRows = foreach ($name in $before.Keys | Sort-Object) {
        $current = $restarted.bots | Where-Object { $_.name -eq $name } | Select-Object -First 1
        [pscustomobject]@{
            name = $name
            previousProcessId = $before[$name]
            processId = [int]$current.pid
            online = $null -ne $current
            restarted = $null -ne $current -and $current.pid -ne $before[$name]
        }
    }
    $offlineCount = @($botRows | Where-Object { -not $_.online }).Count
    $notRestartedCount = @($botRows | Where-Object { -not $_.restarted }).Count
    $signature = (@($botRows | Sort-Object name | ForEach-Object { "$($_.name):$($_.processId)" })) -join '|'
    if ($offlineCount -eq 0 -and $notRestartedCount -eq 0) {
        if ($stableSignature -ne $signature) {
            $stableSignature = $signature
            $stableSince = Get-Date
        }
        if (((Get-Date) - $stableSince).TotalSeconds -ge 60) { break }
    } else {
        $stableSince = $null
        $stableSignature = $null
    }
    Start-Sleep -Seconds 2
} while ((Get-Date) -lt $recoveryDeadline)
if (@($botRows | Where-Object { -not $_.online }).Count -gt 0 -or @($botRows | Where-Object { -not $_.restarted }).Count -gt 0 -or $null -eq $stableSince -or ((Get-Date) - $stableSince).TotalSeconds -lt 60) {
    $offlineNames = ($botRows | Where-Object { -not $_.online } | Select-Object -ExpandProperty name) -join ', '
    $notRestartedNames = ($botRows | Where-Object { -not $_.restarted } | Select-Object -ExpandProperty name) -join ', '
    throw "Managed Bots did not restart and remain stable for 60 seconds within ${recoveryTimeoutSeconds}s; offline=[$offlineNames]; notRestarted=[$notRestartedNames]"
}

$confirmed = (& $launcher -InstalledExecutable $installedFullPath -VerifyOnly) | ConvertFrom-Json
if ($desktopProcessHandle.HasExited -or $confirmed.pid -ne $desktopMain.pid -or $confirmed.parentPid -ne $desktopMain.parentPid) {
    throw 'Desktop process changed during Bot recovery'
}
[pscustomobject]@{
    ok = $true
    installedVersion = $installedVersion
    uninstallVersion = $uninstall.DisplayVersion
    desktopProcessId = $desktopMain.pid
    desktopParentProcessId = $desktopMain.parentPid
    desktopSessionId = $desktopMain.sessionId
    desktopLaunch = 'explorer'
    recoveryMode = 'restart-after-client-upgrade'
    executionPermissionsPreserved = $true
    stableSeconds = [int]((Get-Date) - $stableSince).TotalSeconds
    onlineVerification = 'verified-restart'
    managedBots = $botRows
} | ConvertTo-Json -Depth 4
