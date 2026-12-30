/**
 * Pure-JavaScript equivalent of reconcile_core.wat for honest side-by-side benchmarking
 * and fallback parity verification.
 */

export const STATUS_LABELS = Object.freeze({
  0: 'MATCHED',
  1: 'VARIANCE_OK',
  2: 'SPLIT_PO',
  3: 'DUPLICATE',
  4: 'UNMATCHED',
  5: 'VARIANCE_FLAG',
});

export function fnv1a32(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

export function reconcileJs(pos, invoices, toleranceCents = 0) {
  const poRemaining = pos.map((p) => p.amountCents);
  const poOriginal = pos.map((p) => p.amountCents);
  const poIndex = new Map();
  // Keep first occurrence index for deterministic parity with linear WASM scan
  for (let j = 0; j < pos.length; j += 1) {
    const key = `${pos[j].poId}|${pos[j].vendorHash}`;
    if (!poIndex.has(key)) poIndex.set(key, j);
  }

  let totalInvoiceCents = 0;
  let matchedPoCents = 0;
  let varianceCents = 0;
  let cntExact = 0;
  let cntVar = 0;
  let cntSplit = 0;
  let cntDup = 0;
  let cntUnmatched = 0;
  const seenDup = new Set();
  const statuses = new Int32Array(invoices.length);

  for (let i = 0; i < invoices.length; i += 1) {
    const inv = invoices[i];
    totalInvoiceCents += inv.amountCents;

    const dupKey = `${inv.keyHash}|${inv.vendorHash}|${inv.amountCents}`;
    if (seenDup.has(dupKey)) {
      statuses[i] = 3;
      cntDup += 1;
      continue;
    }
    seenDup.add(dupKey);

    const foundIdx = inv.poId >= 0 ? poIndex.get(`${inv.poId}|${inv.vendorHash}`) : undefined;
    if (foundIdx === undefined) {
      statuses[i] = 4;
      cntUnmatched += 1;
      continue;
    }

    const rem = poRemaining[foundIdx];
    const orig = poOriginal[foundIdx];
    const diff = inv.amountCents - rem;
    const absDiff = diff < 0 ? -diff : diff;

    if (diff === 0) {
      if (rem === orig) {
        statuses[i] = 0;
        cntExact += 1;
      } else {
        statuses[i] = 2;
        cntSplit += 1;
      }
      matchedPoCents += inv.amountCents;
      poRemaining[foundIdx] = 0;
    } else if (rem > inv.amountCents && inv.amountCents > 0) {
      statuses[i] = 2;
      poRemaining[foundIdx] = rem - inv.amountCents;
      matchedPoCents += inv.amountCents;
      cntSplit += 1;
    } else {
      statuses[i] = absDiff <= toleranceCents ? 1 : 5;
      matchedPoCents += rem;
      varianceCents += diff;
      poRemaining[foundIdx] = 0;
      cntVar += 1;
    }
  }

  return {
    statuses,
    summary: {
      totalInvoiceCents,
      matchedPoCents,
      varianceCents,
      cntExact,
      cntVar,
      cntSplit,
      cntDup,
      cntUnmatched,
      processed: cntExact + cntVar + cntSplit + cntDup + cntUnmatched,
    },
  };
}

export function runReconcileWasm(wasmInstance, pos, invoices, toleranceCents = 0) {
  const poBytes = pos.length * 16;
  const invBytes = invoices.length * 24;
  const outBytes = 32;
  const poPtr = 0;
  const invPtr = poPtr + poBytes;
  const outPtr = invPtr + invBytes;
  const neededBytes = outPtr + outBytes;

  const mem = wasmInstance.exports.memory;
  if (mem.buffer.byteLength < neededBytes) {
    const pages = Math.ceil((neededBytes - mem.buffer.byteLength) / 65536);
    mem.grow(pages);
  }

  const view = new DataView(mem.buffer);
  for (let j = 0; j < pos.length; j += 1) {
    const off = poPtr + j * 16;
    view.setInt32(off, pos[j].poId, true);
    view.setInt32(off + 4, pos[j].vendorHash, true);
    view.setInt32(off + 8, pos[j].amountCents, true);
    view.setInt32(off + 12, pos[j].amountCents, true);
  }
  for (let i = 0; i < invoices.length; i += 1) {
    const off = invPtr + i * 24;
    view.setInt32(off, invoices[i].invId, true);
    view.setInt32(off + 4, invoices[i].vendorHash, true);
    view.setInt32(off + 8, invoices[i].poId, true);
    view.setInt32(off + 12, invoices[i].amountCents, true);
    view.setInt32(off + 16, invoices[i].keyHash, true);
    view.setInt32(off + 20, 0, true);
  }

  const processed = wasmInstance.exports.reconcile(
    poPtr,
    pos.length,
    invPtr,
    invoices.length,
    toleranceCents | 0,
    outPtr,
  );

  const statuses = new Int32Array(invoices.length);
  for (let i = 0; i < invoices.length; i += 1) {
    statuses[i] = view.getInt32(invPtr + i * 24 + 20, true);
  }

  return {
    statuses,
    linearMemoryBytes: mem.buffer.byteLength,
    summary: {
      totalInvoiceCents: view.getInt32(outPtr, true),
      matchedPoCents: view.getInt32(outPtr + 4, true),
      varianceCents: view.getInt32(outPtr + 8, true),
      cntExact: view.getInt32(outPtr + 12, true),
      cntVar: view.getInt32(outPtr + 16, true),
      cntSplit: view.getInt32(outPtr + 20, true),
      cntDup: view.getInt32(outPtr + 24, true),
      cntUnmatched: view.getInt32(outPtr + 28, true),
      processed,
    },
  };
}
