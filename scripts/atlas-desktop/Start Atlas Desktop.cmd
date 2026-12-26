@echo off
"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -File "%~dp0Start-Atlas-Desktop.ps1"
if errorlevel 1 pause
