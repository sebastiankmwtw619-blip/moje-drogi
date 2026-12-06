'use strict';
/*
 * Moje Drogi — mapa, wyszukiwanie adresów w całej Polsce i nawigacja głosowa.
 * Mapa: OpenStreetMap (Leaflet). Wyszukiwanie: Photon. Trasy: Valhalla (FOSSGIS).
 */

const KRAKOW = [50.0614, 19.9366];
const FOLLOW_ZOOM = 19;         // stałe przybliżenie przy śledzeniu pozycji: poziom ulicy z numerami domów

const $ = (s) => document.querySelector(s);
const nf1 = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 });
const fmtKm = (m) => (m < 10000 ? nf1 : nf0).format(m / 1000) + ' km';
function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
function dist(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

const state = {
  follow: true,
  focus: null,        // cel wybrany w wyszukiwarce: { label, lat, lon }
};

function setStatus(msg) { $('#status').textContent = msg || ''; }

/* ---------------- Mapa ---------------- */
let map, posMarker, accCircle;
function initMap() {
  // mały margines płótna: w widoku 3D mapa jest duża, a Safari nie narysuje płótna większego niż ~16 mln pikseli
  map = L.map('map', { preferCanvas: true, renderer: L.canvas({ padding: 0.05 }), zoomControl: false, attributionControl: true }).setView(KRAKOW, 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  map.on('dragstart', () => setFollow(false));
}

// Twoja pozycja: strzałka w kierunku jazdy. Kierunek bierzemy z GPS (heading, gdy jedziesz),
// a gdy przeglądarka go nie podaje, liczymy go z przesunięcia od poprzedniego punktu.
let courseAnchor = null, lastCourse = null, shownCourse = null;
const POS_HTML = '<div class="pos-me"><svg class="pos-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L20 21 L12 16.5 L4 21 Z"/></svg></div>';
function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
function updateCourse(c) {
  const p = [c.latitude, c.longitude];
  if (Number.isFinite(c.heading) && (c.speed ?? 0) > 0.7) { lastCourse = c.heading; courseAnchor = p; return; }
  if (!courseAnchor) { courseAnchor = p; return; }
  if (dist(courseAnchor, p) >= Math.max(10, (c.accuracy || 10) * 0.8)) { lastCourse = bearing(courseAnchor, p); courseAnchor = p; }
}
// Na postoju strzałka pokazuje kierunek z kompasu, jeśli przeglądarka go podaje bez pytania
// (Android: deviceorientationabsolute, Safari: webkitCompassHeading).
let compass = null, moving = false;
function onCompass(e) {
  const deg = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? (360 - e.alpha) % 360 : null);
  if (deg == null || !Number.isFinite(deg)) return;
  compass = deg;
  // obracamy dopiero przy zmianie o 4°, żeby strzałka nie drgała
  if (!moving && (shownCourse == null || Math.abs(((deg - shownCourse + 540) % 360) - 180) >= 4)) turnArrow();
}
addEventListener('deviceorientationabsolute', onCompass);
addEventListener('deviceorientation', (e) => { if (e.webkitCompassHeading != null) onCompass(e); });
function turnArrow() {
  const me = posMarker?.getElement()?.querySelector('.pos-me');
  if (!me) return;
  const want = !moving && compass != null ? compass : lastCourse ?? compass ?? 0;
  // obrót najkrótszą drogą (np. 350° → 10° to +20°, nie −340°)
  shownCourse = shownCourse == null ? want : shownCourse + ((want - shownCourse + 540) % 360) - 180;
  me.style.transform = `rotate(${shownCourse}deg)`;
  apply3d();
}
// Widok z trzeciej osoby (gdy mapa śledzi pozycję): mapa pochylona i obrócona tak, że jedziesz „w górę”
// ekranu, a ty jesteś w dolnej części. Leaflet tego nie umie, więc obracamy i pochylamy cały element
// mapy w CSS; mapa jest wtedy większa od ekranu, żeby po obrocie nie było pustych rogów.
let pref3d = true;
try { pref3d = localStorage.getItem('view3d') !== '0'; } catch {}
function set3d(on, init = false) {
  pref3d = on;
  try { localStorage.setItem('view3d', on ? '1' : '0'); } catch {}
  for (const b of document.querySelectorAll('.btn-3d')) {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.firstElementChild.textContent = on ? '3D' : '2D';
    b.setAttribute('aria-label', on ? 'Widok 3D z trzeciej osoby. Stuknij, żeby przełączyć na płaską mapę.' : 'Płaska mapa. Stuknij, żeby przełączyć na widok 3D z trzeciej osoby.');
  }
  if (init) return;
  if (on && !state.follow) setFollow(true); // 3D działa przy śledzeniu pozycji
  else apply3d();
}
function apply3d() {
  if (!map) return;
  const el = $('#map'), wrap = el.parentElement;
  const on = !!(pref3d && state.follow && posMarker);
  if (on !== document.body.classList.contains('view3d')) {
    if (on) wrap.style.setProperty('--side', side3d(wrap) + 'px');
    document.body.classList.toggle('view3d', on);
    map.invalidateSize({ animate: false });
    if (on) map.setView(posMarker.getLatLng(), followZoom(), { animate: false });
  }
  el.style.setProperty('--rot', on ? -(shownCourse ?? 0) + 'deg' : '0deg');
}
const side3d = (wrap) => Math.min(1800, Math.round(Math.max(wrap.clientWidth, wrap.clientHeight) * 2.1));
// obszar mapy się zmienia (nawigacja, pełny ekran, obrót telefonu) → większa mapa 3D
new ResizeObserver(() => {
  if (!map || !document.body.classList.contains('view3d')) return;
  const wrap = $('#map').parentElement, side = side3d(wrap) + 'px';
  if (wrap.style.getPropertyValue('--side') === side) return;
  wrap.style.setProperty('--side', side);
  map.invalidateSize({ animate: false });
  if (posMarker) map.setView(posMarker.getLatLng(), followZoom(), { animate: false });
}).observe(document.querySelector('.map-wrap'));
function showPos(c) {
  const lat = c.latitude, lon = c.longitude, acc = c.accuracy;
  updateCourse(c);
  if (!posMarker) {
    posMarker = L.marker([lat, lon], { icon: L.divIcon({ className: '', html: POS_HTML, iconSize: [40, 40], iconAnchor: [20, 20] }), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
    accCircle = L.circle([lat, lon], { radius: acc, color: '#EA580C', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
  } else {
    posMarker.setLatLng([lat, lon]);
    accCircle.setLatLng([lat, lon]).setRadius(acc);
  }
  moving = (c.speed ?? 0) > 0.7;
  turnArrow();
  if (state.follow) map.setView([lat, lon], followZoom(), { animate: true });
  navOnPos(c);
}
const followZoom = () => (nav.active ? nav.zoom : FOLLOW_ZOOM);
function setFollow(on) {
  state.follow = on;
  apply3d();
  if (on && posMarker && map) map.setView(posMarker.getLatLng(), followZoom()); // wróć do siebie w stałym przybliżeniu
  for (const b of [$('#btn-follow'), $('#btn-full-follow'), $('#nav-follow')]) {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

/* ---------------- Mapa na cały ekran ---------------- */
function setFullMap(on) {
  document.body.classList.toggle('map-full', on);
  if (on) closeResults();
  setTimeout(() => map.invalidateSize(), 0); // mapa zmienia rozmiar — Leaflet musi to wiedzieć
  (on ? $('#btn-full-exit') : $('#btn-full')).focus();
}

/* ---------------- Ekran nie gaśnie podczas nawigacji ---------------- */
let wakeLock = null;
async function requestWake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && nav.active && !wakeLock) requestWake();
});

/* ---------------- Tryb mapy: auto / ciemna / jasna ---------------- */
const MAP_THEMES = ['auto', 'dark', 'light'];
const THEME_NAMES = { auto: 'automatyczny (jak w telefonie)', dark: 'ciemny', light: 'jasny' };
const THEME_TAGS = { auto: 'Auto', dark: 'Ciemna', light: 'Jasna' };
const THEME_ICONS = {
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>',
  dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
};
const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
let mapTheme = 'auto';
try { mapTheme = MAP_THEMES.includes(localStorage.getItem('mapTheme')) ? localStorage.getItem('mapTheme') : 'auto'; } catch {}

function applyMapTheme() {
  const dark = mapTheme === 'dark' || (mapTheme === 'auto' && !!systemDark?.matches);
  document.body.classList.toggle('map-dark', dark);
  $('#theme-icon').innerHTML = THEME_ICONS[mapTheme];
  $('#theme-tag').textContent = THEME_TAGS[mapTheme];
  $('#btn-theme').setAttribute('aria-label', `Tryb mapy: ${THEME_NAMES[mapTheme]}. Stuknij, żeby zmienić.`);
}
function cycleMapTheme() {
  mapTheme = MAP_THEMES[(MAP_THEMES.indexOf(mapTheme) + 1) % MAP_THEMES.length];
  try { localStorage.setItem('mapTheme', mapTheme); } catch {}
  applyMapTheme();
  setStatus(`Mapa: tryb ${THEME_NAMES[mapTheme]}.`);
}
systemDark?.addEventListener?.('change', applyMapTheme);

/* ---------------- Start ---------------- */
function init() {
  initMap();
  setFollow(true);
  // pozycja i kierunek: strzałka na mapie, śledzenie i nawigacja
  if (navigator.geolocation && window.isSecureContext) {
    navigator.geolocation.watchPosition((p) => showPos(p.coords), () => {}, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  } else {
    setStatus('Ta przeglądarka nie udostępnia lokalizacji.');
  }
}

/* ---------------- Nawigacja w Moich Drogach ---------------- */
// Trasę wyznacza Valhalla (serwer tras OpenStreetMap, FOSSGIS) z gotowymi komunikatami po polsku.
// Pozycję bierzemy z tych samych odczytów GPS co strzałka na mapie (showPos → navOnPos).
const ROUTER = 'https://valhalla1.openstreetmap.de/route';
const NAV_ZOOM_CITY = 17, NAV_ZOOM_FAST = 16;
const ARRIVE_TYPES = new Set([4, 5, 6]);
const nav = {
  route: null,        // { pts, cum, man, total, time }
  layers: null,       // obrys i linia trasy na mapie
  active: false,      // trwa prowadzenie
  arrived: false,
  seg: 0, along: 0,   // gdzie na trasie jesteś: odcinek i metry od startu
  next: 1,            // indeks najbliższego manewru
  said: new Set(),    // wypowiedziane komunikaty, np. 'a5' (zapowiedź manewru 5), 'p5' (teraz)
  off: 0, lastReroute: 0, rerouting: false,
  speed: 0, zoom: NAV_ZOOM_CITY,
  muted: (() => { try { return localStorage.getItem('md-nav-muted') === '1'; } catch { return false; } })(),
  timer: null, req: null,
};

// Kształt trasy Valhalli: polilinia z dokładnością 6 miejsc po przecinku
function decodePolyline6(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let shift = 0, res = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += d; else lon += d;
    }
    out.push([lat / 1e6, lon / 1e6]);
  }
  return out;
}

async function fetchRoute(from, to, heading) {
  const start = { lat: +from[0].toFixed(6), lon: +from[1].toFixed(6) };
  if (heading != null) { start.heading = Math.round(heading); start.heading_tolerance = 60; }
  const body = {
    locations: [start, { lat: +to[0].toFixed(6), lon: +to[1].toFixed(6) }],
    costing: 'auto',
    costing_options: { auto: { shortest: true } }, // najkrótsza droga, nie najszybsza
    directions_options: { language: 'pl-PL', units: 'kilometers' },
  };
  nav.req?.abort();
  const ctl = nav.req = new AbortController();
  const r = await fetch(`${ROUTER}?json=${encodeURIComponent(JSON.stringify(body))}`, { signal: ctl.signal });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.trip) {
    const e = new Error(data.error || 'router ' + r.status);
    e.noRoute = r.status === 400;
    throw e;
  }
  const leg = data.trip.legs[0];
  const pts = decodePolyline6(leg.shape);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const man = leg.maneuvers.map((m) => ({
    type: m.type, text: m.instruction, alert: m.verbal_transition_alert_instruction, pre: m.verbal_pre_transition_instruction,
    street: (m.street_names || [])[0] || '', exit: m.roundabout_exit_count || 0,
    begin: m.begin_shape_index, end: m.end_shape_index, time: m.time,
  }));
  return { pts, cum, man, total: cum[cum.length - 1], time: data.trip.summary.time };
}

function drawRoute() {
  nav.layers?.remove();
  if (!nav.route) { nav.layers = null; return; }
  nav.layers = L.layerGroup([
    L.polyline(nav.route.pts, { color: '#fff', weight: 11, opacity: 0.9, interactive: false }),
    L.polyline(nav.route.pts, { color: '#1D4ED8', weight: 7, opacity: 0.95, interactive: false }),
  ]).addTo(map);
  focusMarker?.bringToFront?.();
}
function clearRoute() {
  nav.req?.abort();
  nav.route = null;
  drawRoute();
}

/* --- formatowanie --- */
const fmtNavDist = (m) => m >= 1000 ? nf1.format(Math.round(m / 100) / 10) + ' km' : (m < 100 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 50) * 50) + ' m';
function fmtNavDur(s) {
  const min = Math.max(1, Math.round(s / 60));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}
const fmtClock = (t) => new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
// „Za 400 metrów…”, „Za 1,5 kilometra…”, „Za 2 kilometry…”
function speechDist(m) {
  if (m < 1000) return `${Math.max(50, Math.round(m / (m < 200 ? 50 : 100)) * (m < 200 ? 50 : 100))} metrów`;
  const km = Math.round(m / 500) / 2;
  if (km % 1) return `${nf1.format(km)} kilometra`;
  return `${km} ${plural(km, 'kilometr', 'kilometry', 'kilometrów')}`;
}
const lcFirst = (s) => s ? s[0].toLowerCase() + s.slice(1) : '';
const clean = (s) => (s || '').replace(/:\s/g, ' ').replace(/\.$/, '');

/* --- ikony manewrów --- */
function maneuverIcon(m) {
  const t = m?.type;
  const ARROW = {
    straight: '<path d="M12 21V4M6 10l6-6 6 6"/>',
    right: '<path d="M7 21v-8a4 4 0 0 1 4-4h9M15 4l5 5-5 5"/>',
    slight: '<path d="M8 21v-7l9-9M11 5h6v6"/>',
    uturn: '<path d="M16 21V9a4 4 0 0 0-8 0v7M4 12l4 4 4-4"/>',
    flag: '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>',
  };
  let d = ARROW.straight, flip = false, extra = '';
  if ([9, 18, 20, 23, 37].includes(t)) d = ARROW.slight;
  else if ([16, 19, 21, 24, 38].includes(t)) { d = ARROW.slight; flip = true; }
  else if ([2, 10, 11].includes(t)) d = ARROW.right;
  else if ([3, 14, 15].includes(t)) { d = ARROW.right; flip = true; }
  else if (t === 12) { d = ARROW.uturn; flip = true; }
  else if (t === 13) d = ARROW.uturn;
  else if (ARRIVE_TYPES.has(t)) d = ARROW.flag;
  else if (t === 26 || t === 27) {
    d = '<circle cx="12" cy="10" r="5"/><path d="M12 21v-6M17 10h4M18 6l3 4-3 4"/>';
    if (m.exit) extra = `<text x="12" y="13" text-anchor="middle">${m.exit}</text>`;
  }
  return (flip ? `<g transform="translate(24 0) scale(-1 1)">${d}</g>` : d) + extra;
}
function muteIcon() {
  $('#nav-mute-icon').innerHTML = nav.muted
    ? '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9l5 6M22 9l-5 6"/>'
    : '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12"/>';
  $('#nav-mute').classList.toggle('on', nav.muted);
  $('#nav-mute').setAttribute('aria-pressed', String(nav.muted));
  $('#nav-mute').setAttribute('aria-label', nav.muted ? 'Włącz komunikaty głosowe' : 'Wycisz komunikaty głosowe');
}

/* --- głos --- */
function say(text) {
  if (nav.muted || !text || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text.replace(/:\s/g, ' '));
  u.lang = 'pl-PL';
  const v = speechSynthesis.getVoices().find((x) => /^pl/i.test(x.lang));
  if (v) u.voice = v;
  speechSynthesis.speak(u);   // kolejne komunikaty czekają w kolejce
}

/* --- podgląd trasy w panelu pod mapą --- */
function renderNav() {
  const f = state.focus;
  $('#nav-row').hidden = !f;
  $('#nav-start').hidden = !!f;
  if (!f) return;
  $('#nav-dest').textContent = f.label;
  const R = nav.route;
  $('#nav-sum').hidden = !R;
  if (R) {
    $('#nav-sum').replaceChildren(`${fmtKm(R.total)} · ${fmtNavDur(R.time)} `, el('span', {}, `przyjazd ok. ${fmtClock(Date.now() + R.time * 1000)}`));
  }
  $('#nav-go-label').textContent = R ? 'Start' : 'Wyznacz trasę';
  $('#nav-cancel').hidden = !R;
}

function myPos() {
  if (posMarker) { const ll = posMarker.getLatLng(); return Promise.resolve([ll.lat, ll.lng]); }
  if (!navigator.geolocation || !window.isSecureContext) return Promise.reject(new Error('nogps'));
  return new Promise((res, rej) => navigator.geolocation.getCurrentPosition(
    (p) => { showPos(p.coords); res([p.coords.latitude, p.coords.longitude]); }, rej,
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }));
}

async function planRoute() {
  const f = state.focus;
  if (!f) return;
  const btn = $('#nav-go');
  btn.disabled = true;
  $('#nav-go-label').textContent = 'Wyznaczam trasę…';
  try {
    setStatus(posMarker ? '' : 'Czekam na sygnał GPS…');
    const from = await myPos();
    nav.route = await fetchRoute(from, [f.lat, f.lon], lastCourse);
    drawRoute();
    setFollow(false);
    map.fitBounds(L.latLngBounds(nav.route.pts), { paddingTopLeft: [30, 80], paddingBottomRight: [30, 30], maxZoom: 17 });
    setStatus('');
  } catch (e) {
    if (e.name === 'AbortError') return;
    console.warn(e);
    nav.route = null;
    setStatus(e.code === 1 || e.message === 'nogps' ? 'Do nawigacji potrzebna jest zgoda na lokalizację.'
      : e.noRoute ? 'Nie znalazłem drogi samochodem do tego miejsca.'
      : 'Nie udało się wyznaczyć trasy. Sprawdź internet i spróbuj ponownie.');
  } finally {
    btn.disabled = false;
    renderNav();
  }
}

/* --- prowadzenie --- */
function startNav() {
  const R = nav.route;
  if (!R) return;
  if (document.body.classList.contains('map-full')) setFullMap(false);
  closeResults();
  Object.assign(nav, { active: true, arrived: false, seg: 0, along: 0, next: 1, off: 0, rerouting: false, zoom: NAV_ZOOM_CITY });
  nav.said = new Set();
  document.body.classList.add('nav-on');
  setTimeout(() => map.invalidateSize(), 0);
  muteIcon();
  setFollow(true);
  requestWake();
  // pierwszy komunikat w stuknięciu „Start” — iPhone pozwala mówić dopiero po geście użytkownika
  const first = R.man[0];
  say(`Ruszamy. ${first?.pre || ''}`);
  clearInterval(nav.timer);
  nav.timer = setInterval(renderNavUi, 1000);
  if (posMarker) { const ll = posMarker.getLatLng(); navOnPos({ latitude: ll.lat, longitude: ll.lng, accuracy: 20, speed: 0 }); }
  renderNavUi();
}

async function endNav(msg) {
  nav.active = false;
  clearInterval(nav.timer);
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  document.body.classList.remove('nav-on', 'nav-done');
  setTimeout(() => map.invalidateSize(), 0);
  clearSearch();          // czyści cel i trasę
  setFollow(true);
  try { await wakeLock?.release(); } catch {}
  wakeLock = null;
  setStatus(msg || 'Nawigacja zakończona.');
}

// Najbliższy punkt trasy: szukamy w okolicy ostatniej pozycji, a gdy daleko — na całej trasie
function snap(p) {
  const R = nav.route, n = R.pts.length;
  const kx = 111320 * Math.cos(p[0] * Math.PI / 180), ky = 110540;
  let best = { d: Infinity, seg: 0, along: 0 };
  const test = (i) => {
    const a = R.pts[i], b = R.pts[i + 1];
    const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, seg: i, along: R.cum[i] + t * (R.cum[i + 1] - R.cum[i]) };
  };
  const from = Math.max(0, nav.seg - 3);
  for (let i = from; i < n - 1 && R.cum[i] < nav.along + 3000; i++) test(i);
  if (best.d > 80) for (let i = 0; i < n - 1; i++) test(i);
  return best;
}

function remainingTime() {
  const R = nav.route;
  let s = 0;
  for (const m of R.man) {
    const a = R.cum[m.begin], b = R.cum[m.end];
    if (b <= a) continue;
    s += m.time * Math.max(0, Math.min(1, (b - Math.max(nav.along, a)) / (b - a)));
  }
  return s;
}

function navOnPos(c) {
  if (!nav.active || !nav.route || nav.rerouting || nav.arrived) return;
  const p = [c.latitude, c.longitude];
  const acc = c.accuracy || 20;
  if (Number.isFinite(c.speed) && c.speed >= 0) nav.speed = c.speed;
  // przybliżenie: szybciej → widać dalej (z zapasem, żeby nie skakało)
  if (nav.speed > 22) nav.zoom = NAV_ZOOM_FAST; else if (nav.speed < 15) nav.zoom = NAV_ZOOM_CITY;
  const R = nav.route;
  const s = snap(p);
  // zjechałeś z trasy: 3 odczyty z rzędu dalej niż ~40 m → nowa trasa
  if (acc < 60 && s.d > Math.max(40, acc + 15)) nav.off++; else nav.off = 0;
  if (nav.off >= 3 && Date.now() - nav.lastReroute > 15000) { reroute(p); return; }
  if (s.d < 80) { nav.seg = s.seg; nav.along = s.along; }

  // następny manewr: pierwszy, którego jeszcze nie minąłeś
  let k = 1;
  while (k < R.man.length - 1 && R.cum[R.man[k].begin] <= nav.along + 8) k++;
  if (k !== nav.next) {
    nav.next = k;
    const left = R.cum[R.man[k].begin] - nav.along;
    if (left > 3000 && !nav.said.has('s' + k)) { nav.said.add('s' + k); say(`Jedź prosto przez ${speechDist(left)}.`); }
  }
  const m = R.man[k];
  const d = R.cum[m.begin] - nav.along;
  const v = Math.max(nav.speed, 8);
  const near = Math.max(40, Math.min(250, v * 7));
  const far = v > 22 ? 2000 : v > 14 ? 1000 : 400;

  // dojechałeś
  if (ARRIVE_TYPES.has(m.type) && (d < 25 || dist(p, R.pts[R.pts.length - 1]) < 30)) { arrive(nav.said.has('p' + k) ? null : m); return; }
  if (!nav.said.has('a' + k) && d <= far && d > near * 1.8) {
    nav.said.add('a' + k);
    say(`Za ${speechDist(d)} ${lcFirst(m.alert || m.pre)}`);
  }
  if (!nav.said.has('p' + k) && d <= near) {
    nav.said.add('p' + k); nav.said.add('a' + k);
    let txt = m.pre || m.text;
    const m2 = R.man[k + 1];
    if (m2 && R.cum[m2.begin] - R.cum[m.begin] < 150) { txt += ` Następnie ${lcFirst(m2.alert || m2.pre)}`; nav.said.add('a' + (k + 1)); }
    say(txt);
  }
  renderNavUi();
}

function arrive(m) {
  nav.arrived = true;
  say(m?.pre || 'Jesteś na miejscu.');
  renderNavUi();
}

async function reroute(p) {
  nav.rerouting = true;
  nav.lastReroute = Date.now();
  renderNavUi();
  say('Wyznaczam nową trasę.');
  try {
    nav.route = await fetchRoute(p, [state.focus.lat, state.focus.lon], lastCourse);
    Object.assign(nav, { seg: 0, along: 0, next: 1, off: 0 });
    nav.said = new Set();
    drawRoute();
  } catch (e) {
    if (e.name === 'AbortError') return;
    console.warn(e);
    nav.off = 0;   // spróbujemy znów za 15 s, jeśli nadal jesteś poza trasą
  } finally {
    nav.rerouting = false;
    renderNavUi();
  }
}

function renderNavUi() {
  if (!nav.active || !nav.route) return;
  const R = nav.route, banner = $('#nav-banner');
  banner.classList.toggle('off', nav.rerouting);
  banner.classList.toggle('done', nav.arrived);
  const then = $('#nav-then');
  then.hidden = true;
  if (nav.arrived) {
    $('#nav-icon').innerHTML = maneuverIcon({ type: 4 });
    $('#nav-dist').textContent = 'Jesteś na miejscu';
    $('#nav-instr').textContent = state.focus?.label || '';
  } else if (nav.rerouting) {
    $('#nav-icon').innerHTML = '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>';
    $('#nav-dist').textContent = 'Nowa trasa';
    $('#nav-instr').textContent = 'Zjechałeś z trasy, wyznaczam nową…';
  } else {
    const k = nav.next, m = R.man[k];
    $('#nav-icon').innerHTML = maneuverIcon(m);
    $('#nav-dist').textContent = fmtNavDist(Math.max(0, R.cum[m.begin] - nav.along));
    $('#nav-instr').textContent = clean(m.text);
    const m2 = R.man[k + 1];
    if (m2 && R.cum[m2.begin] - R.cum[m.begin] < 300) { then.hidden = false; then.textContent = `Potem: ${lcFirst(clean(m2.text))}`; }
  }
  const rem = nav.arrived ? 0 : remainingTime();
  $('#nav-eta-time').textContent = nav.arrived ? 'Cel' : fmtClock(Date.now() + rem * 1000);
  $('#nav-eta-rest').textContent = nav.arrived ? 'Dotarłeś na miejsce' : `${fmtNavDur(rem)} · ${fmtKm(Math.max(0, R.total - nav.along))}`;
  document.body.classList.toggle('nav-done', nav.arrived);
}

$('#nav-go').addEventListener('click', () => (nav.route ? startNav() : planRoute()));
$('#nav-cancel').addEventListener('click', () => { clearRoute(); renderNav(); if (state.focus) map.setView([state.focus.lat, state.focus.lon], 16); });
$('#nav-end').addEventListener('click', () => endNav());
$('#nav-mute').addEventListener('click', () => {
  nav.muted = !nav.muted;
  localStorage.setItem('md-nav-muted', nav.muted ? '1' : '0');
  if (nav.muted && 'speechSynthesis' in window) speechSynthesis.cancel();
  muteIcon();
});
$('#nav-overview').addEventListener('click', () => {
  if (!nav.route) return;
  setFollow(false);
  map.fitBounds(L.latLngBounds(nav.route.pts.slice(nav.seg)), { paddingTopLeft: [30, 150], paddingBottomRight: [70, 110], maxZoom: 17 });
});
$('#nav-follow').addEventListener('click', () => setFollow(true));
for (const b of document.querySelectorAll('.btn-3d')) b.addEventListener('click', () => set3d(!pref3d));
set3d(pref3d, true);

$('#btn-full').addEventListener('click', () => setFullMap(true));
$('#btn-full-exit').addEventListener('click', () => setFullMap(false));
$('#btn-full-follow').addEventListener('click', () => $('#btn-follow').click());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('map-full')) setFullMap(false);
});
$('#btn-follow').addEventListener('click', () => {
  setFollow(!state.follow);
  if (state.follow && posMarker) map.setView(posMarker.getLatLng(), followZoom());
});

/* ---------------- Wyszukiwanie miejscowości i adresów ---------------- */
// Adresy, ulice i miejscowości podpowiada Photon (geokoder OpenStreetMap stworzony do
// wyszukiwania podczas pisania), z krótkim opóźnieniem po ostatnim naciśnięciu klawisza.
let focusMarker = null, searchCtl = null, searchTimer = null;
const qInput = $('#q'), resultsEl = $('#results');
const SEARCH_DELAY = 350;
// Cała Polska (minLon, minLat, maxLon, maxLat). Wyniki bliżej Ciebie idą wyżej.
const SEARCH_BBOX = '14.07,48.99,24.15,54.84';
// Punkt odniesienia: Twoja pozycja z GPS, a gdy jej nie ma, Kraków.
function searchOrigin() {
  if (posMarker) { const ll = posMarker.getLatLng(); return { p: [ll.lat, ll.lng], name: 'stąd' }; }
  return { p: KRAKOW, name: 'od Krakowa' };
}

function closeResults() { resultsEl.hidden = true; resultsEl.replaceChildren(); }

function resultButton(name, sub, tag, onPick) {
  const b = el('button', { type: 'button' },
    el('span', {}, el('span', { class: 'r-name' }, name), sub ? el('span', { class: 'r-sub' }, sub) : null),
    tag ? el('span', { class: 'r-tag' }, tag) : null);
  b.addEventListener('click', onPick);
  return el('li', {}, b);
}

function renderResults(q, remote, info) {
  resultsEl.replaceChildren();
  for (const r of remote || []) resultsEl.append(resultButton(r.label, r.sub, null, () => focusOn(r)));
  if (info) resultsEl.append(el('li', { class: 'r-info' }, info));
  resultsEl.hidden = !resultsEl.children.length;
}

const TOWN_TYPES = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'locality', 'isolated_dwelling']);

// Jeden wynik Photona → { label, sub, town, kind, lat, lon, bbox }
function photonResult(f) {
  const p = f.properties || {};
  const [lon, lat] = f.geometry.coordinates;
  const isTown = p.osm_key === 'place' && TOWN_TYPES.has(p.osm_value);
  const town = isTown ? p.name : (p.city || p.town || p.village || p.locality || p.county || p.name);
  let label, kind;
  if (p.housenumber) {
    kind = 'address';
    const addr = `${p.street || p.locality || town} ${p.housenumber}`;
    label = p.name && p.name !== p.street ? `${p.name}, ${addr}` : addr;
  } else if (isTown) {
    kind = 'town'; label = p.name;
  } else {
    kind = p.type === 'street' ? 'street' : 'place';
    label = p.name || p.street;
  }
  const o = searchOrigin();
  const km = Math.round(dist(o.p, [lat, lon]) / 1000);
  const where = kind === 'town' ? [p.county, p.state?.replace(/^województwo /, 'woj. ')] : [p.district && p.district !== town ? p.district : null, town, p.postcode];
  const sub = [...where, `${km} km ${o.name}`].filter(Boolean).join(' · ');
  // extent Photona: [minLon, maxLat, maxLon, minLat] → bbox w formacie Nominatim [minLat, maxLat, minLon, maxLon]
  const e = p.extent;
  const bbox = e ? [e[3], e[1], e[0], e[2]] : null;
  return { label, sub, town, kind, lat, lon, bbox };
}

async function searchRemote(q) {
  clearTimeout(searchTimer);
  searchCtl?.abort();
  const ctl = searchCtl = new AbortController();
  renderResults(q, null, 'Szukam…');
  const [oLat, oLon] = searchOrigin().p;
  const url = `https://photon.komoot.io/api/?limit=15&lat=${oLat.toFixed(4)}&lon=${oLon.toFixed(4)}&bbox=${SEARCH_BBOX}&q=${encodeURIComponent(q)}`;
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('photon ' + r.status);
    const data = await r.json();
    if (ctl !== searchCtl || qInput.value.trim() !== q) return;   // użytkownik pisze dalej
    const hasNumber = /\d/.test(q);
    const list = (data.features || [])
      .filter((f) => f.properties?.countrycode === 'PL' && !/^(gmina|powiat|województwo)\s/i.test(f.properties?.name || ''))
      .map(photonResult)
      .filter((x) => x.label)
      // gdy wpisano numer, dokładne adresy idą na górę
      .sort((a, b) => hasNumber ? (a.kind === 'address' ? 0 : 1) - (b.kind === 'address' ? 0 : 1) : 0);
    const seen = new Set();
    const uniq = list.filter((x) => { const k = x.label + '|' + x.town; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 8);
    renderResults(q, uniq, uniq.length ? null : 'Nie znalazłem takiego adresu w Polsce.');
  } catch (e) {
    if (e.name === 'AbortError') return;
    renderResults(q, [], 'Wyszukiwanie nie działa bez internetu.');
  }
}

// cel z wyszukiwarki: pinezka z podpisem, mapa na tym miejscu, przycisk „Wyznacz trasę”
function focusOn(r) {
  const { label, lat, lon, bbox } = r;
  clearRoute();
  state.focus = { label, lat, lon };
  qInput.value = label;
  $('#q-clear').hidden = false;
  closeResults();
  qInput.blur();
  setFollow(false);
  if (!focusMarker) {
    focusMarker = L.circleMarker([lat, lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#1D4ED8', fillOpacity: 1 }).addTo(map);
  } else focusMarker.setLatLng([lat, lon]);
  focusMarker.bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -10] }).openTooltip();
  const spread = bbox && bbox.length === 4 && (bbox[1] - bbox[0] > 0.0005 || bbox[3] - bbox[2] > 0.0005);
  if (spread) map.fitBounds([[bbox[0], bbox[2]], [bbox[1], bbox[3]]], { padding: [30, 30], maxZoom: 17 });
  else map.setView([lat, lon], r.kind === 'town' ? 14 : 18);
  renderNav();
  setStatus('');
}

function clearSearch() {
  clearTimeout(searchTimer);
  searchCtl?.abort();
  state.focus = null;
  clearRoute();
  qInput.value = '';
  $('#q-clear').hidden = true;
  closeResults();
  if (focusMarker) { focusMarker.remove(); focusMarker = null; }
  setStatus('');
  renderNav();
}

qInput.addEventListener('input', () => {
  $('#q-clear').hidden = !qInput.value;
  clearTimeout(searchTimer);
  searchCtl?.abort();
  const q = qInput.value.trim();
  if (!q) { closeResults(); return; }
  renderResults(q, null, q.length >= 3 ? 'Szukam…' : null);
  if (q.length >= 3) searchTimer = setTimeout(() => searchRemote(q), SEARCH_DELAY);
});
qInput.addEventListener('focus', () => {
  const q = qInput.value.trim();
  if (q && !state.focus) q.length >= 3 ? searchRemote(q) : renderResults(q, null, null);
});
$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = qInput.value.trim();
  if (q.length >= 2) searchRemote(q);
});
$('#q-clear').addEventListener('click', () => { clearSearch(); qInput.focus(); });
// „Nawiguj do adresu”: najpierw trzeba wybrać cel w wyszukiwarce
$('#nav-start').addEventListener('click', () => {
  qInput.placeholder = 'Dokąd jedziesz? Wpisz adres';
  qInput.focus();
  setStatus('Wpisz adres i wybierz go z listy, potem stuknij „Wyznacz trasę”.');
});
qInput.addEventListener('blur', () => { qInput.placeholder = 'Szukaj adresu lub miejscowości'; });
qInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeResults(); });
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.search-wrap')) closeResults(); });
$('#btn-theme').addEventListener('click', cycleMapTheme);
applyMapTheme();

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
init();
