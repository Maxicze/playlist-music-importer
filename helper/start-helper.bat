@echo off
rem Starts the helper in a visible window (for troubleshooting).
rem If the helper was never set up, runs the one-time installer instead.
if exist "%~dp0run-visible.cmd" (
  call "%~dp0run-visible.cmd" %*
) else if exist "%LOCALAPPDATA%\MusicImporterHelper\run-visible.cmd" (
  call "%LOCALAPPDATA%\MusicImporterHelper\run-visible.cmd" %*
) else (
  call "%~dp0install-windows.bat"
)
