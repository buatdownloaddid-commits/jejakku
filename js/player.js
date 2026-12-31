/* The film session: builds a timeline, puts the stage into film mode at a
   fixed design size, and plays, scrubs or steps it. */
import { S, emit, on } from './store.js';
import { ASPECTS } from './model.js';
import { buildTimeline, chapterTimes, frameAt, nearRoute } from './timeline.js';
import { drawScene, drawSpace, getRenderStats, labelBoxes, labelSides, loadFonts } from './scene.js';
import { legsNow, traceAll } from './routing.js';
import { countryAt, countryName, loadCountries, visited } from './countries.js';
import { preloadIcons } from './icons.js';
import { clamp } from './util.js';
import * as M from './map.js';
import * as audio from './audio.js';
import { glide, still } from './motion.js';

export const P = { on: false, playing: false, held: false, busy: false, exporting: false, t: 0, tl: null };
const PREVIEW_MAX_FPS = 30;
const MIN_FRAME_MS = 1000 / PREVIEW_MAX_FPS;
const DEBUG_MODE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('debug') === '1';
let raf = 0, clock = 0, lastFrameAt = 0, frameBusy = false, track = null, sides = null, quality = 1, gen = 0;
let lastOverlayKey = '', lastTimeEmitAt = 0, lastTimeSec = -1;
let debugEl = null, dbgFrames = 0, dbgSince = 0, dbgFps = 0;

function ensureDebugHud() {
  if (!DEBUG_MODE || typeof document === 'undefined') return null;
  if (!debugEl) {
    debugEl = document.createElement('div');
    debugEl.id = 'debug-hud';
    debugEl.style.cssText = 'position:fixed;top:10px;left:10px;z-index:9999;padding:4px 8px;border-radius:6px;background:rgba(4,8,16,.78);color:#38bdf8;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;border:1px solid rgba(56,189,248,.35);';
    document.body.appendChild(debugEl);
  }
  return debugEl;
}
function updateDebugHud(now) {
  if (!DEBUG_MODE) return;
  const el = ensureDebugHud();
  if (!el) return;
  dbgFrames++;
  if (!dbgSince) dbgSince = now;
  const elapsed = now - dbgSince;
  if (elapsed >= 500) {
    dbgFps = Math.round((dbgFrames * 1000) / elapsed);
    dbgFrames = 0;
    dbgSince = now;
  }
  const st = getRenderStats();
  el.textContent = `FPS: ${dbgFps} | Titik rute: ${st.drawnPts}${st.cacheHit ? ' (cache)' : ''}`;
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!P.on) return;
    if (document.hidden) {
      cancelAnimationFrame(raf);
      if (P.playing) audio.stopBuffer();
    } else if (P.playing && !P.exporting) {
      clock = performance.now();
      lastFrameAt = 0;
      sound();
      raf = requestAnimationFrame(tick);
    }
  });
}

/* ---- the timeline, always available so the dock can show it ---- */
let elev = [];
export function plan() {
  if (S.stops.length < 2 && !(S.settings.videoStyle === 'journey' && S.timelineData?.legs?.length)) return (P.tl = null);
  const visSrc = S.settings.videoStyle === 'journey' && S.timelineData?.uniqueCoords?.length ? S.timelineData.uniqueCoords : S.stops;
  const vis = S.settings.countries || S.settings.stats ? visited(visSrc) : [];
  P.tl = buildTimeline({ stops: S.stops, legs: legsNow(), settings: S.settings, visited: vis, elev: S.settings.terrain ? elev : [], timelineData: S.timelineData });
  return P.tl;
}
async function measureGround() {
  elev = S.settings.terrain ? (await Promise.all(S.stops.map(s => M.elevationAt(s.lng, s.lat)))).map(v => v * M.EXAGGERATION) : [];
}

/* ---- stage geometry ---- */
const out = () => document.getElementById('output');
// `quick` skips the costly part (choosing a render size) while things are moving.
export function layout(quick = false) {
  const area = document.getElementById('stage-area'), stage = document.getElementById('stage');
  const [w, h] = ASPECTS[S.settings.aspect];
  if (area.clientWidth < 2 || area.clientHeight < 2) return;       // a zero-size map cannot be laid out
  if (P.on) {
    const pad = innerWidth <= 820 ? 0 : 6, aw = area.clientWidth, ah = area.clientHeight, exit = document.getElementById('btn-edit');
    let k = Math.min((aw - pad * 2) / w, (ah - pad * 2) / h), top = 0;
    // the way back to editing sits above wide frames only if the frame would cover it
    const right = exit.offsetLeft + exit.offsetWidth + 8, below = exit.offsetTop * 2 + exit.offsetHeight;
    if (exit.offsetWidth && (aw - w * k) / 2 < right && (ah - h * k) / 2 < below) { top = below; k = Math.min((aw - pad * 2) / w, (ah - top - pad) / h); }
    const y = top ? Math.max(top + h * k / 2, ah / 2) : ah / 2;
    stage.style.cssText = `width:${w}px;height:${h}px;top:${y}px;transform:translate(-50%,-50%) scale(${k});--k:${1 / k}`;
    P.scale = k;
  } else stage.style.cssText = '';
  if (P.on && quick) return;
  M.map?.resize();
  if (P.on && !P.exporting) { setQuality(); paint(); } else if (!P.on) M.map?.redraw();       // resizing blanks the canvas: fill it at once
}
// The view as it is now stays on screen and melts into whatever comes next.
export function dissolve(ms = 320) {
  if (P.exporting || !M.isReady()) return;
  M.map.redraw();
  const lift = still([document.getElementById('space'), M.map.getCanvas(), out()], document.getElementById('stage-area'), { cls: 'still over' });
  requestAnimationFrame(() => requestAnimationFrame(() => lift(ms)));
}
function setQuality() {
  // Preview renders at max 1× design size (540×960 for 9:16), scaled via CSS. Export stays full 1080×1920.
  const [w, h] = ASPECTS[S.settings.aspect];
  const scaleCap = w <= h ? Math.min(1, 540 / w, 960 / h) : Math.min(1, 960 / w, 540 / h);
  M.map.setPixelRatio(clamp(quality * scaleCap, 0.5, 1));
  size(Math.round(w * scaleCap), Math.round(h * scaleCap));
}
export function size(W, H = Math.round(W * ASPECTS[S.settings.aspect][1] / ASPECTS[S.settings.aspect][0])) { const c = out(); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } }
// space sits on its own canvas behind the (transparent) map
function space(lng) {
  const c = document.getElementById('space'), o = out();
  if (c.width !== o.width || c.height !== o.height) { c.width = o.width; c.height = o.height; }
  drawSpace(c.getContext('2d'), c.width, c.height, c.width / P.tl.size[0], S.settings, lng);
}

/* ---- one frame ---- */
export function pose(t) {
  const f = frameAt(P.tl, t);
  M.setCam(f.cam);
  if (S.settings.videoStyle !== 'recap' && S.settings.videoStyle !== 'journey') {
    M.setReveal(f.reveal);
    M.setLit(f.lit);
  }
  return f;
}
export function overlay(ctx, f, W, H) {
  const s = W / P.tl.size[0];
  drawScene(ctx, P.tl, f, {
    W, H, s, settings: S.settings, stops: P.tl.stops, sides, bearing: f.cam.bearing, pitch: f.cam.pitch, occluded: M.occluded,
    exporting: P.exporting,
    project: (lng, lat) => { const [x, y] = M.project(lng, lat); return [x * s, y * s]; },
    countryOf: st => countryName(countryAt(st.lng, st.lat)),
  });
}
function overlayKeyOf(f, W, H) {
  const kmRounded = f.recap ? Math.round(f.recap.cumulativeKm * 10) : f.journey ? Math.round(f.journey.cumulativeKm * 10) : Math.round((f.km || 0) * 10);
  const mKmRounded = f.recap ? Math.round(f.recap.monthKm * 10) : 0;
  const subKey = f.recap ? `${f.recap.monthIndex}|${f.recap.isClosing ? 1 : 0}` : f.journey ? `${f.journey.dateLabel}|${f.journey.isClosing ? 1 : 0}` : '';
  return `${Math.round(P.t / 16)}|${W}x${H}|${S.settings.style}|${S.settings.videoStyle}|${kmRounded}|${mKmRounded}|${subKey}`;
}
let painting = false;
export function paint(force = false) {
  if (!P.on || !P.tl || painting || P.exporting || !M.isReady() || document.hidden) return;
  painting = true;
  const f = pose(P.t), c = out(), ctx = c.getContext('2d');
  M.map.redraw(); space(f.cam.center[0]);
  const key = overlayKeyOf(f, c.width, c.height);
  if (force || key !== lastOverlayKey) {
    ctx.clearRect(0, 0, c.width, c.height);
    overlay(ctx, f, c.width, c.height);
    lastOverlayKey = key;
  }
  painting = false;
}
// tiles that land while paused only repaint overlay if state actually changed
const onIdleRender = () => {
  if (!P.on || P.playing || P.exporting || painting || document.hidden) return;
  const c = out(), f = frameAt(P.tl, P.t), key = overlayKeyOf(f, c.width, c.height);
  if (key === lastOverlayKey) return;
  painting = true;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  overlay(ctx, f, c.width, c.height);
  lastOverlayKey = key;
  painting = false;
};

/* ---- entering and leaving film mode ---- */
async function prepare(status) {
  const token = ++gen;
  P.busy = true; emit('player');
  await M.whenReady();
  await Promise.all([
    traceAll((a, b) => status?.('prep_routes', { a, b })),
    loadCountries(), loadFonts(), measureGround(),
    preloadIcons([...new Set([...S.stops.map(s => s.mode), 'motorcycle', 'motorcycle_top'])], ['#ffffff', '#1d2730', '#111827', '#211d18']),
  ]);
  P.busy = false;
  if (token !== gen) return false;
  plan();
  return !!P.tl;
}
function load() {
  if (S.settings.videoStyle === 'recap' || S.settings.videoStyle === 'journey') {
    M.guard([]);
    sides = P.tl.stops.map(() => 'right');
    return;
  }
  M.setTrail(P.tl.trail.coords); M.refreshCountries(); M.setReveal(0, true);
  M.setCam(P.tl.overview); const wide = P.tl.stops.map(s => M.project(s.lng, s.lat));
  // which way the route runs on screen while each stop is in view
  const routes = P.tl.places.map(p => { M.setCam(frameAt(P.tl, p.start + 1).cam); const s = P.tl.stops[p.stop]; return { at: M.project(s.lng, s.lat), near: nearRoute(P.tl, p.stop).map(c => M.project(...c)) }; });
  sides = labelSides(P.tl, wide, routes);
  M.guard(labelBoxes(P.tl, sides, S.settings));
}
export async function enter(t = 0, status) {
  if (!await prepare(status)) { emit('player'); return false; }
  const fresh = !P.on;
  if (fresh) dissolve();
  P.on = true; P.t = clamp(t, 0, P.tl.total);
  M.setMode(true);
  if (fresh) { quality = 1; M.map.on('render', onIdleRender); }
  layout(); load(); paint(true);
  emit('player');
  return true;
}
export function isFullscreen() {
  return typeof document !== 'undefined' && document.body.classList.contains('preview-fs');
}
export async function setFullscreen(want, status) {
  if (typeof document === 'undefined' || P.exporting) return;
  const on = Boolean(want);
  if (on && !P.on) {
    const ok = await enter(0, status);
    if (!ok) return;
  }
  document.body.classList.toggle('preview-fs', on);
  if (on) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }
  requestAnimationFrame(() => layout());
  emit('fullscreen', on);
}
export function exit() {
  if (isFullscreen()) setFullscreen(false);
  if (!P.on) return;
  gen++; pause(); dissolve();
  P.on = false; P.busy = false; P.t = 0;
  M.map.off('render', onIdleRender);
  out().getContext('2d').clearRect(0, 0, out().width, out().height);
  M.setMode(false); M.map.setPixelRatio(devicePixelRatio || 1);
  layout(); M.refreshTrip(); M.fitTrip(true);
  emit('player');
}

// Something about the look changed but the trip and the map did not: carry on
// from the same moment without stopping. `cut` melts from the old framing.
export function refresh(cut) {
  if (!P.on || P.exporting) return;
  if (P.busy || !M.isReady()) return void rebuild();
  if (cut) dissolve(260);
  const was = P.tl.total;
  if (!plan()) return exit();
  P.t = clamp(P.t * P.tl.total / was, 0, P.tl.total);
  if (cut) { M.setMode(true); layout(); load(); } else if (S.settings.videoStyle !== 'recap' && S.settings.videoStyle !== 'journey') M.guard(labelBoxes(P.tl, sides, S.settings));
  if (P.playing && Math.abs(P.tl.total - was) > 1 && track) return void rebuild();        // the music has to fit the new length
  paint(true); emit('player');
}
// settings or stops changed while a session is open: rebuild at the same spot
export async function rebuild(fromStart) {
  if (!P.on || P.exporting) return;
  if (S.stops.length < 2) return exit();
  const was = P.playing, at = P.tl ? P.t / P.tl.total : 0;
  pause();
  if (!await prepare()) return;
  P.t = fromStart ? 0 : clamp(at * P.tl.total, 0, P.tl.total);
  M.setMode(true); layout(); load(); paint(true); emit('player');
  if (was) play();
}

/* ---- transport ---- */
export async function play(status) {
  if (P.playing || P.exporting || P.busy) return;
  if (S.settings.music !== 'none') audio.audioContext().resume();   // needs the click that got us here
  if (!P.on && !await enter(0, status)) return;
  if (P.t >= P.tl.total - 30) { P.t = 0; paint(); }
  const token = gen;
  P.busy = true; starting = token; emit('player');
  status?.('prep_map');
  await Promise.all([M.prefetch(cams(P.t, P.t + 12000, 350), 3200), musicReady(status)]);
  if (token !== gen || !P.on) return;
  P.busy = false; starting = -1;
  P.playing = true; P.held = false; clock = performance.now(); lastFrameAt = 0; frameBusy = false; slow = 0; frames = 0;
  sound();
  raf = requestAnimationFrame(tick); emit('player');
}
const sound = () => audio.playBuffer(track, P.t, null, S.settings.volume);
let starting = -1;      // the load that is about to start playing, by its `gen`
async function musicReady(status) {
  if (S.settings.music !== 'none') status?.('prep_music');
  try { track = await audio.soundtrack(S.settings, S.music, P.tl.total); } catch (e) { console.warn('soundtrack:', e); track = null; }
  return track;
}
export const getTrack = musicReady;
const cams = (a, b, step) => { const list = []; for (let t = a; t < Math.min(b, P.tl.total); t += step) list.push(frameAt(P.tl, t).cam); return list; };

let slow = 0, frames = 0, ahead = 0;
function tick(now) {
  if (!P.playing || document.hidden) return;
  raf = requestAnimationFrame(tick);
  // Skip if previous frame is still rendering or within the 30 fps frame budget
  if (frameBusy || (lastFrameAt && now - lastFrameAt < MIN_FRAME_MS)) return;
  const dt = now - clock; clock = now; lastFrameAt = now;
  if (P.held) return;
  frameBusy = true;
  try {
    // after a long stall (tab switch, tile burst) resume from here, not later
    if (dt > 250) sound(); else P.t += dt;
    if (P.t >= P.tl.total) { P.t = P.tl.total; paint(true); pause(); emit('ended'); return; }
    paint();
    updateDebugHud(now);
    const secBucket = Math.floor(P.t / 100);
    if (secBucket !== lastTimeSec || now - lastTimeEmitAt > 120) {
      lastTimeSec = secBucket; lastTimeEmitAt = now; emit('time');
    }
    if (now - ahead > 700) { ahead = now; M.prefetch(cams(P.t + 1500, P.t + 12000, 600), 0); }
    // drop the preview resolution once if this machine can't keep up
    if (++frames > 20 && quality === 1) { slow = slow * 0.92 + dt * 0.08; if (frames > 60 && slow > 48) { quality = 0.72; setQuality(); } }
  } finally {
    frameBusy = false;
  }
}
export function pause() {
  if (!P.playing) return;
  P.playing = P.held = false; cancelAnimationFrame(raf); audio.stopBuffer(); emit('player');
}
export function toggle(status) {
  if (P.playing) return pause();
  if (P.busy && starting === gen) { gen++; P.busy = false; return emit('player'); }      // pressed again while still loading: never mind
  return play(status);
}
// A hand on the film strip: time stands still until it lets go.
export function hold() { if (P.playing) { P.held = true; audio.stopBuffer(); } }
export function release() { if (P.playing && P.held) { P.held = false; clock = performance.now(); sound(); } }
export async function seek(t, status) {
  if (P.exporting || P.busy) return;
  if (!P.on) return void await enter(t, status);
  P.t = clamp(t, 0, P.tl.total); paint(true); emit('time');
  if (P.playing && !P.held) sound();
}
export const chapters = () => (P.tl ? chapterTimes(P.tl) : []);

on('style', () => { if (P.on && !P.exporting && !P.busy) { M.setMode(true); load(); paint(); } });
export const camAt = t => frameAt(P.tl, t).cam;

// a click on the picture plays or pauses, with a brief sign of which it was
export function initStage(status, sign) {
  const area = document.getElementById('stage-area'), stage = document.getElementById('stage'), pulse = document.getElementById('pulse');
  stage.addEventListener('click', () => {
    if (!P.on || P.exporting) return;
    pulse.innerHTML = sign(!P.playing);
    const a = area.getBoundingClientRect(), r = stage.getBoundingClientRect();
    pulse.style.left = `${r.left - a.left + r.width / 2}px`; pulse.style.top = `${r.top - a.top + r.height / 2}px`;
    glide(pulse, [{ opacity: 0.95, transform: 'translate(-50%, -50%) scale(.8)' }, { opacity: 0, transform: 'translate(-50%, -50%) scale(1.3)' }], 520);
    toggle(status);
  });
}
