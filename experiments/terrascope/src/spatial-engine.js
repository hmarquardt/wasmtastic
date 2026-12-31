/**
 * WT-008 TerraScope — browser spatial engine wrapper.
 * Uses the existing self-hosted DuckDB-Wasm 1.29.0 (DuckDB 1.1.1) runtime with
 * a TerraScope-specific sandboxed worker that allowlists only the pinned,
 * SHA-256-verified DuckDB Spatial v1.1.1 extension. Geometry predicates,
 * buffers, intersections, unions, distances and aggregation execute inside the
 * isolated DuckDB worker. Geographic point distances use haversine; metric
 * buffers/nearest distances explicitly project WGS84 coordinates into local
 * equirectangular meters around the dataset bounds center (never degrees-as-meters).
 */
import { AsyncDuckDB } from '/assets/lib/duckdb/duckdb-browser.mjs';
import {
  R_EARTH_M,
  geometryToWkt,
  geometryAreaMeters2,
  geometryLengthMeters,
  projectGeometryLocal,
  unprojectGeometryLocal,
  summarizeFeatures,
  validateGeometry,
  featuresBounds,
  round6,
} from './geo.js';

const WORKER_URL = '/experiments/terrascope/src/duckdb-sandbox-worker.js';
const MANIFEST_URL = '/assets/lib/terrascope/manifest.json';
const WASM_GZ_URL = '/assets/lib/duckdb/duckdb-eh.wasm.gz';

function bytesToHex(buf) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
  return bytesToHex(await crypto.subtle.digest('SHA-256', data));
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' || typeof v === 'boolean' ? String(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function normalizeValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return Array.from(v).slice(0, 64);
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === 'object') {
    if (typeof v.length === 'number' && typeof v !== 'function') {
      try { return Array.from(v).map(normalizeValue); } catch { /* fall through */ }
    }
    if (typeof v.valueOf === 'function') {
      const p = v.valueOf();
      if (typeof p === 'bigint' || typeof p === 'number' || typeof p === 'string') return normalizeValue(p);
    }
    try { return JSON.parse(JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? val.toString() : val))); } catch { return String(v); }
  }
  return v;
}

function arrowResult(table) {
  const fields = table.schema.fields;
  const columns = fields.map((f, i) => ({ name: f.name || `column_${i + 1}`, type: String(f.type) }));
  const rows = [];
  const numRows = Number(table.numRows) || 0;
  const vectors = columns.map((c, i) => (typeof table.getChildAt === 'function' ? table.getChildAt(i) : table.getChild(c.name)));
  for (let i = 0; i < numRows; i += 1) {
    const row = {};
    columns.forEach((c, j) => { row[c.name] = normalizeValue(vectors[j] ? vectors[j].get(i) : null); });
    rows.push(row);
  }
  return { columns, rows };
}

function cloneFeature(f, overrides = {}) {
  return {
    id: overrides.id ?? f.id,
    geometry: overrides.geometry !== undefined ? overrides.geometry : f.geometry,
    properties: { ...(f.properties || {}), ...(overrides.properties || {}) },
    invalid: overrides.invalid ?? f.invalid ?? false,
    invalidReasons: overrides.invalidReasons || f.invalidReasons || [],
  };
}

function asNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function firstPropKey(props, candidates) {
  for (const c of candidates) if (c in props && props[c] !== null && props[c] !== undefined && String(props[c]).trim() !== '') return c;
  return null;
}

function geometryKind(geom) {
  if (!geom) return 'None';
  if (geom.type === 'Point' || geom.type === 'MultiPoint') return 'Point';
  if (geom.type === 'LineString' || geom.type === 'MultiLineString') return 'Line';
  if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') return 'Polygon';
  return 'Other';
}

export class TerraScopeEngine {
  constructor() {
    this.db = null;
    this.conn = null;
    this.worker = null;
    this.manifest = null;
    this.ready = false;
    this.initInfo = null;
    this.queryCount = 0;
    this.totalQueryMs = 0;
    this.fileSeq = 0;
    this.closed = false;
  }

  async _query(sql, label = 'query') {
    if (!this.conn) throw new Error('TerraScope spatial engine is not initialized.');
    const t0 = performance.now();
    const table = await this.conn.query(sql);
    const ms = performance.now() - t0;
    this.queryCount += 1;
    this.totalQueryMs += ms;
    const res = arrowResult(table);
    Object.defineProperty(res, 'queryMs', { value: Number(ms.toFixed(3)), enumerable: false });
    void label;
    return res;
  }

  async init(onProgress = null) {
    if (this.ready) return this.initInfo;
    const t0 = performance.now();
    const manifestRes = await fetch(MANIFEST_URL, { credentials: 'same-origin' });
    if (!manifestRes.ok) throw new Error(`Could not load TerraScope runtime manifest (HTTP ${manifestRes.status}).`);
    const manifest = await manifestRes.json();
    this.manifest = manifest;
    const spatialAsset = manifest.assets.find((a) => a.role === 'spatial-extension');
    if (!spatialAsset) throw new Error('TerraScope manifest missing spatial extension entry.');
    const assetRes = await fetch(spatialAsset.path, { credentials: 'same-origin' });
    if (!assetRes.ok) throw new Error(`Could not fetch self-hosted DuckDB Spatial extension (HTTP ${assetRes.status}).`);
    const spatialBytes = new Uint8Array(await assetRes.arrayBuffer());
    if (spatialBytes.byteLength !== spatialAsset.bytes) throw new Error(`Spatial extension size mismatch (${spatialBytes.byteLength} vs ${spatialAsset.bytes}).`);
    const digest = await sha256Hex(spatialBytes);
    if (digest !== spatialAsset.sha256.replace(/^sha256-/, '')) throw new Error('Spatial extension SHA-256 integrity verification failed.');
    onProgress?.('Extension SHA-256 verified; initializing DuckDB-Wasm worker…');
    this.worker = new Worker(WORKER_URL);
    this.db = new AsyncDuckDB({ log() {} }, this.worker);
    await this.db.instantiate(WASM_GZ_URL, null, (p) => { if (onProgress && p && p.downloadProgress != null) onProgress(`DuckDB runtime ${(p.downloadProgress * 100).toFixed(0)}%`); });
    await this.db.open({ allowUnsignedExtensions: false });
    this.conn = await this.db.connect();
    await this._query('LOAD spatial', 'load-spatial');
    const version = (await this._query('SELECT version() AS v')).rows[0]?.v || 'unknown';
    const ext = (await this._query("SELECT extension_name, loaded FROM duckdb_extensions() WHERE extension_name='spatial'")).rows[0] || {};
    if (!ext.loaded) throw new Error('DuckDB Spatial extension did not load.');
    this.ready = true;
    this.initInfo = {
      engine: manifest.engine,
      duckdbVersion: version,
      spatialLoaded: true,
      runtimeManifest: manifest,
      verifiedSpatialSha256: spatialAsset.sha256,
      initMs: Number((performance.now() - t0).toFixed(2)),
      runtimeInstantiateMs: 0,
      assets: manifest.assets,
    };
    return this.initInfo;
  }

  async getMemoryUsage() {
    try {
      const res = await this._query('SELECT database_name, memory_usage, memory_limit FROM pragma_database_size()');
      const row = res.rows[0];
      if (!row) return null;
      return {
        databaseName: row.database_name ? String(row.database_name) : null,
        memoryUsage: row.memory_usage !== null && row.memory_usage !== undefined ? String(row.memory_usage) : null,
        memoryLimit: row.memory_limit !== null && row.memory_limit !== undefined ? String(row.memory_limit) : null,
      };
    } catch {
      return null;
    }
  }

  async close() {
    this.closed = true;
    this.ready = false;
    try { await this.db?.terminate(); } catch { try { this.worker?.terminate(); } catch { /* ignore */ } }
    this.db = null;
    this.conn = null;
    this.worker = null;
  }

  async _loadGeomTable(tableName, features) {
    const rows = features.map((f, i) => `${i},${csvEscape(geometryToWkt(f.geometry))}`).join('\n');
    const file = `ts_geom_${++this.fileSeq}.csv`;
    await this.db.registerFileText(file, `fid,geom_wkt\n${rows}\n`);
    await this._query(
      `CREATE OR REPLACE TABLE ${tableName} AS SELECT CAST(fid AS INTEGER) AS fid, ST_GeomFromText(geom_wkt) AS geom FROM read_csv_auto('${file}', header=true, columns={'fid':'INTEGER','geom_wkt':'VARCHAR'})`,
      `load-${tableName}`,
    );
    return features.length;
  }

  async _loadSimpleCsv(tableName, headers, rows, types) {
    const file = `ts_rows_${++this.fileSeq}.csv`;
    const lines = [headers.join(',')];
    for (const r of rows) lines.push(r.map(csvEscape).join(','));
    await this.db.registerFileText(file, `${lines.join('\n')}\n`);
    const cols = headers.map((h, i) => `'${h}':'${types[i]}'`).join(',');
    await this._query(`CREATE OR REPLACE TABLE ${tableName} AS SELECT * FROM read_csv_auto('${file}', header=true, columns={${cols}})`, `load-${tableName}`);
  }

  _requireFeatures(layer, label) {
    if (!layer || !Array.isArray(layer.features)) throw new Error(`${label} layer is missing features.`);
    const valid = layer.features.filter((f) => f.geometry && !f.invalid);
    if (!valid.length) throw new Error(`${label} layer has no valid geometries.`);
    return valid;
  }

  _zoneIdentity(zones) {
    const sample = zones[0]?.properties || {};
    return {
      idKey: firstPropKey(sample, ['zone_id', 'habitat_id', 'waterway_id', 'id']) || null,
      labelKey: firstPropKey(sample, ['zone_name', 'habitat_name', 'name', 'label']) || null,
    };
  }

  async classifyPoints(pointsLayer, zonesLayer, { valueField = null, labelField = null, zoneIdField = null } = {}) {
    const points = this._requireFeatures(pointsLayer, 'Points');
    const zones = this._requireFeatures(zonesLayer, 'Zones');
    const invalidPoints = (pointsLayer.features || []).length - points.length;
    await this._loadGeomTable('ts_points', points);
    await this._loadGeomTable('ts_zones', zones);
    const t0 = performance.now();
    const matches = await this._query(
      `WITH m AS (
         SELECT p.fid AS pfid, z.fid AS zfid, COUNT(*) OVER (PARTITION BY p.fid) AS mc
         FROM ts_points p JOIN ts_zones z ON ST_Intersects(z.geom, p.geom)
       ), ranked AS (
         SELECT pfid, zfid, mc, ROW_NUMBER() OVER (PARTITION BY pfid ORDER BY zfid) AS rn FROM m
       )
       SELECT pfid, zfid, mc FROM ranked WHERE rn = 1 ORDER BY pfid`,
      'classify-points',
    );
    const queryMs = performance.now() - t0;
    const matchByFid = new Map(matches.rows.map((r) => [Number(r.pfid), { zfid: Number(r.zfid), mc: Number(r.mc) }]));
    const idKey = zoneIdField || this._zoneIdentity(zones).idKey || 'zone_id';
    const lblKey = labelField || this._zoneIdentity(zones).labelKey || 'zone_name';
    const zoneMeta = zones.map((z, zfid) => ({
      zfid,
      zone_id: String(z.properties?.[idKey] ?? `Z-${zfid + 1}`),
      zone_name: String(z.properties?.[lblKey] ?? z.properties?.name ?? `Zone ${zfid + 1}`),
      feature: z,
    }));
    const totals = new Map(zoneMeta.map((z) => [z.zone_id, { zone_id: z.zone_id, zone_name: z.zone_name, point_count: 0, total_value: valueField ? 0 : null }]));
    const resultFeatures = [];
    let matchedCount = 0;
    let unmatchedCount = 0;
    let matchedValue = 0;
    let unmatchedValue = 0;
    const unmatchedItems = [];
    const overlapFeatures = [];
    points.forEach((pt, fid) => {
      const match = matchByFid.get(fid);
      const valRaw = valueField ? pt.properties?.[valueField] : null;
      const val = asNumber(valRaw);
      let props;
      if (match) {
        const z = zoneMeta[match.zfid];
        matchedCount += 1;
        if (val !== null) matchedValue += val;
        const t = totals.get(z.zone_id);
        t.point_count += 1;
        if (valueField && val !== null) t.total_value += val;
        props = {
          ...pt.properties,
          zone_id: z.zone_id,
          zone_name: z.zone_name,
          match_status: 'matched',
          overlap_count: match.mc,
          ...(valueField ? { [valueField]: pt.properties?.[valueField] ?? null } : {}),
        };
        if (match.mc > 1) overlapFeatures.push(String(pt.id));
      } else {
        unmatchedCount += 1;
        if (val !== null) unmatchedValue += val;
        props = { ...pt.properties, zone_id: '', zone_name: 'Unmatched', match_status: 'unmatched', overlap_count: 0 };
        unmatchedItems.push({ id: pt.id, value: val, properties: pt.properties || {} });
      }
      resultFeatures.push(cloneFeature(pt, { properties: props }));
    });
    const zoneTotals = Array.from(totals.values());
    return {
      resultLayer: { name: 'classify-points', geometryFamily: 'Point', features: resultFeatures },
      summary: {
        operation: 'classify-points',
        matchedCount,
        unmatchedCount,
        unmatchedIds: unmatchedItems.map((u) => u.id),
        unmatched: unmatchedItems,
        totalInputValid: points.length,
        invalidSkipped: invalidPoints,
        valueField: valueField || null,
        labelField: lblKey,
        zoneIdField: idKey,
        zoneTotals,
        matchedValue: valueField ? Number(matchedValue.toFixed(6)) : null,
        unmatchedValue: valueField ? Number(unmatchedValue.toFixed(6)) : null,
        overlaps: overlapFeatures.length,
        overlapFeatureIds: overlapFeatures,
        matchPredicate: 'ST_Intersects(zone.geom, point.geom) — boundary counts as a match; first matching zone in layer order wins overlapping zones',
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async spatialJoin(sourceLayer, targetLayer, { valueField = null, labelField = null } = {}) {
    const source = this._requireFeatures(sourceLayer, 'Source');
    const target = this._requireFeatures(targetLayer, 'Target');
    const srcCheck = summarizeFeatures(source);
    if (srcCheck.geometryFamily !== 'Point') throw new Error('Spatial join supports point source layers against polygon target layers.');
    const tgKind = summarizeFeatures(target);
    if (!['Polygon', 'Any'].includes(tgKind.geometryFamily)) throw new Error('Spatial join target must be a polygon layer.');
    await this._loadGeomTable('ts_join_src', source);
    await this._loadGeomTable('ts_join_tgt', target);
    const t0 = performance.now();
    const matches = await this._query(
      `WITH m AS (
         SELECT s.fid AS sfid, t.fid AS tfid, COUNT(*) OVER (PARTITION BY s.fid) AS mc
         FROM ts_join_src s JOIN ts_join_tgt t ON ST_Intersects(t.geom, s.geom)
       ), ranked AS (
         SELECT sfid, tfid, mc, ROW_NUMBER() OVER (PARTITION BY sfid ORDER BY tfid) AS rn FROM m
       )
       SELECT sfid, tfid, mc FROM ranked WHERE rn = 1 ORDER BY sfid`,
      'spatial-join',
    );
    const queryMs = performance.now() - t0;
    const joinByFid = new Map(matches.rows.map((r) => [Number(r.sfid), { tfid: Number(r.tfid), mc: Number(r.mc) }]));
    const idKey = this._zoneIdentity(target).idKey || 'id';
    const labelKey = labelField || this._zoneIdentity(target).labelKey || 'name';
    const resultFeatures = source.map((f, fid) => {
      const m = joinByFid.get(fid);
      if (!m) {
        return cloneFeature(f, { properties: { ...f.properties, join_status: 'unmatched', join_count: 0, target_id: '', target_name: '', target_key: '' } });
      }
      const t = target[m.tfid];
      const prefixed = {};
      for (const [k, v] of Object.entries(t.properties || {})) prefixed[`target_${k}`] = v;
      return cloneFeature(f, {
        properties: {
          ...f.properties,
          ...prefixed,
          join_status: 'matched',
          join_count: m.mc,
          target_id: String(t.properties?.[idKey] ?? t.id),
          target_name: String(t.properties?.[labelKey] ?? t.properties?.name ?? t.id),
        },
      });
    });
    const matchedCount = resultFeatures.filter((f) => f.properties.join_status === 'matched').length;
    const unmatchedFeatures = resultFeatures.filter((f) => f.properties.join_status === 'unmatched');
    let valSumMatched = null;
    if (valueField) {
      valSumMatched = 0;
      for (const f of resultFeatures) if (f.properties.join_status === 'matched') valSumMatched += asNumber(f.properties[valueField]) || 0;
    }
    return {
      resultLayer: { name: 'spatial-join', geometryFamily: 'Point', features: resultFeatures },
      summary: {
        operation: 'spatial-join',
        sourceCount: source.length,
        targetCount: target.length,
        matchedCount,
        unmatchedCount: unmatchedFeatures.length,
        unmatchedIds: unmatchedFeatures.map((f) => f.id),
        duplicateMatchFeatures: resultFeatures.filter((f) => f.properties.join_count > 1).length,
        valueField: valueField || null,
        matchedValue: valSumMatched === null ? null : Number(valSumMatched.toFixed(6)),
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async bufferLayer(layer, { radiusMeters = 500, segments = 16 } = {}) {
    const features = this._requireFeatures(layer, 'Buffer');
    if (!(radiusMeters > 0 && radiusMeters <= 500000)) throw new Error('Buffer radius must be between 1 and 500000 meters.');
    const bounds = featuresBounds(features);
    const origin = [round6((bounds[0] + bounds[2]) / 2), round6((bounds[1] + bounds[3]) / 2)];
    const projected = features.map((f) => projectGeometryLocal(f.geometry, origin));
    await this._loadGeomTable('ts_buf_src', features.map((f, i) => ({ id: f.id, geometry: projected[i], properties: f.properties })));
    const t0 = performance.now();
    const rows = await this._query(
      `SELECT fid, ST_AsGeoJSON(ST_Buffer(geom, ${Number(radiusMeters)}, ${Math.max(4, Math.min(32, Math.round(segments)))})) AS gj FROM ts_buf_src ORDER BY fid`,
      'buffer',
    );
    const queryMs = performance.now() - t0;
    const outFeatures = [];
    let totalArea = 0;
    for (const row of rows.rows) {
      const fid = Number(row.fid);
      const src = features[fid];
      if (!src || !row.gj) continue;
      let geom = JSON.parse(row.gj);
      geom = unprojectGeometryLocal(geom, origin);
      const errs = validateGeometry(geom);
      if (errs.length) continue;
      const areaM2 = geometryAreaMeters2(geom);
      totalArea += areaM2;
      outFeatures.push({
        id: `buf-${src.id}`,
        geometry: geom,
        properties: { ...(src.properties || {}), buffer_source_id: src.id, buffer_radius_m: Number(radiusMeters), buffer_area_km2: Number((areaM2 / 1e6).toFixed(4)) },
        invalid: false,
        invalidReasons: [],
      });
    }
    return {
      resultLayer: { name: 'buffer-zones', geometryFamily: 'Polygon', features: outFeatures },
      summary: {
        operation: 'buffer',
        inputFeatures: features.length,
        outputFeatures: outFeatures.length,
        radiusMeters: Number(radiusMeters),
        totalBufferAreaKm2: Number((totalArea / 1e6).toFixed(4)),
        projection: { kind: 'local-equirectangular', origin, note: 'WGS84 projected to local meters around dataset bounds center before DuckDB ST_Buffer; small-extent approximation, geographic area computed spherically.' },
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async nearestFeatures(pointsLayer, targetLayer, { maxDistanceMeters = null } = {}) {
    const points = this._requireFeatures(pointsLayer, 'Source');
    const targets = this._requireFeatures(targetLayer, 'Target');
    const allBounds = featuresBounds([...points, ...targets]);
    const origin = [round6((allBounds[0] + allBounds[2]) / 2), round6((allBounds[1] + allBounds[3]) / 2)];
    const projPoints = points.map((f) => ({ ...f, geometry: projectGeometryLocal(f.geometry, origin) }));
    const projTargets = targets.map((f) => ({ ...f, geometry: projectGeometryLocal(f.geometry, origin) }));
    await this._loadGeomTable('ts_near_pts', projPoints);
    await this._loadGeomTable('ts_near_tgt', projTargets);
    const t0 = performance.now();
    const rows = await this._query(
      `WITH pairs AS (
         SELECT p.fid AS pfid, t.fid AS tfid, ST_Distance(p.geom, t.geom) AS dist_m
         FROM ts_near_pts p CROSS JOIN ts_near_tgt t
       ), ranked AS (
         SELECT pfid, tfid, dist_m, ROW_NUMBER() OVER (PARTITION BY pfid ORDER BY dist_m, tfid) AS rn FROM pairs
       )
       SELECT pfid, tfid, dist_m FROM ranked WHERE rn = 1 ORDER BY pfid`,
      'nearest',
    );
    const queryMs = performance.now() - t0;
    const nearByFid = new Map(rows.rows.map((r) => [Number(r.pfid), { tfid: Number(r.tfid), dist: Number(r.dist_m) }]));
    const tgtIdKey = this._zoneIdentity(targets).idKey || 'id';
    const tgtNameKey = this._zoneIdentity(targets).labelKey || 'name';
    let withinMax = 0;
    let matched = 0;
    let minDist = Infinity, maxDist = 0, sumDist = 0;
    const resultFeatures = points.map((f, fid) => {
      const m = nearByFid.get(fid);
      if (!m) {
        return cloneFeature(f, { properties: { ...f.properties, nearest_id: '', nearest_name: '', nearest_distance_m: null, nearest_status: 'no_targets' } });
      }
      const t = targets[m.tfid];
      const dist = Number(m.dist.toFixed(3));
      const status = maxDistanceMeters && dist > maxDistanceMeters ? 'outside_max' : 'matched';
      if (status === 'matched') {
        matched += 1;
        minDist = Math.min(minDist, dist);
        maxDist = Math.max(maxDist, dist);
        sumDist += dist;
      }
      if (maxDistanceMeters && dist <= maxDistanceMeters) withinMax += 1;
      return cloneFeature(f, {
        properties: {
          ...f.properties,
          nearest_id: String(t.properties?.[tgtIdKey] ?? t.id),
          nearest_name: String(t.properties?.[tgtNameKey] ?? t.properties?.name ?? t.id),
          nearest_distance_m: dist,
          nearest_status: status,
        },
        geometry: f.geometry,
      });
    });
    return {
      resultLayer: { name: 'nearest-neighbors', geometryFamily: summarizeFeatures(points).geometryFamily, features: resultFeatures },
      summary: {
        operation: 'nearest',
        sourceCount: points.length,
        targetCount: targets.length,
        matchedCount: matched,
        unmatchedCount: points.length - matched,
        withinMaxCount: maxDistanceMeters ? withinMax : matched,
        maxDistanceMeters: maxDistanceMeters || null,
        minDistanceMeters: matched ? Number(minDist.toFixed(3)) : null,
        maxNearestDistanceMeters: matched ? Number(maxDist.toFixed(3)) : null,
        meanNearestDistanceMeters: matched ? Number((sumDist / matched).toFixed(3)) : null,
        method: 'Local equirectangular projection around dataset bounds center; DuckDB ST_Distance on projected meter geometries. Not degrees-as-meters.',
        projection: { kind: 'local-equirectangular', origin },
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async intersectPolygons(layerA, layerB) {
    const a = this._requireFeatures(layerA, 'Layer A');
    const b = this._requireFeatures(layerB, 'Layer B');
    const famA = summarizeFeatures(a).geometryFamily;
    const famB = summarizeFeatures(b).geometryFamily;
    if (famA !== 'Polygon' || famB !== 'Polygon') throw new Error('Intersection requires polygon geometry layers.');
    await this._loadGeomTable('ts_int_a', a);
    await this._loadGeomTable('ts_int_b', b);
    const t0 = performance.now();
    const rows = await this._query(
      `WITH pairs AS (
         SELECT a.fid AS afid, b.fid AS bfid, ST_Intersection(a.geom, b.geom) AS g
         FROM ts_int_a a JOIN ts_int_b b ON ST_Intersects(a.geom, b.geom)
       )
       SELECT afid, bfid, ST_AsGeoJSON(g) AS gj, ST_Area(g) AS plan_area FROM pairs WHERE ST_Area(g) > 0 ORDER BY afid, bfid`,
      'intersection',
    );
    const queryMs = performance.now() - t0;
    const out = [];
    let totalArea = 0;
    for (const row of rows.rows) {
      const fa = a[Number(row.afid)], fb = b[Number(row.bfid)];
      if (!fa || !fb || !row.gj) continue;
      const geom = JSON.parse(row.gj);
      const errs = validateGeometry(geom);
      if (errs.length) continue;
      const areaM2 = geometryAreaMeters2(geom);
      totalArea += areaM2;
      const props = { overlap_area_km2: Number((areaM2 / 1e6).toFixed(4)) };
      for (const [k, v] of Object.entries(fa.properties || {})) props[`a_${k}`] = v;
      for (const [k, v] of Object.entries(fb.properties || {})) props[`b_${k}`] = v;
      out.push({ id: `int-${fa.id}-${fb.id}`, geometry: geom, properties: props, invalid: false, invalidReasons: [] });
    }
    return {
      resultLayer: { name: 'polygon-intersection', geometryFamily: 'Polygon', features: out },
      summary: {
        operation: 'intersection',
        layerAFeatures: a.length,
        layerBFeatures: b.length,
        intersections: out.length,
        totalAreaKm2: Number((totalArea / 1e6).toFixed(4)),
        note: 'Topological predicate/intersection evaluated by DuckDB Spatial on WGS84 lon/lat; area computed with spherical ring formula.',
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async unionPolygons(layer) {
    const feats = this._requireFeatures(layer, 'Union');
    if (summarizeFeatures(feats).geometryFamily !== 'Polygon') throw new Error('Union requires a polygon geometry layer.');
    await this._loadGeomTable('ts_union_src', feats);
    const t0 = performance.now();
    const rows = await this._query(
      `SELECT ST_AsGeoJSON(ST_Union_Agg(geom)) AS gj FROM ts_union_src`,
      'union',
    );
    const queryMs = performance.now() - t0;
    const gj = rows.rows[0]?.gj;
    if (!gj) throw new Error('Union produced no geometry.');
    const geom = JSON.parse(gj);
    const errs = validateGeometry(geom);
    if (errs.length) throw new Error(`Union geometry invalid: ${errs.join('; ')}`);
    const areaM2 = geometryAreaMeters2(geom);
    return {
      resultLayer: {
        name: 'polygon-union',
        geometryFamily: 'Polygon',
        features: [{ id: 'union-1', geometry: geom, properties: { feature_count: feats.length, union_area_km2: Number((areaM2 / 1e6).toFixed(4)) }, invalid: false, invalidReasons: [] }],
      },
      summary: { operation: 'union', inputFeatures: feats.length, outputFeatures: 1, unionAreaKm2: Number((areaM2 / 1e6).toFixed(4)), note: 'DuckDB ST_Union_Agg on WGS84 coordinates; area computed spherically.', queryMs: Number(queryMs.toFixed(2)) },
      stats: { queryMs },
    };
  }

  async aggregateLayer(layer, { groupBy, valueField = null, includeUnmatched = true } = {}) {
    if (!layer || !Array.isArray(layer.features)) throw new Error('Aggregate layer is missing.');
    let features = layer.features.filter((f) => f.geometry && !f.invalid);
    if (!includeUnmatched) features = features.filter((f) => f.properties?.match_status !== 'unmatched' && f.properties?.join_status !== 'unmatched' && f.properties?.nearest_status !== 'no_targets');
    if (!features.length) throw new Error('No valid features available for aggregation.');
    const rows = features.map((f) => {
      const raw = f.properties?.[groupBy];
      const key = raw === null || raw === undefined || String(raw).trim() === '' ? '(none)' : String(raw);
      const val = valueField ? asNumber(f.properties?.[valueField]) : null;
      return [key, valueField ? (val === null ? '' : val) : null];
    });
    await this._loadSimpleCsv('ts_agg', ['group_key', 'value_num'], rows, ['VARCHAR', 'DOUBLE']);
    const t0 = performance.now();
    const result = await this._query(
      `SELECT group_key, COUNT(*) AS feature_count,
              ${valueField ? 'SUM(CAST(value_num AS DOUBLE)) AS total_value, AVG(CAST(value_num AS DOUBLE)) AS mean_value, MIN(CAST(value_num AS DOUBLE)) AS min_value, MAX(CAST(value_num AS DOUBLE)) AS max_value' : 'NULL AS total_value, NULL AS mean_value, NULL AS min_value, NULL AS max_value'}
       FROM ts_agg GROUP BY group_key ORDER BY total_value DESC NULLS LAST, group_key ASC`,
      'aggregate',
    );
    const queryMs = performance.now() - t0;
    return {
      resultTable: { columns: result.columns, rows: result.rows },
      summary: {
        operation: 'aggregate',
        groupBy,
        valueField: valueField || null,
        includeUnmatched,
        inputFeatures: features.length,
        groupCount: result.rows.length,
        groups: result.rows,
        queryMs: Number(queryMs.toFixed(2)),
      },
      stats: { queryMs },
    };
  }

  async filterLayer(layer, { bbox = null, attribute = null } = {}) {
    if (!layer || !Array.isArray(layer.features)) throw new Error('Filter layer is missing.');
    if (!bbox && !attribute) throw new Error('Filter needs a bounding box and/or attribute condition.');
    const valid = this._requireFeatures(layer, 'Filter');
    let bboxFids = null;
    if (bbox) {
      const [w, s, e, n] = bbox;
      await this._loadGeomTable('ts_flt_src', valid);
      const poly = `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
      const t0 = performance.now();
      const res = await this._query(
        `SELECT fid FROM ts_flt_src WHERE ST_Intersects(geom, ST_GeomFromText('${poly}')) ORDER BY fid`,
        'filter-bbox',
      );
      bboxFids = new Set(res.rows.map((r) => Number(r.fid)));
    }
    const matchAttr = (props) => {
      if (!attribute) return true;
      const { field, operator, value } = attribute;
      const raw = props?.[field];
      if (operator === 'exists') return raw !== null && raw !== undefined && String(raw).trim() !== '';
      if (raw === null || raw === undefined) return false;
      if (operator === 'contains') return String(raw).toLowerCase().includes(String(value).toLowerCase());
      const a = asNumber(raw), b = asNumber(value);
      if (a !== null && b !== null) {
        if (operator === '=') return a === b;
        if (operator === '!=') return a !== b;
        if (operator === '>') return a > b;
        if (operator === '>=') return a >= b;
        if (operator === '<') return a < b;
        if (operator === '<=') return a <= b;
      }
      const sa = String(raw), sb = String(value);
      if (operator === '=') return sa === sb;
      if (operator === '!=') return sa !== sb;
      return false;
    };
    const outFeatures = [];
    valid.forEach((f, fid) => {
      if (bboxFids && !bboxFids.has(fid)) return;
      if (!matchAttr(f.properties)) return;
      outFeatures.push(cloneFeature(f));
    });
    return {
      resultLayer: { name: 'filtered', geometryFamily: summarizeFeatures(valid).geometryFamily, features: outFeatures },
      summary: {
        operation: 'filter',
        inputValid: valid.length,
        kept: outFeatures.length,
        removed: valid.length - outFeatures.length,
        bbox: bbox || null,
        attribute: attribute || null,
        queryMs: 0,
      },
      stats: { queryMs: 0 },
    };
  }

  async ingestShapefile(files) {
    if (!Array.isArray(files) || !files.some((f) => /\.shp$/i.test(f.name))) throw new Error('Shapefile upload requires a .shp file (plus .shx and ideally .dbf/.prj).');
    const shp = files.find((f) => /\.shp$/i.test(f.name));
    const base = String(shp.name).replace(/^.*[\\/]/, '').replace(/\.shp$/i, '');
    const shx = files.find((f) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.shx$`, 'i').test(String(f.name).replace(/^.*[\\/]/, '')));
    if (!shx) throw new Error('Shapefile requires its sibling .shx index file; select .shp, .shx, .dbf (and .prj if present) together.');
    const prj = files.find((f) => /\.prj$/i.test(f.name));
    let sourceCrs = 'EPSG:4326';
    let notice = 'No .prj file supplied; assuming WGS84 lon/lat and validating coordinate ranges.';
    if (prj) {
      const prjText = new TextDecoder().decode(prj.bytes).toUpperCase();
      if (prjText.includes('WGS_1984') || prjText.includes('WGS 84') || prjText.includes('GEOGCS["WGS 84"')) sourceCrs = 'EPSG:4326';
      else if (prjText.includes('PSEUDO-MERCATOR') || prjText.includes('WEB_MERCATOR') || prjText.includes('3857')) sourceCrs = 'EPSG:3857';
      else throw new Error('Unsupported Shapefile .prj CRS. TerraScope accepts WGS84 or Web Mercator shapefiles only; projected coordinates are not treated as degrees.');
      notice = `CRS read from .prj: ${sourceCrs}.`;
    }
    for (const f of files) {
      const baseName = String(f.name).replace(/^.*[\\/]/, '');
      if (!/\.(shp|shx|dbf|prj|cpg)$/i.test(baseName)) continue;
      await this.db.registerFileBuffer(`scope_${baseName}`, f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes));
    }
    const t0 = performance.now();
    const desc = await this._query(`DESCRIBE SELECT * FROM ST_Read('scope_${shp.name.replace(/^.*[\\/]/, '')}')`, 'shp-describe');
    const geomCol = desc.rows.find((r) => /GEOMETRY|WKB/i.test(String(r.column_type)))?.column_name || 'geom';
    const attrCols = desc.rows.map((r) => r.column_name).filter((c) => c !== geomCol);
    const selectCols = attrCols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(', ');
    const res = await this._query(
      `SELECT ST_AsGeoJSON("${geomCol.replace(/"/g, '""')}") AS __gj${selectCols ? `, ${selectCols}` : ''} FROM ST_Read('scope_${shp.name.replace(/^.*[\\/]/, '')}')`,
      'shp-read',
    );
    const queryMs = performance.now() - t0;
    const features = res.rows.map((row, i) => {
      const props = {};
      for (const c of attrCols) props[c] = row[c];
      const gj = row.__gj;
      if (!gj) return { id: String(row.id ?? `shp-${i + 1}`), geometry: null, properties: props, invalid: true, invalidReasons: ['GDAL ST_Read returned null geometry'] };
      let geom = JSON.parse(gj);
      const id = String(props.id ?? props.NAME ?? props.name ?? `shp-${i + 1}`);
      if (sourceCrs === 'EPSG:3857') {
        const conv = ([x, y]) => {
          const lon = (x / 6378137) * 180 / Math.PI;
          const lat = (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180 / Math.PI;
          return [round6(lon), round6(lat)];
        };
        const walk = (c) => (typeof c[0] === 'number' ? conv(c) : c.map(walk));
        geom = { type: geom.type, coordinates: walk(geom.coordinates) };
      }
      const errs = validateGeometry(geom);
      return { id, geometry: errs.length ? null : geom, properties: props, invalid: errs.length > 0, invalidReasons: errs.slice(0, 10) };
    });
    return {
      features,
      crs: sourceCrs === 'EPSG:3857' ? 'EPSG:4326 (reprojected from EPSG:3857)' : 'EPSG:4326',
      warnings: [notice, 'Shapefile features read via DuckDB Spatial/GDAL ST_Read from locally registered .shp/.shx/.dbf files.'],
      queryMs,
    };
  }
}
