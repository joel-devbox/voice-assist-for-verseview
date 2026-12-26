<#
.SYNOPSIS
    Minimal one-command setup for Voice Assist for VerseVIEW (Windows 10/11, 100% Offline CPU-only).
.DESCRIPTION
    1. Checks Node.js >= 22.5 and Python 3.10-3.12.
    2. Creates %LOCALAPPDATA%\VoiceAssistForVerseVIEW\venv and installs service\requirements.txt.
    3. Installs the two offline ONNX ASR models into %LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\:
       - Copies from -ModelsDir <path> (e.g., USB stick) if provided, OR
       - Downloads from official k2-fsa/sherpa-onnx GitHub Releases if not already present.
    4. Builds VoiceAssist.exe and creates a Desktop shortcut to "Voice Assist for VerseVIEW".
    5. Runs a quick self-check (audio devices, VerseVIEW Bible DB check, and unit tests).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -ModelsDir "E:\VerseVIEWModels"
#>
param(
    [string]$ModelsDir = "",
    [switch]$SkipShortcut,
    [switch]$Malayalam,
    [switch]$SkipTests,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$AppDataDir = Join-Path $env:LOCALAPPDATA "VoiceAssistForVerseVIEW"
# One-time migration from the legacy (pre-rc.2) data folder name, so models are not re-downloaded
$LegacyAppDataDir = Join-Path $env:LOCALAPPDATA "VerseVIEWListener"
if ((Test-Path $LegacyAppDataDir) -and -not (Test-Path $AppDataDir)) {
    try {
        Rename-Item -Path $LegacyAppDataDir -NewName "VoiceAssistForVerseVIEW" -ErrorAction Stop
        Write-Host "[OK] Moved legacy data folder to $AppDataDir" -ForegroundColor Green
    } catch {
        Write-Host "[WARN] Could not move legacy data folder ($($_.Exception.Message)); close Voice Assist and re-run setup." -ForegroundColor Yellow
    }
}
$VenvDir = Join-Path $AppDataDir "venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$ModelsTarget = Join-Path $AppDataDir "models"
$ReqFile = Join-Path $RepoRoot "service\requirements.txt"

Write-Host "=== Voice Assist for VerseVIEW Setup ===" -ForegroundColor Cyan
Write-Host "Repo:    $RepoRoot"
Write-Host "Runtime: $AppDataDir`n"

# 0. Hardware & Disk Pre-Flight Check (before installing or downloading anything)
Write-Host "[Pre-flight] Checking system specifications..." -ForegroundColor Cyan
if (-not [Environment]::Is64BitOperatingSystem) {
    Write-Host "[ERROR] 64-bit Windows 10/11 is required for the offline ASR engine." -ForegroundColor Red
    exit 1
}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$osInfo = Get-CimInstance Win32_OperatingSystem
$physCores = [int]$cpu.NumberOfCores
$logCores = [int]$cpu.NumberOfLogicalProcessors
$ramGb = [Math]::Round($osInfo.TotalVisibleMemorySize / 1MB, 1)
$driveLetter = (Split-Path -Qualifier $AppDataDir).TrimEnd(':')
$driveInfo = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
$freeGb = if ($driveInfo) { [Math]::Round($driveInfo.Free / 1GB, 2) } else { 99 }

Write-Host "  CPU:  $($cpu.Name.Trim()) ($physCores physical / $logCores logical cores)"
Write-Host "  RAM:  $ramGb GB"
Write-Host "  Disk: $freeGb GB free on ${driveLetter}:\"

$specWarnings = @()
if ($freeGb -lt 2.0) {
    Write-Host "[ERROR] At least 2.0 GB free disk space is required on ${driveLetter}:\ (only $freeGb GB free)." -ForegroundColor Red
    Write-Host "        Free up disk space and re-run setup." -ForegroundColor Yellow
    exit 1
}
if ($ramGb -lt 4.0 -and -not $Force) {
    Write-Host "[ERROR] Only $ramGb GB RAM detected (< 4 GB). Offline ASR models need ~1.5 GB RAM and will thrash on < 4 GB." -ForegroundColor Red
    Write-Host "        Re-run with -Force only if you explicitly want to test anyway." -ForegroundColor Yellow
    exit 1
}
if ($physCores -lt 4) {
    $specWarnings += "CPU has $physCores physical cores (recommended minimum: 4 physical cores). Latency may be higher."
}
if ($ramGb -lt 8.0) {
    $specWarnings += "RAM is $ramGb GB (recommended minimum: 8 GB). Close heavy browser tabs/apps during church services."
}
if ($specWarnings.Count -gt 0) {
    Write-Host ""
    foreach ($w in $specWarnings) {
        Write-Host "[WARN] $w" -ForegroundColor Yellow
    }
    if (-not $Force) {
        $ans = Read-Host "Machine is below recommended spec. Continue installing anyway? (Y/N)"
        if ($ans -notin @('Y', 'y', 'Yes', 'yes')) {
            Write-Host "Setup cancelled. Nothing was installed." -ForegroundColor Yellow
            exit 0
        }
    }
} else {
    Write-Host "[OK] Hardware meets recommended specs (4+ cores, 8+ GB RAM, 2+ GB free disk)." -ForegroundColor Green
}
Write-Host ""

# 1. Check Node.js >= 22.5
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host "[ERROR] Node.js is not installed. Install Node.js 22+ LTS:" -ForegroundColor Red
    Write-Host "        winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow
    Write-Host "        (or download from https://nodejs.org/)" -ForegroundColor Yellow
    exit 1
}
$nodeVerRaw = (& node --version).Trim().TrimStart("v")
$nodeParts = $nodeVerRaw.Split(".")
$nodeMajor = [int]$nodeParts[0]
$nodeMinor = [int]$nodeParts[1]
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 5)) {
    Write-Host "[ERROR] Node.js v$nodeVerRaw found, but >= v22.5.0 is required (for built-in SQLite)." -ForegroundColor Red
    Write-Host "        winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow
    exit 1
}
Write-Host "[OK] Node.js v$nodeVerRaw" -ForegroundColor Green

# 2. Find Python 3.10 - 3.12 (or 3.13)
$pyExe = $null
foreach ($candidate in @("py -3.12", "py -3.11", "py -3.10", "python")) {
    try {
        $parts = $candidate.Split(" ")
        $exe = $parts[0]
        $arg = if ($parts.Length -gt 1) { $parts[1] } else { $null }
        $verOut = if ($arg) { & $exe $arg --version 2>$null } else { & $exe --version 2>$null }
        if ($LASTEXITCODE -eq 0 -and $verOut -match "Python 3\.(\d+)") {
            $minor = [int]$Matches[1]
            if ($minor -ge 10) {
                $pyExe = $candidate
                Write-Host "[OK] $verOut ($candidate)" -ForegroundColor Green
                break
            }
        }
    } catch {}
}
if (-not $pyExe) {
    Write-Host "[ERROR] Python 3.10-3.12 is not installed. Install Python 3.12:" -ForegroundColor Red
    Write-Host "        winget install Python.Python.3.12" -ForegroundColor Yellow
    exit 1
}

# 3. Create runtime directories and Python venv
New-Item -ItemType Directory -Force -Path $AppDataDir, $ModelsTarget | Out-Null
if (-not (Test-Path $VenvPython)) {
    Write-Host "`n[1/4] Creating Python virtual environment at $VenvDir ..." -ForegroundColor Cyan
    $parts = $pyExe.Split(" ")
    if ($parts.Length -gt 1) {
        & $parts[0] $parts[1] -m venv $VenvDir
    } else {
        & $parts[0] -m venv $VenvDir
    }
    if ($LASTEXITCODE -ne 0) { throw "Failed to create Python venv." }
} else {
    Write-Host "`n[1/4] Python venv already exists at $VenvDir" -ForegroundColor Green
}

Write-Host "[2/4] Installing minimal Python runtime packages..." -ForegroundColor Cyan
& $VenvPython -m pip install --upgrade pip --quiet
& $VenvPython -m pip install -r $ReqFile
if ($LASTEXITCODE -ne 0) { throw "pip install failed." }
Write-Host "[OK] Python packages installed." -ForegroundColor Green

# 4. Install offline ONNX ASR models (copy from -ModelsDir or download from pinned mirror with k2-fsa/sherpa-onnx fallback)
$EnMirrorBase = "https://github.com/joel-devbox/voice-assist-for-verseview/releases/download/models-en-1"
$Models = @(
    @{
        Name   = "sherpa-onnx-streaming-zipformer-en-2023-06-26"
        Urls   = @(
            "$EnMirrorBase/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2"
        )
        Sha256 = "639e25b578e9e997131402199419c13a941f8e4e198e2da1ce57dbf5cf401282"
    },
    @{
        Name   = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8"
        Urls   = @(
            "$EnMirrorBase/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2"
        )
        Sha256 = "32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775"
    }
)

Write-Host "`n[3/4] Checking offline ASR models in $ModelsTarget ..." -ForegroundColor Cyan
foreach ($m in $Models) {
    $dest = Join-Path $ModelsTarget $m.Name
    if (Test-Path (Join-Path $dest "tokens.txt")) {
        Write-Host "[OK] Model already present: $($m.Name)" -ForegroundColor Green
        continue
    }

    if ($ModelsDir -and (Test-Path (Join-Path $ModelsDir $m.Name))) {
        Write-Host "     Copying $($m.Name) from $ModelsDir ..."
        Copy-Item -Recurse -Force (Join-Path $ModelsDir $m.Name) $dest
        Write-Host "[OK] Copied $($m.Name)" -ForegroundColor Green
        continue
    }

    $archive = Join-Path $ModelsTarget "$($m.Name).tar.bz2"
    $verified = $false
    $lastErr = ""
    foreach ($u in $m.Urls) {
        Write-Host "     Downloading $($m.Name) from $u (~100-650 MB, one-time)..."
        Remove-Item -Force $archive -ErrorAction SilentlyContinue
        & curl.exe -L --progress-bar -o $archive $u
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $archive)) {
            $lastErr = "Failed to download $u"
            Write-Host "     [WARN] $lastErr; trying next source..." -ForegroundColor Yellow
            Remove-Item -Force $archive -ErrorAction SilentlyContinue
            continue
        }
        Write-Host "     Verifying SHA-256 checksum..."
        $actualHash = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLower()
        if ($actualHash -ne $m.Sha256.ToLower()) {
            $lastErr = "SHA-256 mismatch for $($m.Name) from $u! Expected $($m.Sha256), got $actualHash."
            Write-Host "     [WARN] $lastErr; trying next source..." -ForegroundColor Yellow
            Remove-Item -Force $archive -ErrorAction SilentlyContinue
            continue
        }
        Write-Host "     [OK] SHA-256 verified ($($actualHash.Substring(0, 12))...)" -ForegroundColor Green
        $verified = $true
        break
    }
    if (-not $verified) {
        throw "$lastErr If offline, copy the model folder onto a USB drive and re-run with -ModelsDir <USB_PATH>."
    }
    Write-Host "     Extracting $($m.Name) ..."
    & tar.exe -xjf $archive -C $ModelsTarget
    if ($LASTEXITCODE -ne 0) { throw "Failed to extract $archive." }
    Remove-Item -Force $archive -ErrorAction SilentlyContinue
    Write-Host "[OK] Installed $($m.Name)" -ForegroundColor Green
}

# 4b. Optional Malayalam (Beta) models: node scripts\download-malayalam-model.js --all
if ($Malayalam) {
    Write-Host "`n[3b] Installing the Malayalam models (~760 MB, SHA-256 verified)..." -ForegroundColor Cyan
    & node (Join-Path $RepoRoot "scripts\download-malayalam-model.js") --all
    if ($LASTEXITCODE -ne 0) { throw "Malayalam model install failed." }
}

# 5. Build native launcher VoiceAssist.exe (if missing) and create Desktop shortcut
$exePath = Join-Path $RepoRoot "VoiceAssist.exe"
$buildLauncher = Join-Path $RepoRoot "packaging\build-launcher.ps1"
if (-not (Test-Path $exePath) -and (Test-Path $buildLauncher)) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $buildLauncher -OutPath $exePath
}
if (-not $SkipShortcut) {
    Write-Host "`n[4/4] Creating Desktop shortcut..." -ForegroundColor Cyan
    $desktop = [Environment]::GetFolderPath("Desktop")
    $lnkPath = Join-Path $desktop "Voice Assist for VerseVIEW.lnk"
    $icoPath = Join-Path $RepoRoot "public\app-icon.ico"
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($lnkPath)
    $sc.TargetPath = $exePath
    $sc.WorkingDirectory = $RepoRoot
    if (Test-Path $icoPath) { $sc.IconLocation = "$icoPath,0" }
    $sc.Description = "Voice Assist for VerseVIEW (100% Offline)"
    $sc.Save()
    Write-Host "[OK] Shortcut created: $lnkPath" -ForegroundColor Green
}

# 6. Self-check: VerseVIEW Bible DB, audio devices, and unit tests
Write-Host "`n=== Self-Check ===" -ForegroundColor Cyan
$vvKjv = Join-Path $env:APPDATA "VerseVIEW10\vvdata\bible\kjv.db"
$localKjv = Join-Path $RepoRoot "data\kjv.db"
if (Test-Path $vvKjv) {
    Write-Host "[OK] VerseVIEW KJV Bible found at $vvKjv" -ForegroundColor Green
} elseif (Test-Path $localKjv) {
    Write-Host "[OK] Local KJV Bible found at $localKjv" -ForegroundColor Green
} else {
    Write-Host "[WARN] VerseVIEW 10/11 Bible database not found at $vvKjv." -ForegroundColor Yellow
    Write-Host "       Install VerseVIEW 10/11 (or copy kjv.db into data\kjv.db) before launching." -ForegroundColor Yellow
}

$devJson = & $VenvPython (Join-Path $RepoRoot "service\stream_asr.py") --list-devices
if ($LASTEXITCODE -eq 0 -and $devJson) {
    $devs = $devJson | ConvertFrom-Json
    $micCount = @($devs | Where-Object { $_.sourceType -eq "mic" }).Count
    $lbCount = @($devs | Where-Object { $_.sourceType -eq "loopback" }).Count
    Write-Host "[OK] Audio sources detected: $micCount mic/line-in, $lbCount WASAPI loopback" -ForegroundColor Green
} else {
    Write-Host "[WARN] Could not enumerate audio devices." -ForegroundColor Yellow
}

if (-not $SkipTests) {
    Push-Location $RepoRoot
    try {
        & npm test
        if ($LASTEXITCODE -ne 0) { throw "Unit tests failed." }
    } finally {
        Pop-Location
    }
}

Write-Host "`n=== Setup Complete ===" -ForegroundColor Green
Write-Host "Double-click 'Voice Assist for VerseVIEW' on your Desktop (or run 'Start Voice Assist.bat') to launch."
