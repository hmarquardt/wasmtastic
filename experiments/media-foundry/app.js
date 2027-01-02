import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  downloadBlob,
  exportJsonFile,
  parseJsonText,
  readFileText,
  setupOnboarding,
  waitForCondition,
} from '/assets/lib/workbench-kit/index.js';
import { MediaEngine } from './src/engine-client.js';
import {
  ACCEPTED_INPUT_EXTENSIONS,
  ENGINE_VERSION,
  LIMITS,
  MANIFEST_SCHEMA,
  OPERATION_DEFS,
  OPERATION_TYPES,
  OUTPUT_FORMATS,
  RECIPE_SCHEMA,
  RECIPE_VERSION,
  compileMediaPlan,
  contactSheetLayout,
  contactSheetLayout as sheetLayout,
  defaultValueRecipe,
  formatLabelTime,
  formatTimecode,
  makeAiRecipeJsonSchema,
  parseRecipe,
  pngDimensions,
  recipeSummary,
  recipeTemplates,
  roundSeconds,
  slugifyId,
  zipSafeName,
} from './src/recipe.js';
import {
  formatBitrate,
  formatCodecLabel,
  friendlyContainer,
  normalizeProbe,
  parseContentRangeOrType,
  parseFraction,
  probeSummaryRows,
} from './src/media-info.js';
import { createZip } from './src/zip.js';

defineWtAiConfig();

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
};
const fmtMs = (n) => (n == null || !Number.isFinite(n) ? '—' : n < 10 ? `${n.toFixed(2)} ms` : `${Math.round(n)} ms`);
const fmtSec = (n) => (n == null || !Number.isFinite(n) ? '—' : `${Number(n).toFixed(3)} s`);
const fmtPct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

async function sha256Hex(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SAVED_RECIPE_KEY = 'wasmtastic.mediafoundry.recipes.v1';
const DEMO_FILES = Object.freeze([
  { file: 'broadcast-test-card.webm', label: 'Synthetic broadcast test card' },
  { file: 'second-reel.webm', label: 'Synthetic second reel' },
  { file: 'field-tone.wav', label: 'Synthetic field tone' },
]);
const DEMO_BASE = '/experiments/media-foundry/demo/';

const state = {
  engine: null,
  engineReady: false,
  engineInfo: null,
  engineManifest: null,
  engineInitPromise: null,
  items: [],
  nextItemSeq: 1,
  selectedId: null,
  recipe: defaultValueRecipe(),
  parsedRecipe: defaultValueRecipe(),
  recipeValid: true,
  recipeErrors: [],
  presetId: 'ai-knowledge-extraction',
  opSeq: 20,
  recipeRunning: false,
  cancelRequested: false,
  progress: { done: 0, total: 0, label: 'Idle' },
  combined: [],
  combineBusy: false,
  combineSeq: 0,
  benchmark: null,
  benchmarkRunning: false,
  waveformSeq: 0,
  dragDepth: 0,
  aiMeta: null,
  aiReview: null,
};
state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, state.aiMeta?.model || null) });

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-warn', kind === 'warn');
}
function setEngineBadge(text, kind = '') {
  const el = $('mf-engine-badge');
  if (!el) return;
  el.textContent = text;
  el.className = `mf-badge mono ${kind}`;
}
function setEngineStatus(text, kind = '') { setStatus($('mf-engine-status'), text, kind); }
function itemById(id) { return state.items.find((i) => i.id === id) || null; }
function selectedItem() { return itemById(state.selectedId); }
function baseName(name) { return String(name || 'media').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'media'; }
function itemOutputName(item, outputName) { return `${baseName(item.name)}-${outputName}`; }

/* ---------------- Runtime manifest & engine ---------------- */

async function loadRuntimeManifest(force = false) {
  if (state.engineManifest && !force) return state.engineManifest;
  const res = await fetch('/assets/lib/media-foundry/manifest.json', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Could not load Media Foundry runtime manifest (HTTP ${res.status}).`);
  state.engineManifest = await res.json();
  return state.engineManifest;
}

function renderEnginePanel() {
  const m = state.engineManifest;
  const statusEl = $('mf-engine-info');
  const assetsEl = $('mf-engine-assets');
  const gateEl = $('mf-engine-gate');
  const initBtn = $('btn-init-engine');
  if (!m) {
    if (statusEl) statusEl.textContent = 'Runtime manifest unavailable. The media engine cannot initialize until the manifest is restored.';
    return;
  }
  const gzAsset = m.assets.find((a) => a.role === 'ffmpeg-core-wasm-gz');
  const jsAsset = m.assets.find((a) => a.role === 'ffmpeg-core-js');
  if (assetsEl) {
    assetsEl.innerHTML = m.assets.map((a) => `<div class="mf-engine-asset">${esc(a.role)} · ${esc(a.path)} · ${fmtBytes(a.bytes)}${a.decodedBytes ? ` compressed / ${fmtBytes(a.decodedBytes)} decoded` : ''} · sha256 ${esc(a.sha256)}${a.runtimeVerified ? ' · runtime-verified' : ''}</div>`).join('');
  }
  if (gateEl) {
    gateEl.innerHTML = `<p class="mf-card-note"><strong>Before initialization:</strong> loading the local engine fetches <strong>${fmtBytes((gzAsset?.bytes || 0) + (jsAsset?.bytes || 0))}</strong> from this site (${fmtBytes(gzAsset?.bytes || 0)} compressed FFmpeg core + ${fmtBytes(jsAsset?.bytes || 0)} JS module; decoded WASM ${fmtBytes(m.ffmpeg.coreWasmBytes)}). The archive and decoded WASM are SHA-256 verified in the worker before use. No account, payment or API key is needed. Media files never leave the tab; initialization downloads are same-origin only.</p>`;
  }
  if (initBtn) {
    initBtn.disabled = state.engineReady || Boolean(state.engineInitPromise);
    initBtn.textContent = state.engineReady ? 'Engine loaded' : state.engineInitPromise ? 'Loading engine…' : `Load media engine (${fmtBytes((gzAsset?.bytes || 0) + (jsAsset?.bytes || 0))})`;
  }
  if (statusEl) {
    if (state.engineReady && state.engineInfo) {
      const info = state.engineInfo;
      statusEl.textContent = `Engine ready locally: ${m.engine.name} (FFmpeg ${m.engine.ffmpegVersion}), init ${fmtMs(info.initMs)} (fetch ${fmtMs(info.fetchMs)} · decompress ${fmtMs(info.decompressMs)} · instantiate ${fmtMs(info.instantiateMs)}) · ${fmtBytes(info.wasmGzBytes)} archive / ${fmtBytes(info.wasmDecodedBytes)} decoded · SHA-256 verified (${info.verifiedDecodedSha256.slice(0, 16)}…) · single-thread worker · media egress 0 B.`;
      statusEl.className = 'mf-status is-ok';
    } else if (state.engineInitPromise) {
      statusEl.textContent = `Downloading, verifying and initializing the local FFmpeg engine (${fmtBytes((gzAsset?.bytes || 0) + (jsAsset?.bytes || 0))} same-origin)…`;
      statusEl.className = 'mf-status is-warn';
    } else {
      statusEl.textContent = `Engine lazy-loaded. First use downloads ${fmtBytes(gzAsset?.bytes || 0)} FFmpeg core archive (${fmtBytes(m.ffmpeg.coreWasmBytes)} decoded) + ${fmtBytes(jsAsset?.bytes || 0)} JS via same-origin requests. Processing works offline after the engine is loaded and cached by the browser.`;
      statusEl.className = 'mf-status';
    }
  }
  if (state.engineReady && state.engineInfo) {
    $('stamp-engine').textContent = `FFmpeg ${m.engine.ffmpegVersion} · WASM`;
    $('mf-engine-meta').textContent = `FFmpeg ${m.engine.ffmpegVersion} · core ${m.engine.corePackage}@${m.engine.corePackageVersion}`;
  }
  renderEngineEvaluation();
}

function renderEngineEvaluation() {
  const rows = [
    ['FFmpeg.wasm @ffmpeg/core 0.13.0 (single-thread)', '12.0 MB gzip archive / 34.7 MB decoded WASM + 112 KB JS. GPL-2.0-or-later (compiled with --enable-gpl, libx264, libvpx, libmp3lame, libvorbis, libopus, libwebp, libfreetype, libass, libdav1d; --disable-network). Transitive codec licenses documented in THIRD-PARTY-NOTICES.', 'CHOSEN — broad verified codec/container/trim/audio/segment support in one deterministic local engine; 12 MB gzip fits the 25 MiB asset limit. Slower than native desktop FFmpeg.'],
    ['Native browser APIs (HTMLMediaElement, WebAudio, Canvas, WebCodecs)', '0 extra download. Used for local preview, timeline scrubbing, basic metadata, optional waveform (Web Audio decode) and contact-sheet composition (Canvas).', 'USED where simpler; not chosen as sole transcode engine because browser codec/muxer coverage varies and container-level trim/segment/audio-filter tooling is limited.'],
    ['FFmpeg core-mt (threaded) 0.13.0', 'Requires COOP/COEP cross-origin isolation and SharedArrayBuffer for pthreads; larger payload (~66 MB package).', 'Rejected for first release — single-thread core fits the per-asset limit without forcing route-wide COI; slower, but broader device compatibility.'],
    ['Cloud/server FFmpeg', 'Remote compute; would upload source media.', 'Excluded — violates local-first media boundary and the experiment needs no server infrastructure.'],
  ];
  const el = $('mf-engine-eval');
  if (el) el.innerHTML = rows.map((r) => `<tr><td><strong>${esc(r[0])}</strong></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('');
}

async function ensureEngine(onPhase = null) {
  if (state.engineReady && state.engine && !state.engine.closed) return state.engineInfo;
  if (state.engineInitPromise) return state.engineInitPromise;
  state.engineInitPromise = (async () => {
    const manifest = await loadRuntimeManifest();
    const engine = new MediaEngine();
    state.engine = engine;
    setEngineBadge('loading…', 'is-warn');
    renderEnginePanel();
    onPhase?.('Downloading self-hosted FFmpeg core and verifying SHA-256…');
    const info = await engine.init(manifest, onPhase);
    state.engineInfo = info;
    state.engineReady = true;
    state.engineInitPromise = null;
    setEngineBadge(`ready · FFmpeg ${manifest.engine.ffmpegVersion}`, 'is-ok');
    setEngineStatus(`Media engine ready locally: FFmpeg ${manifest.engine.ffmpegVersion} single-thread WASM · init ${fmtMs(info.initMs)} · ${fmtBytes(info.wasmGzBytes)} archive / ${fmtBytes(info.wasmDecodedBytes)} decoded · SHA-256 verified · media egress 0 B.`, 'ok');
    renderEnginePanel();
    for (const item of state.items) {
      if (!item.probe && !item.probeError) {
        try { await probeItemWithEngine(item, { silent: true }); } catch (err) { item.probeError = err instanceof Error ? err.message : String(err); }
      }
    }
    renderAll();
    return info;
  })().catch((err) => {
    state.engineInitPromise = null;
    state.engineReady = false;
    state.engine = null;
    setEngineBadge('engine error', 'is-error');
    setEngineStatus(`Media engine initialization failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    renderEnginePanel();
    throw err;
  });
  return state.engineInitPromise;
}

async function terminateEngine(reason = 'cancelled') {
  const old = state.engine;
  state.engine = null;
  state.engineReady = false;
  state.engineInfo = null;
  state.engineInitPromise = null;
  setEngineBadge(reason === 'cancelled' ? 'lazy · cancelled' : 'lazy', reason === 'cancelled' ? 'is-warn' : '');
  try { await old?.close(); } catch { /* ignore */ }
  renderEnginePanel();
}

/* ---------------- Media intake & basic metadata ---------------- */

function validateFileMeta(name, size) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (!ACCEPTED_INPUT_EXTENSIONS.includes(ext)) return `Unsupported file type ".${ext || '?'}". Accepted: ${ACCEPTED_INPUT_EXTENSIONS.map((e) => `.${e}`).join(', ')}.`;
  if (size <= 0) return 'File is empty.';
  if (size > LIMITS.maxFileBytes) return `File is ${fmtBytes(size)}; the per-file limit is ${fmtBytes(LIMITS.maxFileBytes)}.`;
  return null;
}

function addMediaItem(name, bytes, source = 'local') {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const [kindGuess, mimeGuess] = parseContentRangeOrType(name);
  const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mimeGuess }));
  const item = {
    id: `mf-${state.nextItemSeq++}`,
    name: String(name).replace(/^.*[\\/]/, ''),
    ext,
    bytes,
    size: bytes.byteLength,
    mimeGuess,
    kindGuess,
    source,
    objectUrl,
    status: 'ready',
    stage: '',
    basic: null,
    probe: null,
    probeInfo: null,
    probeError: '',
    outputs: [],
    manifest: null,
    manifestBytes: null,
    error: '',
    stats: null,
  };
  state.items.push(item);
  return item;
}

async function inspectBasicMedia(item) {
  if (item.basic) return item.basic;
  const kind = item.kindGuess;
  if (kind !== 'video' && kind !== 'audio') {
    item.basic = { ok: false, error: 'Browser media element cannot inspect this container.', inspectMs: 0 };
    return item.basic;
  }
  const started = performance.now();
  item.basic = await new Promise((resolve) => {
    const el = document.createElement(kind === 'video' ? 'video' : 'audio');
    el.preload = 'metadata';
    if (kind === 'video') el.muted = true;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeAttribute('src');
      try { el.load(); } catch { /* ignore */ }
      resolve({ ...result, inspectMs: Number((performance.now() - started).toFixed(2)) });
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'Browser media element timed out reading metadata.' }), 5000);
    el.onloadedmetadata = () => {
      const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
      finish({
        ok: true,
        source: 'browser media element',
        durationSec: duration,
        width: kind === 'video' && el.videoWidth > 0 ? el.videoWidth : null,
        height: kind === 'video' && el.videoHeight > 0 ? el.videoHeight : null,
      });
    };
    el.onerror = () => finish({ ok: false, error: 'Browser cannot decode/preview this container or codec; local FFmpeg inspection may still work.' });
    el.src = item.objectUrl;
  });
  return item.basic;
}

async function probeItemWithEngine(item, { silent = false } = {}) {
  if (!state.engineReady || !state.engine) throw new Error('Media engine is not loaded.');
  const srcName = `probe-${item.id}.${item.ext}`;
  await state.engine.writeFile(srcName, item.bytes);
  try {
    const raw = await state.engine.probe(srcName);
    item.probe = raw;
    item.probeInfo = normalizeProbe(raw, item.size);
    item.probeError = '';
    if (!silent) {
      const txt = `Detailed inspection complete: ${item.probeInfo.container}${item.probeInfo.video ? ` · ${formatCodecLabel(item.probeInfo.video.codec)} ${item.probeInfo.video.width}×${item.probeInfo.video.height}` : ''}${item.probeInfo.audio ? ` · ${formatCodecLabel(item.probeInfo.audio.codec)} ${item.probeInfo.audio.channels}ch` : ''}.`;
      setStatus($('mf-inspector-note'), txt, 'ok');
    }
    return item.probeInfo;
  } finally {
    try { await state.engine.deleteFile(srcName); } catch { /* ignore */ }
  }
}

async function addFilesFromEntries(entries, sourceLabel, preRejected = []) {
  const rejected = [...preRejected];
  let added = 0;
  const totalExisting = state.items.reduce((a, i) => a + i.size, 0);
  let totalAdded = 0;
  for (const entry of entries) {
    if (state.items.length >= LIMITS.maxFiles) { rejected.push(`${entry.name}: batch limit reached (${LIMITS.maxFiles} files)`); continue; }
    const metaErr = validateFileMeta(entry.name, entry.bytes.byteLength);
    if (metaErr) { rejected.push(`${entry.name}: ${metaErr}`); continue; }
    if (totalExisting + totalAdded + entry.bytes.byteLength > LIMITS.maxTotalBatchBytes) {
      rejected.push(`${entry.name}: would exceed batch byte limit (${fmtBytes(LIMITS.maxTotalBatchBytes)})`); continue;
    }
    const item = addMediaItem(entry.name, entry.bytes, sourceLabel);
    totalAdded += item.size;
    added += 1;
    inspectBasicMedia(item); // async, updates UI on completion
  }
  if (added > 0) {
    if (!state.selectedId) state.selectedId = state.items[0]?.id || null;
    setStatus($('mf-desk-status'), `Added ${added} local file(s) (${fmtBytes(totalAdded)}). Originals kept in this tab; nothing uploaded.${rejected.length ? ` Rejected ${rejected.length}: ${rejected.slice(0, 3).join(' · ')}${rejected.length > 3 ? ` · …and ${rejected.length - 3} more` : ''}` : ''}`, rejected.length ? 'warn' : 'ok');
  } else {
    setStatus($('mf-desk-status'), `No files added. ${rejected.slice(0, 4).join(' · ') || 'Choose a supported media file.'}`, 'error');
  }
  // Wait for basic metadata and render.
  for (const item of state.items) if (!item.basic) await inspectBasicMedia(item);
  renderAll();
  if (state.selectedId) await selectItem(state.selectedId, { skipInspect: true });
}

async function handleFileInput(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  const entries = [];
  const preRejected = [];
  for (const f of files) {
    if (f.size > LIMITS.maxFileBytes) { preRejected.push(`${f.name}: ${fmtBytes(f.size)} exceeds the ${fmtBytes(LIMITS.maxFileBytes)} per-file limit`); continue; }
    entries.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  if (entries.length) await addFilesFromEntries(entries, 'local', preRejected);
  else if (preRejected.length) setStatus($('mf-desk-status'), `No files added. ${preRejected.slice(0, 4).join(' · ')}`, 'error');
}

async function loadDemoBatch() {
  setStatus($('mf-desk-status'), 'Loading bundled synthetic broadcast test footage and tone from this site…');
  const entries = [];
  for (const demo of DEMO_FILES) {
    try {
      const res = await fetch(`${DEMO_BASE}${encodeURIComponent(demo.file)}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      entries.push({ name: demo.file, bytes: new Uint8Array(await res.arrayBuffer()) });
    } catch (err) {
      setStatus($('mf-desk-status'), `Could not load synthetic fixture ${demo.file}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }
  if (!entries.length) return;
  for (const item of state.items) { URL.revokeObjectURL(item.objectUrl); }
  state.items = [];
  state.nextItemSeq = 1;
  state.selectedId = null;
  state.combined = [];
  await addFilesFromEntries(entries, 'synthetic-demo');
  state.selectedId = state.items[0]?.id || null;
  await selectItem(state.selectedId, { skipInspect: true });
  setStatus($('mf-desk-status'), `Loaded ${entries.length} synthetic demo files (${fmtBytes(entries.reduce((a, e) => a + e.bytes.byteLength, 0))}). Synthetic test patterns and tones only; no uploads.`, 'ok');
}

async function clearDesk() {
  if (state.recipeRunning || state.combineBusy) { setStatus($('mf-desk-status'), 'Cancel the active run before clearing the desk.', 'error'); return; }
  for (const item of state.items) URL.revokeObjectURL(item.objectUrl);
  state.items = [];
  state.selectedId = null;
  state.combined = [];
  state.benchmark = null;
  resetPreview();
  renderAll();
  setStatus($('mf-desk-status'), 'Media desk cleared. Originals in your file system were never modified.', '');
  setStatus($('mf-run-status'), 'No files loaded. Add files or load the synthetic demo batch.');
}

function removeItem(id) {
  if (state.recipeRunning || state.combineBusy) return;
  const item = itemById(id);
  if (!item) return;
  URL.revokeObjectURL(item.objectUrl);
  state.items = state.items.filter((i) => i.id !== id);
  if (state.selectedId === id) {
    state.selectedId = state.items[0]?.id || null;
    resetPreview();
    if (state.selectedId) selectItem(state.selectedId, { skipInspect: true });
  }
  renderAll();
  setStatus($('mf-desk-status'), `Removed ${item.name} from the desk.`, '');
}

/* ---------------- Selection, preview, timeline, waveform ---------------- */

function resetPreview() {
  const video = $('mf-video');
  const audio = $('mf-audio');
  if (video) { video.pause?.(); video.removeAttribute('src'); video.hidden = true; try { video.load(); } catch { /* ignore */ } }
  if (audio) { audio.pause?.(); audio.removeAttribute('src'); audio.hidden = true; try { audio.load(); } catch { /* ignore */ } }
  if ($('mf-preview-empty')) $('mf-preview-empty').hidden = false;
  if ($('mf-timeline')) { $('mf-timeline').value = '0'; $('mf-timeline').max = '1'; $('mf-timeline').disabled = true; }
  if ($('mf-timeline-time')) $('mf-timeline-time').textContent = '00:00:00.0 / 00:00:00.0';
  drawWaveformPlaceholder('Select media to see a local waveform preview when the browser can decode its audio.');
  if ($('mf-inspector-badge')) { $('mf-inspector-badge').textContent = 'no selection'; $('mf-inspector-badge').className = 'mf-badge mono'; }
}

async function selectItem(id, { skipInspect = false } = {}) {
  const item = itemById(id);
  if (!item) { resetPreview(); return; }
  state.selectedId = id;
  const info = item.probeInfo;
  const hasVideo = info ? info.hasVideo : item.kindGuess === 'video';
  const hasAudio = info ? info.hasAudio : true;
  const video = $('mf-video');
  const audio = $('mf-audio');
  const empty = $('mf-preview-empty');
  if (video) {
    video.pause?.();
    if (hasVideo) {
      if (video.src !== item.objectUrl) video.src = item.objectUrl;
      video.hidden = false;
      empty.hidden = true;
    } else {
      video.removeAttribute('src'); video.hidden = true; try { video.load(); } catch { /* ignore */ }
    }
  }
  if (audio) {
    audio.pause?.();
    if (!hasVideo && hasAudio) {
      if (audio.src !== item.objectUrl) audio.src = item.objectUrl;
      audio.hidden = false;
      empty.hidden = true;
    } else {
      audio.removeAttribute('src'); audio.hidden = true; try { audio.load(); } catch { /* ignore */ }
    }
  }
  if (!hasVideo && !hasAudio && empty) {
    empty.hidden = false;
    empty.textContent = item.probe ? 'This source has no previewable video or audio stream.' : 'Select a file with supported browser preview, or inspect codecs with the local engine.';
  }
  const duration = info?.durationSec || item.basic?.durationSec || (Number.isFinite(Number($('mf-timeline')?.max)) ? null : null);
  renderTimeline(item, duration);
  renderQueue();
  renderInspector();
  renderCombineList();
  updatePreviewEmptyForBrowserError(item);
  updateWaveform(item);
  if (!skipInspect) {
    const basic = await inspectBasicMedia(item);
    renderInspector();
    if (state.engineReady && !item.probe && !item.probeError) {
      try { await probeItemWithEngine(item, { silent: true }); renderInspector(); renderQueue(); } catch (err) { item.probeError = err instanceof Error ? err.message : String(err); }
    }
    void basic;
  }
}

function updatePreviewEmptyForBrowserError(item) {
  const empty = $('mf-preview-empty');
  if (!empty || empty.hidden) return;
  if (item.basic && item.basic.ok === false) {
    empty.hidden = false;
    empty.textContent = `Preview unavailable in this browser (${item.basic.error}) — detailed inspection/processing can still use the local FFmpeg engine.`;
  }
}

function activePreviewMedia() {
  const v = $('mf-video');
  const a = $('mf-audio');
  if (v && !v.hidden && v.src) return v;
  if (a && !a.hidden && a.src) return a;
  return null;
}

function renderTimeline(item, durationSec) {
  const slider = $('mf-timeline');
  const time = $('mf-timeline-time');
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (slider) { slider.disabled = !dur; slider.max = String(Math.max(1, dur)); slider.value = '0'; }
  if (time) time.textContent = `00:00:00.0 / ${formatTimecode(dur, { decimals: 1, hours: true })}`;
  const note = $('mf-timeline-note');
  if (note) {
    const has = Boolean(dur);
    note.textContent = has
      ? `Timeline duration ${fmtSec(dur)} (${item.probeInfo ? 'FFprobe-reported' : 'browser-measured'}). Scrub to preview; processing uses the recipe settings below.`
      : 'Timeline unavailable until a duration is reported by the browser or local FFmpeg engine.';
  }
}

function updateTimelineFromMedia() {
  const media = activePreviewMedia();
  if (!media) return;
  const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : null;
  if (duration && $('mf-timeline')) $('mf-timeline').max = String(duration);
  const t = Number(media.currentTime) || 0;
  if ($('mf-timeline')) $('mf-timeline').value = String(t);
  if ($('mf-timeline-time')) $('mf-timeline-time').textContent = `${formatTimecode(t, { decimals: 1, hours: true })} / ${formatTimecode(duration || Number($('mf-timeline')?.max) || 0, { decimals: 1, hours: true })}`;
}

function drawWaveformPlaceholder(text) {
  const canvas = $('mf-waveform');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#1b1e21';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#3b4045';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, canvas.height / 2);
  ctx.lineTo(canvas.width, canvas.height / 2);
  ctx.stroke();
  ctx.fillStyle = '#cfc8b9';
  ctx.font = '13px "IBM Plex Sans", sans-serif';
  ctx.fillText(text.slice(0, 110), 14, canvas.height / 2 - 8);
}

function drawWaveformPeaks(peaks) {
  const canvas = $('mf-waveform');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#1b1e21';
  ctx.fillRect(0, 0, w, h);
  const mid = h / 2;
  ctx.strokeStyle = '#4a5055';
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();
  const n = peaks.length;
  const barW = Math.max(2, Math.floor(w / n) - 1);
  for (let i = 0; i < n; i += 1) {
    const amp = Math.pow(Math.max(0, Math.min(1, peaks[i])), 0.7) * (mid - 5);
    const x = i * (w / n) + 1;
    ctx.fillStyle = i % 6 === 0 ? '#b85c38' : '#4e93ad';
    ctx.fillRect(x, mid - amp, barW, Math.max(2, amp * 2));
  }
  ctx.fillStyle = '#e9e2d3';
  ctx.font = '11px "Space Mono", monospace';
  ctx.fillText('AUDIO ENVELOPE · browser-decoded preview', 10, 15);
}

async function updateWaveform(item) {
  const seq = ++state.waveformSeq;
  const hasAudioGuess = item.probeInfo ? item.probeInfo.hasAudio : true;
  if (!hasAudioGuess) {
    drawWaveformPlaceholder('No audio stream in this source — no waveform.');
    return;
  }
  drawWaveformPlaceholder('Decoding audio waveform locally in this browser…');
  try {
    if (typeof AudioContext !== 'function' && typeof OfflineAudioContext !== 'function') throw new Error('Web Audio unavailable');
    const AC = typeof AudioContext === 'function' ? AudioContext : OfflineAudioContext;
    const audioCtx = AC === OfflineAudioContext ? new OfflineAudioContext(1, 1, 44100) : new AC();
    let audioBuffer;
    try {
      const arrayBuffer = item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength);
      audioBuffer = await new Promise((resolve, reject) => {
        const p = audioCtx.decodeAudioData(arrayBuffer);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
      });
    } finally {
      if (audioCtx && typeof audioCtx.close === 'function') audioCtx.close().catch(() => {});
    }
    if (seq !== state.waveformSeq) return;
    const channel = audioBuffer.getChannelData(0);
    const buckets = 160;
    const peaks = [];
    const blockSize = Math.max(1, Math.floor(channel.length / buckets));
    for (let b = 0; b < buckets; b += 1) {
      let peak = 0;
      const start = b * blockSize;
      const end = Math.min(channel.length, start + blockSize);
      for (let i = start; i < end; i += Math.max(1, Math.floor(blockSize / 64))) {
        const v = Math.abs(channel[i]);
        if (v > peak) peak = v;
      }
      peaks.push(peak);
    }
    drawWaveformPeaks(peaks);
  } catch {
    if (seq !== state.waveformSeq) return;
    drawWaveformPlaceholder('Waveform unavailable in this browser for this audio codec — processing and extracted audio still work.');
  }
}

/* ---------------- Rendering: queue, inspector, timeline ---------------- */

function renderQueue() {
  $('stamp-queue').textContent = `${state.items.length} / ${LIMITS.maxFiles} files`;
  $('mf-queue-count').textContent = `${state.items.length} file${state.items.length === 1 ? '' : 's'}`;
  $('mf-desk-meta').textContent = `Local files · ${state.items.length} / ${LIMITS.maxFiles} · originals preserved`;
  const q = $('mf-queue');
  if (!state.items.length) {
    q.innerHTML = '<p class="mf-empty">Queue is empty. Use <strong>Load synthetic demo batch</strong> or add local files to begin.</p>';
    return;
  }
  q.innerHTML = state.items.map((item) => {
    const basic = item.basic;
    const pi = item.probeInfo;
    const metaBits = [fmtBytes(item.size), item.ext.toUpperCase()];
    if (pi) {
      if (pi.durationSec != null) metaBits.push(fmtSec(pi.durationSec));
      if (pi.video) metaBits.push(`${pi.video.width}×${pi.video.height}`);
      metaBits.push(pi.container);
    } else if (basic?.ok) {
      if (basic.durationSec != null) metaBits.push(fmtSec(basic.durationSec));
      if (basic.width && basic.height) metaBits.push(`${basic.width}×${basic.height}`);
    } else if (basic && basic.ok === false) metaBits.push('browser preview unavailable');
    let badgeClass = '';
    if (['done'].includes(item.status)) badgeClass = 'is-ok';
    if (['error', 'cancelled'].includes(item.status)) badgeClass = 'is-error';
    if (['processing'].includes(item.status)) badgeClass = 'is-warn';
    const progressNote = item.status === 'processing' ? `<div class="mf-queue-meta">${esc(item.stage || 'processing locally…')}</div>` : '';
    return `<article class="mf-queue-card${item.id === state.selectedId ? ' is-selected' : ''}" data-item-select="${esc(item.id)}" tabindex="0" role="button" aria-pressed="${item.id === state.selectedId}" aria-label="Select ${esc(item.name)} for preview and inspection">
      <div class="mf-queue-top">
        <span class="mf-queue-name">${esc(item.name)}</span>
        <span class="mf-badge mono ${badgeClass}">${esc(item.status === 'ready' && item.probe ? 'inspected' : item.status)}</span>
      </div>
      <div class="mf-queue-meta mono">${esc(metaBits.join(' · '))}${item.source === 'synthetic-demo' ? ' · synthetic fixture' : ''}</div>
      ${item.error ? `<div class="mf-queue-meta mf-queue-error">${esc(item.error)}</div>` : ''}
      ${progressNote}
      <div class="mf-queue-actions">
        <button type="button" class="mf-btn mf-btn-small mf-btn-quiet" data-item-remove="${esc(item.id)}" ${state.recipeRunning || state.combineBusy ? 'disabled' : ''}>Remove</button>
      </div>
    </article>`;
  }).join('');
}

function sourceTagClass(source) {
  if (/estimate|computed/i.test(source)) return 'is-estimated';
  return '';
}

function renderInspector() {
  const item = selectedItem();
  const el = $('mf-inspector');
  const badge = $('mf-inspector-badge');
  const btn = $('btn-inspect-selected');
  const note = $('mf-inspector-note');
  if (!item) {
    badge.textContent = 'no selection';
    badge.className = 'mf-badge mono';
    btn.disabled = true;
    el.innerHTML = '<p class="mf-empty">Select a file to inspect duration, dimensions, frame rate, codecs, container, bitrate and audio channels. Measured, reported and estimated values are labelled separately.</p>';
    return;
  }
  badge.textContent = item.probeInfo ? 'detailed' : (item.basic?.ok ? 'basic' : 'uninspected');
  badge.className = `mf-badge mono ${item.probeInfo ? 'is-ok' : item.basic?.ok ? '' : 'is-warn'}`;
  btn.disabled = state.engineReady || Boolean(state.engineInitPromise);
  if (state.engineReady) note.textContent = 'Detailed codec/fps/container metadata is reported by local FFprobe; browser preview remains optional.';
  else note.textContent = `Basic preview metadata uses browser media APIs. Load the local engine (${state.engineManifest ? fmtBytes(state.engineManifest.assets.find((a) => a.role === 'ffmpeg-core-wasm-gz')?.bytes || 0) : '~12 MB'} archive) to probe codecs, fps, channels and to process media.`;
  const rows = [];
  rows.push({ label: 'File', value: item.name, source: 'Measured (local file)', tag: 'measured' });
  rows.push({ label: 'File size', value: `${fmtBytes(item.size)} (${item.size.toLocaleString()} B)`, source: 'Measured (local file bytes)', tag: 'measured' });
  rows.push({ label: 'Browser preview', value: item.basic?.ok ? `available${item.basic.width ? ` · ${item.basic.width}×${item.basic.height}` : ''}${item.basic.durationSec != null ? ` · ${fmtSec(item.basic.durationSec)}` : ''}` : (item.basic?.ok === false ? `unavailable — ${item.basic.error}` : 'not checked yet'), source: item.basic?.ok ? 'Measured (browser media element)' : 'Browser capability report', tag: item.basic?.ok ? 'measured' : 'reported' });
  if (item.basic?.ok && item.basic.durationSec != null && !item.probeInfo) {
    const bps = Math.round((item.size * 8) / item.basic.durationSec);
    rows.push({ label: 'Estimated bitrate', value: formatBitrate(bps), source: 'Estimated: size × 8 ÷ browser duration', tag: 'estimated' });
  }
  if (item.probeError) rows.push({ label: 'Detailed probe error', value: item.probeError, source: 'Local FFmpeg worker', tag: 'error' });
  if (item.probeInfo) {
    for (const [label, value, source] of probeSummaryRows(item.probeInfo)) {
      rows.push({ label, value, source, tag: /computed|estimated/i.test(source) ? 'estimated' : /measured/i.test(source) ? 'measured' : 'reported' });
    }
  }
  const table = `<table class="mf-inspector-table"><tbody>${rows.map((r) => `<tr><th scope="row">${esc(r.label)}</th><td>${esc(r.value)}</td><td><span class="mf-source-tag ${reqTag(r)}">${esc(r.tag)}</span>${esc(r.source)}</td></tr>`).join('')}</tbody></table>`;
  const extras = [];
  if (!item.probeInfo) extras.push(`<p class="mf-card-note">Detailed codecs, frame rate and audio channels are not known until the local FFmpeg engine probes this file. ${state.engineReady ? '' : 'Press “Inspect codecs with local engine” or run a recipe — the engine downloads once from this site.'}</p>`);
  if (item.probeInfo && item.probeInfo.video) {
    extras.push(`<p class="mf-card-note">Plain-language reading: this file is a ${esc(item.probeInfo.container)} container carrying ${esc(formatCodecLabel(item.probeInfo.video.codec))} video at ${item.probeInfo.video.width}×${item.probeInfo.video.height}, ${item.probeInfo.video.fps != null ? `${item.probeInfo.video.fps.toFixed(2)} fps` : 'variable frame rate'}. Overall bitrate is an average over the whole file, not a quality score.</p>`);
  } else if (item.probeInfo && item.probeInfo.audio) {
    extras.push(`<p class="mf-card-note">Plain-language reading: this file is an audio-only ${esc(item.probeInfo.container)} container with ${esc(formatCodecLabel(item.probeInfo.audio.codec))}, ${item.probeInfo.audio.channels || '?'} channel(s) at ${item.probeInfo.audio.sampleRate || '?'} Hz.</p>`);
  }
  el.innerHTML = table + extras.join('');
}
function reqTag(row) {
  if (row.tag === 'estimate' || row.tag === 'estimated' || /estimated/i.test(row.tag)) return 'is-estimated';
  return '';
}

/* ---------------- Recipe editor ---------------- */

function validateRecipeState({ announce = false } = {}) {
  const parsed = parseRecipe(state.recipe);
  state.recipeValid = parsed.ok;
  state.recipeErrors = parsed.errors;
  if (parsed.ok) state.parsedRecipe = parsed.recipe;
  const errorsEl = $('mf-recipe-errors');
  if (errorsEl) errorsEl.innerHTML = parsed.ok ? '' : parsed.errors.slice(0, 8).map((e) => `<div>${esc(e)}</div>`).join('');
  const meta = $('mf-recipe-meta');
  if (meta) meta.textContent = parsed.ok ? `${parsed.recipe.id} · ${recipeSummary(parsed.recipe).enabledCount} enabled op${recipeSummary(parsed.recipe).enabledCount === 1 ? '' : 's'}` : `${state.recipe.operations?.length || 0} op(s) · invalid`;
  $('mf-workbench-meta').textContent = parsed.ok ? `${RECIPE_SCHEMA} · ${parsed.recipe.id}` : `${RECIPE_SCHEMA} · invalid`;
  renderRunAvailability();
  if (announce) setStatus($('mf-recipe-status'), parsed.ok ? `Recipe “${parsed.recipe.name}” validated locally (${parsed.recipe.operations.filter((o) => o.enabled).length} enabled operation(s)).` : `Recipe invalid: ${parsed.errors[0] || 'check fields'}`, parsed.ok ? 'ok' : 'error');
}

function paramInput(op, key, value) {
  const id = `mf-p-${op.id}-${key}`;
  const labelMap = {
    startSec: 'Start (seconds)', endSec: 'End (seconds, blank = end)', maxWidth: 'Max width (px)', maxHeight: 'Max height (px)',
    value: 'Frames per second', container: 'Container', quality: 'Quality (CRF 18–35; lower = higher fidelity)', audioBitrateKbps: 'Audio bitrate (kbps)',
    bitrateKbps: 'Bitrate (kbps)', targetLufs: 'Target loudness (LUFS)', atSec: 'Time in result (seconds)', width: 'Width (px)',
    intervalSec: 'Interval (seconds)', columns: 'Columns', tileWidth: 'Tile width (px)', segmentSec: 'Segment length (seconds)',
  };
  const label = labelMap[key] || key;
  if (key === 'container') {
    const options = op.type === 'format' ? Object.keys(OUTPUT_FORMATS).map((k) => [k, OUTPUT_FORMATS[k].label]) : ['mp3', 'wav', 'ogg'].map((k) => [k, OUTPUT_FORMATS[k].label]);
    return `<label class="mf-field" for="${id}">${esc(label)}<select id="${id}" data-op-param="${key}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(value) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  }
  if (key === 'endSec') {
    return `<label class="mf-field" for="${id}">${esc(label)}<input type="number" id="${id}" data-op-param="${key}" min="0.05" step="0.1" value="${value === null || value === undefined ? '' : esc(value)}" placeholder="end of clip" /></label>`;
  }
  const intKeys = new Set(['maxWidth', 'maxHeight', 'quality', 'audioBitrateKbps', 'bitrateKbps', 'width', 'columns', 'tileWidth']);
  const steps = { startSec: '0.1', endSec: '0.1', value: '0.1', targetLufs: '0.5', atSec: '0.1', intervalSec: '0.5', segmentSec: '0.5' };
  const minMax = {
    startSec: [0, 86400], maxWidth: [64, 3840], maxHeight: [64, 2160], value: [1, 60], quality: [18, 35], audioBitrateKbps: [32, 320], bitrateKbps: [32, 320],
    targetLufs: [-24, -12], atSec: [0, 86400], width: [120, 1280], intervalSec: [0.5, 600], columns: [1, 5], tileWidth: [160, 640], segmentSec: [1, 600],
  };
  const mm = minMax[key] || [0, 999999];
  return `<label class="mf-field" for="${id}">${esc(label)}<input type="${intKeys.has(key) ? 'number' : 'number'}" ${intKeys.has(key) ? 'step="1"' : `step="${steps[key] || '0.1'}"`} id="${id}" data-op-param="${key}" min="${mm[0]}" max="${mm[1]}" value="${esc(value)}" /></label>`;
}

function renderRecipeOps() {
  const wrap = $('mf-ops');
  const ops = state.recipe.operations || [];
  wrap.innerHTML = ops.map((op, idx) => {
    const def = OPERATION_DEFS[op.type];
    if (!def) return '';
    const params = Object.keys(def.defaults).map((key) => paramInput(op, key, op.params?.[key] ?? def.defaults[key])).join('');
    return `<div class="mf-op-card${op.enabled === false ? ' is-disabled' : ''}" data-op-id="${esc(op.id)}" data-op-type="${esc(op.type)}">
      <div class="mf-op-head">
        <label class="mf-op-title"><input type="checkbox" data-op-enabled aria-label="Enable ${esc(def.label)}" ${op.enabled !== false ? 'checked' : ''} /> <span>${esc(def.label)}</span></label>
        <div class="mf-op-actions">
          <button type="button" data-op-action="up" aria-label="Move ${esc(def.label)} up" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-op-action="down" aria-label="Move ${esc(def.label)} down" ${idx === ops.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-op-action="remove" aria-label="Remove ${esc(def.label)}">✕</button>
        </div>
      </div>
      <p class="mf-op-hint">${esc(def.hint)}</p>
      <div class="mf-op-params">${params}</div>
    </div>`;
  }).join('') || '<p class="mf-empty">No operations in this recipe. Choose one from Add operation.</p>';
}

function readRecipeFromDom() {
  const name = $('mf-recipe-name')?.value ?? state.recipe.name;
  const operations = (state.recipe.operations || []).map((op) => {
    const card = document.querySelector(`[data-op-id="${CSS.escape(op.id)}"]`);
    if (!card) return op;
    const enabled = Boolean(card.querySelector('[data-op-enabled]')?.checked);
    const params = {};
    card.querySelectorAll('[data-op-param]').forEach((input) => {
      const key = input.dataset.opParam;
      if (input.type === 'number') {
        if (input.value === '') params[key] = key === 'endSec' ? null : NaN;
        else params[key] = Number(input.value);
      } else {
        params[key] = input.value;
      }
    });
    return { ...op, enabled, params };
  });
  state.recipe = { ...state.recipe, name, operations };
}

function loadPreset(id, { silent = false } = {}) {
  const tpl = recipeTemplates().find((r) => r.id === id) || recipeTemplates()[0];
  const parsed = parseRecipe(tpl);
  if (!parsed.ok) return;
  state.recipe = parsed.recipe;
  state.parsedRecipe = parsed.recipe;
  state.presetId = parsed.recipe.id;
  state.recipeValid = true;
  state.recipeErrors = [];
  if ($('mf-preset')) $('mf-preset').value = state.recipe.id;
  if ($('mf-recipe-name')) $('mf-recipe-name').value = state.recipe.name;
  renderRecipeOps();
  validateRecipeState();
  if (!silent) setStatus($('mf-recipe-status'), `Loaded preset “${state.recipe.name}”. Edit and run locally; export/import as needed.`, 'ok');
}

function addOperation(type) {
  if (!OPERATION_DEFS[type]) return;
  if (state.recipe.operations.length >= LIMITS.maxOperations) {
    setStatus($('mf-recipe-status'), `Operation limit reached (${LIMITS.maxOperations}). Remove an operation before adding another.`, 'error');
    return;
  }
  const id = `op-${type.toLowerCase()}-${state.opSeq++}`;
  state.recipe.operations.push({ id, type, enabled: true, params: clone(OPERATION_DEFS[type].defaults) });
  renderRecipeOps();
  validateRecipeState({ announce: true });
}

function renderPresetSelect() {
  const sel = $('mf-preset');
  if (!sel) return;
  sel.innerHTML = recipeTemplates().map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  sel.value = state.recipe.id;
}

/* ---------------- Saved recipes ---------------- */

function loadSavedRecipes() {
  try {
    const raw = localStorage.getItem(SAVED_RECIPE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.map((entry) => parseRecipe(entry)).filter((r) => r.ok).map((r) => r.recipe);
  } catch { return []; }
}
function writeSavedRecipes(list) {
  try { localStorage.setItem(SAVED_RECIPE_KEY, JSON.stringify(list.slice(0, 30))); } catch { /* storage unavailable; recipes still work in memory */ }
}
function renderSavedRecipes() {
  const el = $('mf-saved-list');
  const list = loadSavedRecipes();
  if (!list.length) {
    el.innerHTML = '<p class="mf-empty">No saved recipes in this browser yet. Name a recipe and press Save recipe; export/import moves recipes as JSON files.</p>';
    return;
  }
  el.innerHTML = list.map((r) => `<div class="mf-saved-item">
    <div class="mf-saved-title">${esc(r.name)}</div>
    <div class="mf-saved-meta mono">${esc(r.id)} · ${r.operations.filter((o) => o.enabled).length} enabled · ${esc(r.createdWith?.mode || 'manual')}</div>
    <div class="mf-saved-actions">
      <button type="button" class="mf-btn mf-btn-small" data-saved-load="${esc(r.id)}">Load</button>
      <button type="button" class="mf-btn mf-btn-small" data-saved-export="${esc(r.id)}">Export</button>
      <button type="button" class="mf-btn mf-btn-small mf-btn-quiet" data-saved-delete="${esc(r.id)}">Delete</button>
    </div>
  </div>`).join('');
}
function saveCurrentRecipe() {
  readRecipeFromDom();
  const parsed = parseRecipe(state.recipe);
  if (!parsed.ok) { setStatus($('mf-recipe-status'), `Cannot save invalid recipe: ${parsed.errors[0]}`, 'error'); return; }
  const recipe = { ...parsed.recipe, createdAt: new Date().toISOString() };
  const list = loadSavedRecipes().filter((r) => r.id !== recipe.id);
  list.unshift(recipe);
  writeSavedRecipes(list);
  renderSavedRecipes();
  setStatus($('mf-recipe-status'), `Saved recipe “${recipe.name}” in this browser (localStorage). No media or file names are stored in the recipe.`, 'ok');
}

/* ---------------- Processing pipeline ---------------- */

function updateProgress(done, total, label) {
  state.progress = { done, total, label };
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  if ($('mf-progress')) $('mf-progress').value = pct;
  if ($('mf-progress-text')) $('mf-progress-text').textContent = `${pct}% · ${done}/${total}${label ? ` · ${label}` : ''}`;
}

function itemOutputRecord(role, file, downloadName, mime, bytes, extra = {}) {
  return { role, file, downloadName, mime, bytes, size: bytes.byteLength, sha256: '', verification: null, ...extra };
}

async function verifyProbeOutput(probe, expected, label) {
  const info = normalizeProbe(probe);
  const checks = [];
  const fail = [];
  const add = (name, ok, detail = '') => { checks.push({ name, ok, detail }); if (!ok) fail.push(`${name}${detail ? ` (${detail})` : ''}`); };
  add('container', friendlyContainer(info.formatName).toLowerCase().includes(expected.container === 'mp4' ? 'mp4' : expected.container === 'webm' ? 'webm' : expected.container), info.formatName);
  if (expected.kind === 'video') {
    add('has video stream', info.hasVideo, info.video ? `${info.video.codec} ${info.video.width}×${info.video.height}` : 'missing');
    if (expected.videoCodec) add('video codec', info.video?.codec === expected.videoCodec, `${info.video?.codec} vs ${expected.videoCodec}`);
    if (expected.width && expected.height) {
      add('dimensions', Math.abs((info.video?.width || 0) - expected.width) <= 2 && Math.abs((info.video?.height || 0) - expected.height) <= 2, `${info.video?.width}×${info.video?.height} expected ${expected.width}×${expected.height}`);
    }
    if (expected.fps != null) {
      const fps = info.video?.fps;
      add('frame rate', fps != null && Math.abs(fps - expected.fps) <= Math.max(0.3, expected.fps * 0.03), `${fps != null ? fps.toFixed(2) : '?'} fps expected ${expected.fps}`);
    }
    add('audio stream presence', info.hasAudio === expected.hasAudio, `hasAudio=${info.hasAudio} expected ${expected.hasAudio}`);
    if (expected.audioCodec) add('audio codec', info.audio?.codec === expected.audioCodec, `${info.audio?.codec} vs ${expected.audioCodec}`);
  } else if (expected.kind === 'audio') {
    add('audio-only output', info.hasAudio && !info.hasVideo, `video=${info.hasVideo} audio=${info.hasAudio}`);
    if (expected.audioCodec) add('audio codec', info.audio?.codec === expected.audioCodec, `${info.audio?.codec} vs ${expected.audioCodec}`);
  }
  if (expected.durationSec != null) {
    const tol = expected.durationToleranceSec ?? 0.5;
    const actual = info.durationSec;
    add('duration', actual != null && Math.abs(actual - expected.durationSec) <= tol, `${actual != null ? actual.toFixed(3) : '?'} s expected ${expected.durationSec.toFixed(3)} ± ${tol.toFixed(2)} s`);
  }
  const ok = checks.every((c) => c.ok);
  return { ok, label, method: 'Independent local FFprobe probe of output streams/container/duration', checks, info };
}

function applyVerifiedProbe(output, ver, info) {
  output.verification = { ok: ver.ok, method: ver.method, checks: ver.checks };
  output.durationSec = info.durationSec != null ? Number(info.durationSec.toFixed(3)) : null;
  if (info.video) { output.width = info.video.width; output.height = info.video.height; output.fps = info.video.fps != null ? Number(info.video.fps.toFixed(3)) : null; }
  if (info.audio) { output.audioChannels = info.audio.channels; output.audioSampleRate = info.audio.sampleRate; }
  output.probe = { container: info.container, videoCodec: info.video?.codec || null, audioCodec: info.audio?.codec || null, sizeBytes: info.sizeBytes };
}

function outputRoleLabel(role) {
  return { primary: 'Primary output', audio: 'Extracted audio', thumbnail: 'Thumbnail', contactSheet: 'Contact sheet', segment: 'Segment', combined: 'Combined clip' }[role] || role;
}

async function composeContactSheet(frameBytesList, frames, columns, tileWidth, tileHeight, sourceName) {
  const layout = contactSheetLayout({ columns, tileWidth, tileHeight, frameCount: frameBytesList.length });
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable for contact-sheet composition.');
  ctx.fillStyle = '#1c1e20';
  ctx.fillRect(0, 0, layout.width, layout.height);
  // SMPTE-style color bars in the header (decorative, not data).
  const bars = ['#b8b2a4', '#d8c94c', '#2e8b8b', '#5a8f5f', '#a85b8a', '#b5483b', '#315f9a'];
  const barW = 26, barH = 9;
  bars.forEach((color, i) => { ctx.fillStyle = color; ctx.fillRect(layout.pad + i * barW, layout.pad + 4, barW, barH); });
  ctx.fillStyle = '#f3ead8';
  ctx.font = '600 15px "IBM Plex Sans", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('MEDIA FOUNDRY · SOURCE TIMECODE CONTACT SHEET', layout.pad + bars.length * barW + 14, layout.pad + 9);
  ctx.fillStyle = '#c9c0b0';
  ctx.font = '12px "Space Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(sourceName.slice(0, 44), layout.width - layout.pad, layout.pad + 9);
  ctx.textAlign = 'left';
  const bitmaps = [];
  for (let i = 0; i < frameBytesList.length; i += 1) {
    const blob = new Blob([frameBytesList[i]], { type: 'image/png' });
    const bmp = await createImageBitmap(blob);
    bitmaps.push(bmp);
  }
  const startY = layout.pad + layout.header;
  frames.forEach((frame, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = layout.pad + col * (tileWidth + layout.gap);
    const y = startY + row * (tileHeight + layout.label + layout.gap);
    const bmp = bitmaps[i];
    ctx.drawImage(bmp, x, y, tileWidth, tileHeight);
    ctx.strokeStyle = '#5b5448';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, tileWidth - 1, tileHeight - 1);
    ctx.fillStyle = '#f3ead8';
    ctx.fillRect(x, y + tileHeight, tileWidth, layout.label);
    ctx.fillStyle = '#b85c38';
    ctx.fillRect(x, y + tileHeight, 5, layout.label);
    ctx.fillStyle = '#1c1e20';
    ctx.font = '700 13px "Space Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.fillText(`SRC ${frame.label}`, x + 12, y + tileHeight + layout.label / 2 + 0.5);
  });
  for (const bmp of bitmaps) bmp.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Contact sheet PNG encoding failed.');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), layout };
}

function manifestForItem(item, recipe, plan, sourceInfo, outputs, stats) {
  const segments = outputs.filter((o) => o.role === 'segment').map((o) => ({ index: o.segmentIndex, name: o.downloadName, bytes: o.size, sha256: o.sha256, durationSec: o.durationSec, sourceStartSec: o.sourceStartSec, sourceEndSec: o.sourceEndSec }));
  const contact = outputs.find((o) => o.role === 'contactSheet');
  return {
    schema: MANIFEST_SCHEMA,
    engineVersion: ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    source: {
      name: item.name,
      sizeBytes: item.size,
      sha256: item.sourceSha256,
      container: sourceInfo.container,
      durationSec: sourceInfo.durationSec != null ? Number(sourceInfo.durationSec.toFixed(3)) : null,
      video: sourceInfo.video,
      audio: sourceInfo.audio,
      inspection: 'Local FFprobe (+ browser media element when preview supported)',
    },
    recipe: { id: recipe.id, name: recipe.name, version: recipe.version, operations: recipe.operations.filter((o) => o.enabled).map((o) => ({ type: o.type, params: o.params })), summary: recipeSummary(recipe) },
    timeline: {
      trimStartSec: plan.trim.startSec,
      trimEndSec: plan.trim.endSec,
      sourceDurationSec: sourceInfo.durationSec,
      outputDurationSec: plan.outputDurationSec,
      sourceRelativeTimestampsPreserved: true,
      note: 'Segment and contact-sheet timestamps are source-relative; output times start after trim.',
    },
    settings: plan.settings,
    outputs: outputs.map((o) => ({
      role: o.role,
      name: o.downloadName,
      mime: o.mime,
      sizeBytes: o.size,
      sha256: o.sha256,
      durationSec: o.durationSec ?? null,
      width: o.width ?? null,
      height: o.height ?? null,
      fps: o.fps ?? null,
      codec: o.probe || null,
      sourceStartSec: o.sourceStartSec ?? null,
      sourceEndSec: o.sourceEndSec ?? null,
      verification: o.verification,
      ...(o.segmentIndex ? { segmentIndex: o.segmentIndex } : {}),
    })),
    segments,
    contactSheet: contact ? { columns: plan.contactSheet.expected.columns, tileWidth: plan.contactSheet.expected.tileWidth, tileHeight: plan.contactSheet.expected.tileHeight, frames: contact.frames, sourceRelative: true } : null,
    thumbnail: outputs.find((o) => o.role === 'thumbnail') ? { sourceTimeSec: outputs.find((o) => o.role === 'thumbnail').sourceTimeSec } : null,
    processing: { wallMs: Number(stats.totalMs.toFixed(2)), commandMs: Number(stats.commandMs.toFixed(2)), workerInitMs: stats.workerInitMs, commands: stats.commands, primaryThroughputX: stats.throughputX },
    network: { mediaEgressBytes: 0, note: 'All processing and verification ran locally; no media bytes were uploaded.' },
    warnings: plan.warnings,
  };
}

async function processItem(item, recipe, { index, total, progressBase, progressSpan }) {
  const engine = state.engine;
  if (!engine || !state.engineReady) throw new Error('Media engine is not loaded.');
  const start = performance.now();
  let commandMs = 0;
  let commandsRun = 0;
  item.status = 'processing';
  item.stage = 'Preparing local workspace';
  item.error = '';
  item.outputs = [];
  item.manifest = null;
  item.manifestBytes = null;
  item.stage = 'Preparing input';
  const sourceFile = `work-${item.id}.${item.ext}`;
  const stageTick = (label) => {
    item.stage = label;
    if ($('mf-run-status')) $('mf-run-status').textContent = `${item.name}: ${label} (${index + 1}/${total})`;
    renderResults();
    renderQueue();
  };
  async function runCommand(args, label, progressIncrement) {
    if (state.cancelRequested) throw new Error('Cancelled by user');
    updateProgress(progressBase + progressIncrement, progressBase + progressSpan, `${item.name}: ${label}`);
    stageTick(label);
    const t0 = performance.now();
    try {
      const res = await engine.exec(args, { timeoutMs: LIMITS.maxCommandTimeoutMs });
      commandMs += performance.now() - t0;
      commandsRun += 1;
      return res;
    } catch (err) {
      commandMs += performance.now() - t0;
      if (state.cancelRequested) throw new Error('Cancelled by user');
      throw err;
    }
  }
  try {
    item.sourceSha256 = await sha256Hex(item.bytes);
    await engine.writeFile(sourceFile, item.bytes);
    stageTick('Probing source with local FFprobe');
    const probeStart = performance.now();
    const rawProbe = await engine.probe(sourceFile);
    const probeMs = performance.now() - probeStart;
    const sourceInfo = normalizeProbe(rawProbe, item.size);
    item.probe = rawProbe;
    item.probeInfo = sourceInfo;
    item.probeError = '';
    if (!sourceInfo.durationSec) throw new Error('Source duration could not be read; the file may be malformed.');
    if (!sourceInfo.hasVideo && !sourceInfo.hasAudio) throw new Error('Source has no video or audio streams.');
    const sourceMeta = {
      durationSec: sourceInfo.durationSec,
      hasVideo: sourceInfo.hasVideo,
      hasAudio: sourceInfo.hasAudio,
      width: sourceInfo.video?.width || item.basic?.width || null,
      height: sourceInfo.video?.height || item.basic?.height || null,
      fps: sourceInfo.video?.fps || null,
    };
    const compiled = compileMediaPlan(recipe, sourceMeta, { inputFile: sourceFile, inputExt: item.ext });
    if (!compiled.ok) throw new Error(compiled.errors.join(' '));
    const plan = compiled.plan;
    const totalSteps = 1 + (plan.sidecarAudio ? 1 : 0) + (plan.segments ? 1 : 0) + (plan.thumbnail ? 1 : 0) + (plan.contactSheet ? plan.contactSheet.frames.length + 1 : 0) + 1;
    let step = 0;
    const stepInc = () => { step += 1; updateProgress(progressBase + stepInc, progressBase + progressSpan, `${item.name}: ${item.stage}`); };
    // The line above intentionally captures progress per stage below.
    const outputs = [];
    let primaryProbeInfo = null;
    let segmentRecords = [];
    let framePngs = [];
    try {
      // Primary output
      await runCommand(plan.primary.args, `Encoding ${plan.primary.downloadName}`, 0);
      step += 1; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: primary encode done`);
      const primaryProbe = await engine.probe(plan.primary.file);
      const primaryVer = await verifyProbeOutput(primaryProbe, plan.primary.expected, 'primary output');
      const primaryBytes = await engine.readFile(plan.primary.file);
      await engine.deleteFile(plan.primary.file);
      if (!primaryVer.ok) throw new Error(`Primary output failed independent verification: ${primaryVer.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; ')}`);
      const primaryOut = itemOutputRecord('primary', plan.primary.file, plan.primary.downloadName, plan.primary.mime, primaryBytes, {
        durationSec: primaryVer.info.durationSec != null ? Number(primaryVer.info.durationSec.toFixed(3)) : null,
        sourceStartSec: plan.primary.sourceStartSec,
        sourceEndSec: plan.primary.sourceEndSec,
      });
      primaryOut.sha256 = await sha256Hex(primaryBytes);
      applyVerifiedProbe(primaryOut, primaryVer, primaryVer.info);
      primaryProbeInfo = primaryVer.info;
      outputs.push(primaryOut);
      // Sidecar audio
      if (plan.sidecarAudio) {
        await runCommand(plan.sidecarAudio.args, `Extracting ${plan.sidecarAudio.downloadName}`, 1);
        step += 1; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: audio sidecar done`);
        const aProbe = await engine.probe(plan.sidecarAudio.file);
        const aVer = await verifyProbeOutput(aProbe, plan.sidecarAudio.expected, 'audio sidecar');
        const aBytes = await engine.readFile(plan.sidecarAudio.file);
        await engine.deleteFile(plan.sidecarAudio.file);
        if (!aVer.ok) throw new Error(`Audio sidecar failed independent verification: ${aVer.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; ')}`);
        const aOut = itemOutputRecord('audio', plan.sidecarAudio.file, plan.sidecarAudio.downloadName, plan.sidecarAudio.mime, aBytes, { durationSec: aVer.info.durationSec != null ? Number(aVer.info.durationSec.toFixed(3)) : null, sourceStartSec: plan.sidecarAudio.sourceStartSec, sourceEndSec: plan.sidecarAudio.sourceEndSec });
        aOut.sha256 = await sha256Hex(aBytes);
        applyVerifiedProbe(aOut, aVer, aVer.info);
        outputs.push(aOut);
      }
      // Secondary artifacts need primary media file; recreate it from primary bytes into FS.
      // We already deleted primary; write it back from bytes for derived steps, then delete again.
      const needsPrimary = Boolean(plan.segments || plan.thumbnail || plan.contactSheet);
      if (needsPrimary) {
        const directPrimary = outputs[0];
        await engine.writeFile(plan.primary.file, directPrimary.bytes);
      }
      try {
        if (plan.segments) {
          await runCommand(plan.segments.args, 'Splitting timestamped segments', 0);
          step += 1; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: segments done`);
          const names = (await engine.listDir()).filter((n) => /^segment-\d{3}\.mp4$/.test(n)).sort();
          if (!names.length) throw new Error('Segment command produced no files.');
          if (names.length > LIMITS.maxSegments) throw new Error(`Segment output count ${names.length} exceeds the limit of ${LIMITS.maxSegments}.`);
          if (Math.abs(names.length - plan.segments.expectedCount) > 1) throw new Error(`Segment count ${names.length} differs from the expected ${plan.segments.expectedCount}.`);
          let cursor = plan.trim.startSec;
          let sumDur = 0;
          for (let si = 0; si < names.length; si += 1) {
            const name = names[si];
            const segProbe = await engine.probe(name);
            const segInfo = normalizeProbe(segProbe);
            const segExpected = { ...plan.segments.expected, durationSec: null };
            const segVer = await verifyProbeOutput(segProbe, segExpected, `segment ${si + 1}`);
            if (!segVer.ok) throw new Error(`Segment ${si + 1} failed verification: ${segVer.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; ')}`);
            if (!(segInfo.durationSec > 0)) throw new Error(`Segment ${si + 1} has invalid duration.`);
            if (segInfo.durationSec > plan.segments.segmentSec + 0.75) throw new Error(`Segment ${si + 1} is ${segInfo.durationSec.toFixed(2)} s, longer than configured ${plan.segments.segmentSec} s plus keyframe tolerance.`);
            const segBytes = await engine.readFile(name);
            await engine.deleteFile(name);
            const segOut = itemOutputRecord('segment', name, `part-${String(si + 1).padStart(3, '0')}.mp4`, plan.segments.mime, segBytes, {
              segmentIndex: si + 1,
              durationSec: Number(segInfo.durationSec.toFixed(3)),
              sourceStartSec: roundSeconds(cursor),
              sourceEndSec: roundSeconds(cursor + segInfo.durationSec),
            });
            segOut.sha256 = await sha256Hex(segBytes);
            applyVerifiedProbe(segOut, segVer, segInfo);
            segOut.sourceStartSec = roundSeconds(cursor);
            segOut.sourceEndSec = roundSeconds(cursor + segInfo.durationSec);
            outputs.push(segOut);
            segmentRecords.push(segOut);
            cursor += segInfo.durationSec;
            sumDur += segInfo.durationSec;
          }
          const primaryDur = primaryProbeInfo?.durationSec || plan.outputDurationSec;
          if (Math.abs(sumDur - primaryDur) > 0.9) throw new Error(`Segment duration sum ${sumDur.toFixed(2)} s differs from processed video duration ${Number(primaryDur).toFixed(2)} s.`);
          // Add verification note for timestamp sum.
          for (const segOut of segmentRecords) segOut.verification.checks.push({ name: 'segment timeline sum', ok: true, detail: `${sumDur.toFixed(3)} s across ${segmentRecords.length} parts vs primary ${Number(primaryDur).toFixed(3)} s` });
        }
        if (plan.thumbnail) {
          await runCommand(plan.thumbnail.args, 'Extracting thumbnail', 0);
          step += 1; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: thumbnail done`);
          const tBytes = await engine.readFile('thumb-0.png');
          await engine.deleteFile('thumb-0.png');
          const dims = pngDimensions(tBytes);
          const exp = plan.thumbnail.expected;
          const tOk = dims && dims.width === exp.width && dims.height === exp.height;
          if (!tOk) throw new Error(`Thumbnail PNG verification failed (got ${dims ? `${dims.width}×${dims.height}` : 'not a PNG'}, expected ${exp.width}×${exp.height}).`);
          const tOut = itemOutputRecord('thumbnail', 'thumb-0.png', plan.thumbnail.downloadName, 'image/png', tBytes, {
            width: dims.width, height: dims.height, sourceTimeSec: exp.sourceTimeSec, outputTimeSec: exp.outputTimeSec,
            verification: { ok: true, method: 'PNG signature + IHDR dimensions', checks: [{ name: 'PNG header', ok: true, detail: `${dims.width}×${dims.height}` }, { name: 'expected dimensions', ok: true, detail: `${exp.width}×${exp.height}` }] },
          });
          tOut.sha256 = await sha256Hex(tBytes);
          outputs.push(tOut);
        }
        if (plan.contactSheet) {
          const exp = plan.contactSheet.expected;
          for (const frame of plan.contactSheet.frames) {
            await runCommand(frame.args, `Extracting contact-sheet frame ${frame.index + 1}/${plan.contactSheet.frames.length}`, 0);
            const fBytes = await engine.readFile(frame.pngFile);
            await engine.deleteFile(frame.pngFile);
            const dims = pngDimensions(fBytes);
            if (!dims || dims.width !== exp.tileWidth || dims.height !== exp.tileHeight) {
              throw new Error(`Contact-sheet frame ${frame.index + 1} PNG dimensions unexpected (got ${dims ? `${dims.width}×${dims.height}` : 'invalid'}, expected ${exp.tileWidth}×${exp.tileHeight}).`);
            }
            framePngs.push(fBytes);
          }
          step += plan.contactSheet.frames.length; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: composing contact sheet`);
          const sheet = await composeContactSheet(framePngs, plan.contactSheet.frames, exp.columns, exp.tileWidth, exp.tileHeight, item.name);
          const sheetDims = pngDimensions(sheet.bytes);
          const layoutOk = sheetDims && sheetDims.width === sheet.layout.width && sheetDims.height === sheet.layout.height;
          if (!layoutOk) throw new Error('Contact sheet PNG verification failed.');
          step += 1; updateProgress(progressBase + step, progressBase + progressSpan, `${item.name}: contact sheet done`);
          const sheetOut = itemOutputRecord('contactSheet', 'contact-sheet.png', plan.contactSheet.downloadName, 'image/png', sheet.bytes, {
            width: sheetDims.width, height: sheetDims.height,
            frames: plan.contactSheet.frames.map((f) => ({ index: f.index, sourceTimeSec: f.sourceTimeSec, outputTimeSec: f.outputTimeSec, label: f.label })),
            verification: { ok: true, method: 'PNG signature + IHDR dimensions + deterministic grid layout check', checks: [{ name: 'PNG header', ok: true, detail: `${sheetDims.width}×${sheetDims.height}` }, { name: 'grid layout', ok: true, detail: `${plan.contactSheet.frames.length} frames · ${exp.columns} columns · source-relative labels` }] },
          });
          sheetOut.sha256 = await sha256Hex(sheet.bytes);
          outputs.push(sheetOut);
        }
      } finally {
        if (needsPrimary) { try { await engine.deleteFile(plan.primary.file); } catch { /* ignore */ } }
      }
      // Manifest file (computed after outputs)
      const totalMs = performance.now() - start;
      const primaryOutForSize = outputs.find((o) => o.role === 'primary');
      const throughputX = primaryOutForSize?.durationSec && commandMs > 0 ? Number((primaryOutForSize.durationSec / (commandMs / 1000)).toFixed(2)) : null;
      const stats = {
        totalMs, commandMs, commands: commandsRun, probeMs: Number(probeMs.toFixed(2)),
        workerInitMs: state.engineInfo?.initMs ?? null,
        throughputX,
        sourceBytes: item.size,
        outputBytes: outputs.reduce((a, o) => a + o.size, 0),
        sourceDurationSec: Number(sourceInfo.durationSec.toFixed(3)),
        outputDurationSec: plan.outputDurationSec,
      };
      const manifest = manifestForItem(item, recipe, plan, sourceInfo, outputs, stats);
      const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n');
      const manifestSha = await sha256Hex(manifestBytes);
      item.manifest = manifest;
      item.manifestBytes = manifestBytes;
      item.manifestSha256 = manifestSha;
      item.outputs = outputs;
      item.stats = stats;
      item.status = 'done';
      item.stage = 'verified';
      updateProgress(progressBase + progressSpan, progressBase + progressSpan, `${item.name}: done`);
      stepTickDone: void step; void totalSteps; void stepInc;
    } finally {
      try { await engine.deleteFile(sourceFile); } catch { /* ignore */ }
      if (plan?.primary?.file) { try { await engine.deleteFile(plan.primary.file); } catch { /* ignore */ } }
    }
    return item;
  } catch (err) {
    try { await engine.deleteFile(sourceFile); } catch { /* ignore */ }
    try { await engine.deleteFile(`work-${item.id}.${item.ext}`); } catch { /* ignore */ }
    if (item.status !== 'done') {
      if (state.cancelRequested || (err instanceof Error && /cancelled/i.test(err.message))) {
        item.status = 'cancelled';
        item.error = 'Cancelled by user; local media worker terminated. Retry to process this file again.';
      } else {
        item.status = 'error';
        item.error = err instanceof Error ? err.message : String(err);
      }
      item.stage = item.status;
      item.stats = { totalMs: performance.now() - start, commandMs, commands: commandsRun, workerInitMs: state.engineInfo?.initMs ?? null, sourceBytes: item.size, outputBytes: item.outputs.reduce((a, o) => a + o.size, 0) };
    }
    throw err;
  }
}

async function processItems(ids) {
  if (state.recipeRunning || state.combineBusy) return;
  readRecipeFromDom();
  const parsed = parseRecipe(state.recipe);
  if (!parsed.ok) { setStatus($('mf-recipe-status'), `Recipe invalid: ${parsed.errors[0]}`, 'error'); setStatus($('mf-run-status'), 'Fix the recipe errors before processing.', 'error'); return; }
  state.parsedRecipe = parsed.recipe;
  const targets = ids.map(itemById).filter(Boolean);
  if (!targets.length) { setStatus($('mf-run-status'), 'Select a queued file first (or load the demo batch).', 'error'); return; }
  state.recipeRunning = true;
  state.cancelRequested = false;
  setStatus($('mf-run-badge'), 'running', 'is-warn');
  renderRunAvailability();
  renderQueue();
  const perItemSteps = 9;
  updateProgress(0, targets.length * perItemSteps, 'engine initialization');
  try {
    await ensureEngine((phase) => setStatus($('mf-run-status'), phase, ''));
    let completed = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const item = targets[i];
      if (state.cancelRequested) break;
      updateProgress(i * perItemSteps, targets.length * perItemSteps, `${item.name}: starting`);
      try {
        await processItem(item, parsed.recipe, { index: i, total: targets.length, progressBase: i * perItemSteps, progressSpan: perItemSteps });
        completed += 1;
      } catch (err) {
        const cancelled = state.cancelRequested || (err instanceof Error && /cancelled/i.test(err.message));
        if (cancelled) {
          if (item.status !== 'cancelled') { item.status = 'cancelled'; item.error = 'Cancelled by user.'; }
          break;
        }
        // Item-level error already stored; continue with remaining batch items.
      }
      renderAll();
    }
    if (state.cancelRequested) {
      await terminateEngine('cancelled');
      setEngineStatus('Media worker terminated by cancellation. The next inspection/processing run reloads the engine from same-origin cache or network, verifies it again and starts fresh.', 'warn');
      setStatus($('mf-run-status'), 'Processing cancelled. The local worker was terminated; completed outputs from earlier files remain available, and cancelled/failed files can be retried.', 'warn');
    } else {
      const doneCount = targets.filter((t) => t.status === 'done').length;
      const failedCount = targets.filter((t) => t.status === 'error').length;
      const skippedCount = targets.filter((t) => t.status !== 'done' && t.status !== 'error' && t.status !== 'cancelled').length;
      setStatus($('mf-run-status'), `Batch finished: ${doneCount}/${targets.length} processed${failedCount ? `, ${failedCount} failed` : ''}${skippedCount ? `, ${skippedCount} cancelled` : ''}. Outputs were independently probed/verified; media egress 0 B. Review failed items and retry after fixing the recipe.`, failedCount ? 'warn' : 'ok');
    }
  } catch (err) {
    setStatus($('mf-run-status'), `Processing stopped: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    state.recipeRunning = false;
    state.cancelRequested = false;
    setStatus($('mf-run-badge'), 'idle', '');
    renderAll();
  }
}

async function cancelProcessing() {
  if (!state.recipeRunning && !state.combineBusy) return;
  state.cancelRequested = true;
  setStatus($('mf-run-status'), 'Cancelling: terminating the local media worker…', 'warn');
  setStatus($('mf-combine-status'), 'Cancelling: terminating the local media worker…', 'warn');
  try { await state.engine?.close(); } catch { /* ignore */ }
  state.engine = null;
  state.engineReady = false;
  state.engineInfo = null;
  state.engineInitPromise = null;
  state.combineBusy = false;
  setEngineBadge('lazy · cancelled', 'is-warn');
  renderEnginePanel();
  renderRunAvailability();
}

/* ---------------- Results, downloads, ZIP ---------------- */

function renderRunAvailability() {
  const hasItems = state.items.length > 0;
  const selected = Boolean(state.selectedId);
  const blocked = state.recipeRunning || state.combineBusy;
  $('btn-process-selected').disabled = blocked || !state.recipeValid || !selected;
  $('btn-process-all').disabled = blocked || !state.recipeValid || !hasItems;
  $('btn-retry-failed').disabled = blocked || !state.items.some((i) => ['error', 'cancelled'].includes(i.status));
  $('btn-cancel').disabled = !(state.recipeRunning || state.combineBusy);
  const anyOutput = state.items.some((i) => i.status === 'done' && i.outputs.length) || state.combined.length > 0;
  $('btn-download-zip').disabled = !anyOutput || blocked;
  $('btn-export-recipe').disabled = !state.recipeValid;
  $('btn-save-recipe').disabled = !state.recipeValid;
  $('btn-inspect-selected').disabled = !selected || state.engineReady || Boolean(state.engineInitPromise);
  document.querySelectorAll('[data-item-remove]').forEach((b) => { b.disabled = blocked; });
  $('btn-clear-desk').disabled = blocked;
  if ($('mf-engine-status')) { /* status handled elsewhere */ }
}

function renderResults() {
  const el = $('mf-results');
  const items = state.items.filter((i) => i.status !== 'ready' || i.outputs.length || i.manifest);
  const hasAny = items.length || state.combined.length;
  if (!hasAny) {
    el.innerHTML = '<p class="mf-empty">No outputs yet. Run a recipe to see per-file verification, sizes, durations, segments, audio sidecar, contact sheet and manifest downloads.</p>';
    return;
  }
  const cards = [];
  for (const item of state.items) {
    if (!['processing', 'done', 'error', 'cancelled'].includes(item.status) && !item.outputs.length) continue;
    const badgeCls = item.status === 'done' ? 'is-ok' : item.status === 'processing' ? 'is-warn' : 'is-error';
    const stats = item.stats;
    let html = `<article class="mf-result-card" data-result-item="${esc(item.id)}">
      <div class="mf-result-head"><span class="mf-result-title">${esc(item.name)}</span><span class="mf-badge mono ${badgeCls}">${esc(item.status)}</span>${item.status === 'done' && item.outputs.every((o) => o.verification?.ok) ? '<span class="mf-badge mono is-ok">verified independently</span>' : ''}</div>`;
    if (item.status === 'processing') html += `<p class="mf-status is-warn">${esc(item.stage || 'Processing locally…')}</p>`;
    if (item.error) html += `<p class="mf-status is-error">${esc(item.error)}</p>`;
    if (stats) {
      const primary = item.outputs.find((o) => o.role === 'primary');
      const change = primary ? ((primary.size - item.size) / item.size) * 100 : null;
      html += `<div class="mf-metric-grid">
        <div><span class="mf-metric-val">${esc(fmtBytes(item.size))}</span><span class="mf-metric-label">source size</span></div>
        <div><span class="mf-metric-val">${primary ? esc(fmtBytes(primary.size)) : '—'}</span><span class="mf-metric-label">primary output</span></div>
        <div><span class="mf-metric-val">${change != null ? esc(fmtPct(change)) : '—'}</span><span class="mf-metric-label">primary size change</span></div>
        <div><span class="mf-metric-val">${esc(fmtMs(stats.totalMs))}</span><span class="mf-metric-label">wall processing</span></div>
        <div><span class="mf-metric-val">${stats.throughputX ? esc(`${stats.throughputX.toFixed(2)}×`) : '—'}</span><span class="mf-metric-label">encode speed vs realtime</span></div>
      </div>`;
    }
    if (item.outputs.length) {
      html += '<div class="mf-output-list">';
      for (const out of item.outputs) {
        const dims = out.width && out.height ? `${out.width}×${out.height} · ` : '';
        const dur = out.durationSec != null ? `${fmtSec(out.durationSec)} · ` : '';
        const times = out.sourceStartSec != null && out.sourceEndSec != null ? `source ${out.sourceStartSec.toFixed(2)}–${out.sourceEndSec.toFixed(2)} s · ` : (out.sourceTimeSec != null ? `source @ ${out.sourceTimeSec.toFixed(2)} s · ` : '');
        const checks = out.verification?.checks?.length ? out.verification.checks.map((c) => `<span class="mf-card-note">${c.ok ? '✓' : '✗'} ${esc(c.name)}${c.detail ? `: ${esc(c.detail)}` : ''}</span>`).join('') : '';
        html += `<div class="mf-output-row">
          <div class="mf-output-top"><strong>${esc(outputRoleLabel(out.role))}</strong><span class="mf-output-name">${esc(itemOutputName(item, out.downloadName))}</span>${out.verification?.ok ? '<span class="mf-badge mono is-ok">verified</span>' : ''}</div>
          <div class="mf-queue-meta mono">${esc(dims + dur + times)}${esc(fmtBytes(out.size))} · sha256 ${esc((out.sha256 || '').slice(0, 16))}…</div>
          ${out.frames?.length ? `<div class="mf-queue-meta mono">frames: ${out.frames.map((f) => `${f.label} (src ${f.sourceTimeSec.toFixed(1)}s)`).join(' · ')}</div>` : ''}
          <div class="mf-output-actions"><button type="button" class="mf-btn mf-btn-small" data-download-item="${esc(item.id)}" data-download-file="${esc(out.file)}">Download</button></div>
          <details class="mf-details"><summary>Verification checks (${out.verification?.checks?.length || 0})</summary>${checks}<p class="mf-card-note">${esc(out.verification?.method || '')}</p></details>
        </div>`;
      }
      html += '</div>';
    }
    if (item.manifestBytes) {
      html += `<div class="mf-output-actions"><button type="button" class="mf-btn mf-btn-small" data-download-item="${esc(item.id)}" data-download-manifest="1">Download manifest JSON (${fmtBytes(item.manifestBytes.byteLength)})</button></div>`;
      html += `<p class="mf-card-note">Manifest preserves source-relative timestamps for segments/contact sheet, source/output hashes, recipe and verification metadata.</p>`;
    }
    if (['error', 'cancelled', 'done'].includes(item.status)) {
      html += `<div class="mf-output-actions"><button type="button" class="mf-btn mf-btn-small" data-retry-item="${esc(item.id)}" ${state.recipeRunning ? 'disabled' : ''}>${item.status === 'done' ? 'Process again' : 'Retry file'}</button></div>`;
    }
    html += '</article>';
    cards.push(html);
  }
  for (const combined of state.combined) {
    cards.push(`<article class="mf-result-card">
      <div class="mf-result-head"><span class="mf-result-title">Combined: ${esc(combined.name)}</span><span class="mf-badge mono is-ok">verified combined</span></div>
      <div class="mf-metric-grid">
        <div><span class="mf-metric-val">${esc(fmtBytes(combined.size))}</span><span class="mf-metric-label">output size</span></div>
        <div><span class="mf-metric-val">${esc(fmtSec(combined.durationSec))}</span><span class="mf-metric-label">duration</span></div>
        <div><span class="mf-metric-val">${esc(`${combined.width}×${combined.height}`)}</span><span class="mf-metric-label">dimensions</span></div>
        <div><span class="mf-metric-val">${esc(fmtMs(combined.elapsedMs))}</span><span class="mf-metric-label">processing</span></div>
      </div>
      <p class="mf-card-note">Combined ${combined.sources.length} clips (${combined.sources.map((s) => esc(s.name)).join(' + ')}) · ${esc(combined.format.toUpperCase())} · audio ${combined.hasAudio ? 'included' : 'none'} · sha256 ${esc(combined.sha256.slice(0, 16))}…</p>
      <div class="mf-output-actions"><button type="button" class="mf-btn mf-btn-small" data-download-combined="${esc(combined.id)}">Download combined file</button></div>
      <details class="mf-details"><summary>Verification checks</summary>${combined.verification.checks.map((c) => `<span class="mf-card-note">${c.ok ? '✓' : '✗'} ${esc(c.name)}: ${esc(c.detail)}</span>`).join('')}</details>
    </article>`);
  }
  el.innerHTML = cards.join('');
  $('mf-download-note').textContent = state.items.some((i) => i.status === 'done' && i.outputs.length) || state.combined.length
    ? 'ZIP download includes outputs, per-file manifests and batch manifest; untouched originals are included when the checkbox is enabled.'
    : 'ZIP download becomes available after at least one file finishes. Originals are never modified.';
}

function downloadOutput(itemId, outputFile, manifest = false) {
  const item = itemById(itemId);
  if (!item) return;
  if (manifest) {
    if (!item.manifestBytes) return;
    downloadBlob(new Blob([item.manifestBytes], { type: 'application/json' }), `${baseName(item.name)}-manifest.json`);
    setStatus($('mf-run-status'), `Downloaded manifest for ${item.name}.`, 'ok');
    return;
  }
  const out = item.outputs.find((o) => o.file === outputFile);
  if (!out) return;
  downloadBlob(new Blob([out.bytes], { type: out.mime }), itemOutputName(item, out.downloadName));
  setStatus($('mf-run-status'), `Downloaded ${itemOutputName(item, out.downloadName)} (${fmtBytes(out.size)}). Original source file untouched.`, 'ok');
}

function downloadCombined(id) {
  const c = state.combined.find((x) => x.id === id);
  if (!c) return;
  downloadBlob(new Blob([c.bytes], { type: c.mime }), c.name);
  setStatus($('mf-combine-status'), `Downloaded combined output ${c.name} (${fmtBytes(c.size)}).`, 'ok');
}

function buildBatchManifest() {
  return {
    schema: MANIFEST_SCHEMA,
    engineVersion: ENGINE_VERSION,
    generatedAt: new Date().toISOString(),
    recipe: state.parsedRecipe,
    items: state.items.filter((i) => i.status === 'done').map((i) => ({
      id: i.id, name: i.name, sourceSizeBytes: i.size, sourceSha256: i.sourceSha256, status: i.status,
      outputs: i.outputs.map((o) => ({ role: o.role, name: o.downloadName, sizeBytes: o.size, sha256: o.sha256, durationSec: o.durationSec ?? null, sourceStartSec: o.sourceStartSec ?? null, sourceEndSec: o.sourceEndSec ?? null, verificationOk: o.verification?.ok })),
      segments: i.manifest?.segments || [], contactSheet: i.manifest?.contactSheet || null,
    })),
    combined: state.combined.map((c) => ({ id: c.id, name: c.name, sizeBytes: c.size, sha256: c.sha256, durationSec: c.durationSec, width: c.width, height: c.height, sources: c.sources.map((s) => s.name), verificationOk: c.verification.ok })),
    network: { mediaEgressBytes: 0, note: 'Processing and verification ran locally in the browser; ZIP generation is local.' },
  };
}

async function downloadZip() {
  const doneItems = state.items.filter((i) => i.status === 'done' && i.outputs.length);
  if (!doneItems.length && !state.combined.length) return;
  const includeOriginals = Boolean($('mf-include-originals')?.checked);
  const estimated = doneItems.reduce((a, i) => a + i.size + i.outputs.reduce((b, o) => b + o.size, 0) + (i.manifestBytes?.byteLength || 0) + (includeOriginals ? i.size : 0), 0) + state.combined.reduce((a, c) => a + c.size, 0);
  if (estimated > 320 * 1024 * 1024) {
    setStatus($('mf-run-status'), `ZIP would be about ${fmtBytes(estimated)} and may exceed browser memory. Uncheck “Include untouched originals in ZIP” or process fewer files.`, 'error');
    return;
  }
  const entries = [];
  const usedFolders = new Set();
  const folderFor = (name) => {
    let base = baseName(name);
    let folder = base;
    let n = 2;
    while (usedFolders.has(folder)) { folder = `${base}-${n++}`; }
    usedFolders.add(folder);
    return folder;
  };
  for (const item of doneItems) {
    const folder = folderFor(item.name);
    for (const out of item.outputs) entries.push({ name: `${folder}/outputs/${zipSafeName(out.downloadName)}`, data: out.bytes });
    if (item.manifestBytes) entries.push({ name: `${folder}/manifest.json`, data: item.manifestBytes });
    if (includeOriginals) entries.push({ name: `originals/${folder}/${zipSafeName(item.name)}`, data: item.bytes });
  }
  for (const c of state.combined) entries.push({ name: `combined/${zipSafeName(c.name)}`, data: c.bytes });
  entries.push({ name: 'batch-manifest.json', data: new TextEncoder().encode(JSON.stringify(buildBatchManifest(), null, 2) + '\n') });
  if (!entries.some((e) => e.name === 'README.txt')) {
    entries.push({ name: 'README.txt', data: new TextEncoder().encode('Media Foundry export\nGenerated locally in the browser.\nOriginals are unchanged. See manifest files for source-relative timestamps, hashes and verification checks.\nNo media was uploaded.\n') });
  }
  try {
    const zip = createZip(entries);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadBlob(new Blob([zip], { type: 'application/zip' }), `media-foundry-batch-${stamp}.zip`);
    setStatus($('mf-run-status'), `ZIP ready: ${entries.length} files (${fmtBytes(zip.byteLength)}) including outputs, manifests${includeOriginals ? ', untouched originals' : ''}${state.combined.length ? ' and combined clips' : ''}.`, 'ok');
  } catch (err) {
    setStatus($('mf-run-status'), `ZIP build failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- Combine compatible clips ---------------- */

function renderCombineList() {
  const el = $('mf-combine-list');
  if (!el) return;
  const candidates = state.items.filter((i) => (i.probeInfo ? i.probeInfo.hasVideo : i.kindGuess === 'video'));
  if (!candidates.length) {
    el.innerHTML = '<p class="mf-empty">No video clips loaded. Add two or more clips with video to enable combining.</p>';
  } else {
    el.innerHTML = candidates.map((item) => `<label class="mf-combine-item" for="mf-combine-${esc(item.id)}"><input type="checkbox" id="mf-combine-${esc(item.id)}" data-combine-item="${esc(item.id)}" ${item._combine ? 'checked' : ''} /><span><strong>${esc(item.name)}</strong> · ${esc(fmtBytes(item.size))}${item.probeInfo ? ` · ${item.probeInfo.video?.width}×${item.probeInfo.video?.height} · ${item.probeInfo.hasAudio ? 'audio' : 'no audio'}` : ' · not yet inspected'}</span></label>`).join('');
  }
  const checked = el.querySelectorAll('[data-combine-item]:checked').length;
  $('btn-combine').disabled = state.recipeRunning || state.combineBusy || checked < 2 || checked > LIMITS.maxCombineClips;
  $('mf-combine-badge').textContent = `${checked} selected`;
}
function selectedCombineItems() {
  return Array.from(document.querySelectorAll('[data-combine-item]:checked')).map((el) => itemById(el.dataset.combineItem)).filter(Boolean);
}

async function combineSelected() {
  if (state.combineBusy || state.recipeRunning) return;
  const clips = selectedCombineItems();
  if (clips.length < 2 || clips.length > LIMITS.maxCombineClips) { setStatus($('mf-combine-status'), `Select 2–${LIMITS.maxCombineClips} video clips to combine.`, 'error'); return; }
  const format = $('mf-combine-format')?.value === 'webm' ? 'webm' : 'mp4';
  state.combineBusy = true;
  state.cancelRequested = false;
  renderRunAvailability();
  renderCombineList();
  setStatus($('mf-combine-status'), `Combining ${clips.length} clips locally (${format.toUpperCase()}) — probing, re-encoding and verifying…`, '');
  const started = performance.now();
  const files = [];
  let engineUsed = null;
  try {
    await ensureEngine();
    engineUsed = state.engine;
    const probes = [];
    for (const clip of clips) {
      if (clip.probeInfo) { probes.push(clip.probeInfo); continue; }
      const name = `comb-probe-${clip.id}.${clip.ext}`;
      await engineUsed.writeFile(name, clip.bytes);
      try { const p = await engineUsed.probe(name); clip.probe = p; clip.probeInfo = normalizeProbe(p, clip.size); probes.push(clip.probeInfo); } finally { await engineUsed.deleteFile(name); }
    }
    if (probes.some((p) => !p.hasVideo)) throw new Error('Every selected clip must contain a video stream.');
    const audioFlags = probes.map((p) => p.hasAudio);
    const audio = audioFlags.every(Boolean);
    if (!audio && audioFlags.some(Boolean)) throw new Error('All selected clips must have the same audio presence (all with audio or all without).');
    const first = probes[0];
    const W = Math.max(2, Math.floor(Math.min(1280, first.video.width || 854) / 2) * 2);
    const H = Math.max(2, Math.floor(Math.min(720, first.video.height || 480) / 2) * 2);
    const FPS = 24;
    const args = ['-hide_banner', '-y'];
    for (let i = 0; i < clips.length; i += 1) {
      const fname = `comb-in-${i}.${clips[i].ext}`;
      await engineUsed.writeFile(fname, clips[i].bytes);
      files.push(fname);
      args.push('-i', fname);
    }
    const parts = [];
    for (let i = 0; i < clips.length; i += 1) {
      parts.push(`[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${FPS},format=yuv420p[v${i}]`);
      if (audio) parts.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
    const concatInputs = clips.map((_, i) => (audio ? `[v${i}][a${i}]` : `[v${i}]`)).join('');
    parts.push(`${concatInputs}concat=n=${clips.length}:v=1:a=${audio ? 1 : 0}${audio ? '[v][a]' : '[v]'}`);
    const outName = `combined.${format}`;
    args.push('-filter_complex', parts.join(';'), '-map', '[v]');
    if (audio) args.push('-map', '[a]');
    if (format === 'mp4') args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
    else args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '5', '-crf', '32', '-b:v', '0', '-pix_fmt', 'yuv420p');
    if (audio) args.push('-c:a', format === 'mp4' ? 'aac' : 'libopus', '-b:a', format === 'mp4' ? '96k' : '64k', '-ar', '48000');
    else args.push('-an');
    args.push('-map_metadata', '-1', outName);
    await engineUsed.exec(args, { timeoutMs: LIMITS.maxCommandTimeoutMs });
    const expectedDur = probes.reduce((a, p) => a + (p.durationSec || 0), 0);
    const expected = { kind: 'video', container: format, videoCodec: OUTPUT_FORMATS[format].videoCodec, audioCodec: audio ? OUTPUT_FORMATS[format].audioCodec : null, hasAudio: audio, width: W, height: H, durationSec: expectedDur, durationToleranceSec: 1.2 };
    const cProbe = await engineUsed.probe(outName);
    const cVer = await verifyProbeOutput(cProbe, expected, 'combined output');
    const cBytes = await engineUsed.readFile(outName);
    await engineUsed.deleteFile(outName);
    if (!cVer.ok) throw new Error(`Combined output failed verification: ${cVer.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; ')}`);
    const info = cVer.info;
    const seq = ++state.combineSeq;
    const ext = OUTPUT_FORMATS[format].ext;
    const entry = {
      id: `combined-${Date.now()}-${seq}`,
      name: `combined-${seq}.${ext}`,
      format,
      mime: OUTPUT_FORMATS[format].mime,
      bytes: cBytes,
      size: cBytes.byteLength,
      sha256: await sha256Hex(cBytes),
      durationSec: info.durationSec != null ? Number(info.durationSec.toFixed(3)) : null,
      width: info.video?.width || W,
      height: info.video?.height || H,
      hasAudio: info.hasAudio,
      sources: clips.map((c) => ({ name: c.name, durationSec: c.probeInfo?.durationSec ?? null })),
      elapsedMs: performance.now() - started,
      verification: { ok: cVer.ok, method: cVer.method, checks: cVer.checks },
    };
    state.combined.push(entry);
    setStatus($('mf-combine-status'), `Combined ${clips.length} clips into ${entry.name} (${fmtBytes(entry.size)}, ${fmtSec(entry.durationSec)}, ${entry.width}×${entry.height}) in ${fmtMs(entry.elapsedMs)}. Verified independently; originals untouched.`, 'ok');
  } catch (err) {
    setStatus($('mf-combine-status'), `Combine failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    if (engineUsed) { for (const f of files) { try { await engineUsed.deleteFile(f); } catch { /* ignore */ } } }
    if (state.cancelRequested) await terminateEngine('cancelled');
    state.combineBusy = false;
    state.cancelRequested = false;
    renderResults();
    renderCombineList();
    renderRunAvailability();
  }
}

/* ---------------- AI recipe drafting ---------------- */

function validateAiRecipe(raw, model) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'], recipe: null };
  if (!raw.recipe || typeof raw.recipe !== 'object' || Array.isArray(raw.recipe)) return { ok: false, errors: ['AI candidate missing recipe object.'], recipe: null };
  const r = clone(raw.recipe);
  if (!r.schema) r.schema = RECIPE_SCHEMA;
  if (!r.id) r.id = slugifyId(raw.name || r.name || 'ai-media-recipe');
  if (!r.name) r.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : 'AI media recipe';
  if (!r.description) r.description = typeof raw.description === 'string' ? raw.description.slice(0, 800) : 'AI-authored Media Foundry recipe.';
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
  const opSpecs = OPERATION_TYPES.map((type) => ({ type, label: OPERATION_DEFS[type].label, params: OPERATION_DEFS[type].defaults }));
  const templates = recipeTemplates().slice(0, 2).map((r) => ({ id: r.id, name: r.name, operations: r.operations.map((o) => `${o.type}:${JSON.stringify(o.params)}`) }));
  return [
    'You design Media Foundry (WT-009) declarative media-processing recipes. Return only JSON matching the schema; never output shell commands, FFmpeg arguments, JavaScript, code, markdown, media bytes, filenames or media metadata.',
    `Envelope: {name, description, recipe: {schema:"${RECIPE_SCHEMA}", id (lowercase letters/numbers/hyphens), name, description, version:"${RECIPE_VERSION}", operations:[{id (lowercase identifier), type, enabled:boolean, params:object}]}}. Max 12 operations.`,
    `Allowed operation types and their exact params (only these keys; all numeric ranges are validated locally): ${JSON.stringify(opSpecs)}. Container choices for format: mp4, webm, mp3, wav, ogg. Extract-audio containers: mp3, wav, ogg. For repeated operation types, the later enabled operation wins.`,
    `Preset examples (do not include filenames or media data): ${JSON.stringify(templates)}.`,
    'Keep recipes generic: no coordinates, no user media, no shell/args fields. Use trim only with explicit seconds; thumbnail/contactSheet times are relative to the trimmed result. If the user asks for something outside these operations or for a specific file, use supported operations only and explain limits in description.',
  ].join('\n');
}

async function generateAiDraft() {
  const controller = $('mf-ai-config')?.controller;
  const request = ($('mf-ai-request')?.value || '').trim();
  if (!request) { setStatus($('mf-ai-status'), 'Describe the media recipe you want drafted first.', 'error'); return; }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('mf-ai-status'), 'No session OpenRouter key configured. All media inspection, recipes, processing and replay work without AI; expand configuration to add a BYOK key.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) { setStatus($('mf-ai-status'), 'Choose a model in OpenRouter configuration first.', 'error'); return; }
  const includeRecipe = Boolean($('mf-ai-include-recipe')?.checked);
  let extra = '';
  if (includeRecipe) {
    readRecipeFromDom();
    const parsed = parseRecipe(state.recipe);
    if (!parsed.ok) { setStatus($('mf-ai-status'), 'Current recipe is invalid; fix it or uncheck “Include current recipe JSON”.', 'error'); return; }
    const summary = { operations: parsed.recipe.operations.filter((o) => o.enabled).map((o) => ({ type: o.type, params: o.params })) };
    extra = `\n\nCurrent recipe parameters (no media bytes, filenames or metadata): ${JSON.stringify(summary)}`;
  }
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, model) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('mf-ai-status'), 'Requesting declarative media recipe candidate via experimental BYOK OpenRouter (request text only; no media bytes or file metadata)…');
  try {
    const res = await controller.provider.complete({
      model, temperature: 0, maxOutputTokens: 2400, reasoningDisabled: true,
      messages: [{ role: 'system', content: aiSystemPrompt() }, { role: 'user', content: `Media recipe request: ${request}${extra}` }],
      responseSchema: makeAiRecipeJsonSchema(),
    });
    if (!res.ok) { setStatus($('mf-ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error'); return; }
    state.aiMeta = { model, usage: res.usage || null };
    const proposal = state.aiReview.propose(res.parsed || {}, { model, usage: res.usage || null });
    const output = $('mf-ai-output');
    output.hidden = false;
    const cost = res.usage ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}).` : 'Cost unavailable.';
    if (!proposal.ok) {
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul>${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="mf-card-note">${esc(cost)} Nothing was applied. Current recipe, queue and media are unchanged.</p>`;
      setStatus($('mf-ai-status'), 'AI response failed declarative recipe validation; draft rejected.', 'error');
      return;
    }
    const cand = state.aiReview.pending.value;
    output.innerHTML = `<h4>${esc(proposal.raw?.name || cand.name)}</h4><p class="mf-card-note">Recipe “${esc(cand.name)}” · ${esc(cand.description)}</p>
      <div class="mf-ai-summary mono"><span>${cand.operations.length} operations</span><span>${esc(recipeSummary(cand).operations)}</span></div>
      <details class="mf-details"><summary>Review validated candidate recipe JSON before applying</summary><pre>${esc(JSON.stringify(cand, null, 2))}</pre></details>
      <p class="mf-card-note">${esc(cost)} Candidate is validated locally but NOT applied or run. Press “Apply validated recipe” to load it into the recipe editor; then process manually. AI is never called during processing or replay, and media bytes were never sent.</p>`;
    $('btn-ai-apply').disabled = false;
    $('btn-ai-reject').disabled = false;
    setStatus($('mf-ai-status'), 'Validated AI-authored media recipe ready for review. Nothing applied or run yet.', 'ok');
  } catch (err) {
    setStatus($('mf-ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

function applyAiDraft() {
  const cand = state.aiReview.apply();
  if (!cand) return;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  state.recipe = clone(cand);
  state.parsedRecipe = clone(cand);
  state.presetId = cand.id;
  state.recipeValid = true;
  state.recipeErrors = [];
  if (![...$('mf-preset').options].some((o) => o.value === cand.id)) {
    const opt = document.createElement('option');
    opt.value = cand.id;
    opt.textContent = `${cand.name} (AI-assisted)`;
    $('mf-preset').appendChild(opt);
  }
  $('mf-preset').value = cand.id;
  $('mf-recipe-name').value = cand.name;
  renderRecipeOps();
  validateRecipeState();
  setStatus($('mf-ai-status'), `AI-authored recipe “${cand.name}” applied after explicit review and local validation. It has NOT been run; press Process selected/batch when ready.`, 'ok');
  setStatus($('mf-recipe-status'), `Loaded AI-assisted recipe “${cand.name}” (${cand.operations.length} operation(s)). Review before processing.`, 'ok');
}

function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('mf-ai-status'), 'AI draft rejected. Current recipe and media are unchanged.', '');
}

/* ---------------- Benchmark ---------------- */

function memorySnapshot() {
  const mem = typeof performance !== 'undefined' && performance.memory ? performance.memory : null;
  return {
    jsHeap: mem ? { usedJSHeapSize: mem.usedJSHeapSize, totalJSHeapSize: mem.totalJSHeapSize, jsHeapSizeLimit: mem.jsHeapSizeLimit } : null,
    exactWasmLinearMemoryBytes: null,
    note: 'FFmpeg.wasm does not expose its exact WASM linear memory to page JavaScript; JS heap is reported when the browser exposes performance.memory, otherwise unavailable. Runtime payload size and worker initialization are reported separately.',
  };
}

async function measureNativeMetadata(item) {
  const started = performance.now();
  return new Promise((resolve) => {
    const el = document.createElement(item.kindGuess === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    if (el.tagName === 'VIDEO') el.muted = true;
    let settled = false;
    const done = (res) => { if (settled) return; settled = true; clearTimeout(timer); el.removeAttribute('src'); resolve({ ...res, elapsedMs: Number((performance.now() - started).toFixed(2)) }); };
    const timer = setTimeout(() => done({ ok: false, note: 'timed out' }), 5000);
    el.onloadedmetadata = () => done({ ok: true, durationSec: Number.isFinite(el.duration) ? el.duration : null, width: el.videoWidth || null, height: el.videoHeight || null, note: 'HTMLMediaElement loadedmetadata (browser decoder)' });
    el.onerror = () => done({ ok: false, note: 'browser could not decode container/codec for preview' });
    el.src = item.objectUrl;
  });
}

async function measureNativeThumbnail(item) {
  const started = performance.now();
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.muted = true; el.preload = 'auto'; el.playsInline = true;
    let settled = false;
    const cleanup = () => { try { el.removeAttribute('src'); el.load(); } catch { /* ignore */ } };
    const done = (res) => { if (settled) return; settled = true; clearTimeout(timer); cleanup(); resolve({ ...res, elapsedMs: Number((performance.now() - started).toFixed(2)) }); };
    const timer = setTimeout(() => done({ ok: false, note: 'browser video seek/draw timed out or codec unsupported' }), 8000);
    el.onloadedmetadata = () => { try { el.currentTime = Math.min(1, Math.max(0.1, (el.duration || 2) / 2)); } catch { done({ ok: false, note: 'seek unsupported' }); } };
    el.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        const w = 480, h = Math.max(2, Math.round((el.videoHeight / Math.max(1, el.videoWidth)) * w));
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(el, 0, 0, w, h);
        canvas.toBlob((blob) => { if (blob) done({ ok: true, width: w, height: h, bytes: blob.size, note: 'HTMLVideoElement seek + Canvas drawImage + PNG encode' }); else done({ ok: false, note: 'Canvas encode failed' }); }, 'image/png');
      } catch (err) { done({ ok: false, note: `Canvas draw failed: ${err instanceof Error ? err.message : String(err)}` }); }
    };
    el.onerror = () => done({ ok: false, note: 'browser could not decode video for native thumbnail' });
    el.src = item.objectUrl;
  });
}

async function runBenchmark() {
  if (state.benchmarkRunning || state.recipeRunning || state.combineBusy) return;
  state.benchmarkRunning = true;
  renderRunAvailability();
  setStatus($('mf-benchmark-status'), 'Preparing benchmark on the first synthetic video clip (local engine + native browser APIs)…');
  try {
    if (!state.items.length) await loadDemoBatch();
    const item = state.items.find((i) => (i.probeInfo ? i.probeInfo.hasVideo : i.kindGuess === 'video'));
    if (!item) throw new Error('Load the synthetic demo batch (or a video file) before running the comparison.');
    await ensureEngine();
    const engine = state.engine;
    const nativeMeta = await measureNativeMetadata(item);
    const nativeThumb = await measureNativeThumbnail(item);
    await engine.writeFile(`bench-${item.id}.${item.ext}`, item.bytes);
    let ffprobeMs = null;
    let ffprobeOk = false;
    try {
      const t0 = performance.now();
      const p = await engine.probe(`bench-${item.id}.${item.ext}`);
      ffprobeMs = performance.now() - t0;
      ffprobeOk = Boolean(p?.format || p?.streams);
    } catch { ffprobeMs = null; }
    let ffThumb = null;
    try {
      const t0 = performance.now();
      await engine.exec(['-hide_banner', '-y', '-ss', '1', '-i', `bench-${item.id}.${item.ext}`, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=480:-2', '-update', '1', '-an', 'bench-thumb.png'], { timeoutMs: 30000 });
      const bytes = await engine.readFile('bench-thumb.png');
      await engine.deleteFile('bench-thumb.png');
      const dims = pngDimensions(bytes);
      ffThumb = { ok: Boolean(dims && dims.width === 480), elapsedMs: Number((performance.now() - t0).toFixed(2)), width: dims?.width || null, height: dims?.height || null, bytes: bytes.byteLength, note: 'FFmpeg.wasm -ss seek + decode + PNG encode (PNG output)' };
    } catch (err) {
      ffThumb = { ok: false, elapsedMs: null, note: `FFmpeg thumbnail failed: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      try { await engine.deleteFile(`bench-${item.id}.${item.ext}`); } catch { /* ignore */ }
    }
    const results = [
      { id: 'native-metadata', group: 'Metadata inspection', engine: 'Native browser HTMLMediaElement', ok: nativeMeta.ok, elapsedMs: nativeMeta.elapsedMs, note: nativeMeta.note + (nativeMeta.ok ? ` · duration ${nativeMeta.durationSec?.toFixed?.(3) ?? '?'} s${nativeMeta.width ? ` · ${nativeMeta.width}×${nativeMeta.height}` : ''}` : '') },
      { id: 'ffmpeg-probe', group: 'Metadata inspection', engine: 'FFmpeg.wasm ffprobe (isolated worker)', ok: ffprobeOk, elapsedMs: ffprobeMs != null ? Number(ffprobeMs.toFixed(2)) : null, note: 'Local FFprobe parse of container/streams/codecs/fps/channels (includes worker round-trip + in-memory file write; engine already initialized)' },
      { id: 'native-thumbnail', group: 'Thumbnail extraction', engine: 'Native HTMLVideoElement + Canvas 2D', ok: nativeThumb.ok, elapsedMs: nativeThumb.elapsedMs, note: nativeThumb.note },
      { id: 'ffmpeg-thumbnail', group: 'Thumbnail extraction', engine: 'FFmpeg.wasm frame extraction + PNG encode', ok: Boolean(ffThumb?.ok), elapsedMs: ffThumb?.elapsedMs ?? null, note: ffThumb?.note || 'not run' },
    ];
    const memory = memorySnapshot();
    state.benchmark = {
      schema: 'wasmtastic.mediafoundry-benchmark/v0.1',
      engineVersion: ENGINE_VERSION,
      generatedAt: new Date().toISOString(),
      source: { name: item.name, sizeBytes: item.size, durationSec: item.probeInfo?.durationSec ?? null },
      engine: { name: 'FFmpeg.wasm @ffmpeg/core 0.13.0 single-thread', ffmpegVersion: state.engineManifest?.engine?.ffmpegVersion || '9.0.2', init: state.engineInfo ? { initMs: state.engineInfo.initMs, fetchMs: state.engineInfo.fetchMs, decompressMs: state.engineInfo.decompressMs, instantiateMs: state.engineInfo.instantiateMs, wasmGzBytes: state.engineInfo.wasmGzBytes, wasmDecodedBytes: state.engineInfo.wasmDecodedBytes, verifiedDecodedSha256: state.engineInfo.verifiedDecodedSha256 } : null },
      results,
      memory,
      caveat: 'Native browser measurements use the browser media decoder/Canvas for preview/thumbnail and depend on browser codec support; FFmpeg measurements run in single-thread WASM inside a worker and perform broader, codec-independent container parsing/encoding. They are not equivalent workloads and are not transcode benchmarks — actual transcode duration/throughput appears in each processed file result.',
      network: { mediaEgressBytes: 0, externalRequests: 0 },
    };
    $('btn-export-benchmark').disabled = false;
    renderBenchmark();
    setStatus($('mf-benchmark-status'), `Comparison complete: native metadata ${fmtMs(nativeMeta.elapsedMs)} vs FFmpeg probe ${fmtMs(ffprobeMs)}; native thumbnail ${fmtMs(nativeThumb.elapsedMs)} vs FFmpeg ${fmtMs(ffThumb?.elapsedMs)}. Engine init ${fmtMs(state.engineInfo?.initMs)} measured separately; see caveat in results.`, 'ok');
  } catch (err) {
    setStatus($('mf-benchmark-status'), `Comparison failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    state.benchmarkRunning = false;
    renderRunAvailability();
  }
}

function renderBenchmark() {
  const b = state.benchmark;
  const summary = $('mf-benchmark-summary');
  const table = $('mf-benchmark-table');
  if (!b) { summary.innerHTML = ''; table.innerHTML = '<tr><td colspan="3">No comparison yet.</td></tr>'; return; }
  summary.innerHTML = `<div class="mf-metric-grid">
    <div><span class="mf-metric-val">${esc(fmtMs(b.engine.init?.initMs))}</span><span class="mf-metric-label">engine init (once)</span></div>
    <div><span class="mf-metric-val">${esc(fmtBytes(b.engine.init?.wasmGzBytes || 0))}</span><span class="mf-metric-label">archive transfer</span></div>
    <div><span class="mf-metric-val">${esc(fmtBytes(b.engine.init?.wasmDecodedBytes || 0))}</span><span class="mf-metric-label">decoded WASM</span></div>
    <div><span class="mf-metric-val">${esc(fmtMs(b.results.find((r) => r.id === 'ffmpeg-probe')?.elapsedMs))}</span><span class="mf-metric-label">FFmpeg metadata</span></div>
    <div><span class="mf-metric-val">${esc(fmtMs(b.results.find((r) => r.id === 'ffmpeg-thumbnail')?.elapsedMs))}</span><span class="mf-metric-label">FFmpeg thumbnail</span></div>
    <div><span class="mf-metric-val">${esc(b.memory.jsHeap ? fmtBytes(b.memory.jsHeap.usedJSHeapSize) : 'unavailable')}</span><span class="mf-metric-label">JS heap (if exposed)</span></div>
  </div><p class="mf-card-note">${esc(b.caveat)}</p><p class="mf-card-note">Memory: ${esc(b.memory.note)}</p>`;
  table.innerHTML = b.results.map((r) => `<tr><td><strong>${esc(r.group)}</strong><br /><span class="mf-queue-meta">${esc(r.engine)}</span></td><td class="mono">${r.ok ? esc(fmtMs(r.elapsedMs)) : 'unavailable'}</td><td>${esc(r.note)}</td></tr>`).join('');
}

/* ---------------- Render all & events ---------------- */

function renderAll() {
  renderQueue();
  renderInspector();
  renderResults();
  renderRunAvailability();
  renderEnginePanel();
  renderCombineList();
  renderBenchmark();
  $('mf-queue-count').textContent = `${state.items.length} file${state.items.length === 1 ? '' : 's'}`;
  $('stamp-queue').textContent = `${state.items.length} / ${LIMITS.maxFiles} files`;
}

function wireDropZone() {
  const zone = $('mf-drop-zone');
  if (!zone) return;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  zone.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); state.dragDepth += 1; zone.classList.add('is-over'); });
  zone.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  zone.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; e.preventDefault(); state.dragDepth = Math.max(0, state.dragDepth - 1); if (!state.dragDepth) zone.classList.remove('is-over'); });
  zone.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); state.dragDepth = 0; zone.classList.remove('is-over');
    if (state.recipeRunning || state.combineBusy) { setStatus($('mf-desk-status'), 'Cancel the active run before adding files.', 'error'); return; }
    const entries = [];
    const preRejected = [];
    for (const f of Array.from(e.dataTransfer.files || [])) {
      if (f.size > LIMITS.maxFileBytes) { preRejected.push(`${f.name}: ${fmtBytes(f.size)} exceeds the ${fmtBytes(LIMITS.maxFileBytes)} per-file limit`); continue; }
      entries.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    if (entries.length) await addFilesFromEntries(entries, 'local', preRejected);
    else if (preRejected.length) setStatus($('mf-desk-status'), `No files added. ${preRejected.slice(0, 4).join(' · ')}`, 'error');
  });
}

function wireEvents() {
  $('btn-load-demo')?.addEventListener('click', () => { if (!state.recipeRunning && !state.combineBusy) loadDemoBatch(); });
  $('mf-file-upload')?.addEventListener('change', (e) => { handleFileInput(e).catch((err) => setStatus($('mf-desk-status'), `File intake failed: ${err instanceof Error ? err.message : String(err)}`, 'error')); });
  $('btn-clear-desk')?.addEventListener('click', () => { clearDesk(); });
  $('btn-inspect-selected')?.addEventListener('click', async () => {
    const item = selectedItem();
    if (!item) return;
    setStatus($('mf-inspector-note'), 'Loading local engine and probing selected file…');
    try {
      await ensureEngine();
      await probeItemWithEngine(item);
      renderAll();
    } catch (err) {
      setStatus($('mf-inspector-note'), `Detailed inspection failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  });
  $('mf-queue')?.addEventListener('click', async (e) => {
    const remove = e.target.closest('[data-item-remove]');
    if (remove) { e.stopPropagation(); removeItem(remove.dataset.itemRemove); return; }
    const card = e.target.closest('[data-item-select]');
    if (!card) return;
    await selectItem(card.dataset.itemSelect);
  });
  $('mf-queue')?.addEventListener('keydown', async (e) => {
    const card = e.target.closest('[data-item-select]');
    if (!card) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); await selectItem(card.dataset.itemSelect); }
  });
  const media = [$('mf-video'), $('mf-audio')];
  for (const m of media) {
    if (!m) continue;
    m.addEventListener('timeupdate', updateTimelineFromMedia);
    m.addEventListener('loadedmetadata', updateTimelineFromMedia);
    m.addEventListener('ended', updateTimelineFromMedia);
  }
  $('mf-timeline')?.addEventListener('input', (e) => {
    const mediaEl = activePreviewMedia();
    if (mediaEl) { try { mediaEl.currentTime = Number(e.target.value) || 0; } catch { /* ignore */ } }
    updateTimelineFromMedia();
  });
  // Recipe editor
  $('mf-preset')?.addEventListener('change', (e) => loadPreset(e.target.value));
  $('btn-load-preset')?.addEventListener('click', () => loadPreset($('mf-preset').value));
  $('btn-reset-recipe')?.addEventListener('click', () => loadPreset(state.presetId || state.recipe.id, { silent: false }));
  $('mf-recipe-name')?.addEventListener('input', () => { readRecipeFromDom(); validateRecipeState(); });
  $('mf-ops')?.addEventListener('input', () => { readRecipeFromDom(); validateRecipeState(); });
  $('mf-ops')?.addEventListener('change', () => { readRecipeFromDom(); validateRecipeState(); });
  $('mf-ops')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-op-action]');
    if (!btn) return;
    const card = btn.closest('[data-op-id]');
    if (!card) return;
    const id = card.dataset.opId;
    const idx = state.recipe.operations.findIndex((o) => o.id === id);
    if (idx < 0) return;
    readRecipeFromDom();
    const action = btn.dataset.opAction;
    if (action === 'remove') state.recipe.operations.splice(idx, 1);
    else if (action === 'up' && idx > 0) { const [o] = state.recipe.operations.splice(idx, 1); state.recipe.operations.splice(idx - 1, 0, o); }
    else if (action === 'down' && idx < state.recipe.operations.length - 1) { const [o] = state.recipe.operations.splice(idx, 1); state.recipe.operations.splice(idx + 1, 0, o); }
    else return;
    renderRecipeOps();
    validateRecipeState({ announce: true });
  });
  $('btn-add-op')?.addEventListener('click', () => addOperation($('mf-add-type')?.value));
  $('btn-save-recipe')?.addEventListener('click', saveCurrentRecipe);
  $('btn-export-recipe')?.addEventListener('click', () => {
    readRecipeFromDom();
    const parsed = parseRecipe(state.recipe);
    if (!parsed.ok) { setStatus($('mf-recipe-status'), `Cannot export invalid recipe: ${parsed.errors[0]}`, 'error'); return; }
    exportJsonFile(parsed.recipe, `${parsed.recipe.id}.media-recipe.json`);
    setStatus($('mf-recipe-status'), `Exported declarative recipe ${parsed.recipe.id}. No media bytes, filenames or media metadata are embedded.`, 'ok');
  });
  $('mf-recipe-import')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try {
      const text = await readFileText(file);
      if (text.length > 200000) throw new Error('Recipe file is too large.');
      const raw = parseJsonText(text);
      const parsed = parseRecipe(raw);
      if (!parsed.ok) { setStatus($('mf-recipe-status'), `Recipe rejected: ${parsed.errors.slice(0, 6).join(' ')}`, 'error'); return; }
      state.recipe = { ...parsed.recipe, createdWith: { mode: 'imported', model: parsed.recipe.createdWith?.model || null } };
      state.presetId = parsed.recipe.id;
      if (![...$('mf-preset').options].some((o) => o.value === parsed.recipe.id)) {
        const opt = document.createElement('option'); opt.value = parsed.recipe.id; opt.textContent = `${parsed.recipe.name} (imported)`; $('mf-preset').appendChild(opt);
      }
      $('mf-preset').value = parsed.recipe.id;
      $('mf-recipe-name').value = parsed.recipe.name;
      renderRecipeOps();
      validateRecipeState();
      setStatus($('mf-recipe-status'), `Imported and validated recipe “${parsed.recipe.name}” from ${file.name}.`, 'ok');
    } catch (err) {
      setStatus($('mf-recipe-status'), `Recipe import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  });
  $('mf-saved-list')?.addEventListener('click', (e) => {
    const load = e.target.closest('[data-saved-load]');
    const exp = e.target.closest('[data-saved-export]');
    const del = e.target.closest('[data-saved-delete]');
    const list = loadSavedRecipes();
    if (load) {
      const r = list.find((x) => x.id === load.dataset.savedLoad);
      if (!r) return;
      state.recipe = clone(r); state.presetId = r.id; state.recipeValid = true;
      if (![...$('mf-preset').options].some((o) => o.value === r.id)) { const opt = document.createElement('option'); opt.value = r.id; opt.textContent = `${r.name} (saved)`; $('mf-preset').appendChild(opt); }
      $('mf-preset').value = r.id; $('mf-recipe-name').value = r.name; renderRecipeOps(); validateRecipeState();
      setStatus($('mf-recipe-status'), `Loaded saved recipe “${r.name}” from this browser's localStorage.`, 'ok');
    } else if (exp) {
      const r = list.find((x) => x.id === exp.dataset.savedExport);
      if (r) exportJsonFile(r, `${r.id}.media-recipe.json`);
    } else if (del) {
      writeSavedRecipes(list.filter((x) => x.id !== del.dataset.savedDelete));
      renderSavedRecipes();
      setStatus($('mf-recipe-status'), 'Saved recipe deleted from this browser.', '');
    }
  });
  // Processing
  $('btn-process-selected')?.addEventListener('click', () => { if (state.selectedId) processItems([state.selectedId]); });
  $('btn-process-all')?.addEventListener('click', () => processItems(state.items.map((i) => i.id)));
  $('btn-retry-failed')?.addEventListener('click', () => {
    const ids = state.items.filter((i) => ['error', 'cancelled'].includes(i.status)).map((i) => i.id);
    if (ids.length) processItems(ids);
  });
  $('btn-cancel')?.addEventListener('click', () => { cancelProcessing(); });
  $('btn-download-zip')?.addEventListener('click', () => { downloadZip(); });
  $('mf-results')?.addEventListener('click', (e) => {
    const dl = e.target.closest('[data-download-item]');
    if (dl) { downloadOutput(dl.dataset.downloadItem, dl.dataset.downloadFile, Boolean(dl.dataset.downloadManifest)); return; }
    const retry = e.target.closest('[data-retry-item]');
    if (retry) { processItems([retry.dataset.retryItem]); return; }
    const dcl = e.target.closest('[data-download-combined]');
    if (dcl) downloadCombined(dcl.dataset.downloadCombined);
  });
  // Combine
  $('mf-combine-list')?.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-combine-item]');
    if (!cb) return;
    const item = itemById(cb.dataset.combineItem);
    if (item) item._combine = Boolean(cb.checked);
    renderCombineList();
  });
  $('btn-combine')?.addEventListener('click', () => { combineSelected(); });
  // AI
  $('btn-ai-generate')?.addEventListener('click', () => { generateAiDraft(); });
  $('btn-ai-apply')?.addEventListener('click', applyAiDraft);
  $('btn-ai-reject')?.addEventListener('click', rejectAiDraft);
  // Engine & benchmark
  $('btn-init-engine')?.addEventListener('click', () => { ensureEngine().catch((err) => setEngineStatus(`Engine initialization failed: ${err instanceof Error ? err.message : String(err)}`, 'error')); });
  $('btn-run-benchmark')?.addEventListener('click', () => { runBenchmark(); });
  $('btn-export-benchmark')?.addEventListener('click', () => {
    if (!state.benchmark) return;
    exportJsonFile(state.benchmark, 'media-foundry-benchmark.json');
    setStatus($('mf-benchmark-status'), 'Exported benchmark JSON (browser-native vs FFmpeg.wasm measurements and caveat).', 'ok');
  });
  window.addEventListener('resize', () => {
    if (state.items.length) renderInspector();
  });
}

/* ---------------- Guided onboarding ---------------- */

async function waitEngineThenStatus(ob, message) {
  ob.setStatus(message, 'warn');
  await ensureEngine((phase) => ob.setStatus(`Loading local media engine: ${phase}`, 'warn'));
}

function formatOutputsBrief(item) {
  const primary = item.outputs.find((o) => o.role === 'primary');
  const audio = item.outputs.find((o) => o.role === 'audio');
  const thumb = item.outputs.find((o) => o.role === 'thumbnail');
  const sheet = item.outputs.find((o) => o.role === 'contactSheet');
  const segments = item.outputs.filter((o) => o.role === 'segment');
  const bits = [];
  if (primary) bits.push(`<strong>${esc(primary.downloadName)}</strong>: ${primary.width}×${primary.height}${primary.fps ? ` @ ${primary.fps} fps` : ''}, ${esc(fmtSec(primary.durationSec))}, ${esc(fmtBytes(primary.size))}`);
  if (audio) bits.push(`<strong>${esc(audio.downloadName)}</strong>: ${esc(fmtSec(audio.durationSec))}, ${esc(fmtBytes(audio.size))}`);
  if (segments.length) bits.push(`<strong>${segments.length} segments</strong>: ${segments.map((s) => `${esc(s.downloadName)} (${s.sourceStartSec.toFixed(1)}–${s.sourceEndSec.toFixed(1)} s)`).join(', ')}`);
  if (sheet) bits.push(`<strong>contact sheet</strong>: ${sheet.width}×${sheet.height}, frames at ${sheet.frames.map((f) => `source ${f.sourceTimeSec.toFixed(1)} s`).join(', ')}`);
  if (thumb) bits.push(`<strong>thumbnail</strong>: ${thumb.width}×${thumb.height} at source ${thumb.sourceTimeSec.toFixed(2)} s`);
  return bits.join('; ');
}

async function runGuidedDemo(ob, { presetId, variant }) {
  if (state.recipeRunning || state.combineBusy) { ob.setStatus('A local media run is already in progress. Wait for it to finish, then try again.', 'warn'); return; }
  // Load demo if needed (always reset for the primary guided demo; for variation keep loaded clip).
  await waitEngineThenStatus(ob, `Initializing local FFmpeg engine (one-time ~12 MB compressed / ~34.7 MB decoded same-origin download)…`);
  if (!state.items.length) {
    await loadDemoBatch();
  }
  let item = state.items.find((i) => i.name === 'broadcast-test-card.webm') || state.items.find((i) => (i.probeInfo ? i.probeInfo.hasVideo : i.kindGuess === 'video'));
  if (!item) { const res = await fetch(`${DEMO_BASE}broadcast-test-card.webm`); if (!res.ok) throw new Error('Synthetic demo clip could not be loaded.'); const bytes = new Uint8Array(await res.arrayBuffer()); item = addMediaItem('broadcast-test-card.webm', bytes, 'synthetic-demo'); await inspectBasicMedia(item); }
  loadPreset(presetId, { silent: true });
  state.selectedId = item.id;
  await selectItem(item.id, { skipInspect: true });
  if (!item.probeInfo) await probeItemWithEngine(item, { silent: true });
  ob.setStatus(`Running “${state.parsedRecipe.name}” on ${item.name} locally…`);
  await processItems([item.id]);
  if (item.status !== 'done') throw new Error(item.error || 'The local media recipe did not complete.');
  renderAll();
  const stats = item.stats;
  const primary = item.outputs.find((o) => o.role === 'primary');
  const manifest = item.manifest;
  const sizeChange = primary ? ((primary.size - item.size) / item.size) * 100 : null;
  ob.setStatus(`Completed locally: ${item.outputs.length} outputs verified independently in ${fmtMs(stats.totalMs)}.`, 'ok');
  if (!variant) {
    ob.setResult(`<p><strong>What happened:</strong> Media Foundry inspected <strong>${esc(item.name)}</strong> (${fmtBytes(item.size)}, ${esc(item.probeInfo.container)}, ${item.probeInfo.video.width}×${item.probeInfo.video.height} @ ${item.probeInfo.video.fps?.toFixed(2) || '—'} fps, ${item.probeInfo.video.codec}/${item.probeInfo.audio?.codec || 'no audio'}) and ran <strong>${esc(state.parsedRecipe.name)}</strong> locally. Outputs: ${formatOutputsBrief(item)}. Primary file changed by <strong>${sizeChange != null ? `${fmtPct(sizeChange)} (${fmtBytes(primary.size)} vs ${fmtBytes(item.size)})` : '—'}</strong>, processed in ${fmtMs(stats.totalMs)} (encode/compose ${fmtMs(stats.commandMs)}, ${stats.throughputX ? `${stats.throughputX}× realtime` : 'throughput n/a'}), and the manifest preserves source-relative timestamps (${manifest.segments.length} segment(s), ${manifest.contactSheet?.frames?.length || 0} contact-sheet frame(s)).</p><p><strong>How to read it:</strong> the primary MP4 was re-encoded at 640×360/15 fps with H.264 CRF 32 and AAC 64 kbps — smaller and lower fidelity than the 960×540/24 fps WebM source, suitable for speech/text knowledge extraction rather than archival quality. The MP3 sidecar was normalized toward −16 LUFS; segments split at ~5 s forced-keyframe boundaries via stream copy (no second re-encode); the contact sheet labels show source-relative timestamps; every output passed an independent FFprobe/PNG-header check. No media bytes left this tab and no AI call ran.</p><p><strong>Boundary:</strong> synthetic test pattern and tones only; your own footage may compress differently. Check the contact sheet and downloaded files before using them in a downstream pipeline.</p>`);
  } else {
    ob.setVariantResult(`<p><strong>What changed:</strong> the same synthetic clip ran through <strong>Compact web video</strong> (MP4 CRF 26, capped at 1280×720 at 24 fps — the 960×540 source stays at native size — 128 kbps AAC, no audio sidecar/segments/contact sheet) in ${fmtMs(stats.totalMs)}. Primary output: ${esc(primary ? `${primary.width}×${primary.height} @ ${primary.fps} fps, ${fmtSec(primary.durationSec)}, ${fmtBytes(primary.size)} (${fmtPct(sizeChange)})` : '—')} plus ${item.outputs.length - 1} thumbnail. Compare with the knowledge-extraction run: higher CRF fidelity/resolution and frame rate produce a larger file that is better for human viewing, while the extraction recipe trades fidelity for a smaller recording plus transcription/segment/sheet artifacts.</p>`);
  }
}

/* ---------------- Init ---------------- */

function initStaticUi() {
  const preset = $('mf-preset');
  if (preset) renderPresetSelect();
  const addSel = $('mf-add-type');
  if (addSel) addSel.innerHTML = OPERATION_TYPES.map((t) => `<option value="${esc(t)}">${esc(OPERATION_DEFS[t].label)}</option>`).join('');
  loadPreset('ai-knowledge-extraction', { silent: true });
  renderSavedRecipes();
  renderEngineEvaluation();
  drawWaveformPlaceholder('Select media to see a local waveform preview when the browser can decode its audio.');
  updateProgress(0, 0, 'Idle');
  wireEvents();
  wireDropZone();
  renderAll();
  setStatus($('mf-engine-status'), 'Reading self-hosted media runtime manifest…');
  loadRuntimeManifest().then(() => {
    renderEnginePanel();
    setEngineStatus('Media Foundry ready. Load synthetic footage or add local files; the FFmpeg engine stays lazy until you inspect codecs or process media. No media uploads; no paid inference.', 'ok');
  }).catch((err) => {
    renderEnginePanel();
    setEngineStatus(`Media runtime manifest unavailable: ${err instanceof Error ? err.message : String(err)}`, 'error');
  });
  setupOnboarding({
    key: 'media-foundry',
    onStart: async (ob) => { await runGuidedDemo(ob, { presetId: 'ai-knowledge-extraction', variant: false }); },
    onVariant: async (ob) => { await runGuidedDemo(ob, { presetId: 'web-video-compact', variant: true }); },
  });
}

window.__mediaFoundry = {
  state,
  loadDemoBatch,
  loadPreset,
  processItems,
  cancelProcessing,
  combineSelected,
  runBenchmark,
  ensureEngine,
  probeItemWithEngine,
  downloadZip,
  getLayerSummary: () => state.items.map((i) => ({ id: i.id, name: i.name, size: i.size, status: i.status, outputs: i.outputs.map((o) => ({ role: o.role, name: o.downloadName, size: o.size, durationSec: o.durationSec, verified: o.verification?.ok })) })),
  getOutputBytes: (itemId, file) => { const item = itemById(itemId); const out = item?.outputs.find((o) => o.file === file); return out ? out.bytes : null; },
};

initStaticUi();
