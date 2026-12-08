@echo off
rem NightMare detector: checks the Volatility indices every minute with your hourly checks and alerts
rem the Terminal, Telegram (the Scanner's bot) and data\alerts.jsonl. It never trades. Keep this window open.
title NightMare detector
rem OPENSSL_CONF on this PC points at the WAMP PHP copy, which stops node from starting: clear it for this window
set "OPENSSL_CONF="
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org and run this again. & pause & exit /b 1)
node detector.js
echo.
echo The detector stopped. Press a key to close this window.
pause >nul
