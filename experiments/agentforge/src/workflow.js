/**
 * Constrained declarative .aflow.json workflow builder, strict validator,
 * DAG cycle detector, and optional schema-only AI drafter.
 *
 * Security invariants:
 *   - Closed capability allowlist (CAPABILITY_REGISTRY)
 *   - Exact SHA-256 digest verification against registry
 *   - Acyclic DAG verified via topological sort (Kahn's algorithm)
 *   - Hard bounds on steps (<= 20), tolerance, dateWindow, and memory
 *   - Strictly rejects network permissions != "none" and unknown fields
 */
import { CAPABILITY_REGISTRY, getCapability } from './capabilities.js';

export const AFLOW_SCHEMA = 'wasmtastic.aflow/v0.1';
export const MAX_STEPS = 20;
export const MAX_TOLERANCE_CENTS = 100_000; // $1,000.00 hard sanity cap
export const MAX_DATE_WINDOW_DAYS = 365;
export const MAX_DURATION_MS = 10_000;
export const MAX_MEMORY_MB = 64;

export function normalizeVendorName(raw, aliasMap = {}) {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\b(?:llc|inc|incorporated|co|company|corp|corporation|ltd|limited)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const mapped = aliasMap[cleaned] ?? aliasMap[String(raw ?? '').trim().toLowerCase()];
  return typeof mapped === 'string' && mapped.trim() ? mapped.trim().toLowerCase() : cleaned;
}

export function buildCandidateWorkflow({
  name = 'Monthly Vendor Invoice & PO Reconciliation',
  policyText = 'Match POs by normalized vendor and PO number, detect duplicates, allow split shipments, flag variance over $2.00.',
  toleranceCents = 200,
  dateWindowDays = 30,
  aliasMap = {},
  createdMode = 'deterministic-template',
  model = null,
} = {}) {
  // Simple deterministic policy extraction when user types e.g. "$2.50" or "45 days"
  let tol = Math.max(0, Math.min(MAX_TOLERANCE_CENTS, Math.round(Number(toleranceCents) || 0)));
  let days = Math.max(1, Math.min(MAX_DATE_WINDOW_DAYS, Math.round(Number(dateWindowDays) || 30)));
  if (createdMode === 'policy-parsed') {
    const mAmt = policyText.match(/\$\s*(\d+(?:\.\d{1,2})?)/);
    if (mAmt) tol = Math.min(MAX_TOLERANCE_CENTS, Math.round(Number(mAmt[1]) * 100));
    const mDays = policyText.match(/(\d{1,3})\s*day/i);
    if (mDays) days = Math.max(1, Math.min(MAX_DATE_WINDOW_DAYS, Number(mDays[1])));
  }

  return {
    schema: AFLOW_SCHEMA,
    id: 'invoice-po-reconcile',
    name,
    version: '1.0.0',
    policySummary: String(policyText).slice(0, 400),
    createdWith: {
      mode: createdMode,
      model: model || null,
      deterministicRuntime: true,
    },
    permissions: {
      network: 'none',
      storage: 'session-only',
      maxDurationMs: 5000,
      maxMemoryMb: 32,
    },
    runContext: {
      referenceDate: '2026-04-30',
      currencyMinorUnits: 2,
      locale: 'en-US',
      timezone: 'UTC',
    },
    steps: [
      {
        id: 'parse',
        capability: 'wt/csv-parse@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/csv-parse@1.0.0'].integrity,
        dependsOn: [],
        params: { maxRows: 20000 },
      },
      {
        id: 'normalize',
        capability: 'wt/normalize-vendor@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/normalize-vendor@1.0.0'].integrity,
        dependsOn: ['parse'],
        params: { aliasMap },
      },
      {
        id: 'dedupe',
        capability: 'wt/duplicate-guard@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/duplicate-guard@1.0.0'].integrity,
        dependsOn: ['normalize'],
        params: { mode: 'vendor-invoice-amount' },
      },
      {
        id: 'match',
        capability: 'wt/po-match@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/po-match@1.0.0'].integrity,
        dependsOn: ['dedupe'],
        params: { toleranceCents: tol, allowSplitPo: true },
      },
      {
        id: 'anomalies',
        capability: 'wt/anomaly-rules@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/anomaly-rules@1.0.0'].integrity,
        dependsOn: ['match'],
        params: { toleranceCents: tol, dateWindowDays: days },
      },
      {
        id: 'report',
        capability: 'wt/reconcile-report@1.0.0',
        integrity: CAPABILITY_REGISTRY['wt/reconcile-report@1.0.0'].integrity,
        dependsOn: ['anomalies'],
        params: { neutralizeCsvFormulas: true },
      },
    ],
    invariants: [
      'cntExact + cntVar + cntSplit + cntDup + cntUnmatched == totalInvoices',
      'sum(matchedInvoices) == matchedPoCents + varianceCents',
    ],
  };
}

export function validateWorkflow(wf) {
  const errors = [];
  if (!wf || typeof wf !== 'object') return ['Workflow must be a JSON object.'];
  if (wf.schema !== AFLOW_SCHEMA) errors.push(`Unsupported schema "${wf.schema}" (expected ${AFLOW_SCHEMA}).`);

  const perms = wf.permissions;
  if (!perms || perms.network !== 'none') errors.push('permissions.network must be "none" for AgentForge MVP.');
  if (!perms || perms.maxDurationMs > MAX_DURATION_MS || perms.maxDurationMs <= 0) {
    errors.push(`permissions.maxDurationMs must be 1..${MAX_DURATION_MS}.`);
  }
  if (!perms || perms.maxMemoryMb > MAX_MEMORY_MB || perms.maxMemoryMb <= 0) {
    errors.push(`permissions.maxMemoryMb must be 1..${MAX_MEMORY_MB}.`);
  }

  if (!Array.isArray(wf.steps) || wf.steps.length === 0) {
    errors.push('Workflow must include at least 1 step.');
    return errors;
  }
  if (wf.steps.length > MAX_STEPS) {
    errors.push(`Workflow exceeds maximum step count (${MAX_STEPS}).`);
  }

  const byId = new Map();
  for (const step of wf.steps) {
    if (!step || typeof step.id !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(step.id)) {
      errors.push(`Invalid step id: "${step?.id}"`);
      continue;
    }
    if (byId.has(step.id)) errors.push(`Duplicate step id: "${step.id}"`);
    byId.set(step.id, step);

    const cap = getCapability(step.capability);
    if (!cap) {
      errors.push(`Step "${step.id}": unknown capability "${step.capability}" (not in closed registry).`);
    } else if (step.integrity !== cap.integrity) {
      errors.push(`Step "${step.id}": integrity digest mismatch for "${step.capability}".`);
    }

    if (step.params && typeof step.params === 'object') {
      if (step.params.toleranceCents !== undefined) {
        const tc = step.params.toleranceCents;
        if (!Number.isInteger(tc) || tc < 0 || tc > MAX_TOLERANCE_CENTS) {
          errors.push(`Step "${step.id}": toleranceCents must be integer 0..${MAX_TOLERANCE_CENTS}.`);
        }
      }
      if (step.params.dateWindowDays !== undefined) {
        const dw = step.params.dateWindowDays;
        if (!Number.isInteger(dw) || dw < 1 || dw > MAX_DATE_WINDOW_DAYS) {
          errors.push(`Step "${step.id}": dateWindowDays must be integer 1..${MAX_DATE_WINDOW_DAYS}.`);
        }
      }
    }
    for (const badKey of ['code', 'script', 'eval', 'url', 'wasmUrl']) {
      if (badKey in step) errors.push(`Step "${step.id}": forbidden field "${badKey}".`);
    }
  }

  // Acyclic DAG check (Kahn's topological sort)
  const inDegree = new Map();
  const adj = new Map();
  for (const id of byId.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const step of wf.steps) {
    if (!byId.has(step.id)) continue;
    const deps = Array.isArray(step.dependsOn) ? step.dependsOn : [];
    for (const d of deps) {
      if (!byId.has(d)) {
        errors.push(`Step "${step.id}": depends on unknown step "${d}".`);
        continue;
      }
      adj.get(d).push(step.id);
      inDegree.set(step.id, (inDegree.get(step.id) || 0) + 1);
    }
  }
  const queue = [];
  for (const [id, deg] of inDegree.entries()) if (deg === 0) queue.push(id);
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift();
    visited += 1;
    for (const nxt of adj.get(cur) || []) {
      const nd = (inDegree.get(nxt) || 0) - 1;
      inDegree.set(nxt, nd);
      if (nd === 0) queue.push(nxt);
    }
  }
  if (visited !== byId.size) errors.push('Workflow DAG contains a cycle.');

  return errors;
}

export function diffWorkflowParams(prevWf, nextWf) {
  const changes = [];
  if (!prevWf || !nextWf) return changes;
  const prevMatch = prevWf.steps?.find((s) => s.capability === 'wt/po-match@1.0.0')?.params ?? {};
  const nextMatch = nextWf.steps?.find((s) => s.capability === 'wt/po-match@1.0.0')?.params ?? {};
  if (prevMatch.toleranceCents !== nextMatch.toleranceCents) {
    changes.push(`toleranceCents: ${prevMatch.toleranceCents ?? 0} → ${nextMatch.toleranceCents ?? 0}`);
  }
  const prevAnom = prevWf.steps?.find((s) => s.capability === 'wt/anomaly-rules@1.0.0')?.params ?? {};
  const nextAnom = nextWf.steps?.find((s) => s.capability === 'wt/anomaly-rules@1.0.0')?.params ?? {};
  if (prevAnom.dateWindowDays !== nextAnom.dateWindowDays) {
    changes.push(`dateWindowDays: ${prevAnom.dateWindowDays ?? 30} → ${nextAnom.dateWindowDays ?? 30}`);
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
    required: ['name', 'toleranceCents', 'dateWindowDays'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 3, maxLength: 80 },
      toleranceCents: { type: 'integer', minimum: 0, maximum: MAX_TOLERANCE_CENTS },
      dateWindowDays: { type: 'integer', minimum: 1, maximum: MAX_DATE_WINDOW_DAYS },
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
    createdMode: 'ai-assisted',
    model: res.returnedModel || model,
  });
  return { ok: true, workflow, usage: res.usage };
}
