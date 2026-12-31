/**
 * Flow Foundry narrow Local Audit Desk (WT-002) adapter:
 * reuses the existing DuckDB-Wasm AuditEngine + sandboxed worker + SQL policy.
 * Loads reconciliation rows into a local table and executes one validated
 * read-only analytical query. No external network access, no write SQL.
 */
import { AuditEngine } from '../../../local-audit-desk/src/duckdb-engine.js';
import { validateSqlPolicy } from '../../../local-audit-desk/src/workflow.js';
import { FlowRunError } from '../engine.js';

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildReconciliationCsv(rows) {
  const headers = ['invoice_number', 'vendor', 'vendor_normalized', 'po_number', 'amount', 'amount_cents', 'status_code', 'status', 'invoice_date', 'memo'];
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.invoice_number,
        r.vendor,
        r.vendor_normalized,
        r.po_number,
        r.amount,
        r.amount_cents,
        r.status_code,
        r.status,
        r.invoice_date,
        r.memo,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

function numericString(v) {
  let s = String(v).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return v;
}

function sanitizeValue(v, columnType = '') {
  const t = String(columnType || '').toUpperCase();
  const numericColumn = /^(?:INT|UINT|BIGINT|HUGEINT|SMALLINT|TINYINT|DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL)/.test(t);
  if (numericColumn) {
    if (typeof v === 'bigint') return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return numericString(v);
    if (v && typeof v === 'object' && typeof v.valueOf === 'function') {
      const prim = v.valueOf();
      if (typeof prim === 'bigint' || typeof prim === 'number' || typeof prim === 'string') return sanitizeValue(prim, columnType);
    }
  }
  if (typeof v === 'bigint') return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') && /^"?-?\d+(?:\.\d+)?"?$/.test(trimmed)) return numericString(trimmed);
    return v;
  }
  if (v instanceof Uint8Array) return Array.from(v).slice(0, 64);
  if (Array.isArray(v)) return v.map((x) => sanitizeValue(x));
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = sanitizeValue(val);
    return out;
  }
  return v;
}

export async function runSqlReport(ctx) {
  const report = ctx.inputs.report;
  if (!report || !Array.isArray(report.rows)) throw new FlowRunError('SQL analysis requires a reconciliation-report artifact with rows.', 'INVALID_INPUT', ctx.node.id);
  const sql = String(ctx.params.sql || '').trim();
  const policy = validateSqlPolicy(sql);
  if (!policy.ok) throw new FlowRunError(`SQL blocked by Local Audit Desk policy: ${policy.errors.join(' ')}`, 'SQL_POLICY', ctx.node.id);
  const csv = buildReconciliationCsv(report.rows);
  const engine = new AuditEngine();
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    engine.close().catch(() => {});
  };
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();
  try {
    const init = await engine.init();
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    const dataset = await engine.loadDataset({
      name: 'reconciliation',
      format: 'csv',
      bytes: new TextEncoder().encode(csv),
      filename: 'reconciliation.csv',
    });
    if (dataset.rowCount !== null && dataset.rowCount !== report.rows.length) {
      throw new FlowRunError(`DuckDB loaded ${dataset.rowCount} rows from ${report.rows.length} reconciliation rows.`, 'SQL_LOAD_MISMATCH', ctx.node.id);
    }
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    const result = await engine.executeUserQuery(sql);
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    let memory = null;
    try { memory = await engine.getMemoryUsage(); } catch { memory = null; }
    const columns = result.columns.map((c) => ({ name: c.name, type: c.type }));
    const rows = result.rows.map((r) => {
      const out = {};
      for (const col of columns) out[col.name] = sanitizeValue(r[col.name], col.type);
      for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = sanitizeValue(v);
      return out;
    });
    if (rows.length > 500) throw new FlowRunError(`SQL result has ${rows.length} rows; Flow Foundry UI/receipt limit is 500 rows. Add a LIMIT or aggregate.`, 'SQL_RESULT_LIMIT', ctx.node.id);
    const manifest = init.manifest;
    const table = {
      schema: 'wasmtastic.flow-analysis-table/v0.1',
      sql,
      columns,
      rows,
      rowCount: rows.length,
      sourceRowCount: report.rows.length,
      engine: {
        name: 'Local Audit Desk DuckDB-Wasm',
        version: init.version,
        manifestVersion: manifest?.version || null,
      },
    };
    const assetDownloads = [
      { source: 'same-origin', kind: 'wasm', path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: manifest?.assets?.['duckdb-eh.wasm.gz'] || 7033686, verified: false, note: 'gzip compressed DuckDB-Wasm core; decompressed in sandbox worker' },
      { source: 'same-origin', kind: 'js', path: '/assets/lib/duckdb/duckdb-browser.mjs', bytes: manifest?.assets?.['duckdb-browser.mjs'] || 225361, verified: false },
      { source: 'same-origin', kind: 'worker', path: '/assets/lib/duckdb/duckdb-browser-eh.worker.js', bytes: manifest?.assets?.['duckdb-browser-eh.worker.js'] || 760530, verified: false },
      ...Object.entries(manifest?.extensions || {}).map(([name, info]) => ({
        source: 'same-origin',
        kind: 'extension',
        path: `/assets/lib/duckdb/extensions/${name}.duckdb_extension.wasm`,
        bytes: info.bytes || 0,
        verified: true,
        note: 'SHA-256 verified at build time',
      })),
    ];
    return {
      outputs: { table },
      telemetry: {
        duckdbVersion: init.version,
        initMs: Number(init.initMs.toFixed(2)),
        queryElapsedMs: Number(result.elapsedMs.toFixed(2)),
        rows: rows.length,
        columns: columns.length,
        sourceRows: report.rows.length,
        memory,
        dataEgressBytes: 0,
        assetDownloads,
      },
    };
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    try { await engine.close(); } catch { /* ignore cleanup */ }
  }
}

function csvCellSafe(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && !Number.isFinite(v)) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string' || typeof v === 'number') {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  if (v && typeof v === 'object') {
    try {
      const s = JSON.stringify(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    } catch {
      return '';
    }
  }
  return String(v);
}

function buildAnalysisTableCsv(table) {
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  if (!columns.length) throw new FlowRunError('Analysis table has no columns.', 'INVALID_INPUT');
  if (columns.length > 64) throw new FlowRunError(`Analysis table has ${columns.length} columns; max is 64.`, 'INPUT_LIMIT');
  const names = [];
  const seen = new Set();
  for (const col of columns) {
    const name = String(col?.name || '');
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
      throw new FlowRunError(`Analysis table column name "${name}" is not a safe identifier.`, 'INVALID_INPUT');
    }
    if (seen.has(name.toLowerCase())) throw new FlowRunError(`Analysis table has duplicate column "${name}".`, 'INVALID_INPUT');
    seen.add(name.toLowerCase());
    names.push(name);
  }
  const lines = [names.join(',')];
  for (const row of rows) {
    lines.push(names.map((name) => csvCellSafe(row?.[name] ?? null)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export async function runAnalysisSqlQuery(ctx) {
  const table = ctx.inputs.table;
  if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columns)) {
    throw new FlowRunError('SQL analysis requires an analysis-table artifact with columns and rows.', 'INVALID_INPUT', ctx.node.id);
  }
  if (table.rows.length > 12000) throw new FlowRunError(`Analysis table has ${table.rows.length} rows; max is 12000.`, 'INPUT_LIMIT', ctx.node.id);
  const sql = String(ctx.params.sql || '').trim();
  const policy = validateSqlPolicy(sql);
  if (!policy.ok) throw new FlowRunError(`SQL blocked by Local Audit Desk policy: ${policy.errors.join(' ')}`, 'SQL_POLICY', ctx.node.id);
  let csv;
  try {
    csv = buildAnalysisTableCsv(table);
  } catch (err) {
    if (err instanceof FlowRunError) {
      err.nodeId = ctx.node.id;
      throw err;
    }
    throw new FlowRunError(`Analysis table CSV encoding failed: ${err instanceof Error ? err.message : String(err)}`, 'INVALID_INPUT', ctx.node.id);
  }
  const engine = new AuditEngine();
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    engine.close().catch(() => {});
  };
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();
  try {
    const init = await engine.init();
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    const dataset = await engine.loadDataset({
      name: 'spatial_rows',
      format: 'csv',
      bytes: new TextEncoder().encode(csv),
      filename: 'spatial_rows.csv',
    });
    if (dataset.rowCount !== null && dataset.rowCount !== table.rows.length) {
      throw new FlowRunError(`DuckDB loaded ${dataset.rowCount} rows from ${table.rows.length} analysis rows.`, 'SQL_LOAD_MISMATCH', ctx.node.id);
    }
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    const result = await engine.executeUserQuery(sql);
    if (aborted) throw new FlowRunError('SQL analysis cancelled.', 'CANCELLED', ctx.node.id);
    let memory = null;
    try { memory = await engine.getMemoryUsage(); } catch { memory = null; }
    const columns = result.columns.map((c) => ({ name: c.name, type: c.type }));
    const rows = result.rows.map((r) => {
      const out = {};
      for (const col of columns) out[col.name] = sanitizeValue(r[col.name], col.type);
      for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = sanitizeValue(v);
      return out;
    });
    if (rows.length > 500) throw new FlowRunError(`SQL result has ${rows.length} rows; Flow Foundry UI/receipt limit is 500 rows. Add a LIMIT or aggregate.`, 'SQL_RESULT_LIMIT', ctx.node.id);
    const manifest = init.manifest;
    const outTable = {
      schema: 'wasmtastic.flow-analysis-table/v0.1',
      kind: 'spatial-sql-summary',
      sql,
      columns,
      rows,
      rowCount: rows.length,
      sourceRowCount: table.rows.length,
      source: { kind: table.kind || 'analysis-table', columns: table.columns, summary: table.summary || null },
      engine: {
        name: 'Local Audit Desk DuckDB-Wasm',
        version: init.version,
        manifestVersion: manifest?.version || null,
        queryElapsedMs: Number(result.elapsedMs.toFixed(2)),
      },
    };
    const assetDownloads = [
      { source: 'same-origin', kind: 'wasm', path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: manifest?.assets?.['duckdb-eh.wasm.gz'] || 7033686, verified: false, note: 'gzip compressed DuckDB-Wasm core; decompressed in sandbox worker' },
      { source: 'same-origin', kind: 'js', path: '/assets/lib/duckdb/duckdb-browser.mjs', bytes: manifest?.assets?.['duckdb-browser.mjs'] || 225361, verified: false },
      { source: 'same-origin', kind: 'worker', path: '/assets/lib/duckdb/duckdb-browser-eh.worker.js', bytes: manifest?.assets?.['duckdb-browser-eh.worker.js'] || 760530, verified: false },
    ];
    return {
      outputs: { table: outTable },
      telemetry: {
        duckdbVersion: init.version,
        initMs: Number(init.initMs.toFixed(2)),
        queryElapsedMs: Number(result.elapsedMs.toFixed(2)),
        rows: rows.length,
        columns: columns.length,
        sourceRows: table.rows.length,
        memory,
        dataEgressBytes: 0,
        assetDownloads,
      },
    };
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    try { await engine.close(); } catch { /* ignore cleanup */ }
  }
}

export const LOCALAUDIT_RUNNERS = {
  'wt/localaudit.sql-report@1.0.0': runSqlReport,
  'wt/localaudit.sql-query@1.0.0': runAnalysisSqlQuery,
};
