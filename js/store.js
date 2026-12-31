// The open trip, its undo history, and autosave.
import { uid, debounce } from './util.js';
import { DEFAULTS, NOTE_MAX, makeStop, normalizeSettings, normalizeStop, fromGeoJSON } from './model.js';
import * as db from './db.js';
import { photoFromBlob, photoFromDataURL } from './photos.js';

export const S = { id: uid(), stops: [], settings: { ...DEFAULTS }, music: null /* { name, blob } */ };

/* ---- events ---- */
const subs = {};
export const on = (ev, fn) => { (subs[ev] ||= []).push(fn); };
export const emit = (ev, arg) => { for (const fn of subs[ev] || []) fn(arg); };

/* ---- undo ---- */
// Snapshots are shallow: stops are copied, photo objects are immutable and shared.
const snap = () => ({ stops: S.stops.map(s => ({ ...s, photos: [...s.photos] })), settings: { ...S.settings }, music: S.music });
let past = [], future = [], last = { key: null, t: 0 };
const LIMIT = 80;

// Every edit goes through here. Edits sharing a `key` in quick succession
// (typing, dragging a slider) collapse into one undo step.
export function change(fn, { key = null, fit = false, what = 'stops' } = {}) {
  const now = performance.now();
  if (!(key && key === last.key && now - last.t < 1200)) {
    past.push(snap());
    if (past.length > LIMIT) past.shift();
  }
  future = [];
  last = { key, t: now };
  fn(S);
  emit('change', { what, fit });
  scheduleSave();
}
function restore(from, to) {
  if (!from.length) return;
  to.push(snap());
  Object.assign(S, from.pop());
  last.key = null;
  emit('change', { what: 'all', fit: false });
  scheduleSave();
}
export const undo = () => restore(past, future);
export const redo = () => restore(future, past);
export const canUndo = () => past.length > 0;
export const canRedo = () => future.length > 0;

/* ---- opening and saving trips ---- */
export function openTrip({ id = uid(), stops, settings, music = null }, { save = true } = {}) {
  flushSave();
  past = []; future = []; last.key = null;
  Object.assign(S, { id, stops, settings, music });
  try { localStorage.setItem('triptrail:open', id); } catch { /* session only */ }
  emit('change', { what: 'all', fit: true, opened: true });
  if (save) scheduleSave();
}

const record = () => ({
  id: S.id, name: S.settings.title, updated: Date.now(), settings: { ...S.settings }, music: S.music,
  stops: S.stops.map(({ id, photos, ...s }) => ({ ...s, photos: photos.map(p => p.blob) })),
});
let dirty = false;
async function save() {
  dirty = false;
  const slow = setTimeout(() => emit('save', 'saving'), 500);      // most saves are over before anyone could read it
  const ok = await db.putTrip(record());
  clearTimeout(slow);
  emit('save', ok ? 'saved' : 'off');
}
const later = debounce(save, 500);
export function scheduleSave() { dirty = true; later(); }
export function flushSave() { if (dirty) save(); }

export function migrateLegacySample(rec) {
  if (!rec) return { rec, changed: false };
  const s = rec.settings || {};
  const oldTitle = (s.title || rec.name || '').trim() === 'Mediterranean Spring';
  const oldSub = (s.subtitle || '').trim() === 'Lisbon to Rome';
  const isSample = oldTitle || ((s.title || rec.name || '').trim() === 'Musim Semi Mediterania' && oldSub);
  if (!isSample) return { rec, changed: false };
  const settings = { ...s };
  let changed = false;
  if (oldTitle) { settings.title = 'Musim Semi Mediterania'; changed = true; }
  if (oldSub) { settings.subtitle = 'Lisabon ke Roma'; changed = true; }
  return { rec: changed ? { ...rec, name: settings.title, settings } : rec, changed };
}

export async function loadTrip(id, opts) {
  const rawRec = await db.getTrip(id);
  if (!rawRec) return false;
  const { rec, changed } = migrateLegacySample(rawRec);
  if (changed) await db.putTrip(rec);
  const stops = [];
  for (const raw of rec.stops || []) {
    const s = normalizeStop(raw);
    if (!s) continue;
    s.photos = (await Promise.all((raw.photos || []).map(b => photoFromBlob(b, { asIs: true }).catch(() => null)))).filter(Boolean);
    stops.push(s);
  }
  openTrip({ id: rec.id, stops, settings: normalizeSettings(rec.settings), music: rec.music?.blob ? rec.music : null }, opts);
  return true;
}

export async function openGeoJSON(text, name = '') {
  const { points, settings } = fromGeoJSON(text);
  if (!points.length) return 0;
  const stops = [];
  for (const { rawPhotos, ...p } of points) {
    const photos = (await Promise.all(rawPhotos.map(u => photoFromDataURL(u).catch(() => null)))).filter(Boolean);
    stops.push({ ...p, note: p.note.slice(0, NOTE_MAX), photos });
  }
  openTrip({ stops, settings: settings || normalizeSettings({ title: name }) });
  return stops.length;
}

/* ---- first run ---- */
const P = (name, lng, lat, mode, extra) => makeStop({ name, lng, lat, mode, ...extra });
export const SAMPLES = {
  mediterranean: () => ({ settings: { title: 'Musim Semi Mediterania', subtitle: 'Lisabon ke Roma', counter: true }, stops: [
    P('Lisabon', -9.1393, 38.7223, 'plane'), P('Madrid', -3.7038, 40.4168, 'train'), P('Barcelona', 2.1734, 41.3851, 'train'),
    P('Marseille', 5.3698, 43.2965, 'car'), P('Roma', 12.4964, 41.9028, 'boat')] }),
  japan: () => ({ settings: { title: 'Jepang dengan Kereta', subtitle: 'Tokyo ke Hiroshima', style: 'paper', accent: '#2563eb', typeface: 'editorial', music: 'drift' }, stops: [
    P('Tokyo', 139.7671, 35.6812, 'plane'), P('Hakone', 139.0247, 35.2329, 'train'), P('Kyoto', 135.7588, 34.9858, 'train'),
    P('Osaka', 135.5023, 34.6937, 'train'), P('Hiroshima', 132.4757, 34.3976, 'train')] }),
  alps: () => ({ settings: { title: 'Melintasi Pegunungan Alpen', subtitle: 'Lima jalur, satu mobil', camera: 'chase', terrain: true, typeface: 'expedition', accent: '#38bdf8', music: 'summit' }, stops: [
    P('Zürich', 8.5417, 47.3769, 'plane'), P('Lucerne', 8.3093, 47.0502, 'car'), P('Andermatt', 8.5939, 46.6357, 'car'),
    P('Zermatt', 7.7491, 46.0207, 'train'), P('Danau Como', 9.2572, 45.9870, 'car')] }),
  world: () => ({ settings: { title: 'Keliling Dunia', subtitle: 'Selalu ke arah timur', globe: true, style: 'midnight', accent: '#38bdf8', counter: true, music: 'night' }, stops: [
    P('London', -0.1276, 51.5072, 'plane'), P('Istanbul', 28.9784, 41.0082, 'plane'), P('Mumbai', 72.8777, 19.0760, 'plane'), P('Singapura', 103.8198, 1.3521, 'boat'),
    P('Sydney', 151.2093, -33.8688, 'plane'), P('Honolulu', -157.8583, 21.3069, 'plane'), P('San Francisco', -122.4194, 37.7749, 'plane'), P('New York', -74.006, 40.7128, 'train'), P('London', -0.1276, 51.5072, 'plane')] }),
};
export function openSample(name) {
  const { settings, stops } = SAMPLES[name]();
  openTrip({ stops, settings: normalizeSettings(settings) });
}
export const openBlank = () => openTrip({ stops: [], settings: { ...DEFAULTS } });

// Last open trip → most recent trip → the v1 autosave → a sample.
export async function boot() {
  let lastId = null, v1 = null;
  try { lastId = localStorage.getItem('triptrail:open'); v1 = localStorage.getItem('triptrail:trip'); } catch { /* storage blocked */ }
  // Migrate any previously saved default English sample in IndexedDB without touching user-renamed trips.
  const all = await db.allTrips();
  const migratedAll = [];
  for (const r of all) {
    const { rec, changed } = migrateLegacySample(r);
    if (changed) await db.putTrip(rec);
    migratedAll.push(rec);
  }
  if (lastId && await loadTrip(lastId, { save: false })) return;
  const recent = migratedAll.sort((a, b) => b.updated - a.updated)[0];
  if (recent && await loadTrip(recent.id, { save: false })) return;
  if (v1) {
    try {
      if (await openGeoJSON(v1)) {
        const { rec, changed } = migrateLegacySample({ name: S.settings.title, settings: S.settings });
        if (changed) {
          S.settings = normalizeSettings(rec.settings);
          emit('change', { what: 'look', fit: false });
        }
        dirty = false;
        if (await db.putTrip(record())) localStorage.removeItem('triptrail:trip');
        return;
      }
    } catch (e) { console.warn('v1 trip unreadable:', e); }
  }
  openSample('mediterranean');
}
if (typeof addEventListener === 'function') addEventListener('pagehide', flushSave);
