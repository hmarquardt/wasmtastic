import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CAPABILITY_REGISTRY } from '../experiments/agentforge/src/capabilities.js';
import { GENERATED_CAPABILITY_DIGESTS } from '../experiments/agentforge/src/capability-digests.generated.js';
import {
  MAX_ROW_CENTS,
  neutralizeCsvCell,
  parseCsv,
  parseIsoDateToEpochDay,
  parseMoneyToCents,
  toSafeCsv,
} from '../experiments/agentforge/src/csv.js';
import { Q1_INVOICES_CSV, Q1_POS_CSV, Q2_INVOICES_CSV, Q2_POS_CSV } from '../experiments/agentforge/src/datasets.js';
import { executeWorkflow } from '../experiments/agentforge/src/engine.js';
import { runReconcileWasm } from '../experiments/agentforge/src/js-reconcile-core.js';
import { buildCandidateWorkflow, validateWorkflow } from '../experiments/agentforge/src/workflow.js';
import { CAPABILITY_ARTIFACTS, computeCapabilityDigests } from '../tools/build-agentforge-digests.mjs';
import { compileAgentForgeWasm } from '../tools/build-wasm.mjs';

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

async function loadWasm() {
  await compileAgentForgeWasm();
  const bytes = fs.readFileSync(path.resolve('experiments/agentforge/wasm/reconcile_core.wasm'));
  const { instance } = await WebAssembly.instantiate(bytes);
  return { instance, bytes };
}

test('Item 1: capability digests match real executable artifacts and invalidate on 1-byte tamper', async () => {
  await compileAgentForgeWasm();
  const computed = computeCapabilityDigests();
  assert.deepEqual(computed, GENERATED_CAPABILITY_DIGESTS);

  const wasmBytes = fs.readFileSync(path.resolve('experiments/agentforge/wasm/reconcile_core.wasm'));
  const actualWasmHash = `sha256-${crypto.createHash('sha256').update(wasmBytes).digest('hex')}`;
  assert.equal(CAPABILITY_REGISTRY['wt/reconcile-core@1.0.0'].wasmSha256, actualWasmHash);

  // Copy real artifacts to temp dir and mutate 1 byte in csv.js and reconcile_core.wasm
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-digest-tamper-'));
  try {
    for (const relPaths of Object.values(CAPABILITY_ARTIFACTS)) {
      for (const rel of relPaths) {
        const dst = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.resolve(rel), dst);
      }
    }
    const intact = computeCapabilityDigests(tmp);
    assert.deepEqual(intact, GENERATED_CAPABILITY_DIGESTS);

    // Mutate executable JS capability artifact -> invalidates pinned digest
    const csvDst = path.join(tmp, 'experiments/agentforge/src/csv.js');
    fs.appendFileSync(csvDst, '\n// tampered\n');
    const afterJsTamper = computeCapabilityDigests(tmp);
    assert.notEqual(
      afterJsTamper.capabilities['wt/csv-parse@1.0.0'].integrity,
      GENERATED_CAPABILITY_DIGESTS.capabilities['wt/csv-parse@1.0.0'].integrity,
    );
    // Unrelated capability stays unchanged
    assert.equal(
      afterJsTamper.capabilities['wt/normalize-vendor@1.0.0'].integrity,
      GENERATED_CAPABILITY_DIGESTS.capabilities['wt/normalize-vendor@1.0.0'].integrity,
    );

    // Mutate 1 byte in WASM binary -> invalidates both bundle digest and wasmSha256
    const wasmDst = path.join(tmp, 'experiments/agentforge/wasm/reconcile_core.wasm');
    const wbuf = fs.readFileSync(wasmDst);
    wbuf[wbuf.length - 1] ^= 0x01;
    fs.writeFileSync(wasmDst, wbuf);
    const afterWasmTamper = computeCapabilityDigests(tmp);
    assert.notEqual(afterWasmTamper.wasmSha256, GENERATED_CAPABILITY_DIGESTS.wasmSha256);
    assert.notEqual(
      afterWasmTamper.capabilities['wt/reconcile-core@1.0.0'].integrity,
      GENERATED_CAPABILITY_DIGESTS.capabilities['wt/reconcile-core@1.0.0'].integrity,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CSV parser handles quotes, exact integer cents, ISO dates, formula neutralization, and malformed rows', () => {
  assert.equal(parseMoneyToCents('$1,240.50'), 124050);
  assert.equal(parseMoneyToCents('0.10') + parseMoneyToCents('0.20'), 30);
  assert.equal(parseMoneyToCents('(42.05)'), -4205);
  assert.equal(parseMoneyToCents('1000000000.00'), MAX_ROW_CENTS);
  assert.throws(() => parseMoneyToCents('1000000000.01'), /exceeds validated bound/);
  assert.throws(() => parseMoneyToCents('12.345'), /Malformed currency/);
  assert.throws(() => parseIsoDateToEpochDay('2026-02-30'), /Invalid calendar date/);
  assert.throws(() => parseIsoDateToEpochDay('01/05/2026'), /Malformed ISO date/);
  assert.throws(() => parseCsv('a,b\n"unterminated'), /unterminated/);
  assert.throws(() => parseCsv('a,b\n1'), /expected 2 columns/);
  assert.throws(() => parseCsv('a,b\n1,2\n3,4', { maxRows: 1 }), /resource limit/);

  assert.equal(neutralizeCsvCell('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`);
  assert.equal(neutralizeCsvCell('+123'), "'+123");
  assert.match(toSafeCsv(['memo'], [{ memo: '=SUM(A1:A2)' }]), /^memo\n'=SUM\(A1:A2\)\n$/);
});

test('Items 2 & 4: strict fixed-pipeline validator rejects unknown fields, legacy DAG, bad perms, and invalid params', () => {
  const wf = buildCandidateWorkflow({ toleranceCents: 200, dateWindowDays: 30, allowSplitPo: true });
  assert.deepEqual(validateWorkflow(wf), []);

  // Rejects misleading worker storage claim ("session-only")
  const badStorage = structuredClone(wf);
  badStorage.permissions.storage = 'session-only';
  assert.ok(validateWorkflow(badStorage).some((e) => /storage/.test(e)));

  // Rejects network permission
  const badNet = structuredClone(wf);
  badNet.permissions.network = 'any';
  assert.ok(validateWorkflow(badNet).some((e) => /network/.test(e)));

  // Rejects legacy v0.1 schema / executionModel
  const legacy = structuredClone(wf);
  legacy.schema = 'wasmtastic.aflow/v0.1';
  assert.ok(validateWorkflow(legacy).some((e) => /schema/.test(e)));

  const badModel = structuredClone(wf);
  badModel.executionModel = 'dag';
  assert.ok(validateWorkflow(badModel).some((e) => /executionModel/.test(e)));

  // Rejects unknown top-level, stage, and param keys
  const extraTop = structuredClone(wf);
  extraTop.rogue = true;
  assert.ok(validateWorkflow(extraTop).some((e) => /unknown\/unsupported field "rogue"/.test(e)));

  const extraStageKey = structuredClone(wf);
  extraStageKey.stages[0].dependsOn = [];
  assert.ok(validateWorkflow(extraStageKey).some((e) => /unknown\/unsupported field "dependsOn"/.test(e)));

  const extraParam = structuredClone(wf);
  extraParam.stages[2].params.evalJs = true;
  assert.ok(validateWorkflow(extraParam).some((e) => /unknown\/unsupported field "evalJs"/.test(e)));

  // Rejects reordered stages & tampered digest
  const reordered = structuredClone(wf);
  [reordered.stages[0], reordered.stages[1]] = [reordered.stages[1], reordered.stages[0]];
  assert.ok(validateWorkflow(reordered).length > 0);

  const badHash = structuredClone(wf);
  badHash.stages[2].integrity = 'sha256-deadbeef';
  assert.ok(validateWorkflow(badHash).some((e) => /digest mismatch/.test(e)));

  // Rejects disabling CSV formula neutralization and non-boolean allowSplitPo
  const noNeut = structuredClone(wf);
  noNeut.stages[3].params.neutralizeCsvFormulas = false;
  assert.ok(validateWorkflow(noNeut).some((e) => /neutralizeCsvFormulas/.test(e)));

  const badSplit = structuredClone(wf);
  badSplit.stages[2].params.allowSplitPo = 'yes';
  assert.ok(validateWorkflow(badSplit).some((e) => /allowSplitPo/.test(e)));

  // Manual controls are NEVER overwritten by regex parsing of policyText
  const manual = buildCandidateWorkflow({
    policyText: 'Flag variance over $99.00 and 120 days.',
    toleranceCents: 250,
    dateWindowDays: 14,
    allowSplitPo: false,
    createdMode: 'manual-controls',
  });
  assert.equal(manual.stages[2].params.toleranceCents, 250);
  assert.equal(manual.stages[2].params.dateWindowDays, 14);
  assert.equal(manual.stages[2].params.allowSplitPo, false);
});

test('Item 3: dateWindowDays, allowSplitPo, maxRows, aliasMap, and maxMemoryMb are all strictly enforced', async () => {
  const { instance: wasm } = await loadWasm();

  // A. dateWindowDays: PO-104 (2026-01-15) -> INV-2005 (2026-01-24) is 9 days; PO-106 -> INV-2008 is 7 days
  const wfTight = buildCandidateWorkflow({ toleranceCents: 200, dateWindowDays: 5, allowSplitPo: true });
  const rTight = await executeWorkflow({ workflow: wfTight, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rTightJs = await executeWorkflow({ workflow: wfTight, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'js' });
  assert.deepEqual(rTight.summary, rTightJs.summary);
  assert.ok(rTight.summary.cntDateFlag >= 1);
  assert.equal(rTight.invariants.allPassed, true);

  // Invoice predating PO must also be flagged as DATE_OUT_OF_WINDOW
  const prePo = 'po_number,vendor,amount,po_date\nPO-1,Acme LLC,100.00,2026-02-10';
  const preInv = 'invoice_number,vendor,po_number,amount,invoice_date,memo\nINV-1,Acme,PO-1,100.00,2026-02-09,too early';
  const wf30 = buildCandidateWorkflow({ toleranceCents: 0, dateWindowDays: 30, allowSplitPo: true });
  const rPre = await executeWorkflow({ workflow: wf30, posCsv: prePo, invoicesCsv: preInv, engine: 'wasm', wasmInstance: wasm });
  assert.equal(rPre.summary.cntDateFlag, 1);
  assert.equal(rPre.invariants.allPassed, true);

  // B. allowSplitPo = false turns split shipments into variance instead of SPLIT_PO
  const wfNoSplit = buildCandidateWorkflow({ toleranceCents: 200, dateWindowDays: 30, allowSplitPo: false });
  const rNoSplit = await executeWorkflow({ workflow: wfNoSplit, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rNoSplitJs = await executeWorkflow({ workflow: wfNoSplit, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'js' });
  assert.deepEqual(rNoSplit.summary, rNoSplitJs.summary);
  assert.equal(rNoSplit.summary.cntSplit, 0);
  assert.equal(rNoSplit.invariants.allPassed, true);

  // C. maxRows enforced
  const wfSmallRows = buildCandidateWorkflow({ maxRows: 2 });
  await assert.rejects(
    () => executeWorkflow({ workflow: wfSmallRows, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm }),
    /resource limit/,
  );

  // D. aliasMap enforced
  const aliasPos = 'po_number,vendor,amount,po_date\nPO-9,Big Vendor Holdings,50.00,2026-01-01';
  const aliasInv = 'invoice_number,vendor,po_number,amount,invoice_date,memo\nINV-9,BVH Billing,PO-9,50.00,2026-01-02,alias match';
  const wfAlias = buildCandidateWorkflow({ aliasMap: { 'bvh billing': 'big vendor holdings' } });
  const rAlias = await executeWorkflow({ workflow: wfAlias, posCsv: aliasPos, invoicesCsv: aliasInv, engine: 'wasm', wasmInstance: wasm });
  assert.equal(rAlias.summary.cntExact, 1);
  assert.equal(rAlias.invariants.allPassed, true);

  // E. maxMemoryMb enforced before mem.grow()
  const bigPosArr = Array.from({ length: 33_000 }, (_, i) => ({ poId: i + 1, vendorId: 1, amountCents: 100, poDateDay: 20454 }));
  assert.throws(
    () => runReconcileWasm(wasm, bigPosArr, [], { toleranceCents: 0, dateWindowDays: 30, allowSplitPo: true, maxMemoryMb: 1 }),
    /memory limit exceeded/,
  );
});

test('Item 5: i64 currency handles >$21.47M single rows and >$50M aggregates without overflow', async () => {
  const { instance: wasm } = await loadWasm();
  const wf = buildCandidateWorkflow({ toleranceCents: 0, dateWindowDays: 30, allowSplitPo: true });

  // Single invoice exceeding signed i32 max ($21,474,836.47)
  const bigPos = 'po_number,vendor,amount,po_date\nPO-BIG,Mega Corp,25000000.00,2026-01-01';
  const bigInv = 'invoice_number,vendor,po_number,amount,invoice_date,memo\nINV-BIG,Mega Corp,PO-BIG,25000000.00,2026-01-05,capital equipment';
  const rBigW = await executeWorkflow({ workflow: wf, posCsv: bigPos, invoicesCsv: bigInv, engine: 'wasm', wasmInstance: wasm });
  const rBigJ = await executeWorkflow({ workflow: wf, posCsv: bigPos, invoicesCsv: bigInv, engine: 'js' });
  assert.equal(rBigW.summary.totalInvoiceCents, 2_500_000_000);
  assert.equal(rBigW.summary.matchedPoCents, 2_500_000_000);
  assert.deepEqual(rBigW.summary, rBigJ.summary);
  assert.equal(rBigW.invariants.allPassed, true);

  // Aggregate of 5 x $10M = $50M (well past signed i32 max)
  const aggPos = ['po_number,vendor,amount,po_date'];
  const aggInv = ['invoice_number,vendor,po_number,amount,invoice_date,memo'];
  for (let i = 1; i <= 5; i += 1) {
    aggPos.push(`PO-A${i},Mega Corp,10000000.00,2026-01-01`);
    aggInv.push(`INV-A${i},Mega Corp,PO-A${i},10000000.00,2026-01-02,tranche ${i}`);
  }
  const rAggW = await executeWorkflow({ workflow: wf, posCsv: aggPos.join('\n'), invoicesCsv: aggInv.join('\n'), engine: 'wasm', wasmInstance: wasm });
  assert.equal(rAggW.summary.totalInvoiceCents, 5_000_000_000);
  assert.equal(rAggW.summary.matchedPoCents, 5_000_000_000);
  assert.equal(rAggW.summary.cntExact, 5);
  assert.equal(rAggW.invariants.allPassed, true);
});

test('Item 6: hash-colliding vendor names and invoice IDs never cross-match or falsely deduplicate', async () => {
  // Confirm real 32-bit FNV-1a collisions exist in test inputs
  const v1 = 'costarring';
  const v2 = 'liquid';
  const i1 = 'declinate';
  const i2 = 'macallums';
  // Use a deterministic brute-force fallback if FNV-1a differs on this pair
  let collideA = v1;
  let collideB = v2;
  if (fnv1a32(collideA) !== fnv1a32(collideB)) {
    const seen = new Map();
    for (let n = 0; n < 200_000; n += 1) {
      const s = `k${n}`;
      const h = fnv1a32(s);
      if (seen.has(h)) { collideA = seen.get(h); collideB = s; break; }
      seen.set(h, s);
    }
  }
  assert.equal(fnv1a32(collideA), fnv1a32(collideB));
  assert.notEqual(collideA, collideB);

  const { instance: wasm } = await loadWasm();
  const wf = buildCandidateWorkflow({ toleranceCents: 0, dateWindowDays: 30, allowSplitPo: true });

  // Vendor collision must NOT match PO-1 from collideA to invoice from collideB
  // Invoice ID collision must NOT mark collideB invoice as duplicate of collideA invoice
  const posCsv = `po_number,vendor,amount,po_date\nPO-1,${collideA},100.00,2026-01-01\nPO-2,${collideA},100.00,2026-01-01`;
  const invCsv = [
    'invoice_number,vendor,po_number,amount,invoice_date,memo',
    `${i1},${collideB},PO-1,100.00,2026-01-02,wrong vendor with colliding hash`,
    `${collideA},${collideA},PO-2,100.00,2026-01-02,invoice A`,
    `${collideB},${collideA},PO-2,100.00,2026-01-02,distinct invoice B with colliding hash`,
  ].join('\n');

  const r = await executeWorkflow({ workflow: wf, posCsv, invoicesCsv: invCsv, engine: 'wasm', wasmInstance: wasm });
  const r1 = r.rows.find((row) => row.invoice_number === i1);
  const rA = r.rows.find((row) => row.invoice_number === collideA);
  const rB = r.rows.find((row) => row.invoice_number === collideB);
  assert.equal(r1.status, 'UNMATCHED');
  assert.notEqual(rA.status, 'DUPLICATE');
  assert.notEqual(rB.status, 'DUPLICATE');
  assert.equal(r.summary.cntDup, 0);
  assert.equal(r.invariants.allPassed, true);
});

test('Item 7: Q1 & Q2 pass all 4 mathematical invariants with distinct 7-bucket parity between WASM and JS', async () => {
  const { instance: wasm } = await loadWasm();
  const wf = buildCandidateWorkflow({ toleranceCents: 200, dateWindowDays: 30, allowSplitPo: true });

  const rWasm1 = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rWasm2 = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rJs = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'js' });

  assert.deepEqual(rWasm1.summary, rJs.summary);
  assert.equal(rWasm1.checksumSha256, rJs.checksumSha256);
  assert.equal(rWasm1.checksumSha256, rWasm2.checksumSha256);

  const s = rWasm1.summary;
  assert.equal(s.processed, 10);
  assert.equal(s.cntExact, 2);
  assert.equal(s.cntVarOk, 1);
  assert.equal(s.cntVarFlag, 1);
  assert.equal(s.cntSplit, 4);
  assert.equal(s.cntDup, 1);
  assert.equal(s.cntUnmatched, 1);
  assert.equal(s.cntDateFlag, 0);
  assert.equal(rWasm1.invariants.allPassed, true);
  assert.equal(rWasm1.invariants.checksPassed, 4);
  assert.equal(s.matchedInvoiceCents, s.matchedPoCents + s.varianceCents);
  assert.equal(s.totalInvoiceCents, s.matchedInvoiceCents + s.dupInvoiceCents + s.unmatchedInvoiceCents + s.dateFlagInvoiceCents);

  assert.match(rWasm1.exceptionsCsv, /'=HYPERLINK/);

  const rQ2 = await executeWorkflow({ workflow: wf, posCsv: Q2_POS_CSV, invoicesCsv: Q2_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  assert.equal(rQ2.invariants.allPassed, true);
  assert.equal(rQ2.invariants.checksPassed, 4);
  assert.equal(rQ2.summary.cntExact, 2);
  assert.equal(rQ2.summary.cntVarOk, 1);
  assert.equal(rQ2.summary.cntVarFlag, 0);
  assert.equal(rQ2.summary.cntSplit, 2);
  assert.equal(rQ2.summary.cntDup, 1);
  assert.equal(rQ2.summary.cntUnmatched, 1);
  assert.equal(rQ2.summary.cntDateFlag, 0);
});

test('Item 8: worker supervisor separates initialization timeout from execution resource limit', async () => {
  const {
    BENCHMARK_EXECUTION_TIMEOUT_MS,
    DEFAULT_EXECUTION_TIMEOUT_MS,
    WORKER_INIT_TIMEOUT_MS,
    runWorkerTask,
  } = await import('../experiments/agentforge/src/worker-supervisor.js');
  assert.ok(WORKER_INIT_TIMEOUT_MS >= 10_000);
  assert.equal(DEFAULT_EXECUTION_TIMEOUT_MS, 5_000);
  assert.equal(BENCHMARK_EXECUTION_TIMEOUT_MS, 15_000);

  class FakeWorker extends EventTarget {
    terminated = false;
    sent = null;
    postMessage(msg) {
      this.sent = msg;
    }
    terminate() {
      this.terminated = true;
    }
    emit(data) {
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  }

  // Slow cold init (> old 5s conceptual boundary, represented with 60ms) still succeeds.
  const slowInit = new FakeWorker();
  const slowPromise = runWorkerTask(
    { type: 'execute' },
    { requestId: 7, createWorker: () => slowInit, initTimeoutMs: 200, executionTimeoutMs: 60 },
  );
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(slowInit.terminated, false);
  slowInit.emit({ type: 'started', requestId: 7, startupMs: 35 });
  await new Promise((r) => setTimeout(r, 10));
  slowInit.emit({ type: 'execute-result', requestId: 7, result: { ok: true } });
  const slowRes = await slowPromise;
  assert.equal(slowRes.result.ok, true);
  assert.equal(slowRes.supervisorTiming.phase, 'executing');
  assert.equal(slowRes.supervisorTiming.initTimeoutMs, 200);
  assert.equal(slowRes.supervisorTiming.executionTimeoutMs, 60);
  assert.equal(slowInit.terminated, true);

  // Init hang hits the initialization timeout, not the execution limit.
  const initHang = new FakeWorker();
  await assert.rejects(
    runWorkerTask(
      { type: 'execute' },
      { requestId: 8, createWorker: () => initHang, initTimeoutMs: 25, executionTimeoutMs: 500 },
    ),
    /initialization timed out after 25ms/,
  );
  assert.equal(initHang.terminated, true);

  // Execution hang hits maxDurationMs only after started handshake.
  const execHang = new FakeWorker();
  const execPromise = runWorkerTask(
    { type: 'execute' },
    { requestId: 9, createWorker: () => execHang, initTimeoutMs: 500, executionTimeoutMs: 25 },
  );
  execHang.emit({ type: 'started', requestId: 9, startupMs: 12 });
  await assert.rejects(execPromise, /execution terminated after 25ms resource limit \(initialization time excluded\)/);
  assert.equal(execHang.terminated, true);
});
