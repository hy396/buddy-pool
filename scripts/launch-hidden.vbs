' BuddyPool hidden launcher (WScript, no console window)
' Usage: wscript.exe launch-hidden.vbs "<node-exe>" "<client-js>"
Option Explicit
Dim nodeBin, clientJs, root, shell, cmd, logPath, errPath, pid, code
nodeBin = WScript.Arguments(0)
clientJs = WScript.Arguments(1)
root = Left(clientJs, InStrRev(clientJs, "\scripts\client.mjs") - 1)

logPath = root & "\data\launcher.log"
errPath = root & "\data\launcher.err.log"

Dim fso: Set fso = CreateObject("Scripting.FileSystemObject")
If Not fso.FolderExists(root & "\data") Then fso.CreateFolder root & "\data"
Set shell = CreateObject("WScript.Shell")

' Run node hidden with output redirected to files; wait up to 3 seconds.
cmd = """" & nodeBin & """ """ & clientJs & """ > """ & logPath & """ 2> """ & errPath & """"
pid = shell.Exec(cmd).ProcessID

WScript.Sleep 3000

' If the process is gone, it exited early: show the log in a visible window.
Dim running: running = True
On Error Resume Next
running = Not fso.FileExists(logPath) ' placeholder; use WMI below
On Error GoTo 0

Dim wmi, procs, p
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("Select ProcessId from Win32_Process Where ProcessId=" & pid)
running = (procs.Count > 0)
If Not running Then
    Dim body: body = ""
    If fso.FileExists(logPath) Then body = body & fso.OpenTextFile(logPath, 1).ReadAll
    If fso.FileExists(errPath) Then body = body & fso.OpenTextFile(errPath, 1).ReadAll
    shell.Popup "[BuddyPool] launcher exited early." & vbCrLf & vbCrLf & body, 0, "BuddyPool startup error", 16
End If
