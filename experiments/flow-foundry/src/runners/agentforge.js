/**
 * Narrow Flow Foundry adapters reusing AgentForge (WT-001) implementations:
 * - normalize approved records using AgentForge normalizeVendorName + CSV helpers
 * - reconcile through a supervised adapter worker importing AgentForge executeWorkflow + WASM core
 * - exception report summarization using AgentForge row shape/CSV neutralization
 */
import { normalizeVendorName } from '../../../agentforge/src/vendor.js';
import { toSafeCsv, parseMoneyToCents, formatCents, parseIsoDateToEpochDay } from '../../../agentforge/src/csv.js';
import { createWorkerSupervisor } from '/assets/lib/workbench-kit/index.js';
import { FlowRunError } from '../engine.js';

const RECONCILE_WORKER_URL = '/experiments/flow-foundry/src/workers/reconcile-worker.js';
const WASM_BYTES = 895;

function getField(rec, key) {
  const v = rec?.fields?.[key];
  return v === null || v === undefined ? '' : String(v).trim();
}

function csvCellRaw(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function unsafeCsv(headers, rows) {
  return `${headers.join(',')}\n${rows.map((r) => headers.map((h) => csvCellRaw(r[h] ?? '')).join(',')).join('\n')}\n`;
}

export async function runNormalizeRecords(ctx) {
  const records = ctx.inputs.records;
  if (!Array.isArray(records) || records.length === 0) throw new FlowRunError('Normalize received no approved records.', 'INVALID_INPUT', ctx.node.id);
  const aliasMap = ctx.params.aliasMap || {};
  const invoices = [];
  const purchaseOrders = [];
  let aliased = 0;
  const failures = [];
  records.forEach((rec, index) => {
    const id = rec.id || `record-${index + 1}`;
    const category = rec.category;
    const vendorRaw = getField(rec, 'vendor');
    const vendorNorm = normalizeVendorName(vendorRaw, aliasMap);
    if (vendorRaw && vendorNorm !== vendorRaw.toLowerCase()) aliased += 1;
    const amountRaw = getField(rec, 'total');
    let amountCents;
    try {
      amountCents = parseMoneyToCents(amountRaw);
      if (amountCents < 0) throw new Error('negative amounts are not supported');
    } catch (err) {
      failures.push(`record ${id}: invalid total (${err instanceof Error ? err.message : String(err)})`);
      return;
    }
    let dateIso;
    try {
      parseIsoDateToEpochDay(getField(rec, 'document_date'));
      dateIso = getField(rec, 'document_date');
    } catch (err) {
      failures.push(`record ${id}: invalid document_date (${err instanceof Error ? err.message : String(err)})`);
      return;
    }
    if (!vendorRaw || !vendorNorm) {
      failures.push(`record ${id}: missing vendor`);
      return;
    }
    const amount = formatCents(amountCents);
    if (category === 'purchase_order') {
      const po = getField(rec, 'po_number');
      if (!po) { failures.push(`record ${id}: purchase order missing po_number`); return; }
      purchaseOrders.push({ po_number: po, vendor: vendorRaw, amount, po_date: dateIso });
    } else if (category === 'invoice') {
      const inv = getField(rec, 'invoice_number');
      if (!inv) { failures.push(`record ${id}: invoice missing invoice_number`); return; }
      invoices.push({ invoice_number: inv, vendor: vendorRaw, po_number: getField(rec, 'po_number'), amount, invoice_date: dateIso, memo: `flow-foundry:${id}` });
    } else {
      failures.push(`record ${id}: unsupported category "${category}"`);
    }
  });
  if (failures.length) {
    throw new FlowRunError(`Approved records could not be normalized: ${failures.slice(0, 4).join('; ')}${failures.length > 4 ? ` (+${failures.length - 4} more)` : ''}`, 'NORMALIZE_FAILED', ctx.node.id);
  }
  if (invoices.length === 0) throw new FlowRunError('No approved invoice records found; reconciliation requires at least one invoice.', 'NORMALIZE_EMPTY', ctx.node.id);
  if (purchaseOrders.length === 0) throw new FlowRunError('No approved purchase order records found; reconciliation requires at least one PO.', 'NORMALIZE_EMPTY', ctx.node.id);
  const invoicesCsv = toSafeCsv(['invoice_number', 'vendor', 'po_number', 'amount', 'invoice_date', 'memo'], invoices);
  const purchaseOrdersCsv = toSafeCsv(['po_number', 'vendor', 'amount', 'po_date'], purchaseOrders);
  const normalized = {
    schema: 'wasmtastic.flow-normalized/v0.1',
    invoices,
    purchaseOrders,
    counts: { invoices: invoices.length, purchaseOrders: purchaseOrders.length },
    aliasesApplied: aliased,
  };
  return {
    outputs: {
      'invoices-csv': invoicesCsv,
      'purchase-orders-csv': purchaseOrdersCsv,
      normalized,
    },
    telemetry: {
      invoices: invoices.length,
      purchaseOrders: purchaseOrders.length,
      aliasesApplied: aliased,
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

export async function runReconcile(ctx) {
  const invoicesCsv = ctx.inputs['invoices-csv'];
  const posCsv = ctx.inputs['purchase-orders-csv'];
  if (typeof invoicesCsv !== 'string' || typeof posCsv !== 'string') throw new FlowRunError('Reconcile requires invoices-csv and purchase-orders-csv text artifacts.', 'INVALID_INPUT', ctx.node.id);
  const supervisor = createWorkerSupervisor({ url: RECONCILE_WORKER_URL, workerOptions: { type: 'module' }, name: 'agentforge-reconcile-adapter' });
  const onAbort = () => supervisor.terminate('Workflow cancelled or timed out.');
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();
  try {
    const resp = await supervisor.request(
      {
        type: 'execute',
        invoicesCsv,
        posCsv,
        params: {
          toleranceCents: ctx.params.toleranceCents,
          dateWindowDays: ctx.params.dateWindowDays,
          allowSplitPo: ctx.params.allowSplitPo,
          neutralizeCsvFormulas: ctx.params.neutralizeCsvFormulas,
          maxRows: ctx.params.maxRows,
        },
      },
      { timeoutMs: ctx.capability.limits.maxDurationMs || 15000 },
    );
    const r = resp.result;
    if (!r.wasmSha256Verified) throw new FlowRunError('AgentForge WASM integrity was not verified.', 'INTEGRITY_FAILED', ctx.node.id);
    if (!r.invariants?.allPassed) throw new FlowRunError(`AgentForge independent invariants failed: ${r.invariants?.note || 'unknown'}`, 'INVARIANT_FAILED', ctx.node.id);
    const report = {
      rows: r.rows,
      exceptions: r.exceptions,
      exceptionsCsv: r.exceptionsCsv,
      checksumSha256: r.checksumSha256,
      invariants: r.invariants,
      summary: r.summary,
      engine: r.engine,
      linearMemoryBytes: r.linearMemoryBytes ?? null,
      wasmSha256: r.wasmSha256,
      wasmBytes: r.wasmBytes,
      toleranceCents: ctx.params.toleranceCents,
      dateWindowDays: ctx.params.dateWindowDays,
      allowSplitPo: ctx.params.allowSplitPo,
    };
    return {
      outputs: {
        report,
        exceptions: r.exceptions,
        'exceptions-csv': r.exceptionsCsv,
      },
      telemetry: {
        agentforgeEngine: r.engine,
        wasmVerified: true,
        wasmSha256: r.wasmSha256,
        wasmBytes: r.wasmBytes,
        wasmInitMs: Number(r.wasmInitMs.toFixed(2)),
        computeMs: Number(r.computeMs.toFixed(2)),
        workerTotalMs: Number(r.workerTotalMs.toFixed(2)),
        linearMemoryBytes: r.linearMemoryBytes ?? null,
        invariantsPassed: true,
        checksumSha256: r.checksumSha256,
        summary: r.summary,
        dataEgressBytes: 0,
        assetDownloads: [{ source: 'same-origin', kind: 'wasm', path: '/experiments/agentforge/wasm/reconcile_core.wasm', bytes: r.wasmBytes || WASM_BYTES, verified: true, note: 'AgentForge i64 reconcile core SHA-256 verified before instantiation' }],
      },
    };
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    supervisor.dispose();
  }
}

export async function runExceptionReport(ctx) {
  const exceptions = ctx.inputs.exceptions;
  if (!Array.isArray(exceptions)) throw new FlowRunError('Exception report requires an exception-list artifact.', 'INVALID_INPUT', ctx.node.id);
  const headers = ['invoice_number', 'vendor', 'po_number', 'amount', 'status', 'invoice_date', 'memo'];
  const csv = ctx.params.neutralizeCsvFormulas ? toSafeCsv(headers, exceptions) : unsafeCsv(headers, exceptions);
  const byStatus = {};
  let totalCents = 0;
  for (const row of exceptions) {
    const key = row.status || 'UNKNOWN';
    byStatus[key] = (byStatus[key] || 0) + 1;
    totalCents += Number(row.amount_cents || 0);
  }
  const report = {
    schema: 'wasmtastic.flow-exception-report/v0.1',
    count: exceptions.length,
    totalExceptionCents: totalCents,
    ...(ctx.params.includeSummary ? { byStatus } : {}),
    rows: exceptions,
    csv,
  };
  return {
    outputs: { report },
    telemetry: {
      exceptions: exceptions.length,
      totalExceptionCents: totalCents,
      byStatus,
      csvNeutralized: Boolean(ctx.params.neutralizeCsvFormulas),
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

export const AGENTFORGE_RUNNERS = {
  'wt/agentforge.normalize-records@1.0.0': runNormalizeRecords,
  'wt/agentforge.reconcile@1.0.0': runReconcile,
  'wt/agentforge.exception-report@1.0.0': runExceptionReport,
};
