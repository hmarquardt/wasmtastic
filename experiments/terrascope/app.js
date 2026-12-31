import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  createWorkerSupervisor,
  downloadBlob,
  downloadTextFile,
  exportJsonFile,
  parseJsonText,
  readFileText,
  setupOnboarding,
  waitForCondition,
} from '/assets/lib/workbench-kit/index.js';
import * as geo from './src/geo.js';
import { TerraScopeEngine } from './src/spatial-engine.js';
import {
  RECIPE_SCHEMA,
  RECIPE_VERSION,
  TERRA_ENGINE_VERSION,
  OPS,
  recipeTemplates,
  parseRecipe,
  defaultValueRecipe,
  slugifyRecipeId,
  validateRecipeReferences,
  recipeSummary,
  FILTER_OPERATORS,
} from './src/recipe.js';

defineWtAiConfig();

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
};
const fmtMs = (n) => (n == null || !Number.isFinite(n) ? '—' : n < 10 ? `${n.toFixed(2)} ms` : `${Math.round(n)} ms`);
const fmtKm = (m) => (m == null || !Number.isFinite(m) ? '—' : m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`);
const fmtNum = (n, d = 2) => (n == null || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d }));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'layer';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEMO_BASE = '/experiments/terrascope/demo/';
const FIXTURES = {
  'service-territory': {
    label: 'Synthetic service territory coverage',
    notice: 'Fictional service territories and customers; coordinates, names and values are synthetic test data.',
    files: ['territories.geojson', 'customers.csv'],
    groundTruth: 'service-territory/ground_truth.json',
    recipeId: 'service-territory-coverage',
    scenarioOperation: 'classify-points',
  },
  'delivery-demand': {
    label: 'Synthetic delivery-zone demand',
    notice: 'Fictional delivery orders and zones; synthetic test data only.',
    files: ['territories.geojson', 'orders.csv'],
    groundTruth: 'delivery-demand/ground_truth.json',
    recipeId: 'delivery-zone-demand',
    scenarioOperation: 'classify-points',
  },
  'wildlife-habitat': {
    label: 'Synthetic wildlife observations by habitat',
    notice: 'Synthetic species names and invented observations for a scientific-computing demonstration — not ecological findings.',
    files: ['habitats.geojson', 'observations.csv'],
    groundTruth: 'wildlife-habitat/ground_truth.json',
    recipeId: 'wildlife-habitat-summary',
    scenarioOperation: 'classify-points',
  },
  'waterway-proximity': {
    label: 'Synthetic observations near waterways',
    notice: 'Synthetic streams and observations; local approximate distances only.',
    files: ['waterways.geojson', 'observations.csv'],
    groundTruth: 'waterway-proximity/ground_truth.json',
    recipeId: 'waterway-proximity',
    scenarioOperation: 'nearest',
  },
  'service-territory-fresh': {
    label: 'Synthetic fresh territory replay packet',
    notice: 'Fresh synthetic territories and customers for portable-recipe replay testing.',
    files: ['territories.geojson', 'customers.csv'],
    groundTruth: 'service-territory-fresh/ground_truth.json',
    recipeId: 'service-territory-coverage',
    scenarioOperation: 'classify-points',
  },
};

const LAYER_COLORS = ['#1e5b52', '#a95335', '#2b6287', '#7a4a80', '#94722c', '#3d7a70', '#8a4f34', '#4b5d86', '#6f7a33', '#9b4f66'];
const CATEGORY_COLORS = ['#1f5b52', '#a95335', '#2e5f86', '#8a7130', '#6d4d7c', '#3b7770', '#8a4b2f', '#5d6f3b', '#7a4a80', '#b07a2c'];

function hexToRgba(hex, alpha) {
  const h = String(hex || '#1e5b52').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
  return `rgba(${Number.isFinite(r) ? r : 30}, ${Number.isFinite(g) ? g : 90}, ${Number.isFinite(b) ? b : 80}, ${alpha})`;
}
function interpHex(a, b, t) {
  const pa = hexToRgba(a, 1).match(/\d+/g).map(Number);
  const pb = hexToRgba(b, 1).match(/\d+/g).map(Number);
  const tt = clamp(t, 0, 1);
  const c = pa.slice(0, 3).map((v, i) => Math.round(v + (pb[i] - v) * tt));
  return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
function rampColor(t) {
  const tt = clamp(t, 0, 1);
  return tt < 0.5 ? interpHex('#1f5f6e', '#b47b2b', tt * 2) : interpHex('#b47b2b', '#9c3b2b', (tt - 0.5) * 2);
}

const state = {
  engine: null,
  engineReady: false,
  enginePromise: null,
  engineInfo: null,
  engineManifest: null,
  ingest: createWorkerSupervisor({ url: '/experiments/terrascope/src/ingest-worker.js', workerOptions: { type: 'module' }, name: 'terrascope-ingest' }),
  scenarioLoading: false,
  layers: [],
  nextLayerSeq: 1,
  activeLayerId: null,
  selected: null,
  groundTruth: null,
  activeFixtureId: null,
  view: { centerLon: -122.68, centerLat: 45.46, scale: 1150 },
  dims: { w: 900, h: 560, dpr: 1 },
  ui: {
    tool: 'pan',
    measurement: [],
    measurementResult: null,
    drag: null,
    suppressClick: false,
    lastHover: null,
    rendering: { lastDrawMs: 0, frames: 0, clusters: 0, clusterList: [], heatMax: 0 },
  },
  op: 'classify-points',
  opDrafts: {},
  analysis: { running: false, cancelRequested: false, result: null, outcomes: [], history: [] },
  recipe: parseRecipe(defaultValueRecipe()).recipe,
  recipeTemplateId: 'service-territory-coverage',
  recipeMapping: {},
  recipeRunning: false,
  recipeCancel: false,
  recipeOutcomes: [],
  recipeResults: [],
  benchmark: null,
  benchmarkRunning: false,
  aiMeta: null,
  aiReview: null,
};
state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, state.aiMeta?.model || null) });

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-warn', kind === 'warn');
}
function setEngineStatus(text, kind = '') { setStatus($('ts-engine-status'), text, kind); }
function setEngineBadge(text, kind = '') {
  const el = $('ts-engine-badge');
  if (!el) return;
  el.textContent = text;
  el.className = `ts-badge mono ${kind}`;
}
function layerById(id) { return state.layers.find((l) => l.id === id) || null; }
function activeLayer() { return layerById(state.activeLayerId) || state.layers[state.layers.length - 1] || null; }

function addLayer(rawLayer, extras = {}) {
  const summary = rawLayer.summary || geo.summarizeFeatures(rawLayer.features || []);
  const attributes = rawLayer.attributes || geo.inferAttributes(rawLayer.features || []);
  const baseName = rawLayer.name || extras.name || 'layer';
  const id = `${slug(baseName)}-${state.nextLayerSeq++}`;
  const layer = {
    id,
    name: rawLayer.name || extras.name || id,
    sourceName: rawLayer.sourceName || rawLayer.name || id,
    format: rawLayer.format || extras.format || 'layer',
    crs: rawLayer.crs || 'EPSG:4326',
    features: rawLayer.features || [],
    summary,
    attributes,
    warnings: rawLayer.warnings || [],
    sourceBytes: rawLayer.sourceBytes || 0,
    color: extras.color || LAYER_COLORS[(state.layers.length) % LAYER_COLORS.length],
    visible: true,
    colorField: '',
    renderMode: 'normal',
    ...extras,
    summary,
    resultSummary: extras.summary || null,
    result: Boolean(extras.result),
    stepId: extras.stepId || null,
    op: extras.op || null,
  };
  layer.color = extras.color || LAYER_COLORS[(state.layers.length) % LAYER_COLORS.length];
  state.layers.push(layer);
  return layer;
}

function clearLayers({ silent = false } = {}) {
  state.layers = [];
  state.nextLayerSeq = 1;
  state.activeLayerId = null;
  state.selected = null;
  state.groundTruth = null;
  state.activeFixtureId = null;
  state.analysis.result = null;
  state.analysis.outcomes = [];
  state.analysis.history = [];
  state.recipeOutcomes = [];
  state.recipeResults = [];
  state.opDrafts = {};
  state.ui.clusters = 0;
  state.ui.measurement = [];
  state.ui.measurementResult = null;
  if (!silent) {
    renderAll();
    setStatus($('ts-ingest-status'), 'Layers cleared.', '');
    updateGroundTruthPanel();
  }
}

/* ---------------- Layout metrics for TSV output ---------------- */
function tsvRows(rows) { return rows.map((r) => r.map((v) => String(v ?? '')).join('\t')).join('\n'); }
void tsvRows;

/* ---------------- Engine lifecycle ---------------- */

async function ensureEngine(onProgress) {
  if (state.engineReady && state.engine && !state.engine.closed) return state.engineInfo;
  if (state.enginePromise) return state.enginePromise;
  state.enginePromise = (async () => {
    if (!state.engine || state.engine.closed) state.engine = new TerraScopeEngine();
    setEngineBadge('initializing…', 'is-warn');
    const info = await state.engine.init((msg) => {
      setStatus($('ts-analysis-status'), `Initializing DuckDB Spatial: ${msg}`, '');
      onProgress?.(msg);
    });
    state.engineReady = true;
    state.engineInfo = info;
    state.enginePromise = null;
    renderEngineInfo();
    setEngineBadge(`ready · ${info.duckdbVersion}`, 'is-ok');
    setEngineStatus(`DuckDB Spatial ready: DuckDB ${info.duckdbVersion}, spatial extension verified (${info.verifiedSpatialSha256.slice(0, 17)}…), init ${fmtMs(info.initMs)}.`, 'ok');
    return info;
  })().catch((err) => {
    state.enginePromise = null;
    state.engineReady = false;
    setEngineBadge('engine error', 'is-error');
    throw err;
  });
  return state.enginePromise;
}

async function cancelActiveEngine() {
  state.analysis.cancelRequested = true;
  const old = state.engine;
  state.engine = null;
  state.engineReady = false;
  state.engineInfo = null;
  state.enginePromise = null;
  setEngineBadge('lazy · cancelled', 'is-warn');
  try { await old?.close(); } catch { /* ignore */ }
}

/* ---------------- Map projection & rendering ---------------- */

const canvas = $('ts-map');
const ctx2d = canvas.getContext('2d');

function resizeCanvas() {
  const frame = $('ts-map-frame');
  const rect = frame.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect.width));
  const h = Math.max(280, Math.round(rect.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  state.dims = { w, h, dpr };
  drawMap();
}

function project(lon, lat) {
  const { w, h } = state.dims;
  const cosLat = Math.max(0.05, Math.cos((state.view.centerLat * Math.PI) / 180));
  return {
    x: w / 2 + (lon - state.view.centerLon) * cosLat * state.view.scale,
    y: h / 2 - (lat - state.view.centerLat) * state.view.scale,
  };
}
function unproject(x, y) {
  const { w, h } = state.dims;
  const cosLat = Math.max(0.05, Math.cos((state.view.centerLat * Math.PI) / 180));
  return {
    lon: state.view.centerLon + (x - w / 2) / (state.view.scale * cosLat),
    lat: state.view.centerLat - (y - h / 2) / state.view.scale,
  };
}
function clampView() {
  state.view.centerLat = clamp(state.view.centerLat, -85, 85);
  state.view.centerLon = clamp(state.view.centerLon, -180, 180);
  state.view.scale = clamp(state.view.scale, 0.05, 2500000);
}
function fitLayers(layerList = null) {
  const layers = (layerList || state.layers).filter((l) => l.visible !== false);
  let bounds = null;
  for (const l of layers) {
    const b = l.summary?.bounds;
    if (!b) continue;
    if (!bounds) bounds = [...b];
    else { bounds[0] = Math.min(bounds[0], b[0]); bounds[1] = Math.min(bounds[1], b[1]); bounds[2] = Math.max(bounds[2], b[2]); bounds[3] = Math.max(bounds[3], b[3]); }
  }
  if (!bounds) return;
  const { w, h } = state.dims;
  const dx = Math.max(1e-5, bounds[2] - bounds[0]);
  const dy = Math.max(1e-5, bounds[3] - bounds[1]);
  const centerLon = (bounds[0] + bounds[2]) / 2;
  const centerLat = (bounds[1] + bounds[3]) / 2;
  const cosLat = Math.max(0.05, Math.cos((centerLat * Math.PI) / 180));
  const pad = 56;
  const scale = Math.min((w - pad * 2) / (dx * cosLat), (h - pad * 2) / dy);
  state.view = { centerLon, centerLat, scale: clamp(scale, 0.05, 2500000) };
  drawMap();
}
function zoomMap(factor, anchor = null) {
  const { w, h } = state.dims;
  const ax = anchor ? anchor.x : w / 2;
  const ay = anchor ? anchor.y : h / 2;
  const before = unproject(ax, ay);
  state.view.scale = clamp(state.view.scale * factor, 0.05, 2500000);
  const after = unproject(ax, ay);
  state.view.centerLon += before.lon - after.lon;
  state.view.centerLat += before.lat - after.lat;
  clampView();
  drawMap();
}

function colorInfoForLayer(layer) {
  if (!layer.colorField) return null;
  const vals = [];
  for (const f of layer.features) {
    if (f.invalid || !f.geometry) continue;
    const v = f.properties?.[layer.colorField];
    if (v !== null && v !== undefined && v !== '') vals.push(v);
  }
  if (!vals.length) return null;
  const nums = vals.map((v) => (typeof v === 'number' ? v : Number(v)));
  const allNumeric = nums.every((n) => Number.isFinite(n));
  if (allNumeric) return { field: layer.colorField, numeric: true, min: Math.min(...nums), max: Math.max(...nums) };
  const cats = Array.from(new Set(vals.map(String))).sort();
  return { field: layer.colorField, numeric: false, cats: cats.slice(0, 12) };
}
function featureColor(layer, feature, info) {
  if (!info) return layer.color;
  const raw = feature.properties?.[layer.colorField];
  if (raw === null || raw === undefined || raw === '') return '#8b8170';
  if (info.numeric) {
    const v = Number(raw);
    if (!Number.isFinite(v)) return '#8b8170';
    const t = info.max === info.min ? 0.5 : (v - info.min) / (info.max - info.min);
    return rampColor(t);
  }
  const idx = info.cats.indexOf(String(raw));
  return CATEGORY_COLORS[(idx >= 0 ? idx : 0) % CATEGORY_COLORS.length];
}
function geometryFamilyOf(geom) {
  if (!geom) return 'None';
  if (geom.type === 'Point' || geom.type === 'MultiPoint') return 'Point';
  if (geom.type === 'LineString' || geom.type === 'MultiLineString') return 'Line';
  return 'Polygon';
}
function pathGeometry(ctx, geom, projectFn, close = true) {
  const ringPath = (ring) => {
    if (!ring.length) return;
    const p0 = projectFn(ring[0][0], ring[0][1]);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < ring.length; i += 1) { const p = projectFn(ring[i][0], ring[i][1]); ctx.lineTo(p.x, p.y); }
    if (close) ctx.closePath();
  };
  const linePath = (line) => line.forEach((c, i) => { const p = projectFn(c[0], c[1]); if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
  if (geom.type === 'Point') { const p = projectFn(geom.coordinates[0], geom.coordinates[1]); ctx.moveTo(p.x + 0.01, p.y); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); return; }
  if (geom.type === 'MultiPoint') { geom.coordinates.forEach((c) => { const p = projectFn(c[0], c[1]); ctx.moveTo(p.x + 0.01, p.y); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); }); return; }
  if (geom.type === 'LineString') { linePath(geom.coordinates); return; }
  if (geom.type === 'MultiLineString') { geom.coordinates.forEach(linePath); return; }
  if (geom.type === 'Polygon') { geom.coordinates.forEach(ringPath); return; }
  if (geom.type === 'MultiPolygon') { geom.coordinates.forEach((poly) => poly.forEach(ringPath)); }
}

function niceStep(target) {
  const steps = [45, 20, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001, 0.0005, 0.0002, 0.0001];
  for (const s of steps) if (s <= target) return s;
  return steps[steps.length - 1];
}
function formatLon(v) {
  const x = ((v + 180) % 360 + 360) % 360 - 180;
  return `${Math.abs(x).toFixed(Math.abs(x) < 0.1 ? 3 : 2)}°${x >= 0 ? 'E' : 'W'}`;
}
function formatLat(v) { return `${Math.abs(v).toFixed(Math.abs(v) < 0.1 ? 3 : 2)}°${v >= 0 ? 'N' : 'S'}`; }

function drawMap() {
  const t0 = performance.now();
  const { w, h, dpr } = state.dims;
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, w, h);
  // Cartographic paper with subtle survey ruling.
  ctx2d.fillStyle = '#f5eedf';
  ctx2d.fillRect(0, 0, w, h);
  ctx2d.strokeStyle = 'rgba(138,125,102,0.12)';
  ctx2d.lineWidth = 1;
  for (let y = 24; y < h; y += 34) { ctx2d.beginPath(); ctx2d.moveTo(0, y); ctx2d.lineTo(w, y); ctx2d.stroke(); }
  // Graticule.
  const tl = unproject(0, 0), br = unproject(w, h);
  const west = tl.lon, east = br.lon, north = tl.lat, south = br.lat;
  const step = niceStep(96 / Math.max(0.001, state.view.scale));
  ctx2d.strokeStyle = 'rgba(32, 75, 88, 0.20)';
  ctx2d.fillStyle = '#4b5b56';
  ctx2d.font = '10px "Space Mono", monospace';
  ctx2d.lineWidth = 1;
  const lonStart = Math.ceil(west / step) * step;
  let lon = lonStart; let guard = 0;
  const lonLabels = [];
  while (lon <= east && guard < 80) {
    const p = project(lon, state.view.centerLat);
    ctx2d.beginPath(); ctx2d.moveTo(p.x, 0); ctx2d.lineTo(p.x, h); ctx2d.stroke();
    lonLabels.push({ x: p.x, label: formatLon(lon) });
    lon += step; guard += 1;
  }
  const latStart = Math.ceil(south / step) * step;
  let lat = latStart; guard = 0;
  const latLabels = [];
  while (lat <= north && guard < 80) {
    const p = project(state.view.centerLon, lat);
    ctx2d.beginPath(); ctx2d.moveTo(0, p.y); ctx2d.lineTo(w, p.y); ctx2d.stroke();
    latLabels.push({ y: p.y, label: formatLat(lat) });
    lat += step; guard += 1;
  }
  // Edge-degree labels (neatline ticks).
  ctx2d.fillStyle = '#465650';
  for (const lb of lonLabels) { ctx2d.fillText(lb.label, lb.x + 3, 12); }
  for (const lb of latLabels) { ctx2d.fillText(lb.label, 4, lb.y - 3); }
  ctx2d.strokeStyle = 'rgba(31,59,49,0.55)';
  ctx2d.lineWidth = 1.2;
  ctx2d.strokeRect(0.5, 0.5, w - 1, h - 1);

  const INF = 1e9;
  let clusterCount = 0;
  state.ui.rendering.clusterList = [];
  let heatMax = 0;

  for (const layer of state.layers) {
    if (!layer.visible) continue;
    const info = colorInfoForLayer(layer);
    const visible = layer.features.filter((f) => f.geometry && !f.invalid);
    if (layer.summary?.geometryFamily === 'Point' || visible.every((f) => geometryFamilyOf(f.geometry) === 'Point')) {
      if (visible.length && visible.every((f) => geometryFamilyOf(f.geometry) === 'Point')) {
        if (layer.renderMode === 'heatmap') {
          const CELL = 18;
          const cells = new Map();
          for (const f of visible) {
            const c = f.geometry.type === 'Point' ? f.geometry.coordinates : f.geometry.coordinates[0];
            const p = project(c[0], c[1]);
            if (p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) continue;
            const key = `${Math.floor(p.x / CELL)}:${Math.floor(p.y / CELL)}`;
            let cell = cells.get(key);
            if (!cell) { cell = { count: 0, sx: 0, sy: 0 }; cells.set(key, cell); }
            cell.count += 1; cell.sx += p.x; cell.sy += p.y;
          }
          heatMax = Math.max(heatMax, ...Array.from(cells.values()).map((c) => c.count), 0);
          for (const cell of cells.values()) {
            const cx = cell.sx / cell.count, cy = cell.sy / cell.count;
            const t = cell.count / Math.max(1, heatMax);
            const col = rampColor(t);
            const rad = 16 + 16 * Math.sqrt(t);
            const grad = ctx2d.createRadialGradient(cx, cy, 1, cx, cy, rad);
            grad.addColorStop(0, hexToRgba(col, 0.34 + 0.48 * t));
            grad.addColorStop(1, hexToRgba(col, 0));
            ctx2d.fillStyle = grad;
            ctx2d.beginPath(); ctx2d.arc(cx, cy, rad, 0, Math.PI * 2); ctx2d.fill();
          }
          continue;
        }
        if (layer.renderMode === 'clusters') {
          const CELL = 64;
          const cells = new Map();
          for (const f of visible) {
            const c = f.geometry.type === 'Point' ? f.geometry.coordinates : f.geometry.coordinates[0];
            const p = project(c[0], c[1]);
            if (p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) continue;
            const key = `${Math.floor(p.x / CELL)}:${Math.floor(p.y / CELL)}`;
            let cell = cells.get(key);
            if (!cell) { cell = { featureIds: [], sx: 0, sy: 0 }; cells.set(key, cell); }
            cell.featureIds.push(f.id); cell.sx += p.x; cell.sy += p.y;
          }
          for (const cell of cells.values()) {
            const n = cell.featureIds.length;
            const cx = cell.sx / n, cy = cell.sy / n;
            if (n > 1) {
              clusterCount += 1;
              const r = 11 + Math.min(15, Math.sqrt(n) * 2.4);
              ctx2d.beginPath(); ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
              ctx2d.fillStyle = hexToRgba(layer.color, 0.88); ctx2d.fill();
              ctx2d.lineWidth = 2; ctx2d.strokeStyle = '#fff9ec'; ctx2d.stroke();
              ctx2d.fillStyle = '#fffaf0'; ctx2d.font = '700 12px "IBM Plex Sans", sans-serif'; ctx2d.textAlign = 'center'; ctx2d.textBaseline = 'middle';
              ctx2d.fillText(String(n), cx, cy + 0.5);
              ctx2d.textAlign = 'left'; ctx2d.textBaseline = 'alphabetic';
              state.ui.rendering.clusterList.push({ layerId: layer.id, cx, cy, r, featureIds: cell.featureIds });
            } else {
              const f = visible.find((x) => x.id === cell.featureIds[0]);
              if (!f) continue;
              const col = featureColor(layer, f, info);
              ctx2d.beginPath(); ctx2d.arc(cx, cy, 4.5, 0, Math.PI * 2);
              ctx2d.fillStyle = col; ctx2d.fill(); ctx2d.lineWidth = 1.2; ctx2d.strokeStyle = '#fffaf0'; ctx2d.stroke();
              if (state.selected && state.selected.layerId === layer.id && state.selected.featureId === f.id) {
                ctx2d.beginPath(); ctx2d.arc(cx, cy, 8.5, 0, Math.PI * 2); ctx2d.lineWidth = 2.5; ctx2d.strokeStyle = '#7c3a22'; ctx2d.stroke();
              }
            }
          }
          continue;
        }
      }
    }
    // Polygons.
    for (const f of visible) {
      if (geometryFamilyOf(f.geometry) !== 'Polygon') continue;
      const col = featureColor(layer, f, info);
      ctx2d.beginPath();
      pathGeometry(ctx2d, f.geometry, project, true);
      ctx2d.fillStyle = hexToRgba(col, info ? 0.34 : 0.2);
      ctx2d.fill('evenodd');
      ctx2d.lineWidth = 1.6; ctx2d.strokeStyle = col; ctx2d.stroke();
    }
    // Lines.
    for (const f of visible) {
      if (geometryFamilyOf(f.geometry) !== 'Line') continue;
      const col = featureColor(layer, f, info);
      ctx2d.beginPath();
      pathGeometry(ctx2d, f.geometry, project, false);
      ctx2d.lineWidth = layer.result ? 2.6 : 2.2; ctx2d.strokeStyle = col; ctx2d.lineJoin = 'round'; ctx2d.lineCap = 'round'; ctx2d.stroke();
      ctx2d.lineWidth = 0.8; ctx2d.strokeStyle = 'rgba(255,250,240,0.55)'; ctx2d.stroke();
    }
    // Points (normal mode).
    if (layer.renderMode === 'normal' || !['heatmap', 'clusters'].includes(layer.renderMode)) {
      for (const f of visible) {
        if (geometryFamilyOf(f.geometry) !== 'Point') continue;
        const col = featureColor(layer, f, info);
        const coords = f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (const c of coords) {
          const p = project(c[0], c[1]);
          if (p.x < -10 || p.y < -10 || p.x > w + 10 || p.y > h + 10) continue;
          ctx2d.beginPath(); ctx2d.arc(p.x, p.y, layer.result ? 4.2 : 3.8, 0, Math.PI * 2);
          ctx2d.fillStyle = col; ctx2d.fill();
          ctx2d.lineWidth = 1.1; ctx2d.strokeStyle = '#fffaf0'; ctx2d.stroke();
          if (state.selected && state.selected.layerId === layer.id && state.selected.featureId === f.id) {
            ctx2d.beginPath(); ctx2d.arc(p.x, p.y, 8, 0, Math.PI * 2);
            ctx2d.lineWidth = 2.5; ctx2d.strokeStyle = '#7c3a22'; ctx2d.stroke();
          }
        }
      }
    }
  }
  // Selected polygon/line highlight.
  if (state.selected) {
    const layer = layerById(state.selected.layerId);
    const f = layer?.features.find((x) => x.id === state.selected.featureId);
    if (layer && layer.visible && f?.geometry && geometryFamilyOf(f.geometry) !== 'Point') {
      ctx2d.beginPath(); pathGeometry(ctx2d, f.geometry, project, true);
      ctx2d.lineWidth = 3.4; ctx2d.strokeStyle = '#7c3a22'; ctx2d.stroke();
    }
  }
  // Measurement overlay.
  const pts = state.ui.measurement || [];
  if (pts.length) {
    ctx2d.save();
    ctx2d.strokeStyle = '#7c3a22'; ctx2d.fillStyle = 'rgba(169, 83, 53, 0.16)'; ctx2d.lineWidth = 2;
    if (state.ui.tool === 'measure-area' && pts.length >= 3) {
      ctx2d.beginPath(); pathGeometry(ctx2d, { type: 'Polygon', coordinates: [pts.concat([pts[0]])] }, project, true); ctx2d.fill(); ctx2d.stroke();
    } else {
      ctx2d.beginPath(); pts.forEach((c, i) => { const p = project(c[0], c[1]); if (i === 0) ctx2d.moveTo(p.x, p.y); else ctx2d.lineTo(p.x, p.y); }); ctx2d.stroke();
    }
    for (const c of pts) { const p = project(c[0], c[1]); ctx2d.beginPath(); ctx2d.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx2d.fillStyle = '#fffaf0'; ctx2d.fill(); ctx2d.strokeStyle = '#7c3a22'; ctx2d.lineWidth = 2; ctx2d.stroke(); }
    ctx2d.restore();
  }
  // Scale bar.
  const mPerPx = 111195.08 / state.view.scale;
  const targetM = mPerPx * 120;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, targetM))));
  const niceM = [1, 2, 5, 10].map((k) => k * pow).reduce((best, v) => Math.abs(v - targetM) < Math.abs(best - targetM) ? v : best, pow);
  const barPx = niceM / mPerPx;
  const bx = 16, by = h - 46;
  ctx2d.fillStyle = 'rgba(251, 246, 234, 0.82)'; ctx2d.fillRect(bx - 6, by - 18, Math.max(barPx + 30, 110), 26);
  ctx2d.strokeStyle = '#1d2a27'; ctx2d.lineWidth = 1.4; ctx2d.strokeRect(bx, by, barPx, 6);
  ctx2d.fillStyle = '#1d2a27'; ctx2d.fillRect(bx, by, barPx / 2, 6);
  ctx2d.fillStyle = '#1d2a27'; ctx2d.font = '10px "Space Mono", monospace';
  ctx2d.fillText(niceM >= 1000 ? `${(niceM / 1000).toFixed(niceM >= 10000 ? 0 : 1)} km` : `${Math.round(niceM)} m`, bx, by - 5);
  // North arrow.
  const nx = w - 30, ny = 40;
  ctx2d.save(); ctx2d.translate(nx, ny); ctx2d.fillStyle = '#1f3b31'; ctx2d.beginPath(); ctx2d.moveTo(0, -20); ctx2d.lineTo(8, 9); ctx2d.lineTo(0, 3); ctx2d.lineTo(-8, 9); ctx2d.closePath(); ctx2d.fill();
  ctx2d.fillStyle = '#1f3b31'; ctx2d.font = '700 12px "Space Mono", monospace'; ctx2d.textAlign = 'center'; ctx2d.fillText('N', 0, 24); ctx2d.restore(); ctx2d.textAlign = 'left';
  state.ui.rendering.clusters = clusterCount;
  state.ui.rendering.heatMax = heatMax;
  state.ui.rendering.lastDrawMs = performance.now() - t0;
  state.ui.rendering.frames += 1;
  $('scale-readout').textContent = `scale ${barPx.toFixed(0)} px = ${niceM >= 1000 ? `${(niceM / 1000).toFixed(1)} km` : `${Math.round(niceM)} m`}`;
  $('ts-map-meta').textContent = `Offline cartographic canvas · WGS84 · ${state.layers.length} layer(s) · render ${fmtMs(state.ui.rendering.lastDrawMs)}`;
}

/* ---------------- Map legend & layers panel ---------------- */

function renderMapLegend() {
  const el = $('map-legend');
  const layer = activeLayer();
  if (!layer) {
    el.innerHTML = '<p class="ts-legend-title">Field sheet</p><p>No layers loaded. Choose a synthetic scenario or add local geodata.</p>';
    return;
  }
  const info = colorInfoForLayer(layer);
  let body = '';
  if (layer.renderMode === 'heatmap' && layer.summary.geometryFamily === 'Point') {
    body = `<div class="ts-legend-gradient" data-legend-gradient="ramp"></div><div class="ts-legend-row is-range"><span>low density</span><span>high</span></div><div class="ts-legend-note">Heatmap on ${esc(layer.name)} · ${layer.features.length} point feature(s)</div>`;
  } else if (layer.renderMode === 'clusters' && layer.summary.geometryFamily === 'Point') {
    body = `<div class="ts-legend-row"><span class="ts-legend-swatch" data-legend-swatch="single"></span><span>Point cluster</span></div><div class="ts-legend-note">${state.ui.rendering.clusters} cluster(s) at current zoom · click a cluster to zoom</div>`;
  } else if (info && info.numeric) {
    body = `<div class="ts-legend-gradient" data-legend-gradient="ramp"></div><div class="ts-legend-row is-range"><span>${fmtNum(info.min, 2)}</span><span>${fmtNum(info.max, 2)}</span></div><div class="ts-legend-note">${esc(layer.name)} · colored by ${esc(layer.colorField)}</div>`;
  } else if (info && !info.numeric) {
    body = info.cats.slice(0, 8).map((c, i) => `<div class="ts-legend-row"><span class="ts-legend-swatch" data-legend-cat="${i}"></span><span>${esc(c)}</span></div>`).join('') + `<div class="ts-legend-note">${esc(layer.name)} · colored by ${esc(layer.colorField)}</div>`;
  } else {
    body = `<div class="ts-legend-row"><span class="ts-legend-swatch" data-legend-swatch="single"></span><span>${esc(layer.name)}</span></div><div class="ts-legend-note">${esc(layer.summary.geometryFamily)} · ${layer.features.length} feature(s)${layer.result ? ' · analysis result' : ''}</div>`;
  }
  el.innerHTML = `<p class="ts-legend-title">${esc(layer.name)}</p>${body}`;
  applyLegendStyles();
}
// Dynamic swatch/gradient colors are applied through CSSOM to respect strict CSP.
function applyLegendStyles() {
  const el = $('map-legend');
  const ramp = 'linear-gradient(90deg,#1f5f6e,#b47b2b,#9c3b2b)';
  el.querySelectorAll('[data-legend-gradient]').forEach((g) => { g.style.background = ramp; });
  const layer = activeLayer();
  if (!layer) return;
  const info = colorInfoForLayer(layer);
  if (info && !info.numeric) {
    el.querySelectorAll('[data-legend-cat]').forEach((s) => {
      s.style.background = CATEGORY_COLORS[Number(s.dataset.legendCat) % CATEGORY_COLORS.length];
    });
  } else {
    el.querySelectorAll('[data-legend-swatch]').forEach((s) => { s.style.background = layer.color; });
  }
}

function layerColorInfoHtml(layer) {
  const info = colorInfoForLayer(layer);
  if (!info) return `<div class="ts-layer-legend"><span class="ts-legend-swatch" data-layer-swatch="${esc(layer.id)}"></span><span>single color · ${layer.features.length} features</span></div>`;
  if (info.numeric) return `<div class="ts-layer-legend"><div class="ts-legend-gradient"></div><span>${fmtNum(info.min, 2)} → ${fmtNum(info.max, 2)} (${esc(layer.colorField)})</span></div>`;
  return `<div class="ts-layer-legend">${info.cats.slice(0, 6).map((c, i) => `<span><span class="ts-legend-swatch" data-cat-idx="${i}"></span>${esc(c)}</span>`).join('')}${info.cats.length > 6 ? '<span>…</span>' : ''}</div>`;
}

function renderLayers() {
  $('stamp-layers').textContent = `${state.layers.length} layer(s)`;
  $('ts-layer-count').textContent = `${state.layers.length} layer(s)`;
  const wrap = $('ts-layers-list');
  if (!state.layers.length) {
    wrap.innerHTML = '<p class="ts-card-note">No layers yet. Load a synthetic scenario or add local GeoJSON / CSV / WKT / KML / Shapefile files.</p>';
    renderMapLegend();
    return;
  }
  wrap.innerHTML = [...state.layers].reverse().map((layer) => {
    const active = layer.id === state.activeLayerId ? ' is-active' : '';
    const family = layer.summary.geometryFamily;
    const pointLayer = family === 'Point';
    const attrOpts = ['<option value="">Single color</option>', ...layer.attributes.filter((a) => !a.name.startsWith('__')).map((a) => `<option value="${esc(a.name)}" ${layer.colorField === a.name ? 'selected' : ''}>${esc(a.name)} (${esc(a.type)})</option>`)].join('');
    const renderOpts = pointLayer
      ? ['<option value="normal" ' + (layer.renderMode === 'normal' ? 'selected' : '') + '>Points</option>', '<option value="heatmap" ' + (layer.renderMode === 'heatmap' ? 'selected' : '') + '>Heatmap</option>', '<option value="clusters" ' + (layer.renderMode === 'clusters' ? 'selected' : '') + '>Clusters</option>'].join('')
      : `<option value="normal" selected>${esc(family)} geometry</option>`;
    const warn = layer.warnings?.length ? `<div class="ts-layer-warn">${esc(layer.warnings.slice(0, 2).join(' '))}</div>` : '';
    return `<div class="ts-layer-card${active}" data-layer-card="${esc(layer.id)}">
      <div class="ts-layer-top">
        <span class="ts-legend-swatch" data-layer-color-dot="${esc(layer.id)}"></span>
        <span class="ts-layer-title">${esc(layer.name)}</span>
        <span class="ts-badge mono">${esc(layer.format)}</span>
        ${layer.result ? '<span class="ts-badge mono is-warn">result</span>' : ''}
      </div>
      <div class="ts-layer-meta mono">
        <span>${esc(family)}</span><span>${layer.summary.validCount}/${layer.summary.featureCount} valid</span><span>${esc(layer.crs)}</span>${layer.summary.invalidCount ? `<span>${layer.summary.invalidCount} invalid</span>` : ''}
      </div>
      ${warn}
      <div class="ts-layer-controls">
        <label class="ts-layer-vis"><input type="checkbox" data-layer-visible="${esc(layer.id)}" ${layer.visible ? 'checked' : ''} /> visible</label>
        <input type="color" data-layer-color="${esc(layer.id)}" value="${esc(layer.color)}" aria-label="Layer color for ${esc(layer.name)}" />
        <select data-layer-color-field="${esc(layer.id)}" aria-label="Color ${esc(layer.name)} by attribute">${attrOpts}</select>
        <select data-layer-render-mode="${esc(layer.id)}" aria-label="Render mode for ${esc(layer.name)}">${renderOpts}</select>
        <button type="button" class="ts-btn ts-btn-small" data-layer-fit="${esc(layer.id)}">Fit</button>
        <button type="button" class="ts-btn ts-btn-small ts-btn-quiet" data-layer-remove="${esc(layer.id)}">Remove</button>
      </div>
      ${layerColorInfoHtml(layer)}
    </div>`;
  }).join('');
  // Apply swatch/gradient colors via CSSOM (strict CSP safe).
  for (const layer of state.layers) {
    const card = wrap.querySelector(`[data-layer-card="${CSS.escape(layer.id)}"]`);
    if (!card) continue;
    card.style.setProperty('--layer-color', layer.color);
    const dot = card.querySelector('[data-layer-color-dot]');
    if (dot) dot.style.background = layer.color;
    card.querySelectorAll('[data-layer-swatch]').forEach((s) => { s.style.background = layer.color; });
    const info = colorInfoForLayer(layer);
    if (info && !info.numeric) card.querySelectorAll('[data-cat-idx]').forEach((s) => { s.style.background = CATEGORY_COLORS[Number(s.dataset.catIdx) % CATEGORY_COLORS.length]; });
  }
  renderMapLegend();
  applyLegendStyles();
}

/* ---------------- Attribute table & feature inspector ---------------- */

function renderAttrTable() {
  const layer = activeLayer();
  const title = $('ts-attr-title');
  const note = $('ts-attr-note');
  const head = $('ts-attr-head');
  const body = $('ts-attr-body');
  $('btn-export-layer-geojson').disabled = !layer;
  $('btn-export-layer-csv').disabled = !layer;
  if (!layer) {
    title.textContent = '—';
    note.textContent = 'Select a layer to inspect its linked attribute table.';
    head.innerHTML = '';
    body.innerHTML = '<tr><td>No layer loaded.</td></tr>';
    return;
  }
  const keys = [];
  const seen = new Set();
  for (const f of layer.features) for (const k of Object.keys(f.properties || {})) if (!seen.has(k) && !k.startsWith('__')) { seen.add(k); keys.push(k); }
  const shownKeys = keys.slice(0, 10);
  title.textContent = `· ${layer.name}`;
  note.textContent = `Showing up to 120 of ${layer.features.length} features (${layer.summary.validCount} valid, ${layer.summary.invalidCount} invalid) · click a row to select and locate the feature · ${keys.length} attribute column(s)${keys.length > shownKeys.length ? ` (showing first ${shownKeys.length})` : ''}.`;
  head.innerHTML = `<tr><th scope="col">feature</th>${shownKeys.map((k) => `<th scope="col">${esc(k)}</th>`).join('')}<th scope="col">geometry</th><th scope="col">valid</th></tr>`;
  const rows = layer.features.slice(0, 120).map((f) => {
    const selected = state.selected && state.selected.layerId === layer.id && state.selected.featureId === f.id;
    const invalid = f.invalid || !f.geometry;
    return `<tr data-attr-layer="${esc(layer.id)}" data-attr-feature="${esc(f.id)}" class="${selected ? 'is-selected' : ''}${invalid ? ' is-invalid' : ''}">
      <td class="mono">${esc(f.id)}</td>
      ${shownKeys.map((k) => `<td>${esc(f.properties?.[k] ?? '')}</td>`).join('')}
      <td>${esc(f.geometry?.type || 'invalid')}</td>
      <td>${invalid ? `invalid${f.invalidReasons?.length ? ` · ${esc(f.invalidReasons[0])}` : ''}` : 'yes'}</td>
    </tr>`;
  });
  body.innerHTML = rows.join('') || '<tr><td colspan="13">No features.</td></tr>';
}

function renderInspector() {
  const el = $('ts-feature-inspector');
  const badge = $('ts-inspector-badge');
  if (!state.selected) {
    badge.textContent = 'no selection';
    badge.className = 'ts-badge mono';
    el.textContent = 'Click a feature on the map or a row in the attribute table to inspect it.';
    return;
  }
  const layer = layerById(state.selected.layerId);
  const f = layer?.features.find((x) => x.id === state.selected.featureId);
  if (!layer || !f) {
    state.selected = null;
    badge.textContent = 'no selection';
    el.textContent = 'Selected feature is no longer available.';
    return;
  }
  badge.textContent = `${f.geometry?.type || 'invalid'}`;
  badge.className = `ts-badge mono ${f.invalid ? 'is-error' : 'is-ok'}`;
  const g = f.geometry;
  const b = g ? geo.geometryBounds(g) : null;
  const rep = g ? geo.representativePoint(g) : null;
  const area = g ? geo.geometryAreaMeters2(g) : 0;
  const len = g ? geo.geometryLengthMeters(g) : 0;
  const props = Object.entries(f.properties || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v === null || v === undefined ? '—' : String(v))}</dd>`).join('');
  el.innerHTML = `<div><strong>${esc(layer.name)}</strong> · <span class="mono">${esc(f.id)}</span></div>
    <dl class="ts-inspector-grid">
      <dt>geometry</dt><dd>${esc(g?.type || 'invalid')}${f.invalid ? ` · ${esc((f.invalidReasons || []).join('; '))}` : ''}</dd>
      <dt>vertices</dt><dd>${g ? geo.geometryVertexCount(g) : 0}</dd>
      <dt>bounds</dt><dd>${b ? `W ${b[0].toFixed(4)} · S ${b[1].toFixed(4)} · E ${b[2].toFixed(4)} · N ${b[3].toFixed(4)}` : '—'}</dd>
      ${g && geometryFamilyOf(g) !== 'Point' ? `<dt>${geometryFamilyOf(g) === 'Polygon' ? 'perimeter' : 'length'}</dt><dd>${esc(fmtKm(len))}</dd>` : ''}
      ${g && geometryFamilyOf(g) === 'Polygon' ? `<dt>spherical area</dt><dd>${(area / 1e6).toFixed(4)} km²</dd>` : ''}
      <dt>representative</dt><dd>${rep ? `${rep[0].toFixed(5)}, ${rep[1].toFixed(5)}` : '—'}</dd>
      ${props}
    </dl>`;
}

/* ---------------- Ground truth ---------------- */

function latestOutcomeForOperation(op) {
  const all = [...state.analysis.outcomes, ...state.recipeOutcomes];
  for (let i = all.length - 1; i >= 0; i -= 1) if (all[i].op === op) return all[i];
  return null;
}

function evaluateGroundTruth() {
  const gt = state.groundTruth;
  const badge = $('ts-groundtruth-badge');
  const el = $('ts-groundtruth');
  if (!gt) {
    badge.textContent = 'no fixture';
    badge.className = 'ts-badge mono';
    el.textContent = 'No synthetic ground truth is bound (custom layers). Run spatial operations normally; independent checks are available on synthetic scenarios.';
    return null;
  }
  const matching = latestOutcomeForOperation(gt.operation);
  if (!matching) {
    badge.textContent = 'awaiting analysis';
    badge.className = 'ts-badge mono';
    el.textContent = `${gt.label}: ${gt.notice || ''} Run the matching spatial operation or replay the scenario recipe to compare against independent expected results.`;
    return null;
  }
  const checks = [];
  const layer = matching.resultLayerId ? layerById(matching.resultLayerId) : null;
  if (!layer) {
    badge.textContent = 'diff';
    badge.className = 'ts-badge mono is-error';
    el.textContent = 'Result layer for the matching operation is unavailable.';
    return null;
  }
  if (gt.operation === 'classify-points') {
    const actual = Object.fromEntries(layer.features.map((f) => [f.id, f.properties.zone_id || null]));
    const expected = gt.expectedAssignments || {};
    let correct = 0;
    const diffs = [];
    for (const [id, zone] of Object.entries(expected)) {
      if ((actual[id] ?? null) === zone) correct += 1;
      else diffs.push(`${id}: expected ${zone || 'unmatched'}, got ${actual[id] || 'unmatched'}`);
    }
    checks.push({ label: 'Point assignments', value: `${correct}/${Object.keys(expected).length}${diffs.length ? ` · ${diffs.length} diff` : ' ✓'}`, ok: correct === Object.keys(expected).length, detail: diffs.slice(0, 3).join('; ') });
    const zoneTotals = matching.summary?.zoneTotals || [];
    let totalsOk = true;
    const totalDiffs = [];
    for (const [zid, exp] of Object.entries(gt.expectedZoneTotals || {})) {
      const got = zoneTotals.find((z) => z.zone_id === zid);
      const expCount = exp.observations !== undefined ? exp.observations : exp.count;
      const expValue = exp.individuals !== undefined ? exp.individuals : exp.total_value;
      if (!got || got.point_count !== expCount || (expValue !== undefined && got.total_value !== expValue)) {
        totalsOk = false; totalDiffs.push(`${zid}: expected ${expCount}/${expValue}, got ${got ? `${got.point_count}/${got.total_value}` : 'missing'}`);
      }
    }
    checks.push({ label: 'Zone counts & value totals', value: totalsOk ? `${Object.keys(gt.expectedZoneTotals || {}).length} zone(s) exact ✓` : 'diff', ok: totalsOk, detail: totalDiffs.slice(0, 2).join('; ') });
    const unmatchedIds = layer.features.filter((f) => f.properties.match_status === 'unmatched').map((f) => f.id).sort();
    const expUn = [...(gt.expectedUnmatched || [])].sort();
    const unOk = JSON.stringify(unmatchedIds) === JSON.stringify(expUn);
    checks.push({ label: 'Unmatched features', value: `${unmatchedIds.length}/${expUn.length}${unOk ? ' ✓' : ' diff'}`, ok: unOk, detail: unOk ? '' : `expected ${expUn.join(', ') || 'none'}, got ${unmatchedIds.join(', ') || 'none'}` });
  } else if (gt.operation === 'nearest') {
    const expected = gt.expectedNearest || {};
    let idMatches = 0; let maxDistPct = 0; const diffs = [];
    for (const f of layer.features) {
      const exp = expected[f.id];
      if (!exp) continue;
      if (f.properties.nearest_id === exp.waterway_id) idMatches += 1;
      else diffs.push(`${f.id}: expected ${exp.waterway_id}, got ${f.properties.nearest_id}`);
      const actualD = Number(f.properties.nearest_distance_m);
      const pct = Math.abs(actualD - exp.distance_m) / Math.max(1, exp.distance_m) * 100;
      maxDistPct = Math.max(maxDistPct, pct);
    }
    checks.push({ label: 'Nearest waterway IDs', value: `${idMatches}/${Object.keys(expected).length}${idMatches === Object.keys(expected).length ? ' ✓' : ' diff'}`, ok: idMatches === Object.keys(expected).length, detail: diffs.slice(0, 3).join('; ') });
    const distOk = maxDistPct <= 1.0;
    checks.push({ label: 'Distance agreement (≤1% local projection)', value: `${maxDistPct.toFixed(3)}% max diff${distOk ? ' ✓' : ' diff'}`, ok: distOk });
  }
  const allOk = checks.length > 0 && checks.every((c) => c.ok);
  badge.textContent = allOk ? `PASS · ${checks.length} check(s)` : 'DIFF';
  badge.className = `ts-badge mono ${allOk ? 'is-ok' : 'is-error'}`;
  el.innerHTML = `<p class="ts-card-note">Independent expected results for <strong>${esc(gt.label)}</strong>.</p>${checks
    .map((c) => `<div class="ts-gt-check ${c.ok ? 'is-ok' : 'is-fail'}"><span>${esc(c.label)}${c.detail ? `<br /><small>${esc(c.detail)}</small>` : ''}</span><span>${esc(c.value)}</span></div>`)
    .join('')}`;
  state.lastGroundTruthCheck = { fixtureId: gt.fixtureId, overallOk: allOk, checks };
  return state.lastGroundTruthCheck;
}
function updateGroundTruthPanel() {
  evaluateGroundTruth();
}

/* ---------------- Ingestion ---------------- */

async function parseFileWithWorker(name, bytes, layerId, format = null) {
  const resp = await state.ingest.request({ type: 'parse', name, bytes, layerId, format }, { timeoutMs: 30000 });
  return resp.result.layer;
}

async function handleFiles(fileEntries) {
  if (!fileEntries.length) return;
  const errors = [];
  if (state.layers.length >= geo.TERRA_LIMITS.maxLayers) {
    setStatus($('ts-ingest-status'), `Layer limit reached (${geo.TERRA_LIMITS.maxLayers}). Remove layers before adding more.`, 'error');
    return;
  }
  // Shapefile group first.
  const shpFiles = fileEntries.filter((f) => /\.shp$/i.test(f.name));
  const nonShp = fileEntries.filter((f) => !/\.(shp|shx|dbf|prj|cpg)$/i.test(f.name));
  let added = 0;
  if (shpFiles.length) {
    for (const shp of shpFiles) {
      const base = shp.name.toLowerCase();
      const group = fileEntries.filter((f) => f.name.toLowerCase().replace(/\.[^.]+$/, '') === base.replace(/\.shp$/, ''));
      try {
        await ensureEngine();
        if (!state.engine) throw new Error('Engine unavailable.');
        const res = await state.engine.ingestShapefile(group);
        const summary = geo.summarizeFeatures(res.features);
        const layer = addLayer({
          name: shp.name.replace(/\.[^.]+$/, ''),
          sourceName: shp.name,
          format: 'shapefile',
          crs: res.crs,
          features: res.features,
          summary,
          attributes: geo.inferAttributes(res.features),
          warnings: res.warnings,
          sourceBytes: group.reduce((a, g) => a + g.bytes.byteLength, 0),
        });
        state.activeLayerId = layer.id;
        added += 1;
      } catch (err) { errors.push(`${shp.name}: ${err instanceof Error ? err.message : String(err)}`); }
    }
  }
  for (const file of nonShp) {
    if (state.layers.length >= geo.TERRA_LIMITS.maxLayers) { errors.push(`${file.name}: layer limit reached`); break; }
    if (file.bytes.byteLength > geo.TERRA_LIMITS.maxFileBytes) { errors.push(`${file.name}: exceeds 20 MiB ingestion limit`); continue; }
    try {
      const layerId = `${slug(file.name)}-${state.nextLayerSeq}`;
      const layerRaw = await parseFileWithWorker(file.name, file.bytes, layerId);
      const layer = addLayer(layerRaw);
      state.activeLayerId = layer.id;
      added += 1;
    } catch (err) { errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  if (added > 0) {
    state.selected = null;
    state.groundTruth = null;
    state.activeFixtureId = null;
    if (state.layers.length === added) fitLayers();
    renderAll();
    setStatus($('ts-ingest-status'), `Ingested ${added} local layer(s) (${state.layers.reduce((a, l) => a + l.features.length, 0)} total features).${errors.length ? ` Rejected: ${errors.slice(0, 3).join(' ')}` : ''}`, errors.length ? 'warn' : 'ok');
  } else {
    renderAll();
    setStatus($('ts-ingest-status'), `Ingestion failed: ${errors.join(' ')}`, 'error');
  }
}

async function handleFileInput(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  const entries = [];
  for (const f of files) {
    if (f.size > 20 * 1024 * 1024) { setStatus($('ts-ingest-status'), `Rejected ${f.name}: ${fmtBytes(f.size)} exceeds 20 MiB limit.`, 'error'); return; }
    if (!f.size) { setStatus($('ts-ingest-status'), `Rejected ${f.name}: file is empty.`, 'error'); return; }
    entries.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  setStatus($('ts-ingest-status'), `Parsing ${entries.length} local file(s) in isolated ingestion worker${entries.some((e) => /\.shp$/i.test(e.name)) ? ' and DuckDB Spatial for Shapefile' : ''}…`);
  await handleFiles(entries);
}

async function fetchDemoFile(fixtureId, name) {
  const res = await fetch(`${DEMO_BASE}${fixtureId}/${encodeURIComponent(name)}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Could not fetch synthetic fixture ${fixtureId}/${name} (HTTP ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

async function loadScenario(fixtureId) {
  const meta = FIXTURES[fixtureId];
  if (!meta) return;
  if (state.scenarioLoading) return;
  state.scenarioLoading = true;
  clearLayers({ silent: true });
  setStatus($('ts-ingest-status'), `Loading ${meta.label} from local same-origin synthetic fixtures…`);
  try {
    const entries = [];
    for (const f of meta.files) entries.push({ name: f, bytes: await fetchDemoFile(fixtureId, f) });
    for (const entry of entries) {
      const layerId = `${slug(entry.name)}-${state.nextLayerSeq}`;
      const raw = await parseFileWithWorker(entry.name, entry.bytes, layerId);
      addLayer(raw);
    }
    const firstPoint = [...state.layers].reverse().find((l) => l.summary.geometryFamily === 'Point') || state.layers[0];
    state.activeLayerId = firstPoint?.id || null;
    const gtRes = await fetch(`${DEMO_BASE}${meta.groundTruth}`, { credentials: 'same-origin' });
    if (gtRes.ok) state.groundTruth = await gtRes.json(); else state.groundTruth = null;
    state.activeFixtureId = fixtureId;
    // Load matching recipe template and auto-map roles.
    const tpl = recipeTemplates().find((r) => r.id === meta.recipeId) || recipeTemplates()[0];
    state.recipe = parseRecipe(tpl).recipe;
    state.recipeTemplateId = tpl.id;
    $('ts-recipe-template').value = tpl.id;
    $('ts-recipe-json').value = JSON.stringify(state.recipe, null, 2);
    autoMapRecipeRoles();
    state.selected = null;
    state.analysis.result = null;
    state.analysis.outcomes = [];
    state.recipeOutcomes = [];
    state.recipeResults = [];
    renderAll();
    fitLayers();
    updateGroundTruthPanel();
    setStatus($('ts-ingest-status'), `Loaded ${meta.label}: ${state.layers.map((l) => `${l.name} (${l.summary.validCount} valid${l.summary.invalidCount ? `, ${l.summary.invalidCount} invalid` : ''})`).join(' · ')}. ${meta.notice}`, 'ok');
    setEngineStatus(`Loaded synthetic scenario “${meta.label}”. Offline map canvas ready; no tile or external map requests; location data stays in this browser.`, 'ok');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus($('ts-ingest-status'), `Scenario load failed: ${msg}`, 'error');
    renderAll();
  } finally {
    state.scenarioLoading = false;
  }
}

/* ---------------- Selection & map interactions ---------------- */

function selectFeature(layerId, featureId) {
  const layer = layerById(layerId);
  const f = layer?.features.find((x) => x.id === featureId);
  if (!layer || !f) return;
  state.selected = { layerId, featureId };
  state.activeLayerId = layerId;
  renderLayers();
  renderAttrTable();
  renderInspector();
  drawMap();
  const row = document.querySelector(`tr[data-attr-feature="${CSS.escape(String(featureId))}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

function distancePointToSegmentPx(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function hitTestMap(sx, sy) {
  // Clusters first.
  for (let i = state.ui.rendering.clusterList.length - 1; i >= 0; i -= 1) {
    const c = state.ui.rendering.clusterList[i];
    if (Math.hypot(sx - c.cx, sy - c.cy) <= c.r + 3) return { cluster: c };
  }
  for (let li = state.layers.length - 1; li >= 0; li -= 1) {
    const layer = state.layers[li];
    if (!layer.visible) continue;
    for (let fi = layer.features.length - 1; fi >= 0; fi -= 1) {
      const f = layer.features[fi];
      if (!f.geometry || f.invalid) continue;
      const fam = geometryFamilyOf(f.geometry);
      if (fam === 'Point') {
        const coords = f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (const c of coords) {
          const p = project(c[0], c[1]);
          if (Math.hypot(sx - p.x, sy - p.y) <= 8) return { layerId: layer.id, featureId: f.id };
        }
      } else if (fam === 'Line') {
        const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (const line of lines) {
          for (let k = 1; k < line.length; k += 1) {
            const a = project(line[k - 1][0], line[k - 1][1]);
            const b = project(line[k][0], line[k][1]);
            if (distancePointToSegmentPx(sx, sy, a.x, a.y, b.x, b.y) <= 6) return { layerId: layer.id, featureId: f.id };
          }
        }
      } else if (fam === 'Polygon') {
        const ll = unproject(sx, sy);
        if (geo.pointInGeometry(ll.lon, ll.lat, f.geometry)) return { layerId: layer.id, featureId: f.id };
      }
    }
  }
  return null;
}

function updateMeasurementReadout() {
  const pts = state.ui.measurement || [];
  const el = $('measure-readout');
  if (!state.ui.tool.startsWith('measure')) {
    el.textContent = 'measure: off';
    return;
  }
  if (!pts.length) { el.textContent = state.ui.tool === 'measure-distance' ? 'measure distance: click map points' : 'measure area: click map vertices'; return; }
  if (state.ui.tool === 'measure-distance') {
    let total = 0;
    for (let i = 1; i < pts.length; i += 1) total += geo.haversineMeters(pts[i - 1], pts[i]) || 0;
    state.ui.measurementResult = pts.length >= 2 ? { tool: 'distance', meters: total, km: total / 1000, vertices: pts.length } : null;
    el.textContent = pts.length >= 2 ? `distance: ${fmtKm(total)} (${pts.length} points)` : 'distance: click next point';
  } else {
    if (pts.length >= 3) {
      const ring = pts.concat([pts[0]]);
      const area = geo.polygonAreaMeters2([ring]);
      let perim = 0;
      for (let i = 1; i < ring.length; i += 1) perim += geo.haversineMeters(ring[i - 1], ring[i]) || 0;
      state.ui.measurementResult = { tool: 'area', areaM2: area, areaKm2: area / 1e6, perimeterMeters: perim, vertices: pts.length };
      el.textContent = `area: ${(area / 1e6).toFixed(4)} km² · perimeter ${fmtKm(perim)}`;
    } else {
      state.ui.measurementResult = null;
      el.textContent = 'area: click at least 3 vertices';
    }
  }
}

function setupMapInteractions() {
  const frame = $('ts-map-frame');
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.focus({ preventScroll: true });
    const rect = canvas.getBoundingClientRect();
    state.ui.drag = { startX: e.clientX, startY: e.clientY, rect, centerLon: state.view.centerLon, centerLat: state.view.centerLat, moved: false };
    state.ui.suppressClick = false;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width), y = clamp(e.clientY - rect.top, 0, rect.height);
    const ll = unproject(x, y);
    state.ui.cursor = ll;
    $('coord-readout').textContent = `lon ${ll.lon.toFixed(4)} · lat ${ll.lat.toFixed(4)}`;
    if (!state.ui.drag || state.ui.tool !== 'pan') return;
    const dx = e.clientX - state.ui.drag.startX, dy = e.clientY - state.ui.drag.startY;
    if (Math.hypot(dx, dy) > 3) state.ui.drag.moved = true;
    if (state.ui.drag.moved) {
      const cosLat = Math.max(0.05, Math.cos((state.ui.drag.centerLat * Math.PI) / 180));
      state.view.centerLon = state.ui.drag.centerLon - dx / (state.view.scale * cosLat);
      state.view.centerLat = state.ui.drag.centerLat + dy / state.view.scale;
      clampView();
      drawMap();
    }
  });
  const endDrag = (e) => {
    if (!state.ui.drag) return;
    const moved = state.ui.drag.moved;
    state.ui.drag = null;
    if (moved) {
      state.ui.suppressClick = true;
      setTimeout(() => { state.ui.suppressClick = false; }, 80);
    } else if (state.ui.tool === 'pan') {
      // Click handled by click listener below.
    }
    void e;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', () => { state.ui.drag = null; });
  canvas.addEventListener('click', (e) => {
    if (state.ui.suppressClick) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (state.ui.tool !== 'pan') {
      const ll = unproject(x, y);
      state.ui.measurement.push([geo.round6(ll.lon), geo.round6(ll.lat)]);
      updateMeasurementReadout();
      drawMap();
      return;
    }
    const hit = hitTestMap(x, y);
    if (!hit) {
      state.selected = null;
      renderAttrTable();
      renderInspector();
      drawMap();
      return;
    }
    if (hit.cluster) {
      const layer = layerById(hit.cluster.layerId);
      const feats = (layer?.features || []).filter((f) => hit.cluster.featureIds.includes(f.id));
      const b = geo.featuresBounds(feats);
      if (b) {
        state.view.centerLon = (b[0] + b[2]) / 2;
        state.view.centerLat = (b[1] + b[3]) / 2;
        const dx = Math.max(0.002, b[2] - b[0]), dy = Math.max(0.002, b[3] - b[1]);
        state.view.scale = clamp(Math.min((state.dims.w - 90) / (dx * Math.cos((state.view.centerLat * Math.PI) / 180)), (state.dims.h - 90) / dy), 0.05, 2500000);
        clampView();
        drawMap();
        renderMapLegend();
      }
      return;
    }
    selectFeature(hit.layerId, hit.featureId);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * 0.0015);
    zoomMap(clamp(factor, 0.6, 1.65), { x: e.clientX - rect.left, y: e.clientY - rect.top });
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const stepPx = 60;
    if (e.key === 'ArrowLeft') { state.view.centerLon -= stepPx / (state.view.scale * Math.max(0.05, Math.cos((state.view.centerLat * Math.PI) / 180))); clampView(); drawMap(); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { state.view.centerLon += stepPx / (state.view.scale * Math.max(0.05, Math.cos((state.view.centerLat * Math.PI) / 180))); clampView(); drawMap(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { state.view.centerLat += stepPx / state.view.scale; clampView(); drawMap(); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { state.view.centerLat -= stepPx / state.view.scale; clampView(); drawMap(); e.preventDefault(); }
    else if (e.key === '+' || e.key === '=') { zoomMap(1.3); e.preventDefault(); }
    else if (e.key === '-') { zoomMap(1 / 1.3); e.preventDefault(); }
    else if (e.key === 'Escape') { clearMeasurement(); }
  });
  new ResizeObserver(() => resizeCanvas()).observe(frame);
}

function setMapTool(tool) {
  state.ui.tool = tool;
  state.ui.measurement = [];
  state.ui.measurementResult = null;
  for (const [id, t] of [['btn-tool-pan', 'pan'], ['btn-tool-distance', 'measure-distance'], ['btn-tool-area', 'measure-area']]) {
    const btn = $(id);
    btn.classList.toggle('is-active', t === tool);
    btn.setAttribute('aria-pressed', t === tool ? 'true' : 'false');
  }
  updateMeasurementReadout();
  drawMap();
}
function clearMeasurement() {
  state.ui.measurement = [];
  state.ui.measurementResult = null;
  updateMeasurementReadout();
  drawMap();
}

/* ---------------- Analysis operations ---------------- */

const OP_PARAM_HINTS = {
  'classify-points': 'Classifies valid point features into polygon zones using DuckDB Spatial ST_Intersects; adds zone_id, zone_name, match_status, overlap_count and zone totals with unmatched list.',
  'spatial-join': 'Joins point features to polygon target attributes via ST_Intersects, copies target properties as target_* and reports unmatched features.',
  buffer: 'Projects geometries to local meters around dataset bounds center, buffers in DuckDB Spatial by radiusMeters, unprojects to WGS84 and reports spherical area.',
  nearest: 'Computes nearest target geometry per source feature and meter distance using local projection + DuckDB ST_Distance; returns nearest_id, nearest_name, nearest_distance_m.',
  intersection: 'Computes polygon intersections in DuckDB Spatial and reports spherical overlap area and source attributes.',
  union: 'Dissolves a polygon layer with ST_Union_Agg and reports spherical union area.',
  aggregate: 'Groups features by an attribute in DuckDB SQL and computes count, sum, mean, min and max of a numeric field.',
  filter: 'Filters features by WGS84 bounding box using DuckDB Spatial ST_Intersects and/or attribute condition operators.',
};

function layerOptionsHtml(selectedId, geometryFamilies = null) {
  const opts = ['<option value="">— choose layer —</option>'];
  for (const l of state.layers) {
    const fam = l.summary.geometryFamily;
    if (geometryFamilies && geometryFamilies.length && !geometryFamilies.includes(fam) && fam !== 'Mixed') continue;
    opts.push(`<option value="${esc(l.id)}" ${selectedId === l.id ? 'selected' : ''}>${esc(l.name)} (${esc(fam)}, ${l.summary.validCount} valid)</option>`);
  }
  return opts.join('');
}
function firstLayerOfFamily(families, preferRole = '') {
  const list = state.layers.filter((l) => families.includes(l.summary.geometryFamily));
  if (!list.length) return null;
  if (preferRole) {
    const re = new RegExp(preferRole, 'i');
    const hit = list.find((l) => re.test(l.name) || re.test(l.sourceName));
    if (hit) return hit;
  }
  return list[0];
}
function fieldOptions(layerId, selected = '', includeEmpty = true) {
  const layer = layerById(layerId);
  const opts = includeEmpty ? ['<option value="">— none —</option>'] : [];
  if (layer) for (const a of layer.attributes) if (!a.name.startsWith('__')) opts.push(`<option value="${esc(a.name)}" ${selected === a.name ? 'selected' : ''}>${esc(a.name)} (${esc(a.type)})</option>`);
  return opts.join('');
}

function captureOpDraft() {
  const el = $('ts-op-params');
  if (!el || !el.querySelector('[data-op-key]')) return;
  const draft = {};
  el.querySelectorAll('[data-op-key]').forEach((input) => {
    draft[input.dataset.opKey] = input.type === 'checkbox' ? input.checked : input.value;
  });
  state.opDrafts[state.op] = draft;
}

function renderOpParams() {
  const op = state.op;
  const wrap = $('ts-op-params');
  const d = state.opDrafts[op] || {};
  const pointsDef = firstLayerOfFamily(['Point'], 'customer|order|obs|point');
  const zonesDef = firstLayerOfFamily(['Polygon'], 'zones|territ|habitat');
  const linesDef = firstLayerOfFamily(['Line', 'Polygon'], 'water|zone|habitat');
  const anyDef = state.layers[0] || null;
  const layerPick = (draft, fallback) => (draft && layerById(draft) ? draft : fallback || '');
  const attrExists = (l, name) => Boolean(name && l?.attributes?.some((a) => a.name === name));
  const fieldPick = (draft, l, fallback, allowEmpty = false) => {
    if (draft === '') return allowEmpty ? '' : fallback || '';
    if (draft !== undefined && attrExists(l, draft)) return draft;
    return fallback || '';
  };
  const pointsSel = layerPick(d.points, pointsDef?.id);
  const zonesSel = layerPick(d.zones, zonesDef?.id);
  const pLayer = layerById(pointsSel);
  const zLayer = layerById(zonesSel);
  const numericAttrs = (pLayer?.attributes || []).filter((a) => (a.type === 'number' || a.type === 'mixed') && !a.name.startsWith('__'));
  const valueFallback = ['monthly_value', 'order_value', 'count', 'value'].map((k) => numericAttrs.find((a) => a.name === k)?.name).find(Boolean) || numericAttrs[0]?.name || '';
  const valueDefault = fieldPick(d.valueField, pLayer, valueFallback, true);
  const labelFallback = ['zone_name', 'habitat_name', 'name', 'label'].map((k) => zLayer?.attributes?.find((a) => a.name === k)?.name).find(Boolean) || '';
  const labelDefault = fieldPick(d.labelField, zLayer, labelFallback, true);
  const field = (label, key, html) => `<label class="ts-param-field" for="ts-op-${key}">${esc(label)}${html}</label>`;
  let html = `<p class="ts-card-note">${esc(OP_PARAM_HINTS[op] || '')}</p><div class="ts-param-grid">`;
  if (op === 'classify-points' || op === 'spatial-join') {
    html += field('Points layer', 'points', `<select id="ts-op-points" data-op-key="points">${layerOptionsHtml(pointsSel, ['Point'])}</select>`);
    html += field('Polygon zones/target layer', 'zones', `<select id="ts-op-zones" data-op-key="zones">${layerOptionsHtml(zonesSel, ['Polygon'])}</select>`);
    html += field('Numeric value attribute (optional)', 'valueField', `<select id="ts-op-value" data-op-key="valueField">${fieldOptions(pointsSel, valueDefault, true)}</select>`);
    html += field('Zone label attribute', 'labelField', `<select id="ts-op-label" data-op-key="labelField">${fieldOptions(zonesSel, labelDefault, true)}</select>`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || (op === 'spatial-join' ? 'spatial-join-result' : 'classified-points'))}" maxlength="60" />`);
  } else if (op === 'buffer') {
    const sel = layerPick(d.input, anyDef?.id);
    html += field('Input layer', 'input', `<select id="ts-op-input" data-op-key="input">${layerOptionsHtml(sel, ['Point', 'Line', 'Polygon'])}</select>`);
    html += field('Radius (meters)', 'radiusMeters', `<input type="number" id="ts-op-radius" data-op-key="radiusMeters" min="1" max="500000" step="1" value="${esc(d.radiusMeters ?? 500)}" />`);
    html += field('Segments per quadrant', 'segments', `<input type="number" id="ts-op-segments" data-op-key="segments" min="4" max="32" step="1" value="${esc(d.segments ?? 16)}" />`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'buffer-zones')}" maxlength="60" />`);
  } else if (op === 'nearest') {
    const tsel = layerPick(d.targets, linesDef?.id);
    html += field('Source points layer', 'points', `<select id="ts-op-points" data-op-key="points">${layerOptionsHtml(pointsSel, ['Point'])}</select>`);
    html += field('Target geometry layer', 'targets', `<select id="ts-op-targets" data-op-key="targets">${layerOptionsHtml(tsel, ['Line', 'Polygon', 'Point'])}</select>`);
    html += field('Max distance (meters, optional)', 'maxDistanceMeters', `<input type="number" id="ts-op-maxdist" data-op-key="maxDistanceMeters" min="1" max="1000000" step="1" value="${esc(d.maxDistanceMeters ?? 5000)}" />`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'nearest-neighbors')}" maxlength="60" />`);
  } else if (op === 'intersection') {
    const a = layerPick(d.layerA, zonesDef?.id);
    const b = layerPick(d.layerB, state.layers.find((l) => l.id !== a && l.summary.geometryFamily === 'Polygon')?.id);
    html += field('Polygon layer A', 'layerA', `<select id="ts-op-layera" data-op-key="layerA">${layerOptionsHtml(a, ['Polygon'])}</select>`);
    html += field('Polygon layer B', 'layerB', `<select id="ts-op-layerb" data-op-key="layerB">${layerOptionsHtml(b, ['Polygon'])}</select>`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'polygon-intersection')}" maxlength="60" />`);
  } else if (op === 'union') {
    html += field('Polygon layer', 'layer', `<select id="ts-op-layer" data-op-key="layer">${layerOptionsHtml(layerPick(d.layer, zonesDef?.id), ['Polygon'])}</select>`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'polygon-union')}" maxlength="60" />`);
  } else if (op === 'aggregate') {
    const sel = layerPick(d.layer, anyDef?.id);
    const l = layerById(sel);
    const groupFallback = l?.attributes?.find((a) => !a.name.startsWith('__'))?.name || '';
    const groupDefault = attrExists(l, d.groupBy) ? d.groupBy : groupFallback;
    const aggValueDefault = fieldPick(d.valueField, l, '', true);
    html += field('Layer', 'layer', `<select id="ts-op-layer" data-op-key="layer">${layerOptionsHtml(sel)}</select>`);
    html += field('Group-by attribute', 'groupBy', `<select id="ts-op-group" data-op-key="groupBy">${fieldOptions(sel, groupDefault, false)}</select>`);
    html += field('Numeric value attribute (optional)', 'valueField', `<select id="ts-op-value" data-op-key="valueField">${fieldOptions(sel, aggValueDefault, true)}</select>`);
    html += field('Output table name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'aggregate-summary')}" maxlength="60" />`);
    html += `<label class="ts-check-line"><input type="checkbox" id="ts-op-include-unmatched" data-op-key="includeUnmatched" ${d.includeUnmatched !== false ? 'checked' : ''} /> Include unmatched features</label>`;
    void l;
  } else if (op === 'filter') {
    const sel = layerPick(d.layer, anyDef?.id);
    const fltLayer = layerById(sel);
    const attrDefault = attrExists(fltLayer, d.attrField) ? d.attrField : '';
    html += field('Layer', 'layer', `<select id="ts-op-layer" data-op-key="layer">${layerOptionsHtml(sel)}</select>`);
    html += field('Attribute field (optional)', 'attrField', `<select id="ts-op-attr-field" data-op-key="attrField">${fieldOptions(sel, attrDefault, true)}</select>`);
    html += field('Operator', 'attrOp', `<select id="ts-op-attr-op" data-op-key="attrOp">${FILTER_OPERATORS.map((o) => `<option value="${esc(o)}" ${(d.attrOp || '=') === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`);
    html += field('Attribute value', 'attrValue', `<input type="text" id="ts-op-attr-value" data-op-key="attrValue" value="${esc(d.attrValue || '')}" maxlength="160" />`);
    html += field('BBox west (optional)', 'west', `<input type="number" id="ts-op-west" data-op-key="west" step="0.0001" value="${esc(d.west || '')}" />`);
    html += field('BBox south', 'south', `<input type="number" id="ts-op-south" data-op-key="south" step="0.0001" value="${esc(d.south || '')}" />`);
    html += field('BBox east', 'east', `<input type="number" id="ts-op-east" data-op-key="east" step="0.0001" value="${esc(d.east || '')}" />`);
    html += field('BBox north', 'north', `<input type="number" id="ts-op-north" data-op-key="north" step="0.0001" value="${esc(d.north || '')}" />`);
    html += field('Output layer name', 'outputName', `<input type="text" id="ts-op-name" data-op-key="outputName" value="${esc(d.outputName || 'filtered-layer')}" maxlength="60" />`);
  }
  html += '</div>';
  wrap.innerHTML = html;
  void pLayer; void zLayer;
}

function readOpParams() {
  captureOpDraft();
  const op = state.op;
  const d = state.opDrafts[op] || {};
  const layer = (id) => {
    const l = layerById(id);
    if (!l) throw new Error('Select a valid layer for every required layer field.');
    return l;
  };
  if (op === 'classify-points' || op === 'spatial-join') {
    const points = layer(d.points);
    const zones = layer(d.zones);
    if (points.summary.geometryFamily !== 'Point') throw new Error('Points layer must contain Point geometry.');
    if (zones.summary.geometryFamily !== 'Polygon') throw new Error('Zones/target layer must contain Polygon geometry.');
    return { points, zones, valueField: d.valueField || null, labelField: d.labelField || null, outputName: String(d.outputName || 'classified-points').trim().slice(0, 60) };
  }
  if (op === 'buffer') {
    const input = layer(d.input);
    const radius = Number(d.radiusMeters);
    const segments = Number(d.segments ?? 16);
    if (!Number.isFinite(radius) || radius < 1 || radius > 500000) throw new Error('Buffer radius must be 1..500000 meters.');
    if (!Number.isInteger(segments) || segments < 4 || segments > 32) throw new Error('Segments must be integer 4..32.');
    return { layer: input, radiusMeters: radius, segments, outputName: String(d.outputName || 'buffer-zones').trim().slice(0, 60) };
  }
  if (op === 'nearest') {
    const points = layer(d.points); const targets = layer(d.targets);
    if (points.summary.geometryFamily !== 'Point') throw new Error('Source layer must contain Point geometry.');
    const maxD = d.maxDistanceMeters === '' || d.maxDistanceMeters == null ? null : Number(d.maxDistanceMeters);
    if (maxD !== null && (!Number.isFinite(maxD) || maxD < 1 || maxD > 1000000)) throw new Error('Max distance must be 1..1000000 meters or blank.');
    return { points, targets, maxDistanceMeters: maxD, outputName: String(d.outputName || 'nearest-neighbors').trim().slice(0, 60) };
  }
  if (op === 'intersection') {
    const layerA = layer(d.layerA); const layerB = layer(d.layerB);
    if (layerA.summary.geometryFamily !== 'Polygon' || layerB.summary.geometryFamily !== 'Polygon') throw new Error('Intersection requires two polygon layers.');
    return { layerA, layerB, outputName: String(d.outputName || 'polygon-intersection').trim().slice(0, 60) };
  }
  if (op === 'union') {
    const l = layer(d.layer);
    if (l.summary.geometryFamily !== 'Polygon') throw new Error('Union requires a polygon layer.');
    return { layer: l, outputName: String(d.outputName || 'polygon-union').trim().slice(0, 60) };
  }
  if (op === 'aggregate') {
    const l = layer(d.layer);
    if (!d.groupBy) throw new Error('Choose a group-by attribute.');
    return { layer: l, groupBy: d.groupBy, valueField: d.valueField || null, includeUnmatched: Boolean(d.includeUnmatched), outputName: String(d.outputName || 'aggregate-summary').trim().slice(0, 60) };
  }
  if (op === 'filter') {
    const l = layer(d.layer);
    const nums = ['west', 'south', 'east', 'north'].map((k) => (d[k] === '' || d[k] == null ? null : Number(d[k])));
    const hasBbox = nums.every((v) => v !== null);
    if (nums.some((v) => v !== null) && !hasBbox) throw new Error('Provide all four bbox values (west, south, east, north) or leave all blank.');
    let bbox = null;
    if (hasBbox) {
      if (!(nums[0] >= -180 && nums[2] <= 180 && nums[1] >= -90 && nums[3] <= 90 && nums[0] < nums[2] && nums[1] < nums[3])) throw new Error('Invalid WGS84 bbox: require west<east, south<north within [-180,180]/[-90,90].');
      bbox = nums;
    }
    let attribute = null;
    if (d.attrField) {
      if (!d.attrOp) throw new Error('Choose an attribute operator.');
      attribute = { field: d.attrField, operator: d.attrOp, value: d.attrOp === 'exists' ? undefined : d.attrValue };
    }
    if (!bbox && !attribute) throw new Error('Provide a bounding box and/or attribute condition.');
    return { layer: l, bbox, attribute, outputName: String(d.outputName || 'filtered-layer').trim().slice(0, 60) };
  }
  throw new Error(`Unsupported operation "${op}".`);
}

async function runEngineOperation(op, params) {
  const engine = state.engine;
  switch (op) {
    case 'classify-points': return engine.classifyPoints(params.points, params.zones, { valueField: params.valueField, labelField: params.labelField });
    case 'spatial-join': return engine.spatialJoin(params.points, params.zones, { valueField: params.valueField, labelField: params.labelField });
    case 'buffer': return engine.bufferLayer(params.layer, { radiusMeters: params.radiusMeters, segments: params.segments });
    case 'nearest': return engine.nearestFeatures(params.points, params.targets, { maxDistanceMeters: params.maxDistanceMeters });
    case 'intersection': return engine.intersectPolygons(params.layerA, params.layerB);
    case 'union': return engine.unionPolygons(params.layer);
    case 'aggregate': return engine.aggregateLayer(params.layer, { groupBy: params.groupBy, valueField: params.valueField, includeUnmatched: params.includeUnmatched });
    case 'filter': return engine.filterLayer(params.layer, { bbox: params.bbox, attribute: params.attribute });
    default: throw new Error(`Unsupported operation "${op}".`);
  }
}

function resultToOutcome(op, params, res, wallMs) {
  const summary = { ...res.summary, op, params: { ...params, points: params.points?.name, zones: params.zones?.name, layer: params.layer?.name, layerA: params.layerA?.name, layerB: params.layerB?.name, targets: params.targets?.name, input: params.input?.name }, wallMs: Number(wallMs.toFixed(2)) };
  let layer = null;
  let table = null;
  if (res.resultLayer) {
    const rawName = summary.outputName || params.outputName || res.resultLayer.name || op;
    layer = addLayer({
      ...res.resultLayer,
      name: rawName,
      sourceName: `${op} result`,
      format: 'result',
      crs: 'EPSG:4326',
      warnings: res.resultLayer.warnings || [],
    }, { result: true, op, summary, stepId: params.stepId || null, color: op === 'buffer' || op === 'intersection' || op === 'union' ? '#9a5a2c' : '#6d3d70' });
    state.activeLayerId = layer.id;
    state.selected = null;
  }
  if (res.resultTable) table = { ...res.resultTable, outputName: params.outputName || 'aggregate-summary' };
  return { op, params, summary, resultLayerId: layer?.id || null, table, wallMs };
}

function renderAnalysisResults() {
  const badge = $('ts-results-badge');
  const el = $('ts-analysis-results');
  const outcome = state.analysis.result;
  $('btn-export-result-geojson').disabled = !outcome?.resultLayerId;
  $('btn-export-result-csv').disabled = !outcome?.resultLayerId;
  $('btn-export-result-json').disabled = !outcome;
  $('btn-export-history').disabled = !state.analysis.history.length;
  if (!outcome) {
    badge.textContent = 'no result';
    badge.className = 'ts-badge mono';
    el.textContent = 'Run an operation to view summaries, zone totals, unmatched features and export links.';
    return;
  }
  const s = outcome.summary || {};
  badge.textContent = `${outcome.op} · ${fmtMs(outcome.wallMs)}`;
  badge.className = 'ts-badge mono is-ok';
  const tiles = [];
  const tile = (label, val) => tiles.push(`<div><span class="ts-summary-val">${esc(val)}</span><span class="ts-summary-label">${esc(label)}</span></div>`);
  if (s.matchedCount !== undefined) { tile('matched', s.matchedCount); tile('unmatched', s.unmatchedCount); }
  if (s.invalidSkipped) tile('invalid skipped', s.invalidSkipped);
  if (s.zoneTotals) tile('zones', s.zoneTotals.length);
  if (s.matchedValue != null) tile('matched value', fmtNum(s.matchedValue, 2));
  if (s.unmatchedValue != null) tile('unmatched value', fmtNum(s.unmatchedValue, 2));
  if (s.radiusMeters != null) { tile('radius m', s.radiusMeters); tile('area km²', fmtNum(s.totalBufferAreaKm2, 3)); }
  if (s.withinMaxCount !== undefined) { tile('within max', `${s.withinMaxCount}/${s.sourceCount}`); tile('mean distance', s.meanNearestDistanceMeters != null ? fmtKm(s.meanNearestDistanceMeters) : '—'); }
  if (s.intersections !== undefined) { tile('intersections', s.intersections); tile('total area km²', fmtNum(s.totalAreaKm2, 3)); }
  if (s.unionAreaKm2 !== undefined) { tile('union area km²', fmtNum(s.unionAreaKm2, 3)); tile('inputs', s.inputFeatures); }
  if (s.kept !== undefined) { tile('kept', s.kept); tile('removed', s.removed); }
  if (s.groupCount !== undefined) { tile('groups', s.groupCount); tile('input features', s.inputFeatures); }
  tile('query time', s.queryMs != null ? `${s.queryMs} ms` : `${outcome.summary.stats?.queryMs ?? '—'}`);
  let html = `<div class="ts-summary-grid">${tiles.join('')}</div>`;
  if (s.matchPredicate) html += `<p class="ts-result-note">${esc(s.matchPredicate)}</p>`;
  if (s.method) html += `<p class="ts-result-note">${esc(s.method)}</p>`;
  if (s.projection) html += `<p class="ts-result-note">Projection: ${esc(s.projection.kind)} · origin ${s.projection.origin.join(', ')} — ${esc(s.projection.note)}</p>`;
  if (s.zoneTotals?.length) {
    html += `<details class="ts-details" open><summary>Zone counts and value totals</summary><div class="ts-table-wrap ts-results-table"><table class="ts-mini-table"><thead><tr><th scope="col">zone_id</th><th scope="col">zone_name</th><th scope="col">point_count</th><th scope="col">total_value</th></tr></thead><tbody>${s.zoneTotals.map((z) => `<tr><td class="mono">${esc(z.zone_id)}</td><td>${esc(z.zone_name)}</td><td>${esc(z.point_count)}</td><td>${esc(z.total_value ?? '—')}</td></tr>`).join('')}</tbody></table></div></details>`;
  }
  if (s.unmatchedIds?.length) {
    html += `<details class="ts-details" open><summary>Unmatched features (${s.unmatchedIds.length})</summary><div class="ts-unmatched-list">${esc(s.unmatchedIds.join(', '))}</div></details>`;
  }
  if (s.groups?.length) {
    html += `<details class="ts-details" open><summary>Aggregation groups</summary><div class="ts-table-wrap ts-results-table"><table class="ts-mini-table"><thead><tr><th scope="col">group</th><th scope="col">features</th><th scope="col">total</th><th scope="col">mean</th><th scope="col">min</th><th scope="col">max</th></tr></thead><tbody>${s.groups.map((g) => `<tr><td>${esc(g.group_key)}</td><td>${esc(g.feature_count)}</td><td>${esc(g.total_value ?? '—')}</td><td>${esc(g.mean_value ?? '—')}</td><td>${esc(g.min_value ?? '—')}</td><td>${esc(g.max_value ?? '—')}</td></tr>`).join('')}</tbody></table></div></details>`;
  }
  if (outcome.resultLayerId) {
    const rl = layerById(outcome.resultLayerId);
    html += `<p class="ts-result-note">Result layer added to map and attribute table: <strong>${esc(rl?.name || outcome.resultLayerId)}</strong> (${rl?.summary?.validCount ?? 0} valid / ${rl?.summary?.featureCount ?? 0} features).</p>`;
  }
  el.innerHTML = html;
  $('ts-history-count').textContent = `(${state.analysis.history.length})`;
  $('ts-analysis-history').innerHTML = state.analysis.history.length
    ? state.analysis.history.map((h, i) => `<div class="ts-history-item">#${i + 1} ${esc(h.op)} · ${esc(h.stamp)} · wall ${fmtMs(h.wallMs)} · query ${h.summary?.queryMs ?? '—'} ms · engine ${esc(h.engine?.duckdbVersion || '—')} · dataEgress 0 B${h.summary?.matchedCount != null ? ` · matched ${h.summary.matchedCount}/${h.summary.matchedCount + h.summary.unmatchedCount}` : ''}</div>`).join('')
    : '<p class="ts-card-note">No analysis receipts yet.</p>';
}

async function runAnalysis() {
  if (state.analysis.running) return;
  let params;
  try { params = readOpParams(); } catch (err) { setStatus($('ts-analysis-status'), err instanceof Error ? err.message : String(err), 'error'); return; }
  const op = state.op;
  state.analysis.running = true;
  state.analysis.cancelRequested = false;
  $('btn-run-op').disabled = true;
  $('btn-cancel-op').disabled = false;
  setStatus($('ts-analysis-status'), `Running ${op} in isolated DuckDB Spatial worker…`, '');
  const t0 = performance.now();
  try {
    await ensureEngine();
    if (state.analysis.cancelRequested || !state.engine) throw new Error('Cancelled');
    const res = await runEngineOperation(op, params);
    if (state.analysis.cancelRequested) throw new Error('Cancelled');
    const wallMs = performance.now() - t0;
    const outcome = resultToOutcome(op, params, res, wallMs);
    outcome.engine = state.engineInfo ? { duckdbVersion: state.engineInfo.duckdbVersion, initMs: state.engineInfo.initMs, verifiedSpatialSha256: state.engineInfo.verifiedSpatialSha256 } : null;
    outcome.stamp = new Date().toISOString();
    state.analysis.result = outcome;
    state.analysis.outcomes.push(outcome);
    state.analysis.history.push({ op, wallMs: outcome.wallMs, summary: { ...outcome.summary, unmatched: undefined }, stamp: outcome.stamp, engine: outcome.engine });
    renderAll();
    renderAnalysisResults();
    updateGroundTruthPanel();
    setStatus($('ts-analysis-status'), `${OPS[op].label} completed in ${fmtMs(wallMs)} (DuckDB query ${outcome.summary.queryMs ?? 0} ms) · result layer ${outcome.resultLayerId || outcome.table?.outputName || 'summary'}. Workflow data egress: 0 B.`, 'ok');
  } catch (err) {
    if (state.analysis.cancelRequested || (err instanceof Error && err.message === 'Cancelled')) {
      setStatus($('ts-analysis-status'), `Analysis cancelled; local worker terminated. Re-initialize automatically on next operation.`, 'warn');
      renderAll();
    } else {
      setStatus($('ts-analysis-status'), `Spatial operation failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  } finally {
    state.analysis.running = false;
    state.analysis.cancelRequested = false;
    $('btn-run-op').disabled = false;
    $('btn-cancel-op').disabled = true;
    renderRunAvailability();
  }
}

function renderRunAvailability() {
  $('btn-run-op').disabled = state.analysis.running;
  $('btn-cancel-op').disabled = !state.analysis.running;
  $('btn-run-benchmark').disabled = state.benchmarkRunning;
  $('btn-replay-recipe').disabled = state.recipeRunning;
}

/* ---------------- Recipes ---------------- */

function setRecipeTemplate(templateId) {
  const tpl = recipeTemplates().find((r) => r.id === templateId);
  if (!tpl) return;
  const parsed = parseRecipe(tpl);
  if (!parsed.ok) return;
  state.recipe = parsed.recipe;
  state.recipeTemplateId = templateId;
  $('ts-recipe-template').value = templateId;
  $('ts-recipe-json').value = JSON.stringify(state.recipe, null, 2);
  autoMapRecipeRoles();
  renderRecipeRoles();
  updateRecipeMeta();
}

function autoMapRecipeRoles() {
  const mapping = {};
  for (const inp of state.recipe.inputs) {
    const accept = inp.geometry === 'Any' ? ['Point', 'Line', 'Polygon'] : [inp.geometry];
    let candidates = state.layers.filter((l) => accept.includes(l.summary.geometryFamily) || l.summary.geometryFamily === 'Mixed');
    let pick = null;
    const role = inp.id.toLowerCase();
    if (role.includes('zone') || role.includes('territory') || role.includes('territor') || role.includes('habitat')) pick = candidates.find((l) => /zone|territ|habitat/i.test(l.name));
    if (!pick && (role.includes('target') || role.includes('water') || role.includes('line'))) pick = candidates.find((l) => /water|stream|creek|line/i.test(l.name));
    if (!pick && (role.includes('point') || role.includes('obs') || role.includes('customer') || role.includes('order'))) pick = candidates.find((l) => /customer|order|obs|point/i.test(l.name));
    if (!pick) pick = candidates.find((l) => !l.result) || candidates[0] || null;
    if (pick) mapping[inp.id] = pick.id;
  }
  state.recipeMapping = mapping;
}

function renderRecipeRoles() {
  const wrap = $('ts-recipe-roles');
  const inputs = state.recipe.inputs || [];
  $('ts-recipe-meta').textContent = `${RECIPE_SCHEMA} · ${recipeSummary(state.recipe).steps}`;
  if (!inputs.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = `<h4>Map recipe input roles to current layers</h4>${inputs
    .map((inp) => {
      const opts = ['<option value="">— choose layer —</option>', ...state.layers.map((l) => `<option value="${esc(l.id)}" ${state.recipeMapping[inp.id] === l.id ? 'selected' : ''}>${esc(l.name)} (${esc(l.summary.geometryFamily)}, ${l.summary.validCount} valid)</option>`)].join('');
      return `<label class="ts-recipe-role" for="ts-role-${esc(inp.id)}"><span><strong>${esc(inp.label)}</strong> <span class="mono">(${esc(inp.id)} · ${esc(inp.geometry)})</span></span><select id="ts-role-${esc(inp.id)}" data-role-id="${esc(inp.id)}">${opts}</select></label>`;
    })
    .join('')}`;
}

function updateRecipeMeta() {
  try {
    $('ts-recipe-meta').textContent = `${RECIPE_SCHEMA} · ${state.recipe.id} v${state.recipe.version} · ${state.recipe.steps.length} step(s)`;
  } catch { /* ignore */ }
}

function applyRecipeFromText() {
  let raw;
  try { raw = parseJsonText($('ts-recipe-json').value); } catch (err) { setStatus($('ts-recipe-status'), `Recipe rejected: ${err instanceof Error ? err.message : String(err)}`, 'error'); return false; }
  const parsed = parseRecipe(raw);
  if (!parsed.ok) { setStatus($('ts-recipe-status'), `Recipe rejected: ${parsed.errors.slice(0, 8).join(' ')}`, 'error'); return false; }
  state.recipe = parsed.recipe;
  state.recipeTemplateId = parsed.recipe.id;
  if (![...$('ts-recipe-template').options].some((o) => o.value === parsed.recipe.id)) {
    const opt = document.createElement('option');
    opt.value = parsed.recipe.id;
    opt.textContent = `${parsed.recipe.name} (custom)`;
    $('ts-recipe-template').appendChild(opt);
  }
  $('ts-recipe-template').value = parsed.recipe.id;
  $('ts-recipe-json').value = JSON.stringify(state.recipe, null, 2);
  for (const role of Object.keys(state.recipeMapping)) if (!state.recipe.inputs.some((i) => i.id === role)) delete state.recipeMapping[role];
  autoMapRecipeRoles();
  renderRecipeRoles();
  updateRecipeMeta();
  setStatus($('ts-recipe-status'), `Recipe “${state.recipe.name}” validated locally (${state.recipe.inputs.length} input role(s), ${state.recipe.steps.length} step(s)). Map roles to current layers and replay.`, 'ok');
  return true;
}

function resolveRecipeRef(ref, stepResults) {
  if (typeof ref !== 'string') return null;
  if (ref.startsWith('input:')) {
    const role = ref.slice(6);
    const lid = state.recipeMapping[role];
    const layer = layerById(lid);
    if (!layer) throw new Error(`Recipe role "${role}" is not mapped to a layer.`);
    return { kind: 'layer', layer };
  }
  const sr = stepResults.get(ref);
  if (!sr) throw new Error(`Recipe reference "${ref}" does not point to an earlier step result.`);
  if (sr.kind !== 'layer') throw new Error(`Recipe reference "${ref}" is a table, not a geometry layer.`);
  if (sr.layer) return sr;
  const layer = layerById(sr.layerId);
  if (!layer) throw new Error(`Recipe step result "${ref}" is no longer available as a layer.`);
  return { kind: 'layer', layer, outcome: sr.outcome };
}

async function replayRecipe() {
  if (state.recipeRunning) return;
  let parsed;
  try { parsed = parseRecipe(parseJsonText($('ts-recipe-json').value)); } catch (err) { setStatus($('ts-recipe-status'), `Recipe replay rejected: ${err instanceof Error ? err.message : String(err)}`, 'error'); return; }
  if (!parsed.ok) { setStatus($('ts-recipe-status'), `Recipe replay rejected: ${parsed.errors.slice(0, 6).join(' ')}`, 'error'); return; }
  state.recipe = parsed.recipe;
  updateRecipeMeta();
  const mappingCheck = validateRecipeReferences(state.recipe, state.recipeMapping);
  if (!mappingCheck.ok) { setStatus($('ts-recipe-status'), `Recipe replay needs layer mappings: ${mappingCheck.errors.join(' ')}`, 'error'); return; }
  state.recipeRunning = true;
  state.recipeCancel = false;
  renderRunAvailability();
  setStatus($('ts-recipe-status'), `Replaying recipe “${state.recipe.name}” locally (${state.recipe.steps.length} step(s))…`, '');
  const t0 = performance.now();
  const stepResults = new Map();
  const outcomes = [];
  const resultItems = [];
  try {
    await ensureEngine();
    for (const step of state.recipe.steps) {
      if (state.recipeCancel) throw new Error('Cancelled');
      const p = step.params;
      let params;
      let stepOp = step.op;
      if (step.op === 'classify-points' || step.op === 'spatial-join') {
        const points = resolveRecipeRef(p.points, stepResults).layer;
        const zones = resolveRecipeRef(p.zones, stepResults).layer;
        params = { points, zones, valueField: p.valueField || null, labelField: p.labelField || null, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'buffer') {
        const input = resolveRecipeRef(p.input, stepResults).layer;
        params = { layer: input, radiusMeters: p.radiusMeters, segments: p.segments ?? 16, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'nearest') {
        const points = resolveRecipeRef(p.points, stepResults).layer;
        const targets = resolveRecipeRef(p.targets, stepResults).layer;
        params = { points, targets, maxDistanceMeters: p.maxDistanceMeters ?? null, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'intersection') {
        params = { layerA: resolveRecipeRef(p.layerA, stepResults).layer, layerB: resolveRecipeRef(p.layerB, stepResults).layer, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'union') {
        params = { layer: resolveRecipeRef(p.layer, stepResults).layer, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'aggregate') {
        params = { layer: resolveRecipeRef(p.layerRef, stepResults).layer, groupBy: p.groupBy, valueField: p.valueField || null, includeUnmatched: p.includeUnmatched !== false, outputName: p.outputName || step.id, stepId: step.id };
      } else if (step.op === 'filter') {
        params = { layer: resolveRecipeRef(p.layerRef, stepResults).layer, bbox: p.bbox || null, attribute: p.attribute || null, outputName: p.outputName || step.id, stepId: step.id };
      } else throw new Error(`Unsupported recipe operation "${step.op}".`);
      const s0 = performance.now();
      const res = await runEngineOperation(step.op, params);
      const wallMs = performance.now() - s0;
      const outcome = resultToOutcome(step.op, params, res, wallMs);
      outcomes.push(outcome);
      if (outcome.resultLayerId) stepResults.set(step.id, { kind: 'layer', layerId: outcome.resultLayerId, outcome });
      else if (outcome.table) stepResults.set(step.id, { kind: 'table', table: outcome.table, outcome });
      resultItems.push({ stepId: step.id, op: step.op, outcome, layer: outcome.resultLayerId ? layerById(outcome.resultLayerId) : null, summary: outcome.summary });
      setStatus($('ts-recipe-status'), `Replayed step ${step.id} (${step.op}) in ${fmtMs(wallMs)}…`, '');
    }
    const totalMs = performance.now() - t0;
    state.recipeOutcomes = outcomes;
    state.recipeResults = resultItems;
    state.analysis.outcomes = [...state.analysis.outcomes, ...outcomes];
    renderAll();
    renderRecipeResults();
    updateGroundTruthPanel();
    const lastLayer = resultItems.filter((r) => r.layer).pop()?.layer;
    if (lastLayer) { state.activeLayerId = lastLayer.id; renderAll(); }
    setStatus($('ts-recipe-status'), `Recipe “${state.recipe.name}” replayed: ${outcomes.length} step(s) in ${fmtMs(totalMs)}, ${outcomes.filter((o) => o.resultLayerId).length} result layer(s), ${outcomes.filter((o) => o.table).length} table(s). Deterministic local engine; 0 AI calls; 0 B location egress.`, 'ok');
  } catch (err) {
    if (state.recipeCancel) setStatus($('ts-recipe-status'), 'Recipe replay cancelled.', 'warn');
    else setStatus($('ts-recipe-status'), `Recipe replay failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    state.recipeRunning = false;
    renderRunAvailability();
  }
}

function renderRecipeResults() {
  const el = $('ts-recipe-results');
  const count = $('ts-recipe-result-count');
  count.textContent = `(${state.recipeResults.length})`;
  if (!state.recipeResults.length) { el.innerHTML = '<p class="ts-card-note">No recipe replay yet.</p>'; return; }
  el.innerHTML = state.recipeResults
    .map((r, i) => {
      const s = r.summary || {};
      const bits = [`step ${r.stepId}`, OPS[r.op]?.label || r.op, fmtMs(r.outcome.wallMs), `query ${s.queryMs ?? 0} ms`];
      let body = '';
      if (s.zoneTotals) body += `<div class="ts-table-wrap ts-results-table"><table class="ts-mini-table"><thead><tr><th scope="col">zone</th><th scope="col">count</th><th scope="col">total</th></tr></thead><tbody>${s.zoneTotals.map((z) => `<tr><td>${esc(z.zone_id)} ${esc(z.zone_name)}</td><td>${esc(z.point_count)}</td><td>${esc(z.total_value ?? '—')}</td></tr>`).join('')}</tbody></table></div>`;
      if (s.groups) body += `<div class="ts-table-wrap ts-results-table"><table class="ts-mini-table"><thead><tr><th scope="col">group</th><th scope="col">features</th><th scope="col">total</th></tr></thead><tbody>${s.groups.map((g) => `<tr><td>${esc(g.group_key)}</td><td>${esc(g.feature_count)}</td><td>${esc(g.total_value ?? '—')}</td></tr>`).join('')}</tbody></table></div>`;
      if (s.unmatchedIds?.length) body += `<div class="ts-unmatched-list">unmatched: ${esc(s.unmatchedIds.join(', '))}</div>`;
      if (s.withinMaxCount !== undefined) body += `<p class="ts-result-note">matched ${s.matchedCount}/${s.sourceCount} · within max ${s.withinMaxCount} · min ${fmtKm(s.minDistanceMeters)} · max ${fmtKm(s.maxNearestDistanceMeters)}</p>`;
      if (s.kept !== undefined) body += `<p class="ts-result-note">kept ${s.kept} / removed ${s.removed}</p>`;
      if (r.layer) body += `<p class="ts-result-note">result layer: ${esc(r.layer.name)} (${r.layer.summary.validCount} features)</p>`;
      return `<div class="ts-history-item"><strong>#${i + 1} ${esc(bits.join(' · '))}</strong>${body ? `<div class="ts-recipe-results">${body}</div>` : ''}</div>`;
    })
    .join('');
}

/* ---------------- AI recipe drafting ---------------- */

function validateAiRecipe(raw, model) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'], recipe: null };
  if (!raw.recipe || typeof raw.recipe !== 'object' || Array.isArray(raw.recipe)) return { ok: false, errors: ['AI candidate missing recipe object.'], recipe: null };
  const r = clone(raw.recipe);
  if (!r.schema) r.schema = RECIPE_SCHEMA;
  if (!r.id) r.id = slugifyRecipeId(raw.name || r.name || 'ai-spatial-recipe');
  if (!r.name) r.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : 'AI spatial recipe';
  if (!r.description) r.description = typeof raw.description === 'string' ? raw.description.slice(0, 800) : 'AI-authored TerraScope recipe.';
  if (!r.version) r.version = RECIPE_VERSION;
  r.createdWith = { mode: 'ai-assisted', model };
  r.createdAt = new Date().toISOString();
  const parsed = parseRecipe(r);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.slice(0, 12), recipe: null };
  return { ok: true, errors: [], recipe: parsed.recipe };
}
function validateAiCandidateForReview(raw, model) {
  const res = validateAiRecipe(raw, model);
  return res.ok ? { ok: true, value: res.recipe, errors: [] } : { ok: false, errors: res.errors };
}
function aiSystemPrompt() {
  const templates = recipeTemplates().map((r) => ({ id: r.id, name: r.name, inputs: r.inputs.map((i) => `${i.id}:${i.geometry}`), steps: r.steps.map((s) => `${s.id}:${s.op}`) }));
  const ops = Object.entries(OPS).map(([id, d]) => ({ id, label: d.label, outputKind: d.outputKind }));
  return [
    'You design TerraScope (WT-008) declarative spatial-analysis recipes. Return only JSON matching the schema; never output JavaScript, code, coordinates, addresses, feature records or markdown.',
    `Recipe envelope: schema="${RECIPE_SCHEMA}", id (lowercase letters/numbers/hyphens), name, description, version="${RECIPE_VERSION}", inputs: [{id (lowercase identifier), label, geometry: "Point"|"Line"|"Polygon"|"Any", required: boolean}], steps: [{id (lowercase identifier), op, label optional, params object}]. Maximum 6 input roles, 10 steps. Steps may reference "input:<role>" or an earlier step id; classify/spatial-join need point input + polygon zones; nearest can target Point/Line/Polygon; buffer outputs Polygon; intersection/union require Polygon; aggregate produces a table; filter takes optional bbox [west,south,east,north] WGS84 and/or attribute {field,operator in "=,!=,>,>=,<,<=,contains,exists",value}.`,
    `Operations: ${JSON.stringify(ops)}. Supported filter operators: ${FILTER_OPERATORS.join(', ')}.`,
    `Step parameter shapes: classify-points/spatial-join {points, zones, valueField?, labelField?, outputName?}; buffer {input, radiusMeters 1..500000, segments? 4..32, outputName?}; nearest {points, targets, maxDistanceMeters? 1..1000000, outputName?}; intersection {layerA, layerB, outputName?}; union {layer, outputName?}; aggregate {layerRef, groupBy, valueField?, outputName?, includeUnmatched?}; filter {layerRef, bbox?, attribute?, outputName?}.`,
    `Example recipe structures (do not copy coordinates): ${JSON.stringify(templates)}.`,
    'Never invent capabilities or operation names. Never include feature coordinates, addresses, customer records or executable code. Recipes are generic operation graphs only; users map input roles to layers at runtime.',
  ].join('\n');
}
async function generateAiDraft() {
  const controller = $('ts-ai-config')?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) { setStatus($('ai-status'), 'Describe the spatial recipe you want drafted first.', 'error'); return; }
  if (!controller?.credentialStore.getKey()) { setStatus($('ai-status'), 'No session OpenRouter key configured. Manual map, spatial analysis and recipes work without AI; expand configuration to add a BYOK key.', 'error'); return; }
  const model = controller.activeModel?.();
  if (!model) { setStatus($('ai-status'), 'Choose a model in OpenRouter configuration first.', 'error'); return; }
  const includeLayers = Boolean($('ai-include-layers')?.checked);
  let metadataContext = '';
  if (includeLayers) {
    const metadata = state.layers.map((l) => ({
      name: l.name, format: l.format, geometryFamily: l.summary.geometryFamily, featureCount: l.features.length,
      attributes: l.attributes.map((a) => ({ name: a.name, type: a.type })),
    }));
    metadataContext = `\n\nCurrent layer metadata (names/geometry/attribute schemas only — no coordinates, addresses or feature records):\n${JSON.stringify(metadata)}`;
  }
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, model) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'Requesting declarative spatial recipe candidate via experimental BYOK OpenRouter (no coordinates, addresses or feature records sent)…');
  try {
    const res = await controller.provider.complete({
      model, temperature: 0, maxOutputTokens: 2400, reasoningDisabled: true,
      messages: [{ role: 'system', content: aiSystemPrompt() }, { role: 'user', content: `Spatial recipe request: ${request}${metadataContext}` }],
      responseSchema: {
        name: 'terrascope_recipe_candidate',
        schema: {
          type: 'object', additionalProperties: false, required: ['name', 'description', 'recipe'],
          properties: {
            name: { type: 'string', minLength: 2, maxLength: 120 },
            description: { type: 'string', minLength: 5, maxLength: 600 },
            recipe: { type: 'object', additionalProperties: true },
          },
        },
      },
    });
    if (!res.ok) { setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error'); return; }
    state.aiMeta = { model, usage: res.usage || null };
    const proposal = state.aiReview.propose(res.parsed || {}, { model, usage: res.usage || null });
    const output = $('ai-output');
    output.hidden = false;
    const cost = res.usage ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}).` : 'Cost unavailable.';
    if (!proposal.ok) {
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul>${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="ts-card-note">${esc(cost)} Nothing was applied. Current recipe, layers and map are unchanged.</p>`;
      setStatus($('ai-status'), 'AI response failed declarative recipe validation; draft rejected.', 'error');
      return;
    }
    const cand = state.aiReview.pending.value;
    const summary = recipeSummary(cand);
    output.innerHTML = `<h4>${esc(proposal.raw?.name || cand.name)}</h4><p class="ts-card-note">Recipe “${esc(cand.name)}” · ${esc(cand.description)}</p>
      <div class="ts-ai-summary mono"><span>${cand.inputs.length} inputs</span><span>${cand.steps.length} steps</span><span>${esc(summary.inputs)}</span><span>${esc(summary.steps)}</span></div>
      <details class="ts-details"><summary>Review validated candidate recipe JSON before applying</summary><pre>${esc(JSON.stringify(cand, null, 2))}</pre></details>
      <p class="ts-card-note">${esc(cost)} Candidate is validated locally but NOT applied or replayed. Press “Apply validated recipe” to load it into the editor; map roles to layers and replay manually. AI is never invoked during spatial analysis or replay.</p>`;
    $('btn-ai-apply').disabled = false; $('btn-ai-reject').disabled = false;
    setStatus($('ai-status'), 'Validated AI-authored spatial recipe ready for review. Nothing applied or replayed yet.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}
function applyAiDraft() {
  const cand = state.aiReview.apply();
  if (!cand) return;
  $('btn-ai-apply').disabled = true; $('btn-ai-reject').disabled = true;
  state.recipe = clone(cand);
  state.recipeTemplateId = state.recipe.id;
  if (![...$('ts-recipe-template').options].some((o) => o.value === state.recipe.id)) {
    const opt = document.createElement('option');
    opt.value = state.recipe.id; opt.textContent = `${state.recipe.name} (AI-assisted)`;
    $('ts-recipe-template').appendChild(opt);
  }
  $('ts-recipe-template').value = state.recipe.id;
  $('ts-recipe-json').value = JSON.stringify(state.recipe, null, 2);
  state.recipeMapping = {};
  autoMapRecipeRoles();
  renderRecipeRoles();
  updateRecipeMeta();
  setStatus($('ai-status'), `AI-authored recipe “${state.recipe.name}” applied after explicit review and local validation. It has NOT been replayed; map roles to layers and press Replay recipe when ready.`, 'ok');
  setStatus($('ts-recipe-status'), `Loaded AI-assisted recipe “${state.recipe.name}” (${state.recipe.steps.length} step(s)). Review JSON, verify role mapping, then replay manually.`, 'ok');
}
function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true; $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI draft rejected. Current recipe and layers are unchanged.', '');
}

/* ---------------- Engine info, benchmark ---------------- */

function renderEngineInfo() {
  const el = $('ts-engine-info');
  const assetsEl = $('ts-engine-assets');
  const m = state.engineManifest;
  if (!m) { el.textContent = 'Runtime manifest not loaded.'; assetsEl.innerHTML = ''; return; }
  const info = state.engineInfo;
  if (info) {
    el.textContent = `Engine initialized locally: DuckDB ${info.duckdbVersion}, DuckDB Spatial loaded, ${fmtMs(info.initMs)} initialization (worker + WASM + extension). Spatial extension SHA-256 verified: ${info.verifiedSpatialSha256}. External workflow data egress: 0 B; tile requests: 0.`;
    el.className = 'ts-status is-ok';
  } else {
    el.textContent = `Engine not initialized yet. Lazy same-origin assets: ${m.assets.map((a) => `${a.role} ${fmtBytes(a.bytes)}`).join(' · ')}. Spatial extension is SHA-256 pinned (${m.spatialExtensionArchive.decodedSha256}).`;
    el.className = 'ts-status';
  }
  assetsEl.innerHTML = m.assets.map((a) => `<div class="ts-engine-asset">${esc(a.role)} · ${esc(a.path)} · ${fmtBytes(a.bytes)} · sha256 ${esc(a.sha256)}${a.verified ? ' · runtime-verified' : ' · build-pinned'}</div>`).join('');
}

function renderEngineEvaluation() {
  const rows = [
    ['DuckDB Spatial v1.1.1 (DuckDB-Wasm 1.29.0)', 'Spatial extension 22.81 MB raw + core gzip 7.03 MB; fits 25 MiB per-asset limit. MIT extension; bundles GEOS LGPL-2.1, GDAL MIT, PROJ MIT, Expat MIT, OpenSSL Apache-2.0. SQL joins/buffers/intersections/unions/distance, GDAL ST_Read Shapefile, signed official extension.', 'CHOSEN — full SQL spatial engine + GDAL Shapefile support within static-asset limit; SHA-256 verified and sandboxed.'],
    ['GDAL-WASM (gdal3.js 2.8.1)', '27 MB WASM + 11 MB data file (42 MB unpacked); LGPL-2.1-or-later.', 'Rejected — exceeds 25 MiB per-asset limit without heavy splitting; larger payload and driver surface than needed.'],
    ['GEOS-WASM 4.2.0', '1.95 MB WASM + 2.4 MB JS; LGPL-3.0-or-later; geometry operations only (no SQL engine or Shapefile/GDAL reader).', 'Rejected — lightweight fallback but would require reimplementing joins, aggregation, SQL and file parsing; DuckDB Spatial covers operations and Shapefile practical path.'],
  ];
  $('ts-engine-eval').innerHTML = rows.map((r) => `<tr><td><strong>${esc(r[0])}</strong></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('');
}

function makeBenchmarkData(count) {
  // Deterministic synthetic grid in the fictional service region.
  const zones = [
    { id: 'BZ-1', name: 'Bench NW', ring: [[-122.80, 45.50], [-122.70, 45.50], [-122.70, 45.55], [-122.80, 45.55], [-122.80, 45.50]], cx: -122.75, cy: 45.525 },
    { id: 'BZ-2', name: 'Bench NE', ring: [[-122.70, 45.50], [-122.60, 45.50], [-122.60, 45.55], [-122.70, 45.55], [-122.70, 45.50]], cx: -122.65, cy: 45.525 },
    { id: 'BZ-3', name: 'Bench SW', ring: [[-122.80, 45.45], [-122.70, 45.45], [-122.70, 45.50], [-122.80, 45.50], [-122.80, 45.45]], cx: -122.75, cy: 45.475 },
    { id: 'BZ-4', name: 'Bench SE', ring: [[-122.70, 45.45], [-122.60, 45.45], [-122.60, 45.50], [-122.70, 45.50], [-122.70, 45.45]], cx: -122.65, cy: 45.475 },
  ];
  const zoneFeatures = zones.map((z) => ({ id: z.id, geometry: { type: 'Polygon', coordinates: [z.ring] }, properties: { zone_id: z.id, zone_name: z.name }, invalid: false, invalidReasons: [] }));
  const points = [];
  let seed = 0x9e3779b9;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < count; i += 1) {
    const lon = -122.795 + rnd() * 0.19;
    const lat = 45.455 + rnd() * 0.09;
    points.push({ id: `P-${i + 1}`, geometry: { type: 'Point', coordinates: [geo.round6(lon), geo.round6(lat)] }, properties: { id: `P-${i + 1}`, value: Math.round(rnd() * 500) }, invalid: false, invalidReasons: [] });
  }
  return { zones: zoneFeatures, points };
}

async function runBenchmark() {
  if (state.benchmarkRunning) return;
  state.benchmarkRunning = true;
  renderRunAvailability();
  setStatus($('ts-benchmark-status'), 'Initializing DuckDB Spatial engine if needed and running spatial query benchmark (250, 1000, 4000 features)…');
  try {
    const init = await ensureEngine();
    const tInitStart = performance.now();
    void tInitStart;
    const counts = [250, 1000, 4000];
    const spatialRows = [];
    const zoneSource = { features: makeBenchmarkData(1).zones };
    for (const count of counts) {
      const data = makeBenchmarkData(count);
      const t0 = performance.now();
      const res = await state.engine.classifyPoints({ features: data.points }, zoneSource, { valueField: 'value', labelField: 'zone_name' });
      const wall = performance.now() - t0;
      const queryMs = res.summary.queryMs;
      if (res.summary.matchedCount !== count) throw new Error(`Benchmark expected ${count} matched features, got ${res.summary.matchedCount}.`);
      spatialRows.push({ phase: 'DuckDB Spatial query', count, queryMs, wallMs: Number(wall.toFixed(2)), throughput: Number((count / Math.max(0.001, queryMs / 1000)).toFixed(1)), wallThroughput: Number((count / Math.max(0.001, wall / 1000)).toFixed(1)), note: 'ST_Intersects point-in-polygon classification in worker; init measured once separately' });
      await sleep(0);
    }
    // Rendering benchmark (separate from spatial query): draw points on an offscreen cartographic canvas.
    const renderRows = [];
    for (const count of [500, 2000, 5000]) {
      const canvasOff = new OffscreenCanvas(800, 500);
      const rc = canvasOff.getContext('2d');
      let seed = 0x1234567;
      const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
      const pts = Array.from({ length: count }, () => ({ x: 20 + rnd() * 760, y: 20 + rnd() * 460, c: CATEGORY_COLORS[Math.floor(rnd() * CATEGORY_COLORS.length)] }));
      const times = [];
      for (let iter = 0; iter < 8; iter += 1) {
        const t0 = performance.now();
        rc.fillStyle = '#f5eedf'; rc.fillRect(0, 0, 800, 500);
        for (const p of pts) {
          rc.beginPath(); rc.arc(p.x, p.y, 2.2, 0, Math.PI * 2); rc.fillStyle = p.c; rc.fill();
        }
        rc.getImageData(0, 0, 1, 1);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const median = times[Math.floor(times.length / 2)];
      renderRows.push({ phase: 'Canvas 2D rendering (separate)', count, medianMs: Number(median.toFixed(2)), minMs: Number(times[0].toFixed(2)), throughput: Number((count / Math.max(0.001, median / 1000)).toFixed(0)), note: 'OffscreenCanvas 800×500, circles + paper fill, 8 iterations median; not part of spatial query timing' });
    }
    let duckdbMemory = null;
    try { duckdbMemory = await state.engine.getMemoryUsage(); } catch { duckdbMemory = null; }
    const jsHeap = typeof performance !== 'undefined' && performance.memory
      ? {
          usedJSHeapSize: performance.memory.usedJSHeapSize,
          totalJSHeapSize: performance.memory.totalJSHeapSize,
          jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
        }
      : null;
    const memory = {
      duckdb: duckdbMemory,
      jsHeap,
      exactWasmLinearMemoryBytes: null,
      note: 'DuckDB-Wasm 1.29.0 does not expose its worker WASM linear memory size to page JavaScript; DuckDB database buffer usage is reported from pragma_database_size() and Chromium JS heap (when available) is listed separately as browser main-thread heap.',
    };
    state.benchmark = {
      schema: 'wasmtastic.terrascope-benchmark/v0.1',
      engineVersion: TERRA_ENGINE_VERSION,
      generatedAt: new Date().toISOString(),
      engine: { duckdbVersion: init.duckdbVersion, initMs: init.initMs, verifiedSpatialSha256: init.verifiedSpatialSha256 },
      spatial: spatialRows,
      rendering: renderRows,
      memory,
      assets: init.assets,
      externalRequests: 0,
      locationDataEgressBytes: 0,
    };
    $('btn-export-benchmark').disabled = false;
    renderBenchmark();
    setStatus($('ts-benchmark-status'), `Benchmark complete: engine init ${fmtMs(init.initMs)}; spatial ${spatialRows.map((r) => `${r.count} pts / ${r.queryMs} ms`).join(', ')}; rendering ${renderRows.map((r) => `${r.count} pts / ${r.medianMs} ms`).join(', ')}. Spatial query and rendering measured separately.`, 'ok');
  } catch (err) {
    setStatus($('ts-benchmark-status'), `Benchmark failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    state.benchmarkRunning = false;
    renderRunAvailability();
  }
}

function renderBenchmark() {
  const b = state.benchmark;
  if (!b) { $('ts-benchmark-table').innerHTML = '<tr><td colspan="5">No benchmark yet.</td></tr>'; $('ts-benchmark-summary').innerHTML = ''; return; }
  const mem = b.memory || {};
  const memSummary = mem.duckdb?.memoryUsage
    ? `DuckDB memory_usage ${mem.duckdb.memoryUsage}${mem.duckdb.memoryLimit ? ` / limit ${mem.duckdb.memoryLimit}` : ''}`
    : 'DuckDB memory_usage unavailable';
  const jsSummary = mem.jsHeap ? ` · JS heap used ${fmtBytes(mem.jsHeap.usedJSHeapSize)} / total ${fmtBytes(mem.jsHeap.totalJSHeapSize)}` : ' · JS heap API unavailable';
  $('ts-benchmark-summary').innerHTML = `<div class="ts-metric-grid">
    <div><span class="ts-metric-val">${esc(fmtMs(b.engine.initMs))}</span><span class="ts-metric-label">engine init (once)</span></div>
    <div><span class="ts-metric-val">${esc(b.engine.duckdbVersion)}</span><span class="ts-metric-label">DuckDB version</span></div>
    <div><span class="ts-metric-val">${esc(fmtNum(b.spatial[b.spatial.length - 1].throughput, 0))}</span><span class="ts-metric-label">pts/s spatial query (4k)</span></div>
    <div><span class="ts-metric-val">${esc(fmtNum(b.rendering[b.rendering.length - 1].throughput, 0))}</span><span class="ts-metric-label">points/s rendering (5k)</span></div>
    <div><span class="ts-metric-val">0 B</span><span class="ts-metric-label">location data egress</span></div>
  </div><p class="ts-card-note" id="ts-benchmark-memory">${esc(memSummary)}${esc(jsSummary)}. Exact worker WASM linear memory bytes are not exposed by DuckDB-Wasm 1.29.0 (see benchmark JSON memory.note).</p>`;
  const rows = [
    ...b.spatial.map((r) => `<tr><td>${esc(r.phase)}</td><td class="mono">${r.count}</td><td class="mono">${r.queryMs} ms query / ${fmtMs(r.wallMs)} wall</td><td class="mono">${fmtNum(r.throughput, 0)} pts/s</td><td>${esc(r.note)}</td></tr>`),
    ...b.rendering.map((r) => `<tr><td>${esc(r.phase)}</td><td class="mono">${r.count}</td><td class="mono">${r.medianMs} ms median</td><td class="mono">${fmtNum(r.throughput, 0)} pts/s</td><td>${esc(r.note)}</td></tr>`),
  ];
  $('ts-benchmark-table').innerHTML = rows.join('');
}

/* ---------------- Rendering all & events ---------------- */

function renderAll() {
  renderLayers();
  renderAttrTable();
  renderInspector();
  renderEngineInfo();
  renderOpParams();
  renderAnalysisResults();
  renderRecipeRoles();
  updateRecipeMeta();
  updateGroundTruthPanel();
  renderRunAvailability();
  updateMeasurementReadout();
  $('stamp-egress').textContent = '0 B location data';
  drawMap();
}

function updateToolReadout() {
  $('measure-readout').textContent = state.ui.tool === 'pan' ? 'measure: off' : state.ui.tool === 'measure-distance' ? 'measure distance: click points' : 'measure area: click vertices';
}

function renderOpDraftChange(e) {
  const target = e.target.closest('[data-op-key]');
  if (!target) return;
  const isLayerSelect = ['points', 'zones', 'input', 'targets', 'layerA', 'layerB', 'layer', 'layerRef'].includes(target.dataset.opKey);
  if (isLayerSelect) {
    // Clear dependent attribute selections when layer changes.
    if (target.dataset.opKey === 'points') { const d0 = state.opDrafts[state.op] || (state.opDrafts[state.op] = {}); d0.valueField = undefined; }
    if (target.dataset.opKey === 'zones') { const d0 = state.opDrafts[state.op] || (state.opDrafts[state.op] = {}); d0.labelField = undefined; }
    if (target.dataset.opKey === 'layer') { const d0 = state.opDrafts[state.op] || (state.opDrafts[state.op] = {}); d0.groupBy = undefined; d0.valueField = ''; d0.attrField = ''; }
    captureOpDraft();
    renderOpParams();
  } else {
    captureOpDraft();
  }
}

function wireEvents() {
  // Toolbar / ingestion
  $('btn-load-scenario').addEventListener('click', () => { loadScenario($('ts-scenario-select').value); });
  $('ts-scenario-select').addEventListener('change', (e) => { if (state.layers.length === 0 || state.activeFixtureId) loadScenario(e.target.value); });
  $('ts-file-upload').addEventListener('change', (e) => { handleFileInput(e).catch((err) => setStatus($('ts-ingest-status'), `Ingestion error: ${err instanceof Error ? err.message : String(err)}`, 'error')); });
  $('btn-clear-layers').addEventListener('click', () => {
    clearLayers();
    setStatus($('ts-ingest-status'), 'All layers cleared. The map canvas remains local and offline.', '');
  });
  $('btn-zoom-in').addEventListener('click', () => zoomMap(1.35));
  $('btn-zoom-out').addEventListener('click', () => zoomMap(1 / 1.35));
  $('btn-fit-map').addEventListener('click', () => fitLayers());
  $('btn-tool-pan').addEventListener('click', () => setMapTool('pan'));
  $('btn-tool-distance').addEventListener('click', () => setMapTool('measure-distance'));
  $('btn-tool-area').addEventListener('click', () => setMapTool('measure-area'));
  $('btn-clear-measure').addEventListener('click', clearMeasurement);
  $('btn-download-map').addEventListener('click', () => {
    drawMap();
    canvas.toBlob((blob) => {
      if (!blob) { setStatus($('ts-ingest-status'), 'Map PNG export failed.', 'error'); return; }
      downloadBlob(blob, 'terrascope-map.png');
      setStatus($('ts-ingest-status'), 'Downloaded local map canvas PNG (offline vector map, current layers and measurement overlay).', 'ok');
    }, 'image/png');
  });

  // Layers panel delegation
  $('ts-layers-list').addEventListener('click', (e) => {
    const card = e.target.closest('[data-layer-card]');
    if (!card) return;
    const id = card.dataset.layerCard;
    const remove = e.target.closest('[data-layer-remove]');
    if (remove) {
      state.layers = state.layers.filter((l) => l.id !== remove.dataset.layerRemove);
      if (state.activeLayerId === remove.dataset.layerRemove) state.activeLayerId = state.layers[state.layers.length - 1]?.id || null;
      if (state.selected?.layerId === remove.dataset.layerRemove) state.selected = null;
      renderAll();
      setStatus($('ts-ingest-status'), 'Layer removed.', '');
      return;
    }
    const fit = e.target.closest('[data-layer-fit]');
    if (fit) {
      const l = layerById(fit.dataset.layerFit);
      if (l) fitLayers([l]);
      return;
    }
    if (e.target.closest('input,select,button,label')) return;
    state.activeLayerId = id;
    state.selected = null;
    renderLayers();
    renderAttrTable();
    renderInspector();
    drawMap();
  });
  $('ts-layers-list').addEventListener('change', (e) => {
    const vis = e.target.closest('[data-layer-visible]');
    if (vis) { const l = layerById(vis.dataset.layerVisible); if (l) { l.visible = vis.checked; drawMap(); renderMapLegend(); } return; }
    const col = e.target.closest('[data-layer-color]');
    if (col) { const l = layerById(col.dataset.layerColor); if (l) { l.color = col.value; renderLayers(); drawMap(); } return; }
    const cf = e.target.closest('[data-layer-color-field]');
    if (cf) {
      const l = layerById(cf.dataset.layerColorField);
      if (l) { l.colorField = cf.value; state.activeLayerId = l.id; renderLayers(); renderAttrTable(); renderInspector(); drawMap(); }
      return;
    }
    const rm = e.target.closest('[data-layer-render-mode]');
    if (rm) {
      const l = layerById(rm.dataset.layerRenderMode);
      if (l) { l.renderMode = rm.value; state.activeLayerId = l.id; renderLayers(); renderAttrTable(); renderInspector(); drawMap(); }
      return;
    }
  });

  // Attribute table & exports
  $('ts-attr-body').addEventListener('click', (e) => {
    const row = e.target.closest('[data-attr-feature]');
    if (!row) return;
    selectFeature(row.dataset.attrLayer, row.dataset.attrFeature);
  });
  $('btn-export-layer-geojson').addEventListener('click', () => {
    const l = activeLayer();
    if (!l) return;
    exportJsonFile(geo.featuresToGeoJson(l.features), `${slug(l.name)}.geojson`);
    setStatus($('ts-ingest-status'), `Exported ${l.features.length} features as GeoJSON (${l.summary.validCount} valid geometries).`, 'ok');
  });
  $('btn-export-layer-csv').addEventListener('click', () => {
    const l = activeLayer();
    if (!l) return;
    downloadTextFile(geo.featuresToCsv(l.features), `${slug(l.name)}.csv`, 'text/csv;charset=utf-8');
    setStatus($('ts-ingest-status'), `Exported ${l.features.length} features as CSV (formula-injection neutralized strings, WKT geometry column).`, 'ok');
  });

  // Analysis controls
  $('ts-op-select').addEventListener('change', (e) => {
    captureOpDraft();
    state.op = e.target.value;
    renderOpParams();
    setStatus($('ts-analysis-status'), `Selected ${OPS[state.op]?.label || state.op}. Configure layers and run locally.`, '');
  });
  $('ts-op-params').addEventListener('change', renderOpDraftChange);
  $('ts-op-params').addEventListener('input', (e) => { if (e.target.closest('[data-op-key]')) captureOpDraft(); });
  $('btn-run-op').addEventListener('click', () => { runAnalysis(); });
  $('btn-cancel-op').addEventListener('click', async () => {
    if (!state.analysis.running) return;
    setStatus($('ts-analysis-status'), 'Cancelling operation and terminating DuckDB spatial worker…', 'warn');
    await cancelActiveEngine();
  });
  $('btn-export-result-geojson').addEventListener('click', () => {
    const l = layerById(state.analysis.result?.resultLayerId);
    if (!l) return;
    exportJsonFile(geo.featuresToGeoJson(l.features), `${slug(l.name)}.geojson`);
    setStatus($('ts-analysis-status'), `Exported result layer ${l.name} as GeoJSON.`, 'ok');
  });
  $('btn-export-result-csv').addEventListener('click', () => {
    const l = layerById(state.analysis.result?.resultLayerId);
    if (!l) return;
    downloadTextFile(geo.featuresToCsv(l.features), `${slug(l.name)}.csv`, 'text/csv;charset=utf-8');
    setStatus($('ts-analysis-status'), `Exported result layer ${l.name} as CSV.`, 'ok');
  });
  $('btn-export-result-json').addEventListener('click', () => {
    const r = state.analysis.result;
    if (!r) return;
    exportJsonFile({ schema: 'wasmtastic.terrascope-analysis-receipt/v0.1', engineVersion: TERRA_ENGINE_VERSION, operation: r.op, summary: r.summary, wallMs: r.wallMs, engine: r.engine, generatedAt: r.stamp, locationDataEgressBytes: 0, notice: 'Summary only; no feature coordinate records embedded.' }, `terrascope-${r.op}-summary.json`);
    setStatus($('ts-analysis-status'), 'Exported operation summary JSON (summary metrics only, no feature records).', 'ok');
  });
  $('btn-export-history').addEventListener('click', () => {
    if (!state.analysis.history.length) return;
    exportJsonFile({ schema: 'wasmtastic.terrascope-analysis-history/v0.1', engineVersion: TERRA_ENGINE_VERSION, engine: state.engineInfo ? { duckdbVersion: state.engineInfo.duckdbVersion, spatialSha256: state.engineInfo.verifiedSpatialSha256, initMs: state.engineInfo.initMs } : null, receipts: state.analysis.history, externalMapTileRequests: 0, locationDataEgressBytes: 0 }, 'terrascope-analysis-receipts.json');
    setStatus($('ts-analysis-status'), 'Exported analysis receipt history JSON.', 'ok');
  });

  // Recipe controls
  $('ts-recipe-template').addEventListener('change', (e) => { setRecipeTemplate(e.target.value); setStatus($('ts-recipe-status'), `Loaded recipe template “${state.recipe.name}”. Map roles and replay.`, 'ok'); });
  $('btn-apply-recipe').addEventListener('click', () => { applyRecipeFromText(); });
  $('btn-replay-recipe').addEventListener('click', () => { replayRecipe(); });
  $('btn-reset-recipe').addEventListener('click', () => { setRecipeTemplate($('ts-recipe-template').value); setStatus($('ts-recipe-status'), `Reset recipe “${state.recipe.name}”.`, ''); });
  $('btn-export-recipe').addEventListener('click', () => { exportJsonFile(state.recipe, `${state.recipe.id}.recipe.json`); setStatus($('ts-recipe-status'), `Exported recipe ${state.recipe.id} (no coordinates or feature records).`, 'ok'); });
  $('ts-recipe-import').addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try {
      const text = await readFileText(file);
      $('ts-recipe-json').value = text;
      if (applyRecipeFromText()) setStatus($('ts-recipe-status'), `Imported and validated recipe from ${file.name}.`, 'ok');
    } catch (err) { setStatus($('ts-recipe-status'), `Recipe import failed: ${err instanceof Error ? err.message : String(err)}`, 'error'); }
  });
  $('ts-recipe-json').addEventListener('change', () => { /* validation happens on apply to avoid surprising state changes */ });
  $('ts-recipe-roles').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-role-id]');
    if (!sel) return;
    if (sel.value) state.recipeMapping[sel.dataset.roleId] = sel.value;
    else delete state.recipeMapping[sel.dataset.roleId];
  });

  // AI
  $('btn-ai-generate').addEventListener('click', () => { generateAiDraft(); });
  $('btn-ai-apply').addEventListener('click', applyAiDraft);
  $('btn-ai-reject').addEventListener('click', rejectAiDraft);

  // Engine & benchmark
  $('btn-init-engine').addEventListener('click', () => { ensureEngine().catch((err) => setStatus($('ts-engine-info'), `Engine initialization failed: ${err instanceof Error ? err.message : String(err)}`, 'error')); });
  $('btn-run-benchmark').addEventListener('click', () => { runBenchmark(); });
  $('btn-export-benchmark').addEventListener('click', () => {
    if (!state.benchmark) return;
    exportJsonFile(state.benchmark, 'terrascope-benchmark.json');
    setStatus($('ts-benchmark-status'), 'Exported benchmark JSON (initialization, spatial query and rendering measured separately).', 'ok');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.ui.measurement.length) clearMeasurement();
  });
}

window.addEventListener('error', (e) => { if (e.message) setEngineStatus(`Unexpected error: ${e.message}`, 'error'); });
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason instanceof Error ? e.reason.message : String(e.reason);
  setEngineStatus(`Unexpected async error: ${msg}`, 'error');
});

window.__terraScope = {
  state,
  loadScenario,
  handleFiles,
  clearLayers,
  fitLayers,
  selectFeature,
  runAnalysis,
  cancelAnalysis: cancelActiveEngine,
  replayRecipe,
  applyRecipeFromText,
  runBenchmark,
  evaluateGroundTruth,
  ensureEngine,
  exportRecipe: () => state.recipe,
  getEngine: () => state.engine,
  mapProject: (lon, lat) => project(lon, lat),
  getMeasurement: () => state.ui.measurementResult,
  getLayerSummary: () => state.layers.map((l) => ({ id: l.id, name: l.name, format: l.format, family: l.summary.geometryFamily, features: l.summary.featureCount, valid: l.summary.validCount, invalid: l.summary.invalidCount, crs: l.crs, result: l.result })),
};

async function init() {
  wireEvents();
  renderEngineEvaluation();
  setupMapInteractions();
  resizeCanvas();
  try {
    const manifestRes = await fetch('/assets/lib/terrascope/manifest.json', { credentials: 'same-origin' });
    if (manifestRes.ok) state.engineManifest = await manifestRes.json();
  } catch { state.engineManifest = null; }
  renderEngineInfo();
  renderOpParams();
  setStatus($('ts-ingest-status'), 'Loading synthetic service territory scenario from bundled local fixtures…');
  await loadScenario('service-territory');
  $('ts-recipe-template').value = FIXTURES['service-territory'].recipeId;
  setEngineStatus('TerraScope ready. Offline atlas canvas and synthetic scenario loaded; DuckDB Spatial initializes on first spatial operation. No external tile/map requests; zero location uploads.', 'ok');
}

init();


/* ---------------- First-run guided onboarding ---------------- */
async function terraWaitResult(op, timeoutMs = 45000) {
  await waitForCondition(() => {
    const s = window.__terraScope?.state;
    const t = document.getElementById('ts-analysis-status')?.textContent || '';
    return Boolean(s) && !s.analysis.running && ((s.analysis.result && s.analysis.result.op === op) || /failed|rejected|Select a valid/.test(t));
  }, { timeoutMs });
  const status = document.getElementById('ts-analysis-status')?.textContent || '';
  if (/failed|rejected|Select a valid/.test(status)) throw new Error(status);
}
setupOnboarding({
  key: 'terrascope',
  onStart: async (ob) => {
    await waitForCondition(() => window.__terraScope?.state?.activeFixtureId === 'service-territory' && window.__terraScope.state.layers.length === 2, { timeoutMs: 25000 });
    const sel = document.getElementById('ts-op-select');
    sel.value = 'classify-points';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await waitForCondition(() => Boolean(document.getElementById('ts-op-points')?.value && document.getElementById('ts-op-zones')?.value), { timeoutMs: 5000 });
    document.getElementById('btn-run-op')?.click();
    await terraWaitResult('classify-points');
    const s = window.__terraScope.state;
    const o = s.analysis.result;
    const sum = o.summary;
    const layer = s.layers.find((l) => l.id === o.resultLayerId);
    const gt = s.lastGroundTruthCheck;
    const zones = (sum.zoneTotals || []).map((z) => `<code>${z.zone_name}: ${z.point_count} customers / value ${z.total_value}</code>`).join(' · ');
    ob.setStatus('Spatial classification finished locally with independent ground truth checked.', 'ok');
    ob.setResult(`<p><strong>What happened:</strong> TerraScope drew the four synthetic service territories and classified 26 customer points against them with DuckDB Spatial <code>ST_Intersects</code>. <strong>${sum.matchedCount}</strong> points fell inside a territory; <strong>${sum.unmatchedCount}</strong> (${(sum.unmatchedIds || []).join(', ')}) fell outside every polygon. Per-zone totals: ${zones}.</p><p><strong>What the map now reveals:</strong> a new result layer <strong>${layer?.name || 'classified-points'}</strong> adds the assigned zone name and value to every customer point, colours can be switched by attribute, and unmatched points remain visible so gaps in coverage can be investigated. Click any point or table row to inspect its attributes. Independent ground truth check: <strong>${gt?.overallOk ? 'PASS (' + gt.checks.length + ' checks)' : 'not passed'}</strong>.</p><p><strong>How to read it honestly:</strong> classification uses WGS84 planar geometry and a point on a boundary counts as inside; overlapping territories would be resolved to the first matching layer feature and flagged in overlap counts. The values and places are fictional test data, so the numbers validate the spatial workflow, not a real service territory. Engine: DuckDB ${s.engineInfo?.duckdbVersion || '—'}, spatial extension SHA-256 verified, workflow data egress 0 B.</p>`);
  },
  onVariant: async (ob) => {
    await window.__terraScope.loadScenario('waterway-proximity');
    await waitForCondition(() => window.__terraScope.state.activeFixtureId === 'waterway-proximity' && !window.__terraScope.state.scenarioLoading && window.__terraScope.state.layers.length === 2, { timeoutMs: 25000 });
    const sel = document.getElementById('ts-op-select');
    sel.value = 'nearest';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await waitForCondition(() => Boolean(document.getElementById('ts-op-points')?.value && document.getElementById('ts-op-targets')?.value), { timeoutMs: 5000 });
    document.getElementById('btn-run-op')?.click();
    await terraWaitResult('nearest');
    const s = window.__terraScope.state;
    const sum = s.analysis.result.summary;
    const gt = s.lastGroundTruthCheck;
    const checks = (gt?.checks || []).map((c) => `${c.label}: ${c.value}`).join(' · ');
    const rows = Array.from(document.querySelectorAll('#ts-attr-body tr')).slice(0, 4).map((tr) => tr.innerText.replace(/\s+/g, ' ').trim());
    ob.setVariantStatus('Nearest-waterway analysis finished with distance ground truth checked.', 'ok');
    ob.setVariantResult(`<p><strong>What changed:</strong> the scenario switched to 3 synthetic streams and 12 observation points. The <strong>Nearest feature &amp; distance</strong> operation projected geometries into local metres around the dataset centre, computed DuckDB <code>ST_Distance</code> for every point–stream pair, and attached the closest waterway and distance: <strong>${sum.matchedCount}/${sum.sourceCount}</strong> points have a nearest stream, mean distance ${sum.meanNearestDistanceMeters != null ? (sum.meanNearestDistanceMeters / 1000).toFixed(2) + ' km' : '—'}, range ${sum.minDistanceMeters != null ? (sum.minDistanceMeters / 1000).toFixed(2) : '—'}–${sum.maxNearestDistanceMeters != null ? (sum.maxNearestDistanceMeters / 1000).toFixed(2) : '—'} km. Because this is an explicit local metric projection (not degrees-as-metres), distances are meaningful for this small synthetic region.</p><p><strong>Ground truth:</strong> ${checks || 'check ground truth panel'}.</p><p><strong>What it shows in the table/map:</strong> a result layer adds <code>nearest_id</code>, <code>nearest_name</code>, <code>nearest_distance_m</code> and status to each observation. Sample rows: ${rows.map((r) => `<code>${r.slice(0, 110)}</code>`).join(' · ')}. These are synthetic streams and observations — useful for learning proximity analysis, not hydrological evidence.</p>`);
  },
});
