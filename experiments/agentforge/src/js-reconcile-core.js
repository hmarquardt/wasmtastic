/**
 * Pure-JavaScript BigInt-exact parity equivalent of reconcile_core.wat.
 * Uses exact caller-interned integer IDs (vendorId, poId, invKeyId) — zero hashing,
 * zero collision risk, and full 64-bit integer monetary precision.
 * Artifact hashed directly by wt/reconcile-core@1.0.0.
 */

export const STATUS_LABELS = Object.freeze({
  0: 'MATCHED',
  1: 'VARIANCE_OK',
  2: 'SPLIT_PO',
  3: 'DUPLICATE',
  4: 'UNMATCHED',
  5: 'VARIANCE_FLAG',
  6: 'DATE_OUT_OF_WINDOW',
});

const DATE_MISSING = -2147483648;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIG = BigInt(-Number.MAX_SAFE_INTEGER);

function safeBigToNumber(v, label) {
  if (v > MAX_SAFE_BIG || v < MIN_SAFE_BIG) {
    throw new Error(`Aggregate currency overflow in ${label}: ${v.toString()} cents exceeds JS safe integer.`);
  }
  return Number(v);
}

export function reconcileJs(
  pos,
  invoices,
  { toleranceCents = 0, dateWindowDays = 30, allowSplitPo = true } = {},
) {
  const tolBig = BigInt(toleranceCents);
  const splitEnabled = Boolean(allowSplitPo);
  const windowDays = Math.trunc(Number(dateWindowDays) || 30);

  const poRemaining = pos.map((p) => BigInt(p.amountCents));
  const poOriginal = pos.map((p) => BigInt(p.amountCents));
  const poIndex = new Map();
  // Keep first occurrence index for deterministic parity with linear WASM scan
  for (let j = 0; j < pos.length; j += 1) {
    const key = `${pos[j].poId}|${pos[j].vendorId}`;
    if (!poIndex.has(key)) poIndex.set(key, j);
  }

  let totalInvoiceCents = 0n;
  let matchedPoCents = 0n;
  let varianceCents = 0n;
  let matchedInvoiceCents = 0n;
  let dupInvoiceCents = 0n;
  let unmatchedInvoiceCents = 0n;
  let dateFlagInvoiceCents = 0n;

  let cntExact = 0;
  let cntVarOk = 0;
  let cntVarFlag = 0;
  let cntSplit = 0;
  let cntDup = 0;
  let cntUnmatched = 0;
  let cntDateFlag = 0;

  const seenDup = new Set();
  const statuses = new Int32Array(invoices.length);

  for (let i = 0; i < invoices.length; i += 1) {
    const inv = invoices[i];
    const amt = BigInt(inv.amountCents);
    totalInvoiceCents += amt;

    const dupKey = `${inv.invKeyId}|${inv.vendorId}|${amt}`;
    if (seenDup.has(dupKey)) {
      statuses[i] = 3;
      cntDup += 1;
      dupInvoiceCents += amt;
      continue;
    }
    seenDup.add(dupKey);

    const foundIdx = inv.poId >= 0 ? poIndex.get(`${inv.poId}|${inv.vendorId}`) : undefined;
    if (foundIdx === undefined) {
      statuses[i] = 4;
      cntUnmatched += 1;
      unmatchedInvoiceCents += amt;
      continue;
    }

    const poDateDay = pos[foundIdx].poDateDay ?? DATE_MISSING;
    const invDateDay = inv.invDateDay ?? DATE_MISSING;
    if (poDateDay !== DATE_MISSING && invDateDay !== DATE_MISSING) {
      const dayDelta = invDateDay - poDateDay;
      if (dayDelta < 0 || dayDelta > windowDays) {
        statuses[i] = 6;
        cntDateFlag += 1;
        dateFlagInvoiceCents += amt;
        continue;
      }
    }

    const rem = poRemaining[foundIdx];
    const orig = poOriginal[foundIdx];
    const diff = amt - rem;
    const absDiff = diff < 0n ? -diff : diff;

    if (diff === 0n) {
      if (rem === orig) {
        statuses[i] = 0;
        cntExact += 1;
      } else if (splitEnabled && rem > 0n) {
        statuses[i] = 2;
        cntSplit += 1;
      } else {
        statuses[i] = 1;
        cntVarOk += 1;
      }
      matchedPoCents += amt;
      matchedInvoiceCents += amt;
      poRemaining[foundIdx] = 0n;
    } else if (splitEnabled && rem > amt && amt > 0n) {
      statuses[i] = 2;
      poRemaining[foundIdx] = rem - amt;
      matchedPoCents += amt;
      matchedInvoiceCents += amt;
      cntSplit += 1;
    } else {
      if (absDiff <= tolBig) {
        statuses[i] = 1;
        cntVarOk += 1;
      } else {
        statuses[i] = 5;
        cntVarFlag += 1;
      }
      matchedPoCents += rem;
      varianceCents += diff;
      matchedInvoiceCents += amt;
      poRemaining[foundIdx] = 0n;
    }
  }

  const processed = cntExact + cntVarOk + cntVarFlag + cntSplit + cntDup + cntUnmatched + cntDateFlag;
  return {
    statuses,
    poRemainingCents: poRemaining.map((v) => safeBigToNumber(v, 'poRemainingCents')),
    summary: {
      totalInvoiceCents: safeBigToNumber(totalInvoiceCents, 'totalInvoiceCents'),
      matchedPoCents: safeBigToNumber(matchedPoCents, 'matchedPoCents'),
      varianceCents: safeBigToNumber(varianceCents, 'varianceCents'),
      matchedInvoiceCents: safeBigToNumber(matchedInvoiceCents, 'matchedInvoiceCents'),
      dupInvoiceCents: safeBigToNumber(dupInvoiceCents, 'dupInvoiceCents'),
      unmatchedInvoiceCents: safeBigToNumber(unmatchedInvoiceCents, 'unmatchedInvoiceCents'),
      dateFlagInvoiceCents: safeBigToNumber(dateFlagInvoiceCents, 'dateFlagInvoiceCents'),
      cntExact,
      cntVarOk,
      cntVarFlag,
      cntSplit,
      cntDup,
      cntUnmatched,
      cntDateFlag,
      processed,
    },
  };
}

export function runReconcileWasm(
  wasmInstance,
  pos,
  invoices,
  { toleranceCents = 0, dateWindowDays = 30, allowSplitPo = true, maxMemoryMb = 32 } = {},
) {
  const poBytes = pos.length * 32;
  const invBytes = invoices.length * 32;
  const outBytes = 88;
  const poPtr = 0;
  const invPtr = poPtr + poBytes;
  const outPtr = invPtr + invBytes;
  const neededBytes = outPtr + outBytes;

  const maxBytes = maxMemoryMb * 1024 * 1024;
  if (neededBytes > maxBytes) {
    throw new Error(
      `Workflow memory limit exceeded: batch requires ${neededBytes} bytes, limit is ${maxMemoryMb} MiB (${maxBytes} bytes).`,
    );
  }

  const mem = wasmInstance.exports.memory;
  if (mem.buffer.byteLength < neededBytes) {
    const pages = Math.ceil((neededBytes - mem.buffer.byteLength) / 65536);
    mem.grow(pages);
  }

  const view = new DataView(mem.buffer);
  for (let j = 0; j < pos.length; j += 1) {
    const off = poPtr + j * 32;
    const amtBig = BigInt(pos[j].amountCents);
    view.setInt32(off, pos[j].poId, true);
    view.setInt32(off + 4, pos[j].vendorId, true);
    view.setBigInt64(off + 8, amtBig, true);
    view.setBigInt64(off + 16, amtBig, true);
    view.setInt32(off + 24, pos[j].poDateDay ?? DATE_MISSING, true);
    view.setInt32(off + 28, 0, true);
  }
  for (let i = 0; i < invoices.length; i += 1) {
    const off = invPtr + i * 32;
    view.setInt32(off, invoices[i].invId, true);
    view.setInt32(off + 4, invoices[i].vendorId, true);
    view.setInt32(off + 8, invoices[i].poId, true);
    view.setInt32(off + 12, invoices[i].invKeyId, true);
    view.setBigInt64(off + 16, BigInt(invoices[i].amountCents), true);
    view.setInt32(off + 24, invoices[i].invDateDay ?? DATE_MISSING, true);
    view.setInt32(off + 28, 0, true);
  }

  const processed = wasmInstance.exports.reconcile(
    poPtr,
    pos.length,
    invPtr,
    invoices.length,
    BigInt(toleranceCents),
    Math.trunc(Number(dateWindowDays) || 30),
    allowSplitPo ? 1 : 0,
    outPtr,
  );

  const statuses = new Int32Array(invoices.length);
  for (let i = 0; i < invoices.length; i += 1) {
    statuses[i] = view.getInt32(invPtr + i * 32 + 28, true);
  }

  const poRemainingCents = new Array(pos.length);
  for (let j = 0; j < pos.length; j += 1) {
    poRemainingCents[j] = safeBigToNumber(view.getBigInt64(poPtr + j * 32 + 16, true), 'poRemainingCents');
  }

  return {
    statuses,
    poRemainingCents,
    linearMemoryBytes: mem.buffer.byteLength,
    summary: {
      totalInvoiceCents: safeBigToNumber(view.getBigInt64(outPtr, true), 'totalInvoiceCents'),
      matchedPoCents: safeBigToNumber(view.getBigInt64(outPtr + 8, true), 'matchedPoCents'),
      varianceCents: safeBigToNumber(view.getBigInt64(outPtr + 16, true), 'varianceCents'),
      matchedInvoiceCents: safeBigToNumber(view.getBigInt64(outPtr + 24, true), 'matchedInvoiceCents'),
      dupInvoiceCents: safeBigToNumber(view.getBigInt64(outPtr + 32, true), 'dupInvoiceCents'),
      unmatchedInvoiceCents: safeBigToNumber(view.getBigInt64(outPtr + 40, true), 'unmatchedInvoiceCents'),
      dateFlagInvoiceCents: safeBigToNumber(view.getBigInt64(outPtr + 48, true), 'dateFlagInvoiceCents'),
      cntExact: view.getInt32(outPtr + 56, true),
      cntVarOk: view.getInt32(outPtr + 60, true),
      cntVarFlag: view.getInt32(outPtr + 64, true),
      cntSplit: view.getInt32(outPtr + 68, true),
      cntDup: view.getInt32(outPtr + 72, true),
      cntUnmatched: view.getInt32(outPtr + 76, true),
      cntDateFlag: view.getInt32(outPtr + 80, true),
      processed,
    },
  };
}
