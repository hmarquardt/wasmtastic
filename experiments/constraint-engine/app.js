import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  createWorkerSupervisor,
  downloadTextFile,
  exportJsonFile,
  parseJsonText,
  setupOnboarding,
  waitForCondition,
  readFileText,
} from '/assets/lib/workbench-kit/index.js';
import {
  LIMITS,
  MODEL_SCHEMA,
  RULES_SCHEMA,
  WEEKDAYS,
  WEEKDAY_LABELS,
  WEEKDAY_SHORT,
  WEEKLY_SCHEMA,
  buildModelBundle,
  formatDuration,
  formatHours,
  parseRules,
  parseTimeoutMs,
  parseWeekly,
  slugify,
  validateModelBundle,
} from './src/model.js';
import {
  explainConflicts,
  greedySolve,
  validateSchedule,
} from './src/solver-core.js';
import { SCENARIOS, cloneScenario } from './src/scenarios.js';
import { BENCHMARK_CASES, makeBenchmarkCase } from './src/benchmarks.js';

defineWtAiConfig();

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
};
const fmtMs = (n) => (n == null || !Number.isFinite(n) ? '—' : n < 10 ? `${n.toFixed(1)} ms` : `${n.toFixed(0)} ms`);
const fmtPts = (n) => (n == null || !Number.isFinite(n) ? '—' : `${Number(n).toFixed(1)} pts`);
const SAVED_KEY = 'wasmtastic.constraintengine.models.v1';
const BENCHMARK_TIMEOUT_MS = 2000;

const state = {
  scenarioId: 'coffee-shop',
  rules: null,
  weekly: null,
  timeoutMs: LIMITS.defaultTimeoutMs,
  solverResult: null,
  activeSchedule: null,
  activeValidation: null,
  manualDirty: false,
  solving: false,
  solvingMode: null,
  benchmarkRows: [],
  supervisor: null,
  initInfo: null,
  manifest: null,
  coi: false,
  aiReview: createCandidateReview({ validate: (raw) => validateAiCandidate(raw) }),
  aiTokenMap: new Map(),
  aiMeta: null,
  lastModelNote: '',
};

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
}

/* ---------------- persistence ---------------- */

function loadSavedModels() {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr
      .map((entry) => ({ ...entry, validation: validateModelBundle(entry.model) }))
      .filter((entry) => entry.validation.ok)
      .map((entry) => ({ id: entry.id, name: entry.name, model: entry.validation.model, savedAt: entry.savedAt }));
  } catch {
    return [];
  }
}

function writeSavedModels(list) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 25)));
  } catch {
    // localStorage unavailable or full; app remains usable in memory
  }
}

/* ---------------- solver supervisor ---------------- */

function createSupervisor() {
  return createWorkerSupervisor({
    url: '/experiments/constraint-engine/src/z3-worker.js',
    name: 'constraint-engine-z3',
    onEvent: () => renderTelemetry(),
  });
}

function ensureSupervisor() {
  if (!state.supervisor) state.supervisor = createSupervisor();
  return state.supervisor;
}

function checkIsolation() {
  const coi = typeof window !== 'undefined' && window.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined';
  state.coi = Boolean(coi);
  return state.coi;
}

async function ensureWorkerInit() {
  if (!checkIsolation()) {
    throw new Error('Cross-origin isolation (COOP/COEP) and SharedArrayBuffer are required for the Z3 WASM solver. Other WASMtastic labs are unaffected because these headers apply only to /experiments/constraint-engine/.');
  }
  const sup = ensureSupervisor();
  const res = await sup.request({ type: 'init' }, { timeoutMs: 60000 });
  state.initInfo = {
    initMs: res.initMs,
    totalMs: res.totalMs,
    fetchMs: res.fetchMs,
    decompressMs: res.decompressMs,
    wasmDecodedBytes: res.wasmDecodedBytes,
    wasmCompressedBytes: res.wasmCompressedBytes,
    crossOriginIsolated: res.crossOriginIsolated,
    sharedArrayBuffer: res.sharedArrayBuffer,
  };
  setStatus($('engine-status'), `Z3 5.5.0 WASM ready · cold init ${fmtMs(res.totalMs)} (fetch ${fmtMs(res.fetchMs)} · decompress ${fmtMs(res.decompressMs)} · compile/warmup ${fmtMs(res.initMs)}) · cross-origin isolated · nothing uploaded`);
  renderTelemetry();
  return state.initInfo;
}

/* ---------------- model / solution state ---------------- */

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadScenario(id) {
  const sc = SCENARIOS.find((s) => s.id === id) || SCENARIOS[0];
  const parsedRules = parseRules(sc.rules);
  const parsedWeekly = parseWeekly(sc.weekly, { rules: parsedRules.rules });
  if (!parsedRules.ok || !parsedWeekly.ok) {
    setModelStatus(`Scenario data invalid: ${[...parsedRules.errors, ...parsedWeekly.errors].join(' ')}`, 'error');
    return;
  }
  state.scenarioId = sc.id;
  state.rules = parsedRules.rules;
  state.weekly = parsedWeekly.weekly;
  clearSolution();
  renderAll();
  setModelStatus(`Loaded “${sc.title}” synthetic scenario — ${state.rules.shifts.length} shifts, ${state.weekly.employees.length} employees. Replay locally with no AI inference.`, 'ok');
}

function clearSolution() {
  state.solverResult = null;
  state.activeSchedule = null;
  state.activeValidation = null;
  state.manualDirty = false;
  renderSolutionState();
}

function applyValidModel(rules, weekly, note) {
  state.rules = rules;
  state.weekly = weekly;
  state.scenarioId = 'custom';
  clearSolution();
  renderAll();
  setModelStatus(note, 'ok');
}

function setModelStatus(text, kind = '') {
  setStatus($('model-status'), text, kind);
}

/* ---------------- rendering: scenarios & editors ---------------- */

function renderScenarios() {
  $('scenario-list').innerHTML = SCENARIOS.map(
    (s) => `<button type="button" class="ce-scenario-btn ${state.scenarioId === s.id ? 'is-active' : ''} ${s.id === 'infeasible-friday' ? 'is-infeasible' : ''}" data-scenario="${esc(s.id)}" aria-pressed="${state.scenarioId === s.id}" title="${esc(s.subtitle)}">
      <strong>${esc(s.title)}</strong><span>${esc(s.subtitle)}</span>
    </button>`,
  ).join('');
}

function shiftLabel(rules, shiftId) {
  const s = rules.shifts.find((x) => x.id === shiftId);
  return s ? `${WEEKDAY_SHORT[s.day]} ${s.label} (${s.start}–${s.end})` : shiftId;
}

function employeeName(employeeId) {
  return state.weekly.employees.find((e) => e.id === employeeId)?.name || employeeId;
}

function renderRulesEditor() {
  const r = state.rules;
  if (!r) return;
  $('rules-editor-meta').textContent = `${r.shifts.length} shift${r.shifts.length === 1 ? '' : 's'} · ${r.id}`;
  $('rules-name').value = r.name;
  $('rules-min-hours').value = r.defaults.minHours;
  $('rules-max-hours').value = r.defaults.maxHours;
  $('rules-rest-hours').value = r.defaults.minRestHours;
  $('weight-understaffing').value = r.weights.understaffing;
  $('weight-avoid').value = r.weights.avoidPreference;
  $('weight-prefer').value = r.weights.preferPreference;
  $('weight-imbalance').value = r.weights.hoursImbalance;
  $('shifts-editor').innerHTML = r.shifts
    .map(
      (s, idx) => `<div class="ce-shift-row" data-shift-index="${idx}">
        <label class="ce-field">Day<select data-shift-field="day">${WEEKDAYS.map((d) => `<option value="${d}" ${s.day === d ? 'selected' : ''}>${WEEKDAY_SHORT[d]}</option>`).join('')}</select></label>
        <label class="ce-field">Label<input type="text" data-shift-field="label" value="${esc(s.label)}" maxlength="60" /></label>
        <label class="ce-field">Start<input type="time" data-shift-field="start" value="${esc(s.start)}" /></label>
        <label class="ce-field">End<input type="time" data-shift-field="end" value="${esc(s.end)}" /></label>
        <label class="ce-field">Needed<input type="number" data-shift-field="requiredCount" value="${esc(s.requiredCount)}" min="1" max="20" step="1" /></label>
        <label class="ce-field">Required skills<input type="text" data-shift-field="requiredSkills" value="${esc(s.requiredSkills.join(', '))}" placeholder="e.g. barista, diagnostics" /></label>
        <label class="ce-check-field"><input type="checkbox" data-shift-field="requiresSupervisor" ${s.requiresSupervisor ? 'checked' : ''} /> Supervisor</label>
        <label class="ce-check-field"><input type="checkbox" data-shift-field="allowUnderstaffing" ${s.allowUnderstaffing ? 'checked' : ''} /> Allow short</label>
        <button type="button" class="ce-remove-btn" data-remove-shift="${idx}" aria-label="Remove shift ${esc(s.label)}">✕</button>
      </div>`,
    )
    .join('');
}

function availabilityToText(windows) {
  return (windows || []).map((w) => `${w.start}-${w.end}`).join(', ');
}

function parseAvailabilityText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { ok: true, windows: [] };
  const windows = [];
  for (const part of trimmed.split(',')) {
    const piece = part.trim();
    if (!piece) continue;
    const m = /^(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2})$/.exec(piece);
    if (!m) return { ok: false, error: `Use HH:MM-HH:MM windows separated by commas (got "${piece}").` };
    windows.push({ start: m[1], end: m[2] });
  }
  return { ok: true, windows };
}

function renderWeeklyEditor() {
  const w = state.weekly;
  if (!w) return;
  $('weekly-editor-meta').textContent = `${w.employees.length} employees · ${w.fixedAssignments.length} fixed · ${w.preferences.length} preferences`;
  $('weekly-name').value = w.name;
  $('weekly-label').value = w.weekLabel;
  $('employees-editor').innerHTML = w.employees
    .map(
      (e, idx) => `<div class="ce-emp-row" data-emp-index="${idx}">
        <div class="ce-emp-top">
          <div class="ce-field"><span>Employee id</span><strong class="mono">${esc(e.id)}</strong></div>
          <label class="ce-field">Name<input type="text" data-emp-field="name" value="${esc(e.name)}" maxlength="80" /></label>
          <label class="ce-field">Role<input type="text" data-emp-field="role" value="${esc(e.role)}" maxlength="60" /></label>
          <label class="ce-field">Min h<input type="number" data-emp-field="minHours" value="${e.minHours === undefined ? '' : esc(e.minHours)}" min="0" max="168" step="0.5" placeholder="default" /></label>
          <label class="ce-field">Max h<input type="number" data-emp-field="maxHours" value="${e.maxHours === undefined ? '' : esc(e.maxHours)}" min="0.5" max="168" step="0.5" placeholder="default" /></label>
          <button type="button" class="ce-remove-btn" data-remove-emp="${idx}" aria-label="Remove employee ${esc(e.name)}">✕</button>
        </div>
        <div class="ce-emp-top">
          <label class="ce-check-field"><input type="checkbox" data-emp-field="supervisor" ${e.supervisor ? 'checked' : ''} /> Supervisor</label>
          <label class="ce-field ce-emp-skills">Skills (comma-separated ids)<input type="text" data-emp-field="skills" value="${esc(e.skills.join(', '))}" placeholder="barista, diagnostics" /></label>
        </div>
        <div class="ce-avail-grid">
          ${WEEKDAYS.map((d) => `<label class="ce-field">${WEEKDAY_SHORT[d]}<input type="text" data-emp-avail="${d}" value="${esc(availabilityToText(e.availability?.[d]))}" placeholder="unavailable" /></label>`).join('')}
        </div>
      </div>`,
    )
    .join('');

  const empOptions = w.employees.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
  const shiftOptions = state.rules.shifts.map((s) => `<option value="${esc(s.id)}">${esc(shiftLabel(state.rules, s.id))}</option>`).join('');
  for (const id of ['fixed-emp-select', 'pref-emp-select', 'manual-emp-select']) $(id).innerHTML = empOptions;
  for (const id of ['fixed-shift-select', 'pref-shift-select', 'manual-shift-select']) $(id).innerHTML = shiftOptions;

  $('fixed-editor').innerHTML = w.fixedAssignments.length
    ? w.fixedAssignments
        .map(
          (f, idx) => `<div class="ce-edit-item"><span><strong>${esc(employeeName(f.employeeId))}</strong> → ${esc(shiftLabel(state.rules, f.shiftId))}</span><button type="button" class="ce-remove-btn" data-remove-fixed="${idx}" aria-label="Remove fixed assignment">✕</button></div>`,
        )
        .join('')
    : '<p class="ce-empty">No fixed assignments. Fixed assignments are hard and cannot be overridden by the solver.</p>';

  $('prefs-editor').innerHTML = w.preferences.length
    ? w.preferences
        .map(
          (p, idx) => `<div class="ce-edit-item"><span><strong>${esc(employeeName(p.employeeId))}</strong> ${p.level === 'avoid' ? 'avoids' : 'prefers'} ${esc(shiftLabel(state.rules, p.shiftId))}</span><button type="button" class="ce-remove-btn" data-remove-pref="${idx}" aria-label="Remove preference">✕</button></div>`,
        )
        .join('')
    : '<p class="ce-empty">No soft preferences. Add preferred or avoided shifts to shape the objective.</p>';
}

function renderEditors() {
  renderRulesEditor();
  renderWeeklyEditor();
}

function renderSavedModels() {
  const saved = loadSavedModels();
  $('saved-models-count').textContent = `${saved.length} saved`;
  $('saved-models').innerHTML = saved.length
    ? saved
        .map(
          (entry) => `<div class="ce-saved-item"><span><strong>${esc(entry.name)}</strong> <span class="mono ce-count">${esc(entry.model.rules.shifts.length)} shifts · ${esc(entry.model.weekly.employees.length)} people</span></span><div class="ce-btn-row"><button type="button" class="ce-btn" data-saved-load="${esc(entry.id)}">Load</button><button type="button" class="ce-btn" data-saved-export="${esc(entry.id)}">Export</button><button type="button" class="ce-btn" data-saved-delete="${esc(entry.id)}">Delete</button></div></div>`,
        )
        .join('')
    : '<p class="ce-empty">No saved models yet. “Save model” stores the validated rules + weekly input in this browser only.</p>';
}

/* ---------------- rendering: results ---------------- */

function currentCov() {
  return state.activeValidation?.coverage || null;
}

function renderRoster() {
  const grid = $('roster-grid');
  const rules = state.rules;
  const cov = currentCov();
  const violations = state.activeValidation?.violations || [];
  const badPairs = new Set();
  for (const v of violations) {
    if ((v.code === 'unqualified' || v.code === 'unavailable' || v.code === 'duplicate_assignment') && v.employeeId && v.shiftId) {
      badPairs.add(`${v.employeeId}::${v.shiftId}`);
    }
  }
  const covByShift = new Map((cov || []).map((c) => [c.shiftId, c]));
  const byDay = new Map(WEEKDAYS.map((d) => [d, []]));
  for (const s of rules.shifts) byDay.get(s.day).push(s);
  grid.innerHTML = WEEKDAYS.map((day) => {
    const shifts = byDay.get(day).sort((a, b) => a.start.localeCompare(b.start));
    return `<div class="ce-day-col">
      <div class="ce-day-head">${WEEKDAY_LABELS[day]}<span>${shifts.length ? `${shifts.length} shift${shifts.length === 1 ? '' : 's'}` : 'closed'}</span></div>
      <div class="ce-day-body">
        ${
          shifts.length
            ? shifts
                .map((s) => {
                  const c = covByShift.get(s.id);
                  const filled = c ? c.filled : null;
                  const missing = c ? c.missing : null;
                  const hardMissing = missing !== null && missing > 0 && !s.allowUnderstaffing;
                  const over = c && filled > s.requiredCount;
                  const assigned = c ? c.assigned : [];
                  const people = assigned
                    .map((eid) => {
                      const e = state.weekly.employees.find((x) => x.id === eid);
                      if (!e) return '';
                      return `<span class="ce-person-chip ${e.supervisor ? 'is-supervisor' : ''} ${badPairs.has(`${e.id}::${s.id}`) ? 'is-unqualified' : ''}">${e.supervisor ? '★ ' : ''}${esc(e.name)}</span>`;
                    })
                    .join('');
                  const segs = Array.from({ length: s.requiredCount }, (_, i) => {
                    const isFilled = filled !== null ? i < Math.min(filled, s.requiredCount) : false;
                    return `<span class="ce-seg ${isFilled ? 'is-filled' : 'is-missing'}"></span>`;
                  }).join('');
                  const flags = [
                    s.requiresSupervisor ? '<span class="ce-flag ce-flag-sup">SUPERVISOR</span>' : '',
                    s.requiredSkills.length ? `<span class="ce-flag">${esc(s.requiredSkills.join(' + '))}</span>` : '',
                    s.allowUnderstaffing ? '<span class="ce-flag ce-flag-optional">UNDERSTAFFING ALLOWED</span>' : '',
                    hardMissing ? `<span class="ce-flag ce-flag-missing">UNFILLED ${missing}</span>` : '',
                    missing === 0 && c ? '<span class="ce-flag ce-flag-ok">COVERED</span>' : '',
                    over ? `<span class="ce-flag ce-flag-missing">OVER +${filled - s.requiredCount}</span>` : '',
                  ].join('');
                  return `<div class="ce-shift-card ${hardMissing ? 'is-missing' : ''} ${s.allowUnderstaffing ? 'is-optional' : ''}">
                    <div class="ce-shift-top"><span class="ce-shift-label">${esc(s.label)}</span><span class="ce-shift-time mono">${esc(s.start)}–${esc(s.end)}</span></div>
                    <div class="ce-shift-flags">${flags}</div>
                    <div class="ce-seg-bar" aria-hidden="true">${segs}</div>
                    <div class="ce-cov-note mono">${c ? `${filled}/${s.requiredCount} assigned${missing ? ` · ${missing} short` : ''}` : `Requires ${s.requiredCount} · awaiting solve`}</div>
                    <div class="ce-shift-people">${people || `<span class="ce-cov-note">${c ? 'No one assigned' : '—'}</span>`}</div>
                  </div>`;
                })
                .join('')
            : '<p class="ce-empty">No shifts scheduled.</p>'
        }
      </div>
    </div>`;
  }).join('');
  $('roster-meta').textContent = state.activeSchedule
    ? `${state.activeSchedule.assignments.length} assignments · ${state.manualDirty ? 'manual edits' : 'solver output'}`
    : `${rules.shifts.length} shifts in template`;
}

function renderCoverage() {
  const cov = currentCov();
  const covByShift = new Map((cov || []).map((c) => [c.shiftId, c]));
  const shifts = [...state.rules.shifts].sort((a, b) => WEEKDAYS.indexOf(a.day) - WEEKDAYS.indexOf(b.day) || a.start.localeCompare(b.start));
  if (!cov) {
    $('coverage-meta').textContent = `${shifts.length} shifts`;
    $('coverage-list').innerHTML = shifts
      .map((s) => `<div class="ce-cov-row"><div class="ce-cov-row-head"><strong>${esc(WEEKDAY_SHORT[s.day])} · ${esc(s.label)}</strong><span>${esc(s.start)}–${esc(s.end)} · needs ${s.requiredCount}</span></div><div class="ce-cov-note">Awaiting solve.</div></div>`)
      .join('');
    return;
  }
  const missingShifts = cov.filter((c) => c.missing > 0).length;
  const missingTotal = cov.reduce((a, c) => a + c.missing, 0);
  $('coverage-meta').textContent = `${missingShifts} unfilled shift${missingShifts === 1 ? '' : 's'} · ${missingTotal} slot${missingTotal === 1 ? '' : 's'}`;
  $('coverage-list').innerHTML = shifts
    .map((s) => {
      const c = covByShift.get(s.id);
      if (!c) return '';
      const hardMissing = c.missing > 0 && !s.allowUnderstaffing;
      const segs = Array.from({ length: s.requiredCount }, (_, i) => `<span class="ce-seg ${i < Math.min(c.filled, s.requiredCount) ? 'is-filled' : 'is-missing'}"></span>`).join('');
      return `<div class="ce-cov-row ${hardMissing ? 'is-missing' : ''}">
        <div class="ce-cov-row-head"><strong>${esc(WEEKDAY_SHORT[s.day])} · ${esc(s.label)}</strong><span>${c.filled}/${c.required}${c.missing ? ` · ${c.missing} short` : ''}</span></div>
        <div class="ce-seg-bar" aria-hidden="true">${segs}</div>
        <div class="ce-cov-note">${esc(s.start)}–${esc(s.end)}${s.requiresSupervisor ? ` · supervisor ${c.supervisorCovered ? 'covered' : 'MISSING'}` : ''}${c.missing > 0 && s.allowUnderstaffing ? ' · understaffing permitted (penalised)' : ''}</div>
      </div>`;
    })
    .join('');
}

function renderHours() {
  const val = state.activeValidation;
  if (!val) {
    $('hours-meta').textContent = `${state.weekly.employees.length} employees`;
    $('hours-list').innerHTML = state.weekly.employees
      .map((e) => `<div class="ce-hours-row"><div class="ce-hours-head"><strong>${esc(e.name)}</strong><span>${e.minHours !== undefined ? e.minHours : state.rules.defaults.minHours}–${e.maxHours !== undefined ? e.maxHours : state.rules.defaults.maxHours}h</span></div><div class="ce-cov-note">Awaiting solve.</div></div>`)
      .join('');
    return;
  }
  const maxMinutes = Math.max(1, ...val.hours.map((h) => Math.max(h.maxHours * 60, h.minutes)));
  const bad = val.hours.filter((h) => !h.withinLimits).length;
  $('hours-meta').textContent = `${val.hours.length} employees · ${bad} outside limits`;
  $('hours-list').innerHTML = val.hours
    .map((h) => {
      const pctOk = h.withinLimits;
      return `<div class="ce-hours-row ${pctOk ? '' : 'is-bad'}">
        <div class="ce-hours-head"><strong>${esc(h.name)}</strong><span>${formatHours(h.minutes)} · limits ${h.minHours}–${h.maxHours}h</span></div>
        <progress class="ce-progress ${h.minutes > h.maxMinutes ? 'is-over' : pctOk ? 'is-ok' : ''}" max="${maxMinutes}" value="${h.minutes}" aria-label="${esc(h.name)} scheduled hours"></progress>
      </div>`;
    })
    .join('');
}

function renderPreferences() {
  const val = state.activeValidation;
  if (!val) {
    $('pref-summary').textContent = `${state.weekly.preferences.length} preference${state.weekly.preferences.length === 1 ? '' : 's'}`;
    $('pref-list').innerHTML = state.weekly.preferences.length
      ? state.weekly.preferences.map((p) => `<div class="ce-pref-item"><span>${esc(employeeName(p.employeeId))} · ${p.level === 'avoid' ? 'avoids' : 'prefers'} ${esc(shiftLabel(state.rules, p.shiftId))}</span><span>pending</span></div>`).join('')
      : '<p class="ce-empty">No soft preferences configured.</p>';
    return;
  }
  const prefs = val.preferences;
  $('pref-summary').textContent = prefs.total ? `${prefs.satisfied}/${prefs.total} satisfied (${prefs.percent}%)` : 'No soft preferences';
  $('pref-list').innerHTML = prefs.details.length
    ? prefs.details
        .map((p) => `<div class="ce-pref-item ${p.satisfied ? 'is-sat' : 'is-unsat'}"><span>${esc(employeeName(p.employeeId))} · ${p.level === 'avoid' ? 'avoids' : 'prefers'} ${esc(shiftLabel(state.rules, p.shiftId))}</span><span>${p.satisfied ? 'Met' : 'Not met'}</span></div>`)
        .join('')
    : '<p class="ce-empty">No soft preferences configured; objective uses coverage and fairness only.</p>';
}

function renderObjective() {
  const val = state.activeValidation;
  const res = state.solverResult;
  if (!val) {
    $('objective-total').textContent = res?.status === 'infeasible' ? 'Infeasible' : res?.status === 'cancelled' ? 'Cancelled' : '—';
    $('objective-panel').innerHTML = `<p class="ce-empty">${res?.status === 'infeasible' ? 'No feasible schedule exists, so there is no objective score. Review the conflict explanations above.' : 'No objective score yet. Solve the model to compute the weighted objective and proof status.'}</p>`;
    $('proof-note').textContent = res?.note || 'No solve yet.';
    return;
  }
  const o = val.objective;
  $('objective-total').textContent = fmtPts(o.totalPoints);
  const b = o.breakdown;
  const rows = [
    ['Understaffing', `${b.understaffing.events} missing × weight ${b.understaffing.weight}`, fmtPts(b.understaffing.points)],
    ['Avoided shifts violated', `${b.avoidPreference.events} × weight ${b.avoidPreference.weight}`, fmtPts(b.avoidPreference.points)],
    ['Preferred shifts unmet', `${b.preferPreference.events} × weight ${b.preferPreference.weight}`, fmtPts(b.preferPreference.points)],
    ['Hours spread (fairness)', `${(b.hoursImbalance.minutes / 60).toFixed(1)}h spread × weight ${b.hoursImbalance.weight}`, fmtPts(b.hoursImbalance.points)],
  ];
  $('objective-panel').innerHTML = `<div class="ce-objective-total">${fmtPts(o.totalPoints)}</div><p class="ce-card-note">Weighted objective — lower is better. ${o.missingTotal} unfilled slot${o.missingTotal === 1 ? '' : 's'}, ${o.avoidViolations} avoided assignment${o.avoidViolations === 1 ? '' : 's'}, ${o.preferUnmet} unmet preference${o.preferUnmet === 1 ? '' : 's'}, ${(o.imbalanceMinutes / 60).toFixed(1)}h max–min hours spread.</p>` +
    rows.map(([label, detail, pts]) => `<div class="ce-objective-item"><span>${esc(label)} <small>${esc(detail)}</small></span><span>${esc(pts)}</span></div>`).join('');

  if (state.manualDirty) {
    $('proof-note').textContent = `Manual adjustment revalidated locally (${val.violations.length} violation${val.violations.length === 1 ? '' : 's'}). The original solver result was ${res?.status || 'unknown'}; manual edits are not proven optimal. Use “Revert to solver schedule” to restore.`;
  } else if (res) {
    const proof = res.optimalityProof;
    let extra = '';
    if (proof?.method === 'z3-optimize') extra = ' Z3 Optimize returned sat.';
    else if (proof?.method === 'z3-solver-branch-and-bound') extra = ` Branch-and-bound proof (${proof.boundChecks} bound checks, final bound ${proof.finalBoundUnits ?? proof.currentBoundUnits} units).`;
    $('proof-note').textContent = `${res.note || ''}${extra}${res.optimalityProof?.completed === false ? ' Optimality is explicitly unproven.' : ''}`;
  }
}

function renderValidationPanel() {
  const val = state.activeValidation;
  const res = state.solverResult;
  if (!val) {
    $('violation-count').textContent = '—';
    $('violation-list').innerHTML = '<p class="ce-empty">No schedule to validate yet.</p>';
    return;
  }
  $('violation-count').textContent = `${val.violations.length} violation${val.violations.length === 1 ? '' : 's'}`;
  $('violation-list').innerHTML = val.violations.length
    ? val.violations.map((v) => `<div class="ce-violation-item"><strong class="mono">${esc(v.code)}</strong> ${esc(v.message)}</div>`).join('')
    : '<div class="ce-violation-item is-ok">All hard constraints independently satisfied: coverage, supervisor, skills, availability, overlap, rest, hours and fixed assignments.</div>';
  if (state.manualDirty && res && val.violations.length === 0) {
    $('violation-list').innerHTML += '<p class="ce-card-note">Manual schedule is feasible but no longer carries a solver optimality proof.</p>';
  }
}

function renderSummary() {
  const val = state.activeValidation;
  const res = state.solverResult;
  const tiles = [];
  if (!val) {
    const status = res?.status || 'awaiting';
    tiles.push(['Status', status.toUpperCase(), res?.status === 'infeasible' ? 'is-alert' : '']);
    tiles.push(['Shifts / employees', `${state.rules.shifts.length} / ${state.weekly.employees.length}`, '']);
    tiles.push(['Coverage', '—', '']);
    tiles.push(['Unfilled shifts', '—', '']);
    tiles.push(['Preferences', '—', '']);
    tiles.push(['Objective', '—', '']);
    tiles.push(['Time limit', fmtMs(state.timeoutMs), '']);
    tiles.push(['Independent validation', '—', '']);
  } else {
    const cov = val.coverage;
    const filled = cov.reduce((a, c) => a + c.filled, 0);
    const required = cov.reduce((a, c) => a + c.required, 0);
    const missingTotal = cov.reduce((a, c) => a + c.missing, 0);
    const missingShifts = cov.filter((c) => c.missing > 0).length;
    const statusLabel = state.manualDirty ? 'MANUAL' : (res?.status || 'solved').toUpperCase();
    const elapsed = state.manualDirty ? 'manual edit' : fmtMs(res?.solveMs ?? res?.elapsedMs);
    tiles.push(['Status', statusLabel, res?.status === 'optimal' && !state.manualDirty ? 'is-good' : missingTotal ? 'is-alert' : '']);
    tiles.push(['Coverage', `${filled}/${required} slots`, missingTotal ? 'is-alert' : 'is-good']);
    tiles.push(['Unfilled shifts', `${missingShifts} shifts · ${missingTotal} slots`, missingTotal ? 'is-alert' : 'is-good']);
    tiles.push(['Hours spread', `${(val.objective.imbalanceMinutes / 60).toFixed(1)}h`, '']);
    tiles.push(['Preferences', val.preferences.total ? `${val.preferences.satisfied}/${val.preferences.total} (${val.preferences.percent}%)` : 'none', '']);
    tiles.push(['Objective', fmtPts(val.objective.totalPoints), '']);
    tiles.push(['Solve time', elapsed, '']);
    tiles.push(['Validation', val.violations.length ? `${val.violations.length} violation${val.violations.length === 1 ? '' : 's'}` : '0 violations', val.violations.length ? 'is-alert' : 'is-good']);
  }
  $('summary-tiles').innerHTML = tiles.map(([label, value, cls]) => `<div class="ce-tile ${cls}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
  $('results-meta').textContent = val ? `${val.coverage.length} shifts · ${state.weekly.employees.length} employees` : 'No solution yet';
}

function renderSolutionState() {
  renderSummary();
  renderRoster();
  renderCoverage();
  renderHours();
  renderPreferences();
  renderObjective();
  renderValidationPanel();
  renderManualControls();
  renderStatusBanner();
  updateExportState();
  renderTelemetry();
}

function renderStatusBanner() {
  const banner = $('solve-status');
  banner.classList.remove('is-optimal', 'is-feasible', 'is-infeasible', 'is-timed-out', 'is-unknown', 'is-manual');
  if (state.solving && state.solvingMode === 'solve') {
    $('status-badge').textContent = 'SOLVING';
    $('status-message').textContent = `Solving locally in isolated Z3 worker (time limit ${fmtMs(state.timeoutMs)})…`;
    $('validation-badge').textContent = 'Pending result';
    $('validation-badge').classList.remove('is-bad', 'is-ok');
    $('stamp-solution').textContent = 'Solving…';
    $('conflict-panel').hidden = true;
    return;
  }
  if (state.manualDirty && state.activeValidation) {
    const n = state.activeValidation.violations.length;
    banner.classList.add('is-manual');
    $('status-badge').textContent = n ? 'MANUAL · INVALID' : 'MANUAL';
    $('status-message').textContent = n
      ? `Manual roster revalidated locally: ${n} hard violation${n === 1 ? '' : 's'}. Fix the assignment or revert to the solver schedule.`
      : `Manual roster revalidated locally: all hard constraints satisfied. Objective ${fmtPts(state.activeValidation.objective.totalPoints)} (not solver-proven optimal).`;
    $('validation-badge').textContent = `${n} violation${n === 1 ? '' : 's'}`;
    $('validation-badge').classList.toggle('is-bad', n > 0);
    $('validation-badge').classList.toggle('is-ok', n === 0);
    $('stamp-solution').textContent = n ? `Manual · ${n} violations` : 'Manual · valid';
    $('conflict-panel').hidden = true;
    return;
  }
  const res = state.solverResult;
  if (!res) {
    $('status-badge').textContent = 'READY';
    $('status-message').textContent = `“${state.rules.name}” loaded — press Solve roster. Solving runs locally in Z3 WASM; nothing is uploaded.`;
    $('validation-badge').textContent = 'Not yet validated';
    $('validation-badge').classList.remove('is-bad', 'is-ok');
    $('stamp-solution').textContent = 'Awaiting solve';
    $('conflict-panel').hidden = true;
    return;
  }
  const httpStatus = res.status;
  const cls = ['optimal', 'feasible', 'infeasible', 'timed-out', 'unknown'].includes(httpStatus) ? `is-${httpStatus}` : '';
  if (cls) banner.classList.add(cls);
  const badgeMap = { optimal: 'PROVEN OPTIMAL', feasible: 'FEASIBLE', infeasible: 'INFEASIBLE', 'timed-out': 'TIMED OUT', unknown: 'UNKNOWN', cancelled: 'CANCELLED', invalid: 'INVALID INPUT' };
  $('status-badge').textContent = badgeMap[httpStatus] || httpStatus.toUpperCase();
  const n = state.activeValidation?.violations.length ?? null;
  if (httpStatus === 'infeasible') {
    const conflictCount = res.conflicts?.explanations?.length || 0;
    $('status-message').textContent = `No schedule can satisfy all hard constraints. ${conflictCount} conflict explanation${conflictCount === 1 ? '' : 's'} generated from the solver unsat core; possible adjustments listed below — hard constraints are not relaxed automatically.`;
    $('validation-badge').textContent = 'No feasible schedule';
    $('validation-badge').classList.remove('is-ok');
    $('validation-badge').classList.add('is-bad');
    $('stamp-solution').textContent = 'Infeasible — see conflict';
    renderConflictPanel(res);
    return;
  }
  $('conflict-panel').hidden = true;
  const timing = `${fmtMs(res.solveMs ?? res.elapsedMs)}`;
  if (httpStatus === 'optimal') {
    $('status-message').textContent = `Proven optimal for the configured weights in ${timing}. Independently validated by JavaScript against every hard constraint.`;
  } else if (httpStatus === 'timed-out') {
    $('status-message').textContent = `Time limit reached (${fmtMs(res.timeoutMs)}). ${state.activeValidation ? 'The best feasible schedule found is shown, but optimality is NOT proven.' : 'No feasible schedule was found before the limit.'}`;
  } else if (httpStatus === 'feasible') {
    $('status-message').textContent = `Feasible schedule found in ${timing}. No active optimization proof was produced${res.note ? ` — ${res.note}` : '.'}`;
  } else if (httpStatus === 'cancelled') {
    $('status-message').textContent = res.note || 'Solve cancelled by user; the solver worker was terminated.';
  } else {
    $('status-message').textContent = res.note || `Solver returned ${httpStatus}; see proof notes.`;
  }
  $('validation-badge').textContent = n === 0 ? '0 violations — validated' : `${n} violation${n === 1 ? '' : 's'}`;
  $('validation-badge').classList.toggle('is-ok', n === 0);
  $('validation-badge').classList.toggle('is-bad', n !== 0);
  $('stamp-solution').textContent = `${badgeMap[httpStatus] || httpStatus}${n === 0 ? ' · valid' : ''}`;
}

function renderConflictPanel(res) {
  const c = res.conflicts;
  $('conflict-panel').hidden = !c;
  if (!c) return;
  $('conflict-note').textContent = c.note || 'The solver proved no schedule satisfies all hard constraints. Hard rules are never relaxed silently.';
  $('conflict-list').innerHTML = c.explanations
    .map((ex) => `<div class="ce-conflict-item"><h4>${esc(ex.title)}</h4><p>${esc(ex.detail)}</p></div>`)
    .join('');
  $('suggestion-list').innerHTML = c.suggestions.map((s) => `<li>${esc(s)}</li>`).join('');
  $('core-count').textContent = `(${c.coreTags.length} tracked constraint${c.coreTags.length === 1 ? '' : 's'})`;
  $('core-tags').innerHTML = c.coreTags.length
    ? c.coreTags.map((t) => `<span class="ce-core-tag">${esc(t)}</span>`).join('')
    : '<span class="ce-core-tag">no core extracted</span>';
}

function updateExportState() {
  const valid = Boolean(state.activeValidation && state.activeValidation.violations.length === 0);
  $('btn-export-csv').disabled = !valid;
  $('btn-print').disabled = !valid;
}

/* ---------------- telemetry ---------------- */

function renderTelemetry() {
  $('tel-engine').textContent = 'Z3 5.5.0 WASM in an isolated classic worker (Emscripten pthreads)';
  $('tel-isolation').textContent = state.coi
    ? 'crossOriginIsolated = true · SharedArrayBuffer available · COOP/COEP headers scoped to /experiments/constraint-engine/ only'
    : 'crossOriginIsolated = false · SharedArrayBuffer unavailable · solver disabled in this context (headers missing on this server)';
  $('tel-init').textContent = state.initInfo
    ? `${fmtMs(state.initInfo.totalMs)} total (fetch ${fmtMs(state.initInfo.fetchMs)} · gzip decompress ${fmtMs(state.initInfo.decompressMs)} · compile/init ${fmtMs(state.initInfo.initMs)})`
    : 'Lazy: Z3 loads on the first solve (cold init is measured then).';
  if (state.manifest) {
    const m = state.manifest;
    $('tel-payload').textContent = `WASM ${fmtBytes(m.wasmDecodedBytes)} decoded / ${fmtBytes(m.wasmCompressedBytes)} gzip · z3-built.js ${fmtBytes(m.assets['z3-built.js'])} · api bundle ${fmtBytes(m.assets['z3-api.js'])} · ${m.threading.requiresSharedArrayBuffer ? 'pthreads + SharedArrayBuffer required' : 'single-threaded'}`;
  } else {
    $('tel-payload').textContent = 'Manifest loading…';
  }
  const res = state.solverResult;
  $('tel-model').textContent = res?.modelStats
    ? `${res.modelStats.employees} employees · ${res.modelStats.shifts} shifts · ${res.modelStats.variables} integer vars · ${res.modelStats.trackedHardConstraints} tracked hard constraints · ${res.modelStats.preferences} prefs`
    : state.rules
      ? `${state.rules.shifts.length} shifts · ${state.weekly.employees.length} employees · ${state.weekly.preferences.length} preferences (not solved yet)`
      : '—';
  if (res) {
    if (res.status === 'infeasible') {
      $('tel-solve').textContent = `${fmtMs(res.solveMs)} total · infeasible · core extraction ${res.unsatCoreStatus || 'n/a'}`;
    } else {
      $('tel-solve').textContent = `${fmtMs(res.solveMs ?? res.elapsedMs)} total${res.optimizeMs != null ? ` · optimize slice ${fmtMs(res.optimizeMs)}` : ''}${res.initialSolveMs != null ? ` · feasibility ${fmtMs(res.initialSolveMs)}` : ''} · build ${fmtMs(res.buildMs)}`;
    }
    const proof = res.optimalityProof;
    $('tel-proof').textContent = res.conflicts
      ? `unsat core tags: ${res.conflicts.coreTags.length}; ${res.conflicts.explanations.length} business explanation(s)`
      : proof
        ? `${res.status} · method ${proof.method}${proof.boundChecks ? ` · ${proof.boundChecks} bound checks` : ''} · provedOptimal=${res.provedOptimal === true}`
        : `${res.status} · provedOptimal=${res.provedOptimal === true}`;
    $('tel-validation').textContent = state.activeValidation
      ? `${state.activeValidation.violations.length} violation(s) re-checked independently in page JS${state.manualDirty ? ' after manual edits' : ''}`
      : 'no schedule returned';
  } else {
    $('tel-solve').textContent = '—';
    $('tel-proof').textContent = '—';
    $('tel-validation').textContent = '—';
  }
  const stats = state.supervisor?.stats();
  $('tel-worker').textContent = stats
    ? `spawns ${stats.spawns} · requests ${stats.requests} · cancellations ${stats.cancelled} · timeouts ${stats.timeouts} · crashes ${stats.crashes} · running=${state.supervisor?.isRunning() ? 'yes' : 'no'}`
    : 'Supervisor idle (worker not spawned yet)';
  const mem = performance.memory;
  if (mem && typeof mem.usedJSHeapSize === 'number') {
    $('tel-memory').textContent = `JS heap ${fmtBytes(mem.usedJSHeapSize)} / ${fmtBytes(mem.jsHeapSizeLimit)} (browser-exposed); Z3 WASM linear memory and pthread stacks are not exposed here. Problem caps: ${LIMITS.maxEmployees} employees, ${LIMITS.maxShifts} shifts, ${LIMITS.maxPreferences} preferences.`;
  } else {
    $('tel-memory').textContent = `JS heap API unavailable in this browser; Z3 WASM linear memory is not exposed. Problem caps: ${LIMITS.maxEmployees} employees, ${LIMITS.maxShifts} shifts, ${LIMITS.maxPreferences} preferences.`;
  }
}

/* ---------------- console / manual actions ---------------- */

function renderAll() {
  renderScenarios();
  renderEditors();
  renderSavedModels();
  renderSolutionState();
  renderConsoleButtons();
  renderBenchmarkTable();
}

function renderConsoleButtons() {
  const busy = state.solving;
  $('btn-solve').disabled = busy || !state.rules;
  $('btn-cancel-solve').disabled = !busy;
  $('timeout-input').disabled = busy;
  $('btn-reset-scenario').disabled = busy;
  $('btn-save-model').disabled = busy;
  $('btn-export-model').disabled = busy;
  $('btn-export-rules').disabled = busy;
  $('btn-export-weekly').disabled = busy;
  $('model-import').disabled = busy;
  $('btn-run-benchmark').disabled = busy || !state.coi;
  $('btn-export-csv').disabled = busy || !(state.activeValidation && state.activeValidation.violations.length === 0);
  $('btn-print').disabled = busy || !(state.activeValidation && state.activeValidation.violations.length === 0);
  document.querySelectorAll('.ce-scenario-btn').forEach((btn) => { btn.disabled = busy; });
  renderManualControls();
}

function renderManualControls() {
  const hasSchedule = Boolean(state.solverResult?.schedule && state.activeSchedule);
  const busy = state.solving;
  $('manual-shift-select').disabled = busy || !hasSchedule;
  $('manual-emp-select').disabled = busy || !hasSchedule;
  $('btn-manual-assign').disabled = busy || !hasSchedule;
  $('btn-manual-unassign').disabled = busy || !hasSchedule;
  $('btn-revert-schedule').disabled = busy || !state.manualDirty || !state.solverResult?.schedule;
}

function manualRevalidate(schedule, message) {
  state.activeSchedule = schedule;
  state.activeValidation = validateSchedule(state.rules, state.weekly, schedule);
  state.manualDirty = true;
  renderSolutionState();
  const n = state.activeValidation.violations.length;
  setStatus($('manual-status'), `${message} Revalidated locally: ${n} hard violation${n === 1 ? '' : 's'}; objective ${fmtPts(state.activeValidation.objective.totalPoints)} (not proven optimal).`, n ? 'error' : 'ok');
}

function manualAssign() {
  if (!state.activeSchedule || state.solving) return;
  const shiftId = $('manual-shift-select').value;
  const employeeId = $('manual-emp-select').value;
  if (!shiftId || !employeeId) return;
  const candidate = clone(state.activeSchedule);
  if (candidate.assignments.some((a) => a.employeeId === employeeId && a.shiftId === shiftId)) {
    setStatus($('manual-status'), `${employeeName(employeeId)} is already assigned to that shift.`, 'error');
    return;
  }
  candidate.assignments.push({ employeeId, shiftId });
  manualRevalidate(candidate, `Assigned ${employeeName(employeeId)} to ${shiftLabel(state.rules, shiftId)}.`);
}

function manualUnassign() {
  if (!state.activeSchedule || state.solving) return;
  const shiftId = $('manual-shift-select').value;
  const employeeId = $('manual-emp-select').value;
  if (!shiftId || !employeeId) return;
  const candidate = clone(state.activeSchedule);
  const before = candidate.assignments.length;
  candidate.assignments = candidate.assignments.filter((a) => !(a.employeeId === employeeId && a.shiftId === shiftId));
  if (candidate.assignments.length === before) {
    setStatus($('manual-status'), `${employeeName(employeeId)} is not assigned to that shift.`, 'error');
    return;
  }
  manualRevalidate(candidate, `Removed ${employeeName(employeeId)} from ${shiftLabel(state.rules, shiftId)}.`);
}

function revertSchedule() {
  if (!state.solverResult?.schedule || state.solving) return;
  state.activeSchedule = clone(state.solverResult.schedule);
  state.activeValidation = state.solverResult.validation
    ? clone(state.solverResult.validation)
    : validateSchedule(state.rules, state.weekly, state.activeSchedule);
  state.manualDirty = false;
  renderSolutionState();
  setStatus($('manual-status'), 'Reverted to the solver schedule. Solver proof status restored.', 'ok');
}

/* ---------------- solve / cancel ---------------- */

async function solveCurrent() {
  if (state.solving || !state.rules) return;
  const timeoutMs = parseTimeoutMs($('timeout-input').value);
  state.timeoutMs = timeoutMs;
  $('timeout-input').value = timeoutMs;
  state.solving = true;
  state.solvingMode = 'solve';
  state.solverResult = null;
  state.activeSchedule = null;
  state.activeValidation = null;
  state.manualDirty = false;
  renderSolutionState();
  renderConsoleButtons();
  setStatus($('manual-status'), 'Solve in progress in isolated worker…');
  try {
    await ensureWorkerInit();
    const sup = ensureSupervisor();
    const res = await sup.request(
      { type: 'solve', rules: state.rules, weekly: state.weekly, timeoutMs },
      { timeoutMs: timeoutMs + 5000 },
    );
    const result = res.result;
    state.solverResult = result;
    if (result.schedule && result.validation) {
      state.activeSchedule = clone(result.schedule);
      state.activeValidation = result.validation;
    }
    if (result.status === 'infeasible') {
      setStatus($('manual-status'), 'No feasible schedule exists; review the conflict explanation above. Manual adjustment is disabled until the hard rules or weekly input change.');
    } else if (result.status === 'optimal' || result.status === 'feasible' || result.status === 'timed-out') {
      setStatus($('manual-status'), result.provedOptimal
        ? 'Proven optimal schedule loaded. You can manually assign or remove an employee and revalidate.'
        : 'Feasible schedule loaded without an optimality proof. You can manually adjust and revalidate.', result.provedOptimal ? 'ok' : '');
    } else {
      setStatus($('manual-status'), result.note || `Solver returned ${result.status}; no schedule to adjust.`);
    }
  } catch (err) {
    if (err && err.code === 'CANCELLED') {
      state.solverResult = { ok: false, status: 'cancelled', note: 'Solve cancelled by user; solver worker and its pthread sub-workers were terminated.' };
    } else if (err && err.code === 'TIMEOUT') {
      state.solverResult = { ok: false, status: 'timed-out', timedOut: true, note: 'Outer worker watchdog terminated the solver after the configured limit plus grace period; no result was returned. Increase the time limit or simplify the model.' };
    } else {
      state.solverResult = { ok: false, status: 'unknown', note: `Solver worker error: ${err && err.message ? err.message : String(err)}` };
    }
    state.activeSchedule = null;
    state.activeValidation = null;
    setStatus($('manual-status'), state.solverResult.note, 'error');
  } finally {
    state.solving = false;
    state.solvingMode = null;
    renderAll();
  }
}

function cancelSolve() {
  if (!state.solving) return;
  if (state.supervisor) state.supervisor.terminate('Cancelled by user.');
  if (state.solvingMode === 'benchmark') setStatus($('benchmark-status'), 'Benchmark cancelled by user; solver worker terminated.', 'error');
}

/* ---------------- CSV export / print ---------------- */

function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv() {
  const val = state.activeValidation;
  if (!val) return '';
  const rows = [];
  rows.push([
    'employee_id', 'employee_name', 'role', 'supervisor', 'shift_id', 'day', 'day_label', 'shift_label',
    'start', 'end', 'duration_hours', 'assignment_status', 'objective_points', 'validation_violations', 'roster_state',
  ].join(','));
  const covByShift = new Map(val.coverage.map((c) => [c.shiftId, c]));
  const sorted = [...state.rules.shifts].sort((a, b) => WEEKDAYS.indexOf(a.day) - WEEKDAYS.indexOf(b.day) || a.start.localeCompare(b.start));
  const rosterState = state.manualDirty ? 'manual' : state.solverResult?.status || 'solved';
  for (const s of sorted) {
    const c = covByShift.get(s.id);
    if (!c) continue;
    const dur = (parseInt(s.end.slice(0, 2), 10) * 60 + parseInt(s.end.slice(3, 5), 10) - parseInt(s.start.slice(0, 2), 10) * 60 - parseInt(s.start.slice(3, 5), 10)) / 60;
    const base = [s.id, s.day, WEEKDAY_LABELS[s.day], s.label, s.start, s.end, dur.toFixed(2)];
    const assignedIds = c.assigned;
    if (assignedIds.length === 0 && c.missing === 0) {
      rows.push(['', '', '', '', ...base, 'UNASSIGNED', val.objective.totalPoints.toFixed(1), val.violations.length, rosterState].map(csvCell).join(','));
    }
    for (const eid of assignedIds) {
      const e = state.weekly.employees.find((x) => x.id === eid);
      rows.push([
        eid, e?.name || '', e?.role || '', e?.supervisor ? 'true' : 'false', ...base,
        'ASSIGNED', val.objective.totalPoints.toFixed(1), val.violations.length, rosterState,
      ].map(csvCell).join(','));
    }
    for (let i = 0; i < c.missing; i += 1) {
      rows.push([
        '', '', '', '', ...base, s.allowUnderstaffing ? 'ALLOWED_UNFILLED' : 'UNFILLED',
        val.objective.totalPoints.toFixed(1), val.violations.length, rosterState,
      ].map(csvCell).join(','));
    }
  }
  return rows.join('\r\n') + '\r\n';
}

function exportCsv() {
  if (!state.activeValidation || state.activeValidation.violations.length > 0) return;
  const csv = buildCsv();
  downloadTextFile(csv, `constraint-engine-${state.rules.id}-${state.weekly.id}.csv`, 'text/csv;charset=utf-8');
  setStatus($('manual-status'), `CSV exported (${csv.split('\r\n').length - 2} assignment/unfilled rows).`, 'ok');
}

function printRoster() {
  if (!state.activeValidation || state.activeValidation.violations.length > 0) return;
  window.print();
}

/* ---------------- model edits / portability ---------------- */

function applyEditedModel(candidateRules, candidateWeekly, successNote) {
  if (state.solving) return false;
  const pr = parseRules(candidateRules);
  if (!pr.ok) {
    setModelStatus(`Rules invalid: ${pr.errors.slice(0, 4).join(' ')}`, 'error');
    renderEditors();
    return false;
  }
  const pw = parseWeekly(candidateWeekly, { rules: pr.rules });
  if (!pw.ok) {
    setModelStatus(`Weekly input invalid: ${pw.errors.slice(0, 4).join(' ')}`, 'error');
    renderEditors();
    return false;
  }
  applyValidModel(pr.rules, pw.weekly, successNote || 'Model updated by hand. Previous roster cleared — press Solve roster to recompute.');
  return true;
}

function handleRuleFieldChange(target) {
  const candidate = clone(state.rules);
  if (target.id === 'rules-name') {
    candidate.name = target.value;
  } else if (target.id === 'rules-min-hours') {
    candidate.defaults.minHours = Number(target.value);
  } else if (target.id === 'rules-max-hours') {
    candidate.defaults.maxHours = Number(target.value);
  } else if (target.id === 'rules-rest-hours') {
    candidate.defaults.minRestHours = Number(target.value);
  } else if (target.id === 'weight-understaffing') {
    candidate.weights.understaffing = Number(target.value);
  } else if (target.id === 'weight-avoid') {
    candidate.weights.avoidPreference = Number(target.value);
  } else if (target.id === 'weight-prefer') {
    candidate.weights.preferPreference = Number(target.value);
  } else if (target.id === 'weight-imbalance') {
    candidate.weights.hoursImbalance = Number(target.value);
  } else if (target.dataset.shiftField) {
    const row = target.closest('[data-shift-index]');
    if (!row) return;
    const idx = Number(row.dataset.shiftIndex);
    const shift = candidate.shifts[idx];
    if (!shift) return;
    const field = target.dataset.shiftField;
    if (field === 'requiredCount') shift.requiredCount = Number(target.value);
    else if (field === 'requiresSupervisor' || field === 'allowUnderstaffing') shift[field] = target.checked;
    else if (field === 'requiredSkills') shift.requiredSkills = String(target.value).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (field === 'label') shift.label = target.value;
    else if (field === 'day') shift.day = target.value;
    else if (field === 'start' || field === 'end') shift[field] = String(target.value).slice(0, 5);
    else return;
  } else return;
  applyEditedModel(candidate, state.weekly);
}

function handleWeeklyFieldChange(target) {
  const candidate = clone(state.weekly);
  if (target.id === 'weekly-name') candidate.name = target.value;
  else if (target.id === 'weekly-label') candidate.weekLabel = target.value;
  else if (target.dataset.empField || target.dataset.empAvail) {
    const row = target.closest('[data-emp-index]');
    if (!row) return;
    const idx = Number(row.dataset.empIndex);
    const emp = candidate.employees[idx];
    if (!emp) return;
    if (target.dataset.empAvail) {
      const day = target.dataset.empAvail;
      const parsed = parseAvailabilityText(target.value);
      if (!parsed.ok) {
        setModelStatus(`${emp.name}: ${parsed.error}`, 'error');
        renderEditors();
        return;
      }
      emp.availability = emp.availability || {};
      emp.availability[day] = parsed.windows;
    } else {
      const field = target.dataset.empField;
      if (field === 'supervisor') emp.supervisor = target.checked;
      else if (field === 'name') emp.name = target.value;
      else if (field === 'role') emp.role = target.value;
      else if (field === 'skills') emp.skills = String(target.value).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      else if (field === 'minHours' || field === 'maxHours') {
        if (String(target.value).trim() === '') delete emp[field];
        else emp[field] = Number(target.value);
      } else return;
    }
  } else return;
  applyEditedModel(state.rules, candidate);
}

function addShift() {
  const candidate = clone(state.rules);
  let n = candidate.shifts.length + 1;
  let id = `shift-${n}`;
  const existing = new Set(candidate.shifts.map((s) => s.id));
  while (existing.has(id)) { n += 1; id = `shift-${n}`; }
  candidate.shifts.push({ id, day: 'mon', label: 'New shift', start: '09:00', end: '17:00', requiredCount: 1, requiredSkills: [], requiresSupervisor: false, allowUnderstaffing: false });
  applyEditedModel(candidate, state.weekly, 'Shift added — solve roster to include it.');
}

function addEmployee() {
  const candidate = clone(state.weekly);
  let n = candidate.employees.length + 1;
  let id = `emp-${n}`;
  const existing = new Set(candidate.employees.map((e) => e.id));
  while (existing.has(id)) { n += 1; id = `emp-${n}`; }
  candidate.employees.push({ id, name: `New employee ${n}`, role: 'Associate', supervisor: false, skills: [], availability: {} });
  applyEditedModel(state.rules, candidate, 'Employee added — set availability and solve roster.');
}

function addRuleReference(listName, item, errorMessage) {
  const candidate = clone(state.weekly);
  if (listName === 'fixedAssignments') {
    if (candidate.fixedAssignments.some((f) => f.employeeId === item.employeeId && f.shiftId === item.shiftId)) {
      setModelStatus('That fixed assignment already exists.', 'error');
      return;
    }
    candidate.fixedAssignments.push(item);
  } else {
    if (candidate.preferences.some((p) => p.employeeId === item.employeeId && p.shiftId === item.shiftId)) {
      setModelStatus('That employee/shift already has a preference; remove it before adding another.', 'error');
      return;
    }
    candidate.preferences.push(item);
  }
  applyEditedModel(state.rules, candidate, errorMessage);
}

function saveCurrentModel() {
  if (state.solving) return;
  const bundle = buildModelBundle(state.rules, state.weekly, {
    name: `${state.rules.name} — ${state.weekly.weekLabel}`,
    description: state.rules.description || '',
  });
  const validated = validateModelBundle(bundle);
  if (!validated.ok) {
    setModelStatus(`Cannot save: ${validated.errors.join(' ')}`, 'error');
    return;
  }
  const id = slugify(`${state.rules.id}-${state.weekly.id}`);
  const list = loadSavedModels().filter((entry) => entry.id !== id);
  list.unshift({ id, name: `${state.rules.name} — ${state.weekly.weekLabel}`, model: validated.model, savedAt: new Date().toISOString() });
  writeSavedModels(list);
  renderSavedModels();
  setModelStatus(`Saved model “${state.rules.name}” in this browser (localStorage). Export JSON to archive or share it.`, 'ok');
}

function exportModelBundle() {
  const bundle = buildModelBundle(state.rules, state.weekly, {
    name: `${state.rules.name} — ${state.weekly.weekLabel}`,
    description: state.rules.description || '',
  });
  exportJsonFile(bundle, `constraint-engine-${slugify(bundle.name)}.model.json`);
  setModelStatus('Exported portable model bundle JSON.', 'ok');
}

async function importModelFile(file) {
  if (!file || state.solving) return;
  try {
    const raw = parseJsonText(await readFileText(file));
    if (raw && raw.schema === MODEL_SCHEMA) {
      const bundle = validateModelBundle(raw);
      if (!bundle.ok) throw new Error(bundle.errors.slice(0, 5).join(' '));
      applyValidModel(bundle.model.rules, bundle.model.weekly, `Imported model bundle “${bundle.model.name}”. Previous roster cleared.`);
      return;
    }
    if (raw && raw.schema === RULES_SCHEMA) {
      const pr = parseRules(raw);
      if (!pr.ok) throw new Error(pr.errors.slice(0, 5).join(' '));
      const pw = parseWeekly(state.weekly, { rules: pr.rules });
      if (!pw.ok) throw new Error(`Rule set imported but current weekly input no longer matches: ${pw.errors.slice(0, 4).join(' ')}`);
      applyValidModel(pr.rules, pw.weekly, `Imported rules only “${pr.rules.name}”; current weekly input revalidated against it.`);
      return;
    }
    if (raw && raw.schema === WEEKLY_SCHEMA) {
      const pw = parseWeekly(raw, { rules: state.rules });
      if (!pw.ok) throw new Error(pw.errors.slice(0, 5).join(' '));
      applyValidModel(state.rules, pw.weekly, `Imported weekly input “${pw.weekly.name}”; validated against current rules.`);
      return;
    }
    throw new Error(`Unsupported schema ${JSON.stringify(raw?.schema)}. Expected ${MODEL_SCHEMA}, ${RULES_SCHEMA} or ${WEEKLY_SCHEMA}.`);
  } catch (err) {
    setModelStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/* ---------------- AI constraint drafting ---------------- */

function buildAiResponseSchema() {
  return {
    name: 'constraint_engine_candidate',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description', 'rules', 'weekly'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 120 },
        description: { type: 'string', minLength: 5, maxLength: 600 },
        rules: { type: 'object', additionalProperties: true },
        weekly: { type: 'object', additionalProperties: true },
      },
    },
  };
}

function buildAnonymizedContext() {
  const tokenToId = new Map();
  const idToToken = new Map();
  state.weekly.employees.forEach((e, idx) => {
    const token = `employee-${idx + 1}`;
    tokenToId.set(token, e.id);
    idToToken.set(e.id, token);
  });
  state.aiTokenMap = tokenToId;
  const context = {
    rules: {
      shifts: state.rules.shifts,
      defaults: state.rules.defaults,
      weights: state.rules.weights,
    },
    employees: state.weekly.employees.map((e) => ({
      id: idToToken.get(e.id),
      role: e.role,
      supervisor: e.supervisor,
      skills: e.skills,
      minHours: e.minHours ?? null,
      maxHours: e.maxHours ?? null,
      availability: e.availability,
    })),
    fixedAssignments: state.weekly.fixedAssignments.map((f) => ({
      employeeId: idToToken.get(f.employeeId) || f.employeeId,
      shiftId: f.shiftId,
    })),
    preferences: state.weekly.preferences.map((p) => ({
      employeeId: idToToken.get(p.employeeId) || p.employeeId,
      shiftId: p.shiftId,
      level: p.level,
    })),
  };
  return { context, tokenToId };
}

function validateAiCandidate(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'] };
  if (!raw.rules || typeof raw.rules !== 'object' || Array.isArray(raw.rules)) errors.push('AI candidate missing rules object.');
  if (!raw.weekly || typeof raw.weekly !== 'object' || Array.isArray(raw.weekly)) errors.push('AI candidate missing weekly object.');
  if (errors.length) return { ok: false, errors };
  const tokenToId = state.aiTokenMap;
  const model = state.aiMeta?.model || null;
  const now = new Date().toISOString();
  const rawRules = {
    ...raw.rules,
    schema: RULES_SCHEMA,
    id: typeof raw.rules.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.rules.id) ? raw.rules.id : `ai-rules-${slugify(raw.name || 'draft')}`.slice(0, 64),
    name: typeof raw.rules.name === 'string' && raw.rules.name.trim() ? raw.rules.name : String(raw.name || 'AI rules'),
    createdWith: { mode: 'ai-assisted', model },
    createdAt: now,
  };
  const rawWeekly = raw.weekly;
  if (!Array.isArray(rawWeekly.employees) || rawWeekly.employees.length === 0) {
    errors.push('AI candidate weekly.employees must be a non-empty array.');
    return { ok: false, errors };
  }
  const mappedEmployees = [];
  for (let i = 0; i < rawWeekly.employees.length; i += 1) {
    const emp = rawWeekly.employees[i];
    if (!emp || typeof emp !== 'object' || Array.isArray(emp)) {
      errors.push(`weekly.employees[${i}] must be an object.`);
      continue;
    }
    const token = emp.id;
    const originalId = tokenToId.get(token);
    if (!originalId) {
      errors.push(`weekly.employees[${i}] references unknown anonymized employee token ${JSON.stringify(token)} (valid tokens: employee-1…employee-${tokenToId.size}).`);
      continue;
    }
    const original = state.weekly.employees.find((e) => e.id === originalId);
    mappedEmployees.push({ ...emp, id: originalId, name: original ? original.name : String(emp.name || originalId) });
  }
  const mapRefs = (list, label) => {
    if (list === undefined) return [];
    if (!Array.isArray(list)) { errors.push(`weekly.${label} must be an array.`); return []; }
    return list.map((item, idx) => {
      if (!item || typeof item !== 'object') { errors.push(`weekly.${label}[${idx}] must be an object.`); return item; }
      const originalId = tokenToId.get(item.employeeId);
      if (!originalId) {
        errors.push(`weekly.${label}[${idx}] references unknown employee token ${JSON.stringify(item.employeeId)}.`);
        return item;
      }
      return { ...item, employeeId: originalId };
    });
  };
  const mappedFixed = mapRefs(rawWeekly.fixedAssignments, 'fixedAssignments');
  const mappedPrefs = mapRefs(rawWeekly.preferences, 'preferences');
  if (errors.length) return { ok: false, errors };
  const weeklyId = typeof rawWeekly.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rawWeekly.id) ? rawWeekly.id : `ai-weekly-${slugify(raw.name || 'draft')}`.slice(0, 64);
  const weeklyName = typeof rawWeekly.name === 'string' && rawWeekly.name.trim() ? rawWeekly.name : 'AI weekly input';
  const weekLabel = typeof rawWeekly.weekLabel === 'string' && rawWeekly.weekLabel.trim() ? rawWeekly.weekLabel : state.weekly.weekLabel;
  const bundleRaw = {
    schema: MODEL_SCHEMA,
    name: String(raw.name || 'AI constraint draft').trim().slice(0, 120),
    description: String(raw.description || '').trim().slice(0, 600),
    rules: rawRules,
    weekly: {
      ...rawWeekly,
      schema: WEEKLY_SCHEMA,
      id: weeklyId,
      name: weeklyName,
      weekLabel,
      employees: mappedEmployees,
      fixedAssignments: mappedFixed,
      preferences: mappedPrefs,
      createdWith: { mode: 'ai-assisted', model },
      createdAt: now,
    },
  };
  const validated = validateModelBundle(bundleRaw);
  if (!validated.ok) return { ok: false, errors: validated.errors };
  return { ok: true, value: validated.model, errors: [] };
}

function aiRulesForPrompt() {
  return [
    'Return one JSON object with name, description, rules and weekly (full candidate model).',
    'rules fields: schema (optional, will be set), id, name, description, shifts[], defaults{minHours,maxHours,minRestHours}, weights{understaffing,avoidPreference,preferPreference,hoursImbalance} (integer 0..1000).',
    'Each shift: id (lowercase-hyphen), day (mon..sun), label, start HH:MM, end HH:MM (end>start, no overnight), requiredCount 1..20, requiredSkills array of lowercase skill ids, requiresSupervisor boolean, allowUnderstaffing boolean.',
    'weekly fields: id, name, weekLabel, employees[] (id MUST be one of the provided employee-N tokens, role, supervisor boolean, skills array, optional minHours/maxHours, availability object day->[{start,end}]), fixedAssignments[{employeeId, shiftId}], preferences[{employeeId, shiftId, level:"prefer"|"avoid"}].',
    'Preserve all existing employees/tokens unless the request explicitly adds/removes; never invent employee tokens; never include executable code, SMT-LIB, JavaScript or markdown. Strict field validation is enforced client-side; invalid drafts are rejected. Business rules and defaults are hard; preferences and weights are soft/objective terms.',
  ].join('\n');
}

async function generateAiDraft() {
  const aiEl = $('ce-ai-config');
  const controller = aiEl?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) {
    setStatus($('ai-status'), 'Describe the scheduling constraints or changes you want first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. Manual constraints and solving work without AI; expand configuration to add a BYOK key.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) {
    setStatus($('ai-status'), 'Choose a model in OpenRouter configuration first.', 'error');
    return;
  }
  const includeConfig = Boolean($('ai-include-config')?.checked);
  let contextText = '';
  if (includeConfig) {
    const { context } = buildAnonymizedContext();
    contextText = `\n\nAnonymized current configuration (employee ids are opaque tokens; names omitted):\n${JSON.stringify(context)}`;
  } else {
    state.aiTokenMap = new Map(state.weekly.employees.map((e, i) => [`employee-${i + 1}`, e.id]));
  }
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidate(raw) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'Requesting declarative constraint candidate via experimental BYOK OpenRouter (anonymized configuration only; no names or credentials sent)…');
  try {
    const res = await controller.provider.complete({
      model,
      temperature: 0,
      maxOutputTokens: 3200,
      reasoningDisabled: true,
      messages: [
        {
          role: 'system',
          content:
            'You translate business scheduling requirements into a declarative JSON constraint model for a local Z3 staff-scheduling workbench. Never output JavaScript, SMT-LIB or executable code; only JSON matching the schema. All hard constraints are user-visible rules; soft preferences and weights only shape the objective. Do not silently relax hard rules; express optional coverage with allowUnderstaffing when requested.\n' +
            aiRulesForPrompt(),
        },
        { role: 'user', content: `Request: ${request}${contextText}` },
      ],
      responseSchema: buildAiResponseSchema(),
    });
    if (!res.ok) {
      setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error');
      return;
    }
    state.aiMeta = { model, usage: res.usage || null };
    const proposal = state.aiReview.propose(res.parsed || {}, { model, usage: res.usage || null });
    const output = $('ai-output');
    output.hidden = false;
    const cost = res.usage
      ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}).`
      : 'Cost unavailable.';
    if (!proposal.ok) {
      $('btn-ai-apply').disabled = true;
      $('btn-ai-reject').disabled = true;
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul class="ce-suggestion-list">${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="ce-card-note">${esc(cost)} Nothing was applied or solved.</p>`;
      setStatus($('ai-status'), 'AI response failed local declarative validation; draft rejected.', 'error');
      return;
    }
    const candidate = state.aiReview.pending.value;
    output.innerHTML = `<h4>${esc(candidate.name)}</h4><p class="ce-card-note">${esc(candidate.description)}</p>
      <div class="ce-pref-list"><div class="ce-pref-item"><span>Rules</span><span>${candidate.rules.shifts.length} shifts · weights ${candidate.rules.weights.understaffing}/${candidate.rules.weights.avoidPreference}/${candidate.rules.weights.preferPreference}/${candidate.rules.weights.hoursImbalance}</span></div>
      <div class="ce-pref-item"><span>Weekly input</span><span>${candidate.weekly.employees.length} employees · ${candidate.weekly.fixedAssignments.length} fixed · ${candidate.weekly.preferences.length} preferences</span></div></div>
      <details class="ce-core-details"><summary>Review candidate JSON before applying</summary><pre>${esc(JSON.stringify({ rules: candidate.rules, weekly: candidate.weekly }, null, 2))}</pre></details>
      <p class="ce-card-note">${esc(cost)} Candidate is validated but NOT applied or solved. Use “Apply validated draft” to load it; then press Solve roster manually.</p>`;
    $('btn-ai-apply').disabled = false;
    $('btn-ai-reject').disabled = false;
    setStatus($('ai-status'), 'Validated AI-authored candidate ready for review. Nothing has been applied or executed.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

function applyAiDraft() {
  if (state.solving) return;
  const candidate = state.aiReview.apply();
  if (!candidate) return;
  state.rules = candidate.rules;
  state.weekly = candidate.weekly;
  state.scenarioId = 'custom';
  clearSolution();
  renderAll();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI-authored candidate applied after explicit review. Nothing was solved automatically — press Solve roster to run it.', 'ok');
  setModelStatus('AI-authored candidate applied to the model. Review the rules/inputs and solve manually.', 'ok');
}

function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI draft rejected. Current model unchanged; nothing applied or executed.', '');
}

/* ---------------- benchmark suite ---------------- */

function renderBenchmarkTable() {
  const rows = state.benchmarkRows;
  const head = `<div class="ce-bench-row is-head" role="row"><span>Case</span><span>Z3 status</span><span>Z3 time</span><span>Z3 objective</span><span>Greedy time</span><span>Greedy objective / violations (Δ vs Z3)</span></div>`;
  if (!rows.length) {
    $('benchmark-table').innerHTML = head + '<p class="ce-empty">No benchmark rows yet. Runs 5 deterministic synthetic cases with a 2000 ms per-case solver limit.</p>';
    return;
  }
  $('benchmark-table').innerHTML = head + rows.map((r) => {
    const z3Status = `${r.z3Status || 'error'}${r.z3Status === 'optimal' ? ' · proved' : r.z3Status === 'timed-out' ? ' · unproven' : ''}`;
    const z3Pts = r.z3Points != null ? `${Number(r.z3Points).toFixed(1)} pts` : '—';
    const greedy = r.greedyPoints != null ? `${Number(r.greedyPoints).toFixed(1)} pts` : '—';
    const gap = r.qualityGap != null ? ` · Δ ${r.qualityGap >= 0 ? '+' : ''}${Number(r.qualityGap).toFixed(1)} pts` : '';
    return `<div class="ce-bench-row" role="row">
      <span><strong>${esc(r.label)}</strong><br /><small>${esc(r.employees)} staff · ${esc(r.shifts)} shifts</small></span>
      <span>${esc(z3Status)}</span>
      <span>${r.z3Ms != null ? esc(fmtMs(r.z3Ms)) : '—'}</span>
      <span>${esc(z3Pts)}</span>
      <span>${esc(fmtMs(r.greedyMs))}</span>
      <span>${esc(greedy)} · ${r.greedyHardViolations === 0 ? 'feasible' : `${r.greedyHardViolations} hard violation${r.greedyHardViolations === 1 ? '' : 's'}`}${esc(gap)}</span>
    </div>`;
  }).join('');
}

async function runBenchmarkSuite() {
  if (state.solving) return;
  if (!checkIsolation()) {
    setStatus($('benchmark-status'), 'Benchmark unavailable: cross-origin isolation headers are missing in this context.', 'error');
    return;
  }
  state.solving = true;
  state.solvingMode = 'benchmark';
  state.benchmarkRows = [];
  renderConsoleButtons();
  renderBenchmarkTable();
  renderStatusBanner();
  setStatus($('benchmark-status'), 'Starting benchmark suite…');
  try {
    await ensureWorkerInit();
    for (let i = 0; i < BENCHMARK_CASES.length; i += 1) {
      const c = BENCHMARK_CASES[i];
      setStatus($('benchmark-status'), `Running ${i + 1}/${BENCHMARK_CASES.length}: ${c.label} (${c.employees} employees)…`);
      const { rules, weekly } = makeBenchmarkCase(c);
      const greedy = greedySolve(rules, weekly);
      const row = {
        id: c.id,
        label: c.label,
        employees: c.employees,
        shifts: rules.shifts.length,
        greedyMs: greedy.elapsedMs,
        greedyPoints: greedy.objective?.totalPoints ?? null,
        greedyHardViolations: greedy.hardViolations,
        greedyFeasible: greedy.feasible,
        z3Status: 'error',
        z3Ms: null,
        z3Points: null,
        z3Violations: null,
        qualityGap: null,
      };
      try {
        const res = await ensureSupervisor().request(
          { type: 'solve', rules, weekly, timeoutMs: BENCHMARK_TIMEOUT_MS },
          { timeoutMs: BENCHMARK_TIMEOUT_MS + 5000 },
        );
        const r = res.result;
        row.z3Status = r.status;
        row.z3Ms = r.solveMs ?? r.elapsedMs;
        row.z3Points = r.metrics?.objective?.totalPoints ?? null;
        row.z3Violations = r.validation?.violations?.length ?? null;
        row.z3ProvedOptimal = r.provedOptimal === true;
        if (row.z3Points != null && row.greedyPoints != null && row.greedyFeasible) {
          row.qualityGap = row.greedyPoints - row.z3Points;
        }
      } catch (err) {
        if (err && err.code === 'CANCELLED') throw err;
        row.z3Status = err && err.code === 'TIMEOUT' ? 'timed-out' : 'error';
        row.z3Note = err && err.message ? err.message : String(err);
      }
      state.benchmarkRows.push(row);
      renderBenchmarkTable();
    }
    setStatus($('benchmark-status'), `Benchmark complete: ${state.benchmarkRows.length} synthetic cases. Z3 speed and greedy baseline speed are separate columns from objective quality; timed-out/unknown Z3 rows show best feasible results with unproven optimality.`, 'ok');
  } catch (err) {
    if (err && err.code === 'CANCELLED') {
      setStatus($('benchmark-status'), 'Benchmark cancelled by user; solver worker terminated.', 'error');
    } else {
      setStatus($('benchmark-status'), `Benchmark failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  } finally {
    state.solving = false;
    state.solvingMode = null;
    renderConsoleButtons();
    renderStatusBanner();
    renderTelemetry();
  }
}

/* ---------------- events & boot ---------------- */

function wireEvents() {
  $('scenario-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scenario]');
    if (!btn || state.solving) return;
    loadScenario(btn.dataset.scenario);
  });
  $('btn-solve').addEventListener('click', solveCurrent);
  $('btn-cancel-solve').addEventListener('click', cancelSolve);
  $('timeout-input').addEventListener('change', (e) => {
    const t = parseTimeoutMs(e.target.value);
    e.target.value = t;
    state.timeoutMs = t;
    renderTelemetry();
  });
  $('btn-reset-scenario').addEventListener('click', () => {
    if (state.solving) return;
    const sc = SCENARIOS.find((s) => s.id === state.scenarioId) || SCENARIOS[0];
    loadScenario(sc.id);
  });
  $('btn-export-csv').addEventListener('click', exportCsv);
  $('btn-print').addEventListener('click', printRoster);
  $('btn-manual-assign').addEventListener('click', manualAssign);
  $('btn-manual-unassign').addEventListener('click', manualUnassign);
  $('btn-revert-schedule').addEventListener('click', revertSchedule);

  $('rules-editor').addEventListener('change', (e) => {
    if (state.solving) { renderEditors(); return; }
    if (e.target.id || e.target.dataset.shiftField) handleRuleFieldChange(e.target);
  });
  $('rules-editor').addEventListener('click', (e) => {
    if (state.solving) return;
    if (e.target.id === 'btn-add-shift') { addShift(); return; }
    const remove = e.target.closest('[data-remove-shift]');
    if (remove) {
      const candidate = clone(state.rules);
      candidate.shifts.splice(Number(remove.dataset.removeShift), 1);
      applyEditedModel(candidate, state.weekly, 'Shift removed — linked fixed assignments/preferences are checked.');
    }
  });
  $('weekly-editor').addEventListener('change', (e) => {
    if (state.solving) { renderEditors(); return; }
    if (e.target.id || e.target.dataset.empField || e.target.dataset.empAvail) handleWeeklyFieldChange(e.target);
  });
  $('weekly-editor').addEventListener('click', (e) => {
    if (state.solving) return;
    if (e.target.id === 'btn-add-employee') { addEmployee(); return; }
    if (e.target.id === 'btn-add-fixed') {
      addRuleReference('fixedAssignments', { employeeId: $('fixed-emp-select').value, shiftId: $('fixed-shift-select').value }, 'Fixed assignment added and validated.');
      return;
    }
    if (e.target.id === 'btn-add-pref') {
      addRuleReference('preferences', { employeeId: $('pref-emp-select').value, shiftId: $('pref-shift-select').value, level: $('pref-level-select').value }, 'Preference added and validated.');
      return;
    }
    const removeEmp = e.target.closest('[data-remove-emp]');
    if (removeEmp) {
      const candidate = clone(state.weekly);
      const removed = candidate.employees[Number(removeEmp.dataset.removeEmp)];
      if (!removed) return;
      const refs = [
        ...candidate.fixedAssignments.filter((f) => f.employeeId === removed.id),
        ...candidate.preferences.filter((p) => p.employeeId === removed.id),
      ];
      if (refs.length) {
        setModelStatus(`Remove fixed assignments/preferences for ${removed.name} before removing the employee.`, 'error');
        return;
      }
      candidate.employees.splice(Number(removeEmp.dataset.removeEmp), 1);
      applyEditedModel(state.rules, candidate, 'Employee removed — solve roster to refresh schedule.');
      return;
    }
    const removeFixed = e.target.closest('[data-remove-fixed]');
    if (removeFixed) {
      const candidate = clone(state.weekly);
      candidate.fixedAssignments.splice(Number(removeFixed.dataset.removeFixed), 1);
      applyEditedModel(state.rules, candidate, 'Fixed assignment removed.');
      return;
    }
    const removePref = e.target.closest('[data-remove-pref]');
    if (removePref) {
      const candidate = clone(state.weekly);
      candidate.preferences.splice(Number(removePref.dataset.removePref), 1);
      applyEditedModel(state.rules, candidate, 'Preference removed.');
    }
  });

  $('btn-save-model').addEventListener('click', saveCurrentModel);
  $('btn-export-model').addEventListener('click', exportModelBundle);
  $('btn-export-rules').addEventListener('click', () => {
    exportJsonFile(state.rules, `constraint-engine-${state.rules.id}.rules.json`);
    setModelStatus('Exported reusable rules only (no weekly employee input).', 'ok');
  });
  $('btn-export-weekly').addEventListener('click', () => {
    exportJsonFile(state.weekly, `constraint-engine-${state.weekly.id}.weekly.json`);
    setModelStatus('Exported weekly input only (reusable against the same rules).', 'ok');
  });
  const modelImport = $('model-import');
  modelImport.addEventListener('change', async (e) => {
    await importModelFile(e.target.files?.[0]);
    e.target.value = '';
  });
  $('saved-models').addEventListener('click', (e) => {
    if (state.solving) return;
    const load = e.target.closest('[data-saved-load]');
    const exp = e.target.closest('[data-saved-export]');
    const del = e.target.closest('[data-saved-delete]');
    const saved = loadSavedModels();
    if (load) {
      const entry = saved.find((s) => s.id === load.dataset.savedLoad);
      if (!entry) return;
      state.rules = entry.model.rules;
      state.weekly = entry.model.weekly;
      state.scenarioId = 'custom';
      clearSolution();
      renderAll();
      setModelStatus(`Loaded saved model “${entry.name}”. Solve roster to replay locally with zero AI inference.`, 'ok');
    } else if (exp) {
      const entry = saved.find((s) => s.id === exp.dataset.savedExport);
      if (entry) exportJsonFile(entry.model, `constraint-engine-${entry.id}.model.json`);
    } else if (del) {
      writeSavedModels(saved.filter((s) => s.id !== del.dataset.savedDelete));
      renderSavedModels();
      setModelStatus('Saved model deleted from this browser.', '');
    }
  });

  $('btn-ai-generate').addEventListener('click', generateAiDraft);
  $('btn-ai-apply').addEventListener('click', applyAiDraft);
  $('btn-ai-reject').addEventListener('click', rejectAiDraft);
  $('btn-run-benchmark').addEventListener('click', runBenchmarkSuite);
}

async function boot() {
  wireEvents();
  checkIsolation();
  renderTelemetry();
  try {
    const res = await fetch('/assets/lib/z3/manifest.json');
    if (res.ok) state.manifest = await res.json();
  } catch {
    // manifest optional for rendering; solver still reports init sizes
  }
  const sc = SCENARIOS[0];
  const pr = parseRules(sc.rules);
  const pw = parseWeekly(sc.weekly, { rules: pr.rules });
  state.rules = pr.rules;
  state.weekly = pw.weekly;
  state.scenarioId = sc.id;
  state.timeoutMs = parseTimeoutMs($('timeout-input').value);
  renderAll();
  if (state.coi) {
    setStatus($('engine-status'), 'Z3 5.5.0 WASM is ready to load on first solve · cross-origin isolated (COOP/COEP on this route only) · 9.27 MB gzip WASM is fetched then cached by the browser · nothing uploaded');
  } else {
    setStatus($('engine-status'), 'Cross-origin isolation (COOP/COEP) is not active on this page, so the Z3 pthread WASM solver is disabled here. Serve /experiments/constraint-engine/ with COOP/COEP (as the WASMtastic Worker does) to enable solving.', 'error');
  }
  renderBenchmarkTable();
  renderTelemetry();
}

boot();


/* ---------------- First-run guided onboarding ---------------- */
async function solveGuidedScenario(scenarioId) {
  const findScenarioBtn = () => document.querySelector(`.ce-scenario-btn[data-scenario="${scenarioId}"]`);
  if (!findScenarioBtn()) throw new Error(`Scenario button ${scenarioId} was not rendered.`);
  findScenarioBtn().click();
  await waitForCondition(() => findScenarioBtn()?.classList.contains('is-active') && (document.getElementById('status-badge')?.textContent || '').trim() === 'READY' && !document.getElementById('btn-solve')?.disabled, { timeoutMs: 8000 });
  document.getElementById('btn-solve')?.click();
  await waitForCondition(() => {
    const badge = (document.getElementById('status-badge')?.textContent || '').trim();
    return !['READY', 'SOLVING', ''].includes(badge) && document.getElementById('btn-solve')?.disabled === false;
  }, { timeoutMs: 45000 });
  return (document.getElementById('status-badge')?.textContent || '').trim();
}
setupOnboarding({
  key: 'constraint-engine',
  onStart: async (ob) => {
    const badge = await solveGuidedScenario('coffee-shop');
    const txt = (id) => (document.getElementById(id)?.textContent || '—').replace(/\s+/g, ' ').trim();
    ob.setStatus(`Solver finished locally with status ${badge}.`, 'ok');
    ob.setResult(`<p><strong>What happened:</strong> the Z3 solver built a roster for the synthetic coffee-shop week. The status badge reads <strong>${badge}</strong>; independent validation reports <strong>${txt('validation-badge')}</strong>. The objective score is <strong>${txt('objective-total')}</strong> and the proof note says: ${txt('proof-note')}</p><p><strong>How to read it:</strong> every opening and closing shift requires two barista-qualified people and a supervisor. The timetable, coverage, hours and preference panels show how those hard rules and soft preferences were satisfied. <strong>Proven optimal</strong> means no better weighted score exists within your rules and time limit; <strong>feasible</strong> means valid but not proven best. Preference points are relative weights, not money, and the schedule is only as good as the rules you entered — this is not legal or labour-compliance advice.</p><p><strong>What to inspect next:</strong> check coverage rows for short-staffed shifts (none should appear), hours against min/max targets, and which soft preferences were satisfied or traded off.</p>`);
  },
  onVariant: async (ob) => {
    const badge = await solveGuidedScenario('infeasible-friday');
    const conflictText = Array.from(document.querySelectorAll('#conflict-list .ce-conflict-item')).map((el) => el.innerText.replace(/\s+/g, ' ').trim()).join(' · ');
    const suggestions = Array.from(document.querySelectorAll('#suggestion-list li')).map((el) => el.textContent.trim());
    ob.setVariantStatus('Impossible Friday solved; solver proved no valid roster exists.', 'ok');
    ob.setVariantResult(`<p><strong>Result:</strong> status is <strong>${badge}</strong>. Closing requires <strong>three</strong> barista-qualified employees, but only <strong>two</strong> qualified people are available for that entire shift. No assignment can change that shortage, so Z3 returns a mathematical proof that no valid roster exists instead of quietly relaxing a hard rule.</p><p><strong>Conflict explanation:</strong> ${conflictText || 'See the Hard constraints conflict panel for the unsat-core explanation.'}</p><p><strong>Possible explicit edits:</strong> ${suggestions.map((s) => `<code>${s}</code>`).join(' · ') || 'Add availability or reduce the required headcount.'} Notice the distinction: “infeasible” is a proof about these rules, while a timeout would mean the solver could not decide in time.</p>`);
  },
});
