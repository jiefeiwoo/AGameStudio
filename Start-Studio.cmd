@echo off
cd /d "%~dp0"
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 24 or newer is required. Install it and open a new terminal.
  if "%~1"=="" pause
  exit /b 1
)
node scripts/studio.mjs %*
set "studio_exit=%errorlevel%"
if "%~1"=="" pause
exit /b %studio_exit%
