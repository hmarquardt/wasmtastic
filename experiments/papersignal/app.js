import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  createWorkerSupervisor,
  downloadBlob,
  downloadTextFile,
  exportJsonFile,
  parseJsonText,
  setupOnboarding,
  waitForCondition,
  readFileText,
} from '/assets/lib/workbench-kit/index.js';
import {
  ENGINE_VERSION,
  EXTRACT_SCHEMA,
  OCR_MODELS,
  RECIPE_SCHEMA,
  defaultValueRecipe,
  parseRecipe,
  slugify,
} from './src/recipe.js';
import {
  approveField,
  classifyByRules,
  effectiveExportFields,
  extractFields,
  normalizeFieldValue,
  resolveClassification,
  validateExtraction,
} from './src/extract.js';
import {
  detectSensitiveRegions,
  normalizeDragRect,
  redactionStats,
  selectedRedactionBoxes,
} from './src/redaction.js';
import { buildFlattenedPdf, bytesToBase64, verifyFlattenedPdf } from './src/pdf-writer.js';
import { characterErrorRate, evaluateCorpus } from './src/metrics.js';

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
const fmtPct = (n, digits = 1) => (n == null || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(digits)}%`);
const fmtPctValue = (n, digits = 1) => (n == null || !Number.isFinite(n) ? '—' : `${Number(n).toFixed(digits)}%`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prettyCategory = (c) =>
  ({ invoice: 'Invoice', purchase_order: 'Purchase order', receipt: 'Receipt', statement: 'Statement', general_document: 'General document', unknown: 'Unknown' })[c] || c;
const CATEGORY_LABELS = ['invoice', 'purchase_order', 'receipt', 'statement', 'general_document'];

const MAX_DOCS = 12;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const CORPUS_BASE = '/experiments/papersignal/corpus/';
const MIME_BY_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const savedDefault = parseRecipe(defaultValueRecipe());
if (!savedDefault.ok) throw new Error(savedDefault.errors.join(' '));

const state = {
  groundTruth: null,
  modelManifest: null,
  ortManifest: null,
  pdfManifest: null,
  recipe: savedDefault.recipe,
  recipeHash: '',
  docs: [],
  currentDocId: null,
  uploadSeq: 0,
  modelReady: false,
  initPromise: null,
  initInfo: null,
  pumpPromise: null,
  currentPage: 1,
  ui: {
    showOcrBoxes: false,
    showRegions: true,
    previewRedaction: false,
    dragStart: null,
    dragBox: null,
  },
  benchmark: null,
  benchmarkRunning: false,
  compare: null,
  compareRunning: false,
  lastRedactionReceipt: null,
  lastExport: null,
  aiReview: createCandidateReview({ validate: (raw) => validateAiRecipe(raw) }),
  aiMeta: null,
};

const pdfSup = createWorkerSupervisor({
  url: '/experiments/papersignal/src/pdf-worker.js',
  workerOptions: { type: 'module' },
  name: 'pdf',
});
const preSup = createWorkerSupervisor({
  url: '/experiments/papersignal/src/preprocess-worker.js',
  workerOptions: { type: 'module' },
  name: 'preprocess',
});
const ocrSup = createWorkerSupervisor({
  url: '/experiments/papersignal/src/ocr-worker.js',
  workerOptions: { type: 'module' },
  name: 'ocr',
});

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-warn', kind === 'warn');
}

async function sha256Hex(data) {
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function recipeHash(recipe) {
  return sha256Hex(JSON.stringify(recipe));
}

function currentDoc() {
  return state.docs.find((d) => d.id === state.currentDocId) || null;
}

function currentPageObj() {
  const doc = currentDoc();
  if (!doc || !doc.pages.length) return null;
  doc.currentPage = Math.max(1, Math.min(doc.pages.length, doc.currentPage || 1));
  return doc.pages[doc.currentPage - 1];
}

function isPdfDoc(doc) {
  return doc.format === 'pdf' || doc.mime === 'application/pdf' || /\.pdf$/i.test(doc.name || '');
}

function kindLabel(doc) {
  if (!doc) return '—';
  if (doc.kind === 'native_pdf') return 'Native PDF text layer';
  if (doc.kind === 'scanned_pdf') return 'Scanned PDF (image-only)';
  if (doc.kind === 'mixed_pdf') return 'Mixed PDF (native + scanned pages)';
  if (doc.kind === 'image') return `Image scan (${(doc.format || 'image').toUpperCase()})`;
  return isPdfDoc(doc) ? 'PDF' : `Image (${(doc.format || 'image').toUpperCase()})`;
}

function textSourceLabel(doc) {
  if (!doc || !doc.linesReady) return 'pending';
  if (doc.textSource === 'native_text') return 'native PDF text';
  if (doc.textSource === 'ocr') return 'local ONNX OCR';
  if (doc.textSource === 'mixed') return 'mixed native + OCR';
  return 'no text detected';
}

/* ---------------- Document model ---------------- */

function makeDocBase({ id, name, mime, format, bytes, source, truth }) {
  return {
    id,
    name,
    mime,
    format,
    bytes,
    source,
    truthId: truth?.id || null,
    status: 'queued',
    statusMessage: 'Queued',
    error: '',
    warning: '',
    kind: '',
    formatHint: truth?.kind || '',
    rotationCw: 0,
    cleanup: null,
    pages: [],
    lines: [],
    linesReady: false,
    ocrText: '',
    textSource: 'none',
    metadataTitle: null,
    modelResult: null,
    classification: null,
    fields: {},
    validation: null,
    sensitiveRegions: [],
    manualRects: [],
    recipeId: state.recipe.id,
    recipeHash: '',
    timings: { fetchMs: 0, ingestMs: 0, preprocessMs: 0, ocrMs: 0, classifyMs: 0, processingMs: 0 },
    lastOcrTimings: null,
    ocrBackend: null,
    redactionReceipt: null,
    createdAt: new Date().toISOString(),
  };
}

function makeCorpusDoc(truth, bytes) {
  const ext = truth.format || 'png';
  return makeDocBase({
    id: truth.id,
    name: truth.file,
    mime: MIME_BY_EXT[ext] || 'application/octet-stream',
    format: ext,
    bytes,
    source: 'corpus',
    truth,
  });
}

function makeUploadDoc(file, bytes, ext) {
  return makeDocBase({
    id: `upload-${++state.uploadSeq}`,
    name: file.name.slice(0, 120),
    mime: MIME_BY_EXT[ext],
    format: ext,
    bytes,
    source: 'upload',
    truth: null,
  });
}

function releaseDocPages(doc) {
  for (const p of doc.pages || []) {
    p.previewUrl = null;
    p.previewDataUrl = null;
  }
}

function resetDocForReprocess(doc) {
  releaseDocPages(doc);
  doc.pages = [];
  doc.lines = [];
  doc.linesReady = false;
  doc.ocrText = '';
  doc.textSource = 'none';
  doc.modelResult = null;
  doc.classification = null;
  doc.fields = {};
  doc.validation = null;
  doc.sensitiveRegions = [];
  doc.manualRects = [];
  doc.redactionReceipt = null;
  doc.error = '';
  doc.warning = '';
  doc.status = 'queued';
  doc.statusMessage = 'Queued for reprocessing';
  doc.timings.ingestMs = 0;
  doc.timings.preprocessMs = 0;
  doc.timings.ocrMs = 0;
  doc.timings.classifyMs = 0;
}

/* ---------------- Manifest, gate, corpus cards ---------------- */

function computePayloadSizes() {
  const models = state.modelManifest?.models || [];
  const ort = (state.ortManifest?.assets || []).filter((a) => a.group === 'ort');
  const pdf = (state.pdfManifest?.assets || []).filter((a) => a.group === 'pdfjs' || a.group === 'pdfjs-std');
  const sum = (arr) => arr.reduce((a, x) => a + (x.bytes || 0), 0);
  return {
    modelBytes: sum(models),
    ortBytes: sum(ort),
    pdfBytes: sum(pdf),
    inferenceBytes: sum(models) + sum(ort),
    models,
    ort,
    pdf,
  };
}

function renderModelGate() {
  if (!state.modelManifest || !state.ortManifest) return;
  const sizes = computePayloadSizes();
  const ocrBytes = sizes.models.filter((m) => m.role !== 'classifier' && m.role !== 'classifier_meta').reduce((a, m) => a + m.bytes, 0);
  $('model-gate-size').innerHTML =
    `Download before initialization: <strong>${fmtBytes(sizes.inferenceBytes)} raw</strong> (${fmtBytes(sizes.modelBytes)} model weights + ${fmtBytes(sizes.ortBytes)} ONNX Runtime Web 1.22.0). ` +
    `OCR weights are ${fmtBytes(ocrBytes)}; PDF.js 4.10.38 + standard fonts are ${fmtBytes(sizes.pdfBytes)} and load separately only for PDFs. ` +
    `All files are self-hosted same-origin; no CDN. Nothing downloads until you press Initialize.`;
  const badge = $('model-badge');
  if (state.modelReady && state.initInfo) {
    const active = state.initInfo.backend?.active || 'wasm';
    badge.textContent = active === 'webgpu' ? 'initialized · webgpu' : 'initialized · wasm';
    badge.className = 'ps-badge mono is-ok';
  } else if (state.initPromise) {
    badge.textContent = 'initializing';
    badge.className = 'ps-badge mono is-warn';
  } else {
    badge.textContent = 'not initialized';
    badge.className = 'ps-badge mono';
  }
  $('model-runtime-details').hidden = !state.initInfo;
  if (state.initInfo) {
    const info = state.initInfo;
    $('model-runtime').textContent = JSON.stringify(
      {
        schema: 'wasmtastic.papersignal-runtime-receipt/v0.1',
        models: state.modelManifest.models.map((m) => ({ file: m.file, bytes: m.bytes, sha256: m.sha256, license: m.license, source: m.source })),
        runtime: state.ortManifest.assets.filter((a) => a.group === 'ort').map((a) => ({ file: a.file, bytes: a.bytes, sha256: a.sha256, package: a.package, version: a.version, license: a.license })),
        init: {
          totalMs: Number(info.totalMs.toFixed(2)),
          modelFetchMs: Number(info.modelFetchMs.toFixed(2)),
          importMs: Number(info.importMs.toFixed(2)),
          sessionMs: Number(info.sessionMs.toFixed(2)),
          integrityBytes: info.integrity.bytes,
          verified: info.integrity.verified,
          charsetSize: info.charsetSize,
          backend: info.backend,
          ortWasmSha256: info.ortWasmSha,
          ortJsSha256: info.ortJsSha,
          classifier: info.classifierMeta,
        },
      },
      null,
      2,
    );
  }
}

function renderCorpusGrid() {
  const grid = $('corpus-grid');
  if (!state.groundTruth) return;
  grid.innerHTML = state.groundTruth.documents
    .map((d) => {
      const loaded = state.docs.some((x) => x.source === 'corpus' && x.id === d.id);
      const kindText = d.kind === 'native_pdf' ? 'native PDF' : d.kind === 'scanned_pdf' ? 'scanned PDF' : 'image scan';
      const rotText = d.rotationFixCw ? ` · needs ${d.rotationFixCw}° CW` : '';
      return `<button type="button" class="ps-corpus-card${loaded ? ' is-loaded' : ''}" data-corpus-id="${esc(d.id)}" aria-label="Load synthetic ${esc(d.id)} (${esc(d.category)} ${esc(d.quality)})">
        <img src="${CORPUS_BASE}${esc(d.thumbnail)}" alt="" width="150" height="210" />
        <span class="ps-card-body">
          <span class="ps-card-title">${esc(d.id)}</span>
          <span class="ps-card-meta mono">${esc(prettyCategory(d.category))} · ${esc(d.quality)}</span>
          <span class="ps-card-meta mono">${esc(kindText)}${esc(rotText)}</span>
          ${loaded ? '<span class="ps-card-loaded mono">loaded</span>' : ''}
        </span>
      </button>`;
    })
    .join('');
}

/* ---------------- Queue ---------------- */

function renderQueue() {
  const wrap = $('doc-queue');
  const countText = `${state.docs.length} / ${MAX_DOCS}`;
  $('queue-count').textContent = countText;
  $('stamp-queue').textContent = `${state.docs.length} / ${MAX_DOCS} documents`;
  if (!state.docs.length) {
    wrap.innerHTML = '<p class="ps-empty-note">Queue is empty. Choose a synthetic specimen or add a local file.</p>';
    setStatus($('queue-status'), 'Queue is empty.', '');
    return;
  }
  const active = state.docs.filter((d) => d.status === 'done').length;
  const needs = state.docs.filter((d) => d.status === 'needs-model').length;
  const errs = state.docs.filter((d) => d.status === 'error').length;
  const processing = state.docs.some((d) => d.status === 'queued' || d.status === 'processing');
  setStatus(
    $('queue-status'),
    `${state.docs.length} document(s): ${active} ready${needs ? ` · ${needs} waiting for models` : ''}${errs ? ` · ${errs} error` : ''}${processing ? ' · processing…' : ''}`,
    processing ? '' : errs ? 'error' : needs ? 'warn' : active ? 'ok' : '',
  );
  wrap.innerHTML = state.docs
    .map((d) => {
      const cls = d.id === state.currentDocId ? ' is-active' : '';
      const statusCls = d.status === 'done' ? 'is-ok' : d.status === 'error' ? 'is-error' : d.status === 'needs-model' ? 'is-warn' : '';
      return `<button type="button" class="ps-queue-item${cls}" data-doc-id="${esc(d.id)}" role="listitem">
        <span class="ps-queue-main"><strong>${esc(d.name)}</strong><span class="ps-queue-sub mono">${esc(kindLabel(d))} · ${esc(textSourceLabel(d))}</span></span>
        <span class="ps-queue-status mono ${statusCls}">${esc(d.status === 'done' ? 'ready' : d.status)}</span>
      </button>`;
    })
    .join('');
}

function renderStamp() {
  $('stamp-queue').textContent = `${state.docs.length} / ${MAX_DOCS} documents`;
}

/* ---------------- Processing pipeline ---------------- */

async function ingestPdf(doc) {
  const t0 = performance.now();
  doc.statusMessage = 'Parsing PDF in isolated worker…';
  const resp = await pdfSup.request({ type: 'ingest', bytes: doc.bytes, maxPages: 12 }, { timeoutMs: 45000 });
  const r = resp.result;
  doc.timings.ingestMs = performance.now() - t0;
  doc.pages = r.pages.map((p) => ({
    page: p.page,
    width: p.width,
    height: p.height,
    previewBytes: p.imageBytes,
    previewMime: p.imageMime || 'image/jpeg',
    ocrBytes: p.imageBytes,
    ocrMime: p.imageMime || 'image/jpeg',
    previewUrl: null,
    lines: p.hasNativeText ? p.nativeLines.map((l) => ({ ...l, page: p.page, source: 'native_text' })) : null,
    textSource: p.hasNativeText ? 'native_text' : null,
    hasNativeText: p.hasNativeText,
    nativeText: p.nativeText || '',
  }));
  doc.pageCount = r.pageCount;
  doc.metadataTitle = r.metadataTitle;
  doc.kind = doc.pages.every((p) => p.hasNativeText) ? 'native_pdf' : doc.pages.some((p) => p.hasNativeText) ? 'mixed_pdf' : 'scanned_pdf';
  if (doc.pages.every((p) => p.lines)) rebuildLines(doc);
}

async function preprocessImageDoc(doc) {
  const t0 = performance.now();
  const cleanup = doc.cleanup || state.recipe.preprocessing.cleanup;
  const resp = await preSup.request(
    { type: 'preprocess', bytes: doc.bytes, mime: doc.mime, rotationCw: doc.rotationCw, cleanup },
    { timeoutMs: 45000 },
  );
  const r = resp.result;
  doc.timings.preprocessMs = performance.now() - t0;
  releaseDocPages(doc);
  doc.pages = [
    {
      page: 1,
      width: r.width,
      height: r.height,
      previewBytes: r.previewBytes,
      previewMime: r.previewMime,
      ocrBytes: r.ocrBytes,
      ocrMime: r.ocrMime,
      previewUrl: null,
      lines: null,
      textSource: null,
      hasNativeText: false,
      ocrTimings: r.timings,
    },
  ];
  doc.pageCount = 1;
  doc.kind = 'image';
  doc.rotationCw = r.rotationCw;
  doc.cleanup = r.cleanup;
  doc.lines = [];
  doc.linesReady = false;
  doc.ocrText = '';
  doc.textSource = 'none';
  doc.sensitiveRegions = [];
  doc.manualRects = [];
}

function rebuildLines(doc) {
  for (const p of doc.pages) {
    if (!p.lines) continue;
    p.lines.forEach((l, i) => {
      l.page = p.page;
      l.id = l.id || `p${p.page}-l${i}`;
      if (!l.source) l.source = p.textSource === 'native_text' ? 'native_text' : 'ocr';
      if (!l.confidence && p.textSource === 'native_text') l.confidence = 1;
    });
  }
  doc.lines = doc.pages.flatMap((p) => p.lines || []).sort((a, b) => (a.page ?? 1) - (b.page ?? 1) || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  doc.ocrText = doc.lines.map((l) => l.text).join('\n');
  doc.linesReady = true;
  const sources = new Set(doc.pages.map((p) => p.textSource).filter(Boolean));
  doc.textSource = sources.size === 0 ? 'none' : sources.size === 1 ? Array.from(sources)[0] : 'mixed';
}

async function ocrPages(doc) {
  let ocrMs = 0;
  for (const p of doc.pages) {
    if (p.lines) continue;
    const resp = await ocrSup.request(
      {
        type: 'ocr',
        bytes: p.ocrBytes,
        mime: p.ocrMime,
        minConfidence: state.recipe.preprocessing.minLineConfidence,
        page: p.page,
      },
      { timeoutMs: 180000 },
    );
    const r = resp.result;
    p.lines = r.lines.map((l) => ({ ...l, page: p.page, source: 'ocr' }));
    p.textSource = 'ocr';
    p.ocrTimings = r.timings;
    p.ocrBackend = r.backend;
    doc.lastOcrTimings = r.timings;
    doc.ocrBackend = r.backend;
    ocrMs += r.timings.totalMs;
  }
  doc.timings.ocrMs = ocrMs;
  rebuildLines(doc);
}

async function classifyText(doc) {
  const t0 = performance.now();
  if (!state.modelReady) {
    doc.modelResult = null;
    return 0;
  }
  const resp = await ocrSup.request({ type: 'classify', text: doc.ocrText || '' }, { timeoutMs: 30000 });
  doc.modelResult = resp.result;
  return performance.now() - t0;
}

function buildFieldsForDoc(doc) {
  const fields = extractFields(doc.lines, state.recipe);
  for (const def of state.recipe.fields) {
    const f = fields[def.id];
    if (!f) continue;
    f.inputValue = f.status === 'conflict' ? '' : f.value ?? '';
    f.sourceValue = f.inputValue;
    f.edited = false;
    f.approved = false;
    f.approvedValue = null;
  }
  doc.fields = fields;
  doc.validation = validateExtraction(fields, state.recipe);
  doc.sensitiveRegions = detectSensitiveRegions(doc.lines, state.recipe);
  doc.redactionReceipt = null;
}

async function finishDoc(doc) {
  const t0 = performance.now();
  const classifyMs = await classifyText(doc);
  doc.timings.classifyMs = classifyMs;
  const rules = classifyByRules(doc.ocrText, state.recipe.classification);
  doc.classification = resolveClassification({ model: doc.modelResult, rules, classification: state.recipe.classification });
  buildFieldsForDoc(doc);
  doc.recipeId = state.recipe.id;
  doc.recipeHash = await recipeHash(state.recipe);
  doc.status = 'done';
  doc.warning = doc.lines.length ? '' : 'No text was detected. Rotate the scan or choose Enhance cleanup and reprocess.';
  doc.statusMessage = doc.lines.length ? 'Processed' : 'Processed — no text detected';
  doc.timings.processingMs = performance.now() - t0;
}

async function processDoc(doc) {
  try {
    doc.error = '';
    doc.warning = '';
    doc.status = 'processing';
    doc.statusMessage = isPdfDoc(doc) ? 'Parsing PDF…' : 'Preparing scan…';
    if (!doc.pages.length) {
      if (isPdfDoc(doc)) await ingestPdf(doc);
      else await preprocessImageDoc(doc);
    }
    if (state.currentDocId === doc.id) renderCurrentDoc();
    const missingPages = doc.pages.filter((p) => !p.lines);
    if (!doc.linesReady || missingPages.length) {
      if (missingPages.length) {
        if (!state.modelReady) {
          doc.status = 'needs-model';
          doc.statusMessage = 'Needs ONNX models for scan OCR';
          if (state.currentDocId === doc.id) renderCurrentDoc();
          return;
        }
        doc.statusMessage = 'Running local ONNX OCR…';
        if (state.currentDocId === doc.id) renderCurrentDoc();
        await ocrPages(doc);
      } else {
        rebuildLines(doc);
      }
    }
    await finishDoc(doc);
  } catch (err) {
    doc.status = 'error';
    doc.error = err instanceof Error ? err.message : String(err);
    doc.statusMessage = `Error: ${doc.error}`;
    doc.linesReady = false;
  }
}

function pumpQueue() {
  if (state.pumpPromise) return state.pumpPromise;
  const run = (async () => {
    await Promise.resolve();
    try {
      while (true) {
        const next = state.docs.find((d) => d.status === 'queued');
        if (!next) break;
        await processDoc(next);
        renderQueue();
        renderCorpusGrid();
        if (state.currentDocId === next.id) renderCurrentDoc();
        renderTelemetry();
      }
    } finally {
      if (state.pumpPromise === run) state.pumpPromise = null;
    }
  })();
  state.pumpPromise = run;
  return run;
}

async function refreshDocForRecipe(doc) {
  if (!doc.linesReady) return false;
  const classifyStart = performance.now();
  if (state.modelReady && !doc.modelResult) {
    try {
      doc.modelResult = (await ocrSup.request({ type: 'classify', text: doc.ocrText || '' }, { timeoutMs: 30000 })).result;
      doc.timings.classifyMs = performance.now() - classifyStart;
    } catch {
      doc.modelResult = null;
    }
  }
  const rules = classifyByRules(doc.ocrText, state.recipe.classification);
  doc.classification = resolveClassification({ model: doc.modelResult, rules, classification: state.recipe.classification });
  buildFieldsForDoc(doc);
  doc.recipeId = state.recipe.id;
  doc.recipeHash = state.recipeHash;
  return true;
}

async function refreshAllDoneForRecipe() {
  state.recipeHash = await recipeHash(state.recipe);
  let count = 0;
  for (const doc of state.docs) {
    if (doc.status === 'done' && doc.linesReady) {
      await refreshDocForRecipe(doc);
      count += 1;
    }
  }
  renderQueue();
  renderCurrentDoc();
  renderTelemetry();
  return count;
}

async function reclassifyDoneDocs() {
  let count = 0;
  for (const doc of state.docs) {
    if (doc.status === 'done' && doc.linesReady && !doc.modelResult) {
      const t0 = performance.now();
      doc.timings.classifyMs = await classifyText(doc);
      doc.timings.classifyMs = performance.now() - t0;
      const rules = classifyByRules(doc.ocrText, state.recipe.classification);
      doc.classification = resolveClassification({ model: doc.modelResult, rules, classification: state.recipe.classification });
      count += 1;
    }
  }
  return count;
}

/* ---------------- Model initialization ---------------- */

async function ensureModels({ preferWebGPU = null } = {}) {
  if (state.modelReady) return state.initInfo;
  if (state.initPromise) return state.initPromise;
  const prefer = preferWebGPU == null ? Boolean($('prefer-webgpu').checked) : Boolean(preferWebGPU);
  const btn = $('btn-init-models');
  btn.disabled = true;
  setStatus($('model-status'), `Downloading and SHA-256 verifying self-hosted models and ONNX Runtime Web (${fmtBytes(computePayloadSizes().inferenceBytes)} raw)…`);
  renderModelGate();
  state.initPromise = (async () => {
    try {
      const resp = await ocrSup.request({ type: 'init', preferWebGPU: prefer }, { timeoutMs: 240000 });
      const info = resp.result;
      state.initInfo = info;
      state.modelReady = true;
      btn.textContent = 'Local models initialized';
      $('prefer-webgpu').disabled = true;
      const active = info.backend.active;
      const fallback = info.backend.fallbackReason ? ` · ${info.backend.fallbackReason.replace(/\.$/, '')}` : '';
      setStatus(
        $('model-status'),
        `Local ONNX models ready on ${active.toUpperCase()} (${fmtBytes(info.integrity.bytes)} verified by SHA-256 in ${fmtMs(info.totalMs)}; ${info.integrity.verified.length} files)${fallback}.`,
        'ok',
      );
      renderModelGate();
      renderTelemetry();
      // Reclassify native docs without resetting their fields, and run OCR for waiting scans.
      const pendingOcr = state.docs.filter((d) => d.status === 'needs-model' || (d.status === 'queued' && d.pages.length));
      for (const doc of pendingOcr) {
        doc.status = 'queued';
        doc.statusMessage = 'Queued for local OCR';
      }
      await reclassifyDoneDocs();
      renderQueue();
      if (state.currentDocId) renderCurrentDoc();
      await pumpQueue();
      return info;
    } catch (err) {
      state.initPromise = null;
      btn.disabled = false;
      $('prefer-webgpu').disabled = false;
      const msg = err instanceof Error ? err.message : String(err);
      setStatus($('model-status'), `Model initialization failed: ${msg}. No document data left the browser.`, 'error');
      renderModelGate();
      throw err;
    }
  })();
  try {
    return await state.initPromise;
  } finally {
    // initPromise remains resolved when successful so repeated calls return the same info.
    if (!state.modelReady) state.initPromise = null;
  }
}

/* ---------------- Loading corpus / uploads ---------------- */

async function fetchCorpusBytes(truth) {
  const res = await fetch(`${CORPUS_BASE}${encodeURIComponent(truth.file)}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Could not fetch corpus file ${truth.file} (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

async function loadCorpusDocument(id, { rotationCw = 0, wait = true, setCurrent = true } = {}) {
  if (!state.groundTruth) return null;
  const existing = state.docs.find((d) => d.source === 'corpus' && d.id === id);
  if (existing) {
    if (setCurrent) {
      state.currentDocId = existing.id;
      state.currentPage = existing.currentPage || 1;
      renderQueue();
      renderCurrentDoc();
    }
    return existing;
  }
  if (state.docs.length >= MAX_DOCS) {
    setStatus($('intake-status'), `Queue limit reached (${MAX_DOCS} documents). Clear the queue before adding more.`, 'error');
    return null;
  }
  const truth = state.groundTruth.documents.find((d) => d.id === id);
  if (!truth) {
    setStatus($('intake-status'), `Unknown synthetic specimen "${id}".`, 'error');
    return null;
  }
  const t0 = performance.now();
  let bytes;
  try {
    bytes = await fetchCorpusBytes(truth);
  } catch (err) {
    setStatus($('intake-status'), err instanceof Error ? err.message : String(err), 'error');
    return null;
  }
  const doc = makeCorpusDoc(truth, bytes);
  doc.timings.fetchMs = performance.now() - t0;
  doc.rotationCw = isPdfDoc(doc) ? 0 : rotationCw;
  state.docs.push(doc);
  if (setCurrent) {
    state.currentDocId = doc.id;
    state.currentPage = 1;
  }
  setStatus($('intake-status'), `Loaded synthetic specimen “${doc.name}” locally.`, 'ok');
  renderCorpusGrid();
  renderQueue();
  renderStamp();
  renderCurrentDoc();
  const p = pumpQueue();
  if (wait) await p;
  return doc;
}

async function loadAllCorpus() {
  if (!state.groundTruth) return;
  setStatus($('intake-status'), 'Loading the 11-document synthetic corpus into the bounded local queue…');
  for (const truth of state.groundTruth.documents) {
    if (state.docs.length >= MAX_DOCS) break;
    if (state.docs.some((d) => d.source === 'corpus' && d.id === truth.id)) continue;
    const t0 = performance.now();
    let bytes;
    try {
      bytes = await fetchCorpusBytes(truth);
    } catch (err) {
      setStatus($('intake-status'), `Failed to load ${truth.id}: ${err instanceof Error ? err.message : String(err)}`, 'error');
      continue;
    }
    const doc = makeCorpusDoc(truth, bytes);
    doc.timings.fetchMs = performance.now() - t0;
    state.docs.push(doc);
    if (!state.currentDocId) state.currentDocId = doc.id;
  }
  renderCorpusGrid();
  renderQueue();
  renderCurrentDoc();
  await pumpQueue();
  setStatus($('intake-status'), `Synthetic corpus queued (${state.docs.filter((d) => d.source === 'corpus').length} corpus documents). Native PDFs process immediately; scans need local ONNX models.`, 'ok');
}

async function handleUpload(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  let added = 0;
  const messages = [];
  for (const file of files) {
    if (state.docs.length >= MAX_DOCS) {
      messages.push(`Rejected ${file.name}: queue limit is ${MAX_DOCS} documents.`);
      continue;
    }
    if (!file.size) {
      messages.push(`Rejected ${file.name}: file is empty.`);
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      messages.push(`Rejected ${file.name}: ${fmtBytes(file.size)} exceeds the 15 MiB per-file limit.`);
      continue;
    }
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!MIME_BY_EXT[ext]) {
      messages.push(`Rejected ${file.name}: unsupported type (PDF, JPEG, PNG, WebP only).`);
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const doc = makeUploadDoc(file, bytes, ext);
      state.docs.push(doc);
      state.currentDocId = doc.id;
      state.currentPage = 1;
      added += 1;
    } catch (err) {
      messages.push(`Could not read ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (added > 0) {
    setStatus($('intake-status'), `Added ${added} local document(s). Files remain in this tab only.${messages.length ? ` ${messages.join(' ')}` : ''}`, messages.length ? 'warn' : 'ok');
    renderQueue();
    renderCurrentDoc();
    await pumpQueue();
  } else {
    setStatus($('intake-status'), messages.join(' ') || 'No documents added.', 'error');
  }
}

function clearQueue() {
  for (const doc of state.docs) releaseDocPages(doc);
  state.docs = [];
  state.currentDocId = null;
  state.currentPage = 1;
  state.lastRedactionReceipt = null;
  $('redaction-receipt').innerHTML = '';
  setStatus($('intake-status'), 'Queue cleared. The full 12-document intake capacity is available.', '');
  renderCorpusGrid();
  renderQueue();
  renderCurrentDoc();
  renderTelemetry();
}

/* ---------------- Rendering: document studio ---------------- */

function pageUrl(page) {
  if (!page.previewDataUrl) page.previewDataUrl = `data:${page.previewMime || 'image/jpeg'};base64,${bytesToBase64(page.previewBytes)}`;
  return page.previewDataUrl;
}

function fieldStatusBadge(doc, field) {
  if (field.approved) return '<span class="ps-badge is-ok">approved</span>';
  if (field.edited) return '<span class="ps-badge is-warn">edited · unapproved</span>';
  if (field.status === 'conflict') return '<span class="ps-badge is-error">conflict</span>';
  if (field.status === 'missing') return '<span class="ps-badge">missing</span>';
  return '<span class="ps-badge">candidate</span>';
}

function fieldBlocked(doc, def, field) {
  if (field.approved) return false;
  if (!String(field.inputValue ?? '').trim()) return true;
  if (field.status === 'conflict' && !field.edited) return true;
  if (doc.validation?.unresolvedConflictFields?.includes(def.id)) return true;
  return false;
}

function renderClassification(doc) {
  const panel = $('classification-panel');
  const badge = $('classification-source');
  if (!doc || !doc.classification) {
    badge.textContent = '—';
    badge.className = 'ps-badge mono';
    panel.innerHTML = '<p class="ps-card-note">Processing a document will show the ONNX classifier distribution and independent rule-cue scores.</p>';
    return;
  }
  const c = doc.classification;
  const sourceText = {
    'hybrid-model': 'hybrid · ONNX model confident',
    'hybrid-rules': 'hybrid · rule cues selected',
    rules: 'rules only',
    model: 'ONNX model only',
    uninitialized: 'not classified · models not initialized',
    hybrid: 'hybrid · uncertain',
    unknown: 'unknown',
  }[c.source] || c.source;
  badge.textContent = sourceText;
  badge.className = `ps-badge mono ${c.uncertain ? 'is-warn' : 'is-ok'}`;
  const model = doc.modelResult;
  let modelHtml;
  if (model && Array.isArray(model.probabilities)) {
    const rows = model.labels
      .map((label, i) => ({ label, p: model.probabilities[i] ?? 0 }))
      .sort((a, b) => b.p - a.p)
      .map(
        (row) => `<div class="ps-prob-row${row.label === model.label ? ' is-top' : ''}">
          <span class="ps-prob-label">${esc(prettyCategory(row.label))}</span>
          <progress max="1" value="${row.p.toFixed(4)}" aria-label="${esc(row.label)} probability"></progress>
          <span class="ps-prob-val mono">${fmtPct(row.p, 2)}</span>
        </div>`,
      )
      .join('');
    modelHtml = `<p class="ps-mini-head">Top predicted: <strong>${esc(prettyCategory(model.label))}</strong> · confidence ${fmtPct(model.confidence, 2)} · backend ${esc(model.backend || '—')}</p>${rows}`;
  } else {
    modelHtml = '<p class="ps-card-note">Not run — initialize local ONNX models to run <code>text_classifier.onnx</code>. Rule cues are shown without a model.</p>';
  }
  const rules = c.rules;
  const ruleHtml = rules
    ? `<p class="ps-mini-head">Rule label: <strong>${esc(prettyCategory(rules.label))}</strong> · score ${fmtPct(rules.confidence, 1)} · margin ${fmtPct(rules.margin, 1)}</p>
       <ul class="ps-rule-list">${rules.scores
         .slice(0, 5)
         .map(
           (s) =>
             `<li><span class="mono">${esc(prettyCategory(s.category))}</span> <span class="ps-badge">${fmtPct(s.score, 1)}</span>${s.matched?.length ? `<span class="ps-rule-matched">matched: ${esc(s.matched.join(', '))}</span>` : ''}</li>`,
         )
         .join('')}</ul>`
    : '<p class="ps-card-note">No rule cues available.</p>';
  panel.innerHTML = `<div class="ps-class-main">
      <span class="ps-class-label">${esc(prettyCategory(c.category))}</span>
      <span class="ps-badge ${c.uncertain ? 'is-warn' : 'is-ok'}">${c.uncertain ? 'uncertain' : 'confident'} · ${fmtPct(c.confidence, 1)}</span>
      <span class="ps-badge mono">threshold ${fmtPct(c.threshold, 0)}</span>
    </div>
    ${c.note ? `<p class="ps-class-note">${esc(c.note)}</p>` : ''}
    <p class="ps-card-note">Mode: <strong>${esc(c.mode)}</strong>. The model signal is real local ONNX inference; rule cues are independent keyword scoring. Neither is hidden or blended silently.</p>
    <div class="ps-class-columns">
      <div><h4>ONNX classifier</h4>${modelHtml}</div>
      <div><h4>Rule cues</h4>${ruleHtml}</div>
    </div>`;
}

function renderFields(doc) {
  const body = $('fields-body');
  if (!doc || !state.recipe.fields.length) {
    body.innerHTML = '<tr><td colspan="5">No document selected.</td></tr>';
    return;
  }
  if (!Object.keys(doc.fields).length) {
    body.innerHTML = `<tr><td colspan="5">${doc.status === 'needs-model' ? 'Initialize local ONNX models to OCR this scan and extract fields.' : doc.status === 'error' ? `Processing failed: ${esc(doc.error)}` : 'Waiting for document text…'}</td></tr>`;
    return;
  }
  body.innerHTML = state.recipe.fields
    .map((def) => {
      const f = doc.fields[def.id];
      if (!f) return '';
      const source = f.source;
      const loc = source
        ? `p${source.page} · x ${(source.bbox.x * 100).toFixed(0)}% y ${(source.bbox.y * 100).toFixed(0)}% · ${fmtPct(source.confidence ?? 1, 0)}`
        : 'No source value found';
      const srcText = source?.sourceText ? `“${esc(source.sourceText.slice(0, 70))}”` : '';
      const candidates =
        f.candidates?.length > 1
          ? `<div class="ps-candidates"><span class="ps-mini-label">Candidates:</span>${f.candidates
              .map((c) => `<button type="button" class="ps-btn ps-btn-small" data-use-candidate="${esc(def.id)}" data-candidate-value="${esc(c.value)}">Use ${esc(c.value)}</button>`)
              .join('')}</div>`
          : '';
      const disabled = fieldBlocked(doc, def, f);
      return `<tr data-field-row="${esc(def.id)}" class="${f.approved ? 'is-approved' : ''}">
        <th scope="row"><span class="ps-field-label">${esc(def.label)}</span><span class="ps-field-id mono">${esc(def.id)}${def.required ? ' · required' : ''}</span></th>
        <td><input type="text" id="field-${esc(def.id)}" data-field-input="${esc(def.id)}" value="${esc(f.inputValue)}" aria-label="${esc(def.label)} value" autocomplete="off" spellcheck="false" /></td>
        <td class="ps-field-source"><span class="mono">${esc(loc)}</span>${srcText ? `<span class="ps-source-text">${srcText}</span>` : ''}${candidates}</td>
        <td class="ps-field-status">${fieldStatusBadge(doc, f)}</td>
        <td><button type="button" class="ps-btn ${f.approved ? 'ps-btn-quiet' : 'ps-btn-primary'}" data-approve="${esc(def.id)}" ${disabled ? 'disabled' : ''}>${f.approved ? 'Unapprove' : 'Approve'}</button></td>
      </tr>`;
    })
    .join('');
}

function refreshFieldRow(doc, id) {
  const def = state.recipe.fields.find((d) => d.id === id);
  const f = doc.fields[id];
  const row = document.querySelector(`[data-field-row="${esc(id)}"]`);
  if (!def || !f || !row) return;
  const statusCell = row.querySelector('.ps-field-status');
  if (statusCell) statusCell.innerHTML = fieldStatusBadge(doc, f);
  const btn = row.querySelector('[data-approve]');
  if (btn) {
    const blocked = fieldBlocked(doc, def, f);
    btn.disabled = blocked;
    btn.textContent = f.approved ? 'Unapprove' : 'Approve';
    btn.className = `ps-btn ${f.approved ? 'ps-btn-quiet' : 'ps-btn-primary'}`;
  }
  row.classList.toggle('is-approved', Boolean(f.approved));
}

function renderValidation(doc) {
  const panel = $('validation-panel');
  if (!doc || !doc.validation) {
    panel.innerHTML = '<p class="ps-card-note">Validation messages appear after extraction.</p>';
    return;
  }
  const v = doc.validation;
  const total = state.recipe.fields.length;
  const approved = v.approvedFields.length;
  const issues = [];
  for (const c of v.conflicts) issues.push(`<li class="ps-issue-error"><strong>${esc(c.code)}</strong>: ${esc(c.message)}</li>`);
  for (const w of v.warnings) issues.push(`<li class="ps-issue-warn"><strong>${esc(w.code)}</strong>: ${esc(w.message)}</li>`);
  const totalLine = v.totalCheck
    ? `<p class="ps-total-check ${v.totalCheck.ok ? 'is-ok' : 'is-error'} mono">Total check: subtotal ${v.totalCheck.subtotal.toFixed(2)} + tax ${v.totalCheck.tax.toFixed(2)} = ${v.totalCheck.expected.toFixed(2)} ${v.totalCheck.ok ? 'matches' : 'DOES NOT match'} printed total ${v.totalCheck.actual.toFixed(2)}.</p>`
    : '<p class="ps-card-note">Total relation check not available (subtotal, tax or total missing).</p>';
  panel.innerHTML = `<div class="ps-validation-head">
      <span class="ps-badge mono ${v.allApproved ? 'is-ok' : ''}">${approved} / ${total} fields approved</span>
      <span class="ps-badge mono ${v.conflicts.length ? 'is-error' : 'is-ok'}">${v.conflicts.length} conflict(s)</span>
      <span class="ps-badge mono ${v.missingFields.length ? 'is-warn' : 'is-ok'}">${v.missingFields.length} missing</span>
    </div>
    ${totalLine}
    ${issues.length ? `<ul class="ps-issue-list">${issues.join('')}</ul>` : '<p class="ps-card-note">No unresolved conflicts or missing-field warnings. Missing fields stay blank and are never invented.</p>'}`;
}

function renderEvidence(doc) {
  const wrap = $('evidence-map');
  if (!doc || !doc.fields || !Object.keys(doc.fields).length) {
    wrap.innerHTML = 'No evidence yet.';
    return;
  }
  const rows = state.recipe.fields
    .map((def) => {
      const f = doc.fields[def.id];
      if (!f) return '';
      const src = f.source;
      return `<button type="button" class="ps-evidence-item" data-evidence-field="${esc(def.id)}">
        <span class="mono">${esc(def.label)}</span>
        <span>${src ? `p${src.page} · x ${(src.bbox.x * 100).toFixed(0)}% y ${(src.bbox.y * 100).toFixed(0)}% · ${esc(src.sourceText?.slice(0, 44) || '')}` : 'no source'}</span>
      </button>`;
    })
    .join('');
  wrap.innerHTML = rows || 'No evidence yet.';
}

function renderRedaction(doc) {
  const list = $('redaction-list');
  const counts = $('redaction-counts');
  if (!doc) {
    counts.textContent = '0 detected';
    list.innerHTML = '';
    return;
  }
  const stats = redactionStats(doc.sensitiveRegions, doc.manualRects);
  counts.textContent = `${stats.detected} detected · ${stats.selected} selected · ${stats.manual} manual`;
  const detected = doc.sensitiveRegions?.length
    ? doc.sensitiveRegions
        .map(
          (r) => `<label class="ps-redaction-item">
            <input type="checkbox" data-redaction-id="${esc(r.id)}" ${r.selected ? 'checked' : ''} />
            <span class="ps-badge">${esc(r.type)}</span>
            <span class="ps-redaction-text">${esc(r.text)}</span>
            <span class="mono ps-redaction-meta">${esc(r.label)} · p${r.page} · x ${(r.bbox.x * 100).toFixed(0)}% y ${(r.bbox.y * 100).toFixed(0)}%</span>
          </label>`,
        )
        .join('')
    : `<p class="ps-card-note">${doc.linesReady ? 'No sensitive patterns matched in this document.' : 'Sensitive spans are detected from OCR/native text after processing.'}</p>`;
  const manual = doc.manualRects?.length
    ? doc.manualRects
        .map(
          (m) => `<div class="ps-manual-item">
            <span class="ps-badge is-warn">manual box</span>
            <span class="mono">p${m.page} · x ${(m.bbox.x * 100).toFixed(0)}% y ${(m.bbox.y * 100).toFixed(0)}% · w ${(m.bbox.w * 100).toFixed(0)}% h ${(m.bbox.h * 100).toFixed(0)}%</span>
            <button type="button" class="ps-btn ps-btn-small ps-btn-quiet" data-remove-manual="${esc(m.id)}">Remove</button>
          </div>`,
        )
        .join('')
    : '';
  list.innerHTML = detected + manual;
}

function renderOcrPanel(doc) {
  const badge = $('text-source-badge');
  const text = $('ocr-text');
  const lines = $('ocr-lines');
  const note = $('source-note');
  if (!doc) {
    badge.textContent = '—';
    text.textContent = '';
    lines.innerHTML = '';
    return;
  }
  if (!doc.linesReady) {
    badge.textContent = doc.status === 'needs-model' ? 'needs models' : doc.status;
    badge.className = 'ps-badge mono';
    text.textContent = '';
    lines.innerHTML = '';
    note.textContent = doc.status === 'needs-model' ? 'This is an image-only scan. Initialize local ONNX models to run PP-OCRv5 detection and recognition; preview and manual redaction boxes remain local.' : 'Text evidence appears after the document is decoded.';
    return;
  }
  badge.textContent = textSourceLabel(doc);
  badge.className = `ps-badge mono ${doc.textSource === 'native_text' ? 'is-ok' : doc.lines.length ? '' : 'is-warn'}`;
  if (doc.textSource === 'native_text') {
    note.textContent = 'Native PDF text layer extracted by PDF.js — OCR models were not needed for this document. Source lines still carry page and bounding-box geometry.';
  } else {
    note.textContent = `Image-only scan OCR'd locally with PP-OCRv5 mobile detection + English recognition via ONNX Runtime Web (${doc.ocrBackend || 'wasm'}). Native text extraction and OCR are reported separately.`;
  }
  text.textContent = doc.ocrText || (doc.warning || 'No text detected in this document.');
  lines.innerHTML = doc.lines.length
    ? doc.lines
        .map(
          (l) =>
            `<div class="ps-ocr-line"><span class="mono">${esc(l.id)} · ${fmtPct(l.confidence ?? 1, 1)} · x ${(l.bbox.x * 100).toFixed(0)}% y ${(l.bbox.y * 100).toFixed(0)}%</span><span>${esc(l.text)}</span></div>`,
        )
        .join('')
    : '<p class="ps-card-note">No OCR/native lines stored for this document.</p>';
}

function drawOverlay() {
  const doc = currentDoc();
  const page = currentPageObj();
  const canvas = $('preview-overlay');
  if (!doc || !page || !canvas || canvas.hidden) return;
  const W = Math.max(1, page.width || 1000);
  const H = Math.max(1, page.height || 1400);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const lw = Math.max(2, Math.round(W / 320));
  if (state.ui.showOcrBoxes && page.lines) {
    ctx.save();
    ctx.strokeStyle = 'rgba(38, 58, 99, 0.9)';
    ctx.lineWidth = lw;
    for (const line of page.lines) {
      ctx.strokeRect(line.bbox.x * W, line.bbox.y * H, line.bbox.w * W, line.bbox.h * H);
    }
    ctx.restore();
  }
  if (state.ui.showRegions && doc.sensitiveRegions) {
    for (const region of doc.sensitiveRegions) {
      if (region.page !== page.page) continue;
      const x = region.bbox.x * W, y = region.bbox.y * H, w = region.bbox.w * W, h = region.bbox.h * H;
      if (state.ui.previewRedaction && region.selected) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#b23a2b';
        ctx.lineWidth = lw;
        ctx.strokeRect(x, y, w, h);
      } else if (region.selected) {
        ctx.fillStyle = 'rgba(178, 58, 43, 0.20)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#b23a2b';
        ctx.lineWidth = lw;
        ctx.strokeRect(x, y, w, h);
      } else {
        ctx.save();
        ctx.setLineDash([lw * 3, lw * 2]);
        ctx.strokeStyle = 'rgba(122, 108, 88, 0.95)';
        ctx.lineWidth = lw;
        ctx.strokeRect(x, y, w, h);
        ctx.restore();
      }
    }
  }
  for (const rect of doc.manualRects || []) {
    if (rect.page !== page.page) continue;
    const x = rect.bbox.x * W, y = rect.bbox.y * H, w = rect.bbox.w * W, h = rect.bbox.h * H;
    if (state.ui.previewRedaction) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(x, y, w, h);
    } else {
      ctx.fillStyle = 'rgba(178, 58, 43, 0.18)';
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeStyle = '#b23a2b';
    ctx.lineWidth = lw;
    ctx.strokeRect(x, y, w, h);
  }
  if (state.ui.dragBox) {
    const b = state.ui.dragBox;
    ctx.save();
    ctx.setLineDash([lw * 3, lw * 2]);
    ctx.strokeStyle = '#b23a2b';
    ctx.lineWidth = lw;
    ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
    ctx.restore();
  }
}

function renderCurrentDoc() {
  const doc = currentDoc();
  const page = currentPageObj();
  const img = $('doc-preview-img');
  const canvas = $('preview-overlay');
  const empty = $('preview-empty');
  if (!doc) {
    $('doc-title').textContent = 'No document selected';
    $('doc-meta').textContent = '—';
    $('studio-meta').textContent = 'Select a document';
    $('page-indicator').textContent = 'Page — / —';
    $('btn-prev-page').disabled = true;
    $('btn-next-page').disabled = true;
    $('btn-rotate-cw').disabled = true;
    $('doc-cleanup').disabled = true;
    img.hidden = true;
    img.removeAttribute('src');
    canvas.hidden = true;
    empty.hidden = false;
    $('btn-export-json').disabled = true;
    $('btn-export-csv').disabled = true;
    $('btn-export-png').disabled = true;
    $('btn-export-pdf').disabled = true;
    renderClassification(null);
    renderFields(null);
    renderValidation(null);
    renderRedaction(null);
    renderOcrPanel(null);
    renderEvidence(null);
    $('redaction-receipt').innerHTML = '';
    return;
  }
  $('doc-title').textContent = doc.name;
  const pageCount = doc.pages.length || 0;
  $('doc-meta').textContent = `${kindLabel(doc)} · ${pageCount || '—'} page(s) · rotation ${doc.rotationCw}° · ${textSourceLabel(doc)} · ${doc.status === 'done' ? 'ready' : doc.status}${doc.timings.ocrMs ? ` · OCR ${fmtMs(doc.timings.ocrMs)}` : ''}`;
  $('studio-meta').textContent = `${doc.id} · ${doc.status === 'done' ? 'processed' : doc.status}`;
  $('page-indicator').textContent = `Page ${doc.currentPage || 1} / ${pageCount || '—'}`;
  $('btn-prev-page').disabled = !page || doc.currentPage <= 1;
  $('btn-next-page').disabled = !page || doc.currentPage >= pageCount;
  $('btn-rotate-cw').disabled = isPdfDoc(doc) || !doc.bytes;
  $('doc-cleanup').disabled = isPdfDoc(doc);
  $('doc-cleanup').value = doc.cleanup || state.recipe.preprocessing.cleanup;
  if (page) {
    const url = pageUrl(page);
    empty.hidden = true;
    img.hidden = false;
    canvas.hidden = false;
    if (img.dataset.url !== url) {
      img.dataset.url = url;
      img.onload = () => drawOverlay();
      img.src = url;
    }
    if (img.complete && img.naturalWidth) drawOverlay();
    else drawOverlay();
    $('preview-note').textContent = `Drag on the page to draw a manual redaction box. Overlay: ${state.ui.showOcrBoxes ? 'OCR boxes on' : 'OCR boxes off'} · ${state.ui.previewRedaction ? 'solid black redaction preview' : 'vermilion/indigo review'} · rotation ${doc.rotationCw}°.`;
  } else {
    empty.hidden = false;
    empty.textContent = doc.status === 'needs-model' ? 'Scan preview is loading…' : doc.status === 'error' ? `Could not process document: ${doc.error}` : 'Decoding document page…';
    img.hidden = true;
    canvas.hidden = true;
  }
  if (doc.status === 'done') {
    $('preview-empty').hidden = true;
  }
  if (doc.error) setStatus($('studio-status'), `Error processing ${doc.name}: ${doc.error}`, 'error');
  else if (doc.status === 'needs-model') setStatus($('studio-status'), `${doc.name}: scan preview ready, but OCR needs local ONNX models. Press “Initialize local ONNX models” to download ${fmtBytes(computePayloadSizes().inferenceBytes)} and process queued scans.`, 'warn');
  else if (doc.warning) setStatus($('studio-status'), `${doc.name}: ${doc.warning}`, 'warn');
  else if (doc.status === 'done') setStatus($('studio-status'), `${doc.name}: processed locally (${kindLabel(doc)} · ${textSourceLabel(doc)}). Review fields and redaction before export.`, 'ok');
  else setStatus($('studio-status'), `${doc.name}: ${doc.statusMessage}`, '');
  $('btn-export-json').disabled = doc.status !== 'done';
  $('btn-export-csv').disabled = doc.status !== 'done';
  $('btn-export-png').disabled = !page || doc.status !== 'done';
  $('btn-export-pdf').disabled = !page || doc.status !== 'done';
  renderClassification(doc);
  renderFields(doc);
  renderValidation(doc);
  renderRedaction(doc);
  renderOcrPanel(doc);
  renderEvidence(doc);
  const receipt = doc.redactionReceipt || state.lastRedactionReceipt;
  if (receipt && receipt.docId === doc.id) {
    $('redaction-receipt').innerHTML = `<pre>${esc(JSON.stringify(receipt, null, 2))}</pre>`;
  } else if (!doc.redactionReceipt) {
    $('redaction-receipt').innerHTML = '';
  }
  if (img.hidden) drawOverlay();
}

/* ---------------- Field interactions ---------------- */

function handleFieldInput(id, value) {
  const doc = currentDoc();
  if (!doc || !doc.fields[id]) return;
  const f = doc.fields[id];
  f.inputValue = value;
  f.edited = value !== f.sourceValue;
  f.approved = false;
  f.approvedValue = null;
  doc.validation = validateExtraction(doc.fields, state.recipe);
  for (const def of state.recipe.fields) refreshFieldRow(doc, def.id);
  renderValidation(doc);
  renderEvidence(doc);
}

function handleApprove(id) {
  const doc = currentDoc();
  if (!doc || !doc.fields[id]) return;
  const def = state.recipe.fields.find((d) => d.id === id);
  const f = doc.fields[id];
  if (!def) return;
  if (f.approved) {
    f.approved = false;
    f.approvedValue = null;
  } else {
    if (fieldBlocked(doc, def, f)) {
      setStatus($('studio-status'), `Cannot approve ${def.label}: enter a value and resolve conflicts first.`, 'error');
      return;
    }
    const ok = approveField(f, state.recipe);
    if (!ok) {
      setStatus($('studio-status'), `Cannot approve ${def.label}: unresolved conflict or empty value.`, 'error');
      return;
    }
  }
  doc.validation = validateExtraction(doc.fields, state.recipe);
  renderFields(doc);
  renderValidation(doc);
  renderEvidence(doc);
  drawOverlay();
  setStatus($('studio-status'), f.approved ? `Approved ${def.label} (${f.approvedValue}).` : `Approval cleared for ${def.label}.`, f.approved ? 'ok' : '');
}

function handleUseCandidate(id, value) {
  const doc = currentDoc();
  if (!doc || !doc.fields[id]) return;
  const f = doc.fields[id];
  f.inputValue = value;
  f.edited = value !== f.sourceValue;
  f.approved = false;
  f.approvedValue = null;
  doc.validation = validateExtraction(doc.fields, state.recipe);
  renderFields(doc);
  renderValidation(doc);
  renderEvidence(doc);
  setStatus($('studio-status'), `Selected candidate “${value}” for ${id}; review and approve when ready.`, '');
}

function showEvidence(id) {
  const doc = currentDoc();
  const f = doc?.fields?.[id];
  if (!f?.source) return;
  doc.currentPage = Math.max(1, Math.min(doc.pages.length || 1, f.source.page || 1));
  state.ui.showOcrBoxes = true;
  $('toggle-ocr-boxes').checked = true;
  renderCurrentDoc();
  setStatus($('studio-status'), `Source evidence for ${id}: page ${f.source.page}, line “${(f.source.sourceText || '').slice(0, 70)}”.`, '');
}

/* ---------------- Redaction interactions & export ---------------- */

function renderRedactionReceipt(receipt) {
  $('redaction-receipt').innerHTML = `<pre>${esc(JSON.stringify(receipt, null, 2))}</pre>`;
}

async function exportRedaction(kind) {
  const doc = currentDoc();
  if (!doc || doc.status !== 'done' || !doc.pages.length) {
    setStatus($('redaction-status'), 'Process the document before exporting redactions.', 'error');
    return null;
  }
  const boxesTotal = doc.pages.reduce((a, p) => a + selectedRedactionBoxes(doc.sensitiveRegions, doc.manualRects, p.page).length, 0);
  if (boxesTotal === 0) {
    setStatus($('redaction-status'), 'No redaction boxes are selected. Select a detected sensitive span or draw a manual box before exporting.', 'error');
    return null;
  }
  setStatus($('redaction-status'), `Flattening ${doc.pages.length} page(s) with ${boxesTotal} black box(es) in the preprocessing worker…`);
  try {
    const pagesPayload = doc.pages.map((p) => ({
      bytes: p.previewBytes,
      mime: p.previewMime,
      boxes: selectedRedactionBoxes(doc.sensitiveRegions, doc.manualRects, p.page),
    }));
    const resp = await preSup.request({ type: 'flatten-pages', pages: pagesPayload }, { timeoutMs: 45000 });
    const flat = resp.result;
    let outputBytes;
    let filename;
    let receipt;
    if (kind === 'png') {
      const p = doc.pages[doc.currentPage - 1];
      const flatPage = flat.pages[doc.currentPage - 1];
      outputBytes = flatPage.pngBytes;
      filename = `${slugify(doc.name.replace(/\.[^.]+$/, ''))}-page${doc.currentPage}-redacted.png`;
      const sha = await sha256Hex(outputBytes);
      downloadBlob(new Blob([outputBytes], { type: 'image/png' }), filename);
      receipt = {
        schema: 'wasmtastic.papersignal-redaction-receipt/v0.1',
        docId: doc.id,
        mode: 'png',
        page: doc.currentPage,
        pages: [doc.currentPage],
        boxesApplied: selectedRedactionBoxes(doc.sensitiveRegions, doc.manualRects, doc.currentPage).length,
        bytes: outputBytes.byteLength,
        sha256: sha,
        rasterized: true,
        flattened: true,
        pngMetadataStripped: true,
        textLayerRemoved: true,
        underlyingPixelsReplaced: true,
        verify: { format: 'PNG', metadataChunksRemoved: true, rasterOnly: true },
        generatedAt: new Date().toISOString(),
        engineVersion: ENGINE_VERSION,
        recipeId: state.recipe.id,
      };
    } else {
      const pdfPages = flat.pages.map((p) => ({ jpeg: p.jpegBytes, width: p.width, height: p.height }));
      outputBytes = buildFlattenedPdf(pdfPages);
      filename = `${slugify(doc.name.replace(/\.[^.]+$/, ''))}-flattened-redacted.pdf`;
      const sha = await sha256Hex(outputBytes);
      const verify = verifyFlattenedPdf(outputBytes);
      downloadBlob(new Blob([outputBytes], { type: 'application/pdf' }), filename);
      receipt = {
        schema: 'wasmtastic.papersignal-redaction-receipt/v0.1',
        docId: doc.id,
        mode: 'pdf',
        pages: doc.pages.map((p) => p.page),
        boxesApplied: boxesTotal,
        bytes: outputBytes.byteLength,
        sha256: sha,
        rasterized: true,
        flattened: true,
        textLayerRemoved: verify.noFonts && verify.noTextOperators && verify.imageOnlyPages,
        metadataRemoved: verify.noInfo && verify.noMetadata && verify.noXmp,
        underlyingPixelsReplaced: true,
        jpegMetadataStripped: true,
        verify,
        generatedAt: new Date().toISOString(),
        engineVersion: ENGINE_VERSION,
        recipeId: state.recipe.id,
        note: 'Rebuilt from rasterized page images only; original PDF text layer, fonts, Info dictionary and XMP metadata are not included.',
      };
    }
    doc.redactionReceipt = receipt;
    state.lastRedactionReceipt = receipt;
    renderRedactionReceipt(receipt);
    setStatus(
      $('redaction-status'),
      kind === 'png'
        ? `Exported flattened PNG (${fmtBytes(receipt.bytes)}, black boxes under ${receipt.boxesApplied} region(s); no hidden text layer possible).`
        : `Exported flattened image-only PDF (${fmtBytes(receipt.bytes)}, ${receipt.pages.length} page(s), ${receipt.boxesApplied} box(es)); verified no fonts/text operators/Info/XMP.`,
      'ok',
    );
    return receipt;
  } catch (err) {
    setStatus($('redaction-status'), `Redaction export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return null;
  }
}

/* ---------------- Exports ---------------- */

function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildCsv(doc) {
  const f = doc.fields || {};
  const val = (id) => (f[id]?.approved ? f[id].approvedValue ?? f[id].inputValue : f[id]?.inputValue ?? '');
  const approved = state.recipe.fields.filter((d) => f[d.id]?.approved).map((d) => d.id);
  const unapproved = state.recipe.fields.filter((d) => !f[d.id]?.approved).map((d) => d.id);
  const headers = [
    'document', 'vendor', 'invoice_number', 'po_number', 'invoice_date', 'subtotal', 'tax', 'total', 'currency', 'amount',
    'category', 'classification_source', 'classification_confidence', 'classification_uncertain',
    'approved_fields', 'unapproved_fields', 'validation_conflicts', 'source_kind', 'text_source', 'recipe_id',
  ];
  const row = [
    doc.name, val('vendor'), val('invoice_number'), val('po_number'), val('document_date'), val('subtotal'), val('tax'), val('total'), val('currency'), val('total'),
    doc.classification?.category || 'unknown', doc.classification?.source || '', doc.classification?.confidence ?? '', doc.classification?.uncertain ?? '',
    approved.join(';'), unapproved.join(';'), (doc.validation?.conflicts || []).map((c) => c.code).join(';'), doc.kind, doc.textSource, state.recipe.id,
  ];
  return `${headers.join(',')}\n${row.map(csvCell).join(',')}\n`;
}

async function buildExtractExport(doc) {
  const pageHashes = [];
  for (const p of doc.pages) pageHashes.push({ page: p.page, width: p.width, height: p.height, textSource: p.textSource || 'none' });
  const sourceSha = await sha256Hex(doc.bytes);
  const rHash = await recipeHash(state.recipe);
  return {
    schema: EXTRACT_SCHEMA,
    engineVersion: ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    document: {
      id: doc.id,
      name: doc.name,
      source: doc.source,
      kind: doc.kind,
      format: doc.format,
      pageCount: doc.pages.length,
      rotationCw: doc.rotationCw,
      textSource: doc.textSource,
      sourceSha256: sourceSha,
      bytes: doc.bytes.byteLength,
      pages: pageHashes,
    },
    recipe: { id: state.recipe.id, name: state.recipe.name, schema: RECIPE_SCHEMA, hash: rHash },
    classification: doc.classification,
    fields: effectiveExportFields(doc.fields, state.recipe),
    validation: doc.validation,
    approvals: {
      approvedFields: state.recipe.fields.filter((d) => doc.fields[d.id]?.approved).map((d) => d.id),
      allApproved: Boolean(doc.validation?.allApproved),
      note: 'Unapproved fields are exported with approved=false and source="extracted"/"manual_edit"; missing values are null and never invented.',
    },
    redaction: {
      detected: doc.sensitiveRegions?.length || 0,
      selected: doc.sensitiveRegions?.filter((r) => r.selected).length || 0,
      manual: doc.manualRects?.length || 0,
      regions: (doc.sensitiveRegions || []).map((r) => ({ id: r.id, type: r.type, label: r.label, text: r.text, page: r.page, bbox: r.bbox, selected: r.selected })),
      manualRects: (doc.manualRects || []).map((m) => ({ id: m.id, page: m.page, bbox: m.bbox })),
      exportReceipt: doc.redactionReceipt || null,
    },
    text: {
      ocrText: doc.ocrText,
      lines: doc.lines.map((l) => ({ id: l.id, page: l.page, text: l.text, confidence: l.confidence ?? 1, bbox: l.bbox, source: l.source || 'ocr' })),
    },
    agentforgeCsvColumns: ['document', 'vendor', 'invoice_number', 'po_number', 'invoice_date', 'amount', 'category'],
    workflowBoundary: 'Local document intake and review output; verify before posting to accounting or external systems.',
  };
}

function handleExportJson() {
  const doc = currentDoc();
  if (!doc || doc.status !== 'done') return;
  buildExtractExport(doc).then((exp) => {
    state.lastExport = exp;
    exportJsonFile(exp, `${slugify(doc.name.replace(/\.[^.]+$/, ''))}-extract.json`);
    setStatus($('studio-status'), `Exported extraction JSON for ${doc.name}${doc.validation?.allApproved ? ' (all fields approved)' : ' (includes unapproved fields flagged approved=false)'}.`, 'ok');
  });
}

function handleExportCsv() {
  const doc = currentDoc();
  if (!doc || doc.status !== 'done') return;
  const csv = buildCsv(doc);
  downloadTextFile(csv, `${slugify(doc.name.replace(/\.[^.]+$/, ''))}-extract.csv`, 'text/csv;charset=utf-8');
  setStatus($('studio-status'), `Exported CSV row for ${doc.name} (AgentForge/Local Audit Desk-friendly columns).`, 'ok');
}

/* ---------------- Recipe UI ---------------- */

function renderRecipeSummary() {
  const r = state.recipe;
  $('recipe-summary').textContent = `${r.fields.length} fields · ${r.redaction.patterns.length} redaction patterns · ${r.classification.mode} / ${fmtPct(r.classification.confidenceThreshold, 0)}`;
  $('recipe-json').value = JSON.stringify(r, null, 2);
}

async function applyRecipeObject(recipe, { sourceNote = '' } = {}) {
  state.recipe = recipe;
  state.recipeHash = await recipeHash(recipe);
  renderRecipeSummary();
  const count = await refreshAllDoneForRecipe();
  renderRecipeSummary();
  return count;
}

async function validateAndApplyRecipe() {
  let raw;
  try {
    raw = parseJsonText($('recipe-json').value);
  } catch (err) {
    setStatus($('recipe-status'), `Recipe rejected: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return false;
  }
  const parsed = parseRecipe(raw);
  if (!parsed.ok) {
    setStatus($('recipe-status'), `Recipe rejected: ${parsed.errors.slice(0, 6).join(' ')}`, 'error');
    return false;
  }
  const count = await applyRecipeObject(parsed.recipe);
  setStatus($('recipe-status'), `Applied recipe “${parsed.recipe.name}” (${parsed.recipe.id}) to ${count} processed document(s). Field approvals were reset for re-extraction; queued/unprocessed documents will use the new recipe.`, 'ok');
  return true;
}

async function resetRecipe() {
  const def = parseRecipe(defaultValueRecipe());
  if (!def.ok) return;
  state.recipe = def.recipe;
  renderRecipeSummary();
  const count = await refreshAllDoneForRecipe();
  setStatus($('recipe-status'), `Default document workflow restored and replayed across ${count} processed document(s), resetting field approvals.`, 'ok');
}

function handleRecipeImport(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  readFileText(file)
    .then((text) => {
      $('recipe-json').value = text;
      return validateAndApplyRecipe();
    })
    .catch((err) => setStatus($('recipe-status'), `Recipe import failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
}

async function replayRecipe() {
  const parsed = parseRecipe(state.recipe);
  if (!parsed.ok) {
    setStatus($('recipe-status'), `Stored recipe is invalid: ${parsed.errors.join(' ')}`, 'error');
    return;
  }
  const count = await refreshAllDoneForRecipe();
  setStatus($('recipe-status'), `Replayed recipe “${state.recipe.id}” against stored native/OCR lines for ${count} processed document(s) without re-downloading models or re-running OCR. Field approvals were reset; geometry and deterministic outputs recomputed.`, 'ok');
}

/* ---------------- AI recipe drafting ---------------- */

function validateAiRecipe(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'] };
  if (!raw.recipe || typeof raw.recipe !== 'object' || Array.isArray(raw.recipe)) return { ok: false, errors: ['AI candidate missing recipe object.'] };
  const candidate = { ...raw.recipe };
  if (!candidate.createdWith) candidate.createdWith = { mode: 'ai-assisted', model: state.aiMeta?.model || null };
  if (!candidate.createdAt) candidate.createdAt = new Date().toISOString();
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) candidate.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'AI document workflow';
  if (typeof candidate.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(candidate.id)) candidate.id = slugify(raw.name || candidate.name);
  if (typeof candidate.description !== 'string' || !candidate.description.trim()) candidate.description = String(raw.description || 'AI-authored declarative document workflow.').slice(0, 700);
  const parsed = parseRecipe(candidate);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.slice(0, 12) };
  const recipe = { ...parsed.recipe, createdWith: { mode: 'ai-assisted', model: state.aiMeta?.model || null }, createdAt: new Date().toISOString() };
  return { ok: true, value: recipe, errors: [] };
}

function aiSystemPrompt() {
  return [
    'You translate small-business document workflow requests into a declarative Paper Signal recipe JSON. Return only JSON matching the schema; never output JavaScript, code, markdown or document contents.',
    `Recipe schema: schema="${RECIPE_SCHEMA}", id (lowercase letters/numbers/-/_), name (1..120 chars), description (<=700 chars), preprocessing {cleanup: "auto"|"none"|"enhance", minLineConfidence 0..1}, classification {mode: "model"|"rules"|"hybrid", confidenceThreshold 0..1, rules: array of {category: "invoice"|"purchase_order"|"receipt"|"statement"|"general_document", keywords: array of lowercase strings 1..30, exclude: optional array of strings} max 12}, fields: array of {id: lowercase identifier, label, type: "text"|"code"|"date"|"money"|"currency", strategy: "regex"|"firstHeader", patterns: array of {regex, flags "i"|"m" or "", group integer 0..4} max 4; firstHeader only for type text; regex fields need >=1 pattern}, validation {totalTolerance 0.001..100, checkTotalRelation boolean}, redaction {patterns: array of {id, label, regex} max 20}, outputSchema optional "${EXTRACT_SCHEMA}".`,
    'Rules: regex patterns must be safe JavaScript regular expressions without nested quantifiers, max 240 chars; redaction regexes outside groups are global. Categories are limited to invoice, purchase_order, receipt, statement, general_document. Include vendor field for firstHeader if useful. Do not invent document-specific data or include any sample document text; recipes are generic patterns only.',
    'You may add fields (max 20 total) such as tip, due_date, customer_id or loyalty_number when the request asks. Total validation currently checks subtotal + tax = total only. Optional new redaction patterns are allowed up to 20 total. Preserve existing fields where sensible if a current recipe is provided.',
  ].join('\n');
}

async function generateAiDraft() {
  const controller = $('ps-ai-config')?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) {
    setStatus($('ai-status'), 'Describe the workflow you want drafted first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. All local extraction, redaction, recipes and benchmarks work without AI; expand configuration to add a BYOK key.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) {
    setStatus($('ai-status'), 'Choose a model in OpenRouter configuration first.', 'error');
    return;
  }
  const includeRecipe = Boolean($('ai-include-recipe')?.checked);
  const recipeContext = includeRecipe ? `\n\nCurrent recipe JSON for context (no document data):\n${JSON.stringify(state.recipe)}` : '';
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiRecipe(raw) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'Requesting declarative recipe candidate via experimental BYOK OpenRouter (no document bytes, OCR text or field values sent)…');
  try {
    const res = await controller.provider.complete({
      model,
      temperature: 0,
      maxOutputTokens: 2400,
      reasoningDisabled: true,
      messages: [
        { role: 'system', content: aiSystemPrompt() },
        { role: 'user', content: `Workflow request: ${request}${recipeContext}` },
      ],
      responseSchema: {
        name: 'papersignal_recipe_candidate',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'description', 'recipe'],
          properties: {
            name: { type: 'string', minLength: 2, maxLength: 120 },
            description: { type: 'string', minLength: 5, maxLength: 600 },
            recipe: { type: 'object', additionalProperties: true },
          },
        },
      },
    });
    if (!res.ok) {
      setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error');
      return;
    }
    state.aiMeta = { model, usage: res.usage || null };
    const proposal = state.aiReview.propose(res.parsed || {}, { model, usage: res.usage || null });
    const output = $('ai-output');
    output.hidden = false;
    const cost = res.usage
      ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}).`
      : 'Cost unavailable.';
    if (!proposal.ok) {
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul class="ps-issue-list ps-issue-error">${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="ps-card-note">${esc(cost)} Nothing was applied. The current recipe and processed documents are unchanged.</p>`;
      setStatus($('ai-status'), 'AI response failed declarative recipe validation; draft rejected.', 'error');
      return;
    }
    const cand = state.aiReview.pending.value;
    const draftName = state.aiReview.pending.raw?.name || cand.name;
    output.innerHTML = `<h4>${esc(draftName)}</h4><p class="ps-card-note">Recipe “${esc(cand.name)}” · ${esc(cand.description)}</p>
      <div class="ps-ai-summary mono"><span>${cand.fields.length} fields</span><span>${cand.redaction.patterns.length} redaction patterns</span><span>${esc(cand.classification.mode)} / ${fmtPct(cand.classification.confidenceThreshold, 0)}</span><span>${cand.classification.rules.length} rules</span></div>
      <details class="ps-details"><summary>Review candidate recipe JSON before applying</summary><pre>${esc(JSON.stringify(cand, null, 2))}</pre></details>
      <p class="ps-card-note">${esc(cost)} Candidate is validated but NOT applied. Press “Apply validated recipe” to re-extract processed documents; nothing is sent anywhere.</p>`;
    $('btn-ai-apply').disabled = false;
    $('btn-ai-reject').disabled = false;
    setStatus($('ai-status'), 'Validated AI-authored recipe ready for review. Nothing applied yet.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

async function applyAiDraft() {
  const cand = state.aiReview.apply();
  if (!cand) return;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  const count = await applyRecipeObject(cand);
  setStatus($('ai-status'), `AI-authored recipe “${cand.name}” applied after explicit review and re-validated locally across ${count} processed document(s). Field approvals were reset for re-extraction.`, 'ok');
  setStatus($('recipe-status'), `Applied AI-assisted recipe “${cand.name}” (${cand.id}); local validation passed.`, 'ok');
}

function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI draft rejected. Current recipe and processed documents are unchanged.', '');
}

/* ---------------- Telemetry ---------------- */

function memorySnapshot() {
  if (typeof performance !== 'undefined' && performance.memory) {
    return {
      available: true,
      source: 'performance.memory (JS heap)',
      usedJSHeapSize: performance.memory.usedJSHeapSize,
      totalJSHeapSize: performance.memory.totalJSHeapSize,
      jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
      wasmLinearMemoryBytes: null,
      note: 'JS heap measured; ONNX Runtime Web WASM linear memory is not exposed by the runtime API.',
    };
  }
  return { available: false, source: 'performance.memory unavailable', wasmLinearMemoryBytes: null, note: 'Browser does not expose JS heap or WASM linear memory in this context; model weights are reported from verified downloads instead.' };
}

function renderTelemetry() {
  const sizes = computePayloadSizes();
  const info = state.initInfo;
  if (info) {
    $('tel-init').textContent = `Total ${fmtMs(info.totalMs)} · fetch ${fmtMs(info.modelFetchMs)} · import ${fmtMs(info.importMs)} · sessions ${fmtMs(info.sessionMs)} · ${info.integrity.verified.length} files SHA-256 verified`;
    const b = info.backend;
    $('tel-backend').textContent = `${b.active.toUpperCase()} active (requested ${b.requested}; navigator.gpu=${b.gpuAvailable ? 'present' : 'absent'}, adapter=${b.adapterAvailable ? 'present' : 'absent'})${b.fallbackReason ? ` · ${b.fallbackReason}` : ''}`;
    $('tel-download').textContent = `${fmtBytes(info.integrity.bytes)} verified at runtime (${fmtBytes(sizes.inferenceBytes)} raw inference payload incl. manifests)`;
  } else {
    $('tel-init').textContent = 'Not initialized (model gate shows download size before init)';
    $('tel-backend').textContent = typeof navigator !== 'undefined' && navigator.gpu ? 'Not initialized · navigator.gpu present; preference checked' : 'Not initialized · navigator.gpu absent in this browser';
    $('tel-download').textContent = `0 B downloaded · planned inference payload ${fmtBytes(sizes.inferenceBytes)} raw`;
  }
  const doc = currentDoc();
  if (state.benchmark?.evaluation) {
    const ev = state.benchmark.evaluation;
    $('tel-ocr').textContent = `${state.benchmark.documents} docs · mean OCR time ${fmtMs(state.benchmark.meanOcrMs)}/page · ${state.benchmark.throughputPagesPerSec.toFixed(2)} pages/s · mean CER ${ev.ocr.meanCer}% / WER ${ev.ocr.meanWer}% (synthetic)`;
  } else if (doc?.timings?.ocrMs) {
    $('tel-ocr').textContent = `${fmtMs(doc.timings.ocrMs)} for ${doc.pages.length} page(s) on ${doc.ocrBackend || 'wasm'}; last lines ${doc.lastOcrTimings?.lines ?? '—'}`;
  } else {
    $('tel-ocr').textContent = 'No OCR run yet';
  }
  const mem = memorySnapshot();
  $('tel-memory').textContent = mem.available
    ? `JS heap used ${fmtBytes(mem.usedJSHeapSize)} / limit ${fmtBytes(mem.jsHeapSizeLimit)}; WASM linear memory not exposed by ORT Web (weights ${fmtBytes(sizes.modelBytes)})`
    : `WASM linear memory not exposed by ORT Web; ${mem.note} (weights ${fmtBytes(sizes.modelBytes)})`;
  $('stamp-egress').textContent = 'Zero document upload';
}

/* ---------------- Synthetic benchmark ---------------- */

async function runBenchmark() {
  if (!state.modelReady) {
    setStatus($('benchmark-status'), 'Initialize local ONNX models before evaluating the corpus. No synthetic document is sent anywhere.', 'error');
    return null;
  }
  if (state.benchmarkRunning) return state.benchmark;
  state.benchmarkRunning = true;
  $('btn-run-benchmark').disabled = true;
  setStatus($('benchmark-status'), 'Preparing all 11 synthetic documents with the current recipe (oracle 90° CW orientation for rotated-invoice.jpg)…');
  try {
    await pumpQueue();
    const resetFlag = Boolean($('bench-reset')?.checked);
    const docs = [];
    for (const truthDoc of state.groundTruth.documents) {
      let doc = state.docs.find((d) => d.source === 'corpus' && d.id === truthDoc.id);
      const desiredRotation = isPdfDoc({ format: truthDoc.format, name: truthDoc.file, mime: MIME_BY_EXT[truthDoc.format] }) ? 0 : truthDoc.rotationFixCw || 0;
      if (!doc) {
        if (state.docs.length >= MAX_DOCS) throw new Error('Cannot evaluate: document queue is full with other documents.');
        const bytes = await fetchCorpusBytes(truthDoc);
        doc = makeCorpusDoc(truthDoc, bytes);
        doc.rotationCw = desiredRotation;
        state.docs.push(doc);
      }
      const needsRotation = !isPdfDoc(doc) && doc.rotationCw !== desiredRotation;
      if (needsRotation) {
        doc.rotationCw = desiredRotation;
        resetDocForReprocess(doc);
      }
      let freshRecipe = await recipeHash(state.recipe);
      if (doc.linesReady && doc.status === 'done' && doc.recipeHash !== freshRecipe) {
        await refreshDocForRecipe(doc);
      }
      if (!doc.linesReady || doc.status !== 'done' || needsRotation || (resetFlag && doc.benchmarkSignature !== `${freshRecipe}:${desiredRotation}`)) {
        if (resetFlag || !doc.linesReady || needsRotation || doc.status !== 'done') {
          if (doc.linesReady && doc.status === 'done' && !needsRotation && !resetFlag) {
            // already valid
          } else if (doc.linesReady && doc.status === 'done' && !needsRotation && resetFlag) {
            await refreshDocForRecipe(doc);
          } else {
            if (doc.linesReady && !needsRotation && doc.status === 'done' && resetFlag) await refreshDocForRecipe(doc);
            else {
              if (!needsRotation && doc.linesReady && doc.status === 'done') {
                await refreshDocForRecipe(doc);
              } else {
                if (!doc.pages.length) {
                  doc.status = 'queued';
                  doc.statusMessage = 'Benchmark processing…';
                  await processDoc(doc);
                } else {
                  doc.status = 'queued';
                  await processDoc(doc);
                }
              }
            }
          }
        }
      }
      doc.benchmarkSignature = `${freshRecipe}:${desiredRotation}`;
      if (doc.status !== 'done') throw new Error(`Benchmark could not process ${truthDoc.id}: ${doc.error || doc.status}`);
      docs.push(doc);
      if (state.currentDocId === doc.id) renderCurrentDoc();
    }
    renderQueue();
    const results = docs.map((d) => ({
      id: d.id,
      status: d.status,
      ocrText: d.ocrText,
      fields: d.fields,
      classification: d.classification,
      sensitiveRegions: d.sensitiveRegions,
      rotationCw: d.rotationCw,
    }));
    const evaluation = evaluateCorpus(results, state.groundTruth, state.recipe);
    const perDocTiming = {};
    let totalOcrMs = 0;
    for (const d of docs) {
      const ocrMs = d.timings.ocrMs || 0;
      totalOcrMs += ocrMs;
      perDocTiming[d.id] = { ocrMs: Number(ocrMs.toFixed(2)), ingestMs: Number((d.timings.ingestMs || 0).toFixed(2)), preprocessMs: Number((d.timings.preprocessMs || 0).toFixed(2)), totalMs: Number((d.timings.processingMs || 0).toFixed(2)), textSource: d.textSource, kind: d.kind, backend: d.ocrBackend || 'native_text' };
    }
    const info = state.initInfo;
    const bench = {
      schema: 'wasmtastic.papersignal-benchmark/v0.1',
      generatedAt: new Date().toISOString(),
      engineVersion: ENGINE_VERSION,
      recipeId: state.recipe.id,
      recipeHash: await recipeHash(state.recipe),
      backend: info?.backend?.active || 'unknown',
      init: info
        ? { totalMs: Number(info.totalMs.toFixed(2)), modelFetchMs: Number(info.modelFetchMs.toFixed(2)), importMs: Number(info.importMs.toFixed(2)), sessionMs: Number(info.sessionMs.toFixed(2)), verifiedFiles: info.integrity.verified, integrityBytes: info.integrity.bytes, backend: info.backend }
        : null,
      memory: memorySnapshot(),
      documents: docs.length,
      totalOcrMs: Number(totalOcrMs.toFixed(2)),
      meanOcrMs: Number((totalOcrMs / Math.max(1, docs.length)).toFixed(2)),
      throughputPagesPerSec: Number((docs.length / Math.max(0.001, totalOcrMs / 1000)).toFixed(3)),
      perDocTiming,
      evaluation,
      oracleOrientationNote: 'rotated-invoice.jpg is evaluated after applying the ground-truth 90° CW correction (oracle orientation for the synthetic benchmark only); interactive intake uses manual rotation and does not auto-orient scans.',
      limitation: 'Synthetic corpus only (11 generated documents). Templates, fonts and degradations are artificial; metrics are not real-world OCR, extraction or redaction guarantees.',
    };
    state.benchmark = bench;
    renderBenchmark();
    $('btn-export-benchmark').disabled = false;
    renderTelemetry();
    setStatus(
      $('benchmark-status'),
      `Benchmark complete: ${evaluation.docsEvaluated}/${evaluation.docsTotal} synthetic documents on ${bench.backend.toUpperCase()}; mean CER ${evaluation.ocr.meanCer}% / WER ${evaluation.ocr.meanWer}%; field accuracy ${evaluation.fields.accuracyPct}%; redaction recall ${evaluation.redaction.recallPct}% / precision ${evaluation.redaction.precisionPct}%. Synthetic corpus only.`,
      'ok',
    );
    return bench;
  } catch (err) {
    setStatus($('benchmark-status'), `Benchmark failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return null;
  } finally {
    state.benchmarkRunning = false;
    $('btn-run-benchmark').disabled = false;
    renderStamp();
  }
}

function renderBenchmark() {
  const bench = state.benchmark;
  const summary = $('benchmark-summary');
  const table = $('benchmark-table');
  if (!bench) {
    summary.innerHTML = '';
    table.innerHTML = '<tr><td colspan="8">No benchmark yet.</td></tr>';
    return;
  }
  const ev = bench.evaluation;
  summary.innerHTML = `<div class="ps-metric-grid">
    <div><span class="ps-metric-val">${ev.ocr.meanCer}%</span><span class="ps-metric-label">mean CER</span></div>
    <div><span class="ps-metric-val">${ev.ocr.meanWer}%</span><span class="ps-metric-label">mean WER</span></div>
    <div><span class="ps-metric-val">${ev.fields.accuracyPct}%</span><span class="ps-metric-label">field accuracy</span></div>
    <div><span class="ps-metric-val">${ev.classification.modelTop1Pct}%</span><span class="ps-metric-label">model top-1</span></div>
    <div><span class="ps-metric-val">${ev.classification.modelThresholdedPct}%</span><span class="ps-metric-label">model thresholded</span></div>
    <div><span class="ps-metric-val">${ev.classification.rulesPct}%</span><span class="ps-metric-label">rules</span></div>
    <div><span class="ps-metric-val">${ev.classification.finalPct}%</span><span class="ps-metric-label">hybrid final</span></div>
    <div><span class="ps-metric-val">${ev.redaction.recallPct}% / ${ev.redaction.precisionPct}%</span><span class="ps-metric-label">redaction recall / precision</span></div>
  </div>
  <p class="ps-card-note mono">${bench.documents} docs · ${bench.backend.toUpperCase()} · init ${fmtMs(bench.init?.totalMs)} · mean OCR ${fmtMs(bench.meanOcrMs)}/doc · ${bench.throughputPagesPerSec} docs/s · ${bench.evaluation.classification.uncertainCount} uncertain classification(s)</p>
  <p class="ps-card-note">${esc(bench.limitation)} ${esc(bench.oracleOrientationNote)}</p>`;
  table.innerHTML = ev.perDoc
    .map((row) => {
      const timing = bench.perDocTiming[row.id] || {};
      const doc = state.docs.find((d) => d.source === 'corpus' && d.id === row.id);
      if (!row.evaluated) return `<tr><td>${esc(row.id)}</td><td colspan="7">${esc(row.reason || 'not evaluated')}</td></tr>`;
      const cls = row.classification;
      const clsText = `model ${esc(prettyCategory(cls.modelTop))} / rules ${esc(prettyCategory(cls.rules))} / final ${esc(prettyCategory(cls.final))}${cls.uncertain ? ' · uncertain' : ''}`;
      const red = row.redaction;
      return `<tr>
        <th scope="row">${esc(row.id)}<span class="ps-bench-sub mono">${esc(row.rotationApplied ? `rot ${doc?.rotationCw ?? 0}°` : 'rotation mismatch')}</span></th>
        <td>${esc(doc?.kind || '—')} · ${esc(timing.textSource || '—')}</td>
        <td class="mono">${row.cerPct}%</td>
        <td class="mono">${row.werPct}%</td>
        <td class="mono">${row.fieldsCorrect}/${row.fieldsTotal}${row.exactFields ? ' ✓' : ''}</td>
        <td>${clsText}</td>
        <td class="mono">${red.matched}/${red.truth} truth · ${red.detected} det</td>
        <td class="mono">${fmtMs(timing.ocrMs ?? 0)}</td>
      </tr>`;
    })
    .join('');
}

async function runBackendComparison() {
  if (state.compareRunning) return state.compare;
  if (!state.modelReady) {
    setStatus($('benchmark-status'), 'Initialize local ONNX models before comparing backends.', 'error');
    return null;
  }
  state.compareRunning = true;
  $('btn-compare-backends').disabled = true;
  const wrap = $('compare-result');
  wrap.innerHTML = '<p class="ps-status">Spawning two OS-isolated workers (WebGPU-preferred and WASM-forced) to initialize local models and OCR <code>clean-receipt.png</code>…</p>';
  try {
    const truthDoc = state.groundTruth.documents.find((d) => d.id === 'clean-receipt');
    const bytes = await fetchCorpusBytes(truthDoc);
    const runOne = async (prefer) => {
      const sup = createWorkerSupervisor({
        url: '/experiments/papersignal/src/ocr-worker.js',
        workerOptions: { type: 'module' },
        name: prefer ? 'compare-webgpu' : 'compare-wasm',
      });
      try {
        const initResp = await sup.request({ type: 'init', preferWebGPU: prefer }, { timeoutMs: 180000 });
        const info = initResp.result;
        const ocrResp = await sup.request(
          { type: 'ocr', bytes: bytes.slice(), mime: 'image/png', minConfidence: state.recipe.preprocessing.minLineConfidence, page: 1 },
          { timeoutMs: 180000 },
        );
        const r = ocrResp.result;
        const text = r.lines.map((l) => l.text).join('\n');
        return {
          requested: prefer ? 'webgpu' : 'wasm',
          active: info.backend.active,
          gpuAvailable: info.backend.gpuAvailable,
          adapterAvailable: info.backend.adapterAvailable,
          fallbackReason: info.backend.fallbackReason || '',
          initMs: Number(info.totalMs.toFixed(2)),
          ocrMs: Number(r.timings.totalMs.toFixed(2)),
          lines: r.lines.length,
          cerPct: Number((characterErrorRate(truthDoc.ocrText, text) * 100).toFixed(2)),
          verifiedBytes: info.integrity.bytes,
        };
      } finally {
        sup.dispose();
      }
    };
    const webgpu = await runOne(true);
    const wasm = await runOne(false);
    let conclusion;
    if (webgpu.active === 'webgpu' && wasm.active === 'wasm') {
      conclusion = `WebGPU active (${fmtMs(webgpu.ocrMs)} OCR) vs WASM active (${fmtMs(wasm.ocrMs)} OCR) on clean-receipt.png; single synthetic sample, not a general speed claim.`;
    } else {
      conclusion = `WebGPU was unavailable in this browser/device (${webgpu.fallbackReason || 'no adapter'}); both workers ran single-threaded WASM. WebGPU acceleration could not be measured here — reported honestly rather than estimated.`;
    }
    state.compare = { schema: 'wasmtastic.papersignal-backend-compare/v0.1', generatedAt: new Date().toISOString(), sample: 'clean-receipt.png', webgpu, wasm, conclusion };
    wrap.innerHTML = `<h4>Backend comparison receipt</h4>
      <p class="ps-card-note">${esc(conclusion)}</p>
      <div class="ps-table-wrap"><table class="ps-mini-table"><thead><tr><th scope="col">Worker</th><th scope="col">Requested</th><th scope="col">Active</th><th scope="col">Init</th><th scope="col">OCR</th><th scope="col">Lines</th><th scope="col">CER</th><th scope="col">Fallback</th></tr></thead><tbody>
      ${[webgpu, wasm]
        .map(
          (r) =>
            `<tr><td class="mono">${r.requested === 'webgpu' ? 'WebGPU-preferred' : 'WASM-forced'}</td><td>${r.requested}</td><td class="mono">${r.active}</td><td class="mono">${fmtMs(r.initMs)}</td><td class="mono">${fmtMs(r.ocrMs)}</td><td class="mono">${r.lines}</td><td class="mono">${r.cerPct}%</td><td>${esc(r.fallbackReason || '—')}</td></tr>`,
        )
        .join('')}
      </tbody></table></div>`;
    setStatus($('benchmark-status'), conclusion, 'ok');
    return state.compare;
  } catch (err) {
    wrap.innerHTML = `<p class="ps-status is-error">Backend comparison failed: ${esc(err instanceof Error ? err.message : String(err))}</p>`;
    setStatus($('benchmark-status'), `Backend comparison failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return null;
  } finally {
    state.compareRunning = false;
    $('btn-compare-backends').disabled = false;
  }
}

function handleExportBenchmark() {
  if (!state.benchmark) return;
  const receipt = { ...state.benchmark, backendComparison: state.compare || null };
  exportJsonFile(receipt, 'papersignal-synthetic-benchmark.json');
  setStatus($('benchmark-status'), 'Exported synthetic benchmark receipt JSON (includes disclosed limits and oracle orientation note).', 'ok');
}

/* ---------------- Event wiring ---------------- */

function wireEvents() {
  $('corpus-grid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-corpus-id]');
    if (!card) return;
    loadCorpusDocument(card.dataset.corpusId).catch((err) => setStatus($('intake-status'), `Load failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });
  $('btn-load-corpus').addEventListener('click', () => {
    loadAllCorpus().catch((err) => setStatus($('intake-status'), `Corpus load failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });
  $('btn-clear-queue').addEventListener('click', clearQueue);
  $('doc-upload').addEventListener('change', (e) => {
    handleUpload(e).catch((err) => setStatus($('intake-status'), `Upload failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });
  $('btn-init-models').addEventListener('click', () => {
    ensureModels().catch(() => {});
  });
  $('doc-queue').addEventListener('click', (e) => {
    const item = e.target.closest('[data-doc-id]');
    if (!item) return;
    const doc = state.docs.find((d) => d.id === item.dataset.docId);
    if (!doc) return;
    state.currentDocId = doc.id;
    state.currentPage = doc.currentPage || 1;
    state.lastRedactionReceipt = null;
    renderQueue();
    renderCurrentDoc();
  });
  $('btn-prev-page').addEventListener('click', () => {
    const doc = currentDoc();
    if (!doc || doc.currentPage <= 1) return;
    doc.currentPage -= 1;
    renderCurrentDoc();
  });
  $('btn-next-page').addEventListener('click', () => {
    const doc = currentDoc();
    if (!doc || doc.currentPage >= doc.pages.length) return;
    doc.currentPage += 1;
    renderCurrentDoc();
  });
  $('btn-rotate-cw').addEventListener('click', async () => {
    const doc = currentDoc();
    if (!doc || isPdfDoc(doc)) return;
    doc.rotationCw = (doc.rotationCw + 90) % 360;
    resetDocForReprocess(doc);
    doc.statusMessage = `Rotated ${doc.rotationCw}° CW — reprocessing…`;
    setStatus($('studio-status'), `Rotated ${doc.name} to ${doc.rotationCw}° CW. Reprocessing preview${state.modelReady ? ' and OCR' : ''}; manual boxes were cleared.`, '');
    renderQueue();
    renderCurrentDoc();
    await pumpQueue();
  });
  $('doc-cleanup').addEventListener('change', async () => {
    const doc = currentDoc();
    if (!doc || isPdfDoc(doc)) return;
    doc.cleanup = $('doc-cleanup').value;
    resetDocForReprocess(doc);
    doc.statusMessage = `Applying ${doc.cleanup} cleanup — reprocessing…`;
    renderQueue();
    renderCurrentDoc();
    await pumpQueue();
  });
  $('toggle-ocr-boxes').addEventListener('change', (e) => {
    state.ui.showOcrBoxes = e.target.checked;
    drawOverlay();
    const doc = currentDoc();
    if (doc) $('preview-note').textContent = `Drag on the page to draw a manual redaction box. Overlay: ${state.ui.showOcrBoxes ? 'OCR boxes on' : 'OCR boxes off'} · ${state.ui.previewRedaction ? 'solid black redaction preview' : 'vermilion/indigo review'} · rotation ${doc.rotationCw}°.`;
  });
  $('toggle-redaction-regions').addEventListener('change', (e) => {
    state.ui.showRegions = e.target.checked;
    drawOverlay();
  });
  $('toggle-preview-redaction').addEventListener('change', (e) => {
    state.ui.previewRedaction = e.target.checked;
    drawOverlay();
    const doc = currentDoc();
    if (doc) setStatus($('redaction-status'), state.ui.previewRedaction ? 'Previewing selected redaction boxes as solid black (nothing exported yet).' : 'Returned to vermilion review overlay; exports still flatten selected boxes to black.', '');
  });

  const overlay = $('preview-overlay');
  const eventPoint = (e) => {
    const rect = overlay.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };
  overlay.addEventListener('pointerdown', (e) => {
    const doc = currentDoc();
    if (!doc || !doc.pages.length) return;
    overlay.setPointerCapture?.(e.pointerId);
    state.ui.dragStart = eventPoint(e);
    state.ui.dragBox = null;
    e.preventDefault();
  });
  overlay.addEventListener('pointermove', (e) => {
    if (!state.ui.dragStart) return;
    const pt = eventPoint(e);
    state.ui.dragBox = normalizeDragRect(state.ui.dragStart.x, state.ui.dragStart.y, pt.x, pt.y);
    drawOverlay();
  });
  const finishDrag = (e) => {
    const doc = currentDoc();
    if (!doc || !state.ui.dragStart) return;
    const pt = eventPoint(e);
    const start = state.ui.dragStart;
    const box = normalizeDragRect(start.x, start.y, pt.x, pt.y);
    state.ui.dragStart = null;
    state.ui.dragBox = null;
    if (box.w >= 0.005 && box.h >= 0.005) {
      const page = doc.currentPage || 1;
      const rect = { id: `manual-${Date.now()}-${(doc.manualRects?.length || 0) + 1}`, page, bbox: box };
      doc.manualRects = doc.manualRects || [];
      doc.manualRects.push(rect);
      $('redaction-receipt').innerHTML = '';
      renderRedaction(doc);
      setStatus($('redaction-status'), `Added manual redaction box on page ${page} (x ${(box.x * 100).toFixed(0)}% y ${(box.y * 100).toFixed(0)}% w ${(box.w * 100).toFixed(0)}% h ${(box.h * 100).toFixed(0)}%).`, 'ok');
    }
    drawOverlay();
  };
  overlay.addEventListener('pointerup', finishDrag);
  overlay.addEventListener('pointercancel', () => {
    state.ui.dragStart = null;
    state.ui.dragBox = null;
    drawOverlay();
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const doc = currentDoc();
      if (!doc || !doc.pages.length) return;
      const page = doc.currentPage || 1;
      const box = { x: 0.15, y: 0.15, w: 0.3, h: 0.06 };
      doc.manualRects = doc.manualRects || [];
      doc.manualRects.push({ id: `manual-${Date.now()}-${doc.manualRects.length + 1}`, page, bbox: box });
      renderRedaction(doc);
      drawOverlay();
    }
  });

  $('fields-body').addEventListener('input', (e) => {
    const id = e.target.dataset?.fieldInput;
    if (id) handleFieldInput(id, e.target.value);
  });
  $('fields-body').addEventListener('click', (e) => {
    const approveBtn = e.target.closest('[data-approve]');
    if (approveBtn) { handleApprove(approveBtn.dataset.approve); return; }
    const candBtn = e.target.closest('[data-use-candidate]');
    if (candBtn) { handleUseCandidate(candBtn.dataset.useCandidate, candBtn.dataset.candidateValue); return; }
    const row = e.target.closest('[data-field-row]');
    if (row && !e.target.closest('input,button')) showEvidence(row.dataset.fieldRow);
  });
  $('evidence-map').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-evidence-field]');
    if (btn) showEvidence(btn.dataset.evidenceField);
  });

  $('redaction-list').addEventListener('change', (e) => {
    const id = e.target.dataset?.redactionId;
    if (!id) return;
    const doc = currentDoc();
    const region = doc?.sensitiveRegions?.find((r) => r.id === id);
    if (!region) return;
    region.selected = e.target.checked;
    doc.redactionReceipt = null;
    renderRedaction(doc);
    drawOverlay();
  });
  $('redaction-list').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-manual]');
    if (!remove) return;
    const doc = currentDoc();
    if (!doc) return;
    doc.manualRects = (doc.manualRects || []).filter((m) => m.id !== remove.dataset.removeManual);
    doc.redactionReceipt = null;
    renderRedaction(doc);
    drawOverlay();
    setStatus($('redaction-status'), 'Manual redaction box removed.', '');
  });
  $('btn-clear-manual').addEventListener('click', () => {
    const doc = currentDoc();
    if (!doc) return;
    doc.manualRects = [];
    renderRedaction(doc);
    drawOverlay();
    setStatus($('redaction-status'), 'All manual redaction boxes cleared. Detected pattern proposals remain unchanged.', '');
  });
  $('btn-export-png').addEventListener('click', () => { exportRedaction('png'); });
  $('btn-export-pdf').addEventListener('click', () => { exportRedaction('pdf'); });
  $('btn-export-json').addEventListener('click', handleExportJson);
  $('btn-export-csv').addEventListener('click', handleExportCsv);

  $('btn-validate-recipe').addEventListener('click', () => { validateAndApplyRecipe(); });
  $('btn-reset-recipe').addEventListener('click', () => { resetRecipe(); });
  $('btn-replay-recipe').addEventListener('click', () => { replayRecipe(); });
  $('btn-export-recipe').addEventListener('click', () => {
    exportJsonFile(state.recipe, `${slugify(state.recipe.id)}.recipe.json`);
    setStatus($('recipe-status'), `Exported recipe ${state.recipe.id}.`, 'ok');
  });
  $('recipe-import').addEventListener('change', handleRecipeImport);

  $('btn-ai-generate').addEventListener('click', () => { generateAiDraft(); });
  $('btn-ai-apply').addEventListener('click', () => { applyAiDraft(); });
  $('btn-ai-reject').addEventListener('click', rejectAiDraft);

  $('btn-run-benchmark').addEventListener('click', () => { runBenchmark(); });
  $('btn-compare-backends').addEventListener('click', () => { runBackendComparison(); });
  $('btn-export-benchmark').addEventListener('click', handleExportBenchmark);
}

window.addEventListener('error', (e) => {
  // Surface unexpected browser errors in the status line without hiding them from the console.
  if (e.message) setStatus($('ps-engine-status'), `Unexpected error: ${e.message}`, 'error');
});
window.addEventListener('unhandledrejection', (e) => {
  const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
  setStatus($('ps-engine-status'), `Unexpected async error: ${reason}`, 'error');
});

/* ---------------- Public test/debug surface ---------------- */

window.__paperSignal = {
  state,
  getDoc: (id) => state.docs.find((d) => d.id === id) || null,
  getCurrentDoc: currentDoc,
  ensureModels,
  loadCorpusDocument,
  loadAllCorpus,
  clearQueue,
  pumpQueue,
  rotateCurrent: async () => {
    const doc = currentDoc();
    if (!doc || isPdfDoc(doc)) return null;
    doc.rotationCw = (doc.rotationCw + 90) % 360;
    resetDocForReprocess(doc);
    renderQueue();
    renderCurrentDoc();
    await pumpQueue();
    return doc.rotationCw;
  },
  runBenchmark,
  runBackendComparison,
  exportRedaction,
  buildExtractExport,
  buildCsv,
  applyRecipeObject,
  validateAndApplyRecipe,
  memorySnapshot,
  recipeHash,
  getPayloadSizes: computePayloadSizes,
};

/* ---------------- Init ---------------- */

async function init() {
  wireEvents();
  try {
    const [gtRes, modelRes, ortRes, pdfRes] = await Promise.all([
      fetch(`${CORPUS_BASE}ground_truth.json`, { credentials: 'same-origin' }),
      fetch('/assets/lib/papersignal/models/manifest.json', { credentials: 'same-origin' }),
      fetch('/assets/lib/ort/manifest.json', { credentials: 'same-origin' }),
      fetch('/assets/lib/pdfjs/manifest.json', { credentials: 'same-origin' }),
    ]);
    if (!gtRes.ok || !modelRes.ok || !ortRes.ok || !pdfRes.ok) throw new Error('Local corpus or model manifests could not be loaded.');
    state.groundTruth = await gtRes.json();
    state.modelManifest = await modelRes.json();
    state.ortManifest = await ortRes.json();
    state.pdfManifest = await pdfRes.json();
    state.recipeHash = await recipeHash(state.recipe);
    renderModelGate();
    renderCorpusGrid();
    renderRecipeSummary();
    renderTelemetry();
    renderQueue();
    renderCurrentDoc();
    setStatus($('ps-engine-status'), 'Archival studio ready. Native PDF text extraction and manual redaction preview work before model initialization; model gate shows download size before any weights load.', 'ok');
    // Load one native-PDF specimen so the studio has honest, model-free evidence immediately.
    await loadCorpusDocument('clean-invoice');
    setStatus($('ps-engine-status'), 'Studio ready. Loaded clean-invoice.pdf via native PDF text extraction (no model download yet). Initialize local ONNX models for OCR, model classification and the synthetic benchmark.', 'ok');
  } catch (err) {
    setStatus($('ps-engine-status'), `Studio failed to initialize: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

init();


/* ---------------- First-run guided onboarding ---------------- */
function paperSignalWaitDone(timeoutMs = 20000) {
  return waitForCondition(() => {
    const api = window.__paperSignal;
    const doc = api?.getCurrentDoc?.() || api?.state?.docs?.[0];
    return Boolean(api?.state?.groundTruth && doc && doc.status === 'done' && document.getElementById('field-vendor'));
  }, { timeoutMs });
}
setupOnboarding({
  key: 'papersignal',
  onStart: async (ob) => {
    await paperSignalWaitDone();
    const doc = window.__paperSignal.getCurrentDoc();
    if (!doc || doc.id !== 'clean-invoice') {
      await window.__paperSignal.loadCorpusDocument('clean-invoice');
    }
    const vendorInput = document.getElementById('field-vendor');
    if (!vendorInput) throw new Error('Vendor field input was not rendered.');
    vendorInput.value = 'NORTHWIND PAPER CO. (reviewed)';
    vendorInput.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-approve="vendor"]')?.click();
    await waitForCondition(() => document.querySelector('[data-field-row="vendor"]')?.classList.contains('is-approved'), { timeoutMs: 5000 });
    window.__paperSignal.state.lastExport = null;
    document.getElementById('btn-export-json')?.click();
    await waitForCondition(() => Boolean(window.__paperSignal.state.lastExport?.document?.name), { timeoutMs: 8000 });
    const current = window.__paperSignal.getCurrentDoc();
    const f = current.fields || {};
    const exportDoc = window.__paperSignal.state.lastExport;
    const approvalCount = (exportDoc?.approvals?.approvedFields || []).length;
    const detected = current.sensitiveRegions?.length || 0;
    ob.setStatus('Invoice reviewed, field corrected and approved, JSON export prepared.', 'ok');
    ob.setResult(`<p><strong>What happened:</strong> the synthetic invoice was read from its native PDF text layer — no OCR model needed. The vendor field originally extracted <strong>NORTHWIND PAPER CO.</strong>, was corrected to <strong>${f.vendor?.inputValue || ''}</strong>, and approved. The export includes fields vendor <strong>${f.vendor?.inputValue || ''}</strong>, invoice <strong>${f.invoice_number?.inputValue || '—'}</strong>, date <strong>${f.document_date?.inputValue || '—'}</strong>, subtotal <strong>${f.subtotal?.inputValue || '—'}</strong>, tax <strong>${f.tax?.inputValue || '—'}</strong>, total <strong>${f.total?.inputValue || '—'}</strong> ${f.currency?.inputValue || ''}, with <strong>${approvalCount}</strong> approved field(s).</p><p><strong>How to read it:</strong> each field shows its source line/box evidence and status. A <code>candidate</code> is extracted but unapproved; editing marks it unapproved until you approve it. Confidence is not accuracy — the classifier panel shows rule cues and (only after local model initialization) an ONNX model distribution; synthetic corpus tests measure errors against known ground truth. The total check verifies subtotal + tax = total arithmetic, not whether the invoice is legitimate.</p><p><strong>Local boundary:</strong> native extraction and export ran in this tab; no document bytes left the browser and no model weights were downloaded. The invoice also contains <strong>${detected}</strong> detected sensitive spans (synthetic email/tax ID) that can be flattened into a redacted PDF/PNG export; inspect any export before sharing it.</p>`);
  },
  onVariant: async (ob) => {
    await paperSignalWaitDone();
    if (!document.querySelector('[data-field-row="total"]')?.classList.contains('is-approved')) {
      document.querySelector('[data-approve="total"]')?.click();
      await waitForCondition(() => document.querySelector('[data-field-row="total"]')?.classList.contains('is-approved'), { timeoutMs: 5000 });
    }
    const doc = window.__paperSignal.getCurrentDoc();
    const approved = doc.validation?.approvedFields?.length || 0;
    const redactionReady = document.getElementById('btn-export-pdf')?.disabled === false && document.getElementById('btn-export-png')?.disabled === false;
    ob.setVariantStatus('Total approved; redaction export is ready to try.', 'ok');
    ob.setVariantResult(`<p>Approving the total as well brings the approved field count to <strong>${approved} of ${window.__paperSignal.state.recipe.fields.length}</strong>. The validation panel reports conflicts/missing warnings for the reviewed fields. In redaction studio, the selected sensitive spans are ready for flattened PNG/PDF export (${redactionReady ? 'export buttons are enabled' : 'process the page first'}). Unlike an ordinary black rectangle drawn over a PDF, the export rasterises the page without the underlying text layer, fonts or metadata — but you should still inspect the output before sending it.</p>`);
  },
});
