const R = 6371008.8; // mean Earth radius, m
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

export const norm360 = a => ((a % 360) + 360) % 360;
export const angDiff = (target, from) => ((target - from + 540) % 360) - 180; // -180..180

export function distance(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingTrue(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return norm360(deg(Math.atan2(y, x)));
}

export function destination(a, rangeM, bearingTrueDeg) {
  const d = rangeM / R, th = rad(bearingTrueDeg), p1 = rad(a.lat), l1 = rad(a.lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th));
  const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: deg(p2), lon: ((deg(l2) + 540) % 360) - 180 };
}

// Declination (east positive) from the bundled NOAA World Magnetic Model 2025.
export function declinationAt(lat, lon, date = new Date()) {
  try {
    return window.geomagnetism.model(date, { allowOutOfBoundsModel: true }).point([lat, lon]).decl;
  } catch (e) { return null; }
}

// magnetic = true - declination (declination east positive)
export const trueToMag = (t, decl) => norm360(t - decl);
export const magToTrue = (m, decl) => norm360(m + decl);
