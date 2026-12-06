@echo off
chcp 65001 >nul
title Scout Hike Tracker - Lokale Server
cd /d "%~dp0"

set "NODE_BIN="
if exist "%~dp0node.exe" set "NODE_BIN=%~dp0node.exe"
if not defined NODE_BIN (
    where node >nul 2>nul
    if not errorlevel 1 set "NODE_BIN=node"
)

if not defined NODE_BIN goto no_node

echo ====================================================
echo   Scout Hike Tracker wordt gestart...
echo   Dashboard opent op: http://localhost:3000
echo   Sluit dit venster NIET tijdens de hike!
echo ====================================================
echo.

start "" http://localhost:3000
"%NODE_BIN%" server.js
echo.
echo Server is gestopt.
pause
exit /b 0

:no_node
echo [FOUT] Node.js is niet gevonden op deze PC!
echo Installeer de gratis LTS-versie via: https://nodejs.org/
echo Of zet een portable node.exe direct in deze map.
echo.
pause
exit /b 1
