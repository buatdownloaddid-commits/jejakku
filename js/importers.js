// GPX / KML parsing and photo metadata. Everything runs on the device.
import { haversine } from './geo.js';
import { normalizeStop, sample } from './model.js';

const xml = text => new DOMParser().parseFromString(text, 'text/xml');
const text = (el, sel) => el.querySelector(sel)?.textContent.trim() || '';

export function parseGPX(src) {
  const doc = xml(src);
  let els = [...doc.querySelectorAll('wpt')];
  const named = els.length > 0;
  if (!els.length) els = [...doc.querySelectorAll('rtept')];
  if (!els.length) els = [...doc.querySelectorAll('trkpt')];
  return sample(els, named ? 200 : 24).map(e => normalizeStop({
    lat: parseFloat(e.getAttribute('lat')), lng: parseFloat(e.getAttribute('lon')), name: text(e, 'name'), note: text(e, 'desc'),
  }, 'car')).filter(Boolean);
}

export function parseKML(src) {
  const pts = [], track = [];
  for (const pm of xml(src).querySelectorAll('Placemark')) {
    const read = s => { const [lng, lat] = s.split(',').map(parseFloat); return { lng, lat }; };
    const point = pm.querySelector('Point > coordinates');
    if (point) pts.push({ ...read(point.textContent.trim()), name: text(pm, 'name') });
    const line = pm.querySelector('LineString > coordinates');
    if (line) track.push(...line.textContent.trim().split(/\s+/).map(read));
  }
  return (pts.length ? pts : sample(track, 24)).map(p => normalizeStop(p, 'car')).filter(Boolean);
}

/* ---- EXIF: position and capture time ----
   Scans for the TIFF header behind an "Exif\0\0" marker rather than walking
   the container, so JPEG and HEIC both work. */
export function readExif(buf) {
  const u8 = new Uint8Array(buf);
  let base = -1;
  for (let i = 0; i < u8.length - 14; i++) {
    if (u8[i] === 0x45 && u8[i + 1] === 0x78 && u8[i + 2] === 0x69 && u8[i + 3] === 0x66 && u8[i + 4] === 0 && u8[i + 5] === 0) {
      const a = u8[i + 6], b = u8[i + 7];
      if ((a === 0x49 && b === 0x49) || (a === 0x4d && b === 0x4d)) { base = i + 6; break; }
    }
  }
  if (base < 0) return null;
  const dv = new DataView(buf, base), le = u8[base] === 0x49;
  const u16 = o => dv.getUint16(o, le), u32 = o => dv.getUint32(o, le);
  const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8];
  const ifd = off => {
    const tags = new Map();
    if (!off || off + 2 > dv.byteLength) return tags;
    const n = u16(off);
    for (let i = 0; i < n && off + 14 + i * 12 <= dv.byteLength; i++) {
      const e = off + 2 + i * 12, type = u16(e + 2), count = u32(e + 4);
      const at = (SIZE[type] || 1) * count > 4 ? u32(e + 8) : e + 8;
      tags.set(u16(e), { type, count, at });
    }
    return tags;
  };
  const ascii = tag => { let s = ''; for (let i = 0; tag && i < tag.count; i++) { const c = dv.getUint8(tag.at + i); if (c) s += String.fromCharCode(c); } return s.trim(); };
  const degrees = tag => {
    if (!tag || tag.count < 3) return NaN;
    const r = i => { const d = u32(tag.at + i * 8 + 4); return d ? u32(tag.at + i * 8) / d : 0; };
    return r(0) + r(1) / 60 + r(2) / 3600;
  };
  try {
    const root = ifd(u32(4)), exif = ifd(root.has(0x8769) ? u32(root.get(0x8769).at) : 0), gps = ifd(root.has(0x8825) ? u32(root.get(0x8825).at) : 0);
    let lat = degrees(gps.get(2)), lng = degrees(gps.get(4));
    if (/S/i.test(ascii(gps.get(1)))) lat = -lat;
    if (/W/i.test(ascii(gps.get(3)))) lng = -lng;
    const m = (ascii(exif.get(0x9003)) || ascii(root.get(0x0132))).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
    const time = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
    const located = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    return { lat: located ? lat : null, lng: located ? lng : null, time };
  } catch { return null; }
}

// Group located photos into stops: in time order, a photo within `radiusKm`
// of the running centre stays, a farther one starts the next stop.
export function clusterPhotos(items, radiusKm = 30) {
  const sorted = items.filter(p => p.lat != null).sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || 0);
  const out = [];
  for (const p of sorted) {
    const c = out[out.length - 1];
    if (c && haversine([c.lng, c.lat], [p.lng, p.lat]) < radiusKm) {
      c.items.push(p);
      const n = c.items.length;
      c.lat += (p.lat - c.lat) / n; c.lng += (p.lng - c.lng) / n;
    } else out.push({ lat: p.lat, lng: p.lng, time: p.time, items: [p] });
  }
  return out;
}

/* ---- Google Maps Android Timeline.json ----
   Parses semanticSegments (timelinePath, activity, visit) locally with no API calls. */
export const INDONESIAN_MONTHS = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const ID_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const TIMELINE_MODES = {
  FLYING: 'plane',
  IN_PASSENGER_VEHICLE: 'car',
  IN_TAXI: 'car',
  IN_VEHICLE: 'car',
  IN_BUS: 'bus',
  IN_TRAIN: 'train',
  IN_SUBWAY: 'train',
  IN_TRAM: 'train',
  IN_RAIL_VEHICLE: 'train',
  IN_FERRY: 'boat',
  BOATING: 'boat',
  SAILING: 'boat',
  MOTORCYCLING: 'motorcycle',
  CYCLING: 'bike',
  ON_BICYCLE: 'bike',
  WALKING: 'walk',
  ON_FOOT: 'walk',
  RUNNING: 'walk',
  HIKING: 'walk',
};
const JITTER_KM = 0.1;       // 100 meters
const CLUSTER_KM = 0.35;     // stationary clustering radius for visits/nearby points
const MAX_TIMELINE_STOPS = 60;

export class TimelineError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function parseTimelineLatLng(raw) {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[°\s]/g, '').replace(/\u2212/g, '-');
    const parts = cleaned.split(',');
    if (parts.length !== 2) return null;
    const lat = Number(parts[0]), lng = Number(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
  }
  if (raw && typeof raw === 'object' && typeof raw.latLng === 'string') {
    return parseTimelineLatLng(raw.latLng);
  }
  return null;
}

function parseTimelineDate(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return { ms: d.getTime(), year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  }
  if (typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  // Prefer local calendar fields from the ISO string prefix so timezone offsets
  // (e.g. +07:00 WIB) keep dates in the user's actual month and year.
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { ms, year: +m[1], month: +m[2], day: +m[3] };
  const d = new Date(ms);
  return { ms, year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

function mapTimelineMode(type) {
  if (typeof type !== 'string') return null;
  return TIMELINE_MODES[type.trim().toUpperCase()] || null;
}

function extractVisitName(top) {
  if (!top || typeof top !== 'object') return '';
  for (const key of ['placeName', 'name', 'address']) {
    const v = top[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
  }
  return '';
}

function formatIdMonthYear(year, month) {
  return `${INDONESIAN_MONTHS[month - 1] || ''} ${year}`.trim();
}

function formatIdDate(year, month, day) {
  return `${day} ${ID_MONTHS_SHORT[month - 1] || ''} ${year}`.trim();
}

export function isGoogleTimelineJSON(data) {
  return !!(data && typeof data === 'object' && Array.isArray(data.semanticSegments));
}

export function parseGoogleTimeline(src) {
  let data;
  try {
    data = typeof src === 'string' ? JSON.parse(src) : src;
  } catch {
    throw new TimelineError('invalid', 'Berkas JSON tidak valid. Pastikan berkas Timeline.json berasal dari Google Maps Android.');
  }
  if (!isGoogleTimelineJSON(data)) {
    throw new TimelineError('format', 'Format berkas tidak dikenali. Tidak ditemukan data semanticSegments dari Google Maps Timeline.');
  }
  if (!data.semanticSegments.length) {
    throw new TimelineError('empty', 'Berkas Timeline.json kosong dan tidak memiliki data perjalanan.');
  }

  const events = [];
  const activities = [];
  const yearSet = new Set();

  const pushPoint = (ll, dt, extra) => {
    if (!ll || !dt) return;
    yearSet.add(dt.year);
    events.push({
      lat: ll.lat,
      lng: ll.lng,
      ms: dt.ms,
      year: dt.year,
      month: dt.month,
      day: dt.day,
      kind: extra.kind || 'path',
      name: extra.name || '',
      mode: extra.mode || null,
    });
  };

  for (const seg of data.semanticSegments) {
    if (!seg || typeof seg !== 'object') continue;
    const segStart = parseTimelineDate(seg.startTime);
    const segEnd = parseTimelineDate(seg.endTime);

    if (Array.isArray(seg.timelinePath)) {
      for (const item of seg.timelinePath) {
        if (!item || typeof item !== 'object') continue;
        const ll = parseTimelineLatLng(item.point ?? item.latLng);
        if (!ll) continue;
        let dt = parseTimelineDate(item.time);
        if (!dt && segStart && item.durationMinutesOffsetFromStartTime != null) {
          const offsetMin = Number(item.durationMinutesOffsetFromStartTime);
          if (Number.isFinite(offsetMin)) dt = parseTimelineDate(segStart.ms + offsetMin * 60_000);
        }
        pushPoint(ll, dt || segStart || segEnd, { kind: 'path' });
      }
    }

    if (seg.visit && typeof seg.visit === 'object') {
      const top = seg.visit.topCandidate;
      const ll = parseTimelineLatLng(top?.placeLocation?.latLng ?? top?.placeLocation ?? seg.visit.placeLocation);
      if (ll) {
        pushPoint(ll, segStart || segEnd, {
          kind: 'visit',
          name: extractVisitName(top),
        });
      }
    }

    if (seg.activity && typeof seg.activity === 'object') {
      const act = seg.activity;
      const startLL = parseTimelineLatLng(act.start?.latLng ?? act.start);
      const endLL = parseTimelineLatLng(act.end?.latLng ?? act.end);
      const mode = mapTimelineMode(act.topCandidate?.type);
      const distMeters = Number(act.distanceMeters);
      const distanceKm = Number.isFinite(distMeters) && distMeters > 0 ? distMeters / 1000 : 0;
      const startDt = segStart || segEnd;
      const endDt = segEnd || segStart;
      if (startDt && (startLL || endLL || distanceKm > 0)) {
        activities.push({
          startMs: startDt.ms,
          endMs: endDt ? endDt.ms : startDt.ms,
          year: startDt.year,
          month: startDt.month,
          distanceKm,
          mode,
        });
      }
      if (startLL) pushPoint(startLL, startDt, { kind: 'activity-start' });
      if (endLL) pushPoint(endLL, endDt, { kind: 'activity-end', mode });
    }
  }

  if (!events.length) {
    throw new TimelineError('empty', 'Berkas Timeline.json tidak memiliki titik lokasi yang dapat dibaca.');
  }

  events.sort((a, b) => a.ms - b.ms);
  const years = [...yearSet].sort((a, b) => b - a);
  return { events, activities, years };
}

function downsamplePreserveChrono(items, maxCount) {
  if (items.length <= maxCount) return items;
  // Iteratively tighten spatial spacing while keeping first/last and preferring
  // visits and named stops, then fall back to uniform index sampling if needed.
  const keep = new Set([0, items.length - 1]);
  const ranked = [];
  for (let i = 1; i < items.length - 1; i++) {
    const cur = items[i], prev = items[i - 1];
    const dist = haversine([prev.lng, prev.lat], [cur.lng, cur.lat]);
    const bonus = (cur.kind === 'visit' ? 25 : 0) + (cur.name ? 40 : 0) + (cur.mode ? 5 : 0);
    ranked.push({ i, score: dist + bonus });
  }
  ranked.sort((a, b) => b.score - a.score || a.i - b.i);
  for (const r of ranked) {
    if (keep.size >= maxCount) break;
    keep.add(r.i);
  }
  return [...keep].sort((a, b) => a - b).map(i => items[i]);
}

function pickModeForLeg(prev, curr, activities) {
  let best = null, bestKm = -1;
  for (const a of activities) {
    if (!a.mode) continue;
    // Activity overlaps the leg interval [prev.ms, curr.ms]
    if (a.endMs >= prev.ms - 60_000 && a.startMs <= curr.ms + 60_000) {
      if (a.distanceKm > bestKm || (!best && a.distanceKm === 0)) {
        best = a.mode;
        bestKm = a.distanceKm;
      }
    }
  }
  if (best) return best;
  if (curr.mode) return curr.mode;
  const km = haversine([prev.lng, prev.lat], [curr.lng, curr.lat]);
  return km > 700 ? 'plane' : km < 2 ? 'walk' : 'car';
}

export function buildTimelineStops(parsed, { year, startMonth = null, endMonth = null, maxStops = MAX_TIMELINE_STOPS } = {}) {
  if (!parsed || !Array.isArray(parsed.events)) {
    throw new TimelineError('invalid', 'Data Timeline tidak valid.');
  }
  const targetYear = year ?? parsed.years[0];
  let m0 = startMonth ? Math.min(12, Math.max(1, Number(startMonth))) : 1;
  let m1 = endMonth ? Math.min(12, Math.max(1, Number(endMonth))) : 12;
  if (m0 > m1) [m0, m1] = [m1, m0];

  const inRange = e => e.year === targetYear && e.month >= m0 && e.month <= m1;
  const filtered = parsed.events.filter(inRange);
  const acts = parsed.activities.filter(inRange);

  if (!filtered.length) {
    return { stops: [], pointsRead: 0, stopCount: 0, totalKm: 0, year: targetYear, startMonth: m0, endMonth: m1 };
  }

  // 1) Remove GPS jitter (< 100 m) and cluster nearby stationary points.
  const clusters = [];
  let pathKmSum = 0;
  let prevSignificant = null;

  for (const ev of filtered) {
    if (!prevSignificant) {
      prevSignificant = ev;
      clusters.push({
        lat: ev.lat,
        lng: ev.lng,
        sumLat: ev.lat,
        sumLng: ev.lng,
        count: 1,
        ms: ev.ms,
        endMs: ev.ms,
        year: ev.year,
        month: ev.month,
        day: ev.day,
        kind: ev.kind,
        name: ev.name,
        mode: ev.mode,
      });
      continue;
    }

    const dPrev = haversine([prevSignificant.lng, prevSignificant.lat], [ev.lng, ev.lat]);
    if (dPrev < JITTER_KM) {
      const cur = clusters[clusters.length - 1];
      if (ev.name && !cur.name) cur.name = ev.name;
      if (ev.kind === 'visit') cur.kind = 'visit';
      cur.endMs = Math.max(cur.endMs, ev.ms);
      continue;
    }

    pathKmSum += dPrev;
    prevSignificant = ev;

    const last = clusters[clusters.length - 1];
    const dCluster = haversine([last.lng, last.lat], [ev.lng, ev.lat]);
    const samePlaceName = ev.name && last.name && ev.name === last.name;
    const isStationary = dCluster < CLUSTER_KM && (!ev.name || !last.name || samePlaceName);

    if (isStationary) {
      last.count += 1;
      last.sumLat += ev.lat;
      last.sumLng += ev.lng;
      // Keep the real visit centroid when averaging nearby pings
      last.lat = last.sumLat / last.count;
      last.lng = last.sumLng / last.count;
      last.endMs = Math.max(last.endMs, ev.ms);
      if (ev.name && !last.name) last.name = ev.name;
      if (ev.kind === 'visit') last.kind = 'visit';
      if (ev.mode && !last.mode) last.mode = ev.mode;
    } else {
      clusters.push({
        lat: ev.lat,
        lng: ev.lng,
        sumLat: ev.lat,
        sumLng: ev.lng,
        count: 1,
        ms: ev.ms,
        endMs: ev.ms,
        year: ev.year,
        month: ev.month,
        day: ev.day,
        kind: ev.kind,
        name: ev.name,
        mode: ev.mode,
      });
    }
  }

  // 2) Downsample dense paths & cap at maxStops (~60) while keeping real coords & order.
  const chosen = downsamplePreserveChrono(clusters, maxStops);

  // 3) Convert to TripTrail stops without reverse geocoding.
  const stops = chosen.map((c, i) => {
    const mode = i === 0 ? 'plane' : pickModeForLeg(chosen[i - 1], c, acts);
    const name = c.name || formatIdMonthYear(c.year, c.month);
    const date = formatIdDate(c.year, c.month, c.day);
    return normalizeStop({ lat: c.lat, lng: c.lng, name, date, mode }, 'car');
  }).filter(Boolean);

  // 4) Total distance: prefer Google activity distanceMeters when available to
  // avoid double-counting overlapping timelinePath breadcrumbs.
  const activityKm = acts.reduce((sum, a) => sum + a.distanceKm, 0);
  const totalKm = activityKm > 0 ? activityKm : pathKmSum;

  return {
    stops,
    pointsRead: filtered.length,
    stopCount: stops.length,
    totalKm: Math.round(totalKm * 10) / 10,
    year: targetYear,
    startMonth: m0,
    endMonth: m1,
  };
}

