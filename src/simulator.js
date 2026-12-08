/**
 * Built-in Hike Simulator
 * Lets scout leaders test 10 or 30 virtual groups walking the loaded GPX route at home:
 * - Most groups walk on-route at realistic speeds (3.2 - 5.0 km/h) with staggered start times
 * - 2 groups deliberately stray off-route (> 120m) so leaders can verify off-route alerts
 * - 1 group simulates poor mobile reception (buffers points offline, then flushes them in a burst!)
 * - 1 group pauses at a post / midway
 */

const { prepareTrack } = require('./geo');

class HikeSimulator {
  constructor(store, onPointsAdded) {
    this.store = store;
    this.onPointsAdded = onPointsAdded;
    this.timer = null;
    this.running = false;
    this.agents = [];
    this.tickCount = 0;
  }

  start({ groupCount = 15, speedMultiplier = 30 } = {}) {
    if (this.running) return { running: true, groupCount: this.agents.length };

    const route = this.store.state.route;
    if (!route || !route.trackPoints || route.trackPoints.length < 2) {
      throw new Error('Laad eerst een GPX-route (of de voorbeeldroute) voordat je de simulatie start.');
    }

    const prepared = prepareTrack(route.trackPoints);
    const groups = this.store.state.groups.slice(0, Math.min(groupCount, this.store.state.groups.length));
    const now = Date.now();

    this.prepared = prepared;
    this.speedMultiplier = speedMultiplier;
    this.tickCount = 0;

    this.agents = groups.map((g, idx) => {
      // Stagger groups nicely along the start / first few km so the demo looks alive immediately
      const initialDistM = Math.min(prepared.totalDistM * 0.45, idx * 280);
      const speedKmh = 3.2 + ((idx * 7) % 18) * 0.1; // 3.2 - 4.9 km/h
      const isOffRoute = idx === 2 || idx === 7;
      const isPoorSignal = idx === 4;
      const isStationary = idx === 5;
      return {
        groupId: g.id,
        distM: initialDistM,
        speedMps: (speedKmh * 1000) / 3600,
        isOffRoute,
        isPoorSignal,
        isStationary,
        battery: 98 - (idx % 25),
        buffer: [],
        simTimeMs: now,
        offRouteDir: idx % 2 === 0 ? 1 : -1,
      };
    });

    this.bikeAgents = (this.store.state.bikes || []).map((b, idx) => ({
      bikeId: b.id,
      distM: Math.min(prepared.totalDistM * 0.6, (idx + 1) * 1800),
      dir: idx % 2 === 0 ? 1 : -1,
      speedMps: 4.5, // ~16 km/h cycling speed
      battery: 94 - idx * 7,
    }));

    // Seed an initial trail of 5 historical points per group so stats & trails appear immediately
    const initialPoints = [];
    for (let step = 5; step >= 1; step--) {
      const ts = now - step * 60 * 1000;
      for (const a of this.agents) {
        const d = Math.max(0, a.distM - step * a.speedMps * 60);
        const pos = this._pointAtDist(d, a);
        initialPoints.push({
          deviceId: a.groupId,
          lat: pos.lat,
          lon: pos.lon,
          ts,
          speed: a.isStationary ? 0 : a.speedMps,
          accuracy: 8,
          batt: a.battery,
          source: 'simulator',
        });
      }
    }
    for (const b of this.bikeAgents) {
      const pos = this._pointAtDist(b.distM, { isOffRoute: false });
      initialPoints.push({
        deviceId: b.bikeId,
        lat: pos.lat + 0.0004,
        lon: pos.lon - 0.0003,
        ts: now - 30000,
        speed: b.speedMps,
        accuracy: 7,
        batt: b.battery,
        source: 'simulator',
      });
    }
    const added = this.store.addPoints(initialPoints, { bypassWindow: true });
    if (added.length && this.onPointsAdded) this.onPointsAdded(added);

    this.running = true;
    this.timer = setInterval(() => this._tick(), 2000);
    return { running: true, groupCount: this.agents.length };
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    return { running: false };
  }

  _pointAtDist(distM, agent) {
    const pts = this.prepared.points;
    if (distM <= 0) return { lat: pts[0].lat, lon: pts[0].lon };
    if (distM >= this.prepared.totalDistM) {
      const last = pts[pts.length - 1];
      return { lat: last.lat, lon: last.lon };
    }

    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >>> 1;
      if (pts[mid].cumDistM <= distM) lo = mid;
      else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    const span = Math.max(1e-6, b.cumDistM - a.cumDistM);
    const t = (distM - a.cumDistM) / span;
    let lat = a.lat + (b.lat - a.lat) * t;
    let lon = a.lon + (b.lon - a.lon) * t;

    // Slight realistic GPS noise (~4m)
    lat += (Math.random() - 0.5) * 0.00006;
    lon += (Math.random() - 0.5) * 0.00009;

    // Deliberate off-route drift (~140m perpendicular)
    if (agent.isOffRoute && distM > 400 && distM < this.prepared.totalDistM - 400) {
      lat += agent.offRouteDir * 0.00135;
      lon += agent.offRouteDir * 0.0011;
    }

    return { lat, lon };
  }

  _tick() {
    this.tickCount += 1;
    const now = Date.now();
    const dtSimSec = 2 * this.speedMultiplier; // e.g., 60s of walking every 2 real seconds
    const batch = [];

    for (const a of this.agents) {
      if (a.distM < this.prepared.totalDistM) {
        if (!a.isStationary) {
          a.distM = Math.min(this.prepared.totalDistM, a.distM + a.speedMps * dtSimSec);
        }
        if (this.tickCount % 8 === 0 && a.battery > 12) {
          a.battery -= 1;
        }
      }

      const pos = this._pointAtDist(a.distM, a);
      const pt = {
        deviceId: a.groupId,
        lat: pos.lat,
        lon: pos.lon,
        ts: now,
        speed: a.isStationary ? 0 : a.speedMps,
        accuracy: Math.round(5 + Math.random() * 12),
        batt: a.battery,
        source: 'simulator',
      };

      // Simulate spotty mobile reception: buffer for 6 ticks, then flush all at once!
      if (a.isPoorSignal) {
        a.buffer.push(pt);
        if (this.tickCount % 7 === 0) {
          batch.push(...a.buffer);
          a.buffer = [];
        }
      } else {
        batch.push(pt);
      }
    }

    for (const b of this.bikeAgents || []) {
      b.distM += b.dir * b.speedMps * dtSimSec;
      if (b.distM >= this.prepared.totalDistM) {
        b.distM = this.prepared.totalDistM;
        b.dir = -1;
      } else if (b.distM <= 0) {
        b.distM = 0;
        b.dir = 1;
      }
      const pos = this._pointAtDist(b.distM, { isOffRoute: false });
      batch.push({
        deviceId: b.bikeId,
        lat: pos.lat + 0.00045,
        lon: pos.lon - 0.00035,
        ts: now,
        speed: b.speedMps,
        accuracy: 6,
        batt: b.battery,
        source: 'simulator',
      });
    }

    if (batch.length > 0) {
      const added = this.store.addPoints(batch, { bypassWindow: true });
      if (added.length > 0 && this.onPointsAdded) {
        this.onPointsAdded(added);
      }
    }
  }
}

module.exports = { HikeSimulator };
