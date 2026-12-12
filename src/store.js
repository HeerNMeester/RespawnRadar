/**
 * Portable Crash-Safe File Store (zero dependencies).
 * Everything lives inside ./data/ so copying the project folder to another PC
 * brings the entire hike config, GPX route, posts, groups, bikes, and GPS history along!
 *
 * Files:
 *  - data/hike.json      (route, posts, groups, bikes, settings, publicUrl)
 *  - data/points.ndjson  (append-only GPS fix log, deduplicated & sorted in memory)
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DEFAULT_SETTINGS } = require('./analytics');

const GROUP_COLORS = [
  '#2563eb', '#16a34a', '#dc2626', '#9333ea', '#ea580c',
  '#0891b2', '#ca8a04', '#db2777', '#4f46e5', '#059669',
  '#b91c1c', '#7c3aed', '#d97706', '#0284c7', '#65a30d',
  '#be185d', '#3b82f6', '#10b981', '#ef4444', '#a855f7',
  '#f97316', '#06b6d4', '#eab308', '#ec4899', '#6366f1',
  '#14b8a6', '#e11d48', '#8b5cf6', '#f59e0b', '#0ea5e9',
];

const BIKE_COLORS = ['#7c3aed', '#c026d3', '#0f766e', '#ea580c', '#4338ca'];

function createDefaultGroups(count = 30) {
  const groups = [];
  for (let i = 1; i <= count; i++) {
    const num = String(i).padStart(2, '0');
    groups.push({
      id: `groep-${num}`,
      name: `Groep ${num}`,
      shortCode: `G${num}`,
      color: GROUP_COLORS[(i - 1) % GROUP_COLORS.length],
    });
  }
  return groups;
}

function createDefaultBikes(count = 2) {
  const bikes = [];
  for (let i = 1; i <= count; i++) {
    bikes.push({
      id: `fiets-${i}`,
      name: `Fietsploeg ${i}`,
      shortCode: `F${i}`,
      color: BIKE_COLORS[(i - 1) % BIKE_COLORS.length],
    });
  }
  return bikes;
}

function normalizeId(rawId) {
  return String(rawId || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '');
}

class HikeStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.hikeFile = path.join(dataDir, 'hike.json');
    this.pointsFile = path.join(dataDir, 'points.ndjson');

    this.state = {
      hikeName: 'Scouting Hike',
      publicUrl: '',
      leaderPin: '',
      authSecret: crypto.randomBytes(24).toString('hex'),
      trackingWindow: { start: '', end: '' },
      certificate: {
        subtitle: '',
        footer: 'Uitgereikt door de Hike-leiding',
        dateLabel: '',
        outputDir: 'certificaten',
        logoDataUrl: '',
        logoUpdatedAt: 0,
      },
      settings: { ...DEFAULT_SETTINGS },
      route: null,
      groups: createDefaultGroups(30),
      bikes: createDefaultBikes(2),
    };

    // Map<trackerId, Array<Point>> sorted by ts ascending
    this.pointsByGroup = new Map();
    // Map<trackerId, Set<dedupKey>> for fast deduplication
    this.seenTsByGroup = new Map();

    this.ensureDir();
    this.load();
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  load() {
    if (fs.existsSync(this.hikeFile)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(this.hikeFile, 'utf8'));
        this.state = {
          hikeName: loaded.hikeName || 'Scouting Hike',
          publicUrl: loaded.publicUrl || '',
          leaderPin: typeof loaded.leaderPin === 'string' ? loaded.leaderPin : '',
          authSecret: loaded.authSecret || crypto.randomBytes(24).toString('hex'),
          trackingWindow: normalizeTrackingWindow(loaded.trackingWindow),
          certificate: normalizeCertificate(loaded.certificate),
          settings: { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) },
          route: loaded.route || null,
          groups:
            Array.isArray(loaded.groups) && loaded.groups.length > 0
              ? loaded.groups
              : createDefaultGroups(30),
          bikes:
            Array.isArray(loaded.bikes)
              ? loaded.bikes
              : createDefaultBikes(2),
        };
        if (!loaded.authSecret) {
          this.saveState();
        }
      } catch (err) {
        console.error('Waarschuwing: kon data/hike.json niet lezen:', err.message);
      }
    } else {
      this.saveState();
    }

    this.pointsByGroup.clear();
    this.seenTsByGroup.clear();

    if (fs.existsSync(this.pointsFile)) {
      const content = fs.readFileSync(this.pointsFile, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const pt = JSON.parse(line);
          this._insertPointInMemory(pt, false);
        } catch {
          // Ignore corrupted partial line at EOF
        }
      }
      for (const [, arr] of this.pointsByGroup) {
        arr.sort((a, b) => a.ts - b.ts);
      }
    }
  }

  saveState() {
    this.ensureDir();
    const tmpFile = `${this.hikeFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.hikeFile);
  }

  /**
   * Resolve an incoming tracker ID against configured bikes first, then scout groups.
   * Supports flexible shortcuts: "fiets1", "f1", "bike-1", "groep01", "1", "g01".
   * Auto-creates unknown IDs as scout groups so no tracker is ever lost.
   */
  resolveOrCreateTracker(rawDeviceId) {
    const clean = normalizeId(rawDeviceId);
    if (!clean) return null;

    // 1. Check bikes first (exact ID, shortcut like fiets1/f1/bike1, or name)
    let bike = this.state.bikes.find((b) => normalizeId(b.id) === clean);
    if (bike) return { ...bike, role: 'bike' };

    const bikeMatch = clean.match(/^(?:fiets|fietsploeg|bike|f)[-_]?0*(\d{1,2})$/);
    if (bikeMatch) {
      const num = parseInt(bikeMatch[1], 10);
      bike = this.state.bikes.find(
        (b) => normalizeId(b.id) === `fiets-${num}` || normalizeId(b.id) === `fiets-${String(num).padStart(2, '0')}`
      );
      if (bike) return { ...bike, role: 'bike' };
    }

    bike = this.state.bikes.find((b) => normalizeId(b.name) === clean);
    if (bike) return { ...bike, role: 'bike' };

    // 2. Exact scout group ID match
    let found = this.state.groups.find((g) => normalizeId(g.id) === clean);
    if (found) return { ...found, role: 'scout' };

    // 3. Scout numeric shortcuts: "1", "01", "g1", "g01", "groep1", "groep01"
    const numMatch = clean.match(/^(?:groep|group|team|patrouille|g)?[-_]?0*(\d{1,3})$/);
    if (numMatch) {
      const numPadded = String(parseInt(numMatch[1], 10)).padStart(2, '0');
      const targetId = `groep-${numPadded}`;
      found = this.state.groups.find((g) => normalizeId(g.id) === targetId);
      if (found) return { ...found, role: 'scout' };
    }

    // 4. Match by normalized group name
    found = this.state.groups.find((g) => normalizeId(g.name) === clean);
    if (found) return { ...found, role: 'scout' };

    // 5. Auto-add unknown tracker ID so a typo on a phone still appears!
    const idx = this.state.groups.length;
    const shortCode = clean.slice(0, 4).toUpperCase();
    const newGroup = {
      id: clean,
      name: `Onbekend (${rawDeviceId})`,
      shortCode,
      color: GROUP_COLORS[idx % GROUP_COLORS.length],
      autoCreated: true,
    };
    this.state.groups.push(newGroup);
    this.saveState();
    return { ...newGroup, role: 'scout' };
  }

  _insertPointInMemory(pt, keepSorted = true) {
    if (!pt || !pt.id || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) return false;

    let seen = this.seenTsByGroup.get(pt.id);
    if (!seen) {
      seen = new Set();
      this.seenTsByGroup.set(pt.id, seen);
    }
    const dedupKey = `${Math.round(pt.ts / 1000)}:${pt.lat.toFixed(5)}:${pt.lon.toFixed(5)}`;
    if (seen.has(dedupKey)) return false;
    seen.add(dedupKey);

    let arr = this.pointsByGroup.get(pt.id);
    if (!arr) {
      arr = [];
      this.pointsByGroup.set(pt.id, arr);
    }

    if (!keepSorted || arr.length === 0 || pt.ts >= arr[arr.length - 1].ts) {
      arr.push(pt);
    } else {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid].ts <= pt.ts) lo = mid + 1;
        else hi = mid;
      }
      arr.splice(lo, 0, pt);
    }
    return true;
  }

  getTrackingWindowStatus(nowMs = Date.now()) {
    const win = normalizeTrackingWindow(this.state.trackingWindow);
    const startMs = parseWindowTimeMs(win.start);
    const endMs = parseWindowTimeMs(win.end);

    if (startMs == null && endMs == null) {
      return {
        start: '',
        end: '',
        startMs: null,
        endMs: null,
        status: 'always',
        label: 'Altijd actief',
      };
    }

    let status = 'active';
    let label = 'Actief';
    if (startMs != null && nowMs < startMs) {
      status = 'before_start';
      label = `Start om ${formatShortDateTimeNL(startMs)}`;
    } else if (endMs != null && nowMs > endMs) {
      status = 'ended';
      label = `Gestopt sinds ${formatShortDateTimeNL(endMs)}`;
    } else if (endMs != null) {
      label = `Actief tot ${formatShortDateTimeNL(endMs)}`;
    } else if (startMs != null) {
      label = `Actief sinds ${formatShortDateTimeNL(startMs)}`;
    }

    return {
      start: win.start,
      end: win.end,
      startMs,
      endMs,
      status,
      label,
    };
  }

  addPointsDetailed(rawPoints, { bypassWindow = false } = {}) {
    const accepted = [];
    const skippedWindow = [];
    const lines = [];

    const win = bypassWindow ? null : this.getTrackingWindowStatus();

    for (const raw of rawPoints) {
      const tracker = this.resolveOrCreateTracker(raw.deviceId || raw.id);
      if (!tracker) continue;

      const lat = Number(raw.lat);
      const lon = Number(raw.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      if (lat === 0 && lon === 0) continue;

      let ts = Number(raw.ts);
      if (!Number.isFinite(ts) || ts <= 0) ts = Date.now();
      ts = Math.round(ts);

      // Filter on GPS fix timestamp (ts) so delayed offline-buffered points recorded
      // during the hike are still accepted, while fixes before start or after end are never stored!
      if (win) {
        if (win.startMs != null && ts < win.startMs) {
          skippedWindow.push({ id: tracker.id, ts, reason: 'before_start', source: raw.source || 'traccar' });
          continue;
        }
        if (win.endMs != null && ts > win.endMs) {
          skippedWindow.push({ id: tracker.id, ts, reason: 'after_end', source: raw.source || 'traccar' });
          continue;
        }
      }

      const pt = {
        id: tracker.id,
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        ts,
        receivedAt: Date.now(),
        speed: raw.speed != null && Number.isFinite(Number(raw.speed)) ? Number(Number(raw.speed).toFixed(2)) : null,
        accuracy: raw.accuracy != null && Number.isFinite(Number(raw.accuracy)) ? Math.round(Number(raw.accuracy)) : null,
        alt: raw.alt != null && Number.isFinite(Number(raw.alt)) ? Number(Number(raw.alt).toFixed(1)) : null,
        batt: raw.batt != null && Number.isFinite(Number(raw.batt)) ? Math.round(Number(raw.batt)) : null,
        source: raw.source || 'traccar',
      };

      if (this._insertPointInMemory(pt, true)) {
        accepted.push(pt);
        lines.push(JSON.stringify(pt));
      }
    }

    if (lines.length > 0) {
      this.ensureDir();
      fs.appendFileSync(this.pointsFile, lines.join('\n') + '\n', 'utf8');
    }

    return { accepted, skippedWindow };
  }

  addPoints(rawPoints, opts = {}) {
    return this.addPointsDetailed(rawPoints, opts).accepted;
  }

  getGroupPoints(trackerId) {
    return this.pointsByGroup.get(trackerId) || [];
  }

  setRoute(routeObj) {
    this.state.route = routeObj;
    if (routeObj?.name && this.state.hikeName === 'Scouting Hike') {
      this.state.hikeName = routeObj.name;
    }
    this.saveState();
  }

  updateConfig({ hikeName, publicUrl, leaderPin, trackingWindow, settings }) {
    if (typeof hikeName === 'string' && hikeName.trim()) {
      this.state.hikeName = hikeName.trim();
    }
    if (typeof publicUrl === 'string') {
      this.state.publicUrl = publicUrl.trim().replace(/\/+$/, '');
    }
    if (typeof leaderPin === 'string') {
      this.state.leaderPin = leaderPin.trim();
    }
    if (trackingWindow && typeof trackingWindow === 'object') {
      const normalized = normalizeTrackingWindow(trackingWindow);
      const sMs = parseWindowTimeMs(normalized.start);
      const eMs = parseWindowTimeMs(normalized.end);
      if (sMs != null && eMs != null && eMs <= sMs) {
        throw new Error('Eindtijd moet na de starttijd liggen.');
      }
      this.state.trackingWindow = normalized;
    }
    if (settings && typeof settings === 'object') {
      this.state.settings = {
        ...this.state.settings,
        offRouteMeters: clampNum(settings.offRouteMeters, 10, 2000, this.state.settings.offRouteMeters),
        checkpointRadiusMeters: clampNum(settings.checkpointRadiusMeters, 10, 1000, this.state.settings.checkpointRadiusMeters),
        staleMinutes: clampNum(settings.staleMinutes, 1, 180, this.state.settings.staleMinutes),
        stationaryMinutes: clampNum(settings.stationaryMinutes, 1, 180, this.state.settings.stationaryMinutes),
        stationaryRadiusMeters: clampNum(settings.stationaryRadiusMeters, 5, 200, this.state.settings.stationaryRadiusMeters),
        maxAccuracyMeters: clampNum(settings.maxAccuracyMeters, 15, 500, this.state.settings.maxAccuracyMeters),
      };
    }
    this.saveState();
  }

  updateCertificate(certInput) {
    if (!certInput || typeof certInput !== 'object') return this.state.certificate;
    const prev = normalizeCertificate(this.state.certificate);
    const next = { ...prev };

    if (typeof certInput.subtitle === 'string') next.subtitle = certInput.subtitle.trim().slice(0, 140);
    if (typeof certInput.footer === 'string') next.footer = certInput.footer.trim().slice(0, 160);
    if (typeof certInput.dateLabel === 'string') next.dateLabel = certInput.dateLabel.trim().slice(0, 60);
    if (typeof certInput.outputDir === 'string') {
      const dir = certInput.outputDir.trim().slice(0, 260);
      next.outputDir = dir || 'certificaten';
    }

    if (typeof certInput.logoDataUrl === 'string') {
      const trimmed = certInput.logoDataUrl.trim();
      if (!trimmed) {
        next.logoDataUrl = '';
        next.logoUpdatedAt = Date.now();
      } else {
        if (!/^data:image\/(png|jpeg|jpg|webp|svg\+xml|gif);base64,/i.test(trimmed)) {
          throw new Error('Alleen PNG, JPG, WebP, GIF of SVG afbeeldingen worden ondersteund.');
        }
        if (trimmed.length > 3 * 1024 * 1024) {
          throw new Error('Logo is te groot (maximaal ~2 MB).');
        }
        next.logoDataUrl = trimmed;
        next.logoUpdatedAt = Date.now();
      }
    }

    this.state.certificate = next;
    this.saveState();
    return next;
  }

  setGroups(groupsInput) {
    if (!Array.isArray(groupsInput) || groupsInput.length === 0) {
      throw new Error('Minimaal 1 groep vereist.');
    }
    const seen = new Set();
    const cleaned = [];
    groupsInput.forEach((g, idx) => {
      const id = normalizeId(g.id || `groep-${String(idx + 1).padStart(2, '0')}`);
      if (!id || seen.has(id)) return;
      seen.add(id);
      const num = String(idx + 1).padStart(2, '0');
      cleaned.push({
        id,
        name: String(g.name || `Groep ${num}`).trim(),
        scoutingGroup: String(g.scoutingGroup || '').trim(),
        shortCode: String(g.shortCode || `G${num}`).trim().slice(0, 5),
        color: g.color || GROUP_COLORS[idx % GROUP_COLORS.length],
      });
    });
    this.state.groups = cleaned;
    this.saveState();
    return cleaned;
  }

  setBikes(bikesInput) {
    if (!Array.isArray(bikesInput)) {
      throw new Error('Ongeldige fietsploeg-lijst.');
    }
    const seen = new Set();
    const cleaned = [];
    bikesInput.forEach((b, idx) => {
      const id = normalizeId(b.id || `fiets-${idx + 1}`);
      if (!id || seen.has(id)) return;
      seen.add(id);
      cleaned.push({
        id,
        name: String(b.name || `Fietsploeg ${idx + 1}`).trim(),
        shortCode: String(b.shortCode || `F${idx + 1}`).trim().slice(0, 5),
        color: b.color || BIKE_COLORS[idx % BIKE_COLORS.length],
      });
    });
    this.state.bikes = cleaned;
    this.saveState();
    return cleaned;
  }

  clearPoints(trackerId = null) {
    if (trackerId) {
      this.pointsByGroup.delete(trackerId);
      this.seenTsByGroup.delete(trackerId);
      this._rewritePointsFile();
    } else {
      this.pointsByGroup.clear();
      this.seenTsByGroup.clear();
      this.state.groups = this.state.groups.filter((g) => !g.autoCreated);
      this.saveState();
      if (fs.existsSync(this.pointsFile)) {
        fs.unlinkSync(this.pointsFile);
      }
    }
  }

  _rewritePointsFile() {
    this.ensureDir();
    const lines = [];
    for (const [, arr] of this.pointsByGroup) {
      for (const pt of arr) {
        lines.push(JSON.stringify(pt));
      }
    }
    const tmp = `${this.pointsFile}.tmp`;
    fs.writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '', 'utf8');
    fs.renameSync(tmp, this.pointsFile);
  }

  exportFullBackup() {
    const allPoints = [];
    for (const [, arr] of this.pointsByGroup) {
      for (const pt of arr) {
        allPoints.push(pt);
      }
    }
    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      state: JSON.parse(JSON.stringify(this.state)),
      points: allPoints,
    };
  }

  importFullBackup(backup) {
    if (!backup || !backup.state) {
      throw new Error('Ongeldig backup-bestand.');
    }
    this.state = {
      hikeName: backup.state.hikeName || 'Scouting Hike',
      publicUrl: backup.state.publicUrl || '',
      leaderPin: typeof backup.state.leaderPin === 'string' ? backup.state.leaderPin : '',
      authSecret: backup.state.authSecret || this.state.authSecret || crypto.randomBytes(24).toString('hex'),
      trackingWindow: normalizeTrackingWindow(backup.state.trackingWindow),
      certificate: normalizeCertificate(backup.state.certificate),
      settings: { ...DEFAULT_SETTINGS, ...(backup.state.settings || {}) },
      route: backup.state.route || null,
      groups:
        Array.isArray(backup.state.groups) && backup.state.groups.length > 0
          ? backup.state.groups
          : createDefaultGroups(30),
      bikes: Array.isArray(backup.state.bikes)
        ? backup.state.bikes
        : createDefaultBikes(2),
    };
    this.saveState();

    this.pointsByGroup.clear();
    this.seenTsByGroup.clear();
    if (Array.isArray(backup.points)) {
      for (const pt of backup.points) {
        this._insertPointInMemory(pt, false);
      }
      for (const [, arr] of this.pointsByGroup) {
        arr.sort((a, b) => a.ts - b.ts);
      }
    }
    this._rewritePointsFile();
  }
}

function normalizeCertificate(cert) {
  const defaults = {
    subtitle: '',
    footer: 'Uitgereikt door de Hike-leiding',
    dateLabel: '',
    outputDir: 'certificaten',
    logoDataUrl: '',
    logoUpdatedAt: 0,
  };
  if (!cert || typeof cert !== 'object') return defaults;
  return {
    subtitle: typeof cert.subtitle === 'string' ? cert.subtitle : '',
    footer: typeof cert.footer === 'string' ? cert.footer : defaults.footer,
    dateLabel: typeof cert.dateLabel === 'string' ? cert.dateLabel : '',
    outputDir: typeof cert.outputDir === 'string' && cert.outputDir.trim() ? cert.outputDir.trim() : defaults.outputDir,
    logoDataUrl: typeof cert.logoDataUrl === 'string' ? cert.logoDataUrl : '',
    logoUpdatedAt: Number(cert.logoUpdatedAt) || 0,
  };
}

function normalizeTrackingWindow(win) {
  if (!win || typeof win !== 'object') return { start: '', end: '' };
  const start = typeof win.start === 'string' ? win.start.trim() : '';
  const end = typeof win.end === 'string' ? win.end.trim() : '';
  return {
    start: parseWindowTimeMs(start) != null ? start : '',
    end: parseWindowTimeMs(end) != null ? end : '',
  };
}

function parseWindowTimeMs(str) {
  if (!str || typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function formatShortDateTimeNL(ms) {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const timeStr = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return timeStr;
  const dateStr = d.toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit' });
  return `${dateStr} ${timeStr}`;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

module.exports = {
  HikeStore,
  createDefaultGroups,
  createDefaultBikes,
  GROUP_COLORS,
  BIKE_COLORS,
};
