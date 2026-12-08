// A fake Baker "Fleet" hub that behaves the way the FW 9.07 manual describes,
// so the app can be exercised without hardware. Echo texts are copied from the
// manual where it gives them; others are guesses (marked "guess").
import { decodePacket } from './protocol.js';
import { distance, destination, bearingTrue, magToTrue, trueToMag, norm360, declinationAt } from './geo.js';
import { OPTIONS, PRESETS } from './menu.js';

const SPEED = 1.5; // m/s
const SIM_ORDER = PRESETS.fw907.order;

export class SimTransport {
  constructor({ onText, onState, center }) {
    this.onText = onText; this.onState = onState; this.kind = 'sim';
    this.center = center || { lat: 33.4065, lon: -84.5768 };
    this.decl = declinationAt(this.center.lat, this.center.lon) ?? 0;
    this.connected = false; this.name = 'SIM Hub-8924';
  }

  async connect() {
    const c = this.center;
    const at = (r, b) => destination(c, r, b);
    this.buoys = [
      { name: 'Hub-8924', hub: true, pos: { ...c }, anchor: null, drive: null, wp: 0, sats: [5, 5] },
      { name: 'B-1', pos: at(25, 40), anchor: null, drive: null, wp: null, sats: [4, 6] },
      { name: 'B-2', pos: at(30, 120), anchor: null, drive: null, wp: null, sats: [6, 5] },
    ];
    this.buoys.forEach(b => { b.anchor = { ...b.pos }; b.heading = 0; b.thrust = 0; b.volts = 8.2 - Math.random() * 0.3; });
    const o = this.buoys[0].pos;
    this.wps = [{ name: 'WP-1', ...o }, { name: 'WP-2', ...o }];
    this.origin = 0; this.offset = 1; this.wpCount = 2;
    this.ctl = 0; this.pm = null; this.fine = false; this.latlonRow = false; this.apple = true;
    this.operator = null; this.relative = false; this.calUntil = 0;
    this.connected = true;
    this.onState('connected', this.name);
    this.tick = setInterval(() => this._physics(0.2), 200);
    this.status = setInterval(() => { if (!this.pm) this._sendStatus(); }, 1000);
    setTimeout(() => this._sendStatus(), 300);
  }

  async disconnect() {
    clearInterval(this.tick); clearInterval(this.status);
    this.connected = false; this.onState('disconnected');
  }

  async write(bytes) {
    if (!this.connected) throw new Error('Not connected');
    const p = decodePacket(bytes);
    if (!p || !p.crcOk) return;
    if (p.type === 'location') { this.operator = { lat: p.lat, lon: p.lon }; return; }
    if (p.type === 'button' && p.pressed) {
      // fixed-ish radio latency, but keep presses in order
      const at = Math.max(Date.now() + 30 + Math.random() * 40, (this.nextAt || 0) + 1);
      this.nextAt = at;
      setTimeout(() => this._button(p.button), at - Date.now());
    }
  }

  // ---------- output ----------
  _say(text) {
    const nl = this.apple ? '\n' : '\r\n';
    const data = text + nl;
    for (let i = 0; i < data.length; i += 20) { const chunk = data.slice(i, i + 20); this.onText(chunk); }
  }
  _wpRB(i) {
    const o = this._originPos();
    const w = this.wps[i];
    return { r: distance(o, w), b: trueToMag(bearingTrue(o, w), this.decl) };
  }
  _originPos() { return this.wps[this.origin]; }
  _sendStatus() {
    const b = this.buoys[this.ctl];
    const d = b.anchor ? distance(b.pos, b.anchor) : 0;
    this._say(`${b.name} ${d.toFixed(1)}m ${b.sats[0]},${b.sats[1]} ${Math.round(b.thrust)}% ${b.volts.toFixed(1)}V`);
    if (this.latlonRow) { this._say(`${b.pos.lat.toFixed(6)}, ${b.pos.lon.toFixed(6)}`); return; }
    if (b.wp == null) { this._say('No WP assigned'); return; }
    const { r, b: br } = this._wpRB(b.wp);
    const attr = b.wp === this.origin ? ' (origin)' : b.wp === this.offset ? ' (offset)' : '';
    this._say(`${this.wps[b.wp].name}${attr}, ${Math.round(r)}m, ${Math.round(br)}deg`);
  }

  // ---------- physics ----------
  _physics(dt) {
    for (const b of this.buoys) {
      if (b.sats[0] < 12 && Math.random() < 0.02) { b.sats[0]++; }
      if (b.sats[1] < 12 && Math.random() < 0.02) { b.sats[1]++; }
      b.volts = Math.max(7.2, b.volts - 0.00002);
      if (b.drive != null) {
        b.pos = destination(b.pos, SPEED * dt, magToTrue(b.drive, this.decl));
        b.heading = b.drive; b.thrust = 50;
      } else if (b.anchor) {
        const d = distance(b.pos, b.anchor);
        if (d > 1) {
          b.pos = destination(b.pos, Math.min(d, SPEED * dt), bearingTrue(b.pos, b.anchor));
          b.thrust = Math.min(50, 10 + d * 2);
        } else {
          b.thrust = 8 + Math.random() * 6;
          b.pos = destination(b.pos, Math.random() * 0.05, Math.random() * 360);
        }
      }
    }
  }

  // ---------- buttons ----------
  _button(n) {
    if (Date.now() < this.calUntil) return;
    if (!this.pm) return this._driveButton(n);
    return this._pmButton(n);
  }

  _driveButton(n) {
    const b = this.buoys[this.ctl];
    const card = { 5: 0, 8: 90, 6: 180, 7: 270 };
    if (card[n] != null) { b.card = card[n]; b.drive = card[n]; b.anchor = null; return; }
    if ((n === 1 || n === 2) && b.drive != null) { b.drive = norm360(b.card + (n === 1 ? -30 : 30)); return; }
    if (n === 3) { b.drive = null; b.anchor = { ...b.pos }; this._say(`${b.name} anchored`); return; } // guess
    if (n === 4) {
      if (this.ctl !== 0) { this.ctl = 0; this._say(`${this.buoys[0].name} selected`); return; } // guess
      this.pm = { opt: 0 };
      this._say('Press button-1/3 for options');
    }
  }

  _optKey() { return SIM_ORDER[this.pm.opt - 1]; }

  _optText(k) {
    switch (k) {
      case 'absRel': return this.relative ? 'Use absolute WPs' : 'Use relative WPs';
      case 'coarseFine': return this.fine ? 'Switch to coarse measurements' : 'Switch to fine measurements';
      case 'appleAndroid': return this.apple ? 'Configure for Android OS' : 'Configure for Apple OS';
      case 'allToOperator': return 'Send buoys to operator';
      case 'wpFromBuoy': return 'CreateWP using buoy location';
      case 'originWp': return 'Assign origin WP';
      case 'offsetWp': return 'Assign offset WP';
      case 'chipId': return 'Hub-8924, FW: 9.07, MAC: 12:34:56:78:9A:BC';
      default: return OPTIONS[k].label;
    }
  }

  _pmButton(n) {
    const pm = this.pm, N = SIM_ORDER.length;
    if (n === 1 || n === 3) {
      pm.opt = n === 1 ? (pm.opt % N) + 1 : (pm.opt <= 1 ? N : pm.opt - 1);
      Object.assign(pm, { buoy: this.ctl, wp: -1, range: 0, bearing: 0, stretch: 0, rotate: 0, touched: false });
      this._say(this._optText(this._optKey()));
      return;
    }
    if (n === 4) { this.pm = null; this._say('Exit without saving'); return; } // guess
    if (pm.opt === 0) { if (n === 2) { this.pm = null; this._say('Exit'); } return; }
    const k = this._optKey();
    const rStep = this.fine ? 0.1 : 1, aStep = this.fine ? 1 : 5, pStep = this.fine ? 1 : 5;
    const nb = this.buoys.length, nw = this.wps.length;
    const up = n === 5, down = n === 6, left = n === 7, right = n === 8;
    if (up || down || left || right) {
      switch (k) {
        case 'selectBuoy': case 'wpFromBuoy': case 'calibrate': case 'nameBuoy': case 'deleteBuoy':
          if (up || down) { pm.buoy = (pm.buoy + (up ? 1 : nb - 1)) % nb; this._say(this.buoys[pm.buoy].name); }
          return;
        case 'assignWp':
          if (up || down) { pm.buoy = (pm.buoy + (up ? 1 : nb - 1)) % nb; this._say(this.buoys[pm.buoy].name); }
          else { pm.wp = ((pm.wp < 0 ? (right ? -1 : 0) : pm.wp) + (right ? 1 : nw - 1)) % nw; this._say(this.wps[pm.wp].name); }
          return;
        case 'originWp': case 'offsetWp': case 'nameWp': case 'deleteWp':
          if (left || right) { pm.wp = ((pm.wp < 0 ? (right ? -1 : 0) : pm.wp) + (right ? 1 : nw - 1)) % nw; this._say(this.wps[pm.wp].name); }
          return;
        case 'wpRangeBearing':
          if (up || down) { pm.range = Math.max(0, +(pm.range + (up ? rStep : -rStep)).toFixed(1)); this._say(`Range, ${pm.range.toFixed(1)}m`); }
          else { pm.bearing = norm360(pm.bearing + (right ? aStep : -aStep)); this._say(`Bearing ${pm.bearing}deg`); }
          return;
        case 'rotateStretch':
          if (up || down) { pm.stretch = Math.max(-95, pm.stretch + (up ? pStep : -pStep)); this._say(`Stretch ${pm.stretch}%`); }
          else { pm.rotate = pm.rotate + (right ? aStep : -aStep); this._say(`Rotate ${pm.rotate} deg`); }
          return;
        default: return;
      }
    }
    if (n !== 2) return;
    // button 2: execute / save and leave Program Mode
    this.pm = null;
    const newWp = (pos) => { this.wpCount++; const w = { name: `WP-${this.wpCount}`, ...pos }; this.wps.push(w); this._say(`Storing ${w.name}`); };
    switch (k) {
      case 'selectBuoy': this.ctl = pm.buoy; this._say(`${this.buoys[pm.buoy].name} selected`); break;
      case 'allToWps': this.buoys.forEach(b => { if (b.wp != null) { b.drive = null; b.anchor = { ...this.wps[b.wp] }; } }); this._say('Buoys going to assigned WPs'); break;
      case 'allToOperator':
        if (!this.operator) { this._say('No operator location'); break; } // guess
        this.buoys.forEach(b => { b.drive = null; b.anchor = { ...this.operator }; }); this._say('Buoys going to operator'); break;
      case 'wpFromBuoy': newWp(this.buoys[pm.buoy].pos); break;
      case 'wpRangeBearing': newWp(destination(this._originPos(), pm.range, magToTrue(pm.bearing, this.decl))); break;
      case 'assignWp': {
        if (pm.wp < 0) { this._say('No WP selected'); break; } // guess
        const b = this.buoys[pm.buoy]; b.wp = pm.wp; b.drive = null; b.anchor = { ...this.wps[pm.wp] };
        this._say(`${this.wps[pm.wp].name} assigned to ${b.name}`); break;
      }
      case 'rotateStretch': {
        const o = this._originPos();
        this.buoys.forEach(b => {
          if (b.wp == null) return;
          const w = this.wps[b.wp];
          const t = destination(o, distance(o, w) * (1 + pm.stretch / 100), bearingTrue(o, w) + pm.rotate);
          b.drive = null; b.anchor = t;
        });
        this._say('Rotate and Stretch entered'); break;
      }
      case 'listWps': {
        this._say('Listing WPs'); this._say('Buoy/WP Table');
        const assigned = new Set();
        const attr = i => (i === this.origin ? ', Origin' : i === this.offset ? ', Offset' : '');
        this.buoys.forEach(b => {
          if (b.wp == null) { this._say(`${b.name}, no WP`); return; }
          assigned.add(b.wp); const { r, b: br } = this._wpRB(b.wp);
          this._say(`${b.name}, ${this.wps[b.wp].name}${attr(b.wp)}, ${Math.round(r)}m, ${Math.round(br)}deg`);
        });
        this._say('Unassigned WPs');
        this.wps.forEach((w, i) => { if (assigned.has(i)) return; const { r, b: br } = this._wpRB(i); this._say(`${w.name}${attr(i)}, ${Math.round(r)}m, ${Math.round(br)}deg`); });
        break;
      }
      case 'originWp': if (pm.wp >= 0) { this.origin = pm.wp; this._say(`${this.wps[pm.wp].name} assigned as origin`); } break;
      case 'offsetWp': if (pm.wp >= 0) { this.offset = pm.wp; this._say(`${this.wps[pm.wp].name} assigned as offset WP`); } break;
      case 'calibrate': this._say(`Rotate buoy ${this.buoys[pm.buoy].name} 360 deg`); this.calUntil = Date.now() + 20000; setTimeout(() => this._say('Calibration complete'), 20000); break;
      case 'bindSpokes': this._say('Broadcast Initiated'); break;
      case 'coarseFine': this.fine = !this.fine; this._say(this.fine ? 'Fine inputs selected' : 'Coarse inputs selected'); break;
      case 'secondRow': this.latlonRow = !this.latlonRow; this._say(this.latlonRow ? 'Lat/Lon to be displayed' : 'Dist from origin displayed'); break;
      case 'appleAndroid': this.apple = !this.apple; this._say(this.apple ? 'Configured for Apple OS' : 'Configured for Android OS'); break;
      case 'absRel': this.relative = !this.relative; this._say(this.relative ? 'Using relative WPs' : 'Using absolute WPs'); break;
      default: this._say('Done'); // guess
    }
  }

  // For the map's "simulator truth" overlay.
  truth() { return this.buoys ? this.buoys.map(b => ({ name: b.name, ...b.pos })) : []; }
}
