/**
 * Hike Analytics Engine
 * Computes real-time & post-hike statistics per group:
 * - Walked distance (with GPS jitter/glitch filtering)
 * - Current & max off-route distance, % time off-route
 * - Automatic checkpoint (post) arrival, departure, dwell time & leg times
 * - Speed (overall & moving), ETA, stationary & stale signal detection
 */

const { haversineMeters, prepareTrack, projectOntoTrack } = require('./geo');

const DEFAULT_SETTINGS = {
  offRouteMeters: 75,
  checkpointRadiusMeters: 60,
  staleMinutes: 10,
  stationaryMinutes: 15,
  stationaryRadiusMeters: 25,
  maxAccuracyMeters: 100,
};

function getPreparedTrack(route) {
  if (!route || !Array.isArray(route.trackPoints) || route.trackPoints.length === 0) {
    return { points: [], totalDistM: 0 };
  }
  // If cumDistM is already present, reuse it directly
  if (typeof route.trackPoints[0].cumDistM === 'number') {
    return {
      points: route.trackPoints,
      totalDistM: route.totalDistM || route.trackPoints[route.trackPoints.length - 1].cumDistM || 0,
    };
  }
  return prepareTrack(route.trackPoints);
}

/**
 * Compute full analytics for a single group given its chronologically sorted points.
 */
function computeGroupStats(group, rawPoints, route, settingsInput, nowMs = Date.now()) {
  const settings = { ...DEFAULT_SETTINGS, ...(settingsInput || {}) };
  const preparedTrack = getPreparedTrack(route);
  const posts = Array.isArray(route?.posts) ? route.posts : [];

  const points = Array.isArray(rawPoints) ? rawPoints : [];
  const totalPoints = points.length;

  if (totalPoints === 0) {
    return {
      id: group.id,
      name: group.name,
      scoutingGroup: group.scoutingGroup || '',
      shortCode: group.shortCode,
      color: group.color,
      status: 'not_started',
      statusLabel: 'Nog niet gestart',
      pointCount: 0,
      lastPoint: null,
      lastSeenMs: null,
      minutesSinceLastFix: null,
      battery: null,
      walkedDistM: 0,
      routeDistM: 0,
      routeProgressPct: 0,
      currentDistToRouteM: null,
      nearestRoutePoint: null,
      maxDistToRouteM: 0,
      offRoutePct: 0,
      offRouteDurationSec: 0,
      startedAt: null,
      totalDurationSec: 0,
      movingDurationSec: 0,
      avgSpeedKmh: 0,
      movingSpeedKmh: 0,
      etaMs: null,
      checkpoints: posts.map((p) => ({
        postId: p.id,
        postName: p.name,
        order: p.order,
        routeDistM: p.routeDistM,
        visited: false,
        arrivedAt: null,
        departedAt: null,
        dwellSec: 0,
        legSec: null,
      })),
      checkpointsVisitedCount: 0,
      totalCheckpointsCount: posts.length,
      currentPostName: null,
      nextPostName: posts[0]?.name || null,
      isStationary: false,
      stationaryMinutes: 0,
    };
  }

  // Checkpoint tracking state per post
  const cpState = posts.map((p) => ({
    post: p,
    inside: false,
    visited: false,
    arrivedAt: null,
    departedAt: null,
    lastInsideAt: null,
    dwellSec: 0,
  }));

  let walkedDistM = 0;
  let movingDurationSec = 0;
  let offRouteDurationSec = 0;
  let trackedDurationSec = 0;
  let maxDistToRouteM = 0;
  let maxRouteDistM = 0;

  let prevGoodPt = null;
  let prevProj = null;
  let lastValidProj = null;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const isPoorAccuracy = pt.accuracy != null && pt.accuracy > settings.maxAccuracyMeters;

    // Project onto route
    const proj =
      preparedTrack.points.length > 0
        ? projectOntoTrack(pt.lat, pt.lon, preparedTrack)
        : { distToRouteM: null, routeDistM: null, routeProgressPct: null };

    if (!isPoorAccuracy) {
      lastValidProj = proj;
      if (proj.distToRouteM != null && proj.distToRouteM > maxDistToRouteM) {
        maxDistToRouteM = proj.distToRouteM;
      }
      if (proj.routeDistM != null && proj.routeDistM > maxRouteDistM) {
        maxRouteDistM = proj.routeDistM;
      }
    }

    // Distance & moving/off-route duration calculation
    if (prevGoodPt && !isPoorAccuracy) {
      const dtSec = (pt.ts - prevGoodPt.ts) / 1000;
      if (dtSec > 0) {
        const segDistM = haversineMeters(prevGoodPt.lat, prevGoodPt.lon, pt.lat, pt.lon);
        const speedMs = segDistM / dtSec;

        // Ignore impossible GPS jumps (> 12 m/s = 43 km/h on a walking hike)
        if (speedMs <= 12) {
          // Ignore tiny stationary GPS drift (< 4 meters when speed < 0.25 m/s)
          if (segDistM >= 4 || speedMs >= 0.3) {
            walkedDistM += segDistM;
          }
          // Count as moving if avg speed over segment >= 0.35 m/s (~1.26 km/h)
          if (speedMs >= 0.35 && dtSec <= 1800) {
            movingDurationSec += dtSec;
          }
          // Off-route time estimation
          if (dtSec <= 1800 && prevProj?.distToRouteM != null && proj.distToRouteM != null) {
            trackedDurationSec += dtSec;
            const avgOff = (prevProj.distToRouteM + proj.distToRouteM) * 0.5;
            if (avgOff > settings.offRouteMeters) {
              offRouteDurationSec += dtSec;
            }
          }
        }
      }
    }

    if (!isPoorAccuracy) {
      prevGoodPt = pt;
      prevProj = proj;
    }

    // Checkpoint arrival/departure detection (works even on buffered points because points are sorted by pt.ts!)
    // Guard against loop routes where Start & Finish are at the same spot:
    // the final checkpoint only counts once the group has walked at least 40% of the route.
    const enterRadius = settings.checkpointRadiusMeters;
    const exitRadius = settings.checkpointRadiusMeters * 1.4;
    const minFinishWalkedM = preparedTrack.totalDistM > 500 ? preparedTrack.totalDistM * 0.4 : 0;

    for (let cpIdx = 0; cpIdx < cpState.length; cpIdx++) {
      const cp = cpState[cpIdx];
      const isFinalPost = cpState.length >= 2 && cpIdx === cpState.length - 1;
      if (isFinalPost && walkedDistM < minFinishWalkedM) {
        continue;
      }
      const d = haversineMeters(pt.lat, pt.lon, cp.post.lat, cp.post.lon);
      if (d <= enterRadius) {
        if (!cp.visited) {
          cp.visited = true;
          cp.arrivedAt = pt.ts;
        }
        cp.inside = true;
        cp.lastInsideAt = pt.ts;
        cp.departedAt = null; // still inside or re-entered
      } else if (cp.inside && d > exitRadius) {
        cp.inside = false;
        cp.departedAt = pt.ts;
      }
    }
  }

  // Finalize checkpoint dwell & leg times
  let prevDepartureOrStart = points[0].ts;
  let currentPostName = null;
  let nextPostName = null;
  const checkpoints = cpState.map((cp) => {
    let dwellSec = 0;
    if (cp.visited && cp.arrivedAt != null) {
      const endTs = cp.departedAt || cp.lastInsideAt || cp.arrivedAt;
      dwellSec = Math.max(0, Math.round((endTs - cp.arrivedAt) / 1000));
    }
    let legSec = null;
    if (cp.visited && cp.arrivedAt != null && prevDepartureOrStart != null) {
      legSec = Math.max(0, Math.round((cp.arrivedAt - prevDepartureOrStart) / 1000));
      prevDepartureOrStart = cp.departedAt || cp.lastInsideAt || cp.arrivedAt;
    }
    if (cp.inside) {
      currentPostName = cp.post.name;
    }
    if (!cp.visited && !nextPostName) {
      nextPostName = cp.post.name;
    }
    return {
      postId: cp.post.id,
      postName: cp.post.name,
      order: cp.post.order,
      routeDistM: cp.post.routeDistM,
      visited: cp.visited,
      inside: cp.inside,
      arrivedAt: cp.arrivedAt,
      departedAt: cp.departedAt,
      dwellSec,
      legSec,
    };
  });

  const firstPt = points[0];
  const lastPt = points[points.length - 1];
  const totalDurationSec = Math.max(0, Math.round((lastPt.ts - firstPt.ts) / 1000));
  const avgSpeedKmh = totalDurationSec > 30 ? (walkedDistM / 1000) / (totalDurationSec / 3600) : 0;
  const movingSpeedKmh = movingDurationSec > 30 ? (walkedDistM / 1000) / (movingDurationSec / 3600) : avgSpeedKmh;

  const currentProj =
    lastValidProj ||
    (preparedTrack.points.length > 0
      ? projectOntoTrack(lastPt.lat, lastPt.lon, preparedTrack)
      : { distToRouteM: null, routeDistM: null, routeProgressPct: null });

  // Stationary detection: look back from lastPt within stationaryRadiusMeters
  let stationaryStartTs = lastPt.ts;
  for (let i = points.length - 2; i >= 0; i--) {
    const d = haversineMeters(points[i].lat, points[i].lon, lastPt.lat, lastPt.lon);
    if (d <= settings.stationaryRadiusMeters) {
      stationaryStartTs = points[i].ts;
    } else {
      break;
    }
  }
  const stationarySec = Math.max(0, (lastPt.ts - stationaryStartTs) / 1000);
  const stationaryMins = Math.round(stationarySec / 60);

  // Time since last received update (based on timestamp of last fix)
  const lastSeenMs = lastPt.ts;
  const minutesSinceLastFix = Math.max(0, Math.round(((nowMs - lastSeenMs) / 60000) * 10) / 10);

  // Check if finished (visited last checkpoint when there are >= 2 posts, or progress >= 98% near finish)
  const lastCheckpoint = checkpoints.length >= 2 ? checkpoints[checkpoints.length - 1] : null;
  const isFinished = Boolean(
    (lastCheckpoint && lastCheckpoint.visited) ||
      (preparedTrack.totalDistM > 500 &&
        currentProj.routeProgressPct != null &&
        currentProj.routeProgressPct >= 98.5 &&
        walkedDistM >= preparedTrack.totalDistM * 0.5)
  );

  // Determine latest known battery
  let battery = null;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].batt != null && Number.isFinite(points[i].batt)) {
      battery = Math.round(points[i].batt);
      break;
    }
  }

  // ETA based on remaining route distance and avg speed
  let etaMs = null;
  if (!isFinished && preparedTrack.totalDistM > 0 && currentProj.routeDistM != null && avgSpeedKmh >= 0.8) {
    const remainingKm = Math.max(0, (preparedTrack.totalDistM - currentProj.routeDistM) / 1000);
    const remainingHours = remainingKm / avgSpeedKmh;
    etaMs = Math.round(lastPt.ts + remainingHours * 3600 * 1000);
  }

  // Determine overall status with clear priority:
  // finished > off_route (if recent) > stale > stationary (outside post) > on_route
  const isStale = minutesSinceLastFix >= settings.staleMinutes;
  const isOffRoute =
    currentProj.distToRouteM != null && currentProj.distToRouteM > settings.offRouteMeters;
  const isStationary =
    !isFinished && !currentPostName && stationaryMins >= settings.stationaryMinutes;

  let status = 'on_route';
  let statusLabel = 'Op route';

  if (isFinished) {
    status = 'finished';
    statusLabel = 'Gefinisht';
  } else if (isOffRoute && !isStale) {
    status = 'off_route';
    statusLabel = `Van route (${Math.round(currentProj.distToRouteM)} m)`;
  } else if (isStale) {
    status = 'stale';
    statusLabel = isOffRoute
      ? `Geen signaal (${Math.round(minutesSinceLastFix)}m) & van route`
      : `Geen signaal (${Math.round(minutesSinceLastFix)} min)`;
  } else if (isStationary) {
    status = 'stationary';
    statusLabel = `Stil (${stationaryMins} min)`;
  } else if (currentPostName) {
    status = 'at_post';
    statusLabel = `Bij ${currentPostName}`;
  } else if (preparedTrack.points.length === 0) {
    status = 'on_route';
    statusLabel = 'Actief (geen GPX)';
  }

  const offRoutePct =
    trackedDurationSec > 0 ? Math.round((offRouteDurationSec / trackedDurationSec) * 1000) / 10 : 0;

  return {
    id: group.id,
    name: group.name,
    scoutingGroup: group.scoutingGroup || '',
    shortCode: group.shortCode,
    color: group.color,
    status,
    statusLabel,
    isOffRoute,
    isStale,
    isStationary,
    stationaryMinutes: stationaryMins,
    pointCount: totalPoints,
    lastPoint: {
      lat: lastPt.lat,
      lon: lastPt.lon,
      ts: lastPt.ts,
      accuracy: lastPt.accuracy ?? null,
      speed: lastPt.speed ?? null,
      source: lastPt.source || 'traccar',
    },
    lastSeenMs,
    minutesSinceLastFix,
    battery,
    walkedDistM: Math.round(walkedDistM),
    routeDistM: currentProj.routeDistM ?? 0,
    maxRouteDistM: Math.round(maxRouteDistM),
    routeProgressPct: currentProj.routeProgressPct ?? 0,
    currentDistToRouteM: currentProj.distToRouteM,
    nearestRoutePoint: currentProj.nearestPoint || null,
    maxDistToRouteM: Math.round(maxDistToRouteM),
    offRoutePct,
    offRouteDurationSec: Math.round(offRouteDurationSec),
    startedAt: firstPt.ts,
    totalDurationSec,
    movingDurationSec: Math.round(movingDurationSec),
    avgSpeedKmh: Math.round(avgSpeedKmh * 10) / 10,
    movingSpeedKmh: Math.round(movingSpeedKmh * 10) / 10,
    etaMs,
    checkpoints,
    checkpointsVisitedCount: checkpoints.filter((c) => c.visited).length,
    totalCheckpointsCount: checkpoints.length,
    currentPostName,
    nextPostName,
  };
}

function formatDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTimeNL(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function csvCell(val) {
  const s = String(val ?? '');
  if (s.includes(';') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Generate Dutch Excel-friendly CSV (UTF-8 BOM + semicolon separator) with all stats + checkpoint times.
 */
function buildStatsCsv(groupStatsList, posts = []) {
  const headers = [
    'Groep ID',
    'Naam',
    'Scoutinggroep',
    'Status',
    'Starttijd',
    'Laatste update',
    'Gelopen (km)',
    'Route voortgang (%)',
    'Totale tijd',
    'Bewegingstijd',
    'Gem. snelheid (km/u)',
    'Bewegende snelheid (km/u)',
    'Huidige afwijking (m)',
    'Max afwijking (m)',
    'Buiten route (%)',
    'Posten bezocht',
    'Batterij (%)',
    'GPS punten',
  ];

  for (const p of posts) {
    headers.push(`${p.name} - Aankomst`);
    headers.push(`${p.name} - Vertrek`);
    headers.push(`${p.name} - Verblijf`);
    headers.push(`${p.name} - Etappetijd`);
  }

  const rows = [headers.map(csvCell).join(';')];

  for (const g of groupStatsList) {
    const base = [
      g.id,
      g.name,
      g.scoutingGroup || '',
      g.statusLabel,
      formatTimeNL(g.startedAt),
      formatTimeNL(g.lastSeenMs),
      (g.walkedDistM / 1000).toFixed(2).replace('.', ','),
      String(g.routeProgressPct).replace('.', ','),
      formatDuration(g.totalDurationSec),
      formatDuration(g.movingDurationSec),
      String(g.avgSpeedKmh).replace('.', ','),
      String(g.movingSpeedKmh).replace('.', ','),
      g.currentDistToRouteM != null ? Math.round(g.currentDistToRouteM) : '',
      g.maxDistToRouteM,
      String(g.offRoutePct).replace('.', ','),
      `${g.checkpointsVisitedCount}/${g.totalCheckpointsCount}`,
      g.battery != null ? g.battery : '',
      g.pointCount,
    ];

    for (const p of posts) {
      const cp = g.checkpoints.find((c) => c.postId === p.id);
      if (cp && cp.visited) {
        base.push(formatTimeNL(cp.arrivedAt));
        base.push(formatTimeNL(cp.departedAt));
        base.push(formatDuration(cp.dwellSec));
        base.push(cp.legSec != null ? formatDuration(cp.legSec) : '');
      } else {
        base.push('', '', '', '');
      }
    }

    rows.push(base.map(csvCell).join(';'));
  }

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Compute lightweight live status for a Fietsploeg (bike patrol) tracker.
 * Never triggers off-route alerts and stays excluded from scout stats.
 */
function computeBikeStats(bike, rawPoints, settingsInput, nowMs = Date.now()) {
  const settings = { ...DEFAULT_SETTINGS, ...(settingsInput || {}) };
  const points = Array.isArray(rawPoints) ? rawPoints : [];
  if (points.length === 0) {
    return {
      id: bike.id,
      name: bike.name,
      shortCode: bike.shortCode,
      color: bike.color,
      role: 'bike',
      status: 'offline',
      statusLabel: 'Nog geen signaal',
      pointCount: 0,
      lastPoint: null,
      lastSeenMs: null,
      minutesSinceLastFix: null,
      battery: null,
      cycledDistM: 0,
    };
  }

  let cycledDistM = 0;
  let prev = null;
  for (const pt of points) {
    if (prev) {
      const dt = (pt.ts - prev.ts) / 1000;
      if (dt > 0) {
        const d = haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
        // Bike max realistic speed ~18 m/s (65 km/h)
        if (d / dt <= 18 && d >= 4) {
          cycledDistM += d;
        }
      }
    }
    prev = pt;
  }

  const lastPt = points[points.length - 1];
  const minutesSinceLastFix = Math.max(0, Math.round(((nowMs - lastPt.ts) / 60000) * 10) / 10);
  const isStale = minutesSinceLastFix >= settings.staleMinutes;

  let battery = null;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].batt != null && Number.isFinite(points[i].batt)) {
      battery = Math.round(points[i].batt);
      break;
    }
  }

  return {
    id: bike.id,
    name: bike.name,
    shortCode: bike.shortCode,
    color: bike.color,
    role: 'bike',
    status: isStale ? 'stale' : 'active',
    statusLabel: isStale ? `Geen signaal (${Math.round(minutesSinceLastFix)} min)` : 'Actief',
    pointCount: points.length,
    lastPoint: {
      lat: lastPt.lat,
      lon: lastPt.lon,
      ts: lastPt.ts,
      accuracy: lastPt.accuracy ?? null,
      source: lastPt.source || 'traccar',
    },
    lastSeenMs: lastPt.ts,
    minutesSinceLastFix,
    battery,
    cycledDistM: Math.round(cycledDistM),
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  computeGroupStats,
  computeBikeStats,
  buildStatsCsv,
  formatDuration,
};
