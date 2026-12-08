import { Hub, CancelError } from './hub.js';
import { BleTransport } from './ble.js';
import { SimTransport } from './sim.js';
import { BTN, BTN_LABEL, toHex } from './protocol.js';
import { OPTIONS, PRESETS } from './menu.js';
import { distance, bearingTrue, destination, trueToMag, magToTrue, declinationAt } from './geo.js';

const VERSION = '1.0.0';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- settings & course (localStorage) ----------------
const DEFAULTS = {
  holdMs: 80, gapMs: 220, echoMs: 1200, requireEcho: true,
  coarseSteps: { range: 1, bearing: 5 }, fineSteps: { range: 0.1, bearing: 1 }, fine: false,
  maxPresses: 400, maxSelect: 60,
  declAuto: true, decl: -5.5, hubName: '',
  preset: 'fw907', menuOrder: PRESETS.fw907.order.slice(),
};
const load = (k, d) => { try { return Object.assign(structuredClone(d), JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return structuredClone(d); } };
let settings = load('buoy.settings', DEFAULTS);
const saveSettings = () => localStorage.setItem('buoy.settings', JSON.stringify(settings));
const COURSE0 = { origin: null, buoys: {}, wps: [] };
let course = load('buoy.course', COURSE0);
const saveCourse = () => localStorage.setItem('buoy.course', JSON.stringify(course));

let me = null; // phone position {lat, lon, acc, alt}
const decl = () => {
  if (settings.declAuto) {
    const p = course.origin || me;
    if (p) { const d = declinationAt(p.lat, p.lon); if (d != null) return d; }
  }
  return +settings.decl || 0;
};

// ---------------- hub ----------------
const hub = new Hub(() => settings);
let transport = null;

function toast(msg, err = false, ms = 3500) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function runAction(p, okMsg) {
  try {
    const r = await p;
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    return r;
  } catch (e) {
    if (e instanceof CancelError) toast('Cancelled. Sent button 4 to leave Program Mode.');
    else toast(e.message, true, 6000);
    hub.log(e.message, 'err');
    return undefined;
  }
}

function setConn(state, detail = '') {
  const el = $('connState');
  const sim = transport && transport.kind === 'sim';
  el.className = 'pill ' + (state === 'connected' ? (sim ? 'sim' : 'on') : state === 'disconnected' ? 'off' : 'wait');
  el.textContent = state === 'connected' ? `● ${detail}` : state === 'disconnected' ? (detail || 'Not connected') : `${state}… ${detail}`;
  $('btnConnect').textContent = state === 'disconnected' ? 'Connect' : 'Disconnect';
  hub.log(`Connection: ${state} ${detail}`, 'info');
  render();
}

function connectSheet() {
  if (transport && transport.connected) { transport.disconnect(); return; }
  const hasBle = BleTransport.available();
  sheet(`<h3>Connect</h3>
    ${hasBle ? '' : '<p class="note"><b>This browser has no Bluetooth.</b> On iPhone/iPad, install the free <b>Bluefy</b> app from the App Store and open this same page in it. You can still try the Simulator here.</p>'}
    <p class="note">Power on the hub first and close Bluefruit Connect (the hub accepts one phone at a time).</p>
    <button class="btn big primary" data-act="ble" ${hasBle ? '' : 'disabled'}>🔵 Connect to hub</button>
    <button class="btn big" data-act="all" ${hasBle ? '' : 'disabled'}>Show all Bluetooth devices</button>
    <button class="btn big" data-act="sim">🧪 Simulator (no hardware)</button>
    <button class="btn" data-act="close">Cancel</button>`, {
    ble: () => connectBle(false), all: () => connectBle(true), sim: connectSim,
  });
}

function newTransportCallbacks() {
  return { onText: t => hub.feed(t), onState: setConn, log: (m, d) => hub.log(m, d) };
}
async function connectBle(acceptAll) {
  closeSheet();
  if (transport) await transport.disconnect().catch(() => {});
  transport = new BleTransport(newTransportCallbacks());
  hub.attach(transport);
  try { await transport.connect({ acceptAll }); }
  catch (e) { setConn('disconnected'); if (e.name !== 'NotFoundError') toast(e.message, true, 6000); else toast('No device chosen'); }
}
async function connectSim() {
  closeSheet();
  if (transport) await transport.disconnect().catch(() => {});
  const center = course.origin || me || (map ? { lat: map.getCenter().lat, lon: map.getCenter().lng } : null);
  transport = new SimTransport({ ...newTransportCallbacks(), center });
  hub.attach(transport);
  await transport.connect();
  toast('Simulator running: a fake hub with 2 spokes. Faint dashed dots on the map are where the fake buoys really are.', false, 6000);
}

// ---------------- sheets & progress ----------------
let sheetHandlers = {};
function sheet(html, handlers = {}) {
  $('sheetBody').innerHTML = html; sheetHandlers = handlers; $('sheet').classList.remove('hidden');
}
function closeSheet() { $('sheet').classList.add('hidden'); }
$('sheet').addEventListener('click', e => {
  if (e.target.id === 'sheet') return closeSheet();
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act;
  if (act === 'close') return closeSheet();
  if (sheetHandlers[act]) sheetHandlers[act](a);
});
function confirmSheet(title, body, okLabel = 'Go') {
  return new Promise(res => sheet(`<h3>${title}</h3><div class="note">${body}</div>
    <button class="btn big primary" data-act="ok">${okLabel}</button><button class="btn big" data-act="no">Cancel</button>`,
  { ok: () => { closeSheet(); res(true); }, no: () => { closeSheet(); res(false); } }));
}

hub.addEventListener('progress', e => {
  const { name, step, pct } = e.detail;
  $('progress').classList.remove('hidden');
  $('progTitle').textContent = name; $('progStep').textContent = step;
  if (pct != null) $('progBar').style.width = Math.round(pct * 100) + '%';
});
hub.addEventListener('macro-done', () => { $('progress').classList.add('hidden'); $('progBar').style.width = '0'; });
$('btnCancel').onclick = () => hub.cancel();

// ---------------- status ----------------
let renderQueued = false;
function render() {
  if (renderQueued) return; renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderStatus(); renderBuoyLists(); renderMap(); });
}
function renderStatus() {
  const s = hub.status1, s2 = hub.status2;
  $('stName').textContent = s ? s.name : (hub.connected ? 'waiting…' : '—');
  $('stHub').classList.toggle('hidden', !(s && s.name === hub.hubName));
  const cell = (id, txt, cls) => { const el = $(id); el.textContent = txt; el.parentElement.className = 'st-cell ' + (cls || ''); };
  if (s) {
    const v = s.volts;
    cell('stVolts', v.toFixed(1) + 'V', v >= 7.8 ? 'ok' : v >= 7.4 ? 'warn' : 'bad');
    const minS = Math.min(s.sats1, s.sats2);
    cell('stSats', `${s.sats1},${s.sats2}`, minS >= 10 ? 'ok' : minS >= 6 ? 'warn' : 'bad');
    cell('stThrust', s.thrust + '%', s.thrust <= 25 ? 'ok' : s.thrust <= 50 ? 'warn' : 'bad');
    cell('stDist', s.distAnchor.toFixed(1) + 'm', s.distAnchor <= 2 ? 'ok' : s.distAnchor <= 5 ? 'warn' : '');
  } else ['stVolts', 'stSats', 'stThrust', 'stDist'].forEach(id => cell(id, '–'));
  $('stLine2').textContent = !s2 ? (hub.connected ? 'Waiting for status lines…' : 'Connect to the hub to see its status.')
    : s2.kind === 'wp' ? `Assigned ${s2.wp}${s2.attr ? ' (' + s2.attr + ')' : ''} · ${s2.range} m @ ${s2.bearing}° mag from origin`
    : `Position ${s2.lat.toFixed(6)}, ${s2.lon.toFixed(6)}`;
  $('stMsg').textContent = hub.lastMessage || '—';
  $('driveName').textContent = s ? s.name : '—';
}
hub.addEventListener('line', e => {
  const l = e.detail;
  // Learn assigned WP positions from row 2 when an origin is known
  if (l.kind === 'status2' && hub.status2.kind === 'wp' && hub.status1 && course.origin) {
    const s2 = hub.status2, name = hub.status1.name;
    const pos = destination(course.origin, s2.range, magToTrue(s2.bearing, decl()));
    const b = course.buoys[name] || (course.buoys[name] = {});
    if (!b.lat || distance(b, pos) > 0.5 || b.wp !== s2.wp) { Object.assign(b, pos, { wp: s2.wp }); saveCourse(); }
  }
  render();
});
hub.addEventListener('buoys', render);
hub.addEventListener('wps', e => {
  const rows = e.detail;
  course.wps = rows.map(r => ({ name: r.wp, range: r.range, bearing: r.bearing, origin: r.origin, offset: r.offset, buoy: r.buoy || null }));
  if (course.origin) for (const r of rows) if (r.buoy) {
    const pos = destination(course.origin, r.range, magToTrue(r.bearing, decl()));
    course.buoys[r.buoy] = { ...(course.buoys[r.buoy] || {}), ...pos, wp: r.wp };
  }
  saveCourse(); render();
  toast(`Read ${rows.length} WP rows from the hub`);
});

// ---------------- log ----------------
const logEl = $('log'); const logBuf = [];
hub.addEventListener('log', e => {
  const { text, dir, t } = e.detail;
  logBuf.push(e.detail); if (logBuf.length > 2000) logBuf.shift();
  if (dir === 'rxraw' && !$('chkRaw').checked) return;
  if (dir === 'rxs' && !$('chkStatusLog').checked) return;
  const div = document.createElement('div'); div.className = dir;
  const tag = { tx: '→', rx: '←', rxs: '←', rxraw: '⋯', err: '!', warn: '!', info: '·' }[dir] || '';
  div.textContent = `${new Date(t).toLocaleTimeString()} ${tag} ${text}`;
  logEl.appendChild(div); while (logEl.childNodes.length > 600) logEl.removeChild(logEl.firstChild);
  if ($('tab-log').classList.contains('active')) logEl.scrollIntoView({ block: 'end' });
});
$('btnLogClear').onclick = () => { logEl.innerHTML = ''; logBuf.length = 0; };
$('btnLogCopy').onclick = async () => {
  const txt = logBuf.map(l => `${new Date(l.t).toISOString()} ${l.dir} ${l.text}`).join('\n');
  try { await navigator.clipboard.writeText(txt); toast('Log copied'); } catch (e) { toast('Copy failed; long-press the log to select it', true); }
};

// ---------------- tabs ----------------
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'map' && map) setTimeout(() => map.invalidateSize(), 50);
});
$('btnConnect').onclick = connectSheet;

// ---------------- map ----------------
let map, layers, layerIdx = 0, meMarker, meCircle, originMarker, placing = null, originTapMode = false;
const buoyMarkers = new Map(), wpMarkers = [], liveMarkers = new Map(), truthMarkers = new Map();
let centeredOnce = false;

function initMap() {
  if (!window.L) { $('mapHint').textContent = 'Map library failed to load.'; return; }
  map = L.map('map', { zoomControl: false, maxZoom: 22 }).setView([33.4065, -84.5768], 17);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  layers = [
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 19, maxZoom: 22, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' }),
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 22, attribution: '© OpenStreetMap contributors' }),
  ];
  layers[0].addTo(map);
  map.on('click', onMapClick);
  if (course.origin) { map.setView([course.origin.lat, course.origin.lon], 18); centeredOnce = true; }
}
$('btnLayer').onclick = () => { map.removeLayer(layers[layerIdx]); layerIdx = (layerIdx + 1) % layers.length; layers[layerIdx].addTo(map); $('btnLayer').textContent = layerIdx ? '🗺' : '🛰'; };
$('btnCenter').onclick = () => { if (me) map.setView([me.lat, me.lon], Math.max(map.getZoom(), 18)); else toast('No phone location yet (allow Location for this browser)', true); };

const icon = (html, cls, size) => L.divIcon({ html, className: cls, iconSize: size, iconAnchor: [size[0] / 2, size[1] / 2] });

function rbFromOrigin(pos) {
  const r = distance(course.origin, pos), bt = bearingTrue(course.origin, pos);
  return { range: r, bearing: trueToMag(bt, decl()), bearingTrue: bt };
}

function renderMap() {
  if (!map) return;
  // origin
  if (course.origin) {
    const ll = [course.origin.lat, course.origin.lon];
    if (!originMarker) originMarker = L.marker(ll, { icon: icon('⊕', 'omark', [30, 30]), zIndexOffset: 500 }).addTo(map).bindTooltip('Origin', { permanent: false });
    else originMarker.setLatLng(ll);
  } else if (originMarker) { map.removeLayer(originMarker); originMarker = null; }
  // WPs from List WPs
  wpMarkers.forEach(m => map.removeLayer(m)); wpMarkers.length = 0;
  if (course.origin) for (const w of course.wps) {
    const p = destination(course.origin, w.range, magToTrue(w.bearing, decl()));
    wpMarkers.push(L.marker([p.lat, p.lon], { icon: icon(`<div class="wmark"></div><div class="wlabel">${esc(w.name)}${w.origin ? ' (origin)' : ''}</div>`, '', [14, 14]), interactive: false }).addTo(map));
  }
  // buoys at their target / assigned positions (draggable)
  const ctl = hub.controlled;
  for (const [name, b] of Object.entries(course.buoys)) {
    if (b.lat == null) continue;
    const isHub = name === hub.hubName;
    const html = `<div class="bmark ${isHub ? 'hub' : ''} ${name === ctl ? 'sel' : ''}">${isHub ? 'H' : esc(name.replace(/^B-?/i, '').slice(0, 3))}</div><div class="blabel">${esc(name)}${b.wp ? ' → ' + esc(b.wp) : ''}</div>`;
    let m = buoyMarkers.get(name);
    if (!m) {
      m = L.marker([b.lat, b.lon], { draggable: true, icon: icon(html, '', [30, 30]), zIndexOffset: 1000 }).addTo(map);
      m.on('dragend', () => onBuoyDragged(name, m));
      m.on('click', () => buoyMenu(name));
      buoyMarkers.set(name, m);
    } else if (!m.dragging || !m._dragActive) { m.setLatLng([b.lat, b.lon]); m.setIcon(icon(html, '', [30, 30])); }
  }
  for (const [name, m] of buoyMarkers) if (!course.buoys[name] || course.buoys[name].lat == null) { map.removeLayer(m); buoyMarkers.delete(name); }
  // live positions (row 2 lat/lon mode)
  for (const b of hub.buoys.values()) {
    if (!b.livePos) continue;
    let m = liveMarkers.get(b.name);
    if (!m) { m = L.marker([b.livePos.lat, b.livePos.lon], { icon: icon('<div class="livemark"></div>', '', [14, 14]), interactive: false }).addTo(map).bindTooltip(`${b.name} (live)`, { permanent: true, direction: 'right', offset: [8, 0] }); liveMarkers.set(b.name, m); }
    else m.setLatLng([b.livePos.lat, b.livePos.lon]);
  }
  // simulator truth
  const truth = transport && transport.kind === 'sim' && transport.connected ? transport.truth() : [];
  for (const t of truth) {
    let m = truthMarkers.get(t.name);
    if (!m) { m = L.marker([t.lat, t.lon], { icon: icon('<div class="truthmark"></div>', '', [10, 10]), interactive: false }).addTo(map); truthMarkers.set(t.name, m); }
    else m.setLatLng([t.lat, t.lon]);
  }
  if (!truth.length) { truthMarkers.forEach(m => map.removeLayer(m)); truthMarkers.clear(); }
  // hint
  const hint = $('mapHint');
  if (placing) hint.textContent = `Tap the map where ${placing} should go.`;
  else if (originTapMode) hint.textContent = 'Tap the map on the origin WP spot.';
  else if (!course.origin) hint.textContent = 'Step 1: tap ⊕ Origin to tell the app where the hub’s origin WP is.';
  else if (!Object.keys(course.buoys).length) hint.textContent = 'Tap ↻ List WPs to draw your course, or ＋ Place buoy.';
  else hint.textContent = 'Drag a buoy to move it. Tap a buoy for options.';
}
setInterval(() => { if (transport && transport.kind === 'sim') renderMap(); }, 1000);

function onMapClick(e) {
  const pos = { lat: e.latlng.lat, lon: e.latlng.lng };
  if (originTapMode) { originTapMode = false; setOrigin(pos, 'map tap'); return; }
  if (placing) { const name = placing; placing = null; requestMove(name, pos); render(); }
}

function setOrigin(pos, how) {
  course.origin = { lat: pos.lat, lon: pos.lon, how, t: Date.now() };
  // re-project known WPs and buoy targets from their range/bearing
  for (const w of course.wps) if (w.buoy) { const p = destination(course.origin, w.range, magToTrue(w.bearing, decl())); course.buoys[w.buoy] = { ...(course.buoys[w.buoy] || {}), ...p, wp: w.name }; }
  saveCourse(); render(); toast(`Origin set (${how})`);
}

$('btnOrigin').onclick = () => {
  const ctl = hub.controlled, live = ctl && hub.buoys.get(ctl)?.livePos;
  sheet(`<h3>Where is the hub’s origin WP?</h3>
    <p class="note">The hub measures range and bearing from its <b>origin WP</b>. Put the app’s origin on the same spot. ${course.origin ? `Now: ${course.origin.lat.toFixed(6)}, ${course.origin.lon.toFixed(6)} (${esc(course.origin.how)})` : 'Not set yet.'}</p>
    <button class="btn big primary" data-act="here" ${me ? '' : 'disabled'}>📍 Here: my phone’s GPS ${me ? `(±${Math.round(me.acc)} m)` : '(no fix yet)'}</button>
    <button class="btn big" data-act="live" ${live ? '' : 'disabled'}>🛟 Controlled buoy’s live position ${live ? '(' + esc(ctl) + ')' : '(turn on Row 2: lat/lon in Fleet)'}</button>
    <button class="btn big" data-act="tap">👆 Tap it on the map</button>
    <label class="field">Or type lat, lon <input id="originTxt" placeholder="33.40650, -84.57680" inputmode="decimal"></label>
    <button class="btn" data-act="typed">Use typed position</button>
    <button class="btn" data-act="close">Cancel</button>`, {
    here: () => { closeSheet(); setOrigin(me, 'phone GPS'); },
    live: () => { closeSheet(); setOrigin(live, `${ctl} live position`); },
    tap: () => { closeSheet(); originTapMode = true; render(); },
    typed: () => {
      const m = /(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/.exec($('originTxt').value);
      if (!m) return toast('Type it like 33.40650, -84.57680', true);
      closeSheet(); setOrigin({ lat: +m[1], lon: +m[2] }, 'typed');
    },
  });
};

$('btnPlace').onclick = () => {
  const names = knownBuoyNames();
  if (!names.length) return toast('No buoys known yet. Connect, then Fleet → Find buoys.', true);
  sheet(`<h3>Send which buoy?</h3><p class="note">Pick a buoy, then tap the map where it should go.</p>
    ${names.map(n => `<button class="btn big" data-act="pick" data-n="${esc(n)}">${esc(n)}</button>`).join('')}
    <button class="btn" data-act="close">Cancel</button>`, { pick: a => { closeSheet(); placing = a.dataset.n; render(); } });
};
$('btnListWps').onclick = () => runAction(hub.listWps());

function knownBuoyNames() {
  const s = new Set([...hub.buoys.keys(), ...Object.keys(course.buoys)]);
  return [...s].sort((a, b) => (a === hub.hubName ? -1 : b === hub.hubName ? 1 : a.localeCompare(b, undefined, { numeric: true })));
}

function onBuoyDragged(name, marker) {
  const ll = marker.getLatLng();
  requestMove(name, { lat: ll.lat, lon: ll.lng }, () => { const b = course.buoys[name]; if (b && b.lat != null) marker.setLatLng([b.lat, b.lon]); });
}

async function requestMove(name, pos, revert = () => {}) {
  if (!course.origin) { revert(); toast('Set the origin first (⊕ Origin)', true); return; }
  const rb = rbFromOrigin(pos);
  const range = Math.round(rb.range * 10) / 10, bearing = Math.round(rb.bearing);
  const ok = await confirmSheet(`Move ${esc(name)}?`,
    `New spot: <b>${range} m</b> at <b>${bearing}° magnetic</b> (${Math.round(rb.bearingTrue)}° true, declination ${decl().toFixed(1)}°) from the origin.<br><br>
     The app will press: 4 → <i>Create WP using range/bearing</i> → arrows to ${range} m / ${bearing}° → 2, then 4 → <i>Assign WP to buoy</i> → ${esc(name)} + new WP → 2.
     The hub rounds to its step size. Keep the phone near the hub until it finishes.`, 'Move it');
  if (!ok) { revert(); return; }
  const wp = await runAction(hub.moveBuoy(name, range, bearing), r => `${name} → ${r.name} (${r.range} m, ${r.bearing}°). It is on its way.`);
  if (!wp) { revert(); return; }
  const target = destination(course.origin, wp.range, magToTrue(wp.bearing, decl()));
  course.buoys[name] = { ...(course.buoys[name] || {}), ...target, wp: wp.name };
  course.wps = course.wps.filter(w => w.name !== wp.name).concat([{ name: wp.name, range: wp.range, bearing: wp.bearing, buoy: name }]);
  saveCourse(); render();
}

function buoyMenu(name) {
  sheet(`<h3>${esc(name)}</h3>
    <button class="btn big primary" data-act="ctl">🎮 Control / drive this buoy</button>
    <button class="btn big" data-act="place">👆 Tap a new spot on the map</button>
    <button class="btn big" data-act="cal">🧭 Calibrate compass</button>
    <button class="btn big" data-act="wp">📌 Make a WP at its location</button>
    <button class="btn" data-act="forget">Hide from map</button>
    <button class="btn" data-act="close">Close</button>`, {
    ctl: () => { closeSheet(); runAction(hub.selectBuoy(name), `Now controlling ${name}`); },
    place: () => { closeSheet(); placing = name; render(); },
    cal: () => { closeSheet(); calibrateFlow(name); },
    wp: () => { closeSheet(); runAction(hub.wpFromBuoy(name), r => `Created ${r || 'WP'} at ${name}`); },
    forget: () => { closeSheet(); delete course.buoys[name]; saveCourse(); render(); },
  });
}

// ---------------- drive ----------------
(function buildCompass() {
  const c = $('compass');
  for (let h = 0; h < 360; h += 30) {
    const b = document.createElement('button');
    const card = h % 90 === 0;
    b.className = 'dir' + (card ? ' card' : '');
    b.textContent = card ? { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[h] : h + '°';
    const a = (h - 90) * Math.PI / 180, r = 40;
    b.style.left = 50 + r * Math.cos(a) + '%'; b.style.top = 50 + r * Math.sin(a) + '%';
    b.onclick = () => runAction(hub.drive(h));
    c.appendChild(b);
  }
  const an = document.createElement('button'); an.className = 'anchor'; an.textContent = '⚓ ANCHOR';
  an.onclick = () => runAction(hub.anchor(), 'Anchor set (button 3)');
  c.appendChild(an);
})();
$('btnToHub').onclick = () => runAction(hub.returnToHub(), 'Sent button 4');

function renderBuoyLists() {
  const names = knownBuoyNames(), ctl = hub.controlled;
  $('driveBuoys').innerHTML = names.length ? names.map(n => `<button class="chip ${n === ctl ? 'on' : ''}" data-n="${esc(n)}">${esc(n)}${n === hub.hubName ? ' (hub)' : ''}</button>`).join('')
    : '<span class="note">No buoys known yet. Fleet → Find buoys.</span>';
  $('buoyList').innerHTML = names.map(n => {
    const b = hub.buoys.get(n) || {}, c = course.buoys[n] || {}, st = b.status;
    return `<div class="card"><div class="t">${esc(n)} ${n === hub.hubName ? '<span class="badge">HUB</span>' : ''} ${n === ctl ? '<span class="badge" style="background:#0a7d24">CONTROLLING</span>' : ''}</div>
      <div class="note">${st ? `${st.volts}V · sats ${st.sats1},${st.sats2} · thrust ${st.thrust}% · ${st.distAnchor} m from anchor · seen ${new Date(b.seen).toLocaleTimeString()}` : 'No status yet (select it to see its data).'}
      ${b.wp || c.wp ? `<br>Assigned WP: ${esc(b.wp || c.wp)}` : ''}</div>
      <div class="acts"><button class="btn small" data-a="ctl" data-n="${esc(n)}">Control</button>
      <button class="btn small" data-a="cal" data-n="${esc(n)}">Calibrate</button>
      <button class="btn small" data-a="wp" data-n="${esc(n)}">WP here</button>
      <button class="btn small" data-a="place" data-n="${esc(n)}">Place on map</button></div></div>`;
  }).join('') || '<p class="note">None yet.</p>';
  $('wpList').innerHTML = course.wps.length ? course.wps.map(w => `<div>${esc(w.name)}${w.origin ? ' <b>(origin)</b>' : ''}${w.offset ? ' <b>(offset)</b>' : ''}: ${w.range} m @ ${w.bearing}° mag${w.buoy ? ' → ' + esc(w.buoy) : ''}</div>`).join('') : 'None yet. Tap “List WPs”.';
}
$('driveBuoys').onclick = e => { const n = e.target.closest('[data-n]')?.dataset.n; if (n) runAction(hub.selectBuoy(n), `Now controlling ${n}`); };
$('buoyList').onclick = e => {
  const el = e.target.closest('[data-a]'); if (!el) return;
  const n = el.dataset.n;
  ({ ctl: () => runAction(hub.selectBuoy(n), `Now controlling ${n}`), cal: () => calibrateFlow(n),
    wp: () => runAction(hub.wpFromBuoy(n), r => `Created ${r || 'WP'} at ${n}`),
    place: () => { placing = n; document.querySelector('#tabs [data-tab=map]').click(); render(); } })[el.dataset.a]();
};

// ---------------- fleet actions ----------------
$('btnHome').onclick = async () => {
  if (!me) return toast('No phone GPS fix yet. Allow Location for this browser and wait a moment.', true);
  if (!await confirmSheet('Bring all buoys to you?', `Sends your location (±${Math.round(me.acc)} m), then 4 → “All buoys to operator” → 2. Every buoy, including the hub, drives to where you are standing.`, 'Bring them home')) return;
  runAction(hub.allHome(me), 'Buoys are coming to you');
};
$('btnAllWps').onclick = () => runAction(hub.allToWps(), 'Buoys going to assigned WPs');
$('btnScan').onclick = () => runAction(hub.scanBuoys(), r => r.length ? `Found: ${r.join(', ')}` : 'No buoy names echoed');
$('btnList2').onclick = () => runAction(hub.listWps());
$('btnBind').onclick = async () => {
  if (!await confirmSheet('Bind spokes to this hub?', 'Turn on every spoke buoy near the hub first. Runs 4 → “Broadcast master MAC” → 2. Needed once for new spokes.', 'Bind')) return;
  runAction(hub.bindSpokes(), 'Broadcast sent. Wait a few seconds, then Find buoys.');
};
$('btnApple').onclick = () => runAction(hub.configureApple(), r => r || 'Configured for Apple');
$('btnRow2').onclick = () => runAction(hub.toggleSecondRow(), r => r || 'Second row toggled');
$('btnCoarse').onclick = () => runAction(hub.toggleCoarseFine().then(r => { if (r) { settings.fine = /fine/i.test(r); saveSettings(); fillSettings(); } return r; }), r => r || 'Toggled');

async function calibrateFlow(name) {
  if (!await confirmSheet(`Calibrate ${esc(name)}’s compass?`, 'Hold the buoy level (on the ground or in the water by hand). When the countdown starts, turn it slowly through <b>one full circle (360°) or a bit more</b>, finishing within 20 seconds. Keep it away from metal.', 'Start')) return;
  const r = await runAction(hub.calibrate(name));
  if (r === undefined) return;
  let left = 20;
  sheet(`<h3>Rotate ${esc(name)} slowly 360°</h3><div class="countdown" id="cd">20</div><p class="note">Hub: ${esc(r || '')}</p><button class="btn" data-act="close">Close</button>`);
  const t = setInterval(() => { left--; const el = $('cd'); if (el) el.textContent = left; if (left <= 0) { clearInterval(t); if (el) el.textContent = 'Done'; } }, 1000);
}

// ---------------- raw pad ----------------
document.querySelectorAll('.pbtn').forEach(b => {
  const n = +b.dataset.b;
  const down = e => { e.preventDefault(); if (b.classList.contains('down')) return; b.classList.add('down'); hub.rawDown(n); };
  const up = e => { e.preventDefault(); if (!b.classList.contains('down')) return; b.classList.remove('down'); hub.rawUp(n); };
  b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
});
$('btnSendLoc').onclick = () => { if (!me) return toast('No phone GPS fix yet', true); hub.sendLocation(me.lat, me.lon, me.alt).then(() => toast('Location sent'), e => toast(e.message, true)); };
setInterval(() => { if ($('chkStreamLoc').checked && me && hub.connected && !hub.macro) hub.sendLocation(me.lat, me.lon, me.alt).catch(() => {}); }, 3000);

// ---------------- geolocation ----------------
function startGeo() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(p => {
    me = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude || 0 };
    if (!map) return;
    const ll = [me.lat, me.lon];
    if (!meMarker) {
      meCircle = L.circle(ll, { radius: me.acc, color: '#2979ff', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
      meMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2979ff', fillOpacity: 1 }).addTo(map).bindTooltip('You');
    } else { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(me.acc); }
    if (!centeredOnce) { centeredOnce = true; map.setView(ll, 18); }
    fillDeclNote();
  }, err => hub.log('Location: ' + err.message, 'warn'), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

// ---------------- settings UI ----------------
const bindNum = (id, get, set) => { const el = $(id); el.onchange = () => { set(+el.value); saveSettings(); }; };
function fillSettings() {
  $('setHold').value = settings.holdMs; $('setGap').value = settings.gapMs; $('setEcho').value = settings.echoMs;
  $('setRequireEcho').checked = settings.requireEcho;
  $('setCR').value = settings.coarseSteps.range; $('setCB').value = settings.coarseSteps.bearing;
  $('setFR').value = settings.fineSteps.range; $('setFB').value = settings.fineSteps.bearing;
  $('setFine').checked = settings.fine; $('setMaxP').value = settings.maxPresses;
  $('setDeclAuto').checked = settings.declAuto; $('setDecl').value = settings.decl; $('setDecl').disabled = settings.declAuto;
  $('setHubName').value = settings.hubName;
  $('setPreset').innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}" ${settings.preset === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('') +
    `<option value="custom" ${settings.preset === 'custom' ? 'selected' : ''}>Custom / learned</option>`;
  $('menuList').innerHTML = settings.menuOrder.map((k, i) => `<li>${esc(OPTIONS[k]?.label || k)}<button class="btn small" data-up="${i}">▲</button><button class="btn small" data-dn="${i}">▼</button><button class="btn small" data-rm="${i}">✕</button></li>`).join('');
  fillDeclNote();
}
function fillDeclNote() {
  const p = course.origin || me;
  const auto = p ? declinationAt(p.lat, p.lon) : null;
  $('declNote').textContent = `In use: ${decl().toFixed(1)}°${auto != null ? ` (WMM2025 at ${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}: ${auto.toFixed(1)}°)` : ' (no location yet)'}. Peachtree City, GA is about −5.5° (west).`;
}
bindNum('setHold', 0, v => settings.holdMs = v); bindNum('setGap', 0, v => settings.gapMs = v); bindNum('setEcho', 0, v => settings.echoMs = v);
bindNum('setCR', 0, v => settings.coarseSteps.range = v); bindNum('setCB', 0, v => settings.coarseSteps.bearing = v);
bindNum('setFR', 0, v => settings.fineSteps.range = v); bindNum('setFB', 0, v => settings.fineSteps.bearing = v);
bindNum('setMaxP', 0, v => settings.maxPresses = v); bindNum('setDecl', 0, v => { settings.decl = v; fillDeclNote(); });
$('setRequireEcho').onchange = e => { settings.requireEcho = e.target.checked; saveSettings(); };
$('setFine').onchange = e => { settings.fine = e.target.checked; saveSettings(); };
$('setDeclAuto').onchange = e => { settings.declAuto = e.target.checked; saveSettings(); fillSettings(); render(); };
$('setHubName').onchange = e => { settings.hubName = e.target.value.trim(); saveSettings(); render(); };
$('setPreset').onchange = e => { const k = e.target.value; if (PRESETS[k]) { settings.preset = k; settings.menuOrder = PRESETS[k].order.slice(); saveSettings(); fillSettings(); } };
$('menuList').onclick = e => {
  const t = e.target, o = settings.menuOrder;
  const sw = (i, j) => { if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; };
  if (t.dataset.up) sw(+t.dataset.up, +t.dataset.up - 1);
  else if (t.dataset.dn) sw(+t.dataset.dn, +t.dataset.dn + 1);
  else if (t.dataset.rm) o.splice(+t.dataset.rm, 1);
  else return;
  settings.preset = 'custom'; saveSettings(); fillSettings();
};
$('btnLearn').onclick = async () => {
  const seen = await runAction(hub.learnMenu());
  if (!seen || !seen.length) return;
  const keys = seen.map(s => s.key);
  const unknown = seen.filter(s => !s.key).map(s => s.text);
  const ok = await confirmSheet('Menu read from the hub', `<ol>${seen.map(s => `<li>${esc(s.text)} ${s.key ? '' : '<b>(unrecognized)</b>'}</li>`).join('')}</ol>${unknown.length ? '<p>Unrecognized items are kept as placeholders so press counts stay right.</p>' : ''}`, 'Use this order');
  if (!ok) return;
  settings.menuOrder = keys.map((k, i) => k || `unknown${i}`);
  seen.forEach((s, i) => { if (!s.key) OPTIONS[`unknown${i}`] = { label: s.text, match: new RegExp(s.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }; });
  settings.preset = 'custom'; saveSettings(); fillSettings(); toast('Menu order saved');
};
$('btnResetSettings').onclick = async () => { if (await confirmSheet('Reset settings?', 'Timing, steps, menu order and declination go back to defaults.', 'Reset')) { settings = structuredClone(DEFAULTS); saveSettings(); fillSettings(); } };
$('btnResetCourse').onclick = async () => { if (await confirmSheet('Clear map data?', 'Forgets the origin, buoy positions and WP list stored in this browser. Nothing on the buoys changes.', 'Clear')) { course = structuredClone(COURSE0); saveCourse(); render(); } };
$('version').textContent = `Buoy Commander v${VERSION} · for Baker Creations Fleet firmware 9.07 · ${BleTransport.available() ? 'Web Bluetooth available' : 'no Web Bluetooth in this browser'}`;

// ---------------- boot ----------------
initMap(); fillSettings(); startGeo(); render();
if (!BleTransport.available()) hub.log('Web Bluetooth not available. On iPhone/iPad use the Bluefy browser.', 'warn');
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
let wakeLock = null;
async function keepAwake() { try { if (navigator.wakeLock && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {} }
document.addEventListener('visibilitychange', keepAwake); keepAwake();
window.__buoy = { hub, get transport() { return transport; }, course: () => course, settings: () => settings, connectSim, requestMove, setOrigin };
