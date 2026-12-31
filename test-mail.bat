@echo off
setlocal
title Jixuyong mail test
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 24 or newer from https://nodejs.org
  echo.
  pause
  exit /b 1
)
node scripts\mail-test.mjs %*
echo.
pause
