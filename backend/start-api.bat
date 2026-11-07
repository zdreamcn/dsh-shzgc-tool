@echo off
chcp 65001 >nul
setlocal

REM Always run from this script's own folder
cd /d "%~dp0"

set PYTHONIOENCODING=utf-8
set DEBUG=false
set PY=C:\Users\55185\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe

echo ============================================
echo   Shzgc Backend - Local Dev Server
echo ============================================
echo.
echo Working dir: %CD%
echo Database:    local PostgreSQL / shzgczyjsxy_dev
echo API:         http://127.0.0.1:8000
echo Docs:        http://127.0.0.1:8000/api/docs
echo.
echo Close this window to stop the server.
echo ============================================
echo.

if not exist "%PY%" (
  echo [ERROR] Python not found: %PY%
  pause
  exit /b 1
)

if not exist "app\main.py" (
  echo [ERROR] app\main.py not found. Run this from the backend folder.
  pause
  exit /b 1
)

"%PY%" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

echo.
echo Server stopped.
pause