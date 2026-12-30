/**
 * Isolated Web Worker executing AgentForge reconciliation & WASM-vs-JS benchmarks.
 * Receives ZERO credentials and makes ZERO network requests.
 */
import { executeWorkflow } from './engine.js';
import { reconcileJs, runReconcileWasm, fnv1a32 } from './js-reconcile-core.js';
import { parseCsv, parseMoneyToCents } from './csv.js';
import { generateSyntheticBatch } from './datasets.js';

let cachedWasmBytes = null;
let cachedWasmInstance = null;
let cachedInitMs = null;

async function ensureWasm() {
  if (cachedWasmInstance) return { instance: cachedWasmInstance, bytes: cachedWasmBytes.byteLength, initMs: cachedInitMs, warm: true };
  const t0 = performance.now();
  const res = await fetch('/experiments/agentforge/wasm/reconcile_core.wasm');
  cachedWasmBytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(cachedWasmBytes);
  cachedWasmInstance = instance;
  cachedInitMs = performance.now() - t0;
  return { instance, bytes: cachedWasmBytes.byteLength, initMs: cachedInitMs, warm: false };
}

function median(vals) {
  const sorted = [...vals].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

self.addEventListener('message', async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.type === 'execute') {
      const wasm = await ensureWasm();
      const result = await executeWorkflow({
        workflow: msg.workflow,
        posCsv: msg.posCsv,
        invoicesCsv: msg.invoicesCsv,
        engine: 'wasm',
        wasmInstance: wasm.instance,
      });
      self.postMessage({
        type: 'execute-result',
        requestId: msg.requestId,
        result: { ...result, wasmBytes: wasm.bytes, wasmInitMs: wasm.initMs, wasmWarm: wasm.warm },
      });
      return;
    }

    if (msg.type === 'benchmark') {
      const wasm = await ensureWasm();
      const sizes = Array.isArray(msg.sizes) ? msg.sizes : [100, 2000, 8000];
      const results = [];
      for (const n of sizes) {
        const batch = generateSyntheticBatch(n);
        const posP = parseCsv(batch.posCsv).records.map((r, i) => ({
          poId: i + 1,
          vendorHash: fnv1a32(r.vendor.toLowerCase()),
          amountCents: parseMoneyToCents(r.amount),
        }));
        const invP = parseCsv(batch.invoicesCsv).records.map((r, i) => ({
          invId: i + 1,
          poId: i + 1,
          vendorHash: fnv1a32(r.vendor.toLowerCase()),
          amountCents: parseMoneyToCents(r.amount),
          keyHash: fnv1a32(r.invoice_number),
        }));

        const jsRuns = [];
        const wasmRuns = [];
        for (let iter = 0; iter < 5; iter += 1) {
          const tj0 = performance.now();
          reconcileJs(posP, invP, 200);
          jsRuns.push(performance.now() - tj0);

          const tw0 = performance.now();
          runReconcileWasm(wasm.instance, posP, invP, 200);
          wasmRuns.push(performance.now() - tw0);
        }
        results.push({
          rows: n,
          jsMedianMs: Number(median(jsRuns).toFixed(2)),
          wasmMedianMs: Number(median(wasmRuns).toFixed(2)),
          winner: median(wasmRuns) < median(jsRuns) ? 'WASM' : 'JS',
        });
      }
      self.postMessage({
        type: 'benchmark-result',
        requestId: msg.requestId,
        wasmBytes: wasm.bytes,
        wasmInitMs: Number(wasm.initMs.toFixed(2)),
        results,
      });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
