# Music Importer helper - one-time setup for Windows (no admin rights needed).
#
#  * finds a Node.js runtime (installed Node.js, or the Foundry VTT desktop app itself,
#    or downloads a portable Node.js if neither exists)
#  * registers the "foundry-music-helper:" link, so the Foundry module can start the helper
#  * optionally starts the helper automatically when you log in to Windows
#  * starts the helper, which downloads yt-dlp, ffmpeg and deno into
#    %LOCALAPPDATA%\MusicImporterHelper\bin
#
#  install-windows.ps1 [-Yes] [-NoAutostart] [-Uninstall]

param(
  [switch]$Yes,
  [switch]$NoAutostart,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Everything the installer prints also goes to a log file, so problems can be diagnosed.
$InstallLog = Join-Path $env:TEMP "music-importer-install.log"
try { Start-Transcript -Path $InstallLog -Force | Out-Null } catch { }
trap {
  Write-Host ""
  Write-Host "BLAD / ERROR: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "  w / at: $($_.InvocationInfo.PositionMessage)" -ForegroundColor DarkRed
  Write-Host "Log instalacji / Install log: $InstallLog" -ForegroundColor Yellow
  try { Stop-Transcript | Out-Null } catch { }
  exit 1
}

$HelperDir = $PSScriptRoot
$ServerJs  = Join-Path $HelperDir "server.js"
$MiHome    = Join-Path $env:LOCALAPPDATA "MusicImporterHelper"
$Proto     = "foundry-music-helper"
$ProtoKey  = "HKCU:\Software\Classes\$Proto"
$RunKey    = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RunName   = "FoundryMusicImporterHelper"
$Port      = 47800

function Say($text, $color = "Gray") { Write-Host $text -ForegroundColor $color }

function Ask($question, $default = $true) {
  if ($Yes) { return $default }
  $suffix = if ($default) { "[T/n]" } else { "[t/N]" }
  $a = Read-Host "$question $suffix"
  if ([string]::IsNullOrWhiteSpace($a)) { return $default }
  return ($a -match '^[tTyY]')
}

function Stop-Helper {
  try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/shutdown" -TimeoutSec 3 | Out-Null; Start-Sleep -Seconds 1 } catch { }
}

# ------------------------------------------------------------------ uninstall
if ($Uninstall) {
  Say "Odinstalowywanie helpera Music Importer / Uninstalling the Music Importer helper..." "Cyan"
  Stop-Helper
  Remove-Item -Path $ProtoKey -Recurse -Force -ErrorAction SilentlyContinue
  Remove-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue
  if (Test-Path $MiHome) { Remove-Item -LiteralPath $MiHome -Recurse -Force -ErrorAction SilentlyContinue }
  foreach ($f in @("helper.cfg", "run-visible.cmd")) {
    Remove-Item -LiteralPath (Join-Path $HelperDir $f) -Force -ErrorAction SilentlyContinue
  }
  Say "Gotowe / Done." "Green"
  return
}

if (-not (Test-Path $ServerJs)) { throw "server.js not found next to this script ($HelperDir)" }

Say ""
Say "=== Music Importer helper (Foundry VTT) ===" "Cyan"
Say "Ten instalator zrobi na Twoim komputerze, POZA Foundry / This installer will, OUTSIDE Foundry:"
Say "  1. znajdzie Node.js albo uzyje aplikacji Foundry jako Node.js (lub pobierze przenosny Node.js ~30 MB z nodejs.org)"
Say "  2. zarejestruje link '${Proto}:' (HKCU), aby modul w Foundry mogl uruchamiac helpera"
Say "  3. (opcjonalnie) doda helpera do autostartu Windows"
Say "  4. uruchomi helpera (lokalny serwer na 127.0.0.1:$Port), ktory pobierze do $MiHome\bin:"
Say "       yt-dlp.exe (~18 MB, github.com/yt-dlp), ffmpeg + ffprobe (~100 MB, gyan.dev), deno.exe (~45 MB, github.com/denoland)"
Say "Nic nie wymaga uprawnien administratora. Odinstalowanie: uninstall-windows.bat"
Say ""
if (-not (Ask "Kontynuowac? / Continue?")) { Say "Przerwano / Cancelled."; return }

New-Item -ItemType Directory -Force -Path $MiHome | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $MiHome "bin") | Out-Null

# When this script runs inside a packaged (MSIX) app, e.g. a terminal inside another app,
# Windows silently redirects %LOCALAPPDATA% to a private folder that other programs cannot see.
# Detect that and use the real, physical path in everything we write.
$RealHome = $MiHome
$probeName = ".probe-" + [guid]::NewGuid().ToString("N")
$probe = Join-Path $MiHome $probeName
Set-Content -LiteralPath $probe -Value "x"
$virt = Get-ChildItem -Path "$env:LOCALAPPDATA\Packages\*\LocalCache\Local\MusicImporterHelper\$probeName" -Force -ErrorAction SilentlyContinue | Select-Object -First 1
Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
if ($virt) {
  $RealHome = Split-Path -Parent $virt.FullName
  Say "Uwaga: instalator dziala w wirtualizowanym srodowisku aplikacji - uzywam fizycznej sciezki:" "Yellow"
  Say "  $RealHome" "Yellow"
}
function To-Real($p) {
  if ($p -and $p.StartsWith($MiHome, [StringComparison]::OrdinalIgnoreCase)) { return $RealHome + $p.Substring($MiHome.Length) }
  return $p
}

# ------------------------------------------------------------------ runtime
function Get-NodeMajor($exe, $electron) {
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = '-e "process.stdout.write(process.versions.node)"'
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    if ($electron) { $psi.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1" }
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $p.WaitForExit(30000) | Out-Null
    if ($out -match '^(\d+)\.') { return [int]$Matches[1] }
  } catch { }
  return 0
}

function Find-Runtime {
  # 1. portable Node.js downloaded earlier
  $portable = Join-Path $MiHome "runtime\node.exe"
  if ((Test-Path $portable) -and ((Get-NodeMajor $portable $false) -ge 18)) { return @{ Path = $portable; Electron = $false; Kind = "portable Node.js" } }

  # 2. installed Node.js
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($node -and ((Get-NodeMajor $node.Source $false) -ge 18)) { return @{ Path = $node.Source; Electron = $false; Kind = "Node.js" } }

  # 3. Foundry VTT desktop app (Electron can run as Node.js)
  $cands = New-Object System.Collections.Generic.List[string]
  Get-Process -Name "Foundry Virtual Tabletop" -ErrorAction SilentlyContinue | ForEach-Object {
    try { if ($_.Path) { $cands.Add($_.Path) } } catch { }
  }
  foreach ($root in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
                      "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
                      "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
    Get-ItemProperty $root -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like "Foundry Virtual Tabletop*" } |
      ForEach-Object {
        if ($_.InstallLocation) { $cands.Add((Join-Path $_.InstallLocation "Foundry Virtual Tabletop.exe")) }
        if ($_.DisplayIcon) { $cands.Add((($_.DisplayIcon -split ',')[0]).Trim('"')) }
      }
  }
  $cands.Add("$env:LOCALAPPDATA\Programs\Foundry Virtual Tabletop\Foundry Virtual Tabletop.exe")
  $cands.Add("$env:ProgramFiles\Foundry Virtual Tabletop\Foundry Virtual Tabletop.exe")
  try {
    $sh = New-Object -ComObject WScript.Shell
    $dirs = @("$env:PUBLIC\Desktop", "$env:USERPROFILE\Desktop", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs",
              "$env:ProgramData\Microsoft\Windows\Start Menu\Programs")
    foreach ($d in $dirs) {
      if (-not (Test-Path $d)) { continue }
      Get-ChildItem -Path $d -Filter "Foundry*.lnk" -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
        $target = $sh.CreateShortcut($_.FullName).TargetPath
        if ($target) { $cands.Add($target) }
      }
    }
  } catch { }
  foreach ($c in ($cands | Select-Object -Unique)) {
    if ($c -and ($c -like "*.exe") -and (Test-Path -LiteralPath $c)) {
      if ((Get-NodeMajor $c $true) -ge 18) { return @{ Path = $c; Electron = $true; Kind = "Foundry VTT (Electron)" } }
    }
  }
  return $null
}

$rt = Find-Runtime
if (-not $rt) {
  Say "Nie znaleziono Node.js ani aplikacji Foundry - pobieram przenosny Node.js z nodejs.org..." "Yellow"
  $index = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json"
  $lts = $index | Where-Object { $_.lts -and ($_.files -contains "win-x64-zip") } | Select-Object -First 1
  $ver = $lts.version
  $zip = Join-Path $env:TEMP "mi-node-$ver.zip"
  Invoke-WebRequest -Uri "https://nodejs.org/dist/$ver/node-$ver-win-x64.zip" -OutFile $zip -UseBasicParsing
  $tmp = Join-Path $env:TEMP "mi-node-$ver"
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
  New-Item -ItemType Directory -Force -Path (Join-Path $MiHome "runtime") | Out-Null
  Copy-Item -LiteralPath (Join-Path $tmp "node-$ver-win-x64\node.exe") -Destination (Join-Path $MiHome "runtime\node.exe") -Force
  Remove-Item -LiteralPath $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
  $rt = @{ Path = (Join-Path $MiHome "runtime\node.exe"); Electron = $false; Kind = "portable Node.js $ver" }
}
Say "Srodowisko / Runtime: $($rt.Kind) -> $($rt.Path)" "Green"

# ------------------------------------------------------------------ launcher config
# helper\launch.vbs (shipped with the module) reads this config. It is written next to the
# launcher and into the helper home, so a module update does not break it.
$runtimePath = To-Real $rt.Path
$homeReal = $RealHome
$log = Join-Path $homeReal "helper.log"
$cfg = @(
  ("runtime=" + $runtimePath),
  ("electron=" + $(if ($rt.Electron) { "1" } else { "0" })),
  ("home=" + $homeReal)
) -join "`r`n"
foreach ($dir in @($MiHome, $HelperDir)) {
  Set-Content -LiteralPath (Join-Path $dir "helper.cfg") -Value $cfg -Encoding Unicode
}
Remove-Item -LiteralPath (Join-Path $MiHome "launch-hidden.vbs") -Force -ErrorAction SilentlyContinue
$vbsPath = Join-Path $HelperDir "launch.vbs"

# Visible console variant for troubleshooting (start-helper.bat)
$cmd = @(
  '@echo off',
  'chcp 65001 >nul',
  'title Music Importer helper (Foundry VTT)'
)
if ($rt.Electron) { $cmd += 'set ELECTRON_RUN_AS_NODE=1' }
$cmd += @(
  ('set "MI_HOME=' + $homeReal + '"'),
  ('"' + $runtimePath + '" "' + $ServerJs + '" %*'),
  'pause'
)
foreach ($dir in @($MiHome, $HelperDir)) {
  [IO.File]::WriteAllText((Join-Path $dir "run-visible.cmd"), ($cmd -join "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}

# ------------------------------------------------------------------ link protocol
New-Item -Path $ProtoKey -Force | Out-Null
Set-ItemProperty -Path $ProtoKey -Name "(default)" -Value "URL:Foundry Music Importer Helper"
New-ItemProperty -Path $ProtoKey -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
New-Item -Path "$ProtoKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$ProtoKey\shell\open\command" -Name "(default)" -Value ('wscript.exe "' + $vbsPath + '" "%1"')
Say "Zarejestrowano link ${Proto}: (modul moze uruchamiac helpera i otwierac jego folder)" "Green"

# ------------------------------------------------------------------ autostart
$autostart = (-not $NoAutostart) -and (Ask "Uruchamiac helpera automatycznie po zalogowaniu do Windows? / Start the helper at Windows login?")
if ($autostart) {
  Set-ItemProperty -Path $RunKey -Name $RunName -Value ('wscript.exe "' + $vbsPath + '" start')
  Say "Dodano do autostartu." "Green"
} else {
  Remove-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue
}

# ------------------------------------------------------------------ start + wait for tools
Stop-Helper
Start-Process -FilePath "wscript.exe" -ArgumentList ('"' + $vbsPath + '" start')
Say "Uruchamiam helpera i pobieram narzedzia (moze potrwac kilka minut)..." "Cyan"
$deadline = (Get-Date).AddMinutes(20)
$lastLine = ""
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  try { $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3 } catch { continue }
  $s = $h.setup
  if ($s.state -eq "running") {
    $line = "  pobieranie / downloading: $($s.step) $([math]::Round($s.progress * 100))%"
    if ($line -ne $lastLine) { Say $line; $lastLine = $line }
    continue
  }
  if ($s.state -eq "error") { Say "Blad pobierania / Download error: $($s.error)" "Red"; Say "Log: $log"; break }
  if ($h.ok) {
    Say ""
    Say "Helper dziala! yt-dlp $($h.ytdlp), deno $($h.deno)" "Green"
    Say "W Foundry: Playlisty -> Menedzer muzyki -> YouTube / SoundCloud." "Green"
    break
  }
}
Say "Narzedzia / Tools: $(Join-Path $homeReal 'bin')   Log: $log"
Say "Log instalacji / Install log: $InstallLog"
try { Stop-Transcript | Out-Null } catch { }
