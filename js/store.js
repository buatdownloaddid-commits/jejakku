// The open trip, its undo history, and autosave.
import { uid, debounce } from './util.js';
import { DEFAULTS, DURATION_DEFAULT, DURATION_MAX, DURATION_MIN, NOTE_MAX, makeStop, normalizeSettings, normalizeStop, fromGeoJSON } from './model.js';
import * as db from './db.js';
import { photoFromBlob, photoFromDataURL } from './photos.js';

export const S = { id: uid(), stops: [], settings: { ...DEFAULTS }, music: null /* { name, blob } */, timelineData: null };

/* ---- events ---- */
const subs = {};
export const on = (ev, fn) => { (subs[ev] ||= []).push(fn); };
export const emit = (ev, arg) => { for (const fn of subs[ev] || []) fn(arg); };

/* ---- undo ---- */
// Snapshots are shallow: stops are copied, photo objects are immutable and shared.
const snap = () => ({ stops: S.stops.map(s => ({ ...s, photos: [...s.photos] })), settings: { ...S.settings }, music: S.music, timelineData: S.timelineData });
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
export function openTrip({ id = uid(), stops, settings, music = null, timelineData = null }, { save = true } = {}) {
  flushSave();
  past = []; future = []; last.key = null;
  Object.assign(S, { id, stops, settings, music, timelineData });
  try { localStorage.setItem('triptrail:open', id); } catch { /* session only */ }
  emit('change', { what: 'all', fit: true, opened: true });
  if (save) scheduleSave();
}

const record = () => ({
  id: S.id, name: S.settings.title, updated: Date.now(), settings: { ...S.settings }, music: S.music,
  timelineData: S.timelineData || null,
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

const JAVA_BALI_STOPS = () => [
  P('Semarang, Jawa Tengah', 110.4167, -6.9667, 'train'),
  P('Yogyakarta, DI Yogyakarta', 110.3695, -7.7956, 'train'),
  P('Solo, Jawa Tengah', 110.8243, -7.5755, 'train'),
  P('Surabaya, Jawa Timur', 112.7521, -7.2575, 'train'),
  P('Malang, Jawa Timur', 112.6326, -7.9666, 'car'),
  P('Banyuwangi, Jawa Timur', 114.3691, -8.2191, 'car'),
  P('Denpasar, Bali', 115.2126, -8.6705, 'car'),
];

const LEGACY_SAMPLES = new Map([
  ['mediterranean spring', new Set(['', 'lisbon to rome', 'lisabon ke roma'])],
  ['musim semi mediterania', new Set(['', 'lisbon to rome', 'lisabon ke roma'])],
  ['japan by rail', new Set(['', 'tokyo to hiroshima', 'tokyo ke hiroshima'])],
  ['jepang dengan kereta', new Set(['', 'tokyo to hiroshima', 'tokyo ke hiroshima'])],
  ['across the alps', new Set(['', 'five passes, one car', 'lima jalur, satu mobil'])],
  ['melintasi pegunungan alpen', new Set(['', 'five passes, one car', 'lima jalur, satu mobil'])],
  ['around the world', new Set(['', 'always going east', 'selalu ke arah timur'])],
  ['keliling dunia', new Set(['', 'always going east', 'selalu ke arah timur'])],
]);

export function migrateLegacySample(rec) {
  if (!rec) return { rec, changed: false };
  const s = rec.settings || {};
  const titleKey = (s.title || rec.name || '').trim().toLowerCase();
  const subKey = (s.subtitle || '').trim().toLowerCase();
  const allowedSubs = LEGACY_SAMPLES.get(titleKey);
  const isOldJavaBali =
    titleKey === 'jelajah jawa ke bali' &&
    subKey === 'semarang ke denpasar' &&
    (rec.stops || []).length === 6 &&
    !rec.stops.some(st => /banyuwangi/i.test(st?.name || '')) &&
    rec.stops.at(-1)?.mode === 'boat';
  if (!isOldJavaBali && (!allowedSubs || !allowedSubs.has(subKey))) return { rec, changed: false };
  const hasUserData = (rec.stops || []).some(st => (st?.note || '').trim() || (st?.date || '').trim() || (st?.photos || []).length);
  if (hasUserData) return { rec, changed: false };
  const sample = SAMPLES.jawabali();
  const settings = { ...s, ...sample.settings };
  const stops = sample.stops.map(({ id, photos, ...st }) => ({ ...st, photos: [] }));
  return { rec: { ...rec, name: settings.title, settings, stops }, changed: true };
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
  const settings = normalizeSettings(rec.settings);
  if (settings.videoStyle === 'journey') {
    const m = String(settings.title || '').match(/^Perjalanan\s+Saya\s+(\d{4})$/i);
    if (m) settings.title = `Perjalanan ${m[1]}`;
  }
  openTrip({ id: rec.id, stops, settings, music: rec.music?.blob ? rec.music : null, timelineData: rec.timelineData || null }, opts);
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
  jawabali: () => ({
    settings: { title: 'Jelajah Jawa ke Bali', subtitle: 'Semarang ke Denpasar', style: 'satellite', accent: '#38bdf8', counter: true },
    stops: JAVA_BALI_STOPS(),
  }),
  sumatera: () => ({
    settings: { title: 'Lintas Sumatera', subtitle: 'Medan ke Padang', style: 'satellite', accent: '#38bdf8', camera: 'chase', terrain: true, typeface: 'expedition', music: 'summit' },
    stops: [
      P('Medan, Sumatera Utara', 98.6722, 3.5952, 'car'),
      P('Danau Toba, Sumatera Utara', 98.8673, 2.6845, 'car'),
      P('Bukittinggi, Sumatera Barat', 100.3692, -0.3056, 'car'),
      P('Padang, Sumatera Barat', 100.3543, -0.9471, 'car'),
    ],
  }),
  nusantara: () => ({
    settings: { title: 'Dari Barat ke Timur', subtitle: 'Sabang sampai Merauke', style: 'midnight', accent: '#38bdf8', globe: true, counter: true, music: 'night' },
    stops: [
      P('Sabang, Aceh', 95.3238, 5.8933, 'plane'),
      P('Jakarta, DKI Jakarta', 106.8456, -6.2088, 'plane'),
      P('Denpasar, Bali', 115.2126, -8.6705, 'plane'),
      P('Labuan Bajo, NTT', 119.8877, -8.4964, 'plane'),
      P('Jayapura, Papua', 140.7181, -2.5337, 'plane'),
      P('Merauke, Papua Selatan', 140.4018, -8.4932, 'plane'),
    ],
  }),
};
const LAST_DUR_KEY = 'jejakku:duration';
export function loadLastDuration() {
  try {
    const v = Number(localStorage.getItem(LAST_DUR_KEY));
    if (Number.isFinite(v) && v >= DURATION_MIN && v <= DURATION_MAX) return Math.round(v);
  } catch { /* storage blocked */ }
  return DURATION_DEFAULT;
}
export function saveLastDuration(sec) {
  try {
    const v = Math.round(Math.max(DURATION_MIN, Math.min(DURATION_MAX, Number(sec) || DURATION_DEFAULT)));
    localStorage.setItem(LAST_DUR_KEY, String(v));
  } catch { /* storage blocked */ }
}

export function openSample(name) {
  const { settings, stops } = SAMPLES[name]();
  openTrip({ stops, settings: normalizeSettings({ duration: loadLastDuration(), ...settings }) });
}
export const openBlank = () => openTrip({ stops: [], settings: { ...DEFAULTS, duration: loadLastDuration() } });

// Last open trip → most recent trip → the v1 autosave → a sample.
export async function boot() {
  let lastId = null, v1 = null;
  try { lastId = localStorage.getItem('triptrail:open'); v1 = localStorage.getItem('triptrail:trip'); } catch { /* storage blocked */ }
  // Migrate any previously saved untouched default sample in IndexedDB without touching user-created or renamed trips.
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
        const { rec, changed } = migrateLegacySample({ name: S.settings.title, settings: S.settings, stops: S.stops });
        if (changed) {
          S.settings = normalizeSettings(rec.settings);
          S.stops = rec.stops.map(raw => normalizeStop(raw)).filter(Boolean);
          emit('change', { what: 'all', fit: true });
        }
        dirty = false;
        if (await db.putTrip(record())) localStorage.removeItem('triptrail:trip');
        return;
      }
    } catch (e) { console.warn('v1 trip unreadable:', e); }
  }
  openSample('jawabali');
}
if (typeof addEventListener === 'function') addEventListener('pagehide', flushSave);
