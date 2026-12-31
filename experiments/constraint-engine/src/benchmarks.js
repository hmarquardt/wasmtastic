/**
 * Deterministic synthetic benchmark generator for WT-004.
 * Sizes grow from a small shop to the 50-employee upper bound. Every case is
 * feasible by construction (all employees available all days, enough capacity);
 * each adds weighted soft preferences and a fairness objective.
 */
import { RULES_SCHEMA, WEEKLY_SCHEMA, WEEKDAYS } from './model.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BENCHMARK_CASES = [
  { id: 'bench-5', label: 'Small shop', employees: 5, days: 3, requiredCount: 2, seed: 101, preferences: 8 },
  { id: 'bench-12', label: 'Corner store', employees: 12, days: 5, requiredCount: 3, seed: 202, preferences: 20 },
  { id: 'bench-25', label: 'City cafe', employees: 25, days: 7, requiredCount: 5, seed: 303, preferences: 44 },
  { id: 'bench-40', label: 'Regional retail', employees: 40, days: 7, requiredCount: 8, seed: 404, preferences: 70 },
  { id: 'bench-50', label: 'Full week roster', employees: 50, days: 7, requiredCount: 10, seed: 505, preferences: 90 },
];

export function makeBenchmarkCase(caseDef) {
  const rand = mulberry32(caseDef.seed || 1);
  const days = WEEKDAYS.slice(0, caseDef.days);
  const shifts = [];
  for (const d of days) {
    shifts.push({
      id: `${d}-am`,
      day: d,
      label: 'Morning',
      start: '08:00',
      end: '16:00',
      requiredCount: caseDef.requiredCount,
      requiredSkills: [],
      requiresSupervisor: false,
      allowUnderstaffing: false,
    });
    shifts.push({
      id: `${d}-pm`,
      day: d,
      label: 'Afternoon',
      start: '12:00',
      end: '20:00',
      requiredCount: caseDef.requiredCount,
      requiredSkills: [],
      requiresSupervisor: false,
      allowUnderstaffing: false,
    });
  }
  const availability = Object.fromEntries(days.map((d) => [d, [{ start: '08:00', end: '20:00' }]]));
  const employees = Array.from({ length: caseDef.employees }, (_, i) => ({
    id: `emp-${String(i + 1).padStart(2, '0')}`,
    name: `Employee ${i + 1}`,
    role: 'Associate',
    supervisor: false,
    skills: [],
    availability: JSON.parse(JSON.stringify(availability)),
  }));
  const shiftIds = shifts.map((s) => s.id);
  const used = new Set();
  let remaining = Math.min(caseDef.preferences || 0, caseDef.employees * shiftIds.length);
  let guard = 0;
  const preferences = [];
  while (remaining > 0 && guard < 5000) {
    guard += 1;
    const e = employees[Math.floor(rand() * employees.length)];
    const s = shiftIds[Math.floor(rand() * shiftIds.length)];
    const key = `${e.id}::${s}`;
    if (used.has(key)) continue;
    used.add(key);
    preferences.push({ employeeId: e.id, shiftId: s, level: rand() < 0.4 ? 'avoid' : 'prefer' });
    remaining -= 1;
  }
  const rules = {
    schema: RULES_SCHEMA,
    id: `${caseDef.id}-rules`,
    name: `${caseDef.label} (${caseDef.employees} staff, ${shifts.length} shifts)`,
    description: 'Synthetic benchmark case: all staff available, coverage required, weighted preferences and fairness objective.',
    shifts,
    defaults: { minHours: 0, maxHours: 40, minRestHours: 10 },
    weights: { understaffing: 50, avoidPreference: 8, preferPreference: 3, hoursImbalance: 1 },
    createdWith: { mode: 'example', model: null },
  };
  const weekly = {
    schema: WEEKLY_SCHEMA,
    id: `${caseDef.id}-week`,
    name: `${caseDef.label} — benchmark week`,
    weekLabel: `Synthetic ${caseDef.employees}-employee benchmark`,
    employees,
    fixedAssignments: [],
    preferences,
    notes: 'Generated benchmark case; all constraints are synthetic.',
  };
  return { rules, weekly };
}
