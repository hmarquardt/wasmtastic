/**
 * Z3-backed scheduling model builder. Pure JS wrapper around z3-solver's
 * high-level API; usable from the browser worker and Node tests.
 */
import { parseRules, parseWeekly, LIMITS } from './model.js';
import { prepareProblem, validateSchedule, explainConflicts } from './solver-core.js';

function modelInt(model, expr) {
  const val = model.eval(expr, true);
  const text = val.toString();
  if (text === 'true') return 1;
  if (text === 'false') return 0;
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

export function buildStructure(ctx, problem) {
  const { Int } = ctx;
  const x = new Map();
  const background = [];
  for (const e of problem.employees) {
    for (const s of problem.shifts) {
      const v = Int.const(`x_${e.index}_${s.index}`);
      x.set(`${e.id}::${s.id}`, v);
      background.push(v.ge(0), v.le(1));
    }
  }
  const missing = new Map();
  for (const s of problem.shifts) {
    if (s.allowUnderstaffing) {
      const m = Int.const(`m_${s.index}`);
      missing.set(s.id, m);
      background.push(m.ge(0), m.le(s.requiredCount));
    }
  }
  const { rules, shifts, employees, fixedByKey, prefsByKey } = problem;
  const tagged = [];
  const add = (tag, expr) => tagged.push({ tag, expr });

  // Eligibility: x=0 when unqualified or unavailable.
  for (const s of shifts) {
    for (const e of employees) {
      const info = problem.eligibility.get(`${e.id}::${s.id}`);
      if (!info.eligible) {
        add(info.qualified ? `availability:${e.id}:${s.id}` : `qualification:${e.id}:${s.id}`, x.get(`${e.id}::${s.id}`).eq(0));
      }
    }
  }
  // Overlap and rest interval incompatibilities per employee.
  for (const pair of problem.allPairConflicts) {
    const x1 = x.get(`${pair.employeeId}::${pair.a.id}`);
    const x2 = x.get(`${pair.employeeId}::${pair.b.id}`);
    add(`${pair.kind}:${pair.employeeId}:${pair.a.id}:${pair.b.id}`, x1.add(x2).le(1));
  }
  // Fixed assignments.
  for (const f of problem.weekly.fixedAssignments) {
    const v = x.get(`${f.employeeId}::${f.shiftId}`);
    if (v) add(`fixed:${f.employeeId}:${f.shiftId}`, v.eq(1));
  }
  // Coverage & supervisor requirements.
  for (const s of shifts) {
    const terms = employees.map((e) => x.get(`${e.id}::${s.id}`));
    const sum = terms.length ? terms.reduce((a, b) => a.add(b)) : Int.val(0);
    if (s.allowUnderstaffing) {
      add(`coverage:${s.id}`, sum.add(missing.get(s.id)).eq(s.requiredCount));
    } else {
      add(`coverage:${s.id}`, sum.eq(s.requiredCount));
    }
    if (s.requiresSupervisor) {
      const sup = employees.filter((e) => e.supervisor).map((e) => x.get(`${e.id}::${s.id}`));
      const supSum = sup.length ? sup.reduce((a, b) => a.add(b)) : Int.val(0);
      add(`supervisor:${s.id}`, supSum.ge(1));
    }
  }
  // Hours limits.
  const hoursExpression = new Map();
  for (const e of employees) {
    const terms = [];
    for (const s of shifts) {
      const dur = s.durationMin;
      if (dur > 0) terms.push(x.get(`${e.id}::${s.id}`).mul(dur));
    }
    const hours = terms.length ? terms.reduce((a, b) => a.add(b)) : Int.val(0);
    hoursExpression.set(e.id, hours);
    add(`hours_min:${e.id}`, hours.ge(e.minMinutes));
    add(`hours_max:${e.id}`, hours.le(e.maxMinutes));
  }
  // Objective terms and linearized imbalance variables.
  const { weights } = rules;
  const softTerms = [];
  let activeTerms = 0;
  for (const s of shifts) {
    if (missing.has(s.id) && weights.understaffing > 0) {
      softTerms.push(missing.get(s.id).mul(60 * weights.understaffing));
      activeTerms += 1;
    }
  }
  const objectiveAux = [];
  for (const p of problem.weekly.preferences) {
    if (!prefsByKey.has(`${p.employeeId}::${p.shiftId}`)) continue;
    const v = x.get(`${p.employeeId}::${p.shiftId}`);
    if (!v) continue;
    if (p.level === 'avoid' && weights.avoidPreference > 0) {
      softTerms.push(v.mul(60 * weights.avoidPreference));
      activeTerms += 1;
    } else if (p.level === 'prefer' && weights.preferPreference > 0) {
      softTerms.push(Int.val(1).sub(v).mul(60 * weights.preferPreference));
      activeTerms += 1;
    }
  }
  if (weights.hoursImbalance > 0) {
    // Fairness = range of scheduled hours (max hours - min hours). Linear and
    // easier to prove optimal than a sum of absolute deviations while still
    // penalising uneven distribution.
    const maxH = Int.const('max_hours');
    const minH = Int.const('min_hours');
    objectiveAux.push(maxH.ge(0), maxH.le(20000), minH.ge(0), minH.le(20000));
    for (const e of employees) {
      objectiveAux.push(maxH.ge(hoursExpression.get(e.id)));
      objectiveAux.push(minH.le(hoursExpression.get(e.id)));
    }
    softTerms.push(maxH.sub(minH).mul(weights.hoursImbalance));
    activeTerms += 1;
  }
  const costExpr = softTerms.length ? softTerms.reduce((a, b) => a.add(b)) : Int.val(0);
  return {
    x,
    missing,
    background,
    tagged,
    hoursExpression,
    objectiveAux,
    costExpr,
    hasActiveObjective: activeTerms > 0 && softTerms.length > 0,
  };
}

function extractSchedule(structure, problem, model) {
  const assignments = [];
  for (const s of problem.shifts) {
    for (const e of problem.employees) {
      const v = structure.x.get(`${e.id}::${s.id}`);
      if (v && modelInt(model, v) === 1) assignments.push({ employeeId: e.id, shiftId: s.id });
    }
  }
  return { assignments };
}

function summarizeModel(problem, structure) {
  return {
    employees: problem.employees.length,
    shifts: problem.shifts.length,
    variables: structure.x.size + structure.missing.size,
    trackedHardConstraints: structure.tagged.length,
    backgroundConstraints: structure.background.length,
    preferences: problem.weekly.preferences.length,
    fixedAssignments: problem.weekly.fixedAssignments.length,
  };
}

function coreTagsFromSolver(solver, tagBySymbol) {
  const vec = solver.unsatCore();
  const tags = [];
  const len = vec.length();
  for (let i = 0; i < len; i += 1) {
    const text = vec.get(i).toString();
    if (tagBySymbol.has(text)) tags.push(tagBySymbol.get(text));
  }
  return tags;
}

function analyzeInfeasible(ctx, problem, structure, timeoutMs) {
  const { Solver, Bool } = ctx;
  const solver = new Solver();
  for (const expr of structure.background) solver.add(expr);
  const tagBySymbol = new Map();
  structure.tagged.forEach((item, idx) => {
    const symbol = `core_${idx}`;
    tagBySymbol.set(symbol, item.tag);
    solver.addAndTrack(item.expr, Bool.const(symbol));
  });
  solver.set('timeout', Math.max(200, Math.min(5000, timeoutMs)));
  return solver.check().then((res) => {
    let coreTags = [];
    if (res === 'unsat') {
      coreTags = coreTagsFromSolver(solver, tagBySymbol);
      return { status: res, coreTags, conflicts: explainConflicts(problem, coreTags, { coreSolverStatus: res, timeoutMs }) };
    }
    const reason = solver.reasonUnknown?.() || '';
    const fallback = explainConflicts(problem, [], { coreSolverStatus: res, timeoutMs });
    fallback.note = `Unsat core extraction returned ${res}${reason ? ` (${reason})` : ''}; showing local conflict checks instead.`;
    return { status: res, coreTags, conflicts: fallback };
  });
}

export async function solveWithZ3(api, rulesRaw, weeklyRaw, { timeoutMs = LIMITS.defaultTimeoutMs, allowFallback = true } = {}) {
  const start = performance.now();
  const rParsed = parseRules(rulesRaw);
  if (!rParsed.ok) return { ok: false, status: 'invalid', errors: rParsed.errors, elapsedMs: performance.now() - start };
  const wParsed = parseWeekly(weeklyRaw, { rules: rParsed.rules });
  if (!wParsed.ok) return { ok: false, status: 'invalid', errors: wParsed.errors, elapsedMs: performance.now() - start };
  const problem = prepareProblem(rParsed.rules, wParsed.weekly);
  const t = Math.max(LIMITS.minTimeoutMs, Math.min(LIMITS.maxTimeoutMs, Math.round(timeoutMs || LIMITS.defaultTimeoutMs)));

  const buildStart = performance.now();
  const ctx = new api.Context('constraint-engine');
  const { Solver, Optimize } = ctx;
  const structure = buildStructure(ctx, problem);
  const buildMs = performance.now() - buildStart;
  const modelStats = summarizeModel(problem, structure);

  const finish = (result) => {
    const elapsedMs = performance.now() - start;
    return {
      ok: true,
      elapsedMs,
      buildMs,
      timeoutMs: t,
      modelStats,
      ...result,
    };
  };

  const finishWithSchedule = (status, model, extra = {}) => {
    const schedule = extractSchedule(structure, problem, model);
    const validation = validateSchedule(problem, schedule);
    return finish({
      ok: validation.ok,
      status,
      provedOptimal: status === 'optimal',
      feasible: validation.ok,
      schedule,
      validation,
      metrics: {
        coverage: validation.coverage,
        hours: validation.hours,
        preferences: validation.preferences,
        objective: validation.objective,
      },
      ...extra,
    });
  };

  // Plain feasibility path when no soft objective has weight.
  if (!structure.hasActiveObjective) {
    const solver = new Solver();
    for (const expr of structure.background) solver.add(expr);
    for (const item of structure.tagged) solver.add(item.expr);
    solver.set('timeout', t);
    const s0 = performance.now();
    const res = await solver.check();
    const solveMs = performance.now() - s0;
    if (res === 'sat') {
      return finishWithSchedule('feasible', solver.model(), {
        solveMs,
        reasonUnknown: '',
        provedOptimal: false,
        note: 'No active objective weight — a feasible schedule is shown, not a proven optimum.',
      });
    }
    if (res === 'unsat') {
      const conflict = await analyzeInfeasible(ctx, problem, structure, t);
      return finish({ ok: false, status: 'infeasible', provedOptimal: false, feasible: false, schedule: null, validation: null, metrics: null, solveMs, conflicts: conflict.conflicts, unsatCoreStatus: conflict.status });
    }
    const reason = solver.reasonUnknown();
    const timedOut = /cancel|timeout/i.test(reason) || performance.now() - s0 >= t;
    return finish({
      ok: false,
      status: timedOut ? 'timed-out' : 'unknown',
      provedOptimal: false,
      feasible: false,
      schedule: null,
      validation: null,
      metrics: null,
      solveMs,
      reasonUnknown: reason,
      note: `Z3 could not determine feasibility within the limit (${res}${reason ? `: ${reason}` : ''}).`,
    });
  }

  // Hybrid optimization:
  // 1) Try Z3 Optimize for a bounded slice (fast optimum proofs on many models).
  // 2) If Optimize does not finish, run an explicit branch-and-bound proof over
  //    plain Z3 Solver using a binary search on an objective-bound constraint.
  const solveStart = performance.now();
  const optSlice = Math.min(3000, Math.max(400, Math.floor(t * 0.4)));
  const opt = new Optimize();
  for (const expr of structure.background) opt.add(expr);
  for (const expr of structure.objectiveAux) opt.add(expr);
  for (const item of structure.tagged) opt.add(item.expr);
  opt.minimize(structure.costExpr);
  opt.set('timeout', optSlice);
  const optRes = await opt.check();
  const optMs = performance.now() - solveStart;
  if (optRes === 'sat') {
    const sch = extractSchedule(structure, problem, opt.model());
    const val = validateSchedule(problem, sch);
    if (!val.ok) {
      return finish({ ok: false, status: 'unknown', provedOptimal: false, feasible: false, schedule: sch, validation: val, metrics: null, solveMs: optMs, reasonUnknown: '', note: 'Optimizer model failed independent schedule validation; refusing to label it feasible or optimal.' });
    }
    return finish({
      ok: true,
      status: 'optimal',
      provedOptimal: true,
      feasible: true,
      schedule: sch,
      validation: val,
      metrics: { coverage: val.coverage, hours: val.hours, preferences: val.preferences, objective: val.objective },
      solveMs: optMs,
      optimizeMs: optMs,
      reasonUnknown: '',
      optimalityProof: { method: 'z3-optimize', optimizerStatus: 'sat', sliceMs: optSlice },
      note: 'Proven optimal: Z3 Optimize returned sat for the configured weighted objective.',
    });
  }
  if (optRes === 'unsat') {
    const conflict = await analyzeInfeasible(ctx, problem, structure, t);
    return finish({ ok: false, status: 'infeasible', provedOptimal: false, feasible: false, schedule: null, validation: null, metrics: null, solveMs: optMs, optimizeMs: optMs, conflicts: conflict.conflicts, unsatCoreStatus: conflict.status });
  }
  const optReason = opt.reasonUnknown();
  let remaining = Math.ceil(t - (performance.now() - solveStart));
  if (remaining <= 0) {
    return finish({
      ok: false,
      status: 'timed-out',
      provedOptimal: false,
      feasible: false,
      schedule: null,
      validation: null,
      metrics: null,
      solveMs: performance.now() - solveStart,
      optimizeMs: optMs,
      reasonUnknown: optReason || 'optimizer timeout',
      note: 'Optimization timed out before a schedule was found. Increase the time limit or simplify the problem.',
    });
  }
  // Fresh context so a timed-out Optimize instance cannot affect the branch search.
  const branchCtx = new api.Context('constraint-engine-branch');
  const branchStructure = buildStructure(branchCtx, problem);
  const BranchSolver = branchCtx.Solver;
  const solver = new BranchSolver();
  for (const expr of branchStructure.background) solver.add(expr);
  for (const expr of branchStructure.objectiveAux) solver.add(expr);
  for (const item of branchStructure.tagged) solver.add(item.expr);
  solver.set('timeout', Math.max(1, remaining));
  const firstRes = await solver.check();
  const initialSolveMs = performance.now() - solveStart - optMs;
  if (firstRes === 'unsat') {
    const conflict = await analyzeInfeasible(branchCtx, problem, branchStructure, t);
    return finish({ ok: false, status: 'infeasible', provedOptimal: false, feasible: false, schedule: null, validation: null, metrics: null, solveMs: performance.now() - solveStart, optimizeMs: optMs, initialSolveMs, conflicts: conflict.conflicts, unsatCoreStatus: conflict.status });
  }
  if (firstRes === 'unknown') {
    const reason = solver.reasonUnknown();
    const timedOut = /cancel|timeout/i.test(reason) || performance.now() - solveStart >= t - 5;
    return finish({
      ok: false,
      status: timedOut ? 'timed-out' : 'unknown',
      provedOptimal: false,
      feasible: false,
      schedule: null,
      validation: null,
      metrics: null,
      solveMs: performance.now() - solveStart,
      optimizeMs: optMs,
      reasonUnknown: reason || optReason,
      note: `${timedOut ? 'Timed out' : 'Z3 returned unknown'} while finding an initial feasible schedule${reason ? ` (${reason})` : ''}.`,
    });
  }

  const initialSchedule = extractSchedule(branchStructure, problem, solver.model());
  const initialValidation = validateSchedule(problem, initialSchedule);
  if (!initialValidation.ok) {
    return finish({
      ok: false,
      status: 'unknown',
      provedOptimal: false,
      feasible: false,
      schedule: initialSchedule,
      validation: initialValidation,
      metrics: null,
      solveMs: performance.now() - solveStart,
      optimizeMs: optMs,
      note: 'Solver model failed independent schedule validation; refusing to label it feasible or optimal.',
    });
  }
  let bestSchedule = initialSchedule;
  let bestValidation = initialValidation;
  let high = initialValidation.objective.totalUnits;
  let low = 0;
  let checks = 1;
  let timedOut = false;
  let timeoutReason = '';
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    remaining = Math.ceil(t - (performance.now() - solveStart));
    if (remaining <= 0) {
      timedOut = true;
      timeoutReason = 'time budget exhausted between bound checks';
      break;
    }
    solver.set('timeout', Math.max(1, remaining));
    solver.push();
    solver.add(branchStructure.costExpr.le(mid));
    const boundRes = await solver.check();
    checks += 1;
    if (boundRes === 'sat') {
      const sch = extractSchedule(branchStructure, problem, solver.model());
      const val = validateSchedule(problem, sch);
      if (val.ok) {
        const actual = val.objective.totalUnits;
        if (actual <= mid) {
          bestSchedule = sch;
          bestValidation = val;
          high = Math.min(mid, actual);
        } else {
          solver.pop();
          return finish({ ok: false, status: 'unknown', provedOptimal: false, feasible: true, schedule: sch, validation: val, metrics: null, solveMs: performance.now() - solveStart, optimizeMs: optMs, note: 'Bound check model disagreed with independent objective validation.' });
        }
      }
      solver.pop();
    } else if (boundRes === 'unsat') {
      solver.pop();
      low = mid + 1;
    } else {
      solver.pop();
      const reason = solver.reasonUnknown();
      timedOut = /cancel|timeout/i.test(reason) || performance.now() - solveStart >= t - 5;
      timeoutReason = reason || (timedOut ? 'timeout' : 'unknown');
      break;
    }
  }
  const solveMs = performance.now() - solveStart;
  if (timedOut) {
    return finish({
      ok: true,
      status: 'timed-out',
      provedOptimal: false,
      feasible: true,
      schedule: bestSchedule,
      validation: bestValidation,
      metrics: { coverage: bestValidation.coverage, hours: bestValidation.hours, preferences: bestValidation.preferences, objective: bestValidation.objective },
      solveMs,
      optimizeMs: optMs,
      initialSolveMs,
      reasonUnknown: timeoutReason || optReason,
      optimizationAttempted: true,
      optimalityProof: { method: 'z3-solver-branch-and-bound', boundChecks: checks, completed: false, currentBoundUnits: high, lowBoundUnits: low, optimizeSliceMs: optSlice },
      note: 'Optimization timed out before optimality was proven; the best feasible schedule found so far is shown with its true objective score. Optimality is unproven.',
    });
  }
  return finish({
    ok: true,
    status: 'optimal',
    provedOptimal: true,
    feasible: true,
    schedule: bestSchedule,
    validation: bestValidation,
    metrics: { coverage: bestValidation.coverage, hours: bestValidation.hours, preferences: bestValidation.preferences, objective: bestValidation.objective },
    solveMs,
    optimizeMs: optMs,
    initialSolveMs,
    reasonUnknown: '',
    optimalityProof: { method: 'z3-solver-branch-and-bound', boundChecks: checks, finalBoundUnits: high, lowerBoundUnits: low, feasibleUpperBoundUnits: initialValidation.objective.totalUnits, optimizeSliceMs: optSlice, optimizerFallbackReason: optReason },
    note: 'Proven optimal: Optimize did not finish in its slice, so Z3 Solver branch-and-bound proved no schedule exists below the reported weighted objective bound.',
  });

}
