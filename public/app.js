/* Scout Hike Tracker — Frontend App (vanilla JS + Leaflet + SSE) */

let appState = null;
let selectedGroupId = null;
let activeFilter = 'all';
let searchTerm = '';
let sortCol = 'routeProgressPct';
let sortDir = -1;
let showPostCircles = false;
let hasFittedRouteOnce = false;
let lastRouteTimestamp = null;

// Leaflet layers
let map = null;
let routeLayerGroup = null;
let postsLayerGroup = null;
let postCirclesLayerGroup = null;
let markersLayerGroup = null;
let bikesLayerGroup = null;
let selectedTrackLayerGroup = null;
const groupMarkers = new Map();
const bikeMarkers = new Map();

// ---------- Helpers ----------

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtKm(meters) {
  if (meters == null || !Number.isFinite(meters)) return '—';
  return `${(meters / 1000).toFixed(2).replace('.', ',')} km`;
}

function fmtDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}u ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function fmtTime(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
}

function fmtTimeSec(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtAgo(mins) {
  if (mins == null) return 'geen';
  if (mins < 1) return 'zojuist';
  if (mins < 60) return `${Math.round(mins)} min geleden`;
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return `${h}u ${m}m geleden`;
}

function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

let sseSource = null;

async function apiJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    showPinOverlay();
    throw new Error('Leiding-PIN vereist');
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showPinOverlay(hikeName = '') {
  const overlay = document.getElementById('pin-overlay');
  if (hikeName) {
    document.getElementById('pin-hike-label').textContent = `${hikeName} — Alleen voor leiding`;
  }
  overlay.classList.add('open');
  const inp = document.getElementById('pin-login-input');
  setTimeout(() => inp?.focus(), 60);
}

function hidePinOverlay() {
  document.getElementById('pin-overlay').classList.remove('open');
  document.getElementById('pin-login-input').value = '';
  document.getElementById('pin-login-error').textContent = '';
}

function getBasePublicUrl() {
  if (appState?.publicUrl) return appState.publicUrl.replace(/\/+$/, '');
  return window.location.origin;
}

function statusPriority(status) {
  switch (status) {
    case 'off_route': return 0;
    case 'stale': return 1;
    case 'stationary': return 2;
    case 'on_route': return 3;
    case 'at_post': return 4;
    case 'finished': return 5;
    case 'not_started': return 6;
    default: return 7;
  }
}

// ---------- Map Init ----------

function initMap() {
  map = L.map('map', { zoomControl: true }).setView([52.18, 5.83], 12);

  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  });

  const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    attribution: '&copy; OpenTopoMap (CC-BY-SA)',
  });

  const satellite = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: 'Tiles &copy; Esri' }
  );

  osm.addTo(map);
  L.control.layers(
    { 'OpenStreetMap': osm, 'Topo Wandelkaart': topo, 'Satelliet': satellite },
    null,
    { position: 'topright' }
  ).addTo(map);

  routeLayerGroup = L.layerGroup().addTo(map);
  postCirclesLayerGroup = L.layerGroup();
  postsLayerGroup = L.layerGroup().addTo(map);
  selectedTrackLayerGroup = L.layerGroup().addTo(map);
  markersLayerGroup = L.layerGroup().addTo(map);
  bikesLayerGroup = L.layerGroup().addTo(map);
}

// ---------- Render Route & Posts ----------

function renderRouteOnMap() {
  const route = appState?.route;
  const routeSig = route ? `${route.importedAt}|${appState.settings.checkpointRadiusMeters}` : 'none';
  const banner = document.getElementById('empty-route-banner');

  if (!route || (!route.trackPoints?.length && !route.posts?.length)) {
    banner.style.display = 'flex';
    routeLayerGroup.clearLayers();
    postsLayerGroup.clearLayers();
    postCirclesLayerGroup.clearLayers();
    lastRouteTimestamp = null;
    return;
  }

  banner.style.display = 'none';

  // Always update post popups with visitor counts, redraw polylines only when route/radius changes
  const needsFullRedraw = routeSig !== lastRouteTimestamp;
  if (needsFullRedraw) {
    lastRouteTimestamp = routeSig;
    routeLayerGroup.clearLayers();
    postCirclesLayerGroup.clearLayers();

    if (route.trackPoints && route.trackPoints.length > 1) {
      const latlngs = route.trackPoints.map((p) => [p.lat, p.lon]);
      // White outline for crisp visibility on forests/satellite
      L.polyline(latlngs, { color: '#ffffff', weight: 7, opacity: 0.9 }).addTo(routeLayerGroup);
      L.polyline(latlngs, { color: '#2563eb', weight: 4, opacity: 0.95 }).addTo(routeLayerGroup);

      if (!hasFittedRouteOnce) {
        map.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40] });
        hasFittedRouteOnce = true;
      }
    }

    const radius = appState.settings.checkpointRadiusMeters || 60;
    for (const post of route.posts || []) {
      L.circle([post.lat, post.lon], {
        radius,
        color: '#eab308',
        weight: 1.5,
        fillColor: '#facc15',
        fillOpacity: 0.16,
      }).addTo(postCirclesLayerGroup);
    }
  }

  // Render posts with live visited counts
  postsLayerGroup.clearLayers();
  const groups = appState.groups || [];
  for (const post of route.posts || []) {
    const visitedCount = groups.filter((g) =>
      g.checkpoints?.some((c) => c.postId === post.id && c.visited)
    ).length;

    const icon = L.divIcon({
      className: '',
      html: `<div class="post-marker">🚩 ${escapeHtml(post.name)}</div>`,
      iconSize: null,
      iconAnchor: [16, 12],
    });
    const marker = L.marker([post.lat, post.lon], { icon, zIndexOffset: 200 }).addTo(postsLayerGroup);
    marker.bindPopup(
      `<strong>${escapeHtml(post.name)}</strong><br/>` +
        `${post.desc ? `${escapeHtml(post.desc)}<br/>` : ''}` +
        `Afstand vanaf start: <strong>${fmtKm(post.routeDistM)}</strong><br/>` +
        `Gepasseerd: <strong>${visitedCount} / ${groups.length}</strong> groepen`
    );
  }
}

function fitRouteBounds() {
  const pts = appState?.route?.trackPoints;
  if (pts && pts.length > 1) {
    map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [40, 40] });
    return;
  }
  const activePts = (appState?.groups || [])
    .filter((g) => g.lastPoint)
    .map((g) => [g.lastPoint.lat, g.lastPoint.lon]);
  if (activePts.length > 0) {
    map.fitBounds(L.latLngBounds(activePts), { padding: [50, 50], maxZoom: 15 });
  }
}

// ---------- Render Group Markers ----------

function renderGroupMarkers() {
  const groups = appState?.groups || [];
  const activeIds = new Set();

  for (const g of groups) {
    if (!g.lastPoint) continue;
    activeIds.add(g.id);

    const extraClass =
      g.status === 'off_route'
        ? 'off-route'
        : g.status === 'stale'
          ? 'stale'
          : '';

    const bg = g.status === 'off_route' ? '#dc2626' : g.color;
    const isSelected = g.id === selectedGroupId;
    const size = isSelected ? 34 : 28;

    const icon = L.divIcon({
      className: '',
      html: `<div class="scout-marker ${extraClass}" style="width:${size}px;height:${size}px;background:${bg};${
        isSelected ? 'transform:scale(1.18);border-color:#facc15;' : ''
      }">${escapeHtml(g.shortCode)}</div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    });

    const pos = [g.lastPoint.lat, g.lastPoint.lon];
    let marker = groupMarkers.get(g.id);
    if (!marker) {
      marker = L.marker(pos, { icon, zIndexOffset: g.status === 'off_route' ? 800 : 400 });
      marker.on('click', () => selectGroup(g.id, false));
      marker.addTo(markersLayerGroup);
      groupMarkers.set(g.id, marker);
    } else {
      marker.setLatLng(pos);
      marker.setIcon(icon);
      marker.setZIndexOffset(isSelected ? 1000 : g.status === 'off_route' ? 800 : 400);
    }

    marker.bindTooltip(
      `<strong>${escapeHtml(g.name)}</strong> — ${escapeHtml(g.statusLabel)}<br/>` +
        `Voortgang: ${g.routeProgressPct}% (${fmtKm(g.walkedDistM)}) • ${fmtAgo(g.minutesSinceLastFix)}`,
      { direction: 'top', offset: [0, -14] }
    );
  }

  // Remove markers for groups with no points (e.g. after clear)
  for (const [id, m] of groupMarkers.entries()) {
    if (!activeIds.has(id)) {
      markersLayerGroup.removeLayer(m);
      groupMarkers.delete(id);
    }
  }

  // Render Fietsploeg (bike) markers
  const bikes = appState?.bikes || [];
  const activeBikeIds = new Set();
  for (const b of bikes) {
    if (!b.lastPoint) continue;
    activeBikeIds.add(b.id);
    const icon = L.divIcon({
      className: '',
      html: `<div class="bike-marker" style="background:${escapeHtml(b.color)};${b.status === 'stale' ? 'opacity:0.7;border-style:dashed;' : ''}">🚲 ${escapeHtml(b.shortCode)}</div>`,
      iconSize: null,
      iconAnchor: [24, 14],
    });
    const pos = [b.lastPoint.lat, b.lastPoint.lon];
    let bm = bikeMarkers.get(b.id);
    if (!bm) {
      bm = L.marker(pos, { icon, zIndexOffset: 900 }).addTo(bikesLayerGroup);
      bikeMarkers.set(b.id, bm);
    } else {
      bm.setLatLng(pos);
      bm.setIcon(icon);
    }
    bm.bindTooltip(
      `<strong>🚲 ${escapeHtml(b.name)}</strong> — ${escapeHtml(b.statusLabel)}<br/>` +
        `Gefietst: ${fmtKm(b.cycledDistM)} • ${fmtAgo(b.minutesSinceLastFix)}${b.battery != null ? ` • 🔋${b.battery}%` : ''}`,
      { direction: 'top', offset: [0, -14] }
    );
  }
  for (const [id, bm] of bikeMarkers.entries()) {
    if (!activeBikeIds.has(id)) {
      bikesLayerGroup.removeLayer(bm);
      bikeMarkers.delete(id);
    }
  }
}

function haversineClientM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestBike(point) {
  if (!point || !appState?.bikes?.length) return null;
  let best = null;
  for (const b of appState.bikes) {
    if (!b.lastPoint) continue;
    const d = haversineClientM(point.lat, point.lon, b.lastPoint.lat, b.lastPoint.lon);
    if (!best || d < best.distM) {
      best = { bike: b, distM: Math.round(d) };
    }
  }
  return best;
}

function renderBikeStrip() {
  const strip = document.getElementById('bike-strip');
  const row = document.getElementById('bike-chip-row');
  const bikes = appState?.bikes || [];
  if (bikes.length === 0) {
    strip.style.display = 'none';
    return;
  }
  strip.style.display = 'flex';
  row.innerHTML = bikes
    .map((b) => {
      const dot = b.status === 'active' ? '🟢' : b.status === 'stale' ? '🟠' : '⚪';
      return `<button class="bike-chip" data-bike-id="${escapeHtml(b.id)}">${dot} 🚲 ${escapeHtml(b.name)}</button>`;
    })
    .join('');

  row.querySelectorAll('.bike-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const b = bikes.find((x) => x.id === btn.dataset.bikeId);
      if (b?.lastPoint) {
        map.setView([b.lastPoint.lat, b.lastPoint.lon], 15, { animate: true });
      } else {
        showToast(`${b?.name || 'Fietsploeg'} heeft nog geen GPS-signaal gestuurd.`);
      }
    });
  });
}

// ---------- Render Sidebar List ----------

function renderSidebar() {
  const listEl = document.getElementById('group-list');
  const groups = [...(appState?.groups || [])];

  // Sort by urgency first, then name
  groups.sort((a, b) => {
    const pDiff = statusPriority(a.status) - statusPriority(b.status);
    if (pDiff !== 0) return pDiff;
    return a.name.localeCompare(b.name, 'nl');
  });

  const filtered = groups.filter((g) => {
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      if (!g.name.toLowerCase().includes(q) && !g.id.toLowerCase().includes(q) && !g.shortCode.toLowerCase().includes(q)) {
        return false;
      }
    }
    if (activeFilter === 'attention') {
      return g.status === 'off_route' || g.status === 'stale' || g.status === 'stationary';
    }
    if (activeFilter === 'off_route') return g.status === 'off_route' || g.isOffRoute;
    if (activeFilter === 'stale') return g.status === 'stale';
    if (activeFilter === 'active') return g.pointCount > 0 && g.status !== 'finished';
    if (activeFilter === 'finished') return g.status === 'finished';
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="muted" style="padding:18px;text-align:center;">Geen groepen in dit filter.</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((g) => {
      const selectedCls = g.id === selectedGroupId ? 'selected' : '';
      const distOff =
        g.currentDistToRouteM != null ? `${Math.round(g.currentDistToRouteM)} m van route` : '';
      const battTxt = g.battery != null ? `🔋${g.battery}%` : '';
      return `
        <div class="group-card status-${g.status} ${selectedCls}" data-group-id="${escapeHtml(g.id)}">
          <div class="group-card-top">
            <div class="group-name-wrap">
              <span class="code-badge" style="background:${escapeHtml(g.color)}">${escapeHtml(g.shortCode)}</span>
              <span>${escapeHtml(g.name)}</span>
            </div>
            <span class="status-pill ${g.status}">${escapeHtml(g.statusLabel)}</span>
          </div>
          <div class="group-meta">
            <span>${fmtKm(g.walkedDistM)} (${g.routeProgressPct}%)</span>
            <span>${g.pointCount > 0 ? fmtAgo(g.minutesSinceLastFix) : '—'} ${battTxt}</span>
          </div>
          ${distOff && g.isOffRoute ? `<div style="font-size:11px;color:#b91c1c;font-weight:700;margin-top:2px;">⚠️ ${distOff}</div>` : ''}
          <div class="progress-bar"><div class="progress-fill" style="width:${Math.min(100, g.routeProgressPct)}%"></div></div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('.group-card').forEach((card) => {
    card.addEventListener('click', () => selectGroup(card.dataset.groupId, true));
  });
}

// ---------- Group Detail Drawer & Walked Track ----------

async function selectGroup(groupId, panToGroup = true) {
  selectedGroupId = groupId;
  renderSidebar();
  renderGroupMarkers();

  const drawer = document.getElementById('detail-drawer');
  drawer.classList.add('open');

  try {
    const data = await apiJson(`/api/group/${encodeURIComponent(groupId)}/track`);
    renderDrawer(data.group, data.points);
    drawSelectedGroupTrack(data.group, data.points);
    if (panToGroup && data.group.lastPoint) {
      map.panTo([data.group.lastPoint.lat, data.group.lastPoint.lon], { animate: true });
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function closeDrawer() {
  selectedGroupId = null;
  document.getElementById('detail-drawer').classList.remove('open');
  selectedTrackLayerGroup.clearLayers();
  renderSidebar();
  renderGroupMarkers();
}

function drawSelectedGroupTrack(group, points) {
  selectedTrackLayerGroup.clearLayers();
  if (!points || points.length < 2) return;

  const latlngs = points.map((p) => [p.lat, p.lon]);
  L.polyline(latlngs, {
    color: '#0f172a',
    weight: 5,
    opacity: 0.45,
  }).addTo(selectedTrackLayerGroup);

  L.polyline(latlngs, {
    color: group.color || '#16a34a',
    weight: 3,
    opacity: 0.95,
    dashArray: '6, 5',
  }).addTo(selectedTrackLayerGroup);

  // Start point dot
  L.circleMarker(latlngs[0], {
    radius: 5,
    color: '#fff',
    weight: 2,
    fillColor: '#16a34a',
    fillOpacity: 1,
  })
    .bindTooltip(`Start ${escapeHtml(group.name)} (${fmtTime(points[0].ts)})`)
    .addTo(selectedTrackLayerGroup);

  // Return-to-route dashed line when group is off the route (> 25m)
  if (group.lastPoint && group.nearestRoutePoint && group.currentDistToRouteM > 25) {
    const from = [group.lastPoint.lat, group.lastPoint.lon];
    const to = [group.nearestRoutePoint.lat, group.nearestRoutePoint.lon];
    L.polyline([from, to], { color: '#dc2626', weight: 3.5, dashArray: '7, 6', opacity: 0.95 }).addTo(selectedTrackLayerGroup);
    L.circleMarker(to, { radius: 7, color: '#fff', weight: 2.5, fillColor: '#16a34a', fillOpacity: 1 })
      .bindTooltip('Kortste terugzetpunt op route')
      .addTo(selectedTrackLayerGroup);
    const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const lbl = L.divIcon({
      className: '',
      html: `<div class="return-label">🧭 ${Math.round(group.currentDistToRouteM)} m ${escapeHtml(group.nearestRoutePoint.compassDir)}</div>`,
      iconSize: null,
      iconAnchor: [38, 11],
    });
    L.marker(mid, { icon: lbl, interactive: false, zIndexOffset: 950 }).addTo(selectedTrackLayerGroup);
  }
}

function renderDrawer(g, points) {
  const codeEl = document.getElementById('drawer-code');
  codeEl.textContent = g.shortCode;
  codeEl.style.background = g.color;
  document.getElementById('drawer-name').textContent = g.scoutingGroup
    ? `${g.name} — ${g.scoutingGroup}`
    : g.name;
  const stEl = document.getElementById('drawer-status');
  stEl.textContent = g.statusLabel;
  stEl.className = `status-pill ${g.status}`;

  const body = document.getElementById('drawer-body');
  const cpHtml = (g.checkpoints || []).length
    ? g.checkpoints
        .map(
          (cp) => `
          <div class="cp-item ${cp.visited ? 'visited' : ''}">
            <div>
              <strong>${cp.visited ? '✅' : '⬜'} ${escapeHtml(cp.postName)}</strong>
              <div class="muted">${fmtKm(cp.routeDistM)}</div>
            </div>
            <div style="text-align:right;">
              ${
                cp.visited
                  ? `<div><strong>${fmtTime(cp.arrivedAt)}</strong>${cp.departedAt ? ` → ${fmtTime(cp.departedAt)}` : ''}</div>
                     <div class="muted">Etappe: ${cp.legSec != null ? fmtDuration(cp.legSec) : '—'} • Verblijf: ${fmtDuration(cp.dwellSec)}</div>`
                  : `<span class="muted">Nog niet bereikt</span>`
              }
            </div>
          </div>`
        )
        .join('')
    : '<div class="muted">Geen posten (&lt;wpt&gt;) in GPX-bestand.</div>';

  const nearestBike = findNearestBike(g.lastPoint);
  const returnInfoHtml =
    g.nearestRoutePoint && g.currentDistToRouteM != null && g.currentDistToRouteM > 25
      ? `<div style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:8px 10px;font-size:12.5px;font-weight:700;">
           🧭 Kortste weg terug naar route: <strong>${Math.round(g.currentDistToRouteM)} m richting ${escapeHtml(g.nearestRoutePoint.compassDir)}</strong>
           ${nearestBike ? `<div style="margin-top:4px;color:#6b21a8;">🚲 Dichtstbijzijnde fietsploeg: <strong>${escapeHtml(nearestBike.bike.name)}</strong> (${nearestBike.distM < 1000 ? `${nearestBike.distM} m` : fmtKm(nearestBike.distM)})</div>` : ''}
         </div>`
      : nearestBike
        ? `<div style="background:#faf5ff;border:1px solid #e9d5ff;color:#6b21a8;border-radius:8px;padding:7px 10px;font-size:12px;font-weight:600;">
             🚲 Dichtstbijzijnde fietsploeg: <strong>${escapeHtml(nearestBike.bike.name)}</strong> (${nearestBike.distM < 1000 ? `${nearestBike.distM} m` : fmtKm(nearestBike.distM)})
           </div>`
        : '';

  body.innerHTML = `
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      ${g.lastPoint ? `<button class="btn btn-sm btn-primary" id="btn-drawer-zoom">📍 Zoom op groep</button>` : ''}
      <a class="btn btn-sm btn-primary" href="/certificaat/${encodeURIComponent(g.id)}" target="_blank">🏅 PDF Certificaat</a>
      <a class="btn btn-sm" href="/api/group/${encodeURIComponent(g.id)}/gpx" download>📥 Download GPX</a>
      <button class="btn btn-sm" id="btn-drawer-clear">🗑️ Wis punten</button>
    </div>
    ${returnInfoHtml}

    <div class="stat-grid">
      <div class="stat-box">
        <div class="label">Gelopen afstand</div>
        <div class="value">${fmtKm(g.walkedDistM)}</div>
      </div>
      <div class="stat-box">
        <div class="label">Route voortgang</div>
        <div class="value">${g.routeProgressPct}%</div>
      </div>
      <div class="stat-box">
        <div class="label">Afstand tot route</div>
        <div class="value" style="color:${g.isOffRoute ? '#dc2626' : 'inherit'}">
          ${g.currentDistToRouteM != null ? `${Math.round(g.currentDistToRouteM)} m` : '—'}
        </div>
      </div>
      <div class="stat-box">
        <div class="label">Max afwijking / buiten</div>
        <div class="value">${g.maxDistToRouteM} m <span class="muted">(${g.offRoutePct}%)</span></div>
      </div>
      <div class="stat-box">
        <div class="label">Snelheid (gem / bew)</div>
        <div class="value">${g.avgSpeedKmh} / ${g.movingSpeedKmh} km/u</div>
      </div>
      <div class="stat-box">
        <div class="label">Totale looptijd</div>
        <div class="value">${fmtDuration(g.totalDurationSec)}</div>
      </div>
      <div class="stat-box">
        <div class="label">Laatste signaal</div>
        <div class="value" style="font-size:13px;">${g.pointCount ? `${fmtTimeSec(g.lastSeenMs)} (${fmtAgo(g.minutesSinceLastFix)})` : 'Nog geen'}</div>
      </div>
      <div class="stat-box">
        <div class="label">Batterij / ETA finish</div>
        <div class="value" style="font-size:14px;">${g.battery != null ? `🔋 ${g.battery}%` : '—'} • ${g.etaMs ? fmtTime(g.etaMs) : '—'}</div>
      </div>
    </div>

    <div>
      <h3 style="margin:0 0 8px 0;">🚩 Posten (${g.checkpointsVisitedCount}/${g.totalCheckpointsCount})</h3>
      <div class="cp-list">${cpHtml}</div>
    </div>

    <div class="muted">
      Apparaat-ID: <code>${escapeHtml(g.id)}</code> • ${points.length} GPS-punten opgeslagen
    </div>
  `;

  const zoomBtn = document.getElementById('btn-drawer-zoom');
  if (zoomBtn && g.lastPoint) {
    zoomBtn.addEventListener('click', () => {
      map.setView([g.lastPoint.lat, g.lastPoint.lon], 16, { animate: true });
    });
  }

  document.getElementById('btn-drawer-clear').addEventListener('click', async () => {
    if (!confirm(`Alle GPS-punten van ${g.name} wissen?`)) return;
    await apiJson('/api/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId: g.id }),
    });
    showToast(`Data van ${g.name} gewist.`, 'success');
    await fetchState();
  });
}

// ---------- Render Topbar KPIs ----------

function renderHeader() {
  const s = appState.summary;
  document.getElementById('header-hike-name').textContent = appState.hikeName || 'Scout Hike Tracker';

  const route = appState.route;
  document.getElementById('header-route-meta').textContent = route
    ? `${route.name} • ${fmtKm(route.totalDistM)} • ${route.posts?.length || 0} posten`
    : 'Geen GPX-route geladen';

  document.getElementById('kpi-onroute').textContent = `${s.onRouteCount} op route`;

  const offEl = document.getElementById('kpi-offroute');
  offEl.textContent = `${s.offRouteCount} van route`;
  offEl.className = s.offRouteCount > 0 ? 'kpi-pill red' : 'kpi-pill';

  const staleEl = document.getElementById('kpi-stale');
  staleEl.textContent = `${s.staleCount} geen bereik`;
  staleEl.className = s.staleCount > 0 ? 'kpi-pill amber' : 'kpi-pill';

  document.getElementById('kpi-finished').textContent = `${s.finishedCount} finish`;

  const winEl = document.getElementById('kpi-window');
  const win = appState.trackingWindow;
  if (winEl && win && win.status !== 'always') {
    winEl.style.display = 'inline-block';
    if (win.status === 'before_start') {
      winEl.textContent = `⏸️ ${win.label}`;
      winEl.className = 'kpi-pill amber';
    } else if (win.status === 'ended') {
      winEl.textContent = `🛑 ${win.label}`;
      winEl.className = 'kpi-pill red';
    } else {
      winEl.textContent = `🕒 ${win.label}`;
      winEl.className = 'kpi-pill green';
    }
  } else if (winEl) {
    winEl.style.display = 'none';
  }

  const simBtn = document.getElementById('btn-sim-toggle');
  if (appState.simulatorRunning) {
    simBtn.textContent = '⏹️ Stop simulatie';
    simBtn.className = 'btn btn-danger btn-sm';
  } else {
    simBtn.textContent = '▶️ Demo simulatie';
    simBtn.className = 'btn btn-dark btn-sm';
  }

  const lockBtn = document.getElementById('btn-logout-pin');
  if (lockBtn) {
    lockBtn.style.display = appState.pinEnabled ? 'inline-flex' : 'none';
  }
}

// ---------- Render Stats & Posts Matrix ----------

function renderStatsView() {
  const groups = [...(appState?.groups || [])];
  const active = groups.filter((g) => g.pointCount > 0);
  const avgSpeed = active.length
    ? (active.reduce((sum, g) => sum + g.avgSpeedKmh, 0) / active.length).toFixed(1)
    : '0.0';
  const totalKm = (active.reduce((sum, g) => sum + g.walkedDistM, 0) / 1000).toFixed(1);
  const leader = [...active].sort((a, b) => b.routeProgressPct - a.routeProgressPct)[0];

  document.getElementById('stats-summary-cards').innerHTML = `
    <div class="summary-card">
      <div class="muted">Actieve groepen</div>
      <div class="big">${active.length} / ${groups.length}</div>
    </div>
    <div class="summary-card">
      <div class="muted">Van route af</div>
      <div class="big" style="color:${appState.summary.offRouteCount > 0 ? '#dc2626' : '#15803d'}">${appState.summary.offRouteCount}</div>
    </div>
    <div class="summary-card">
      <div class="muted">Gem. loopsnelheid</div>
      <div class="big">${avgSpeed.replace('.', ',')} km/u</div>
    </div>
    <div class="summary-card">
      <div class="muted">Totaal gelopen (alle groepen)</div>
      <div class="big">${totalKm.replace('.', ',')} km</div>
    </div>
    <div class="summary-card">
      <div class="muted">Koploper</div>
      <div class="big" style="font-size:17px;">${leader ? `${escapeHtml(leader.name)} (${leader.routeProgressPct}%)` : '—'}</div>
    </div>
  `;

  // Sortable table
  groups.sort((a, b) => {
    const va = a[sortCol] ?? -1;
    const vb = b[sortCol] ?? -1;
    if (typeof va === 'string' && typeof vb === 'string') {
      return va.localeCompare(vb, 'nl') * sortDir;
    }
    return ((va || 0) - (vb || 0)) * sortDir;
  });

  document.getElementById('stats-tbody').innerHTML = groups
    .map(
      (g) => `
      <tr style="cursor:pointer;" data-jump-group="${escapeHtml(g.id)}">
        <td>
          <span class="code-badge" style="background:${escapeHtml(g.color)};margin-right:6px;">${escapeHtml(g.shortCode)}</span>
          <strong>${escapeHtml(g.name)}</strong>${g.scoutingGroup ? ` <span class="muted">(${escapeHtml(g.scoutingGroup)})</span>` : ''}
        </td>
        <td><span class="status-pill ${g.status}">${escapeHtml(g.statusLabel)}</span></td>
        <td><strong>${g.routeProgressPct}%</strong></td>
        <td>${fmtKm(g.walkedDistM)}</td>
        <td style="color:${g.isOffRoute ? '#dc2626' : 'inherit'};font-weight:${g.isOffRoute ? '700' : '400'}">
          ${g.currentDistToRouteM != null ? `${Math.round(g.currentDistToRouteM)} m` : '—'}
        </td>
        <td>${g.maxDistToRouteM} m</td>
        <td>${g.offRoutePct}%</td>
        <td>${fmtDuration(g.totalDurationSec)}</td>
        <td>${g.avgSpeedKmh} km/u</td>
        <td>${g.checkpointsVisitedCount}/${g.totalCheckpointsCount}</td>
        <td>${g.battery != null ? `${g.battery}%` : '—'}</td>
        <td>${g.pointCount > 0 ? fmtAgo(g.minutesSinceLastFix) : '—'}</td>
        <td style="display:flex;gap:4px;">
          <a class="btn btn-sm btn-primary" href="/certificaat/${encodeURIComponent(g.id)}" target="_blank" onclick="event.stopPropagation()">🏅 PDF</a>
          <a class="btn btn-sm" href="/api/group/${encodeURIComponent(g.id)}/gpx" download onclick="event.stopPropagation()">GPX</a>
        </td>
      </tr>`
    )
    .join('');

  document.querySelectorAll('#stats-tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      switchTab('map');
      selectGroup(tr.dataset.jumpGroup, true);
    });
  });

  // Posts matrix
  const posts = appState.route?.posts || [];
  const matrixWrap = document.getElementById('posts-matrix-wrap');
  if (posts.length === 0) {
    matrixWrap.innerHTML = '<div class="muted" style="padding:12px;">Geen posten (&lt;wpt&gt;) aanwezig in het huidige GPX-bestand.</div>';
    return;
  }

  const headCols = posts
    .map((p) => `<th>🚩 ${escapeHtml(p.name)}<br/><span class="muted" style="font-weight:400;">${fmtKm(p.routeDistM)}</span></th>`)
    .join('');

  const rowsHtml = [...(appState.groups || [])]
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'))
    .map((g) => {
      const cols = posts
        .map((p) => {
          const cp = g.checkpoints.find((c) => c.postId === p.id);
          if (!cp || !cp.visited) return `<td class="muted">—</td>`;
          return `<td style="background:#f0fdf4;">
            <strong>${fmtTime(cp.arrivedAt)}</strong><br/>
            <span class="muted">Etappe: ${cp.legSec != null ? fmtDuration(cp.legSec) : 'start'} • ${fmtDuration(cp.dwellSec)}</span>
          </td>`;
        })
        .join('');
      return `<tr><td><strong>${escapeHtml(g.name)}</strong></td>${cols}</tr>`;
    })
    .join('');

  matrixWrap.innerHTML = `<table><thead><tr><th>Groep</th>${headCols}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
}

// ---------- Render Setup, GPX, Live Pings & QR Cards ----------

let setupInitialized = false;

function normalizePublicUrl(raw) {
  let u = String(raw || '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u) && u.includes('.')) {
    u = `https://${u}`;
  }
  return u;
}

function updateUrlPreviews(overrideBaseUrl = null) {
  const inputEl = document.getElementById('input-public-url');
  const rawInput = overrideBaseUrl != null ? overrideBaseUrl : inputEl?.value;
  const cleaned = normalizePublicUrl(rawInput);
  const baseUrl = cleaned || getBasePublicUrl();

  const traccarEl = document.getElementById('traccar-endpoint-display');
  if (traccarEl) traccarEl.textContent = `${baseUrl}/osmand`;

  const fietsUrl = `${baseUrl}/fiets`;
  const fietsEl = document.getElementById('fiets-url-display');
  if (fietsEl) fietsEl.textContent = fietsUrl;

  const fietsQrBox = document.getElementById('fiets-qr-box');
  if (fietsQrBox && typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'L');
      qr.addData(fietsUrl);
      qr.make();
      fietsQrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
    } catch {}
  }

  renderQrCards(baseUrl);
}

function renderSetupView() {
  const route = appState.route;
  const gpxBox = document.getElementById('gpx-info-box');
  if (route) {
    const postsList = (route.posts || [])
      .map((p) => `<li><strong>${escapeHtml(p.name)}</strong> (${fmtKm(p.routeDistM)})</li>`)
      .join('');
    gpxBox.innerHTML = `
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 12px;">
        <strong>✅ ${escapeHtml(route.name)}</strong> — ${fmtKm(route.totalDistM)} (${route.trackPoints?.length || 0} routepunten, ${route.posts?.length || 0} posten)
        ${postsList ? `<ol style="margin:6px 0 0 18px;padding:0;font-size:12px;">${postsList}</ol>` : ''}
      </div>
    `;
  } else {
    gpxBox.innerHTML = `<div class="muted">Nog geen GPX geladen.</div>`;
  }

  // Only populate form inputs on first load (don't overwrite while user is typing!)
  if (!setupInitialized) {
    setupInitialized = true;
    document.getElementById('input-hike-name').value = appState.hikeName || '';
    document.getElementById('input-public-url').value = appState.publicUrl || '';
    document.getElementById('input-leader-pin').value = appState.leaderPin || '';
    document.getElementById('set-offroute').value = appState.settings.offRouteMeters;
    document.getElementById('set-checkpoint').value = appState.settings.checkpointRadiusMeters;
    document.getElementById('set-stale').value = appState.settings.staleMinutes;
    document.getElementById('set-stationary').value = appState.settings.stationaryMinutes;
    document.getElementById('set-track-start').value = appState.trackingWindow?.start || '';
    document.getElementById('set-track-end').value = appState.trackingWindow?.end || '';
    document.getElementById('cert-subtitle').value = appState.certificate?.subtitle || '';
    document.getElementById('cert-date').value = appState.certificate?.dateLabel || '';
    document.getElementById('cert-footer').value = appState.certificate?.footer || 'Uitgereikt door de Hike-leiding';
    document.getElementById('cert-output-dir').value = appState.certificate?.outputDir || 'certificaten';
    document.getElementById('groups-textarea').value = (appState.groups || [])
      .map((g) => `${g.id};${g.name}${g.scoutingGroup ? `;${g.scoutingGroup}` : ''}`)
      .join('\n');
    document.getElementById('bikes-textarea').value = (appState.bikes || [])
      .map((b) => `${b.id};${b.name}`)
      .join('\n');
  }

  document.getElementById('local-urls-info').innerHTML =
    `Lokaal bereikbaar op: ${(appState.localUrls || []).map((u) => `<code>${escapeHtml(u)}</code>`).join(' • ')}`;

  const certLogoPrev = document.getElementById('cert-logo-preview');
  const btnRemoveLogo = document.getElementById('btn-remove-logo');
  if (certLogoPrev) {
    if (appState.certificate?.hasLogo) {
      certLogoPrev.innerHTML = `<img src="/api/logo?v=${appState.certificate.logoUpdatedAt || 1}" alt="Kamplogo" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
      if (btnRemoveLogo) btnRemoveLogo.style.display = 'inline-flex';
    } else {
      certLogoPrev.innerHTML = '<span class="muted" style="font-size:11px;text-align:center;padding:4px;">Geen logo</span>';
      if (btnRemoveLogo) btnRemoveLogo.style.display = 'none';
    }
  }

  const resolvedDirEl = document.getElementById('cert-resolved-dir');
  if (resolvedDirEl && appState.certificate?.resolvedOutputDir) {
    resolvedDirEl.innerHTML = `PDF-bestanden worden opgeslagen in: <code>${escapeHtml(appState.certificate.resolvedOutputDir)}</code>`;
  }

  const winBox = document.getElementById('window-status-box');
  const win = appState.trackingWindow;
  if (winBox && win) {
    if (win.status === 'always') {
      winBox.style.background = '#f1f5f9';
      winBox.style.color = '#334155';
      winBox.textContent = '🔓 Status: Altijd actief (geen start-/eindtijd ingesteld)';
    } else if (win.status === 'active') {
      winBox.style.background = '#dcfce7';
      winBox.style.color = '#166534';
      winBox.textContent = `🟢 Status: Verzamelen actief (${win.label})`;
    } else if (win.status === 'before_start') {
      winBox.style.background = '#fef3c7';
      winBox.style.color = '#92400e';
      winBox.textContent = `⏸️ Status: Nog gepauzeerd (${win.label}) — binnenkomende punten worden niet opgeslagen`;
    } else {
      winBox.style.background = '#fee2e2';
      winBox.style.color = '#991b1b';
      winBox.textContent = `🛑 Status: Verzamelen gestopt (${win.label}) — nieuwe punten worden genegeerd`;
    }
  }

  // Recent pings table
  const pingsTbody = document.getElementById('recent-pings-tbody');
  const pings = appState.recentPings || [];
  if (pings.length === 0) {
    pingsTbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;">Nog geen GPS-pings ontvangen.</td></tr>`;
  } else {
    pingsTbody.innerHTML = pings
      .slice(0, 15)
      .map(
        (p) => `<tr>
          <td>${fmtTimeSec(p.receivedAt)}</td>
          <td><strong>${escapeHtml(p.id)}</strong></td>
          <td>${p.skipped || p.lat == null ? '<span class="muted">⏸️ Buiten tijdvenster (niet opgeslagen)</span>' : `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`}</td>
          <td>${p.batt != null ? `${p.batt}%` : '—'}</td>
          <td><code>${escapeHtml(p.source)}</code></td>
        </tr>`
      )
      .join('');
  }

  updateUrlPreviews();
}

function buildTraccarConfigUrl(baseUrl, trackerId, isBike = false) {
  const interval = isBike ? 30 : 60;
  const distance = 50;
  return `${baseUrl}/osmand?id=${encodeURIComponent(trackerId)}&accuracy=high&distance=${distance}&interval=${interval}&buffer=true`;
}

function renderQrCards(overrideBaseUrl = null) {
  const grid = document.getElementById('qr-grid');
  const baseUrl = overrideBaseUrl || getBasePublicUrl();
  const mode = document.getElementById('qr-mode-select')?.value || 'traccar';
  const helpEl = document.getElementById('qr-mode-help');
  if (helpEl) {
    helpEl.innerHTML =
      mode === 'traccar'
        ? '<strong>Traccar App QR:</strong> laat scouts in de <strong>Traccar Client</strong> app naar <em>Instellingen → QR scannen</em> gaan. Server-URL, Groeps-ID, interval (60s), afstand (50m), nauwkeurigheid (Hoog) en offline buffering (AAN) worden in 1 seconde automatisch ingevuld! Groene kaarten hebben al een eerste GPS-ping gestuurd.'
        : '<strong>Mobiele Instructiepagina QR:</strong> opent de mobiele uitlegpagina (<code>/join/...</code>) in de gewone telefooncamera met Play Store / App Store links, 1-klik kopieerknoppen en een handmatige nood-check-in knop.';
  }

  const trackers = [
    ...(appState.bikes || []).map((b) => ({ ...b, isBike: true })),
    ...(appState.groups || []).map((g) => ({ ...g, isBike: false })),
  ];

  grid.innerHTML = trackers
    .map((g) => {
      const qrPayload =
        mode === 'traccar'
          ? buildTraccarConfigUrl(baseUrl, g.id, g.isBike)
          : `${baseUrl}/join/${encodeURIComponent(g.id)}`;
      const connected = g.pointCount > 0;
      let qrHtml = '';
      if (typeof window.qrcode === 'function') {
        try {
          const qr = window.qrcode(0, 'L');
          qr.addData(qrPayload);
          qr.make();
          qrHtml = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
        } catch {
          qrHtml = `<span class="muted">QR fout</span>`;
        }
      } else {
        qrHtml = `<span class="muted">Open link</span>`;
      }

      const subtitle =
        mode === 'traccar'
          ? `Scan in <strong>Traccar Client</strong><br/>(Instellingen → QR • ${g.isBike ? '30s' : '60s'} / 50m / buffer AAN)`
          : `Scan met telefooncamera<br/><strong>${escapeHtml(baseUrl)}/join/${escapeHtml(g.id)}</strong>`;

      return `
        <div class="qr-card ${connected ? 'connected' : ''}" ${g.isBike ? 'style="border-color:#a855f7;"' : ''}>
          <div class="qr-card-title">${g.isBike ? '🚲 ' : ''}${escapeHtml(g.name)}</div>
          <div class="qr-card-id">ID: ${escapeHtml(g.id)}</div>
          <div class="qr-box">${qrHtml}</div>
          <div style="font-size:11px;color:#475569;word-break:break-all;">
            ${subtitle}
          </div>
          <div class="no-print" style="margin-top:4px;font-size:12px;font-weight:700;color:${connected ? '#15803d' : '#64748b'};">
            ${connected ? `✅ Verbonden (${g.pointCount} pings)` : '⏳ Wacht op eerste ping'}
          </div>
          <a class="no-print btn btn-sm" href="/join/${encodeURIComponent(g.id)}" target="_blank">Open mobiele pagina</a>
        </div>
      `;
    })
    .join('');
}

// ---------- State Refresh & SSE ----------

async function fetchState() {
  try {
    appState = await apiJson('/api/state');
    renderHeader();
    renderRouteOnMap();
    renderGroupMarkers();
    renderSidebar();
    renderBikeStrip();
    renderStatsView();
    renderSetupView();

    if (selectedGroupId) {
      const found = appState.groups.find((g) => g.id === selectedGroupId);
      if (found) {
        const data = await apiJson(`/api/group/${encodeURIComponent(selectedGroupId)}/track`);
        renderDrawer(data.group, data.points);
        drawSelectedGroupTrack(data.group, data.points);
      }
    }
  } catch (err) {
    console.error('Kon status niet laden:', err);
  }
}

function connectSse() {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  const dot = document.getElementById('sse-dot');
  const statusEl = document.getElementById('sse-status');
  const es = new EventSource('/api/events');
  sseSource = es;

  es.addEventListener('connected', () => {
    dot.classList.remove('offline');
    statusEl.innerHTML = `<span class="live-dot" id="sse-dot"></span>Live`;
  });

  es.addEventListener('update', () => {
    fetchState();
  });

  es.onerror = () => {
    const d = document.getElementById('sse-dot');
    if (d) d.classList.add('offline');
  };
}

// ---------- Tab & Event Wiring ----------

function switchTab(viewName) {
  document.querySelectorAll('.nav-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.querySelectorAll('.view-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `view-${viewName}`);
  });
  if (viewName === 'map' && map) {
    setTimeout(() => map.invalidateSize(), 60);
  }
}

function wireEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.view));
  });

  document.getElementById('btn-toggle-sidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
    setTimeout(() => map.invalidateSize(), 220);
  });

  document.getElementById('btn-fit-route').addEventListener('click', fitRouteBounds);

  document.getElementById('btn-toggle-circles').addEventListener('click', (e) => {
    showPostCircles = !showPostCircles;
    if (showPostCircles) postCirclesLayerGroup.addTo(map);
    else map.removeLayer(postCirclesLayerGroup);
    e.currentTarget.classList.toggle('btn-primary', showPostCircles);
  });

  document.getElementById('btn-close-drawer').addEventListener('click', closeDrawer);

  document.getElementById('group-search').addEventListener('input', (e) => {
    searchTerm = e.target.value.trim();
    renderSidebar();
  });

  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderSidebar();
    });
  });

  // Stats sub-tabs
  document.getElementById('btn-stats-sub-overview').addEventListener('click', () => {
    document.getElementById('stats-overview-card').style.display = 'block';
    document.getElementById('stats-posts-card').style.display = 'none';
    document.getElementById('btn-stats-sub-overview').className = 'btn btn-primary';
    document.getElementById('btn-stats-sub-posts').className = 'btn';
  });

  document.getElementById('btn-stats-sub-posts').addEventListener('click', () => {
    document.getElementById('stats-overview-card').style.display = 'none';
    document.getElementById('stats-posts-card').style.display = 'block';
    document.getElementById('btn-stats-sub-overview').className = 'btn';
    document.getElementById('btn-stats-sub-posts').className = 'btn btn-primary';
  });

  // Sortable headers
  document.querySelectorAll('#stats-table th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (sortCol === col) sortDir *= -1;
      else {
        sortCol = col;
        sortDir = col === 'name' ? 1 : -1;
      }
      renderStatsView();
    });
  });

  // Demo simulator toggle
  document.getElementById('btn-sim-toggle').addEventListener('click', async () => {
    try {
      if (appState?.simulatorRunning) {
        await apiJson('/api/simulator/stop', { method: 'POST' });
        showToast('Simulatie gestopt.');
      } else {
        if (!appState?.route) {
          await apiJson('/api/sample-gpx', { method: 'POST' });
        }
        await apiJson('/api/simulator/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groupCount: 15, speedMultiplier: 35 }),
        });
        showToast('Simulatie gestart met 15 groepen (incl. afwijkers & slecht bereik)!', 'success');
      }
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Quick banner actions
  document.getElementById('btn-quick-sample').addEventListener('click', loadSampleGpx);
  document.getElementById('btn-load-sample').addEventListener('click', loadSampleGpx);
  document.getElementById('btn-go-setup').addEventListener('click', () => switchTab('setup'));

  // GPX drag & drop + file picker
  const dropzone = document.getElementById('gpx-dropzone');
  const fileInput = document.getElementById('gpx-file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files?.[0]) uploadGpxFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) uploadGpxFile(e.target.files[0]);
    fileInput.value = '';
  });

  // Live update copy boxes & QR codes while typing/pasting Tunnel URL
  document.getElementById('input-public-url').addEventListener('input', (e) => {
    updateUrlPreviews(e.target.value);
  });

  document.getElementById('qr-mode-select').addEventListener('change', () => {
    updateUrlPreviews();
  });

  // Save config
  document.getElementById('btn-save-config').addEventListener('click', async () => {
    try {
      const normalizedUrl = normalizePublicUrl(document.getElementById('input-public-url').value);
      const leaderPin = document.getElementById('input-leader-pin').value.trim();
      document.getElementById('input-public-url').value = normalizedUrl;
      await apiJson('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hikeName: document.getElementById('input-hike-name').value,
          publicUrl: normalizedUrl,
          leaderPin,
        }),
      });
      showToast(
        leaderPin
          ? 'Instellingen, Tunnel-URL & Leiding-PIN opgeslagen!'
          : 'Instellingen & Tunnel-URL opgeslagen (PIN uitgeschakeld)!',
        'success'
      );
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // PIN login form & lock button
  document.getElementById('pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('pin-login-error');
    errEl.textContent = '';
    const pin = document.getElementById('pin-login-input').value.trim();
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || 'Onjuiste PIN-code.';
        return;
      }
      hidePinOverlay();
      setupInitialized = false;
      await fetchState();
      connectSse();
    } catch {
      errEl.textContent = 'Geen verbinding met de server.';
    }
  });

  document.getElementById('btn-logout-pin').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    if (sseSource) sseSource.close();
    showPinOverlay(appState?.hikeName || '');
  });

  document.getElementById('btn-copy-endpoint').addEventListener('click', () => {
    const txt = document.getElementById('traccar-endpoint-display').textContent;
    navigator.clipboard?.writeText(txt);
    showToast('Traccar Server-URL gekopieerd!', 'success');
  });

  document.getElementById('btn-copy-fiets-url').addEventListener('click', () => {
    const txt = document.getElementById('fiets-url-display').textContent;
    navigator.clipboard?.writeText(txt);
    showToast('Fietsploeg-link gekopieerd!', 'success');
  });

  // Save bikes
  document.getElementById('btn-save-bikes').addEventListener('click', async () => {
    const lines = document
      .getElementById('bikes-textarea')
      .value.split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const bikes = lines.map((line, idx) => {
      const num = idx + 1;
      if (line.includes(';')) {
        const [idPart, ...rest] = line.split(';');
        const name = rest.join(';').trim() || idPart.trim();
        return { id: idPart.trim(), name, shortCode: `F${num}` };
      }
      return { id: `fiets-${num}`, name: line, shortCode: `F${num}` };
    });

    try {
      await apiJson('/api/bikes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bikes }),
      });
      setupInitialized = false;
      showToast(`${bikes.length} fietsploeg(en) opgeslagen!`, 'success');
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Save tracking time window
  function toLocalInputStr(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function saveTrackingWindow(start, end) {
    try {
      await apiJson('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingWindow: { start, end } }),
      });
      document.getElementById('set-track-start').value = start;
      document.getElementById('set-track-end').value = end;
      showToast(
        start || end
          ? 'Tijdvenster voor locatieverzameling opgeslagen!'
          : 'Tijdvenster gewist — verzamelen staat weer altijd actief.',
        'success'
      );
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  document.getElementById('btn-save-window').addEventListener('click', () => {
    saveTrackingWindow(
      document.getElementById('set-track-start').value,
      document.getElementById('set-track-end').value
    );
  });

  document.getElementById('btn-window-now-5h').addEventListener('click', () => {
    const now = new Date();
    const end = new Date(now.getTime() + 5 * 60 * 60 * 1000);
    saveTrackingWindow(toLocalInputStr(now), toLocalInputStr(end));
  });

  document.getElementById('btn-window-clear').addEventListener('click', () => {
    saveTrackingWindow('', '');
  });

  // Certificate settings & Camp logo upload
  document.getElementById('btn-save-cert').addEventListener('click', async () => {
    try {
      await apiJson('/api/certificate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subtitle: document.getElementById('cert-subtitle').value,
          dateLabel: document.getElementById('cert-date').value,
          footer: document.getElementById('cert-footer').value,
          outputDir: document.getElementById('cert-output-dir').value,
        }),
      });
      showToast('Certificaat-instellingen opgeslagen!', 'success');
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('cert-logo-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast('Logo is te groot (maximaal 2 MB).', 'error');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiJson('/api/certificate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logoDataUrl: reader.result }),
        });
        showToast('Kamplogo geüpload!', 'success');
        await fetchState();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  document.getElementById('btn-remove-logo').addEventListener('click', async () => {
    try {
      await apiJson('/api/certificate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logoDataUrl: '' }),
      });
      showToast('Kamplogo verwijderd.');
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Save thresholds
  document.getElementById('btn-save-thresholds').addEventListener('click', async () => {
    try {
      await apiJson('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            offRouteMeters: Number(document.getElementById('set-offroute').value),
            checkpointRadiusMeters: Number(document.getElementById('set-checkpoint').value),
            staleMinutes: Number(document.getElementById('set-stale').value),
            stationaryMinutes: Number(document.getElementById('set-stationary').value),
          },
        }),
      });
      showToast('Drempelwaarden opgeslagen!', 'success');
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Save groups
  document.getElementById('btn-save-groups').addEventListener('click', async () => {
    const lines = document
      .getElementById('groups-textarea')
      .value.split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const groups = lines.map((line, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      if (line.includes(';')) {
        const [idPart, namePart, ...groupRest] = line.split(';');
        const name = (namePart || '').trim() || idPart.trim();
        const scoutingGroup = groupRest.join(';').trim();
        return { id: idPart.trim(), name, scoutingGroup, shortCode: `G${num}` };
      }
      return { id: `groep-${num}`, name: line, scoutingGroup: '', shortCode: `G${num}` };
    });

    try {
      await apiJson('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups }),
      });
      setupInitialized = false;
      showToast(`${groups.length} groepen opgeslagen!`, 'success');
      await fetchState();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-reset-30').addEventListener('click', () => {
    const lines = [];
    for (let i = 1; i <= 30; i++) {
      const num = String(i).padStart(2, '0');
      lines.push(`groep-${num};Groep ${num}`);
    }
    document.getElementById('groups-textarea').value = lines.join('\n');
  });

  // Restore full backup
  document.getElementById('restore-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await apiJson('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: text,
      });
      setupInitialized = false;
      hasFittedRouteOnce = false;
      showToast('Backup volledig hersteld!', 'success');
      await fetchState();
    } catch (err) {
      showToast(`Backup fout: ${err.message}`, 'error');
    }
    e.target.value = '';
  });

  // Clear all GPS data
  document.getElementById('btn-clear-all').addEventListener('click', async () => {
    if (!confirm('Weet je zeker dat je ALLE gelopen GPS-punten wilt wissen? (De GPX-route en groepen blijven bewaard.)')) return;
    await apiJson('/api/clear', { method: 'POST' });
    closeDrawer();
    showToast('Alle GPS-data gewist. Klaar voor een schone start!', 'success');
    await fetchState();
  });
}

async function loadSampleGpx() {
  try {
    await apiJson('/api/sample-gpx', { method: 'POST' });
    hasFittedRouteOnce = false;
    showToast('Voorbeeldroute (12 km Veluwe + 6 posten) geladen!', 'success');
    await fetchState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function uploadGpxFile(file) {
  try {
    const xml = await file.text();
    const res = await apiJson('/api/gpx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xml, filename: file.name }),
    });
    hasFittedRouteOnce = false;
    showToast(`GPX geladen: ${res.route.name} (${fmtKm(res.route.totalDistM)}, ${res.route.posts.length} posten)`, 'success');
    await fetchState();
    switchTab('map');
  } catch (err) {
    showToast(`GPX fout: ${err.message}`, 'error');
  }
}

// ---------- Boot ----------

document.addEventListener('DOMContentLoaded', async () => {
  initMap();
  wireEvents();
  try {
    const auth = await fetch('/api/auth/status').then((r) => r.json());
    if (auth.pinEnabled && !auth.authenticated) {
      showPinOverlay(auth.hikeName || '');
      return;
    }
  } catch {}
  await fetchState();
  connectSse();
  // Refresh relative timestamps ("X min geleden") every 15s even if no new pings arrive
  setInterval(() => {
    if (!document.getElementById('pin-overlay').classList.contains('open')) {
      fetchState();
    }
  }, 15000);
});
