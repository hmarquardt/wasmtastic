/**
 * Flow Foundry narrow TerraScope (WT-008) adapters:
 * - synthetic spatial packet input (same-origin demo fixtures)
 * - deterministic DuckDB Spatial point-in-classification through the
 *   TerraScope sandboxed worker + SHA-256-verified spatial extension.
 * No workflow data egress, no arbitrary SQL, no geometry uploads.
 */
import { TerraScopeEngine } from '../../../terrascope/src/spatial-engine.js';
import { parseCsvLayer, parseGeoJsonFeatures } from '../../../terrascope/src/geo.js';
import { FlowRunError } from '../engine.js';

const DEMO_BASE = '/experiments/terrascope/demo/';
const SPATIAL_DATASETS = Object.freeze({
  'service-territory': {
    label: 'Synthetic service territory coverage (4 territories + 26 customers)',
    zonesFile: 'territories.geojson',
    pointsFile: 'customers.csv',
    valueField: 'monthly_value',
    labelField: 'zone_name',
  },
  'delivery-demand': {
    label: 'Synthetic delivery-zone demand (4 zones + 26 orders)',
    zonesFile: 'territories.geojson',
    pointsFile: 'orders.csv',
    valueField: 'order_value',
    labelField: 'zone_name',
  },
});

function fetchText(ctx, relPath) {
  const fetchFn = typeof ctx.fetch === 'function' ? ctx.fetch : fetch;
  return fetchFn(`${DEMO_BASE}${relPath}`, { credentials: 'same-origin' }).then(async (res) => {
    if (!res.ok) throw new FlowRunError(`Could not load synthetic TerraScope fixture ${relPath} (HTTP ${res.status}).`, 'FIXTURE_LOAD', ctx.node.id);
    return res.text();
  });
}

export async function runSpatialInput(ctx) {
  const datasetId = String(ctx.params.dataset || 'service-territory');
  const meta = SPATIAL_DATASETS[datasetId];
  if (!meta) throw new FlowRunError(`Unknown synthetic spatial dataset "${datasetId}".`, 'INVALID_PARAMS', ctx.node.id);
  const zonesText = await fetchText(ctx, `${datasetId}/${meta.zonesFile}`);
  const pointsText = await fetchText(ctx, `${datasetId}/${meta.pointsFile}`);
  let zones;
  let points;
  try {
    zones = parseGeoJsonFeatures(JSON.parse(zonesText));
    points = parseCsvLayer(pointsText);
  } catch (err) {
    throw new FlowRunError(`Synthetic spatial fixture parse failed: ${err instanceof Error ? err.message : String(err)}`, 'FIXTURE_PARSE', ctx.node.id);
  }
  const components = [zones, points].filter(Boolean);
  for (const c of components) {
    if (Array.isArray(c.errors) && c.errors.length) {
      throw new FlowRunError(`Synthetic spatial fixture validation failed: ${c.errors.slice(0, 3).join(' ')}`, 'FIXTURE_INVALID', ctx.node.id);
    }
  }
  const zonesFeatures = zones.features || [];
  const pointsFeatures = points.features || [];
  if (!zonesFeatures.length || !pointsFeatures.length) {
    throw new FlowRunError('Synthetic spatial fixture returned an empty layer.', 'FIXTURE_EMPTY', ctx.node.id);
  }
  if (pointsFeatures.length > 12000) throw new FlowRunError(`Spatial packet has ${pointsFeatures.length} points; max is 12000.`, 'INPUT_LIMIT', ctx.node.id);
  const dataset = {
    schema: 'wasmtastic.terrascope-spatial-dataset/v0.1',
    datasetId,
    label: meta.label,
    synthetic: true,
    crs: 'EPSG:4326',
    valueField: meta.valueField,
    labelField: meta.labelField,
    layers: {
      zones: { name: datasetId === 'delivery-demand' ? 'zones' : 'territories', format: 'geojson', features: zonesFeatures },
      points: { name: datasetId === 'delivery-demand' ? 'orders' : 'customers', format: 'csv', features: pointsFeatures },
    },
    counts: { zones: zonesFeatures.length, points: pointsFeatures.length },
    note: 'Synthetic demonstration locations only; never embedded in portable workflow JSON.',
  };
  return {
    outputs: { dataset },
    telemetry: {
      datasetId,
      points: pointsFeatures.length,
      zones: zonesFeatures.length,
      dataEgressBytes: 0,
      assetDownloads: [
        { source: 'same-origin', kind: 'fixture', path: `${DEMO_BASE}${datasetId}/${meta.zonesFile}`, bytes: new TextEncoder().encode(zonesText).byteLength, verified: false, note: 'Synthetic zones fixture (same-origin demo asset)' },
        { source: 'same-origin', kind: 'fixture', path: `${DEMO_BASE}${datasetId}/${meta.pointsFile}`, bytes: new TextEncoder().encode(pointsText).byteLength, verified: false, note: 'Synthetic points fixture (same-origin demo asset)' },
      ],
    },
  };
}

function asFiniteNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export async function runClassifyPoints(ctx) {
  const dataset = ctx.inputs.dataset;
  if (!dataset || !dataset.layers?.points?.features || !dataset.layers?.zones?.features) {
    throw new FlowRunError('TerraScope classify requires a spatial-dataset input with points and zones layers.', 'INVALID_INPUT', ctx.node.id);
  }
  const points = dataset.layers.points;
  const zones = dataset.layers.zones;
  if (points.features.length > 12000) throw new FlowRunError(`Classification input has ${points.features.length} points; max is 12000.`, 'INPUT_LIMIT', ctx.node.id);
  const valueField = String(ctx.params.valueField || dataset.valueField || 'monthly_value');
  const labelField = String(ctx.params.labelField || dataset.labelField || 'zone_name');
  const engine = new TerraScopeEngine();
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    engine.close().catch(() => {});
  };
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();
  try {
    let init;
    try {
      if (aborted) throw new FlowRunError('Spatial classification cancelled.', 'CANCELLED', ctx.node.id);
      init = await engine.init();
      if (aborted) throw new FlowRunError('Spatial classification cancelled.', 'CANCELLED', ctx.node.id);
      const res = await engine.classifyPoints(points, zones, { valueField, labelField });
      if (aborted) throw new FlowRunError('Spatial classification cancelled.', 'CANCELLED', ctx.node.id);
      const rows = res.resultLayer.features.map((f) => ({
        feature_id: String(f.id),
        zone_id: String(f.properties?.zone_id || ''),
        zone_name: String(f.properties?.zone_name || 'Unmatched'),
        match_status: String(f.properties?.match_status || 'unmatched'),
        overlap_count: Number(f.properties?.overlap_count ?? 0),
        metric_value: asFiniteNumber(f.properties?.[valueField]),
      }));
      if (rows.length > 12000) throw new FlowRunError(`Classification produced ${rows.length} rows; max is 12000.`, 'OUTPUT_LIMIT', ctx.node.id);
      const summary = res.summary;
      const table = {
        schema: 'wasmtastic.flow-analysis-table/v0.1',
        kind: 'spatial-classification',
        title: String(ctx.params.outputName || 'spatial-classification'),
        datasetId: dataset.datasetId || null,
        valueField,
        labelField,
        columns: [
          { name: 'feature_id', type: 'VARCHAR' },
          { name: 'zone_id', type: 'VARCHAR' },
          { name: 'zone_name', type: 'VARCHAR' },
          { name: 'match_status', type: 'VARCHAR' },
          { name: 'overlap_count', type: 'INTEGER' },
          { name: 'metric_value', type: 'DOUBLE' },
        ],
        rows,
        rowCount: rows.length,
        sourceRowCount: points.features.length,
        summary: {
          matchedCount: summary.matchedCount,
          unmatchedCount: summary.unmatchedCount,
          unmatchedIds: summary.unmatchedIds,
          overlaps: summary.overlaps,
          zoneTotals: summary.zoneTotals,
          totalValueMatched: summary.matchedValue,
          totalValueUnmatched: summary.unmatchedValue,
        },
        engine: {
          name: 'TerraScope DuckDB Spatial',
          duckdbVersion: init.duckdbVersion,
          spatialExtensionVersion: init.engine?.spatialExtensionVersion || 'v1.1.1 (wasm_eh)',
          verifiedSpatialSha256: init.verifiedSpatialSha256,
          initMs: init.initMs,
          queryMs: summary.queryMs,
        },
      };
      return {
        outputs: { table },
        telemetry: {
          duckdbVersion: init.duckdbVersion,
          spatialExtensionSha256: init.verifiedSpatialSha256,
          initMs: Number(init.initMs),
          queryMs: Number(summary.queryMs || 0),
          rows: rows.length,
          matchedCount: summary.matchedCount,
          unmatchedCount: summary.unmatchedCount,
          unmatchedIds: summary.unmatchedIds,
          zoneTotals: summary.zoneTotals,
          dataEgressBytes: 0,
          assetDownloads: (init.assets || []).map((a) => ({
            source: 'same-origin',
            kind: a.role,
            path: a.path,
            bytes: a.bytes,
            verified: Boolean(a.verified),
            note: a.role === 'spatial-extension' ? 'SHA-256 verified at runtime before LOAD spatial' : 'Self-hosted DuckDB-Wasm runtime asset',
          })),
        },
      };
    } catch (err) {
      if (err instanceof FlowRunError) throw err;
      throw new FlowRunError(`TerraScope spatial classification failed: ${err instanceof Error ? err.message : String(err)}`, 'SPATIAL_ENGINE', ctx.node.id);
    }
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    try { await engine.close(); } catch { /* ignore cleanup */ }
  }
}

export const TERRASCOPE_RUNNERS = {
  'wt/flow.spatial-input@1.0.0': runSpatialInput,
  'wt/terrascope.classify-points@1.0.0': runClassifyPoints,
};
