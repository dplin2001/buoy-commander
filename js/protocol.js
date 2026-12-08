// Adafruit Bluefruit LE Connect "Controller" packet format.
// Confirmed against Adafruit's Arduino packetParser.cpp / controller.ino:
//   '!' + type + payload + checksum, checksum = ~(sum of all previous bytes) & 0xFF
//   Button:   "!B" + '1'..'8' + '1'(pressed)/'0'(released) + crc   (5 bytes)
//   Location: "!L" + float32 lat + float32 lon + float32 alt (little-endian) + crc (15 bytes)
// What the Baker firmware does with these packets is INFERRED (it is closed source).

export const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // phone -> buoy (write)
export const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // buoy -> phone (notify)

// Control Pad button ids, as Bluefruit numbers them.
export const BTN = { B1: 1, B2: 2, B3: 3, B4: 4, UP: 5, DOWN: 6, LEFT: 7, RIGHT: 8 };
export const BTN_LABEL = { 1: '1', 2: '2', 3: '3', 4: '4', 5: '▲', 6: '▼', 7: '◀', 8: '▶' };

export function checksum(bytes) {
  let sum = 0;
  for (const b of bytes) sum = (sum + b) & 0xff;
  return (~sum) & 0xff;
}

export function buttonPacket(button, pressed) {
  const body = [0x21, 0x42, 0x30 + button, pressed ? 0x31 : 0x30];
  return Uint8Array.from([...body, checksum(body)]);
}

export function locationPacket(lat, lon, alt = 0) {
  const buf = new ArrayBuffer(15);
  const v = new DataView(buf);
  v.setUint8(0, 0x21); v.setUint8(1, 0x4c);
  v.setFloat32(2, lat, true);
  v.setFloat32(6, lon, true);
  v.setFloat32(10, alt || 0, true);
  const bytes = new Uint8Array(buf);
  bytes[14] = checksum(bytes.subarray(0, 14));
  return bytes;
}

// Decode a packet (used by the simulator and the log).
export function decodePacket(bytes) {
  if (!bytes || bytes[0] !== 0x21) return null;
  const crcOk = checksum(bytes.subarray(0, bytes.length - 1)) === bytes[bytes.length - 1];
  if (bytes[1] === 0x42 && bytes.length === 5) {
    return { type: 'button', button: bytes[2] - 0x30, pressed: bytes[3] === 0x31, crcOk };
  }
  if (bytes[1] === 0x4c && bytes.length === 15) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { type: 'location', lat: v.getFloat32(2, true), lon: v.getFloat32(6, true), alt: v.getFloat32(10, true), crcOk };
  }
  return { type: 'unknown', crcOk };
}

export function describePacket(bytes) {
  const p = decodePacket(bytes);
  if (!p) return '?';
  if (p.type === 'button') return `!B ${BTN_LABEL[p.button] || p.button} ${p.pressed ? 'down' : 'up'}`;
  if (p.type === 'location') return `!L ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
  return 'unknown packet';
}

export function toHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ');
}

// Assembles notification chunks into lines. Accepts \r, \n or \r\n
// (the buoy's "Configure for Apple/Android" option changes the newline).
// Text with no newline is flushed after `idleMs` so run-on text still shows.
export class LineAssembler {
  constructor(onLine, idleMs = 450) {
    this.onLine = onLine; this.idleMs = idleMs; this.buf = ''; this.timer = null;
  }
  push(text) {
    this.buf += text;
    const parts = this.buf.split(/\r\n|\r|\n/);
    this.buf = parts.pop();
    for (const p of parts) this.emit(p);
    clearTimeout(this.timer);
    if (this.buf) this.timer = setTimeout(() => { const b = this.buf; this.buf = ''; this.emit(b); }, this.idleMs);
  }
  emit(line) {
    const t = line.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
    if (t) this.onLine(t);
  }
}

// ---- Status line parsing (format from the FW 9.07 manual, page 3 screenshot) ----
// Line 1: "Hub-8924 0.3m 5,5 0% 7.7V"  -> name, distance from anchor, GPS1,GPS2 sats, thrust %, battery V
// Line 2: "WP-1 (origin), 1851m, 0deg"  -> assigned WP, attribute, range & bearing (magnetic) from origin
//   or, after "Change second row data": the buoy's latitude/longitude (exact format unknown).
const RE_STATUS1 = /^(\S+)\s+(-?\d+(?:\.\d+)?)\s*m\s+(\d+)\s*,\s*(\d+)\s+(-?\d+(?:\.\d+)?)\s*%\s+(\d+(?:\.\d+)?)\s*V\b/i;
const RE_STATUS2_WP = /^([^,()]+?)\s*(?:\(([^)]*)\))?\s*,\s*(-?\d+(?:\.\d+)?)\s*m\s*,\s*(-?\d+(?:\.\d+)?)\s*deg/i;
const RE_LATLON = /(-?\d{1,2}\.\d{4,})[^\d-]+(-?\d{1,3}\.\d{4,})/;

export function parseStatus1(line) {
  const m = RE_STATUS1.exec(line);
  if (!m) return null;
  return { name: m[1], distAnchor: +m[2], sats1: +m[3], sats2: +m[4], thrust: +m[5], volts: +m[6] };
}

export function parseStatus2(line) {
  const ll = RE_LATLON.exec(line);
  if (ll && !/deg\b/i.test(line)) {
    const lat = +ll[1], lon = +ll[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { kind: 'latlon', lat, lon };
  }
  const m = RE_STATUS2_WP.exec(line);
  if (!m) return null;
  return { kind: 'wp', wp: m[1].trim(), attr: (m[2] || '').trim(), range: +m[3], bearing: +m[4] };
}

// List WPs output rows, e.g. "B-7700, WP-0, Origin, 0m, 0deg" / "W-1, Offset, 12m, 174deg" / "W-2, 15m, 23deg"
export function parseWpRow(line) {
  const m = /^(.*?),\s*(-?\d+(?:\.\d+)?)\s*m\s*,\s*(-?\d+(?:\.\d+)?)\s*deg/i.exec(line);
  if (!m) return null;
  const fields = m[1].split(',').map(s => s.trim()).filter(Boolean);
  const attrs = [];
  const names = [];
  for (const f of fields) (/^(origin|offset)$/i.test(f) ? attrs : names).push(f);
  if (!names.length) return null;
  const row = { range: +m[2], bearing: +m[3], origin: attrs.some(a => /origin/i.test(a)), offset: attrs.some(a => /offset/i.test(a)) };
  if (names.length >= 2) { row.buoy = names[0]; row.wp = names[1]; } else { row.wp = names[0]; }
  return row;
}

// Values echoed while adjusting a Program Mode option.
export function parseRange(line) { const m = /range[^\d-]*(-?\d+(?:\.\d+)?)\s*m/i.exec(line); return m ? +m[1] : null; }
export function parseBearing(line) { const m = /bearing[^\d-]*(-?\d+(?:\.\d+)?)/i.exec(line); return m ? +m[1] : null; }
export function parseStoredWp(line) { const m = /storing\s+(\S+)/i.exec(line); return m ? m[1].replace(/[.,]$/, '') : null; }
