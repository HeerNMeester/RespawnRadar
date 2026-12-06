#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Fout: Node.js is niet geïnstalleerd. Download gratis via https://nodejs.org/"
  exit 1
fi

echo "Scout Hike Tracker starten op http://localhost:3000 ..."
if command -v open >/dev/null 2>&1; then
  (sleep 1 && open http://localhost:3000) &
elif command -v xdg-open >/dev/null 2>&1; then
  (sleep 1 && xdg-open http://localhost:3000) &
fi

node server.js
