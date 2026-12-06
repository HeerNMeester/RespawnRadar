/**
 * Geospatial utilities (zero dependencies)
 * Haversine distance, point-to-polyline distance & route progress projection.
 */

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;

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
 * Returns { distM, t } where t in [0, 1] is the projection fraction along AB.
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
  };
}

/**
 * Find minimum distance from (lat, lon) to a prepared track and its distance along the route.
 * Returns { distToRouteM, routeDistM, routeProgressPct }.
 */
function projectOntoTrack(lat, lon, preparedTrack) {
  const pts = preparedTrack?.points;
  if (!pts || pts.length === 0) {
    return { distToRouteM: null, routeDistM: null, routeProgressPct: null };
  }
  if (pts.length === 1) {
    return {
      distToRouteM: haversineMeters(lat, lon, pts[0].lat, pts[0].lon),
      routeDistM: 0,
      routeProgressPct: 0,
    };
  }

  let bestDistM = Infinity;
  let bestRouteDistM = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const res = pointToSegment(lat, lon, a.lat, a.lon, b.lat, b.lon);
    if (res.distM < bestDistM) {
      bestDistM = res.distM;
      bestRouteDistM = a.cumDistM + res.t * (b.cumDistM - a.cumDistM);
    }
  }

  const total = preparedTrack.totalDistM || 0;
  const pct = total > 0 ? Math.min(100, Math.max(0, (bestRouteDistM / total) * 100)) : 0;

  return {
    distToRouteM: Math.round(bestDistM * 10) / 10,
    routeDistM: Math.round(bestRouteDistM),
    routeProgressPct: Math.round(pct * 10) / 10,
  };
}

module.exports = {
  haversineMeters,
  prepareTrack,
  projectOntoTrack,
};
