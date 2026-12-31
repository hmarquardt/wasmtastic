/**
 * Thin wrapper around the Rust/WASM Emergence core. Shared by browser workers
 * and Node tests. No DOM dependencies.
 */
import { SNAPSHOT_STRIDE, WASM_ABI_VERSION, flattenScenario } from './model.js';

export function createWasmEngine(exports) {
  if (!exports || typeof exports.abi_version !== 'function') throw new Error('Invalid Emergence WASM exports.');
  const abi = exports.abi_version();
  if (abi !== WASM_ABI_VERSION) throw new Error(`Emergence WASM ABI mismatch: engine ${abi}, expected ${WASM_ABI_VERSION}.`);
  const memory = exports.memory;

  function init(scenario) {
    const f = flattenScenario(scenario);
    const status = exports.init_sim(
      f.seed >>> 0,
      f.worldSize,
      f.gridDim,
      f.initialPop,
      f.maxPop,
      f.initialFood,
      f.regenRate,
      f.variability,
      f.distributionId,
      f.mutationRate,
      f.mutationMag,
      f.lifespan,
      f.speedMean,
      f.speedSpread,
      f.senseMean,
      f.senseSpread,
      f.metabolismMean,
      f.metabolismSpread,
      f.reproMean,
      f.reproSpread,
    );
    if (status !== 0) throw new Error(`Emergence core rejected scenario (init status ${status}).`);
    if (f.ramp) exports.set_regen_ramp(f.ramp.startStep, f.ramp.endStep, f.ramp.toMultiplier);
    for (const ev of f.events || []) {
      if (exports.add_event(ev.atStep, ev.resourceMultiplier, ev.regenMultiplier) !== 1) {
        throw new Error('Emergence core rejected an environmental event.');
      }
    }
    return { abiVersion: abi, wasmBytes: 0 };
  }

  function step(count = 1) {
    if (count > 0) exports.step_n(count >>> 0);
  }

  function stats() {
    return {
      step: exports.step_count(),
      population: exports.population(),
      birthsTotal: exports.births_total(),
      deathsTotal: exports.deaths_total(),
      starvationDeaths: exports.starvation_deaths(),
      ageDeaths: exports.age_deaths(),
      foodTotal: exports.food_total(),
      gridDim: exports.grid_dim(),
      worldSize: exports.world_size(),
      stateHash: exports.state_hash(),
    };
  }

  function snapshot() {
    const st = stats();
    const n = st.population;
    const grid = st.gridDim;
    const orgs = new Float32Array(n * SNAPSHOT_STRIDE);
    if (n > 0) {
      const buf = memory.buffer;
      const xs = new Float32Array(buf, exports.org_x_ptr(), n);
      const ys = new Float32Array(buf, exports.org_y_ptr(), n);
      const en = new Float32Array(buf, exports.org_energy_ptr(), n);
      const sp = new Float32Array(buf, exports.org_speed_ptr(), n);
      const se = new Float32Array(buf, exports.org_sense_ptr(), n);
      const me = new Float32Array(buf, exports.org_metabolism_ptr(), n);
      const re = new Float32Array(buf, exports.org_repro_ptr(), n);
      const ids = new Uint32Array(buf, exports.org_id_ptr(), n);
      const lin = new Uint32Array(buf, exports.org_lineage_ptr(), n);
      const gen = new Uint32Array(buf, exports.org_generation_ptr(), n);
      const age = new Uint32Array(buf, exports.org_age_ptr(), n);
      for (let i = 0; i < n; i += 1) {
        const o = i * SNAPSHOT_STRIDE;
        orgs[o] = xs[i];
        orgs[o + 1] = ys[i];
        orgs[o + 2] = en[i];
        orgs[o + 3] = sp[i];
        orgs[o + 4] = se[i];
        orgs[o + 5] = me[i];
        orgs[o + 6] = re[i];
        orgs[o + 7] = ids[i];
        orgs[o + 8] = lin[i];
        orgs[o + 9] = gen[i];
        orgs[o + 10] = age[i];
      }
    }
    const food = new Float32Array(grid * grid);
    if (grid > 0) food.set(new Float32Array(memory.buffer, exports.food_ptr(), grid * grid));
    return { meta: st, orgs, food };
  }

  function summarize() {
    const n = exports.population();
    if (n <= 0) {
      return { meanSpeed: 0, meanSense: 0, meanMetabolism: 0, meanReproduction: 0, meanGeneration: 0, meanEnergy: 0, maxGeneration: 0, lineageCount: 0, lineages: [] };
    }
    const buf = memory.buffer;
    const en = new Float32Array(buf, exports.org_energy_ptr(), n);
    const sp = new Float32Array(buf, exports.org_speed_ptr(), n);
    const se = new Float32Array(buf, exports.org_sense_ptr(), n);
    const me = new Float32Array(buf, exports.org_metabolism_ptr(), n);
    const re = new Float32Array(buf, exports.org_repro_ptr(), n);
    const lin = new Uint32Array(buf, exports.org_lineage_ptr(), n);
    const gen = new Uint32Array(buf, exports.org_generation_ptr(), n);
    let sSpeed = 0, sSense = 0, sMetab = 0, sRepro = 0, sGen = 0, sEnergy = 0, maxGen = 0;
    const map = new Map();
    for (let i = 0; i < n; i += 1) {
      sEnergy += en[i]; sSpeed += sp[i]; sSense += se[i]; sMetab += me[i]; sRepro += re[i];
      const id = lin[i];
      map.set(id, (map.get(id) || 0) + 1);
      const g = gen[i];
      if (g > maxGen) maxGen = g;
      sGen += g;
    }
    const lineages = Array.from(map.entries()).map(([id, count]) => ({ id, count, share: count / n })).sort((a, b) => b.count - a.count || a.id - b.id);
    return {
      meanSpeed: sSpeed / n, meanSense: sSense / n, meanMetabolism: sMetab / n,
      meanReproduction: sRepro / n, meanGeneration: sGen / n, meanEnergy: sEnergy / n,
      maxGeneration: maxGen, lineageCount: lineages.length, lineages,
    };
  }

  function hashSnapshot(snap) {
    let h = 2166136261 >>> 0;
    const mix = (u8) => {
      h ^= u8;
      h = Math.imul(h, 16777619) >>> 0;
    };
    const a = new Uint8Array(snap.orgs.buffer, snap.orgs.byteOffset, snap.orgs.byteLength);
    for (let i = 0; i < a.length; i += 1) mix(a[i]);
    const b = new Uint8Array(snap.food.buffer, snap.food.byteOffset, snap.food.byteLength);
    for (let i = 0; i < b.length; i += 1) mix(b[i]);
    return h;
  }

  return {
    kind: 'wasm',
    abiVersion: abi,
    init,
    step,
    stats,
    snapshot,
    summarize,
    hashSnapshot,
    memoryBytes: () => memory.buffer.byteLength,
  };
}

export async function instantiateWasmFromBytes(bytes) {
  const result = await WebAssembly.instantiate(bytes, {});
  const instance = result.instance || result;
  return createWasmEngine(instance.exports);
}
