/**
 * Ephemeral request/response worker for deterministic replay verification and
 * WASM vs typed-array JS benchmarks. Driven by workbench-kit's supervisor.
 */
import { parseScenario, TELEMETRY_EVERY_STEPS } from './model.js';
import { createWasmEngine } from './wasm-core.js';
import { createJsEngine } from './js-engine.js';
import { makeTelemetryRow } from './telemetry.js';

let wasmModulePromise = null;
async function getWasmModule() {
  if (!wasmModulePromise) {
    wasmModulePromise = (async () => {
      const res = await fetch('/assets/lib/emergence/emergence_core.wasm', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`Failed to fetch Emergence WASM core (HTTP ${res.status}).`);
      const bytes = await res.arrayBuffer();
      return WebAssembly.compile(bytes);
    })();
  }
  return wasmModulePromise;
}

async function freshWasmEngine() {
  const mod = await getWasmModule();
  const instance = await WebAssembly.instantiate(mod, {});
  return { engine: createWasmEngine(instance.exports), wasmBytes: mod ? undefined : 0 };
}

function compressSeriesDigest(rows) {
  let h = 2166136261 >>> 0;
  for (const r of rows) {
    const line = `${r.step}|${r.population}|${r.birthsTotal}|${r.deathsTotal}|${r.foodTotal.toFixed(4)}|${r.meanSpeed.toFixed(5)}|${r.meanSense.toFixed(4)}|${r.meanMetabolism.toFixed(5)}|${r.meanReproduction.toFixed(5)}|${r.lineageCount}`;
    for (let i = 0; i < line.length; i += 1) {
      h ^= line.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  return h >>> 0;
}

async function replayCheck(scenario, steps) {
  const t0 = performance.now();
  const { engine } = await freshWasmEngine();
  const tInit0 = performance.now();
  engine.init(scenario);
  const initMs = performance.now() - tInit0;
  const rows = [];
  let prev = null;
  let sampledStep = 0;
  const chunk = TELEMETRY_EVERY_STEPS;
  const total = Math.max(1, Math.min(100000, Math.round(steps)));
  const tRun0 = performance.now();
  // Sample at fixed intervals and record engine state hash at each interval.
  let trajectoryHash = 2166136261 >>> 0;
  while (sampledStep < total) {
    const n = Math.min(chunk, total - sampledStep);
    engine.step(n);
    sampledStep += n;
    const st = engine.stats();
    const summary = engine.summarize();
    const row = makeTelemetryRow(st.step, st, summary, prev);
    prev = row;
    rows.push(row);
    const mix = st.stateHash >>> 0;
    trajectoryHash ^= mix;
    trajectoryHash = Math.imul(trajectoryHash, 16777619) >>> 0;
  }
  const runMs = performance.now() - tRun0;
  const snap = engine.snapshot();
  const snapshotHash = engine.hashSnapshot(snap);
  const stats = engine.stats();
  return {
    steps: total,
    stateHash: stats.stateHash >>> 0,
    snapshotHash: snapshotHash >>> 0,
    trajectoryHash: trajectoryHash >>> 0,
    telemetryDigest: compressSeriesDigest(rows),
    stats: { ...stats, organisms: snap.meta.population, memoryBytes: engine.memoryBytes() },
    meanTraits: { speed: engine.summarize().meanSpeed, sense: engine.summarize().meanSense, metabolism: engine.summarize().meanMetabolism, reproduction: engine.summarize().meanReproduction },
    elapsedMs: performance.now() - t0,
    initMs,
    runMs,
  };
}

async function benchmark(scenario, steps) {
  const total = Math.max(1, Math.min(50000, Math.round(steps)));
  // WASM fresh instance
  const wasmInit0 = performance.now();
  const { engine: wasm } = await freshWasmEngine();
  wasm.init(scenario);
  const wasmInitMs = performance.now() - wasmInit0;
  const wasmRun0 = performance.now();
  wasm.step(total);
  const wasmMs = performance.now() - wasmRun0;
  const wasmStats = wasm.stats();
  const wasmSummary = wasm.summarize();
  const wasmSnap = wasm.snapshot();
  const wasmHash = wasm.hashSnapshot(wasmSnap);
  const wasmMemory = wasm.memoryBytes();

  // Typed-array JS baseline
  const jsInit0 = performance.now();
  const js = createJsEngine();
  js.init(scenario);
  const jsInitMs = performance.now() - jsInit0;
  const jsRun0 = performance.now();
  js.step(total);
  const jsMs = performance.now() - jsRun0;
  const jsStats = js.stats();
  const jsSummary = js.summarize();
  const jsSnap = js.snapshot();
  const jsHash = js.hashSnapshot(jsSnap);

  return {
    steps: total,
    scenario: { id: scenario.id, name: scenario.name, seed: scenario.seed, initialPopulation: scenario.population.initial, maxPopulation: scenario.population.max },
    wasm: {
      initMs: wasmInitMs,
      runMs: wasmMs,
      stepsPerSecond: total / (wasmMs / 1000),
      population: wasmStats.population,
      foodTotal: wasmStats.foodTotal,
      meanSpeed: wasmSummary.meanSpeed,
      meanSense: wasmSummary.meanSense,
      meanMetabolism: wasmSummary.meanMetabolism,
      meanReproduction: wasmSummary.meanReproduction,
      snapshotHash: wasmHash >>> 0,
      memoryBytes: wasmMemory,
    },
    js: {
      initMs: jsInitMs,
      runMs: jsMs,
      stepsPerSecond: total / (jsMs / 1000),
      population: jsStats.population,
      foodTotal: jsStats.foodTotal,
      meanSpeed: jsSummary.meanSpeed,
      meanSense: jsSummary.meanSense,
      meanMetabolism: jsSummary.meanMetabolism,
      meanReproduction: jsSummary.meanReproduction,
      snapshotHash: jsHash >>> 0,
      memoryBytes: js.memoryBytes(),
    },
    note: 'Throughput benchmark only (fixed-step core, no rendering). JS baseline uses the same rules with typed arrays and its own PRNG; not bit-identical. Results are not a claim of biological validity.',
  };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'replay-check') {
      const parsed = parseScenario(msg.scenario);
      if (!parsed.ok) throw new Error(parsed.errors.join(' '));
      const result = await replayCheck(parsed.scenario, msg.steps);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result });
      return;
    }
    if (msg.type === 'benchmark') {
      const parsed = parseScenario(msg.scenario);
      if (!parsed.ok) throw new Error(parsed.errors.join(' '));
      const result = await benchmark(parsed.scenario, msg.steps);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown lab-worker message type: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err && err.message ? err.message : String(err) });
  }
};
