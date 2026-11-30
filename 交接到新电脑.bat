@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0系统\start.ps1" handoff
set "fishcode=%errorlevel%"
if not "%fishcode%"=="0" echo 操作未完成，请查看上方提示。
pause
exit /b %fishcode%
