# 🧭 Scout Hike Tracker

Een gratis, lokaal draaiende en draagbare (portable) **live GPS-tracker & GPX-statistieken dashboard** voor Scouting hikes tot 30+ groepen — speciaal gebouwd voor gebieden met slecht mobiel bereik.

- **€0 budget & geen `npm install` nodig** — draait op standaard Node.js (Windows, macOS en Linux) zonder externe dependencies.
- **Slecht bereik proof** — werkt met de gratis open-source **Traccar Client** app (Android & iOS) met achtergrond-GPS en **offline buffering**.
- **GPX-route & Posten** — laadt direct je `.gpx`-route (`<trk>`/`<rte>`) en posten (`<wpt>`) op OpenStreetMap, OpenTopoMap en Satelliet.
- **Live controle** — kleurcodes voor *op route*, *van route af* (rood knipperend), *geen signaal* (minuten sinds laatste ping) en *stilstand*.
- **Statistieken & Export** — gelopen afstand, snelheid, afwijking, automatische aankomst-/vertrek-/etappetijden per post, Excel CSV-export en GPX-export per groep.
- **🏅 PDF Hike Certificaten** — genereer na afloop een A4-certificaat per groep (of alle groepen als één PDF-bundel) met hun gelopen route op de kaart, statistieken, postentijden en jullie eigen kamplogo.
- **🚲 Fietsploeg-ondersteuning** — aparte fietsploeg-trackers (`fiets-1`, `fiets-2`) met eigen icoon buiten de scout-statistieken, plus een speciale mobiele **`/fiets`**-kaart met aandachtsgroepen op afstand, terugzet-lijn naar de GPX-route (afstand + windrichting) en 1-tik fietsnavigatie.
- **🔒 Optionele Leiding-PIN** — scherm het dashboard en `/fiets` met één code af voor nieuwsgierige scouts (ideaal voor RSW), terwijl Traccar Client (`/osmand`) en de eigen groepspagina (`/join/...`) zonder PIN blijven werken.
- **🕒 Start-/eindtijd voor locatieverzameling (AVG/privacy)** — stel exact in vanaf wanneer tot wanneer GPS-punten mogen worden opgeslagen (vertraagde offline-buffer punten van tijdens de hike tellen gewoon mee; punten vooraf of na afloop worden niet opgeslagen).
- **Start-kaarten & QR-codes** — directe **Traccar Client Instellingen-QR** (1 scan vult alles in!) én printbare kaarten per groep en fietsploeg.

## Snel starten

- **Windows:** dubbelklik op `START-HIKE.bat` (lokaal testen) of `START-MET-TUNNEL.bat` (met gratis Cloudflare Tunnel voor 4G-telefoons).
- **macOS:** run eenmalig `chmod +x START-HIKE.command START-MET-TUNNEL.command` en dubbelklik op `START-MET-TUNNEL.command`.
- **Handmatig:** `node server.js` en open `http://localhost:3000`.

Zie **[HANDLEIDING.md](HANDLEIDING.md)** voor de volledige Nederlandse handleiding (inclusief gratis Cloudflare Tunnel en overzetten naar een andere laptop).
