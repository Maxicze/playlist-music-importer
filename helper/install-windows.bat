@echo off
chcp 65001 >nul
title Music Importer helper - instalacja / setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" %*
echo.
pause
