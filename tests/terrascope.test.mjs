import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as geo from '../experiments/terrascope/src/geo.js';
import {
  FILTER_OPERATORS,
  OPS,
  RECIPE_SCHEMA,
  RECIPE_VERSION,
  defaultValueRecipe,
  makeRecipe,
  parseRecipe,
  recipeExport,
  recipeSummary,
  recipeTemplates,
  slugifyRecipeId,
  validateRecipeReferences,
} from '../experiments/terrascope/src/recipe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = path.join(ROOT, 'experiments', 'terrascope', 'demo');
const readText = (rel) => fs.readFileSync(path.join(DEMO, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function pureClassify(points, zones, valueField) {
  const assignments = {};
  const totals = {};
  const zoneId = (z) => z.properties.zone_id ?? z.properties.habitat_id ?? z.properties.waterway_id ?? z.id;
  for (const z of zones) {
    const id = zoneId(z);
    totals[id] = { zone_name: z.properties.zone_name ?? z.properties.habitat_name, count: 0, total_value: 0 };
  }
  for (const p of points) {
    if (!p.geometry || p.invalid) continue;
    const [lon, lat] = p.geometry.coordinates;
    const match = zones.find((z) => geo.pointInGeometry(lon, lat, z.geometry));
    const v = Number(p.properties[valueField] ?? 0);
    if (match) {
      assignments[p.id] = zoneId(match);
      totals[zoneId(match)].count += 1;
      totals[zoneId(match)].total_value += v;
    } else assignments[p.id] = null;
  }
  return { assignments, totals };
}

test('TerraScope synthetic fixtures parse and pure classification matches independent ground truth', () => {
  const scenarios = [
    { id: 'service-territory', zones: 'territories.geojson', points: 'customers.csv', files: ['territories.geojson', 'customers.csv'] },
    { id: 'delivery-demand', zones: 'territories.geojson', points: 'orders.csv', files: ['territories.geojson', 'orders.csv'] },
    { id: 'wildlife-habitat', zones: 'habitats.geojson', points: 'observations.csv', files: ['habitats.geojson', 'observations.csv'] },
    { id: 'service-territory-fresh', zones: 'territories.geojson', points: 'customers.csv', files: ['territories.geojson', 'customers.csv'] },
  ];
  for (const sc of scenarios) {
    const zonesRaw = geo.parseGeoJsonFeatures(readJson(`${sc.id}/${sc.zones}`));
    const pointsRaw = geo.parseCsvLayer(readText(`${sc.id}/${sc.points}`));
    assert.equal(zonesRaw.crs, 'EPSG:4326');
    assert.ok(zonesRaw.features.length >= 2, `${sc.id} zones`);
    assert.ok(pointsRaw.features.length >= 10, `${sc.id} points`);
    assert.equal(zonesRaw.features.every((f) => !f.invalid && f.geometry.type === 'Polygon'), true);
    assert.equal(pointsRaw.features.every((f) => !f.invalid && f.geometry.type === 'Point'), true);
    const summary = geo.summarizeFeatures(pointsRaw.features);
    assert.equal(summary.geometryFamily, 'Point');
    assert.equal(summary.featureCount, pointsRaw.features.length);
    assert.ok(summary.bounds[0] >= -180 && summary.bounds[2] <= 180 && summary.bounds[1] >= -90 && summary.bounds[3] <= 90);
    const attrs = geo.inferAttributes(pointsRaw.features);
    assert.ok(attrs.length >= 2);

    const gt = readJson(`${sc.id}/ground_truth.json`);
    assert.equal(gt.synthetic, true);
    assert.equal(gt.fixtureId, sc.id);
    const { assignments, totals } = pureClassify(pointsRaw.features, zonesRaw.features, gt.valueField);
    assert.deepEqual(assignments, gt.expectedAssignments, `${sc.id} assignments match ground truth`);
    for (const [zid, exp] of Object.entries(gt.expectedZoneTotals)) {
      assert.equal(totals[zid].count, exp.count, `${sc.id} ${zid} count`);
      const expectedTotal = exp.individuals !== undefined ? exp.individuals : exp.total_value;
      assert.equal(totals[zid].total_value, expectedTotal, `${sc.id} ${zid} total`);
    }
    const unmatched = Object.entries(assignments).filter(([, z]) => z === null).map(([id]) => id).sort();
    assert.deepEqual(unmatched, [...gt.expectedUnmatched].sort(), `${sc.id} unmatched`);
    assert.equal(Object.values(assignments).filter(Boolean).length, gt.expectedMatchedCount);
    // Fixture emails only use reserved .example domains.
    const text = JSON.stringify(pointsRaw.features.map((f) => f.properties));
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g) || [];
    for (const email of emails) assert.match(email, /@[a-z0-9.-]+\.example$/i);
  }
});

test('TerraScope waterway proximity fixture has internally consistent independent ground truth', () => {
  const points = geo.parseCsvLayer(readText('waterway-proximity/observations.csv')).features;
  const targets = geo.parseGeoJsonFeatures(readJson('waterway-proximity/waterways.geojson')).features;
  const gt = readJson('waterway-proximity/ground_truth.json');
  assert.equal(targets.every((f) => f.geometry.type === 'LineString'), true);
  assert.equal(points.every((f) => f.geometry?.type === 'Point'), true);
  const all = [...points, ...targets];
  const bounds = geo.featuresBounds(all);
  const origin = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  function segDistPx(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  for (const p of points) {
    const pp = geo.projectPointLocal(p.geometry.coordinates[0], p.geometry.coordinates[1], origin);
    let best = null;
    for (const t of targets) {
      const coords = t.geometry.coordinates.map((c) => geo.projectPointLocal(c[0], c[1], origin));
      let d = Infinity;
      for (let i = 1; i < coords.length; i += 1) d = Math.min(d, segDistPx(pp[0], pp[1], coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
      if (!best || d < best.distance) best = { id: t.properties.waterway_id, distance: d };
    }
    const exp = gt.expectedNearest[p.id];
    assert.equal(best.id, exp.waterway_id, `${p.id} nearest waterway`);
    const pct = Math.abs(best.distance - exp.distance_m) / Math.max(1, exp.distance_m) * 100;
    assert.ok(pct <= 0.5, `${p.id} distance agreement ${pct.toFixed(3)}%`);
    assert.ok(exp.distance_m > 0);
  }
});

test('TerraScope parses WKT and KML fixtures and validates WKT serialization round trips', () => {
  const wkt = geo.parseWktLayer(readText('edge-cases/sample.wkt'));
  assert.deepEqual(wkt.features.map((f) => f.geometry.type), ['Point', 'LineString', 'Polygon']);
  assert.equal(wkt.features.every((f) => !f.invalid), true);
  for (const f of wkt.features) {
    const round = geo.parseWktGeometry(geo.geometryToWkt(f.geometry));
    assert.deepEqual(round, f.geometry);
  }
  const kml = geo.parseKmlLayer(readText('edge-cases/sample.kml'));
  assert.deepEqual(kml.features.map((f) => f.geometry.type), ['Point', 'LineString', 'Polygon']);
  assert.equal(kml.features.every((f) => !f.invalid), true);
  assert.equal(kml.features[0].properties.kind, 'test');
  assert.equal(kml.features[0].properties.description, 'synthetic');
  assert.throws(() => geo.parseWktGeometry('GEOMETRYCOLLECTION (POINT (0 0))'), /Unsupported WKT/);
  assert.throws(() => geo.parseWktGeometry('SRID=3857;POINT (1 2)'), /SRID=3857/);
  assert.throws(() => geo.parseKmlLayer('<notkml />'), /does not look like KML/);
  assert.throws(() => geo.parseCsvText('a,b\n"unterminated,1'), /unterminated quoted field/);
  assert.throws(() => geo.parseCsvLayer('name,lat\nfoo,45'), /latitude\/longitude/);
});

test('TerraScope CRS policy accepts WGS84, reprojects EPSG:3857, rejects unsupported CRS and out-of-range coordinates', () => {
  const merc = geo.parseGeoJsonFeatures(readJson('edge-cases/projected-3857.geojson'));
  assert.equal(merc.crs, 'EPSG:3857');
  assert.equal(merc.features.length, 2);
  assert.equal(merc.features.every((f) => !f.invalid), true);
  const [lon, lat] = merc.features[0].geometry.coordinates;
  assert.ok(Math.abs(lon - -122.65) < 0.001 && Math.abs(lat - 45.5) < 0.001);
  assert.throws(() => geo.parseGeoJsonFeatures(readJson('edge-cases/unsupported-crs.geojson')), /Unsupported CRS/);
  const train = geo.parseGeoJsonFeatures({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } });
  assert.equal(train.crs, 'EPSG:4326');
  assert.throws(() => geo.detectGeoJsonCrs({ crs: { properties: { name: 'EPSG:32610' } } }), /Unsupported CRS/);
  const oor = geo.parseGeoJsonFeatures(readJson('edge-cases/out-of-range.geojson'));
  assert.equal(oor.features[0].invalid, true);
  assert.equal(oor.features[0].geometry, null);
  assert.ok(oor.features[0].invalidReasons.some((r) => r.includes('outside [-180,180]')));
  assert.ok(oor.features[0].invalidReasons.some((r) => r.includes('outside [-90,90]')));
  assert.equal(oor.features[1].invalid, false);
  const edge = geo.parseCsvLayer('id,lat,lon\nA,95,-122\nB,,12\nC,45.5,-122\n');
  assert.equal(edge.features[0].invalid, true);
  assert.equal(edge.features[1].invalid, true);
  assert.equal(edge.features[2].invalid, false);
});

test('TerraScope invalid geometry and missing coordinate fixtures are flagged without crashing', () => {
  const inv = geo.parseGeoJsonFeatures(readJson('edge-cases/invalid-geometry.geojson'));
  assert.equal(inv.features[0].invalid, true);
  assert.equal(inv.features[0].geometry, null);
  assert.ok(inv.features[0].invalidReasons.some((r) => /not closed/i.test(r)));
  assert.equal(inv.features[1].invalid, false);
  assert.equal(inv.features[1].geometry.type, 'Point');
  assert.equal(geo.validateGeometry(inv.features[1].geometry).length, 0);
  const missing = geo.parseCsvLayer(readText('edge-cases/missing-coords.csv'));
  assert.equal(missing.features.length, 3);
  assert.equal(missing.features[0].invalid, false);
  assert.equal(missing.features[1].invalid, true);
  assert.equal(missing.features[1].geometry, null);
  assert.ok(missing.features[1].invalidReasons.some((r) => /Missing or non-numeric/.test(r)));
  assert.equal(missing.features[2].invalid, true);
  const summary = geo.summarizeFeatures(missing.features);
  assert.equal(summary.validCount, 1);
  assert.equal(summary.invalidCount, 2);
  assert.equal(summary.invalidSamples.length, 2);
  assert.equal(geo.validateGeometry({ type: 'Point', coordinates: [NaN, 1] }).length > 0, true);
  assert.equal(geo.validateGeometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }).some((e) => /at least 4/i.test(e)), true);
  assert.equal(geo.validateGeometry(null).length > 0, true);
});

test('TerraScope measurements use meters and spherical/geodesic formulas — never raw degree differences', () => {
  const oneDegLat = geo.haversineMeters([0, 0], [0, 1]);
  assert.ok(Math.abs(oneDegLat - 111195.08) < 5, `1 deg latitude ≈ 111.195 km, got ${oneDegLat}`);
  const oneDegLonEq = geo.haversineMeters([0, 0], [1, 0]);
  assert.ok(Math.abs(oneDegLonEq - oneDegLat) < 1);
  const oneDegLonAt60 = geo.haversineMeters([0, 60], [1, 60]);
  assert.ok(Math.abs(oneDegLonAt60 - oneDegLat * Math.cos(Math.PI / 3)) < 5);
  // One-degree square at equator is ~12,364 km² on the sphere (not 1 "square degree").
  const square = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] };
  const areaKm2 = geo.geometryAreaMeters2(square) / 1e6;
  assert.ok(areaKm2 > 12300 && areaKm2 < 12450, `equatorial 1° square ≈ 12,364 km², got ${areaKm2}`);
  assert.ok(Math.abs(geo.geometryLengthMeters({ type: 'LineString', coordinates: [[0, 0], [0, 1]] }) - oneDegLat) < 1);
  // Local equirectangular projection round trip and metric scaling around origin.
  const origin = [-122.7, 45.5];
  const p = geo.projectPointLocal(-122.69, 45.51, origin);
  const mPerDegLat = 111195.08;
  const mPerDegLon = mPerDegLat * Math.cos(origin[1] * Math.PI / 180);
  assert.ok(Math.abs(p[0] - 0.01 * mPerDegLon) < 5);
  assert.ok(Math.abs(p[1] - 0.01 * mPerDegLat) < 5);
  const back = geo.unprojectPointLocal(p[0], p[1], origin);
  assert.ok(Math.abs(back[0] - -122.69) < 1e-6 && Math.abs(back[1] - 45.51) < 1e-6);
  // 1000 m of latitude converted to degrees and measured by haversine returns ~1000 m.
  const dLat = 1000 / mPerDegLat;
  const measured = geo.haversineMeters([origin[0], origin[1]], [origin[0], origin[1] + dLat]);
  assert.ok(Math.abs(measured - 1000) < 2, `1000 m local distance measured as ${measured}`);
  // A degree of longitude shrinks with latitude (unlike degrees-as-meters).
  assert.ok(geo.haversineMeters([0, 60], [1, 60]) < 0.51 * oneDegLat);
  // Geometry area/length helpers never return raw square-degree values.
  assert.ok(geo.geometryAreaMeters2(square) > 1e10);
});

test('TerraScope exports produce valid GeoJSON and formula-neutralized CSV', () => {
  const zones = geo.parseGeoJsonFeatures(readJson('service-territory/territories.geojson')).features;
  const fc = geo.featuresToGeoJson(zones);
  assert.equal(fc.type, 'FeatureCollection');
  assert.equal(fc.features.length, zones.length);
  assert.equal(fc.features.every((f) => f.properties.zone_id && f.geometry.type === 'Polygon'), true);
  const features = [
    { id: 'x=1', geometry: { type: 'Point', coordinates: [-122.65, 45.5] }, properties: { name: '=HYPERLINK("http://evil.example")', note: '-1 not a number', cmd: '+cmd', real: -12.5 }, invalid: false, invalidReasons: [] },
  ];
  const csv = geo.featuresToCsv(features);
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("'+cmd"));
  assert.ok(csv.includes('-1 not a number'));
  assert.ok(csv.includes(',-12.5,'));
  assert.ok(csv.includes('POINT (-122.65 45.5)'));
  assert.equal(geo.csvCell('=1+1'), "'=1+1");
  assert.equal(geo.csvCell('normal'), 'normal');
  assert.ok(csv.startsWith('feature_id,geometry_type,'));
});

test('TerraScope recipes validate all templates and reject unsafe, forward or executable definitions', () => {
  assert.equal(RECIPE_SCHEMA, 'wasmtastic.terrascope-recipe/v0.1');
  assert.equal(RECIPE_VERSION, '1.0.0');
  assert.deepEqual(Object.keys(OPS).sort(), ['aggregate', 'buffer', 'classify-points', 'filter', 'intersection', 'nearest', 'spatial-join', 'union']);
  assert.ok(FILTER_OPERATORS.includes('contains') && FILTER_OPERATORS.includes('exists'));
  const templates = recipeTemplates();
  assert.equal(templates.length, 4);
  for (const t of templates) {
    const res = parseRecipe(t);
    assert.equal(res.ok, true, `${t.id}: ${res.errors.join(' ')}`);
    assert.equal(res.recipe.steps.length, 2);
    assert.ok(recipeSummary(res.recipe).steps.includes('→'));
    assert.deepEqual(recipeExport(res.recipe), res.recipe);
    const exported = JSON.stringify(res.recipe);
    assert.equal(/coordinates|properties|address|feature/i.test(exported), false, `${t.id} exports declarative operations only`);
    assert.equal(/eval\(|function|=>|javascript/i.test(exported), false, `${t.id} contains no code`);
  }
  const base = defaultValueRecipe();
  assert.equal(base.id, 'service-territory-coverage');
  assert.equal(parseRecipe(base).ok, true);
  assert.equal(validateRecipeReferences(makeRecipe(base), { points: 'p1', zones: 'z1' }).ok, true);
  const refMissing = validateRecipeReferences(makeRecipe(base), { points: 'p1' });
  assert.equal(refMissing.ok, false);
  assert.ok(refMissing.errors.some((e) => /zones/.test(e)));
  assert.equal(slugifyRecipeId('Spatial Coverage!'), 'spatial-coverage');

  const bad = [
    { ...base, schema: 'evil/v1' },
    { ...base, extra: 'nope' },
    { ...base, steps: [{ id: 'c', op: 'classify-points', params: { points: 'input:points', zones: 'input:zones', code: 'alert(1)' } }] },
    { ...base, steps: [{ id: 'c', op: 'classify-points', params: { points: 'input:points', zones: 'input:zones', script: 'x' } }] },
    { ...base, steps: [{ id: 'c', op: 'classify-points', params: { points: 'input:zones', zones: 'input:points' } }] },
    { ...base, steps: [{ id: 'c', op: 'classify-points', params: { points: 'c', zones: 'input:zones' } }] },
    { ...base, steps: [{ id: 'c', op: 'union', params: { layer: 'input:points' } }] },
    { ...base, steps: [{ id: 'b', op: 'buffer', params: { input: 'input:points', radiusMeters: 99999999 } }] },
    { ...base, steps: [{ id: 'b', op: 'buffer', params: { input: 'input:points', radiusMeters: 10, segments: 99 } }] },
    { ...base, steps: [{ id: 'f', op: 'filter', params: { layerRef: 'input:points', bbox: [-122, 50, -121, 45] } }] },
    { ...base, steps: [{ id: 'f', op: 'filter', params: { layerRef: 'input:points', attribute: { field: 'name', operator: 'regex', value: '.*' } } }] },
    { ...base, inputs: Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, label: `P${i}`, geometry: 'Point', required: true })) },
    { ...base, steps: Array.from({ length: 11 }, (_, i) => ({ id: `f${i}`, op: 'filter', params: { layerRef: 'input:points', attribute: { field: 'a', operator: 'exists' } } })) },
  ];
  for (const candidate of bad) assert.equal(parseRecipe(candidate).ok, false, `should reject ${JSON.stringify(candidate).slice(0, 120)}`);
  for (const op of ['spatial-join', 'buffer', 'nearest', 'intersection', 'union', 'aggregate', 'filter']) {
    assert.ok(OPS[op].label.length > 4);
  }
});

test('TerraScope manifest, pinned spatial extension and license audit are complete', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'experiments', 'terrascope', 'experiment.manifest.json'), 'utf8'));
  assert.equal(manifest.slug, 'terrascope');
  assert.equal(manifest.catalogNo, 'WT-008');
  assert.equal(manifest.path, '/experiments/terrascope/');
  assert.equal(manifest.capabilities.wasm, true);
  assert.equal(manifest.privacy.aiAuthoringOptional, true);
  assert.equal(manifest.privacy.externalMapTiles, false);
  assert.match(manifest.sideA, /DuckDB Spatial/i);
  assert.match(manifest.sideB, /BYOK|OpenRouter/i);

  const gzPath = path.join(ROOT, 'vendor', 'duckdb-extensions', 'spatial.duckdb_extension.wasm.gz');
  assert.ok(fs.existsSync(gzPath));
  const gz = fs.readFileSync(gzPath);
  const raw = zlib.gunzipSync(gz);
  assert.equal(raw.byteLength, 22808679);
  assert.ok(raw.byteLength < 25 * 1024 * 1024, 'raw extension must be below Cloudflare 25 MiB per-asset limit');
  assert.equal(sha256(raw), '1d5f88e12cba094f1f75ec35aa75429fe0bf431f759b36358af0615b6836103d');
  assert.ok(gz.byteLength < 25 * 1024 * 1024, 'compressed vendor archive below 25 MiB');
  assert.equal(gz.byteLength, 6251306);
  for (const file of ['duckdb-spatial-LICENSE.txt', 'geos-COPYING.txt', 'gdal-LICENSE.txt', 'proj-COPYING.txt', 'expat-COPYING.txt', 'openssl-LICENSE.txt']) {
    const abs = path.join(ROOT, 'third_party', 'licenses', file);
    assert.ok(fs.existsSync(abs), `license ${file} exists`);
    assert.ok(fs.statSync(abs).size > 200, `license ${file} has content`);
  }
  // Ingestion worker exists and imports only local pure helpers.
  const ingestWorker = fs.readFileSync(path.join(ROOT, 'experiments', 'terrascope', 'src', 'ingest-worker.js'), 'utf8');
  assert.ok(ingestWorker.includes('async function parseFile'));
  assert.ok(ingestWorker.includes('parseGeoJsonFeatures') && ingestWorker.includes('parseCsvLayer'));
  const sandbox = fs.readFileSync(path.join(ROOT, 'experiments', 'terrascope', 'src', 'duckdb-sandbox-worker.js'), 'utf8');
  assert.ok(sandbox.includes('spatial.duckdb_extension.wasm'));
  assert.ok(sandbox.includes('external network access'));
  assert.equal(sandbox.includes('http://'), false);
  assert.equal(sandbox.includes('https://'), false);
});
