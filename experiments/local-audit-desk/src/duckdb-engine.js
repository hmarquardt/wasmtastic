/**
 * Browser-native DuckDB-Wasm engine for Local Audit Desk.
 * Runs inside a dedicated Web Worker with a strict self-hosted network sandbox.
 */
import { AsyncDuckDB } from '/assets/lib/duckdb/duckdb-browser.mjs';
import { normalizeDatasetName, validateSqlPolicy } from './workflow.js';

const WORKER_URL = '/experiments/local-audit-desk/src/duckdb-sandbox-worker.js';
const WASM_URL = '/assets/lib/duckdb/duckdb-eh.wasm.gz';
const MANIFEST_URL = '/assets/lib/duckdb/manifest.json';

function normalizeValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint' || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return Array.from(v).slice(0, 64);
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === 'object') {
    if (typeof v.valueOf === 'function' && (v instanceof Number || v instanceof String || v instanceof Boolean)) {
      return normalizeValue(v.valueOf());
    }
    try {
      return JSON.parse(JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? val.toString() : val)));
    } catch {
      return String(v);
    }
  }
  return v;
}

function arrowTableToResult(table) {
  const fields = table.schema.fields;
  const counts = new Map();
  const columns = fields.map((field, index) => {
    const base = field.name || `column_${index + 1}`;
    const n = (counts.get(base) || 0) + 1;
    counts.set(base, n);
    return { name: n === 1 ? base : `${base}_${n}`, type: String(field.type), index };
  });
  const vectors = columns.map((c) => {
    if (typeof table.getChildAt === 'function') return table.getChildAt(c.index);
    return table.getChild(fields[c.index].name);
  });
  const rows = [];
  const numRows = Number(table.numRows) || 0;
  for (let i = 0; i < numRows; i += 1) {
    const row = {};
    for (let j = 0; j < columns.length; j += 1) {
      const vec = vectors[j];
      row[columns[j].name] = normalizeValue(vec ? vec.get(i) : null);
    }
    rows.push(row);
  }
  return { columns: columns.map(({ name, type }) => ({ name, type })), rows };
}

export class AuditEngine {
  constructor() {
    this.db = null;
    this.conn = null;
    this.worker = null;
    this.manifest = null;
    this.version = null;
    this.ready = false;
  }

  async init({ onProgress } = {}) {
    const started = performance.now();
    const manifestRes = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!manifestRes.ok) throw new Error(`Unable to load DuckDB asset manifest (HTTP ${manifestRes.status}).`);
    this.manifest = await manifestRes.json();
    this.worker = new Worker(WORKER_URL);
    this.db = new AsyncDuckDB({ log() {} }, this.worker);
    await this.db.instantiate(WASM_URL, null, (progress) => {
      if (typeof onProgress === 'function') onProgress(progress);
    });
    const initialized = performance.now();
    // Unsigned extensions remain disabled; the Worker allowlist serves only two
    // pinned self-hosted, signature-checked extension files (SHA-256 verified at build time).
    await this.db.open({ allowUnsignedExtensions: false });
    this.conn = await this.db.connect();
    await this._query('LOAD parquet');
    await this._query('LOAD json');
    await this._query('SET autoinstall_known_extensions = false');
    await this._query('SET autoload_known_extensions = false');
    const versionRes = await this._query('SELECT version() AS version');
    this.version = versionRes.rows[0]?.version ? String(versionRes.rows[0].version) : null;
    const opened = performance.now();
    this.ready = true;
    return {
      initMs: opened - started,
      instantiateMs: initialized - started,
      openMs: opened - initialized,
      manifest: this.manifest,
      version: this.version,
    };
  }

  async _query(sql) {
    if (!this.conn) throw new Error('DuckDB engine is not initialized.');
    const table = await this.conn.query(sql);
    return arrowTableToResult(table);
  }

  async loadDataset({ name, format, bytes, filename = null }) {
    if (!this.ready) throw new Error('DuckDB engine is not initialized.');
    const datasetName = name || normalizeDatasetName(filename || 'dataset');
    const ext = format === 'json' ? 'json' : format === 'parquet' ? 'parquet' : 'csv';
    const filePath = `uploads/${datasetName}.${ext}`;
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const byteLength = data.byteLength;
    try {
      await this.db.dropFile(filePath);
    } catch {
      // file did not exist yet
    }
    await this.db.registerFileBuffer(filePath, data);
    const reader =
      ext === 'csv'
        ? `read_csv_auto('${filePath}')`
        : ext === 'json'
          ? `read_json_auto('${filePath}')`
          : `read_parquet('${filePath}')`;
    await this._query(`DROP TABLE IF EXISTS "${datasetName.replace(/"/g, '""')}"`);
    await this._query(`CREATE TABLE "${datasetName.replace(/"/g, '""')}" AS SELECT * FROM ${reader}`);
    const described = await this._query(`DESCRIBE "${datasetName.replace(/"/g, '""')}"`);
    const columns = described.rows.map((r) => ({
      name: String(r.column_name),
      type: String(r.column_type),
      nulls: 0,
      distinct: 0,
    }));
    try {
      const parts = columns.map(
        (c, i) =>
          `COUNT(*) - COUNT("${c.name.replace(/"/g, '""')}") AS "null_${i}", COUNT(DISTINCT "${c.name.replace(/"/g, '""')}") AS "distinct_${i}"`,
      );
      const profileSql = `SELECT COUNT(*) AS "__rows"${parts.length ? ', ' + parts.join(', ') : ''} FROM "${datasetName.replace(/"/g, '""')}"`;
      const profile = await this._query(profileSql);
      const pr = profile.rows[0] || {};
      columns.forEach((c, i) => {
        c.nulls = Number(pr[`null_${i}`] ?? 0);
        c.distinct = Number(pr[`distinct_${i}`] ?? 0);
      });
      return {
        name: datasetName,
        format: ext,
        filename: filename || `${datasetName}.${ext}`,
        bytes: byteLength,
        rowCount: Number(pr.__rows ?? 0),
        columns,
      };
    } catch {
      return {
        name: datasetName,
        format: ext,
        filename: filename || `${datasetName}.${ext}`,
        bytes: byteLength,
        rowCount: null,
        columns,
      };
    }
  }

  async dropDataset(name) {
    if (!this.ready) return;
    const safe = String(name).replace(/"/g, '""');
    await this._query(`DROP TABLE IF EXISTS "${safe}"`);
  }

  async executeUserQuery(sql) {
    const policy = validateSqlPolicy(sql);
    if (!policy.ok) throw new Error(policy.errors.join(' '));
    const started = performance.now();
    const result = await this._query(sql.trim().replace(/;+\s*$/, ''));
    const elapsedMs = performance.now() - started;
    return { ...result, elapsedMs };
  }

  async queryInternal(sql) {
    const started = performance.now();
    const result = await this._query(sql);
    return { ...result, elapsedMs: performance.now() - started };
  }

  async exportParquet(sql) {
    const policy = validateSqlPolicy(sql);
    if (!policy.ok) throw new Error(policy.errors.join(' '));
    const base = sql.trim().replace(/;+\s*$/, '');
    const file = `export_${Date.now()}_${Math.floor(Math.random() * 1e6)}.parquet`;
    try {
      await this._query(`COPY (${base}) TO '${file}' (FORMAT PARQUET)`);
      const buf = await this.db.copyFileToBuffer(file);
      return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    } finally {
      try {
        await this.db.dropFile(file);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  async sampleRows(datasetName, limit = 3) {
    const safe = String(datasetName).replace(/"/g, '""');
    const res = await this._query(`SELECT * FROM "${safe}" LIMIT ${Math.max(0, Math.min(10, Number(limit) || 3))}`);
    return res.rows;
  }

  async getMemoryUsage() {
    try {
      const res = await this._query('SELECT database_name, memory_usage, memory_limit FROM pragma_database_size()');
      const row = res.rows[0];
      if (!row) return null;
      return {
        databaseName: row.database_name,
        memoryUsage: row.memory_usage ? String(row.memory_usage) : null,
        memoryLimit: row.memory_limit ? String(row.memory_limit) : null,
      };
    } catch {
      return null;
    }
  }

  async close() {
    try {
      await this.db?.terminate();
    } catch {
      this.worker?.terminate();
    }
    this.ready = false;
  }
}
