/**
 * Scout Hike Tracker — Zero-Dependency Portable Server
 * Runs on Node.js 18+ (Windows, macOS, Linux) with NO npm install required.
 *
 * Usage:
 *   node server.js
 *   PORT=3000 node server.js
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const { HikeStore } = require('./src/store');
const { parseGpx, buildGroupGpx } = require('./src/gpx');
const { computeGroupStats, computeBikeStats, buildStatsCsv } = require('./src/analytics');
const { parseIncomingTrackRequest } = require('./src/ingest');
const { HikeSimulator } = require('./src/simulator');
const { buildA4LandscapePdfFromJpeg, sanitizeFilename } = require('./src/pdf');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const SAMPLE_GPX_PATH = path.join(__dirname, 'samples', 'veluwe-scouting-hike-12km.gpx');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.gpx': 'application/gpx+xml; charset=utf-8',
};

const store = new HikeStore(DATA_DIR);
const sseClients = new Set();
const recentPings = [];
const tileProxyCache = new Map();

function resolveCertificateDir(rawDir) {
  const cleaned = typeof rawDir === 'string' && rawDir.trim() ? rawDir.trim() : 'certificaten';
  return path.isAbsolute(cleaned) ? path.normalize(cleaned) : path.resolve(__dirname, cleaned);
}

function buildCertMeta(cert) {
  const c = cert || {};
  const outputDir = c.outputDir || 'certificaten';
  return {
    subtitle: c.subtitle || '',
    footer: c.footer || 'Uitgereikt door de Hike-leiding',
    dateLabel: c.dateLabel || '',
    outputDir,
    resolvedOutputDir: resolveCertificateDir(outputDir),
    hasLogo: Boolean(c.logoDataUrl),
    logoUpdatedAt: c.logoUpdatedAt || 0,
  };
}

function recordRecentPings(points) {
  for (const pt of points) {
    recentPings.unshift({
      id: pt.id,
      lat: pt.lat,
      lon: pt.lon,
      ts: pt.ts,
      receivedAt: pt.receivedAt,
      batt: pt.batt,
      accuracy: pt.accuracy,
      source: pt.source,
      skipped: Boolean(pt.skipped),
    });
  }
  if (recentPings.length > 60) {
    recentPings.length = 60;
  }
}

let broadcastTimer = null;
function scheduleBroadcast(reason = 'update') {
  if (broadcastTimer) return;
  // Throttle bursts (e.g. 30 groups or offline buffer flush) to max ~2 broadcasts/sec
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const payload = JSON.stringify({ type: reason, ts: Date.now() });
    for (const res of sseClients) {
      try {
        res.write(`event: update\ndata: ${payload}\n\n`);
      } catch {
        sseClients.delete(res);
      }
    }
  }, 350);
}

const simulator = new HikeSimulator(store, (added) => {
  recordRecentPings(added);
  scheduleBroadcast('points');
});

function getLocalUrls() {
  const urls = [`http://localhost:${PORT}`];
  const nets = os.networkInterfaces();
  for (const ifaceList of Object.values(nets)) {
    if (!ifaceList) continue;
    for (const iface of ifaceList) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${PORT}`);
      }
    }
  }
  return urls;
}

function buildFullStateSnapshot() {
  const now = Date.now();
  const route = store.state.route;
  const settings = store.state.settings;

  const groups = store.state.groups.map((g) => {
    const pts = store.getGroupPoints(g.id);
    return computeGroupStats(g, pts, route, settings, now);
  });

  const bikes = (store.state.bikes || []).map((b) => {
    const pts = store.getGroupPoints(b.id);
    return computeBikeStats(b, pts, settings, now);
  });

  // Sort summary counts (scouts only — bikes excluded!)
  const summary = {
    totalGroups: groups.length,
    activeGroups: groups.filter((g) => g.pointCount > 0 && g.status !== 'finished').length,
    onRouteCount: groups.filter((g) => g.status === 'on_route' || g.status === 'at_post').length,
    offRouteCount: groups.filter((g) => g.status === 'off_route' || (g.status === 'stale' && g.isOffRoute)).length,
    staleCount: groups.filter((g) => g.status === 'stale').length,
    stationaryCount: groups.filter((g) => g.status === 'stationary').length,
    finishedCount: groups.filter((g) => g.status === 'finished').length,
    notStartedCount: groups.filter((g) => g.status === 'not_started').length,
    activeBikesCount: bikes.filter((b) => b.status === 'active').length,
  };

  return {
    hikeName: store.state.hikeName,
    publicUrl: store.state.publicUrl,
    pinEnabled: Boolean(store.state.leaderPin),
    leaderPin: store.state.leaderPin || '',
    trackingWindow: store.getTrackingWindowStatus(now),
    certificate: buildCertMeta(store.state.certificate),
    localUrls: getLocalUrls(),
    port: PORT,
    settings,
    route,
    groups,
    bikes,
    summary,
    recentPings: recentPings.slice(0, 25),
    simulatorRunning: simulator.running,
    serverTimeMs: now,
  };
}

// ---------- Leader PIN Auth Helpers ----------

function computeAuthToken() {
  const pin = store.state.leaderPin || '';
  if (!pin) return '';
  return crypto
    .createHmac('sha256', store.state.authSecret || 'respawn-radar-secret')
    .update(`pin:${pin}`)
    .digest('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function safeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isRequestAuthenticated(req) {
  if (!store.state.leaderPin) return true;
  const cookies = parseCookies(req);
  const expected = computeAuthToken();
  return Boolean(cookies.rr_auth && expected && safeEqualStr(cookies.rr_auth, expected));
}

function buildAuthCookieHeader(token, clear = false) {
  if (clear) {
    return 'rr_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
  }
  return `rr_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`;
}

function readBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Bestand of verzoek is te groot.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(text);
}

function serveStaticFile(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    sendText(res, 404, 'Niet gevonden');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleTrackIngestion(req, res, urlObj) {
  const queryParams = Object.fromEntries(urlObj.searchParams.entries());
  const bodyText = req.method === 'POST' || req.method === 'PUT' ? await readBody(req, 5 * 1024 * 1024) : '';
  const contentType = String(req.headers['content-type'] || '');

  const parsedPoints = parseIncomingTrackRequest(queryParams, bodyText, contentType);
  if (parsedPoints.length === 0) {
    // Traccar Client expects 200 OK or 400 on malformed request
    sendJson(res, 400, { ok: false, error: 'Geen geldige GPS-coördinaten gevonden (verwacht id, lat, lon).' });
    return;
  }

  const { accepted, skippedWindow } = store.addPointsDetailed(parsedPoints);
  if (accepted.length > 0) {
    recordRecentPings(accepted);
    scheduleBroadcast('points');
  }
  if (skippedWindow.length > 0) {
    // Log privacy-safe notice in-memory only (coordinates are NOT stored!)
    const notices = skippedWindow.map((s) => ({
      id: s.id,
      lat: null,
      lon: null,
      ts: s.ts,
      receivedAt: Date.now(),
      batt: null,
      accuracy: null,
      source: s.reason === 'before_start' ? 'voor-starttijd' : 'na-eindtijd',
      skipped: true,
    }));
    recordRecentPings(notices);
    scheduleBroadcast('pings');
  }

  // Always return 200 OK so Traccar Client does not endlessly retry rejected out-of-window fixes
  sendJson(res, 200, {
    ok: true,
    received: parsedPoints.length,
    accepted: accepted.length,
    skippedWindow: skippedWindow.length,
  });
}

const server = http.createServer(async (req, res) => {
  try {
    // Handle CORS preflight cleanly
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Tracker ingestion endpoints (Traccar Client / OsmAnd / OwnTracks / Browser check-in)
    const isRootTrackingGet =
      pathname === '/' &&
      req.method === 'GET' &&
      (urlObj.searchParams.has('lat') || urlObj.searchParams.has('location')) &&
      (urlObj.searchParams.has('id') || urlObj.searchParams.has('deviceid') || urlObj.searchParams.has('device_id'));

    const isRootTrackingPost = pathname === '/' && req.method === 'POST';

    if (
      pathname === '/osmand' ||
      pathname === '/osmand/' ||
      pathname === '/track' ||
      pathname === '/api/track' ||
      pathname === '/api/checkin' ||
      isRootTrackingGet ||
      isRootTrackingPost
    ) {
      await handleTrackIngestion(req, res, urlObj);
      return;
    }

    // 1b. Auth endpoints (always open so leaders/cyclists can unlock with PIN)
    if (pathname === '/api/auth/status' && req.method === 'GET') {
      sendJson(res, 200, {
        pinEnabled: Boolean(store.state.leaderPin),
        authenticated: isRequestAuthenticated(req),
        hikeName: store.state.hikeName,
      });
      return;
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const pin = String(body.pin || '').trim();
      if (!store.state.leaderPin) {
        sendJson(res, 200, { ok: true, authenticated: true });
        return;
      }
      if (!safeEqualStr(pin, store.state.leaderPin)) {
        sendJson(res, 401, { ok: false, error: 'Onjuiste PIN-code.' });
        return;
      }
      const token = computeAuthToken();
      sendJson(res, 200, { ok: true, authenticated: true }, { 'Set-Cookie': buildAuthCookieHeader(token) });
      return;
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildAuthCookieHeader('', true) });
      return;
    }

    // 1c. Public minimal join-status endpoint for scouts (/join/groep-01) — never leaks route or other groups!
    const joinStatusMatch = pathname.match(/^\/api\/join\/([^/]+)\/status$/);
    if (joinStatusMatch && req.method === 'GET') {
      const id = decodeURIComponent(joinStatusMatch[1]);
      const group = store.state.groups.find((g) => g.id === id);
      const bike = (store.state.bikes || []).find((b) => b.id === id);
      const target = bike ? { ...bike, role: 'bike' } : group ? { ...group, role: 'scout' } : null;
      const pts = store.getGroupPoints(id);
      const lastPt = pts.length > 0 ? pts[pts.length - 1] : null;
      sendJson(res, 200, {
        hikeName: store.state.hikeName,
        publicUrl: store.state.publicUrl,
        trackingWindow: store.getTrackingWindowStatus(),
        tracker: target
          ? {
              id: target.id,
              name: target.name,
              role: target.role,
              pointCount: pts.length,
              lastSeenMs: lastPt ? lastPt.ts : null,
            }
          : null,
      });
      return;
    }

    // 1d. Leader PIN protection for all leader /api/* routes
    if (pathname.startsWith('/api/') && !isRequestAuthenticated(req)) {
      sendJson(res, 401, { ok: false, authRequired: true, error: 'Leiding-PIN vereist.' });
      return;
    }

    // 2. Server-Sent Events (SSE) for real-time dashboard updates
    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // 3. Full dashboard state snapshot
    if (pathname === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, buildFullStateSnapshot());
      return;
    }

    // 4. Single group track & stats
    const groupTrackMatch = pathname.match(/^\/api\/group\/([^/]+)\/track$/);
    if (groupTrackMatch && req.method === 'GET') {
      const groupId = decodeURIComponent(groupTrackMatch[1]);
      const group = store.state.groups.find((g) => g.id === groupId);
      if (!group) {
        sendJson(res, 404, { error: 'Groep niet gevonden' });
        return;
      }
      const points = store.getGroupPoints(groupId);
      const stats = computeGroupStats(group, points, store.state.route, store.state.settings, Date.now());
      sendJson(res, 200, { group: stats, points });
      return;
    }

    // 5. Single group GPX export
    const groupGpxMatch = pathname.match(/^\/api\/group\/([^/]+)\/gpx$/);
    if (groupGpxMatch && req.method === 'GET') {
      const groupId = decodeURIComponent(groupGpxMatch[1]);
      const group = store.state.groups.find((g) => g.id === groupId);
      if (!group) {
        sendText(res, 404, 'Groep niet gevonden');
        return;
      }
      const points = store.getGroupPoints(groupId);
      const gpxXml = buildGroupGpx(group.name, points, store.state.route?.posts || []);
      const safeFile = group.id.replace(/[^a-z0-9_-]/gi, '_');
      res.writeHead(200, {
        'Content-Type': 'application/gpx+xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFile}.gpx"`,
      });
      res.end(gpxXml);
      return;
    }

    // 5b. Camp logo image endpoint (served as binary image so /api/state stays tiny)
    if (pathname === '/api/logo' && req.method === 'GET') {
      const dataUrl = store.state.certificate?.logoDataUrl || '';
      const m = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
      if (!m) {
        sendText(res, 404, 'Geen logo ingesteld');
        return;
      }
      const mime = m[1];
      const buf = Buffer.from(m[2], 'base64');
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'no-cache',
      });
      res.end(buf);
      return;
    }

    // 5c. Update certificate settings, output folder & camp logo
    if (pathname === '/api/certificate' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req, 5 * 1024 * 1024));
      store.updateCertificate(body);
      scheduleBroadcast('certificate');
      sendJson(res, 200, {
        ok: true,
        certificate: buildCertMeta(store.state.certificate),
      });
      return;
    }

    // 5d. Certificate data bundle (single ?groupId=... or all scout groups)
    if (pathname === '/api/certificates/data' && req.method === 'GET') {
      const now = Date.now();
      const targetId = urlObj.searchParams.get('groupId');
      const route = store.state.route;
      const settings = store.state.settings;

      const selectedGroups = targetId
        ? store.state.groups.filter((g) => g.id === targetId)
        : store.state.groups;

      if (targetId && selectedGroups.length === 0) {
        sendJson(res, 404, { error: 'Groep niet gevonden.' });
        return;
      }

      const items = selectedGroups.map((g) => {
        const points = store.getGroupPoints(g.id);
        const stats = computeGroupStats(g, points, route, settings, now);
        return { stats, points };
      });

      sendJson(res, 200, {
        hikeName: store.state.hikeName,
        certificate: buildCertMeta(store.state.certificate),
        route,
        settings,
        items,
        generatedAt: now,
      });
      return;
    }

    // 5e. Save generated A4 PDF certificate directly into configured output folder on disk
    if (pathname === '/api/certificates/save-pdf' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req, 15 * 1024 * 1024));
      const jpegDataUrl = String(body.jpegDataUrl || '');
      const m = jpegDataUrl.match(/^data:image\/jpe?g;base64,([\s\S]+)$/i);
      if (!m) {
        sendJson(res, 400, { ok: false, error: 'Ongeldige JPEG-data ontvangen.' });
        return;
      }

      const jpegBuf = Buffer.from(m[1], 'base64');
      const groupIdRaw = String(body.groupId || '');
      const numMatch = groupIdRaw.match(/(\d+)/);
      const groupNumPrefix = numMatch
        ? String(parseInt(numMatch[1], 10)).padStart(2, '0')
        : sanitizeFilename(groupIdRaw || '00');
      const groupLabel = String(body.groupName || groupIdRaw || 'Groep');
      const hikeLabel = String(store.state.hikeName || 'Hike');
      const title = `${groupNumPrefix} - Certificaat - ${groupLabel} - ${hikeLabel}`;
      const pdfBuf = buildA4LandscapePdfFromJpeg(jpegBuf, { title });

      const rawDir =
        typeof body.outputDir === 'string' && body.outputDir.trim()
          ? body.outputDir.trim()
          : store.state.certificate?.outputDir || 'certificaten';
      const targetDir = resolveCertificateDir(rawDir);
      fs.mkdirSync(targetDir, { recursive: true });

      const filename = `${sanitizeFilename(title)}.pdf`;
      const filePath = path.join(targetDir, filename);
      fs.writeFileSync(filePath, pdfBuf);

      sendJson(res, 200, {
        ok: true,
        filename,
        filePath,
        outputDir: targetDir,
        sizeBytes: pdfBuf.length,
      });
      return;
    }

    // 5f. Same-origin cached map tile proxy for crisp CORS-free PDF rendering (OSM & OpenTopoMap)
    const tileMatch = pathname.match(/^\/api\/map-tile\/(osm|topo)\/(\d{1,2})\/(\d+)\/(\d+)\.png$/);
    if (tileMatch && req.method === 'GET') {
      const [, style, z, x, y] = tileMatch;
      const cacheKey = `${style}/${z}/${x}/${y}`;
      if (tileProxyCache.has(cacheKey)) {
        const cached = tileProxyCache.get(cacheKey);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
        res.end(cached);
        return;
      }
      const upstream =
        style === 'topo'
          ? `https://tile.opentopomap.org/${z}/${x}/${y}.png`
          : `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 6000);
        const upstreamRes = await fetch(upstream, {
          headers: { 'User-Agent': 'RespawnRadar-ScoutHikeTracker/1.0' },
          signal: ac.signal,
        });
        clearTimeout(timer);
        if (!upstreamRes.ok) {
          sendText(res, 404, 'Tile niet beschikbaar');
          return;
        }
        const buf = Buffer.from(await upstreamRes.arrayBuffer());
        if (tileProxyCache.size > 350) {
          const firstKey = tileProxyCache.keys().next().value;
          tileProxyCache.delete(firstKey);
        }
        tileProxyCache.set(cacheKey, buf);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
        res.end(buf);
      } catch {
        sendText(res, 404, 'Tile offline');
      }
      return;
    }

    // 6. Excel-ready CSV export of all stats & checkpoint times
    if (pathname === '/api/export/csv' && req.method === 'GET') {
      const snap = buildFullStateSnapshot();
      const csv = buildStatsCsv(snap.groups, snap.route?.posts || []);
      const dateStr = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="hike-statistieken-${dateStr}.csv"`,
      });
      res.end(csv);
      return;
    }

    // 7. Full JSON backup & restore (for switching PCs easily)
    if (pathname === '/api/backup' && req.method === 'GET') {
      const backup = store.exportFullBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="hike-backup-${dateStr}.json"`,
      });
      res.end(JSON.stringify(backup, null, 2));
      return;
    }

    if (pathname === '/api/restore' && req.method === 'POST') {
      const body = await readBody(req, 30 * 1024 * 1024);
      const parsed = JSON.parse(body);
      simulator.stop();
      store.importFullBackup(parsed);
      scheduleBroadcast('restore');
      sendJson(res, 200, { ok: true, state: buildFullStateSnapshot() });
      return;
    }

    // 8. Upload GPX route + posts
    if (pathname === '/api/gpx' && req.method === 'POST') {
      const body = await readBody(req, 15 * 1024 * 1024);
      let xml = body;
      let filename = 'Hike Route';
      if ((req.headers['content-type'] || '').includes('application/json')) {
        const j = JSON.parse(body);
        xml = j.xml || '';
        filename = j.filename || filename;
      }
      const route = parseGpx(xml, filename.replace(/\.gpx$/i, ''));
      store.setRoute(route);
      scheduleBroadcast('route');
      sendJson(res, 200, { ok: true, route });
      return;
    }

    // 9. Load built-in 12km sample GPX
    if (pathname === '/api/sample-gpx' && req.method === 'POST') {
      if (!fs.existsSync(SAMPLE_GPX_PATH)) {
        sendJson(res, 404, { error: 'Voorbeeld GPX-bestand niet gevonden.' });
        return;
      }
      const xml = fs.readFileSync(SAMPLE_GPX_PATH, 'utf8');
      const route = parseGpx(xml, 'Veluwe Scouting Hike (12 km)');
      store.setRoute(route);
      scheduleBroadcast('route');
      sendJson(res, 200, { ok: true, route });
      return;
    }

    // 10. Update hike config & thresholds
    if (pathname === '/api/config' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      store.updateConfig(body);
      scheduleBroadcast('config');
      const extraHeaders = {};
      if (typeof body.leaderPin === 'string') {
        extraHeaders['Set-Cookie'] = store.state.leaderPin
          ? buildAuthCookieHeader(computeAuthToken())
          : buildAuthCookieHeader('', true);
      }
      sendJson(res, 200, { ok: true, state: buildFullStateSnapshot() }, extraHeaders);
      return;
    }

    // 11. Update groups list
    if (pathname === '/api/groups' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const groups = store.setGroups(body.groups || []);
      scheduleBroadcast('groups');
      sendJson(res, 200, { ok: true, groups });
      return;
    }

    // 11b. Update fietsploeg (bikes) list
    if (pathname === '/api/bikes' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const bikes = store.setBikes(body.bikes || []);
      scheduleBroadcast('bikes');
      sendJson(res, 200, { ok: true, bikes });
      return;
    }

    // 12. Clear tracking data (all or 1 group)
    if (pathname === '/api/clear' && req.method === 'POST') {
      const bodyText = await readBody(req);
      const body = bodyText ? JSON.parse(bodyText) : {};
      if (!body.groupId) {
        simulator.stop();
        recentPings.length = 0;
      }
      store.clearPoints(body.groupId || null);
      scheduleBroadcast('clear');
      sendJson(res, 200, { ok: true });
      return;
    }

    // 13. Built-in Simulator start/stop
    if (pathname === '/api/simulator/start' && req.method === 'POST') {
      const bodyText = await readBody(req);
      const body = bodyText ? JSON.parse(bodyText) : {};
      const result = simulator.start({
        groupCount: Number(body.groupCount) || 15,
        speedMultiplier: Number(body.speedMultiplier) || 30,
      });
      scheduleBroadcast('simulator');
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === '/api/simulator/stop' && req.method === 'POST') {
      const result = simulator.stop();
      scheduleBroadcast('simulator');
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // 14. Mobile group join / setup / manual check-in page (/join/groep-01 or /join/fiets-1)
    if (pathname.startsWith('/join/')) {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'join.html'));
      return;
    }

    // 14b. Mobile Fietsploeg map view (/fiets or /bike)
    if (pathname === '/fiets' || pathname === '/fiets/' || pathname === '/bike') {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'fiets.html'));
      return;
    }

    // 14c. Printable PDF Certificates (/certificaat/:groupId or /certificaten)
    if (pathname === '/certificaten' || pathname === '/certificaten/' || pathname.startsWith('/certificaat/')) {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'certificaat.html'));
      return;
    }

    // 15. Static files (dashboard)
    if (pathname === '/' || pathname === '/index.html') {
      serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }

    const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safeRel);
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      sendText(res, 403, 'Verboden');
      return;
    }
    serveStaticFile(res, fullPath);
  } catch (err) {
    console.error('Serverfout:', err);
    sendJson(res, 500, { ok: false, error: err.message || 'Interne serverfout' });
  }
});

// Periodic heartbeat to keep SSE alive & refresh "minutes since last fix" on clients
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[FOUT] Poort ${PORT} is al in gebruik!`);
    console.error('Sluit eerst het oude Scout Hike Tracker venster voordat je opnieuw start.\n');
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log('====================================================');
  console.log('  Scout Hike Tracker gestart!');
  console.log('====================================================');
  console.log(`  Dashboard:     http://localhost:${PORT}`);
  for (const url of getLocalUrls().slice(1)) {
    console.log(`  Lokaal netwerk: ${url}`);
  }
  console.log(`  Traccar URL:   http://localhost:${PORT}/osmand`);
  console.log(`  Datamap:       ${DATA_DIR}`);
  console.log('----------------------------------------------------');
  console.log('  Tip: Start een gratis Cloudflare Tunnel voor 4G-bereik:');
  console.log(`       cloudflared tunnel --url http://127.0.0.1:${PORT}`);
  console.log('====================================================');
});
