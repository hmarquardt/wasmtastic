/**
 * WT-008 TerraScope — isolated ingestion/validation worker.
 * Parses GeoJSON, CSV (lat/lon or WKT), WKT text and KML into normalized WGS84
 * feature collections; enforces size/feature/property bounds; reports invalid
 * geometries and CRS mismatches without silently treating projected meters as
 * degrees. Shapefile (.shp/.shx/.dbf) ingestion is handled by the separate
 * DuckDB Spatial worker through GDAL ST_Read.
 */
import {
  TERRA_LIMITS,
  inferAttributes,
  parseCsvLayer,
  parseGeoJsonFeatures,
  parseKmlLayer,
  parseWktLayer,
  summarizeFeatures,
} from './geo.js';

function baseName(name) {
  return String(name || 'layer').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').slice(0, 80) || 'layer';
}

function detectFormat(name, mime, textHint) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (ext === 'geojson' || ext === 'json') return 'geojson';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'wkt' || ext === 'txt') return 'wkt';
  if (ext === 'kml') return 'kml';
  const t = String(textHint || '').trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return 'geojson';
  if (t.includes('<kml')) return 'kml';
  if (/^(?:SRID=\d+;\s*)?(?:MULTI)?(?:POINT|LINESTRING|POLYGON)/i.test(t)) return 'wkt';
  return 'csv';
}

async function parseFile(msg) {
  const bytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes || []);
  if (bytes.byteLength === 0) throw new Error('File is empty.');
  if (bytes.byteLength > TERRA_LIMITS.maxFileBytes) throw new Error(`File exceeds 20 MiB ingestion limit (${bytes.byteLength} bytes).`);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const format = msg.format || detectFormat(msg.name, msg.mime, text.slice(0, 200));
  let parsed;
  let warnings = [];
  if (format === 'geojson') {
    let obj;
    try { obj = JSON.parse(text); } catch (err) { throw new Error(`Invalid GeoJSON JSON: ${err.message || err}`); }
    parsed = parseGeoJsonFeatures(obj);
    if (parsed.originalCrs === 'EPSG:3857') warnings.push('CRS EPSG:3857 Web Mercator coordinates were explicitly reprojected to WGS84 lon/lat.');
  } else if (format === 'csv') {
    parsed = parseCsvLayer(text);
    if (parsed.wktKey && !parsed.latKey) warnings.push('Geometry read from WKT column.');
  } else if (format === 'wkt') {
    parsed = parseWktLayer(text);
  } else if (format === 'kml') {
    parsed = parseKmlLayer(text);
  } else {
    throw new Error(`Unsupported format "${format}" in ingestion worker (use GeoJSON, CSV, WKT, KML or upload Shapefile .shp/.shx/.dbf together).`);
  }
  const summary = summarizeFeatures(parsed.features);
  if (summary.invalidCount > 0) warnings.push(`${summary.invalidCount} feature(s) have invalid/missing geometry and are excluded from spatial analysis.`);
  if (summary.invalidCount === summary.featureCount) warnings.push('No valid geometries were found in this layer.');
  return {
    layer: {
      id: msg.layerId || `layer-${Date.now().toString(36)}`,
      name: msg.layerName || baseName(msg.name),
      sourceName: String(msg.name || 'dataset').slice(0, 120),
      format,
      crs: parsed.crs || 'EPSG:4326',
      features: parsed.features,
      summary,
      attributes: inferAttributes(parsed.features),
      warnings,
      sourceBytes: bytes.byteLength,
    },
  };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'parse') {
      const result = await parseFile(msg);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown ingest message: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err && err.message ? err.message : String(err) });
  }
};
