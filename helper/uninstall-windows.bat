@echo off
chcp 65001 >nul
title Music Importer helper - odinstalowanie / uninstall
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" -Uninstall
echo.
pause
