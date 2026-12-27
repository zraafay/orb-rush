@echo off
setlocal
title Orb Rush - LAN Game Server
cd /d "%~dp0"
rem Make sure no inherited Node options block LAN access (the server must bind 0.0.0.0).
set NODE_OPTIONS=

rem Find Node.js: first on PATH, then the default install folder.
where node >nul 2>nul
if not errorlevel 1 (
  node server\server.js --open
  goto done
)

if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" server\server.js --open
  goto done
)

echo.
echo  Node.js was not found on this PC.
echo.
echo  Install Node.js LTS once from https://nodejs.org
echo  (accept the default options), then run StartGame.bat again.
echo  The game itself never needs the internet.
echo.
pause
goto :eof

:done
if errorlevel 1 pause
endlocal
