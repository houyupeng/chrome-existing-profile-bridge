Option Explicit

Dim shell
Dim scriptDir
Dim command

Set shell = CreateObject("WScript.Shell")
scriptDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
command = "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "\remote-mcp-host-background-hidden.ps1" & """"

shell.Run command, 0, False
