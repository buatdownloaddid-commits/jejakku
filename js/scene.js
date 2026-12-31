/* Everything drawn over the map: pins, names, the vehicle, title, captions,
   photos, the closing summary. One function, drawScene(), used for preview and
   export alike. All sizes are in design units, scaled by `s`. */
import { clamp, easeOutBack, easeOutCubic, hexA, lerp } from './util.js';
import { iconImage, iconShadow } from './icons.js';
import { MODES } from './model.js';
import { balanceLines, ellipsize } from './text.js';
import { DARK_STYLES, creditLine, spaceOf } from './styles.js';
import { t } from './strings.js';
import { simplifyByZoom } from './geo.js';

const CJK_SANS = '"PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Microsoft YaHei",sans-serif';
const CJK_SERIF = '"Songti SC","Noto Serif CJK SC","STSong","SimSun",serif';
// each typeface set: display face for titles and places, text face for the rest
export const FACES = {
  modern: { display: (px, w = 700) => `${w} ${px}px "Bricolage Grotesque",${CJK_SANS}`, text: (px, w = 500) => `${w} ${px}px "Instrument Sans",${CJK_SANS}`, scale: 1, track: '-0.02em', caps: false },
  editorial: { display: px => `400 ${px}px "Instrument Serif",${CJK_SERIF}`, text: (px, w = 500) => `${w} ${px}px "Instrument Sans",${CJK_SANS}`, scale: 1.16, track: '-0.01em', caps: false },
  expedition: { display: px => `700 ${px}px "Barlow Condensed",${CJK_SANS}`, text: (px, w = 500) => `${w > 500 ? 600 : 500} ${px}px "Barlow",${CJK_SANS}`, scale: 1.12, track: '0.015em', caps: true },
};
export const FONT_LOADS = ['700 20px "Bricolage Grotesque"', '500 20px "Instrument Sans"', '600 20px "Instrument Sans"', '400 20px "Instrument Serif"', '700 20px "Barlow Condensed"', '500 20px "Barlow"', '600 20px "Barlow"'];
export const loadFonts = () => Promise.all(FONT_LOADS.map(f => document.fonts.load(f, 'Aéł').catch(() => {})));

// text and veils follow the basemap: light ink on dark maps, dark on light
const TONES = {
  dark: { ink: '#ffffff', soft: a => `rgba(255,255,255,${a})`, veil: a => `rgba(6,8,10,${a})`, halo: a => `rgba(0,0,0,${a})`, card: 'rgba(12,14,16,.8)', rim: 'rgba(255,255,255,.13)', edge: 'rgba(8,11,14,.72)' },
  light: { ink: '#211d18', soft: a => `rgba(33,29,24,${a})`, veil: a => `rgba(247,243,235,${Math.min(1, a * 1.32)})`, halo: a => `rgba(255,252,245,${a})`, card: 'rgba(253,251,246,.94)', edge: 'rgba(255,253,248,.88)' },
};
const toneOf = settings => TONES[DARK_STYLES.has(settings.style) ? 'dark' : 'light'];
const MI = 0.621371;
export const distance = (km, units) => {
  const v = units === 'mi' ? km * MI : km;
  return {
    n: v < 9.95
      ? v.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
      : Math.round(v).toLocaleString('id-ID'),
    u: t(units),
  };
};

function rounded(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function shadow(ctx, color, blur, dy = 0) { ctx.shadowColor = color; ctx.shadowBlur = blur; ctx.shadowOffsetY = dy; }
const noShadow = ctx => { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; };
function icon(ctx, name, color, x, y, size) {
  const img = iconImage(name, color);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
}

/* env: { W, H, s, settings, stops, project(lng,lat)→[x,y] in canvas px, occluded, bearing, pitch } */
export function drawScene(ctx, tl, f, env) {
  const { W, H, s, settings } = env, face = FACES[settings.typeface], T = (env.tone = toneOf(settings));
  const tall = H > W * 1.15, m = (tall ? 34 : 38) * s;
  const title = str => (face.caps ? str.toUpperCase() : str);
  const vstyle = settings.videoStyle || 'cinematic';

  // Minimal style: map and route line only, no text or card overlays.
  if (vstyle === 'minimal') return;

  // Rekap Bulanan: exact cardless night-satellite yearly recap style.
  if (vstyle === 'recap' && f.recap) {
    drawRecapScene(ctx, tl, f, env, face);
    return;
  }

  // Perjalanan: natural daytime satellite, waving Indonesian flag, top-down motorcycle,
  // place pills, bottom date + black km pill, and sliding black closing card.
  if (vstyle === 'journey' && f.journey) {
    drawJourneyScene(ctx, tl, f, env);
    return;
  }

  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';

  // the frame's own chrome fades while a full-screen card is up
  const card = Math.max(f.title?.a || 0, f.stats?.a || 0);
  drawPins(ctx, tl, f, env, face, 1 - card * 0.85, false);
  if (f.pulse) drawPulse(ctx, f, env, tl);
  if (f.vehicle) drawVehicle(ctx, f.vehicle, env);

  if (f.photos) drawPhotos(ctx, tl, f.photos, env, face, m, tall);

  // a soft floor under the captions, so they read on any basemap
  const foot = Math.max(f.caption?.a || 0, f.place?.a || 0);
  if (foot > 0.01) {
    const h = H * (tall ? 0.24 : 0.34), g = ctx.createLinearGradient(0, H - h, 0, H);
    g.addColorStop(0, T.veil(0)); g.addColorStop(1, T.veil(0.62 * foot));
    ctx.fillStyle = g; ctx.fillRect(0, H - h, W, h);
    ctx.save(); ctx.translate(m + 150 * s, H - m - 14 * s); ctx.scale(1, 0.3);
    const r = 330 * s, spot = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    spot.addColorStop(0, T.veil(0.66 * foot)); spot.addColorStop(0.5, T.veil(0.5 * foot)); spot.addColorStop(1, T.veil(0));
    ctx.fillStyle = spot; ctx.fillRect(-r, -r, r * 2, r * 2); ctx.restore();
  }
  if (settings.counter && tl.legs.length) drawCounter(ctx, f, env, face, m, 1 - Math.max(card, f.photos?.a || 0));
  if (f.caption) drawCaption(ctx, tl, f.caption, env, face, m);
  if (f.place) drawPlace(ctx, tl, f.place, env, face, m, title, !!(f.photos || f.note));
  if (f.note) drawNote(ctx, tl.stops[f.note.stop], f.note.a, env, face, m);
  if (f.title) drawTitle(ctx, f.title, env, face, m, title);
  if (f.stats) drawStats(ctx, tl, f.stats, env, face, m, title, tall);

  if (settings.watermark.trim()) {
    ctx.font = face.text(13.5 * s, 600); ctx.textAlign = 'right';
    ctx.globalAlpha = 0.85; ctx.fillStyle = T.ink; shadow(ctx, T.halo(0.5), 6 * s);
    ctx.fillText(settings.watermark.trim(), W - m, m + 11 * s);
    noShadow(ctx); ctx.textAlign = 'left';
  }
  if (f.credit > 0.01) {
    ctx.globalAlpha = 0.62 * f.credit; ctx.font = face.text(9 * s, 500); ctx.fillStyle = T.ink; ctx.textAlign = 'center';
    shadow(ctx, T.halo(0.7), 4 * s);
    ctx.fillText(creditLine(settings.style, settings.terrain), W / 2, H - 11 * s);
    noShadow(ctx);
  }
  ctx.restore();
}

/* ---- behind the globe: empty space, with a few faint stars on dark maps that
   drift as the planet turns ---- */
const STARS = Array.from({ length: 170 }, (_, i) => { const r = k => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); }; return [r(1), r(2), 0.4 + r(3) ** 3 * 1.1, 0.12 + r(4) * 0.5]; });
export function drawSpace(ctx, W, H, s, settings, lng) {
  ctx.fillStyle = spaceOf(settings.style); ctx.fillRect(0, 0, W, H);
  if (!settings.globe || !DARK_STYLES.has(settings.style)) return;
  ctx.fillStyle = '#dfe8f2';
  for (const [x, y, r, a] of STARS) {
    ctx.globalAlpha = a;
    ctx.beginPath(); ctx.arc((((x - lng * 0.0011 * r) % 1) + 1) % 1 * W, y * H, r * s, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ---- pins and names ---- */
// Names sit on whichever side stays clear of the other stops, decided once
// from the overview so they never hop about mid-shot.
// They also keep off the route: `routes` holds, per stop, its screen position
// as seen while the film is there, and the points of the route around it.
export function labelSides(tl, pts, routes = []) {
  return pts.map(([x, y], i) => {
    let left = 0, right = 0;
    for (const [u, v] of routes[i]?.near || []) { const dx = u - routes[i].at[0]; if (Math.abs(v - routes[i].at[1]) < 12 && Math.abs(dx) > 8 && Math.abs(dx) < 110) dx > 0 ? right += 0.006 : left += 0.006; }
    pts.forEach(([u, v], j) => { if (j !== i && Math.abs(v - y) < 34 && Math.hypot(u - x, v - y) > 3) { if (u > x && u - x < 170) right += 1 / (u - x); if (u < x && x - u < 170) left += 1 / (x - u); } });
    return right > left ? 'left' : 'right';
  });
}
// The space each pin and its name will take: [lng, lat, left, right], in stage pixels.
export function labelBoxes(tl, sides, settings) {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d'); ctx.font = FACES[settings.typeface].text(14, 600);
  return tl.stops.map((st, i) => {
    const w = settings.labels ? 18 + ctx.measureText(ellipsize(ctx, st.name.split(',')[0], 190)).width : 0;
    return [st.lng, st.lat, sides[i] === 'left' && w ? -w : -10, sides[i] === 'left' || !w ? 10 : w];
  });
}
function drawPins(ctx, tl, f, env, face, alpha, recap = false) {
  const { W, H, s, settings, stops, tone: T } = env, accent = settings.accent, drawn = new Set(), boxes = [];
  const maxLabels = recap ? 8 : Infinity;
  const padX = recap ? 10 * s : 3 * s;
  const padY = recap ? 6 * s : 0;
  // In recap mode, keep labels out from behind the top header card
  const minLabelY = recap ? 132 * s : 0;
  let labelsShown = 0;
  // latest arrivals claim label space first
  for (let i = Math.min(f.reached, stops.length) - 1; i >= 0; i--) {
    const st = stops[i], key = `${st.lng.toFixed(3)},${st.lat.toFixed(3)}`;
    if (drawn.has(key) || env.occluded(st.lng, st.lat)) continue;
    drawn.add(key);
    const [x, y] = env.project(st.lng, st.lat);
    if (x < -60 || x > W + 60 || y < -60 || y > H + 60) continue;
    const k = f.pop(i), r = 6.2 * s * (i === f.reached - 1 ? easeOutBack(k) : 1);
    ctx.globalAlpha = alpha * Math.min(1, k * 3);
    shadow(ctx, 'rgba(0,0,0,.45)', 7 * s, 2 * s);
    ctx.beginPath(); ctx.arc(x, y, Math.max(0, r + 2.6 * s), 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
    noShadow(ctx);
    ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, 7); ctx.fillStyle = accent; ctx.fill();
    // In cinematic mode the current stop is already named by the place title
    if (!settings.labels || labelsShown >= maxLabels || (!recap && f.place && f.place.stop === i && f.place.a > 0.4 && !f.stats)) continue;
    if (recap && y < minLabelY) continue;
    const fs = 14 * s;
    ctx.font = face.text(fs, 600);
    const text = ellipsize(ctx, st.name.split(',')[0], 190 * s), w = ctx.measureText(text).width, gap = 14 * s + makeWay(f, env, x, y) * 13 * s;
    let side = env.sides?.[i] || 'right';
    if (side === 'right' && x + gap + w > W - 8 * s) side = 'left'; else if (side === 'left' && x - gap - w < 8 * s) side = 'right';
    const lx = side === 'right' ? x + gap : x - gap - w;
    const box = [lx - padX, y - fs * 0.85 - padY, lx + w + padX, y + fs * 0.85 + padY];
    if (boxes.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    boxes.push(box);
    labelsShown++;
    ctx.lineJoin = 'round'; ctx.lineWidth = (recap ? 4.2 : 3.6) * s; ctx.strokeStyle = recap ? 'rgba(6, 14, 26, 0.88)' : T.edge;
    ctx.strokeText(text, lx, y + fs * 0.35);
    ctx.fillStyle = recap ? '#f2f7ff' : T.ink; ctx.fillText(text, lx, y + fs * 0.35);
  }
  ctx.globalAlpha = 1;
}
// a name steps aside while the vehicle stands on its pin
function makeWay(f, env, x, y) {
  if (!f.vehicle) return 0;
  const [vx, vy] = env.project(f.vehicle.at[0], f.vehicle.at[1]), k = clamp(1.35 - Math.hypot(vx - x, vy - y) / (26 * env.s), 0, 1);
  return k * k * (3 - 2 * k) * (f.vehicle.fade ?? 1);
}
function drawPulse(ctx, f, env, tl) {
  const st = tl.stops[f.pulse.stop]; if (env.occluded(st.lng, st.lat)) return;
  const [x, y] = env.project(st.lng, st.lat), { s } = env, k = f.pulse.k;
  ctx.beginPath(); ctx.ellipse(x, y, (10 + 46 * k) * s, (10 + 46 * k) * s * Math.max(0.35, Math.cos(env.pitch * Math.PI / 180)), 0, 0, 7);
  ctx.strokeStyle = hexA(env.settings.accent, 0.7 * (1 - k)); ctx.lineWidth = 3 * s * (1 - k * 0.6); ctx.stroke();
}

/* ---- the vehicle: a clean white glyph with a rim and a cast shadow.
   Planes rise off their shadow as they climb, turn with the route, and are
   foreshortened when the camera tilts; ground vehicles stay upright. ---- */
function drawVehicle(ctx, v, env) {
  if (env.occluded(v.at[0], v.at[1])) return;
  const { s } = env, air = !!MODES[v.mode].directional, alt = air ? v.alt : 0, [x, y0] = env.project(v.at[0], v.at[1]);
  const size = (air ? 42 : 36) * s * (1 + 0.42 * alt), squash = air ? lerp(1, Math.cos(env.pitch * Math.PI / 180), 0.75) : 1;
  const rot = air ? (v.heading - env.bearing) * Math.PI / 180 : 0, lift = (air ? 4 + 16 * alt : 0) * s, y = y0 - lift * Math.sin(env.pitch * Math.PI / 180);
  const place = (dx, dy, draw) => { ctx.save(); ctx.translate(x + dx, y + dy); ctx.scale(1, squash); ctx.rotate(rot); draw(); ctx.restore(); };
  const stamp = (color, dx, dy) => place(dx, dy, () => icon(ctx, v.mode, color, 0, 0, size));
  const a = v.fade ?? 1;
  const drop = (3 + 15 * alt) * s;
  ctx.save();
  ctx.globalAlpha = (0.55 - 0.25 * alt) * a;
  const cast = iconShadow(v.mode), cs = size * 1.5 * (1 + 0.12 * alt);
  if (cast.complete && cast.naturalWidth) place(drop * 0.45, drop, () => ctx.drawImage(cast, -cs / 2, -cs / 2, cs, cs));
  ctx.globalAlpha = 0.9 * a;
  const o = 1.4 * s;
  for (const [dx, dy] of [[-o, 0], [o, 0], [0, -o], [0, o]]) stamp('#1d2730', dx, dy);
  ctx.globalAlpha = a;
  stamp('#ffffff', 0, 0);
  ctx.restore();
}

/* ---- lower third ---- */
function drawCaption(ctx, tl, c, env, face, m) {
  const { W, H, s, settings, tone: T } = env, leg = tl.legs[c.leg], short = n => n.split(',')[0];
  const y = H - m, rise = (1 - easeOutCubic(c.a)) * 10 * s, maxW = Math.min(W - m * 2, 460 * s);
  ctx.save(); ctx.globalAlpha = c.a; ctx.translate(0, rise);
  const chip = 42 * s;
  rounded(ctx, m, y - chip, chip, chip, 10 * s); ctx.fillStyle = settings.accent; ctx.fill();
  icon(ctx, leg.mode, '#ffffff', m + chip / 2, y - chip / 2, 26 * s);
  const x = m + chip + 13 * s, d = distance(leg.km, settings.units);
  shadow(ctx, T.halo(0.6), 7 * s, 1 * s);
  ctx.font = face.text(14 * s, 600); ctx.fillStyle = T.soft(0.9);
  ctx.fillText(`${t('m_' + leg.mode)}  ·  ${d.n} ${d.u}`, x, y - 24 * s);
  ctx.font = face.text(20 * s, 600); ctx.fillStyle = T.ink;
  const room = maxW - chip - 13 * s, arrow = 27 * s, half = (room - arrow) / 2;
  const na = ctx.measureText(short(leg.from.name)).width, nb = ctx.measureText(short(leg.to.name)).width;
  const from = ellipsize(ctx, short(leg.from.name), Math.max(half, room - arrow - nb)), to = ellipsize(ctx, short(leg.to.name), Math.max(half, room - arrow - na));
  ctx.fillText(from, x, y - 2.5 * s);
  const ax = x + ctx.measureText(from).width + 8 * s, ay = y - 9 * s;
  ctx.strokeStyle = T.soft(0.85); ctx.lineWidth = 1.9 * s; ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + 11 * s, ay); ctx.moveTo(ax + 7.2 * s, ay - 3.6 * s); ctx.lineTo(ax + 11 * s, ay); ctx.lineTo(ax + 7.2 * s, ay + 3.6 * s); ctx.stroke();
  ctx.fillText(to, ax + arrow - 8 * s, y - 2.5 * s);
  noShadow(ctx);
  // leg progress, ruled under the whole block
  const ruleY = y + 11 * s, ruleW = Math.max(chip + 13 * s + ctx.measureText(from).width + arrow + ctx.measureText(to).width, 190 * s);
  ctx.fillStyle = T.soft(0.25); ctx.fillRect(m, ruleY, ruleW, 2 * s);
  ctx.fillStyle = settings.accent; ctx.fillRect(m, ruleY, ruleW * c.p, 2 * s);
  ctx.restore();
}
function drawPlace(ctx, tl, p, env, face, m, title, busy) {
  const { W, H, s, settings, stops, tone: T } = env, st = stops[p.stop], k = easeOutCubic(p.k);
  const [head, ...rest] = st.name.split(',').map(x => x.trim());
  const country = env.countryOf?.(st), sub = [st.date.trim(), country && country !== head ? country : rest[0]].filter(Boolean).join('  ·  ');
  ctx.save(); ctx.globalAlpha = p.a;
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
  let fs = (busy ? 34 : 50) * s * face.scale;
  ctx.font = face.display(fs); ctx.letterSpacing = face.track;
  const maxW = W - m * 2 - 14 * s, w0 = ctx.measureText(title(head)).width;
  if (w0 > maxW) { fs *= Math.max(0.5, maxW / w0); ctx.font = face.display(fs); }
  const name = ellipsize(ctx, title(head), maxW), base = H - m - (sub ? 27 * s : 2 * s);
  shadow(ctx, T.halo(0.45), 16 * s, 2 * s);
  ctx.fillStyle = T.ink; ctx.fillText(name, m + 14 * s, base + (1 - k) * 16 * s);
  ctx.letterSpacing = '0px';
  if (sub) { shadow(ctx, T.halo(0.6), 7 * s, 1 * s); ctx.font = face.text(17 * s, 600); ctx.fillStyle = T.soft(0.94); ctx.fillText(ellipsize(ctx, sub, maxW), m + 14 * s, H - m + (1 - k) * 10 * s); }
  noShadow(ctx);
  const top = base - fs * 0.74, h = (H - m + 3 * s - top) * k;
  ctx.fillStyle = settings.accent; ctx.fillRect(m, top, 4 * s, h);
  ctx.restore();
}

function drawCounter(ctx, f, env, face, m, alpha) {
  alpha *= clamp(f.km / 5, 0, 1);
  if (alpha < 0.02) return;
  const { s, settings, tone: T } = env, d = distance(f.km, settings.units);
  ctx.save(); ctx.globalAlpha = alpha;
  shadow(ctx, T.halo(0.55), 10 * s, 1 * s);
  ctx.font = face.display(34 * s * face.scale); ctx.letterSpacing = '0px'; ctx.fillStyle = T.ink; 
  ctx.fillText(d.n, m, m + 26 * s);
  const w = ctx.measureText(d.n).width;
  ctx.font = face.text(16 * s, 600); ctx.fillStyle = T.soft(0.92); ctx.fillText(d.u, m + w + 7 * s, m + 26 * s);
  ctx.restore();
}

/* ---- notes ---- */
function drawNote(ctx, st, a, env, face, m) {
  if (env.occluded(st.lng, st.lat)) return;
  const { W, H, s, tone: T } = env, [x, y] = env.project(st.lng, st.lat), fs = 16 * s, lh = fs * 1.45, pad = 17 * s;
  ctx.save(); ctx.globalAlpha = a;
  ctx.font = face.text(fs, 500);
  const lines = balanceLines(ctx, st.note.trim(), Math.min(320 * s, W - m * 2 - pad * 2), 7);
  const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + pad * 2, h = lines.length * lh + pad * 2 - 6 * s, floor = H - m - 100 * s;
  const spots = [[x + 26 * s, y - h / 2], [x - 26 * s - w, y - h / 2], [x - w / 2, y - 28 * s - h], [x - w / 2, y + 28 * s]];
  let [bx, by] = spots.find(([px, py]) => px >= m && px + w <= W - m && py >= m && py + h <= floor) || spots[2];
  bx = clamp(bx, m, W - m - w); by = clamp(by, m, Math.max(m, floor - h)) + (1 - easeOutCubic(a)) * 8 * s;
  shadow(ctx, 'rgba(0,0,0,.35)', 22 * s, 8 * s);
  rounded(ctx, bx, by, w, h, 12 * s); ctx.fillStyle = T.card; ctx.fill(); noShadow(ctx);
  if (T.rim) { ctx.strokeStyle = T.rim; ctx.lineWidth = s; ctx.stroke(); }
  ctx.fillStyle = T.ink;
  lines.forEach((l, i) => ctx.fillText(l, bx + pad, by + pad + lh * i + fs * 0.86));
  ctx.restore();
}

/* ---- photos: prints dropped onto a pile ---- */
const TILTS = [-2.6, 2.1, -1.2, 3, -3.2, 1.4, -2, 2.6];
function drawPhotos(ctx, tl, p, env, face, m, tall) {
  const { W, H, s, tone: T } = env, st = env.stops[p.stop], note = st.note.trim();
  ctx.save(); ctx.globalAlpha = p.a;
  ctx.fillStyle = T.veil(0.36); ctx.fillRect(0, 0, W, H);
  const top = m, floor = H - m - 96 * s, room = floor - top;
  // the note sits beside the pile on wide frames, under it on tall ones
  let nLines = [], nW = 0, nH = 0;
  const nfs = 17 * s, nlh = nfs * 1.5;
  if (note) {
    ctx.font = face.text(nfs, 500);
    nLines = balanceLines(ctx, note, tall ? W - m * 2 - 20 * s : Math.min(280 * s, W * 0.27), tall ? 4 : 8);
    nW = Math.max(...nLines.map(l => ctx.measureText(l).width)); nH = nLines.length * nlh;
  }
  const boxH = tall && note ? room - nH - 26 * s : room, cx = tall || !note ? W / 2 : W / 2 - (nW + 40 * s) / 2, cy = top + boxH / 2;
  const maxW = tall ? W * 0.8 : Math.min(W * 0.6, W - m * 2 - (note ? nW + 60 * s : 0));
  const b = 11 * s;
  for (let i = 0; i <= p.k; i++) {
    const img = st.photos[i]?.img; if (!img?.naturalWidth) continue;
    const cur = i === p.k, e = cur ? easeOutCubic(p.enter) : 1, sc = Math.min((maxW - b * 2) / img.naturalWidth, (boxH * 0.94 - b * 2) / img.naturalHeight);
    const w = img.naturalWidth * sc, h = img.naturalHeight * sc, tilt = TILTS[i % TILTS.length] * Math.PI / 180, z = cur ? lerp(1.12, 1, e) : 1;
    ctx.save();
    ctx.globalAlpha = p.a * (cur ? Math.min(1, p.enter * 2.2) : 1);
    ctx.translate(cx + (cur ? (1 - e) * 26 * s * (i % 2 ? -1 : 1) : 0), cy + (cur ? (1 - e) * 34 * s : 0));
    ctx.rotate(tilt * (cur ? lerp(2.2, 1, e) : 1)); ctx.scale(z, z);
    shadow(ctx, 'rgba(0,0,0,.5)', 26 * s, 10 * s);
    ctx.fillStyle = '#fbfaf6'; ctx.fillRect(-w / 2 - b, -h / 2 - b, w + b * 2, h + b * 2); noShadow(ctx);
    // a slow push inside the frame keeps still photos alive
    ctx.beginPath(); ctx.rect(-w / 2, -h / 2, w, h); ctx.clip();
    const push = 1 + 0.045 * (cur ? p.lt : 1);
    ctx.drawImage(img, -w / 2 * push, -h / 2 * push, w * push, h * push);
    ctx.restore();
  }
  if (nLines.length) {
    const first = st.photos[0]?.img, pw = first ? Math.min(maxW, (boxH * 0.94) / first.naturalHeight * first.naturalWidth) : 0;
    const nx = tall ? m + 10 * s : cx + pw / 2 + 40 * s, ny = tall ? top + boxH + 20 * s : cy - nH / 2;
    ctx.font = face.text(nfs, 500); ctx.fillStyle = T.ink; shadow(ctx, T.halo(0.6), 10 * s, 1 * s);
    nLines.forEach((l, i) => ctx.fillText(l, nx, ny + nlh * i + nfs));
    noShadow(ctx);
  }
  ctx.restore();
}

/* ---- opening title ---- */
function drawTitle(ctx, tt, env, face, m, title) {
  const { W, H, s, settings, tone: T } = env, k = easeOutCubic(tt.k), head = title(settings.title.trim()), sub = settings.subtitle.trim();
  ctx.save(); ctx.globalAlpha = tt.a;
  ctx.fillStyle = T.veil(0.44); ctx.fillRect(0, 0, W, H);
  let fs = (H > W ? 62 : 82) * s * face.scale, lines = [];
  ctx.letterSpacing = face.track;
  for (; head; fs *= 0.92) {
    ctx.font = face.display(fs, 700); lines = balanceLines(ctx, head, W - m * 2.4);
    if (lines.length <= (H > W ? 4 : 2) || fs < 26 * s) break;
  }
  const lh = fs * 1.02, blockH = lines.length * lh + (sub ? 40 * s : 0), y0 = H / 2 - blockH / 2;
  ctx.textAlign = 'center'; ctx.fillStyle = T.ink; shadow(ctx, T.halo(0.4), 26 * s, 3 * s);
  lines.forEach((l, i) => {
    const li = clamp(tt.k * 1.5 - i * 0.18, 0, 1);
    ctx.globalAlpha = tt.a * li;
    ctx.fillText(l, W / 2, y0 + lh * i + fs * 0.8 + (1 - easeOutCubic(li)) * 22 * s);
  });
  ctx.letterSpacing = '0px'; ctx.globalAlpha = tt.a * clamp(tt.k * 1.8 - 0.6, 0, 1);
  const ruleY = y0 + lines.length * lh + 9 * s;
  noShadow(ctx);
  if (lines.length) { ctx.fillStyle = settings.accent; ctx.fillRect(W / 2 - 28 * s * k, ruleY, 56 * s * k, 3 * s); }
  if (sub) { ctx.font = face.text(20 * s, 500); ctx.fillStyle = T.soft(0.9); shadow(ctx, T.halo(0.5), 10 * s); ctx.fillText(ellipsize(ctx, sub, W - m * 2), W / 2, ruleY + 35 * s); }
  ctx.restore();
}

/* ---- closing summary ---- */
function drawStats(ctx, tl, st, env, face, m, title, tall) {
  const { W, H, s, settings, tone: T } = env, k = easeOutCubic(st.k), total = tl.km[tl.km.length - 1], d = distance(total * k, settings.units);
  ctx.save(); ctx.globalAlpha = st.a;
  const g = ctx.createLinearGradient(0, tall ? H * 0.35 : H * 0.2, 0, H);
  g.addColorStop(0, T.veil(0)); g.addColorStop(0.55, T.veil(0.62)); g.addColorStop(1, T.veil(0.86));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const byMode = new Map(); tl.legs.forEach(l => byMode.set(l.mode, (byMode.get(l.mode) || 0) + l.km));
  const modes = [...byMode].sort((a, b) => b[1] - a[1]), places = new Set(tl.stops.map(x => `${x.lng.toFixed(2)},${x.lat.toFixed(2)}`)).size;
  const base = H - m - 22 * s, barY = base - 40 * s;

  // distance by transport, as one proportional bar with its key underneath
  const barW = W - m * 2, gap = 3 * s, floorW = 10 * s;
  const raw = modes.map(([, km]) => Math.max(floorW, km / total * barW)), scale = (barW - gap * (modes.length - 1)) / raw.reduce((a, b) => a + b, 0);
  let x = m;
  modes.forEach(([mode], i) => {
    const w = raw[i] * scale;
    ctx.fillStyle = i ? T.soft(Math.max(0.2, 0.62 - i * 0.14)) : settings.accent;
    rounded(ctx, x, barY, w * k, 6 * s, 3 * s); ctx.fill();
    x += w + gap;
  });
  x = m;
  modes.forEach(([mode, km], i) => {
    const e = distance(km, settings.units), label = `${e.n} ${e.u}`;
    ctx.font = face.text(13.5 * s, 600);
    const w = 23 * s + ctx.measureText(label).width;
    if (x + w > W - m) return;
    icon(ctx, mode, T.ink, x + 8 * s, base - 5 * s, 17 * s);
    ctx.fillStyle = T.soft(0.9); ctx.fillText(label, x + 23 * s, base);
    x += w + 20 * s;
  });

  // the headline: total distance, then stops and countries
  const big = (tall ? 78 : 92) * s * face.scale, hy = barY - 28 * s;
  const facts = [[places, t('s_stops')], tl.countries.length ? [tl.countries.length, t(tl.countries.length === 1 ? 's_country' : 's_countries')] : null].filter(Boolean);
  const factsW = facts.length * 100 * s;
  let numY = hy;
  if (tall) numY = hy - 58 * s;
  let bfs = big; ctx.font = face.display(bfs); ctx.letterSpacing = face.track;
  const full = distance(total, settings.units).n, avail = W - m * 2 - (tall ? 0 : factsW + 30 * s) - 50 * s;
  while (ctx.measureText(full).width > avail && bfs > 30 * s) { bfs *= 0.94; ctx.font = face.display(bfs); }
  ctx.fillStyle = T.ink; ctx.fillText(d.n, m - 3 * s, numY);
  const nw = ctx.measureText(d.n).width; ctx.letterSpacing = '0px';
  ctx.font = face.text(20 * s, 600); ctx.fillStyle = T.soft(0.8); ctx.fillText(d.u, m + nw + 8 * s, numY);
  if (settings.title.trim()) { ctx.font = face.text(16 * s, 600); ctx.fillStyle = T.soft(0.82); ctx.fillText(ellipsize(ctx, settings.title.trim(), W - m * 2), m, numY - bfs * 0.78 - 14 * s); }
  let fx = tall ? m : W - m - factsW;
  for (const [n, label] of facts) {
    ctx.font = face.display(38 * s * face.scale); ctx.fillStyle = T.ink; const v = String(Math.round(n * k)); ctx.fillText(v, fx, tall ? hy : hy);
    if (tall) { const vw = ctx.measureText(v).width; ctx.font = face.text(14 * s, 500); ctx.fillStyle = T.soft(0.78); ctx.fillText(label, fx + vw + 7 * s, hy); fx += vw + 30 * s + ctx.measureText(label).width; }
    else { ctx.font = face.text(13.5 * s, 500); ctx.fillStyle = T.soft(0.78); ctx.fillText(label, fx, hy - 38 * s * face.scale * 0.95); fx += 100 * s; }
  }
  ctx.restore();
}

const RECAP_FONT = (px, w = 700) => `${w} ${px}px "Bricolage Grotesque","Instrument Sans",system-ui,sans-serif`;
const MAX_RECAP_PTS = 2000;
const completedCache = { canvas: null, ctx: null, tl: null, vstyle: '', W: 0, H: 0, count: -1, style: '', cam: null, pts: 0, version: '' };
const renderStats = { drawnPts: 0, cacheHit: false };
export const getRenderStats = () => ({ ...renderStats });

const BBOX_CACHE = new WeakMap();
function coordsBbox(pts) {
  let b = BBOX_CACHE.get(pts);
  if (b) return b;
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], y = pts[i][1];
    if (x < minLng) minLng = x;
    if (x > maxLng) maxLng = x;
    if (y < minLat) minLat = y;
    if (y > maxLat) maxLat = y;
  }
  b = [minLng, minLat, maxLng, maxLat];
  BBOX_CACHE.set(pts, b);
  return b;
}

function segmentInView(pts, env) {
  if (!env?.project) return true;
  const [minLng, minLat, maxLng, maxLat] = coordsBbox(pts);
  const m = 32 * (env.s || 1);
  const corners = [
    env.project(minLng, minLat),
    env.project(maxLng, minLat),
    env.project(minLng, maxLat),
    env.project(maxLng, maxLat),
  ];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < 4; i++) {
    const [x, y] = corners[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= -m && minX <= env.W + m && maxY >= -m && minY <= env.H + m;
}

export function simplifySegments(segments, zoom, maxTotalPts, env = null) {
  if (!segments.length) return { list: [], totalPts: 0 };
  const visible = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.coords?.length >= 2 && segmentInView(seg.coords, env)) visible.push(seg);
  }
  if (!visible.length) return { list: [], totalPts: 0 };

  const rawTotal = visible.reduce((sum, seg) => sum + seg.coords.length, 0);
  const perSegBase = rawTotal > maxTotalPts ? Math.max(2, Math.floor(maxTotalPts / visible.length)) : maxTotalPts;
  const list = [];
  let used = 0;
  for (let i = 0; i < visible.length; i++) {
    const seg = visible[i];
    const pts = seg.coords;
    const minLeft = (visible.length - i - 1) * 2;
    const avail = Math.max(2, maxTotalPts - used - minLeft);
    const budget = Math.min(avail, Math.max(2, perSegBase));
    const simp = budget <= 2 || pts.length <= 2
      ? [pts[0], pts[pts.length - 1]]
      : simplifyByZoom(pts, zoom, budget, 1.35);
    if (simp.length >= 2) {
      list.push({ color: seg.color, active: seg.active, coords: simp });
      used += simp.length;
    }
  }
  return { list, totalPts: used };
}

function drawRecapSegmentBatch(ctx, segments, env) {
  const { s } = env;
  const lineW = 3.0 * s;     // ~6px at 1080×1920 (s = 2)
  const glowW = 7.4 * s;
  let drawnPts = 0;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const seg of segments) {
    const pts = seg.coords;
    if (!pts || pts.length < 2) continue;
    const projected = [];
    let lastX = -1e9, lastY = -1e9;
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = env.project(pts[i][0], pts[i][1]);
      if (i === 0 || i === pts.length - 1 || Math.abs(x - lastX) + Math.abs(y - lastY) > 0.75) {
        projected.push([x, y]);
        lastX = x;
        lastY = y;
      }
    }
    if (projected.length < 2) continue;
    drawnPts += projected.length;

    ctx.beginPath();
    ctx.moveTo(projected[0][0], projected[0][1]);
    for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i][0], projected[i][1]);

    // Two-pass glow: wide translucent line underneath + crisp core line on top (zero shadowBlur!)
    ctx.globalAlpha = seg.active ? 0.28 : 0.18;
    ctx.strokeStyle = seg.color;
    ctx.lineWidth = glowW;
    ctx.stroke();

    ctx.globalAlpha = seg.active ? 1 : 0.94;
    ctx.lineWidth = lineW;
    ctx.stroke();
  }
  ctx.restore();
  return drawnPts;
}

function ensureCompletedCache(tl, completed, f, env, drawBatch = drawRecapSegmentBatch) {
  const { W, H, s, settings } = env;
  const vstyle = settings.videoStyle || '';
  const c = f.cam;
  const sameSurface = !env.exporting && completedCache.canvas && completedCache.tl === tl
    && completedCache.vstyle === vstyle
    && completedCache.W === W && completedCache.H === H
    && completedCache.style === settings.style
    && completedCache.cam
    && Math.abs(completedCache.cam.zoom - c.zoom) <= 0.008
    && Math.abs(completedCache.cam.bearing - c.bearing) <= 0.2
    && Math.abs(completedCache.cam.pitch - c.pitch) <= 0.2;

  let sameCam = false;
  if (sameSurface) {
    const [ox, oy] = env.project(completedCache.cam.center[0], completedCache.cam.center[1]);
    const [nx, ny] = env.project(c.center[0], c.center[1]);
    sameCam = Math.hypot(nx - ox, ny - oy) <= 0.75 * s;
  }

  if (sameCam && completedCache.count === completed.length) {
    return true; // exact cache hit
  }

  const completedBudget = Math.max(Math.floor(MAX_RECAP_PTS * 0.8), completed.length * 2);

  // Incremental append when camera is stable and only new segments finished
  if (sameCam && completedCache.count > 0 && completed.length > completedCache.count) {
    const added = completed.slice(completedCache.count);
    const { list } = simplifySegments(added, c.zoom, Math.max(200, added.length * 8), env);
    completedCache.pts += drawBatch(completedCache.ctx, list, env);
    completedCache.count = completed.length;
    return true;
  }

  if (!completedCache.canvas || completedCache.W !== W || completedCache.H !== H) {
    completedCache.canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(W, H)
      : Object.assign(document.createElement('canvas'), { width: W, height: H });
    completedCache.ctx = completedCache.canvas.getContext('2d');
  }
  const octx = completedCache.ctx;
  octx.clearRect(0, 0, W, H);
  const { list } = simplifySegments(completed, c.zoom, completedBudget, env);
  completedCache.pts = drawBatch(octx, list, env);
  completedCache.tl = tl;
  completedCache.vstyle = vstyle;
  completedCache.W = W;
  completedCache.H = H;
  completedCache.count = completed.length;
  completedCache.style = settings.style;
  completedCache.cam = { center: [c.center[0], c.center[1]], zoom: c.zoom, bearing: c.bearing, pitch: c.pitch };
  return false;
}

function drawRecapHead(ctx, headPoint, color, alpha, env) {
  if (!headPoint || alpha < 0.01) return;
  const { W, H, s } = env;
  const [hx, hy] = env.project(headPoint[0], headPoint[1]);
  if (hx < -100 * s || hx > W + 100 * s || hy < -100 * s || hy > H + 100 * s) return;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Halo using layered translucent circles (zero shadowBlur!)
  ctx.fillStyle = hexA(color, 0.22);
  ctx.beginPath(); ctx.arc(hx, hy, 15 * s, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = hexA(color, 0.42);
  ctx.beginPath(); ctx.arc(hx, hy, 8.5 * s, 0, Math.PI * 2); ctx.fill();

  ctx.beginPath();
  ctx.arc(hx, hy, 4.2 * s, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // Upright dark circular motorcycle badge (~72px diameter at 1080×1920 → r = 18*s)
  const r = 18 * s;
  const cx = clamp(hx, r + 8 * s, W - r - 8 * s);
  const cy = clamp(hy - 26 * s, r + 8 * s, H - r - 8 * s);

  // Subtle drop disk instead of expensive shadowBlur
  ctx.beginPath();
  ctx.arc(cx, cy + 2.5 * s, r + 1.5 * s, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.30)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(12, 20, 34, 0.72)';
  ctx.fill();

  ctx.lineWidth = 3.0 * s;
  ctx.strokeStyle = color;
  ctx.stroke();

  // Always upright motorcycle icon, large & clear even in small previews
  icon(ctx, 'motorcycle', '#ffffff', cx, cy + 0.5 * s, 22 * s);
  ctx.restore();
}

const crispShadow = (ctx, dy = 1.5, color = 'rgba(0, 0, 0, 0.68)') => {
  ctx.shadowColor = color;
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = dy;
};

function drawRecapScene(ctx, tl, f, env) {
  const { W, H, s, settings } = env;
  const r = f.recap;
  const months = tl.recapMonths || [];

  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';

  // 1. Completed months cached on offscreen canvas; only redraw active month each frame
  const completed = [];
  const active = [];
  for (const seg of r.drawnSegments) {
    if (seg.active) active.push(seg); else completed.push(seg);
  }
  const hit = completed.length ? ensureCompletedCache(tl, completed, f, env) : false;
  if (completed.length && completedCache.canvas) ctx.drawImage(completedCache.canvas, 0, 0);

  const completedPts = completed.length ? completedCache.pts : 0;
  const activeBudget = Math.max(400, MAX_RECAP_PTS - completedPts);
  const { list: activeSimp } = simplifySegments(active, f.cam.zoom, activeBudget, env);
  const activePts = drawRecapSegmentBatch(ctx, activeSimp, env);
  renderStats.drawnPts = completedPts + activePts;
  renderStats.cacheHit = hit;

  // 2. Glowing white dot & upright 72px motorcycle badge (fades out during closing 2.5s)
  drawRecapHead(ctx, r.headPoint, r.monthColor, r.closingFadeOut, env);

  // 3. Dark gradients ONLY at top 18% and bottom 14% edges (middle stays completely clear)
  const topH = H * 0.18;
  const topGrad = ctx.createLinearGradient(0, 0, 0, topH);
  topGrad.addColorStop(0, 'rgba(4, 8, 16, 0.80)');
  topGrad.addColorStop(0.55, 'rgba(4, 8, 16, 0.42)');
  topGrad.addColorStop(1, 'rgba(4, 8, 16, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, topH);

  const botH = H * 0.14;
  const botGrad = ctx.createLinearGradient(0, H - botH, 0, H);
  botGrad.addColorStop(0, 'rgba(4, 8, 16, 0)');
  botGrad.addColorStop(0.45, 'rgba(4, 8, 16, 0.42)');
  botGrad.addColorStop(1, 'rgba(4, 8, 16, 0.80)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, H - botH, W, botH);

  // 4. Top centered overlay (bold sans-serif, enlarged for 1080×1920)
  const cx = W / 2;
  const dTotal = distance(r.cumulativeKm, settings.units);
  const totalText = `${dTotal.n} ${dTotal.u}`;
  const tripTitle = settings.title.trim() || t('untitled');

  ctx.textAlign = 'center';
  const maxTextW = W - 28 * s;

  // (1) Total cumulative km — ~96px at 1080×1920 (48 * s)
  let bigFs = 48 * s;
  ctx.font = RECAP_FONT(bigFs, 800);
  ctx.letterSpacing = '-0.025em';
  while (ctx.measureText(totalText).width > maxTextW && bigFs > 28 * s) {
    bigFs *= 0.94;
    ctx.font = RECAP_FONT(bigFs, 800);
  }
  const yTotal = 60 * s;
  crispShadow(ctx, 2 * s);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(totalText, cx, yTotal);
  ctx.letterSpacing = '0px';

  // (2) Bulan & tahun (~48px = 24*s) and (3) Judul (~36px = 18*s)
  const yLine2 = yTotal + 30 * s;
  const yLine3 = yLine2 + 24 * s;
  if (r.closingFadeOut > 0.01) {
    ctx.globalAlpha = r.closingFadeOut;
    ctx.font = RECAP_FONT(24 * s, 700);
    ctx.fillStyle = r.monthColor;
    crispShadow(ctx, 1.5 * s, 'rgba(0, 0, 0, 0.72)');
    ctx.fillText(ellipsize(ctx, r.monthLabel, maxTextW), cx, yLine2);

    ctx.font = RECAP_FONT(18 * s, 600);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    crispShadow(ctx, 1.2 * s, 'rgba(0, 0, 0, 0.72)');
    ctx.fillText(ellipsize(ctx, tripTitle, maxTextW), cx, yLine3);
    ctx.globalAlpha = 1;
  }
  if (r.closingFadeIn > 0.01) {
    ctx.globalAlpha = r.closingFadeIn;
    ctx.font = RECAP_FONT(24 * s, 700);
    ctx.fillStyle = '#ffffff';
    crispShadow(ctx, 1.5 * s, 'rgba(0, 0, 0, 0.72)');
    ctx.fillText(t('recap_trips', { n: r.tripCount.toLocaleString('id-ID') }), cx, yLine2);

    ctx.font = RECAP_FONT(18 * s, 600);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
    crispShadow(ctx, 1.2 * s, 'rgba(0, 0, 0, 0.72)');
    ctx.fillText(ellipsize(ctx, r.periodLabel, maxTextW), cx, yLine3);
    ctx.globalAlpha = 1;
  }
  noShadow(ctx);

  // (4) Month strip: Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des (~32px = 16*s)
  const stripPadX = 12 * s;
  const stripW = W - stripPadX * 2;
  const colW = stripW / 12;
  let stripFs = 16 * s;
  ctx.font = RECAP_FONT(stripFs, 700);
  const widestAbbr = Math.max(...months.map(mo => ctx.measureText(mo.abbr).width));
  if (widestAbbr > colW - 4 * s) {
    stripFs = Math.max(10.5 * s, stripFs * ((colW - 4 * s) / widestAbbr));
  }
  const yAbbr = yLine3 + 26 * s;
  const yBar = yAbbr + 6 * s;
  const barH = 4 * s;

  for (let i = 0; i < 12; i++) {
    const mo = months[i];
    if (!mo) continue;
    const xCenter = stripPadX + colW * (i + 0.5);
    const prog = r.stripProgress[i] || 0;
    const isActive = !r.isClosing && i === r.monthIndex;
    const isPast = r.isClosing || i < r.monthIndex;

    ctx.font = RECAP_FONT(stripFs, isActive ? 800 : 600);
    ctx.fillStyle = isActive ? '#ffffff' : isPast ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.36)';
    crispShadow(ctx, 1 * s, 'rgba(0, 0, 0, 0.72)');
    ctx.fillText(mo.abbr, xCenter, yAbbr);
    noShadow(ctx);

    // Thick colored bar underneath ONLY for months that have arrived
    if (prog > 0.001) {
      const fullBarW = Math.max(10 * s, colW - 6 * s);
      const bx = xCenter - fullBarW / 2;
      rounded(ctx, bx, yBar, fullBarW * clamp(prog, 0, 1), barH, barH / 2);
      ctx.fillStyle = mo.color;
      ctx.fill();
    }
  }

  // 5. Bottom centered overlay: "+142 km" (~68px at 1080×1920 = 34*s, bold sans-serif)
  if (r.closingFadeOut > 0.01) {
    const dm = distance(r.monthKm, settings.units);
    const deltaText = `+${dm.n} ${dm.u}`;
    ctx.globalAlpha = r.closingFadeOut;
    ctx.font = RECAP_FONT(34 * s, 800);
    ctx.letterSpacing = '-0.02em';
    ctx.fillStyle = r.monthColor;
    crispShadow(ctx, 2 * s, 'rgba(0, 0, 0, 0.78)');
    ctx.fillText(deltaText, cx, H - 40 * s);
    ctx.letterSpacing = '0px';
    noShadow(ctx);
    ctx.globalAlpha = 1;
  }

  // Optional user handle watermark
  if (settings.watermark.trim()) {
    ctx.font = RECAP_FONT(12 * s, 600);
    ctx.textAlign = 'center';
    ctx.globalAlpha = 0.70;
    ctx.fillStyle = '#ffffff';
    crispShadow(ctx, 1 * s, 'rgba(0, 0, 0, 0.65)');
    ctx.fillText(settings.watermark.trim(), cx, H - 14 * s);
    noShadow(ctx);
  }
  ctx.restore();
}

/* ---- Perjalanan ("journey"): natural satellite, procedural Indonesian flag,
   top-down motorcycle, place pills, black km pill, and sliding closing card ---- */
function drawIndonesianFlag(ctx, x, y, w, h, phase = 0, waveAmp = 1) {
  const strips = 18;
  const sw = w / strips;
  const amp = h * 0.08 * waveAmp;
  ctx.save();
  for (let i = 0; i < strips; i++) {
    const u0 = i / strips;
    const u1 = (i + 1) / strips;
    const dy0 = Math.sin(phase - u0 * 4.2) * amp * (0.2 + 0.8 * u0);
    const dy1 = Math.sin(phase - u1 * 4.2) * amp * (0.2 + 0.8 * u1);
    const x0 = x + u0 * w;
    const x1 = x + u1 * w + 0.4;
    const shade = Math.cos(phase - ((u0 + u1) * 0.5) * 4.2) * 0.08 * waveAmp;

    // Top half: Merah (#DC2626)
    ctx.beginPath();
    ctx.moveTo(x0, y + dy0);
    ctx.lineTo(x1, y + dy1);
    ctx.lineTo(x1, y + h * 0.5 + dy1);
    ctx.lineTo(x0, y + h * 0.5 + dy0);
    ctx.closePath();
    ctx.fillStyle = '#DC2626';
    ctx.fill();

    // Bottom half: Putih (#FFFFFF)
    ctx.beginPath();
    ctx.moveTo(x0, y + h * 0.5 + dy0);
    ctx.lineTo(x1, y + h * 0.5 + dy1);
    ctx.lineTo(x1, y + h + dy1);
    ctx.lineTo(x0, y + h + dy0);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    if (shade > 0.01 || shade < -0.01) {
      ctx.beginPath();
      ctx.moveTo(x0, y + dy0);
      ctx.lineTo(x1, y + dy1);
      ctx.lineTo(x1, y + h + dy1);
      ctx.lineTo(x0, y + h + dy0);
      ctx.closePath();
      ctx.fillStyle = shade > 0 ? `rgba(255,255,255,${shade})` : `rgba(0,0,0,${-shade * 1.4})`;
      ctx.fill();
    }
  }
  // Thin outline along waving edges for contrast against bright or dark tiles
  ctx.beginPath();
  for (let i = 0; i <= strips; i++) {
    const u = i / strips;
    const dy = Math.sin(phase - u * 4.2) * amp * (0.2 + 0.8 * u);
    if (i === 0) ctx.moveTo(x, y + dy);
    else ctx.lineTo(x + u * w, y + dy);
  }
  for (let i = strips; i >= 0; i--) {
    const u = i / strips;
    const dy = Math.sin(phase - u * 4.2) * amp * (0.2 + 0.8 * u);
    ctx.lineTo(x + u * w, y + h + dy);
  }
  ctx.closePath();
  ctx.lineWidth = Math.max(0.8, w * 0.025);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.stroke();
  ctx.restore();
}

function drawJourneySegmentBatch(ctx, segments, env) {
  const { s } = env;
  const lineW = 3.0 * s;   // ~6px at 1080×1920
  const edgeW = 4.2 * s;   // thin subtle contrast rim, zero glow & zero shadowBlur
  let drawnPts = 0;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const seg of segments) {
    const pts = seg.coords;
    if (!pts || pts.length < 2) continue;
    const projected = [];
    let lastX = -1e9, lastY = -1e9;
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = env.project(pts[i][0], pts[i][1]);
      if (i === 0 || i === pts.length - 1 || Math.abs(x - lastX) + Math.abs(y - lastY) > 0.75) {
        projected.push([x, y]);
        lastX = x;
        lastY = y;
      }
    }
    if (projected.length < 2) continue;
    drawnPts += projected.length;

    ctx.beginPath();
    ctx.moveTo(projected[0][0], projected[0][1]);
    for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i][0], projected[i][1]);

    ctx.globalAlpha = 0.22;
    ctx.strokeStyle = '#05080f';
    ctx.lineWidth = edgeW;
    ctx.stroke();

    ctx.globalAlpha = 0.96;
    ctx.strokeStyle = seg.color;
    ctx.lineWidth = lineW;
    ctx.stroke();
  }
  ctx.restore();
  return drawnPts;
}

function drawJourneyDots(ctx, dots, env) {
  if (!dots.length) return;
  const { W, H, s } = env;
  const outerR = 4.5 * s; // ~18px diameter at 1080×1920 (s = 2)
  const innerR = 2.35 * s;
  ctx.save();
  const seen = new Set();
  for (const dot of dots) {
    const [x, y] = env.project(dot.lng, dot.lat);
    if (x < -20 * s || x > W + 20 * s || y < -20 * s || y > H + 20 * s) continue;
    const pxKey = `${Math.round(x / 3)},${Math.round(y / 3)}`;
    if (seen.has(pxKey)) continue;
    seen.add(pxKey);

    ctx.beginPath();
    ctx.arc(x, y + 0.7 * s, outerR + 0.5 * s, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 0.9 * s;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
    ctx.stroke();

    if (dot.color && dot.color.toLowerCase() !== '#ffffff') {
      ctx.beginPath();
      ctx.arc(x, y, innerR, 0, Math.PI * 2);
      ctx.fillStyle = dot.color;
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawJourneyMotorcycle(ctx, headPoint, heading, bodyColor, env) {
  if (!headPoint) return;
  const { W, H, s } = env;
  const [x, y] = env.project(headPoint[0], headPoint[1]);
  if (x < -80 * s || x > W + 80 * s || y < -80 * s || y > H + 80 * s) return;

  // Top-down motorcycle oriented along -Y (front wheel up), ~42*s = ~84px at 1080×1920 (s = 2)
  const rot = ((heading || 0) - (env.bearing || 0)) * Math.PI / 180;
  const bikeColor = bodyColor || env.settings?.accent || '#FF5C8A';

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);

  // Soft shadow underneath (layered offset without shadowBlur for 30fps mobile preview)
  for (const [alpha, dy] of [[0.14, 3.2 * s], [0.22, 2.0 * s]]) {
    ctx.save();
    ctx.translate(0, dy);
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 7.2 * s, 21.8 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-12.5 * s, -7.8 * s);
    ctx.quadraticCurveTo(0, -11.5 * s, 12.5 * s, -7.8 * s);
    ctx.lineWidth = 4.2 * s;
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(0, 0, 0, ${alpha})`;
    ctx.stroke();
    ctx.restore();
  }

  // 1. Two elongated black wheels (front at -Y, rear at +Y) with thin white outline
  ctx.lineWidth = 1.35 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#0b0f17';
  rounded(ctx, -2.5 * s, -21 * s, 5.0 * s, 10.6 * s, 2.4 * s);
  ctx.fill();
  ctx.stroke();

  rounded(ctx, -3.1 * s, 9.8 * s, 6.2 * s, 11.2 * s, 2.8 * s);
  ctx.fill();
  ctx.stroke();

  // 2. Crosswise front handlebar ("stang melintang di depan") with white outline + dark grips
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-11.8 * s, -7.8 * s);
  ctx.quadraticCurveTo(0, -11.0 * s, 11.8 * s, -7.8 * s);
  ctx.lineWidth = 4.2 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.lineWidth = 2.4 * s;
  ctx.strokeStyle = '#1e293b';
  ctx.stroke();

  // Handlebar rubber grips
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(dir * 12.0 * s, -7.7 * s);
    ctx.lineTo(dir * 8.4 * s, -9.2 * s);
    ctx.lineWidth = 3.1 * s;
    ctx.strokeStyle = '#090d14';
    ctx.stroke();
  }

  // 3. Colored center body ("bodi tengah berwarna") with thin white edge
  ctx.beginPath();
  ctx.moveTo(0, -13.6 * s);
  ctx.bezierCurveTo(4.2 * s, -12.6 * s, 5.4 * s, -7.6 * s, 4.9 * s, -2.0 * s);
  ctx.lineTo(4.0 * s, 10.5 * s);
  ctx.quadraticCurveTo(0, 14.2 * s, -4.0 * s, 10.5 * s);
  ctx.lineTo(-4.9 * s, -2.0 * s);
  ctx.bezierCurveTo(-5.4 * s, -7.6 * s, -4.2 * s, -12.6 * s, 0, -13.6 * s);
  ctx.closePath();
  ctx.fillStyle = bikeColor;
  ctx.fill();
  ctx.lineWidth = 1.45 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // Dark seat behind rider & front headlight tip
  ctx.beginPath();
  ctx.ellipse(0, 6.2 * s, 2.7 * s, 4.6 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(0, -12.1 * s, 1.8 * s, 1.1 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#fef9c3';
  ctx.fill();

  // 4. Rider jacket shoulders + central helmet circle ("lingkaran helm pengendara di tengah")
  ctx.beginPath();
  ctx.ellipse(0, 0.6 * s, 6.1 * s, 3.6 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  ctx.lineWidth = 1.15 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, -0.8 * s, 5.1 * s, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 1.45 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.lineWidth = 0.8 * s;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.stroke();

  // Forward-facing helmet visor arc (-Y direction)
  ctx.beginPath();
  ctx.arc(0, -1.6 * s, 3.6 * s, -Math.PI * 0.84, -Math.PI * 0.16);
  ctx.lineWidth = 2.0 * s;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  ctx.restore();
}

function drawJourneyPlacePills(ctx, pills, env) {
  if (!pills.length) return;
  const { W, H, s } = env;
  const fs = 20 * s; // ~40px at 1080×1920
  const padX = 14 * s;
  const pillH = 34 * s;
  const placedBoxes = [];

  ctx.save();
  ctx.font = RECAP_FONT(fs, 700);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const pill of pills) {
    const [sx, sy] = env.project(pill.lng, pill.lat);
    if (sx < -40 * s || sx > W + 40 * s || sy < -40 * s || sy > H + 40 * s) continue;
    const label = ellipsize(ctx, pill.name, W * 0.68);
    const tw = ctx.measureText(label).width;
    const pw = tw + padX * 2;
    let bx = clamp(sx - pw / 2, 12 * s, W - 12 * s - pw);
    let by = clamp(sy - 18 * s - pillH, 104 * s, H - 144 * s - pillH);

    // Avoid overlapping a previously placed pill
    for (const b of placedBoxes) {
      if (bx < b[2] + 6 * s && bx + pw > b[0] - 6 * s && by < b[3] + 6 * s && by + pillH > b[1] - 6 * s) {
        const altAbove = b[1] - pillH - 8 * s;
        by = altAbove >= 104 * s ? altAbove : Math.min(H - 144 * s - pillH, b[3] + 8 * s);
      }
    }
    placedBoxes.push([bx, by, bx + pw, by + pillH]);

    ctx.globalAlpha = pill.a;
    // Crisp drop card behind pill (no shadowBlur)
    rounded(ctx, bx, by + 2 * s, pw, pillH, 11 * s);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fill();

    rounded(ctx, bx, by, pw, pillH, 11 * s);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.fillStyle = '#111827';
    ctx.fillText(label, bx + pw / 2, by + pillH * 0.53);
  }
  ctx.restore();
}

function journeyDistanceText(km, units) {
  const v = units === 'mi' ? km * MI : km;
  return `${Math.round(v).toLocaleString('id-ID')} ${t(units)}`;
}

function drawJourneyScene(ctx, tl, f, env) {
  const { W, H, s, settings } = env;
  const j = f.journey;
  const cx = W / 2;

  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';

  // 1. Month-colored routes (completed months cached offscreen; current active leg redrawn)
  const completed = [];
  const active = [];
  for (const seg of j.drawnSegments) {
    if (seg.active) active.push(seg);
    else completed.push(seg);
  }
  const hit = completed.length ? ensureCompletedCache(tl, completed, f, env, drawJourneySegmentBatch) : false;
  if (completed.length && completedCache.canvas) ctx.drawImage(completedCache.canvas, 0, 0);

  const completedPts = completed.length ? completedCache.pts : 0;
  const { list: activeSimp } = simplifySegments(active, f.cam.zoom, 1200, env);
  const activePts = drawJourneySegmentBatch(ctx, activeSimp, env);
  renderStats.drawnPts = completedPts + activePts;
  renderStats.cacheHit = hit;

  // 2. Permanent stop dots (~18px white circle + first-month colored center dot)
  drawJourneyDots(ctx, j.visibleDots, env);

  // 3. Top-down motorcycle drawn on canvas (~84px at 1080×1920)
  drawJourneyMotorcycle(ctx, j.headPoint, j.heading, j.monthColor, env);

  // 4. Up to 2 white place label pills (~40px)
  drawJourneyPlacePills(ctx, j.placePills, env);

  // 5. Top title ("Perjalanan 2026" ~64px) & procedural waving Indonesian flag (~72px wide)
  const tripTitle = settings.title.trim() || t('journey_title', { year: j.year });
  const flagW = 36 * s; // ~72px at 1080×1920
  const flagH = 24 * s;
  const flagX = 18 * s;
  const titleY = 50 * s;

  drawIndonesianFlag(ctx, flagX, titleY - 22 * s, flagW, flagH, f.t / 280, j.isClosing ? 0.35 : 1);

  let titleFs = 32 * s; // ~64px at 1080×1920
  const maxTitleW = W - (flagX + flagW + 24 * s) * 2;
  ctx.textAlign = 'center';
  ctx.font = RECAP_FONT(titleFs, 800);
  while (ctx.measureText(tripTitle).width > Math.max(120 * s, maxTitleW) && titleFs > 18 * s) {
    titleFs *= 0.94;
    ctx.font = RECAP_FONT(titleFs, 800);
  }
  crispShadow(ctx, 2 * s, 'rgba(0, 0, 0, 0.72)');
  ctx.fillStyle = '#ffffff';
  ctx.fillText(ellipsize(ctx, tripTitle, W - flagX - flagW - 24 * s), cx, titleY);

  // 5b. Running month name directly below title (~52px at 1080×1920 = 26*s, bold, month color, 300ms crossfade)
  const monthY = titleY + 34 * s;
  ctx.font = RECAP_FONT(26 * s, 800);
  crispShadow(ctx, 1.8 * s, 'rgba(0, 0, 0, 0.74)');
  if (j.prevMonthAlpha > 0.01 && j.prevMonthName) {
    ctx.globalAlpha = j.prevMonthAlpha;
    ctx.fillStyle = j.prevMonthColor;
    ctx.fillText(j.prevMonthName, cx, monthY);
  }
  if ((j.monthAlpha ?? 1) > 0.01 && j.monthName) {
    ctx.globalAlpha = j.monthAlpha ?? 1;
    ctx.fillStyle = j.monthColor || '#ffffff';
    ctx.fillText(j.monthName, cx, monthY);
  }
  ctx.globalAlpha = 1;
  noShadow(ctx);

  // 6. Bottom date (~40px) + black cumulative km pill (~56px), fading out as closing card slides up
  if (j.bottomFadeOut > 0.01) {
    ctx.save();
    ctx.globalAlpha = j.bottomFadeOut;

    ctx.textAlign = 'center';
    ctx.font = RECAP_FONT(20 * s, 700); // ~40px at 1080×1920
    ctx.fillStyle = '#ffffff';
    crispShadow(ctx, 1.5 * s, 'rgba(0, 0, 0, 0.78)');
    ctx.fillText(j.dateLabel, cx, H - 90 * s);
    noShadow(ctx);

    const kmText = journeyDistanceText(j.cumulativeKm, settings.units);
    const kmFs = 28 * s; // ~56px at 1080×1920
    ctx.font = RECAP_FONT(kmFs, 800);
    const tw = ctx.measureText(kmText).width;
    const pillW = tw + 36 * s;
    const pillH = 44 * s;
    const pillX = cx - pillW / 2;
    const pillY = H - 76 * s;

    rounded(ctx, pillX, pillY, pillW, pillH, pillH / 2);
    ctx.fillStyle = 'rgba(8, 10, 14, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1 * s;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(kmText, cx, pillY + pillH * 0.52);
    ctx.restore();
  }

  // 7. Closing black card (last 3s: 1.5s slide-up + 1.5s hold)
  if (j.isClosing && j.closingSlide > 0.001) {
    const cardW = W * 0.88;
    const cardH = 264 * s;
    const cardX = (W - cardW) / 2;
    const restY = H - 30 * s - cardH;
    const cardY = lerp(H + 18 * s, restY, j.closingSlide);

    ctx.save();
    rounded(ctx, cardX, cardY, cardW, cardH, 22 * s);
    ctx.fillStyle = 'rgba(10, 12, 18, 0.95)';
    ctx.fill();
    ctx.lineWidth = 1 * s;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    // Card title
    ctx.font = RECAP_FONT(21 * s, 700);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(ellipsize(ctx, tripTitle, cardW - 36 * s), cx, cardY + 42 * s);

    // Thin accent rule below title
    const ruleW = 54 * s;
    rounded(ctx, cx - ruleW / 2, cardY + 52 * s, ruleW, 3 * s, 1.5 * s);
    ctx.fillStyle = settings.accent || '#38bdf8';
    ctx.fill();

    // Large total km
    const totalKmStr = journeyDistanceText(j.cumulativeKm, settings.units);
    let totalFs = 46 * s;
    ctx.font = RECAP_FONT(totalFs, 800);
    while (ctx.measureText(totalKmStr).width > cardW - 44 * s && totalFs > 26 * s) {
      totalFs *= 0.94;
      ctx.font = RECAP_FONT(totalFs, 800);
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillText(totalKmStr, cx, cardY + 108 * s);

    // Period: "1 Jan - 31 Des 2026"
    ctx.font = RECAP_FONT(16 * s, 500);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fillText(j.periodLabel, cx, cardY + 136 * s);

    // Two dark gray pills: "{N} negara" and "{M} tempat"
    const countryTxt = t('journey_countries', { n: j.countryCount.toLocaleString('id-ID') });
    const placeTxt = t('journey_places', { n: j.uniquePlaceCount.toLocaleString('id-ID') });
    ctx.font = RECAP_FONT(15 * s, 700);
    const gap = 10 * s;
    const pPadX = 16 * s;
    const pH = 32 * s;
    const w1 = ctx.measureText(countryTxt).width + pPadX * 2;
    const w2 = ctx.measureText(placeTxt).width + pPadX * 2;
    const totalPillsW = w1 + gap + w2;
    const px1 = cx - totalPillsW / 2;
    const px2 = px1 + w1 + gap;
    const py = cardY + 158 * s;

    for (const [px, pw, txt] of [[px1, w1, countryTxt], [px2, w2, placeTxt]]) {
      rounded(ctx, px, py, pw, pH, pH / 2);
      ctx.fillStyle = '#1e2430';
      ctx.fill();
      ctx.lineWidth = 1 * s;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, px + pw / 2, py + pH * 0.52);
    }

    // Small Indonesian flag centered below pills
    const sfW = 30 * s;
    const sfH = 20 * s;
    drawIndonesianFlag(ctx, cx - sfW / 2, cardY + 212 * s, sfW, sfH, f.t / 320, 0.45);
    ctx.restore();
  }

  // 8. Bottom map attribution (only small text allowed; NO watermark!)
  ctx.globalAlpha = 0.62;
  ctx.font = RECAP_FONT(9 * s, 500);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  crispShadow(ctx, 1 * s, 'rgba(0, 0, 0, 0.72)');
  ctx.fillText(creditLine(settings.style, settings.terrain), cx, H - 11 * s);
  noShadow(ctx);
  ctx.restore();
}

