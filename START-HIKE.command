#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[FOUT] Node.js is niet gevonden op deze Mac!"
  echo "Installeer gratis via: https://nodejs.org/ (of: brew install node)"
  read -r -p "Druk op Enter om te sluiten..."
  exit 1
fi

echo "===================================================="
echo "  Scout Hike Tracker wordt gestart op macOS..."
echo "  Dashboard opent op: http://localhost:3000"
echo "  Sluit dit venster NIET tijdens de hike!"
echo "  (Slaapstand wordt automatisch tegengehouden)"
echo "===================================================="
echo ""

(sleep 1 && open "http://localhost:3000") &

# caffeinate houdt de Mac wakker zolang de server draait
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -di node server.js
else
  node server.js
fi
