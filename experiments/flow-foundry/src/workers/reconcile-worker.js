/**
 * Flow Foundry narrow AgentForge reconciliation adapter worker.
 * Reuses AgentForge's executeWorkflow, buildCandidateWorkflow, capability
 * registry and SHA-256-verified reconcile_core.wasm without duplicating the
 * reconciliation engine.
 */
import { executeWorkflow } from '../../../agentforge/src/engine.js';
import { buildCandidateWorkflow, validateWorkflow } from '../../../agentforge/src/workflow.js';
import { CAPABILITY_REGISTRY } from '../../../agentforge/src/capabilities.js';

let cached = null;

async function sha256Prefixed(arrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256-${hex}`;
}

async function ensureWasm() {
  if (cached) return cached;
  const t0 = performance.now();
  const res = await fetch('/experiments/agentforge/wasm/reconcile_core.wasm', { cache: 'force-cache' });
  if (!res.ok) throw new Error(`Failed to fetch AgentForge reconcile_core.wasm (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  const expected = CAPABILITY_REGISTRY['wt/reconcile-core@1.0.0'].wasmSha256;
  const actual = await sha256Prefixed(buf);
  if (actual !== expected) throw new Error(`AgentForge WASM integrity mismatch (${actual.slice(0, 18)}… vs ${expected.slice(0, 18)}…).`);
  const { instance } = await WebAssembly.instantiate(buf);
  cached = { instance, bytes: buf.byteLength, sha256: actual, initMs: performance.now() - t0 };
  return cached;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'execute') {
      const wasm = await ensureWasm();
      const workflow = buildCandidateWorkflow({
        name: 'Flow Foundry AP reconciliation',
        toleranceCents: msg.params.toleranceCents,
        dateWindowDays: msg.params.dateWindowDays,
        allowSplitPo: msg.params.allowSplitPo,
        maxRows: msg.params.maxRows,
        createdMode: 'manual-controls',
      });
      // AgentForge report stage controls neutralization through workflow stage params.
      const reportStage = workflow.stages.find((s) => s.id === 'report');
      if (reportStage) reportStage.params.neutralizeCsvFormulas = Boolean(msg.params.neutralizeCsvFormulas);
      const errors = validateWorkflow(workflow);
      if (errors.length) throw new Error(`AgentForge workflow validation failed: ${errors.join(' ')}`);
      const t0 = performance.now();
      const result = await executeWorkflow({
        workflow,
        posCsv: msg.posCsv,
        invoicesCsv: msg.invoicesCsv,
        engine: 'wasm',
        wasmInstance: wasm.instance,
      });
      const totalMs = performance.now() - t0;
      self.postMessage({
        id: msg.id,
        type: 'result',
        ok: true,
        result: {
          ...result,
          wasmBytes: wasm.bytes,
          wasmSha256: wasm.sha256,
          wasmSha256Verified: true,
          wasmInitMs: wasm.initMs,
          workerTotalMs: totalMs,
        },
      });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown reconcile-worker message: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
