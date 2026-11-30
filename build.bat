@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo          DORMEX UTC2 - BUILD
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

echo [1/2] Dang kiem tra va cai dat dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 goto error
echo [2/2] Dang build giao dien...
call npm run build
if errorlevel 1 goto error

echo.
echo [THANH CONG] Build DORMEX hoan tat. Thu muc dist da duoc tao/cap nhat.
pause
exit /b 0

:error
echo.
echo [THAT BAI] Qua trinh build gap loi. Hay kiem tra thong bao phia tren.
pause
exit /b 1
