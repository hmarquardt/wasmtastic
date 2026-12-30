/**
 * Isolated Web Worker executing AgentForge fixed 4-stage pipeline & WASM-vs-JS benchmarks.
 * Verifies reconcile_core.wasm SHA-256 against the pinned build-time digest before instantiating.
 * Receives ZERO credentials and measures resource requests during execution.
 */
import { CAPABILITY_REGISTRY } from './capabilities.js';
import { parseCsv, parseIsoDateToEpochDay, parseMoneyToCents } from './csv.js';
import { generateSyntheticBatch } from './datasets.js';
import { executeWorkflow } from './engine.js';
import { reconcileJs, runReconcileWasm } from './js-reconcile-core.js';

let cachedWasmBytes = null;
let cachedWasmInstance = null;
let cachedWasmSha256 = null;
let cachedInitMs = null;

async function sha256Prefixed(arrayBuffer) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', arrayBuffer);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256-${hex}`;
}

async function ensureWasm(providedBytes = null) {
  if (cachedWasmInstance) {
    return {
      instance: cachedWasmInstance,
      bytes: cachedWasmBytes.byteLength,
      wasmSha256: cachedWasmSha256,
      initMs: cachedInitMs,
      warm: true,
    };
  }
  const t0 = performance.now();
  let bytesBuf;
  if (providedBytes) {
    bytesBuf = providedBytes instanceof ArrayBuffer ? providedBytes : providedBytes.buffer.slice(providedBytes.byteOffset, providedBytes.byteOffset + providedBytes.byteLength);
  } else {
    const res = await fetch('/experiments/agentforge/wasm/reconcile_core.wasm');
    if (!res.ok) throw new Error(`Failed to fetch reconcile_core.wasm (HTTP ${res.status})`);
    bytesBuf = await res.arrayBuffer();
  }

  const expected = CAPABILITY_REGISTRY['wt/reconcile-core@1.0.0'].wasmSha256;
  const actual = await sha256Prefixed(bytesBuf);
  if (actual !== expected) {
    throw new Error(`WASM integrity mismatch: got ${actual.slice(0, 22)}…, expected ${expected.slice(0, 22)}…. Refusing to instantiate.`);
  }

  const { instance } = await WebAssembly.instantiate(bytesBuf);
  cachedWasmBytes = bytesBuf;
  cachedWasmInstance = instance;
  cachedWasmSha256 = actual;
  cachedInitMs = performance.now() - t0;
  return {
    instance,
    bytes: bytesBuf.byteLength,
    wasmSha256: actual,
    initMs: cachedInitMs,
    warm: false,
  };
}

function median(vals) {
  const sorted = [...vals].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function resourceCount() {
  try {
    return typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('resource').length
      : 0;
  } catch {
    return 0;
  }
}

self.addEventListener('message', async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.type === 'execute') {
      const wasm = await ensureWasm(msg.wasmBytes || null);
      const workerStartupMs = performance.now();
      self.postMessage({
        type: 'started',
        requestId: msg.requestId,
        startupMs: Number(workerStartupMs.toFixed(2)),
        wasm: { bytes: wasm.bytes, wasmSha256: wasm.wasmSha256, initMs: wasm.initMs, warm: wasm.warm },
      });
      const beforeReqs = resourceCount();
      const result = await executeWorkflow({
        workflow: msg.workflow,
        posCsv: msg.posCsv,
        invoicesCsv: msg.invoicesCsv,
        engine: 'wasm',
        wasmInstance: wasm.instance,
      });
      const workerExecutionRequests = Math.max(0, resourceCount() - beforeReqs);
      self.postMessage({
        type: 'execute-result',
        requestId: msg.requestId,
        result: {
          ...result,
          wasmBytes: wasm.bytes,
          wasmSha256: wasm.wasmSha256,
          wasmSha256Verified: true,
          wasmInitMs: wasm.initMs,
          wasmWarm: wasm.warm,
          workerStartupMs: Number(workerStartupMs.toFixed(2)),
          workerExecutionRequests,
        },
      });
      return;
    }

    if (msg.type === 'benchmark') {
      const wasm = await ensureWasm(msg.wasmBytes || null);
      self.postMessage({
        type: 'started',
        requestId: msg.requestId,
        startupMs: Number(performance.now().toFixed(2)),
        wasm: { bytes: wasm.bytes, wasmSha256: wasm.wasmSha256, initMs: wasm.initMs, warm: wasm.warm },
      });
      const sizes = Array.isArray(msg.sizes) ? msg.sizes : [100, 2000, 8000];
      const results = [];
      for (const n of sizes) {
        const batch = generateSyntheticBatch(n);
        const vendorMap = new Map();
        let nextVendor = 1;
        const internV = (v) => {
          const k = v.toLowerCase();
          if (!vendorMap.has(k)) vendorMap.set(k, nextVendor++);
          return vendorMap.get(k);
        };
        const posP = parseCsv(batch.posCsv).records.map((r, i) => ({
          poId: i + 1,
          vendorId: internV(r.vendor),
          amountCents: parseMoneyToCents(r.amount),
          poDateDay: parseIsoDateToEpochDay(r.po_date),
        }));
        const invP = parseCsv(batch.invoicesCsv).records.map((r, i) => ({
          invId: i + 1,
          poId: i + 1,
          vendorId: internV(r.vendor),
          invKeyId: i + 1,
          amountCents: parseMoneyToCents(r.amount),
          invDateDay: parseIsoDateToEpochDay(r.invoice_date),
        }));

        const opts = { toleranceCents: 200, dateWindowDays: 30, allowSplitPo: true, maxMemoryMb: 32 };
        const jsRuns = [];
        const wasmRuns = [];
        for (let iter = 0; iter < 5; iter += 1) {
          const tj0 = performance.now();
          reconcileJs(posP, invP, opts);
          jsRuns.push(performance.now() - tj0);

          const tw0 = performance.now();
          runReconcileWasm(wasm.instance, posP, invP, opts);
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
