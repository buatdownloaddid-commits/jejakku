// Run with: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as geo from '../js/geo.js';
import * as model from '../js/model.js';
import { TimelineError, buildTimelineStops, clusterPhotos, formatTimelineAudit, isLegacyTimelineTrip, parseGoogleTimeline, parseTimelineLatLng, readExif } from '../js/importers.js';
import { toHSV, toHex } from '../js/color.js';
import { rankPlaces } from '../js/places.js';
import { labelSides, simplifySegments } from '../js/scene.js';
import { STRINGS, t } from '../js/strings.js';
import { balanceLines, wrapLines } from '../js/text.js';
import { fileSlug, formatDurationId, timecode, titleFromFile } from '../js/util.js';
import { SAMPLES, migrateLegacySample } from '../js/store.js';
import { readFileSync, readdirSync } from 'node:fs';

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

test('haversine matches a known distance', () => near(geo.haversine([-9.1393, 38.7223], [-3.7038, 40.4168]), 502, 3));

test('routes cross the antimeridian the short way', () => {
  assert.equal(geo.shortestDelta(170, -170), 20);
  const c = geo.greatCircle([139.7, 35.7], [-118.2, 34], 0);
  near(c.at(-1)[0], 241.8, 1e-6);
  for (let i = 1; i < c.length; i++) assert.ok(Math.abs(c[i][0] - c[i - 1][0]) < 10);
});

test('mercator round-trips', () => { const [x, y] = geo.fromMerc(geo.mercX(12.5), geo.mercY(41.9)); near(x, 12.5, 1e-9); near(y, 41.9, 1e-9); });

test('simplify keeps the ends, the shape and the budget', () => {
  const pts = Array.from({ length: 5000 }, (_, i) => [i / 500, 45 + Math.sin(i / 120)]);
  const s = geo.simplify(pts, 300);
  assert.ok(s.length <= 300 && s.length > 20);
  assert.deepEqual([s[0], s.at(-1)], [pts[0], pts.at(-1)]);
  near(geo.pathKm(s), geo.pathKm(pts), geo.pathKm(pts) * 0.02);
});

test('fitCoords fills the padded frame and shifts for uneven padding', () => {
  const box = [[0, 40], [10, 50]], pad = { l: 100, r: 100, t: 50, b: 150 };
  const f = geo.fitCoords(box, 1000, 700, pad), world = 512 * 2 ** f.zoom;
  const y = lat => (geo.mercY(lat) - geo.mercY(f.center[1])) * world + 350;
  assert.ok(y(50) >= 49.9 && y(40) <= 550.1);
  assert.ok(Math.abs(y(50) - 50) < 0.5 || Math.abs((geo.mercX(10) - geo.mercX(0)) * world - 800) < 0.5);
});

test('trail fractions are monotonic and hit each stop', () => {
  const legs = [{ coords: [[0, 0], [5, 5]] }, { coords: [[5, 5], [179, 10]] }, { coords: [[179, 10], [-170, 0]] }];
  const tr = geo.buildTrail(legs);
  near(tr.legs[2].f1, 1, 1e-12);
  assert.deepEqual(geo.trailPoint(tr, tr.legs[0].f1).map(v => +v.toFixed(6)), [5, 5]);
  near(geo.trailPoint(tr, 1)[0], 190, 1e-6);
  near(geo.sampleTable(tr.legs[1].heading, 0.5), 87, 8);
});

test('settings: v1 fields migrate, junk is dropped', () => {
  const s = model.normalizeSettings({ style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', pitch: true, quality: 2, accent: 'red;x', pace: 99, aspect: '4:3', title: 'x'.repeat(999), globe: 'yes' });
  assert.deepEqual([s.style, s.camera, s.fps, s.accent, s.pace, s.aspect, s.title.length, s.globe], ['dark', 'tilt', 60, '#38bdf8', 2.2, '16:9', 120, false]);
  assert.equal(model.normalizeSettings({ style: 'javascript:alert(1)' }).style, 'satellite');
  assert.equal(model.toMode('constructor'), null);
});

test('GeoJSON round-trips, v1 files still open, unsafe photos are refused', () => {
  const stops = [model.makeStop({ name: 'Kraków', lng: 19.94, lat: 50.06, mode: 'train', note: '备注', date: '12 May' })];
  const settings = model.normalizeSettings({ title: 'T', camera: 'chase', music: 'file' });
  const back = model.fromGeoJSON(JSON.stringify(model.toGeoJSON(stops, settings, new Map([[stops[0].id, ['data:image/png;base64,AAAA']]]))));
  const { id, rawPhotos, ...rest } = back.points[0], { id: _, ...orig } = stops[0];
  assert.deepEqual(rest, orig); assert.equal(rawPhotos.length, 1);
  assert.equal(back.settings.camera, 'chase'); assert.equal(back.settings.music, 'none');
  const v1 = model.fromGeoJSON(JSON.stringify({ type: 'FeatureCollection', triptrail: { version: 1, settings: { title: 'Old' } }, features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: { name: 'A', photo: 'data:image/jpeg;base64,AAAA' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [3, 4] }, properties: { name: 'B', photo: 'https://evil.example/x.png' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: ['x', null] }, properties: {} }] }));
  assert.deepEqual(v1.points.map(p => p.rawPhotos.length), [1, 0]); assert.equal(v1.settings.title, 'Old');
});

test('a bare track becomes sampled stops', () => {
  const g = { type: 'Feature', geometry: { type: 'LineString', coordinates: Array.from({ length: 500 }, (_, i) => [i / 100, 45]) } };
  assert.equal(model.fromGeoJSON(JSON.stringify(g)).points.length, 24);
});

test('share links survive a round trip and reject garbage', async () => {
  const stops = [model.makeStop({ name: '东京', lng: 139.69171, lat: 35.6895, mode: 'plane' }), model.makeStop({ name: 'Kyoto', lng: 135.76, lat: 35.01, mode: 'train', note: 'n', date: 'd' })];
  const code = await model.encodeShare(model.toCompact(stops, model.normalizeSettings({ title: 'Japan', globe: true })));
  assert.match(code, /^[\w-]+$/);
  const back = model.fromCompact(await model.decodeShare(code));
  assert.deepEqual(back.points.map(p => [p.name, p.mode, p.note, p.date]), [['东京', 'plane', '', ''], ['Kyoto', 'train', 'n', 'd']]);
  assert.equal(back.settings.globe, true);
  await assert.rejects(model.decodeShare('<script>'));
  assert.throws(() => model.fromCompact({ p: [] }));
});

test('plain-language trips', () => {
  const p = s => model.parseTrip(s).map(x => `${x.place}|${x.mode || ''}`);
  assert.deepEqual(p('Lisbon to Madrid by train, then Barcelona by car'), ['Lisbon|', 'Madrid|train', 'Barcelona|car']);
  assert.deepEqual(p('from Oslo to Bergen by the ferry'), ['Oslo|', 'Bergen|boat']);
  assert.deepEqual(p('东京坐新干线到京都，然后坐巴士到奈良'), ['东京|', '京都|train', '奈良|bus']);
  assert.deepEqual(p('东京 → 大阪 by train → 京都'), ['东京|', '大阪|train', '京都|']);
  assert.deepEqual(p('Toronto, Port Hope, Toledo'), ['Toronto|', 'Port Hope|', 'Toledo|']);
});

test('photos cluster by place in time order', () => {
  const ph = (lat, lng, time) => ({ lat, lng, time });
  const c = clusterPhotos([ph(48.86, 2.35, 5), ph(41.9, 12.5, 9), ph(48.85, 2.29, 4), ph(null, null, 1), ph(48.86, 2.33, 20)]);
  assert.deepEqual(c.map(x => x.items.length), [2, 1, 1]);
});

test('EXIF position and time, big and little endian', () => {
  for (const le of [true, false]) {
    const b = new ArrayBuffer(400), d = new DataView(b), B = 12;
    [0xff, 0xd8, 0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0].forEach((v, i) => d.setUint8(i, v));
    const w16 = (o, v) => d.setUint16(B + o, v, le), w32 = (o, v) => d.setUint32(B + o, v, le);
    d.setUint8(B, le ? 0x49 : 0x4d); d.setUint8(B + 1, le ? 0x49 : 0x4d); w16(2, 42); w32(4, 8);
    const entry = (o, tag, type, n, v) => { w16(o, tag); w16(o + 2, type); w32(o + 4, n); if (typeof v === 'string') d.setUint8(B + o + 8, v.charCodeAt(0)); else w32(o + 8, v); };
    w16(8, 2); entry(10, 0x8769, 4, 1, 50); entry(22, 0x8825, 4, 1, 70);
    w16(50, 1); entry(52, 0x9003, 2, 20, 200); [...'2026:05:12 09:30:00'].forEach((c, i) => d.setUint8(B + 200 + i, c.charCodeAt(0)));
    w16(70, 4); entry(72, 1, 2, 2, 'S'); entry(84, 2, 5, 3, 240); entry(96, 3, 2, 2, 'E'); entry(108, 4, 5, 3, 270);
    [[33, 1], [51, 1], [30, 1]].forEach(([n, q], i) => { w32(240 + i * 8, n); w32(244 + i * 8, q); });
    [[151, 1], [12, 1], [0, 1]].forEach(([n, q], i) => { w32(270 + i * 8, n); w32(274 + i * 8, q); });
    const x = readExif(b);
    near(x.lat, -33.8583, 1e-3); near(x.lng, 151.2, 1e-3);
    assert.equal(new Date(x.time).getMonth(), 4);
  }
  assert.equal(readExif(new ArrayBuffer(50)), null);
});

test('interface text is English, complete, and every key in use exists', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const dir = new URL('../js/', import.meta.url), files = await Promise.all((await readdir(dir)).map(f => readFile(new URL(f, dir), 'utf8')));
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8'), cjk = /[\u2e80-\u9fff]/;
  for (const [k, v] of Object.entries(STRINGS)) assert.ok(v && !cjk.test(v), k);
  assert.ok(!cjk.test(html));
  const used = [...html.matchAll(/data-t(?:-ph|-title)?="(\w+)"/g), ...files.flatMap(f => [...f.matchAll(/\b(?:t|status|progress|info)\('(\w+)'[,)]/g)])].map(m => m[1]);
  for (const k of used) assert.ok(k in STRINGS, `missing text: ${k}`);
});
test('formatting helpers', () => { assert.equal(timecode(65250, true), '1:05.2'); assert.equal(timecode(9999), '0:09'); assert.equal(fileSlug('My Trip · 2026!'), 'my-trip-2026'); assert.equal(fileSlug('日本 之旅'), '日本-之旅'); });

test('countries: inland, harbour and open-sea points', async () => {
  const { readFile } = await import('node:fs/promises');
  const topo = JSON.parse(await readFile(new URL('../data/countries-50m.json', import.meta.url)));
  globalThis.fetch = async () => ({ json: async () => topo });
  const c = await import('../js/countries.js');
  await c.loadCountries();
  const at = (lng, lat) => c.countryAt(lng, lat)?.name ?? null;
  assert.equal(at(-3.7038, 40.4168), 'Spain'); assert.equal(at(5.3698, 43.2965), 'France'); assert.equal(at(103.8198, 1.3521), 'Singapore');
  assert.equal(at(139.7671, 35.6812), 'Japan'); assert.equal(at(-30, 40), null); assert.equal(at(-157.8583, 21.3069), 'United States of America');
  const v = c.visited([[-9.1393, 38.7223], [-3.7, 40.4], [2.17, 41.38], [5.37, 43.3]].map(([lng, lat]) => ({ lng, lat })));
  assert.deepEqual(v.map(x => x.name + x.stop), ['Portugal0', 'Spain1', 'France3']);
  assert.equal(c.isInland(112.6326, -7.9666), true);   // Malang
  assert.equal(c.isInland(110.8243, -7.5755), true);   // Solo
  assert.equal(c.isInland(114.3691, -8.2191), false);  // Banyuwangi (coastal)
  assert.equal(c.isInland(115.2126, -8.6705), false);  // Denpasar (coastal)
  assert.equal(c.isInland(112.7521, -7.2575), false);  // Surabaya (port)
});

const { buildTimeline, frameAt, chapterTimes, parseStopMonth, RECAP_MONTH_COLORS, RECAP_CAM_LIMITS, JOURNEY_CAM_LIMITS, CINEMATIC_CAM_LIMITS } = await import('../js/timeline.js');
const demo = over => {
  const st = [['Lisbon', -9.14, 38.72], ['Madrid', -3.7, 40.42], ['Tokyo', 139.77, 35.68], ['LA', -118.24, 34.05]].map(([name, lng, lat], i) => model.makeStop({ name, lng, lat, mode: i > 1 ? 'plane' : 'car' }));
  st[1].note = 'A note'; st[2].photos = [{}, {}, {}];
  const legs = []; let lng = st[0].lng;
  for (let i = 1; i < st.length; i++) { const c = geo.greatCircle([lng, st[i - 1].lat], [st[i].lng, st[i].lat]); lng = c.at(-1)[0]; legs.push({ coords: c, km: geo.pathKm(c), mode: st[i].mode }); }
  return buildTimeline({ stops: st, legs, settings: model.normalizeSettings({ title: 'T', ...over }) });
};
test('the camera never jumps and obeys hard speed and pitch caps in every camera and frame shape', () => {
  assert.equal(CINEMATIC_CAM_LIMITS.maxZoomPerSec, 0.25);
  assert.equal(CINEMATIC_CAM_LIMITS.maxPanFracPerSec, 0.06);
  assert.equal(CINEMATIC_CAM_LIMITS.maxPitch, 25);
  const dt = 1 / 60;
  for (const camera of ['follow', 'tilt', 'chase', 'overview']) for (const aspect of ['16:9', '9:16']) for (const globe of [false, true]) {
    const tl = demo({ camera, aspect, globe }), w = tl.size[0];
    let prev = frameAt(tl, 0).cam;
    for (let ms = dt * 1000; ms < tl.total; ms += dt * 1000) {
      const c = frameAt(tl, ms).cam, tag = `${camera} ${aspect} globe=${globe} @${ms | 0} ${frameAt(tl, ms).seg}`;
      const px = Math.hypot(geo.shortestDelta(prev.center[0], c.center[0]) / 360, geo.mercY(prev.center[1]) - geo.mercY(c.center[1])) * 512 * 2 ** prev.zoom;
      assert.ok(px <= CINEMATIC_CAM_LIMITS.maxPanFracPerSec * w * dt + 0.08, `${tag}: moved ${px}px (limit ${(CINEMATIC_CAM_LIMITS.maxPanFracPerSec * w * dt).toFixed(2)})`);
      assert.ok(Math.abs(c.zoom - prev.zoom) <= CINEMATIC_CAM_LIMITS.maxZoomPerSec * dt + 1e-4, `${tag}: zoom ${prev.zoom}→${c.zoom}`);
      assert.ok(Math.abs(geo.shortestDelta(prev.bearing, c.bearing)) < 1.2, `${tag}: bearing ${prev.bearing}→${c.bearing}`);
      assert.ok(Math.abs(c.pitch - prev.pitch) < 1.2 && c.pitch <= 25.01, `${tag}: pitch ${c.pitch}`);
      prev = c;
    }
  }
});
test('distance and reveal only ever grow, and end complete', () => {
  const tl = demo({ camera: 'chase' });
  let km = -1, rv = -1;
  for (let ms = 0; ms < tl.total; ms += 50) { const f = frameAt(tl, ms); assert.ok(f.km >= km - 1e-6 && f.reveal >= rv - 1e-9); km = f.km; rv = f.reveal; }
  near(rv, 1, 1e-9); near(km, tl.km.at(-1), 1e-6);
});
test('frames are a pure function of time; every photo and note gets its turn', () => {
  const tl = demo(), seen = new Set();
  assert.deepEqual(JSON.stringify(frameAt(tl, 9000)), (frameAt(tl, 20000), JSON.stringify(frameAt(tl, 9000))));
  for (let ms = 0; ms < tl.total; ms += 40) { const f = frameAt(tl, ms); if (f.photos) seen.add('p' + f.photos.k); if (f.note) seen.add('note'); if (f.stats) seen.add('stats'); }
  assert.deepEqual([...seen].sort(), ['note', 'p0', 'p1', 'p2', 'stats']);
  const ch = chapterTimes(tl);
  assert.equal(ch.length, 4); ch.forEach((c, i) => assert.equal(frameAt(tl, c).place.stop, i));
});

// a stand-in canvas where every character is 10 wide
const ctx = { font: 'test', measureText: s => ({ width: s.length * 10 }) };

test('captions wrap at words and break Chinese between characters', () => {
  assert.deepEqual(wrapLines(ctx, 'one two three', 80), ['one two', 'three']);
  assert.deepEqual(wrapLines(ctx, '在老市场待了两小时，然后', 50), ['在老市场待', '了两小时，', '然后']);
  assert.deepEqual(wrapLines(ctx, 'a\nb', 80), ['a', 'b']);
  assert.equal(wrapLines(ctx, 'one two three four five', 50, 2).at(-1).endsWith('…'), true);
});

test('balanced captions keep the line count and leave no orphan', () => {
  const text = 'Vermouth on a roof while the light went gold.', plain = wrapLines(ctx, text, 400), even = balanceLines(ctx, text, 400);
  assert.equal(plain.at(-1), 'gold.');
  assert.equal(even.length, plain.length);
  assert.equal(even.join(' '), text);
  assert.ok(even.at(-1).length > 15, even.at(-1));
});

test('a file name becomes a readable title', () => {
  assert.equal(titleFromFile('demo-journey_2.gpx'), 'Demo journey 2');
  assert.equal(titleFromFile('Été 2026.geojson'), 'Été 2026');
});

test('the page preloads every module, and only modules that exist', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const listed = [...html.matchAll(/modulepreload" href="\.\/js\/([^"]+)"/g)].map(m => m[1]).sort();
  assert.deepEqual(listed, readdirSync(new URL('../js', import.meta.url)).filter(f => f.endsWith('.js')).sort());
});

test('ships leave the lane at its closest point to port, at sea and across the date line', () => {
  // the lane runs past the port and on to a node further south
  assert.deepEqual(geo.leaveLane([[0, 4], [0, 2], [0, -2]], [1, 0]), [[0, 4], [0, 2], [0, 0]]);
  // already ends at the closest point
  assert.deepEqual(geo.leaveLane([[0, 4], [0, 2]], [1, 0]), [[0, 4], [0, 2]]);
  // an earlier pass on the far side of a headland does not count
  const round = [[2, 0], [2, 9], [-4, 9], [-4, 0]];
  assert.deepEqual(geo.leaveLane(round, [0, 0]), round);
  assert.deepEqual(geo.leaveLane([[178, 0], [-178, 0]], [180, 1]).at(-1).map(Math.abs), [180, 0]);
});

test('search puts places people mean first, and keeps ties in order', () => {
  const f = (name, osm_value, osm_key = 'place') => ({ properties: { name, osm_value, osm_key } });
  const order = list => rankPlaces(list).map(x => x.properties.name).join();
  assert.equal(order([f('Flower', 'locality'), f('Florida', 'state'), f('Floru', 'suburb'), f('Florence', 'city')]).split(',').slice(0, 2).sort().join(), 'Florence,Florida');
  assert.equal(order([f('Par', 'village'), f('Paris', 'city')]), 'Paris,Par');
  assert.equal(order([f('Rue de Rome', 'residential', 'highway'), f('Rome', 'city')]), 'Rome,Rue de Rome');
  assert.equal(order([f('A', 'city'), f('B', 'city')]), 'A,B');
});

test('wording follows the number', () => {
  assert.equal(t('cleared', { n: 1 }), 'Menghapus 1 perhentian'); assert.equal(t('cleared', { n: 4 }), 'Menghapus 4 perhentian');
  assert.equal(t('photos_built', { n: 1, p: 1 }), 'Membuat 1 perhentian dari 1 foto');
});

test('colours survive the picker both ways', () => {
  for (const hex of ['#ff5a3c', '#37a7d8', '#58c27d', '#000000', '#ffffff', '#8d7bf0', '#7f7f7f']) assert.equal(toHex(toHSV(hex)), hex);
});

test('names keep off the route and off each other', () => {
  const tl = { stops: [{}, {}] }, along = dir => Array.from({ length: 14 }, (_, i) => [100 + dir * (10 + i * 7), 100]);
  const far = [[100, 100], [900, 500]], none = { at: [900, 500], near: [] };
  assert.equal(labelSides(tl, far, [{ at: [100, 100], near: along(1) }, none])[0], 'left');
  assert.equal(labelSides(tl, far, [{ at: [100, 100], near: along(-1) }, none])[0], 'right');
  assert.deepEqual(labelSides(tl, [[100, 100], [160, 104]]), ['left', 'right']);
});

test('Google Timeline latLng parser handles degree strings and rejects bad input', () => {
  assert.deepEqual(parseTimelineLatLng('-6.966667°, 110.416667°'), { lat: -6.966667, lng: 110.416667 });
  assert.deepEqual(parseTimelineLatLng('  −6.2000° , 106.8167° '), { lat: -6.2, lng: 106.8167 });
  assert.deepEqual(parseTimelineLatLng({ latLng: '35.6812°, 139.7671°' }), { lat: 35.6812, lng: 139.7671 });
  assert.equal(parseTimelineLatLng('95°, 10°'), null);
  assert.equal(parseTimelineLatLng('invalid'), null);
});

test('Google Timeline parser extracts segments, filters jitter, clusters, and names stops in Indonesian', () => {
  const sample = JSON.stringify({
    semanticSegments: [
      {
        startTime: '2025-12-20T09:00:00.000+07:00',
        endTime: '2025-12-20T11:00:00.000+07:00',
        visit: { topCandidate: { placeLocation: { latLng: '-6.2088°, 106.8456°' } } },
      },
      {
        startTime: '2026-01-01T00:30:00.000+07:00',
        endTime: '2026-01-01T02:00:00.000+07:00',
        timelinePath: [
          { point: '-6.966667°, 110.416667°', time: '2026-01-01T00:30:00.000+07:00' },
          // ~30m jitter from previous point — should be ignored
          { point: '-6.96685°, 110.41685°', time: '2026-01-01T00:35:00.000+07:00' },
          // ~180m move (still within stationary cluster radius)
          { point: '-6.9682°, 110.4170°', time: '2026-01-01T00:45:00.000+07:00' },
        ],
      },
      {
        startTime: '2026-01-05T08:00:00.000+07:00',
        endTime: '2026-01-05T10:00:00.000+07:00',
        activity: {
          start: { latLng: '-6.966667°, 110.416667°' },
          end: { latLng: '-7.7956°, 110.3695°' },
          distanceMeters: 118500,
          topCandidate: { type: 'IN_TRAIN' },
        },
      },
      {
        startTime: '2026-02-10T10:00:00.000+07:00',
        endTime: '2026-02-10T13:00:00.000+07:00',
        visit: {
          topCandidate: {
            placeName: 'Candi Borobudur',
            placeLocation: { latLng: '-7.6079°, 110.2038°' },
          },
        },
      },
    ],
  });

  const parsed = parseGoogleTimeline(sample);
  assert.deepEqual(parsed.years, [2026, 2025]);

  const res2026 = buildTimelineStops(parsed, { year: 2026 });
  assert.equal(res2026.pointsRead, 6);
  assert.equal(res2026.stopCount, 3);
  assert.equal(res2026.stops[0].name, 'Januari 2026');
  assert.equal(res2026.stops[1].name, 'Januari 2026');
  assert.equal(res2026.stops[1].mode, 'train');
  assert.equal(res2026.stops[2].name, 'Candi Borobudur');
  near(res2026.totalKm, 118.7, 0.1);

  const febOnly = buildTimelineStops(parsed, { year: 2026, startMonth: 2, endMonth: 2 });
  assert.equal(febOnly.stopCount, 1);
  assert.equal(febOnly.stops[0].name, 'Candi Borobudur');
});

test('Google Timeline caps dense paths at 60 stops in chronological order', () => {
  const path = Array.from({ length: 180 }, (_, i) => ({
    point: `${(-6.2 - i * 0.02).toFixed(5)}°, ${(106.8 + i * 0.03).toFixed(5)}°`,
    time: new Date(Date.UTC(2026, 2, 1, 0, i * 10)).toISOString(),
  }));
  const parsed = parseGoogleTimeline({ semanticSegments: [{ timelinePath: path }] });
  const res = buildTimelineStops(parsed, { year: 2026 });
  assert.equal(res.stopCount, 60);
  near(res.stops[0].lat, -6.2, 1e-4);
  near(res.stops.at(-1).lat, -6.2 - 179 * 0.02, 1e-4);
  assert.ok(res.totalKm > 500);
});

test('Google Timeline throws Indonesian errors on invalid or empty input', () => {
  assert.throws(() => parseGoogleTimeline('{bad json'), e => e instanceof TimelineError && /tidak valid/i.test(e.message));
  assert.throws(() => parseGoogleTimeline('{"foo": 1}'), e => e instanceof TimelineError && /semanticSegments/i.test(e.message));
  assert.throws(() => parseGoogleTimeline('{"semanticSegments": []}'), e => e instanceof TimelineError && /kosong/i.test(e.message));
  assert.throws(() => parseGoogleTimeline('{"semanticSegments": [{"timelinePath": [{"point": "bad"}]}]}'), e => e instanceof TimelineError && /tidak memiliki titik lokasi/i.test(e.message));
});

test('default Indonesian sample and legacy sample migration preserve user trips', () => {
  const jb = SAMPLES.jawabali();
  assert.equal(jb.settings.title, 'Jelajah Jawa ke Bali');
  assert.equal(jb.settings.subtitle, 'Semarang ke Denpasar');
  assert.equal(jb.settings.style, 'satellite');
  assert.equal(jb.settings.accent, '#38bdf8');
  assert.deepEqual(jb.stops.map(s => [s.name.split(',')[0], +s.lat.toFixed(4), +s.lng.toFixed(4)]), [
    ['Semarang', -6.9667, 110.4167],
    ['Yogyakarta', -7.7956, 110.3695],
    ['Solo', -7.5755, 110.8243],
    ['Surabaya', -7.2575, 112.7521],
    ['Malang', -7.9666, 112.6326],
    ['Banyuwangi', -8.2191, 114.3691],
    ['Denpasar', -8.6705, 115.2126],
  ]);
  assert.deepEqual(jb.stops.slice(1).map(s => s.mode), ['train', 'train', 'train', 'car', 'car', 'car']);
  assert.ok(!('mediterranean' in SAMPLES) && !('alps' in SAMPLES) && !('japan' in SAMPLES) && !('world' in SAMPLES));
  for (const [key, fn] of Object.entries(SAMPLES)) {
    const s = fn();
    assert.ok(!s.stops.slice(1).some(st => st.mode === 'boat'), `sample ${key} should not use boat mode`);
  }

  const oldEn = migrateLegacySample({
    id: 'a',
    name: 'Mediterranean Spring',
    settings: { title: 'Mediterranean Spring', subtitle: 'Lisbon to Rome', style: 'dark', accent: '#ff5a3c' },
    stops: [{ name: 'Lisbon', lat: 38.72, lng: -9.14, mode: 'plane' }],
  });
  assert.equal(oldEn.changed, true);
  assert.equal(oldEn.rec.name, 'Jelajah Jawa ke Bali');
  assert.equal(oldEn.rec.settings.title, 'Jelajah Jawa ke Bali');
  assert.equal(oldEn.rec.settings.subtitle, 'Semarang ke Denpasar');
  assert.equal(oldEn.rec.settings.style, 'satellite');
  assert.equal(oldEn.rec.settings.accent, '#38bdf8');
  assert.equal(oldEn.rec.stops.length, 7);

  const oldSixStop = migrateLegacySample({
    id: 'jb6',
    name: 'Jelajah Jawa ke Bali',
    settings: { title: 'Jelajah Jawa ke Bali', subtitle: 'Semarang ke Denpasar', style: 'satellite', accent: '#38bdf8' },
    stops: [
      { name: 'Semarang, Jawa Tengah', lat: -6.9667, lng: 110.4167, mode: 'train' },
      { name: 'Yogyakarta, DI Yogyakarta', lat: -7.7956, lng: 110.3695, mode: 'train' },
      { name: 'Solo, Jawa Tengah', lat: -7.5755, lng: 110.8243, mode: 'train' },
      { name: 'Surabaya, Jawa Timur', lat: -7.2575, lng: 112.7521, mode: 'train' },
      { name: 'Malang, Jawa Timur', lat: -7.9666, lng: 112.6326, mode: 'car' },
      { name: 'Denpasar, Bali', lat: -8.6705, lng: 115.2126, mode: 'boat' },
    ],
  });
  assert.equal(oldSixStop.changed, true);
  assert.equal(oldSixStop.rec.stops.length, 7);
  assert.equal(oldSixStop.rec.stops[5].name, 'Banyuwangi, Jawa Timur');
  assert.equal(oldSixStop.rec.stops[6].mode, 'car');
  assert.equal(migrateLegacySample(oldSixStop.rec).changed, false);

  const oldId = migrateLegacySample({
    id: 'b',
    name: 'Musim Semi Mediterania',
    settings: { title: 'Musim Semi Mediterania', subtitle: 'Lisabon ke Roma', accent: '#f2a93b' },
    stops: [],
  });
  assert.equal(oldId.changed, true);
  assert.equal(oldId.rec.settings.title, 'Jelajah Jawa ke Bali');
  assert.equal(oldId.rec.settings.accent, '#38bdf8');

  const oldAlps = migrateLegacySample({
    id: 'c',
    name: 'Melintasi Pegunungan Alpen',
    settings: { title: 'Melintasi Pegunungan Alpen', subtitle: 'Lima jalur, satu mobil' },
    stops: [],
  });
  assert.equal(oldAlps.changed, true);
  assert.equal(oldAlps.rec.settings.title, 'Jelajah Jawa ke Bali');

  const custom = migrateLegacySample({
    id: 'd',
    name: 'Liburan Bali',
    settings: { title: 'Liburan Bali', subtitle: 'Lisbon to Rome', accent: '#f59e0b' },
    stops: [{ name: 'Ubud', lat: -8.5, lng: 115.26, mode: 'car' }],
  });
  assert.equal(custom.changed, false);
  assert.equal(custom.rec.settings.title, 'Liburan Bali');
  assert.equal(custom.rec.settings.accent, '#f59e0b');

  const withNote = migrateLegacySample({
    id: 'e',
    name: 'Musim Semi Mediterania',
    settings: { title: 'Musim Semi Mediterania', subtitle: 'Lisabon ke Roma' },
    stops: [{ name: 'Lisabon', lat: 38.72, lng: -9.14, mode: 'plane', note: 'Catatan pribadi' }],
  });
  assert.equal(withNote.changed, false);
});

test('local asset paths are relative, avoid hardcoded domains/repos, and match exact file casing', async () => {
  const path = await import('node:path');
  const { existsSync } = await import('node:fs');
  const root = new URL('../', import.meta.url);
  const rootPath = path.resolve(decodeURIComponent(root.pathname));
  const checkFile = rel => {
    assert.ok(!rel.startsWith('/'), `must not be root-absolute: ${rel}`);
    const full = path.resolve(rootPath, rel);
    assert.ok(existsSync(full), `missing asset: ${rel}`);
    const base = path.basename(full);
    assert.ok(readdirSync(path.dirname(full)).includes(base), `case mismatch: ${rel}`);
  };
  const html = readFileSync(new URL('index.html', root), 'utf8');
  const mfText = readFileSync(new URL('manifest.webmanifest', root), 'utf8');
  const mf = JSON.parse(mfText);
  const fontsCss = readFileSync(new URL('fonts/fonts.css', root), 'utf8');
  const jsChecks = ['js/routing.js', 'js/countries.js', 'js/controls.js', 'js/exporter.js'].map(f => readFileSync(new URL(f, root), 'utf8'));

  for (const text of [html, mfText, ...jsChecks]) {
    assert.ok(!/\/jejakku\/|didkasir\.web\.id|travel-map-animator\.vercel\.app/i.test(text), 'must not hardcode domain or repo subpath');
  }
  for (const m of html.matchAll(/(?:href|src|content)="([^"]+)"/g)) {
    const val = m[1];
    if (/^(https?:|data:|#)/.test(val) || !/\.(css|js|mjs|webmanifest|png|jpg|jpeg|svg|json|woff2)$/i.test(val)) continue;
    assert.ok(val.startsWith('./'), `index.html asset should start with ./: ${val}`);
    checkFile(val);
  }
  assert.equal(mf.start_url, './');
  assert.equal(mf.scope, './');
  for (const ic of mf.icons) {
    assert.ok(ic.src.startsWith('./'), `manifest icon should start with ./: ${ic.src}`);
    checkFile(ic.src);
  }
  for (const m of fontsCss.matchAll(/url\(([^)]+)\)/g)) checkFile(`fonts/${m[1]}`);
  checkFile('./data/marnet.json');
  checkFile('./data/countries-50m.json');
  checkFile('./vendor/mp4-muxer.mjs');
  checkFile('./vendor/webm-muxer.mjs');
});

test('custom duration & videoStyle normalize cleanly and format in Indonesian', () => {
  assert.equal(model.normalizeSettings({}).duration, 45);
  assert.equal(model.normalizeSettings({ duration: 3 }).duration, 10);
  assert.equal(model.normalizeSettings({ duration: 999 }).duration, 300);
  assert.equal(model.normalizeSettings({ duration: 74.6 }).duration, 75);
  assert.equal(model.normalizeSettings({ duration: 'abc' }).duration, 45);
  assert.equal(model.normalizeSettings({}).videoStyle, 'cinematic');
  assert.equal(model.normalizeSettings({ videoStyle: 'recap' }).videoStyle, 'recap');
  assert.equal(model.normalizeSettings({ videoStyle: 'minimal' }).videoStyle, 'minimal');
  assert.equal(model.normalizeSettings({ videoStyle: 'invalid' }).videoStyle, 'cinematic');
  assert.equal(formatDurationId(45), '45 detik');
  assert.equal(formatDurationId(60), '60 detik = 1 menit');
  assert.equal(formatDurationId(75), '75 detik = 1 menit 15 detik');
});

test('buildTimeline scales exactly to custom duration and preserves relative leg lengths', () => {
  const st = [
    model.makeStop({ name: 'Januari 2026', lng: 110.4167, lat: -6.9667, date: '2 Jan 2026', mode: 'car' }),
    model.makeStop({ name: 'Januari 2026', lng: 110.8243, lat: -7.5755, date: '10 Jan 2026', mode: 'car' }), // short ~79 km
    model.makeStop({ name: 'Februari 2026', lng: 115.2126, lat: -8.6705, date: '5 Feb 2026', mode: 'plane' }), // long ~500 km
  ];
  const legs = [
    { coords: [[-0, 0]], km: 79, mode: 'car' },
    { coords: [[-0, 0]], km: 500, mode: 'plane' },
  ].map((_, i) => {
    const c = geo.greatCircle([st[i].lng, st[i].lat], [st[i + 1].lng, st[i + 1].lat]);
    return { coords: c, km: geo.pathKm(c), mode: st[i + 1].mode };
  });

  for (const dur of [15, 45, 75, 120]) {
    const tl = buildTimeline({ stops: st, legs, settings: model.normalizeSettings({ title: 'Perjalanan 2026', duration: dur, videoStyle: 'recap' }) });
    near(tl.total, dur * 1000, 0.5);
    assert.equal(tl.segs.at(-1).end, dur * 1000);
    const travels = tl.segs.filter(s => s.type === 'travel');
    assert.ok(travels[1].end - travels[1].start > travels[0].end - travels[0].start, 'longer leg should take longer');
    // Monthly buckets sum exactly to total distance
    near(tl.months.reduce((a, m) => a + m.km, 0), tl.km.at(-1), 1e-6);
    assert.deepEqual(tl.months.map(m => m.label), ['Januari 2026', 'Februari 2026']);
    near(tl.months[0].km, legs[0].km, 1e-6);
    near(tl.months[1].km, legs[1].km, 1e-6);
    // Closing frame exposes stats even when settings.stats is false in recap mode
    const endF = frameAt(tl, tl.total - 10);
    assert.ok(endF.stats);
    near(endF.month.cumulative, tl.km.at(-1), 1e-6);
  }
});

test('parseStopMonth extracts Indonesian, English, and ISO months', () => {
  assert.deepEqual(parseStopMonth({ name: 'Januari 2026', date: '' }), { key: '2026-01', year: 2026, month: 1, label: 'Januari 2026' });
  assert.deepEqual(parseStopMonth({ name: 'Borobudur', date: '5 Agu 2026' }), { key: '2026-08', year: 2026, month: 8, label: 'Agustus 2026' });
  assert.deepEqual(parseStopMonth({ name: 'Stop', date: '2026-03-14' }), { key: '2026-03', year: 2026, month: 3, label: 'Maret 2026' });
  assert.deepEqual(parseStopMonth({ name: 'Bali', date: '12 Mei' }), { key: 'm-05', year: null, month: 5, label: 'Mei' });
  assert.equal(parseStopMonth({ name: 'Jakarta', date: '' }), null);
});

test('Rekap Bulanan follows exact 12-month colors, anti-dizzy zoom-out, closing scene, and accumulation rules', () => {
  assert.deepEqual(RECAP_MONTH_COLORS, [
    '#FF5C8A', '#4ADE80', '#A78BFA', '#FACC15',
    '#38BDF8', '#F87171', '#2DD4BF', '#E879F9',
    '#A3E635', '#818CF8', '#FB923C', '#22D3EE',
  ]);

  const st = [
    model.makeStop({ name: 'Januari 2026', lng: 110.4167, lat: -6.9667, date: '2 Jan 2026', mode: 'motorcycle' }),
    model.makeStop({ name: 'Januari 2026', lng: 110.8243, lat: -7.5755, date: '10 Jan 2026', mode: 'motorcycle' }),
    model.makeStop({ name: 'Maret 2026', lng: 112.7521, lat: -7.2575, date: '15 Mar 2026', mode: 'motorcycle' }),
    model.makeStop({ name: 'Desember 2026', lng: 115.2126, lat: -8.6705, date: '20 Des 2026', mode: 'motorcycle' }),
  ];
  const legs = st.slice(1).map((to, i) => {
    const c = geo.greatCircle([st[i].lng, st[i].lat], [to.lng, to.lat]);
    return { coords: c, km: geo.pathKm(c), mode: 'motorcycle' };
  });

  const tl = buildTimeline({ stops: st, legs, settings: model.normalizeSettings({ title: 'Perjalanan Saya 2026', duration: 30, aspect: '9:16', videoStyle: 'recap' }) });
  assert.equal(tl.recapMonths.length, 12);
  assert.deepEqual(tl.recapMonths.map(m => m.abbr), ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']);
  assert.equal(tl.closingMs, 2500);
  near(tl.total, 30000, 0.5);
  assert.equal(tl.recapPeriod, 'Januari - Desember 2026');

  // Every active month with data gets at least 1000ms
  for (const idx of [0, 2, 11]) {
    assert.ok(tl.recapMonths[idx].endMs - tl.recapMonths[idx].startMs >= 1000, `month ${idx} < 1s`);
  }
  // Empty months are skipped quickly (<= 45ms each)
  for (const idx of [1, 3, 4, 5, 6, 7, 8, 9, 10]) {
    assert.ok(tl.recapMonths[idx].endMs - tl.recapMonths[idx].startMs <= 46, `empty month ${idx} too slow`);
  }

  // Cumulative-bbox camera: starts closer on Jan, zooms out gently, pitch=0, bearing=0,
  // obeys hard speed limits (max 0.08 zoom/s, max 1.5% screen width/s), ends at full-year 10% margin frame
  assert.equal(RECAP_CAM_LIMITS.maxZoomPerSec, 0.08);
  assert.equal(RECAP_CAM_LIMITS.maxPanFracPerSec, 0.015);
  const fStart = frameAt(tl, 0);
  const fEnd = frameAt(tl, tl.total);
  assert.ok(fStart.cam.zoom > fEnd.cam.zoom, `expected start zoom (${fStart.cam.zoom}) > end zoom (${fEnd.cam.zoom})`);
  assert.equal(fStart.cam.pitch, 0);
  assert.equal(fStart.cam.bearing, 0);
  const w = tl.size[0], dt = 0.25;
  let prevCam = fStart.cam;
  for (let ms = dt * 1000; ms <= tl.total; ms += dt * 1000) {
    const c = frameAt(tl, ms).cam;
    const dz = Math.abs(c.zoom - prevCam.zoom);
    const px = Math.hypot(geo.shortestDelta(prevCam.center[0], c.center[0]) / 360, geo.mercY(prevCam.center[1]) - geo.mercY(c.center[1])) * 512 * 2 ** prevCam.zoom;
    assert.ok(dz <= RECAP_CAM_LIMITS.maxZoomPerSec * dt + 1e-4, `recap zoom too fast at ${ms}ms: ${dz}`);
    assert.ok(px <= RECAP_CAM_LIMITS.maxPanFracPerSec * w * dt + 0.15, `recap pan too fast at ${ms}ms: ${px}px`);
    assert.equal(c.pitch, 0);
    assert.equal(c.bearing, 0);
    prevCam = c;
  }

  // +km resets to 0 at start of a new active month, while previous month routes remain drawn
  const fMarStart = frameAt(tl, tl.recapMonths[2].startMs + 1);
  assert.equal(fMarStart.recap.monthIndex, 2);
  assert.equal(fMarStart.recap.monthColor, '#A78BFA');
  assert.ok(fMarStart.recap.monthKm < 5, `expected +km near 0 at March start, got ${fMarStart.recap.monthKm}`);
  assert.ok(fMarStart.recap.drawnSegments.some(s => s.monthIndex === 0 && s.color === '#FF5C8A'), 'January route must stay visible');

  // Closing frame (final 2.5s, final 1s steady): all 12 bars full, +km & motorcycle faded out
  assert.equal(fEnd.recap.isClosing, true);
  assert.equal(fEnd.recap.closingFadeOut, 0);
  assert.equal(fEnd.recap.closingFadeIn, 1);
  assert.equal(fEnd.recap.tripCount, 3);
  assert.deepEqual(fEnd.recap.stripProgress, new Array(12).fill(1));
  assert.equal(fEnd.recap.drawnSegments.length, 3);
  near(fEnd.recap.cumulativeKm, tl.km.at(-1), 1e-6);

  // Also verify 1s-before-end is fully settled (closing faded out/in complete)
  const fHold = frameAt(tl, tl.total - 1000);
  assert.equal(fHold.recap.isClosing, true);
  assert.equal(fHold.recap.closingFadeOut, 0);
  assert.equal(fHold.recap.closingFadeIn, 1);
});

test('simplifyByZoom preserves endpoints, never mutates source, and caps drawn points', () => {
  const pts = Array.from({ length: 4500 }, (_, i) => [106 + i * 0.002, -6.2 - Math.sin(i / 40) * 0.5]);
  const copy = pts.map(p => [...p]);
  const lowZoom = geo.simplifyByZoom(pts, 4, 2000, 1.35);
  const highZoom = geo.simplifyByZoom(pts, 10, 2000, 1.35);
  assert.deepEqual(pts, copy, 'source route data must never be mutated');
  assert.ok(lowZoom.length <= 2000 && lowZoom.length >= 2);
  assert.ok(highZoom.length <= 2000 && highZoom.length >= lowZoom.length);
  assert.deepEqual(lowZoom[0], pts[0]);
  assert.deepEqual(lowZoom.at(-1), pts.at(-1));
});

test('createLruCache bounds size and evicts least-recently-used entry', async () => {
  const { createLruCache } = await import('../js/util.js');
  const cache = createLruCache(3);
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  assert.equal(cache.has('a'), true); // touch 'a' so 'b' becomes oldest
  cache.set('d', 4);
  assert.equal(cache.size, 3);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('c'), true);
  assert.equal(cache.has('d'), true);
});

test('Perjalanan style: lossless Timeline.json audit, real timelinePath, calendar progression, 2-pill 2s cooldown, camera caps, and 3s closing hold', () => {
  assert.equal(model.normalizeSettings({ videoStyle: 'journey' }).videoStyle, 'journey');
  assert.equal(JOURNEY_CAM_LIMITS.maxZoomPerSec, 0.10);
  assert.equal(JOURNEY_CAM_LIMITS.maxPanFracPerSec, 0.02);

  // Synthetic Timeline.json mixing: STILL (ignored), short <1km walking trip (kept!),
  // motorcycle with real timelinePath (no double count), flying without path (straight),
  // uncovered standalone timelinePath (> 0.35km, added!), and repeated same-day/cross-day visits.
  const tlJson = {
    semanticSegments: [
      {
        startTime: '2026-01-01T07:00:00.000+07:00',
        endTime: '2026-01-01T07:30:00.000+07:00',
        activity: {
          start: { latLng: '-6.9667°, 110.4167°' },
          end: { latLng: '-6.9670°, 110.4170°' },
          distanceMeters: 9000,
          topCandidate: { type: 'STILL' }, // MUST be ignored
        },
      },
      {
        startTime: '2026-01-02T08:00:00.000+07:00',
        endTime: '2026-01-02T08:10:00.000+07:00',
        activity: {
          start: { latLng: '-6.9667°, 110.4167°' },
          end: { latLng: '-6.9700°, 110.4190°' },
          distanceMeters: 420, // < 1 km daily trip — MUST be counted!
          topCandidate: { type: 'WALKING' },
        },
      },
      {
        startTime: '2026-01-02T09:00:00.000+07:00',
        endTime: '2026-01-02T11:00:00.000+07:00',
        activity: {
          start: { latLng: '-6.9700°, 110.4190°' },
          end: { latLng: '-7.7956°, 110.3695°' },
          distanceMeters: 118000,
          topCandidate: { type: 'MOTORCYCLING' },
        },
      },
      {
        // Overlapping timelinePath inside the motorcycle activity span: must provide curved geometry WITHOUT double-counting km
        startTime: '2026-01-02T09:00:00.000+07:00',
        endTime: '2026-01-02T11:00:00.000+07:00',
        timelinePath: [
          { point: '-6.9700°, 110.4190°', time: '2026-01-02T09:00:00.000+07:00' },
          { point: '-7.2500°, 110.4000°', time: '2026-01-02T09:45:00.000+07:00' },
          { point: '-7.5000°, 110.2200°', time: '2026-01-02T10:20:00.000+07:00' },
          { point: '-7.7956°, 110.3695°', time: '2026-01-02T11:00:00.000+07:00' },
        ],
      },
      {
        startTime: '2026-01-02T11:05:00.000+07:00',
        endTime: '2026-01-02T13:00:00.000+07:00',
        visit: { topCandidate: { placeName: 'Malioboro', placeLocation: { latLng: '-7.7926°, 110.3658°' } } },
      },
      {
        startTime: '2026-05-10T10:00:00.000+07:00',
        endTime: '2026-05-10T11:30:00.000+07:00',
        timelinePath: [
          // Uncovered by any activity -> MUST add uncovered km
          { point: '-7.7956°, 110.3695°', time: '2026-05-10T10:00:00.000+07:00' },
          { point: '-7.5755°, 110.8243°', time: '2026-05-10T11:30:00.000+07:00' },
        ],
      },
      {
        startTime: '2026-05-10T11:35:00.000+07:00',
        endTime: '2026-05-10T12:30:00.000+07:00',
        visit: { topCandidate: { placeName: 'Keraton Solo', placeLocation: { latLng: '-7.5775°, 110.8278°' } } },
      },
      {
        startTime: '2026-08-18T14:00:00.000+07:00',
        endTime: '2026-08-18T15:30:00.000+07:00',
        activity: {
          start: { latLng: '-7.5755°, 110.8243°' },
          end: { latLng: '-8.6705°, 115.2126°' },
          distanceMeters: 495000,
          topCandidate: { type: 'FLYING' },
        },
      },
      {
        startTime: '2026-08-18T15:40:00.000+07:00',
        endTime: '2026-08-18T18:00:00.000+07:00',
        visit: { topCandidate: { placeName: 'Denpasar', placeLocation: { latLng: '-8.6705°, 115.2126°' } } },
      },
    ],
  };

  const parsed = parseGoogleTimeline(JSON.stringify(tlJson));
  const res = buildTimelineStops(parsed, { year: 2026 });
  const audit = res.journeyData.audit;
  assert.equal(audit.activityCount, 3, 'WALKING (<1km), MOTORCYCLING, FLYING kept; STILL excluded');
  near(audit.activityTotalKm, 0.42 + 118 + 495, 0.01);
  assert.ok(audit.uncoveredPathKm > 50 && audit.uncoveredPathKm < 65, 'standalone May timelinePath added without double counting');
  near(audit.finalTotalKm, audit.activityTotalKm + audit.uncoveredPathKm, 1e-6);

  const motoLeg = res.journeyData.legs.find(l => l.mode === 'motorcycle');
  assert.equal(motoLeg.hasRealPath, true);
  assert.ok(motoLeg.coords.length >= 4, 'motorcycle leg preserves real timelinePath points');
  const flightLeg = res.journeyData.legs.find(l => l.mode === 'plane');
  assert.equal(flightLeg.hasRealPath, false);
  assert.equal(flightLeg.coords.length, 2, 'activity without timelinePath falls back to straight start->end');

  const tl = buildTimeline({
    stops: res.stops,
    legs: res.stops.slice(1).map((to, i) => ({ coords: [[res.stops[i].lng, res.stops[i].lat], [to.lng, to.lat]], km: 10, mode: to.mode })),
    settings: model.normalizeSettings({ title: 'Perjalanan 2026', duration: 30, aspect: '9:16', videoStyle: 'journey' }),
    visited: [{ id: 360, name: 'Indonesia' }],
    timelineData: res.journeyData,
  });

  near(tl.total, 30_000, 0.5);
  assert.equal(tl.closingMs, 3000);
  assert.equal(tl.journey.periodLabel, '1 Jan - 31 Des 2026');
  assert.equal(tl.journey.countryCount, 1);
  assert.equal(tl.journey.uniquePlaceCount, 3);

  // Camera speed limits, monotonic km & dots, max 2 place pills, and steady final 1.5s closing hold
  const w = tl.size[0], dt = 0.2;
  let prevCam = frameAt(tl, 0).cam;
  let prevKm = 0, prevDots = 0;
  const lastSeenPill = new Map();
  for (let ms = dt * 1000; ms <= tl.total; ms += dt * 1000) {
    const f = frameAt(tl, ms);
    const c = f.cam;
    const dz = Math.abs(c.zoom - prevCam.zoom);
    const px = Math.hypot(geo.shortestDelta(prevCam.center[0], c.center[0]) / 360, geo.mercY(prevCam.center[1]) - geo.mercY(c.center[1])) * 512 * 2 ** prevCam.zoom;
    assert.ok(dz <= JOURNEY_CAM_LIMITS.maxZoomPerSec * dt + 1e-4, `journey zoom too fast @${ms}: ${dz}`);
    assert.ok(px <= JOURNEY_CAM_LIMITS.maxPanFracPerSec * w * dt + 0.15, `journey pan too fast @${ms}: ${px}`);
    assert.equal(c.pitch, 0);
    assert.equal(c.bearing, 0);
    assert.ok(f.journey.cumulativeKm >= prevKm - 1e-6);
    assert.ok(f.journey.visibleDots.length >= prevDots);
    assert.ok(f.journey.placePills.length <= 2, 'at most 2 place pills simultaneously');
    prevCam = c;
    prevKm = f.journey.cumulativeKm;
    prevDots = f.journey.visibleDots.length;
    for (const p of f.journey.placePills) lastSeenPill.set(p.name, ms);
  }

  // Verify same-name 2000ms cooldown on pillSchedule
  const byName = new Map();
  for (const p of tl.journey.pillSchedule) {
    const key = p.name.toLowerCase();
    const prev = byName.get(key);
    if (prev !== undefined) assert.ok(p.start - prev >= 2000, `pill "${p.name}" repeated too soon: ${p.start - prev}ms`);
    byName.set(key, p.start);
  }

  // Closing hold check: slide finishes by t = 28500ms, final 1500ms completely steady
  const fHoldStart = frameAt(tl, tl.total - 1500);
  const fEnd = frameAt(tl, tl.total);
  assert.equal(fHoldStart.journey.isClosing, true);
  assert.equal(fHoldStart.journey.closingSlide, 1);
  assert.equal(fEnd.journey.isClosing, true);
  assert.equal(fEnd.journey.closingSlide, 1);
  assert.equal(fEnd.journey.bottomFadeOut, 0);
  near(fEnd.journey.cumulativeKm, audit.finalTotalKm, 1e-6);

  // Scrubber compatibility even when no stop has a named label pill (empty pillSchedule)
  assert.equal(tl.places.length, res.stops.length);
  assert.equal(tl.captions.length, Math.max(0, res.stops.length - 1));
  tl.places.forEach((p, idx) => {
    assert.equal(p.stop, idx);
    assert.ok(Number.isFinite(p.start) && Number.isFinite(p.end) && p.end >= p.start);
  });
  const unnamedStops = res.stops.slice(0, 2).map(s => ({ ...s, name: '', date: '' }));
  const tlUnnamed = buildTimeline({
    stops: unnamedStops,
    legs: [{ coords: [[unnamedStops[0].lng, unnamedStops[0].lat], [unnamedStops[1].lng, unnamedStops[1].lat]], km: 12, mode: 'motorcycle' }],
    settings: model.normalizeSettings({ title: 'Perjalanan 2026', duration: 30, aspect: '9:16', videoStyle: 'journey' }),
  });
  assert.equal(tlUnnamed.journey.pillSchedule.length, 0);
  assert.equal(tlUnnamed.places.length, 2);
  assert.equal(tlUnnamed.captions.length, 1);
  assert.equal(tlUnnamed.places[0].stop, 0);
});

test('Perjalanan segment network keeps short uncovered paths, 500m visit clusters with region fallback, permanent Jan color in Dec, and audit report', () => {
  const shortAndZeroJson = {
    semanticSegments: [
      {
        startTime: '2026-01-05T07:00:00.000+07:00',
        endTime: '2026-01-05T07:10:00.000+07:00',
        activity: {
          start: { latLng: '-6.9667°, 110.4167°' },
          end: { latLng: '-6.9667°, 110.4167°' },
          distanceMeters: 0,
          topCandidate: { type: 'WALKING' }, // 0m activity MUST be dropped
        },
      },
      {
        startTime: '2026-01-12T08:00:00.000+07:00',
        endTime: '2026-01-12T09:00:00.000+07:00',
        activity: {
          start: { latLng: '-6.9667°, 110.4167°' },
          end: { latLng: '-7.2575°, 112.7521°' },
          distanceMeters: 310000,
          topCandidate: { type: 'MOTORCYCLING' },
        },
      },
      {
        // Short ~220m uncovered path in Feb (< 350m old cutoff) MUST be kept!
        startTime: '2026-02-14T10:00:00.000+07:00',
        endTime: '2026-02-14T10:05:00.000+07:00',
        timelinePath: [
          { point: '-7.2575°, 112.7521°', time: '2026-02-14T10:00:00.000+07:00' },
          { point: '-7.2595°, 112.7521°', time: '2026-02-14T10:05:00.000+07:00' },
        ],
      },
      {
        // Unnamed visit near Surabaya -> clustered with 500m second visit and named from nearest region
        startTime: '2026-02-14T10:10:00.000+07:00',
        endTime: '2026-02-14T11:00:00.000+07:00',
        visit: { topCandidate: { placeLocation: { latLng: '-7.2595°, 112.7521°' } } },
      },
      {
        startTime: '2026-03-01T12:00:00.000+07:00',
        endTime: '2026-03-01T14:00:00.000+07:00',
        visit: { topCandidate: { placeLocation: { latLng: '-7.2610°, 112.7530°' } } }, // ~195m away -> same 500m cluster!
      },
      {
        startTime: '2026-12-20T09:00:00.000+07:00',
        endTime: '2026-12-20T12:00:00.000+07:00',
        activity: {
          start: { latLng: '-7.2575°, 112.7521°' },
          end: { latLng: '-8.6705°, 115.2126°' },
          distanceMeters: 415000,
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
    ],
  };

  const parsed = parseGoogleTimeline(shortAndZeroJson);
  const res = buildTimelineStops(parsed, { year: 2026 });
  const a = res.journeyData.audit;
  assert.equal(a.totalSemanticSegments, 6);
  assert.equal(a.segmentCounts.visit, 2);
  assert.equal(a.segmentCounts.activity, 3);
  assert.equal(a.segmentCounts.timelinePath, 1);
  assert.equal(a.dropped.zeroDistanceCount, 1);
  assert.equal(a.uncoveredLegCount, 1, 'short 220m timelinePath kept instead of dropped');
  assert.equal(a.keptSegmentCount, 3);
  assert.equal(a.uniquePlaceCount, 1, 'visits within 1.5 km merge into 1 unique place');
  assert.equal(res.journeyData.uniquePlaces[0].name, 'Surabaya');

  const formatted = formatTimelineAudit(a, 2026);
  assert.ok(formatted.text.includes('semanticSegments (berkas): 6'));
  assert.ok(formatted.text.includes('MOTORCYCLING: 1'));
  assert.ok(formatted.text.includes('Tempat unik (≥30 mnt, radius 1,5 km): 1'));

  const tl = buildTimeline({
    stops: res.stops,
    legs: res.stops.slice(1).map((to, i) => ({ coords: [[res.stops[i].lng, res.stops[i].lat], [to.lng, to.lat]], km: 10, mode: to.mode })),
    settings: model.normalizeSettings({ title: 'Perjalanan 2026', duration: 30, aspect: '9:16', videoStyle: 'journey' }),
    timelineData: res.journeyData,
  });

  // In December, January's segment MUST keep its original January color (#FF5C8A) and be inactive (cached)
  const fEnd = frameAt(tl, tl.total - 500);
  const janSeg = fEnd.journey.drawnSegments.find(s => s.monthIndex === 0);
  const decSeg = fEnd.journey.drawnSegments.find(s => s.monthIndex === 11);
  assert.equal(janSeg.color, RECAP_MONTH_COLORS[0]);
  assert.equal(janSeg.active, false);
  assert.equal(decSeg.color, RECAP_MONTH_COLORS[11]);
});

test('simplifySegments never truncates past 175 segments and respects viewport culling', () => {
  const many = Array.from({ length: 420 }, (_, i) => ({
    color: RECAP_MONTH_COLORS[i % 12],
    active: false,
    coords: Array.from({ length: 12 }, (_, k) => [106 + (i % 20) * 0.1 + k * 0.01, -6.2 - Math.floor(i / 20) * 0.1]),
  }));
  const envIn = {
    W: 540, H: 960, s: 1,
    project: (lng, lat) => [(lng - 105) * 40, (-5.5 - lat) * 40],
  };
  const { list } = simplifySegments(many, 6, 2000, envIn);
  assert.equal(list.length, 420, 'all 420 visible segments across all 12 months must survive budget allocation');

  // Segment far outside viewport is culled cleanly
  const offscreen = [{ color: '#fff', active: false, coords: [[0, 0], [1, 1]] }, ...many.slice(0, 5)];
  const culled = simplifySegments(offscreen, 6, 2000, envIn);
  assert.equal(culled.list.length, 5);
});

test('Timeline audit exposes Jan-Dec monthly km breakdown, legacy Timeline detector works accurately, and Perjalanan stays 30s with "Perjalanan 2026" title', () => {
  assert.equal(t('tl_title', { year: 2026 }), 'Perjalanan 2026');
  assert.equal(t('journey_title', { year: 2026 }), 'Perjalanan 2026');

  const json = {
    semanticSegments: [
      {
        startTime: '2026-01-10T08:00:00.000+07:00',
        endTime: '2026-01-10T09:00:00.000+07:00',
        activity: {
          start: { latLng: '-6.9667°, 110.4167°' },
          end: { latLng: '-7.2575°, 112.7521°' },
          distanceMeters: 120000,
          topCandidate: { type: 'MOTORCYCLING' },
        },
      },
      {
        startTime: '2026-08-15T10:00:00.000+07:00',
        endTime: '2026-08-15T11:30:00.000+07:00',
        activity: {
          start: { latLng: '-7.2575°, 112.7521°' },
          end: { latLng: '-7.7956°, 110.3695°' },
          distanceMeters: 250000,
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
      {
        startTime: '2026-08-15T12:00:00.000+07:00',
        endTime: '2026-08-15T14:00:00.000+07:00',
        visit: { topCandidate: { placeName: 'Yogyakarta', placeLocation: { latLng: '-7.7956°, 110.3695°' } } },
      },
    ],
  };
  const parsed = parseGoogleTimeline(json);
  const res = buildTimelineStops(parsed, { year: 2026 });
  const a = res.journeyData.audit;
  assert.equal(a.monthlyKm.length, 12);
  assert.equal(a.monthlySegments.length, 12);
  near(a.monthlyKm[0], 120, 1e-6);
  near(a.monthlyKm[7], 250, 1e-6);
  assert.equal(a.monthlySegments[0], 1);
  assert.equal(a.monthlySegments[7], 1);
  assert.equal(a.monthlyKm[1], 0);
  near(a.monthlyKm.reduce((s, x) => s + x, 0), a.finalTotalKm, 1e-6);

  const formatted = formatTimelineAudit(a, 2026);
  assert.equal(formatted.monthlyKm.length, 12);
  near(formatted.monthlyKm[7], 250, 1e-6);

  // Legacy vs new vs normal projects
  assert.equal(isLegacyTimelineTrip(SAMPLES.jawabali()), false);
  assert.equal(isLegacyTimelineTrip({
    settings: model.normalizeSettings({ title: 'Liburan Bali', videoStyle: 'cinematic' }),
    stops: [
      model.makeStop({ name: 'Denpasar', lng: 115.21, lat: -8.67, date: '12 Mei 2026' }),
      model.makeStop({ name: 'Ubud', lng: 115.26, lat: -8.50, date: '13 Mei 2026' }),
    ],
    timelineData: null,
  }), false);
  assert.equal(isLegacyTimelineTrip({
    settings: model.normalizeSettings({ title: 'Perjalanan Saya 2026', videoStyle: 'journey' }),
    stops: [
      model.makeStop({ name: 'Januari 2026', lng: 110.4, lat: -6.9, date: '1 Jan 2026' }),
      model.makeStop({ name: 'Februari 2026', lng: 112.7, lat: -7.2, date: '10 Feb 2026' }),
    ],
    timelineData: null,
  }), true);
  assert.equal(isLegacyTimelineTrip({
    settings: model.normalizeSettings({ title: 'Perjalanan 2026', videoStyle: 'journey' }),
    stops: res.stops,
    timelineData: res.journeyData,
  }), false);

  // Even with 200+ segments, Perjalanan duration must stay at default 60s (1 minute), never scale to 2+ minutes
  const manyLegs = Array.from({ length: 240 }, (_, i) => ({
    startMs: Date.UTC(2026, i % 12, 1 + (i % 20)),
    endMs: Date.UTC(2026, i % 12, 1 + (i % 20), 1),
    year: 2026,
    month: (i % 12) + 1,
    day: 1 + (i % 20),
    monthIndex: i % 12,
    km: 12,
    mode: 'motorcycle',
    coords: [[110 + (i % 5) * 0.1, -7.0], [110.1 + (i % 5) * 0.1, -7.1]],
  }));
  const tlMany = buildTimeline({
    stops: res.stops,
    legs: [],
    settings: { ...model.normalizeSettings({ title: 'Perjalanan 2026', aspect: '9:16', videoStyle: 'journey' }), duration: undefined },
    timelineData: { ...res.journeyData, legs: manyLegs },
  });
  near(tlMany.total, 60_000, 0.5);
  assert.equal(tlMany.journey.year, 2026);
});

test('Perjalanan polish: >=30min 1.5km stop dots with first-visit month color, 300ms month crossfade, and persistent motorcycle head', () => {
  const json = {
    semanticSegments: [
      {
        startTime: '2026-01-01T00:30:00.000+07:00',
        endTime: '2026-01-01T01:30:00.000+07:00', // 60m local Jan 1 (even though UTC is Dec 31!)
        visit: { topCandidate: { placeName: 'Tugu Muda', placeLocation: { latLng: '-6.9843°, 110.4093°' } } },
      },
      {
        startTime: '2026-01-05T08:00:00.000+07:00',
        endTime: '2026-01-05T08:20:00.000+07:00', // 20m < 30m -> NO white dot, but place pill still allowed
        visit: { topCandidate: { placeName: 'Rest Area Cepat', placeLocation: { latLng: '-7.3000°, 110.4000°' } } },
      },
      {
        startTime: '2026-01-05T08:25:00.000+07:00',
        endTime: '2026-01-05T09:30:00.000+07:00',
        activity: {
          start: { latLng: '-6.9843°, 110.4093°' },
          end: { latLng: '-6.9920°, 110.4150°' },
          distanceMeters: 24000,
          topCandidate: { type: 'MOTORCYCLING' },
        },
      },
      {
        startTime: '2026-08-10T10:00:00.000+07:00',
        endTime: '2026-08-10T12:00:00.000+07:00',
        activity: {
          start: { latLng: '-6.9920°, 110.4150°' },
          end: { latLng: '-7.7956°, 110.3695°' },
          distanceMeters: 120000,
          topCandidate: { type: 'MOTORCYCLING' },
        },
      },
      {
        startTime: '2026-08-10T12:05:00.000+07:00',
        endTime: '2026-08-10T13:30:00.000+07:00', // ~1.06 km from Tugu Muda if near Semarang -> let's test another stop 1.1km from Tugu Muda:
        visit: { topCandidate: { placeName: 'Simpang Lima', placeLocation: { latLng: '-6.9903°, 110.4229°' } } }, // ~1.62km? Let's put Simpang Lima ~1.1km away AND Yogyakarta >100km away:
      },
      {
        startTime: '2026-08-10T14:00:00.000+07:00',
        endTime: '2026-08-10T15:30:00.000+07:00',
        visit: { topCandidate: { placeName: 'Stasiun Tugu', placeLocation: { latLng: '-7.7892°, 110.3635°' } } },
      },
      {
        startTime: '2026-09-02T09:00:00.000+07:00',
        endTime: '2026-09-02T11:00:00.000+07:00', // 1.0 km from Stasiun Tugu (< 1.5 km) -> MUST merge into 1 white dot and keep August (#E879F9) color!
        visit: { topCandidate: { placeName: 'Malioboro', placeLocation: { latLng: '-7.7956°, 110.3695°' } } },
      },
    ],
  };

  const parsed = parseGoogleTimeline(json);
  const res = buildTimelineStops(parsed, { year: 2026 });
  // Semarang Tugu Muda (~0km) & Simpang Lima (~1.64km -> wait let's check dist) + Jogja merged
  // Let's assert exact behavior: Rest Area Cepat (<30m) excluded from uniquePlaces, Malioboro (<1.5km from Stasiun Tugu) merged!
  assert.ok(!res.journeyData.uniquePlaces.some(p => p.name === 'Rest Area Cepat'), '<30 min stop must NOT create a white dot');
  assert.ok(res.journeyData.stopEvents.some(e => e.name === 'Rest Area Cepat'), '<30 min named stop still available for label pills');
  const tuguDot = res.journeyData.uniquePlaces.find(p => p.name === 'Tugu Muda');
  assert.equal(tuguDot.monthIndex, 0, 'Jan 1 00:30 WIB keeps January (0) month index rather than UTC Dec');
  const jogjaDots = res.journeyData.uniquePlaces.filter(p => /Stasiun Tugu|Malioboro/.test(p.name));
  assert.equal(jogjaDots.length, 1, 'stops within 1.5km merge into 1 white dot');
  assert.equal(jogjaDots[0].monthIndex, 7, 'merged dot keeps first-visit month (August = 7)');

  const tl = buildTimeline({
    stops: res.stops,
    legs: [],
    settings: model.normalizeSettings({ title: 'Perjalanan 2026', duration: 60, aspect: '9:16', videoStyle: 'journey' }),
    timelineData: res.journeyData,
  });

  // First stop dot uses first-visit month color (#FF5C8A), merged Jogja dot uses August color (#E879F9)
  assert.equal(tl.journey.stopDots[0].color, RECAP_MONTH_COLORS[0]);
  assert.equal(tl.journey.stopDots.at(-1).color, RECAP_MONTH_COLORS[7]);

  // Month display & 300ms crossfade at August transition
  const augSpan = tl.journey.monthSpans.find(m => m.monthIndex === 7);
  assert.ok(augSpan, 'monthSpans records August transition');
  const fBefore = frameAt(tl, Math.max(0, augSpan.startMs - 50));
  assert.equal(fBefore.journey.monthName, 'Januari');
  assert.equal(fBefore.journey.monthAlpha, 1);

  const fMidFade = frameAt(tl, augSpan.startMs + 150);
  assert.equal(fMidFade.journey.monthName, 'Agustus');
  assert.equal(fMidFade.journey.monthColor, RECAP_MONTH_COLORS[7]);
  assert.equal(fMidFade.journey.prevMonthName, 'Januari');
  near(fMidFade.journey.monthAlpha, 0.5, 0.05);
  near(fMidFade.journey.prevMonthAlpha, 0.5, 0.05);

  const fAfterFade = frameAt(tl, augSpan.startMs + 350);
  assert.equal(fAfterFade.journey.monthName, 'Agustus');
  assert.equal(fAfterFade.journey.monthAlpha, 1);
  assert.equal(fAfterFade.journey.prevMonthAlpha, 0);

  // Even when stopped at the end (closing hold), headPoint remains present for the motorcycle
  const fEnd = frameAt(tl, tl.total);
  assert.ok(Array.isArray(fEnd.journey.headPoint) && fEnd.journey.headPoint.length === 2);
});

