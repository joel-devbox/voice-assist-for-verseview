<#
.SYNOPSIS
    Reproducible build script for Voice Assist for VerseVIEW.
    From a clean checkout, produces:
      - dist/VoiceAssist-for-VerseVIEW-<Version>-Setup.exe  (Inno Setup per-user, no admin)
      - dist/VoiceAssist-for-VerseVIEW-<Version>-Portable-win-x64.zip
      - dist/SHA256SUMS.txt
    Bundles SHA-256-verified portable Node.js v22.14.0 + embedded Python 3.12.10 + hash-checked wheels.
#>
param(
    [string]$Version = "",
    [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Version) { $Version = (Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json).version }
$PkgDir = $PSScriptRoot
$StagingDir = Join-Path $PkgDir "staging"
$CacheDir = Join-Path $PkgDir "cache"
$DistDir = Join-Path $RepoRoot "dist"

$NodeUrl = "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip"
$NodeSha = "55b639295920b219bb2acbcfa00f90393a2789095b7323f79475c9f34795f217"
$NodeZipName = "node-v22.14.0-win-x64.zip"

$PyUrl = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
$PySha = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
$PyZipName = "python-3.12.10-embed-amd64.zip"

New-Item -ItemType Directory -Force -Path $CacheDir, $DistDir | Out-Null
if (Test-Path $StagingDir) {
    try {
        Remove-Item -Recurse -Force $StagingDir -ErrorAction Stop
    } catch {
        # Windows sometimes keeps a previous build's python/numpy DLLs locked (antivirus scan); build in a fresh folder.
        $StagingDir = Join-Path $PkgDir ("staging-" + (Get-Date -Format "yyyyMMddHHmmss"))
        Write-Host "[WARN] Old staging folder is locked; using $StagingDir" -ForegroundColor Yellow
    }
}
New-Item -ItemType Directory -Force -Path $StagingDir | Out-Null

function Get-VerifiedFile([string]$Url, [string]$Dest, [string]$ExpectedSha) {
    if (-not (Test-Path $Dest)) {
        Write-Host "[Download] $Url" -ForegroundColor Cyan
        & curl.exe -sL -o $Dest $Url
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Dest)) { throw "Download failed: $Url" }
    }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $Dest).Hash.ToLower()
    if ($actual -ne $ExpectedSha.ToLower()) {
        Remove-Item -Force $Dest -ErrorAction SilentlyContinue
        throw "SHA-256 mismatch for $Dest! Expected $ExpectedSha, got $actual"
    }
    Write-Host "[OK] SHA-256 verified: $(Split-Path -Leaf $Dest)" -ForegroundColor Green
}

Write-Host "=== Building Voice Assist for VerseVIEW v$Version ===" -ForegroundColor Cyan

# 1. Stage clean application files only (runtime binaries, scripts, schemas, UI)
$topFiles = @("server.js", "package.json", "README.md", "LICENSE", "NOTICE", "PRIVACY.md", "SECURITY.md", "CHANGELOG.md", "Start Voice Assist.bat", "Stop Voice Assist.bat")
foreach ($f in $topFiles) {
    Copy-Item (Join-Path $RepoRoot $f) (Join-Path $StagingDir $f) -Force
}
foreach ($d in @("lib", "public", "schemas")) {
    Copy-Item -Recurse -Force (Join-Path $RepoRoot $d) (Join-Path $StagingDir $d)
}
New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "service"), (Join-Path $StagingDir "scripts"), (Join-Path $StagingDir "docs") | Out-Null
foreach ($sf in @("stream_asr.py", "audio_sources.py", "malayalam_asr.py", "vocal_iso.py", "worship_ctc.py", "worship_ctc_prior.json", "ml_ref_spotter.py", "ml_ref_spotter_lexicon.json", "ml_ref_spotter_prior.json", "requirements.txt")) {
    Copy-Item (Join-Path $RepoRoot "service\$sf") (Join-Path $StagingDir "service\$sf") -Force
}
foreach ($sc in @("download-models.js", "download-malayalam-model.js", "download-vocal-model.js")) {
    Copy-Item (Join-Path $RepoRoot "scripts\$sc") (Join-Path $StagingDir "scripts\$sc") -Force
}
Copy-Item (Join-Path $RepoRoot "docs\data-sources.md") (Join-Path $StagingDir "docs\data-sources.md") -Force
New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "test") | Out-Null
Copy-Item (Join-Path $RepoRoot "test\docs-examples.json") (Join-Path $StagingDir "test\docs-examples.json") -Force

# Anonymize confusions.json in staged package
node -e "
const fs = require('node:fs');
const p = process.argv[1];
const data = JSON.parse(fs.readFileSync(p, 'utf8'));
for (const section of ['books', 'keywords']) {
  for (const entry of Object.values(data[section] || {})) {
    if (Array.isArray(entry.sessions)) entry.sessions = entry.sessions.map((_, i) => 's' + (i + 1));
    if (Array.isArray(entry.speakers)) entry.speakers = entry.speakers.map((_, i) => 'spk' + (i + 1));
  }
}
fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8');
" (Join-Path $StagingDir "lib\refparse\confusions.json")

# 2. Build native launcher VoiceAssist.exe directly into staging
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PkgDir "build-launcher.ps1") -OutPath (Join-Path $StagingDir "VoiceAssist.exe")
if ($LASTEXITCODE -ne 0) { throw "Launcher build failed." }

# 3. Bundle portable Node.js v22.14.0 (SHA-256 verified)
$nodeZip = Join-Path $CacheDir $NodeZipName
Get-VerifiedFile -Url $NodeUrl -Dest $nodeZip -ExpectedSha $NodeSha
$nodeTmp = Join-Path $CacheDir "node_extract"
if (Test-Path $nodeTmp) { Remove-Item -Recurse -Force $nodeTmp }
Expand-Archive -Path $nodeZip -DestinationPath $nodeTmp -Force
$nodeDest = Join-Path $StagingDir "runtime\node"
New-Item -ItemType Directory -Force -Path $nodeDest | Out-Null
Copy-Item (Join-Path $nodeTmp "node-v22.14.0-win-x64\node.exe") (Join-Path $nodeDest "node.exe") -Force
Remove-Item -Recurse -Force $nodeTmp
Write-Host "[OK] Bundled portable Node.js v22.14.0" -ForegroundColor Green

# 4. Bundle embedded Python 3.12.10 + hash-checked wheels (pip --require-hashes)
$pyZip = Join-Path $CacheDir $PyZipName
Get-VerifiedFile -Url $PyUrl -Dest $pyZip -ExpectedSha $PySha
$pyDest = Join-Path $StagingDir "runtime\python"
New-Item -ItemType Directory -Force -Path $pyDest | Out-Null
Expand-Archive -Path $pyZip -DestinationPath $pyDest -Force

# Enable site-packages in python312._pth
$pthFile = Join-Path $pyDest "python312._pth"
if (Test-Path $pthFile) {
    $pthContent = (Get-Content $pthFile -Raw) -replace '#import site', "Lib\site-packages`nimport site"
    Set-Content -Path $pthFile -Value $pthContent -NoNewline
}

$sitePkgs = Join-Path $pyDest "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $sitePkgs | Out-Null

# Use host Python 3.12 pip (or local venv pip) with --require-hashes --only-binary=:all: to install into embedded site-packages
# Any Python 3.x that has pip works (the wheels are fetched for cp312 win_amd64 regardless). Override with VV_BUILD_PYTHON.
$hostPipArgs = @()
$hostPipPy = $null
$pipCandidates = @()
if ($env:VV_BUILD_PYTHON) { $pipCandidates += ,@($env:VV_BUILD_PYTHON) }
$pipCandidates += ,@("py", "-3.12")
$pipCandidates += ,@("python")
$pipCandidates += ,@((Join-Path $env:LOCALAPPDATA "VoiceAssistForVerseVIEW\venv\Scripts\python.exe"))
foreach ($cand in $pipCandidates) {
    try {
        & $cand[0] @($cand | Select-Object -Skip 1) -m pip --version *> $null
        if ($LASTEXITCODE -eq 0) { $hostPipPy = $cand[0]; $hostPipArgs = @($cand | Select-Object -Skip 1); break }
    } catch { }
}
if (-not $hostPipPy) { throw "No Python with pip found. Install Python 3.12 (winget install Python.Python.3.12) or set VV_BUILD_PYTHON." }
$lockFile = Join-Path $PkgDir "requirements.lock.txt"
Write-Host "[Install] Installing hash-verified cp312 win_amd64 wheels into embedded Python..." -ForegroundColor Cyan
& $hostPipPy @hostPipArgs -m pip install --require-hashes --only-binary=:all: --platform win_amd64 --python-version 3.12 --implementation cp --target $sitePkgs -r $lockFile --no-deps --quiet
if ($LASTEXITCODE -ne 0) { throw "Hash-verified wheel install failed!" }
Write-Host "[OK] Bundled embedded Python 3.12.10 + hash-checked wheels" -ForegroundColor Green

# Smoke-test bundled portable Node + bundled embedded Python imports
& (Join-Path $nodeDest "node.exe") --version
& (Join-Path $pyDest "python.exe") -c "import sherpa_onnx, numpy, sounddevice, pyaudiowpatch; print('[OK] Bundled Python imports verified:', sherpa_onnx.__version__, numpy.__version__)"
if ($LASTEXITCODE -ne 0) { throw "Bundled runtime smoke-test failed!" }
# The service modules (including the Malayalam decoder) must import with the bundled Python.
& (Join-Path $pyDest "python.exe") -c "import sys; sys.path.insert(0, r'$StagingDir\service'); import audio_sources, malayalam_asr, vocal_iso, worship_ctc, ml_ref_spotter; print('[OK] Staged service modules import')"
if ($LASTEXITCODE -ne 0) { throw "Staged service modules do not import with the bundled Python!" }
# Every file the staged app requires must exist in the staged tree (catches a forgotten file in the list above).
& (Join-Path $nodeDest "node.exe") -e "const {execFileSync}=require('node:child_process'); process.chdir(process.argv[1]); for (const f of ['server.js','scripts/download-models.js','scripts/download-malayalam-model.js']) execFileSync(process.execPath,['--check',f],{stdio:'inherit'}); for (const m of ['lib/songs/songSession.js','lib/modelInstaller.js','lib/refparse/malayalam.js']) require(require('node:path').join(process.argv[1], m)); console.log('[OK] Staged Node modules load');" $StagingDir
if ($LASTEXITCODE -ne 0) { throw "Staged Node modules failed to load!" }
Remove-Item -Recurse -Force (Join-Path $StagingDir "service\__pycache__") -ErrorAction SilentlyContinue

# 5. Create Portable ZIP
$portableZip = Join-Path $DistDir "VoiceAssist-for-VerseVIEW-$Version-Portable-win-x64.zip"
if (Test-Path $portableZip) { Remove-Item -Force $portableZip }
Write-Host "[Pack] Creating portable ZIP: $portableZip ..." -ForegroundColor Cyan
Compress-Archive -Path (Join-Path $StagingDir "*") -DestinationPath $portableZip -CompressionLevel Optimal
Write-Host "[OK] Created $portableZip ($([Math]::Round((Get-Item $portableZip).Length / 1MB, 1)) MB)" -ForegroundColor Green

# 6. Build Inno Setup Setup.exe (if ISCC.exe is installed)
if (-not $SkipInstaller) {
    $iscc = Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue
    if (-not $iscc) {
        $iscc = @("C:\Program Files (x86)\Inno Setup 6\ISCC.exe", "C:\Program Files\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    }
    if (-not $iscc) {
        throw "Inno Setup 6 (ISCC.exe) not found. Install via 'winget install JRSoftware.InnoSetup' or pass -SkipInstaller."
    }
    Write-Host "[InnoSetup] Compiling Setup.exe via $iscc ..." -ForegroundColor Cyan
    & $iscc "/DAppVersion=$Version" "/DStagingDir=$StagingDir" "/DOutputDir=$DistDir" (Join-Path $PkgDir "installer.iss")
    if ($LASTEXITCODE -ne 0) { throw "ISCC compilation failed." }
    $setupExe = Join-Path $DistDir "VoiceAssist-for-VerseVIEW-$Version-Setup.exe"
    Write-Host "[OK] Created $setupExe ($([Math]::Round((Get-Item $setupExe).Length / 1MB, 1)) MB)" -ForegroundColor Green
}

# 7. Write SHA256SUMS.txt
$sumsPath = Join-Path $DistDir "SHA256SUMS.txt"
$artifacts = Get-ChildItem $DistDir -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | Sort-Object Name
$sumLines = foreach ($a in $artifacts) {
    $h = (Get-FileHash -Algorithm SHA256 -Path $a.FullName).Hash.ToLower()
    "$h  $($a.Name)"
}
Set-Content -Path $sumsPath -Value ($sumLines -join "`n")
Write-Host "`n=== SHA256SUMS.txt ===" -ForegroundColor Cyan
Get-Content $sumsPath
Write-Host "`nBUILD COMPLETE." -ForegroundColor Green
