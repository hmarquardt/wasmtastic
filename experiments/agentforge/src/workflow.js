/**
 * Constrained fixed-pipeline .aflow.json workflow builder, strict allowlist validator,
 * and optional schema-only AI parameter drafter.
 *
 * Scope honesty: AgentForge MVP executes a FIXED, VERSIONED 4-STAGE PIPELINE
 * (`parse -> normalize -> reconcile -> report`) with validated configurable parameters.
 * Arbitrary multi-branch DAG orchestration is intentionally deferred to Phase 2+.
 */
import { CAPABILITY_REGISTRY, EXPECTED_STAGE_CAPABILITIES, PIPELINE_STAGE_ORDER, getCapability } from './capabilities.js';
import { MAX_CSV_ROWS } from './csv.js';
import { normalizeVendorName } from './vendor.js';

export { normalizeVendorName };

export const AFLOW_SCHEMA = 'wasmtastic.aflow/v0.2';
export const EXECUTION_MODEL = 'fixed-pipeline';
export const MAX_TOLERANCE_CENTS = 100_000; // $1,000.00 hard sanity cap
export const MAX_DATE_WINDOW_DAYS = 365;
export const MAX_DURATION_MS = 10_000;
export const MAX_MEMORY_MB = 64;
export const MAX_ALIAS_ENTRIES = 200;

const ALLOWED_TOP_KEYS = new Set([
  'schema',
  'executionModel',
  'id',
  'name',
  'version',
  'policySummary',
  'createdWith',
  'permissions',
  'runContext',
  'stages',
  'invariants',
]);
const ALLOWED_CREATED_KEYS = new Set(['mode', 'model', 'deterministicRuntime']);
const ALLOWED_CREATED_MODES = new Set(['manual-controls', 'policy-parsed', 'ai-assisted', 'deterministic-template']);
const ALLOWED_PERM_KEYS = new Set(['network', 'storage', 'maxDurationMs', 'maxMemoryMb']);
const ALLOWED_RUN_CONTEXT_KEYS = new Set(['currencyMinorUnits', 'locale', 'timezone']);
const ALLOWED_STAGE_KEYS = new Set(['id', 'capability', 'integrity', 'params']);
const ALLOWED_STAGE_PARAM_KEYS = Object.freeze({
  parse: new Set(['maxRows']),
  normalize: new Set(['aliasMap']),
  reconcile: new Set(['toleranceCents', 'dateWindowDays', 'allowSplitPo']),
  report: new Set(['neutralizeCsvFormulas']),
});

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function checkUnknownKeys(obj, allowed, label, errors) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push(`${label}: unknown/unsupported field "${k}".`);
  }
}

export function buildCandidateWorkflow({
  name = 'Monthly Vendor Invoice & PO Reconciliation',
  policyText = 'Match POs by normalized vendor and PO number, flag duplicates, allow split shipments, enforce 30-day date window, and flag variances over $2.00.',
  toleranceCents = 200,
  dateWindowDays = 30,
  allowSplitPo = true,
  maxRows = MAX_CSV_ROWS,
  aliasMap = {},
  createdMode = 'manual-controls',
  model = null,
} = {}) {
  let tol = Math.max(0, Math.min(MAX_TOLERANCE_CENTS, Math.round(Number(toleranceCents) || 0)));
  let days = Math.max(1, Math.min(MAX_DATE_WINDOW_DAYS, Math.round(Number(dateWindowDays) || 30)));
  const rowsCap = Math.max(1, Math.min(MAX_CSV_ROWS, Math.round(Number(maxRows) || MAX_CSV_ROWS)));
  const split = Boolean(allowSplitPo);

  // Explicit controls are NEVER overwritten unless caller explicitly requests policy-parsed mode.
  if (createdMode === 'policy-parsed') {
    const mAmt = String(policyText).match(/\$\s*(\d+(?:\.\d{1,2})?)/);
    if (mAmt) tol = Math.min(MAX_TOLERANCE_CENTS, Math.round(Number(mAmt[1]) * 100));
    const mDays = String(policyText).match(/(\d{1,3})\s*day/i);
    if (mDays) days = Math.max(1, Math.min(MAX_DATE_WINDOW_DAYS, Number(mDays[1])));
  }

  const safeAlias = {};
  if (isPlainObject(aliasMap)) {
    for (const [k, v] of Object.entries(aliasMap)) {
      if (typeof v === 'string' && v.trim()) safeAlias[k.trim().toLowerCase()] = v.trim().toLowerCase();
    }
  }

  return {
    schema: AFLOW_SCHEMA,
    executionModel: EXECUTION_MODEL,
    id: 'invoice-po-reconcile',
    name: String(name).slice(0, 120),
    version: '1.0.0',
    policySummary: String(policyText).slice(0, 400),
    createdWith: {
      mode: ALLOWED_CREATED_MODES.has(createdMode) ? createdMode : 'manual-controls',
      model: model || null,
      deterministicRuntime: true,
    },
    // Honest Worker execution permissions (no network, no storage inside Worker).
    permissions: {
      network: 'none',
      storage: 'none',
      maxDurationMs: 5000,
      maxMemoryMb: 32,
    },
    runContext: {
      currencyMinorUnits: 2,
      locale: 'en-US',
      timezone: 'UTC',
    },
    stages: [
      {
        id: 'parse',
        capability: 'wt/csv-parse@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/csv-parse@1.0.0'].integrity,
        params: { maxRows: rowsCap },
      },
      {
        id: 'normalize',
        capability: 'wt/normalize-vendor@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/normalize-vendor@1.0.0'].integrity,
        params: { aliasMap: safeAlias },
      },
      {
        id: 'reconcile',
        capability: 'wt/reconcile-core@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/reconcile-core@1.0.0'].integrity,
        params: { toleranceCents: tol, dateWindowDays: days, allowSplitPo: split },
      },
      {
        id: 'report',
        capability: 'wt/reconcile-report@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/reconcile-report@1.0.0'].integrity,
        params: { neutralizeCsvFormulas: true },
      },
    ],
    invariants: [
      'cntExact + cntVarOk + cntVarFlag + cntSplit + cntDup + cntUnmatched + cntDateFlag == totalInvoices',
      'totalInvoiceCents == matchedInvoiceCents + dupInvoiceCents + unmatchedInvoiceCents + dateFlagInvoiceCents',
      'matchedInvoiceCents == matchedPoCents + varianceCents',
      '0 <= poRemainingCents <= poAmountCents && matchedPoCents <= totalPoCents',
    ],
  };
}

export function validateWorkflow(wf) {
  const errors = [];
  if (!isPlainObject(wf)) return ['Workflow must be a plain JSON object.'];

  checkUnknownKeys(wf, ALLOWED_TOP_KEYS, 'workflow', errors);
  if (wf.schema !== AFLOW_SCHEMA) errors.push(`Unsupported schema "${wf.schema}" (expected ${AFLOW_SCHEMA}).`);
  if (wf.executionModel !== EXECUTION_MODEL) {
    errors.push(`Unsupported executionModel "${wf.executionModel}" (expected "${EXECUTION_MODEL}").`);
  }
  if (typeof wf.id !== 'string' || !/^[a-z0-9_-]{1,60}$/.test(wf.id)) {
    errors.push('Workflow id must match /^[a-z0-9_-]{1,60}$/.');
  }
  if (typeof wf.name !== 'string' || wf.name.trim().length === 0 || wf.name.length > 120) {
    errors.push('Workflow name must be a non-empty string (<= 120 chars).');
  }
  if (typeof wf.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(wf.version)) {
    errors.push('Workflow version must be semver (e.g. 1.0.0).');
  }
  if (wf.policySummary !== undefined && (typeof wf.policySummary !== 'string' || wf.policySummary.length > 400)) {
    errors.push('policySummary must be a string (<= 400 chars).');
  }

  if (!isPlainObject(wf.createdWith)) {
    errors.push('createdWith must be a plain object.');
  } else {
    checkUnknownKeys(wf.createdWith, ALLOWED_CREATED_KEYS, 'createdWith', errors);
    if (!ALLOWED_CREATED_MODES.has(wf.createdWith.mode)) {
      errors.push(`Invalid createdWith.mode "${wf.createdWith.mode}".`);
    }
    if (wf.createdWith.model !== null && typeof wf.createdWith.model !== 'string') {
      errors.push('createdWith.model must be string or null.');
    }
    if (wf.createdWith.deterministicRuntime !== true) {
      errors.push('createdWith.deterministicRuntime must be true.');
    }
  }

  const perms = wf.permissions;
  if (!isPlainObject(perms)) {
    errors.push('permissions must be a plain object.');
  } else {
    checkUnknownKeys(perms, ALLOWED_PERM_KEYS, 'permissions', errors);
    if (perms.network !== 'none') errors.push('permissions.network must be "none" for isolated Worker execution.');
    if (perms.storage !== 'none') errors.push('permissions.storage must be "none" for isolated Worker execution.');
    if (!Number.isInteger(perms.maxDurationMs) || perms.maxDurationMs < 1 || perms.maxDurationMs > MAX_DURATION_MS) {
      errors.push(`permissions.maxDurationMs must be integer 1..${MAX_DURATION_MS}.`);
    }
    if (!Number.isInteger(perms.maxMemoryMb) || perms.maxMemoryMb < 1 || perms.maxMemoryMb > MAX_MEMORY_MB) {
      errors.push(`permissions.maxMemoryMb must be integer 1..${MAX_MEMORY_MB}.`);
    }
  }

  if (!isPlainObject(wf.runContext)) {
    errors.push('runContext must be a plain object.');
  } else {
    checkUnknownKeys(wf.runContext, ALLOWED_RUN_CONTEXT_KEYS, 'runContext', errors);
    if (wf.runContext.currencyMinorUnits !== 2) errors.push('runContext.currencyMinorUnits must be 2.');
    if (typeof wf.runContext.locale !== 'string' || !wf.runContext.locale.trim()) {
      errors.push('runContext.locale must be a non-empty string.');
    }
    if (wf.runContext.timezone !== 'UTC') errors.push('runContext.timezone must be "UTC".');
  }

  if (!Array.isArray(wf.stages) || wf.stages.length !== PIPELINE_STAGE_ORDER.length) {
    errors.push(`Fixed pipeline requires exactly ${PIPELINE_STAGE_ORDER.length} stages in order: ${PIPELINE_STAGE_ORDER.join(' -> ')}.`);
    return errors;
  }

  for (let i = 0; i < PIPELINE_STAGE_ORDER.length; i += 1) {
    const expectedId = PIPELINE_STAGE_ORDER[i];
    const expectedCapId = EXPECTED_STAGE_CAPABILITIES[expectedId];
    const stage = wf.stages[i];
    if (!isPlainObject(stage)) {
      errors.push(`Stage ${i} must be a plain object.`);
      continue;
    }
    checkUnknownKeys(stage, ALLOWED_STAGE_KEYS, `stage[${i}]`, errors);
    if (stage.id !== expectedId) {
      errors.push(`Stage ${i}: expected id "${expectedId}", got "${stage.id}".`);
      continue;
    }
    const cap = getCapability(stage.capability);
    if (!cap || stage.capability !== expectedCapId) {
      errors.push(`Stage "${stage.id}": expected capability "${expectedCapId}", got "${stage.capability}".`);
    } else if (stage.integrity !== cap.integrity) {
      errors.push(`Stage "${stage.id}": integrity digest mismatch for "${stage.capability}".`);
    }

    if (!isPlainObject(stage.params)) {
      errors.push(`Stage "${stage.id}": params must be a plain object.`);
      continue;
    }
    checkUnknownKeys(stage.params, ALLOWED_STAGE_PARAM_KEYS[expectedId], `stage "${expectedId}".params`, errors);

    if (expectedId === 'parse') {
      const mr = stage.params.maxRows;
      if (!Number.isInteger(mr) || mr < 1 || mr > MAX_CSV_ROWS) {
        errors.push(`Stage "parse": maxRows must be integer 1..${MAX_CSV_ROWS}.`);
      }
    } else if (expectedId === 'normalize') {
      const am = stage.params.aliasMap;
      if (!isPlainObject(am)) {
        errors.push('Stage "normalize": aliasMap must be a plain object.');
      } else {
        const entries = Object.entries(am);
        if (entries.length > MAX_ALIAS_ENTRIES) {
          errors.push(`Stage "normalize": aliasMap exceeds ${MAX_ALIAS_ENTRIES} entries.`);
        }
        for (const [k, v] of entries) {
          if (!k.trim() || typeof v !== 'string' || !v.trim()) {
            errors.push(`Stage "normalize": invalid aliasMap entry for "${k}".`);
          }
        }
      }
    } else if (expectedId === 'reconcile') {
      const { toleranceCents, dateWindowDays, allowSplitPo } = stage.params;
      if (!Number.isInteger(toleranceCents) || toleranceCents < 0 || toleranceCents > MAX_TOLERANCE_CENTS) {
        errors.push(`Stage "reconcile": toleranceCents must be integer 0..${MAX_TOLERANCE_CENTS}.`);
      }
      if (!Number.isInteger(dateWindowDays) || dateWindowDays < 1 || dateWindowDays > MAX_DATE_WINDOW_DAYS) {
        errors.push(`Stage "reconcile": dateWindowDays must be integer 1..${MAX_DATE_WINDOW_DAYS}.`);
      }
      if (typeof allowSplitPo !== 'boolean') {
        errors.push('Stage "reconcile": allowSplitPo must be boolean.');
      }
    } else if (expectedId === 'report') {
      if (stage.params.neutralizeCsvFormulas !== true) {
        errors.push('Stage "report": neutralizeCsvFormulas must be true (CWE-1236 protection).');
      }
    }
  }

  if (wf.invariants !== undefined) {
    if (!Array.isArray(wf.invariants) || wf.invariants.some((x) => typeof x !== 'string')) {
      errors.push('invariants must be an array of strings.');
    }
  }

  return errors;
}

export function getStageParams(wf, stageId) {
  return wf?.stages?.find((s) => s.id === stageId)?.params ?? {};
}

export function diffWorkflowParams(prevWf, nextWf) {
  const changes = [];
  if (!prevWf || !nextWf) return changes;
  const pParse = getStageParams(prevWf, 'parse');
  const nParse = getStageParams(nextWf, 'parse');
  if (pParse.maxRows !== nParse.maxRows) {
    changes.push(`maxRows: ${pParse.maxRows ?? MAX_CSV_ROWS} → ${nParse.maxRows ?? MAX_CSV_ROWS}`);
  }
  const pRec = getStageParams(prevWf, 'reconcile');
  const nRec = getStageParams(nextWf, 'reconcile');
  if (pRec.toleranceCents !== nRec.toleranceCents) {
    changes.push(`toleranceCents: ${pRec.toleranceCents ?? 0} → ${nRec.toleranceCents ?? 0}`);
  }
  if (pRec.dateWindowDays !== nRec.dateWindowDays) {
    changes.push(`dateWindowDays: ${pRec.dateWindowDays ?? 30} → ${nRec.dateWindowDays ?? 30}`);
  }
  if (pRec.allowSplitPo !== nRec.allowSplitPo) {
    changes.push(`allowSplitPo: ${String(pRec.allowSplitPo)} → ${String(nRec.allowSplitPo)}`);
  }
  return changes;
}

/**
 * Optional BYOK OpenRouter workflow parameter drafting.
 * Privacy invariant: transmits ONLY column header names + plain-language policy,
 * never raw invoice/PO rows or dollar values.
 */
export async function draftWorkflowWithAI({ provider, model, policyText, poHeaders, invoiceHeaders, signal }) {
  const schema = {
    type: 'object',
    required: ['name', 'toleranceCents', 'dateWindowDays', 'allowSplitPo'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 3, maxLength: 80 },
      toleranceCents: { type: 'integer', minimum: 0, maximum: MAX_TOLERANCE_CENTS },
      dateWindowDays: { type: 'integer', minimum: 1, maximum: MAX_DATE_WINDOW_DAYS },
      allowSplitPo: { type: 'boolean' },
    },
  };
  const res = await provider.complete({
    model,
    temperature: 0,
    maxOutputTokens: 300,
    signal,
    messages: [
      {
        role: 'system',
        content: 'Extract reconciliation parameters as JSON only. Never generate code.',
      },
      {
        role: 'user',
        content: `Policy: ${policyText}\nPO columns: ${poHeaders.join(', ')}\nInvoice columns: ${invoiceHeaders.join(', ')}`,
      },
    ],
    responseSchema: { name: 'reconcile_policy', schema },
  });
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode, usage: res.usage };
  const workflow = buildCandidateWorkflow({
    name: res.parsed.name,
    policyText,
    toleranceCents: res.parsed.toleranceCents,
    dateWindowDays: res.parsed.dateWindowDays,
    allowSplitPo: res.parsed.allowSplitPo,
    createdMode: 'ai-assisted',
    model: res.returnedModel || model,
  });
  return { ok: true, workflow, usage: res.usage };
}
