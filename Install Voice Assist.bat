@echo off
title Voice Assist for VerseVIEW - One-Click Setup
cd /d "%~dp0"
echo Starting Voice Assist for VerseVIEW setup...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"
echo.
if %ERRORLEVEL% NEQ 0 (
    echo Setup encountered an error. Check the message above and re-run after installing any missing prerequisite.
) else (
    echo Setup finished successfully! You can close this window and double-click "Voice Assist for VerseVIEW" on your Desktop.
)
echo.
pause
