import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  WORKFLOW_SCHEMA,
  buildWorkflow,
  deriveRequiredDatasets,
  detectFormat,
  displayValue,
  formatBytes,
  median,
  normalizeDatasetName,
  normalizeType,
  paginate,
  parseWorkflowJson,
  percentile,
  rowsToCsv,
  serializeWorkflow,
  sortRows,
  typesCompatible,
  validateDatasetAgainstRequirement,
  validateRequiredSchemas,
  validateSqlPolicy,
  validateWorkflow,
} from '../experiments/local-audit-desk/src/workflow.js';

const dataset = {
  name: 'sales_orders',
  format: 'csv',
  rowCount: 150,
  columns: [
    { name: 'order_id', type: 'BIGINT' },
    { name: 'order_date', type: 'DATE' },
    { name: 'region', type: 'VARCHAR' },
    { name: 'quantity', type: 'BIGINT' },
    { name: 'unit_price', type: 'DOUBLE' },
    { name: 'discount_pct', type: 'DOUBLE' },
  ],
};

test('WT-002: demo datasets, manifest, and self-hosted vendor assets are present', () => {
  const root = path.resolve('experiments/local-audit-desk');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'experiment.manifest.json'), 'utf8'));
  assert.equal(manifest.slug, 'local-audit-desk');
  assert.equal(manifest.catalogNo, 'WT-002');
  assert.equal(manifest.path, '/experiments/local-audit-desk/');
  assert.equal(manifest.status, 'alpha');
  for (const file of [
    'sales_orders.csv',
    'inventory_snapshots.csv',
    'ledger_transactions.csv',
    'crm_accounts.json',
    'customer_profiles.parquet',
  ]) {
    const full = path.join(root, 'datasets', file);
    assert.ok(fs.existsSync(full), `${file} must exist`);
    assert.ok(fs.statSync(full).size > 100, `${file} must be non-empty`);
  }
  const parquet = fs.readFileSync(path.join(root, 'datasets', 'customer_profiles.parquet'));
  assert.equal(parquet.subarray(0, 4).toString('utf8'), 'PAR1');
  for (const file of [
    'vendor/duckdb-extensions/parquet.duckdb_extension.wasm.gz',
    'vendor/duckdb-extensions/json.duckdb_extension.wasm.gz',
  ]) {
    assert.ok(fs.existsSync(path.resolve(file)), `${file} must be committed`);
  }
});

test('WT-002: dataset names, formats, schema validation, and replacement type checks', () => {
  assert.equal(normalizeDatasetName('Sales Orders (2025).CSV'), 'sales_orders_2025');
  assert.equal(normalizeDatasetName('2025-orders.parquet'), 'd_2025_orders');
  assert.equal(detectFormat('data.CSV'), 'csv');
  assert.equal(detectFormat('data.json'), 'json');
  assert.equal(detectFormat('data.parquet'), 'parquet');
  assert.equal(detectFormat('data.txt'), null);
  assert.equal(normalizeType('  bigint '), 'BIGINT');
  assert.equal(typesCompatible('BIGINT', 'HUGEINT'), true);
  assert.equal(typesCompatible('DOUBLE', 'BIGINT'), true);
  assert.equal(typesCompatible('VARCHAR', 'BIGINT'), false);
  const req = {
    name: 'sales_orders',
    columns: [
      { name: 'order_id', type: 'BIGINT' },
      { name: 'order_date', type: 'DATE' },
      { name: 'region', type: 'VARCHAR' },
    ],
  };
  assert.deepEqual(validateDatasetAgainstRequirement(req, dataset), []);
  const bad = {
    ...dataset,
    columns: dataset.columns
      .filter((c) => c.name !== 'region')
      .map((c) => (c.name === 'order_id' ? { ...c, type: 'VARCHAR' } : c)),
  };
  const errors = validateDatasetAgainstRequirement(req, bad);
  assert.ok(errors.some((e) => /Missing column "region"/.test(e)));
  assert.ok(errors.some((e) => /Incompatible type for "order_id"/.test(e)));
  assert.match(validateDatasetAgainstRequirement(req, null)[0], /Missing required dataset/);
});

test('WT-002: SQL policy allows analytical SELECT/WITH and blocks remote/extension/DDL paths', () => {
  assert.equal(validateSqlPolicy('SELECT COUNT(*) FROM sales_orders').ok, true);
  assert.equal(
    validateSqlPolicy('WITH x AS (SELECT * FROM sales_orders) SELECT SUM(quantity) OVER () FROM x').ok,
    true,
  );
  assert.equal(validateSqlPolicy('DESCRIBE sales_orders').ok, true);
  for (const sql of [
    "SELECT * FROM read_csv_auto('https://example.com/a.csv')",
    "SELECT * FROM read_parquet('s3://bucket/a.parquet')",
    'INSTALL httpfs',
    'LOAD parquet',
    "ATTACH 'https://db.example.com/x.duckdb' AS remote",
    'PRAGMA database_size',
    'DROP TABLE sales_orders',
    'CREATE TABLE evil AS SELECT 1',
    'SELECT 1; SELECT 2',
    "COPY sales_orders TO 'out.csv'",
  ]) {
    assert.equal(validateSqlPolicy(sql).ok, false, `should block: ${sql}`);
  }
});

test('WT-002: portable workflows declare schemas, validate replacements, and round-trip JSON', () => {
  const sql = 'SELECT region, COUNT(*) AS orders FROM sales_orders GROUP BY region ORDER BY region';
  const required = deriveRequiredDatasets(sql, [dataset]);
  assert.equal(required.length, 1);
  assert.equal(required[0].name, 'sales_orders');
  assert.equal(required[0].columns[0].name, 'order_id');
  const wf = buildWorkflow({ name: 'Region order count', sql, datasets: [dataset] });
  assert.equal(wf.schema, WORKFLOW_SCHEMA);
  assert.equal(wf.id, 'region-order-count');
  assert.deepEqual(validateWorkflow(wf), []);
  const map = new Map([[dataset.name, dataset]]);
  assert.equal(validateRequiredSchemas(wf, map).ok, true);
  assert.equal(validateRequiredSchemas(wf, new Map()).ok, false);

  const parsed = parseWorkflowJson(serializeWorkflow(wf));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.workflow.id, wf.id);
  assert.equal(parseWorkflowJson('{bad json').ok, false);

  const badSchema = { ...wf, requiredDatasets: [{ name: 'not_a_real_table', columns: [{ name: 'x', type: 'BIGINT' }] }] };
  assert.equal(validateRequiredSchemas(badSchema, map).ok, false);
  assert.ok(validateWorkflow({ ...wf, unknownField: true }).some((e) => /Unknown workflow field/.test(e)));
  assert.ok(validateWorkflow({ ...wf, sql: 'DROP TABLE sales_orders' }).some((e) => /Workflow SQL/.test(e)));
});

test('WT-002: result formatting, stable sorting, pagination, CSV neutralization, and statistics', () => {
  const columns = [{ name: 'name' }, { name: 'amount' }];
  const rows = [
    { name: '=SUM(A1:A2)', amount: 20 },
    { name: 'Beta', amount: 5 },
    { name: null, amount: 10 },
  ];
  const csv = rowsToCsv(columns, rows);
  assert.match(csv, /^name,amount/);
  assert.match(csv, /^name,amount\n'=SUM\(A1:A2\),20/m);
  const sorted = sortRows(rows, 'amount', 'desc');
  assert.deepEqual(sorted.map((r) => r.amount), [20, 10, 5]);
  const page = paginate(rows, 1, 2);
  assert.equal(page.totalPages, 2);
  assert.equal(page.rows.length, 2);
  assert.equal(displayValue(123n), '123');
  assert.equal(displayValue(null), '');
  assert.equal(formatBytes(1048576), '1.00 MiB');
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
});
