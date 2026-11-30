@echo off
"%~dp0..\runtime\node.exe" "%~dp0browser.mjs" --login
if errorlevel 1 pause
