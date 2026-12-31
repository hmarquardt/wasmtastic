/**
 * WT-005 Emergence Lab simulation worker (module worker).
 * Owns the Rust/WASM core; runs fixed-step simulation independently of rendering.
 * Snapshots are sent at ~30 Hz; telemetry sampled every 10 fixed steps.
 */
import { BASE_STEPS_PER_SECOND, TELEMETRY_EVERY_STEPS, parseScenario } from './model.js';
import { createWasmEngine } from './wasm-core.js';
import { makeTelemetryRow } from './telemetry.js';

let engine = null;
let wasmBytes = 0;
let initMs = 0;
let wasmLoadMs = 0;
let scenario = null;
let running = false;
let speed = 2;
let timer = null;
let accumulator = 0;
let lastWall = 0;
let lastSnapshotWall = 0;
let nextSampleStep = TELEMETRY_EVERY_STEPS;
let prevRow = null;
let pendingRows = [];
let lastTelemetryFlush = 0;
let lastBatchMs = 0;
let lastBatchSteps = 0;
let rateWindowStart = 0;
let rateWindowSteps = 0;
let smoothedStepsPerSec = 0;
let extinct = false;
let runToken = 0;

async function ensureEngine() {
  if (engine) return engine;
  const loadStart = performance.now();
  const res = await fetch('/assets/lib/emergence/emergence_core.wasm', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Failed to fetch Emergence WASM core (HTTP ${res.status}).`);
  const bytes = await res.arrayBuffer();
  wasmBytes = bytes.byteLength;
  const result = await WebAssembly.instantiate(bytes, {});
  const instance = result.instance || result;
  engine = createWasmEngine(instance.exports);
  wasmLoadMs = performance.now() - loadStart;
  return engine;
}

function telemetrySample() {
  const meta = engine.stats();
  const summary = engine.summarize();
  const row = makeTelemetryRow(meta.step, meta, summary, prevRow);
  prevRow = row;
  return row;
}

function flushTelemetry(force = false) {
  const now = performance.now();
  if (!pendingRows.length) {
    lastTelemetryFlush = now;
    return;
  }
  if (force || pendingRows.length >= 5 || now - lastTelemetryFlush >= 100) {
    const rows = pendingRows;
    pendingRows = [];
    self.postMessage({ type: 'telemetry', rows, runToken });
    lastTelemetryFlush = now;
  }
}

function emitSnapshot() {
  const snap = engine.snapshot();
  const summary = engine.summarize();
  const meta = {
    ...snap.meta,
    running,
    speed,
    extinct,
    stepsPerSecond: smoothedStepsPerSec,
    lastBatchMs,
    lastBatchSteps,
    lineages: summary.lineages.slice(0, 8),
    lineageCount: summary.lineageCount,
    memoryBytes: engine.memoryBytes(),
  };
  self.postMessage(
    { type: 'snapshot', runToken, snapshot: { meta, orgs: snap.orgs, food: snap.food, summary } },
    [snap.orgs.buffer, snap.food.buffer],
  );
}

function emitStatus(extra = {}) {
  self.postMessage({
    type: 'status',
    runToken,
    status: {
      running, speed, extinct,
      step: engine ? engine.stats().step : 0,
      population: engine ? engine.stats().population : 0,
      ...extra,
    },
  });
}

function advanceSteps(count) {
  let remaining = count;
  while (remaining > 0) {
    const cur = engine.stats().step;
    const toSample = Math.max(1, nextSampleStep - cur);
    const chunk = Math.min(remaining, toSample);
    engine.step(chunk);
    remaining -= chunk;
    const nowStep = cur + chunk;
    if (nowStep >= nextSampleStep) {
      pendingRows.push(telemetrySample());
      nextSampleStep += TELEMETRY_EVERY_STEPS;
      if (nowStep >= nextSampleStep) nextSampleStep = Math.floor(nowStep / TELEMETRY_EVERY_STEPS) * TELEMETRY_EVERY_STEPS + TELEMETRY_EVERY_STEPS;
    }
  }
}

function sampleFinalIfExtinct() {
  if (!engine) return;
  const st = engine.stats();
  if (st.population === 0 && (!prevRow || prevRow.step !== st.step)) {
    pendingRows.push(telemetrySample());
  }
}

function stopTimer() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleTick() {
  stopTimer();
  if (!running) return;
  timer = setTimeout(tick, 16);
}

const MAX_BATCH_PER_TICK = 900;

function tick() {
  timer = null;
  if (!running || !engine) return;
  const now = performance.now();
  let dt = now - lastWall;
  lastWall = now;
  if (dt < 0) dt = 0;
  if (dt > 250) dt = 250; // avoid huge catch-up after tab throttling
  accumulator += (dt / 1000) * BASE_STEPS_PER_SECOND * speed;
  let steps = Math.floor(accumulator);
  accumulator -= steps;
  if (steps > MAX_BATCH_PER_TICK) {
    steps = MAX_BATCH_PER_TICK;
    accumulator = 0;
  }
  if (steps > 0) {
    if (rateWindowStart === 0) rateWindowStart = now;
    const t0 = performance.now();
    advanceSteps(steps);
    const batchMs = performance.now() - t0;
    lastBatchMs = batchMs;
    lastBatchSteps = steps;
    rateWindowSteps += steps;
    const elapsed = now - rateWindowStart;
    if (elapsed >= 800) {
      const rate = rateWindowSteps / (elapsed / 1000);
      smoothedStepsPerSec = smoothedStepsPerSec ? smoothedStepsPerSec * 0.35 + rate * 0.65 : rate;
      rateWindowStart = now;
      rateWindowSteps = 0;
    } else if (batchMs > 0.05) {
      const inst = steps / (batchMs / 1000);
      smoothedStepsPerSec = smoothedStepsPerSec ? smoothedStepsPerSec * 0.85 + inst * 0.15 : inst;
    }
  }
  if (now - lastSnapshotWall >= 33) {
    emitSnapshot();
    lastSnapshotWall = now;
  }
  flushTelemetry(false);
  const st = engine.stats();
  if (st.population === 0) {
    sampleFinalIfExtinct();
    running = false;
    extinct = true;
    flushTelemetry(true);
    emitSnapshot();
    flushTelemetry(true);
    emitStatus({ extinct: true, note: 'Extinction: no living organisms remain.' });
    return;
  }
  scheduleTick();
}

async function handleInit(msg) {
  stopTimer();
  const token = msg.runToken ?? 0;
  runToken = token;
  running = false;
  extinct = false;
  const parsed = parseScenario(msg.scenario);
  if (!parsed.ok) throw new Error(parsed.errors.join(' '));
  const nextScenario = parsed.scenario;
  const t0 = performance.now();
  await ensureEngine();
  if (runToken !== token) return;
  scenario = nextScenario;
  engine.init(scenario);
  if (runToken !== token) return;
  initMs = performance.now() - t0;
  accumulatedReset();
  // Initial sample at step 0.
  prevRow = null;
  pendingRows = [telemetrySample()];
  flushTelemetry(true);
  emitSnapshot();
  self.postMessage({
    type: 'ready',
    runToken,
    ready: {
      initMs, wasmLoadMs, wasmBytes, memoryBytes: engine.memoryBytes(),
      abiVersion: engine.abiVersion,
      step: 0, population: engine.stats().population,
      autoRun: Boolean(msg.autoRun), speed,
      extinct: false,
    },
  });
  if (msg.autoRun) {
    running = true;
    lastWall = performance.now();
    lastSnapshotWall = 0;
    rateWindowStart = performance.now();
    rateWindowSteps = 0;
    smoothedStepsPerSec = 0;
    emitStatus();
    scheduleTick();
  } else {
    emitStatus();
  }
}

function accumulatedReset() {
  accumulator = 0;
  nextSampleStep = TELEMETRY_EVERY_STEPS;
  pendingRows = [];
  lastBatchMs = 0;
  lastBatchSteps = 0;
  rateWindowStart = 0;
  rateWindowSteps = 0;
  smoothedStepsPerSec = 0;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      await handleInit(msg);
      return;
    }
    if (!engine || !scenario) throw new Error('Simulation not initialized.');
    if (msg.type === 'run') {
      if (msg.running) {
        if (engine.stats().population === 0) {
          running = false;
          emitStatus({ note: 'Cannot resume: population is extinct.' });
          return;
        }
        if (!running) {
          running = true;
          lastWall = performance.now();
          rateWindowStart = performance.now();
          rateWindowSteps = 0;
          emitStatus();
          scheduleTick();
        }
      } else {
        running = false;
        stopTimer();
        emitSnapshot();
        flushTelemetry(true);
        emitStatus();
      }
      return;
    }
    if (msg.type === 'speed') {
      speed = Math.max(1, Math.min(16, Number(msg.multiplier) || 1));
      emitStatus();
      return;
    }
    if (msg.type === 'step') {
      if (running) {
        running = false;
        stopTimer();
      }
      const count = Math.max(1, Math.min(10000, Math.round(Number(msg.count) || 1)));
      const t0 = performance.now();
      advanceSteps(count);
      lastBatchMs = performance.now() - t0;
      lastBatchSteps = count;
      if (engine.stats().population === 0) {
        sampleFinalIfExtinct();
        extinct = true;
        running = false;
      }
      emitSnapshot();
      flushTelemetry(true);
      emitStatus();
      return;
    }
    if (msg.type === 'snapshot') {
      emitSnapshot();
      flushTelemetry(true);
      return;
    }
    self.postMessage({ type: 'error', runToken, error: `Unknown worker message type: ${msg.type}` });
  } catch (err) {
    running = false;
    stopTimer();
    self.postMessage({ type: 'error', runToken, error: err && err.message ? err.message : String(err) });
  }
};
