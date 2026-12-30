/**
 * Independent reconciliation invariant verifier, canonical SHA-256 report checksum,
 * and neutralized exceptions CSV builder.
 * Artifact hashed directly by wt/reconcile-report@1.0.0.
 */
import { formatCents, toSafeCsv } from './csv.js';
import { STATUS_LABELS } from './js-reconcile-core.js';

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildReconciliationReport({
  workflowId,
  toleranceCents,
  dateWindowDays,
  allowSplitPo,
  poRecords,
  invRecords,
  statuses,
  poRemainingCents,
  summary,
  neutralizeCsvFormulas = true,
}) {
  const rows = invRecords.map((inv, idx) => {
    const code = statuses[idx];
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

  // Independent re-aggregation from output rows (never blindly trusts kernel summary)
  let indExact = 0;
  let indVarOk = 0;
  let indVarFlag = 0;
  let indSplit = 0;
  let indDup = 0;
  let indUnmatched = 0;
  let indDateFlag = 0;
  let indTotalInv = 0n;
  let indMatchedInv = 0n;
  let indDupInv = 0n;
  let indUnmatchedInv = 0n;
  let indDateFlagInv = 0n;

  for (const r of rows) {
    const amt = BigInt(r.amount_cents);
    indTotalInv += amt;
    switch (r.status_code) {
      case 0: indExact += 1; indMatchedInv += amt; break;
      case 1: indVarOk += 1; indMatchedInv += amt; break;
      case 2: indSplit += 1; indMatchedInv += amt; break;
      case 3: indDup += 1; indDupInv += amt; break;
      case 4: indUnmatched += 1; indUnmatchedInv += amt; break;
      case 5: indVarFlag += 1; indMatchedInv += amt; break;
      case 6: indDateFlag += 1; indDateFlagInv += amt; break;
      default: break;
    }
  }

  let totalPoCentsBig = 0n;
  let poBoundsOk = true;
  for (let j = 0; j < poRecords.length; j += 1) {
    const amt = BigInt(poRecords[j].amountCents);
    const rem = BigInt(poRemainingCents[j]);
    totalPoCentsBig += amt;
    if (rem < 0n || rem > amt) poBoundsOk = false;
  }

  const sTotalInv = BigInt(summary.totalInvoiceCents);
  const sMatchedPo = BigInt(summary.matchedPoCents);
  const sVariance = BigInt(summary.varianceCents);
  const sMatchedInv = BigInt(summary.matchedInvoiceCents);
  const sDupInv = BigInt(summary.dupInvoiceCents);
  const sUnmatchedInv = BigInt(summary.unmatchedInvoiceCents);
  const sDateFlagInv = BigInt(summary.dateFlagInvoiceCents);

  // Invariant 1: row conservation & independent count parity
  const indProcessed = indExact + indVarOk + indVarFlag + indSplit + indDup + indUnmatched + indDateFlag;
  const rowConservationOk =
    indProcessed === invRecords.length &&
    summary.processed === invRecords.length &&
    indExact === summary.cntExact &&
    indVarOk === summary.cntVarOk &&
    indVarFlag === summary.cntVarFlag &&
    indSplit === summary.cntSplit &&
    indDup === summary.cntDup &&
    indUnmatched === summary.cntUnmatched &&
    indDateFlag === summary.cntDateFlag;

  // Invariant 2: monetary conservation across all invoice buckets
  const monetaryConservationOk =
    sTotalInv === indTotalInv &&
    sMatchedInv === indMatchedInv &&
    sDupInv === indDupInv &&
    sUnmatchedInv === indUnmatchedInv &&
    sDateFlagInv === indDateFlagInv &&
    sTotalInv === sMatchedInv + sDupInv + sUnmatchedInv + sDateFlagInv;

  // Invariant 3: fundamental balance equation for matched invoices
  const balanceEquationOk = sMatchedInv === sMatchedPo + sVariance;

  // Invariant 4: PO remaining bounds and matched PO ceiling
  const poBoundsAndCeilingOk = poBoundsOk && sMatchedPo >= 0n && sMatchedPo <= totalPoCentsBig;

  const allPassed =
    rowConservationOk && monetaryConservationOk && balanceEquationOk && poBoundsAndCeilingOk;

  const exceptions = rows.filter((r) => r.status_code !== 0);
  const csvHeaders = ['invoice_number', 'vendor', 'po_number', 'amount', 'status', 'invoice_date', 'memo'];
  const exceptionsCsv = neutralizeCsvFormulas
    ? toSafeCsv(csvHeaders, exceptions)
    : `${csvHeaders.join(',')}\n${exceptions.map((r) => csvHeaders.map((h) => JSON.stringify(String(r[h] ?? ''))).join(',')).join('\n')}\n`;

  const canonicalPayload = JSON.stringify({
    workflowId,
    toleranceCents,
    dateWindowDays,
    allowSplitPo,
    summary,
    rows: rows.map((r) => [r.invoice_number, r.vendor_normalized, r.po_number, r.amount_cents, r.status_code]),
  });
  const checksumSha256 = await sha256Hex(canonicalPayload);

  const checksPassed = [rowConservationOk, monetaryConservationOk, balanceEquationOk, poBoundsAndCeilingOk].filter(Boolean).length;

  return {
    rows,
    exceptions,
    exceptionsCsv,
    checksumSha256,
    invariants: {
      allPassed,
      checksPassed,
      checksTotal: 4,
      rowConservationOk,
      monetaryConservationOk,
      balanceEquationOk,
      poBoundsOk: poBoundsAndCeilingOk,
      exactIntegerCents: true,
      note: allPassed
        ? `4/4 invariants verified (${indProcessed}/${invRecords.length} rows, exact balance ${formatCents(summary.matchedInvoiceCents)} = ${formatCents(summary.matchedPoCents)} + ${formatCents(summary.varianceCents)})`
        : `INVARIANT FAILURE (${checksPassed}/4): rows=${rowConservationOk} monetary=${monetaryConservationOk} balance=${balanceEquationOk} poBounds=${poBoundsAndCeilingOk}`,
    },
  };
}
