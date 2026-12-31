/**
 * Pure scheduling domain logic: problem preparation, independent schedule
 * validation, objective scoring, greedy baseline and conflict explanations.
 * No Z3 or DOM dependency; useable from Node tests, the browser worker, and UI.
 */
import {
  WEEKDAY_LABELS,
  WEEKDAY_SHORT,
  employeeQualifiedForShift,
  employeeAvailableForShift,
  eligibilityForShift,
  getEmployeeLimits,
  parseTime,
  shiftDurationMinutes,
  formatDuration,
  formatHours,
  formatTime,
  parseRules,
  parseWeekly,
} from './model.js';

export function prepareProblem(rules, weekly) {
  const dayIndex = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
  const employees = weekly.employees.map((e, idx) => {
    const limits = getEmployeeLimits(rules, e);
    return {
      ...e,
      index: idx,
      minMinutes: Math.round(limits.minHours * 60),
      maxMinutes: Math.round(limits.maxHours * 60),
      minHours: limits.minHours,
      maxHours: limits.maxHours,
    };
  });
  const employeeById = new Map(employees.map((e) => [e.id, e]));
  const shifts = rules.shifts.map((s, idx) => {
    const startMin = parseTime(s.start);
    const endMin = parseTime(s.end);
    const durationMin = endMin - startMin;
    return {
      ...s,
      index: idx,
      dayIndex: dayIndex[s.day],
      dayLabel: WEEKDAY_LABELS[s.day],
      dayShort: WEEKDAY_SHORT[s.day],
      startMin,
      endMin,
      durationMin,
      absStart: dayIndex[s.day] * 1440 + startMin,
      absEnd: dayIndex[s.day] * 1440 + endMin,
    };
  });
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const restMinutes = Math.round(rules.defaults.minRestHours * 60);

  const eligibility = new Map();
  const eligibleByShift = new Map();
  const eligibleShiftsByEmployee = new Map();
  for (const e of employees) eligibleShiftsByEmployee.set(e.id, []);
  for (const s of shifts) {
    const list = [];
    for (const e of employees) {
      const info = eligibilityForShift(e, s);
      eligibility.set(`${e.id}::${s.id}`, info);
      if (info.eligible) {
        list.push(e);
        eligibleShiftsByEmployee.get(e.id).push(s);
      }
    }
    eligibleByShift.set(s.id, list);
  }

  const pairConflictsByEmployee = new Map();
  const allPairConflicts = [];
  for (const e of employees) {
    const list = [];
    const es = eligibleShiftsByEmployee.get(e.id);
    for (let i = 0; i < es.length; i += 1) {
      for (let j = i + 1; j < es.length; j += 1) {
        const a = es[i];
        const b = es[j];
        let kind = null;
        let gap = 0;
        if (a.absStart < b.absEnd && b.absStart < a.absEnd) kind = 'overlap';
        else {
          gap = b.absStart >= a.absEnd ? b.absStart - a.absEnd : a.absStart - b.absEnd;
          if (gap < restMinutes) kind = 'rest';
        }
        if (kind) {
          const pair = { employeeId: e.id, a, b, kind, gap };
          list.push(pair);
          allPairConflicts.push(pair);
        }
      }
    }
    pairConflictsByEmployee.set(e.id, list);
  }

  const prefsByKey = new Map();
  for (const p of weekly.preferences) {
    if (employeeById.has(p.employeeId) && shiftById.has(p.shiftId)) {
      prefsByKey.set(`${p.employeeId}::${p.shiftId}`, p.level);
    }
  }
  const fixedByKey = new Set(weekly.fixedAssignments.map((f) => `${f.employeeId}::${f.shiftId}`));
  const totalRequiredMinutes = shifts.reduce((a, s) => a + s.requiredCount * s.durationMin, 0);
  const avgMinutes = employees.length ? Math.round(totalRequiredMinutes / employees.length) : 0;

  // Local analytic shortfall checks (used to phrase explanations and preflight hints).
  const localShortfalls = [];
  for (const s of shifts) {
    const eligible = eligibleByShift.get(s.id);
    if (!s.allowUnderstaffing && eligible.length < s.requiredCount) {
      localShortfalls.push({ kind: 'coverage', shiftId: s.id, eligible: eligible.length, required: s.requiredCount });
    }
    if (s.requiresSupervisor) {
      const sup = eligible.filter((e) => e.supervisor);
      if (sup.length === 0) localShortfalls.push({ kind: 'supervisor', shiftId: s.id });
    }
  }
  for (const f of weekly.fixedAssignments) {
    const e = employeeById.get(f.employeeId);
    const s = shiftById.get(f.shiftId);
    if (!e || !s) continue;
    const info = eligibility.get(`${e.id}::${s.id}`);
    if (!info.eligible) localShortfalls.push({ kind: 'fixed_ineligible', employeeId: e.id, shiftId: s.id, qualified: info.qualified, available: info.available });
  }

  return {
    rules,
    weekly,
    employees,
    shifts,
    employeeById,
    shiftById,
    eligibility,
    eligibleByShift,
    eligibleShiftsByEmployee,
    pairConflictsByEmployee,
    allPairConflicts,
    fixedByKey,
    prefsByKey,
    restMinutes,
    totalRequiredMinutes,
    avgMinutes,
    localShortfalls,
  };
}

export function preferenceLevel(problem, employeeId, shiftId) {
  return problem.prefsByKey.get(`${employeeId}::${shiftId}`) || null;
}

export function objectiveFromSchedule(problem, schedule) {
  const { rules, employees, shifts, fixedByKey, prefsByKey, avgMinutes } = problem;
  const w = rules.weights;
  const assignedSet = new Set();
  const shiftCounts = new Map(shifts.map((s) => [s.id, 0]));
  const empMinutes = new Map(employees.map((e) => [e.id, 0]));
  const empBuckets = new Map(employees.map((e) => [e.id, []]));
  for (const a of schedule.assignments || []) {
    if (!problem.employeeById.has(a.employeeId) || !problem.shiftById.has(a.shiftId)) continue;
    const key = `${a.employeeId}::${a.shiftId}`;
    if (assignedSet.has(key)) continue;
    assignedSet.add(key);
    const s = problem.shiftById.get(a.shiftId);
    shiftCounts.set(a.shiftId, (shiftCounts.get(a.shiftId) || 0) + 1);
    empMinutes.set(a.employeeId, (empMinutes.get(a.employeeId) || 0) + s.durationMin);
    empBuckets.get(a.employeeId).push(s);
  }
  let missingTotal = 0;
  const coverage = shifts.map((s) => {
    const count = shiftCounts.get(s.id) || 0;
    const missing = Math.max(0, s.requiredCount - count);
    if (missing > 0) missingTotal += missing;
    const assignedEmployees = [];
    for (const e of employees) {
      if (assignedSet.has(`${e.id}::${s.id}`)) assignedEmployees.push(e);
    }
    return {
      shiftId: s.id,
      day: s.day,
      label: s.label,
      start: s.start,
      end: s.end,
      required: s.requiredCount,
      filled: count,
      missing,
      allowUnderstaffing: s.allowUnderstaffing,
      requiresSupervisor: s.requiresSupervisor,
      supervisorCovered: assignedEmployees.some((e) => e.supervisor),
      assigned: assignedEmployees.map((e) => e.id),
    };
  });
  const hours = employees.map((e) => {
    const minutes = empMinutes.get(e.id) || 0;
    return {
      employeeId: e.id,
      name: e.name,
      minutes,
      hours: minutes / 60,
      minHours: e.minHours,
      maxHours: e.maxHours,
      withinLimits: minutes >= e.minMinutes && minutes <= e.maxMinutes,
    };
  });
  let avoidViolations = 0;
  let avoidHonored = 0;
  let preferMet = 0;
  let preferUnmet = 0;
  const prefDetails = [];
  for (const p of problem.weekly.preferences) {
    const key = `${p.employeeId}::${p.shiftId}`;
    if (!problem.employeeById.has(p.employeeId) || !problem.shiftById.has(p.shiftId)) continue;
    const assigned = assignedSet.has(key);
    if (p.level === 'avoid') {
      if (assigned) avoidViolations += 1;
      else avoidHonored += 1;
      prefDetails.push({ ...p, satisfied: !assigned });
    } else {
      if (assigned) preferMet += 1;
      else preferUnmet += 1;
      prefDetails.push({ ...p, satisfied: assigned });
    }
  }
  const prefTotal = prefDetails.length;
  const prefSatisfied = preferMet + avoidHonored;
  const hourValues = hours.map((h) => h.minutes);
  const imbalanceMinutes = hourValues.length ? Math.max(...hourValues) - Math.min(...hourValues) : 0;
  const underUnits = 60 * w.understaffing * missingTotal;
  const avoidUnits = 60 * w.avoidPreference * avoidViolations;
  const preferUnits = 60 * w.preferPreference * preferUnmet;
  const imbalanceUnits = w.hoursImbalance * imbalanceMinutes;
  const totalUnits = underUnits + avoidUnits + preferUnits + imbalanceUnits;
  return {
    assignedSet,
    coverage,
    hours,
    preferences: {
      total: prefTotal,
      satisfied: prefSatisfied,
      percent: prefTotal ? Math.round((prefSatisfied / prefTotal) * 100) : null,
      preferMet,
      preferUnmet,
      avoidHonored,
      avoidViolations,
      details: prefDetails,
    },
    objective: {
      totalUnits,
      totalPoints: totalUnits / 60,
      missingTotal,
      avoidViolations,
      preferUnmet,
      imbalanceMinutes,
      avgMinutes,
      breakdown: {
        understaffing: { events: missingTotal, weight: w.understaffing, units: underUnits, points: underUnits / 60 },
        avoidPreference: { events: avoidViolations, weight: w.avoidPreference, units: avoidUnits, points: avoidUnits / 60 },
        preferPreference: { events: preferUnmet, weight: w.preferPreference, units: preferUnits, points: preferUnits / 60 },
        hoursImbalance: { minutes: imbalanceMinutes, weight: w.hoursImbalance, units: imbalanceUnits, points: imbalanceUnits / 60 },
      },
    },
  };
}

export function validateSchedule(rulesOrPrepared, weeklyOrNull, maybeSchedule) {
  let problem;
  let schedule;
  if (rulesOrPrepared && rulesOrPrepared.shiftById && rulesOrPrepared.employeeById) {
    problem = rulesOrPrepared;
    schedule = weeklyOrNull;
  } else {
    const pr = parseRules(rulesOrPrepared);
    if (!pr.ok) return { ok: false, violations: [{ code: 'invalid_model', message: `Rules invalid: ${pr.errors.join(' ')}` }], metrics: null, objective: null };
    const pw = parseWeekly(weeklyOrNull, { rules: pr.rules });
    if (!pw.ok) return { ok: false, violations: [{ code: 'invalid_model', message: `Weekly input invalid: ${pw.errors.join(' ')}` }], metrics: null, objective: null };
    problem = prepareProblem(pr.rules, pw.weekly);
    schedule = maybeSchedule;
  }
  const violations = [];
  if (!schedule || typeof schedule !== 'object' || !Array.isArray(schedule.assignments)) {
    return { ok: false, violations: [{ code: 'invalid_schedule', message: 'Schedule must contain an assignments array.' }], metrics: null, objective: null };
  }
  const { rules, employees, shifts, shiftById, employeeById, fixedByKey, restMinutes } = problem;
  const assignedSet = new Set();
  const byShift = new Map(shifts.map((s) => [s.id, []]));
  const byEmployee = new Map(employees.map((e) => [e.id, []]));
  for (const a of schedule.assignments) {
    if (!a || typeof a !== 'object' || typeof a.employeeId !== 'string' || typeof a.shiftId !== 'string') {
      violations.push({ code: 'invalid_assignment', message: 'Assignment entries need employeeId and shiftId.' });
      continue;
    }
    const e = employeeById.get(a.employeeId);
    const s = shiftById.get(a.shiftId);
    if (!e) violations.push({ code: 'unknown_employee', message: `Unknown employee "${a.employeeId}" is assigned.`, employeeId: a.employeeId });
    if (!s) violations.push({ code: 'unknown_shift', message: `Unknown shift "${a.shiftId}" has an assignment.`, shiftId: a.shiftId });
    if (!e || !s) continue;
    const key = `${e.id}::${s.id}`;
    if (assignedSet.has(key)) {
      violations.push({ code: 'duplicate_assignment', message: `${e.name} is assigned twice to ${s.dayLabel} ${s.label}.`, employeeId: e.id, shiftId: s.id });
      continue;
    }
    assignedSet.add(key);
    byShift.get(s.id).push(e);
    byEmployee.get(e.id).push(s);
  }
  for (const f of problem.weekly.fixedAssignments) {
    if (!assignedSet.has(`${f.employeeId}::${f.shiftId}`)) {
      const e = employeeById.get(f.employeeId);
      const s = shiftById.get(f.shiftId);
      if (e && s) violations.push({ code: 'fixed_missing', message: `Fixed assignment missing: ${e.name} must work ${s.dayLabel} ${s.label}.`, employeeId: e.id, shiftId: s.id });
    }
  }
  for (const s of shifts) {
    const assigned = byShift.get(s.id);
    const count = assigned.length;
    const missing = Math.max(0, s.requiredCount - count);
    if (s.allowUnderstaffing) {
      if (count > s.requiredCount) {
        violations.push({ code: 'coverage_overstaffed', message: `${s.dayLabel} ${s.label} has ${count} employees but the required count is ${s.requiredCount}.`, shiftId: s.id });
      }
    } else if (count !== s.requiredCount) {
      violations.push({
        code: count < s.requiredCount ? 'coverage_unfilled' : 'coverage_overstaffed',
        message: `${s.dayLabel} ${s.label} requires ${s.requiredCount} employees but has ${count}.`,
        shiftId: s.id,
        missing,
      });
    }
    if (s.requiresSupervisor && !assigned.some((e) => e.supervisor)) {
      violations.push({ code: 'supervisor_missing', message: `${s.dayLabel} ${s.label} requires a supervisor but none is assigned.`, shiftId: s.id });
    }
    for (const e of assigned) {
      const info = problem.eligibility.get(`${e.id}::${s.id}`);
      if (!info.qualified) {
        violations.push({ code: 'unqualified', message: `${e.name} is assigned to ${s.dayLabel} ${s.label} without required skill(s): ${s.requiredSkills.join(', ')}.`, employeeId: e.id, shiftId: s.id });
      }
      if (!info.available) {
        violations.push({ code: 'unavailable', message: `${e.name} is assigned to ${s.dayLabel} ${s.label} outside their availability (${s.start}–${s.end}).`, employeeId: e.id, shiftId: s.id });
      }
    }
  }
  for (const e of employees) {
    const list = byEmployee.get(e.id);
    let minutes = 0;
    for (const s of list) minutes += s.durationMin;
    if (minutes < e.minMinutes) {
      violations.push({ code: 'hours_min', message: `${e.name} has ${formatHours(minutes)} scheduled, below the minimum ${e.minHours}h.`, employeeId: e.id });
    }
    if (minutes > e.maxMinutes) {
      violations.push({ code: 'hours_max', message: `${e.name} has ${formatHours(minutes)} scheduled, above the maximum ${e.maxHours}h.`, employeeId: e.id });
    }
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (a.absStart < b.absEnd && b.absStart < a.absEnd) {
          violations.push({ code: 'overlap', message: `${e.name} is assigned to overlapping shifts ${a.dayShort} ${a.label} and ${b.dayShort} ${b.label}.`, employeeId: e.id, shiftIds: [a.id, b.id] });
        } else {
          const gap = b.absStart >= a.absEnd ? b.absStart - a.absEnd : a.absStart - b.absEnd;
          if (gap < restMinutes) {
            violations.push({
              code: 'rest',
              message: `${e.name} has only ${formatDuration(gap)} rest between ${a.dayShort} ${a.label} and ${b.dayShort} ${b.label} (minimum ${rules.defaults.minRestHours}h).`,
              employeeId: e.id,
              shiftIds: [a.id, b.id],
            });
          }
        }
      }
    }
  }
  const base = objectiveFromSchedule(problem, schedule);
  return {
    ok: violations.length === 0,
    violations,
    coverage: base.coverage,
    hours: base.hours,
    preferences: base.preferences,
    objective: base.objective,
  };
}

/**
 * Deterministic simple greedy baseline. Intentionally has no backtracking or
 * global optimization: useful as an honest speed/quality comparison baseline.
 */
export function greedySolve(rulesOrPrepared, weeklyOrNull, maybeTarget = null) {
  let problem;
  if (rulesOrPrepared && rulesOrPrepared.shiftById && rulesOrPrepared.employeeById) {
    problem = rulesOrPrepared;
  } else {
    const pr = parseRules(rulesOrPrepared);
    const pw = parseWeekly(weeklyOrNull, { rules: pr.rules });
    problem = prepareProblem(pr.rules, pw.weekly);
  }
  const { shifts, employees, eligibleByShift, employeeById, prefsByKey, fixedByKey, restMinutes, avgMinutes, rules } = problem;
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const assignedSet = new Set();
  const byEmployee = new Map(employees.map((e) => [e.id, []]));
  const byShift = new Map(shifts.map((s) => [s.id, []]));
  const hours = new Map(employees.map((e) => [e.id, 0]));

  function canTake(e, s) {
    if (assignedSet.has(`${e.id}::${s.id}`)) return false;
    if (hours.get(e.id) + s.durationMin > e.maxMinutes) return false;
    for (const other of byEmployee.get(e.id)) {
      if (other.absStart < s.absEnd && s.absStart < other.absEnd) return false;
      const gap = other.absStart >= s.absEnd ? other.absStart - s.absEnd : s.absStart - other.absEnd;
      if (gap < restMinutes) return false;
    }
    return true;
  }
  function doAssign(e, s) {
    assignedSet.add(`${e.id}::${s.id}`);
    byEmployee.get(e.id).push(s);
    byShift.get(s.id).push(e);
    hours.set(e.id, hours.get(e.id) + s.durationMin);
  }

  // Scarcest shifts first to avoid leaving specialized shifts uncovered.
  const ordered = [...shifts].sort((a, b) => {
    const ca = eligibleByShift.get(a.id).length - a.requiredCount;
    const cb = eligibleByShift.get(b.id).length - b.requiredCount;
    if (ca !== cb) return ca - cb;
    return a.absStart - b.absStart;
  });

  for (const s of ordered) {
    const eligible = eligibleByShift.get(s.id);
    const forced = eligible.filter((e) => fixedByKey.has(`${e.id}::${s.id}`));
    for (const e of forced) {
      if (byShift.get(s.id).length < s.requiredCount && canTake(e, s)) doAssign(e, s);
    }
    const candidates = eligible
      .filter((e) => !fixedByKey.has(`${e.id}::${s.id}`))
      .filter((e) => canTake(e, s))
      .map((e) => {
        const pref = prefsByKey.get(`${e.id}::${s.id}`);
        let score = 0;
        if (pref === 'avoid') score += 100;
        if (pref === 'prefer') score -= 40;
        score += Math.abs(hours.get(e.id) + s.durationMin - avgMinutes) - Math.abs(hours.get(e.id) - avgMinutes);
        return { e, score };
      })
      .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.e.id.localeCompare(b.e.id)));
    for (const { e } of candidates) {
      if (byShift.get(s.id).length >= s.requiredCount) break;
      doAssign(e, s);
    }
    // If a fixed employee could not be placed locally, still leave the shift
    // underfilled; validateSchedule will report the hard violation honestly.
  }
  const assignments = [];
  for (const s of shifts) {
    for (const e of byShift.get(s.id)) assignments.push({ employeeId: e.id, shiftId: s.id });
  }
  const schedule = { assignments };
  const validation = validateSchedule(problem, schedule);
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    schedule,
    validation,
    elapsedMs: end - start,
    hardViolations: validation.violations.length,
    feasible: validation.ok,
    objective: validation.objective,
    note: 'Simple deterministic greedy baseline: scarcest-shift order, local hard checks, no backtracking or global optimization.',
  };
}

function coreLabelsForShift(problem, shift) {
  const eligible = problem.eligibleByShift.get(shift.id);
  const names = eligible.map((e) => e.name);
  return names.length ? names.join(', ') : 'none';
}

export function explainConflicts(problem, coreTags, { coreSolverStatus = 'unsat', timeoutMs = null } = {}) {
  const tagSet = new Set(coreTags);
  const explanations = [];
  const suggestions = [];
  const addSuggestion = (text) => {
    if (text && !suggestions.includes(text)) suggestions.push(text);
  };
  const shiftExplained = new Set();
  const explainedShortfallShifts = new Set();
  const fixedIneligible = new Map();
  for (const tag of coreTags) {
    const parts = tag.split(':');
    if (parts[0] === 'fixed' && parts.length === 3) {
      const [ , empId, shiftId ] = parts;
      const info = problem.eligibility.get(`${empId}::${shiftId}`);
      if (info && !info.eligible) {
        const key = `${empId}::${shiftId}`;
        if (!fixedIneligible.has(key)) fixedIneligible.set(key, info);
      }
    }
  }

  // Coverage & supervisor shortfalls: either directly present in core or local-analytic.
  const shiftIdsFromCore = new Set();
  for (const tag of coreTags) {
    const parts = tag.split(':');
    if ((parts[0] === 'coverage' || parts[0] === 'supervisor') && parts[1]) shiftIdsFromCore.add(parts[1]);
  }
  for (const shortfall of problem.localShortfalls) {
    if (shortfall.kind === 'coverage') {
      const s = problem.shiftById.get(shortfall.shiftId);
      if (!s) continue;
      const relevant = tagSet.has(`coverage:${s.id}`) || [...shiftIdsFromCore].length === 0 || coreTags.some((t) => t.endsWith(`:${s.id}`));
      if (!relevant) continue;
      const eligible = problem.eligibleByShift.get(s.id);
      const qualifiedNotAvailable = problem.employees.filter((e) => employeeQualifiedForShift(e, s) && !employeeAvailableForShift(e, s));
      const unqualified = problem.employees.filter((e) => !employeeQualifiedForShift(e, s) && employeeAvailableForShift(e, s));
      const skillText = s.requiredSkills.length ? ` qualified in ${s.requiredSkills.join(' + ')}` : '';
      const eligibleNames = eligible.map((e) => e.name);
      let detail = `${s.dayLabel} · ${s.label} (${s.start}–${s.end}) requires ${s.requiredCount}${skillText} employee${s.requiredCount === 1 ? '' : 's'}, but only ${eligible.length} ${eligible.length === 1 ? 'is' : 'are'} available and qualified for the whole shift (${eligibleNames.join(', ') || 'none'}).`;
      const blockers = [];
      for (const e of qualifiedNotAvailable.slice(0, 4)) blockers.push(`${e.name} is not available for the full period`);
      for (const e of unqualified.slice(0, 4)) blockers.push(`${e.name} lacks ${s.requiredSkills.join(' + ')}`);
      if (blockers.length) detail += ` ${blockers.join('; ')}.`;
      explanations.push({ kind: 'coverage', shiftId: s.id, title: `Coverage shortfall — ${s.dayLabel} ${s.label}`, detail });
      shiftExplained.add(s.id);
      explainedShortfallShifts.add(s.id);
      if (qualifiedNotAvailable.length) addSuggestion(`Widen availability (or remove a fixed unavailability) for ${qualifiedNotAvailable.slice(0, 3).map((e) => e.name).join(', ')} on ${s.dayLabel} ${s.start}–${s.end}.`);
      if (unqualified.length && s.requiredSkills.length) addSuggestion(`Add another available employee qualified in ${s.requiredSkills.join(' + ')} for ${s.dayLabel} ${s.label}.`);
      addSuggestion(`If less coverage is genuinely acceptable, explicitly enable "Allow understaffing" for ${s.dayLabel} ${s.label} (currently a hard rule) or explicitly reduce its required headcount.`);
    } else if (shortfall.kind === 'supervisor') {
      const s = problem.shiftById.get(shortfall.shiftId);
      if (!s) continue;
      if (!tagSet.has(`supervisor:${s.id}`) && !tagSet.has(`coverage:${s.id}`) && coreTags.length && !coreTags.some((t) => t.endsWith(`:${s.id}`))) continue;
      if (shiftExplained.has(s.id)) {
        const ex = explanations.find((x) => x.shiftId === s.id);
        if (ex) ex.detail += ` It also requires a supervisor, but none of the available qualified employees is a supervisor.`;
      } else {
        explanations.push({
          kind: 'supervisor',
          shiftId: s.id,
          title: `Supervisor missing — ${s.dayLabel} ${s.label}`,
          detail: `${s.dayLabel} · ${s.label} (${s.start}–${s.end}) requires a supervisor, but no available qualified employee scheduled for that shift is a supervisor.`,
        });
        shiftExplained.add(s.id);
      }
      addSuggestion(`Schedule an available supervisor for ${s.dayLabel} ${s.label}, or explicitly edit the supervisor requirement for that shift.`);
    }
  }

  // Fixed assignments that are directly ineligible.
  for (const [key, info] of fixedIneligible) {
    const [empId, shiftId] = key.split('::');
    const e = problem.employeeById.get(empId);
    const s = problem.shiftById.get(shiftId);
    if (!e || !s) continue;
    if (!shiftExplained.has(s.id) || true) {
      const reasons = [];
      if (!info.qualified) reasons.push(`lacks required skill${s.requiredSkills.length === 1 ? '' : 's'} ${s.requiredSkills.join(', ')}`);
      if (!info.available) reasons.push(`is not available for ${s.start}–${s.end} on ${s.dayLabel}`);
      explanations.push({
        kind: 'fixed',
        employeeId: e.id,
        shiftId: s.id,
        title: `Fixed assignment conflict — ${e.name} on ${s.dayLabel} ${s.label}`,
        detail: `${e.name} is fixed to ${s.dayLabel} · ${s.label} (${s.start}–${s.end}), but ${reasons.join(' and ')}.`,
      });
    }
    addSuggestion(`Review the fixed assignment for ${e.name} on ${s.dayLabel} ${s.label} (remove or move it explicitly); fixed assignments are hard.`);
  }

  // Hours-related core tags.
  for (const tag of coreTags) {
    const parts = tag.split(':');
    if (parts[0] === 'hours_min' || parts[0] === 'hours_max') {
      const eid = parts[1];
      const e = problem.employeeById.get(eid);
      if (!e) continue;
      const eligibleMinutes = problem.eligibleShiftsByEmployee.get(eid).reduce((a, s) => a + s.durationMin, 0);
      const fixedMinutes = problem.weekly.fixedAssignments
        .filter((f) => f.employeeId === eid)
        .map((f) => problem.shiftById.get(f.shiftId))
        .filter(Boolean)
        .reduce((a, s) => a + s.durationMin, 0);
      if (tag.startsWith('hours_min')) {
        const maxPossible = Math.min(eligibleMinutes, e.maxMinutes);
        explanations.push({
          kind: 'hours',
          employeeId: eid,
          title: `Minimum hours conflict — ${e.name}`,
          detail: `${e.name} must work at least ${e.minHours}h, but at most ${formatHours(maxPossible)} can be assigned from qualified, available shifts${eligibleMinutes < e.minMinutes ? '' : ' given the weekly schedule'}.`,
        });
        addSuggestion(`Lower ${e.name}'s minimum hours or add availability for qualified shifts (minimum hours are hard).`);
      } else {
        explanations.push({
          kind: 'hours',
          employeeId: eid,
          title: `Maximum hours conflict — ${e.name}`,
          detail: `${e.name} is limited to ${e.maxHours}h, but fixed assignments already total ${formatHours(fixedMinutes)} or required coverage pushes above the limit.`,
        });
        addSuggestion(`Raise ${e.name}'s maximum hours or explicitly move/remove a fixed assignment (maximum hours are hard).`);
      }
    }
  }

  // Overlap / rest tags.
  for (const tag of coreTags) {
    const parts = tag.split(':');
    if ((parts[0] === 'overlap' || parts[0] === 'rest') && parts.length >= 4) {
      const [ , eid, s1Id, s2Id ] = parts;
      const e = problem.employeeById.get(eid);
      const a = problem.shiftById.get(s1Id);
      const b = problem.shiftById.get(s2Id);
      if (!e || !a || !b) continue;
      if (explainedShortfallShifts.has(s1Id) || explainedShortfallShifts.has(s2Id)) {
        // A coverage shortfall already explains this conflict; unsat cores are not
        // guaranteed minimal, so suppress secondary rest/overlap propagation tags.
        continue;
      }
      const bothFixed = fixedByKeyHas(problem, eid, s1Id) && fixedByKeyHas(problem, eid, s2Id);
      if (parts[0] === 'overlap') {
        explanations.push({
          kind: 'overlap',
          employeeId: eid,
          title: `Overlapping shifts — ${e.name}`,
          detail: `${e.name} cannot cover both ${a.dayLabel} ${a.label} and ${b.dayLabel} ${b.label} because those shifts overlap${bothFixed ? ' (both are fixed assignments)' : ''}.`,
        });
      } else {
        const gap = b.absStart >= a.absEnd ? b.absStart - a.absEnd : a.absStart - b.absEnd;
        explanations.push({
          kind: 'rest',
          employeeId: eid,
          title: `Rest interval conflict — ${e.name}`,
          detail: `${e.name} would have only ${formatDuration(gap)} rest between ${a.dayLabel} ${a.label} and ${b.dayLabel} ${b.label}, less than the configured ${problem.rules.defaults.minRestHours}h minimum${bothFixed ? ' (both are fixed assignments)' : ''}.`,
        });
      }
      addSuggestion(bothFixed
        ? `Move or remove one of the fixed assignments for ${e.name} on ${a.dayLabel} ${a.label} / ${b.dayLabel} ${b.label} (fixed assignments are hard).`
        : `Adjust ${e.name}'s availability or the shift times/rest rule; the ${problem.rules.defaults.minRestHours}h rest interval is currently hard.`);
    }
  }

  if (explanations.length === 0) {
    const labels = coreTags.slice(0, 8).map((tag) => {
      const parts = tag.split(':');
      if (parts[0] === 'coverage') return `coverage requirement for ${problem.shiftById.get(parts[1])?.dayLabel || ''} ${problem.shiftById.get(parts[1])?.label || parts[1]}`;
      if (parts[0] === 'supervisor') return `supervisor requirement for ${problem.shiftById.get(parts[1])?.dayLabel || ''} ${problem.shiftById.get(parts[1])?.label || parts[1]}`;
      if (parts[0] === 'qualification') return `qualification for ${problem.employeeById.get(parts[1])?.name || parts[1]}`;
      if (parts[0] === 'availability') return `availability for ${problem.employeeById.get(parts[1])?.name || parts[1]}`;
      if (parts[0] === 'fixed') return `fixed assignment for ${problem.employeeById.get(parts[1])?.name || parts[1]}`;
      if (parts[0] === 'hours_min' || parts[0] === 'hours_max') return `hours limit for ${problem.employeeById.get(parts[1])?.name || parts[1]}`;
      return tag;
    });
    explanations.push({
      kind: 'generic',
      title: 'Hard constraints conflict',
      detail: `The hard requirements cannot all be satisfied together${labels.length ? `: ${labels.join('; ')}` : ''}.`,
    });
    addSuggestion('Review the conflicting hard rules above and change them explicitly; the solver never silently relaxes hard constraints.');
  }

  if (!suggestions.length) addSuggestion('Review the highlighted hard rules and edit the rule set or weekly input explicitly; no hard constraint is relaxed automatically.');
  return {
    explanations,
    suggestions,
    coreTags,
    coreSolverStatus,
    timeoutMs,
    note: 'Solver unsat core is a tracked subset sufficient for inconsistency (Z3 does not guarantee it is minimal). Other independent conflicts may also exist; nothing is relaxed automatically.',
  };
}

function fixedByKeyHas(problem, employeeId, shiftId) {
  return problem.fixedByKey.has(`${employeeId}::${shiftId}`);
}
