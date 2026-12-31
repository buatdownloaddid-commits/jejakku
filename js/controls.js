// The Look and Video tabs: every control reads from and writes to S.settings.
import { $, $$, clamp, formatDurationId, timecode } from './util.js';
import { S, change, on, saveLastDuration } from './store.js';
import { ASPECTS, DURATION_DEFAULT, DURATION_MAX, DURATION_MIN, STYLE_IDS } from './model.js';
import { STYLE_NAMES } from './styles.js';
import { t } from './strings.js';
import { P } from './player.js';
import { estimateMB, outputSize } from './exporter.js';
import * as audio from './audio.js';
import { openPicker } from './color.js';

const ACCENTS = ['#38bdf8', '#2563eb', '#60a5fa', '#22d3ee', '#34d399', '#a78bfa', '#f59e0b'];
const VSTYLE_ICONS = {
  cinematic: '<rect x="4" y="4" width="36" height="20" rx="3" opacity=".35"/><path d="M9 19 C16 19 20 9 33 9" stroke-dasharray="2.5 2.5"/><rect x="8" y="19" width="12" height="2" rx="1" fill="currentColor" stroke="none"/>',
  recap: '<rect x="13" y="2" width="18" height="24" rx="3" opacity=".35"/><rect x="16" y="5" width="12" height="5" rx="1.5" fill="currentColor" stroke="none"/><path d="M16 17 C19 14 23 19 28 13"/>',
  journey: '<rect x="13" y="2" width="18" height="24" rx="3" opacity=".35"/><path d="M16 17 C19 12 24 16 28 10"/><circle cx="16" cy="17" r="1.4" fill="currentColor" stroke="none"/><circle cx="28" cy="10" r="1.4" fill="currentColor" stroke="none"/><rect x="17" y="21" width="10" height="3" rx="1.5" fill="currentColor" stroke="none"/>',
  minimal: '<rect x="4" y="4" width="36" height="20" rx="3" opacity=".35"/><path d="M9 18 C17 18 22 9 35 10"/>',
};
const CAMS = {
  follow: '<rect x="4" y="3" width="36" height="22" rx="3" opacity=".35"/><path d="M9 20 C18 20 20 8 35 8" stroke-dasharray="2.5 3"/><circle cx="22" cy="14" r="3" fill="currentColor" stroke="none"/>',
  tilt: '<path d="M11 5 H33 L41 24 H3 Z" opacity=".35"/><path d="M11 20 C18 19 20 11 31 9" stroke-dasharray="2.5 3"/><circle cx="21" cy="14.5" r="3" fill="currentColor" stroke="none"/>',
  chase: '<path d="M3 9 H41" opacity=".35"/><path d="M22 9 L10 26 M22 9 L34 26" opacity=".35"/><path d="M22 24 V12" stroke-dasharray="2.5 3"/><path d="M22 15.5 L26.5 24 L22 21.8 L17.5 24 Z" fill="currentColor" stroke="none"/>',
  overview: '<circle cx="22" cy="14" r="11" opacity=".35"/><path d="M14 18 C18 9 24 19 30 10" /><circle cx="14" cy="18" r="2" fill="currentColor" stroke="none"/><circle cx="30" cy="10" r="2" fill="currentColor" stroke="none"/>',
};
const SEG = {
  videoStyle: () => Object.entries(VSTYLE_ICONS).map(([v, d]) => [v, `<svg viewBox="0 0 44 28" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>${t('vstyle_' + v)}`]),
  camera: () => Object.entries(CAMS).map(([v, d]) => [v, `<svg viewBox="0 0 44 28" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>${t('cam_' + v)}`]),
  typeface: () => ['modern', 'editorial', 'expedition'].map(v => [v, `<b>Aa</b>${t('face_' + v)}`]),
  units: () => ['km', 'mi'].map(v => [v, t(v)]),
  aspect: () => Object.keys(ASPECTS).map(v => [v, `<i></i>${v}`]),
  res: () => [[720, '720p'], [1080, '1080p'], [2160, '4K']],
  fps: () => [[30, '30'], [60, '60']],
  format: () => [['mp4', 'MP4'], ['webm', 'WebM']],
};
const TRACKS = ['none', 'drift', 'golden', 'night', 'summit', 'file'];
export const set = (k, v, key) => { if (S.settings[k] !== v) change(() => { S.settings[k] = v; }, { what: 'look', key }); };

function renderControls() {
  for (const box of $$('[data-seg]')) {
    box.setAttribute('role', 'radiogroup');
    box.innerHTML = SEG[box.dataset.seg]().map(([v, html]) => `<button role="radio" data-v="${v}" aria-checked="false">${html}</button>`).join('');
  }
  $('#styles').innerHTML = STYLE_IDS.map(id => `<button role="radio" data-v="${id}" aria-checked="false"><img src="./assets/styles/${id}.jpg" alt="" width="240" height="150" loading="lazy">${STYLE_NAMES[id]}</button>`).join('');
  $('#swatches').innerHTML = ACCENTS.map(c => `<button role="radio" data-v="${c}" style="--c:${c}" aria-label="${c}" aria-checked="false"></button>`).join('') + `<button class="custom" role="radio" data-v="custom" data-tip="${t('custom_color')}" aria-label="${t('custom_color')}" aria-checked="false"></button>`;
  $('#tracks').innerHTML = TRACKS.map(id => `<div class="track" data-v="${id}"><button role="radio" aria-checked="false"><span class="dot"></span><b>${t('music_' + id)}</b><span class="s"></span></button>${id === 'none' ? '' : `<button class="text-btn" data-side="${id}"></button>`}</div>`).join('');
  syncControls();
}

let auditioning = null;
export function syncControls() {
  const s = S.settings, check = (el, on) => el.setAttribute('aria-checked', String(on));
  for (const box of $$('[data-seg]')) {
    box.style.setProperty('--n', box.children.length);
    [...box.children].forEach((b, i) => { const on = b.dataset.v === String(s[box.dataset.seg]); check(b, on); if (on) box.style.setProperty('--i', i); });
  }
  for (const b of $('#styles').children) check(b, b.dataset.v === s.style);
  const known = ACCENTS.includes(s.accent);
  for (const b of $('#swatches').children) check(b, b.dataset.v === s.accent || (b.dataset.v === 'custom' && !known));
  $('#swatches .custom').style.setProperty('--c', s.accent);
  for (const el of $$('[data-set]')) el.checked = s[el.dataset.set];
  for (const row of $('#tracks').children) {
    const id = row.dataset.v, side = row.querySelector('[data-side]');
    check(row.firstElementChild, id === s.music);
    row.querySelector('.s').textContent = id === 'file' ? S.music?.name || '' : id === 'none' ? '' : t(`music_${id}_s`);
    if (side) side.textContent = id === 'file' ? t('music_pick') : t(auditioning === id ? 'stop_listen' : 'listen');
    row.classList.toggle('live', auditioning === id);
  }
  const range = (el, v) => { el.value = v; el.style.setProperty('--p', `${(v - el.min) / (el.max - el.min) * 100}%`); };
  range($('#duration'), s.duration); range($('#volume'), s.volume);
  if (document.activeElement !== $('#duration-input')) $('#duration-input').value = s.duration;
  $('#duration-fmt').textContent = formatDurationId(s.duration);
  for (const b of $$('.dur-presets button')) b.classList.toggle('on', Number(b.dataset.dur) === s.duration);
  $('#volume-now').textContent = `${Math.round(s.volume * 100)}%`;
  $('#volume-row').hidden = s.music === 'none';
  if (document.activeElement !== $('#watermark')) $('#watermark').value = s.watermark;
  const root = document.documentElement.style, n = parseInt(s.accent.slice(1), 16), lum = ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255;
  root.setProperty('--accent', s.accent); root.setProperty('--on-accent', lum > 0.66 ? '#081221' : '#fff');
  document.body.dataset.face = s.typeface;
  syncEstimate();
}
export function syncEstimate() {
  const el = $('#estimate'), [w, h] = outputSize();
  $('#pace-now').textContent = P.tl ? timecode(P.tl.total) : '';
  el.textContent = P.tl ? t('est', { dur: timecode(P.tl.total), w, h, mb: estimateMB(P.tl.total).toLocaleString('id-ID') }) : '';
}

async function audition(id) {
  if (auditioning === id) { audio.stopBuffer(); auditioning = null; return syncControls(); }
  auditioning = id; syncControls();
  audio.audioContext().resume();
  const buf = await audio.soundtrack({ music: id }, null, 24_000);
  if (auditioning !== id) return;
  audio.playBuffer(buf, 0, () => { auditioning = null; syncControls(); }, S.settings.volume || 0.8);
}

export function initControls() {
  renderControls();
  for (const box of $$('[data-seg]')) box.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const k = box.dataset.seg;
    const v = typeof S.settings[k] === 'number' ? +b.dataset.v : b.dataset.v;
    if (k === 'videoStyle' && (v === 'recap' || v === 'journey') && S.settings.videoStyle !== v) {
      change(() => {
        S.settings.videoStyle = v;
        S.settings.style = 'satellite';
        S.settings.aspect = '9:16';
        if (v === 'journey') {
          if (S.settings.duration === DURATION_DEFAULT || (!S.timelineData?.legs?.length && S.settings.duration > 90)) {
            S.settings.duration = 60;
          }
          const m = String(S.settings.title || '').match(/^Perjalanan\s+Saya\s+(\d{4})$/i);
          if (m) S.settings.title = t('journey_title', { year: m[1] });
        }
      }, { what: 'look' });
      return;
    }
    set(k, v);
  };
  for (const el of $$('[data-set]')) el.onchange = () => set(el.dataset.set, el.checked);
  $('#styles').onclick = e => { const b = e.target.closest('button'); if (b) set('style', b.dataset.v); };
  $('#swatches').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.v !== 'custom') return set('accent', b.dataset.v); openPicker(b, S.settings.accent, hex => set('accent', hex, 'accent')); };
  $('#tracks').onclick = e => {
    const side = e.target.closest('[data-side]')?.dataset.side, id = e.target.closest('.track')?.dataset.v;
    if (side && side !== 'file') return audition(side);
    if (side || (id === 'file' && !S.music)) return $('#file-music').click();
    if (id) set('music', id);
  };

  const hintEl = $('#duration-hint');
  const durInput = $('#duration-input');
  const applyDuration = (sec, { showClampHint = false } = {}) => {
    const v = Math.round(clamp(sec, DURATION_MIN, DURATION_MAX));
    saveLastDuration(v);
    set('duration', v, 'duration');
    if (showClampHint) {
      hintEl.textContent = t('duration_hint_range', { n: v });
      hintEl.hidden = false;
    } else {
      hintEl.hidden = true;
    }
    return v;
  };
  $('#duration').oninput = e => {
    const v = applyDuration(+e.target.value);
    durInput.value = v;
  };
  $('#duration').ondblclick = () => {
    const v = applyDuration(45);
    durInput.value = v;
  };
  durInput.oninput = () => {
    if (durInput.value === '') return;
    const raw = Number(durInput.value);
    if (!Number.isFinite(raw)) return;
    if (raw > DURATION_MAX) {
      const v = applyDuration(raw, { showClampHint: true });
      durInput.value = v;
    } else if (raw >= DURATION_MIN) {
      applyDuration(raw);
    }
  };
  const commitDurInput = () => {
    const raw = Number(durInput.value);
    if (!Number.isFinite(raw) || durInput.value.trim() === '') {
      const v = applyDuration(S.settings.duration, { showClampHint: false });
      durInput.value = v;
      return;
    }
    const clamped = raw < DURATION_MIN || raw > DURATION_MAX;
    const v = applyDuration(raw, { showClampHint: clamped });
    durInput.value = v;
  };
  durInput.onchange = commitDurInput;
  durInput.onblur = commitDurInput;
  for (const b of $$('.dur-presets button')) {
    b.onclick = () => {
      const v = applyDuration(+b.dataset.dur);
      durInput.value = v;
    };
  }

  $('#volume').oninput = e => { set('volume', +e.target.value, 'volume'); audio.setVolume(+e.target.value); };
  $('#volume').ondblclick = () => { set('volume', 0.8); audio.setVolume(0.8); };      // back to normal
  $('#watermark').oninput = e => set('watermark', e.target.value, 'watermark');
  on('player', () => { if (auditioning && P.playing) { auditioning = null; syncControls(); } });
}
