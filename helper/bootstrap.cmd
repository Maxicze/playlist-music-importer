<# : -------- batch part (PowerShell sees this as a comment) --------
@echo off
chcp 65001 >nul
title Music Importer helper - znajdz i otworz / find and open
set "MI_SELF=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$s = [IO.File]::ReadAllText($env:MI_SELF); Invoke-Expression $s"
echo.
pause
exit /b
#>
# -------- PowerShell part --------
# Music Importer helper (Foundry VTT) - finds the module's helper folder on this computer,
# opens it in Windows Explorer and offers to run the one-time installer.
# If Foundry runs on another computer (or the module is not found), it downloads the
# helper files from the Foundry server, or from GitHub, into %LOCALAPPDATA%\MusicImporterHelper\app.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$FoundryUrl = "__FOUNDRY_URL__"
$ModuleId   = "playlist-music-importer"
$GitHubBase = "https://raw.githubusercontent.com/Maxicze/playlist-music-importer/main/helper/"
$Files      = @("server.js", "install-windows.ps1", "install-windows.bat", "uninstall-windows.bat", "start-helper.bat", "launch.vbs")

function Say($text, $color = "Gray") { Write-Host $text -ForegroundColor $color }

Say ""
Say "=== Music Importer helper: szukam modulu / looking for the module ===" "Cyan"

# ---- 1. Foundry data folders that could contain the module
$cands = New-Object System.Collections.Generic.List[string]
try {
  Get-CimInstance Win32_Process -ErrorAction Stop |
    Where-Object { $_.CommandLine -and $_.CommandLine -match '--dataPath' } |
    ForEach-Object {
      if ($_.CommandLine -match '--dataPath[= ]+"([^"]+)"') { $cands.Add($Matches[1]) }
      elseif ($_.CommandLine -match '--dataPath[= ]+(\S+)') { $cands.Add($Matches[1]) }
    }
} catch { }
foreach ($base in @("$env:LOCALAPPDATA\FoundryVTT", "$env:APPDATA\FoundryVTT", "$env:USERPROFILE\FoundryVTT")) {
  $opt = Join-Path $base "Config\options.json"
  if (Test-Path -LiteralPath $opt) {
    try {
      $o = Get-Content -LiteralPath $opt -Raw | ConvertFrom-Json
      if ($o.dataPath) { $cands.Add([string]$o.dataPath) }
    } catch { }
  }
  $cands.Add($base)
}

$found = $null
foreach ($d in ($cands | Where-Object { $_ } | Select-Object -Unique)) {
  foreach ($p in @((Join-Path $d "Data\modules\$ModuleId\helper"), (Join-Path $d "modules\$ModuleId\helper"))) {
    Say "  sprawdzam / checking: $p"
    if ((-not $env:MI_FORCE_DOWNLOAD) -and (Test-Path -LiteralPath (Join-Path $p "install-windows.ps1"))) { $found = $p; break }
  }
  if ($found) { break }
}

# ---- 2. Not on this computer: download the helper files
if ($found) {
  Say "Znaleziono modul / Found the module: $found" "Green"
} else {
  Say "Modulu nie ma na tym komputerze (Foundry dziala gdzie indziej?) - pobieram pliki helpera..." "Yellow"
  $dest = Join-Path $env:LOCALAPPDATA "MusicImporterHelper\app\helper"
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $bases = @()
  if ($FoundryUrl -and ($FoundryUrl -notlike "__*")) { $bases += ($FoundryUrl.TrimEnd("/") + "/modules/$ModuleId/helper/") }
  $bases += $GitHubBase
  $ok = $false
  foreach ($b in $bases) {
    try {
      Say "  zrodlo / source: $b"
      foreach ($f in $Files) {
        $out = Join-Path $dest $f
        Invoke-WebRequest -Uri ($b + $f) -OutFile $out -UseBasicParsing -TimeoutSec 60
        if ($f -match '\.(bat|cmd|vbs)$') {
          # Windows scripts need CRLF line endings
          $t = [IO.File]::ReadAllText($out)
          $t = ($t -replace "`r`n", "`n") -replace "`n", "`r`n"
          [IO.File]::WriteAllText($out, $t, (New-Object System.Text.UTF8Encoding($false)))
        }
      }
      $ok = $true
      break
    } catch {
      Say "  nie udalo sie / failed: $($_.Exception.Message)" "DarkYellow"
    }
  }
  if (-not $ok) { throw "Nie udalo sie pobrac plikow helpera / Could not download the helper files." }
  $found = $dest
  Say "Pliki helpera / Helper files: $found" "Green"
}

# ---- 3. Open Explorer with the installer selected
$bat = Join-Path $found "install-windows.bat"
Start-Process -FilePath "explorer.exe" -ArgumentList ('/select,"' + $bat + '"')
Say ""
Say "Otworzylem folder helpera w Eksploratorze / Opened the helper folder in Explorer." "Green"
Say "  install-windows.bat  - jednorazowa instalacja / one-time setup"
Say "  start-helper.bat     - uruchomienie z widocznym oknem / start with a visible window"
Say ""

if ($env:MI_NO_PROMPT) { return }
$a = Read-Host "Uruchomic teraz instalator? / Run the installer now? [T/n]"
if ([string]::IsNullOrWhiteSpace($a) -or ($a -match '^[tTyY]')) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $found "install-windows.ps1")
}
