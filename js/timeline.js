/* The whole film is a pure function of time. buildTimeline() lays out the
   segments and cameras once; frameAt(tl, ms) returns everything a single frame
   needs: camera, trail reveal, vehicle, captions, cards. Nothing here touches
   the DOM or the map, so previewing, scrubbing and exporting are identical. */
import { clamp, easeInOut, easeOutCubic, lerp } from './util.js';
import { ASPECTS } from './model.js';
import { buildTrail, fitCoords, fromMerc, haversine, mercY, sampleTable, shortestDelta, trailPoint } from './geo.js';

const RAD = Math.PI / 180;
export const RECAP_CAM_LIMITS = { maxZoomPerSec: 0.08, maxPanFracPerSec: 0.015, maxPitch: 0, maxBearingPerSec: 0 };
export const CINEMATIC_CAM_LIMITS = { maxZoomPerSec: 0.25, maxPanFracPerSec: 0.06, maxPitch: 25, maxBearingPerSec: 22 };
const CAM_DT = 1 / 30; // 30 Hz deterministic camera simulation step

function camWorldPx(zoom) {
  return 512 * Math.pow(2, zoom);
}

function stepCamera(curr, target, dt, w, limits, tau = {}) {
  const kZ = 1 - Math.exp(-dt / (tau.zoom ?? 1.8));
  const kC = 1 - Math.exp(-dt / (tau.center ?? 1.6));
  const kA = 1 - Math.exp(-dt / (tau.angle ?? 1.8));

  const rawDz = (target.zoom - curr.zoom) * kZ;
  const maxDz = limits.maxZoomPerSec * dt;
  const zoom = curr.zoom + clamp(rawDz, -maxDz, maxDz);

  const world = camWorldPx(curr.zoom);
  const dx = shortestDelta(curr.center[0], target.center[0]) / 360 * world;
  const dy = (mercY(target.center[1]) - mercY(curr.center[1])) * world;
  let stepX = dx * kC;
  let stepY = dy * kC;
  const dist = Math.hypot(stepX, stepY);
  const maxPx = limits.maxPanFracPerSec * w * dt;
  if (dist > maxPx && dist > 1e-9) {
    const scale = maxPx / dist;
    stepX *= scale;
    stepY *= scale;
  }
  const newLng = curr.center[0] + (stepX / world) * 360;
  const newLat = fromMerc(0, clamp(mercY(curr.center[1]) + stepY / world, 0.001, 0.999))[1];

  const maxPitch = limits.maxPitch ?? 25;
  const pitch = maxPitch === 0 ? 0 : clamp(lerp(curr.pitch, clamp(target.pitch, 0, maxPitch), kA), 0, maxPitch);
  const maxDb = (limits.maxBearingPerSec ?? 22) * dt;
  const bearing = maxDb === 0 ? 0 : curr.bearing + clamp(shortestDelta(curr.bearing, target.bearing) * kA, -maxDb, maxDb);
  const elevation = lerp(curr.elevation || 0, target.elevation || 0, kA);

  return { center: [newLng, newLat], zoom, pitch, bearing, elevation };
}

function sampleCamTrack(track, dt, ms) {
  if (!track.length) return { center: [0, 0], zoom: 2, pitch: 0, bearing: 0, elevation: 0 };
  const idx = clamp(ms / (dt * 1000), 0, track.length - 1);
  const i0 = Math.floor(idx), i1 = Math.min(track.length - 1, i0 + 1), f = idx - i0;
  const a = track[i0], b = track[i1];
  if (i0 === i1 || f < 1e-6) return a;
  return {
    center: [a.center[0] + shortestDelta(a.center[0], b.center[0]) * f, lerp(a.center[1], b.center[1], f)],
    zoom: lerp(a.zoom, b.zoom, f),
    pitch: lerp(a.pitch, b.pitch, f),
    bearing: a.bearing + shortestDelta(a.bearing, b.bearing) * f,
    elevation: lerp(a.elevation || 0, b.elevation || 0, f),
  };
}

function bboxAdd(box, pt) {
  if (!pt) return;
  if (pt[0] < box.minX) box.minX = pt[0];
  if (pt[0] > box.maxX) box.maxX = pt[0];
  if (pt[1] < box.minY) box.minY = pt[1];
  if (pt[1] > box.maxY) box.maxY = pt[1];
}

function bboxCorners(box) {
  return [[box.minX, box.minY], [box.maxX, box.maxY]];
}
export const RECAP_MONTH_COLORS = [
  '#FF5C8A', // Jan
  '#4ADE80', // Feb
  '#A78BFA', // Mar
  '#FACC15', // Apr
  '#38BDF8', // Mei
  '#F87171', // Jun
  '#2DD4BF', // Jul
  '#E879F9', // Agu
  '#A3E635', // Sep
  '#818CF8', // Okt
  '#FB923C', // Nov
  '#22D3EE', // Des
];
export const RECAP_MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export const RECAP_MONTH_FULL = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const MONTH_MAP = {
  januari: 1, jan: 1, january: 1,
  februari: 2, feb: 2, february: 2,
  maret: 3, mar: 3, march: 3,
  april: 4, apr: 4,
  mei: 5, may: 5,
  juni: 6, jun: 6, june: 6,
  juli: 7, jul: 7, july: 7,
  agustus: 8, agu: 8, ags: 8, aug: 8, august: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10, oct: 10, october: 10,
  november: 11, nov: 11,
  desember: 12, des: 12, dec: 12, december: 12,
};

// Extract month & year from a stop's `date` (preferred) or `name` (e.g. Timeline stops named "Januari 2026").
export function parseStopMonth(stop) {
  const fields = [stop?.date, stop?.name];
  for (const raw of fields) {
    const s = String(raw ?? '').trim();
    if (!s) continue;
    // ISO date: 2026-03-14 or 2026-03
    const iso = s.match(/\b((?:19|20)\d{2})-(\d{1,2})(?:-\d{1,2})?\b/);
    if (iso) {
      const year = Number(iso[1]), month = Number(iso[2]);
      if (month >= 1 && month <= 12) {
        return { key: `${year}-${String(month).padStart(2, '0')}`, year, month, label: `${RECAP_MONTH_FULL[month - 1]} ${year}` };
      }
    }
    // Named month (Indonesian or English), optional year
    const named = s.match(/\b(januari|january|jan|februari|february|feb|maret|march|mar|april|apr|mei|may|juni|june|jun|juli|july|jul|agustus|august|agu|ags|aug|september|sept|sep|oktober|october|okt|oct|november|nov|desember|december|des|dec)\b\.?(?:\s+((?:19|20)\d{2}))?/i);
    if (named) {
      const month = MONTH_MAP[named[1].toLowerCase()];
      if (month) {
        const year = named[2] ? Number(named[2]) : null;
        const key = year ? `${year}-${String(month).padStart(2, '0')}` : `m-${String(month).padStart(2, '0')}`;
        const label = year ? `${RECAP_MONTH_FULL[month - 1]} ${year}` : RECAP_MONTH_FULL[month - 1];
        return { key, year, month, label };
      }
    }
  }
  return null;
}

function buildMonthlyBuckets(stops, legs, fallbackLabel = 'Perjalanan') {
  const raw = stops.map(s => parseStopMonth(s));
  for (let i = 1; i < raw.length; i++) if (!raw[i] && raw[i - 1]) raw[i] = raw[i - 1];
  for (let i = raw.length - 2; i >= 0; i--) if (!raw[i] && raw[i + 1]) raw[i] = raw[i + 1];
  const fallback = { key: 'all', year: null, month: null, label: fallbackLabel };
  const resolved = raw.map(m => m || fallback);

  const months = [];
  const byKey = new Map();
  const getIdx = m => {
    let idx = byKey.get(m.key);
    if (idx === undefined) {
      idx = months.length;
      byKey.set(m.key, idx);
      months.push({ key: m.key, year: m.year, month: m.month, label: m.label, km: 0, legCount: 0 });
    }
    return idx;
  };
  const stopMonth = resolved.map(getIdx);
  const legMonth = [];
  const monthKmBefore = [];
  for (let i = 0; i < legs.length; i++) {
    const idx = stopMonth[i + 1] ?? stopMonth[i] ?? 0;
    legMonth.push(idx);
    monthKmBefore.push(months[idx].km);
    months[idx].km += legs[i].km;
    months[idx].legCount += 1;
  }
  return { months, stopMonth, legMonth, monthKmBefore };
}

// Rekap Bulanan: fixed full-network framing with slow continuous zoom-out (1.12x → 1.0x),
// fixed 12-month Jan–Des palette, uniform distance progression, min 1s per active month,
// and 2.5s closing scene holding the final frame for 1s.
function buildRecapTimeline({ stops, legs, settings, visited = [] }) {
  const [w, h] = ASPECTS[settings.aspect];
  const trail = buildTrail(legs);
  const padClose = { l: w * 0.10, r: w * 0.10, t: h * 0.10, b: h * 0.10 };
  const padActive = { l: w * 0.15, r: w * 0.15, t: h * 0.15, b: h * 0.15 };
  const all = fitCoords(trail.coords, w, h, padClose);
  const closingZoom = clamp(all.zoom, 0.8, 11.2);
  const overview = { center: all.center, zoom: closingZoom, pitch: 0, bearing: 0, elevation: 0 };
  const closing = { ...overview };

  // Resolve calendar month (0..11) and year per stop
  const parsed = stops.map(s => parseStopMonth(s));
  for (let i = 1; i < parsed.length; i++) if (!parsed[i] && parsed[i - 1]) parsed[i] = parsed[i - 1];
  for (let i = parsed.length - 2; i >= 0; i--) if (!parsed[i] && parsed[i + 1]) parsed[i] = parsed[i + 1];

  const yearCounts = new Map();
  for (const p of parsed) if (p?.year) yearCounts.set(p.year, (yearCounts.get(p.year) || 0) + 1);
  let detectedYear = null, bestCount = 0;
  for (const [y, c] of yearCounts) if (c > bestCount) { bestCount = c; detectedYear = y; }
  if (!detectedYear) {
    const titleYear = String(settings.title || '').match(/\b((?:19|20)\d{2})\b/);
    if (titleYear) detectedYear = Number(titleYear[1]);
  }

  // Always build 12 calendar month buckets (Jan..Des)
  const recapMonths = Array.from({ length: 12 }, (_, idx) => ({
    index: idx,
    month: idx + 1,
    abbr: RECAP_MONTH_ABBR[idx],
    name: RECAP_MONTH_FULL[idx],
    label: detectedYear ? `${RECAP_MONTH_FULL[idx]} ${detectedYear}` : RECAP_MONTH_FULL[idx],
    color: RECAP_MONTH_COLORS[idx],
    km: 0,
    tripCount: 0,
    legs: [],
    startMs: 0,
    endMs: 0,
    cumKmBefore: 0,
  }));

  const stopCal = parsed.map(p => (p?.month ? p.month - 1 : 0));
  const before = [0];
  legs.forEach((leg, i) => {
    before.push(before[before.length - 1] + leg.km);
    const mIdx = stopCal[i + 1] ?? stopCal[i] ?? 0;
    const m = recapMonths[mIdx];
    const startDist = m.km;
    const endDist = startDist + leg.km;
    m.km = endDist;
    m.tripCount += 1;
    const tlLeg = trail.legs[i];
    const rawCoords = leg.coords || [];
    const coords = [];
    const segLen = [];
    if (rawCoords.length) {
      let acc = 0;
      let prevLng = rawCoords[0][0];
      for (let k = 0; k < rawCoords.length; k++) {
        const lng = k === 0 ? prevLng : prevLng + shortestDelta(prevLng, rawCoords[k][0]);
        const pt = [lng, rawCoords[k][1]];
        if (k > 0) acc += haversine(coords[k - 1], pt);
        coords.push(pt);
        segLen.push(acc);
        prevLng = lng;
      }
    }
    m.legs.push({
      legIndex: i,
      coords,
      f0: tlLeg?.f0 ?? 0,
      f1: tlLeg?.f1 ?? 1,
      km: leg.km,
      startDist,
      endDist,
      segLen,
    });
  });

  // Cumulative km before each calendar month
  let running = 0;
  for (const m of recapMonths) {
    m.cumKmBefore = running;
    running += m.km;
  }

  // Time allocation: exact duration (10..300s), closing = last 2.5s (capped safely for very short clips).
  const targetSec = Number.isFinite(settings.duration) ? clamp(Math.round(settings.duration), 10, 300) : 45;
  const totalMs = targetSec * 1000;
  const closingMs = Math.min(2500, totalMs * 0.25);
  const activeMs = Math.max(1000, totalMs - closingMs);

  const activeIndices = [];
  let firstActive = -1, lastActive = -1;
  for (let i = 0; i < 12; i++) {
    if (recapMonths[i].km > 0 || recapMonths[i].tripCount > 0) {
      activeIndices.push(i);
      if (firstActive < 0) firstActive = i;
      lastActive = i;
    }
  }
  if (!activeIndices.length) {
    activeIndices.push(0);
    firstActive = 0;
    lastActive = 0;
  }

  // Empty months are skipped quickly (tiny sweep for empty months inside the active span so the bar fills cleanly)
  const emptyCount = 12 - activeIndices.length;
  const maxEmptyBudget = Math.min(emptyCount * 45, activeMs * 0.05);
  const perEmptyMs = emptyCount > 0 ? maxEmptyBudget / emptyCount : 0;
  const drawBudget = activeMs - perEmptyMs * emptyCount;

  const totalKm = Math.max(0.0001, before[before.length - 1]);
  const durs = new Array(12).fill(perEmptyMs);
  const minActiveFloor = 1000;
  if (activeIndices.length * minActiveFloor >= drawBudget) {
    // Tight budget (e.g. 12 months in 10s): preserve minimum floor evenly weighted by distance
    const base = drawBudget * 0.5 / activeIndices.length;
    const rem = drawBudget * 0.5;
    for (const i of activeIndices) durs[i] = base + rem * (recapMonths[i].km / totalKm);
  } else {
    const surplus = drawBudget - activeIndices.length * minActiveFloor;
    for (const i of activeIndices) durs[i] = minActiveFloor + surplus * (recapMonths[i].km / totalKm);
  }

  let cur = 0;
  for (let i = 0; i < 12; i++) {
    recapMonths[i].startMs = cur;
    recapMonths[i].endMs = i === 11 ? activeMs : cur + durs[i];
    cur = recapMonths[i].endMs;
  }

  // Compatible segs/places/captions/reachedAt for scrubber & utilities
  const segs = [];
  const captions = [];
  const places = [];
  const reachedAt = new Array(stops.length).fill(0);
  for (let i = 0; i < 12; i++) {
    const m = recapMonths[i];
    if (m.endMs - m.startMs > 0.1) {
      segs.push({ type: 'travel', start: m.startMs, end: m.endMs, monthIndex: i, leg: m.legs[0]?.legIndex ?? 0 });
    }
    for (const l of m.legs) {
      const mSpan = m.endMs - m.startMs;
      const mKm = Math.max(0.0001, m.km);
      const lStart = m.startMs + (l.startDist / mKm) * mSpan;
      const lEnd = m.startMs + (l.endDist / mKm) * mSpan;
      reachedAt[l.legIndex + 1] = lEnd;
      captions.push({ leg: l.legIndex, start: lStart, end: lEnd });
      places.push({ stop: l.legIndex, start: lStart, end: lEnd });
    }
  }
  if (!places.length) places.push({ stop: 0, start: 0, end: activeMs });
  else places.push({ stop: stops.length - 1, start: activeMs - 10, end: activeMs });
  segs.push({ type: 'end', start: activeMs, end: totalMs });

  const periodLabel = firstActive === lastActive
    ? (detectedYear ? `${RECAP_MONTH_FULL[firstActive]} ${detectedYear}` : RECAP_MONTH_FULL[firstActive])
    : (detectedYear ? `${RECAP_MONTH_FULL[firstActive]} - ${RECAP_MONTH_FULL[lastActive]} ${detectedYear}` : `${RECAP_MONTH_FULL[firstActive]} - ${RECAP_MONTH_FULL[lastActive]}`);

  const monthsSummary = recapMonths
    .filter(m => m.km > 0)
    .map(m => ({ key: `${detectedYear || 'y'}-${String(m.month).padStart(2, '0')}`, year: detectedYear, month: m.month, label: m.label, km: m.km, legCount: m.tripCount }));

  // Build deterministic cumulative-bbox camera track:
  // - Follows cumulative bounds from Jan up to current active month + 15% margin
  // - Center tracks the cumulative bbox midpoint (NOT the motorcycle icon)
  // - Closing frame is full-year network + 10% margin
  // - Hard speed caps: max 0.08 zoom levels/s, max 1.5% screen width/s, exponential damping
  const maxReachableDz = RECAP_CAM_LIMITS.maxZoomPerSec * (totalMs * 0.8 / 1000);
  const maxStartZoom = clamp(closingZoom + Math.max(0.35, maxReachableDz), 0.8, 10.6);

  // Precompute cumulative bounding box after each completed month
  const firstBox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const firstMo = recapMonths[firstActive];
  for (const l of firstMo.legs) for (const pt of l.coords) bboxAdd(firstBox, pt);
  if (!Number.isFinite(firstBox.minX) && stops.length) bboxAdd(firstBox, [stops[0].lng, stops[0].lat]);
  const firstFit = fitCoords(bboxCorners(firstBox), w, h, padActive);
  const opening = {
    center: firstFit.center,
    zoom: clamp(firstFit.zoom, closingZoom, maxStartZoom),
    pitch: 0,
    bearing: 0,
    elevation: 0,
  };

  // Precompute per-month full cumulative boxes for fast lookup
  const monthCumBox = [];
  const runBox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (let i = 0; i < 12; i++) {
    for (const l of recapMonths[i].legs) for (const pt of l.coords) bboxAdd(runBox, pt);
    monthCumBox.push(Number.isFinite(runBox.minX) ? { ...runBox } : null);
  }

  const targetAt = ms => {
    if (ms >= activeMs) return closing;
    let mIdx = 0;
    for (let i = 0; i < 12; i++) {
      if (ms < recapMonths[i].endMs) { mIdx = i; break; }
      mIdx = i;
    }
    const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    if (mIdx > 0 && monthCumBox[mIdx - 1]) Object.assign(box, monthCumBox[mIdx - 1]);
    const m = recapMonths[mIdx];
    const mSpan = Math.max(0.001, m.endMs - m.startMs);
    const uMonth = clamp((ms - m.startMs) / mSpan, 0, 1);
    if (m.km > 0) {
      const targetDist = m.km * uMonth;
      for (const l of m.legs) {
        if (targetDist >= l.endDist) {
          for (const pt of l.coords) bboxAdd(box, pt);
        } else if (targetDist > l.startDist) {
          const uLeg = clamp((targetDist - l.startDist) / Math.max(1e-6, l.km), 0, 1);
          const sliced = sliceLegCoords(l, uLeg);
          for (const pt of sliced.coords) bboxAdd(box, pt);
        }
      }
    }
    if (!Number.isFinite(box.minX)) return opening;
    const f = fitCoords(bboxCorners(box), w, h, padActive);
    return {
      center: f.center,
      zoom: clamp(f.zoom, closingZoom, maxStartZoom),
      pitch: 0,
      bearing: 0,
      elevation: 0,
    };
  };

  const stepCount = Math.max(2, Math.ceil(totalMs / (CAM_DT * 1000)) + 1);
  const camTrack = [opening];
  let currCam = opening;
  for (let i = 1; i < stepCount; i++) {
    const ms = Math.min(totalMs, i * CAM_DT * 1000);
    const tgt = targetAt(ms);
    currCam = stepCamera(currCam, tgt, CAM_DT, w, RECAP_CAM_LIMITS, { zoom: 2.2, center: 2.0, angle: 1.0 });
    camTrack.push(currCam);
  }

  return {
    total: totalMs,
    closingMs,
    activeMs,
    segs,
    captions,
    places,
    reachedAt,
    trail,
    legs,
    stops,
    overview,
    opening,
    closing,
    wraps: false,
    cruise: [],
    globe: false,
    size: [w, h],
    km: before,
    countries: visited.map(c => ({ ...c, at: reachedAt[c.stop] })),
    stats: true,
    titled: false,
    videoStyle: 'recap',
    months: monthsSummary,
    recapMonths,
    recapCam: { center: all.center, startZoom: opening.zoom, endZoom: closing.zoom },
    camTrack,
    camDt: CAM_DT,
    recapYear: detectedYear,
    recapPeriod: periodLabel,
    recapFirstActive: firstActive,
    recapLastActive: lastActive,
  };
}

// Interpolate along a leg's polyline coordinates at fraction u (0..1) by arc distance.
function sliceLegCoords(leg, u) {
  const pts = leg.coords;
  if (!pts || pts.length < 2 || u <= 0) return { coords: [], head: pts?.[0] || null };
  if (u >= 1) return { coords: pts, head: pts[pts.length - 1] };
  const segLen = leg.segLen;
  const total = segLen && segLen.length === pts.length ? segLen[segLen.length - 1] : 0;
  if (!total) {
    const idx = Math.max(1, Math.min(pts.length - 1, Math.floor(u * (pts.length - 1))));
    return { coords: pts.slice(0, idx + 1), head: pts[idx] };
  }
  const target = u * total;
  let lo = 0, hi = segLen.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segLen[mid + 1] < target) lo = mid + 1; else hi = mid;
  }
  const span = Math.max(1e-9, segLen[lo + 1] - segLen[lo]);
  const f = clamp((target - segLen[lo]) / span, 0, 1);
  const a = pts[lo], b = pts[lo + 1];
  const head = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const out = pts.slice(0, lo + 1);
  out.push(head);
  return { coords: out, head };
}

function recapFrameAt(tl, ms) {
  const t = clamp(ms, 0, tl.total);
  const cam = sampleCamTrack(tl.camTrack, tl.camDt, t);
  const closingStart = tl.activeMs;
  const isClosing = t >= closingStart;
  const closingProgress = isClosing ? clamp((t - closingStart) / Math.max(1, tl.closingMs), 0, 1) : 0;
  const closingFadeOut = isClosing ? clamp(1 - (t - closingStart) / 420, 0, 1) : 1;
  const closingFadeIn = isClosing ? clamp((t - closingStart) / 420, 0, 1) : 0;

  // Determine current calendar month index
  let mIdx = 0;
  if (isClosing) {
    mIdx = tl.recapLastActive;
  } else {
    for (let i = 0; i < 12; i++) {
      if (t < tl.recapMonths[i].endMs) { mIdx = i; break; }
      mIdx = i;
    }
  }

  const stripProgress = new Array(12).fill(0);
  const drawnSegments = [];
  let headPoint = null;
  let activeMonthKm = 0;
  let cumulativeKm = 0;
  let reveal = 0;

  for (let i = 0; i < 12; i++) {
    const m = tl.recapMonths[i];
    if (isClosing || t >= m.endMs) {
      stripProgress[i] = 1;
      for (const l of m.legs) {
        drawnSegments.push({ monthIndex: i, color: m.color, coords: l.coords, active: false });
        if (l.coords?.length) headPoint = l.coords[l.coords.length - 1];
        reveal = Math.max(reveal, l.f1);
      }
      cumulativeKm += m.km;
      if (i === mIdx) activeMonthKm = m.km;
    } else if (i === mIdx) {
      const mSpan = Math.max(0.001, m.endMs - m.startMs);
      const uMonth = clamp((t - m.startMs) / mSpan, 0, 1);
      stripProgress[i] = uMonth;
      if (m.km > 0) {
        const targetDist = m.km * uMonth;
        activeMonthKm = targetDist;
        cumulativeKm += targetDist;
        for (const l of m.legs) {
          if (targetDist >= l.endDist) {
            drawnSegments.push({ monthIndex: i, color: m.color, coords: l.coords, active: true });
            if (l.coords?.length) headPoint = l.coords[l.coords.length - 1];
            reveal = Math.max(reveal, l.f1);
          } else if (targetDist > l.startDist) {
            const uLeg = clamp((targetDist - l.startDist) / Math.max(1e-6, l.km), 0, 1);
            const sliced = sliceLegCoords(l, uLeg);
            if (sliced.coords.length >= 2) drawnSegments.push({ monthIndex: i, color: m.color, coords: sliced.coords, active: true });
            if (sliced.head) headPoint = sliced.head;
            reveal = Math.max(reveal, lerp(l.f0, l.f1, uLeg));
          }
        }
      }
    }
  }

  // Fallback head point when month 0 just started
  if (!headPoint && tl.stops?.length) headPoint = [tl.stops[0].lng, tl.stops[0].lat];
  if (isClosing) {
    cumulativeKm = tl.km[tl.km.length - 1] || 0;
    reveal = 1;
  }

  const m = tl.recapMonths[mIdx];
  let reached = 1;
  while (reached < tl.reachedAt.length && t >= tl.reachedAt[reached]) reached++;

  return {
    t,
    seg: isClosing ? 'end' : 'travel',
    cam,
    reached,
    pop: () => 1,
    reveal,
    km: cumulativeKm,
    vehicle: null,
    pulse: null,
    title: null,
    note: null,
    photos: null,
    stats: isClosing ? { a: closingFadeIn, k: 1 } : null,
    credit: 0,
    lit: [],
    month: { index: mIdx, key: `${tl.recapYear || 'y'}-${String(m.month).padStart(2, '0')}`, label: m.label, km: activeMonthKm, totalKm: m.km, cumulative: cumulativeKm },
    recap: {
      monthIndex: mIdx,
      monthLabel: m.label,
      monthColor: m.color,
      monthKm: activeMonthKm,
      cumulativeKm,
      tripCount: tl.legs.length,
      periodLabel: tl.recapPeriod,
      stripProgress,
      isClosing,
      closingProgress,
      closingFadeOut,
      closingFadeIn,
      headPoint,
      drawnSegments,
    },
  };
}

// Camera move duration helper: takes longer the more it zooms, turns and travels
function moveMs(a, b, base, p, max = 2600) {
  const world = 512 * Math.pow(2, Math.min(a.zoom, b.zoom));
  const px = Math.hypot(shortestDelta(a.center[0], b.center[0]) / 360, mercY(a.center[1]) - mercY(b.center[1])) * world;
  return clamp((base + 260 * Math.abs(a.zoom - b.zoom) + 5 * Math.abs(shortestDelta(a.bearing, b.bearing)) + 0.5 * px) / p, 320, max);
}

// reading time for a note: barely scaled by pace, so fast cuts stay legible
const readMs = (stop, p) => {
  const n = stop.note.trim().length;
  return n ? clamp(900 + n * 55, 1500, 5200) / Math.sqrt(p) : 0;
};

export function buildTimeline({ stops, legs, settings, visited = [], elev = [] }) {
  if (settings.videoStyle === 'recap') return buildRecapTimeline({ stops, legs, settings, visited, elev });
  const [w, h] = ASPECTS[settings.aspect], { camera, globe } = settings;
  // long itineraries move along, so a ten-leg trip is not three times the film
  const p = settings.pace / clamp(Math.sqrt(6 / legs.length), 0.6, 1);
  const pad = { l: w * 0.11, r: w * 0.11, t: h * 0.13, b: h * 0.2 };
  const trail = buildTrail(legs);

  // zoom at which the whole planet fills most of the frame
  const planetZoom = lat => Math.log2(2 * Math.PI * Math.cos(lat * RAD) * Math.min(w, h) * 0.5 / 512);
  const fit = (coords, max) => {
    const f = fitCoords(coords, w, h, pad);
    let zoom = Math.min(f.zoom, max);
    if (globe) zoom = Math.max(zoom, planetZoom(f.center[1]));
    return { center: f.center, zoom: Math.max(zoom, 0.6), wide: f.spanLng > 100 };
  };
  const all = fit(trail.coords, 9);
  const overview = { center: all.center, zoom: all.zoom, pitch: 0, bearing: 0, elevation: 0 };
  // a route that wraps the planet has no single good view of it, so the globe
  // turns to face whatever matters: the start, the traveller, the finish
  const wraps = globe && all.wide;
  const facing = f => {
    if (!wraps) return overview;
    const [lng, lat] = trailPoint(trail, f), tilt = clamp(lat * 0.6, -28, 28);
    return { ...overview, center: [lng, tilt], zoom: planetZoom(tilt) };
  };
  const opening = facing(0), closing = facing(1);
  const ground = (i, u) => lerp(elev[i] || 0, elev[i + 1] || 0, u);

  // per-leg framing; `cam(u, wave)` is the target camera at eased progress u
  const cruise = legs.map((leg, i) => {
    const { f0, f1, chase } = trail.legs[i], span = f1 - f0;
    const base = clamp(fit(legCoords(trail, i), 10.6).zoom + 0.08, 1.2, 10.6);
    const long = leg.km > 1500;
    if (camera === 'overview') return { cam: u => facing(f0 + span * u), stop: facing(f1) };
    if (camera === 'chase') {
      const zoom = clamp(base + (long ? 0.9 : 1.25), 2.4, 12.2);
      const pitch = Math.min(CINEMATIC_CAM_LIMITS.maxPitch, (long ? 22 : 25) * (globe && zoom < 4.5 ? 0.65 : 1));
      const cam = (u, wave) => ({ center: trailPoint(trail, f0 + span * Math.min(1, u + 0.03 * wave)), zoom: zoom - (long ? 0.35 : 0.2) * wave, pitch, bearing: sampleTable(chase, u), elevation: ground(i, u) });
      return { cam, stop: { ...cam(1, 0), zoom: zoom + 0.15, pitch: Math.max(0, pitch - 4) } };
    }
    const tilt = camera === 'tilt', p0 = tilt ? 20 : 0, p1 = tilt ? 25 : 6;
    const cam = (u, wave) => ({ center: trailPoint(trail, f0 + span * (u + 0.12 * wave)), zoom: base - 0.25 * wave, pitch: Math.min(CINEMATIC_CAM_LIMITS.maxPitch, lerp(p0, p1, wave)), bearing: 0, elevation: ground(i, u) });
    return { cam, stop: { ...cam(1, 0), zoom: base + 0.25 } };
  });

  const segs = [], captions = [], places = [], reachedAt = [];
  let t = 0;
  const add = (type, dur, data) => { const s = { type, start: t, end: t + dur, ...data }; segs.push(s); t += dur; return s; };

  // At a stop the camera keeps leaning in, very slowly, so nothing freezes.
  // Returns where it ends up.
  const hold = (i, from) => {
    const stop = stops[i], read = readMs(stop, p), n = stop.photos.length, cam = { from, start: t, to: from };
    if (n) {
      const each = clamp((n > 3 ? 1600 : 2000) / p, 1200, 2700);
      for (let k = 0; k < n; k++) add('photo', each + (k === n - 1 ? read : 0), { cam, stop: i, k, n, start0: t });
      segs.slice(-n).forEach(s => { s.start0 = segs[segs.length - n].start; s.end0 = t; });
    } else if (read) add('note', read, { cam, stop: i });
    else add('dwell', clamp(800 / p, 420, 1300), { cam, stop: i });
    cam.end = t;
    if (camera !== 'overview') cam.to = { ...from, zoom: from.zoom + Math.min(0.2, (t - cam.start) * 5e-5) };
    return cam.to;
  };

  const titled = !!(settings.title.trim() || settings.subtitle.trim());
  add('intro', titled ? clamp(2700 / Math.min(p, 1.25), 2100, 3800) : 700, { titled });

  // settle on the first stop, then leg by leg
  const first = { ...cruise[0].cam(0, 0) };
  first.zoom += camera === 'overview' ? 0 : 0.55;
  reachedAt[0] = t;
  let at = t, prev = first;
  add('move', moveMs(opening, first, 700, p), { a: opening, b: first });
  prev = hold(0, first);
  places.push({ stop: 0, start: at + 250, end: t });

  legs.forEach((leg, i) => {
    const c = cruise[i], a = c.cam(0, 0), b = c.cam(1, 0);
    at = t;
    add('move', moveMs(prev, a, 420, p), { a: prev, b: a, leg: i });
    // Damped power curve keeps longer legs noticeably longer without letting one leg monopolize the film
    const travel = clamp(2200 + Math.pow(Math.min(Math.max(leg.km, 0), 8000), 0.65) * 14, 2200, 6200) / p * (camera === 'chase' ? 1.3 : 1);
    add('travel', travel, { leg: i });
    captions.push({ leg: i, start: at, end: t });
    reachedAt[i + 1] = at = t;
    add('arrival', clamp(760 / p, 460, 1000), { a: b, b: c.stop, leg: i });
    prev = hold(i + 1, c.stop);
    places.push({ stop: i + 1, start: at + 60, end: t });
  });

  add('pullback', moveMs(prev, closing, 1300, p, 3400), { a: prev, b: closing });
  add('end', settings.stats ? clamp(4300 / Math.sqrt(p), 3600, 5200) : 1300, {});

  // Scale all segments proportionally so total runtime matches target duration exactly (including intro & closing cards).
  const targetSec = Number.isFinite(settings.duration) ? clamp(Math.round(settings.duration), 10, 300) : 45;
  const targetMs = targetSec * 1000;
  if (t > 0 && Math.abs(t - targetMs) > 0.01) {
    const k = targetMs / t;
    const seenCams = new Set();
    let cur = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const dur = (s.end - s.start) * k;
      s.start = cur;
      s.end = i === segs.length - 1 ? targetMs : cur + dur;
      cur = s.end;
      if (s.start0 !== undefined) s.start0 *= k;
      if (s.end0 !== undefined) s.end0 *= k;
      if (s.cam && !seenCams.has(s.cam)) {
        seenCams.add(s.cam);
        s.cam.start *= k;
        s.cam.end *= k;
      }
    }
    for (let i = 0; i < reachedAt.length; i++) reachedAt[i] *= k;
    for (const c of captions) { c.start *= k; c.end *= k; }
    for (const pl of places) { pl.start *= k; pl.end *= k; }
    t = targetMs;
  }

  // Build deterministic heavily-damped continuous camera track:
  // - Follows a continuously smoothed route head (no abrupt per-leg reframing)
  // - Heavy exponential damping so the camera floats instead of chasing
  // - Hard caps: max 0.25 zoom levels/s, max 6% screen width/s, max 25 deg pitch
  const before = [0];
  legs.forEach(l => before.push(before[before.length - 1] + l.km));
  const { months, stopMonth, legMonth, monthKmBefore } = buildMonthlyBuckets(stops, legs, settings.title?.trim() || 'Perjalanan');

  const routeHeadAt = ms => {
    let reached = 0;
    while (reached < reachedAt.length && ms >= reachedAt[reached]) reached++;
    let reveal = reached > 1 ? trail.legs[reached - 2].f1 : 0;
    const seg = segs.find(s => ms < s.end) || segs[segs.length - 1];
    const lt = clamp((ms - seg.start) / Math.max(1e-3, seg.end - seg.start), 0, 1);
    if (seg.type === 'travel') {
      const { f0, f1 } = trail.legs[seg.leg];
      reveal = f0 + (f1 - f0) * easeInOut(lt);
    }
    return { seg, lt, reveal, reached, head: trailPoint(trail, reveal) };
  };

  let smoothHead = trailPoint(trail, 0);
  const stepCount = Math.max(2, Math.ceil(t / (CAM_DT * 1000)) + 1);
  const camTrack = [{ ...opening, pitch: clamp(opening.pitch, 0, CINEMATIC_CAM_LIMITS.maxPitch) }];
  let currCam = camTrack[0];
  const kHead = 1 - Math.exp(-CAM_DT / 1.4);

  for (let i = 1; i < stepCount; i++) {
    const ms = Math.min(t, i * CAM_DT * 1000);
    const { seg, lt, reveal, head } = routeHeadAt(ms);
    smoothHead = [
      smoothHead[0] + shortestDelta(smoothHead[0], head[0]) * kHead,
      lerp(smoothHead[1], head[1], kHead),
    ];

    let target;
    if (seg.type === 'intro') {
      target = opening;
    } else if (seg.type === 'pullback' || seg.type === 'end') {
      target = closing;
    } else if (camera === 'overview') {
      target = facing(reveal);
    } else {
      const legIdx = seg.leg !== undefined ? seg.leg : Math.max(0, Math.min(legs.length - 1, seg.stop ? seg.stop - 1 : 0));
      const c = cruise[legIdx];
      const u = seg.type === 'travel' ? easeInOut(lt) : (seg.type === 'move' ? 0 : 1);
      const wave = seg.type === 'travel' ? Math.sin(Math.PI * lt) : 0;
      const sample = c.cam(u, wave);
      target = {
        center: smoothHead,
        zoom: sample.zoom,
        pitch: clamp(sample.pitch, 0, CINEMATIC_CAM_LIMITS.maxPitch),
        bearing: camera === 'chase' ? sample.bearing : 0,
        elevation: sample.elevation || 0,
      };
    }

    currCam = stepCamera(currCam, target, CAM_DT, w, CINEMATIC_CAM_LIMITS, { zoom: 2.0, center: 1.8, angle: 2.0 });
    camTrack.push(currCam);
  }

  return {
    total: t, segs, captions, places, reachedAt, trail, legs, stops, overview, opening, closing, wraps, cruise, globe, size: [w, h], km: before,
    countries: visited.map(c => ({ ...c, at: reachedAt[c.stop] })), stats: settings.stats, titled,
    videoStyle: settings.videoStyle || 'cinematic', months, stopMonth, legMonth, monthKmBefore,
    camTrack, camDt: CAM_DT,
  };
}
// points along the route just before and just after a stop
export function nearRoute(tl, stop) {
  return [stop - 1, stop].filter(i => tl.trail.legs[i]).flatMap(i => legCoords(tl.trail, i));
}
const legCoords = (trail, i) => {
  const { f0, f1 } = trail.legs[i], out = [];
  for (let k = 0; k <= 60; k++) out.push(trailPoint(trail, f0 + (f1 - f0) * k / 60));
  return out;
};

const fade = (t, start, end, inMs = 300, outMs = 260) => clamp(Math.min((t - start) / inMs, (end - t) / outMs), 0, 1);

export function frameAt(tl, ms) {
  if (tl.videoStyle === 'recap') return recapFrameAt(tl, ms);
  const t = clamp(ms, 0, tl.total - 0.01);
  const seg = tl.segs.find(s => t < s.end) || tl.segs[tl.segs.length - 1];
  const lt = clamp((t - seg.start) / (seg.end - seg.start), 0, 1);
  const f = { t, seg: seg.type, cam: sampleCamTrack(tl.camTrack, tl.camDt, t), vehicle: null, pulse: null, title: null, note: null, photos: null, stats: null, credit: 0, month: null };

  let reached = 0;
  while (reached < tl.reachedAt.length && t >= tl.reachedAt[reached]) reached++;
  f.reached = reached;
  f.pop = i => clamp((t - tl.reachedAt[i]) / 460, 0, 1);
  f.reveal = reached > 1 ? tl.trail.legs[reached - 2].f1 : 0;
  f.km = tl.km[Math.max(0, reached - 1)];
  let travelU = 0;

  if (seg.type === 'intro') {
    if (seg.titled) f.title = { a: fade(t, seg.start, seg.end, 420, 420), k: clamp((t - seg.start) / 1100, 0, 1) };
  } else if (seg.type === 'travel') {
    const { f0, f1, heading } = tl.trail.legs[seg.leg], u = easeInOut(lt), wave = Math.sin(Math.PI * lt);
    travelU = u;
    f.reveal = f0 + (f1 - f0) * u;
    f.km += tl.legs[seg.leg].km * u;
    // simulated altitude: 0 at take-off and landing, 1 at cruise
    f.vehicle = { at: trailPoint(tl.trail, f.reveal), mode: tl.legs[seg.leg].mode, heading: sampleTable(heading, u), alt: wave };
  } else if (seg.type === 'arrival') {
    const { f1, heading } = tl.trail.legs[seg.leg];
    f.vehicle = { at: trailPoint(tl.trail, f1), mode: tl.legs[seg.leg].mode, heading: heading[heading.length - 1], alt: 0, fade: clamp((1 - lt) * 2.4, 0, 1) };
    f.pulse = { stop: seg.leg + 1, k: easeOutCubic(lt) };
  } else if (seg.type === 'photo') f.photos = { stop: seg.stop, k: seg.k, n: seg.n, enter: clamp((t - seg.start) / 420, 0, 1), lt, a: fade(t, seg.start0, seg.end0, 220, 280) };
  else if (seg.type === 'note') f.note = { stop: seg.stop, a: fade(t, seg.start, seg.end, 300, 300) };
  else if (seg.type === 'end') {
    if (tl.stats) f.stats = { a: clamp((t - seg.start) / 420, 0, 1), k: clamp((t - seg.start) / 1500, 0, 1) };
  }
  // map data credit, held over the closing shot
  if (seg.type === 'pullback' || seg.type === 'end') f.credit = clamp((t - tl.segs[tl.segs.length - 2].start) / 500, 0, 1);

  if (tl.months?.length) {
    let mIdx = tl.stopMonth[0] ?? 0, mKm = 0;
    if (seg.type === 'travel') {
      mIdx = tl.legMonth[seg.leg];
      mKm = tl.monthKmBefore[seg.leg] + tl.legs[seg.leg].km * travelU;
    } else if (reached > 1) {
      const lastLeg = Math.min(reached - 2, tl.legs.length - 1);
      mIdx = tl.legMonth[lastLeg];
      mKm = tl.monthKmBefore[lastLeg] + tl.legs[lastLeg].km;
    } else if (seg.type === 'move' && seg.leg !== undefined) {
      mIdx = tl.legMonth[seg.leg];
      mKm = tl.monthKmBefore[seg.leg];
    }
    const m = tl.months[mIdx];
    f.month = { index: mIdx, key: m.key, label: m.label, km: mKm, totalKm: m.km, cumulative: f.km };
  }

  const cap = tl.captions.find(c => t >= c.start && t < c.end);
  if (cap) {
    const g = tl.segs.find(s => s.type === 'travel' && s.leg === cap.leg);
    f.caption = { leg: cap.leg, a: fade(t, cap.start, cap.end), p: easeInOut(clamp((t - g.start) / (g.end - g.start), 0, 1)) };
  }
  const pl = tl.places.find(c => t >= c.start && t < c.end);
  if (pl) f.place = { stop: pl.stop, a: fade(t, pl.start, pl.end, 380, 260), k: clamp((t - pl.start) / 620, 0, 1) };
  f.lit = tl.countries.map(c => [c.id, easeOutCubic(clamp((t - c.at) / 900, 0, 1))]);
  return f;
}

// Stop times for the scrubber and keyboard jumps.
export const chapterTimes = tl => tl.places.map(p => {
  const seg = tl.segs.find(s => ['photo', 'note', 'dwell'].includes(s.type) && s.stop === p.stop && s.start >= p.start);
  return Math.min((seg?.start ?? p.start) + 260, p.end - 1);
});
