@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo          DORMEX UTC2 - RUN
echo ==========================================

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Node.js. Hay cai Node.js 20.19+ hoac 22.12+ va mo lai file nay.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay npm. Hay cai lai Node.js.
  pause
  exit /b 1
)

echo [1/3] Dang kiem tra va cai dat dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 goto error
echo [2/3] Dang build ung dung...
call npm run build
if errorlevel 1 goto error

echo [3/3] Dang khoi dong may chu DORMEX...
set NODE_ENV=production
set PORT=3000
 echo.
echo Website: http://localhost:3000
echo Nhan Ctrl+C de dung may chu.
echo ==========================================
call npm run start
if errorlevel 1 goto error
exit /b 0

:error
echo.
echo [THAT BAI] Khong the khoi dong DORMEX. Hay kiem tra thong bao phia tren.
pause
exit /b 1
