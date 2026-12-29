@echo off
title AGAM LMS Autopilot - Server (by KARUPPASAMY M)
echo ================================================================
echo   AGAM LMS AUTOPILOT
echo   Author / Creator: KARUPPASAMY M
echo   Dashboard: http://127.0.0.1:3456
echo ================================================================
echo.

if not exist "dist-server\index.js" (
    echo [INFO] First-time setup detected. Running setup.bat...
    call setup.bat
    if %errorlevel% neq 0 exit /b 1
)

echo Starting local server...
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:3456"
call npm start
pause
