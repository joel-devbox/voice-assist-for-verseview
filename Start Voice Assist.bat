@echo off
title Voice Assist for VerseVIEW
cd /d "%~dp0"
echo Starting Voice Assist for VerseVIEW (100%% Offline)...
echo Loading Bible databases - the browser will open automatically once ready.
echo Keep this window open while running; close it when finished to release the microphone.
echo.
set VV_OPEN_BROWSER=1
node server.js
pause
