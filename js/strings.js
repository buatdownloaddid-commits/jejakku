// Every piece of interface text. {n} is filled in by t(), {n:stop|stops} picks
// the singular or the plural.
export const STRINGS = {

  brand_tagline: 'Ubah perjalananmu jadi video peta.',
  brand_credit: 'JejakKu dibuat dari TripTrail oleh Fangyuan025, lisensi MIT.',

  tab_trip: 'Perjalanan', tab_look: 'Tampilan', tab_video: 'Video',

  title_ph: 'Beri nama perjalananmu', subtitle_ph: 'Tanggal, teman jalan, atau cerita singkat',
  search_ph: 'Tambah tempat: kota, lokasi, alamat',
  search_enter: 'Tekan Enter untuk mencari', search_none: 'Tempat tidak ditemukan',
  search_fail: 'Pencarian sedang tidak dapat dijangkau',
  stops: 'Perhentian', stop_hint: 'Klik peta untuk menambah perhentian. Geser pin atau nomor untuk mengurutkan.',
  empty_t: 'Belum ada perhentian', empty_b: 'Cari di atas, klik peta, atau mulai dari foto.',
  return_start: 'Kembali ke awal', clear_all: 'Hapus semua',
  start_with: 'Mulai dari',
  from_photos: 'Foto', from_photos_s: 'Baca GPS, tetap di perangkatmu',
  from_text: 'Kalimat', from_text_s: '“Jakarta ke Bandung naik kereta”',
  from_file: 'Berkas', from_file_s: 'GPX, KML, GeoJSON',
  text_ph: 'Jakarta ke Bandung naik kereta, lalu Yogyakarta naik mobil',
  build: 'Buat rute', export_file: 'Simpan berkas perjalanan',

  drag: 'Geser untuk mengurutkan', rename: 'Klik untuk ubah nama', more: 'Lainnya',
  add_photo: 'Tambah foto', photos: 'Foto', note: 'Catatan', date: 'Tanggal',
  note_ph: 'Cerita singkat untuk perhentian ini', date_ph: 'mis. 12 Mei',
  move_up: 'Geser ke atas', move_down: 'Geser ke bawah', duplicate: 'Duplikat', remove: 'Hapus',
  remove_photo: 'Hapus foto', transport_to: 'Transportasi ke {name}',

  map_style: 'Peta', camera: 'Kamera', cam_follow: 'Ikuti', cam_tilt: 'Miring', cam_chase: 'Kejar', cam_overview: 'Ikhtisar',
  globe: 'Bola dunia', terrain: 'Medan 3D', real_routes: 'Jalan nyata & jalur laut', map_labels: 'Label peta',
  on_screen: 'Di layar', labels: 'Nama tempat', counter: 'Penghitung jarak', countries: 'Sorot negara',
  stats: 'Ringkasan akhir', glow: 'Cahaya rute',
  lettering: 'Tipografi', face_modern: 'Modern', face_editorial: 'Editorial', face_expedition: 'Ekspedisi',
  accent: 'Warna aksen', custom_color: 'Warna khusus', hue: 'Rona', shade: 'Nuansa', hex: 'Kode hex', pace: 'Tempo', pace_slow: 'Sinematik', pace_fast: 'Cepat',
  units: 'Satuan', km: 'km', mi: 'mi',

  output: 'Keluaran', frame: 'Rasio', resolution: 'Resolusi', fps: 'Frame rate', format: 'Format',
  soundtrack: 'Musik latar', volume: 'Volume', music_none: 'Hening', music_file: 'Berkas sendiri', music_pick: 'Pilih berkas',
  music_drift: 'Alir', music_drift_s: 'pelan, lapang', music_golden: 'Senja', music_golden_s: 'hangat, ceria',
  music_night: 'Kereta malam', music_night_s: 'ketukan tenang', music_summit: 'Puncak', music_summit_s: 'mengalun, epik',
  music_note: 'Musik bawaan dibuat langsung di perangkatmu dan bebas dipakai di mana saja.',
  listen: 'Dengar', stop_listen: 'Berhenti',
  handle: 'Teks sudut', optional: 'opsional',
  est: '{dur} · {w}×{h} · sekitar {mb} MB',

  export_video: 'Ekspor video', share: 'Bagikan', undo: 'Urungkan', redo: 'Ulangi', toggle_panel: 'Buka/tutup panel',
  help: 'Pintasan & Info', play: 'Putar', pause: 'Jeda', back_to_edit: 'Kembali mengedit',
  on_the_way: '{mode} ke {name}', opening: 'Pembuka', closing: 'Penutup',
  timeline: 'Linimasa', my_trips: 'Perjalananku', new_trip: 'Perjalanan baru', samples: 'Contoh', untitled: 'Perjalanan tanpa judul',
  n_stops: '{n} perhentian', delete_trip: 'Hapus perjalanan',

  saved: 'Tersimpan di perangkat ini', saving: 'Menyimpan…', save_off: 'Tidak tersimpan: penyimpanan diblokir',
  prep_routes: 'Menyiapkan rute {a}/{b}', prep_map: 'Memuat peta', prep_music: 'Menyiapkan musik',
  rendering: 'Merender {p}%', left: 'tersisa {t}', finishing: 'Menyelesaikan…', cancel: 'Batal',
  recording_live: 'Merekam secara langsung. Biarkan tab ini tetap terbuka.',
  ready: 'Videomu sudah siap', download: 'Unduh', send_to: 'Bagikan…', close: 'Tutup',
  export_fail: 'Ekspor terhenti: {e}', export_cancel: 'Ekspor dibatalkan',

  style_failed: 'Gaya peta tersebut tidak dapat dimuat, kembali ke Satelit',
  need_two: 'Tambahkan minimal dua perhentian terlebih dahulu',
  link_copied: 'Tautan disalin. Foto tetap tersimpan di perangkatmu.',
  link_dialog: 'Salin tautan ini', link_note: 'Seluruh perjalanan ada di dalam tautan ini. Foto dan musik tidak ikut tersimpan.', copy: 'Salin',
  opened_shared: 'Membuka perjalanan yang dibagikan. Perjalananmu tetap aman di menu.', bad_link: 'Tautan tersebut tidak dapat dibaca',
  opened_file: 'Membuka {name}: {n} perhentian', bad_file: 'Berkas tersebut tidak dapat dibaca', no_points: 'Tidak ada titik lokasi di berkas ini',
  file_saved: 'Berkas perjalanan tersimpan. Buka kembali kapan saja untuk melanjutkan.',
  cleared: 'Menghapus {n} perhentian', removed: 'Menghapus {name}', trip_deleted: 'Perjalanan dihapus',
  photos_reading: 'Membaca foto {a}/{b}', photos_built: 'Membuat {n} perhentian dari {p} foto',
  photos_skipped: '{n} tanpa lokasi dilewati', photos_nogps: 'Tidak ada foto yang menyimpan lokasi GPS',
  photo_bad: 'Gambar tersebut tidak dapat dibuka', photo_max: 'Maksimal {n} foto per perhentian', clear_search: 'Bersihkan',
  geocoding: 'Mencari {name}', not_found: 'Tidak menemukan “{name}”', need_two_places: 'Sebutkan minimal dua tempat',
  built_text: 'Berhasil membuat {n} perhentian', music_bad: 'Berkas audio tersebut tidak dapat dibaca', drop_here: 'Lepas foto, berkas perjalanan, atau musik di sini',

  s_stops: 'perhentian', s_countries: 'negara', s_country: 'negara',
  m_plane: 'Pesawat', m_car: 'Mobil', m_train: 'Kereta', m_bus: 'Bus', m_boat: 'Feri', m_bike: 'Sepeda', m_walk: 'Jalan kaki',
  m_camper: 'Campervan', m_motorcycle: 'Motor', m_tuktuk: 'Tuk-tuk',
  boat_inland_warn: 'Rute kapal sebaiknya dimulai dari pelabuhan atau kota pesisir agar garis rute tidak memutar jauh.',

  k_space: 'Putar atau jeda', k_arrows: 'Geser 1 dtk (Shift: 5 dtk)', k_jump: 'Perhentian sebelum / berikut', k_esc: 'Kembali mengedit',
  k_undo: 'Urungkan / ulangi', k_export: 'Ekspor video', k_panel: 'Buka/tutup panel',

  tl_import: 'Impor Timeline.json',
  tl_import_s: 'Google Maps Android · Lokal, tanpa API key',
  tl_year: 'Tahun',
  tl_start_month: 'Bulan mulai',
  tl_end_month: 'Bulan akhir',
  tl_all_months: 'Semua',
  tl_points: 'Titik dibaca',
  tl_stops: 'Perhentian dibuat',
  tl_distance: 'Jarak total',
  tl_title: 'Perjalanan {year}',
  tl_empty_period: 'Tidak ada titik lokasi pada periode yang dipilih.',
  tl_invalid_json: 'Berkas JSON tidak valid. Pastikan berkas Timeline.json berasal dari Google Maps Android.',
  tl_close: 'Tutup filter Timeline',

  video_style: 'Gaya video',
  vstyle_cinematic: 'Sinematik',
  vstyle_recap: 'Rekap Bulanan',
  vstyle_journey: 'Perjalanan',
  vstyle_minimal: 'Minimal',
  duration: 'Durasi video',
  duration_unit: 'detik',
  duration_hint_range: 'Rentang 10–300 detik. Disesuaikan otomatis ke {n} detik.',
  recap_total: 'Total {d}',
  recap_monthly: 'Ringkasan per bulan',
  recap_no_month: 'Perjalanan',
  recap_trips: '{n} perjalanan',
  journey_title: 'Perjalanan {year}',
  journey_countries: '{n} negara',
  journey_places: '{n} tempat',
  fullscreen_preview: 'Pratinjau Layar Penuh',
  fullscreen_short: 'Layar Penuh',
  exit_fullscreen: 'Keluar Layar Penuh',
  tl_audit_title: 'Rincian Audit Data Timeline.json',
  tl_legacy_warn: 'Data proyek ini versi lama. Impor ulang Timeline.json untuk mendapatkan semua perjalanan.',
  tl_reimport: 'Impor ulang Timeline.json',
  tl_summary_menu: 'Ringkasan impor Timeline',
  tl_summary_title: 'Ringkasan Impor Timeline {year}',
  tl_summary_continue: 'Lanjut ke Editor',
  tl_sum_segments: 'semanticSegments',
  tl_sum_kept: 'Segmen disimpan',
  tl_sum_km: 'Total jarak',
  tl_sum_places: 'Tempat unik',
  tl_sum_month: 'Bulan',
  tl_sum_trips: 'Segmen',
  tl_sum_dist: 'Jarak',
};

export function t(key, vars) {
  const s = STRINGS[key] ?? key;
  return vars ? s.replace(/\{(\w+)(?::([^|}]*)\|([^}]*))?\}/g, (_, k, one, many) => (many === undefined ? vars[k] ?? '' : vars[k] === 1 ? one : many)) : s;
}

// data-t sets text; data-t-ph sets the placeholder, data-t-title the tooltip and name
export function fillText() {
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-ph]')) el.placeholder = t(el.dataset.tPh);
  for (const el of document.querySelectorAll('[data-t-name]')) el.setAttribute('aria-label', t(el.dataset.tName));
  for (const el of document.querySelectorAll('[data-t-title]')) { el.dataset.tip = t(el.dataset.tTitle); el.setAttribute('aria-label', el.dataset.tip); }
}
