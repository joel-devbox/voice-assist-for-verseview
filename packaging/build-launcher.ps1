<#
.SYNOPSIS
    Compiles the native Windows GUI launcher VoiceAssist.exe (zero console window,
    single-instance Mutex, Windows Job Object cleanup, embedded app-icon.ico).
#>
param(
    [string]$OutPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$SrcCs = Join-Path $PSScriptRoot "launcher\VoiceAssist.cs"
$IconIco = Join-Path $RepoRoot "public\app-icon.ico"
if (-not $OutPath) { $OutPath = Join-Path $RepoRoot "VoiceAssist.exe" }

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "Windows .NET Framework C# compiler not found at $csc"
}

$argsList = @(
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/platform:x64",
    "/r:System.Windows.Forms.dll",
    "/out:$OutPath"
)
if (Test-Path $IconIco) {
    $argsList += "/win32icon:$IconIco"
}
$argsList += $SrcCs

& $csc @argsList
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $OutPath)) {
    throw "Failed to compile VoiceAssist.exe"
}

$len = (Get-Item $OutPath).Length
Write-Host "[OK] Built native launcher: $OutPath ($len bytes)" -ForegroundColor Green
