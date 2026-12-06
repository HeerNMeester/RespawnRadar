/**
 * Geospatial utilities (zero dependencies)
 * Haversine distance, bearing/compass direction, point-to-polyline distance & route projection.
 */

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Great-circle distance between two lat/lon points in meters.
 */
function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Initial compass bearing in degrees [0, 360) from point 1 to point 2.
 */
function bearingDegrees(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

/**
 * Dutch 8-point compass label from bearing in degrees.
 */
function compassDirNL(deg) {
  if (deg == null || !Number.isFinite(deg)) return '';
  const dirs = ['N', 'NO', 'O', 'ZO', 'Z', 'ZW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

/**
 * Precompute cumulative distances along a track array [{ lat, lon }].
 * Returns { points: [{ lat, lon, cumDistM }], totalDistM }.
 */
function prepareTrack(rawPoints) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    return { points: [], totalDistM: 0 };
  }
  const points = [];
  let cumDistM = 0;
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    if (i > 0) {
      cumDistM += haversineMeters(
        rawPoints[i - 1].lat,
        rawPoints[i - 1].lon,
        pt.lat,
        pt.lon
      );
    }
    points.push({
      lat: Number(pt.lat),
      lon: Number(pt.lon),
      ele: pt.ele != null ? Number(pt.ele) : null,
      cumDistM,
    });
  }
  return { points, totalDistM: cumDistM };
}

/**
 * Perpendicular distance from point P(lat, lon) to segment AB,
 * using local equirectangular projection (accurate to < 0.1% for segments < 50 km).
 * Returns { distM, t, projLat, projLon } where t in [0, 1] is the fraction along AB.
 */
function pointToSegment(lat, lon, aLat, aLon, bLat, bLon) {
  const cosLat = Math.cos(((aLat + bLat) * 0.5) * DEG_TO_RAD);
  const mPerDegLat = 111132.92;
  const mPerDegLon = 111320 * cosLat;

  const px = (lon - aLon) * mPerDegLon;
  const py = (lat - aLat) * mPerDegLat;
  const bx = (bLon - aLon) * mPerDegLon;
  const by = (bLat - aLat) * mPerDegLat;

  const segLenSq = bx * bx + by * by;
  let t = 0;
  if (segLenSq > 1e-9) {
    t = (px * bx + py * by) / segLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }

  const projX = t * bx;
  const projY = t * by;
  const dx = px - projX;
  const dy = py - projY;
  return {
    distM: Math.sqrt(dx * dx + dy * dy),
    t,
    projLat: aLat + t * (bLat - aLat),
    projLon: aLon + t * (bLon - aLon),
  };
}

/**
 * Find minimum distance from (lat, lon) to a prepared track, its distance along the route,
 * and the exact nearest point on the route + return bearing.
 */
function projectOntoTrack(lat, lon, preparedTrack) {
  const pts = preparedTrack?.points;
  if (!pts || pts.length === 0) {
    return {
      distToRouteM: null,
      routeDistM: null,
      routeProgressPct: null,
      nearestPoint: null,
    };
  }
  if (pts.length === 1) {
    const d = haversineMeters(lat, lon, pts[0].lat, pts[0].lon);
    const deg = bearingDegrees(lat, lon, pts[0].lat, pts[0].lon);
    return {
      distToRouteM: Math.round(d * 10) / 10,
      routeDistM: 0,
      routeProgressPct: 0,
      nearestPoint: {
        lat: Number(pts[0].lat.toFixed(6)),
        lon: Number(pts[0].lon.toFixed(6)),
        bearingDeg: Math.round(deg),
        compassDir: compassDirNL(deg),
      },
    };
  }

  let bestDistM = Infinity;
  let bestRouteDistM = 0;
  let bestLat = pts[0].lat;
  let bestLon = pts[0].lon;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const res = pointToSegment(lat, lon, a.lat, a.lon, b.lat, b.lon);
    if (res.distM < bestDistM) {
      bestDistM = res.distM;
      bestRouteDistM = a.cumDistM + res.t * (b.cumDistM - a.cumDistM);
      bestLat = res.projLat;
      bestLon = res.projLon;
    }
  }

  const total = preparedTrack.totalDistM || 0;
  const pct = total > 0 ? Math.min(100, Math.max(0, (bestRouteDistM / total) * 100)) : 0;
  const deg = bearingDegrees(lat, lon, bestLat, bestLon);

  return {
    distToRouteM: Math.round(bestDistM * 10) / 10,
    routeDistM: Math.round(bestRouteDistM),
    routeProgressPct: Math.round(pct * 10) / 10,
    nearestPoint: {
      lat: Number(bestLat.toFixed(6)),
      lon: Number(bestLon.toFixed(6)),
      bearingDeg: Math.round(deg),
      compassDir: compassDirNL(deg),
    },
  };
}

module.exports = {
  haversineMeters,
  bearingDegrees,
  compassDirNL,
  prepareTrack,
  projectOntoTrack,
};
