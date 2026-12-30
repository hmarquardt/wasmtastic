import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import { Q1_INVOICES_CSV, Q1_POS_CSV, Q2_INVOICES_CSV, Q2_POS_CSV } from './src/datasets.js';
import { formatCents, parseCsv } from './src/csv.js';
import {
  buildCandidateWorkflow,
  diffWorkflowParams,
  draftWorkflowWithAI,
  getStageParams,
  validateWorkflow,
} from './src/workflow.js';
import { getCapability } from './src/capabilities.js';

defineWtAiConfig();

const poEl = document.getElementById('po-csv');
const invEl = document.getElementById('inv-csv');
const policyEl = document.getElementById('policy-text');
const tolEl = document.getElementById('tol-usd');
const daysEl = document.getElementById('date-days');
const splitEl = document.getElementById('allow-split-po');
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
let cachedWasmBytes = null;
let wasmDownloadInfo = null;

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function syncControlsFromWorkflow(wf) {
  const rec = getStageParams(wf, 'reconcile');
  if (tolEl && typeof rec.toleranceCents === 'number') tolEl.value = (rec.toleranceCents / 100).toFixed(2);
  if (daysEl && typeof rec.dateWindowDays === 'number') daysEl.value = String(rec.dateWindowDays);
  if (splitEl && typeof rec.allowSplitPo === 'boolean') splitEl.checked = rec.allowSplitPo;
}

function renderManifest(wf) {
  if (!capBody || !wf) return;
  capBody.innerHTML = wf.stages
    .map((s) => {
      const meta = getCapability(s.capability);
      return `
        <tr>
          <td class="mono">${esc(s.id)}</td>
          <td class="mono">${esc(s.capability)}</td>
          <td class="mono">${esc(meta?.runtime || 'unknown')}</td>
          <td class="mono digest" title="${esc(s.integrity)}">${esc(s.integrity.slice(0, 22))}&hellip;</td>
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
  const allowSplitPo = splitEl ? splitEl.checked : true;
  currentWorkflow = buildCandidateWorkflow({
    policyText: policyEl?.value || '',
    toleranceCents: tolCents,
    dateWindowDays: dateDays,
    allowSplitPo,
    createdMode: 'manual-controls',
  });
  const errs = validateWorkflow(currentWorkflow);
  if (errs.length > 0) {
    if (wfStatusEl) wfStatusEl.textContent = `Invalid workflow: ${errs.join(' ')}`;
    return;
  }
  renderManifest(currentWorkflow);
  if (wfStatusEl) {
    wfStatusEl.textContent = `Fixed 4-stage pipeline ready (tol ${formatCents(tolCents)}, window ${dateDays}d, splitPO=${allowSplitPo}).`;
  }
}

async function ensureWasmBytes() {
  if (cachedWasmBytes) return { bytes: cachedWasmBytes, info: { ...wasmDownloadInfo, warm: true } };
  const url = '/experiments/agentforge/wasm/reconcile_core.wasm';
  const t0 = performance.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download WASM kernel (HTTP ${res.status})`);
  const buf = await res.arrayBuffer();
  const dlMs = performance.now() - t0;
  let transferBytes = null;
  try {
    const entry = performance.getEntriesByName(new URL(url, window.location.origin).href).at(-1);
    if (entry && Number.isFinite(entry.transferSize) && entry.transferSize > 0) {
      transferBytes = entry.transferSize;
    }
  } catch {
    // ignore timing API restriction
  }
  cachedWasmBytes = buf;
  wasmDownloadInfo = { decodedBytes: buf.byteLength, transferBytes, downloadMs: dlMs, warm: false };
  return { bytes: buf, info: wasmDownloadInfo };
}

function measurePageStaticDownloads() {
  try {
    const origin = window.location.origin;
    const entries = performance
      .getEntriesByType('resource')
      .filter((e) => e.name.startsWith(origin));
    const totalTransfer = entries.reduce((acc, e) => acc + (Number(e.transferSize) || 0), 0);
    return { count: entries.length, transferBytes: totalTransfer };
  } catch {
    return { count: 0, transferBytes: 0 };
  }
}

function runWorker(payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const id = ++reqCounter;
    const worker = new Worker('/experiments/agentforge/src/worker.js', { type: 'module' });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error(`Worker terminated after ${timeoutMs}ms resource limit.`));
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

function renderResults(r, dlInfo) {
  lastResult = r;
  const s = r.summary;
  const excludedTotal = s.dupInvoiceCents + s.unmatchedInvoiceCents + s.dateFlagInvoiceCents;

  document.getElementById('kpi-inv-total').textContent = formatCents(s.totalInvoiceCents);
  document.getElementById('kpi-po-total').textContent = formatCents(s.matchedPoCents);
  document.getElementById('kpi-variance').textContent = formatCents(s.varianceCents);
  document.getElementById('kpi-excluded').textContent = formatCents(excludedTotal);

  document.getElementById('cnt-exact').textContent = String(s.cntExact);
  document.getElementById('cnt-var-ok').textContent = String(s.cntVarOk);
  document.getElementById('cnt-var-flag').textContent = String(s.cntVarFlag);
  document.getElementById('cnt-split').textContent = String(s.cntSplit);
  document.getElementById('cnt-dup').textContent = String(s.cntDup);
  document.getElementById('cnt-unmatched').textContent = String(s.cntUnmatched);
  document.getElementById('cnt-date-flag').textContent = String(s.cntDateFlag);

  if (proofBanner) {
    proofBanner.textContent =
      `${r.invariants.allPassed ? 'PASS' : 'FAIL'} · ${r.invariants.note} · ` +
      `SHA-256 ${r.checksumSha256.slice(0, 24)}… · Worker exec reqs: ${r.workerExecutionRequests}`;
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

  const pageDl = measurePageStaticDownloads();
  document.getElementById('tel-page').textContent =
    `${pageDl.count} same-origin resources (${pageDl.transferBytes > 0 ? `${pageDl.transferBytes.toLocaleString()} B transfer` : 'cached / timing restricted'})`;
  document.getElementById('tel-wasm-dl').textContent =
    `${r.wasmBytes} B decoded${dlInfo?.transferBytes ? ` / ${dlInfo.transferBytes} B transfer` : ''} (${dlInfo?.warm ? 'cached in tab' : `${(dlInfo?.downloadMs ?? 0).toFixed(1)}ms download`}) · SHA-256 ${r.wasmSha256Verified ? 'verified' : 'unverified'}`;
  document.getElementById('tel-egress').textContent =
    `${r.workerExecutionRequests} Worker requests measured during execution (policy: network=none)`;
  const aiSpent = aiConfigEl?.controller?.budgetGuard?.spentMicros ?? 0;
  document.getElementById('tel-cost').textContent =
    `Repeat execution: $0.000000 · Session AI authoring: ${formatMicrosUsd(aiSpent)}`;
  document.getElementById('tel-wasm').textContent =
    `${r.wasmBytes} B binary / ${r.linearMemoryBytes ? `${(r.linearMemoryBytes / 1024).toFixed(0)} KiB linear` : 'JS fallback'}`;
  document.getElementById('tel-latency').textContent =
    `init ${r.wasmInitMs.toFixed(2)}ms (${r.wasmWarm ? 'warm' : 'cold'}) · compute ${r.computeMs.toFixed(2)}ms (${r.engine})`;

  const stampSub = document.getElementById('stamp-sub');
  if (stampSub) stampSub.textContent = `WORKER + ${r.wasmBytes}B i64 WASM`;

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
tolEl?.addEventListener('change', buildFromControls);
daysEl?.addEventListener('change', buildFromControls);
splitEl?.addEventListener('change', buildFromControls);

document.getElementById('btn-ai-draft')?.addEventListener('click', async () => {
  const ctrl = aiConfigEl?.controller;
  if (!ctrl?.credentialStore.getKey()) {
    if (wfStatusEl) {
      wfStatusEl.textContent =
        'No session OpenRouter key configured. Expand "Shared OpenRouter Configuration" below to connect BYOK, or use Build Candidate Workflow (Zero AI).';
    }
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
    syncControlsFromWorkflow(currentWorkflow);
    renderManifest(currentWorkflow);
    if (wfStatusEl) {
      wfStatusEl.textContent = `AI-drafted parameters ready (cost ${formatMicrosUsd(res.usage.costMicros)}, reported=${res.usage.costReported}). Review before executing.`;
    }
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
    syncControlsFromWorkflow(currentWorkflow);
    renderManifest(currentWorkflow);
    if (wfStatusEl) wfStatusEl.textContent = `Imported verified .aflow.json (${parsed.stages.length} fixed stages). Ready for zero-AI replay.`;
  } catch (err) {
    if (wfStatusEl) wfStatusEl.textContent = `Invalid JSON file: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-save-local')?.addEventListener('click', () => {
  if (!currentWorkflow) return;
  try {
    sessionStorage.setItem('wasmtastic.agentforge.savedWorkflow.v2', JSON.stringify(currentWorkflow));
    if (execStatusEl) execStatusEl.textContent = 'Workflow saved in browser tab sessionStorage for replay.';
  } catch (err) {
    if (execStatusEl) execStatusEl.textContent = `Save failed: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById('btn-approve-run')?.addEventListener('click', async () => {
  buildFromControls();
  if (!currentWorkflow || validateWorkflow(currentWorkflow).length > 0) return;
  if (execStatusEl) execStatusEl.textContent = 'Verifying WASM digest and executing in isolated Web Worker…';
  try {
    const { bytes, info } = await ensureWasmBytes();
    const timeoutMs = currentWorkflow.permissions.maxDurationMs;
    const data = await runWorker(
      {
        type: 'execute',
        workflow: currentWorkflow,
        posCsv: poEl.value,
        invoicesCsv: invEl.value,
        wasmBytes: bytes,
      },
      timeoutMs,
    );
    renderResults(data.result, info);
    if (execStatusEl) {
      execStatusEl.textContent = `Completed locally (${data.result.computeMs.toFixed(2)}ms · ${data.result.workerExecutionRequests} Worker reqs).`;
    }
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
    const { bytes } = await ensureWasmBytes();
    const data = await runWorker({ type: 'benchmark', sizes: [100, 2000, 8000], wasmBytes: bytes }, 15000);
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

// Initialize with Synthetic Q1 & saved session workflow (if valid v0.2)
loadDataset(Q1_POS_CSV, Q1_INVOICES_CSV, 'Synthetic Q1');
try {
  const saved = sessionStorage.getItem('wasmtastic.agentforge.savedWorkflow.v2');
  if (saved) {
    const parsed = JSON.parse(saved);
    if (validateWorkflow(parsed).length === 0) {
      currentWorkflow = parsed;
      syncControlsFromWorkflow(currentWorkflow);
    }
  }
} catch {
  // ignore
}
if (!currentWorkflow) buildFromControls();
else renderManifest(currentWorkflow);
