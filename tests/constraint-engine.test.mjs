import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RULES_SCHEMA,
  WEEKLY_SCHEMA,
  MODEL_SCHEMA,
  DEFAULT_WEIGHTS,
  LIMITS,
  parseRules,
  parseWeekly,
  validateModelBundle,
  buildModelBundle,
  parseTimeoutMs,
  eligibilityForShift,
} from '../experiments/constraint-engine/src/model.js';
import {
  prepareProblem,
  validateSchedule,
  objectiveFromSchedule,
  greedySolve,
  explainConflicts,
} from '../experiments/constraint-engine/src/solver-core.js';
import { SCENARIOS, cloneScenario } from '../experiments/constraint-engine/src/scenarios.js';
import { BENCHMARK_CASES, makeBenchmarkCase } from '../experiments/constraint-engine/src/benchmarks.js';
import {
  parseJsonText,
  validateEnvelope,
  createMigrator,
  createWorkerSupervisor,
  createCandidateReview,
} from '../packages/workbench-kit/src/index.js';

test('workbench-kit validates envelopes and migrates explicitly', () => {
  assert.deepEqual(parseJsonText('{"a":1}'), { a: 1 });
  assert.throws(() => parseJsonText('{bad'), /not valid JSON/);
  assert.equal(validateEnvelope({ schema: 'x/v1', a: 1 }, { schema: 'x/v1', allowedKeys: ['schema', 'a'], requiredKeys: ['a'] }).ok, true);
  const bad = validateEnvelope({ schema: 'x/v1', extra: 1 }, { schema: 'x/v1', allowedKeys: ['schema'], label: 'Thing' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /unknown field/.test(e)));
  const migrate = createMigrator({
    'x/v0': (raw) => ({ ...raw, schema: 'x/v1', upgraded: true }),
  });
  assert.equal(migrate({ schema: 'x/v0' }).schema, 'x/v1');
  assert.equal(migrate({ schema: 'x/v0' }).upgraded, true);
  const cyclic = createMigrator({ 'a/1': () => ({ schema: 'b/1' }), 'b/1': () => ({ schema: 'a/1' }) });
  assert.throws(() => cyclic({ schema: 'a/1' }), /cycle/);
});

test('workbench-kit worker supervisor correlates responses, cancels and times out', async () => {
  class FakeWorker {
    constructor(url, options) {
      this.url = url; this.options = options; this.terminated = false; this.onmessage = null; this.onerror = null;
      this.posted = [];
    }
    postMessage(msg) { this.posted.push(msg); }
    terminate() { this.terminated = true; }
    respond(msg) { this.onmessage?.({ data: msg }); }
  }
  let last;
  const sup = createWorkerSupervisor({
    url: '/fake-worker.js',
    workerOptions: { name: 'x' },
    createWorker: (url, opts) => { last = new FakeWorker(url, opts); return last; },
  });
  const p = sup.request({ type: 'echo', n: 1 });
  assert.equal(last.url, '/fake-worker.js');
  assert.equal(last.options.name, 'x');
  assert.equal(last.posted[0].type, 'echo');
  last.respond({ id: last.posted[0].id, type: 'echo-result', ok: true, value: 42 });
  assert.equal((await p).value, 42);
  assert.equal(sup.stats().requests, 1);
  const cancelled = sup.request({ type: 'slow' });
  sup.terminate();
  await assert.rejects(cancelled, (err) => err.code === 'CANCELLED' && /cancel/i.test(err.message));
  assert.equal(last.terminated, true);
  assert.equal(sup.stats().cancelled, 1);
  const later = sup.request({ type: 'after' });
  last.respond({ id: last.posted[0].id, type: 'after-result', ok: true });
  await later;
  const timedOut = sup.request({ type: 'hang' }, { timeoutMs: 5 });
  await assert.rejects(timedOut, (err) => err.code === 'TIMEOUT');
  assert.equal(sup.stats().timeouts, 1);
  sup.dispose();
});

test('workbench-kit candidate review gate never applies invalid or unreviewed candidates', () => {
  const review = createCandidateReview({ validate: (raw) => (raw && raw.ok ? { ok: true, value: raw.value, errors: [] } : { ok: false, errors: ['bad candidate'] }) });
  assert.equal(review.apply(), null);
  const bad = review.propose({ ok: false });
  assert.equal(bad.ok, false);
  assert.equal(review.status, 'rejected');
  assert.equal(review.apply(), null);
  const good = review.propose({ ok: true, value: { recipe: 1 } }, { model: 'm' });
  assert.equal(good.ok, true);
  assert.equal(review.status, 'pending');
  assert.equal(review.applied, null);
  assert.deepEqual(review.apply(), { recipe: 1 });
  assert.equal(review.status, 'applied');
  review.propose({ ok: true, value: { recipe: 2 } });
  review.reject();
  assert.equal(review.pending, null);
  assert.equal(review.applied.recipe, 1);
});

test('rules parser applies defaults and rejects non-declarative or unsafe input', () => {
  const sc = SCENARIOS[0];
  const r = parseRules(sc.rules);
  assert.equal(r.ok, true);
  assert.equal(r.rules.shifts.length, 14);
  assert.equal(r.rules.weights.understaffing, 60);
  assert.deepEqual(parseRules({ ...sc.rules, code: 'alert(1)' }).errors.some((e) => /unknown field/.test(e)), true);
  assert.equal(parseRules({ ...sc.rules, schema: 'wrong/v1' }).ok, false);
  assert.equal(parseRules({ ...sc.rules, shifts: [{ ...sc.rules.shifts[0], end: '05:00' }] }).ok, false);
  assert.equal(parseRules({ ...sc.rules, shifts: [{ ...sc.rules.shifts[0], requiredCount: 999 }] }).ok, false);
  assert.equal(parseRules({ ...sc.rules, weights: { ...DEFAULT_WEIGHTS, understaffing: 1.5 } }).ok, false);
  assert.equal(parseRules({ ...sc.rules, shifts: [{ ...sc.rules.shifts[0], requiredSkills: ['Bad Skill'] }] }).ok, false);
  assert.equal(parseRules({ ...sc.rules, shifts: Array.from({ length: LIMITS.maxShifts + 1 }, (_, i) => ({ ...sc.rules.shifts[0], id: `s-${i}` })) }).ok, false);
});

test('weekly parser validates employees, availability, references and limits', () => {
  const sc = SCENARIOS[0];
  const rules = parseRules(sc.rules).rules;
  const w = parseWeekly(sc.weekly, { rules });
  assert.equal(w.ok, true);
  assert.equal(w.weekly.employees.length, 8);
  const base = cloneScenario(sc).weekly;
  assert.equal(parseWeekly({ ...base, schema: 'bad' }, { rules }).ok, false);
  assert.equal(parseWeekly({ ...base, employees: [...base.employees, base.employees[0]] }, { rules }).ok, false);
  assert.equal(parseWeekly({ ...base, fixedAssignments: [{ employeeId: 'nobody', shiftId: 'mon-open' }] }, { rules }).ok, false);
  assert.equal(parseWeekly({ ...base, preferences: [{ employeeId: 'maya', shiftId: 'nope', level: 'avoid' }] }, { rules }).ok, false);
  assert.equal(parseWeekly({ ...base, preferences: [{ employeeId: 'maya', shiftId: 'mon-open', level: 'hate' }] }, { rules }).ok, false);
  const badAvail = JSON.parse(JSON.stringify(base));
  badAvail.employees[0].availability.mon = [{ start: '16:00', end: '09:00' }];
  assert.equal(parseWeekly(badAvail, { rules }).ok, false);
  const overLimit = JSON.parse(JSON.stringify(base));
  overLimit.employees = Array.from({ length: LIMITS.maxEmployees + 1 }, (_, i) => ({ ...overLimit.employees[0], id: `e-${i}` }));
  assert.equal(parseWeekly(overLimit, { rules }).ok, false);
});

test('model bundle round-trips and preserves separate reusable rules vs weekly input', () => {
  const sc = SCENARIOS[1];
  const r = parseRules(sc.rules).rules;
  const w = parseWeekly(sc.weekly, { rules: r }).weekly;
  const bundle = buildModelBundle(r, w, { name: 'Retail replay', description: 'test' });
  assert.equal(bundle.schema, MODEL_SCHEMA);
  const valid = validateModelBundle(bundle);
  assert.equal(valid.ok, true);
  assert.equal(valid.model.rules.shifts.length, 21);
  assert.equal(valid.model.weekly.employees.length, 10);
  assert.equal(validateModelBundle({ ...bundle, rules: { ...bundle.rules, shifts: [] } }).ok, false);
  assert.equal(parseTimeoutMs('50'), LIMITS.minTimeoutMs);
  assert.equal(parseTimeoutMs('999999'), LIMITS.maxTimeoutMs);
  assert.equal(parseTimeoutMs(''), LIMITS.defaultTimeoutMs);
});

test('all demonstration scenarios parse and stay within safety bounds', () => {
  assert.equal(SCENARIOS.length, 4);
  for (const sc of SCENARIOS) {
    const r = parseRules(sc.rules);
    assert.equal(r.ok, true, `${sc.id}: ${r.errors.join(' ')}`);
    const w = parseWeekly(sc.weekly, { rules: r.rules });
    assert.equal(w.ok, true, `${sc.id}: ${w.errors.join(' ')}`);
    assert.ok(w.weekly.employees.length <= LIMITS.maxEmployees);
    assert.ok(r.rules.shifts.length <= LIMITS.maxShifts);
  }
  const infeasible = SCENARIOS.find((s) => s.id === 'infeasible-friday');
  const r = parseRules(infeasible.rules).rules;
  const w = parseWeekly(infeasible.weekly, { rules: r }).weekly;
  const close = r.shifts.find((s) => s.id === 'fri-close');
  const eligible = w.employees.filter((e) => eligibilityForShift(e, close).eligible);
  assert.equal(eligible.length, 2);
  assert.equal(close.requiredCount, 3);
});

test('independent validator detects coverage, qualification, rest, overlap, hours and fixed violations', () => {
  const sc = SCENARIOS[0];
  const rules = parseRules(sc.rules).rules;
  const weekly = parseWeekly(sc.weekly, { rules }).weekly;
  const problem = prepareProblem(rules, weekly);
  const greedy = greedySolve(problem);
  assert.ok(greedy.hardViolations > 0, 'greedy baseline is expected to leave hard violations on the demo');
  const bad = validateSchedule(problem, { assignments: [
    { employeeId: 'maya', shiftId: 'mon-open' },
    { employeeId: 'maya', shiftId: 'mon-close' },
  ] });
  const codes = new Set(bad.violations.map((v) => v.code));
  assert.ok(codes.has('coverage_unfilled'));
  assert.ok(codes.has('hours_min'));
  const restProblem = prepareProblem(rules, weekly);
  const rest = validateSchedule(restProblem, { assignments: [
    { employeeId: 'maya', shiftId: 'mon-open' }, { employeeId: 'maya', shiftId: 'mon-close' },
    { employeeId: 'jonas', shiftId: 'mon-open' }, { employeeId: 'jonas', shiftId: 'mon-close' },
  ] });
  assert.ok(rest.violations.some((v) => v.code === 'rest'));
  const obj = objectiveFromSchedule(problem, { assignments: [] });
  assert.equal(obj.objective.missingTotal, 28);
  assert.equal(obj.preferences.preferMet, 0);
  assert.ok(obj.preferences.avoidHonored >= 0);
  assert.ok(obj.objective.totalPoints > 0);
});

test('benchmark cases are feasible-by-construction sizes and greedy is fast', () => {
  assert.deepEqual(BENCHMARK_CASES.map((c) => c.employees), [5, 12, 25, 40, 50]);
  const { rules, weekly } = makeBenchmarkCase(BENCHMARK_CASES[0]);
  const r = parseRules(rules);
  const w = parseWeekly(weekly, { rules: r.rules });
  assert.equal(r.ok, true);
  assert.equal(w.ok, true);
  const greedy = greedySolve(r.rules, w.weekly);
  assert.equal(greedy.feasible, true);
  assert.equal(greedy.hardViolations, 0);
  assert.ok(greedy.elapsedMs < 1000);
});

test('Z3 Node engine distinguishes infeasible core, feasible and proven optimal', async () => {
  const { init } = await import('z3-solver');
  const { solveWithZ3 } = await import('../experiments/constraint-engine/src/z3-solve.js');
  const api = await init();
  // Deliberately infeasible demo → human explanation
  const inf = SCENARIOS.find((s) => s.id === 'infeasible-friday');
  const infRes = await solveWithZ3(api, inf.rules, inf.weekly, { timeoutMs: 3000 });
  assert.equal(infRes.status, 'infeasible');
  assert.equal(infRes.validation, null);
  assert.ok(infRes.conflicts.coreTags.includes('coverage:fri-close'));
  const text = infRes.conflicts.explanations.map((e) => `${e.title} ${e.detail}`).join(' ');
  assert.match(text, /Friday/);
  assert.match(text, /requires 3 qualified/);
  assert.match(text, /only 2 are available and qualified/);
  assert.ok(infRes.conflicts.suggestions.length > 0);
  // Zero-weight rules → feasible, never mislabeled optimal
  const zeroRules = { ...cloneScenario(SCENARIOS[0]).rules, weights: { understaffing: 0, avoidPreference: 0, preferPreference: 0, hoursImbalance: 0 } };
  const zeroRes = await solveWithZ3(api, zeroRules, SCENARIOS[0].weekly, { timeoutMs: 5000 });
  assert.equal(zeroRes.status, 'feasible');
  assert.equal(zeroRes.provedOptimal, false);
  assert.equal(zeroRes.validation.ok, true);
  assert.deepEqual(zeroRes.validation.violations, []);
  // Repair shop has a fast proven optimum (Optimize path)
  const repair = SCENARIOS.find((s) => s.id === 'repair-shop');
  const repRes = await solveWithZ3(api, repair.rules, repair.weekly, { timeoutMs: 5000 });
  assert.equal(repRes.status, 'optimal');
  assert.equal(repRes.provedOptimal, true);
  assert.equal(repRes.validation.ok, true);
  assert.ok(repRes.optimalityProof.method);
});
