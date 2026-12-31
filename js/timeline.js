/* The whole film is a pure function of time. buildTimeline() lays out the
   segments and cameras once; frameAt(tl, ms) returns everything a single frame
   needs: camera, trail reveal, vehicle, captions, cards. Nothing here touches
   the DOM or the map, so previewing, scrubbing and exporting are identical. */
import { clamp, easeInOut, easeOutCubic, lerp } from './util.js';
import { ASPECTS } from './model.js';
import { buildTrail, fitCoords, mercY, sampleTable, shortestDelta, slerpLL, trailPoint } from './geo.js';

const RAD = Math.PI / 180;
const ID_MONTHS_FULL = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const MONTH_MAP = {
  januari: 1, januari_: 1, jan: 1, january: 1,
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
        return { key: `${year}-${String(month).padStart(2, '0')}`, year, month, label: `${ID_MONTHS_FULL[month - 1]} ${year}` };
      }
    }
    // Named month (Indonesian or English), optional year
    const named = s.match(/\b(januari|january|jan|februari|february|feb|maret|march|mar|april|apr|mei|may|juni|june|jun|juli|july|jul|agustus|august|agu|ags|aug|september|sept|sep|oktober|october|okt|oct|november|nov|desember|december|des|dec)\b\.?(?:\s+((?:19|20)\d{2}))?/i);
    if (named) {
      const month = MONTH_MAP[named[1].toLowerCase()];
      if (month) {
        const year = named[2] ? Number(named[2]) : null;
        const key = year ? `${year}-${String(month).padStart(2, '0')}` : `m-${String(month).padStart(2, '0')}`;
        const label = year ? `${ID_MONTHS_FULL[month - 1]} ${year}` : ID_MONTHS_FULL[month - 1];
        return { key, year, month, label };
      }
    }
  }
  return null;
}

function buildMonthlyBuckets(stops, legs, fallbackLabel = 'Perjalanan') {
  const raw = stops.map(s => parseStopMonth(s));
  // Fill missing stop months from the nearest previous (then next) dated stop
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
    // Attribute each leg's distance to its destination stop's month (falling back to origin)
    const idx = stopMonth[i + 1] ?? stopMonth[i] ?? 0;
    legMonth.push(idx);
    monthKmBefore.push(months[idx].km);
    months[idx].km += legs[i].km;
    months[idx].legCount += 1;
  }
  return { months, stopMonth, legMonth, monthKmBefore };
}

// Zooming and panning together: the centre advances with the scale, not the
// clock, so a move reads as one push toward a fixed point and never whips
// sideways once it is zoomed in.
function lerpCam(a, b, t) {
  const e = easeInOut(t), zoom = lerp(a.zoom, b.zoom, e), dz = b.zoom - a.zoom;
  const k = Math.abs(dz) < 0.02 ? e : (1 - Math.pow(2, -dz * e)) / (1 - Math.pow(2, -dz));
  return {
    center: slerpLL(a.center, b.center, clamp(k, 0, 1)), zoom, pitch: lerp(a.pitch, b.pitch, e),
    bearing: a.bearing + shortestDelta(a.bearing, b.bearing) * e, elevation: lerp(a.elevation || 0, b.elevation || 0, e),
  };
}
// a camera move takes longer the more it zooms, turns and travels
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

  // per-leg framing; `cam(u, wave)` is the camera at eased progress u
  const cruise = legs.map((leg, i) => {
    const { f0, f1, chase } = trail.legs[i], span = f1 - f0;
    const base = clamp(fit(legCoords(trail, i), 11.2).zoom + 0.12, 1.2, 11.2);
    const long = leg.km > 1500;
    if (camera === 'overview') return { cam: u => facing(f0 + span * u), stop: facing(f1) };
    if (camera === 'chase') {
      const zoom = clamp(base + (long ? 1.2 : 1.75), 2.6, 13), pitch = (long ? 44 : 60) * (globe && zoom < 4.5 ? 0.6 : 1);
      const cam = (u, wave) => ({ center: trailPoint(trail, f0 + span * Math.min(1, u + 0.03 * wave)), zoom: zoom - (long ? 0.5 : 0.25) * wave, pitch, bearing: sampleTable(chase, u), elevation: ground(i, u) });
      return { cam, stop: { ...cam(1, 0), zoom: zoom + 0.25, pitch: pitch - 8 } };
    }
    const tilt = camera === 'tilt', p0 = tilt ? 46 : 0, p1 = tilt ? 54 : 8;
    const cam = (u, wave) => ({ center: trailPoint(trail, f0 + span * (u + 0.2 * wave)), zoom: base - 0.4 * wave, pitch: lerp(p0, p1, wave), bearing: 0, elevation: ground(i, u) });
    return { cam, stop: { ...cam(1, 0), zoom: base + 0.55 } };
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
  add('end', settings.stats || settings.videoStyle === 'recap' ? clamp(4300 / Math.sqrt(p), 3600, 5200) : 1300, {});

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

  const before = [0];
  legs.forEach(l => before.push(before[before.length - 1] + l.km));
  const { months, stopMonth, legMonth, monthKmBefore } = buildMonthlyBuckets(stops, legs, settings.title?.trim() || 'Perjalanan');
  return {
    total: t, segs, captions, places, reachedAt, trail, legs, stops, overview, opening, closing, wraps, cruise, globe, size: [w, h], km: before,
    countries: visited.map(c => ({ ...c, at: reachedAt[c.stop] })), stats: settings.stats, titled,
    videoStyle: settings.videoStyle || 'cinematic', months, stopMonth, legMonth, monthKmBefore,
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
const push = (cam, dz) => ({ ...cam, zoom: cam.zoom + dz });
const spin = (cam, deg) => ({ ...cam, center: [cam.center[0] + deg, cam.center[1]] });

export function frameAt(tl, ms) {
  const t = clamp(ms, 0, tl.total - 0.01);
  const seg = tl.segs.find(s => t < s.end) || tl.segs[tl.segs.length - 1];
  const lt = clamp((t - seg.start) / (seg.end - seg.start), 0, 1);
  const f = { t, seg: seg.type, cam: seg.cam && { ...seg.cam.to, zoom: lerp(seg.cam.from.zoom, seg.cam.to.zoom, (t - seg.cam.start) / (seg.cam.end - seg.cam.start)) }, vehicle: null, pulse: null, title: null, note: null, photos: null, stats: null, credit: 0, month: null };

  let reached = 0;
  while (reached < tl.reachedAt.length && t >= tl.reachedAt[reached]) reached++;
  f.reached = reached;
  f.pop = i => clamp((t - tl.reachedAt[i]) / 460, 0, 1);
  f.reveal = reached > 1 ? tl.trail.legs[reached - 2].f1 : 0;
  f.km = tl.km[Math.max(0, reached - 1)];
  let travelU = 0;

  if (seg.type === 'intro') {
    f.cam = tl.globe ? spin(tl.opening, -26 * (1 - easeOutCubic(lt))) : push(tl.opening, -0.07 * (1 - easeOutCubic(lt)));
    if (seg.titled) f.title = { a: fade(t, seg.start, seg.end, 420, 420), k: clamp((t - seg.start) / 1100, 0, 1) };
  } else if (seg.type === 'move' || seg.type === 'pullback') f.cam = lerpCam(seg.a, seg.b, lt);
  else if (seg.type === 'travel') {
    const { f0, f1, heading } = tl.trail.legs[seg.leg], u = easeInOut(lt), wave = Math.sin(Math.PI * lt);
    travelU = u;
    f.reveal = f0 + (f1 - f0) * u;
    f.km += tl.legs[seg.leg].km * u;
    f.cam = tl.cruise[seg.leg].cam(u, wave);
    // simulated altitude: 0 at take-off and landing, 1 at cruise
    f.vehicle = { at: trailPoint(tl.trail, f.reveal), mode: tl.legs[seg.leg].mode, heading: sampleTable(heading, u), alt: wave };
  } else if (seg.type === 'arrival') {
    const { f1, heading } = tl.trail.legs[seg.leg];
    f.cam = lerpCam(seg.a, seg.b, lt);
    f.vehicle = { at: trailPoint(tl.trail, f1), mode: tl.legs[seg.leg].mode, heading: heading[heading.length - 1], alt: 0, fade: clamp((1 - lt) * 2.4, 0, 1) };
    f.pulse = { stop: seg.leg + 1, k: easeOutCubic(lt) };
  } else if (seg.type === 'photo') f.photos = { stop: seg.stop, k: seg.k, n: seg.n, enter: clamp((t - seg.start) / 420, 0, 1), lt, a: fade(t, seg.start0, seg.end0, 220, 280) };
  else if (seg.type === 'note') f.note = { stop: seg.stop, a: fade(t, seg.start, seg.end, 300, 300) };
  else if (seg.type === 'end') {
    f.cam = tl.globe ? spin(tl.closing, (tl.wraps ? -80 : 30) * lt * lt) : push(tl.closing, 0.06 * lt * lt);
    if (tl.stats || tl.videoStyle === 'recap') f.stats = { a: clamp((t - seg.start) / 420, 0, 1), k: clamp((t - seg.start) / 1500, 0, 1) };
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
