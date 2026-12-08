// Talks to the hub: queued packet writes, incoming line classification,
// and "macros" that press Control Pad buttons for you, confirming each step
// from the text the hub echoes back whenever possible.
import { BTN, buttonPacket, locationPacket, describePacket, LineAssembler,
  parseStatus1, parseStatus2, parseWpRow, parseRange, parseBearing, parseStoredWp } from './protocol.js';
import { OPTIONS, identifyOption } from './menu.js';
import { angDiff } from './geo.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export class CancelError extends Error { constructor() { super('Cancelled'); this.name = 'CancelError'; } }
export class MacroError extends Error {}

export class Hub extends EventTarget {
  constructor(getSettings) {
    super();
    this.getSettings = getSettings;
    this.transport = null;
    this.queue = Promise.resolve();
    this.lines = [];          // {seq, text, kind, t}
    this.seq = 0;
    this.status1 = null; this.status2 = null; this.lastMessage = '';
    this.buoys = new Map();   // name -> {name, hub, wp}
    this.inPM = false;
    this.macro = null;        // {name, cancelled}
    this.assembler = new LineAssembler(l => this._onLine(l));
    this.prevKind = null;
  }

  get s() { return this.getSettings(); }
  get connected() { return !!(this.transport && this.transport.connected); }
  get controlled() { return this.status1 ? this.status1.name : null; }
  get hubName() {
    if (this.s.hubName) return this.s.hubName;
    for (const b of this.buoys.values()) if (b.hub) return b.name;
    return null;
  }
  get onSpoke() { const h = this.hubName; return !!(h && this.controlled && this.controlled !== h); }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  log(text, dir = 'info') { this.emit('log', { text, dir, t: Date.now() }); }

  attach(transport) {
    this.transport = transport; this.inPM = false;
    this.status1 = null; this.status2 = null;
  }

  // ---------- incoming ----------
  feed(text) { this.log(text.replace(/\r/g, '\\r').replace(/\n/g, '\\n'), 'rxraw'); this.assembler.push(text); }

  _onLine(text) {
    let kind = 'msg';
    const s1 = parseStatus1(text);
    if (s1) {
      kind = 'status1'; this.status1 = s1;
      const b = this._buoy(s1.name);
      if (!this.s.hubName && ![...this.buoys.values()].some(x => x.hub) && (/^hub/i.test(s1.name) || this.buoys.size === 1)) b.hub = true;
      if (/^hub/i.test(s1.name)) { for (const x of this.buoys.values()) x.hub = x === b; }
      b.status = s1; b.seen = Date.now();
    } else if (this.prevKind === 'status1') {
      const s2 = parseStatus2(text);
      if (s2) {
        kind = 'status2'; this.status2 = s2;
        if (this.status1) {
          const b = this._buoy(this.status1.name);
          if (s2.kind === 'wp') b.wp = s2.wp; else b.livePos = { lat: s2.lat, lon: s2.lon, t: Date.now() };
          b.status2 = s2;
        }
      }
    }
    if (kind === 'msg') this.lastMessage = text;
    this.prevKind = kind;
    const line = { seq: ++this.seq, text, kind, t: Date.now() };
    this.lines.push(line); if (this.lines.length > 500) this.lines.shift();
    this.log(text, kind === 'msg' ? 'rx' : 'rxs');
    this.emit('line', line);
  }

  _buoy(name) {
    if (!this.buoys.has(name)) { this.buoys.set(name, { name, hub: this.s.hubName === name }); this.emit('buoys'); }
    return this.buoys.get(name);
  }

  // ---------- outgoing ----------
  send(bytes) {
    const job = this.queue.then(async () => {
      if (!this.connected) throw new MacroError('Not connected to the hub');
      this.log(describePacket(bytes), 'tx');
      await this.transport.write(bytes);
    });
    this.queue = job.catch(() => {});
    return job;
  }

  async press(btn) {
    this._checkCancel();
    await this.send(buttonPacket(btn, true));
    await sleep(this.s.holdMs);
    await this.send(buttonPacket(btn, false));
    await sleep(this.s.gapMs);
  }

  // Raw pad: press on finger down, release on finger up (like Bluefruit).
  rawDown(btn) { return this.send(buttonPacket(btn, true)).catch(e => this.log(e.message, 'err')); }
  rawUp(btn) { return this.send(buttonPacket(btn, false)).catch(e => this.log(e.message, 'err')); }

  sendLocation(lat, lon, alt = 0) { return this.send(locationPacket(lat, lon, alt)); }

  waitLine(pred, timeout, sinceSeq = this.seq) {
    const hit = this.lines.find(l => l.seq > sinceSeq && pred(l));
    if (hit) return Promise.resolve(hit);
    return new Promise(resolve => {
      const on = e => { if (pred(e.detail)) { done(); resolve(e.detail); } };
      const done = () => { clearTimeout(timer); this.removeEventListener('line', on); };
      const timer = setTimeout(() => { done(); resolve(null); }, timeout);
      this.addEventListener('line', on);
    });
  }

  // Press a button, then return the latest hub message that arrives (or null).
  async pressRead(btn, pred = l => l.kind === 'msg', timeout = this.s.echoMs) {
    const mark = this.seq;
    await this.press(btn);
    const first = await this.waitLine(pred, timeout, mark);
    if (!first) return null;
    await sleep(60); // the hub may send more than one line; take the newest
    const later = this.lines.filter(l => l.seq > mark && pred(l));
    return later.length ? later[later.length - 1].text : first.text;
  }

  // ---------- macro framework ----------
  _checkCancel() { if (this.macro && this.macro.cancelled) throw new CancelError(); }
  progress(step, pct) { if (this.macro) this.emit('progress', { name: this.macro.name, step, pct }); }

  async run(name, fn) {
    if (this.macro) throw new MacroError(`Busy: "${this.macro.name}" is still running`);
    if (!this.connected) throw new MacroError('Connect to the hub first');
    this.macro = { name, cancelled: false };
    this.emit('progress', { name, step: 'Starting…', pct: 0 });
    try {
      const r = await fn();
      this.emit('macro-done', { name, ok: true });
      return r;
    } catch (e) {
      this.emit('macro-done', { name, ok: false, error: e });
      if (this.inPM && this.connected) {
        this.macro.cancelled = false;
        try { await this.press(BTN.B4); } catch (_) {} // leave Program Mode without saving
        this.inPM = false;
      }
      throw e;
    } finally { this.macro = null; }
  }
  cancel() { if (this.macro) this.macro.cancelled = true; }

  // ---------- Program Mode navigation ----------
  async enterPM() {
    const isPrompt = l => l.kind === 'msg' && /for options|button-?\s*1\s*\/\s*3/i.test(l.text);
    if (this.onSpoke) {
      this.progress('Returning control to the hub (button 4)');
      await this.pressRead(BTN.B4, l => true, 1500);
      await sleep(300);
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      this.progress(attempt === 1 ? 'Entering Program Mode (button 4)' : 'No prompt yet, pressing 4 again');
      const mark = this.seq;
      await this.press(BTN.B4);
      if (await this.waitLine(isPrompt, this.s.echoMs + 400, mark)) { this.inPM = true; return; }
      if (!this.s.requireEcho) { this.inPM = true; this.log('No Program Mode prompt seen, continuing blind', 'warn'); return; }
    }
    throw new MacroError('The hub never showed "Press button-1/3 for options". Check that you are connected to the hub, or turn off "Require hub confirmation" in Settings.');
  }

  async seek(key) {
    const order = this.s.menuOrder, N = order.length, idx = order.indexOf(key) + 1;
    if (!idx) throw new MacroError(`"${OPTIONS[key].label}" is not in the menu list (Settings)`);
    const fwd = idx <= N - idx + 1;
    const btn = fwd ? BTN.B1 : BTN.B3, count = fwd ? idx : N - idx + 1;
    const ok = t => t && (OPTIONS[key].match.test(t) || identifyOption(t) === key);
    let last = null, sawEcho = false;
    for (let i = 1; i <= count; i++) {
      this.progress(`Menu: button ${fwd ? 1 : 3} (${i}/${count}) → ${OPTIONS[key].label}`);
      last = await this.pressRead(btn);
      if (last) sawEcho = true;
    }
    if (ok(last)) return last;
    if (sawEcho) {
      // The list differs from the saved order: keep scrolling until the hub names the option.
      for (let i = 0; i < N + 2; i++) {
        this.progress(`Not at "${OPTIONS[key].label}" yet (hub says "${last}"), scrolling…`);
        last = await this.pressRead(btn);
        if (ok(last)) { this.log(`Menu order differs from Settings for "${OPTIONS[key].label}". Try "Learn menu from hub".`, 'warn'); return last; }
      }
      throw new MacroError(`Couldn't find "${OPTIONS[key].label}" in the hub's menu`);
    }
    if (this.s.requireEcho) throw new MacroError(`The hub didn't echo the menu text, so I can't confirm "${OPTIONS[key].label}". Turn off "Require hub confirmation" to run blind.`);
    return null;
  }

  async finish(pred, what, timeout = 2500) {
    const mark = this.seq;
    await this.press(BTN.B2);
    this.inPM = false;
    const r = await this.waitLine(l => l.kind === 'msg' && (!pred || pred.test(l.text)), timeout, mark);
    if (!r && this.s.requireEcho && pred) this.log(`No confirmation from hub for ${what}`, 'warn');
    return r ? r.text : null;
  }

  // Up/down or left/right until the hub echoes `name` (buoy or WP name).
  async selectName(incBtn, decBtn, name, what) {
    const want = name.trim().toLowerCase();
    const seen = [];
    for (let i = 0; i < this.s.maxSelect; i++) {
      this.progress(`Selecting ${what} "${name}"… (${i + 1})`);
      const t = await this.pressRead(incBtn);
      if (t == null) {
        if (this.s.requireEcho) throw new MacroError(`No echo while selecting ${what}`);
        return seen;
      }
      if (t.trim().toLowerCase() === want) return seen;
      if (seen.length && t === seen[0]) throw new MacroError(`${what} "${name}" not found. The hub has: ${seen.join(', ')}`);
      seen.push(t);
    }
    throw new MacroError(`Gave up selecting ${what} "${name}"`);
  }

  // Closed-loop value entry: keep pressing until the echoed value reaches the target.
  async adjust({ incBtn, decBtn, parse, target, wrap, step, label }) {
    const maxP = this.s.maxPresses;
    let inc = incBtn, dec = decBtn, noWrap = !wrap, stuck = 0, observedStep = 0, n = 0;
    const read = async b => { n++; const t = await this.pressRead(b, l => l.kind === 'msg' && parse(l.text) != null); return t == null ? null : parse(t); };
    let v = await read(inc);
    if (v == null) {
      if (this.s.requireEcho) throw new MacroError(`Hub didn't echo the ${label} value`);
      // Blind: assume the value started at 0 and moves `step` per press.
      const presses = Math.round(target / step) - 1;
      for (let i = 0; i < presses; i++) { this.progress(`${label}: blind press ${i + 2}/${presses + 1}`, (i + 1) / presses); await this.press(inc); }
      return target;
    }
    while (n < maxP) {
      const diff = noWrap ? target - v : angDiff(target, v);
      const st = observedStep || step;
      this.progress(`${label}: ${v} → ${target}`, Math.max(0, 1 - Math.abs(diff) / Math.max(Math.abs(target), 1)));
      if (Math.abs(diff) <= st / 2 + 1e-6) return v;
      const b = diff > 0 ? inc : dec;
      const nv = await read(b);
      if (nv == null) throw new MacroError(`Lost the ${label} echo`);
      const moved = noWrap ? nv - v : angDiff(nv, v);
      if (Math.abs(moved) < 1e-6) {
        if (++stuck >= 3) { if (!noWrap) { noWrap = true; stuck = 0; continue; } this.log(`${label} stopped at ${nv}`, 'warn'); return nv; }
      } else {
        stuck = 0;
        observedStep = Math.abs(moved);
        if (Math.sign(moved) !== Math.sign(diff) && Math.abs(angDiff(nv, v)) < 90) { [inc, dec] = [dec, inc]; } // buttons go the other way
      }
      v = nv;
    }
    throw new MacroError(`${label}: too many presses (limit ${maxP})`);
  }

  // ---------- macros ----------
  drive(headingMag) {
    return this.run('Drive', async () => {
      if (this.inPM) { await this.press(BTN.B4); this.inPM = false; }
      const h = ((headingMag % 360) + 360) % 360;
      const card = (Math.round(h / 90) * 90) % 360;
      const off = angDiff(h, card);
      const arrow = { 0: BTN.UP, 90: BTN.RIGHT, 180: BTN.DOWN, 270: BTN.LEFT }[card];
      this.progress(`Drive ${h}° magnetic`);
      await this.press(arrow);
      if (off < -1) await this.press(BTN.B1);
      if (off > 1) await this.press(BTN.B2);
    });
  }
  anchor() { return this.run('Anchor', async () => { if (this.inPM) { await this.press(BTN.B4); this.inPM = false; } await this.press(BTN.B3); }); }
  returnToHub() { return this.run('Back to hub', async () => { await this.press(BTN.B4); }); }

  selectBuoy(name) {
    return this.run(`Control ${name}`, async () => {
      if (name === this.hubName && this.onSpoke) { this.progress('Button 4 returns control to the hub'); await this.press(BTN.B4); return; }
      await this.enterPM();
      await this.seek('selectBuoy');
      await this.selectName(BTN.UP, BTN.DOWN, name, 'buoy');
      return this.finish(/selected/i, 'select buoy');
    });
  }

  scanBuoys() {
    return this.run('Find buoys', async () => {
      await this.enterPM();
      await this.seek('selectBuoy');
      const names = [];
      for (let i = 0; i < this.s.maxSelect; i++) {
        this.progress(`Listing buoys… ${names.join(', ')}`);
        const t = await this.pressRead(BTN.UP);
        if (!t || names.includes(t)) break;
        names.push(t);
      }
      await this.press(BTN.B4); this.inPM = false; // exit without saving
      names.forEach(n => this._buoy(n));
      this.emit('buoys');
      return names;
    });
  }

  listWps() {
    return this.run('List WPs', async () => {
      await this.enterPM();
      await this.seek('listWps');
      const mark = this.seq;
      await this.press(BTN.B2); this.inPM = false;
      this.progress('Reading the WP table…');
      let lastSeq = mark, quietSince = Date.now();
      const start = Date.now();
      while (Date.now() - start < 8000) {
        await sleep(150);
        if (this.seq !== lastSeq) { lastSeq = this.seq; quietSince = Date.now(); }
        else if (Date.now() - quietSince > 1500 && this.seq > mark) break;
      }
      const rows = []; let section = 'buoys';
      for (const l of this.lines.filter(l => l.seq > mark)) {
        if (/unassigned/i.test(l.text)) { section = 'wps'; continue; }
        if (l.kind === 'status1') break;
        const r = parseWpRow(l.text);
        if (!r) continue;
        if (section === 'wps' && r.buoy) { r.wp = r.buoy + ', ' + r.wp; delete r.buoy; }
        rows.push(r);
      }
      for (const r of rows) if (r.buoy) { const b = this._buoy(r.buoy); b.wp = r.wp; }
      this.emit('wps', rows);
      return rows;
    });
  }

  // Create a WP at range (m) / magnetic bearing from the origin WP. Returns {name, range, bearing}.
  async _createWpRB(range, bearing) {
    await this.enterPM();
    await this.seek('wpRangeBearing');
    const st = this.s.fine ? this.s.fineSteps : this.s.coarseSteps;
    const r = await this.adjust({ incBtn: BTN.UP, decBtn: BTN.DOWN, parse: parseRange, target: range, wrap: false, step: st.range, label: 'Range' });
    const b = await this.adjust({ incBtn: BTN.RIGHT, decBtn: BTN.LEFT, parse: parseBearing, target: bearing, wrap: true, step: st.bearing, label: 'Bearing' });
    const t = await this.finish(/storing/i, 'create WP', 3000);
    let name = parseStoredWp(t || '');
    if (this.s.menuOrder.includes('storeWp')) {
      await this.enterPM(); await this.seek('storeWp');
      const t2 = await this.finish(/stor/i, 'store WP', 3000);
      name = parseStoredWp(t2 || '') || name;
    }
    if (!name) throw new MacroError('The hub did not say which WP it stored ("Storing WP-n")');
    return { name, range: r, bearing: b };
  }

  async _assignWp(buoy, wp) {
    await this.enterPM();
    await this.seek('assignWp');
    await this.selectName(BTN.UP, BTN.DOWN, buoy, 'buoy');
    await this.selectName(BTN.RIGHT, BTN.LEFT, wp, 'WP');
    const t = await this.finish(/assigned/i, 'assign WP');
    this._buoy(buoy).wp = wp;
    return t;
  }

  moveBuoy(buoy, range, bearing) {
    return this.run(`Move ${buoy}`, async () => {
      const wp = await this._createWpRB(range, bearing);
      this.progress(`Created ${wp.name}; assigning it to ${buoy}`);
      await this._assignWp(buoy, wp.name);
      return wp;
    });
  }
  createWpRB(range, bearing) { return this.run('Create WP', () => this._createWpRB(range, bearing)); }
  assignWp(buoy, wp) { return this.run('Assign WP', () => this._assignWp(buoy, wp)); }

  wpFromBuoy(buoy) {
    return this.run(`WP at ${buoy}`, async () => {
      await this.enterPM(); await this.seek('wpFromBuoy');
      await this.selectName(BTN.UP, BTN.DOWN, buoy, 'buoy');
      const t = await this.finish(/storing/i, 'create WP');
      return parseStoredWp(t || '');
    });
  }

  designateOrigin(wp) {
    return this.run('Set origin WP', async () => {
      await this.enterPM(); await this.seek('originWp');
      await this.selectName(BTN.RIGHT, BTN.LEFT, wp, 'WP');
      return this.finish(/origin/i, 'origin WP');
    });
  }

  simple(key, title, confirmRe) {
    return this.run(title, async () => {
      await this.enterPM();
      await this.seek(key);
      return this.finish(confirmRe, title, 3000);
    });
  }

  allHome(loc) {
    return this.run('All buoys to me', async () => {
      this.progress('Sending your phone location');
      await this.sendLocation(loc.lat, loc.lon, loc.alt || 0); await sleep(200);
      await this.sendLocation(loc.lat, loc.lon, loc.alt || 0); await sleep(200);
      await this.enterPM();
      await this.seek('allToOperator');
      return this.finish(/operator/i, 'all to operator', 3000);
    });
  }
  allToWps() { return this.simple('allToWps', 'All to assigned WPs', /assigned/i); }
  bindSpokes() { return this.simple('bindSpokes', 'Bind spokes', /broadcast/i); }
  toggleSecondRow() { return this.simple('secondRow', 'Second row data', /lat|dist/i); }
  toggleCoarseFine() { return this.simple('coarseFine', 'Coarse/fine', /coarse|fine/i); }

  calibrate(buoy) {
    return this.run(`Calibrate ${buoy}`, async () => {
      await this.enterPM(); await this.seek('calibrate');
      await this.selectName(BTN.UP, BTN.DOWN, buoy, 'buoy');
      return this.finish(/rotate/i, 'calibrate');
    });
  }

  configureApple() {
    return this.run('Configure for Apple', async () => {
      await this.enterPM();
      const t = await this.seek('appleAndroid');
      if (t && /android/i.test(t) && !/apple/i.test(t)) {
        this.progress('Hub is already set for Apple, leaving it');
        await this.press(BTN.B4); this.inPM = false; return 'Already set for Apple';
      }
      if (!t && this.s.requireEcho) throw new MacroError('No echo; cannot tell current setting');
      return this.finish(/configured/i, 'configure');
    });
  }

  learnMenu() {
    return this.run('Learn menu', async () => {
      await this.enterPM();
      const seen = [];
      for (let i = 0; i < 40; i++) {
        this.progress(`Reading option ${i + 1}…`);
        const t = await this.pressRead(BTN.B1);
        if (!t) break;
        if (seen.length && t === seen[0]) break;
        seen.push(t);
      }
      await this.press(BTN.B4); this.inPM = false;
      return seen.map(t => ({ text: t, key: identifyOption(t) }));
    });
  }
}
