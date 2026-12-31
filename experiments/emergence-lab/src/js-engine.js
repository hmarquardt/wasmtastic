/**
 * Typed-array JavaScript baseline implementing the same artificial-life rules
 * as the Rust/WASM core for throughput comparison. Uses a fast 32-bit xorshift
 * PRNG and JS Math functions, so it is a separate implementation, not bit-identical
 * to the WASM engine. Not used by the live laboratory; benchmark/tests only.
 */
import { SNAPSHOT_STRIDE, flattenScenario } from './model.js';

const MAX_POP_HARD = 2048;
const FOOD_CAP = 1.0;
const CONSUME_RATE = 0.15;
const FOOD_ENERGY = 4.5;
const BASAL_COST = 0.035;
const MOVE_COST = 0.028;
const SENSE_COST = 0.000016;
const REPRO_COST = 4.0;
const REPRO_BASE = 52.0;
const REPRO_TRAIT = 38.0;
const REPRO_SHARE_BASE = 0.30;
const REPRO_SHARE_TRAIT = 0.25;
const MATURITY_AGE = 30;
const REPRO_COOLDOWN = 25;
const MAX_ENERGY = 160.0;
const START_ENERGY = 30.0;
const SENSE_DIRS = 16;
const TAU = Math.PI * 2;
const SPEED_MIN = 0.15, SPEED_MAX = 3.0;
const SENSE_MIN = 0.0, SENSE_MAX = 140.0;
const METAB_MIN = 0.35, METAB_MAX = 2.2;
const REPRO_MIN = 0.0, REPRO_MAX = 1.0;

class Rng {
  constructor(seed) {
    this.s = (seed >>> 0) || 0x9e3779b9;
    this.nextU32();
  }
  nextU32() {
    let x = this.s;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.s = x;
    return x;
  }
  nextF32() {
    return (this.nextU32() >>> 8) / 16777216;
  }
}

export function createJsEngine() {
  let gridDim = 0, worldSize = 0, cellSize = 0, distribution = 0;
  let maxPop = 0, lifespan = 0, mutationRate = 0, mutationMag = 0;
  let regenRate = 0, variability = 0;
  let food = new Float32Array(0);
  let fertility = new Float32Array(0);
  let foodTotal = 0;
  let rng = new Rng(1);
  let stepCount = 0, birthsTotal = 0, deathsTotal = 0, starvationDeaths = 0, ageDeaths = 0;
  let nextId = 1, count = 0;
  let rampEnabled = false, rampStart = 0, rampEnd = 0, rampTo = 1, permanentRegen = 1;
  let events = [];
  const dirCos = new Float32Array(SENSE_DIRS);
  const dirSin = new Float32Array(SENSE_DIRS);
  for (let k = 0; k < SENSE_DIRS; k += 1) {
    const a = (k * TAU) / SENSE_DIRS;
    dirCos[k] = Math.cos(a);
    dirSin[k] = Math.sin(a);
  }
  // Fixed capacity SoA arrays.
  const x = new Float32Array(MAX_POP_HARD);
  const y = new Float32Array(MAX_POP_HARD);
  const heading = new Float32Array(MAX_POP_HARD);
  const energy = new Float32Array(MAX_POP_HARD);
  const speed = new Float32Array(MAX_POP_HARD);
  const sense = new Float32Array(MAX_POP_HARD);
  const metabolism = new Float32Array(MAX_POP_HARD);
  const repro = new Float32Array(MAX_POP_HARD);
  const ids = new Uint32Array(MAX_POP_HARD);
  const lineage = new Uint32Array(MAX_POP_HARD);
  const generation = new Uint32Array(MAX_POP_HARD);
  const age = new Uint32Array(MAX_POP_HARD);
  const cooldown = new Uint16Array(MAX_POP_HARD);

  const wrap = (v, size) => { let r = v % size; if (r < 0) r += size; return r; };
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const cellIndex = (cx, cy) => {
    const wx = ((cx % gridDim) + gridDim) % gridDim;
    const wy = ((cy % gridDim) + gridDim) % gridDim;
    return wy * gridDim + wx;
  };

  function init(scenario) {
    const f = flattenScenario(scenario);
    gridDim = f.gridDim;
    worldSize = f.worldSize;
    cellSize = worldSize / gridDim;
    distribution = f.distributionId;
    maxPop = Math.min(f.maxPop, MAX_POP_HARD);
    lifespan = f.lifespan;
    mutationRate = f.mutationRate;
    mutationMag = f.mutationMag;
    regenRate = f.regenRate;
    variability = f.variability;
    rng = new Rng(f.seed);
    stepCount = 0; birthsTotal = 0; deathsTotal = 0; starvationDeaths = 0; ageDeaths = 0;
    nextId = 1; count = 0; foodTotal = 0;
    permanentRegen = 1;
    rampEnabled = false; rampTo = 1;
    events = (f.events || []).map((e) => ({ ...e, applied: false }));
    if (f.ramp) { rampEnabled = true; rampStart = Math.min(f.ramp.startStep, f.ramp.endStep); rampEnd = Math.max(f.ramp.startStep, f.ramp.endStep); rampTo = f.ramp.toMultiplier; }
    const total = gridDim * gridDim;
    food = new Float32Array(total);
    fertility = new Float32Array(total);
    const ws = worldSize;
    if (distribution === 0) {
      fertility.fill(1);
    } else if (distribution === 1) {
      const prng = new Rng((f.seed ^ 0x9e3779b9) >>> 0);
      const patches = [];
      for (let p = 0; p < 5; p += 1) patches.push([prng.nextF32() * ws, prng.nextF32() * ws, ws * (0.10 + 0.10 * prng.nextF32())]);
      for (let gy = 0; gy < gridDim; gy += 1) {
        for (let gx = 0; gx < gridDim; gx += 1) {
          const px = (gx + 0.5) * cellSize, py = (gy + 0.5) * cellSize;
          let best = 0;
          for (const [cx, cy, radius] of patches) {
            let dx = Math.abs(px - cx), dy = Math.abs(py - cy);
            if (dx > ws * 0.5) dx = ws - dx;
            if (dy > ws * 0.5) dy = ws - dy;
            const d = Math.sqrt(dx * dx + dy * dy);
            const val = d <= radius * 0.60 ? 1 : d < radius ? 0.45 + 0.55 * (1 - (d - radius * 0.60) / (radius * 0.40)) : 0;
            if (val > best) best = val;
          }
          fertility[gy * gridDim + gx] = best;
        }
      }
    } else {
      const islands = [[0.23, 0.28, 0.23], [0.74, 0.25, 0.21], [0.50, 0.77, 0.24]];
      for (let gy = 0; gy < gridDim; gy += 1) {
        for (let gx = 0; gx < gridDim; gx += 1) {
          const px = (gx + 0.5) * cellSize, py = (gy + 0.5) * cellSize;
          let best = 0;
          for (const [fx, fy, fr] of islands) {
            const cx = fx * ws, cy = fy * ws, radius = fr * ws;
            let dx = Math.abs(px - cx), dy = Math.abs(py - cy);
            if (dx > ws * 0.5) dx = ws - dx;
            if (dy > ws * 0.5) dy = ws - dy;
            const d = Math.sqrt(dx * dx + dy * dy);
            const val = d <= radius * 0.80 ? 1 : d < radius ? 0.9 * (1 - (d - radius * 0.80) / (radius * 0.20)) : 0;
            if (val > best) best = val;
          }
          fertility[gy * gridDim + gx] = best;
        }
      }
    }
    for (let i = 0; i < total; i += 1) {
      const val = Math.min(FOOD_CAP, Math.max(0, f.initialFood * FOOD_CAP * fertility[i]));
      food[i] = val;
      foodTotal += val;
    }
    const speedLo = Math.max(SPEED_MIN, f.speedMean - f.speedSpread);
    const speedHi = Math.min(SPEED_MAX, f.speedMean + f.speedSpread);
    const senseLo = Math.max(SENSE_MIN, f.senseMean - f.senseSpread);
    const senseHi = Math.min(SENSE_MAX, f.senseMean + f.senseSpread);
    const metabLo = Math.max(METAB_MIN, f.metabolismMean - f.metabolismSpread);
    const metabHi = Math.min(METAB_MAX, f.metabolismMean + f.metabolismSpread);
    const reproLo = Math.max(REPRO_MIN, f.reproMean - f.reproSpread);
    const reproHi = Math.min(REPRO_MAX, f.reproMean + f.reproSpread);
    for (let n = 0; n < f.initialPop; n += 1) {
      let px, py;
      if (distribution === 0) { px = rng.nextF32() * ws; py = rng.nextF32() * ws; }
      else {
        let found = false;
        for (let tries = 0; tries < 80; tries += 1) {
          const gx = Math.floor(rng.nextF32() * gridDim), gy = Math.floor(rng.nextF32() * gridDim);
          if (fertility[cellIndex(gx, gy)] > 0.35) {
            px = (gx + rng.nextF32()) * cellSize; py = (gy + rng.nextF32()) * cellSize; found = true; break;
          }
        }
        if (!found) { px = rng.nextF32() * ws; py = rng.nextF32() * ws; }
      }
      const i = count;
      x[i] = px; y[i] = py; heading[i] = rng.nextF32() * TAU;
      energy[i] = START_ENERGY + rng.nextF32() * 8;
      speed[i] = clamp(speedLo + rng.nextF32() * (speedHi - speedLo), SPEED_MIN, SPEED_MAX);
      sense[i] = clamp(senseLo + rng.nextF32() * (senseHi - senseLo), SENSE_MIN, SENSE_MAX);
      metabolism[i] = clamp(metabLo + rng.nextF32() * (metabHi - metabLo), METAB_MIN, METAB_MAX);
      repro[i] = clamp(reproLo + rng.nextF32() * (reproHi - reproLo), REPRO_MIN, REPRO_MAX);
      ids[i] = nextId; lineage[i] = nextId; nextId += 1;
      generation[i] = 0; age[i] = 0; cooldown[i] = 0;
      count += 1;
    }
    return { abiVersion: 1 };
  }

  function removeSwap(i) {
    const last = count - 1;
    if (i !== last) {
      x[i] = x[last]; y[i] = y[last]; heading[i] = heading[last]; energy[i] = energy[last];
      speed[i] = speed[last]; sense[i] = sense[last]; metabolism[i] = metabolism[last]; repro[i] = repro[last];
      ids[i] = ids[last]; lineage[i] = lineage[last]; generation[i] = generation[last]; age[i] = age[last]; cooldown[i] = cooldown[last];
    }
    count -= 1;
  }

  function stepOnce() {
    stepCount += 1;
    for (const ev of events) {
      if (!ev.applied && stepCount >= ev.atStep) {
        const rm = Math.max(0, ev.resourceMultiplier);
        for (let i = 0; i < food.length; i += 1) food[i] *= rm;
        foodTotal *= rm;
        permanentRegen *= Math.max(0, ev.regenMultiplier);
        ev.applied = true;
      }
    }
    let ramp = 1;
    if (rampEnabled) {
      if (stepCount >= rampEnd) ramp = rampTo;
      else if (stepCount >= rampStart && rampEnd > rampStart) ramp = 1 + (rampTo - 1) * ((stepCount - rampStart) / (rampEnd - rampStart));
    }
    const regenTotal = regenRate * Math.max(0, ramp * permanentRegen);
    if (regenTotal > 0) {
      const phase = stepCount * 0.013;
      for (let gy = 0; gy < gridDim; gy += 1) {
        const row = gy * gridDim;
        for (let gx = 0; gx < gridDim; gx += 1) {
          const idx = row + gx;
          const fert = fertility[idx];
          if (fert <= 0) continue;
          const wave = 1 + variability * 0.55 * Math.sin(phase + gx * 0.7 + gy * 0.31);
          const add = regenTotal * fert * Math.max(0, wave);
          const old = food[idx];
          const next = Math.min(FOOD_CAP, old + add);
          if (next > old) { food[idx] = next; foodTotal += next - old; }
        }
      }
    }
    const startCount = count;
    for (let i = 0; i < startCount; i += 1) {
      let ox = x[i], oy = y[i];
      let en = energy[i];
      const sp = speed[i], se = sense[i], me = metabolism[i], re = repro[i];
      let hd = heading[i];
      const lin = lineage[i], gen = generation[i];
      let ag = age[i], cd = cooldown[i];
      let target = -1;
      if (se > 0) {
        let bestScore = 0;
        for (let ri = 0; ri < 2; ri += 1) {
          const radius = ri === 0 ? se * 0.55 : se;
          const weight = ri === 0 ? 1.35 : 1.0;
          for (let k = 0; k < SENSE_DIRS; k += 1) {
            const sx = wrap(ox + dirCos[k] * radius, worldSize);
            const sy = wrap(oy + dirSin[k] * radius, worldSize);
            const idx = cellIndex(Math.floor(sx / cellSize), Math.floor(sy / cellSize));
            const foodHere = food[idx];
            if (foodHere > 0.03) {
              const score = (foodHere * weight) / (radius + cellSize);
              if (score > bestScore) { bestScore = score; target = k; }
            }
          }
        }
      }
      if (target >= 0) {
        let delta = (target * TAU) / SENSE_DIRS - hd;
        while (delta > Math.PI) delta -= TAU;
        while (delta < -Math.PI) delta += TAU;
        if (delta > 0.16) delta = 0.16; else if (delta < -0.16) delta = -0.16;
        hd += delta;
      } else {
        hd += (rng.nextF32() * 2 - 1) * 0.45;
      }
      ox = wrap(ox + Math.cos(hd) * sp, worldSize);
      oy = wrap(oy + Math.sin(hd) * sp, worldSize);
      const eatIdx = cellIndex(Math.floor(ox / cellSize), Math.floor(oy / cellSize));
      const eat = Math.min(food[eatIdx], CONSUME_RATE);
      if (eat > 0) {
        food[eatIdx] -= eat;
        foodTotal -= eat;
        en += eat * FOOD_ENERGY * (0.5 + 0.5 * me);
        if (en > MAX_ENERGY) en = MAX_ENERGY;
      }
      const cost = (BASAL_COST + MOVE_COST * sp * sp + SENSE_COST * se * se) * (0.5 + 0.5 * me);
      en -= cost;
      ag = Math.min(0xffffffff, ag + 1);
      if (cd > 0) cd -= 1;
      const threshold = REPRO_BASE + REPRO_TRAIT * re;
      if (ag >= MATURITY_AGE && cd === 0 && en >= threshold && count < maxPop) {
        const share = en * (REPRO_SHARE_BASE + REPRO_SHARE_TRAIT * re);
        const after = en - share - REPRO_COST;
        if (after > 0) {
          en = after; cd = REPRO_COOLDOWN;
          let cs = sp, cse = se, cm = me, cr = re;
          if (rng.nextF32() < mutationRate) cs += (rng.nextF32() * 2 - 1) * mutationMag * (SPEED_MAX - SPEED_MIN);
          if (rng.nextF32() < mutationRate) cse += (rng.nextF32() * 2 - 1) * mutationMag * (SENSE_MAX - SENSE_MIN);
          if (rng.nextF32() < mutationRate) cm += (rng.nextF32() * 2 - 1) * mutationMag * (METAB_MAX - METAB_MIN);
          if (rng.nextF32() < mutationRate) cr += (rng.nextF32() * 2 - 1) * mutationMag * (REPRO_MAX - REPRO_MIN);
          cs = clamp(cs, SPEED_MIN, SPEED_MAX); cse = clamp(cse, SENSE_MIN, SENSE_MAX);
          cm = clamp(cm, METAB_MIN, METAB_MAX); cr = clamp(cr, REPRO_MIN, REPRO_MAX);
          const ni = count;
          x[ni] = wrap(ox + (rng.nextF32() * 2 - 1) * 5, worldSize);
          y[ni] = wrap(oy + (rng.nextF32() * 2 - 1) * 5, worldSize);
          heading[ni] = rng.nextF32() * TAU;
          energy[ni] = share; speed[ni] = cs; sense[ni] = cse; metabolism[ni] = cm; repro[ni] = cr;
          ids[ni] = nextId; lineage[ni] = lin; generation[ni] = gen + 1; age[ni] = 0; cooldown[ni] = 0; nextId += 1;
          count += 1;
          birthsTotal += 1;
        }
      }
      x[i] = ox; y[i] = oy; heading[i] = hd; energy[i] = en; age[i] = ag; cooldown[i] = cd;
    }
    for (let i = count - 1; i >= 0; i -= 1) {
      const e = energy[i];
      const a = age[i];
      if (e <= 0 || a > lifespan) {
        if (e <= 0) starvationDeaths += 1; else ageDeaths += 1;
        deathsTotal += 1;
        removeSwap(i);
      }
    }
  }

  function step(n = 1) {
    for (let i = 0; i < n; i += 1) stepOnce();
  }

  function stats() {
    return {
      step: stepCount,
      population: count,
      birthsTotal,
      deathsTotal,
      starvationDeaths,
      ageDeaths,
      foodTotal,
      gridDim,
      worldSize,
      stateHash: 0,
    };
  }

  function snapshot() {
    const orgs = new Float32Array(count * SNAPSHOT_STRIDE);
    for (let i = 0; i < count; i += 1) {
      const o = i * SNAPSHOT_STRIDE;
      orgs[o] = x[i]; orgs[o + 1] = y[i]; orgs[o + 2] = energy[i]; orgs[o + 3] = speed[i];
      orgs[o + 4] = sense[i]; orgs[o + 5] = metabolism[i]; orgs[o + 6] = repro[i];
      orgs[o + 7] = ids[i]; orgs[o + 8] = lineage[i]; orgs[o + 9] = generation[i]; orgs[o + 10] = age[i];
    }
    return { meta: stats(), orgs, food: food.slice() };
  }

  function summarize() {
    if (count <= 0) {
      return { meanSpeed: 0, meanSense: 0, meanMetabolism: 0, meanReproduction: 0, meanGeneration: 0, meanEnergy: 0, maxGeneration: 0, lineageCount: 0, lineages: [] };
    }
    let sSpeed = 0, sSense = 0, sMetab = 0, sRepro = 0, sGen = 0, sEnergy = 0, maxGen = 0;
    const map = new Map();
    for (let i = 0; i < count; i += 1) {
      sEnergy += energy[i]; sSpeed += speed[i]; sSense += sense[i]; sMetab += metabolism[i]; sRepro += repro[i];
      const id = lineage[i];
      map.set(id, (map.get(id) || 0) + 1);
      if (generation[i] > maxGen) maxGen = generation[i];
      sGen += generation[i];
    }
    const lineages = Array.from(map.entries()).map(([id, c]) => ({ id, count: c, share: c / count })).sort((a, b) => b.count - a.count || a.id - b.id);
    return {
      meanSpeed: sSpeed / count, meanSense: sSense / count, meanMetabolism: sMetab / count,
      meanReproduction: sRepro / count, meanGeneration: sGen / count, meanEnergy: sEnergy / count,
      maxGeneration: maxGen, lineageCount: lineages.length, lineages,
    };
  }

  function hashSnapshot(snap) {
    let h = 2166136261 >>> 0;
    const mix = (u8) => { h ^= u8; h = Math.imul(h, 16777619) >>> 0; };
    const a = new Uint8Array(snap.orgs.buffer, snap.orgs.byteOffset, snap.orgs.byteLength);
    for (let i = 0; i < a.length; i += 1) mix(a[i]);
    const b = new Uint8Array(snap.food.buffer, snap.food.byteOffset, snap.food.byteLength);
    for (let i = 0; i < b.length; i += 1) mix(b[i]);
    return h;
  }

  return { kind: 'js', abiVersion: 1, init, step, stats, snapshot, summarize, hashSnapshot, memoryBytes: () => MAX_POP_HARD * 54 + gridDim * gridDim * 8 };
}
