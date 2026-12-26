# Shared read-only probes for the standalone Windows watchdog and doctor.
# Failure and malformed state are unknown, never evidence that work is idle.
function Get-ActiveRunCount {
  param([string]$Path, [switch]$AllowMissing)
  try {
    if (-not [IO.File]::Exists($Path)) {
      if ($AllowMissing -and -not (Test-Path -LiteralPath $Path -ErrorAction Stop)) { return 0 }
      return -1
    }
    $active = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop
    if ($null -eq $active -or $active.runs -isnot [pscustomobject]) { return -1 }
    return @($active.runs.PSObject.Properties).Count
  } catch { return -1 }
}

function Get-BridgeHealthIdentity {
  param([string]$StateDir, [string]$Root)
  $unknown = [pscustomobject]@{ status = 'unknown'; pid = $null }
  try {
    $inspector = Join-Path $Root 'src\runtime\bridge-process-identity.cjs'
    $raw = & node.exe $inspector --state $StateDir
    $code = $LASTEXITCODE
    if (-not $raw) { return $unknown }
    $result = $raw | ConvertFrom-Json -ErrorAction Stop
    if ($code -eq 3 -and $result.status -eq 'stale') { return $result }
    if ($code -ne 0 -or $result.status -ne 'alive' -or $result.pid -le 0) { return $unknown }
    $owner = [IO.File]::ReadAllText((Join-Path $StateDir 'bridge.lock.json')) | ConvertFrom-Json -ErrorAction Stop
    if ($owner.pid -ne $result.pid -or -not $owner.entryPath -or
        [IO.Path]::GetFullPath($owner.entryPath) -ne [IO.Path]::GetFullPath((Join-Path $Root 'codex-feishu-bridge.mjs'))) { return $unknown }
    return $result
  } catch { return $unknown }
}
