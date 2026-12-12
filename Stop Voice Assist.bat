@echo off
title Stop Voice Assist for VerseVIEW
echo Stopping any running Voice Assist for VerseVIEW processes...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'VoiceAssist.exe' -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*') -or ($_.Name -eq 'python.exe' -and $_.CommandLine -like '*stream_asr.py*') } | ForEach-Object { Write-Host ('Stopping PID ' + $_.ProcessId + ' (' + $_.Name + ')'); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Done. All Voice Assist for VerseVIEW processes are stopped (0 background RAM/CPU used).
pause
