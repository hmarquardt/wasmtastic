/**
 * WT-005 Emergence Lab — versioned declarative scenario schema and ABI mapping.
 * Pure JS (no DOM); shared by browser app, workers, and Node tests.
 */
export const SCENARIO_SCHEMA = 'wasmtastic.emergence-scenario/v0.1';
export const ENGINE_VERSION = 'wasmtastic-emergence-wasm/0.1.0';
export const WASM_ABI_VERSION = 1;
export const TELEMETRY_EVERY_STEPS = 10;
export const BASE_STEPS_PER_SECOND = 60;
export const SPEED_MULTIPLIERS = [1, 2, 4, 8, 16];
export const SNAPSHOT_STRIDE = 11; // x,y,energy,speed,sense,metabolism,reproduction,id,lineage,generation,age

export const DISTRIBUTIONS = ['uniform', 'patches', 'islands'];
export const DISTRIBUTION_IDS = { uniform: 0, patches: 1, islands: 2 };

export const TRAIT_BOUNDS = {
  speed: { min: 0.15, max: 3.0, label: 'Speed', unit: 'units/tick' },
  sense: { min: 0.0, max: 140.0, label: 'Sensing range', unit: 'units' },
  metabolism: { min: 0.35, max: 2.2, label: 'Metabolism', unit: '×' },
  reproduction: { min: 0.0, max: 1.0, label: 'Reproductive investment', unit: '0–1' },
};

export const LIMITS = {
  seedMin: 1,
  seedMax: 4294967295,
  initialPopMin: 5,
  initialPopMax: 400,
  maxPopMin: 50,
  maxPopMax: 2048,
  worldSizeMin: 256,
  worldSizeMax: 1024,
  gridDimMin: 32,
  gridDimMax: 128,
  lifespanMin: 100,
  lifespanMax: 5000,
  regenRateMax: 0.05,
  initialFoodMax: 1,
  mutationMagMax: 0.5,
  eventsMax: 8,
  eventStepMax: 1000000,
};

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

export function slugify(value) {
  return (
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || `scenario-${Date.now()}`
  );
}

function checkKeys(obj, allowed, label, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(`${label} has unknown field "${key}".`);
  }
}

export function parseScenario(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, scenario: null, errors: ['Scenario must be a JSON object.'] };
  const allowedTop = ['schema', 'engineVersion', 'id', 'name', 'description', 'seed', 'world', 'population', 'resources', 'mutation', 'initialTraits', 'environment', 'notes', 'createdWith', 'createdAt'];
  checkKeys(raw, allowedTop, 'Scenario', errors);
  if (raw.schema !== SCENARIO_SCHEMA) errors.push(`Unsupported scenario schema ${JSON.stringify(raw.schema)} (expected ${SCENARIO_SCHEMA}).`);
  if (raw.engineVersion !== ENGINE_VERSION) {
    errors.push(`Unsupported engineVersion ${JSON.stringify(raw.engineVersion)} (this build supports ${ENGINE_VERSION}).`);
  }
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) errors.push('Scenario.id must be lowercase letters, numbers and hyphens (max 64).');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push('Scenario.name must be 1..120 characters.');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 700)) errors.push('Scenario.description must be a string (max 700 characters).');
  if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 900)) errors.push('Scenario.notes must be a string (max 900 characters).');
  if (!isInt(raw.seed) || raw.seed < LIMITS.seedMin || raw.seed > LIMITS.seedMax) errors.push(`Scenario.seed must be an integer ${LIMITS.seedMin}..${LIMITS.seedMax}.`);
  if (raw.createdWith !== undefined) {
    if (!raw.createdWith || typeof raw.createdWith !== 'object' || Array.isArray(raw.createdWith)) errors.push('Scenario.createdWith must be an object.');
    else {
      checkKeys(raw.createdWith, ['mode', 'model'], 'Scenario.createdWith', errors);
      if (!['manual', 'ai-assisted', 'example', 'imported'].includes(raw.createdWith.mode)) errors.push('Scenario.createdWith.mode is invalid.');
    }
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('Scenario.createdAt must be an ISO timestamp.');

  // world
  let world = null;
  if (!raw.world || typeof raw.world !== 'object' || Array.isArray(raw.world)) errors.push('Scenario.world must be an object.');
  else {
    checkKeys(raw.world, ['size', 'gridDim', 'distribution'], 'Scenario.world', errors);
    if (!isNum(raw.world.size) || raw.world.size < LIMITS.worldSizeMin || raw.world.size > LIMITS.worldSizeMax) errors.push(`world.size must be ${LIMITS.worldSizeMin}..${LIMITS.worldSizeMax}.`);
    if (!isInt(raw.world.gridDim) || raw.world.gridDim < LIMITS.gridDimMin || raw.world.gridDim > LIMITS.gridDimMax) errors.push(`world.gridDim must be an integer ${LIMITS.gridDimMin}..${LIMITS.gridDimMax}.`);
    if (!DISTRIBUTIONS.includes(raw.world.distribution)) errors.push(`world.distribution must be one of ${DISTRIBUTIONS.join(', ')}.`);
    world = { size: raw.world.size, gridDim: raw.world.gridDim, distribution: raw.world.distribution };
  }
  // population
  let population = null;
  if (!raw.population || typeof raw.population !== 'object' || Array.isArray(raw.population)) errors.push('Scenario.population must be an object.');
  else {
    checkKeys(raw.population, ['initial', 'max', 'lifespan'], 'Scenario.population', errors);
    if (!isInt(raw.population.initial) || raw.population.initial < LIMITS.initialPopMin || raw.population.initial > LIMITS.initialPopMax) errors.push(`population.initial must be an integer ${LIMITS.initialPopMin}..${LIMITS.initialPopMax}.`);
    if (!isInt(raw.population.max) || raw.population.max < LIMITS.maxPopMin || raw.population.max > LIMITS.maxPopMax) errors.push(`population.max must be an integer ${LIMITS.maxPopMin}..${LIMITS.maxPopMax}.`);
    if (isInt(raw.population.initial) && isInt(raw.population.max) && raw.population.initial > raw.population.max) errors.push('population.initial cannot exceed population.max.');
    if (!isInt(raw.population.lifespan) || raw.population.lifespan < LIMITS.lifespanMin || raw.population.lifespan > LIMITS.lifespanMax) errors.push(`population.lifespan must be an integer ${LIMITS.lifespanMin}..${LIMITS.lifespanMax}.`);
    population = { initial: raw.population.initial, max: raw.population.max, lifespan: raw.population.lifespan };
  }
  // resources
  let resources = null;
  if (!raw.resources || typeof raw.resources !== 'object' || Array.isArray(raw.resources)) errors.push('Scenario.resources must be an object.');
  else {
    checkKeys(raw.resources, ['initialFood', 'regenRate', 'variability'], 'Scenario.resources', errors);
    if (!isNum(raw.resources.initialFood) || raw.resources.initialFood < 0 || raw.resources.initialFood > 1) errors.push('resources.initialFood must be 0..1.');
    if (!isNum(raw.resources.regenRate) || raw.resources.regenRate < 0 || raw.resources.regenRate > LIMITS.regenRateMax) errors.push(`resources.regenRate must be 0..${LIMITS.regenRateMax}.`);
    if (!isNum(raw.resources.variability) || raw.resources.variability < 0 || raw.resources.variability > 1) errors.push('resources.variability must be 0..1.');
    resources = { initialFood: raw.resources.initialFood, regenRate: raw.resources.regenRate, variability: raw.resources.variability };
  }
  // mutation
  let mutation = null;
  if (!raw.mutation || typeof raw.mutation !== 'object' || Array.isArray(raw.mutation)) errors.push('Scenario.mutation must be an object.');
  else {
    checkKeys(raw.mutation, ['probability', 'magnitude'], 'Scenario.mutation', errors);
    if (!isNum(raw.mutation.probability) || raw.mutation.probability < 0 || raw.mutation.probability > 1) errors.push('mutation.probability must be 0..1.');
    if (!isNum(raw.mutation.magnitude) || raw.mutation.magnitude < 0 || raw.mutation.magnitude > LIMITS.mutationMagMax) errors.push(`mutation.magnitude must be 0..${LIMITS.mutationMagMax}.`);
    mutation = { probability: raw.mutation.probability, magnitude: raw.mutation.magnitude };
  }
  // initialTraits
  let initialTraits = null;
  if (!raw.initialTraits || typeof raw.initialTraits !== 'object' || Array.isArray(raw.initialTraits)) errors.push('Scenario.initialTraits must be an object.');
  else {
    const keys = Object.keys(TRAIT_BOUNDS);
    checkKeys(raw.initialTraits, keys, 'Scenario.initialTraits', errors);
    initialTraits = {};
    for (const key of keys) {
      const t = raw.initialTraits[key];
      const b = TRAIT_BOUNDS[key];
      const label = `initialTraits.${key}`;
      if (!t || typeof t !== 'object' || Array.isArray(t)) { errors.push(`${label} must be an object with mean and spread.`); continue; }
      checkKeys(t, ['mean', 'spread'], label, errors);
      if (!isNum(t.mean) || t.mean < b.min || t.mean > b.max) errors.push(`${label}.mean must be ${b.min}..${b.max}.`);
      if (!isNum(t.spread) || t.spread < 0 || t.spread > b.max - b.min) errors.push(`${label}.spread must be 0..${(b.max - b.min).toFixed(2)}.`);
      initialTraits[key] = { mean: t.mean, spread: t.spread };
    }
  }
  // environment
  let environment = null;
  if (!raw.environment || typeof raw.environment !== 'object' || Array.isArray(raw.environment)) errors.push('Scenario.environment must be an object.');
  else {
    checkKeys(raw.environment, ['regenRamp', 'events'], 'Scenario.environment', errors);
    let regenRamp = null;
    if (raw.environment.regenRamp !== null && raw.environment.regenRamp !== undefined) {
      const rr = raw.environment.regenRamp;
      if (!rr || typeof rr !== 'object' || Array.isArray(rr)) errors.push('environment.regenRamp must be null or an object.');
      else {
        checkKeys(rr, ['startStep', 'endStep', 'toMultiplier'], 'environment.regenRamp', errors);
        if (!isInt(rr.startStep) || rr.startStep < 0 || rr.startStep > LIMITS.eventStepMax) errors.push('environment.regenRamp.startStep must be an integer 0..1000000.');
        if (!isInt(rr.endStep) || rr.endStep < 0 || rr.endStep > LIMITS.eventStepMax) errors.push('environment.regenRamp.endStep must be an integer 0..1000000.');
        if (isInt(rr.startStep) && isInt(rr.endStep) && rr.endStep < rr.startStep) errors.push('environment.regenRamp.endStep must be >= startStep.');
        if (!isNum(rr.toMultiplier) || rr.toMultiplier < 0 || rr.toMultiplier > 2) errors.push('environment.regenRamp.toMultiplier must be 0..2.');
        regenRamp = { startStep: rr.startStep, endStep: rr.endStep, toMultiplier: rr.toMultiplier };
      }
    }
    const events = [];
    const rawEvents = raw.environment.events === undefined ? [] : raw.environment.events;
    if (!Array.isArray(rawEvents)) errors.push('environment.events must be an array.');
    else {
      if (rawEvents.length > LIMITS.eventsMax) errors.push(`environment.events supports at most ${LIMITS.eventsMax} events.`);
      rawEvents.forEach((ev, idx) => {
        const el = `environment.events[${idx}]`;
        if (!ev || typeof ev !== 'object' || Array.isArray(ev)) { errors.push(`${el} must be an object.`); return; }
        checkKeys(ev, ['atStep', 'resourceMultiplier', 'regenMultiplier', 'label'], el, errors);
        if (!isInt(ev.atStep) || ev.atStep < 1 || ev.atStep > LIMITS.eventStepMax) errors.push(`${el}.atStep must be an integer 1..1000000.`);
        if (!isNum(ev.resourceMultiplier) || ev.resourceMultiplier < 0 || ev.resourceMultiplier > 2) errors.push(`${el}.resourceMultiplier must be 0..2.`);
        if (!isNum(ev.regenMultiplier) || ev.regenMultiplier < 0 || ev.regenMultiplier > 2) errors.push(`${el}.regenMultiplier must be 0..2.`);
        if (typeof ev.label !== 'string' || !ev.label.trim() || ev.label.length > 80) errors.push(`${el}.label must be 1..80 characters.`);
        events.push({ atStep: ev.atStep, resourceMultiplier: ev.resourceMultiplier, regenMultiplier: ev.regenMultiplier, label: String(ev.label || '').trim() });
      });
    }
    environment = { regenRamp, events };
  }
  if (errors.length) return { ok: false, scenario: null, errors };
  const scenario = {
    schema: SCENARIO_SCHEMA,
    engineVersion: ENGINE_VERSION,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    seed: raw.seed,
    world,
    population,
    resources,
    mutation,
    initialTraits,
    environment,
  };
  if (raw.notes) scenario.notes = raw.notes.trim();
  if (raw.createdWith) scenario.createdWith = { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null };
  if (raw.createdAt) scenario.createdAt = raw.createdAt;
  return { ok: true, scenario, errors: [] };
}

export function makeScenario(parts) {
  const res = parseScenario({
    schema: SCENARIO_SCHEMA,
    engineVersion: ENGINE_VERSION,
    createdAt: new Date().toISOString(),
    ...parts,
  });
  if (!res.ok) throw new Error(res.errors.join(' '));
  return res.scenario;
}

export function flattenScenario(scenario) {
  const trait = (key) => scenario.initialTraits[key];
  return {
    seed: scenario.seed,
    worldSize: scenario.world.size,
    gridDim: scenario.world.gridDim,
    distributionId: DISTRIBUTION_IDS[scenario.world.distribution],
    initialPop: scenario.population.initial,
    maxPop: scenario.population.max,
    lifespan: scenario.population.lifespan,
    initialFood: scenario.resources.initialFood,
    regenRate: scenario.resources.regenRate,
    variability: scenario.resources.variability,
    mutationRate: scenario.mutation.probability,
    mutationMag: scenario.mutation.magnitude,
    speedMean: trait('speed').mean,
    speedSpread: trait('speed').spread,
    senseMean: trait('sense').mean,
    senseSpread: trait('sense').spread,
    metabolismMean: trait('metabolism').mean,
    metabolismSpread: trait('metabolism').spread,
    reproMean: trait('reproduction').mean,
    reproSpread: trait('reproduction').spread,
    ramp: scenario.environment.regenRamp,
    events: scenario.environment.events,
  };
}

export function scenarioHash(scenario) {
  const text = JSON.stringify(scenario);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function hex32(value) {
  return `0x${(value >>> 0).toString(16).padStart(8, '0')}`;
}

export function formatScenarioSummary(scenario) {
  return `${scenario.world.size}² · ${scenario.world.distribution} · ${scenario.population.initial} initial / ${scenario.population.max} cap · food ${scenario.resources.initialFood} · regen ${scenario.resources.regenRate} · mutation ${scenario.mutation.probability} × ${scenario.mutation.magnitude}`;
}
