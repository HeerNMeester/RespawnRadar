@echo off
chcp 65001 >nul
title Scout Hike Tracker + Gratis Cloudflare Tunnel
cd /d "%~dp0"

set "NODE_BIN="
if exist "%~dp0node.exe" set "NODE_BIN=%~dp0node.exe"
if not defined NODE_BIN (
    where node >nul 2>nul
    if not errorlevel 1 set "NODE_BIN=node"
)
if not defined NODE_BIN goto no_node

set "CF_BIN="
if exist "%~dp0cloudflared.exe" set "CF_BIN=%~dp0cloudflared.exe"
if not defined CF_BIN (
    where cloudflared >nul 2>nul
    if not errorlevel 1 set "CF_BIN=cloudflared"
)

echo 1. Lokale Hike Tracker server starten in nieuw venster...
start "Scout Hike Server" /D "%~dp0" cmd /k ""%NODE_BIN%" server.js"
timeout /t 2 /nobreak >nul
start "" http://localhost:3000

if not defined CF_BIN goto no_cloudflared

echo.
echo 2. Gratis Cloudflare Tunnel starten...
echo    Kopieer straks de https://....trycloudflare.com URL hieronder
echo    en plak die in het dashboard onder tab "GPX, Groepen & Setup".
echo    LAAT DIT VENSTER OPEN TIJDENS DE HELE HIKE!
echo.
"%CF_BIN%" tunnel --url http://localhost:3000
pause
exit /b 0

:no_node
echo [FOUT] Node.js is niet gevonden op deze PC!
echo Installeer de gratis LTS-versie via: https://nodejs.org/
echo.
pause
exit /b 1

:no_cloudflared
echo.
echo ====================================================================
echo  cloudflared.exe is nog niet aanwezig op deze PC!
echo ====================================================================
echo  Om telefoons buiten via 4G te ontvangen heb je het gratis
echo  bestand cloudflared.exe nodig - 1 bestand, geen account nodig:
echo.
echo  Download: https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
echo  Hernoem het naar: cloudflared.exe
echo  Zet het direct in DEZE map: %~dp0
echo.
echo  Tip: Als je het in deze map zet, gaat het automatisch mee op je
echo  USB-stick naar de andere laptop!
echo ====================================================================
echo.
pause
exit /b 0
