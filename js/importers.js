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
const JITTER_KM = 0.1;         // 100 meters
const CLUSTER_KM = 0.35;       // legacy stop-panel clustering radius
const VISIT_CLUSTER_KM = 1.5;  // 1.5 km radius so city areas consolidate into one white dot
const MIN_VISIT_DOT_MS = 30 * 60_000; // minimum 30 minutes stay to appear as a white stop dot
const MAX_TIMELINE_STOPS = 60;

// Compact offline Nusantara + regional gazetteer so unnamed visits still get a readable region name
const REGION_GAZETTEER = [
  ['Banda Aceh', 95.32, 5.55], ['Medan', 98.67, 3.59], ['Pematangsiantar', 99.06, 2.96],
  ['Padang', 100.35, -0.95], ['Bukittinggi', 100.37, -0.31], ['Pekanbaru', 101.45, 0.51],
  ['Batam', 104.03, 1.05], ['Tanjungpinang', 104.45, 0.92], ['Jambi', 103.61, -1.61],
  ['Palembang', 104.75, -2.99], ['Bengkulu', 102.26, -3.80], ['Bandar Lampung', 105.26, -5.43],
  ['Pangkalpinang', 106.11, -2.13], ['Serang', 106.15, -6.12], ['Tangerang', 106.63, -6.18],
  ['Jakarta', 106.85, -6.21], ['Bogor', 106.80, -6.60], ['Depok', 106.82, -6.40],
  ['Bekasi', 107.00, -6.24], ['Karawang', 107.30, -6.30], ['Purwakarta', 107.44, -6.55],
  ['Bandung', 107.61, -6.91], ['Cimahi', 107.54, -6.87], ['Garut', 107.90, -7.22],
  ['Tasikmalaya', 108.22, -7.33], ['Cirebon', 108.56, -6.71], ['Sukabumi', 106.93, -6.92],
  ['Tegal', 109.14, -6.87], ['Pekalongan', 109.67, -6.89], ['Purwokerto', 109.24, -7.43],
  ['Cilacap', 109.01, -7.73], ['Kebumen', 109.65, -7.67], ['Magelang', 110.22, -7.47],
  ['Semarang', 110.42, -6.97], ['Salatiga', 110.50, -7.33], ['Kudus', 110.84, -6.81],
  ['Yogyakarta', 110.37, -7.80], ['Sleman', 110.35, -7.72], ['Bantul', 110.33, -7.89],
  ['Solo', 110.82, -7.57], ['Sragen', 111.02, -7.43], ['Madiun', 111.52, -7.63],
  ['Kediri', 112.01, -7.82], ['Blitar', 112.17, -8.10], ['Malang', 112.63, -7.97],
  ['Batu', 112.52, -7.87], ['Pasuruan', 112.90, -7.64], ['Probolinggo', 113.21, -7.75],
  ['Sidoarjo', 112.72, -7.45], ['Surabaya', 112.75, -7.26], ['Gresik', 112.65, -7.16],
  ['Mojokerto', 112.43, -7.47], ['Jember', 113.70, -8.17], ['Lumajang', 113.22, -8.13],
  ['Banyuwangi', 114.37, -8.22], ['Gilimanuk', 114.44, -8.16], ['Singaraja', 115.09, -8.11],
  ['Ubud', 115.26, -8.51], ['Denpasar', 115.21, -8.67], ['Kuta', 115.17, -8.72],
  ['Mataram', 116.12, -8.58], ['Labuan Bajo', 119.89, -8.50], ['Kupang', 123.60, -10.17],
  ['Pontianak', 109.34, -0.03], ['Singkawang', 108.99, 0.91], ['Palangka Raya', 113.92, -2.21],
  ['Banjarmasin', 114.59, -3.32], ['Balikpapan', 116.85, -1.24], ['Samarinda', 117.15, -0.50],
  ['Tarakan', 117.59, 3.30], ['Makassar', 119.43, -5.14], ['Parepare', 119.63, -4.01],
  ['Palu', 119.87, -0.90], ['Kendari', 122.52, -3.98], ['Manado', 124.84, 1.47],
  ['Gorontalo', 123.06, 0.54], ['Ambon', 128.18, -3.70], ['Ternate', 127.38, 0.79],
  ['Sorong', 131.25, -0.88], ['Manokwari', 134.06, -0.86], ['Jayapura', 140.72, -2.53],
  ['Merauke', 140.40, -8.49], ['Singapura', 103.82, 1.35], ['Kuala Lumpur', 101.69, 3.14],
  ['Bangkok', 100.50, 13.76], ['Tokyo', 139.69, 35.69], ['Jeddah', 39.17, 21.49],
];

function nearestRegionName(lng, lat) {
  let best = null, bd = 140; // within ~140 km
  for (const [name, rLng, rLat] of REGION_GAZETTEER) {
    const d = haversine([lng, lat], [rLng, rLat]);
    if (d < bd) { bd = d; best = name; }
  }
  return best || `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
}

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
  if (raw && typeof raw === 'object') {
    if (typeof raw.latLng === 'string') return parseTimelineLatLng(raw.latLng);
    if (raw.placeLocation != null) return parseTimelineLatLng(raw.placeLocation);
    const lat = Number(raw.latitude ?? raw.lat);
    const lng = Number(raw.longitude ?? raw.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
    const e7Lat = Number(raw.latitudeE7), e7Lng = Number(raw.longitudeE7);
    if (Number.isFinite(e7Lat) && Number.isFinite(e7Lng)) {
      const dLat = e7Lat / 1e7, dLng = e7Lng / 1e7;
      if (Math.abs(dLat) <= 90 && Math.abs(dLng) <= 180) return { lat: dLat, lng: dLng };
    }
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

export const isStationaryActivity = type => /^(STILL|INACTIVE)$/i.test(String(type || '').trim());

function mapTimelineMode(type) {
  if (typeof type !== 'string') return null;
  const key = type.trim().toUpperCase();
  if (!key || isStationaryActivity(key)) return null;
  if (TIMELINE_MODES[key]) return TIMELINE_MODES[key];
  if (/FLY|AIR|FLIGHT/.test(key)) return 'plane';
  if (/TRAIN|RAIL|SUBWAY|TRAM|METRO/.test(key)) return 'train';
  if (/BUS|COACH/.test(key)) return 'bus';
  if (/FERRY|BOAT|SAIL|SHIP|KAYAK/.test(key)) return 'boat';
  if (/MOTORCYCL|SCOOTER|MOPED/.test(key)) return 'motorcycle';
  if (/CYCL|BICYCL/.test(key)) return 'bike';
  if (/WALK|FOOT|RUN|HIKE|SKI|SKAT/.test(key)) return 'walk';
  return 'car';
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
  const allRawActivities = [];
  const visits = [];
  const pathSegments = [];
  const yearSet = new Set();
  const segmentStats = {
    totalSemanticSegments: data.semanticSegments.length,
    withVisit: 0,
    withActivity: 0,
    withTimelinePath: 0,
    empty: 0,
    rawPathSegmentsCount: 0,
    rawTimelinePathPoints: 0,
  };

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
    if (!seg || typeof seg !== 'object') { segmentStats.empty += 1; continue; }
    const segStart = parseTimelineDate(seg.startTime);
    const segEnd = parseTimelineDate(seg.endTime);
    const hasPath = Array.isArray(seg.timelinePath);
    const hasVisit = !!(seg.visit && typeof seg.visit === 'object');
    const hasAct = !!(seg.activity && typeof seg.activity === 'object');
    if (hasPath) segmentStats.withTimelinePath += 1;
    if (hasVisit) segmentStats.withVisit += 1;
    if (hasAct) segmentStats.withActivity += 1;
    if (!hasPath && !hasVisit && !hasAct) segmentStats.empty += 1;

    let inlinePts = null;
    if (hasPath) {
      const pts = [];
      for (const item of seg.timelinePath) {
        if (!item || typeof item !== 'object') continue;
        const ll = parseTimelineLatLng(item.point ?? item.latLng ?? item);
        if (!ll) continue;
        let dt = parseTimelineDate(item.time);
        if (!dt && segStart && item.durationMinutesOffsetFromStartTime != null) {
          const offsetMin = Number(item.durationMinutesOffsetFromStartTime);
          if (Number.isFinite(offsetMin)) dt = parseTimelineDate(segStart.ms + offsetMin * 60_000);
        }
        const resolvedDt = dt || segStart || segEnd;
        pushPoint(ll, resolvedDt, { kind: 'path' });
        if (resolvedDt) {
          pts.push({
            lat: ll.lat,
            lng: ll.lng,
            ms: resolvedDt.ms,
            year: resolvedDt.year,
            month: resolvedDt.month,
            day: resolvedDt.day,
          });
        }
      }
      if (pts.length) {
        pts.sort((a, b) => a.ms - b.ms);
        pathSegments.push(pts);
        inlinePts = pts;
        segmentStats.rawPathSegmentsCount += 1;
        segmentStats.rawTimelinePathPoints += pts.length;
      }
    }

    if (hasVisit) {
      const top = seg.visit.topCandidate;
      const ll = parseTimelineLatLng(top?.placeLocation?.latLng ?? top?.placeLocation ?? seg.visit.placeLocation);
      const vDt = segStart || segEnd;
      if (ll && vDt) {
        const name = extractVisitName(top);
        pushPoint(ll, vDt, { kind: 'visit', name });
        visits.push({
          lat: ll.lat,
          lng: ll.lng,
          ms: vDt.ms,
          endMs: segEnd ? segEnd.ms : vDt.ms,
          year: vDt.year,
          month: vDt.month,
          day: vDt.day,
          name,
          semanticType: String(top?.semanticType || '').trim(),
        });
      }
    }

    if (hasAct) {
      const act = seg.activity;
      const rawType = String(act.topCandidate?.type ?? act.activityType ?? act.type ?? '').trim() || 'UNKNOWN';
      const startLL = parseTimelineLatLng(act.start?.latLng ?? act.start);
      const endLL = parseTimelineLatLng(act.end?.latLng ?? act.end);
      const startDt = segStart || segEnd;
      const endDt = segEnd || segStart;
      const explicitDistProvided = act.distanceMeters != null && act.distanceMeters !== '';
      const rawDistMeters = Number(act.distanceMeters);
      const stationary = isStationaryActivity(rawType);

      if (startDt) {
        const inlineKm = (() => {
          if (!inlinePts || inlinePts.length < 2) return 0;
          let sum = 0;
          for (let k = 1; k < inlinePts.length; k++) sum += haversine([inlinePts[k - 1].lng, inlinePts[k - 1].lat], [inlinePts[k].lng, inlinePts[k].lat]);
          return sum;
        })();
        const straightKm = startLL && endLL ? haversine([startLL.lng, startLL.lat], [endLL.lng, endLL.lat]) : 0;
        const distanceKm = explicitDistProvided && Number.isFinite(rawDistMeters)
          ? Math.max(0, rawDistMeters / 1000)
          : (inlineKm > 0 ? inlineKm : straightKm);
        const distanceMeters = Math.round(distanceKm * 1000);

        allRawActivities.push({
          year: startDt.year,
          month: startDt.month,
          rawType,
          stationary,
          distanceMeters: explicitDistProvided && Number.isFinite(rawDistMeters) ? Math.max(0, rawDistMeters) : distanceMeters,
        });

        if (!stationary && distanceKm > 0 && (startLL || endLL || inlinePts?.length || distanceKm > 0)) {
          const mode = mapTimelineMode(rawType) || 'car';
          yearSet.add(startDt.year);
          activities.push({
            startMs: startDt.ms,
            endMs: endDt ? Math.max(startDt.ms, endDt.ms) : startDt.ms,
            year: startDt.year,
            month: startDt.month,
            day: startDt.day,
            distanceKm,
            distanceMeters,
            mode,
            rawType,
            startLL,
            endLL,
            inlinePts,
          });
          if (startLL) pushPoint(startLL, startDt, { kind: 'activity-start' });
          if (endLL) pushPoint(endLL, endDt, { kind: 'activity-end', mode });
        }
      }
    }
  }

  if (!events.length && !activities.length) {
    throw new TimelineError('empty', 'Berkas Timeline.json tidak memiliki titik lokasi yang dapat dibaca.');
  }

  events.sort((a, b) => a.ms - b.ms);
  activities.sort((a, b) => a.startMs - b.startMs);
  visits.sort((a, b) => a.ms - b.ms);
  const years = [...yearSet].sort((a, b) => b - a);
  return { events, activities, allRawActivities, visits, pathSegments, years, segmentStats };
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

function mergeSpans(intervals, padMs = 60_000) {
  if (!intervals.length) return [];
  const sorted = intervals
    .map(a => [a.startMs - padMs, a.endMs + padMs])
    .sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    if (sorted[i][0] <= prev[1]) {
      prev[1] = Math.max(prev[1], sorted[i][1]);
    } else {
      merged.push(sorted[i]);
    }
  }
  return merged;
}

function spanCoversEdge(mergedSpans, t0, t1) {
  if (!mergedSpans.length) return false;
  const loT = Math.min(t0, t1), hiT = Math.max(t0, t1);
  let lo = 0, hi = mergedSpans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = mergedSpans[mid];
    if (hiT < span[0]) hi = mid - 1;
    else if (loT > span[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

function slicePointsInWindow(allPts, startMs, endMs) {
  if (!allPts.length) return [];
  let lo = 0, hi = allPts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (allPts[mid].ms < startMs) lo = mid + 1;
    else hi = mid;
  }
  const out = [];
  for (let i = lo; i < allPts.length && allPts[i].ms <= endMs; i++) out.push(allPts[i]);
  return out;
}

export function buildJourneyData(parsed, { year, startMonth = 1, endMonth = 12 } = {}) {
  const targetYear = year ?? parsed.years?.[0];
  let m0 = startMonth ? Math.min(12, Math.max(1, Number(startMonth))) : 1;
  let m1 = endMonth ? Math.min(12, Math.max(1, Number(endMonth))) : 12;
  if (m0 > m1) [m0, m1] = [m1, m0];
  const inRange = e => e.year === targetYear && e.month >= m0 && e.month <= m1;

  const acts = (parsed.activities || []).filter(inRange);
  const rawActsAll = parsed.allRawActivities || [];
  const rawActsInRange = rawActsAll.filter(inRange);
  const visitsInRange = (parsed.visits || []).filter(inRange);
  const pathSegsInRange = (parsed.pathSegments || [])
    .map(seg => seg.filter(inRange))
    .filter(seg => seg.length > 0);

  // Raw file & selected-year activity breakdown per rawType
  const activityTypeCounts = {};
  const fileActivityTypeCounts = {};
  let allActivityDistanceMeters = 0;
  let fileAllActivityDistanceMeters = 0;
  let stationaryCount = 0;
  let stationaryMeters = 0;
  let zeroDistanceCount = 0;
  for (const ra of rawActsAll) {
    fileAllActivityDistanceMeters += ra.distanceMeters;
    const fc = (fileActivityTypeCounts[ra.rawType] ||= { count: 0, distanceMeters: 0 });
    fc.count += 1;
    fc.distanceMeters += ra.distanceMeters;
  }
  for (const ra of rawActsInRange) {
    allActivityDistanceMeters += ra.distanceMeters;
    const yc = (activityTypeCounts[ra.rawType] ||= { count: 0, distanceMeters: 0 });
    yc.count += 1;
    yc.distanceMeters += ra.distanceMeters;
    if (ra.stationary) {
      stationaryCount += 1;
      stationaryMeters += ra.distanceMeters;
    } else if (ra.distanceMeters <= 0) {
      zeroDistanceCount += 1;
    }
  }
  const outOfYearCount = rawActsAll.length - rawActsInRange.length;

  const activityTotalKm = acts.reduce((sum, a) => sum + a.distanceKm, 0);
  const mergedSpans = mergeSpans(acts, 30_000);

  let rawTimelinePathKm = 0;
  let overlappingPathKm = 0;
  let uncoveredPathKm = 0;
  const allPathPts = [];
  const uncoveredRuns = [];

  for (const seg of pathSegsInRange) {
    for (const p of seg) allPathPts.push(p);
    let curRun = null;
    const flushRun = () => {
      // Only discard zero-distance segments; keep ALL short uncovered timelinePath segments (> 0 km)
      if (curRun && curRun.pts.length >= 2 && curRun.km > 0) {
        uncoveredRuns.push(curRun);
        uncoveredPathKm += curRun.km;
      }
      curRun = null;
    };
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1], b = seg[i];
      const d = haversine([a.lng, a.lat], [b.lng, b.lat]);
      rawTimelinePathKm += d;
      if (spanCoversEdge(mergedSpans, a.ms, b.ms)) {
        overlappingPathKm += d;
        flushRun();
      } else if (d > 0) {
        if (!curRun) curRun = { pts: [[a.lng, a.lat]], startMs: a.ms, endMs: b.ms, year: a.year, month: a.month, day: a.day, km: 0 };
        if (d >= 0.005 || i === seg.length - 1) curRun.pts.push([b.lng, b.lat]);
        curRun.endMs = Math.max(curRun.endMs, b.ms);
        curRun.km += d;
      }
    }
    flushRun();
  }

  allPathPts.sort((a, b) => a.ms - b.ms);

  // Build chronological segment list without per-day merging or dropping short segments.
  // Activity keeps its distanceMeters; overlapping timelinePath supplies polyline geometry without double-counting distance.
  const journeyLegs = [];
  for (const act of acts) {
    const strictMatched = slicePointsInWindow(allPathPts, act.startMs - 5_000, act.endMs + 5_000);
    const matched = strictMatched.length >= 2
      ? strictMatched
      : (act.inlinePts?.length >= 2 ? act.inlinePts : slicePointsInWindow(allPathPts, act.startMs - 45_000, act.endMs + 45_000));
    const coords = [];
    const pushCoord = (lng, lat) => {
      const prev = coords[coords.length - 1];
      if (!prev || haversine(prev, [lng, lat]) > 0.003) coords.push([lng, lat]);
    };
    if (act.startLL) pushCoord(act.startLL.lng, act.startLL.lat);
    for (const mp of matched) pushCoord(mp.lng, mp.lat);
    if (act.endLL) pushCoord(act.endLL.lng, act.endLL.lat);
    if (coords.length === 1) coords.push([...coords[0]]);
    if (coords.length >= 2 && act.distanceKm > 0) {
      journeyLegs.push({
        startMs: act.startMs,
        endMs: act.endMs,
        year: act.year,
        month: act.month,
        day: act.day,
        monthIndex: act.month - 1,
        km: act.distanceKm,
        distanceMeters: act.distanceMeters ?? Math.round(act.distanceKm * 1000),
        coords,
        mode: act.mode,
        rawType: act.rawType,
        hasRealPath: matched.length >= 2,
      });
    } else if (act.distanceKm > 0 && act.startLL && act.endLL) {
      journeyLegs.push({
        startMs: act.startMs,
        endMs: act.endMs,
        year: act.year,
        month: act.month,
        day: act.day,
        monthIndex: act.month - 1,
        km: act.distanceKm,
        distanceMeters: act.distanceMeters ?? Math.round(act.distanceKm * 1000),
        coords: [[act.startLL.lng, act.startLL.lat], [act.endLL.lng, act.endLL.lat]],
        mode: act.mode,
        rawType: act.rawType,
        hasRealPath: false,
      });
    }
  }
  for (const run of uncoveredRuns) {
    if (run.km <= 0 || run.pts.length < 2) continue;
    journeyLegs.push({
      startMs: run.startMs,
      endMs: run.endMs,
      year: run.year,
      month: run.month,
      day: run.day,
      monthIndex: run.month - 1,
      km: run.km,
      distanceMeters: Math.round(run.km * 1000),
      coords: run.pts,
      mode: run.km > 700 ? 'plane' : run.km < 2 ? 'walk' : 'car',
      rawType: 'TIMELINE_PATH',
      hasRealPath: true,
    });
  }
  journeyLegs.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  // Label pills use visit arrivals (radius 500m for deduplicating nearby names).
  // White stop dots ONLY include stays >= 30 minutes, clustered within 1.5 km radius.
  const pillRefClusters = [];
  const stopEvents = [];
  for (const v of visitsInRange) {
    let pCluster = pillRefClusters.find(c =>
      (v.name && c.name && v.name.toLowerCase() === c.name.toLowerCase() && haversine([c.lng, c.lat], [v.lng, v.lat]) < 1.5) ||
      haversine([c.lng, c.lat], [v.lng, v.lat]) <= 0.5
    );
    if (!pCluster) {
      pCluster = { lng: v.lng, lat: v.lat, name: v.name || '' };
      pillRefClusters.push(pCluster);
    } else if (v.name && !pCluster.name) {
      pCluster.name = v.name;
    }
    stopEvents.push({
      lng: pCluster.lng,
      lat: pCluster.lat,
      ms: v.ms,
      year: v.year,
      month: v.month,
      day: v.day,
      monthIndex: v.month - 1,
      name: v.name || pCluster.name || '',
      clusterRef: pCluster,
    });
  }
  for (const c of pillRefClusters) {
    if (!c.name) c.name = nearestRegionName(c.lng, c.lat);
  }
  for (const ev of stopEvents) {
    if (!ev.name && ev.clusterRef) ev.name = ev.clusterRef.name;
    delete ev.clusterRef;
  }
  stopEvents.sort((a, b) => a.ms - b.ms);

  // White dots: only visits with stay duration >= 30 minutes, clustered in 1.5 km radius
  const visitClusters = [];
  for (const v of visitsInRange) {
    const stayMs = Math.max(0, (v.endMs ?? v.ms) - v.ms);
    if (stayMs < MIN_VISIT_DOT_MS) continue;
    const vMonthIdx = Math.max(0, Math.min(11, (v.month || 1) - 1));
    let cluster = visitClusters.find(c =>
      haversine([c.lng, c.lat], [v.lng, v.lat]) <= VISIT_CLUSTER_KM
    );
    if (!cluster) {
      cluster = {
        lng: v.lng,
        lat: v.lat,
        firstMs: v.ms,
        firstMonthIndex: vMonthIdx,
        name: v.name || '',
      };
      visitClusters.push(cluster);
    } else {
      if (v.ms < cluster.firstMs) {
        cluster.firstMs = v.ms;
        cluster.firstMonthIndex = vMonthIdx;
      }
      if (v.name && !cluster.name) cluster.name = v.name;
    }
  }
  for (const c of visitClusters) {
    if (!c.name) c.name = nearestRegionName(c.lng, c.lat);
  }

  const uniqueCoords = visitClusters.map(c => ({
    lng: c.lng,
    lat: c.lat,
    name: c.name,
    firstMs: c.firstMs,
    monthIndex: c.firstMonthIndex,
  }));
  const segStats = parsed.segmentStats || {};

  const monthlyKm = new Array(12).fill(0);
  const monthlySegments = new Array(12).fill(0);
  for (const leg of journeyLegs) {
    const mIdx = Math.max(0, Math.min(11, leg.monthIndex ?? (leg.month ? leg.month - 1 : 0)));
    monthlyKm[mIdx] += leg.km || 0;
    monthlySegments[mIdx] += 1;
  }

  return {
    year: targetYear,
    startMonth: m0,
    endMonth: m1,
    legs: journeyLegs,
    stopEvents,
    uniquePlaces: uniqueCoords,
    uniquePlaceCount: uniqueCoords.length,
    uniqueCoords,
    audit: {
      totalSemanticSegments: segStats.totalSemanticSegments || 0,
      segmentCounts: {
        visit: segStats.withVisit || 0,
        activity: segStats.withActivity || 0,
        timelinePath: segStats.withTimelinePath || 0,
        empty: segStats.empty || 0,
      },
      rawTimelinePathPoints: segStats.rawTimelinePathPoints || 0,
      activityTypeCounts,
      fileActivityTypeCounts,
      allActivityDistanceMeters,
      fileAllActivityDistanceMeters,
      activityCount: acts.length,
      activityTotalKm,
      rawTimelinePathKm,
      overlappingPathKm,
      uncoveredPathKm,
      uncoveredLegCount: uncoveredRuns.length,
      keptSegmentCount: journeyLegs.length,
      dropped: {
        stationaryCount,
        stationaryMeters,
        zeroDistanceCount,
        outOfYearCount,
      },
      finalTotalKm: activityTotalKm + uncoveredPathKm,
      uniquePlaceCount: uniqueCoords.length,
      monthlyKm,
      monthlySegments,
    },
  };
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

  if (!filtered.length && !acts.length) {
    return { stops: [], pointsRead: 0, stopCount: 0, totalKm: 0, year: targetYear, startMonth: m0, endMonth: m1, journeyData: null };
  }

  const journeyData = buildJourneyData(parsed, { year: targetYear, startMonth: m0, endMonth: m1 });

  // 1) Remove GPS jitter (< 100 m) and cluster nearby stationary points for the editable 60-stop panel.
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

  // 4) Total distance uses full audit (every non-stationary activity + uncovered timelinePath).
  const totalKm = journeyData.audit.finalTotalKm > 0 ? journeyData.audit.finalTotalKm : pathKmSum;

  return {
    stops,
    pointsRead: filtered.length,
    stopCount: stops.length,
    totalKm: Math.round(totalKm * 10) / 10,
    year: targetYear,
    startMonth: m0,
    endMonth: m1,
    journeyData,
  };
}

export function formatTimelineAudit(audit, year) {
  if (!audit) return null;
  const sc = audit.segmentCounts || {};
  const fmtInt = n => Math.round(n || 0).toLocaleString('id-ID');
  const fmtKm = km => (km || 0) >= 100
    ? `${Math.round(km).toLocaleString('id-ID')} km`
    : `${(km || 0).toLocaleString('id-ID', { maximumFractionDigits: 1 })} km`;

  const typesSource = audit.activityTypeCounts && Object.keys(audit.activityTypeCounts).length
    ? audit.activityTypeCounts
    : (audit.fileActivityTypeCounts || {});
  const activityTypes = Object.entries(typesSource)
    .sort((a, b) => (b[1]?.count || 0) - (a[1]?.count || 0))
    .map(([type, info]) => ({
      type,
      count: info?.count || 0,
      km: (info?.distanceMeters || 0) / 1000,
    }));

  const dropped = audit.dropped || {};
  const lines = [
    `Audit Timeline ${year}:`,
    `• semanticSegments (berkas): ${fmtInt(audit.totalSemanticSegments)} (visit: ${fmtInt(sc.visit)}, activity: ${fmtInt(sc.activity)}, timelinePath: ${fmtInt(sc.timelinePath)})`,
    `• Jenis activity (${year}): ${activityTypes.map(a => `${a.type}: ${fmtInt(a.count)}`).join(', ') || '-'}`,
    `• Total distanceMeters semua activity (${year}): ${fmtInt(audit.allActivityDistanceMeters)} m (${fmtKm((audit.allActivityDistanceMeters || 0) / 1000)})`,
    `• Panjang timelinePath (${year}): ${fmtKm(audit.rawTimelinePathKm)} (tumpang tindih: ${fmtKm(audit.overlappingPathKm)}, tambahan unik: ${fmtKm(audit.uncoveredPathKm)})`,
    `• Segmen disimpan: ${fmtInt(audit.keptSegmentCount)} (${fmtInt(audit.activityCount)} activity + ${fmtInt(audit.uncoveredLegCount)} timelinePath)`,
    `• Dibuang: ${fmtInt(dropped.stationaryCount)} diam/STILL (${fmtKm((dropped.stationaryMeters || 0) / 1000)}), ${fmtInt(dropped.zeroDistanceCount)} berjarak 0, ${fmtInt(dropped.outOfYearCount)} luar periode`,
    `• Total akhir: ${fmtKm(audit.finalTotalKm)} · Tempat unik (≥30 mnt, radius 1,5 km): ${fmtInt(audit.uniquePlaceCount)}`,
  ];
  const monthlyKm = Array.isArray(audit.monthlyKm) && audit.monthlyKm.length === 12
    ? audit.monthlyKm
    : new Array(12).fill(0);
  const monthlySegments = Array.isArray(audit.monthlySegments) && audit.monthlySegments.length === 12
    ? audit.monthlySegments
    : new Array(12).fill(0);

  return {
    text: lines.join('\n'),
    activityTypes,
    monthlyKm,
    monthlySegments,
    lines,
  };
}

const LEGACY_MONTH_NAME_RE = /^(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)\s+\d{4}$/i;
const LEGACY_ID_DATE_RE = /^\d{1,2}\s+(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)\s+\d{4}$/;
const JOURNEY_TITLE_RE = /^Perjalanan(?:\s+Saya)?\s+\d{4}$/i;

// True when a saved project originated from an old stop-based Timeline import
// before segment-network data (`timelineData.legs`) existed.
export function isLegacyTimelineTrip(trip) {
  if (!trip) return false;
  if (trip.timelineData?.legs?.length) return false;
  if (trip.timelineData && !trip.timelineData.legs?.length) return true;
  const stops = Array.isArray(trip.stops) ? trip.stops : [];
  if (stops.length < 2) return false;
  const s = trip.settings || {};
  const hasMonthStopName = stops.some(st => LEGACY_MONTH_NAME_RE.test((st?.name || '').trim()));
  const datedCount = stops.filter(st => LEGACY_ID_DATE_RE.test((st?.date || '').trim())).length;
  const hasJourneyCue = s.videoStyle === 'journey' || JOURNEY_TITLE_RE.test((s.title || '').trim());
  if (/^Perjalanan\s+Saya\s+\d{4}$/i.test((s.title || '').trim()) && datedCount >= 1) return true;
  if (hasJourneyCue && (hasMonthStopName || datedCount >= 2)) return true;
  if (hasMonthStopName && datedCount >= 2) return true;
  return false;
}




