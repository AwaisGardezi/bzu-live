@echo off
setlocal
chcp 65001 >nul
title BZU Live - Poster Studio
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   Node.js was not found on this computer.
  echo   Install Node.js 18 or newer from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

echo.
echo   ============================================
echo      BZU LIVE - Poster Studio
echo   ============================================
echo.
echo   Open  : http://localhost:5173
echo.
echo   Stopping any older BZU Live server...
call :stop_port 5173
echo.
echo   Starting the current version. Keep this window open.
echo.

node start-all.js
set "CODE=%ERRORLEVEL%"

echo.
echo   BZU Live has stopped.
pause
exit /b %CODE%

:stop_port
for /f "tokens=5" %%A in ('netstat -ano ^| findstr ":%~1 " ^| findstr "LISTENING"') do taskkill /PID %%A /T /F >nul 2>&1
exit /b 0
