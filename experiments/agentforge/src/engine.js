/**
 * Fixed 4-stage reconciliation pipeline executor (`parse -> normalize -> reconcile -> report`).
 * Shared by the isolated Web Worker and Node.js regression tests.
 * Uses exact string interning (Map) for poId, vendorId, and invKeyId — zero hash collisions.
 */
import { parseCsv, parseIsoDateToEpochDay, parseMoneyToCents } from './csv.js';
import { reconcileJs, runReconcileWasm } from './js-reconcile-core.js';
import { buildReconciliationReport } from './report.js';
import { normalizeVendorName } from './vendor.js';
import { getStageParams, validateWorkflow } from './workflow.js';

function requireColumns(headers, required, label) {
  const missing = required.filter((c) => !headers.includes(c));
  if (missing.length > 0) throw new Error(`${label} CSV missing required column(s): ${missing.join(', ')}`);
}

function createInterner(startId = 1) {
  const map = new Map();
  let next = startId;
  return {
    intern(key) {
      let id = map.get(key);
      if (id === undefined) {
        id = next++;
        map.set(key, id);
      }
      return id;
    },
    lookup(key) {
      return map.get(key);
    },
  };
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

  // Extract and enforce every parameter from all 4 validated stages
  const parseParams = getStageParams(workflow, 'parse');
  const normParams = getStageParams(workflow, 'normalize');
  const reconcileParams = getStageParams(workflow, 'reconcile');
  const reportParams = getStageParams(workflow, 'report');

  const maxRows = parseParams.maxRows;
  const aliasMap = normParams.aliasMap;
  const toleranceCents = reconcileParams.toleranceCents;
  const dateWindowDays = reconcileParams.dateWindowDays;
  const allowSplitPo = reconcileParams.allowSplitPo;
  const neutralizeCsvFormulas = reportParams.neutralizeCsvFormulas;
  const maxMemoryMb = workflow.permissions.maxMemoryMb;

  // Stage 1: parse
  const poParsed = parseCsv(posCsv, { maxRows });
  const invParsed = parseCsv(invoicesCsv, { maxRows });
  requireColumns(poParsed.headers, ['po_number', 'vendor', 'amount'], 'Purchase Orders');
  requireColumns(invParsed.headers, ['invoice_number', 'vendor', 'po_number', 'amount'], 'Invoices');

  // Stage 2: normalize & exact collision-free string interning
  const poInterner = createInterner(1);
  const vendorInterner = createInterner(1);
  const invKeyInterner = createInterner(1);
  const seenPoPairs = new Set();

  const poRecords = poParsed.records.map((r, idx) => {
    const poNum = String(r.po_number).trim();
    if (!poNum) throw new Error(`Purchase Orders row ${idx + 2}: missing po_number.`);
    const vendorNorm = normalizeVendorName(r.vendor, aliasMap);
    if (!vendorNorm) throw new Error(`Purchase Orders row ${idx + 2}: missing vendor.`);
    const amountCents = parseMoneyToCents(r.amount);
    if (amountCents < 0) {
      throw new Error(`Purchase Orders row ${idx + 2}: negative PO amount is not supported (${r.amount}).`);
    }
    const pairKey = `${poNum}\0${vendorNorm}`;
    if (seenPoPairs.has(pairKey)) {
      throw new Error(`Purchase Orders row ${idx + 2}: duplicate PO "${poNum}" for vendor "${vendorNorm}".`);
    }
    seenPoPairs.add(pairKey);

    return {
      poNumber: poNum,
      poId: poInterner.intern(poNum),
      vendor: r.vendor,
      vendorNorm,
      vendorId: vendorInterner.intern(vendorNorm),
      amountCents,
      poDate: String(r.po_date || '').trim(),
      poDateDay: parseIsoDateToEpochDay(r.po_date),
    };
  });

  // Sort invoices canonically by (invoice_number, vendor_normalized, amount_cents) for deterministic replay
  const invRecords = invParsed.records
    .map((r, idx) => {
      const invNum = String(r.invoice_number).trim();
      if (!invNum) throw new Error(`Invoices row ${idx + 2}: missing invoice_number.`);
      const poNum = String(r.po_number || '').trim();
      const vendorNorm = normalizeVendorName(r.vendor, aliasMap);
      const amountCents = parseMoneyToCents(r.amount);
      const mappedPoId = poNum ? poInterner.lookup(poNum) : undefined;
      return {
        invId: idx + 1,
        invoiceNumber: invNum,
        invKeyId: invKeyInterner.intern(invNum.toLowerCase()),
        vendor: r.vendor,
        vendorNorm,
        vendorId: vendorInterner.intern(vendorNorm),
        poNumber: poNum,
        poId: mappedPoId !== undefined ? mappedPoId : -1,
        amountCents,
        invoiceDate: String(r.invoice_date || '').trim(),
        invDateDay: parseIsoDateToEpochDay(r.invoice_date),
        memo: r.memo || '',
      };
    })
    .sort(
      (a, b) =>
        a.invoiceNumber.localeCompare(b.invoiceNumber) ||
        a.vendorNorm.localeCompare(b.vendorNorm) ||
        a.amountCents - b.amountCents,
    );

  // Stage 3: reconcile (exact i64 WASM kernel or BigInt JS parity fallback)
  const opts = { toleranceCents, dateWindowDays, allowSplitPo, maxMemoryMb };
  const t0 = performance.now();
  let coreRes;
  let actualEngine = engine;
  if (engine === 'wasm' && wasmInstance) {
    coreRes = runReconcileWasm(wasmInstance, poRecords, invRecords, opts);
  } else {
    actualEngine = 'js-fallback';
    coreRes = reconcileJs(poRecords, invRecords, opts);
  }
  const computeMs = performance.now() - t0;

  // Stage 4: report & independent 4-invariant verification
  const report = await buildReconciliationReport({
    workflowId: workflow.id,
    toleranceCents,
    dateWindowDays,
    allowSplitPo,
    poRecords,
    invRecords,
    statuses: coreRes.statuses,
    poRemainingCents: coreRes.poRemainingCents,
    summary: coreRes.summary,
    neutralizeCsvFormulas,
  });

  return {
    engine: actualEngine,
    computeMs,
    linearMemoryBytes: coreRes.linearMemoryBytes ?? null,
    summary: coreRes.summary,
    ...report,
    executionEgressBytes: 0,
    aiCostMicros: 0,
  };
}
