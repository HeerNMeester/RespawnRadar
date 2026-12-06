#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[FOUT] Node.js is niet gevonden op deze Mac!"
  echo "Installeer gratis via: https://nodejs.org/ (of: brew install node)"
  read -r -p "Druk op Enter om te sluiten..."
  exit 1
fi

CF_BIN=""
if [ -x "./cloudflared" ]; then
  CF_BIN="./cloudflared"
elif command -v cloudflared >/dev/null 2>&1; then
  CF_BIN="cloudflared"
fi

echo "1. Lokale Hike Tracker server starten..."
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -di node server.js &
else
  node server.js &
fi
SERVER_PID=$!

# Stop lokale server netjes wanneer dit venster wordt gesloten (Ctrl+C)
cleanup() {
  echo ""
  echo "Server stoppen..."
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

sleep 2
open "http://localhost:3000"

if [ -z "$CF_BIN" ]; then
  echo ""
  echo "===================================================================="
  echo " cloudflared is nog niet geinstalleerd op deze Mac!"
  echo "===================================================================="
  echo " Installeer eenmalig gratis met Homebrew in Terminal:"
  echo "   brew install cloudflared"
  echo ""
  echo " Of download de macOS-versie via:"
  echo "   https://github.com/cloudflare/cloudflared/releases/latest"
  echo " Pak het bestand 'cloudflared' uit in DEZE map."
  echo ""
  echo " De lokale server draait alvast op http://localhost:3000"
  echo "===================================================================="
  wait "$SERVER_PID"
  exit 0
fi

echo ""
echo "2. Gratis Cloudflare Tunnel starten..."
echo "   Kopieer straks de https://....trycloudflare.com URL hieronder"
echo "   en plak die in het dashboard onder tab 'GPX, Groepen & Setup'."
echo "   LAAT DIT VENSTER OPEN TIJDENS DE HELE HIKE!"
echo ""
"$CF_BIN" tunnel --url http://localhost:3000
