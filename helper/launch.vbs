' Music Importer helper - launcher used by the "foundry-music-helper:" link and by autostart.
'   foundry-music-helper://start  -> starts the helper hidden (no window)
'   foundry-music-helper://open   -> opens this helper folder in Explorer
Option Explicit

Dim sh, fso, env, here, arg, cfgPath, ts, line, pos, key, value
Dim runtime, electron, home
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)

arg = ""
If WScript.Arguments.Count > 0 Then arg = LCase(WScript.Arguments(0))

Sub OpenHere()
  sh.Run "explorer.exe """ & here & """", 1, False
End Sub

If InStr(arg, "open") > 0 Then
  OpenHere
  WScript.Quit 0
End If

' Config written by install-windows.ps1 (UTF-16): runtime=..., electron=0/1, home=...
cfgPath = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\MusicImporterHelper\helper.cfg"
If Not fso.FileExists(cfgPath) Then cfgPath = here & "\helper.cfg"

If Not fso.FileExists(cfgPath) Then
  MsgBox "Helper nie jest jeszcze zainstalowany." & vbCrLf & _
         "Uruchom jednorazowo install-windows.bat w folderze, ktory sie teraz otworzy." & vbCrLf & vbCrLf & _
         "The helper is not set up yet. Run install-windows.bat once in the folder that opens now.", _
         vbInformation, "Music Importer helper"
  OpenHere
  WScript.Quit 1
End If

runtime = "" : electron = "0" : home = ""
Set ts = fso.OpenTextFile(cfgPath, 1, False, -1)
Do While Not ts.AtEndOfStream
  line = ts.ReadLine
  pos = InStr(line, "=")
  If pos > 1 Then
    key = LCase(Trim(Left(line, pos - 1)))
    value = Trim(Mid(line, pos + 1))
    If key = "runtime" Then runtime = value
    If key = "electron" Then electron = value
    If key = "home" Then home = value
  End If
Loop
ts.Close

If runtime = "" Or Not fso.FileExists(runtime) Or Not fso.FileExists(here & "\server.js") Then
  MsgBox "Nie znaleziono srodowiska helpera (" & runtime & ")." & vbCrLf & _
         "Uruchom ponownie install-windows.bat w folderze, ktory sie teraz otworzy." & vbCrLf & vbCrLf & _
         "Helper runtime not found. Run install-windows.bat again in the folder that opens now.", _
         vbExclamation, "Music Importer helper"
  OpenHere
  WScript.Quit 1
End If

If home = "" Then home = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\MusicImporterHelper"
If Not fso.FolderExists(home) Then fso.CreateFolder home

Set env = sh.Environment("Process")
If electron = "1" Then env("ELECTRON_RUN_AS_NODE") = "1"
env("MI_HOME") = home
sh.CurrentDirectory = home
sh.Run """" & runtime & """ """ & here & "\server.js"" --log """ & home & "\helper.log""", 0, False
