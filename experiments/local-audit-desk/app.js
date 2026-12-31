import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import { setupOnboarding, waitForCondition } from '/assets/lib/workbench-kit/index.js';
import { AuditEngine } from './src/duckdb-engine.js';
import {
  buildWorkflow,
  detectFormat,
  displayValue,
  formatBytes,
  formatMs,
  median,
  normalizeDatasetName,
  paginate,
  parseWorkflowJson,
  percentile,
  rowsToCsv,
  serializeWorkflow,
  slugifyWorkflowId,
  sortRows,
  validateRequiredSchemas,
  validateSqlPolicy,
  validateWorkflow,
} from './src/workflow.js';

defineWtAiConfig();

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const SESSION_WORKFLOW_KEY = 'wasmtastic.localaudit.workflows.v1';
const SESSION_HISTORY_KEY = 'wasmtastic.localaudit.history.v1';
const MAX_HISTORY = 25;

function sessionGet(key, fallback) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function sessionSet(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable or quota exceeded; app remains functional in memory
  }
}

const DEMO_DATASETS = [
  { name: 'sales_orders', file: 'sales_orders.csv', format: 'csv' },
  { name: 'inventory_snapshots', file: 'inventory_snapshots.csv', format: 'csv' },
  { name: 'ledger_transactions', file: 'ledger_transactions.csv', format: 'csv' },
  { name: 'crm_accounts', file: 'crm_accounts.json', format: 'json' },
  { name: 'customer_profiles', file: 'customer_profiles.parquet', format: 'parquet' },
];

const DEMO_SCHEMAS = {
  sales_orders: [
    ['order_id', 'BIGINT'], ['order_date', 'DATE'], ['customer_id', 'VARCHAR'], ['region', 'VARCHAR'],
    ['product', 'VARCHAR'], ['quantity', 'BIGINT'], ['unit_price', 'DOUBLE'], ['unit_cost', 'DOUBLE'],
    ['discount_pct', 'DOUBLE'], ['sales_rep', 'VARCHAR'],
  ],
  inventory_snapshots: [
    ['snapshot_date', 'DATE'], ['warehouse', 'VARCHAR'], ['sku', 'VARCHAR'], ['product_name', 'VARCHAR'],
    ['category', 'VARCHAR'], ['system_qty', 'BIGINT'], ['counted_qty', 'BIGINT'], ['unit_cost', 'DOUBLE'],
    ['reorder_point', 'BIGINT'],
  ],
  ledger_transactions: [
    ['txn_id', 'VARCHAR'], ['txn_date', 'DATE'], ['account', 'VARCHAR'], ['vendor', 'VARCHAR'],
    ['amount', 'DOUBLE'], ['currency', 'VARCHAR'], ['invoice_ref', 'VARCHAR'], ['payment_method', 'VARCHAR'],
    ['memo', 'VARCHAR'], ['is_manual', 'BOOLEAN'],
  ],
  crm_accounts: [
    ['customer_id', 'VARCHAR'], ['customer_name', 'VARCHAR'], ['segment', 'VARCHAR'], ['industry', 'VARCHAR'],
    ['region', 'VARCHAR'], ['account_owner', 'VARCHAR'], ['signup_date', 'DATE'], ['credit_limit', 'BIGINT'],
    ['account_status', 'VARCHAR'],
  ],
  customer_profiles: [
    ['customer_id', 'VARCHAR'], ['loyalty_tier', 'VARCHAR'], ['acquisition_channel', 'VARCHAR'],
    ['churn_risk_score', 'BIGINT'], ['last_contact_date', 'DATE'],
  ],
};

function requirement(datasetName) {
  return {
    name: datasetName,
    columns: (DEMO_SCHEMAS[datasetName] || []).map(([name, type]) => ({ name, type })),
  };
}

const EXAMPLES = [
  {
    id: 'monthly-margin-region',
    title: 'Monthly gross margin by region',
    description: 'Revenue, cost, margin and margin percentage grouped by month and region.',
    datasets: ['sales_orders'],
    sql: `SELECT strftime(order_date, '%Y-%m') AS month,
       region,
       COUNT(*) AS orders,
       ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100.0)), 2) AS revenue,
       ROUND(SUM(quantity * unit_cost), 2) AS cost,
       ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100.0)) - SUM(quantity * unit_cost), 2) AS gross_margin,
       ROUND(100.0 * (SUM(quantity * unit_price * (1 - discount_pct / 100.0)) - SUM(quantity * unit_cost))
             / NULLIF(SUM(quantity * unit_price * (1 - discount_pct / 100.0)), 0), 1) AS margin_pct
FROM sales_orders
GROUP BY 1, 2
ORDER BY month, region`,
  },
  {
    id: 'customer-revenue-loyalty',
    title: 'Customer revenue, rank and loyalty tier',
    description: 'Joins sales orders with customer profiles and uses window functions for share and rank.',
    datasets: ['sales_orders', 'customer_profiles'],
    sql: `WITH totals AS (
  SELECT customer_id,
         COUNT(*) AS orders,
         ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100.0)), 2) AS revenue
  FROM sales_orders
  GROUP BY customer_id
)
SELECT t.customer_id,
       p.loyalty_tier,
       p.acquisition_channel,
       t.orders,
       t.revenue,
       ROUND(100.0 * t.revenue / SUM(t.revenue) OVER (), 1) AS revenue_share_pct,
       RANK() OVER (ORDER BY t.revenue DESC) AS revenue_rank
FROM totals t
JOIN customer_profiles p USING (customer_id)
ORDER BY t.revenue DESC`,
  },
  {
    id: 'inventory-discrepancies',
    title: 'Inventory count discrepancies',
    description: 'Finds counted-vs-system differences, values the impact, and flags reorder risk.',
    datasets: ['inventory_snapshots'],
    sql: `SELECT snapshot_date,
       warehouse,
       sku,
       product_name,
       system_qty,
       counted_qty,
       counted_qty - system_qty AS variance_units,
       ROUND((counted_qty - system_qty) * unit_cost, 2) AS variance_value,
       CASE WHEN counted_qty < reorder_point THEN 'reorder' ELSE 'ok' END AS stock_signal
FROM inventory_snapshots
WHERE counted_qty <> system_qty
ORDER BY ABS((counted_qty - system_qty) * unit_cost) DESC`,
  },
  {
    id: 'duplicate-transactions',
    title: 'Duplicate transaction candidates',
    description: 'Groups ledger entries by vendor, invoice reference and amount to surface repeated payments.',
    datasets: ['ledger_transactions'],
    sql: `SELECT vendor,
       invoice_ref,
       amount,
       COUNT(*) AS occurrences,
       MIN(txn_date) AS first_date,
       MAX(txn_date) AS last_date,
       STRING_AGG(txn_id, ', ' ORDER BY txn_id) AS txn_ids
FROM ledger_transactions
GROUP BY vendor, invoice_ref, amount
HAVING COUNT(*) > 1
ORDER BY amount DESC, occurrences DESC`,
  },
  {
    id: 'transaction-anomalies',
    title: 'Manual and unusual transactions',
    description: 'Uses window statistics per vendor to flag manual, high-value and statistical outliers.',
    datasets: ['ledger_transactions'],
    sql: `WITH vendor_stats AS (
  SELECT *,
         AVG(amount) OVER (PARTITION BY vendor) AS vendor_avg,
         STDDEV_POP(amount) OVER (PARTITION BY vendor) AS vendor_std
  FROM ledger_transactions
)
SELECT txn_id,
       txn_date,
       vendor,
       account,
       amount,
       payment_method,
       is_manual,
       ROUND(vendor_avg, 2) AS vendor_avg,
       ROUND((amount - vendor_avg) / NULLIF(vendor_std, 0), 2) AS z_score,
       CASE WHEN is_manual THEN 'manual'
            WHEN amount > 5000 THEN 'high value'
            ELSE 'vendor outlier' END AS review_reason
FROM vendor_stats
WHERE is_manual
   OR amount > 5000
   OR (vendor_std > 0 AND amount > vendor_avg + 2 * vendor_std)
ORDER BY amount DESC`,
  },
  {
    id: 'cross-system-accounts',
    title: 'Cross-system customer account join',
    description: 'Joins CSV sales, JSON CRM accounts and Parquet customer profiles across systems.',
    datasets: ['sales_orders', 'crm_accounts', 'customer_profiles'],
    sql: `WITH sales AS (
  SELECT customer_id,
         COUNT(*) AS orders,
         ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100.0)), 2) AS revenue
  FROM sales_orders
  GROUP BY customer_id
)
SELECT c.customer_id,
       c.customer_name,
       c.segment,
       c.region,
       c.account_owner,
       p.loyalty_tier,
       p.churn_risk_score,
       COALESCE(s.orders, 0) AS orders,
       COALESCE(s.revenue, 0) AS revenue,
       c.credit_limit
FROM crm_accounts c
LEFT JOIN customer_profiles p USING (customer_id)
LEFT JOIN sales s USING (customer_id)
ORDER BY c.segment, revenue DESC`,
  },
].map((ex) => ({
  ...ex,
  requiredDatasets: ex.datasets.map(requirement),
  createdWith: { mode: 'example', model: null },
  schema: 'wasmtastic.audit-workflow/v0.1',
}));

const BENCHMARK_SQL = `SELECT region,
       strftime(order_date, '%Y-%m') AS month,
       COUNT(*) AS orders,
       ROUND(SUM(quantity * unit_price * (1 - discount_pct / 100.0)), 2) AS revenue,
       RANK() OVER (PARTITION BY region ORDER BY SUM(quantity * unit_price * (1 - discount_pct / 100.0)) DESC) AS month_rank
FROM sales_orders
GROUP BY 1, 2
ORDER BY region, month`;

const state = {
  engine: new AuditEngine(),
  init: null,
  ready: false,
  busy: false,
  datasets: new Map(),
  workflows: sessionGet(SESSION_WORKFLOW_KEY, []).filter((w) => validateWorkflow(w).length === 0),
  history: sessionGet(SESSION_HISTORY_KEY, []).slice(0, MAX_HISTORY),
  lastResult: null,
  sort: { column: null, direction: 'asc' },
  page: 1,
  pageSize: 25,
  aiDraft: null,
};

function setStatus(el, message, kind = '') {
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
}

function datasetMapForValidation() {
  return state.datasets;
}

function renderDatasets() {
  const list = $('dataset-list');
  const count = $('dataset-count');
  if (count) count.textContent = String(state.datasets.size);
  if (!list) return;
  if (state.datasets.size === 0) {
    list.innerHTML = '<p class="lad-empty-note">No datasets imported yet. Drop a CSV, JSON or Parquet file above, or load the demo workspace.</p>';
    return;
  }
  const cards = Array.from(state.datasets.values()).map((ds) => {
    const colRows = ds.columns
      .map(
        (c) =>
          `<tr><td class="mono">${esc(c.name)}</td><td class="mono">${esc(c.type)}</td><td class="mono">${esc(c.nulls)}</td><td class="mono">${esc(c.distinct)}</td></tr>`,
      )
      .join('');
    return `<article class="lad-dataset-card" data-dataset="${esc(ds.name)}">
      <div class="lad-dataset-top">
        <span class="lad-dataset-name">${esc(ds.name)}</span>
        <span class="lad-dataset-meta mono">${esc(ds.format)} &middot; ${esc(ds.rowCount ?? '?')} rows &middot; ${esc(formatBytes(ds.bytes))}</span>
      </div>
      <table class="lad-schema-table" aria-label="Schema and profile for ${esc(ds.name)}">
        <thead><tr><th scope="col">Column</th><th scope="col">Type</th><th scope="col">Nulls</th><th scope="col">Distinct</th></tr></thead>
        <tbody>${colRows}</tbody>
      </table>
      <div class="lad-dataset-actions">
        <button type="button" class="lad-btn lad-btn-small" data-remove-dataset="${esc(ds.name)}">Remove ${esc(ds.name)}</button>
      </div>
    </article>`;
  });
  list.innerHTML = cards.join('');
  for (const btn of list.querySelectorAll('[data-remove-dataset]')) {
    btn.addEventListener('click', async () => {
      const name = btn.getAttribute('data-remove-dataset');
      await removeDataset(name);
    });
  }
}

function renderExamples() {
  const host = $('example-list');
  if (!host) return;
  host.innerHTML = EXAMPLES.map((ex) => {
    const validation = validateRequiredSchemas(ex, datasetMapForValidation());
    const status = validation.ok
      ? `<span class="lad-status is-ok">Ready &middot; ${ex.datasets.length} dataset${ex.datasets.length === 1 ? '' : 's'} validated</span>`
      : `<span class="lad-status is-error">${esc(validation.errors[0])}</span>`;
    return `<article class="lad-example-item">
      <h4>${esc(ex.title)}</h4>
      <p>${esc(ex.description)}</p>
      <p class="mono">${esc(ex.datasets.join(' &middot; '))}</p>
      ${status}
      <div class="lad-example-actions">
        <button type="button" class="lad-btn lad-btn-small" data-example-run="${esc(ex.id)}">Load &amp; run</button>
        <button type="button" class="lad-btn lad-btn-small" data-example-load="${esc(ex.id)}">Load SQL</button>
      </div>
    </article>`;
  }).join('');
  host.querySelectorAll('[data-example-run]').forEach((btn) =>
    btn.addEventListener('click', () => runExample(btn.getAttribute('data-example-run'), true)),
  );
  host.querySelectorAll('[data-example-load]').forEach((btn) =>
    btn.addEventListener('click', () => runExample(btn.getAttribute('data-example-load'), false)),
  );
}

async function runExample(id, execute) {
  const ex = EXAMPLES.find((e) => e.id === id);
  if (!ex) return;
  const validation = validateRequiredSchemas(ex, datasetMapForValidation());
  if (!validation.ok) {
    setStatus($('query-status'), `Cannot load example: ${validation.errors.join(' ')}`, 'error');
    return;
  }
  $('sql-editor').value = ex.sql;
  if (execute) await executeSql(ex.sql, { source: `example:${ex.id}` });
}

function renderWorkflows() {
  const host = $('workflow-list');
  if (!host) return;
  const saved = state.workflows;
  if (saved.length === 0) {
    host.innerHTML = '<p class="lad-empty-note">No saved recipes yet. Write or load SQL, name it above, and save. Import a portable workflow JSON to validate its required datasets and replay it.</p>';
    return;
  }
  host.innerHTML = saved
    .map((wf) => {
      const validation = validateRequiredSchemas(wf, datasetMapForValidation());
      const reqs = (wf.requiredDatasets || []).map((r) => `${r.name}`).join(', ') || 'none';
      return `<article class="lad-workflow-card${validation.ok ? '' : ' is-invalid'}" data-workflow="${esc(wf.id)}">
        <p class="lad-workflow-title">${esc(wf.name)}</p>
        <p class="lad-workflow-meta mono">${esc(wf.id)} &middot; requires: ${esc(reqs)} &middot; ${esc(wf.createdWith?.mode || 'manual-sql')}</p>
        ${validation.ok ? '<p class="lad-workflow-meta">Schema validation passed against loaded datasets.</p>' : `<p class="lad-workflow-error">${esc(validation.errors.join(' '))}</p>`}
        <div class="lad-workflow-actions">
          <button type="button" class="lad-btn lad-btn-small" data-workflow-replay="${esc(wf.id)}"${validation.ok ? '' : ' disabled'}>Replay</button>
          <button type="button" class="lad-btn lad-btn-small" data-workflow-load="${esc(wf.id)}">Load SQL</button>
          <button type="button" class="lad-btn lad-btn-small" data-workflow-export="${esc(wf.id)}">Export</button>
          <button type="button" class="lad-btn lad-btn-small" data-workflow-delete="${esc(wf.id)}">Delete</button>
        </div>
      </article>`;
    })
    .join('');
  host.querySelectorAll('[data-workflow-replay]').forEach((btn) =>
    btn.addEventListener('click', () => replayWorkflow(btn.getAttribute('data-workflow-replay'))),
  );
  host.querySelectorAll('[data-workflow-load]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const wf = state.workflows.find((w) => w.id === btn.getAttribute('data-workflow-load'));
      if (wf) $('sql-editor').value = wf.sql;
    }),
  );
  host.querySelectorAll('[data-workflow-export]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const wf = state.workflows.find((w) => w.id === btn.getAttribute('data-workflow-export'));
      if (wf) downloadFile(`${wf.id}.audit-workflow.json`, serializeWorkflow(wf), 'application/json');
    }),
  );
  host.querySelectorAll('[data-workflow-delete]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-workflow-delete');
      state.workflows = state.workflows.filter((w) => w.id !== id);
      sessionSet(SESSION_WORKFLOW_KEY, state.workflows);
      setStatus($('workflow-status'), `Removed workflow ${id}.`);
      renderWorkflows();
    }),
  );
}

async function replayWorkflow(id) {
  const wf = state.workflows.find((w) => w.id === id);
  if (!wf) return;
  const validation = validateRequiredSchemas(wf, datasetMapForValidation());
  if (!validation.ok) {
    setStatus($('workflow-status'), `Replay blocked: ${validation.errors.join(' ')}`, 'error');
    renderWorkflows();
    return;
  }
  $('sql-editor').value = wf.sql;
  setStatus($('workflow-status'), `Replaying workflow "${wf.name}" without AI inference.`, 'ok');
  await executeSql(wf.sql, { source: `workflow:${wf.id}` });
}

function addHistory(entry) {
  state.history.unshift({ ...entry, at: new Date().toISOString() });
  state.history = state.history.slice(0, MAX_HISTORY);
  sessionSet(SESSION_HISTORY_KEY, state.history);
  renderHistory();
}

function renderHistory() {
  const host = $('history-list');
  const count = $('history-count');
  if (count) count.textContent = String(state.history.length);
  if (!host) return;
  if (state.history.length === 0) {
    host.innerHTML = '<p class="lad-empty-note">Queries run in this tab appear here for quick reuse.</p>';
    return;
  }
  host.innerHTML = state.history
    .map(
      (h, i) =>
        `<button type="button" class="lad-history-item" data-history="${i}">
          <span>${esc((h.sql || '').replace(/\s+/g, ' ').slice(0, 130))}${(h.sql || '').length > 130 ? '…' : ''}</span>
          <span class="lad-history-meta">${esc(h.ok ? 'ok' : 'error')} &middot; ${esc(h.rows ?? 0)} rows &middot; ${esc(h.ms != null ? formatMs(h.ms) : '—')} &middot; ${esc(h.source || 'manual')} &middot; ${esc(h.at.slice(11, 19))}</span>
        </button>`,
    )
    .join('');
  host.querySelectorAll('[data-history]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const h = state.history[Number(btn.getAttribute('data-history'))];
      if (h) $('sql-editor').value = h.sql;
    }),
  );
}

function sortedResultRows() {
  if (!state.lastResult) return [];
  const rows = state.lastResult.rows;
  if (!state.sort.column) return rows;
  return sortRows(rows, state.sort.column, state.sort.direction);
}

function renderResults() {
  const head = $('results-head');
  const body = $('results-body');
  const meta = $('results-meta');
  const controls = $('results-controls');
  const exportCsv = $('btn-export-csv');
  const exportParquet = $('btn-export-parquet');
  if (!state.lastResult) {
    if (meta) meta.textContent = 'Run a query to see results.';
    if (controls) controls.hidden = true;
    if (exportCsv) exportCsv.disabled = true;
    if (exportParquet) exportParquet.disabled = true;
    return;
  }
  const result = state.lastResult;
  const rows = sortedResultRows();
  const page = paginate(rows, state.page, state.pageSize);
  state.page = page.page;
  if (meta) {
    meta.textContent = `${result.rows.length} row${result.rows.length === 1 ? '' : 's'} · ${result.columns.length} column${result.columns.length === 1 ? '' : 's'} · ${formatMs(result.elapsedMs)} local query ${result.sortNote || ''}`.trim();
  }
  if (controls) controls.hidden = false;
  $('page-info').textContent = `Page ${page.page} of ${page.totalPages} (rows ${page.total === 0 ? 0 : page.start + 1}–${Math.min(page.start + page.pageSize, page.total)})`;
  $('page-prev').disabled = page.page <= 1;
  $('page-next').disabled = page.page >= page.totalPages;
  if (exportCsv) exportCsv.disabled = result.rows.length === 0;
  if (exportParquet) exportParquet.disabled = result.rows.length === 0;

  const sortIndicator = (name) => {
    if (state.sort.column !== name) return '↕';
    return state.sort.direction === 'asc' ? '↑' : '↓';
  };
  if (head) {
    head.innerHTML = `<tr>${result.columns
      .map(
        (c) =>
          `<th scope="col"><button type="button" class="lad-sort-btn" data-sort="${esc(c.name)}" aria-label="Sort by ${esc(c.name)}"><span>${esc(c.name)}</span><span class="lad-sort-indicator">${sortIndicator(c.name)}</span></button></th>`,
      )
      .join('')}</tr>`;
    head.querySelectorAll('[data-sort]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const col = btn.getAttribute('data-sort');
        if (state.sort.column === col) {
          state.sort.direction = state.sort.direction === 'asc' ? 'desc' : 'asc';
        } else {
          state.sort.column = col;
          state.sort.direction = 'asc';
        }
        state.page = 1;
        renderResults();
      }),
    );
  }
  if (body) {
    if (page.rows.length === 0) {
      body.innerHTML = '<tr><td class="lad-empty-cell" colspan="1">Query returned zero rows.</td></tr>';
    } else {
      body.innerHTML = page.rows
        .map(
          (row) =>
            `<tr>${result.columns.map((c) => `<td>${esc(displayValue(row[c.name]))}</td>`).join('')}</tr>`,
        )
        .join('');
    }
  }
}

async function executeSql(sql, { source = 'manual' } = {}) {
  if (!state.ready) {
    setStatus($('query-status'), 'Engine is still initializing. Try again in a moment.', 'error');
    return;
  }
  if (state.busy) return;
  const policy = validateSqlPolicy(sql);
  if (!policy.ok) {
    setStatus($('query-status'), `SQL blocked: ${policy.errors.join(' ')}`, 'error');
    return;
  }
  state.busy = true;
  setStatus($('query-status'), 'Running query locally in isolated Worker…');
  try {
    const result = await state.engine.executeUserQuery(sql);
    state.lastResult = { ...result, sql: sql.trim() };
    state.sort = { column: null, direction: 'asc' };
    state.page = 1;
    addHistory({ sql: sql.trim(), ok: true, ms: result.elapsedMs, rows: result.rows.length, source });
    renderResults();
    setStatus($('query-status'), `Completed locally in ${formatMs(result.elapsedMs)} · ${result.rows.length} rows.`, 'ok');
    $('tel-query').textContent = `${formatMs(result.elapsedMs)} · ${result.rows.length} rows · ${esc(source)}`;
    await updateMemoryTelemetry();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addHistory({ sql: sql.trim(), ok: false, ms: null, rows: 0, source, error: msg.slice(0, 200) });
    setStatus($('query-status'), `Query failed: ${msg}`, 'error');
  } finally {
    state.busy = false;
  }
}

async function updateMemoryTelemetry() {
  const el = $('tel-memory');
  if (!el) return;
  const parts = [];
  try {
    const dbMem = await state.engine.getMemoryUsage();
    if (dbMem) {
      if (dbMem.memoryUsage) parts.push(`DuckDB ${dbMem.memoryUsage}`);
      if (dbMem.memoryLimit) parts.push(`limit ${dbMem.memoryLimit}`);
    }
  } catch {
    // ignore
  }
  if (typeof performance !== 'undefined' && performance.memory) {
    const m = performance.memory;
    if (Number.isFinite(m.usedJSHeapSize)) parts.push(`JS heap ${formatBytes(m.usedJSHeapSize)}`);
    if (Number.isFinite(m.jsHeapSizeLimit)) parts.push(`heap limit ${formatBytes(m.jsHeapSizeLimit)}`);
  }
  parts.push('exact WASM linear memory not exposed by DuckDB-Wasm');
  el.textContent = parts.join(' · ');
}

function downloadFile(filename, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileBaseName(filename) {
  return String(filename || '').replace(/\.[^.]+$/, '');
}

async function importFiles(fileList) {
  if (!state.ready) {
    setStatus($('dataset-status'), 'Engine is still initializing. Try importing again in a moment.', 'error');
    return;
  }
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  const results = [];
  const usedInBatch = new Set();
  for (const file of files) {
    const format = detectFormat(file.name);
    if (!format) {
      results.push(`Unsupported file type: ${file.name} (use CSV, JSON or Parquet).`);
      continue;
    }
    let name = normalizeDatasetName(file.name);
    if (usedInBatch.has(name)) {
      let i = 2;
      while (usedInBatch.has(`${name}_${i}`)) i += 1;
      name = `${name}_${i}`;
    }
    usedInBatch.add(name);
    try {
      setStatus($('dataset-status'), `Importing ${file.name} locally…`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const meta = await state.engine.loadDataset({ name, format, bytes, filename: file.name });
      const replacing = state.datasets.has(meta.name);
      state.datasets.set(meta.name, meta);
      renderDatasets();
      renderExamples();
      renderWorkflows();
      results.push(`${replacing ? 'Replaced' : 'Loaded'} ${meta.name} (${meta.rowCount ?? '?'} rows, ${meta.columns.length} columns)`);
    } catch (err) {
      results.push(`Failed ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await validateAllAfterDatasetChange();
  setStatus($('dataset-status'), results.join(' · '), 'ok');
  await updateMemoryTelemetry();
}

async function loadDemoWorkspace({ runFirstExample = false } = {}) {
  if (!state.ready) return;
  setStatus($('dataset-status'), 'Loading synthetic demo datasets locally…');
  const failures = [];
  for (const demo of DEMO_DATASETS) {
    try {
      const res = await fetch(`/experiments/local-audit-desk/datasets/${demo.file}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const meta = await state.engine.loadDataset({
        name: demo.name,
        format: demo.format,
        bytes,
        filename: demo.file,
      });
      state.datasets.set(meta.name, meta);
    } catch (err) {
      failures.push(`${demo.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  renderDatasets();
  renderExamples();
  renderWorkflows();
  await validateAllAfterDatasetChange();
  if (failures.length) {
    setStatus($('dataset-status'), `Demo workspace partially loaded: ${failures.join('; ')}`, 'error');
  } else {
    setStatus($('dataset-status'), `Loaded ${DEMO_DATASETS.length} synthetic datasets (${Array.from(state.datasets.values()).reduce((a, d) => a + (d.rowCount || 0), 0)} rows) and profiled all columns.`, 'ok');
  }
  await updateMemoryTelemetry();
  if (runFirstExample && EXAMPLES.length > 0) {
    await runExample(EXAMPLES[0].id, true);
  }
}

async function validateAllAfterDatasetChange() {
  renderExamples();
  renderWorkflows();
  if (state.workflows.length > 0) {
    const invalid = state.workflows.filter((w) => !validateRequiredSchemas(w, datasetMapForValidation()).ok);
    setStatus(
      $('workflow-status'),
      invalid.length === 0
        ? 'All saved workflows match their required dataset schemas.'
        : `${invalid.length} saved workflow(s) have missing or incompatible dataset schemas.`,
      invalid.length ? 'error' : 'ok',
    );
  }
}

async function removeDataset(name) {
  if (!state.datasets.has(name)) return;
  try {
    await state.engine.dropDataset(name);
  } catch {
    // table may already be gone
  }
  state.datasets.delete(name);
  renderDatasets();
  renderExamples();
  renderWorkflows();
  await validateAllAfterDatasetChange();
  setStatus($('dataset-status'), `Removed dataset ${name}. Dependent workflows will show validation errors until replaced.`);
}

function saveCurrentWorkflow() {
  const nameInput = $('workflow-name');
  const sql = $('sql-editor').value;
  const name = (nameInput?.value || '').trim();
  if (!name) {
    setStatus($('workflow-status'), 'Enter a recipe name before saving.', 'error');
    return;
  }
  const policy = validateSqlPolicy(sql);
  if (!policy.ok) {
    setStatus($('workflow-status'), `Cannot save SQL: ${policy.errors.join(' ')}`, 'error');
    return;
  }
  const datasets = Array.from(state.datasets.values());
  const baseId = slugifyWorkflowId(name);
  let id = baseId;
  let n = 2;
  while (state.workflows.some((w) => w.id === id)) {
    id = `${baseId}-${n}`;
    n += 1;
  }
  const wf = buildWorkflow({
    id,
    name,
    sql,
    datasets,
    createdWith: { mode: 'manual-sql', model: null },
  });
  const errors = validateWorkflow(wf);
  if (errors.length) {
    setStatus($('workflow-status'), `Workflow validation failed: ${errors.join(' ')}`, 'error');
    return;
  }
  if (wf.requiredDatasets.length === 0) {
    setStatus($('workflow-status'), 'Workflow must reference at least one imported dataset in FROM/JOIN to declare its required schema.', 'error');
    return;
  }
  state.workflows.push(wf);
  sessionSet(SESSION_WORKFLOW_KEY, state.workflows);
  if (nameInput) nameInput.value = '';
  setStatus($('workflow-status'), `Saved workflow "${wf.name}" with ${wf.requiredDatasets.length} required dataset schema(s). Replay is AI-free and local.`, 'ok');
  renderWorkflows();
}

async function handleWorkflowImport(file) {
  if (!file) return;
  if (file.size > 256 * 1024) {
    setStatus($('workflow-status'), 'Workflow file exceeds 256 KiB limit.', 'error');
    return;
  }
  const text = await file.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    setStatus($('workflow-status'), `Invalid workflow JSON: ${err.message}`, 'error');
    return;
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const added = [];
  const errors = [];
  for (const item of items) {
    const errs = validateWorkflow(item);
    if (errs.length) {
      errors.push(errs.join(' '));
      continue;
    }
    const wf = { ...item, createdWith: item.createdWith || { mode: 'imported', model: null } };
    let id = wf.id;
    let n = 2;
    while (state.workflows.some((w) => w.id === id)) {
      id = `${wf.id}-${n}`;
      n += 1;
    }
    wf.id = id;
    state.workflows.push(wf);
    added.push(wf.name);
  }
  if (added.length) {
    sessionSet(SESSION_WORKFLOW_KEY, state.workflows);
    renderWorkflows();
    await validateAllAfterDatasetChange();
    setStatus($('workflow-status'), `Imported workflow(s): ${added.join(', ')}. ${errors.length ? `Rejected: ${errors.join(' ')}` : 'Required schemas validated against loaded datasets.'}`, errors.length ? 'error' : 'ok');
  } else {
    setStatus($('workflow-status'), `Import rejected: ${errors.join(' ')}`, 'error');
  }
}

function exportRecipes() {
  if (state.workflows.length === 0) {
    setStatus($('workflow-status'), 'No saved workflows to export yet.', 'error');
    return;
  }
  const payload = state.workflows.length === 1 ? state.workflows[0] : state.workflows;
  downloadFile('local-audit-workflows.json', JSON.stringify(payload, null, 2) + '\n', 'application/json');
  setStatus($('workflow-status'), `Exported ${state.workflows.length} saved workflow definition(s).`, 'ok');
}

async function exportCsv() {
  if (!state.lastResult) return;
  const rows = sortedResultRows();
  const csv = rowsToCsv(state.lastResult.columns, rows);
  downloadFile('local-audit-result.csv', csv, 'text/csv;charset=utf-8');
  setStatus($('query-status'), `Exported CSV (${rows.length} rows, formula-neutralized).`, 'ok');
}

async function exportParquet() {
  if (!state.lastResult) return;
  try {
    setStatus($('query-status'), 'Generating Parquet export locally…');
    const bytes = await state.engine.exportParquet(state.lastResult.sql);
    downloadFile('local-audit-result.parquet', new Blob([bytes], { type: 'application/octet-stream' }));
    setStatus($('query-status'), `Exported Parquet (${formatBytes(bytes.byteLength)}).`, 'ok');
  } catch (err) {
    setStatus($('query-status'), `Parquet export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

async function runBenchmark() {
  if (!state.ready || state.busy) return;
  const btn = $('btn-run-benchmark');
  const el = $('tel-benchmark');
  if (btn) btn.disabled = true;
  const times = [];
  try {
    for (let i = 0; i < 5; i += 1) {
      const res = await state.engine.executeUserQuery(BENCHMARK_SQL);
      times.push(res.elapsedMs);
      if (el) el.textContent = `running ${i + 1}/5 · ${formatMs(res.elapsedMs)}`;
    }
    const med = median(times);
    const p95 = percentile(times, 95);
    if (el) el.textContent = `median ${formatMs(med)} · p95 ${formatMs(p95)} · ${times.map((t) => t.toFixed(1)).join(', ')} ms (5 local runs)`;
  } catch (err) {
    if (el) el.textContent = `benchmark failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function buildAiSchemaContext(datasets, includeSamples, samples = {}) {
  const schemaLines = datasets.map(
    (ds) => `${ds.name} (${ds.columns.map((c) => `${c.name} ${c.type}`).join(', ')})`,
  );
  if (!includeSamples) return `Available datasets (schema only):\n${schemaLines.join('\n')}`;
  return `Available datasets (schema + user-approved sample rows):\n${schemaLines.join('\n')}\n\nSample rows:\n${JSON.stringify(samples, null, 2)}`;
}

async function generateAiDraft() {
  const aiEl = $('lad-ai-config');
  const controller = aiEl?.controller;
  const question = ($('ai-question')?.value || '').trim();
  if (state.datasets.size === 0) {
    setStatus($('ai-status'), 'Import or load at least one dataset before asking AI to draft SQL.', 'error');
    return;
  }
  if (!question) {
    setStatus($('ai-status'), 'Enter a question about your data first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. Manual SQL works without AI; expand OpenRouter configuration to add a BYOK test key.', 'error');
    return;
  }
  const datasets = Array.from(state.datasets.values());
  const includeSamples = Boolean($('ai-include-samples')?.checked);
  let samples = {};
  if (includeSamples) {
    for (const ds of datasets) {
      samples[ds.name] = await state.engine.sampleRows(ds.name, 3);
    }
  }
  const schemaContext = buildAiSchemaContext(datasets, includeSamples, samples);
  const requestSchema = {
    name: 'local_audit_sql_draft',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['sql', 'explanation'],
      properties: {
        sql: { type: 'string', minLength: 8, maxLength: 8000 },
        explanation: { type: 'string', minLength: 12, maxLength: 1500 },
      },
    },
  };
  $('btn-ai-generate').disabled = true;
  setStatus($('ai-status'), 'Generating SQL draft via experimental BYOK OpenRouter (schema metadata only by default)…');
  try {
    const res = await controller.provider.complete({
      model: controller.activeModel(),
      temperature: 0,
      maxOutputTokens: 700,
      reasoningDisabled: true,
      messages: [
        {
          role: 'system',
          content:
            'You write safe DuckDB analytical SQL. Use only the provided dataset and column names. Return a single SELECT or WITH query. Never use INSTALL, LOAD, ATTACH, COPY, PRAGMA, SET, read_csv, read_json, read_parquet, file paths, URLs or multiple statements. Explain the approach in plain language.',
        },
        { role: 'user', content: `${schemaContext}\n\nQuestion: ${question}` },
      ],
      responseSchema: requestSchema,
    });
    if (!res.ok) {
      setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error');
      return;
    }
    const sql = String(res.parsed?.sql || '').trim();
    const explanation = String(res.parsed?.explanation || '').trim();
    const policy = validateSqlPolicy(sql);
    state.aiDraft = { sql, explanation, usage: res.usage };
    $('ai-output').hidden = false;
    $('ai-explanation').textContent = explanation;
    $('ai-draft-sql').value = sql;
    $('ai-cost').textContent = `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}). Not executed yet.`;
    if (!policy.ok) {
      $('btn-ai-approve-run').disabled = true;
      setStatus($('ai-status'), `Generated SQL was blocked by local safety policy: ${policy.errors.join(' ')}`, 'error');
    } else {
      $('btn-ai-approve-run').disabled = false;
      setStatus($('ai-status'), 'SQL draft ready for review. It has NOT been executed; approve below to run it.', 'ok');
    }
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

async function approveAiDraft() {
  const sql = ($('ai-draft-sql')?.value || '').trim();
  const policy = validateSqlPolicy(sql);
  if (!policy.ok) {
    setStatus($('ai-status'), `Cannot run draft: ${policy.errors.join(' ')}`, 'error');
    $('btn-ai-approve-run').disabled = true;
    return;
  }
  $('sql-editor').value = sql;
  setStatus($('ai-status'), 'Approved. Running generated SQL locally in the isolated Worker.', 'ok');
  await executeSql(sql, { source: 'ai-approved' });
}

function wireEvents() {
  const drop = $('drop-zone');
  const fileInput = $('file-input');
  if (fileInput) {
    fileInput.addEventListener('change', async (e) => {
      await importFiles(e.target.files);
      fileInput.value = '';
    });
  }
  if (drop) {
    for (const evt of ['dragenter', 'dragover']) {
      drop.addEventListener(evt, (e) => {
        e.preventDefault();
        drop.classList.add('is-dragging');
      });
    }
    for (const evt of ['dragleave', 'dragend', 'drop']) {
      drop.addEventListener(evt, (e) => {
        e.preventDefault();
        drop.classList.remove('is-dragging');
      });
    }
    drop.addEventListener('drop', async (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length) await importFiles(files);
    });
  }
  $('btn-load-demo')?.addEventListener('click', () => loadDemoWorkspace({ runFirstExample: false }));
  $('btn-run-sql')?.addEventListener('click', () => executeSql($('sql-editor').value, { source: 'manual' }));
  $('btn-clear-sql')?.addEventListener('click', () => {
    $('sql-editor').value = '';
    $('sql-editor').focus();
  });
  $('sql-editor')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      executeSql($('sql-editor').value, { source: 'manual' });
    }
  });
  $('btn-save-workflow')?.addEventListener('click', saveCurrentWorkflow);
  $('workflow-import')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleWorkflowImport(file);
    e.target.value = '';
  });
  $('btn-export-recipes')?.addEventListener('click', exportRecipes);
  $('btn-export-csv')?.addEventListener('click', exportCsv);
  $('btn-export-parquet')?.addEventListener('click', exportParquet);
  $('page-prev')?.addEventListener('click', () => {
    state.page = Math.max(1, state.page - 1);
    renderResults();
  });
  $('page-next')?.addEventListener('click', () => {
    state.page += 1;
    renderResults();
  });
  $('page-size')?.addEventListener('change', (e) => {
    state.pageSize = Number(e.target.value) || 25;
    state.page = 1;
    renderResults();
  });
  $('btn-ai-generate')?.addEventListener('click', generateAiDraft);
  $('btn-ai-approve-run')?.addEventListener('click', approveAiDraft);
  $('btn-run-benchmark')?.addEventListener('click', runBenchmark);
}

async function boot() {
  wireEvents();
  renderHistory();
  renderDatasets();
  renderExamples();
  renderWorkflows();
  const status = $('engine-status');
  try {
    const init = await state.engine.init({
      onProgress: (p) => {
        if (p && p.status === 'in-progress' && Number.isFinite(p.percentage)) {
          if (status) status.textContent = `Loading local DuckDB-Wasm runtime… ${Math.round(p.percentage)}%`;
        }
      },
    });
    state.init = init;
    state.ready = true;
    if (status) status.textContent = `Engine ready · DuckDB ${init.version || ''} (DuckDB-Wasm ${init.manifest.version}) · isolated Web Worker · 0 B uploaded`;
    $('initial-kind').textContent = `DuckDB ${init.version || ''} · isolated Worker`;
    $('tel-engine').textContent = `DuckDB ${init.version || ''} · DuckDB-Wasm ${init.manifest.version}`;
    $('tel-init').textContent = `${formatMs(init.initMs)} total (instantiate ${formatMs(init.instantiateMs)}, open+extensions ${formatMs(init.openMs)})`;
    $('tel-assets').textContent = `wasm ${formatBytes(init.manifest.wasmCompressedBytes)} gzip / ${formatBytes(init.manifest.wasmDecodedBytes)} decoded · worker ${formatBytes(init.manifest.assets['duckdb-browser-eh.worker.js'])} · JS ${formatBytes(init.manifest.assets['duckdb-browser.mjs'])} · parquet ${formatBytes(init.manifest.extensions.parquet.bytes)} · json ${formatBytes(init.manifest.extensions.json.bytes)}`;
    if ($('btn-run-benchmark')) $('btn-run-benchmark').disabled = false;
    window.__ladReady = true;
    await loadDemoWorkspace({ runFirstExample: true });
    window.__ladDemoReady = true;
  } catch (err) {
    state.ready = false;
    const msg = err instanceof Error ? err.message : String(err);
    if (status) {
      status.textContent = `Engine failed to initialize: ${msg}`;
      status.classList.add('is-error');
    }
    setStatus($('dataset-status'), `Local DuckDB engine unavailable: ${msg}`, 'error');
  }
}

window.__localAuditDesk = { state, EXAMPLES };
function scheduleBoot() {
  // Defer heavy DuckDB-Wasm initialization until after the document load event.
  window.setTimeout(() => {
    boot();
  }, 100);
}
if (document.readyState === 'complete') scheduleBoot();
else window.addEventListener('load', scheduleBoot, { once: true });


/* ---------------- First-run guided onboarding ---------------- */
setupOnboarding({
  key: 'local-audit-desk',
  onStart: async (ob) => {
    await waitForCondition(() => Boolean(window.__ladReady && window.__ladDemoReady), { timeoutMs: 35000 });
    const btn = document.querySelector('[data-example-run="monthly-margin-region"]');
    if (!btn) throw new Error('Monthly margin example button was not rendered.');
    const before = document.getElementById('results-meta')?.textContent || '';
    btn.click();
    await waitForCondition(() => {
      const meta = document.getElementById('results-meta')?.textContent || '';
      return meta !== before && document.querySelectorAll('#results-body tr').length > 0 && /row/.test(meta);
    }, { timeoutMs: 15000 });
    const meta = document.getElementById('results-meta')?.textContent || '';
    const headers = Array.from(document.querySelectorAll('#results-head th')).map((th) => th.textContent.trim());
    const rows = Array.from(document.querySelectorAll('#results-body tr')).slice(0, 3).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.trim()));
    const rowLines = rows.map((cells) => `<code>${cells.slice(0, 4).join(' | ')}${cells.length > 4 ? ` | … margin ${cells[cells.length - 1]}` : ''}</code>`).join('<br />');
    ob.setStatus('Business query completed locally. The SQL is explained below.', 'ok');
    ob.setResult(`<p><strong>What happened:</strong> DuckDB grouped the synthetic <code>sales_orders</code> table by month and region and returned <strong>${meta}</strong>.</p><p><strong>How to read each row:</strong> a row is one month + region. <code>revenue</code> is quantity × unit price after discount; <code>cost</code> is quantity × unit cost; <code>gross_margin</code> is revenue − cost; <code>margin_pct</code> is margin as a percentage of revenue. A higher margin percentage means more profit per sales dollar. First rows: ${rowLines}</p><p><strong>What the SQL did:</strong> <code>SELECT …</code> chose and calculated columns; <code>FROM sales_orders</code> chose the table; <code>GROUP BY 1, 2</code> made one row per month and region; <code>SUM(...)</code> added within each group; <code>ORDER BY month, region</code> sorted the answer. The query only read data — it did not modify the dataset.</p><p><strong>Honest boundary:</strong> these are synthetic orders. A correct calculation still depends on choosing the right dataset, filter and business definitions.</p>`);
  },
  onVariant: async (ob) => {
    await waitForCondition(() => Boolean(window.__ladReady && window.__ladDemoReady), { timeoutMs: 35000 });
    const btn = document.querySelector('[data-example-run="inventory-discrepancies"]');
    if (!btn) throw new Error('Inventory discrepancy example button was not rendered.');
    const before = document.getElementById('results-meta')?.textContent || '';
    btn.click();
    await waitForCondition(() => {
      const meta = document.getElementById('results-meta')?.textContent || '';
      return meta !== before && document.querySelectorAll('#results-body tr').length > 0;
    }, { timeoutMs: 15000 });
    const meta = document.getElementById('results-meta')?.textContent || '';
    const top = document.querySelector('#results-body tr')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const sql = document.getElementById('sql-editor')?.value || '';
    ob.setVariantStatus('Inventory discrepancy query completed locally.', 'ok');
    ob.setVariantResult(`<p>This example asked a different question: <strong>${meta}</strong>. It filters rows with <code>WHERE counted_qty &lt;&gt; system_qty</code>, calculates the unit and dollar variance, and labels items below their reorder point. The largest discrepancy row starts: <code>${top.slice(0, 180)}</code>.</p><p>Notice how changing the SQL (<code>SELECT</code> columns, <code>WHERE</code> filter, <code>ORDER BY</code>) changes the business question without changing the local datasets. Query used: <code>${sql.split('\n').slice(0, 3).join(' ')} …</code></p>`);
  },
});
