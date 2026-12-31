/**
 * Synthetic demonstration scenarios for WT-004 Constraint Engine.
 * All names/data are fictional and generated for local demonstration only.
 * These are illustrative scheduling constraints, not legal/labor compliance rules.
 */
import { RULES_SCHEMA, WEEKLY_SCHEMA } from './model.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const FULL = { start: '06:00', end: '22:00' };
const allDays = (window = FULL, days = DAYS) => Object.fromEntries(days.map((d) => [d, [window]]));
const daysWindow = (days, start, end) => Object.fromEntries(days.map((d) => [d, [{ start, end }]]));

function shift(id, day, label, start, end, requiredCount, extra = {}) {
  return {
    id,
    day,
    label,
    start,
    end,
    requiredCount,
    requiredSkills: extra.requiredSkills || [],
    requiresSupervisor: extra.requiresSupervisor === true,
    allowUnderstaffing: extra.allowUnderstaffing === true,
  };
}

const coffeeRules = {
  schema: RULES_SCHEMA,
  id: 'coffee-shop-rules',
  name: 'Coffee shop — opening, closing & supervisor coverage',
  description: 'Two baristas on every opening and closing shift; at least one supervisor; barista training required for all assigned staff.',
  shifts: DAYS.flatMap((day) => [
    shift(`${day}-open`, day, 'Opening', '06:30', '14:00', 2, { requiresSupervisor: true, requiredSkills: ['barista'] }),
    shift(`${day}-close`, day, 'Closing', '14:00', '22:00', 2, { requiresSupervisor: true, requiredSkills: ['barista'] }),
  ]),
  defaults: { minHours: 12, maxHours: 40, minRestHours: 10 },
  weights: { understaffing: 60, avoidPreference: 8, preferPreference: 3, hoursImbalance: 1 },
  createdWith: { mode: 'example', model: null },
};

const coffeeWeekly = {
  schema: WEEKLY_SCHEMA,
  id: 'coffee-shop-week',
  name: 'Coffee shop — sample week',
  weekLabel: 'Week 32 · synthetic demo',
  employees: [
    { id: 'maya', name: 'Maya Chen', role: 'Store lead', supervisor: true, skills: ['barista'], availability: allDays({ start: '06:00', end: '22:00' }) },
    { id: 'jonas', name: 'Jonas Weber', role: 'Shift lead', supervisor: true, skills: ['barista'], availability: allDays({ start: '06:00', end: '22:00' }) },
    { id: 'priya', name: 'Priya Nair', role: 'Shift lead', supervisor: true, skills: ['barista'], availability: { mon: [{ start: '06:00', end: '22:00' }], tue: [{ start: '06:00', end: '22:00' }], wed: [{ start: '06:00', end: '22:00' }], thu: [{ start: '06:00', end: '22:00' }], sat: [{ start: '06:00', end: '22:00' }], sun: [{ start: '06:00', end: '22:00' }] } },
    { id: 'tessa', name: 'Tessa Brooks', role: 'Shift lead', supervisor: true, skills: ['barista'], availability: { wed: [{ start: '06:00', end: '22:00' }], thu: [{ start: '06:00', end: '22:00' }], fri: [{ start: '06:00', end: '22:00' }], sat: [{ start: '06:00', end: '22:00' }], sun: [{ start: '06:00', end: '22:00' }] } },
    { id: 'leo', name: 'Leo Martins', role: 'Barista', supervisor: false, skills: ['barista'], availability: allDays({ start: '06:00', end: '22:00' }) },
    { id: 'nora', name: 'Nora Okafor', role: 'Barista', supervisor: false, skills: ['barista'], availability: daysWindow(['mon', 'tue', 'wed', 'thu', 'fri'], '11:00', '22:00') },
    { id: 'sam', name: 'Sam Rivera', role: 'Barista', supervisor: false, skills: ['barista'], availability: {
      mon: [{ start: '06:00', end: '14:00' }], tue: [{ start: '06:00', end: '14:00' }], wed: [{ start: '06:00', end: '14:00' }], thu: [{ start: '06:00', end: '14:00' }], fri: [{ start: '06:00', end: '14:00' }], sat: [{ start: '06:00', end: '22:00' }], sun: [{ start: '06:00', end: '22:00' }],
    } },
    { id: 'omar', name: 'Omar Haddad', role: 'Barista', supervisor: false, skills: ['barista'], availability: daysWindow(['thu', 'fri', 'sat', 'sun'], '13:00', '22:00') },
  ],
  fixedAssignments: [{ employeeId: 'priya', shiftId: 'mon-open' }],
  preferences: [
    { employeeId: 'maya', shiftId: 'sun-close', level: 'avoid' },
    { employeeId: 'jonas', shiftId: 'sat-open', level: 'prefer' },
    { employeeId: 'nora', shiftId: 'fri-close', level: 'prefer' },
    { employeeId: 'sam', shiftId: 'sun-open', level: 'avoid' },
    { employeeId: 'omar', shiftId: 'sat-close', level: 'prefer' },
    { employeeId: 'tessa', shiftId: 'wed-open', level: 'avoid' },
  ],
  notes: 'Synthetic demo only — not legal or labor-regulation guidance.',
};

const retailRules = {
  schema: RULES_SCHEMA,
  id: 'retail-store-rules',
  name: 'Retail store — availability-led scheduling',
  description: 'Morning shift requires a supervisor; afternoon and evening shifts are scheduled around student availability and part-time hour caps.',
  shifts: DAYS.flatMap((day) => [
    shift(`${day}-am`, day, 'Morning', '09:00', '14:00', 2, { requiresSupervisor: true, requiredSkills: ['retail'] }),
    shift(`${day}-pm`, day, 'Afternoon', '13:00', '18:00', 2, { requiredSkills: ['retail'] }),
    shift(`${day}-eve`, day, 'Evening', '17:00', '21:00', 1, { requiredSkills: ['retail'] }),
  ]),
  defaults: { minHours: 8, maxHours: 32, minRestHours: 10 },
  weights: { understaffing: 55, avoidPreference: 7, preferPreference: 3, hoursImbalance: 1 },
  createdWith: { mode: 'example', model: null },
};

const retailEmployees = [
  { id: 'dana', name: 'Dana Whitfield', role: 'Store manager', supervisor: true, skills: ['retail'], maxHours: 40, availability: allDays({ start: '08:30', end: '18:30' }) },
  { id: 'luis', name: 'Luis Ortega', role: 'Assistant manager', supervisor: true, skills: ['retail'], maxHours: 40, availability: { mon: [{ start: '08:30', end: '18:30' }], tue: [{ start: '08:30', end: '18:30' }], wed: [{ start: '08:30', end: '18:30' }], thu: [{ start: '08:30', end: '18:30' }], fri: [{ start: '08:30', end: '18:30' }], sat: [{ start: '08:30', end: '18:30' }] } },
  { id: 'aisha', name: 'Aisha Bello', role: 'Sales associate', supervisor: false, skills: ['retail'], maxHours: 24, availability: daysWindow(['mon', 'wed', 'fri'], '13:00', '21:00') },
  { id: 'ben', name: 'Ben Kowalski', role: 'Sales associate', supervisor: false, skills: ['retail'], availability: allDays({ start: '08:30', end: '21:00' }) },
  { id: 'chloe', name: 'Chloe Tran', role: 'Sales associate (student)', supervisor: false, skills: ['retail'], maxHours: 20, availability: daysWindow(['mon', 'tue', 'thu', 'sat'], '09:00', '18:00') },
  { id: 'devon', name: 'Devon Price', role: 'Sales associate (student)', supervisor: false, skills: ['retail'], maxHours: 18, availability: daysWindow(['tue', 'wed', 'fri', 'sun'], '13:00', '21:00') },
  { id: 'elena', name: 'Elena Rossi', role: 'Sales associate', supervisor: false, skills: ['retail'], availability: allDays({ start: '09:00', end: '21:00' }) },
  { id: 'farid', name: 'Farid Rahman', role: 'Sales associate (student)', supervisor: false, skills: ['retail'], maxHours: 20, availability: daysWindow(['thu', 'fri', 'sat', 'sun'], '09:00', '21:00') },
  { id: 'grace', name: 'Grace Kim', role: 'Sales associate', supervisor: false, skills: ['retail'], maxHours: 28, availability: daysWindow(['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], '09:00', '21:00') },
  { id: 'hugo', name: 'Hugo Silva', role: 'Sales associate', supervisor: false, skills: ['retail'], maxHours: 24, availability: { wed: [{ start: '13:00', end: '21:00' }], thu: [{ start: '13:00', end: '21:00' }], fri: [{ start: '09:00', end: '21:00' }], sat: [{ start: '09:00', end: '21:00' }], sun: [{ start: '09:00', end: '21:00' }] } },
];

const retailWeekly = {
  schema: WEEKLY_SCHEMA,
  id: 'retail-store-week',
  name: 'Retail store — sample week',
  weekLabel: 'Back-to-school week · synthetic demo',
  employees: retailEmployees,
  fixedAssignments: [{ employeeId: 'luis', shiftId: 'tue-am' }],
  preferences: [
    { employeeId: 'dana', shiftId: 'sat-am', level: 'avoid' },
    { employeeId: 'luis', shiftId: 'sun-am', level: 'avoid' },
    { employeeId: 'ben', shiftId: 'sun-eve', level: 'prefer' },
    { employeeId: 'elena', shiftId: 'sat-pm', level: 'avoid' },
    { employeeId: 'chloe', shiftId: 'sat-am', level: 'prefer' },
    { employeeId: 'devon', shiftId: 'fri-eve', level: 'prefer' },
    { employeeId: 'farid', shiftId: 'sun-pm', level: 'prefer' },
    { employeeId: 'grace', shiftId: 'mon-am', level: 'avoid' },
    { employeeId: 'hugo', shiftId: 'wed-eve', level: 'avoid' },
  ],
  notes: 'Synthetic demo only — availability and hour caps are user-configured inputs.',
};

const repairRules = {
  schema: RULES_SCHEMA,
  id: 'repair-shop-rules',
  name: 'Repair shop — specialized skills & competing priorities',
  description: 'Diagnostics, electronics and small-engine benches need certified staff; front desk needs a supervisor; Friday overflow bench may be left understaffed with penalty.',
  shifts: DAYS.slice(0, 5).flatMap((day) => [
    shift(`${day}-diag`, day, 'Diagnostics', '08:00', '12:00', 1, { requiredSkills: ['diagnostics'] }),
    shift(`${day}-bench`, day, 'Electronics Bench', '08:00', '16:00', 1, { requiredSkills: ['electronics'] }),
    shift(`${day}-small`, day, 'Small Engine', '12:00', '18:00', 1, { requiredSkills: ['small-engine'] }),
    shift(`${day}-front`, day, 'Front Desk', '09:00', '17:00', 1, { requiresSupervisor: true }),
  ]).concat([
    shift('fri-overflow', 'fri', 'Overflow Bench (optional)', '12:00', '17:00', 1, { requiredSkills: ['electronics'], allowUnderstaffing: true }),
  ]),
  defaults: { minHours: 8, maxHours: 36, minRestHours: 10 },
  weights: { understaffing: 45, avoidPreference: 9, preferPreference: 4, hoursImbalance: 1 },
  createdWith: { mode: 'example', model: null },
};

const repairWeekly = {
  schema: WEEKLY_SCHEMA,
  id: 'repair-shop-week',
  name: 'Repair shop — sample week',
  weekLabel: 'Bench rotation · synthetic demo',
  employees: [
    { id: 'rosa', name: 'Rosa Delgado', role: 'Owner / lead technician', supervisor: true, skills: ['diagnostics', 'electronics'], availability: daysWindow(['mon', 'tue', 'wed', 'thu'], '08:00', '18:00') },
    { id: 'hasan', name: 'Hasan Yilmaz', role: 'Service manager', supervisor: true, skills: ['diagnostics', 'small-engine'], availability: daysWindow(['mon', 'tue', 'thu', 'fri'], '08:00', '18:00') },
    { id: 'imani', name: 'Imani Clarke', role: 'Electronics technician', supervisor: false, skills: ['electronics'], availability: daysWindow(['mon', 'tue', 'wed', 'thu', 'fri'], '08:00', '16:00') },
    { id: 'caleb', name: 'Caleb Nguyen', role: 'Electronics technician', supervisor: false, skills: ['electronics', 'small-engine'], availability: daysWindow(['mon', 'wed', 'thu', 'fri'], '08:00', '18:00') },
    { id: 'june', name: 'June Park', role: 'Small-engine technician', supervisor: false, skills: ['small-engine'], availability: daysWindow(['tue', 'wed', 'thu', 'fri'], '12:00', '18:00') },
    { id: 'otto', name: 'Otto Fischer', role: 'Diagnostics technician', supervisor: false, skills: ['diagnostics', 'electronics'], availability: daysWindow(['mon', 'tue', 'wed', 'thu', 'fri'], '08:00', '17:00') },
    { id: 'priya', name: 'Priya Shah', role: 'Apprentice technician', supervisor: false, skills: ['electronics', 'small-engine'], maxHours: 24, availability: daysWindow(['mon', 'tue', 'wed', 'thu', 'fri'], '08:00', '18:00') },
  ],
  fixedAssignments: [{ employeeId: 'imani', shiftId: 'mon-bench' }],
  preferences: [
    { employeeId: 'rosa', shiftId: 'wed-front', level: 'avoid' },
    { employeeId: 'hasan', shiftId: 'mon-diag', level: 'prefer' },
    { employeeId: 'otto', shiftId: 'fri-diag', level: 'prefer' },
    { employeeId: 'june', shiftId: 'fri-small', level: 'prefer' },
    { employeeId: 'caleb', shiftId: 'thu-small', level: 'avoid' },
    { employeeId: 'priya', shiftId: 'fri-overflow', level: 'prefer' },
  ],
  notes: 'Synthetic demo only — skill matrix and optional understaffing are explicit user rules.',
};

const infeasibleRules = {
  schema: RULES_SCHEMA,
  id: 'infeasible-friday-rules',
  name: 'Infeasible demo — Friday closing shortfall',
  description: 'A deliberately infeasible coffee-shop Friday: closing requires three barista-qualified employees, but only two qualified people are available for the whole closing shift.',
  shifts: [
    shift('fri-open', 'fri', 'Opening', '07:00', '15:00', 2, { requiresSupervisor: true, requiredSkills: ['barista'] }),
    shift('fri-close', 'fri', 'Closing', '15:00', '23:00', 3, { requiresSupervisor: true, requiredSkills: ['barista'] }),
  ],
  defaults: { minHours: 0, maxHours: 40, minRestHours: 10 },
  weights: { understaffing: 60, avoidPreference: 8, preferPreference: 3, hoursImbalance: 1 },
  createdWith: { mode: 'example', model: null },
};

const infeasibleWeekly = {
  schema: WEEKLY_SCHEMA,
  id: 'infeasible-friday-week',
  name: 'Infeasible demo — Friday input',
  weekLabel: 'Friday shortfall · synthetic demo',
  employees: [
    { id: 'maya', name: 'Maya Chen', role: 'Store lead', supervisor: true, skills: ['barista'], availability: daysWindow(['fri'], '07:00', '23:00') },
    { id: 'jonas', name: 'Jonas Weber', role: 'Shift lead', supervisor: true, skills: ['barista'], availability: daysWindow(['fri'], '07:00', '23:00') },
    { id: 'priya', name: 'Priya Nair', role: 'Shift lead', supervisor: true, skills: ['barista'], availability: daysWindow(['fri'], '07:00', '15:00') },
    { id: 'nora', name: 'Nora Okafor', role: 'Barista', supervisor: false, skills: ['barista'], availability: {} },
    { id: 'leo', name: 'Leo Martins', role: 'Counter', supervisor: false, skills: [], availability: daysWindow(['fri'], '07:00', '23:00') },
    { id: 'sam', name: 'Sam Rivera', role: 'Counter', supervisor: false, skills: [], availability: daysWindow(['fri'], '07:00', '23:00') },
  ],
  fixedAssignments: [],
  preferences: [{ employeeId: 'maya', shiftId: 'fri-close', level: 'prefer' }],
  notes: 'Deliberately infeasible synthetic scenario. Only two barista-qualified employees are available for closing; three are required.',
};

export const SCENARIOS = [
  { id: 'coffee-shop', title: 'Coffee shop', subtitle: 'Opening, closing & supervisor coverage', rules: coffeeRules, weekly: coffeeWeekly },
  { id: 'retail-store', title: 'Retail store', subtitle: 'Availability-led scheduling', rules: retailRules, weekly: retailWeekly },
  { id: 'repair-shop', title: 'Repair shop', subtitle: 'Specialized skills & competing priorities', rules: repairRules, weekly: repairWeekly },
  { id: 'infeasible-friday', title: 'Infeasible demo', subtitle: 'Friday closing shortfall & conflict explanation', rules: infeasibleRules, weekly: infeasibleWeekly },
];

export function cloneScenario(scenario) {
  return JSON.parse(JSON.stringify({ rules: scenario.rules, weekly: scenario.weekly }));
}
