/**
 * Five declarative presets for WT-005 Emergence Lab. All are synthetic
 * experiments; outcomes emerge from the seeded rules rather than scripts.
 */
import { SCENARIO_SCHEMA, ENGINE_VERSION } from './model.js';

const trait = (mean, spread) => ({ mean, spread });

function scenario(parts) {
  return {
    schema: SCENARIO_SCHEMA,
    engineVersion: ENGINE_VERSION,
    createdWith: { mode: 'example', model: null },
    ...parts,
  };
}

export const SCENARIOS = [
  scenario({
    id: 'garden-of-plenty',
    name: 'Garden of Plenty',
    description: 'Abundant, evenly distributed resources and gentle variability. A baseline ecology for observing growth, turnover and drift.',
    seed: 20260101,
    world: { size: 512, gridDim: 64, distribution: 'uniform' },
    population: { initial: 60, max: 1200, lifespan: 1800 },
    resources: { initialFood: 0.92, regenRate: 0.0045, variability: 0.1 },
    mutation: { probability: 0.06, magnitude: 0.06 },
    initialTraits: {
      speed: trait(1.25, 0.35),
      sense: trait(45, 25),
      metabolism: trait(1.0, 0.25),
      reproduction: trait(0.5, 0.3),
    },
    environment: { regenRamp: null, events: [] },
    notes: 'Default living ecology. Try raising mutation magnitude or lowering regeneration to watch selection respond.',
  }),
  scenario({
    id: 'the-drought',
    name: 'The Drought',
    description: 'Resource regeneration slowly collapses over the run. Watch whether the population adapts, shrinks or collapses.',
    seed: 20260202,
    world: { size: 512, gridDim: 64, distribution: 'uniform' },
    population: { initial: 70, max: 1200, lifespan: 1800 },
    resources: { initialFood: 0.75, regenRate: 0.0034, variability: 0.28 },
    mutation: { probability: 0.09, magnitude: 0.09 },
    initialTraits: {
      speed: trait(1.3, 0.4),
      sense: trait(50, 30),
      metabolism: trait(1.0, 0.35),
      reproduction: trait(0.5, 0.35),
    },
    environment: { regenRamp: { startStep: 160, endStep: 1400, toMultiplier: 0.12 }, events: [] },
    notes: 'Regeneration multiplier ramps from 1.0 to 0.12 between steps 160 and 1400.',
  }),
  scenario({
    id: 'island-hopping',
    name: 'Island Hopping',
    description: 'Three fertile islands separated by barren water. Populations diverge in isolation and occasionally exchange migrants.',
    seed: 20260303,
    world: { size: 512, gridDim: 64, distribution: 'islands' },
    population: { initial: 90, max: 1400, lifespan: 1900 },
    resources: { initialFood: 0.95, regenRate: 0.0042, variability: 0.16 },
    mutation: { probability: 0.08, magnitude: 0.08 },
    initialTraits: {
      speed: trait(1.4, 0.45),
      sense: trait(55, 30),
      metabolism: trait(1.0, 0.3),
      reproduction: trait(0.5, 0.3),
    },
    environment: { regenRamp: null, events: [] },
    notes: 'Island geography is deterministic for a given habitat size; crossing barren gaps costs energy.',
  }),
  scenario({
    id: 'evolutionary-pressure',
    name: 'Evolutionary Pressure',
    description: 'Scarce, patchy resources and wide initial trait variation put speed, sensing, metabolism and reproductive strategies in direct competition.',
    seed: 20260404,
    world: { size: 512, gridDim: 64, distribution: 'patches' },
    population: { initial: 90, max: 1200, lifespan: 1800 },
    resources: { initialFood: 0.62, regenRate: 0.0022, variability: 0.32 },
    mutation: { probability: 0.12, magnitude: 0.12 },
    initialTraits: {
      speed: trait(1.5, 0.55),
      sense: trait(50, 40),
      metabolism: trait(1.05, 0.55),
      reproduction: trait(0.5, 0.4),
    },
    environment: { regenRamp: null, events: [] },
    notes: 'Patch centers come from the seeded generator; no trait is ranked as fit in advance.',
  }),
  scenario({
    id: 'great-extinction',
    name: 'The Great Extinction',
    description: 'A thriving ecology is struck by a catastrophic resource shock. Observe the bottleneck, possible recovery or extinction.',
    seed: 20260505,
    world: { size: 512, gridDim: 64, distribution: 'uniform' },
    population: { initial: 80, max: 1400, lifespan: 1800 },
    resources: { initialFood: 0.92, regenRate: 0.0044, variability: 0.12 },
    mutation: { probability: 0.07, magnitude: 0.07 },
    initialTraits: {
      speed: trait(1.25, 0.38),
      sense: trait(48, 28),
      metabolism: trait(1.0, 0.3),
      reproduction: trait(0.5, 0.3),
    },
    environment: {
      regenRamp: null,
      events: [{ atStep: 450, resourceMultiplier: 0.04, regenMultiplier: 0.25, label: 'Catastrophic bloom collapse' }],
    },
    notes: 'At step 450, 96% of standing food is removed and regeneration drops to 25% of its prior rate.',
  }),
];

export function cloneScenario(scenario) {
  return JSON.parse(JSON.stringify(scenario));
}

export function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id) || SCENARIOS[0];
}
