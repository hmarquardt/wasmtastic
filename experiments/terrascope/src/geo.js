/**
 * WT-008 TerraScope — pure geographic geometry, parsing, CRS and spherical
 * measurement helpers. Shared by Worker ingestion, Node unit tests and the UI.
 * Coordinates are WGS84 lon/lat degrees. Distances in meters use haversine;
 * metric buffers/distances use an explicit local equirectangular projection
 * around a declared origin (never treating degrees as meters).
 */
export const R_EARTH_M = 6371008.8;
export const WGS84 = 'EPSG:4326';
export const WEB_MERCATOR = 'EPSG:3857';
export const TERRA_LIMITS = Object.freeze({
  maxFileBytes: 20 * 1024 * 1024,
  maxFeaturesPerLayer: 25000,
  maxTotalFeatures: 60000,
  maxLayers: 14,
  maxInvalidSamples: 60,
  maxProperties: 80,
  maxPropertyName: 80,
  maxPropertyValue: 2000,
  maxCoordsPerFeature: 80000,
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const GEOM_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);

export function round6(v) { return Math.round(v * 1e6) / 1e6; }

/* ---------------- Spherical / projected measurement ---------------- */

export function haversineMeters(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const lon1 = a[0] * Math.PI / 180, lat1 = a[1] * Math.PI / 180;
  const lon2 = b[0] * Math.PI / 180, lat2 = b[1] * Math.PI / 180;
  const dlon = lon2 - lon1, dlat = lat2 - lat1;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
  return 2 * R_EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lineLengthMeters(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i += 1) total += haversineMeters(coords[i - 1], coords[i]) || 0;
  return total;
}

export function ringAreaMeters2(ring) {
  // Spherical polygon area (Chamberlain & Duquette) on [lon,lat] degrees.
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  const rad = Math.PI / 180;
  let total = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % ring.length];
    total += (p2[0] - p1[0]) * rad * (2 + Math.sin(p1[1] * rad) + Math.sin(p2[1] * rad));
  }
  return Math.abs((total * R_EARTH_M * R_EARTH_M) / 2);
}

export function polygonAreaMeters2(rings) {
  if (!Array.isArray(rings) || !rings.length) return 0;
  let area = ringAreaMeters2(rings[0]);
  for (let i = 1; i < rings.length; i += 1) area -= ringAreaMeters2(rings[i]);
  return Math.max(0, area);
}

export function geometryLengthMeters(geom) {
  if (!geom) return 0;
  if (geom.type === 'LineString') return lineLengthMeters(geom.coordinates);
  if (geom.type === 'MultiLineString') return geom.coordinates.reduce((a, c) => a + lineLengthMeters(c), 0);
  if (geom.type === 'Polygon') return (geom.coordinates[0] || []).length ? lineLengthMeters([...geom.coordinates[0]]) : 0;
  if (geom.type === 'MultiPolygon') return geom.coordinates.reduce((a, p) => a + ((p[0] || []).length ? lineLengthMeters(p[0]) : 0), 0);
  return 0;
}

export function geometryAreaMeters2(geom) {
  if (!geom) return 0;
  if (geom.type === 'Polygon') return polygonAreaMeters2(geom.coordinates);
  if (geom.type === 'MultiPolygon') return geom.coordinates.reduce((a, p) => a + polygonAreaMeters2(p), 0);
  return 0;
}

export function geometryLengthMetersFull(geom) {
  if (!geom) return 0;
  if (geom.type === 'Polygon') return polygonAreaMeters2(geom.coordinates);
  return 0;
}

/** Explicit local equirectangular metric projection around origin [lon0, lat0]. */
export function projectPointLocal(lon, lat, origin) {
  const [lon0, lat0] = origin;
  const x = (lon - lon0) * Math.PI / 180 * R_EARTH_M * Math.cos(lat0 * Math.PI / 180);
  const y = (lat - lat0) * Math.PI / 180 * R_EARTH_M;
  return [x, y];
}

export function unprojectPointLocal(x, y, origin) {
  const [lon0, lat0] = origin;
  const lat = lat0 + (y / R_EARTH_M) * 180 / Math.PI;
  const denom = R_EARTH_M * Math.cos(lat0 * Math.PI / 180);
  const lon = denom === 0 ? lon0 : lon0 + (x / denom) * 180 / Math.PI;
  return [lon, lat];
}

function mapCoords(geom, fn) {
  if (!geom) return geom;
  const walk = (c) => {
    if (typeof c[0] === 'number') return fn(c[0], c[1]);
    return c.map(walk);
  };
  return { type: geom.type, coordinates: walk(geom.coordinates) };
}

export function projectGeometryLocal(geom, origin) {
  return mapCoords(geom, (lon, lat) => projectPointLocal(lon, lat, origin));
}

export function unprojectGeometryLocal(geom, origin) {
  return mapCoords(geom, (x, y) => {
    const [lon, lat] = unprojectPointLocal(x, y, origin);
    return [round6(lon), round6(lat)];
  });
}

/* ---------------- Bounds / representative points ---------------- */

export function forEachCoord(geom, fn) {
  if (!geom || !geom.coordinates) return;
  const walk = (c) => {
    if (typeof c[0] === 'number') fn(c);
    else c.forEach(walk);
  };
  walk(geom.coordinates);
}

export function geometryBounds(geom) {
  if (!geom) return null;
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  forEachCoord(geom, (c) => {
    if (!isNum(c[0]) || !isNum(c[1])) return;
    if (c[0] < w) w = c[0];
    if (c[0] > e) e = c[0];
    if (c[1] < s) s = c[1];
    if (c[1] > n) n = c[1];
  });
  if (!Number.isFinite(w)) return null;
  return [w, s, e, n];
}

export function featuresBounds(features) {
  let b = null;
  for (const f of features || []) {
    const bb = geometryBounds(f.geometry);
    if (!bb) continue;
    if (!b) b = [...bb];
    else { b[0] = Math.min(b[0], bb[0]); b[1] = Math.min(b[1], bb[1]); b[2] = Math.max(b[2], bb[2]); b[3] = Math.max(b[3], bb[3]); }
  }
  return b;
}

export function geometryVertexCount(geom) {
  let n = 0;
  forEachCoord(geom, () => { n += 1; });
  return n;
}

export function representativePoint(geom) {
  if (!geom) return null;
  if (geom.type === 'Point') return [geom.coordinates[0], geom.coordinates[1]];
  if (geom.type === 'MultiPoint') {
    const pts = geom.coordinates.filter((c) => isNum(c[0]) && isNum(c[1]));
    if (!pts.length) return null;
    return [round6(pts.reduce((a, c) => a + c[0], 0) / pts.length), round6(pts.reduce((a, c) => a + c[1], 0) / pts.length)];
  }
  if (geom.type === 'LineString') {
    if (!geom.coordinates.length) return null;
    return [geom.coordinates[0][0], geom.coordinates[0][1]];
  }
  if (geom.type === 'MultiLineString') {
    const first = geom.coordinates.find((l) => l.length);
    return first ? [first[0][0], first[0][1]] : null;
  }
  const rings = geom.type === 'Polygon' ? geom.coordinates : geom.type === 'MultiPolygon' ? geom.coordinates[0] : null;
  if (!rings || !rings[0] || !rings[0].length) return null;
  const ring = rings[0];
  // Planar ring centroid fallback to vertex average.
  let cx = 0, cy = 0, area = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const x0 = ring[i][0], y0 = ring[i][1], x1 = ring[i + 1][0], y1 = ring[i + 1][1];
    const cross = x0 * y1 - x1 * y0;
    area += cross; cx += (x0 + x1) * cross; cy += (y0 + y1) * cross;
  }
  if (Math.abs(area) > 1e-12) return [round6(cx / (3 * area)), round6(cy / (3 * area))];
  const avg = ring.slice(0, -1).reduce((a, c) => [a[0] + c[0], a[1] + c[1]], [0, 0]);
  const m = Math.max(1, ring.length - 1);
  return [round6(avg[0] / m), round6(avg[1] / m)];
}

export function pointInRingPlanar(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInGeometry(lon, lat, geom) {
  if (!geom) return false;
  if (geom.type === 'Point') return Math.abs(geom.coordinates[0] - lon) < 1e-9 && Math.abs(geom.coordinates[1] - lat) < 1e-9;
  if (geom.type === 'Polygon') {
    const rings = geom.coordinates;
    if (!pointInRingPlanar(lon, lat, rings[0])) return false;
    for (let i = 1; i < rings.length; i += 1) if (pointInRingPlanar(lon, lat, rings[i])) return false;
    return true;
  }
  if (geom.type === 'MultiPolygon') return geom.coordinates.some((rings) => pointInGeometry(lon, lat, { type: 'Polygon', coordinates: rings }));
  return false;
}

/* ---------------- Validation ---------------- */

function validatePosition(c, label, errors) {
  if (!Array.isArray(c) || c.length < 2 || !isNum(c[0]) || !isNum(c[1])) { errors.push(`${label}: coordinate must be finite [lon, lat]`); return; }
  if (c[0] < -180 || c[0] > 180) errors.push(`${label}: longitude ${c[0]} outside [-180,180] (projected coordinates are not treated as degrees)`);
  if (c[1] < -90 || c[1] > 90) errors.push(`${label}: latitude ${c[1]} outside [-90,90] (projected coordinates are not treated as degrees)`);
}

function validateLine(coords, label, errors, minPoints = 2) {
  if (!Array.isArray(coords) || coords.length < minPoints) { errors.push(`${label}: needs at least ${minPoints} positions`); return; }
  coords.forEach((c, i) => validatePosition(c, `${label}[${i}]`, errors));
}

function validateRing(ring, label, errors) {
  if (!Array.isArray(ring) || ring.length < 4) { errors.push(`${label}: polygon ring needs at least 4 positions`); return; }
  ring.forEach((c, i) => validatePosition(c, `${label}[${i}]`, errors));
  const a = ring[0], b = ring[ring.length - 1];
  if (Array.isArray(a) && Array.isArray(b) && (Math.abs(a[0] - b[0]) > 1e-9 || Math.abs(a[1] - b[1]) > 1e-9)) {
    errors.push(`${label}: polygon ring is not closed (first and last positions differ)`);
  }
}

export function validateGeometry(geom) {
  const errors = [];
  if (!isObj(geom) || typeof geom.type !== 'string') return ['Geometry must be an object with a type'];
  if (!GEOM_TYPES.has(geom.type)) return [`Unsupported geometry type "${geom.type}"`];
  const c = geom.coordinates;
  if (!Array.isArray(c) && geom.type !== 'GeometryCollection') return ['Geometry coordinates must be an array'];
  if (geom.type === 'Point') validatePosition(c, 'Point', errors);
  else if (geom.type === 'MultiPoint') {
    if (!Array.isArray(c) || c.length === 0) errors.push('MultiPoint: needs at least one position'); else c.forEach((p, i) => validatePosition(p, `MultiPoint[${i}]`, errors));
  } else if (geom.type === 'LineString') validateLine(c, 'LineString', errors);
  else if (geom.type === 'MultiLineString') {
    if (!Array.isArray(c) || c.length === 0) errors.push('MultiLineString: needs at least one line'); else c.forEach((l, i) => validateLine(l, `MultiLineString[${i}]`, errors));
  } else if (geom.type === 'Polygon') {
    if (!Array.isArray(c) || c.length === 0) errors.push('Polygon: needs at least one ring'); else c.forEach((r, i) => validateRing(r, `Polygon ring[${i}]`, errors));
  } else if (geom.type === 'MultiPolygon') {
    if (!Array.isArray(c) || c.length === 0) errors.push('MultiPolygon: needs at least one polygon');
    else c.forEach((p, i) => {
      if (!Array.isArray(p) || p.length === 0) errors.push(`MultiPolygon[${i}]: needs at least one ring`);
      else p.forEach((r, j) => validateRing(r, `MultiPolygon[${i}] ring[${j}]`, errors));
    });
  }
  return errors;
}

/* ---------------- GeoJSON parsing & CRS ---------------- */

function reprojectMercatorGeometry(geom) {
  const conv = (x, y) => {
    const lon = (x / 6378137) * 180 / Math.PI;
    const lat = (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180 / Math.PI;
    return [round6(lon), round6(lat)];
  };
  return mapCoords(geom, conv);
}

export function detectGeoJsonCrs(obj) {
  const name = obj?.crs?.properties?.name || obj?.crs?.properties?.href || obj?.crs || '';
  const s = String(name).toUpperCase();
  if (!s) return WGS84;
  if (s.includes('CRS84') || s.includes('4326')) return WGS84;
  if (s.includes('3857') || s.includes('900913') || s.includes('102100') || s.includes('3785')) return WEB_MERCATOR;
  throw new Error(`Unsupported CRS "${name}". TerraScope accepts WGS84 (EPSG:4326/CRS84) and Web Mercator (EPSG:3857); projected coordinates are never treated as degrees.`);
}

export function sanitizeProperties(props) {
  const out = {};
  if (!isObj(props)) return out;
  let n = 0;
  for (const [rawKey, rawVal] of Object.entries(props)) {
    if (n >= TERRA_LIMITS.maxProperties) break;
    const key = String(rawKey).slice(0, TERRA_LIMITS.maxPropertyName);
    let val = rawVal;
    if (val === null || val === undefined) val = null;
    else if (typeof val === 'number') val = Number.isFinite(val) ? val : String(val);
    else if (typeof val === 'boolean') val = val;
    else if (typeof val === 'object') {
      try { val = JSON.stringify(val).slice(0, TERRA_LIMITS.maxPropertyValue); } catch { val = String(val).slice(0, TERRA_LIMITS.maxPropertyValue); }
    } else val = String(val).slice(0, TERRA_LIMITS.maxPropertyValue);
    out[key] = val;
    n += 1;
  }
  return out;
}

export function parseGeoJsonFeatures(obj, { reproject = true } = {}) {
  if (!isObj(obj)) throw new Error('GeoJSON must be a JSON object.');
  const crs = detectGeoJsonCrs(obj);
  const procGeom = (g) => (crs === WEB_MERCATOR && reproject ? reprojectMercatorGeometry(g) : g);
  const rawFeatures = [];
  if (obj.type === 'FeatureCollection') {
    if (!Array.isArray(obj.features)) throw new Error('GeoJSON FeatureCollection.features must be an array.');
    obj.features.forEach((f, i) => rawFeatures.push({ f, i }));
  } else if (obj.type === 'Feature') rawFeatures.push({ f: obj, i: 0 });
  else if (GEOM_TYPES.has(obj.type)) rawFeatures.push({ f: { type: 'Feature', properties: {}, geometry: obj }, i: 0 });
  else throw new Error(`Unsupported GeoJSON root type "${obj.type}" (expected FeatureCollection, Feature or geometry).`);
  if (rawFeatures.length > TERRA_LIMITS.maxFeaturesPerLayer) throw new Error(`GeoJSON has ${rawFeatures.length} features; limit is ${TERRA_LIMITS.maxFeaturesPerLayer}.`);
  const featureList = [];
  for (const { f, i } of rawFeatures) {
    if (!isObj(f)) { featureList.push({ id: `f-${i + 1}`, geometry: null, properties: {}, invalid: true, invalidReasons: ['Feature is not an object'] }); continue; }
    const props = sanitizeProperties(f.properties);
    let geoms = [];
    let preInvalid = [];
    if (!f.geometry) {
      featureList.push({ id: String(f.id ?? `f-${i + 1}`), geometry: null, properties: props, invalid: true, invalidReasons: ['Missing or null geometry'] });
      continue;
    }
    if (f.geometry.type === 'GeometryCollection') {
      const parts = Array.isArray(f.geometry.geometries) ? f.geometry.geometries : [];
      if (!parts.length) preInvalid.push('Empty GeometryCollection');
      parts.forEach((g, pi) => {
        if (g && g.type === 'GeometryCollection') { preInvalid.push(`Nested GeometryCollection at part ${pi} is unsupported`); return; }
        geoms.push({ g, pi });
      });
    } else geoms = [{ g: f.geometry, pi: 0 }];
    if (!geoms.length && !preInvalid.length) preInvalid.push('Empty geometry');
    for (const { g, pi } of geoms) {
      let geometry = g;
      try { geometry = procGeom(g); } catch (err) { preInvalid.push(String(err.message || err)); }
      const errs = validateGeometry(geometry);
      const id = rawFeatures.length === 1 && !geoms.length ? String(f.id ?? `f-${i + 1}`) : (geoms.length > 1 || f.geometry.type === 'GeometryCollection' ? `${f.id ?? `f-${i + 1}`}-${pi + 1}` : String(f.id ?? `f-${i + 1}`));
      featureList.push({
        id,
        geometry: errs.length ? null : geometry,
        properties: props,
        invalid: errs.length > 0 || preInvalid.length > 0,
        invalidReasons: [...new Set([...preInvalid, ...errs])].slice(0, 12),
      });
    }
  }
  return { features: featureList, crs, originalCrs: crs };
}

/* ---------------- CSV / WKT parsing ---------------- */

export function parseCsvText(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  if (s.length > TERRA_LIMITS.maxFileBytes) throw new Error('CSV exceeds 20 MiB limit.');
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field.trim()); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field.trim()); field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      if (rows.length > TERRA_LIMITS.maxFeaturesPerLayer + 1) throw new Error(`CSV exceeds ${TERRA_LIMITS.maxFeaturesPerLayer} rows limit.`);
    } else field += ch;
  }
  if (inQuotes) throw new Error('Malformed CSV: unterminated quoted field.');
  if (field.length || row.length) { row.push(field.trim()); if (row.some((c) => c.length > 0)) rows.push(row); }
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map((h, i) => h || `column_${i + 1}`);
  const records = [];
  for (let r = 1; r < rows.length; r += 1) {
    const vals = rows[r];
    if (vals.length !== headers.length) throw new Error(`Malformed CSV row ${r + 1}: expected ${headers.length} columns, got ${vals.length}.`);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = vals[i]; });
    records.push(obj);
  }
  return { headers, records };
}

function findHeader(headers, candidates) {
  const lower = headers.map((h) => h.toLowerCase());
  for (const cand of candidates) {
    const idx = lower.indexOf(cand);
    if (idx >= 0) return headers[idx];
  }
  return null;
}

function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  const s = v.trim();
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export function parseCsvLayer(text) {
  const { headers, records } = parseCsvText(text);
  if (!records.length) throw new Error('CSV has no data rows.');
  const latKey = findHeader(headers, ['lat', 'latitude']);
  const lonKey = findHeader(headers, ['lon', 'lng', 'long', 'longitude']);
  const wktKey = findHeader(headers, ['wkt', 'geometry', 'geom']);
  if (!wktKey && (!latKey || !lonKey)) {
    throw new Error('CSV needs latitude/longitude columns (lat/latitude + lon/lng/long/longitude) or a wkt/geometry column.');
  }
  const features = [];
  records.slice(0, TERRA_LIMITS.maxFeaturesPerLayer).forEach((rec, i) => {
    const props = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k === latKey || k === lonKey || k === wktKey) continue;
      const num = parseNumber(v);
      props[k] = v !== '' && /^-?\d+(?:\.\d+)?$/.test(v.trim()) ? num : v;
    }
    const id = String(rec.id ?? rec.customer_id ?? rec.order_id ?? rec.obs_id ?? rec.feature_id ?? `row-${i + 1}`);
    let geometry = null;
    const reasons = [];
    if (wktKey) {
      const raw = String(rec[wktKey] || '').trim();
      if (!raw) reasons.push('Missing WKT geometry');
      else {
        try { geometry = parseWktGeometry(raw); } catch (err) { reasons.push(`Invalid WKT: ${err.message || err}`); }
      }
    } else {
      const lon = parseNumber(rec[lonKey]);
      const lat = parseNumber(rec[latKey]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) reasons.push('Missing or non-numeric latitude/longitude');
      else geometry = { type: 'Point', coordinates: [lon, lat] };
    }
    if (geometry) {
      const errs = validateGeometry(geometry);
      if (errs.length) { reasons.push(...errs); geometry = null; }
    }
    if (geometry && wktKey) {
      // Include geometry meta for WKT-derived non-point layers.
      props._geometry_type = geometry.type;
    }
    features.push({ id, geometry, properties: sanitizeProperties(props), invalid: reasons.length > 0, invalidReasons: reasons.slice(0, 10) });
  });
  return { features, crs: WGS84, latKey, lonKey, wktKey };
}

/* ---------------- WKT ---------------- */

function wktTokenize(input) {
  const tokens = [];
  let i = 0;
  const s = input.trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '(' || ch === ')' || ch === ',') { tokens.push(ch); i += 1; continue; }
    if (/[-+0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[-+0-9.eE]/.test(s[j])) j += 1;
      tokens.push({ num: Number(s.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j += 1;
      tokens.push({ word: s.slice(i, j).toUpperCase() });
      i = j;
      continue;
    }
    throw new Error(`Unexpected WKT character "${ch}"`);
  }
  return tokens;
}

export function parseWktGeometry(raw) {
  let s = String(raw || '').trim();
  let srid = null;
  const m = s.match(/^SRID=(\d+)\s*;\s*/i);
  if (m) { srid = Number(m[1]); s = s.slice(m[0].length); }
  if (srid !== null && ![4326, 0].includes(srid)) {
    if (srid === 3857) throw new Error('EWKT SRID=3857 is not supported inline; reproject to WGS84 first.');
    throw new Error(`Unsupported EWKT SRID=${srid}; only WGS84 (SRID=4326) is accepted.`);
  }
  const tokens = wktTokenize(s);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const parseCoord = () => {
    const x = take();
    if (!x || typeof x.num !== 'number') throw new Error('Expected WKT number');
    const y = take();
    if (!y || typeof y.num !== 'number') throw new Error('Expected second WKT coordinate');
    // Skip optional Z/M ordinates before comma/paren.
    while (peek() && typeof peek().num === 'number') take();
    return [x.num, y.num];
  };
  const parseList = (fn) => {
    const open = take();
    if (!open || open !== '(') throw new Error('Expected "("');
    const out = [];
    while (true) {
      out.push(fn());
      const nxt = take();
      if (!nxt) throw new Error('Unexpected end of WKT');
      if (nxt === ',') continue;
      if (nxt === ')') break;
      throw new Error(`Expected "," or ")" in WKT, got ${typeof nxt === 'string' ? nxt : 'number'}`);
    }
    return out;
  };
  const typeTok = take();
  if (!typeTok || !typeTok.word) throw new Error('Missing WKT geometry type');
  let type = typeTok.word;
  let dim = '';
  if (peek() && (peek().word === 'Z' || peek().word === 'M' || peek().word === 'ZM')) dim = take().word;
  void dim;
  let geometry;
  if (type === 'POINT') {
    const open = take();
    if (open !== '(') throw new Error('POINT expects "(" after optional EMPTY');
    const c = parseCoord();
    if (take() !== ')') throw new Error('POINT expects ")"');
    geometry = { type: 'Point', coordinates: c };
  } else if (type === 'LINESTRING') {
    geometry = { type: 'LineString', coordinates: parseList(parseCoord) };
  } else if (type === 'POLYGON') {
    geometry = { type: 'Polygon', coordinates: parseList(() => parseList(parseCoord)) };
  } else if (type === 'MULTIPOINT') {
    const pts = parseList(() => {
      if (peek() === '(') {
        const c = parseList(parseCoord);
        return c[0];
      }
      return parseCoord();
    });
    geometry = { type: 'MultiPoint', coordinates: pts };
  } else if (type === 'MULTILINESTRING') {
    geometry = { type: 'MultiLineString', coordinates: parseList(() => parseList(parseCoord)) };
  } else if (type === 'MULTIPOLYGON') {
    geometry = { type: 'MultiPolygon', coordinates: parseList(() => parseList(() => parseList(parseCoord))) };
  } else throw new Error(`Unsupported WKT geometry type "${type}"`);
  if (pos !== tokens.length) throw new Error('Unexpected trailing WKT tokens');
  return geometry;
}

export function parseWktLayer(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!lines.length) throw new Error('WKT file has no geometry lines.');
  if (lines.length > TERRA_LIMITS.maxFeaturesPerLayer) throw new Error(`WKT has ${lines.length} lines; limit is ${TERRA_LIMITS.maxFeaturesPerLayer}.`);
  const features = lines.map((line, i) => {
    const reasons = [];
    let geometry = null;
    try {
      geometry = parseWktGeometry(line);
      const errs = validateGeometry(geometry);
      if (errs.length) { reasons.push(...errs); geometry = null; }
    } catch (err) { reasons.push(`Invalid WKT: ${err.message || err}`); }
    return { id: `wkt-${i + 1}`, geometry, properties: { wkt_line: i + 1, wkt_type: geometry?.type || 'invalid' }, invalid: reasons.length > 0, invalidReasons: reasons.slice(0, 10) };
  });
  return { features, crs: WGS84 };
}

export function geometryToWkt(geom) {
  const coord = (c) => `${c[0]} ${c[1]}`;
  const list = (arr, fn) => `(${arr.map(fn).join(', ')})`;
  if (!geom) return null;
  switch (geom.type) {
    case 'Point': return `POINT (${coord(geom.coordinates)})`;
    case 'MultiPoint': return `MULTIPOINT (${geom.coordinates.map((c) => `(${coord(c)})`).join(', ')})`;
    case 'LineString': return `LINESTRING ${list(geom.coordinates, coord)}`;
    case 'MultiLineString': return `MULTILINESTRING ${list(geom.coordinates, (l) => list(l, coord))}`;
    case 'Polygon': return `POLYGON ${list(geom.coordinates, (r) => list(r, coord))}`;
    case 'MultiPolygon': return `MULTIPOLYGON ${list(geom.coordinates, (p) => list(p, (r) => list(r, coord)))}`;
    default: return null;
  }
}

/* ---------------- KML (simple offline XML parser) ---------------- */

function xmlDecode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function kmlCoordList(text) {
  const out = [];
  for (const tuple of String(text || '').trim().split(/\s+/)) {
    if (!tuple) continue;
    const parts = tuple.split(',');
    if (parts.length < 2) throw new Error('KML coordinate tuple needs lon,lat');
    const lon = Number(parts[0]), lat = Number(parts[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error('KML coordinate is not numeric');
    out.push([lon, lat]);
  }
  return out;
}

export function parseKmlLayer(text) {
  const s = String(text || '');
  if (s.length > TERRA_LIMITS.maxFileBytes) throw new Error('KML exceeds 20 MiB limit.');
  if (!/<kml[\s>]/i.test(s)) throw new Error('File does not look like KML (missing <kml> root).');
  const blocks = s.match(/<Placemark\b[\s\S]*?<\/Placemark>/gi) || [];
  if (!blocks.length) throw new Error('KML has no Placemark features.');
  if (blocks.length > TERRA_LIMITS.maxFeaturesPerLayer) throw new Error(`KML has ${blocks.length} placemarks; limit is ${TERRA_LIMITS.maxFeaturesPerLayer}.`);
  const features = blocks.map((block, i) => {
    const props = {};
    const name = block.match(/<name>([\s\S]*?)<\/name>/i);
    const desc = block.match(/<description>([\s\S]*?)<\/description>/i);
    if (name) props.name = xmlDecode(name[1]);
    if (desc) props.description = xmlDecode(desc[1]);
    for (const m of block.matchAll(/<Data\b[^>]*name=["']([^"']+)["'][^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>[\s\S]*?<\/Data>/gi)) {
      props[xmlDecode(m[1])] = xmlDecode(m[2]);
    }
    for (const m of block.matchAll(/<SimpleData\b[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/SimpleData>/gi)) {
      props[xmlDecode(m[1])] = xmlDecode(m[2]);
    }
    const reasons = [];
    let geometry = null;
    try {
      const pt = block.match(/<Point\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/Point>/i);
      const line = block.match(/<LineString\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/LineString>/i);
      const poly = block.match(/<Polygon\b[\s\S]*?<\/Polygon>/i);
      if (pt) {
        const c = kmlCoordList(pt[1]);
        if (c.length !== 1) reasons.push('KML Point must contain one coordinate');
        else geometry = { type: 'Point', coordinates: c[0] };
      } else if (line) {
        geometry = { type: 'LineString', coordinates: kmlCoordList(line[1]) };
      } else if (poly) {
        const outer = poly[0].match(/<outerBoundaryIs\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/outerBoundaryIs>/i);
        if (!outer) reasons.push('KML Polygon missing outerBoundaryIs');
        else {
          const rings = [kmlCoordList(outer[1])];
          for (const inner of poly[0].matchAll(/<innerBoundaryIs\b[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/innerBoundaryIs>/gi)) rings.push(kmlCoordList(inner[1]));
          geometry = { type: 'Polygon', coordinates: rings };
        }
      } else if (/<MultiGeometry\b/i.test(block)) reasons.push('KML MultiGeometry is not supported in offline parser');
      else reasons.push('KML Placemark has no supported Point/LineString/Polygon geometry');
    } catch (err) { reasons.push(`KML parse error: ${err.message || err}`); }
    if (geometry) {
      const errs = validateGeometry(geometry);
      if (errs.length) { reasons.push(...errs); geometry = null; }
    }
    return { id: props.name ? `${props.name}-${i + 1}` : `kml-${i + 1}`, geometry, properties: sanitizeProperties(props), invalid: reasons.length > 0, invalidReasons: reasons.slice(0, 10) };
  });
  return { features, crs: WGS84 };
}

/* ---------------- Layer metadata & serialization ---------------- */

export function inferAttributes(features) {
  const attrs = new Map();
  for (const f of features) {
    for (const [k, v] of Object.entries(f.properties || {})) {
      if (!attrs.has(k)) attrs.set(k, { name: k, types: new Set(), numericCount: 0, stringCount: 0, missing: 0, distinct: new Set(), sample: null });
      const a = attrs.get(k);
      if (v === null || v === undefined || v === '') { a.missing += 1; continue; }
      if (a.sample === null) a.sample = v;
      if (a.distinct.size < 30) a.distinct.add(String(v));
      if (typeof v === 'number' && Number.isFinite(v)) { a.numericCount += 1; a.types.add('number'); }
      else if (typeof v === 'boolean') a.types.add('boolean');
      else { a.stringCount += 1; a.types.add('string'); }
    }
  }
  return Array.from(attrs.values()).map((a) => ({
    name: a.name,
    type: a.numericCount > 0 && a.stringCount === 0 ? 'number' : a.stringCount > 0 && a.numericCount === 0 ? 'string' : a.numericCount > 0 ? 'mixed' : Array.from(a.types)[0] || 'string',
    distinct: a.distinct.size >= 30 ? '30+' : a.distinct.size,
    missing: a.missing,
    sample: a.sample,
  }));
}

export function summarizeFeatures(features) {
  const valid = features.filter((f) => !f.invalid && f.geometry);
  const invalid = features.filter((f) => f.invalid || !f.geometry);
  const typeCounts = {};
  for (const f of valid) typeCounts[f.geometry.type] = (typeCounts[f.geometry.type] || 0) + 1;
  const geometryFamily = (t) => (t === 'Point' || t === 'MultiPoint' ? 'Point' : t === 'LineString' || t === 'MultiLineString' ? 'Line' : 'Polygon');
  const families = new Set(valid.map((f) => geometryFamily(f.geometry.type)));
  return {
    featureCount: features.length,
    validCount: valid.length,
    invalidCount: invalid.length,
    geometryTypes: typeCounts,
    geometryFamily: families.size === 1 ? Array.from(families)[0] : families.size > 1 ? 'Mixed' : 'None',
    bounds: featuresBounds(valid),
    invalidSamples: invalid.slice(0, TERRA_LIMITS.maxInvalidSamples).map((f) => ({ id: f.id, reasons: f.invalidReasons || ['Invalid geometry'] })),
  };
}

export function featuresToGeoJson(features, { validOnly = false } = {}) {
  const list = (features || []).filter((f) => !validOnly || (f.geometry && !f.invalid));
  return {
    type: 'FeatureCollection',
    features: list.map((f) => ({
      type: 'Feature',
      id: f.id,
      properties: { ...(f.properties || {}) },
      geometry: f.geometry || null,
    })),
  };
}

export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+@]/.test(s) || (/^-/.test(s) && !/^-?\d+(?:\.\d+)?$/.test(s))) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function featuresToCsv(features, { validOnly = false } = {}) {
  const list = (features || []).filter((f) => !validOnly || (f.geometry && !f.invalid));
  const propKeys = [];
  const seen = new Set();
  for (const f of list) for (const k of Object.keys(f.properties || {})) if (!seen.has(k) && !k.startsWith('__')) { seen.add(k); propKeys.push(k); }
  // Cap exported attribute columns to keep CSV manageable.
  const keys = propKeys.slice(0, 60);
  const headers = ['feature_id', 'geometry_type', ...keys, 'longitude', 'latitude', 'geometry_wkt', 'valid', 'invalid_reasons'];
  const lines = [headers.join(',')];
  for (const f of list) {
    const rep = f.geometry ? representativePoint(f.geometry) : null;
    const row = [
      f.id,
      f.geometry?.type || '',
      ...keys.map((k) => f.properties?.[k] ?? ''),
      rep ? rep[0] : '',
      rep ? rep[1] : '',
      f.geometry ? geometryToWkt(f.geometry) : '',
      f.invalid ? 'false' : 'true',
      (f.invalidReasons || []).join('; '),
    ];
    lines.push(row.map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function flattenFeatureForTable(feature) {
  return {
    feature_id: feature.id,
    geometry_type: feature.geometry?.type || 'Invalid',
    valid: !feature.invalid && Boolean(feature.geometry),
    invalid_reasons: (feature.invalidReasons || []).join('; '),
    properties: feature.properties || {},
  };
}
