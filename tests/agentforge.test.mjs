import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { neutralizeCsvCell, parseCsv, parseMoneyToCents, toSafeCsv } from '../experiments/agentforge/src/csv.js';
import { Q1_INVOICES_CSV, Q1_POS_CSV, Q2_INVOICES_CSV, Q2_POS_CSV } from '../experiments/agentforge/src/datasets.js';
import { executeWorkflow } from '../experiments/agentforge/src/engine.js';
import { buildCandidateWorkflow, validateWorkflow } from '../experiments/agentforge/src/workflow.js';
import { compileAgentForgeWasm } from '../tools/build-wasm.mjs';

async function loadWasm() {
  await compileAgentForgeWasm();
  const bytes = fs.readFileSync(path.resolve('experiments/agentforge/wasm/reconcile_core.wasm'));
  const { instance } = await WebAssembly.instantiate(bytes);
  return instance;
}

test('CSV parser handles quotes, exact integer cents, formula neutralization, and malformed rows', () => {
  assert.equal(parseMoneyToCents('$1,240.50'), 124050);
  assert.equal(parseMoneyToCents('0.10') + parseMoneyToCents('0.20'), 30); // zero float drift!
  assert.equal(parseMoneyToCents('(42.05)'), -4205);
  assert.throws(() => parseMoneyToCents('12.345'), /Malformed currency/);
  assert.throws(() => parseCsv('a,b\n"unterminated'), /unterminated/);
  assert.throws(() => parseCsv('a,b\n1'), /expected 2 columns/);
  assert.throws(() => parseCsv('a,b\n1,2\n3,4', { maxRows: 1 }), /resource limit/);

  assert.equal(neutralizeCsvCell('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`);
  assert.equal(neutralizeCsvCell('+123'), "'+123");
  assert.match(toSafeCsv(['memo'], [{ memo: '=SUM(A1:A2)' }]), /^memo\n'=SUM\(A1:A2\)\n$/);
});

test('workflow validator rejects unknown capability, tampered digest, cycles, and network perms', () => {
  const wf = buildCandidateWorkflow({ toleranceCents: 200 });
  assert.deepEqual(validateWorkflow(wf), []);

  const badNet = structuredClone(wf);
  badNet.permissions.network = 'any';
  assert.ok(validateWorkflow(badNet).some((e) => /network/.test(e)));

  const badCap = structuredClone(wf);
  badCap.steps[0].capability = 'evil/eval@1.0.0';
  assert.ok(validateWorkflow(badCap).some((e) => /unknown capability/.test(e)));

  const badHash = structuredClone(wf);
  badHash.steps[0].integrity = 'sha256-deadbeef';
  assert.ok(validateWorkflow(badHash).some((e) => /digest mismatch/.test(e)));

  const cyclic = structuredClone(wf);
  cyclic.steps[0].dependsOn = ['match'];
  assert.ok(validateWorkflow(cyclic).some((e) => /cycle/.test(e)));

  const withCode = structuredClone(wf);
  withCode.steps[0].code = 'return 1';
  assert.ok(validateWorkflow(withCode).some((e) => /forbidden field/.test(e)));
});

test('WASM and JS reconciliation produce bit-identical results & deterministic checksums', async () => {
  const wasm = await loadWasm();
  const wf = buildCandidateWorkflow({ toleranceCents: 200, dateWindowDays: 30 });

  const rWasm1 = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rWasm2 = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  const rJs = await executeWorkflow({ workflow: wf, posCsv: Q1_POS_CSV, invoicesCsv: Q1_INVOICES_CSV, engine: 'js' });

  // Exact parity between real WASM kernel and JS baseline
  assert.deepEqual(rWasm1.summary, rJs.summary);
  assert.equal(rWasm1.checksumSha256, rJs.checksumSha256);
  // Deterministic replay
  assert.equal(rWasm1.checksumSha256, rWasm2.checksumSha256);

  // Q1 expectations: 10 invoices = 2 exact (PO-101, PO-103) + 2 variance (PO-102 ok, PO-106 flag) + 4 split (PO-104 x2, PO-105 x2) + 1 dup + 1 unmatched
  const s = rWasm1.summary;
  assert.equal(s.processed, 10);
  assert.equal(rWasm1.invariants.rowConservationOk, true);
  assert.equal(s.cntExact, 2);
  assert.equal(s.cntVar, 2);
  assert.equal(s.cntSplit, 4);
  assert.equal(s.cntDup, 1);
  assert.equal(s.cntUnmatched, 1);
  assert.equal(rWasm1.executionEgressBytes, 0);
  assert.equal(rWasm1.aiCostMicros, 0);

  // CSV formula neutralization verified in exported exceptions
  assert.match(rWasm1.exceptionsCsv, /'=HYPERLINK/);

  // Zero-AI Q2 replay
  const rQ2 = await executeWorkflow({ workflow: wf, posCsv: Q2_POS_CSV, invoicesCsv: Q2_INVOICES_CSV, engine: 'wasm', wasmInstance: wasm });
  assert.equal(rQ2.invariants.rowConservationOk, true);
  assert.equal(rQ2.summary.cntDup, 1);
  assert.equal(rQ2.summary.cntUnmatched, 1);
  assert.equal(rQ2.executionEgressBytes, 0);
});
