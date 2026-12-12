<#
.SYNOPSIS
    Cleanly uninstalls Voice Assist for VerseVIEW runtime files, Python venv, models, and Desktop shortcut.
    Does NOT touch VerseVIEW 10/11 or its Bible databases.
#>
param([switch]$Force)

$ErrorActionPreference = "Stop"
$AppDataDir = Join-Path $env:LOCALAPPDATA "VoiceAssistForVerseVIEW"
$LegacyAppDataDir = Join-Path $env:LOCALAPPDATA "VerseVIEWListener"  # legacy (pre-rc.2) folder name
$DesktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Voice Assist for VerseVIEW.lnk"
$LegacyLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Sermon Listener for VerseVIEW.lnk"  # legacy shortcut name

Write-Host "=== Uninstall Voice Assist for VerseVIEW ===" -ForegroundColor Cyan
Write-Host "This will:"
Write-Host "  1. Stop any running Voice Assist for VerseVIEW processes (node / stream_asr.py)"
Write-Host "  2. Remove the Desktop shortcut: $DesktopLnk"
Write-Host "  3. Delete runtime folder (venv, models, logs, exports): $AppDataDir"
Write-Host "  (Your VerseVIEW 10/11 installation and Bible databases are NOT touched.)`n"

if (-not $Force) {
    $ans = Read-Host "Proceed with uninstall? (Y/N)"
    if ($ans -notin @('Y', 'y', 'Yes', 'yes')) {
        Write-Host "Uninstall cancelled." -ForegroundColor Yellow
        exit 0
    }
}

# 1. Stop any running processes
$procs = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'VoiceAssist.exe' -or $_.Name -eq 'SermonListener.exe' -or  # legacy launcher name
    ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*') -or
    ($_.Name -eq 'python.exe' -and $_.CommandLine -like '*stream_asr.py*')
}
foreach ($p in $procs) {
    Write-Host "Stopping PID $($p.ProcessId) ($($p.Name))..."
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 500

# 2. Remove Desktop shortcut
foreach ($lnk in @($DesktopLnk, $LegacyLnk)) {
    if (Test-Path $lnk) {
        Remove-Item -Force $lnk
        Write-Host "[OK] Removed Desktop shortcut: $lnk" -ForegroundColor Green
    }
}

# 3. Remove %LOCALAPPDATA%\VoiceAssistForVerseVIEW (and the legacy folder if it still exists)
$removedAny = $false
foreach ($dir in @($AppDataDir, $LegacyAppDataDir)) {
    if (Test-Path $dir) {
        Remove-Item -Recurse -Force $dir
        Write-Host "[OK] Deleted $dir" -ForegroundColor Green
        $removedAny = $true
    }
}
if (-not $removedAny) {
    Write-Host "[OK] Runtime folder already removed." -ForegroundColor Green
}

Write-Host "`nUninstall complete. No background services or startup tasks exist." -ForegroundColor Green
Write-Host "You can now delete this application folder whenever you like."
