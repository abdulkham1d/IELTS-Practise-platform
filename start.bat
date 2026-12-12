@echo off
title Reading Room - IELTS Reading Lab
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js 20+ from https://nodejs.org
  pause
  exit /b 1
)
echo Starting Reading Room...
node server.mjs
pause
