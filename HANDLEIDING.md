# Scout Hike Tracker — Handleiding

Een volledig gratis, lokaal draaiende en 100% draagbare (portable) live GPS-tracker voor Scouting hikes tot 30+ groepen.
Geen betaalde diensten, geen `npm install` nodig, en makkelijk via een USB-stick te verplaatsen naar een andere laptop.

---

## 1. Hoe het werkt

- **Telefoons van de scouts:** draaien de gratis open-source app **Traccar Client** (Android & iOS).
  - Werkt betrouwbaar op de achtergrond (met scherm uit in de broekzak) gedurende 5+ uur.
  - **Offline buffering:** valt het mobiele bereik weg in het bos, dan spaart de app alle GPS-punten lokaal op en verstuurt ze automatisch zodra er weer even 4G/Edge is. Je raakt dus geen route of postentijden kwijt.
- **Laptop op de hoofdwacht:** draait deze lokale server (`server.js`) met het live kaart- & statistiekendashboard.
- **Brug tussen 4G en je laptop:** een gratis **Cloudflare Tunnel** (`cloudflared.exe`) geeft je lokale laptop direct een beveiligde `https://...trycloudflare.com` link — zonder account, zonder router-instellingen en ook werkend op camping-wifi of een 4G-hotspot.

---

## 2. Snel starten & thuis testen (zonder telefoons)

1. Dubbelklik op **`START-HIKE.bat`** (Windows) of run `./start-hike.sh` (Mac/Linux).
2. Je browser opent automatisch op `http://localhost:3000`.
3. Klik op **"Laad 12 km voorbeeldroute"** (of upload je eigen `.gpx` bestand in tab *GPX, Groepen & Setup*).
4. Klik rechtsboven op **"▶️ Demo simulatie"** om direct 15 virtuele groepen over de route te zien lopen — inclusief groepen die van de route afwijken en een groep met wegvallend bereik (offline buffering).
5. Klaar met testen? Ga naar **⚙️ GPX, Groepen & Setup** → **"🗑️ Wis alle gelopen GPS-data"** zodat je helemaal schoon start.

---

## 3. Makkelijk overzetten naar een andere laptop (Windows én macOS)

Omdat dit project **nul externe afhankelijkheden** heeft en alle data opslaat in de submap `data/`:

### Op Windows
1. Zorg dat op de hike-laptop **Node.js** staat (gratis LTS-versie via [nodejs.org](https://nodejs.org/)).
2. Download éénmalig het gratis programma **`cloudflared-windows-amd64.exe`** via:
   `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe`
   Hernoem het naar **`cloudflared.exe`** en zet het direct in deze projectmap (`Hike\cloudflared.exe`).
3. **Kopieer deze volledige map `Hike`** (inclusief `data/` en `cloudflared.exe`) op een USB-stick of OneDrive naar de andere laptop.
4. Dubbelklik op de andere laptop op **`START-MET-TUNNEL.bat`**.

### Op macOS (MacBook)
1. Installeer **Node.js** via [nodejs.org](https://nodejs.org/) (of `brew install node`).
2. Installeer **Cloudflare Tunnel** eenmalig via Terminal met `brew install cloudflared` (of zet het gedownloade `cloudflared`-bestand in de `Hike`-map).
3. Kopieer de volledige map `Hike` naar de Mac.
4. Geef de scripts éénmalig uitvoer-rechten in Terminal:
   `chmod +x START-HIKE.command START-MET-TUNNEL.command`
5. Dubbelklik daarna op **`START-MET-TUNNEL.command`** (houdt via `caffeinate` ook automatisch de slaapstand van de MacBook tegen!).

> **Tip:** Je kunt in het dashboard onder tab *Setup* ook altijd een 1-bestand backup (`hike-backup-....json`) downloaden en op een andere PC/Mac weer inladen.

---

## 4. Op de hike-dag (stappenplan)

### Voor de start (15 min vooraf)
1. Verbind de hike-laptop met internet (wifi of 4G-hotspot) en zet slaapstand van de laptop uit!
2. Dubbelklik op **`START-MET-TUNNEL.bat`**.
3. In het zwarte tunnel-venster verschijnt een adres zoals:
   `https://random-woorden-hier.trycloudflare.com`
   **Sluit dit venster tijdens de hike niet!** (Als je het sluit en opnieuw opent krijg je een nieuwe URL.)
4. Plak die URL in het dashboard onder **⚙️ GPX, Groepen & Setup → Publieke Tunnel-URL**. *(Optioneel voor wedstrijden/RSW: vul daaronder ook een **🔒 Leiding-PIN** in, bijv. `2727`, zodat scouts via de Cloudflare-link niet het dashboard of `/fiets` kunnen bekijken — Traccar Client blijft gewoon zonder PIN werken.)* Klik op **Opslaan**.
5. *(Optioneel voor privacy/AVG)* Stel onder **3. Controle-drempelwaarden & Tijdvenster** een **start- en eindtijd** in voor het verzamelen van locatiegegevens (bijv. 09:00–15:30). GPS-punten buiten dit tijdvenster worden niet opgeslagen, terwijl vertraagde offline-buffer punten uit het bos die wél binnen de hike-tijd zijn gemeten nog netjes worden verwerkt.
6. Ga onderaan naar **Start-kaarten & QR-codes** (je kunt ze op het scherm laten scannen of vooraf uitprinten als je de tunnel al open hebt).

### Bij de start van elke groep (30 sec per groep)
1. Laat één scout per groep de QR-code van hun groep scannen.
2. Op hun telefoon opent een simpele Nederlandse pagina met:
   - Directe downloadlinks naar **Traccar Client** (Android / iPhone)
   - 1-klik kopieerknoppen voor hun **Groeps-ID** (`groep-01` t/m `groep-30`) en de **Server-URL** (`https://.../osmand`)
   - Aanbevolen instellingen:
     - **Interval:** `60` seconden (of afstand `50` meter)
     - **Offline buffering:** **AAN**
     - **Locatietoestemming:** "Altijd toestaan" (en op Android batterijoptimalisatie uitzetten voor Traccar Client)
3. Zodra de scout tracking aanzet, springt hun kaartje in het dashboard binnen enkele seconden op **✅ Verbonden**!
4. Lukt de app op een telefoon niet? Op dezelfde mobiele pagina zit een blauwe knop **"📍 Stuur nu mijn huidige GPS-locatie"** als handmatige nood-check-in.

---

## 5. Fietsploeg (controle & verdwaalde groepen terugzetten)

- **Aparte trackers (`fiets-1`, `fiets-2`):** standaard staan er 2 fietsploegen ingesteld (aanpasbaar onder **⚙️ GPX, Groepen & Setup → 🚲 Fietsploeg**). Zet op hun telefoon gewoon **Traccar Client** aan met ID `fiets-1` / `fiets-2` (of scan hun paarse start-kaart).
  - Ze verschijnen op de kaart als duidelijk **🚲 F1 / F2**-icoon.
  - Ze krijgen **geen** van-route waarschuwing en tellen **niet** mee in scout-statistieken of Excel-exports.
  - Op de hoofdwacht zie je bij elke groep direct welke fietsploeg het dichtst in de buurt fietst (handig voor over de porto!).
- **Mobiele Fietsploeg-kaart (`/fiets`):** scan de `/fiets` QR-code onder *Setup* op de telefoon van de fietsploeg:
  - Grote kaart met eigen GPS-positie, alle 30 groepen, de GPX-route en posten.
  - **Aandachtsbalk bovenaan:** groepen die van route af zijn, stilstaan of geen bereik hebben — automatisch gesorteerd op afstand vanaf de fietser.
  - **Terugzet-lijn & 1-tik navigatie:** tik op een groep voor een rode stippellijn naar het **dichtstbijzijnde punt op de GPX-route** (met afstand + windrichting, bijv. `140 m richting NW`) én directe knoppen om via Google Maps fietsnavigatie naar de groep of het terugzetpunt te fietsen.

---

## 6. Tijdens en na de hike

- **Live Kaart:** groepen die van de GPX-route afwijken springen automatisch bovenaan met een rode knipperende marker. Klik op een groep voor hun volledige gelopen spoor, afwijking in meters, postentijden en batterijpercentage.
- **Slecht bereik:** als een groep door een bos zonder 4G loopt, zie je ze oranje worden ("Geen signaal — 14 min geleden"). Zodra ze weer even bereik hebben stuurt Traccar Client de volledige opgespaarde buffer door en worden alle gemiste route- en postentijden automatisch met terugwerkende kracht aangevuld.
- **Na afloop (Statistieken & PDF Certificaten):**
  - Ga naar **📊 Statistieken & Posten** en klik op **📥 Export Excel (CSV)** voor alle afstanden, snelheden, afwijkingen en postentijden, of download per groep het gelopen `.gpx`-bestand.
  - **🏅 PDF Certificaten:** upload onder **⚙️ GPX, Groepen & Setup → 🏅 Hike Certificaten & Kamp-logo** jullie kamplogo (PNG/JPG/SVG), optionele subtitel/voettekst en stel eventueel een eigen **uitvoermap** in (standaard `certificaten` in de projectmap). Klik daarna bij een groep op **🏅 PDF** (of op **🏅 Alle Certificaten (PDF)** voor alle actieve groepen):
    - Klik op **💾 Sla PDF('s) op in map** om direct voor elke groep een los `.pdf`-bestand op schijf op te slaan in de ingestelde map (ideaal om los door te mailen/appen).
    - Of klik op **🖨️ Printen** om ze direct op A4-liggend uit te printen.
