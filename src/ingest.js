/**
 * Multi-Protocol GPS Ingestion Parser
 * Supports:
 *  1. Classic OsmAnd / Traccar Client GET & POST form-urlencoded (?id=...&lat=...&lon=...)
 *  2. Traccar Client 9.x (Flutter / Transistorsoft JSON payload, single or batch locations)
 *  3. OwnTracks HTTP JSON ({ _type: "location", tid, lat, lon, tst, batt, acc })
 *  4. Built-in browser check-in JSON ({ id, lat, lon, accuracy, ts })
 */

function parseTimestamp(rawTs) {
  if (rawTs == null || rawTs === '') return Date.now();
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    // Seconds vs milliseconds heuristic
    return rawTs < 1e12 ? Math.round(rawTs * 1000) : Math.round(rawTs);
  }
  const str = String(rawTs).trim();
  if (/^\d+(\.\d+)?$/.test(str)) {
    const n = Number(str);
    return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
  }
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) return parsed;
  return Date.now();
}

function parseBattery(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  // Traccar Flutter sends 0..1 float; classic OsmAnd sends 0..100
  if (n > 0 && n <= 1) return Math.round(n * 100);
  if (n <= 100) return Math.round(n);
  return null;
}

function parseFlatParams(params, source = 'traccar') {
  const deviceId =
    params.id ||
    params.deviceid ||
    params.device_id ||
    params.uniqueId ||
    params.tid ||
    params.group;

  let lat = params.lat != null ? Number(params.lat) : null;
  let lon = params.lon != null ? Number(params.lon) : (params.lng != null ? Number(params.lng) : null);

  if ((lat == null || lon == null) && typeof params.location === 'string' && params.location.includes(',')) {
    const parts = params.location.split(',');
    lat = Number(parts[0]);
    lon = Number(parts[1]);
  }

  if (!deviceId || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return [];
  }

  // OsmAnd speed is traditionally in knots unless noted; if small we store m/s or km/h cleanly
  const speedRaw = params.speed != null ? Number(params.speed) : null;
  const accuracy = params.accuracy != null ? Number(params.accuracy) : (params.acc != null ? Number(params.acc) : null);
  const alt = params.altitude != null ? Number(params.altitude) : (params.alt != null ? Number(params.alt) : null);
  const batt = parseBattery(params.batt ?? params.battery);
  const ts = parseTimestamp(params.timestamp ?? params.ts ?? params.tst ?? params.time);

  return [
    {
      deviceId: String(deviceId),
      lat,
      lon,
      ts,
      speed: Number.isFinite(speedRaw) ? speedRaw : null,
      accuracy: Number.isFinite(accuracy) ? accuracy : null,
      alt: Number.isFinite(alt) ? alt : null,
      batt,
      source,
    },
  ];
}

function extractTransistorLocation(locObj, fallbackDeviceId) {
  if (!locObj || typeof locObj !== 'object') return null;
  const coords = locObj.coords || locObj;
  const lat = Number(coords.latitude ?? coords.lat);
  const lon = Number(coords.longitude ?? coords.lon ?? coords.lng);
  const deviceId =
    locObj.device_id ||
    locObj.deviceId ||
    locObj.id ||
    fallbackDeviceId;

  if (!deviceId || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const battRaw =
    locObj.battery && typeof locObj.battery === 'object'
      ? locObj.battery.level
      : (locObj.batt ?? locObj.battery);

  return {
    deviceId: String(deviceId),
    lat,
    lon,
    ts: parseTimestamp(locObj.timestamp ?? locObj.ts),
    speed: coords.speed != null && Number(coords.speed) >= 0 ? Number(coords.speed) : null,
    accuracy: coords.accuracy != null ? Number(coords.accuracy) : null,
    alt: coords.altitude != null ? Number(coords.altitude) : null,
    batt: parseBattery(battRaw),
    source: 'traccar-json',
  };
}

/**
 * Parse incoming HTTP query params + body string into an array of normalized GPS points.
 */
function parseIncomingTrackRequest(queryParams, bodyText, contentType = '') {
  const results = [];

  // 1. Check JSON payload first if body looks like JSON
  const trimmed = (bodyText || '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || contentType.includes('application/json')) {
    try {
      const json = JSON.parse(trimmed);

      // OwnTracks single location
      if (json && json._type === 'location') {
        const id = json.tid || json.topic?.split('/').pop() || queryParams.id;
        results.push(...parseFlatParams({ ...json, id }, 'owntracks'));
        return results;
      }

      // Array of points
      if (Array.isArray(json)) {
        for (const item of json) {
          const parsed = extractTransistorLocation(item, queryParams.id);
          if (parsed) results.push(parsed);
          else results.push(...parseFlatParams({ ...queryParams, ...item }, 'json-batch'));
        }
        return results;
      }

      // Traccar Client 9.x JSON: { device_id, location: { coords: {...}, timestamp, battery } }
      // or { device_id, location: [ {...}, {...} ] }
      if (json && json.location) {
        const devId = json.device_id || json.deviceId || json.id || queryParams.id;
        if (Array.isArray(json.location)) {
          for (const loc of json.location) {
            const p = extractTransistorLocation(loc, devId);
            if (p) results.push(p);
          }
        } else if (typeof json.location === 'object') {
          const p = extractTransistorLocation(json.location, devId);
          if (p) results.push(p);
        }
        if (results.length > 0) return results;
      }

      // Traccar locations array: { device_id, locations: [...] }
      if (json && Array.isArray(json.locations)) {
        const devId = json.device_id || json.deviceId || json.id || queryParams.id;
        for (const loc of json.locations) {
          const p = extractTransistorLocation(loc, devId);
          if (p) results.push(p);
        }
        if (results.length > 0) return results;
      }

      // Flat JSON object { id, lat, lon, ... }
      if (json && typeof json === 'object') {
        results.push(...parseFlatParams({ ...queryParams, ...json }, json.source || 'json'));
        return results;
      }
    } catch {
      // Fall through to form/query parser
    }
  }

  // 2. Form-urlencoded body + query string merged (classic OsmAnd GET or POST)
  const merged = { ...queryParams };
  if (trimmed && trimmed.includes('=')) {
    const sp = new URLSearchParams(trimmed);
    for (const [k, v] of sp.entries()) {
      merged[k] = v;
    }
  }

  results.push(...parseFlatParams(merged, 'traccar'));
  return results;
}

module.exports = {
  parseIncomingTrackRequest,
};
