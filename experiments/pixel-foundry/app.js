import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import { setupOnboarding, waitForCondition } from '/assets/lib/workbench-kit/index.js';
import {
  EXAMPLE_RECIPES,
  MAX_BATCH_FILES,
  MAX_FILE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  OPERATION_DEFS,
  OPERATION_TYPES,
  RECIPE_SCHEMA,
  buildAiRecipeJsonSchema,
  cloneRecipe,
  getEffectiveFormat,
  opIdBase,
  parseRecipe,
  recipeWarnings,
  slugify,
  uniqueArchiveNames,
  uniqueOutputNames,
} from './src/recipe.js';
import { parseImageInfo } from './src/image-info.js';
import { createZip } from './src/zip.js';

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
const fmtMs = (n) => (n == null ? '—' : n < 10 ? `${n.toFixed(2)} ms` : `${n.toFixed(0)} ms`);
const fmtPct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

const SAVED_KEY = 'wasmtastic.pixelfoundry.recipes.v1';
const MAX_TOTAL_BATCH_BYTES = 120 * 1024 * 1024;
const DEMO_FILES = [
  'studio-product.jpg',
  'gallery-landscape.jpg',
  'portrait-card.png',
  'square-lifestyle.webp',
  'exif-rotated.jpg',
];
const POSITIONS = ['center', 'top', 'left', 'right', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];

const state = {
  recipe: cloneRecipe(EXAMPLE_RECIPES[0]),
  items: [],
  selectedId: null,
  nextItemId: 1,
  processing: false,
  cancelled: false,
  batchStale: false,
  batchWorkers: [],
  previewWorker: null,
  previewPending: new Map(),
  previewSeq: 0,
  previewTimer: null,
  previewResult: null,
  previewAbort: null,
  coldInitMs: null,
  manifest: { assets: { 'photon_rs.js': 139647, 'photon_rs_bg.wasm': 1880773 } },
  aiDraft: null,
  batchStats: null,
  totalBatchBytes: 0,
};

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr
      .map((entry) => parseRecipe(entry))
      .filter((r) => r.ok)
      .map((r) => r.recipe);
  } catch {
    return [];
  }
}
function writeSaved(list) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    // localStorage unavailable/full; recipes still work in memory
  }
}

function persistRecipe() {
  const list = loadSaved().filter((r) => r.id !== state.recipe.id);
  list.unshift(cloneRecipe(state.recipe));
  writeSaved(list.slice(0, 30));
  renderSaved();
}

/* ---------------- workers ---------------- */

function spawnWorker() {
  const worker = new Worker('/experiments/pixel-foundry/src/image-worker.js', { type: 'module' });
  let seq = 0;
  const pending = new Map();
  worker.onmessage = (event) => {
    const msg = event.data || {};
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.type === 'error' || msg.ok === false) entry.reject(new Error(msg.error || 'Worker error'));
    else entry.resolve(msg);
  };
  worker.onerror = (event) => {
    const err = new Error(event.message || 'Worker crashed');
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  };
  return {
    worker,
    call(payload, transfer = []) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ ...payload, id }, transfer);
      });
    },
    terminate() {
      const err = new Error('Cancelled by user');
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
      worker.terminate();
    },
  };
}

function getPreviewWorker() {
  if (!state.previewWorker) state.previewWorker = spawnWorker();
  return state.previewWorker;
}

async function initEngine() {
  try {
    const res = await fetch('/assets/lib/photon/manifest.json');
    if (res.ok) {
      const manifest = await res.json();
      if (manifest?.assets) state.manifest = manifest;
    }
  } catch {
    // manifest optional; sizes remain as known for 0.3.3
  }
  renderTelemetry();
  try {
    const w = getPreviewWorker();
    const res = await w.call({ type: 'init' });
    state.coldInitMs = res.initMs;
    setStatus(
      $('engine-status'),
      `Photon 0.3.3 WASM ready · cold init ${fmtMs(res.initMs)} · all image bytes remain in this browser`,
    );
    renderTelemetry();
  } catch (err) {
    setStatus($('engine-status'), `Engine initialization failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- batch ingestion ---------------- */

async function addFromFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const status = $('batch-status');
  if (state.items.length + files.length > MAX_BATCH_FILES) {
    setStatus(status, `Batch limit is ${MAX_BATCH_FILES} images. Add fewer files or clear the batch.`, 'error');
    return;
  }
  let added = 0;
  let rejected = 0;
  const errors = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const res = await addBytes(file.name, bytes);
    if (res.ok) added += 1;
    else {
      rejected += 1;
      if (errors.length < 3) errors.push(`${file.name}: ${res.error}`);
    }
  }
  setStatus(
    status,
    rejected
      ? `Added ${added} image${added === 1 ? '' : 's'}; rejected ${rejected}. ${errors.join(' · ')}`
      : `Added ${added} image${added === 1 ? '' : 's'}. Select a contact card to preview it.`,
    rejected ? 'error' : 'ok',
  );
  renderBatch();
  if (!state.selectedId) {
    const first = state.items.find((it) => it.status !== 'error');
    if (first) selectItem(first.id);
  }
}

async function addBytes(name, bytes) {
  if (state.items.length >= MAX_BATCH_FILES) return { ok: false, error: `batch limit ${MAX_BATCH_FILES}` };
  if (bytes.byteLength > MAX_FILE_BYTES) return { ok: false, error: `exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MiB file limit` };
  if (state.totalBatchBytes + bytes.byteLength > MAX_TOTAL_BATCH_BYTES) {
    return { ok: false, error: `batch total exceeds ${MAX_TOTAL_BATCH_BYTES / (1024 * 1024)} MiB safety budget` };
  }
  let info;
  try {
    info = parseImageInfo(bytes);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (info.width > MAX_IMAGE_DIMENSION || info.height > MAX_IMAGE_DIMENSION || info.width * info.height > MAX_IMAGE_PIXELS) {
    return { ok: false, error: `dimensions ${info.width}×${info.height} exceed safe limits` };
  }
  const id = state.nextItemId++;
  const blob = new Blob([bytes], { type: info.mime });
  let thumbUrl = '';
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
    const tw = Math.max(1, Math.round(bmp.width * scale));
    const th = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, tw, th);
    bmp.close?.();
    thumbUrl = canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    thumbUrl = '';
  }
  const item = {
    id,
    name: name || `image-${id}`,
    bytes,
    info,
    thumbUrl,
    status: 'queued',
    output: null,
    error: '',
    result: null,
  };
  state.items.push(item);
  state.totalBatchBytes += bytes.byteLength;
  return { ok: true, item };
}

async function loadDemoBatch() {
  if (state.items.length) return;
  const status = $('batch-status');
  setStatus(status, 'Loading synthetic demo batch…');
  const loaded = [];
  for (const name of DEMO_FILES) {
    try {
      const res = await fetch(`/experiments/pixel-foundry/demo-images/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      loaded.push(addBytes(name, bytes));
    } catch (err) {
      setStatus(status, `Demo image ${name} unavailable: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }
  const results = await Promise.all(loaded);
  const ok = results.filter((r) => r.ok).length;
  setStatus(status, ok ? `Demo batch loaded: ${ok} synthetic images (including EXIF orientation 6, RGBA PNG and WebP). Select a card to preview.` : 'Demo batch could not be loaded.', ok ? 'ok' : 'error');
  renderBatch();
  if (ok) {
    const first = state.items.find((it) => it.status !== 'error');
    if (first) selectItem(first.id);
  }
}

function clearBatch() {
  if (state.processing) cancelBatch();
  for (const it of state.items) {
    if (it.output?.blobUrl) URL.revokeObjectURL(it.output.blobUrl);
  }
  state.items = [];
  state.selectedId = null;
  state.totalBatchBytes = 0;
  state.batchStale = false;
  state.previewResult = null;
  state.batchStats = null;
  resetPreviewStats();
  renderTelemetry();
  clearPreviewCanvases();
  setStatus($('preview-status'), 'Select an image to preview the recipe.');
  resetPreviewStats();
  setStatus($('batch-status'), 'Batch cleared. Add images or load the demo batch.');
  renderBatch();
  updateButtons();
}

function selectItem(id) {
  state.selectedId = id;
  renderBatch();
  schedulePreview(0);
}

function removeItem(id) {
  const idx = state.items.findIndex((it) => it.id === id);
  if (idx < 0 || state.processing) return;
  const it = state.items[idx];
  if (it.output?.blobUrl) URL.revokeObjectURL(it.output.blobUrl);
  state.totalBatchBytes -= it.bytes.byteLength;
  state.items.splice(idx, 1);
  if (state.selectedId === id) {
    state.selectedId = state.items[0]?.id ?? null;
    if (state.selectedId) schedulePreview(0);
    else {
      clearPreviewCanvases();
      setStatus($('preview-status'), 'Select an image to preview the recipe.');
    }
  }
  renderBatch();
}

function renderBatch() {
  const sheet = $('contact-sheet');
  if (!state.items.length) {
    sheet.innerHTML = '<p class="pf-empty-note">No images in the batch yet. Drop files above, choose images, or load the synthetic demo batch.</p>';
  } else {
    sheet.innerHTML = state.items
      .map((it, idx) => {
        const st = it.status;
        const badgeClass = `pf-badge pf-badge-${st}`;
        const statusLabel = st === 'error' ? 'ERROR' : st.toUpperCase();
        const output = it.output
          ? `<div class="pf-contact-meta mono">out ${it.output.width}×${it.output.height} · ${fmtBytes(it.output.bytes.byteLength)}</div>
             <div class="pf-saved-actions">
               <a class="pf-btn pf-btn-link" download="${esc(it.output.name)}" href="${it.output.blobUrl}">Download</a>
               <button type="button" class="pf-btn" data-remove="${it.id}">Remove</button>
             </div>`
          : `<div class="pf-saved-actions"><button type="button" class="pf-btn" data-remove="${it.id}" ${state.processing ? 'disabled' : ''}>Remove</button></div>`;
        return `<article class="pf-contact-card ${it.id === state.selectedId ? 'is-selected' : ''}" data-select="${it.id}" tabindex="0" role="button" aria-pressed="${it.id === state.selectedId}" aria-label="Preview ${esc(it.name)}">
          <div class="pf-contact-top">
            <span class="pf-contact-index mono">${String(idx + 1).padStart(2, '0')}</span>
            <span class="${badgeClass}">${statusLabel}</span>
          </div>
          <div class="pf-thumb-well">${it.thumbUrl ? `<img src="${it.thumbUrl}" alt="Thumbnail of ${esc(it.name)}" loading="lazy" />` : ''}</div>
          <div class="pf-contact-name">${esc(it.name)}</div>
          <div class="pf-contact-meta mono">${it.info.width}×${it.info.height} · ${it.info.format.toUpperCase()} · ${fmtBytes(it.bytes.byteLength)}${it.info.orientation !== 1 ? ` · EXIF ${it.info.orientation}` : ''}${it.info.hasAlpha ? ' · alpha' : ''}</div>
          <div class="pf-contact-meta mono">${it.info.metadataKinds.length ? `Metadata: ${it.info.metadataKinds.join(', ')}` : 'Metadata: none detected'}</div>
          ${it.error ? `<div class="pf-contact-meta pf-contact-error">${esc(it.error)}</div>` : ''}
          ${output}
        </article>`;
      })
      .join('');
  }
  const done = state.items.filter((it) => it.status === 'done').length;
  $('stamp-batch').textContent = state.items.length
    ? `${done}/${state.items.length} processed · ${fmtBytes(state.totalBatchBytes)} in`
    : 'Waiting for images';
  updateButtons();
}

/* ---------------- recipe editor ---------------- */

function renderExamples() {
  $('example-recipe-list').innerHTML = EXAMPLE_RECIPES.map(
    (r) => `<button type="button" class="pf-example-btn ${state.recipe.id === r.id ? 'is-active' : ''}" data-example="${esc(r.id)}">${esc(r.name)}</button>`,
  ).join('');
}

function renderOps() {
  const recipe = state.recipe;
  $('recipe-name').value = recipe.name;
  $('recipe-meta').textContent = `${recipe.id} · ${recipe.operations.length} op${recipe.operations.length === 1 ? '' : 's'}`;
  const el = $('recipe-ops');
  el.innerHTML = recipe.operations
    .map((op, idx) => {
      const def = OPERATION_DEFS[op.type];
      const disabled = !op.enabled;
      return `<div class="pf-op-card ${disabled ? 'is-disabled' : ''}" data-op="${esc(op.id)}">
        <div class="pf-op-head">
          <label class="pf-op-title"><input type="checkbox" data-op-field="enabled" aria-label="Enable ${esc(def.label)}" ${op.enabled ? 'checked' : ''} /> <span>${esc(def.label)}</span></label>
          <span class="pf-engine-tag">${def.engine === 'photon' ? 'PHOTON WASM' : 'NATIVE CANVAS'}</span>
          <div class="pf-op-actions">
            <button type="button" class="pf-icon-btn" data-op-action="up" ${idx === 0 ? 'disabled' : ''} aria-label="Move ${esc(def.label)} up">↑</button>
            <button type="button" class="pf-icon-btn" data-op-action="down" ${idx === recipe.operations.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(def.label)} down">↓</button>
            <button type="button" class="pf-icon-btn" data-op-action="remove" aria-label="Remove ${esc(def.label)}">✕</button>
          </div>
        </div>
        <div class="pf-params">${opParamsHtml(op)}</div>
      </div>`;
    })
    .join('');
  renderWarnings();
}

function selectHtml(name, value, options, label) {
  return `<label class="pf-param pf-param-wide">${esc(label)}<select data-op-param="${name}">${options
    .map((o) => `<option value="${esc(o)}" ${o === value ? 'selected' : ''}>${esc(o)}</option>`)
    .join('')}</select></label>`;
}

function numberHtml(name, value, min, max, step, label) {
  return `<label class="pf-param">${esc(label)}<input type="number" data-op-param="${name}" value="${esc(value)}" min="${min}" max="${max}" step="${step}" /></label>`;
}

function rangeHtml(name, value, min, max, step, label) {
  return `<label class="pf-param pf-param-wide">${esc(label)} <output class="mono">${esc(value)}</output><input type="range" data-op-param="${name}" value="${esc(value)}" min="${min}" max="${max}" step="${step}" /></label>`;
}

function colorHtml(name, value, label) {
  return `<label class="pf-param">${esc(label)}<input type="color" data-op-param="${name}" value="${esc(value)}" class="pf-color-input" /></label>`;
}

function checkHtml(name, checked, label) {
  return `<label class="pf-param pf-param-check"><input type="checkbox" data-op-param="${name}" ${checked ? 'checked' : ''} /> ${esc(label)}</label>`;
}

function opParamsHtml(op) {
  const p = op.params;
  switch (op.type) {
    case 'exifOrientation':
      return '<p class="pf-empty-note pf-param-wide">Uses EXIF orientation tags so rotated camera files are normalized before other operations. Output files carry no EXIF.</p>';
    case 'rotate':
      return (
        selectHtml('degrees', String(p.degrees), ['0', '90', '180', '270'], 'Clockwise degrees') +
        checkHtml('flipH', p.flipH, 'Flip horizontal') +
        checkHtml('flipV', p.flipV, 'Flip vertical')
      );
    case 'crop':
      return (
        selectHtml('aspectRatio', p.aspectRatio, ['free', '1:1', '4:5', '3:2', '16:9'], 'Aspect ratio') +
        (p.aspectRatio === 'free' ? numberHtml('width', p.width, 1, MAX_IMAGE_DIMENSION, 1, 'Crop width px') + numberHtml('height', p.height, 1, MAX_IMAGE_DIMENSION, 1, 'Crop height px') : '') +
        selectHtml('anchor', p.anchor, POSITIONS, 'Anchor')
      );
    case 'resize':
      return (
        numberHtml('width', p.width, 1, MAX_IMAGE_DIMENSION, 1, 'Target width px') +
        numberHtml('height', p.height, 1, MAX_IMAGE_DIMENSION, 1, 'Target height px') +
        checkHtml('preserveAspect', p.preserveAspect, 'Preserve aspect ratio') +
        checkHtml('maxOnly', p.maxOnly, 'Shrink only (max bounds)')
      );
    case 'canvas':
      return (
        numberHtml('width', p.width, 1, MAX_IMAGE_DIMENSION, 1, 'Canvas width px') +
        numberHtml('height', p.height, 1, MAX_IMAGE_DIMENSION, 1, 'Canvas height px') +
        selectHtml('mode', p.mode, ['contain', 'cover'], 'Fit mode') +
        colorHtml('background', p.background, 'Background color')
      );
    case 'pad':
      return numberHtml('amount', p.amount, 0, 2000, 1, 'Padding px') + colorHtml('color', p.color, 'Padding color');
    case 'brightness':
      return rangeHtml('value', p.value, -100, 100, 1, 'Brightness');
    case 'contrast':
      return rangeHtml('value', p.value, -100, 100, 1, 'Contrast');
    case 'saturation':
      return rangeHtml('value', p.value, -100, 100, 1, 'Saturation');
    case 'sharpen':
      return rangeHtml('amount', p.amount, 0, 100, 1, 'Sharpen amount');
    case 'watermarkText':
      return (
        `<label class="pf-param pf-param-wide">Text<input type="text" data-op-param="text" value="${esc(p.text)}" maxlength="80" /></label>` +
        selectHtml('position', p.position, POSITIONS, 'Position') +
        numberHtml('fontSize', p.fontSize, 10, 200, 1, 'Font size px') +
        colorHtml('color', p.color, 'Color') +
        rangeHtml('opacity', p.opacity, 0, 1, 0.05, 'Opacity') +
        numberHtml('margin', p.margin, 0, 500, 1, 'Margin px')
      );
    case 'watermarkImage':
      return (
        `<div class="pf-param pf-param-wide">Watermark image (PNG/JPEG/WebP, max ~512 KiB base64)
          <input type="file" data-op-wm-image accept="image/png,image/jpeg,image/webp" class="pf-wm-file" />
          <span class="mono pf-wm-meta">${p.imageDataUrl ? `Attached (${fmtBytes(Math.round((p.imageDataUrl.length * 3) / 4))})` : 'No watermark image attached'}</span>
        </div>` +
        selectHtml('position', p.position, POSITIONS, 'Position') +
        numberHtml('widthPercent', p.widthPercent, 5, 100, 1, 'Width % of canvas') +
        rangeHtml('opacity', p.opacity, 0, 1, 0.05, 'Opacity') +
        numberHtml('margin', p.margin, 0, 500, 1, 'Margin px')
      );
    case 'format':
      return (
        selectHtml('format', p.format, ['original', 'jpeg', 'png', 'webp'], 'Output format') +
        rangeHtml('quality', p.quality, 1, 100, 1, 'Quality (JPEG/WebP)') +
        colorHtml('background', p.background, 'JPEG flatten background')
      );
    case 'metadata':
      return checkHtml('strip', p.strip, 'Strip EXIF / XMP / comments / text chunks from output') + '<p class="pf-empty-note pf-param-wide">Browser canvas re-encoding never carries source EXIF/XMP; output files are always metadata-free. This operation documents explicit intent and QA warnings.</p>';
    default:
      return '';
  }
}

function renderWarnings() {
  const sel = state.items.find((it) => it.id === state.selectedId && it.status !== 'error');
  const warnings = recipeWarnings(state.recipe, sel ? { mime: sel.info.mime, hasAlpha: sel.info.hasAlpha } : {});
  const html = warnings.length
    ? warnings.map((w) => `<div class="pf-warning ${w.level === 'caution' ? 'pf-warning-caution' : ''}">${esc(w.text)}</div>`).join('')
    : '<p class="pf-empty-note">No recipe warnings for the current selection.</p>';
  $('recipe-warnings').innerHTML = html;
  $('preview-warnings').innerHTML = html;
}

function updateRecipeFromCandidate(candidate) {
  const res = parseRecipe(candidate);
  if (!res.ok) {
    setStatus($('recipe-status'), `Recipe invalid: ${res.errors.join(' ')}`, 'error');
    return false;
  }
  state.recipe = res.recipe;
  setStatus($('recipe-status'), 'Recipe updated.');
  markStaleIfNeeded();
  renderExamples();
  renderWarnings();
  renderTelemetry();
  updateButtons();
  schedulePreview(280);
  return true;
}

function markStaleIfNeeded() {
  if (state.items.some((it) => it.output)) {
    state.batchStale = true;
    setStatus($('batch-status'), 'Recipe changed — outputs are stale. Process batch again to refresh them.', '');
    updateButtons();
  }
}

function renderRecipe() {
  renderExamples();
  renderOps();
  renderTelemetry();
  schedulePreview(150);
}

function addOperation(type) {
  const idBase = opIdBase(type);
  const existing = new Set(state.recipe.operations.map((o) => o.id));
  let id = idBase;
  let n = 2;
  while (existing.has(id)) {
    id = `${idBase}-${n}`;
    n += 1;
  }
  const candidate = cloneRecipe(state.recipe);
  candidate.operations.push({ id, type, enabled: true, params: { ...OPERATION_DEFS[type].defaults } });
  if (updateRecipeFromCandidate(candidate)) renderOps();
}

/* ---------------- preview ---------------- */

function resetPreviewStats() {
  for (const id of ['stat-original', 'stat-output', 'stat-size', 'stat-change', 'stat-time', 'stat-engines']) $(id).textContent = '—';
  $('preview-file-name').textContent = 'No image selected';
  $('original-caption').textContent = 'Original';
  $('output-caption').textContent = 'Output preview';
}

function schedulePreview(delay = 300) {
  if (state.previewTimer) clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(runPreview, delay);
}

function clearPreviewCanvases() {
  for (const id of ['preview-original', 'preview-output']) {
    const c = $(id);
    c.width = 1;
    c.height = 1;
    c.dataset.empty = 'true';
    c.removeAttribute('aria-label');
  }
}

async function drawPreviewCanvas(canvas, bytes, mime) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    canvas.dataset.empty = 'false';
    return { width: bmp.width, height: bmp.height };
  } finally {
    bmp.close?.();
  }
}

async function runPreview() {
  const item = state.items.find((it) => it.id === state.selectedId && it.status !== 'error');
  if (!item) {
    resetPreviewStats();
    clearPreviewCanvases();
    return;
  }
  const requestId = ++state.previewSeq;
  $('preview-file-name').textContent = item.name;
  $('original-caption').textContent = `Original · ${item.info.width}×${item.info.height}${item.info.orientation !== 1 ? ` · EXIF ${item.info.orientation}` : ''} · ${fmtBytes(item.bytes.byteLength)}`;
  $('preview-original').setAttribute('aria-label', `Original image preview: ${item.name}`);
  $('preview-output').setAttribute('aria-label', `Processed output preview: ${item.name}`);
  setStatus($('preview-status'), 'Rendering preview locally…');
  $('preview-output').classList.add('is-loading');
  try {
    await drawPreviewCanvas($('preview-original'), item.bytes, item.info.mime);
    if (requestId !== state.previewSeq) return;
    const worker = getPreviewWorker();
    const copy = state.recipe;
    const t0 = performance.now();
    const previewBuffer = item.bytes.slice().buffer;
    const res = await worker.call(
      { type: 'process', bytes: previewBuffer, recipe: copy, name: item.name },
      [previewBuffer],
    );
    if (requestId !== state.previewSeq) return;
    await drawPreviewCanvas($('preview-output'), res.outputBytes, res.mime);
    if (requestId !== state.previewSeq) return;
    $('preview-output').classList.remove('is-loading');
    $('output-caption').textContent = `Output · ${res.output.width}×${res.output.height} · ${res.output.format.toUpperCase()} · ${fmtBytes(res.output.bytes)}`;
    $('stat-original').textContent = `${res.original.width}×${res.original.height} · ${res.original.format.toUpperCase()} · ${fmtBytes(res.original.bytes)}`;
    $('stat-output').textContent = `${res.output.width}×${res.output.height} · ${res.output.format.toUpperCase()} · q${res.output.quality}`;
    $('stat-size').textContent = `${fmtBytes(res.original.bytes)} → ${fmtBytes(res.output.bytes)}`;
    const diff = res.output.bytes - res.original.bytes;
    const pct = res.original.bytes ? (diff / res.original.bytes) * 100 : 0;
    $('stat-change').textContent = `${fmtPct(pct)} (${diff <= 0 ? '−' : '+'}${fmtBytes(Math.abs(diff))})`;
    $('stat-time').textContent = `${fmtMs(res.timings.totalMs)} (decode ${fmtMs(res.timings.decodeMs)} · photon ${fmtMs(res.timings.photonMs)} · native ${fmtMs(res.timings.nativeMs)} · encode ${fmtMs(res.timings.encodeMs)})`;
    $('stat-engines').textContent = `${res.timings.nativeOps} native op${res.timings.nativeOps === 1 ? '' : 's'} · ${res.timings.photonOps} Photon WASM op${res.timings.photonOps === 1 ? '' : 's'}`;
    const warnings = recipeWarnings(copy, { mime: item.info.mime, hasAlpha: item.info.hasAlpha });
    if (res.output.metadataKinds.length) warnings.push({ level: 'caution', text: `Output still reports metadata: ${res.output.metadataKinds.join(', ')}` });
    $('preview-warnings').innerHTML = warnings.length
      ? warnings.map((w) => `<div class="pf-warning ${w.level === 'caution' ? 'pf-warning-caution' : ''}">${esc(w.text)}</div>`).join('')
      : '<p class="pf-empty-note">No warnings for this preview.</p>';
    setStatus($('preview-status'), `Preview ready in ${fmtMs(performance.now() - t0)} · ${res.output.metadataKinds.length ? 'metadata remains' : 'no metadata detected in output'} · nothing uploaded.`, 'ok');
    if (state.coldInitMs == null && res.initMs != null) {
      state.coldInitMs = res.initMs;
      renderTelemetry();
    }
    $('btn-run-benchmark').disabled = false;
  } catch (err) {
    if (requestId !== state.previewSeq) return;
    $('preview-output').classList.remove('is-loading');
    setStatus($('preview-status'), `Preview failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- batch process ---------------- */

function updateButtons() {
  const hasItems = state.items.length > 0;
  const hasSelected = Boolean(state.selectedId);
  $('btn-process-batch').disabled = state.processing || !hasItems || state.recipe.operations.filter((o) => o.enabled).length === 0;
  $('btn-cancel-batch').disabled = !state.processing;
  $('btn-clear-batch').disabled = state.processing;
  $('btn-load-demo').disabled = state.processing || hasItems;
  $('btn-download-zip').disabled = state.processing || state.batchStale || !state.items.some((it) => it.status === 'done' && it.output);
  $('btn-run-benchmark').disabled = state.processing || !hasSelected;
  $('stamp-recipe').textContent = state.recipe.name;
}

async function processBatch() {
  if (state.processing || !state.items.length) return;
  const toProcess = state.items.filter((it) => it.status !== 'error');
  if (!toProcess.length) return;
  state.processing = true;
  state.cancelled = false;
  state.batchStale = false;
  state.batchStats = null;
  for (const it of state.items) {
    if (it.output?.blobUrl) URL.revokeObjectURL(it.output.blobUrl);
    it.output = null;
    it.result = null;
    it.error = '';
    it.status = it.status === 'error' ? 'error' : 'queued';
  }
  updateButtons();
  renderBatch();
  $('progress-wrap').hidden = false;
  const recipe = cloneRecipe(state.recipe);
  const effective = toProcess.map((it) => getEffectiveFormat(recipe, it.info.mime));
  const outNames = uniqueOutputNames(toProcess.map((it, i) => ({ name: it.name, mime: effective[i].mime })));
  toProcess.forEach((it, i) => { it.outputName = outNames[i]; });
  const total = toProcess.length;
  let nextIndex = 0;
  let completed = 0;
  const batchStart = performance.now();
  let batchInitMs = null;
  let sumDecode = 0;
  let sumPhoton = 0;
  let sumNative = 0;
  let sumEncode = 0;
  let sumInput = 0;
  let sumOutput = 0;
  const workerErrors = [];
  const updateProgress = () => {
    const pct = Math.round((completed / total) * 100);
    $('batch-progress').value = pct;
    $('progress-text').textContent = `${completed} / ${total}`;
    $('stamp-batch').textContent = `${completed}/${state.items.length} processed · ${fmtBytes(state.totalBatchBytes)} in`;
  };
  updateProgress();
  setStatus($('batch-status'), `Processing ${total} image${total === 1 ? '' : 's'} in 2 isolated workers (bounded queue)…`);

  const workers = [spawnWorker(), spawnWorker()];
  state.batchWorkers = workers;

  const runWorker = async (w) => {
    while (!state.cancelled) {
      const idx = nextIndex++;
      if (idx >= toProcess.length) break;
      const item = toProcess[idx];
      if (state.cancelled) break;
      item.status = 'processing';
      renderBatch();
      try {
        const itemBuffer = item.bytes.slice().buffer;
        const res = await w.call(
          { type: 'process', bytes: itemBuffer, recipe, name: item.name },
          [itemBuffer],
        );
        if (state.cancelled) return;
        const outBytes = new Uint8Array(res.outputBytes);
        const blob = new Blob([outBytes], { type: res.mime });
        item.output = {
          bytes: outBytes,
          mime: res.mime,
          width: res.output.width,
          height: res.output.height,
          name: item.outputName,
          blobUrl: URL.createObjectURL(blob),
        };
        item.result = res;
        item.status = 'done';
        completed += 1;
        sumDecode += res.timings.decodeMs;
        sumPhoton += res.timings.photonMs;
        sumNative += res.timings.nativeMs;
        sumEncode += res.timings.encodeMs;
        sumInput += res.original.bytes;
        sumOutput += res.output.bytes;
        if (batchInitMs == null && res.initMs != null) batchInitMs = res.initMs;
        updateProgress();
        renderBatch();
        renderTelemetryPreview();
      } catch (err) {
        if (state.cancelled) return;
        item.status = 'error';
        item.error = err instanceof Error ? err.message : String(err);
        workerErrors.push(`${item.name}: ${item.error}`);
        completed += 1;
        updateProgress();
        renderBatch();
      }
    }
  };

  try {
    await Promise.all(workers.map(runWorker));
  } finally {
    for (const w of workers) w.terminate();
    state.batchWorkers = [];
  }

  const elapsed = performance.now() - batchStart;
  const done = toProcess.filter((it) => it.status === 'done').length;
  const failed = toProcess.filter((it) => it.status === 'error').length;
  const cancelledCount = toProcess.filter((it) => it.status === 'queued' || it.status === 'processing').length;
  state.processing = false;
  if (state.cancelled) {
    for (const it of toProcess) if (it.status === 'queued' || it.status === 'processing') it.status = 'cancelled';
    setStatus($('batch-status'), `Batch cancelled after ${done} of ${total} completed${failed ? `, ${failed} failed` : ''}. Completed outputs remain downloadable.`, '');
  } else {
    setStatus(
      $('batch-status'),
      `Batch complete: ${done}/${total} processed${failed ? `, ${failed} failed (${workerErrors.slice(0, 2).join('; ')})` : ''} in ${fmtMs(elapsed)} (${(done / Math.max(0.001, elapsed / 1000)).toFixed(2)} img/s). Originals remain untouched; download ZIP to export processed + original files.`,
      failed ? 'error' : 'ok',
    );
  }
  state.batchStats = {
    total,
    done,
    failed,
    elapsedMs: elapsed,
    perImageMs: done ? elapsed / done : null,
    sumDecode,
    sumPhoton,
    sumNative,
    sumEncode,
    sumInput,
    sumOutput,
    batchInitMs,
  };
  renderBatch();
  renderTelemetry();
}

function cancelBatch() {
  if (!state.processing) return;
  state.cancelled = true;
  for (const w of state.batchWorkers) w.terminate();
  setStatus($('batch-status'), 'Cancelling batch — terminating workers…');
}

function renderTelemetryPreview() {}

function renderTelemetry() {
  const assets = state.manifest.assets || {};
  const wasm = assets['photon_rs_bg.wasm'];
  const js = assets['photon_rs.js'];
  if (wasm) {
    $('tel-payload').textContent = `Photon 0.3.3 · WASM ${fmtBytes(wasm)} + JS glue ${fmtBytes(js)} (self-hosted, no CDN)`;
  }
  $('tel-init').textContent = state.coldInitMs != null ? `${fmtMs(state.coldInitMs)} (fetch + compile + instantiate + warmup in isolated worker)` : 'initializing…';
  const s = state.batchStats;
  if (s) {
    $('tel-throughput').textContent = `${s.done}/${s.total} images in ${fmtMs(s.elapsedMs)} · ${s.perImageMs ? fmtMs(s.perImageMs) : '—'}/image · ${(s.done / Math.max(0.001, s.elapsedMs / 1000)).toFixed(2)} img/s · avg decode ${fmtMs(s.sumDecode / Math.max(1, s.done))} · Photon ${fmtMs(s.sumPhoton / Math.max(1, s.done))} · native ${fmtMs(s.sumNative / Math.max(1, s.done))} · encode ${fmtMs(s.sumEncode / Math.max(1, s.done))}`;
    const pct = s.sumInput ? ((s.sumOutput - s.sumInput) / s.sumInput) * 100 : 0;
    $('tel-compression').textContent = `${fmtBytes(s.sumInput)} → ${fmtBytes(s.sumOutput)} (${fmtPct(pct)}) across ${s.done} processed · recipe "${state.recipe.name}"`;
  } else {
    $('tel-throughput').textContent = 'Run “Process batch” to measure throughput on this batch.';
    $('tel-compression').textContent = 'Run “Process batch” to measure output size vs input.';
  }
  const mem = performance.memory;
  if (mem && typeof mem.usedJSHeapSize === 'number') {
    $('tel-memory').textContent = `JS heap used ${fmtBytes(mem.usedJSHeapSize)} / limit ${fmtBytes(mem.jsHeapSizeLimit)} (browser-exposed; WASM linear memory not exposed) · batch budget ${fmtBytes(state.totalBatchBytes)} / ${fmtBytes(MAX_TOTAL_BATCH_BYTES)}`;
  } else {
    $('tel-memory').textContent = `JS heap API unavailable in this browser; WASM linear memory not exposed. Batch input budget ${fmtBytes(state.totalBatchBytes)} / ${fmtBytes(MAX_TOTAL_BATCH_BYTES)}.`;
  }
}

/* ---------------- saved recipes ---------------- */

function renderSaved() {
  const saved = loadSaved();
  const el = $('saved-recipe-list');
  if (!saved.length) {
    el.innerHTML = '<p class="pf-empty-note">No saved recipes yet. Build a recipe and choose “Save recipe”, or import a recipe JSON file.</p>';
    return;
  }
  el.innerHTML = saved
    .map(
      (r) => `<div class="pf-saved-item">
        <div class="pf-saved-title">${esc(r.name)}</div>
        <div class="pf-saved-meta">${esc(r.id)} · ${r.operations.length} op${r.operations.length === 1 ? '' : 's'} · ${esc(r.createdWith?.mode || 'manual')}${r.createdWith?.model ? ` (${esc(r.createdWith.model)})` : ''}</div>
        <div class="pf-saved-actions">
          <button type="button" class="pf-btn" data-saved-load="${esc(r.id)}">Load recipe</button>
          <button type="button" class="pf-btn" data-saved-export="${esc(r.id)}">Export JSON</button>
          <button type="button" class="pf-btn" data-saved-delete="${esc(r.id)}">Delete</button>
        </div>
      </div>`,
    )
    .join('');
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportRecipe(recipe) {
  downloadBlob(new Blob([JSON.stringify(recipe, null, 2) + '\n'], { type: 'application/json' }), `${recipe.id}.recipe.json`);
}

function saveCurrentRecipe() {
  const name = ($('recipe-name').value || '').trim();
  if (!name) {
    setStatus($('recipe-status'), 'Recipe name cannot be empty.', 'error');
    return;
  }
  const candidate = cloneRecipe(state.recipe);
  candidate.name = name;
  if (candidate.createdWith?.mode !== 'manual') {
    candidate.createdWith = { mode: 'manual', model: null };
  }
  const res = parseRecipe(candidate);
  if (!res.ok) {
    setStatus($('recipe-status'), `Cannot save: ${res.errors.join(' ')}`, 'error');
    return;
  }
  state.recipe = res.recipe;
  persistRecipe();
  renderRecipeMetaOnly();
  setStatus($('recipe-status'), `Saved “${state.recipe.name}” in this browser (localStorage). Export JSON to share or archive it.`, 'ok');
}

function renderRecipeMetaOnly() {
  $('stamp-recipe').textContent = state.recipe.name;
  $('recipe-meta').textContent = `${state.recipe.id} · ${state.recipe.operations.length} op${state.recipe.operations.length === 1 ? '' : 's'}`;
}

async function importRecipeFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error('File is not valid JSON.');
    }
    const res = parseRecipe(raw);
    if (!res.ok) throw new Error(res.errors.join(' '));
    state.recipe = res.recipe;
    renderRecipe();
    setStatus($('recipe-status'), `Imported recipe “${res.recipe.name}” (${res.recipe.operations.length} operations).`, 'ok');
  } catch (err) {
    setStatus($('recipe-status'), `Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- AI drafting ---------------- */

function describeOpsForPrompt() {
  return OPERATION_TYPES.map((type) => {
    const def = OPERATION_DEFS[type];
    return `- ${type}: params ${JSON.stringify(def.defaults)}`;
  }).join('\n');
}

async function generateAiDraft() {
  const aiEl = $('pf-ai-config');
  const controller = aiEl?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) {
    setStatus($('ai-status'), 'Describe the recipe you want first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. Manual recipes work without AI; expand configuration to add a BYOK key for drafting.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) {
    setStatus($('ai-status'), 'Choose a model in the OpenRouter configuration first.', 'error');
    return;
  }
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  setStatus($('ai-status'), 'Requesting validated declarative recipe draft via experimental BYOK OpenRouter (text-only; no image bytes, thumbnails or metadata are sent)…');
  try {
    const res = await controller.provider.complete({
      model,
      temperature: 0,
      maxOutputTokens: 900,
      reasoningDisabled: true,
      messages: [
        {
          role: 'system',
          content:
            'You author safe declarative image-processing recipes for a browser image studio. Return only JSON matching the schema.\n' +
            'Operation types, defaults and allowed params:\n' +
            describeOpsForPrompt() +
            '\nRules: 1..14 operations; colors are #RRGGBB hex; positions are center, top, bottom, left, right, top-left, top-right, bottom-left, bottom-right; crop aspectRatio is free, 1:1, 4:5, 3:2 or 16:9; resize/canvas dimensions are 1..10000; rotate degrees 0/90/180/270; brightness/contrast/saturation -100..100; sharpen 0..100; format is original/jpeg/png/webp with quality 1..100. Never use watermarkImage. Use enabled:false only for clearly optional steps. Keep params minimal and valid. Do not include executable code or markdown.',
        },
        { role: 'user', content: `Recipe request: ${request}` },
      ],
      responseSchema: buildAiRecipeJsonSchema(),
    });
    if (!res.ok) {
      setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error');
      return;
    }
    const parsed = res.parsed || {};
    const rawRecipe = {
      schema: RECIPE_SCHEMA,
      id: slugify(parsed.name || 'ai-draft'),
      name: String(parsed.name || 'AI recipe draft').slice(0, 120),
      description: String(parsed.description || '').slice(0, 500),
      operations: parsed.operations,
      createdWith: { mode: 'ai-assisted', model },
      createdAt: new Date().toISOString(),
    };
    const validated = parseRecipe(rawRecipe);
    const output = $('ai-output');
    output.hidden = false;
    const cost = res.usage ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'}; pricing ${res.usage.pricingKind || 'unknown'}).` : 'Cost unavailable.';
    if (!validated.ok) {
      state.aiDraft = null;
      $('btn-ai-apply').disabled = true;
      output.innerHTML = `<h4>Draft rejected by local validation</h4><div>${esc(validated.errors.join(' '))}</div><p class="pf-empty-note">${esc(cost)} Nothing was applied or executed.</p>`;
      setStatus($('ai-status'), 'AI response failed local declarative validation; draft rejected.', 'error');
      return;
    }
    state.aiDraft = validated.recipe;
    output.innerHTML = `<h4>${esc(validated.recipe.name)}</h4>
      <div>${esc(validated.recipe.description)}</div>
      <pre>${esc(JSON.stringify(validated.recipe.operations, null, 2))}</pre>
      <p class="pf-empty-note">${esc(cost)} Draft is not applied yet. Applying only loads the recipe into the studio; batch processing still requires your click.</p>`;
    $('btn-ai-apply').disabled = false;
    setStatus($('ai-status'), 'Validated recipe draft ready for review. Nothing has been executed.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

function applyAiDraft() {
  if (!state.aiDraft) return;
  state.recipe = cloneRecipe(state.aiDraft);
  renderRecipe();
  setStatus($('ai-status'), 'Draft applied to the recipe pipeline. It has not been run on the batch.', 'ok');
}

/* ---------------- benchmark ---------------- */

async function runBenchmark() {
  const item = state.items.find((it) => it.id === state.selectedId && it.status !== 'error');
  if (!item) return;
  const btn = $('btn-run-benchmark');
  btn.disabled = true;
  $('tel-benchmark').textContent = 'Running native vs Photon comparison in isolated worker…';
  const worker = spawnWorker();
  try {
    const benchBuffer = item.bytes.slice().buffer;
    const res = await worker.call({ type: 'benchmark', bytes: benchBuffer, mime: item.info.mime }, [benchBuffer]);
    $('tel-benchmark').textContent = `${item.name} (${res.width}×${res.height}, ${res.iterations} iterations, median): tone — Photon WASM ${fmtMs(res.photonToneMs)} vs native filter ${res.nativeToneSupported ? fmtMs(res.nativeToneMs) : 'unsupported'}; resize to ${res.target.width}×${res.target.height} — Photon Lanczos3 ${fmtMs(res.photonResizeMs)} vs native drawImage ${fmtMs(res.nativeResizeMs)}. ${res.note}`;
  } catch (err) {
    $('tel-benchmark').textContent = `Benchmark failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    worker.terminate();
    btn.disabled = false;
  }
}

/* ---------------- events ---------------- */

function wireEvents() {
  const input = $('image-input');
  input.addEventListener('change', async (e) => {
    await addFromFiles(e.target.files);
    input.value = '';
  });
  $('btn-load-demo').addEventListener('click', loadDemoBatch);
  $('btn-clear-batch').addEventListener('click', clearBatch);
  $('btn-process-batch').addEventListener('click', processBatch);
  $('btn-cancel-batch').addEventListener('click', cancelBatch);
  $('btn-download-zip').addEventListener('click', () => {
    const processed = state.items.filter((it) => it.status === 'done' && it.output);
    if (!processed.length) return;
    setStatus($('batch-status'), 'Building ZIP (stored, no compression) with processed outputs and untouched originals…');
    try {
      const originalItems = state.items.filter((it) => it.status !== 'error');
      const originalNames = uniqueArchiveNames(originalItems.map((it) => it.name));
      const entries = [
        ...processed.map((it) => ({ name: `processed/${it.output.name}`, data: it.output.bytes })),
        ...originalItems.map((it, idx) => ({ name: `originals/${originalNames[idx]}`, data: it.bytes })),
      ];
      const zipBytes = createZip(entries);
      downloadBlob(new Blob([zipBytes], { type: 'application/zip' }), `pixel-foundry-${state.recipe.id}.zip`);
      setStatus($('batch-status'), `ZIP ready: ${processed.length} processed + ${entries.length - processed.length} original files (${fmtBytes(zipBytes.byteLength)}).`, 'ok');
    } catch (err) {
      setStatus($('batch-status'), `ZIP export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  });

  const drop = $('drop-zone');
  for (const evt of ['dragenter', 'dragover']) {
    drop.addEventListener(evt, (e) => {
      e.preventDefault();
      drop.classList.add('is-dragging');
    });
  }
  for (const evt of ['dragleave', 'dragend', 'drop']) {
    drop.addEventListener(evt, (e) => {
      e.preventDefault();
      drop.classList.remove('is-dragging');
    });
  }
  drop.addEventListener('drop', async (e) => {
    await addFromFiles(e.dataTransfer?.files);
  });

  $('contact-sheet').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      e.stopPropagation();
      removeItem(Number(remove.dataset.remove));
      return;
    }
    const card = e.target.closest('[data-select]');
    if (card && !e.target.closest('a')) selectItem(Number(card.dataset.select));
  });
  $('contact-sheet').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-select]');
    if (!card || e.target.closest('a, button')) return;
    e.preventDefault();
    selectItem(Number(card.dataset.select));
  });

  $('op-type-select').innerHTML = OPERATION_TYPES.map(
    (t) => `<option value="${t}">${esc(OPERATION_DEFS[t].label)}</option>`,
  ).join('');
  $('btn-add-op').addEventListener('click', () => addOperation($('op-type-select').value));

  $('recipe-name').addEventListener('change', (e) => {
    const candidate = cloneRecipe(state.recipe);
    candidate.name = e.target.value.trim() || state.recipe.name;
    if (updateRecipeFromCandidate(candidate)) {
      $('recipe-name').value = state.recipe.name;
      renderRecipeMetaOnly();
    }
  });

  $('recipe-ops').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-op-action]');
    if (!btn) return;
    const card = btn.closest('[data-op]');
    const idx = state.recipe.operations.findIndex((o) => o.id === card.dataset.op);
    if (idx < 0) return;
    const candidate = cloneRecipe(state.recipe);
    const action = btn.dataset.opAction;
    if (action === 'remove') candidate.operations.splice(idx, 1);
    else if (action === 'up' && idx > 0) {
      [candidate.operations[idx - 1], candidate.operations[idx]] = [candidate.operations[idx], candidate.operations[idx - 1]];
    } else if (action === 'down' && idx < candidate.operations.length - 1) {
      [candidate.operations[idx + 1], candidate.operations[idx]] = [candidate.operations[idx], candidate.operations[idx + 1]];
    }
    if (updateRecipeFromCandidate(candidate)) renderOps();
  });

  $('recipe-ops').addEventListener('input', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') return;
    const card = e.target.closest('[data-op]');
    const key = e.target.dataset.opParam;
    if (!card || !key) return;
    const op = state.recipe.operations.find((o) => o.id === card.dataset.op);
    if (!op) return;
    let value;
    if (e.target.type === 'range' || e.target.type === 'number') value = Number(e.target.value);
    else value = e.target.value;
    const candidate = cloneRecipe(state.recipe);
    const cop = candidate.operations.find((o) => o.id === op.id);
    cop.params[key] = value;
    if (updateRecipeFromCandidate(candidate)) {
      if (e.target.type === 'range') {
        const out = e.target.closest('label')?.querySelector('output');
        if (out) out.textContent = String(value);
      }
    }
  });
  $('recipe-ops').addEventListener('change', (e) => {
    if (e.target.dataset.opField === 'enabled') {
      const card = e.target.closest('[data-op]');
      const candidate = cloneRecipe(state.recipe);
      const op = candidate.operations.find((o) => o.id === card.dataset.op);
      if (op) {
        op.enabled = e.target.checked;
        if (updateRecipeFromCandidate(candidate)) renderOps();
      }
      return;
    }
    const card = e.target.closest('[data-op]');
    const key = e.target.dataset.opParam;
    if (!card || !key) return;
    const op = state.recipe.operations.find((o) => o.id === card.dataset.op);
    if (!op) return;
    let value;
    if (e.target.type === 'checkbox') value = e.target.checked;
    else if (e.target.type === 'number' || e.target.type === 'range') value = Number(e.target.value);
    else if (e.target.tagName === 'SELECT') {
      const def = OPERATION_DEFS[op.type].defaults[key];
      value = typeof def === 'number' ? Number(e.target.value) : e.target.value;
    } else value = e.target.value;
    const candidate = cloneRecipe(state.recipe);
    const cop = candidate.operations.find((o) => o.id === op.id);
    cop.params[key] = value;
    if (updateRecipeFromCandidate(candidate)) {
      if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') renderOps();
    }
  });
  $('recipe-ops').addEventListener('change', async (e) => {
    if (!e.target.matches('[data-op-wm-image]')) return;
    const file = e.target.files?.[0];
    if (!file) return;
    const card = e.target.closest('[data-op]');
    const op = state.recipe.operations.find((o) => o.id === card.dataset.op);
    if (!op) return;
    if (file.size > 512 * 1024) {
      setStatus($('recipe-status'), 'Watermark image must be 512 KiB or smaller.', 'error');
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read watermark image'));
      reader.readAsDataURL(file);
    });
    const candidate = cloneRecipe(state.recipe);
    candidate.operations.find((o) => o.id === op.id).params.imageDataUrl = dataUrl;
    if (updateRecipeFromCandidate(candidate)) renderOps();
  });

  $('example-recipe-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-example]');
    if (!btn) return;
    const found = EXAMPLE_RECIPES.find((r) => r.id === btn.dataset.example);
    if (!found) return;
    state.recipe = cloneRecipe(found);
    renderRecipe();
    setStatus($('recipe-status'), `Loaded example recipe “${found.name}”.`);
  });

  $('btn-save-recipe').addEventListener('click', saveCurrentRecipe);
  $('btn-export-recipe').addEventListener('click', () => exportRecipe(state.recipe));
  const importInput = $('recipe-import');
  importInput.addEventListener('change', async (e) => {
    await importRecipeFile(e.target.files?.[0]);
    importInput.value = '';
  });
  $('saved-recipe-list').addEventListener('click', (e) => {
    const load = e.target.closest('[data-saved-load]');
    const del = e.target.closest('[data-saved-delete]');
    const exp = e.target.closest('[data-saved-export]');
    const saved = loadSaved();
    if (load) {
      const found = saved.find((r) => r.id === load.dataset.savedLoad);
      if (found) {
        state.recipe = cloneRecipe(found);
        renderRecipe();
        setStatus($('recipe-status'), `Loaded saved recipe “${found.name}”.`, 'ok');
      }
    } else if (exp) {
      const found = saved.find((r) => r.id === exp.dataset.savedExport);
      if (found) exportRecipe(found);
    } else if (del) {
      writeSaved(saved.filter((r) => r.id !== del.dataset.savedDelete));
      renderSaved();
      setStatus($('recipe-status'), 'Saved recipe deleted from this browser.', '');
    }
  });

  document.querySelectorAll('[data-compare]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-compare]').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-pressed', String(active));
      });
      $('compare-stage').dataset.mode = tab.dataset.compare;
    });
  });

  $('btn-ai-generate').addEventListener('click', generateAiDraft);
  $('btn-ai-apply').addEventListener('click', applyAiDraft);
  $('btn-run-benchmark').addEventListener('click', runBenchmark);
}

function boot() {
  wireEvents();
  renderSaved();
  renderRecipe();
  renderBatch();
  renderTelemetry();
  loadDemoBatch();
  initEngine();
}

boot();


/* ---------------- First-run guided onboarding ---------------- */
async function runPixelGuidedDemo(ob, recipeId, statusPrefix) {
  await waitForCondition(() => document.querySelectorAll('.pf-contact-card').length >= 5 && (document.getElementById('preview-status')?.textContent || '').includes('Preview ready') && !document.getElementById('btn-process-batch')?.disabled, { timeoutMs: 35000 });
  if (recipeId) {
    const recBtn = document.querySelector(`[data-example="${recipeId}"]`);
    if (recBtn) {
      recBtn.click();
      await waitForCondition(() => (document.getElementById('recipe-meta')?.textContent || '').includes(recipeId) && !document.getElementById('btn-process-batch')?.disabled, { timeoutMs: 10000 });
      await waitForCondition(() => (document.getElementById('preview-status')?.textContent || '').includes('Preview ready'), { timeoutMs: 15000 });
    }
  }
  const beforeStatus = document.getElementById('batch-status')?.textContent || '';
  document.getElementById('btn-process-batch')?.click();
  await waitForCondition(() => {
    const st = document.getElementById('batch-status')?.textContent || '';
    return st !== beforeStatus && st.includes('Batch complete') && document.getElementById('btn-process-batch')?.disabled === false;
  }, { timeoutMs: 35000 });
  const text = (id) => (document.getElementById(id)?.textContent || '—').trim();
  const done = Array.from(document.querySelectorAll('.pf-contact-card .pf-badge')).filter((b) => b.textContent.trim() === 'DONE').length;
  ob.setStatus(`${statusPrefix} completed locally.`, 'ok');
  return { text, done };
}
setupOnboarding({
  key: 'pixel-foundry',
  onStart: async (ob) => {
    const { text, done } = await runPixelGuidedDemo(ob, null, 'Demo batch');
    const recipe = (document.getElementById('recipe-name')?.value || text('recipe-name') || 'E-commerce ready').trim();
    ob.setResult(`<p><strong>What happened:</strong> <strong>${done}</strong> synthetic demo photographs were processed through the <strong>${recipe}</strong> recipe in isolated browser workers. For the selected preview image, original size was <strong>${text('stat-original')}</strong> and output is <strong>${text('stat-output')}</strong>; file size changed from <strong>${text('stat-size')}</strong> (<strong>${text('stat-change')}</strong>). Compression telemetry: <strong>${text('tel-compression')}</strong>.</p><p><strong>How to read it:</strong> a negative percentage means the output file is smaller. The recipe fixes orientation first, fits the image onto a 1200×1200 white canvas, encodes WebP at quality 82 and strips metadata. Preview timings (${text('stat-time')}) are for one selected frame; batch throughput is measured separately in the instrumentation section.</p><p><strong>What to check:</strong> inspect the side-by-side preview and the output dimensions, not only file size. Smaller files can lose visible detail or crop edges when the recipe changes geometry. Originals are untouched; the ZIP download contains both processed outputs and originals.</p>`);
  },
  onVariant: async (ob) => {
    const { text, done } = await runPixelGuidedDemo(ob, 'social-publishing', 'Social publishing batch');
    ob.setVariantStatus('Social publishing variation completed locally.', 'ok');
    ob.setVariantResult(`<p>The <strong>Social publishing</strong> recipe processed <strong>${done}</strong> images with a 4:5 crop, 1080×1350 dark canvas pad, text watermark and JPEG quality 85. Selected preview: ${text('stat-original')} → ${text('stat-output')}, size change <strong>${text('stat-change')}</strong>. Compare that with the e-commerce WebP result: the crop/watermark changes both framing and visible pixels, and JPEG output may be larger or smaller depending on the source image.</p>`);
  },
});
