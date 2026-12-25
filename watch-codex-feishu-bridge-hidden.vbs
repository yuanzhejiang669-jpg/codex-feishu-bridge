Option Explicit

Dim fso, shell, scriptDir, watchdogScript, workspace, instanceName, larkProfile, codexHome, desktopCodexHome
Dim codexTimeoutSeconds, codexIdleTimeoutSeconds, watchdogTimeoutSeconds, eventKeys, command

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
watchdogScript = fso.BuildPath(scriptDir, "watch-codex-feishu-bridge.ps1")
workspace = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\Documents\Codex\workspaces\feishu-bridge"
If WScript.Arguments.Count > 0 Then
  workspace = WScript.Arguments(0)
End If
instanceName = ""
If WScript.Arguments.Count > 1 Then
  instanceName = WScript.Arguments(1)
End If
larkProfile = ""
If WScript.Arguments.Count > 2 Then
  larkProfile = WScript.Arguments(2)
End If
codexTimeoutSeconds = "inherit"
If WScript.Arguments.Count > 3 Then
  codexTimeoutSeconds = WScript.Arguments(3)
End If
codexIdleTimeoutSeconds = "inherit"
If WScript.Arguments.Count > 4 Then
  codexIdleTimeoutSeconds = WScript.Arguments(4)
End If
watchdogTimeoutSeconds = "180"
If WScript.Arguments.Count > 5 Then
  watchdogTimeoutSeconds = WScript.Arguments(5)
End If
eventKeys = "im.message.receive_v1"
If WScript.Arguments.Count > 6 Then
  eventKeys = WScript.Arguments(6)
End If
codexHome = ""
If WScript.Arguments.Count > 7 Then
  codexHome = WScript.Arguments(7)
End If
desktopCodexHome = ""
If WScript.Arguments.Count > 8 Then
  desktopCodexHome = WScript.Arguments(8)
End If

command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & _
  Quote(watchdogScript) & " -Workspace " & Quote(workspace)
If codexHome <> "" Then
  command = command & " -CodexHome " & Quote(codexHome)
End If
If desktopCodexHome <> "" Then
  command = command & " -DesktopCodexHome " & Quote(desktopCodexHome)
End If
If instanceName <> "" Then
  command = command & " -Name " & Quote(instanceName)
End If
If larkProfile <> "" Then
  command = command & " -LarkProfile " & Quote(larkProfile)
End If
If codexTimeoutSeconds <> "inherit" Then command = command & " -CodexTimeoutSeconds " & Quote(codexTimeoutSeconds)
If codexIdleTimeoutSeconds <> "inherit" Then command = command & " -CodexIdleTimeoutSeconds " & Quote(codexIdleTimeoutSeconds)
If WScript.Arguments.Count > 9 Then
  If WScript.Arguments(9) <> "" Then command = command & " -Sandbox " & Quote(WScript.Arguments(9))
End If
If WScript.Arguments.Count > 10 Then
  If WScript.Arguments(10) <> "" Then command = command & " -RunMode " & Quote(WScript.Arguments(10))
End If
If WScript.Arguments.Count > 11 Then
  If WScript.Arguments(11) <> "" Then command = command & " -Reasoning " & Quote(WScript.Arguments(11))
End If
If WScript.Arguments.Count > 12 Then
  If WScript.Arguments(12) <> "inherit" Then command = command & " -MaxConcurrent " & Quote(WScript.Arguments(12))
End If
If WScript.Arguments.Count > 13 Then
  If WScript.Arguments(13) = "off" Then command = command & " -DisableMcp"
  If WScript.Arguments(13) = "on" Then command = command & " -EnableMcp"
End If
command = command & " -WatchdogTimeoutSeconds " & Quote(watchdogTimeoutSeconds)
command = command & " -EventKeys " & Quote(eventKeys)

shell.CurrentDirectory = scriptDir
shell.Run command, 0, False

Function Quote(value)
  Quote = Chr(34) & value & Chr(34)
End Function
