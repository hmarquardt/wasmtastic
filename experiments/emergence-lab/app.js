import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  createWorkerSupervisor,
  downloadTextFile,
  exportJsonFile,
  parseJsonText,
  setupOnboarding,
  waitForCondition,
  readFileText,
} from '/assets/lib/workbench-kit/index.js';
import {
  BASE_STEPS_PER_SECOND,
  ENGINE_VERSION,
  LIMITS,
  SCENARIO_SCHEMA,
  SNAPSHOT_STRIDE,
  TELEMETRY_EVERY_STEPS,
  TRAIT_BOUNDS,
  formatScenarioSummary,
  hex32,
  parseScenario,
  scenarioHash,
  slugify,
} from './src/model.js';
import { SCENARIOS, cloneScenario, getScenario } from './src/scenarios.js';
import {
  buildRunSummary,
  detectEvents,
  downsampleSeries,
  formatTelemetryCsv,
  lineageColor,
  lineageSwatchClass,
} from './src/telemetry.js';
import { createFieldRenderer } from './src/field-renderer.js';
import { drawEcologyChart, drawTraitHistograms } from './src/charts.js';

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
const fmtMs = (n) => (n == null || !Number.isFinite(n) ? '—' : n < 10 ? `${n.toFixed(2)} ms` : `${n.toFixed(0)} ms`);
const fmtInt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—');
const fmtPct = (n) => `${(n * 100).toFixed(1)}%`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SAVED_KEY = 'wasmtastic.emergence.scenarios.v1';
const MAX_TELEMETRY_ROWS = 20000;
const CAPTURE_COLORS = ['#7c63d8', '#dc5b4b', '#0e9d8b'];

function loadInitialScenario() {
  const parsed = parseScenario(cloneScenario(SCENARIOS[0]));
  if (!parsed.ok) throw new Error(parsed.errors.join(' '));
  return parsed.scenario;
}

const state = {
  scenarioId: 'garden-of-plenty',
  scenario: loadInitialScenario(),
  runScenario: null,
  dirty: false,
  worker: null,
  runToken: 0,
  ready: false,
  loading: true,
  running: false,
  extinct: false,
  speed: 2,
  snapshot: null,
  snapshotSeq: 0,
  lastSnapshotUi: 0,
  lastSnapshotWall: 0,
  telemetry: [],
  telemetryTruncated: false,
  events: [],
  view: { cx: 256, cy: 256, zoom: 1 },
  colorMode: 'lineage',
  showSenseRings: false,
  selectedId: null,
  selectedLast: null,
  selectedAlive: false,
  wasmManifest: null,
  initInfo: null,
  memoryBytes: 0,
  simStats: { stepsPerSecond: 0, lastBatchMs: 0, lastBatchSteps: 0 },
  renderStats: { avgMs: 0, fps: 0, drawCount: 0, windowStart: 0, windowDraws: 0 },
  lastDrawSeq: -1,
  viewDirty: true,
  needChartDraw: true,
  lastChartDraw: 0,
  runs: [],
  capturedCounter: 0,
  replayReceipt: null,
  replayRunning: false,
  benchmarkResult: null,
  benchmarkRunning: false,
  aiReview: createCandidateReview({ validate: (raw) => validateAiScenario(raw) }),
  aiMeta: null,
  renderer: null,
  telemetryCapNoted: false,
};

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
}

function currentEngineStatusText(prefix = '') {
  const info = state.initInfo;
  if (!state.ready) return prefix || 'Loading Emergence Rust/WASM core…';
  const wasm = state.wasmManifest ? state.wasmManifest.wasmBytes : state.initInfo?.wasmBytes;
  return `${prefix}Rust/WASM core ready · abi 1 · ${fmtBytes(wasm)} wasm · init ${fmtMs(info?.initMs ?? 0)} · fixed step 1 tick · zero network egress during simulation`;
}

/* ---------------- simulation worker ---------------- */

function spawnWorker() {
  if (state.worker) {
    try { state.worker.terminate(); } catch { /* ignore */ }
  }
  const w = new Worker('/experiments/emergence-lab/src/sim-worker.js', { type: 'module' });
  w.onmessage = handleWorkerMessage;
  w.onerror = (event) => {
    state.loading = false;
    state.ready = false;
    setStatus($('engine-status'), `Simulation worker error: ${event?.message || 'worker crashed'}`, 'error');
    setStatus($('protocol-status'), 'Simulation worker crashed. Press Apply & restart to spawn a fresh worker.', 'error');
  };
  w.onmessageerror = () => {
    setStatus($('engine-status'), 'Simulation worker message could not be deserialized.', 'error');
  };
  state.worker = w;
  return w;
}

function sendWorker(msg) {
  if (!state.worker) spawnWorker();
  state.worker.postMessage(msg);
}

function resetLocalRunState() {
  state.telemetry = [];
  state.telemetryTruncated = false;
  state.events = [];
  state.snapshot = null;
  state.selectedId = null;
  state.selectedLast = null;
  state.selectedAlive = false;
  state.extinct = false;
  state.simStats = { stepsPerSecond: 0, lastBatchMs: 0, lastBatchSteps: 0 };
  state.lastDrawSeq = -1;
  state.needChartDraw = true;
}

function startSimulation({ autoRun = true } = {}) {
  const parsed = parseScenario(state.scenario);
  if (!parsed.ok) {
    setStatus($('protocol-status'), `Protocol invalid: ${parsed.errors.slice(0, 4).join(' ')}`, 'error');
    return;
  }
  state.scenario = parsed.scenario;
  state.runScenario = cloneScenario(parsed.scenario);
  resetLocalRunState();
  state.ready = false;
  state.loading = true;
  state.running = false;
  state.dirty = false;
  if (state.replayReceipt && state.replayReceipt.scenarioHash !== scenarioHash(state.scenario)) {
    // Keep old receipt visible in telemetry history? Clear because protocol changed.
    state.replayReceipt = null;
  }
  if (!state.worker) spawnWorker();
  setStatus($('engine-status'), 'Loading Emergence Rust/WASM core (worker + WebAssembly.instantiate)…');
  renderAllUi();
  state.runToken += 1;
  sendWorker({ type: 'init', scenario: state.scenario, autoRun, runToken: state.runToken });
}

function handleWorkerMessage(event) {
  const msg = event.data || {};
  if (msg.runToken !== undefined && msg.runToken !== state.runToken) return;
  if (msg.type === 'telemetry') {
    if (!state.telemetryTruncated) {
      for (const row of msg.rows || []) {
        if (state.telemetry.length >= MAX_TELEMETRY_ROWS) {
          state.telemetryTruncated = true;
          break;
        }
        state.telemetry.push(row);
      }
      state.events = detectEvents(state.telemetry, state.runScenario || state.scenario);
    }
    state.needChartDraw = true;
    maybeDrawCharts(false);
    updateKpiAndEvents();
    renderTelemetryPanel();
    return;
  }
  if (msg.type === 'snapshot') {
    state.snapshot = msg.snapshot;
    state.snapshotSeq += 1;
    const meta = msg.snapshot.meta;
    state.running = Boolean(meta.running);
    state.speed = meta.speed || state.speed;
    state.extinct = Boolean(meta.extinct);
    state.simStats = {
      stepsPerSecond: meta.stepsPerSecond || state.simStats.stepsPerSecond,
      lastBatchMs: meta.lastBatchMs ?? 0,
      lastBatchSteps: meta.lastBatchSteps ?? 0,
    };
    state.memoryBytes = meta.memoryBytes || state.memoryBytes;
    const now = performance.now();
    if (now - state.lastSnapshotUi > 110 || state.running === false) {
      state.lastSnapshotUi = now;
      updateStageAndPanels();
    }
    return;
  }
  if (msg.type === 'ready') {
    const r = msg.ready;
    state.ready = true;
    state.loading = false;
    state.initInfo = r;
    state.wasmBytes = r.wasmBytes;
    state.memoryBytes = r.memoryBytes || 0;
    state.speed = r.speed || state.speed;
    state.running = Boolean(r.autoRun);
    state.extinct = false;
    setStatus($('engine-status'), currentEngineStatusText(''));
    renderAllUi();
    updateStageAndPanels();
    setStatus($('protocol-status'), `Protocol loaded · ${state.scenario.name} · engine ${ENGINE_VERSION} · seeded RNG · fixed 1-tick steps.`, 'ok');
    return;
  }
  if (msg.type === 'status') {
    const st = msg.status || {};
    state.running = Boolean(st.running);
    state.extinct = Boolean(st.extinct);
    state.speed = st.speed || state.speed;
    if (st.extinct) {
      setStatus($('engine-status'), `Extinction recorded at step ${fmtInt(st.step)} · restart or edit the protocol to seed a new run.`, '');
      setStatus($('protocol-status'), `Extinction: population reached 0 at step ${fmtInt(st.step)}. The seeded run is complete; Restart run begins a fresh replicate.`, '');
    } else if (state.ready) {
      setStatus($('engine-status'), currentEngineStatusText(''));
    }
    if (st.note && !st.extinct) setStatus($('protocol-status'), st.note, '');
    renderPlaybackState();
    updateStageAndPanels();
    updateKpiAndEvents();
    renderTelemetryPanel();
    return;
  }
  if (msg.type === 'error') {
    state.loading = false;
    state.ready = false;
    state.running = false;
    setStatus($('engine-status'), `Simulation error: ${msg.error || 'unknown error'}`, 'error');
    setStatus($('protocol-status'), `Simulation error: ${msg.error || 'unknown error'}`, 'error');
    renderPlaybackState();
  }
}

/* ---------------- playback ---------------- */

function togglePause() {
  if (!state.ready) return;
  if (state.running) {
    sendWorker({ type: 'run', running: false });
  } else if (!state.extinct) {
    sendWorker({ type: 'run', running: true });
  }
}

function singleStep() {
  if (!state.ready || state.loading) return;
  sendWorker({ type: 'step', count: 1 });
}

function restartRun() {
  startSimulation({ autoRun: true });
}

function setSpeed(multiplier) {
  state.speed = clamp(Number(multiplier) || 1, 1, 16);
  if (state.ready) sendWorker({ type: 'speed', multiplier: state.speed });
  renderSpeedButtons();
  updateStageAndPanels();
}

function renderSpeedButtons() {
  document.querySelectorAll('.em-speed-btn').forEach((btn) => {
    const active = Number(btn.dataset.speed) === state.speed;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function renderPlaybackState() {
  const btn = $('btn-pause');
  if (!btn) return;
  btn.textContent = state.running ? 'Pause' : (state.extinct ? 'Extinct' : 'Resume');
  btn.setAttribute('aria-pressed', String(!state.running));
  btn.disabled = !state.ready || state.loading || state.extinct;
  $('btn-step').disabled = !state.ready || state.loading;
  $('btn-restart').disabled = !state.ready || state.loading;
  $('btn-apply-restart').disabled = !state.ready || state.loading;
  renderSpeedButtons();
}

/* ---------------- protocol editing ---------------- */

const CONTROL_MAP = {
  'seed-input': (s, el) => { s.seed = Number(el.value); },
  'ctrl-world-size': (s, el) => { s.world.size = Number(el.value); },
  'ctrl-grid-dim': (s, el) => { s.world.gridDim = Number(el.value); },
  'ctrl-distribution': (s, el) => { s.world.distribution = el.value; },
  'ctrl-initial-pop': (s, el) => { s.population.initial = Number(el.value); },
  'ctrl-max-pop': (s, el) => { s.population.max = Number(el.value); },
  'ctrl-lifespan': (s, el) => { s.population.lifespan = Number(el.value); },
  'ctrl-initial-food': (s, el) => { s.resources.initialFood = Number(el.value); },
  'ctrl-regen-rate': (s, el) => { s.resources.regenRate = Number(el.value); },
  'ctrl-variability': (s, el) => { s.resources.variability = Number(el.value); },
  'ctrl-mutation-prob': (s, el) => { s.mutation.probability = Number(el.value); },
  'ctrl-mutation-mag': (s, el) => { s.mutation.magnitude = Number(el.value); },
  'trait-speed-mean': (s, el) => { s.initialTraits.speed.mean = Number(el.value); },
  'trait-speed-spread': (s, el) => { s.initialTraits.speed.spread = Number(el.value); },
  'trait-sense-mean': (s, el) => { s.initialTraits.sense.mean = Number(el.value); },
  'trait-sense-spread': (s, el) => { s.initialTraits.sense.spread = Number(el.value); },
  'trait-metabolism-mean': (s, el) => { s.initialTraits.metabolism.mean = Number(el.value); },
  'trait-metabolism-spread': (s, el) => { s.initialTraits.metabolism.spread = Number(el.value); },
  'trait-reproduction-mean': (s, el) => { s.initialTraits.reproduction.mean = Number(el.value); },
  'trait-reproduction-spread': (s, el) => { s.initialTraits.reproduction.spread = Number(el.value); },
};

function markProtocolDirty() {
  state.dirty = true;
  renderProtocolMeta();
  updateReproReceipt();
  renderTelemetryPanel();
}

function commitProtocolCandidate(candidate, successMessage) {
  const parsed = parseScenario(candidate);
  if (!parsed.ok) {
    setStatus($('protocol-status'), `Protocol rejected: ${parsed.errors.slice(0, 4).join(' ')}`, 'error');
    renderProtocolFields();
    return false;
  }
  state.scenario = parsed.scenario;
  markProtocolDirty();
  renderProtocolFields();
  if (successMessage) setStatus($('protocol-status'), successMessage, 'ok');
  return true;
}

function handleProtocolChange(target) {
  if (!target || !target.id) return;
  const id = target.id;
  if (id === 'ctrl-ramp-enabled') {
    const candidate = cloneScenario(state.scenario);
    candidate.environment = candidate.environment || { regenRamp: null, events: [] };
    if (target.checked) {
      candidate.environment.regenRamp = candidate.environment.regenRamp || { startStep: 160, endStep: 1400, toMultiplier: 0.12 };
    } else {
      candidate.environment.regenRamp = null;
    }
    commitProtocolCandidate(candidate, 'Regeneration ramp updated — apply & restart to run.');
    return;
  }
  if (['ctrl-ramp-start', 'ctrl-ramp-end', 'ctrl-ramp-to'].includes(id)) {
    const candidate = cloneScenario(state.scenario);
    candidate.environment = candidate.environment || { regenRamp: null, events: [] };
    const rr = candidate.environment.regenRamp || { startStep: 160, endStep: 1400, toMultiplier: 0.12 };
    if (id === 'ctrl-ramp-start') rr.startStep = Number(target.value);
    if (id === 'ctrl-ramp-end') rr.endStep = Number(target.value);
    if (id === 'ctrl-ramp-to') rr.toMultiplier = Number(target.value);
    candidate.environment.regenRamp = rr;
    commitProtocolCandidate(candidate, 'Regeneration ramp updated — apply & restart to run.');
    return;
  }
  if (id === 'scenario-preset') return;
  const mapper = CONTROL_MAP[id];
  if (!mapper) return;
  const candidate = cloneScenario(state.scenario);
  mapper(candidate, target);
  commitProtocolCandidate(candidate, `Protocol edited (${id.replace('ctrl-', '').replace(/-/g, ' ')}) — press Apply & restart to start a new seeded replicate.`);
}

function addEventFromControls() {
  const candidate = cloneScenario(state.scenario);
  candidate.environment = candidate.environment || { regenRamp: null, events: [] };
  const ev = {
    atStep: Number($('event-step').value),
    resourceMultiplier: Number($('event-resource').value),
    regenMultiplier: Number($('event-regen').value),
    label: $('event-label').value.trim(),
  };
  candidate.environment.events = [...(candidate.environment.events || []), ev];
  if (commitProtocolCandidate(candidate, 'Environmental shock added — apply & restart to run.')) {
    renderEventsEditor();
  }
}

function removeEvent(index) {
  const candidate = cloneScenario(state.scenario);
  candidate.environment.events = (candidate.environment.events || []).filter((_, i) => i !== index);
  if (commitProtocolCandidate(candidate, 'Environmental shock removed — apply & restart to run.')) {
    renderEventsEditor();
  }
}

function randomSeed() {
  let n;
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    n = new Uint32Array(1);
    crypto.getRandomValues(n);
    n = (n[0] || 1) >>> 0;
  } else {
    n = Math.floor(Math.random() * 0xffffffff) + 1;
  }
  n = Math.max(1, n > 4294967295 ? 1 : n);
  const candidate = cloneScenario(state.scenario);
  candidate.seed = n;
  if (commitProtocolCandidate(candidate, `New random seed ${n} chosen — apply & restart to run a fresh replicate.`)) {
    setStatus($('protocol-status'), `New random seed ${n} chosen — apply & restart to run a fresh replicate.`, 'ok');
  }
}

function renderProtocolFields() {
  const s = state.scenario;
  $('seed-input').value = s.seed;
  $('ctrl-world-size').value = s.world.size;
  $('ctrl-grid-dim').value = s.world.gridDim;
  $('ctrl-distribution').value = s.world.distribution;
  $('ctrl-initial-pop').value = s.population.initial;
  $('ctrl-max-pop').value = s.population.max;
  $('ctrl-lifespan').value = s.population.lifespan;
  $('ctrl-initial-food').value = s.resources.initialFood;
  $('ctrl-regen-rate').value = s.resources.regenRate;
  $('ctrl-variability').value = s.resources.variability;
  $('ctrl-mutation-prob').value = s.mutation.probability;
  $('ctrl-mutation-mag').value = s.mutation.magnitude;
  $('trait-speed-mean').value = s.initialTraits.speed.mean;
  $('trait-speed-spread').value = s.initialTraits.speed.spread;
  $('trait-sense-mean').value = s.initialTraits.sense.mean;
  $('trait-sense-spread').value = s.initialTraits.sense.spread;
  $('trait-metabolism-mean').value = s.initialTraits.metabolism.mean;
  $('trait-metabolism-spread').value = s.initialTraits.metabolism.spread;
  $('trait-reproduction-mean').value = s.initialTraits.reproduction.mean;
  $('trait-reproduction-spread').value = s.initialTraits.reproduction.spread;
  const ramp = s.environment.regenRamp;
  $('ctrl-ramp-enabled').checked = Boolean(ramp);
  $('ctrl-ramp-start').value = ramp ? ramp.startStep : 160;
  $('ctrl-ramp-end').value = ramp ? ramp.endStep : 1400;
  $('ctrl-ramp-to').value = ramp ? ramp.toMultiplier : 0.12;
  $('ctrl-ramp-start').disabled = !ramp;
  $('ctrl-ramp-end').disabled = !ramp;
  $('ctrl-ramp-to').disabled = !ramp;
  $('scenario-notes').textContent = s.notes || s.description || 'No notes for this protocol.';
  renderEventsEditor();
  renderProtocolMeta();
}

function renderEventsEditor() {
  const events = state.scenario.environment?.events || [];
  $('events-list').innerHTML = events.length
    ? events
        .map(
          (ev, idx) => `<div class="em-edit-item"><span><strong>Step ${fmtInt(ev.atStep)}</strong> · ${esc(ev.label)} <span class="mono">food ×${ev.resourceMultiplier} · regen ×${ev.regenMultiplier}</span></span><button type="button" class="em-remove-btn" data-remove-event="${idx}" aria-label="Remove environmental event ${esc(ev.label)}">✕</button></div>`,
        )
        .join('')
    : '<p class="em-empty">No shocks scheduled. Environmental changes are declarative and deterministic (applied at exact steps).</p>';
}

function renderProtocolMeta() {
  const s = state.scenario;
  $('protocol-dirty-badge').textContent = state.dirty ? 'PROTOCOL EDITED — RESTART TO APPLY' : 'PROTOCOL SYNCED';
  $('protocol-dirty-badge').classList.toggle('is-dirty', state.dirty);
  $('stamp-habitat').textContent = `${s.world.size}² · ${s.world.distribution}`;
  $('scenario-id-display').textContent = `${s.id} · ${s.seed}`;
  $('stage-scenario').textContent = s.name;
}

function renderScenarioPresets() {
  $('scenario-presets').innerHTML = SCENARIOS.map(
    (sc) => `<button type="button" class="em-preset-btn ${state.scenarioId === sc.id ? 'is-active' : ''}" data-scenario="${esc(sc.id)}" aria-pressed="${state.scenarioId === sc.id}">
      <strong>${esc(sc.name)}</strong>
      <span>${esc(sc.description.split('.')[0])}</span>
    </button>`,
  ).join('');
}

function loadPreset(id, { autoRun = true } = {}) {
  const sc = getScenario(id);
  const parsed = parseScenario(cloneScenario(sc));
  if (!parsed.ok) {
    setStatus($('protocol-status'), parsed.errors.join(' '), 'error');
    return;
  }
  state.scenarioId = sc.id;
  state.scenario = parsed.scenario;
  state.dirty = false;
  renderScenarioPresets();
  renderProtocolFields();
  startSimulation({ autoRun });
  setStatus($('scenario-status'), `Loaded preset “${sc.name}” — ${formatScenarioSummary(parsed.scenario)}.`, 'ok');
}

/* ---------------- portable scenarios ---------------- */

function loadSavedScenarios() {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr
      .map((entry) => ({ ...entry, parsed: parseScenario(entry.scenario) }))
      .filter((entry) => entry.parsed.ok)
      .map((entry) => ({ id: entry.id, name: entry.name, scenario: entry.parsed.scenario, savedAt: entry.savedAt }));
  } catch {
    return [];
  }
}

function writeSavedScenarios(list) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 25)));
  } catch {
    // storage unavailable; app still runs
  }
}

function renderSavedScenarios() {
  const saved = loadSavedScenarios();
  $('saved-scenarios-count').textContent = `${saved.length} saved`;
  $('saved-scenarios').innerHTML = saved.length
    ? saved
        .map(
          (entry) => `<div class="em-saved-item"><span><strong>${esc(entry.name)}</strong> <span class="mono em-count">seed ${entry.scenario.seed} · ${entry.scenario.engineVersion}</span></span><div class="em-btn-row"><button type="button" class="em-btn" data-saved-load="${esc(entry.id)}">Load</button><button type="button" class="em-btn" data-saved-export="${esc(entry.id)}">Export</button><button type="button" class="em-btn" data-saved-delete="${esc(entry.id)}">Delete</button></div></div>`,
        )
        .join('')
    : '<p class="em-empty">No saved scenarios yet. Save stores the validated protocol in this browser only.</p>';
}

function saveScenario() {
  const parsed = parseScenario(state.scenario);
  if (!parsed.ok) {
    setStatus($('scenario-status'), `Cannot save invalid protocol: ${parsed.errors.join(' ')}`, 'error');
    return;
  }
  const sc = parsed.scenario;
  const id = slugify(`${sc.id}-${sc.seed}`);
  const list = loadSavedScenarios().filter((e) => e.id !== id);
  list.unshift({ id, name: `${sc.name} · seed ${sc.seed}`, scenario: sc, savedAt: new Date().toISOString() });
  writeSavedScenarios(list);
  renderSavedScenarios();
  setStatus($('scenario-status'), `Saved “${sc.name}” (seed ${sc.seed}) in this browser. Use Export JSON to share or archive it.`, 'ok');
}

function exportScenario() {
  const parsed = parseScenario(state.scenario);
  if (!parsed.ok) return;
  exportJsonFile(parsed.scenario, `emergence-${parsed.scenario.id}-seed${parsed.scenario.seed}.scenario.json`);
  setStatus($('scenario-status'), 'Exported declarative scenario JSON (no executable code, fixed engineVersion and seed).', 'ok');
}

async function importScenarioFile(file) {
  if (!file) return;
  try {
    const raw = parseJsonText(await readFileText(file));
    const parsed = parseScenario(raw);
    if (!parsed.ok) throw new Error(parsed.errors.slice(0, 5).join(' '));
    state.scenarioId = 'custom';
    state.scenario = parsed.scenario;
    state.dirty = false;
    renderScenarioPresets();
    renderProtocolFields();
    startSimulation({ autoRun: true });
    setStatus($('scenario-status'), `Imported scenario “${parsed.scenario.name}” (seed ${parsed.scenario.seed}) — running fresh replicate.`, 'ok');
  } catch (err) {
    setStatus($('scenario-status'), `Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- AI scenario drafting ---------------- */

function buildAiResponseSchema() {
  return {
    name: 'emergence_scenario_candidate',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description', 'scenario'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 120 },
        description: { type: 'string', minLength: 5, maxLength: 600 },
        scenario: { type: 'object', additionalProperties: true },
      },
    },
  };
}

function validateAiScenario(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'] };
  if (!raw.scenario || typeof raw.scenario !== 'object' || Array.isArray(raw.scenario)) return { ok: false, errors: ['AI candidate missing scenario object.'] };
  const s = cloneScenario(raw.scenario);
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : (typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'AI emergence scenario');
  s.schema = SCENARIO_SCHEMA;
  s.engineVersion = ENGINE_VERSION;
  s.id = typeof s.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s.id) ? s.id : slugify(name);
  s.name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : name;
  s.description = typeof s.description === 'string' && s.description.trim() ? s.description.trim() : String(raw.description || 'AI-authored experimental scenario.').slice(0, 700);
  s.createdWith = { mode: 'ai-assisted', model: state.aiMeta?.model || null };
  s.createdAt = new Date().toISOString();
  const parsed = parseScenario(s);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.slice(0, 10) };
  return { ok: true, value: parsed.scenario, errors: [] };
}

function aiSystemPrompt() {
  return [
    'You translate research questions into declarative artificial-life experiment scenarios for Emergence Lab (a simplified 2D individual-based model). Return only JSON matching the schema; never output JavaScript, SMT, code or markdown.',
    `Required scenario schema: schema="${SCENARIO_SCHEMA}", engineVersion="${ENGINE_VERSION}", id (lowercase-hyphen), name, description, seed (integer 1..4294967295), world {size 256..1024, gridDim 32..128 integer, distribution "uniform"|"patches"|"islands"}, population {initial 5..400, max 50..2048, lifespan 100..5000}, resources {initialFood 0..1, regenRate 0..0.05, variability 0..1}, mutation {probability 0..1, magnitude 0..0.5}, initialTraits {speed,sense,metabolism,reproduction each {mean, spread}} with bounds speed 0.15..3.0, sense 0..140, metabolism 0.35..2.2, reproduction 0..1, environment {regenRamp: null | {startStep, endStep, toMultiplier 0..2}, events: [{atStep 1..1000000, resourceMultiplier 0..2, regenMultiplier 0..2, label}] (max 8)}.`,
    'Model mechanics you may tune: faster speed costs energy quadratically; longer sensing range costs energy quadratically; metabolism scales both energy gain per food and metabolic costs; reproductive investment changes reproduction threshold and offspring share; regeneration ramp and resource shock events are deterministic. A scenario configures initial conditions and environment only; it must never script individual organism behavior or predetermined outcomes.',
    'No executable code or extra fields. Keep initial population >= 20 for visually observable experiments unless the question calls for small populations. If a current scenario is provided, start from it and modify the relevant fields to answer the question while keeping other parameters valid.',
  ].join('\n');
}

async function generateAiDraft() {
  const controller = $('em-ai-config')?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) {
    setStatus($('ai-status'), 'Describe the research question or scenario you want first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. Manual experiments and all presets work without AI; expand configuration to add a BYOK key.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) {
    setStatus($('ai-status'), 'Choose a model in OpenRouter configuration first.', 'error');
    return;
  }
  const includeScenario = Boolean($('ai-include-scenario')?.checked);
  const scenarioContext = includeScenario ? `\n\nCurrent scenario (non-personal parameters):\n${JSON.stringify(state.scenario)}` : '';
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiScenario(raw) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'Requesting declarative scenario candidate via experimental BYOK OpenRouter (no simulation data uploaded)…');
  try {
    const res = await controller.provider.complete({
      model,
      temperature: 0,
      maxOutputTokens: 1800,
      reasoningDisabled: true,
      messages: [
        { role: 'system', content: aiSystemPrompt() },
        { role: 'user', content: `Research question / request: ${request}${scenarioContext}` },
      ],
      responseSchema: buildAiResponseSchema(),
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
      $('btn-ai-apply').disabled = true;
      $('btn-ai-reject').disabled = true;
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul class="em-list">${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="em-card-note">${esc(cost)} Nothing was applied. The current protocol and simulation are unchanged.</p>`;
      setStatus($('ai-status'), 'AI response failed declarative scenario validation; draft rejected.', 'error');
      return;
    }
    const cand = state.aiReview.pending.value;
    output.innerHTML = `<h4>${esc(cand.name)}</h4><p class="em-card-note">${esc(cand.description)}</p>
      <div class="em-ai-summary mono"><span>Seed ${cand.seed}</span><span>${cand.world.size}² · ${cand.world.distribution}</span><span>Pop ${cand.population.initial}/${cand.population.max}</span><span>Food ${cand.resources.initialFood} · regen ${cand.resources.regenRate}</span><span>Mutation ${cand.mutation.probability}×${cand.mutation.magnitude}</span><span>${(cand.environment.events || []).length} shock(s)${cand.environment.regenRamp ? ' · ramp' : ''}</span></div>
      <details class="em-details"><summary>Review candidate scenario JSON before applying</summary><pre>${esc(JSON.stringify(cand, null, 2))}</pre></details>
      <p class="em-card-note">${esc(cost)} Candidate is validated but NOT applied or run. Use “Apply validated scenario” to load it; the simulation remains paused until you press Resume/Restart.</p>`;
    $('btn-ai-apply').disabled = false;
    $('btn-ai-reject').disabled = false;
    setStatus($('ai-status'), 'Validated AI-authored scenario ready for review. Nothing applied or simulated yet.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

function applyAiDraft() {
  const cand = state.aiReview.apply();
  if (!cand) return;
  state.scenarioId = 'custom';
  state.scenario = cloneScenario(cand);
  state.dirty = false;
  renderScenarioPresets();
  renderProtocolFields();
  startSimulation({ autoRun: false });
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI-authored scenario applied after review. Simulation is paused at step 0 — press Resume or Restart run when ready. AI never controls individual organisms.', 'ok');
}

function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI draft rejected. Current protocol and simulation are unchanged.', '');
}

/* ---------------- canvas rendering loop ---------------- */

function ensureRenderer() {
  if (!state.renderer) {
    state.renderer = createFieldRenderer($('world-canvas'));
  }
  return state.renderer;
}

function updateViewReadout() {
  $('view-readout').textContent = `zoom ${Math.round(state.view.zoom * 100)}%`;
}

function selectOrganism(id) {
  state.selectedId = id;
  state.viewDirty = true;
  if (id != null && state.snapshot) {
    const idx = findOrganismIndex(state.snapshot, id);
    state.selectedLast = idx >= 0 ? captureOrganism(state.snapshot, idx) : null;
    state.selectedAlive = idx >= 0;
  } else {
    state.selectedLast = null;
    state.selectedAlive = false;
  }
  renderInspector();
  updateStageLabels();
}

function renderLoop() {
  ensureRenderer();
  if (state.snapshot && (state.lastDrawSeq !== state.snapshotSeq || state.viewDirty)) {
    const drawMs = state.renderer.draw(state.snapshot, state.view, {
      colorMode: state.colorMode,
      showSenseRings: state.showSenseRings,
      selectedId: state.selectedId,
      bounds: TRAIT_BOUNDS,
    });
    state.lastDrawSeq = state.snapshotSeq;
    state.viewDirty = false;
    const rs = state.renderStats;
    rs.avgMs = rs.avgMs ? rs.avgMs * 0.82 + drawMs * 0.18 : drawMs;
    const now = performance.now();
    if (!rs.windowStart) rs.windowStart = now;
    rs.windowDraws += 1;
    if (now - rs.windowStart >= 1000) {
      rs.fps = rs.windowDraws / ((now - rs.windowStart) / 1000);
      rs.windowDraws = 0;
      rs.windowStart = now;
      renderTelemetryPanel();
    }
  }
  requestAnimationFrame(renderLoop);
}

function findOrganismIndex(snapshot, id) {
  if (!snapshot || id == null) return -1;
  const orgs = snapshot.orgs;
  const count = snapshot.meta.population;
  for (let i = 0; i < count; i += 1) {
    if (orgs[i * SNAPSHOT_STRIDE + 7] === id) return i;
  }
  return -1;
}

function captureOrganism(snapshot, index) {
  const o = index * SNAPSHOT_STRIDE;
  const org = snapshot.orgs;
  return {
    id: org[o + 7], x: org[o], y: org[o + 1], energy: org[o + 2], speed: org[o + 3],
    sense: org[o + 4], metabolism: org[o + 5], reproduction: org[o + 6],
    lineage: org[o + 8], generation: org[o + 9], age: org[o + 10],
  };
}

function renderInspector() {
  const el = $('inspector');
  const o = state.selectedLast;
  $('inspector-id').textContent = state.selectedId == null ? '—' : `#${Math.round(state.selectedId)}`;
  if (!o) {
    el.innerHTML = '<p class="em-empty">Click any glowing organism in the field to inspect its energy, heritable traits, generation and lineage.</p>';
    return;
  }
  const swatch = lineageSwatchClass(o.lineage);
  const dead = !state.selectedAlive;
  const energyPct = Math.max(0, Math.min(100, (o.energy / 160) * 100));
  const traitRow = (label, key, value, max, digits) => `<div class="em-trait-line"><span>${label}</span><progress class="em-progress em-trait-progress" max="${max}" value="${Math.max(0, Math.min(max, value))}" aria-label="${label} trait"></progress><strong class="mono">${value.toFixed(digits)}</strong></div>`;
  el.innerHTML = `<div class="em-insp-head"><span class="em-swatch ${swatch}"></span><div><strong>Organism #${Math.round(o.id)}</strong><br /><span class="mono em-count">${dead ? 'no longer observed' : 'living specimen'}</span></div></div>
    ${dead ? '<p class="em-empty">This organism died; last observed values are shown below.</p>' : ''}
    <dl class="em-specimen-facts mono">
      <div><dt>Lineage</dt><dd>L${Math.round(o.lineage)}</dd></div>
      <div><dt>Generation</dt><dd>${Math.round(o.generation)}</dd></div>
      <div><dt>Age</dt><dd>${Math.round(o.age)} ticks</dd></div>
      <div><dt>Position</dt><dd>${o.x.toFixed(1)}, ${o.y.toFixed(1)}</dd></div>
    </dl>
    <div class="em-energy-line"><span>Energy</span><progress class="em-progress em-energy-progress" max="160" value="${Math.max(0, Math.min(160, o.energy))}" aria-label="Energy budget"></progress><strong class="mono">${o.energy.toFixed(1)} / 160</strong></div>
    <div class="em-traits-block">
      ${traitRow('Speed', 'speed', o.speed, 3, 2)}
      ${traitRow('Sensing range', 'sense', o.sense, 140, 1)}
      ${traitRow('Metabolism', 'metabolism', o.metabolism, 2.2, 2)}
      ${traitRow('Reproductive investment', 'reproduction', o.reproduction, 1, 2)}
    </div>`;
}

function renderLineages() {
  const snap = state.snapshot;
  if (!snap) {
    $('lineage-count').textContent = '—';
    $('lineage-list').innerHTML = '<p class="em-empty">Awaiting simulation start.</p>';
    return;
  }
  const lineages = (snap.summary?.lineages || snap.meta.lineages || []).slice(0, 8);
  $('lineage-count').textContent = `${snap.summary?.lineageCount ?? snap.meta.lineageCount ?? lineages.length} living`;
  if (!lineages.length) {
    $('lineage-list').innerHTML = '<p class="em-empty">No living lineages. Extinction has occurred.</p>';
    return;
  }
  $('lineage-list').innerHTML = lineages
    .map(
      (l) => `<div class="em-lineage-item"><span class="em-swatch ${lineageSwatchClass(l.id)}"></span><div class="em-lineage-body"><div class="em-lineage-top"><strong class="mono">L${Math.round(l.id)}</strong><span class="mono">${Math.round(l.count)} · ${(l.share * 100).toFixed(1)}%</span></div><progress class="em-progress em-lineage-progress" max="100" value="${(l.share * 100).toFixed(1)}" aria-label="Lineage ${Math.round(l.id)} share"></progress></div></div>`,
    )
    .join('');
}

function renderColorLegend() {
  const mode = state.colorMode;
  const note = $('color-legend-note');
  const legend = $('color-legend');
  const modeLabels = {
    lineage: 'Lineage inheritance overrides body color; each founder lineage keeps its bioluminescent hue through reproduction.',
    energy: 'Energy budget (0–160) maps from coral (depleted) through amber and teal to bright white-hot (near full).',
    speed: 'Heritable movement speed (0.15–3.0 u/tick): faster organisms search more ground but pay quadratic movement cost.',
    sense: 'Heritable sensing range (0–140 units): longer chemotaxis reach costs quadratic energy per tick.',
    metabolism: 'Heritable metabolic rate (0.35–2.2 ×): scales both energy gained per food and metabolic energy costs.',
    reproduction: 'Heritable reproductive investment (0–1): low invests in small, frequent offspring; high invests in larger, more expensive offspring.',
  };
  note.textContent = modeLabels[mode];
  if (mode === 'lineage') {
    legend.innerHTML = `<div class="em-legend-row"><span class="em-swatch em-lin-0"></span><span class="em-swatch em-lin-1"></span><span class="em-swatch em-lin-2"></span><span class="em-swatch em-lin-3"></span><span class="em-swatch em-lin-4"></span><span>founder lineage palette</span></div>`;
    return;
  }
  const bounds = mode === 'energy' ? { min: 0, max: 160, label: 'energy' } : { ...TRAIT_BOUNDS[mode], label: mode };
  legend.innerHTML = `<div class="em-legend-gradient"><span>${bounds.min}</span><span class="em-gradient-bar"></span><span>${bounds.max}</span></div><div class="em-legend-row"><span>${esc(bounds.label)} scale</span></div>`;
}

function updateStageLabels() {
  const snap = state.snapshot;
  const meta = snap?.meta;
  const sc = state.scenario;
  const runSc = state.runScenario || sc;
  $('stamp-habitat').textContent = `${sc.world.size}² · ${sc.world.distribution}`;
  $('stamp-step').textContent = `step ${fmtInt(meta?.step ?? 0)}`;
  $('stage-scenario').textContent = runSc.name;
  $('stage-counts').textContent = `pop ${fmtInt(meta?.population ?? 0)} · food ${meta ? fmtPct(Math.min(1, meta.foodTotal / (meta.gridDim * meta.gridDim))) : '—'}`;
  $('stage-status').textContent = !state.ready ? '● LOADING' : state.extinct ? '✕ EXTINCT' : state.running ? '● LIVE' : 'Ⅱ PAUSED';
  $('playback-readout').textContent = `step ${fmtInt(meta?.step ?? 0)} · pop ${fmtInt(meta?.population ?? 0)} · ${state.running ? 'running' : state.extinct ? 'extinct' : 'paused'} · ${state.speed}×`;
  $('protocol-dirty-badge').textContent = state.dirty ? 'PROTOCOL EDITED — APPLY & RESTART' : 'PROTOCOL SYNCED';
  $('protocol-dirty-badge').classList.toggle('is-dirty', state.dirty);
  updateViewReadout();
  renderPlaybackState();
}

function updateStageAndPanels() {
  updateStageLabels();
  if (state.selectedId != null && state.snapshot) {
    const idx = findOrganismIndex(state.snapshot, state.selectedId);
    if (idx >= 0) {
      state.selectedLast = captureOrganism(state.snapshot, idx);
      state.selectedAlive = true;
    } else {
      state.selectedAlive = false;
    }
  }
  renderInspector();
  renderLineages();
  renderColorLegend();
  updateStageLegend();
  updateReproReceipt();
}

function updateStageLegend() {
  const mode = state.colorMode;
  const label = mode === 'lineage' ? 'lineage hues' : mode === 'energy' ? 'energy 0 → 160' : mode === 'reproduction' ? 'reproductive investment 0 → 1' : `${mode} trait`;
  $('stage-legend').innerHTML = `<span class="em-legend-chip mono">COLOR · ${esc(label)}</span><span class="em-legend-chip mono">● food = amber substrate</span><span class="em-legend-chip mono">${state.showSenseRings ? 'sensing radii ON' : 'sensing radii selected only'}</span>`;
}

/* ---------------- KPI, events, comparisons ---------------- */

function latestTelemetryRow() {
  return state.telemetry.length ? state.telemetry[state.telemetry.length - 1] : null;
}

function updateKpiAndEvents() {
  const row = latestTelemetryRow();
  const snap = state.snapshot;
  const meta = snap?.meta;
  const sc = state.runScenario || state.scenario;
  const events = state.events;
  const pop = row ? row.population : meta?.population ?? 0;
  const step = row ? row.step : meta?.step ?? 0;
  const foodPct = row ? row.foodFraction : meta ? meta.foodTotal / (meta.gridDim * meta.gridDim) : 0;
  const lineages = row ? row.lineageCount : meta?.lineageCount ?? 0;
  const tiles = [
    ['Population', fmtInt(pop), state.extinct ? 'is-alert' : ''],
    ['Fixed steps', fmtInt(step), ''],
    ['Births total', row ? fmtInt(row.birthsTotal) : '—', ''],
    ['Deaths total', row ? fmtInt(row.deathsTotal) : '—', ''],
    ['Food available', row ? fmtPct(foodPct) : '—', foodPct < 0.08 ? 'is-alert' : ''],
    ['Living lineages', fmtInt(lineages), ''],
    ['Mean generation', row ? row.meanGeneration.toFixed(2) : '—', ''],
    ['Events', `${events.length}`, events.some((e) => e.type === 'extinction' || e.type === 'bottleneck') ? 'is-alert' : ''],
  ];
  $('kpi-tiles').innerHTML = tiles.map(([label, value, cls]) => `<div class="em-kpi ${cls}"><span>${esc(label)}</span><strong class="mono">${esc(value)}</strong></div>`).join('');

  if (snap && row && state.telemetry.length) {
    const maxStep = state.telemetry[state.telemetry.length - 1].step;
    $('chart-range').textContent = `step 0 → ${fmtInt(maxStep)}`;
  }
  $('events-count').textContent = `${events.length} event${events.length === 1 ? '' : 's'}`;
  $('events-view').innerHTML = events.length
    ? events.map((ev) => `<div class="em-event-item em-event-${esc(ev.type)}"><div class="em-event-head"><span class="em-event-dot"></span><strong>${esc(ev.label)}</strong><span class="mono">step ${fmtInt(ev.step)}</span></div><p>${esc(ev.detail)}</p></div>`).join('')
    : '<p class="em-empty">No shocks, bottlenecks or extinction recorded yet. Events appear automatically from the telemetry trajectory.</p>';
  renderTraitStats();
  renderComparison();
}

function renderTraitStats() {
  const snap = state.snapshot;
  const summary = snap?.summary;
  if (!snap || !summary || !snap.meta.population) {
    $('trait-stats').innerHTML = '<span>no living organisms</span>';
    $('trait-sample-meta').textContent = 'no living population';
    return;
  }
  $('trait-sample-meta').textContent = `n=${fmtInt(snap.meta.population)} · max generation ${fmtInt(summary.maxGeneration)}`;
  $('trait-stats').innerHTML = `<span>mean speed ${summary.meanSpeed.toFixed(2)}</span><span>sense ${summary.meanSense.toFixed(1)}</span><span>metabolism ${summary.meanMetabolism.toFixed(2)}</span><span>repro ${summary.meanReproduction.toFixed(2)}</span><span>energy ${summary.meanEnergy.toFixed(1)}</span>`;
}

function renderComparison() {
  const runs = state.runs;
  $('comparison-meta').textContent = `${runs.length} captured`;
  $('comparison-runs').innerHTML = runs.length
    ? runs.map((r) => `<div class="em-run-card em-run-${r.colorIndex}"><div><strong>${esc(r.label)}</strong><br /><span class="mono em-count">step ${fmtInt(r.summary.step)} · pop ${fmtInt(r.summary.population)} · seed ${r.seed}</span></div><button type="button" class="em-remove-btn" data-delete-run="${esc(r.id)}" aria-label="Delete captured run ${esc(r.label)}">✕</button></div>`).join('')
    : '<p class="em-empty">No runs captured yet. Capture the current trajectory, change seed or protocol, run again, then compare.</p>';
  $('comparison-table').innerHTML = runs.length ? buildComparisonTableHtml(runs) : '<p class="em-empty">Run a simulation, capture it, change the seed or protocol, run again and capture again to compare final populations, traits, resources and events side by side.</p>';
}

function buildComparisonTableHtml(runs) {
  const rows = [
    ['Scenario', (r) => r.summary.scenarioName],
    ['Seed', (r) => String(r.seed)],
    ['Step', (r) => fmtInt(r.summary.step)],
    ['Population', (r) => fmtInt(r.summary.population)],
    ['Peak population', (r) => fmtInt(r.summary.peakPopulation)],
    ['Births total', (r) => fmtInt(r.summary.birthsTotal)],
    ['Deaths total', (r) => fmtInt(r.summary.deathsTotal)],
    ['Food available', (r) => fmtPct(r.summary.foodFraction)],
    ['Mean speed', (r) => r.summary.meanSpeed.toFixed(3)],
    ['Mean sensing', (r) => r.summary.meanSense.toFixed(2)],
    ['Mean metabolism', (r) => r.summary.meanMetabolism.toFixed(3)],
    ['Mean repro investment', (r) => r.summary.meanReproduction.toFixed(3)],
    ['Mean generation', (r) => r.summary.meanGeneration.toFixed(2)],
    ['Living lineages', (r) => fmtInt(r.summary.lineageCount)],
    ['Events', (r) => r.summary.events.length ? r.summary.events.map((e) => `${e.label}@${e.step}`).join('; ') : 'none'],
  ];
  const head = `<div class="em-compare-row em-compare-head"><span>Metric</span>${runs.map((r, i) => `<span>${esc(r.label)}</span>`).join('')}</div>`;
  const body = rows.map(([label, fn]) => `<div class="em-compare-row"><span>${esc(label)}</span>${runs.map((r) => `<span class="mono">${esc(fn(r))}</span>`).join('')}</div>`).join('');
  return head + body;
}

function captureRun() {
  if (!state.snapshot || !state.telemetry.length) {
    setStatus($('scenario-status'), 'No trajectory to capture yet — wait for telemetry samples.', 'error');
    return;
  }
  const sc = state.runScenario || state.scenario;
  const summary = buildRunSummary(sc, state.telemetry, state.snapshot.meta, state.snapshot.summary);
  const colorIndex = state.capturedCounter % CAPTURE_COLORS.length;
  state.capturedCounter += 1;
  const run = {
    id: `run-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
    label: `${sc.name} · seed ${sc.seed} · step ${summary.step}`,
    scenarioId: sc.id,
    scenarioName: sc.name,
    seed: sc.seed,
    step: summary.step,
    summary,
    series: downsampleSeries(state.telemetry, 140).map((r) => ({ step: r.step, population: r.population })),
    colorIndex,
    color: CAPTURE_COLORS[colorIndex],
    capturedAt: new Date().toISOString(),
  };
  if (state.runs.length >= 3) state.runs.shift();
  state.runs.push(run);
  renderComparison();
  state.needChartDraw = true;
  maybeDrawCharts(true);
  setStatus($('scenario-status'), `Captured “${run.label}” for comparison (${state.runs.length}/3).`, 'ok');
}

function clearRuns() {
  state.runs = [];
  renderComparison();
  state.needChartDraw = true;
  maybeDrawCharts(true);
}

/* ---------------- charts ---------------- */

function maybeDrawCharts(force = false) {
  const now = performance.now();
  if (!force && now - state.lastChartDraw < 260) return;
  state.lastChartDraw = now;
  const canvasEco = $('chart-ecology');
  const canvasTrait = $('chart-traits');
  if (!canvasEco || !canvasTrait) return;
  try {
    drawEcologyChart(canvasEco, state.telemetry, {
      events: state.events,
      compares: state.runs,
      scenario: state.runScenario || state.scenario,
    });
    drawTraitHistograms(canvasTrait, state.snapshot, TRAIT_BOUNDS);
  } catch {
    // canvases may be zero-sized while hidden/layout; next tick redraws
  }
  state.needChartDraw = false;
}

/* ---------------- reproducibility, benchmarks & telemetry ---------------- */

function updateReproReceipt() {
  const sc = state.runScenario || state.scenario;
  $('receipt-engine').textContent = ENGINE_VERSION;
  $('receipt-seed').textContent = String(sc.seed);
  $('receipt-hash').textContent = hex32(scenarioHash(sc));
  $('receipt-state-hash').textContent = state.snapshot ? hex32(state.snapshot.meta.stateHash) : '—';
}

function renderTelemetryPanel() {
  updateReproReceipt();
  const sc = state.runScenario || state.scenario;
  const meta = state.snapshot?.meta;
  const init = state.initInfo;
  const manifest = state.wasmManifest;
  const wasmBytes = state.wasmBytes || manifest?.wasmBytes;
  $('tel-wasm').textContent = `${fmtBytes(wasmBytes)} Rust→WASM core (abi 1) · WASM linear memory ${fmtBytes(meta?.memoryBytes || state.memoryBytes)}${manifest ? ` · sha256 ${manifest.wasmSha256.slice(0, 12)}…` : ''} · no external dependencies`;
  $('tel-init').textContent = init
    ? `${fmtMs(init.initMs)} core init total (WASM load/compile ${fmtMs(init.wasmLoadMs)}) · first worker load; resets reuse the instantiated module`
    : 'Loading core on first run…';
  const simRate = meta?.stepsPerSecond || state.simStats.stepsPerSecond;
  $('tel-sim').textContent = state.ready
    ? `${state.running ? 'running' : state.extinct ? 'extinct' : 'paused'} · ~${Math.round(simRate)} steps/s in worker · pacing ${state.speed}× (base ${BASE_STEPS_PER_SECOND} ticks/s) · last batch ${state.simStats.lastBatchSteps} ticks in ${fmtMs(state.simStats.lastBatchMs)}`
    : '—';
  $('tel-render').textContent = `${state.renderStats.avgMs ? state.renderStats.avgMs.toFixed(2) : '—'} ms avg draw · ${state.renderStats.fps ? state.renderStats.fps.toFixed(0) : '0'} fps (Canvas 2D main thread; measured separately from simulation throughput)`;
  const mem = performance.memory;
  const heapText = mem && typeof mem.usedJSHeapSize === 'number'
    ? `JS heap ${fmtBytes(mem.usedJSHeapSize)} / ${fmtBytes(mem.jsHeapSizeLimit)} (browser-exposed)`
    : 'JS heap API unavailable in this browser';
  $('tel-memory').textContent = `${heapText} · WASM linear memory ${fmtBytes(meta?.memoryBytes || state.memoryBytes)} · population ceiling ${sc.population.max} (hard cap 2048) · world grid ${sc.world.gridDim}²`;
  $('tel-population').textContent = `${fmtInt(meta?.population ?? 0)} living / ceiling ${fmtInt(sc.population.max)} · initial ${fmtInt(sc.population.initial)} · lifespan ${fmtInt(sc.population.lifespan)} ticks · max model population 2048`;
  const summary = state.snapshot?.summary;
  $('tel-lineages').textContent = summary
    ? `${summary.lineageCount} living lineages · max generation ${summary.maxGeneration} · mean generation ${summary.meanGeneration.toFixed(2)} · mean speed ${summary.meanSpeed.toFixed(2)} · sensing ${summary.meanSense.toFixed(1)}`
    : '—';
  const receipt = state.replayReceipt;
  $('tel-repro').textContent = receipt?.verified
    ? `Verified deterministic replay · ${receipt.steps} steps · state ${hex32(receipt.stateHash)} · snapshot ${hex32(receipt.snapshotHash)} · trajectory ${hex32(receipt.trajectoryHash)} · two independent workers · scenario ${hex32(receipt.scenarioHash)}`
    : receipt?.error
      ? `Replay verification failed: ${receipt.error}`
      : 'Not verified yet. Use “Verify deterministic replay” to compare two independent workers.';
  $('tel-ai').textContent = 'No AI calls during simulation. Optional drafting sends only your research question and (if enabled) current scenario parameters to OpenRouter; AI never controls organisms.';
  $('btn-export-csv').disabled = state.telemetry.length < 2;
  $('btn-capture-run').disabled = !state.telemetry.length || !state.snapshot;
  $('btn-clear-runs').disabled = !state.runs.length;
  $('btn-verify-replay').disabled = state.replayRunning;
  $('btn-run-benchmark').disabled = state.benchmarkRunning;
}

async function runReplayVerification(stepsArg = null) {
  if (state.replayRunning) return null;
  const rawSteps = stepsArg != null ? stepsArg : $('replay-steps').value;
  const steps = clamp(Math.round(Number(rawSteps) || 300), 1, 10000);
  if (stepsArg == null) $('replay-steps').value = steps;
  const parsed = parseScenario(state.scenario);
  const scenario = parsed.ok ? parsed.scenario : cloneScenario(state.scenario);
  state.replayRunning = true;
  renderTelemetryPanel();
  setStatus($('replay-status'), `Running two independent workers for ${steps} fixed steps with seed ${scenario.seed}…`);
  const makeSup = () => createWorkerSupervisor({ url: '/experiments/emergence-lab/src/lab-worker.js', workerOptions: { type: 'module' }, name: 'emergence-replay' });
  const s1 = makeSup();
  const s2 = makeSup();
  try {
    const payload = { type: 'replay-check', scenario, steps };
    const [a, b] = await Promise.all([
      s1.request(payload, { timeoutMs: 45000 }),
      s2.request(payload, { timeoutMs: 45000 }),
    ]);
    const r1 = a.result;
    const r2 = b.result;
    const hashFields = ['stateHash', 'snapshotHash', 'trajectoryHash', 'telemetryDigest'];
    const hashesMatch = hashFields.every((k) => r1[k] === r2[k]);
    const statsMatch = r1.stats.step === r2.stats.step
      && r1.stats.population === r2.stats.population
      && r1.stats.birthsTotal === r2.stats.birthsTotal
      && r1.stats.deathsTotal === r2.stats.deathsTotal
      && Math.abs(r1.stats.foodTotal - r2.stats.foodTotal) < 1e-5;
    const verified = hashesMatch && statsMatch;
    const receipt = {
      verified, steps,
      engineVersion: ENGINE_VERSION,
      scenarioHash: scenarioHash(scenario),
      seed: scenario.seed,
      stateHash: r1.stateHash >>> 0,
      snapshotHash: r1.snapshotHash >>> 0,
      trajectoryHash: r1.trajectoryHash >>> 0,
      telemetryDigest: r1.telemetryDigest >>> 0,
      stateHashB: r2.stateHash >>> 0,
      snapshotHashB: r2.snapshotHash >>> 0,
      population: r1.stats.population,
      birthsTotal: r1.stats.birthsTotal,
      deathsTotal: r1.stats.deathsTotal,
      elapsedMs: Math.max(r1.elapsedMs, r2.elapsedMs),
      comparedAt: new Date().toISOString(),
    };
    state.replayReceipt = receipt;
    if (verified) {
      setStatus($('replay-status'), `Deterministic replay verified: ${steps} steps · state ${hex32(receipt.stateHash)} · snapshot ${hex32(receipt.snapshotHash)} · trajectory ${hex32(receipt.trajectoryHash)} · telemetry ${hex32(receipt.telemetryDigest)} identical across two independent workers (${fmtMs(receipt.elapsedMs)}).`, 'ok');
    } else {
      setStatus($('replay-status'), `Replay mismatch: state ${hex32(receipt.stateHash)} vs ${hex32(receipt.stateHashB)} · snapshot ${hex32(receipt.snapshotHash)} vs ${hex32(receipt.snapshotHashB)}. Reproducibility claim not met.`, 'error');
    }
    return receipt;
  } catch (err) {
    state.replayReceipt = { verified: false, error: err instanceof Error ? err.message : String(err), steps, engineVersion: ENGINE_VERSION };
    setStatus($('replay-status'), `Replay verification failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return state.replayReceipt;
  } finally {
    s1.dispose();
    s2.dispose();
    state.replayRunning = false;
    renderTelemetryPanel();
  }
}

function renderBenchmarkTable() {
  const r = state.benchmarkResult;
  if (!r) {
    $('benchmark-table').innerHTML = '';
    return;
  }
  const ratio = r.js.stepsPerSecond ? r.wasm.stepsPerSecond / r.js.stepsPerSecond : 0;
  const row = (label, x) => `<div class="em-bench-row"><strong>${esc(label)}</strong><span class="mono">${fmtMs(x.initMs)}</span><span class="mono">${fmtMs(x.runMs)}</span><span class="mono">${Math.round(x.stepsPerSecond).toLocaleString('en-US')} /s</span><span class="mono">${fmtInt(x.population)}</span><span class="mono">sp ${x.meanSpeed.toFixed(2)} · se ${x.meanSense.toFixed(1)} · me ${x.meanMetabolism.toFixed(2)}</span><span class="mono">${fmtBytes(x.memoryBytes)}</span></div>`;
  $('benchmark-table').innerHTML = `<div class="em-bench-row em-bench-head"><span>Implementation</span><span>Init</span><span>${fmtInt(r.steps)} steps</span><span>Throughput</span><span>Final pop</span><span>Mean traits</span><span>Memory</span></div>${row('WASM (Rust core)', r.wasm)}${row('Typed-array JS baseline', r.js)}<p class="em-bench-note mono">WASM / JS throughput ratio: ${ratio.toFixed(2)}× · fixed-step simulation only (no rendering) · JS baseline uses its own 32-bit PRNG and typed-array implementation, similar dynamics but not bit-identical.</p>`;
}

async function runBenchmark(stepsArg = null) {
  if (state.benchmarkRunning) return null;
  const rawSteps = stepsArg != null ? stepsArg : $('bench-steps').value;
  const steps = clamp(Math.round(Number(rawSteps) || 1200), 100, 10000);
  if (stepsArg == null) $('bench-steps').value = steps;
  const parsed = parseScenario(state.scenario);
  const scenario = parsed.ok ? parsed.scenario : cloneScenario(state.scenario);
  state.benchmarkRunning = true;
  renderTelemetryPanel();
  setStatus($('benchmark-status'), `Benchmarking ${fmtInt(steps)} fixed steps: Rust/WASM vs typed-array JS in one isolated worker (no rendering)…`);
  const sup = createWorkerSupervisor({ url: '/experiments/emergence-lab/src/lab-worker.js', workerOptions: { type: 'module' }, name: 'emergence-benchmark' });
  try {
    const res = await sup.request({ type: 'benchmark', scenario, steps }, { timeoutMs: 90000 });
    state.benchmarkResult = res.result;
    renderBenchmarkTable();
    const r = res.result;
    const ratio = r.js.stepsPerSecond ? r.wasm.stepsPerSecond / r.js.stepsPerSecond : 0;
    setStatus($('benchmark-status'), `Benchmark complete: WASM ${Math.round(r.wasm.stepsPerSecond).toLocaleString('en-US')} steps/s vs JS ${Math.round(r.js.stepsPerSecond).toLocaleString('en-US')} steps/s (${ratio.toFixed(2)}×) at ${fmtInt(r.steps)} steps, no rendering. Final populations: WASM ${fmtInt(r.wasm.population)}, JS ${fmtInt(r.js.population)}.`, 'ok');
    return r;
  } catch (err) {
    setStatus($('benchmark-status'), `Benchmark failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return null;
  } finally {
    sup.dispose();
    state.benchmarkRunning = false;
    renderTelemetryPanel();
  }
}

function exportCsv() {
  if (state.telemetry.length < 2) {
    setStatus($('scenario-status'), 'No time-series rows to export yet.', 'error');
    return;
  }
  const sc = state.runScenario || state.scenario;
  const csv = formatTelemetryCsv(state.telemetry);
  downloadTextFile(csv, `emergence-${sc.id}-seed${sc.seed}.csv`, 'text/csv;charset=utf-8');
  setStatus($('scenario-status'), `Exported ${fmtInt(state.telemetry.length)} telemetry rows (fixed 10-step sampling) for “${sc.name}”, seed ${sc.seed}.`, 'ok');
}

function renderAllUi() {
  renderScenarioPresets();
  renderProtocolFields();
  renderSavedScenarios();
  renderPlaybackState();
  updateStageAndPanels();
  updateKpiAndEvents();
  renderBenchmarkTable();
  renderTelemetryPanel();
  maybeDrawCharts(true);
}

/* ---------------- view controls ---------------- */

function viewCenter() {
  const ws = state.snapshot?.meta.worldSize || state.scenario.world.size || 512;
  return { ws, width: $('world-canvas').getBoundingClientRect().width, height: $('world-canvas').getBoundingClientRect().height };
}

function zoomAt(cssX, cssY, factor) {
  if (!state.snapshot) return;
  const { ws } = viewCenter();
  const renderer = ensureRenderer();
  const size = renderer.cssSize();
  const before = renderer.screenToWorld(state.view, ws, cssX, cssY);
  const nextZoom = clamp(state.view.zoom * factor, 0.6, 8);
  if (nextZoom === state.view.zoom) return;
  const baseScale = (Math.min(size.width, size.height) * 0.92) / ws;
  state.view.zoom = nextZoom;
  state.view.cx = before.x - (cssX - size.width / 2) / (baseScale * nextZoom);
  state.view.cy = before.y - (cssY - size.height / 2) / (baseScale * nextZoom);
  state.viewDirty = true;
  updateViewReadout();
}

function zoomByButton(factor) {
  const size = ensureRenderer().cssSize();
  zoomAt(size.width / 2, size.height / 2, factor);
}

function resetView() {
  const ws = state.snapshot?.meta.worldSize || state.scenario.world.size || 512;
  state.view = { cx: ws / 2, cy: ws / 2, zoom: 1 };
  state.viewDirty = true;
  updateViewReadout();
}

function wireCanvasInteractions() {
  const canvas = $('world-canvas');
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (!state.snapshot) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, startCx: state.view.cx, startCy: state.view.cy, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) {
      const { ws } = viewCenter();
      const size = ensureRenderer().cssSize();
      const baseScale = (Math.min(size.width, size.height) * 0.92) / ws;
      const worldPerPx = 1 / (baseScale * state.view.zoom);
      state.view.cx = clamp(drag.startCx - dx * worldPerPx, -ws * 0.3, ws * 1.3);
      state.view.cy = clamp(drag.startCy - dy * worldPerPx, -ws * 0.3, ws * 1.3);
      state.viewDirty = true;
    }
  });
  const endDrag = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (e.type === 'pointerup' && !d.moved && state.snapshot) {
      const rect = canvas.getBoundingClientRect();
      const id = ensureRenderer().hitTest(state.snapshot, state.view, e.clientX - rect.left, e.clientY - rect.top, 18);
      if (id != null) selectOrganism(id);
      else selectOrganism(null);
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    if (!state.snapshot) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0014));
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    if (!state.snapshot) return;
    const size = ensureRenderer().cssSize();
    const ws = state.snapshot.meta.worldSize || 512;
    const baseScale = (Math.min(size.width, size.height) * 0.92) / ws;
    const step = 36 / (baseScale * state.view.zoom);
    let handled = true;
    if (e.key === 'ArrowLeft') state.view.cx -= step;
    else if (e.key === 'ArrowRight') state.view.cx += step;
    else if (e.key === 'ArrowUp') state.view.cy -= step;
    else if (e.key === 'ArrowDown') state.view.cy += step;
    else if (e.key === '+' || e.key === '=') zoomByButton(1.25);
    else if (e.key === '-' || e.key === '_') zoomByButton(0.8);
    else if (e.key === '0') resetView();
    else handled = false;
    if (handled) {
      e.preventDefault();
      if (e.key.startsWith('Arrow')) {
        state.view.cx = clamp(state.view.cx, -ws * 0.3, ws * 1.3);
        state.view.cy = clamp(state.view.cy, -ws * 0.3, ws * 1.3);
        state.viewDirty = true;
      }
    }
  });
}

/* ---------------- events & boot ---------------- */

function wireEvents() {
  // Playback
  $('btn-pause').addEventListener('click', togglePause);
  $('btn-step').addEventListener('click', singleStep);
  $('btn-restart').addEventListener('click', restartRun);
  $('btn-apply-restart').addEventListener('click', restartRun);
  $('speed-group').addEventListener('click', (e) => {
    const btn = e.target.closest('.em-speed-btn');
    if (btn) setSpeed(Number(btn.dataset.speed));
  });

  // Protocol inputs
  const ids = [...Object.keys(CONTROL_MAP), 'ctrl-ramp-enabled', 'ctrl-ramp-start', 'ctrl-ramp-end', 'ctrl-ramp-to'];
  for (const id of ids) {
    const el = $(id);
    if (el) el.addEventListener('change', (e) => handleProtocolChange(e.target));
  }
  $('btn-randomize-seed').addEventListener('click', randomSeed);
  $('btn-reset-preset').addEventListener('click', () => {
    const sc = getScenario(state.scenarioId === 'custom' ? 'garden-of-plenty' : state.scenarioId);
    loadPreset(sc.id, { autoRun: true });
  });
  $('btn-add-event').addEventListener('click', addEventFromControls);
  $('events-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-event]');
    if (btn) removeEvent(Number(btn.dataset.removeEvent));
  });

  // Scenario presets, files & saved
  $('scenario-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scenario]');
    if (btn) loadPreset(btn.dataset.scenario, { autoRun: true });
  });
  $('btn-save-scenario').addEventListener('click', saveScenario);
  $('btn-export-scenario').addEventListener('click', exportScenario);
  const importInput = $('scenario-import');
  importInput.addEventListener('change', async (e) => {
    await importScenarioFile(e.target.files?.[0]);
    e.target.value = '';
  });
  $('saved-scenarios').addEventListener('click', (e) => {
    const saved = loadSavedScenarios();
    const load = e.target.closest('[data-saved-load]');
    const exp = e.target.closest('[data-saved-export]');
    const del = e.target.closest('[data-saved-delete]');
    if (load) {
      const entry = saved.find((x) => x.id === load.dataset.savedLoad);
      if (!entry) return;
      state.scenarioId = 'custom';
      state.scenario = cloneScenario(entry.scenario);
      state.dirty = false;
      renderScenarioPresets();
      renderProtocolFields();
      startSimulation({ autoRun: true });
      setStatus($('scenario-status'), `Loaded saved scenario “${entry.scenario.name}” (seed ${entry.scenario.seed}) — running fresh replicate.`, 'ok');
    } else if (exp) {
      const entry = saved.find((x) => x.id === exp.dataset.savedExport);
      if (entry) exportJsonFile(entry.scenario, `emergence-${entry.scenario.id}-seed${entry.scenario.seed}.scenario.json`);
    } else if (del) {
      writeSavedScenarios(saved.filter((x) => x.id !== del.dataset.savedDelete));
      renderSavedScenarios();
      setStatus($('scenario-status'), 'Saved scenario deleted from this browser.', '');
    }
  });

  // AI drafting
  $('btn-ai-generate').addEventListener('click', generateAiDraft);
  $('btn-ai-apply').addEventListener('click', applyAiDraft);
  $('btn-ai-reject').addEventListener('click', rejectAiDraft);

  // Replay & benchmark
  $('btn-verify-replay').addEventListener('click', () => runReplayVerification());
  $('btn-run-benchmark').addEventListener('click', () => runBenchmark());

  // CSV / captures / comparisons
  $('btn-export-csv').addEventListener('click', exportCsv);
  $('btn-capture-run').addEventListener('click', captureRun);
  $('btn-clear-runs').addEventListener('click', clearRuns);
  $('comparison-runs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-delete-run]');
    if (!btn) return;
    state.runs = state.runs.filter((r) => r.id !== btn.dataset.deleteRun);
    renderComparison();
    state.needChartDraw = true;
    maybeDrawCharts(true);
  });

  // View controls
  $('color-mode').addEventListener('change', (e) => {
    state.colorMode = e.target.value;
    state.viewDirty = true;
    renderColorLegend();
    updateStageLegend();
  });
  $('toggle-sense-rings').addEventListener('change', (e) => {
    state.showSenseRings = e.target.checked;
    state.viewDirty = true;
    updateStageLegend();
  });
  $('btn-zoom-in').addEventListener('click', () => zoomByButton(1.25));
  $('btn-zoom-out').addEventListener('click', () => zoomByButton(0.8));
  $('btn-view-reset').addEventListener('click', resetView);
  wireCanvasInteractions();

  window.addEventListener('resize', () => {
    state.viewDirty = true;
    state.needChartDraw = true;
    maybeDrawCharts(true);
  });
  if (typeof ResizeObserver !== 'undefined') {
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      state.viewDirty = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => maybeDrawCharts(true), 120);
    });
    ro.observe($('world-canvas'));
    ro.observe($('chart-ecology'));
    ro.observe($('chart-traits'));
  }
}

async function boot() {
  wireEvents();
  const sc = parseScenario(cloneScenario(getScenario('garden-of-plenty')));
  if (!sc.ok) throw new Error(sc.errors.join(' '));
  state.scenario = sc.scenario;
  state.runScenario = cloneScenario(sc.scenario);
  state.view = { cx: sc.scenario.world.size / 2, cy: sc.scenario.world.size / 2, zoom: 1 };
  renderAllUi();
  spawnWorker();
  startSimulation({ autoRun: true });
  requestAnimationFrame(renderLoop);
  try {
    const res = await fetch('/assets/lib/emergence/manifest.json');
    if (res.ok) state.wasmManifest = await res.json();
  } catch {
    // manifest optional; init info still reports wasm bytes
  }
  renderTelemetryPanel();
  window.__emergenceLab = {
    get state() {
      return {
        scenario: cloneScenario(state.scenario),
        runScenario: state.runScenario ? cloneScenario(state.runScenario) : null,
        scenarioId: state.scenarioId,
        dirty: state.dirty,
        ready: state.ready,
        running: state.running,
        extinct: state.extinct,
        step: state.snapshot?.meta?.step ?? 0,
        population: state.snapshot?.meta?.population ?? 0,
        speed: state.speed,
        telemetryRows: state.telemetry.length,
        events: cloneScenario(state.events),
        runs: cloneScenario(state.runs.map((r) => ({ id: r.id, label: r.label, summary: r.summary }))),
        replayReceipt: state.replayReceipt,
        benchmarkResult: state.benchmarkResult,
        initInfo: state.initInfo,
        simStats: { ...state.simStats },
        renderStats: { avgMs: state.renderStats.avgMs, fps: state.renderStats.fps },
        view: { ...state.view },
        colorMode: state.colorMode,
        showSenseRings: state.showSenseRings,
        selectedId: state.selectedId,
      };
    },
    getSnapshot: () => state.snapshot,
    getTelemetry: () => state.telemetry,
    verifyReplay: (steps) => runReplayVerification(steps),
    runBenchmark: (steps) => runBenchmark(steps),
    selectOrganism: (id) => selectOrganism(id),
  };
}

boot().catch((err) => {
  setStatus($('engine-status'), `Boot error: ${err instanceof Error ? err.message : String(err)}`, 'error');
});


/* ---------------- First-run guided onboarding ---------------- */
async function emergenceWaitStep(minStep, predicate = null) {
  await waitForCondition(() => {
    const s = window.__emergenceLab?.state;
    if (!s || !s.ready) return false;
    if (s.step < minStep || s.telemetryRows < 2) return false;
    return predicate ? predicate(s) : true;
  }, { timeoutMs: 30000 });
}
async function emergenceCaptureAndWait(prevCount) {
  document.getElementById('btn-capture-run')?.click();
  await waitForCondition(() => (window.__emergenceLab?.state?.runs?.length || 0) > prevCount, { timeoutMs: 8000 });
}
function emergenceRunSummary(run) {
  if (!run) return 'no captured run';
  const s = run.summary || {};
  return `<strong>${run.scenarioName}</strong> at step ${s.step ?? '—'}: population <strong>${s.population ?? '—'}</strong> (peak ${s.peakPopulation ?? '—'}), food ${s.foodFraction != null ? (s.foodFraction * 100).toFixed(1) + '%' : '—'}, mean speed ${s.meanSpeed != null ? Number(s.meanSpeed).toFixed(2) : '—'}, mean sensing ${s.meanSense != null ? Number(s.meanSense).toFixed(1) : '—'}`;
}
setupOnboarding({
  key: 'emergence-lab',
  onStart: async (ob) => {
    const speed8 = document.querySelector('.em-speed-btn[data-speed="8"]');
    if (speed8) speed8.click();
    document.getElementById('btn-clear-runs')?.click();
    await emergenceWaitStep(30, (s) => s.scenarioId === 'garden-of-plenty');
    await emergenceCaptureAndWait(0);
    const droughtBtn = document.querySelector('[data-scenario="the-drought"]');
    if (!droughtBtn) throw new Error('The Drought preset button was not rendered.');
    droughtBtn.click();
    await emergenceWaitStep(30, (s) => s.scenarioId === 'the-drought');
    await emergenceCaptureAndWait(1);
    const runs = window.__emergenceLab?.state?.runs || [];
    const baseline = runs.find((r) => r.scenarioId === 'garden-of-plenty');
    const drought = runs.find((r) => r.scenarioId === 'the-drought');
    const live = window.__emergenceLab.state;
    ob.setStatus('Baseline and drought runs captured for comparison.', 'ok');
    ob.setResult(`<p><strong>What you are watching:</strong> each dot in the field is one organism competing for food. Organisms inherit traits — speed, sensing range, metabolism and reproductive investment — and those traits affect how much energy they spend and how many offspring they leave. The population line, available food and trait histograms update as the fixed-step simulation runs.</p><p><strong>What happened in the guided comparison:</strong><br />• ${emergenceRunSummary(baseline)}<br />• ${emergenceRunSummary(drought)}</p><p><strong>How to read it:</strong> “The Drought” keeps the same basic habitat but ramps resource regeneration down to 12% between steps 160 and 1400, so organisms have less food over time. Compare population and trait distributions rather than assuming a single outcome: a population may shrink, adapt via different trait mixtures, or collapse. Current live field: step ${live.step}, population ${live.population}. Use the comparison table below to inspect final population, food, traits and recorded events side by side; these are artificial-life demonstrations, not real ecological predictions.</p>`);
  },
  onVariant: async (ob) => {
    const speed16 = document.querySelector('.em-speed-btn[data-speed="16"]');
    if (speed16) speed16.click();
    const prevRuns = window.__emergenceLab?.state?.runs?.length || 0;
    const shockBtn = document.querySelector('[data-scenario="great-extinction"]');
    if (!shockBtn) throw new Error('The Great Extinction preset button was not rendered.');
    shockBtn.click();
    await emergenceWaitStep(460, (s) => s.scenarioId === 'great-extinction' && (s.events || []).length > 0);
    await emergenceCaptureAndWait(prevRuns);
    const runs = window.__emergenceLab?.state?.runs || [];
    const latest = runs[runs.length - 1];
    const live = window.__emergenceLab.state;
    ob.setVariantStatus('Captured the resource-shock run for comparison.', 'ok');
    ob.setVariantResult(`<p><strong>What changed:</strong> “The Great Extinction” removes 96% of standing food and reduces regeneration to 25% at step 450. The guide fast-forwarded the pacing to 16× so you can reach the bottleneck quickly; the underlying fixed-step trajectory depends on the seed, not the playback speed.</p><p><strong>Outcome captured:</strong> ${emergenceRunSummary(latest)}. Recorded events: ${(live.events || []).map((e) => `${e.label} at step ${e.step}`).join('; ') || 'bottleneck event detected'}. Compare this run with the earlier baseline and drought in the comparison table: a sharp population drop or trait shift is evidence about this model and seed, not proof about wild ecosystems.</p>`);
  },
});
