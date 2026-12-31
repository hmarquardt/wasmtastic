/**
 * Pure workflow, SQL policy, schema compatibility, and formatting helpers
 * for Local Audit Desk (WT-002). No DOM or browser dependencies.
 */
export const WORKFLOW_SCHEMA = 'wasmtastic.audit-workflow/v0.1';
export const MAX_WORKFLOW_BYTES = 256 * 1024;
export const MAX_DATASET_NAME = 48;

export function normalizeDatasetName(filename) {
  const base = String(filename || 'dataset').split(/[\\/]/).pop() || 'dataset';
  let name = base.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!name) name = 'dataset';
  if (!/^[a-z]/.test(name)) name = `d_${name}`;
  name = name.slice(0, MAX_DATASET_NAME).replace(/_+$/g, '') || 'dataset';
  return name;
}

export function isValidDatasetName(name) {
  return typeof name === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(name);
}

export function detectFormat(filename) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  if (ext === 'csv') return 'csv';
  if (ext === 'json' || ext === 'ndjson' || ext === 'jsonl') return 'json';
  if (ext === 'parquet') return 'parquet';
  return null;
}

export function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function normalizeType(type) {
  return String(type || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

export function typeFamily(type) {
  const t = normalizeType(type).replace(/\(.+\)$/, '').trim();
  if (/^(?:UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|INT1|INT2|INT4|INT8)$/.test(t)) return 'integer';
  if (/^(?:DOUBLE|FLOAT|REAL|DECIMAL|NUMERIC)$/.test(t)) return 'number';
  if (/^(?:VARCHAR|TEXT|STRING|CHAR|BPCHAR)$/.test(t)) return 'string';
  if (/^(?:BOOLEAN|BOOL|LOGICAL)$/.test(t)) return 'boolean';
  if (/^(?:DATE|TIMESTAMP|DATETIME|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE|TIMESTAMP WITHOUT TIME ZONE|TIME)$/.test(t)) return 'temporal';
  if (/^(?:BLOB|BYTEA|BINARY|VARBINARY)$/.test(t)) return 'binary';
  if (/^(?:JSON)$/.test(t)) return 'json';
  return `other:${t}`;
}

export function typesCompatible(expectedType, actualType) {
  const exp = typeFamily(expectedType);
  const act = typeFamily(actualType);
  if (exp === act) return true;
  // A replacement may widen integer -> number (e.g. INT -> DOUBLE).
  if (exp === 'number' && act === 'integer') return true;
  if (exp === 'integer' && act === 'integer') return true;
  if (exp === 'temporal' && act === 'temporal') return true;
  return false;
}

export function validateDatasetAgainstRequirement(requirement, dataset) {
  const errors = [];
  if (!dataset) return [`Missing required dataset "${requirement?.name}".`];
  if (dataset.name !== requirement.name) {
    errors.push(`Dataset name mismatch: expected "${requirement.name}", got "${dataset.name}".`);
  }
  const actualByLower = new Map((dataset.columns || []).map((c) => [String(c.name).toLowerCase(), c]));
  for (const reqCol of requirement.columns || []) {
    const actual = actualByLower.get(String(reqCol.name).toLowerCase());
    if (!actual) {
      errors.push(`Missing column "${reqCol.name}" (${reqCol.type}) in dataset "${dataset.name}".`);
      continue;
    }
    if (!typesCompatible(reqCol.type, actual.type)) {
      errors.push(
        `Incompatible type for "${reqCol.name}" in dataset "${dataset.name}": expected ${normalizeType(reqCol.type)}, got ${normalizeType(actual.type)}.`,
      );
    }
  }
  return errors;
}

export function validateRequiredSchemas(workflow, datasetMap) {
  const errors = [];
  for (const req of workflow.requiredDatasets || []) {
    const ds = datasetMap instanceof Map ? datasetMap.get(req.name) : datasetMap?.[req.name];
    errors.push(...validateDatasetAgainstRequirement(req, ds));
  }
  return { ok: errors.length === 0, errors };
}

const SQL_FIRST_WORD = /^(select|with|describe|show|explain)\b/i;
const FORBIDDEN_SQL_TOKENS = [
  'install', 'load', 'attach', 'detach', 'copy', 'export', 'import', 'pragma', 'set', 'call',
  'create', 'drop', 'alter', 'insert', 'update', 'delete', 'truncate', 'replace', 'vacuum',
  'checkpoint', 'force', 'execute', 'prepare', 'read_csv', 'read_csv_auto', 'read_json',
  'read_json_auto', 'read_parquet', 'read_text', 'read_blob', 'parquet_scan', 'csv_scan',
  'json_scan', 'glob', 'duckdb_extensions', 'duckdb_memory', 'query', 'httpfs',
];
const URL_SCHEME = /\b(?:https?|s3|gs|az|wasbs|file|ftp):\/\//i;

export function validateSqlPolicy(sql) {
  const errors = [];
  if (typeof sql !== 'string' || !sql.trim()) {
    return { ok: false, errors: ['SQL is empty.'] };
  }
  const trimmed = sql.trim();
  const withoutTrailing = trimmed.replace(/;+\s*$/, '');
  if (withoutTrailing.includes(';')) {
    errors.push('Only a single SQL statement is allowed.');
  }
  if (!SQL_FIRST_WORD.test(withoutTrailing)) {
    errors.push('Only read-only analytical statements are allowed (SELECT, WITH, DESCRIBE, SHOW, EXPLAIN).');
  }
  if (URL_SCHEME.test(withoutTrailing)) {
    errors.push('Remote URLs are blocked in SQL; import data locally first.');
  }
  for (const token of FORBIDDEN_SQL_TOKENS) {
    const re = new RegExp(`\\b${token}\\b`, 'i');
    if (re.test(withoutTrailing)) {
      errors.push(`Blocked SQL keyword or file/extension function: ${token}.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function describeQuerySafety(sql) {
  return validateSqlPolicy(sql);
}

export function slugifyWorkflowId(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug || `workflow-${Date.now()}`;
}

export function canDeriveRequiredDatasets(sql, datasetList, quoteIdentFn = quoteIdent) {
  return deriveRequiredDatasets(sql, datasetList, quoteIdentFn);
}

export function deriveRequiredDatasets(sql, datasetList, quoteIdentFn = quoteIdent) {
  const byLower = new Map((datasetList || []).map((d) => [d.name.toLowerCase(), d]));
  const found = new Map();
  const re = /\b(?:from|join)\s+(?!\()(?:"([^"]+)"|([a-z_][a-z0-9_]*))/gi;
  let m;
  while ((m = re.exec(String(sql || '')))) {
    const ident = (m[1] || m[2] || '').trim();
    const ds = byLower.get(ident.toLowerCase());
    if (ds) {
      found.set(ds.name, {
        name: ds.name,
        columns: (ds.columns || []).map((c) => ({ name: c.name, type: normalizeType(c.type) })),
      });
    }
  }
  return Array.from(found.values());
}

const ALLOWED_WORKFLOW_KEYS = new Set(['schema', 'id', 'name', 'description', 'sql', 'requiredDatasets', 'createdWith', 'createdAt']);
const ALLOWED_CREATED_KEYS = new Set(['mode', 'model']);

export function validateWorkflow(workflow) {
  const errors = [];
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) return ['Workflow must be a JSON object.'];
  for (const key of Object.keys(workflow)) {
    if (!ALLOWED_WORKFLOW_KEYS.has(key)) errors.push(`Unknown workflow field "${key}".`);
  }
  if (workflow.schema !== WORKFLOW_SCHEMA) errors.push(`Unsupported workflow schema "${workflow.schema}" (expected ${WORKFLOW_SCHEMA}).`);
  if (typeof workflow.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(workflow.id)) {
    errors.push('Workflow id must be lowercase letters, numbers and hyphens (max 64).');
  }
  if (typeof workflow.name !== 'string' || !workflow.name.trim() || workflow.name.length > 120) {
    errors.push('Workflow name must be a non-empty string (max 120 characters).');
  }
  if (workflow.description !== undefined && (typeof workflow.description !== 'string' || workflow.description.length > 500)) {
    errors.push('Workflow description must be a string (max 500 characters).');
  }
  if (typeof workflow.sql !== 'string' || !workflow.sql.trim()) {
    errors.push('Workflow SQL must be a non-empty string.');
  } else {
    const policy = validateSqlPolicy(workflow.sql);
    errors.push(...policy.errors.map((e) => `Workflow SQL: ${e}`));
  }
  if (!Array.isArray(workflow.requiredDatasets)) {
    errors.push('requiredDatasets must be an array.');
  } else {
    if (workflow.requiredDatasets.length > 24) errors.push('Too many requiredDatasets entries (max 24).');
    const seen = new Set();
    for (const [idx, req] of workflow.requiredDatasets.entries()) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        errors.push(`requiredDatasets[${idx}] must be an object.`);
        continue;
      }
      for (const key of Object.keys(req)) {
        if (!['name', 'columns'].includes(key)) errors.push(`requiredDatasets[${idx}]: unknown field "${key}".`);
      }
      if (!isValidDatasetName(req.name)) errors.push(`requiredDatasets[${idx}].name is invalid.`);
      else if (seen.has(req.name)) errors.push(`requiredDatasets[${idx}]: duplicate dataset "${req.name}".`);
      else seen.add(req.name);
      if (!Array.isArray(req.columns) || req.columns.length === 0) {
        errors.push(`requiredDatasets[${idx}].columns must be a non-empty array.`);
      } else {
        for (const [cidx, col] of req.columns.entries()) {
          if (!col || typeof col.name !== 'string' || !col.name.trim()) {
            errors.push(`requiredDatasets[${idx}].columns[${cidx}].name is invalid.`);
          }
          if (typeof col?.type !== 'string' || !col.type.trim()) {
            errors.push(`requiredDatasets[${idx}].columns[${cidx}].type is required.`);
          }
        }
      }
    }
  }
  if (workflow.createdWith !== undefined) {
    if (!workflow.createdWith || typeof workflow.createdWith !== 'object' || Array.isArray(workflow.createdWith)) {
      errors.push('createdWith must be an object.');
    } else {
      for (const key of Object.keys(workflow.createdWith)) {
        if (!ALLOWED_CREATED_KEYS.has(key)) errors.push(`createdWith: unknown field "${key}".`);
      }
      if (!['manual-sql', 'ai-assisted', 'example', 'imported'].includes(workflow.createdWith.mode)) {
        errors.push('createdWith.mode is invalid.');
      }
      if (workflow.createdWith.model !== undefined && workflow.createdWith.model !== null && typeof workflow.createdWith.model !== 'string') {
        errors.push('createdWith.model must be string or null.');
      }
    }
  }
  if (workflow.createdAt !== undefined && (typeof workflow.createdAt !== 'string' || Number.isNaN(Date.parse(workflow.createdAt)))) {
    errors.push('createdAt must be an ISO timestamp string.');
  }
  return errors;
}

export function buildWorkflow({ id, name, description = '', sql, datasets, createdWith = { mode: 'manual-sql', model: null } }) {
  const requiredDatasets = deriveRequiredDatasets(sql, datasets);
  return {
    schema: WORKFLOW_SCHEMA,
    id: id || slugifyWorkflowId(name),
    name: String(name).trim(),
    description: String(description || '').trim(),
    sql: String(sql).trim(),
    requiredDatasets,
    createdWith: { mode: createdWith.mode || 'manual-sql', model: createdWith.model ?? null },
    createdAt: new Date().toISOString(),
  };
}

export function parseWorkflowJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const errors = validateWorkflow(parsed);
  return errors.length ? { ok: false, errors } : { ok: true, workflow: parsed };
}

export function serializeWorkflow(workflow) {
  return JSON.stringify(workflow, null, 2) + '\n';
}

export function isCsvFormulaRisk(value) {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value);
}

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s;
  if (typeof value === 'bigint') s = value.toString();
  else if (typeof value === 'number') s = Number.isFinite(value) ? String(value) : '';
  else if (typeof value === 'boolean') s = value ? 'true' : 'false';
  else if (value instanceof Date) s = value.toISOString();
  else if (typeof value === 'object') s = JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  else s = String(value);
  if (typeof value === 'string' && isCsvFormulaRisk(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function rowsToCsv(columns, rows) {
  const header = columns.map((c) => csvCell(c.name)).join(',');
  const lines = [header];
  for (const row of rows) {
    lines.push(columns.map((c) => csvCell(row[c.name])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function displayValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function compareValues(a, b) {
  const aNull = a === null || a === undefined || a === '';
  const bNull = b === null || b === undefined || b === '';
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    try {
      const an = typeof a === 'bigint' ? a : BigInt(String(a));
      const bn = typeof b === 'bigint' ? b : BigInt(String(b));
      return an < bn ? -1 : an > bn ? 1 : 0;
    } catch {
      // fall through to string comparison
    }
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const an = Number(a);
  const bn = Number(b);
  if (Number.isFinite(an) && Number.isFinite(bn) && typeof a !== 'string' && typeof b !== 'string') return an - bn;
  return displayValue(a).localeCompare(displayValue(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function sortRows(rows, column, direction = 'asc') {
  const dir = direction === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => dir * compareValues(a[column], b[column]));
}

export function paginate(rows, page = 1, pageSize = 25) {
  const size = Math.max(1, Math.min(500, Number(pageSize) || 25));
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const current = Math.max(1, Math.min(totalPages, Math.floor(Number(page) || 1)));
  const start = (current - 1) * size;
  return { rows: rows.slice(start, start + size), page: current, pageSize: size, total, totalPages, start };
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(1)} ms`;
}

export function median(values) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (arr.length === 0) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

export function percentile(values, p) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (arr.length === 0) return null;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1));
  return arr[idx];
}
