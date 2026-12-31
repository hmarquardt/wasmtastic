/**
 * Declarative constraint model for WT-004 Constraint Engine.
 * Reusable business rules (shift template, hard limits, objective weights) are
 * stored separately from weekly input data (employees, availability, fixed
 * assignments, preferences). No executable code is accepted anywhere.
 */
export const RULES_SCHEMA = 'wasmtastic.constraint-rules/v0.1';
export const WEEKLY_SCHEMA = 'wasmtastic.constraint-weekly/v0.1';
export const MODEL_SCHEMA = 'wasmtastic.constraint-model/v0.1';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKDAY_LABELS = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};
export const WEEKDAY_SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

export const LIMITS = {
  maxEmployees: 50,
  maxShifts: 35,
  maxPreferences: 300,
  maxFixedAssignments: 200,
  maxAvailabilityWindowsPerDay: 4,
  maxSkillsPerEmployee: 12,
  minTimeoutMs: 100,
  maxTimeoutMs: 30000,
  defaultTimeoutMs: 10000,
  maxDurationMinutes: 16 * 60,
  maxRequiredCount: 20,
};

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function parseTime(value) {
  const m = typeof value === 'string' ? TIME_RE.exec(value) : null;
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatTime(minutes) {
  const m = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function formatHours(minutes) {
  return `${(minutes / 60).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}h`;
}

export const DEFAULT_WEIGHTS = { understaffing: 50, avoidPreference: 8, preferPreference: 3, hoursImbalance: 1 };
export const DEFAULT_LIMITS = { minHours: 0, maxHours: 40, minRestHours: 10 };

function parseDefaults(raw, errors, label) {
  if (raw === undefined) return { ...DEFAULT_LIMITS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${label}.defaults must be an object.`);
    return { ...DEFAULT_LIMITS };
  }
  for (const key of Object.keys(raw)) {
    if (!['minHours', 'maxHours', 'minRestHours'].includes(key)) errors.push(`${label}.defaults has unknown field "${key}".`);
  }
  const out = { ...DEFAULT_LIMITS };
  for (const key of ['minHours', 'maxHours', 'minRestHours']) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  if (!isNum(out.minHours) || out.minHours < 0 || out.minHours > 168) errors.push(`${label}.defaults.minHours must be 0..168.`);
  if (!isNum(out.maxHours) || out.maxHours <= 0 || out.maxHours > 168) errors.push(`${label}.defaults.maxHours must be >0 and <=168.`);
  if (!isNum(out.minRestHours) || out.minRestHours < 0 || out.minRestHours > 24) errors.push(`${label}.defaults.minRestHours must be 0..24.`);
  if (isNum(out.minHours) && isNum(out.maxHours) && out.minHours > out.maxHours) {
    errors.push(`${label}.defaults.minHours cannot exceed maxHours.`);
  }
  return out;
}

function parseWeights(raw, errors, label) {
  if (raw === undefined) return { ...DEFAULT_WEIGHTS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${label}.weights must be an object.`);
    return { ...DEFAULT_WEIGHTS };
  }
  for (const key of Object.keys(raw)) {
    if (!(key in DEFAULT_WEIGHTS)) errors.push(`${label}.weights has unknown field "${key}".`);
  }
  const out = { ...DEFAULT_WEIGHTS };
  for (const key of Object.keys(DEFAULT_WEIGHTS)) {
    if (raw[key] !== undefined) out[key] = raw[key];
    if (!isInt(out[key]) || out[key] < 0 || out[key] > 1000) {
      errors.push(`${label}.weights.${key} must be an integer 0..1000.`);
    }
  }
  return out;
}

function parseIdName(raw, errors, label) {
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) errors.push(`${label}.id must be lowercase letters, numbers and hyphens (max 64).`);
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push(`${label}.name must be 1..120 characters.`);
}

export function parseRules(raw) {
  const errors = [];
  const label = 'Rules';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, rules: null, errors: ['Rules must be a JSON object.'] };
  const allowedTop = new Set(['schema', 'id', 'name', 'description', 'shifts', 'defaults', 'weights', 'createdAt', 'createdWith']);
  for (const key of Object.keys(raw)) if (!allowedTop.has(key)) errors.push(`Rules has unknown field "${key}".`);
  if (raw.schema !== RULES_SCHEMA) errors.push(`Unsupported rules schema "${raw.schema}" (expected ${RULES_SCHEMA}).`);
  parseIdName(raw, errors, label);
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 600)) {
    errors.push('Rules.description must be a string (max 600 characters).');
  }
  if (raw.createdWith !== undefined) {
    if (!raw.createdWith || typeof raw.createdWith !== 'object' || Array.isArray(raw.createdWith)) errors.push('Rules.createdWith must be an object.');
    else {
      for (const key of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(key)) errors.push(`Rules.createdWith has unknown field "${key}".`);
      if (!['manual', 'ai-assisted', 'example', 'imported'].includes(raw.createdWith.mode)) errors.push('Rules.createdWith.mode is invalid.');
    }
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('Rules.createdAt must be an ISO timestamp.');
  const defaults = parseDefaults(raw.defaults, errors, label);
  const weights = parseWeights(raw.weights, errors, label);

  if (!Array.isArray(raw.shifts) || raw.shifts.length === 0) {
    errors.push('Rules.shifts must be a non-empty array.');
  } else if (raw.shifts.length > LIMITS.maxShifts) {
    errors.push(`Rules.shifts exceeds the ${LIMITS.maxShifts}-shift safety limit.`);
  }
  const shifts = [];
  const shiftIds = new Set();
  if (Array.isArray(raw.shifts)) {
    raw.shifts.forEach((sh, idx) => {
      const sl = `Rules.shifts[${idx}]`;
      if (!sh || typeof sh !== 'object' || Array.isArray(sh)) {
        errors.push(`${sl} must be an object.`);
        return;
      }
      const allowedShift = new Set(['id', 'day', 'label', 'start', 'end', 'requiredCount', 'requiredSkills', 'requiresSupervisor', 'allowUnderstaffing']);
      for (const key of Object.keys(sh)) if (!allowedShift.has(key)) errors.push(`${sl} has unknown field "${key}".`);
      if (typeof sh.id !== 'string' || !ID_RE.test(sh.id)) errors.push(`${sl}.id is invalid.`);
      else if (shiftIds.has(sh.id)) errors.push(`${sl}.id "${sh.id}" is duplicated.`);
      if (!WEEKDAYS.includes(sh.day)) errors.push(`${sl}.day must be one of ${WEEKDAYS.join(', ')}.`);
      if (typeof sh.label !== 'string' || !sh.label.trim() || sh.label.length > 60) errors.push(`${sl}.label must be 1..60 characters.`);
      const start = parseTime(sh.start);
      const end = parseTime(sh.end);
      if (start === null) errors.push(`${sl}.start must be HH:MM (00:00–23:59).`);
      if (end === null) errors.push(`${sl}.end must be HH:MM (00:00–23:59).`);
      if (start !== null && end !== null) {
        if (end <= start) errors.push(`${sl}.end must be later than start (overnight shifts are not supported).`);
        else if (end - start > LIMITS.maxDurationMinutes) errors.push(`${sl} exceeds the 16-hour maximum shift duration.`);
      }
      if (!isInt(sh.requiredCount) || sh.requiredCount < 1 || sh.requiredCount > LIMITS.maxRequiredCount) {
        errors.push(`${sl}.requiredCount must be an integer 1..${LIMITS.maxRequiredCount}.`);
      }
      const requiredSkills = sh.requiredSkills === undefined ? [] : sh.requiredSkills;
      if (!Array.isArray(requiredSkills) || requiredSkills.some((s) => typeof s !== 'string' || !ID_RE.test(s))) {
        errors.push(`${sl}.requiredSkills must be an array of lowercase skill ids.`);
      } else if (new Set(requiredSkills).size !== requiredSkills.length) {
        errors.push(`${sl}.requiredSkills must not contain duplicates.`);
      }
      for (const flag of ['requiresSupervisor', 'allowUnderstaffing']) {
        if (sh[flag] !== undefined && typeof sh[flag] !== 'boolean') errors.push(`${sl}.${flag} must be boolean.`);
      }
      if (typeof sh.id === 'string') shiftIds.add(sh.id);
      shifts.push({
        id: sh.id,
        day: sh.day,
        label: typeof sh.label === 'string' ? sh.label.trim() : sh.label,
        start: sh.start,
        end: sh.end,
        requiredCount: sh.requiredCount,
        requiredSkills: Array.isArray(requiredSkills) ? [...new Set(requiredSkills)] : [],
        requiresSupervisor: sh.requiresSupervisor === true,
        allowUnderstaffing: sh.allowUnderstaffing === true,
      });
    });
  }
  if (errors.length) return { ok: false, rules: null, errors };
  const rules = {
    schema: RULES_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    shifts,
    defaults,
    weights,
  };
  if (raw.createdWith) rules.createdWith = { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null };
  if (raw.createdAt) rules.createdAt = raw.createdAt;
  return { ok: true, rules, errors: [] };
}

export function parseWeekly(raw, { rules = null } = {}) {
  const errors = [];
  const label = 'Weekly input';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, weekly: null, errors: ['Weekly input must be a JSON object.'] };
  const allowedTop = new Set(['schema', 'id', 'name', 'weekLabel', 'employees', 'fixedAssignments', 'preferences', 'notes', 'createdAt', 'createdWith']);
  for (const key of Object.keys(raw)) if (!allowedTop.has(key)) errors.push(`Weekly input has unknown field "${key}".`);
  if (raw.schema !== WEEKLY_SCHEMA) errors.push(`Unsupported weekly input schema "${raw.schema}" (expected ${WEEKLY_SCHEMA}).`);
  parseIdName(raw, errors, label);
  if (typeof raw.weekLabel !== 'string' || !raw.weekLabel.trim() || raw.weekLabel.length > 80) errors.push('Weekly input.weekLabel must be 1..80 characters.');
  if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 800)) errors.push('Weekly input.notes must be a string (max 800 characters).');

  const employees = [];
  const empIds = new Set();
  if (!Array.isArray(raw.employees) || raw.employees.length === 0) {
    errors.push('Weekly input.employees must be a non-empty array.');
  } else if (raw.employees.length > LIMITS.maxEmployees) {
    errors.push(`Weekly input.employees exceeds the ${LIMITS.maxEmployees}-employee safety limit.`);
  }
  if (Array.isArray(raw.employees)) {
    raw.employees.forEach((emp, idx) => {
      const el = `employees[${idx}]`;
      if (!emp || typeof emp !== 'object' || Array.isArray(emp)) {
        errors.push(`${el} must be an object.`);
        return;
      }
      const allowedEmp = new Set(['id', 'name', 'role', 'supervisor', 'skills', 'minHours', 'maxHours', 'availability']);
      for (const key of Object.keys(emp)) if (!allowedEmp.has(key)) errors.push(`${el} has unknown field "${key}".`);
      if (typeof emp.id !== 'string' || !ID_RE.test(emp.id)) errors.push(`${el}.id is invalid.`);
      else if (empIds.has(emp.id)) errors.push(`${el}.id "${emp.id}" is duplicated.`);
      if (typeof emp.name !== 'string' || !emp.name.trim() || emp.name.length > 80) errors.push(`${el}.name must be 1..80 characters.`);
      if (typeof emp.role !== 'string' || !emp.role.trim() || emp.role.length > 60) errors.push(`${el}.role must be 1..60 characters.`);
      if (typeof emp.supervisor !== 'boolean') errors.push(`${el}.supervisor must be boolean.`);
      const skills = emp.skills === undefined ? [] : emp.skills;
      if (!Array.isArray(skills) || skills.length > LIMITS.maxSkillsPerEmployee || skills.some((s) => typeof s !== 'string' || !ID_RE.test(s))) {
        errors.push(`${el}.skills must be an array of lowercase skill ids (max ${LIMITS.maxSkillsPerEmployee}).`);
      }
      for (const hk of ['minHours', 'maxHours']) {
        if (emp[hk] !== undefined && (!isNum(emp[hk]) || emp[hk] < 0 || emp[hk] > 168)) errors.push(`${el}.${hk} must be 0..168.`);
      }
      if (isNum(emp.minHours) && isNum(emp.maxHours) && emp.minHours > emp.maxHours) errors.push(`${el}.minHours cannot exceed maxHours.`);
      const availability = {};
      if (emp.availability !== undefined) {
        if (!emp.availability || typeof emp.availability !== 'object' || Array.isArray(emp.availability)) {
          errors.push(`${el}.availability must be an object keyed by weekday.`);
        } else {
          for (const day of Object.keys(emp.availability)) {
            if (!WEEKDAYS.includes(day)) {
              errors.push(`${el}.availability has unknown weekday "${day}".`);
              continue;
            }
            const windows = emp.availability[day];
            if (!Array.isArray(windows) || windows.length > LIMITS.maxAvailabilityWindowsPerDay) {
              errors.push(`${el}.availability.${day} must be an array (max ${LIMITS.maxAvailabilityWindowsPerDay} windows).`);
              continue;
            }
            const parsed = [];
            windows.forEach((win, wi) => {
              if (!win || typeof win !== 'object' || Array.isArray(win)) {
                errors.push(`${el}.availability.${day}[${wi}] must be an object.`);
                return;
              }
              for (const key of Object.keys(win)) if (!['start', 'end'].includes(key)) errors.push(`${el}.availability.${day}[${wi}] has unknown field "${key}".`);
              const s = parseTime(win.start);
              const e = parseTime(win.end);
              if (s === null || e === null || e <= s) errors.push(`${el}.availability.${day}[${wi}] must have start < end in HH:MM.`);
              else parsed.push({ start: win.start, end: win.end });
            });
            availability[day] = parsed;
          }
        }
      }
      if (typeof emp.id === 'string') empIds.add(emp.id);
      const out = {
        id: emp.id,
        name: typeof emp.name === 'string' ? emp.name.trim() : emp.name,
        role: typeof emp.role === 'string' ? emp.role.trim() : emp.role,
        supervisor: emp.supervisor === true,
        skills: Array.isArray(skills) ? [...new Set(skills)] : [],
        availability,
      };
      if (emp.minHours !== undefined) out.minHours = emp.minHours;
      if (emp.maxHours !== undefined) out.maxHours = emp.maxHours;
      employees.push(out);
    });
  }

  const shiftIds = new Set(rules ? rules.shifts.map((s) => s.id) : []);
  const fixedAssignments = [];
  const fixedSeen = new Set();
  const fixedRaw = raw.fixedAssignments === undefined ? [] : raw.fixedAssignments;
  if (!Array.isArray(fixedRaw) || fixedRaw.length > LIMITS.maxFixedAssignments) {
    errors.push(`Weekly input.fixedAssignments must be an array (max ${LIMITS.maxFixedAssignments}).`);
  } else {
    fixedRaw.forEach((f, idx) => {
      const fl = `fixedAssignments[${idx}]`;
      if (!f || typeof f !== 'object' || Array.isArray(f)) {
        errors.push(`${fl} must be an object.`);
        return;
      }
      for (const key of Object.keys(f)) if (!['employeeId', 'shiftId'].includes(key)) errors.push(`${fl} has unknown field "${key}".`);
      if (typeof f.employeeId !== 'string' || typeof f.shiftId !== 'string') errors.push(`${fl} requires employeeId and shiftId strings.`);
      else {
        const pair = `${f.employeeId}::${f.shiftId}`;
        if (fixedSeen.has(pair)) errors.push(`${fl} duplicates a fixed assignment.`);
        fixedSeen.add(pair);
        if (empIds.size && !empIds.has(f.employeeId)) errors.push(`${fl} references unknown employee "${f.employeeId}".`);
        if (rules && !shiftIds.has(f.shiftId)) errors.push(`${fl} references unknown shift "${f.shiftId}".`);
      }
      fixedAssignments.push({ employeeId: f.employeeId, shiftId: f.shiftId });
    });
  }

  const preferences = [];
  const prefSeen = new Set();
  const prefRaw = raw.preferences === undefined ? [] : raw.preferences;
  if (!Array.isArray(prefRaw) || prefRaw.length > LIMITS.maxPreferences) {
    errors.push(`Weekly input.preferences must be an array (max ${LIMITS.maxPreferences}).`);
  } else {
    prefRaw.forEach((p, idx) => {
      const pl = `preferences[${idx}]`;
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push(`${pl} must be an object.`);
        return;
      }
      for (const key of Object.keys(p)) if (!['employeeId', 'shiftId', 'level'].includes(key)) errors.push(`${pl} has unknown field "${key}".`);
      if (typeof p.employeeId !== 'string' || typeof p.shiftId !== 'string') errors.push(`${pl} requires employeeId and shiftId strings.`);
      if (!['prefer', 'avoid'].includes(p.level)) errors.push(`${pl}.level must be "prefer" or "avoid".`);
      if (typeof p.employeeId === 'string' && typeof p.shiftId === 'string') {
        const pair = `${p.employeeId}::${p.shiftId}`;
        if (prefSeen.has(pair)) errors.push(`${pl} duplicates an employee/shift preference.`);
        prefSeen.add(pair);
        if (empIds.size && !empIds.has(p.employeeId)) errors.push(`${pl} references unknown employee "${p.employeeId}".`);
        if (rules && !shiftIds.has(p.shiftId)) errors.push(`${pl} references unknown shift "${p.shiftId}".`);
      }
      preferences.push({ employeeId: p.employeeId, shiftId: p.shiftId, level: p.level });
    });
  }

  if (errors.length) return { ok: false, weekly: null, errors };
  const weekly = {
    schema: WEEKLY_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    weekLabel: raw.weekLabel.trim(),
    employees,
    fixedAssignments,
    preferences,
  };
  if (raw.notes) weekly.notes = raw.notes.trim();
  if (raw.createdWith) weekly.createdWith = { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null };
  if (raw.createdAt) weekly.createdAt = raw.createdAt;
  return { ok: true, weekly, errors: [] };
}

export function validateModelBundle(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['Model bundle must be a JSON object.'] };
  const errors = [];
  const allowed = new Set(['schema', 'name', 'description', 'rules', 'weekly', 'createdAt', 'createdWith']);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) errors.push(`Model bundle has unknown field "${key}".`);
  if (raw.schema !== MODEL_SCHEMA) errors.push(`Unsupported model bundle schema "${raw.schema}" (expected ${MODEL_SCHEMA}).`);
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push('Model bundle.name must be 1..120 characters.');
  const r = parseRules(raw.rules);
  if (!r.ok) errors.push(...r.errors.map((e) => `rules: ${e}`));
  const w = parseWeekly(raw.weekly, { rules: r.ok ? r.rules : null });
  if (!w.ok) errors.push(...w.errors.map((e) => `weekly: ${e}`));
  if (errors.length) return { ok: false, errors };
  return { ok: true, model: { schema: MODEL_SCHEMA, name: raw.name.trim(), description: (raw.description || '').trim(), rules: r.rules, weekly: w.weekly } };
}

export function buildModelBundle(rules, weekly, { name, description = '' } = {}) {
  return {
    schema: MODEL_SCHEMA,
    name: name || `${rules.name} — ${weekly.weekLabel}`,
    description,
    rules,
    weekly,
  };
}

export function slugify(value) {
  return (
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || `model-${Date.now()}`
  );
}

export function getEmployeeLimits(rules, employee) {
  return {
    minHours: employee.minHours !== undefined ? employee.minHours : rules.defaults.minHours,
    maxHours: employee.maxHours !== undefined ? employee.maxHours : rules.defaults.maxHours,
  };
}

export function shiftDurationMinutes(shift) {
  const s = parseTime(shift.start);
  const e = parseTime(shift.end);
  return s === null || e === null || e <= s ? 0 : e - s;
}

export function employeeAvailableForShift(employee, shift) {
  const windows = employee.availability?.[shift.day] || [];
  const s = parseTime(shift.start);
  const e = parseTime(shift.end);
  if (s === null || e === null) return false;
  return windows.some((w) => {
    const ws = parseTime(w.start);
    const we = parseTime(w.end);
    return ws !== null && we !== null && ws <= s && we >= e;
  });
}

export function employeeQualifiedForShift(employee, shift) {
  if (!Array.isArray(shift.requiredSkills) || shift.requiredSkills.length === 0) return true;
  return shift.requiredSkills.every((skill) => employee.skills.includes(skill));
}

export function eligibilityForShift(employee, shift) {
  const qualified = employeeQualifiedForShift(employee, shift);
  const available = employeeAvailableForShift(employee, shift);
  return { qualified, available, eligible: qualified && available };
}

export function parseTimeoutMs(raw) {
  if (raw === undefined || raw === null || raw === '') return LIMITS.defaultTimeoutMs;
  const n = Number(raw);
  if (!Number.isFinite(n)) return LIMITS.defaultTimeoutMs;
  return Math.max(LIMITS.minTimeoutMs, Math.min(LIMITS.maxTimeoutMs, Math.round(n)));
}
