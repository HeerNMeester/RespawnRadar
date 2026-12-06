/**
 * Pure-JS GPX parser & generator (zero dependencies).
 * Supports <trk>/<trkseg>/<trkpt>, fallback <rte>/<rtept>, and <wpt> waypoints (posts).
 */

const { haversineMeters, prepareTrack, projectOntoTrack } = require('./geo');

function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractTagValue(xmlBlock, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xmlBlock.match(re);
  return m ? decodeXmlEntities(m[1]) : null;
}

function parseAttributes(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = m[2];
  }
  return attrs;
}

function extractPointElements(xml, tagName) {
  const results = [];
  // Match both self-closing <tag .../> and paired <tag ...>...</tag>
  const re = new RegExp(`<${tagName}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tagName}>)`, 'gi');
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = parseAttributes(m[1] || '');
    const lat = parseFloat(attrs.lat);
    const lon = parseFloat(attrs.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const inner = m[2] || '';
    const eleRaw = extractTagValue(inner, 'ele');
    const ele = eleRaw !== null && Number.isFinite(parseFloat(eleRaw)) ? parseFloat(eleRaw) : null;
    const name = extractTagValue(inner, 'name');
    const desc = extractTagValue(inner, 'desc') || extractTagValue(inner, 'cmt');
    const sym = extractTagValue(inner, 'sym');
    results.push({ lat, lon, ele, name, desc, sym });
  }
  return results;
}

/**
 * Parse a GPX XML string into { name, trackPoints, totalDistM, posts }.
 */
function parseGpx(xmlText, fallbackName = 'Hike Route') {
  if (!xmlText || typeof xmlText !== 'string') {
    throw new Error('Leeg GPX-bestand.');
  }

  // Extract name from metadata or trk or rte
  const trkMatch = xmlText.match(/<trk\b[^>]*>([\s\S]*?)<\/trk>/i);
  const metaMatch = xmlText.match(/<metadata\b[^>]*>([\s\S]*?)<\/metadata>/i);
  const rteMatch = xmlText.match(/<rte\b[^>]*>([\s\S]*?)<\/rte>/i);

  const routeName =
    (trkMatch && extractTagValue(trkMatch[1], 'name')) ||
    (metaMatch && extractTagValue(metaMatch[1], 'name')) ||
    (rteMatch && extractTagValue(rteMatch[1], 'name')) ||
    fallbackName;

  // Prefer <trkpt>, fallback to <rtept>
  let rawTrack = extractPointElements(xmlText, 'trkpt');
  if (rawTrack.length === 0) {
    rawTrack = extractPointElements(xmlText, 'rtept');
  }

  // Extract <wpt> waypoints as posts/checkpoints
  const rawWaypoints = extractPointElements(xmlText, 'wpt');

  if (rawTrack.length === 0 && rawWaypoints.length === 0) {
    throw new Error('Geen route (<trkpt>/<rtept>) of posten (<wpt>) gevonden in het GPX-bestand.');
  }

  // Downsample only if extremely dense (> 6000 points) to keep UI snappy while keeping accuracy
  let simplifiedTrack = rawTrack;
  if (rawTrack.length > 6000) {
    const step = Math.ceil(rawTrack.length / 4000);
    simplifiedTrack = rawTrack.filter((_, idx) => idx === 0 || idx === rawTrack.length - 1 || idx % step === 0);
  }

  const prepared = prepareTrack(simplifiedTrack);

  // Enrich waypoints with distance along the route and sort along route
  const lastTrackPt = prepared.points.length > 0 ? prepared.points[prepared.points.length - 1] : null;
  const posts = rawWaypoints.map((wpt, idx) => {
    const proj =
      prepared.points.length > 0
        ? projectOntoTrack(wpt.lat, wpt.lon, prepared)
        : { distToRouteM: 0, routeDistM: idx * 1000, routeProgressPct: 0 };

    let routeDistM = proj.routeDistM ?? 0;
    const isLastWpt = rawWaypoints.length >= 2 && idx === rawWaypoints.length - 1;
    const looksLikeFinish = /finish|eind|doel/i.test(wpt.name || '');

    // On a loop route where Start & Finish share the same spot, keep Finish at the end of the track!
    if (
      lastTrackPt &&
      prepared.totalDistM > 500 &&
      (isLastWpt || looksLikeFinish) &&
      routeDistM < prepared.totalDistM * 0.25
    ) {
      const distToEnd = haversineMeters(wpt.lat, wpt.lon, lastTrackPt.lat, lastTrackPt.lon);
      if (distToEnd <= 150) {
        routeDistM = Math.round(prepared.totalDistM);
      }
    }

    return {
      id: `post-${idx + 1}`,
      name: wpt.name || `Post ${idx + 1}`,
      desc: wpt.desc || '',
      lat: wpt.lat,
      lon: wpt.lon,
      routeDistM,
      distToRouteM: proj.distToRouteM ?? 0,
    };
  });

  // Sort posts by route distance if we have a track
  if (prepared.points.length > 1 && posts.length > 1) {
    posts.sort((a, b) => a.routeDistM - b.routeDistM);
    posts.forEach((p, idx) => {
      p.order = idx + 1;
      p.id = `post-${idx + 1}`;
    });
  } else {
    posts.forEach((p, idx) => {
      p.order = idx + 1;
    });
  }

  return {
    name: routeName,
    trackPoints: prepared.points.map((p) => ({
      lat: Number(p.lat.toFixed(6)),
      lon: Number(p.lon.toFixed(6)),
      ele: p.ele,
      cumDistM: Math.round(p.cumDistM),
    })),
    totalDistM: Math.round(prepared.totalDistM),
    posts,
    importedAt: new Date().toISOString(),
  };
}

/**
 * Generate a GPX XML string for a group's recorded points (+ optional route waypoints).
 */
function buildGroupGpx(groupName, points, posts = []) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Scout Hike Tracker" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(groupName)}</name><time>${new Date().toISOString()}</time></metadata>`,
  ];

  for (const post of posts) {
    lines.push(
      `  <wpt lat="${post.lat}" lon="${post.lon}"><name>${escapeXml(post.name)}</name>${
        post.desc ? `<desc>${escapeXml(post.desc)}</desc>` : ''
      }</wpt>`
    );
  }

  lines.push(`  <trk><name>${escapeXml(groupName)}</name><trkseg>`);
  for (const pt of points) {
    const eleTag = pt.alt != null ? `<ele>${Number(pt.alt).toFixed(1)}</ele>` : '';
    const timeTag = `<time>${new Date(pt.ts).toISOString()}</time>`;
    lines.push(`      <trkpt lat="${pt.lat}" lon="${pt.lon}">${eleTag}${timeTag}</trkpt>`);
  }
  lines.push('    </trkseg></trk>', '</gpx>');
  return lines.join('\n');
}

module.exports = {
  parseGpx,
  buildGroupGpx,
};
