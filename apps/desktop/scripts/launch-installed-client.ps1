[CmdletBinding(DefaultParameterSetName='Launch')]
param(
  [string]$ShortcutPath = "",
  [string]$InstalledExecutable = "",
  [Parameter(ParameterSetName='Preflight')][switch]$CheckOnly,
  [Parameter(ParameterSetName='Inspect')][switch]$VerifyOnly,
  [Parameter(ParameterSetName='Restore')][ValidatePattern('^[a-fA-F0-9]{32}$')][string]$RecoveryId
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($InstalledExecutable) {
  # The installer may have replaced the shortcut. Use the verified installation path.
  $target = (Resolve-Path -LiteralPath $InstalledExecutable).Path
  $launchPath = $target
  $workingDirectory = Split-Path $target -Parent
} else {
  if (-not $ShortcutPath) {
    $programs = [Environment]::GetFolderPath('Programs')
    # Build the Unicode shortcut name without depending on the PowerShell 5.1 code page.
    $ShortcutPath = Join-Path $programs ('{0}{1}.lnk' -f [char]0x98DE, [char]0x6865)
    if (-not (Test-Path -LiteralPath $ShortcutPath -PathType Leaf)) {
      $ShortcutPath = Join-Path $programs 'Codex Feishu Bridge.lnk'
    }
  }
  $launchPath = (Resolve-Path -LiteralPath $ShortcutPath).Path
  $links = New-Object -ComObject WScript.Shell
  $link = $links.CreateShortcut($launchPath)
  if ($link.Arguments) { throw 'The installed desktop shortcut must not add development or background flags.' }
  $target = $link.TargetPath
  $workingDirectory = $link.WorkingDirectory
}
if ([IO.Path]::GetFileName($target) -ne 'Codex Feishu Bridge.exe' -or -not (Test-Path -LiteralPath $target -PathType Leaf)) {
  throw 'Expected the installed Codex Feishu Bridge executable.'
}
$session = (Get-Process -Id $PID).SessionId
$desktop = @(Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
if ($session -eq 0 -or -not $desktop.Count) {
  throw 'Launch this helper in the logged-in interactive desktop, not directly in an SSH session.'
}
# The existing desktop shell launches the shortcut. Invoking it directly from
# PowerShell can leave Electron attached to the maintenance terminal.
$shell = New-Object -ComObject Shell.Application
$windowHandle = 0
$desktopWindow = $shell.Windows().FindWindowSW(0, 0, 8, [ref]$windowHandle, 1)
if (-not $desktopWindow) { throw 'The existing Explorer desktop automation object is unavailable.' }
# Shell.Application itself may execute in the caller. Obtain the dispatch
# object belonging to the real Explorer desktop so it creates the process.
$desktopApplication = $desktopWindow.Document.Application
if (-not $desktopApplication) { throw 'Cannot access the interactive Explorer desktop.' }
if ($CheckOnly) { return }
if ($RecoveryId) {
  # Notify the existing single-instance owner. Never start a persistent terminal child.
  $desktopApplication.ShellExecute($target, "--background --restore-update-bots=$RecoveryId", $workingDirectory, 'open', 0)
  return
}
if (-not $VerifyOnly) {
  $desktopApplication.ShellExecute($launchPath, '', $workingDirectory, 'open', 1)
}
$deadline = (Get-Date).AddSeconds(20)
do {
  $clients = @(Get-CimInstance Win32_Process -Filter "Name='Codex Feishu Bridge.exe'" | Where-Object {
    $_.ExecutablePath -eq $target -and $_.SessionId -eq $session -and $_.CommandLine -and $_.CommandLine -notmatch '--type='
  })
  if ($clients.Count -eq 1) {
    $main = $clients[0]
    $parent = $desktop | Where-Object { $_.Id -eq $main.ParentProcessId -and $_.StartTime -le $main.CreationDate }
    if (-not $parent) { throw 'The desktop client was not started by Explorer in the interactive session.' }
    [pscustomobject]@{ pid=$main.ProcessId; sessionId=$session; parentPid=$main.ParentProcessId; executable=$target } | ConvertTo-Json
    return
  }
  if ($VerifyOnly) { break }
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)
throw 'Expected exactly one installed desktop client in the interactive session.'
