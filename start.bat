@echo off
setlocal
title Jixuyong local server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Install Node.js 24 or newer from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\mysql2" (
  echo Installing dependencies, this takes a minute...
  call npm ci
  if errorlevel 1 (
    echo.
    echo npm ci failed. See the messages above.
    pause
    exit /b 1
  )
)

node scripts\start-local.mjs
echo.
pause
