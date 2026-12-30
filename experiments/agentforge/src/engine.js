/**
 * Shared pure reconciliation engine invoked inside the Web Worker (browser)
 * and Node.js unit tests. Verifies invariants and computes deterministic SHA-256 checksum.
 */
import { formatCents, parseCsv, parseMoneyToCents, toSafeCsv } from './csv.js';
import { STATUS_LABELS, fnv1a32, reconcileJs, runReconcileWasm } from './js-reconcile-core.js';
import { normalizeVendorName, validateWorkflow } from './workflow.js';

function requireColumns(headers, required, label) {
  const missing = required.filter((c) => !headers.includes(c));
  if (missing.length > 0) throw new Error(`${label} CSV missing required column(s): ${missing.join(', ')}`);
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function executeWorkflow({
  workflow,
  posCsv,
  invoicesCsv,
  engine = 'wasm',
  wasmInstance = null,
}) {
  const wfErrors = validateWorkflow(workflow);
  if (wfErrors.length > 0) throw new Error(`Workflow validation failed: ${wfErrors.join(' ')}`);

  const matchParams = workflow.steps.find((s) => s.capability === 'wt/po-match@1.0.0')?.params ?? {};
  const normParams = workflow.steps.find((s) => s.capability === 'wt/normalize-vendor@1.0.0')?.params ?? {};
  const toleranceCents = matchParams.toleranceCents ?? 0;
  const aliasMap = normParams.aliasMap ?? {};

  const poParsed = parseCsv(posCsv);
  const invParsed = parseCsv(invoicesCsv);
  requireColumns(poParsed.headers, ['po_number', 'vendor', 'amount'], 'Purchase Orders');
  requireColumns(invParsed.headers, ['invoice_number', 'vendor', 'po_number', 'amount'], 'Invoices');

  // Map PO strings to integer IDs & normalized vendor hashes (deterministic ordering)
  const poIdByNum = new Map();
  let nextPoId = 1;
  const poRecords = poParsed.records.map((r) => {
    const poNum = String(r.po_number).trim();
    if (!poIdByNum.has(poNum)) poIdByNum.set(poNum, nextPoId++);
    const vendorNorm = normalizeVendorName(r.vendor, aliasMap);
    return {
      poNumber: poNum,
      poId: poIdByNum.get(poNum),
      vendor: r.vendor,
      vendorNorm,
      vendorHash: fnv1a32(vendorNorm),
      amountCents: parseMoneyToCents(r.amount),
      poDate: r.po_date || '',
    };
  });

  // Sort invoices canonically by (invoice_number, vendor, amount) for deterministic replay
  const invRecords = invParsed.records
    .map((r, idx) => {
      const poNum = String(r.po_number || '').trim();
      const vendorNorm = normalizeVendorName(r.vendor, aliasMap);
      const amountCents = parseMoneyToCents(r.amount);
      return {
        invId: idx + 1,
        invoiceNumber: String(r.invoice_number).trim(),
        vendor: r.vendor,
        vendorNorm,
        vendorHash: fnv1a32(vendorNorm),
        poNumber: poNum,
        poId: poNum && poIdByNum.has(poNum) ? poIdByNum.get(poNum) : -1,
        amountCents,
        keyHash: fnv1a32(`${r.invoice_number}`.trim().toLowerCase()),
        invoiceDate: r.invoice_date || '',
        memo: r.memo || '',
      };
    })
    .sort((a, b) =>
      a.invoiceNumber.localeCompare(b.invoiceNumber) ||
      a.vendorNorm.localeCompare(b.vendorNorm) ||
      a.amountCents - b.amountCents,
    );

  const t0 = performance.now();
  let coreRes;
  let actualEngine = engine;
  if (engine === 'wasm' && wasmInstance) {
    coreRes = runReconcileWasm(wasmInstance, poRecords, invRecords, toleranceCents);
  } else {
    actualEngine = 'js-fallback';
    coreRes = reconcileJs(poRecords, invRecords, toleranceCents);
  }
  const computeMs = performance.now() - t0;

  // Build rows & verify invariants
  const rows = invRecords.map((inv, idx) => {
    const code = coreRes.statuses[idx];
    return {
      invoice_number: inv.invoiceNumber,
      vendor: inv.vendor,
      vendor_normalized: inv.vendorNorm,
      po_number: inv.poNumber || '—',
      amount_cents: inv.amountCents,
      amount: formatCents(inv.amountCents),
      status_code: code,
      status: STATUS_LABELS[code] || 'UNKNOWN',
      invoice_date: inv.invoiceDate,
      memo: inv.memo,
    };
  });

  const s = coreRes.summary;
  const countInvariantOk = s.processed === invRecords.length;
  const exceptions = rows.filter((r) => r.status_code !== 0);
  const exceptionsCsv = toSafeCsv(
    ['invoice_number', 'vendor', 'po_number', 'amount', 'status', 'invoice_date', 'memo'],
    exceptions,
  );

  // Deterministic digest over canonical output JSON
  const canonicalPayload = JSON.stringify({
    workflowId: workflow.id,
    toleranceCents,
    summary: s,
    rows: rows.map((r) => [r.invoice_number, r.vendor_normalized, r.po_number, r.amount_cents, r.status_code]),
  });
  const checksumSha256 = await sha256Hex(canonicalPayload);

  return {
    engine: actualEngine,
    computeMs,
    linearMemoryBytes: coreRes.linearMemoryBytes ?? null,
    summary: s,
    rows,
    exceptions,
    exceptionsCsv,
    invariants: {
      rowConservationOk: countInvariantOk,
      exactIntegerCents: true,
      note: countInvariantOk
        ? `${s.processed} / ${invRecords.length} invoices accounted for (zero silent drops)`
        : `MISMATCH: processed ${s.processed} != ${invRecords.length}`,
    },
    checksumSha256,
    executionEgressBytes: 0,
    aiCostMicros: 0,
  };
}
