import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_VERSION, LIMITS, SCENARIO_SCHEMA, SNAPSHOT_STRIDE, TRAIT_BOUNDS,
  parseScenario, flattenScenario, scenarioHash, hex32,
} from '../experiments/emergence-lab/src/model.js';
import { SCENARIOS, cloneScenario, getScenario } from '../experiments/emergence-lab/src/scenarios.js';
import { instantiateWasmFromBytes } from '../experiments/emergence-lab/src/wasm-core.js';
import { createJsEngine } from '../experiments/emergence-lab/src/js-engine.js';
import {
  makeTelemetryRow, summarizeOrgs, detectEvents, formatTelemetryCsv, downsampleSeries,
  buildRunSummary, lineageColor, lineageSwatchClass,
} from '../experiments/emergence-lab/src/telemetry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM = fs.readFileSync(path.join(ROOT, 'experiments', 'emergence-lab', 'emergence_core.wasm'));

function withPatch(base, fn) {
  const copy = cloneScenario(base);
  fn(copy);
  return copy;
}

test('five distinct presets parse and are declaratively configured', () => {
  assert.equal(SCENARIOS.length, 5);
  const ids = SCENARIOS.map((s) => s.id).sort();
  assert.deepEqual(ids, ['evolutionary-pressure', 'garden-of-plenty', 'great-extinction', 'island-hopping', 'the-drought']);
  for (const sc of SCENARIOS) {
    const parsed = parseScenario(sc);
    assert.equal(parsed.ok, true, `${sc.id}: ${parsed.errors.join(' ')}`);
    assert.equal(parsed.scenario.schema, SCENARIO_SCHEMA);
    assert.equal(parsed.scenario.engineVersion, ENGINE_VERSION);
  }
  assert.equal(getScenario('garden-of-plenty').world.distribution, 'uniform');
  assert.equal(getScenario('island-hopping').world.distribution, 'islands');
  assert.equal(getScenario('evolutionary-pressure').world.distribution, 'patches');
  assert.ok(getScenario('the-drought').environment.regenRamp.toMultiplier < 0.5);
  assert.ok(getScenario('great-extinction').environment.events[0].resourceMultiplier <= 0.1);
  assert.ok(getScenario('great-extinction').environment.events[0].atStep > 100);
});

test('scenario schema strictly rejects unknown fields, executable payloads and bad ranges', () => {
  const base = cloneScenario(SCENARIOS[0]);
  assert.equal(parseScenario({ ...base, script: 'alert(1)' }).ok, false);
  assert.equal(parseScenario({ ...base, engineVersion: 'other/9.9' }).ok, false);
  assert.equal(parseScenario({ ...base, schema: 'wrong/v1' }).ok, false);
  assert.equal(parseScenario({ ...base, id: 'Bad ID' }).ok, false);
  assert.equal(parseScenario({ ...base, seed: 0 }).ok, false);
  assert.equal(parseScenario({ ...base, seed: 1.5 }).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.world.size = LIMITS.worldSizeMin - 1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.world.gridDim = LIMITS.gridDimMax + 1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.world.distribution = 'rings'; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.population.initial = s.population.max + 1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.population.initial = LIMITS.initialPopMax + 1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.population.max = LIMITS.maxPopMax + 1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.resources.initialFood = 1.2; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.resources.regenRate = 0.2; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.mutation.probability = 1.1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.mutation.magnitude = 0.9; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.initialTraits.speed.mean = 9; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.initialTraits.sense.spread = -1; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.initialTraits.extra = { mean: 1, spread: 0 }; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.world.organismScript = 'x'; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.environment.events = [{ atStep: 10, resourceMultiplier: 2.5, regenMultiplier: 1, label: 'bad' }]; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.environment.events = Array.from({ length: 9 }, (_, i) => ({ atStep: 10 + i, resourceMultiplier: 0.5, regenMultiplier: 0.5, label: `e${i}` })); })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.environment.regenRamp = { startStep: 500, endStep: 300, toMultiplier: 0.2 }; })).ok, false);
  assert.equal(parseScenario(withPatch(base, (s) => { s.environment.regenRamp = { startStep: 100, endStep: 500, toMultiplier: 3 }; })).ok, false);
});

test('WASM core initializes deterministically and reproduces identical state hashes', async () => {
  const scenario = parseScenario(cloneScenario(SCENARIOS[0])).scenario;
  assert.equal(scenarioHash(scenario), scenarioHash(parseScenario(cloneScenario(SCENARIOS[0])).scenario));
  assert.notEqual(scenarioHash(scenario), scenarioHash(withPatch(scenario, (s) => { s.seed += 1; })));
  const a = await instantiateWasmFromBytes(WASM);
  const b = await instantiateWasmFromBytes(WASM);
  a.init(scenario); b.init(scenario);
  assert.equal(a.stats().population, scenario.population.initial);
  a.step(260); b.step(260);
  const sa = a.stats(); const sb = b.stats();
  assert.equal(sa.step, 260);
  assert.equal(sa.stateHash, sb.stateHash);
  assert.equal(sa.population, sb.population);
  assert.equal(sa.birthsTotal, sb.birthsTotal);
  assert.ok(sa.population > scenario.population.initial, 'abundant garden should grow');
  const snapA = a.snapshot(); const snapB = b.snapshot();
  assert.equal(a.hashSnapshot(snapA), b.hashSnapshot(snapB));
  const c = await instantiateWasmFromBytes(WASM);
  c.init(withPatch(scenario, (s) => { s.seed += 7; }));
  c.step(260);
  assert.notEqual(c.stats().stateHash, sa.stateHash, 'different seeds must diverge');
  const js = createJsEngine(); js.init(scenario); js.step(260);
  assert.ok(js.stats().population > 0);
  assert.notEqual(js.stats().population, undefined);
});

test('energy accounting, population balance and trait bounds stay valid across steps', async () => {
  const scenario = parseScenario(cloneScenario(SCENARIOS[0])).scenario;
  const engine = await instantiateWasmFromBytes(WASM);
  engine.init(scenario);
  const prev = engine.stats();
  const grid = scenario.world.gridDim;
  for (let i = 0; i < 18; i += 1) {
    engine.step(10);
    const st = engine.stats();
    assert.equal(st.population, prev.population + (st.birthsTotal - prev.birthsTotal) - (st.deathsTotal - prev.deathsTotal));
    assert.equal(st.deathsTotal, st.starvationDeaths + st.ageDeaths);
    assert.ok(st.population >= 0 && st.population <= scenario.population.max);
    assert.ok(st.foodTotal >= 0 && st.foodTotal <= grid * grid + 1e-3);
    const snap = engine.snapshot();
    assert.equal(snap.orgs.length, st.population * SNAPSHOT_STRIDE);
    for (let k = 0; k < st.population; k += 1) {
      const o = k * SNAPSHOT_STRIDE;
      const en = snap.orgs[o + 2];
      assert.ok(en > 0 && en <= 160.001, `energy in bounds: ${en}`);
      const sp = snap.orgs[o + 3]; const se = snap.orgs[o + 4]; const me = snap.orgs[o + 5]; const re = snap.orgs[o + 6];
      const eps = 1e-4;
      assert.ok(sp >= TRAIT_BOUNDS.speed.min - eps && sp <= TRAIT_BOUNDS.speed.max + eps);
      assert.ok(se >= TRAIT_BOUNDS.sense.min - eps && se <= TRAIT_BOUNDS.sense.max + eps);
      assert.ok(me >= TRAIT_BOUNDS.metabolism.min - eps && me <= TRAIT_BOUNDS.metabolism.max + eps);
      assert.ok(re >= TRAIT_BOUNDS.reproduction.min - eps && re <= TRAIT_BOUNDS.reproduction.max + eps);
      assert.ok(Number.isFinite(snap.orgs[o]) && Number.isFinite(snap.orgs[o + 1]));
    }
    prev.population = st.population; prev.birthsTotal = st.birthsTotal; prev.deathsTotal = st.deathsTotal;
  }
});

test('mutation bounds hold under extreme mutation and population ceiling is enforced', async () => {
  const highMut = parseScenario(withPatch(SCENARIOS[0], (s) => {
    s.mutation.probability = 1.0; s.mutation.magnitude = 0.5;
    s.resources.initialFood = 1.0; s.resources.regenRate = 0.02;
    s.population.initial = 60; s.population.max = 220;
  })).scenario;
  const engine = await instantiateWasmFromBytes(WASM);
  engine.init(highMut);
  engine.step(400);
  const st = engine.stats();
  assert.ok(st.population <= 220, `cap respected: ${st.population}`);
  assert.ok(st.birthsTotal > 60);
  const snap = engine.snapshot();
  for (let i = 0; i < st.population; i += 1) {
    const o = i * SNAPSHOT_STRIDE;
    const eps = 1e-4;
    assert.ok(snap.orgs[o + 3] >= TRAIT_BOUNDS.speed.min - eps && snap.orgs[o + 3] <= TRAIT_BOUNDS.speed.max + eps);
    assert.ok(snap.orgs[o + 4] >= TRAIT_BOUNDS.sense.min - eps && snap.orgs[o + 4] <= TRAIT_BOUNDS.sense.max + eps);
    assert.ok(snap.orgs[o + 5] >= TRAIT_BOUNDS.metabolism.min - eps && snap.orgs[o + 5] <= TRAIT_BOUNDS.metabolism.max + eps);
    assert.ok(snap.orgs[o + 6] >= TRAIT_BOUNDS.reproduction.min - eps && snap.orgs[o + 6] <= TRAIT_BOUNDS.reproduction.max + eps);
  }
});

test('extinction emerges when resources vanish; environmental shocks reduce food at exact step', async () => {
  const extinction = parseScenario(withPatch(SCENARIOS[0], (s) => {
    s.id = 'starvation'; s.resources.initialFood = 0; s.resources.regenRate = 0; s.population.initial = 8; s.population.lifespan = 500;
  })).scenario;
  const e = await instantiateWasmFromBytes(WASM);
  e.init(extinction);
  e.step(500);
  const st = e.stats();
  assert.equal(st.population, 0);
  assert.equal(st.birthsTotal, 0);
  assert.equal(st.deathsTotal, 8);
  assert.equal(st.starvationDeaths + st.ageDeaths, 8);
  // Shock timing: standing food collapses at step 450 in the Great Extinction preset.
  const shockSc = parseScenario(cloneScenario(getScenario('great-extinction'))).scenario;
  const sim = await instantiateWasmFromBytes(WASM);
  sim.init(shockSc);
  sim.step(449);
  const before = sim.stats().foodTotal;
  sim.step(1);
  const after = sim.stats().foodTotal;
  assert.ok(before > 100, `pre-shock food ${before}`);
  assert.ok(after < before * 0.2, `shock should remove most standing food: ${before} -> ${after}`);
  assert.ok(after >= 0);
});

test('JS typed-array baseline runs the same rules and stays bounded', () => {
  const scenario = parseScenario(cloneScenario(SCENARIOS[0])).scenario;
  const js = createJsEngine();
  js.init(scenario);
  const first = js.stats();
  assert.equal(first.population, scenario.population.initial);
  js.step(180);
  const st = js.stats();
  assert.ok(st.population >= 0 && st.population <= scenario.population.max);
  assert.equal(st.population, first.population + st.birthsTotal - st.deathsTotal);
  const sum = js.summarize();
  assert.ok(sum.meanSpeed >= TRAIT_BOUNDS.speed.min && sum.meanSpeed <= TRAIT_BOUNDS.speed.max);
  assert.ok(sum.meanSense >= 0 && sum.meanSense <= TRAIT_BOUNDS.sense.max);
  const snap = js.snapshot();
  assert.equal(snap.orgs.length, st.population * SNAPSHOT_STRIDE);
  const js2 = createJsEngine(); js2.init(scenario); js2.step(180);
  assert.deepEqual(js2.snapshot().orgs, js.snapshot().orgs);
});

test('telemetry summary, event detection, CSV and run summary behave deterministically', () => {
  const scenario = parseScenario(cloneScenario(getScenario('great-extinction'))).scenario;
  const orgs = new Float32Array(2 * SNAPSHOT_STRIDE);
  orgs.set([10, 20, 50, 1.2, 40, 1.0, 0.5, 7, 3, 4, 20, 100, 200, 30, 2.0, 60, 1.2, 0.7, 8, 3, 5, 21], 0);
  const summary = summarizeOrgs(orgs, 2);
  assert.equal(summary.lineageCount, 1);
  assert.ok(Math.abs(summary.meanSpeed - 1.6) < 1e-6);
  assert.equal(summary.maxGeneration, 5);
  assert.match(lineageColor(3), /^#/);
  assert.match(lineageSwatchClass(3), /^em-lin-\d+$/);
  const meta0 = { step: 0, population: 60, birthsTotal: 0, deathsTotal: 0, foodTotal: 400, gridDim: 64 };
  const r0 = makeTelemetryRow(0, meta0, summary, null);
  const r10 = makeTelemetryRow(10, { ...meta0, step: 10, population: 70, birthsTotal: 12, deathsTotal: 2 }, summary, r0);
  assert.equal(r10.birthRatePer100, 120);
  assert.equal(r10.deathRatePer100, 20);
  const series = [
    { step: 0, population: 60, birthsTotal: 0, deathsTotal: 0, birthRatePer100: 0, deathRatePer100: 0, foodTotal: 300, foodFraction: 0.8, meanSpeed: 1, meanSense: 40, meanMetabolism: 1, meanReproduction: 0.5, meanGeneration: 0, lineageCount: 60, meanEnergy: 30 },
    { step: 450, population: 480, birthsTotal: 430, deathsTotal: 10, birthRatePer100: 10, deathRatePer100: 1, foodTotal: 40, foodFraction: 0.01, meanSpeed: 1.2, meanSense: 35, meanMetabolism: 1, meanReproduction: 0.5, meanGeneration: 2, lineageCount: 60, meanEnergy: 20 },
    { step: 600, population: 200, birthsTotal: 460, deathsTotal: 300, birthRatePer100: 3, deathRatePer100: 15, foodTotal: 100, foodFraction: 0.03, meanSpeed: 1.25, meanSense: 30, meanMetabolism: 1, meanReproduction: 0.5, meanGeneration: 3, lineageCount: 40, meanEnergy: 18 },
    { step: 900, population: 0, birthsTotal: 460, deathsTotal: 500, birthRatePer100: 0, deathRatePer100: 10, foodTotal: 200, foodFraction: 0.05, meanSpeed: 0, meanSense: 0, meanMetabolism: 0, meanReproduction: 0, meanGeneration: 0, lineageCount: 0, meanEnergy: 0 },
  ];
  const events = detectEvents(series, scenario);
  assert.ok(events.some((e) => e.type === 'shock' && e.step === 450));
  assert.ok(events.some((e) => e.type === 'bottleneck'));
  assert.ok(events.some((e) => e.type === 'extinction' && e.step === 900));
  const csv = formatTelemetryCsv(series);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith('step,population,births_total,deaths_total,birth_rate_per_100_steps'));
  assert.equal(downsampleSeries(series, 2).length, 2);
  const run = buildRunSummary(scenario, series, { step: 900, population: 0, birthsTotal: 460, deathsTotal: 500 }, summary);
  assert.equal(run.peakPopulation, 480);
  assert.ok(run.events.length >= 2);
  assert.equal(hex32(255), '0x000000ff');
  assert.ok(flattenScenario(scenario).events.length === 1);
});
