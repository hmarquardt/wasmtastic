import '/assets/lib/shell-bar.js';
import { defineWtAiConfig } from '/assets/lib/ai-runtime/index.js';
import { Q1_INVOICES_CSV, Q1_POS_CSV, Q2_INVOICES_CSV, Q2_POS_CSV } from './src/datasets.js';
import { formatCents, parseCsv } from './src/csv.js';
import {
  buildCandidateWorkflow,
  diffWorkflowParams,
  draftWorkflowWithAI,
  validateWorkflow,
} from './src/workflow.js';
import { getCapability } from './src/capabilities.js';

defineWtAiConfig();

const poEl = document.getElementById('po-csv');
const invEl = document.getElementById('inv-csv');
const policyEl = document.getElementById('policy-text');
const tolEl = document.getElementById('tol-usd');
const daysEl = document.getElementById('date-days');
const wfStatusEl = document.getElementById('wf-status');
const wfDiffEl = document.getElementById('wf-diff');
const capBody = document.getElementById('cap-body');
const execStatusEl = document.getElementById('exec-status');
const resultsBody = document.getElementById('results-body');
const proofBanner = document.getElementById('proof-banner');
const exportCsvBtn = document.getElementById('btn-export-csv');
const aiConfigEl = document.getElementById('af-ai-config');

let currentWorkflow = null;
let previousWorkflow = null;
let lastResult = null;
let reqCounter = 0;

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderManifest(wf) {
  if (!capBody || !wf) return;
  capBody.innerHTML = wf.steps
    .map((s) => {
      const meta = getCapability(s.capability);
      return `
        <tr>
          <td class="mono">${esc(s.id)}</td>
          <td class="mono">${esc(s.capability)}</td>
          <td class="mono">${esc(meta?.runtime || 'unknown')}</td>
          <td class="mono digest">${esc(s.integrity.slice(0, 22))}&hellip;</td>
          <td class="mono digest">${esc(JSON.stringify(s.params || {}))}</td>
        </tr>`;
    })
    .join('');

  if (wfDiffEl) {
    const diffs = diffWorkflowParams(previousWorkflow, wf);
    wfDiffEl.textContent = diffs.length > 0 ? `DIFF: ${diffs.join(' | ')}` : 'DIFF: initial / unchanged';
  }
}

function loadDataset(pos, inv, label) {
  if (poEl) poEl.value = pos;
  if (invEl) invEl.value = inv;
  if (wfStatusEl) wfStatusEl.textContent = `Loaded ${label}. Click Approve & Execute to run locally.`;
}

function buildFromControls() {
  previousWorkflow = currentWorkflow;
  const tolCents = Math.round(Math.max(0, Number(tolEl?.value || 0)) * 100);
  const dateDays = Math.max(1, Math.round(Number(daysEl?.value || 30)));
  currentWorkflow = buildCandidateWorkflow({
    policyText: policyEl?.value || '',
    toleranceCents: tolCents,
    dateWindowDays: dateDays,
    createdMode: 'policy-parsed',
  });
  const errs = validateWorkflow(currentWorkflow);
  if (errs.length > 0) {
    if (wfStatusEl) wfStatusEl.textContent = `Invalid workflow: ${errs.join(' ')}`;
    return;
  }
  renderManifest(currentWorkflow);
  if (wfStatusEl) wfStatusEl.textContent = `Candidate workflow ready (${currentWorkflow.steps.length} vetted steps, network=none).`;
}

function runWorker(payload, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const id = ++reqCounter;
    const worker = new Worker('/experiments/agentforge/src/worker.js', { type: 'module' });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error(`Worker killed after ${timeoutMs}ms resource limit.`));
    }, timeoutMs);

    worker.addEventListener('message', (ev) => {
      if (ev.data?.requestId !== id) return;
      clearTimeout(timer);
      worker.terminate();
      if (ev.data.type === 'error') reject(new Error(ev.data.error));
      else resolve(ev.data);
    });
    worker.addEventListener('error', (err) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(err.message || 'Worker error'));
    });
    worker.postMessage({ ...payload, requestId: id });
  });
}

function renderResults(r) {
  lastResult = r;
  const s = r.summary;
  document.getElementById('kpi-inv-total').textContent = formatCents(s.totalInvoiceCents);
  document.getElementById('kpi-po-total').textContent = formatCents(s.matchedPoCents);
  document.getElementById('kpi-variance').textContent = formatCents(s.varianceCents);
  document.getElementById('kpi-counts').textContent = `${s.cntExact} / ${s.cntSplit} / ${s.cntDup} / ${s.cntUnmatched}`;

  if (proofBanner) {
    proofBanner.textContent =
      `${r.invariants.rowConservationOk ? 'PASS' : 'FAIL'} · ${r.invariants.note} · ` +
      `SHA-256 ${r.checksumSha256.slice(0, 24)}… · Egress: 0 B · AI Cost: $0.00`;
  }

  if (resultsBody) {
    resultsBody.innerHTML = r.rows
      .map(
        (row) => `
        <tr>
          <td class="mono">${esc(row.invoice_number)}</td>
          <td>${esc(row.vendor)} <span class="digest mono">(${esc(row.vendor_normalized)})</span></td>
          <td class="mono">${esc(row.po_number)}</td>
          <td class="mono">${esc(row.amount)}</td>
          <td class="st-${row.status_code}">${esc(row.status)}</td>
          <td>${esc(row.memo)}</td>
        </tr>`,
      )
      .join('');
  }

  document.getElementById('tel-egress').textContent = `${r.executionEgressBytes} bytes (isolated Worker)`;
  document.getElementById('tel-wasm').textContent =
    `${r.wasmBytes} B binary / ${r.linearMemoryBytes ? `${(r.linearMemoryBytes / 1024).toFixed(0)} KiB linear` : 'JS fallback'}`;
  document.getElementById('tel-latency').textContent =
    `init ${r.wasmInitMs.toFixed(2)}ms · compute ${r.computeMs.toFixed(2)}ms (${r.engine})`;

  if (exportCsvBtn) exportCsvBtn.disabled = false;
}

// Event bindings
document.getElementById('btn-load-q1')?.addEventListener('click', () => loadDataset(Q1_POS_CSV, Q1_INVOICES_CSV, 'Synthetic Q1'));
document.getElementById('btn-load-q2')?.addEventListener('click', () => loadDataset(Q2_POS_CSV, Q2_INVOICES_CSV, 'Synthetic Q2'));

document.getElementById('po-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f && poEl) poEl.value = await f.text();
});
document.getElementById('inv-file')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f && invEl) invEl.value = await f.text();
});

document.getElementById('btn-build-wf')?.addEventListener('click', buildFromControls);

document.getElementById('btn-ai-draft')?.addEventListener('click', async () => {
  const ctrl = aiConfigEl?.controller;
  if (!ctrl?.credentialStore.getKey()) {
    if (wfStatusEl) wfStatusEl.textContent = 'No session OpenRouter key found. Expand "Shared OpenRouter Configuration" below to connect BYOK, or use Build Candidate Workflow (Zero AI).';
    return;
  }
  try {
    const poH = parseCsv(poEl.value).headers;
    const invH = parseCsv(invEl.value).headers;
    if (wfStatusEl) wfStatusEl.textContent = 'Drafting parameters via BYOK OpenRouter (headers & policy only, no rows sent)…';
    const res = await draftWorkflowWithAI({
      provider: ctrl.provider,
      model: ctrl.activeModel(),
      policyText: policyEl.value,
      poHeaders: poH,
      invoiceHeaders: invH,
    });
    if (!res.ok) {
      if (wfStatusEl) wfStatusEl.textContent = `AI draft unavailable: ${res.error}`;
      return;
    }
    previousWorkflow = currentWorkflow;
    currentWorkflow = res.workflow;
    renderManifest(currentWorkflow);
    if (wfStatusEl) wfStatusEl.textContent = `AI-drafted workflow ready (cost ${res.usage.costMicros} µ$, reported=${res.usage.costReported}). Review before executing.`;
  } catch (err) {
    if (wfStatusEl) wfStatusEl.textContent = `AI draft error: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-wf-export')?.addEventListener('click', () => {
  if (!currentWorkflow) return;
  const blob = new Blob([JSON.stringify(currentWorkflow, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${currentWorkflow.id}-v${currentWorkflow.version}.aflow.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('wf-import')?.addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    const errs = validateWorkflow(parsed);
    if (errs.length > 0) {
      if (wfStatusEl) wfStatusEl.textContent = `Rejected imported workflow: ${errs.join(' ')}`;
      return;
    }
    previousWorkflow = currentWorkflow;
    currentWorkflow = parsed;
    renderManifest(currentWorkflow);
    if (wfStatusEl) wfStatusEl.textContent = `Imported verified .aflow.json (${parsed.steps.length} steps). Ready for zero-AI replay.`;
  } catch (err) {
    if (wfStatusEl) wfStatusEl.textContent = `Invalid JSON file: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-save-local')?.addEventListener('click', () => {
  if (!currentWorkflow) return;
  try {
    sessionStorage.setItem('wasmtastic.agentforge.savedWorkflow.v1', JSON.stringify(currentWorkflow));
    if (execStatusEl) execStatusEl.textContent = 'Workflow saved in sessionStorage for replay.';
  } catch (err) {
    if (execStatusEl) execStatusEl.textContent = `Save failed: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-approve-run')?.addEventListener('click', async () => {
  if (!currentWorkflow) buildFromControls();
  if (execStatusEl) execStatusEl.textContent = 'Executing in isolated Web Worker…';
  try {
    const data = await runWorker({
      type: 'execute',
      workflow: currentWorkflow,
      posCsv: poEl.value,
      invoicesCsv: invEl.value,
    });
    renderResults(data.result);
    if (execStatusEl) execStatusEl.textContent = `Completed locally (${data.result.computeMs.toFixed(2)}ms · 0 B egress).`;
  } catch (err) {
    if (execStatusEl) execStatusEl.textContent = `Execution failed: ${err instanceof Error ? err.message : String(err)}`;
  }
});

exportCsvBtn?.addEventListener('click', () => {
  if (!lastResult?.exceptionsCsv) return;
  const blob = new Blob([lastResult.exceptionsCsv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'agentforge-exceptions-neutralized.csv';
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('btn-run-bench')?.addEventListener('click', async () => {
  const body = document.getElementById('bench-body');
  if (body) body.innerHTML = '<tr><td colspan="4" class="empty-cell">Running 5 iterations per batch size in Web Worker…</td></tr>';
  try {
    const data = await runWorker({ type: 'benchmark', sizes: [100, 2000, 8000] }, 15000);
    if (body) {
      body.innerHTML = data.results
        .map(
          (r) => `
          <tr>
            <td class="mono">${r.rows.toLocaleString()}</td>
            <td class="mono">${r.jsMedianMs.toFixed(2)} ms</td>
            <td class="mono">${r.wasmMedianMs.toFixed(2)} ms</td>
            <td class="mono"><strong>${r.winner}</strong></td>
          </tr>`,
        )
        .join('');
    }
  } catch (err) {
    if (body) body.innerHTML = `<tr><td colspan="4" class="empty-cell">Benchmark error: ${esc(err instanceof Error ? err.message : String(err))}</td></tr>`;
  }
});

// Initialize with Synthetic Q1 & saved session workflow (if any)
loadDataset(Q1_POS_CSV, Q1_INVOICES_CSV, 'Synthetic Q1');
try {
  const saved = sessionStorage.getItem('wasmtastic.agentforge.savedWorkflow.v1');
  if (saved) {
    const parsed = JSON.parse(saved);
    if (validateWorkflow(parsed).length === 0) currentWorkflow = parsed;
  }
} catch {
  // ignore
}
if (!currentWorkflow) buildFromControls();
else renderManifest(currentWorkflow);
