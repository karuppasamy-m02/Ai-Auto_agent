@echo off
title AGAM LMS Autopilot - Windows Setup (by KARUPPASAMY M)
echo ================================================================
echo   AGAM LMS AUTOPILOT - Windows Setup
echo   Author / Creator: KARUPPASAMY M
echo ================================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed!
    echo Please install Node.js LTS from https://nodejs.org/ and run setup.bat again.
    echo.
    pause
    exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODE_VER=%%v
echo [OK] Found Node.js %NODE_VER%

if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    echo [OK] Found Google Chrome
) else if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" (
    echo [OK] Found Google Chrome (x86)
) else (
    echo [WARNING] Google Chrome was not found in default Program Files.
    echo Install Chrome from https://www.google.com/chrome/ or set CHROME_PATH.
)

echo.
echo [1/2] Installing dependencies...
call npm install
if %errorlevel% neq 0 (
    echo [ERROR] npm install failed. Check your internet connection and retry.
    pause
    exit /b 1
)

echo.
echo [2/2] Building dashboard and server...
call npm run build
if %errorlevel% neq 0 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo.
echo ================================================================
echo   Setup complete!
echo   Double-click start.bat to launch AGAM LMS Autopilot.
echo   Dashboard URL: http://127.0.0.1:3456
echo ================================================================
echo.
pause
