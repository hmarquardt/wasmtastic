import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  CAPABILITIES,
  CAPABILITY_IDS,
  CAPABILITY_MAP,
  CATEGORY_META,
  PORT_TYPES,
  WORKFLOW_SCHEMA,
  RECEIPT_SCHEMA,
  defaultParams,
  getCapability,
  getPort,
  portsCompatible,
  validateParams,
} from '../experiments/flow-foundry/src/contracts.js';
import {
  WORKFLOW_TEMPLATES,
  WORKFLOW_VERSION,
  canConnect,
  cloneWorkflow,
  createApWorkflow,
  createScanWorkflow,
  createSpatialAnalysisWorkflow,
  createNode,
  derivedRequiredInputs,
  exportWorkflow,
  getInputNodes,
  topologicalOrder,
  validateWorkflow,
  workflowStats,
} from '../experiments/flow-foundry/src/workflow.js';
import {
  FlowRunError,
  executeWorkflowGraph,
  sha256Text,
  summarizeArtifact,
} from '../experiments/flow-foundry/src/engine.js';
import {
  buildAiWorkflowResponseSchema,
  buildAiWorkflowSystemPrompt,
  slugifyWorkflowName,
  validateAiWorkflowCandidate,
  workflowContainsInputNode,
} from '../experiments/flow-foundry/src/ai.js';
import { ARTIFACT_DIGESTS, ARTIFACT_GROUPS } from '../experiments/flow-foundry/src/artifact-digests.generated.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function mockRunners(overrides = {}) {
  const runners = {};
  for (const cap of CAPABILITIES) {
    runners[cap.id] = async (ctx) => {
      if (overrides[cap.id]) return overrides[cap.id](ctx);
      if (cap.id === 'wt/flow.documents-input@1.0.0') {
        return { outputs: { documents: [{ id: 'in-1', name: 'doc.pdf', mime: 'application/pdf', format: 'pdf', bytes: new Uint8Array([1, 2, 3]) }] }, telemetry: { documents: 1, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/papersignal.extract-documents@1.0.0') {
        return {
          outputs: {
            documents: [{
              id: 'doc-1', name: 'doc.pdf', kind: 'native_pdf', mime: 'application/pdf', format: 'pdf', pageCount: 1, textSource: 'native_text', lineCount: 2,
              fields: { vendor: { label: 'Vendor', value: 'NORTHWIND PAPER CO.', status: 'candidate', inputValue: 'NORTHWIND PAPER CO.', candidates: [], source: { page: 1, bbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.03 }, confidence: 1, sourceText: 'NORTHWIND PAPER CO.' } }, total: { label: 'Total', value: '540.00', status: 'candidate', inputValue: '540.00', candidates: [], source: { page: 1, bbox: { x: 0.1, y: 0.6, w: 0.3, h: 0.03 }, confidence: 1, sourceText: 'Total: 540.00' } } },
              validation: { conflicts: [], warnings: [], missingFields: [], totalCheck: null },
              classification: { category: 'invoice', source: 'rules', confidence: 0.75, uncertain: false },
              warnings: [],
            }],
          },
          telemetry: { documents: 1, dataEgressBytes: 0, assetDownloads: [{ source: 'same-origin', kind: 'pdfjs-runtime', path: '/assets/lib/pdfjs/', bytes: 100, verified: false }] },
        };
      }
      if (cap.id === 'wt/flow.human-approval@1.0.0') {
        const decision = await ctx.requestApproval({ nodeId: ctx.node.id, note: ctx.params.note, requireConfirmation: ctx.params.requireConfirmation, documents: ctx.inputs.documents });
        const records = (decision.records || []).map((r) => ({ id: r.id, category: r.category, fields: r.fields, approved: true }));
        const approval = { nodeId: ctx.node.id, approved: true, operator: 'unit-test', documentsApproved: records.length, editedFields: decision.editedFields || 0, documentIds: records.map((r) => r.id), approvedAt: '2026-01-01T00:00:00.000Z', note: '' };
        return { outputs: { records }, telemetry: { approval, documentsApproved: records.length, editedFields: decision.editedFields || 0, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/agentforge.normalize-records@1.0.0') {
        return {
          outputs: {
            'invoices-csv': 'invoice_number,vendor,po_number,amount,invoice_date,memo\nINV-1,NORTHWIND PAPER CO.,PO-1,540.00,2026-04-02,flow-foundry:doc-1\n',
            'purchase-orders-csv': 'po_number,vendor,amount,po_date\nPO-1,NORTHWIND PAPER CO.,540.00,2026-03-28\n',
            normalized: { invoices: [], purchaseOrders: [], counts: { invoices: 1, purchaseOrders: 1 } },
          },
          telemetry: { invoices: 1, purchaseOrders: 1, dataEgressBytes: 0, assetDownloads: [] },
        };
      }
      if (cap.id === 'wt/agentforge.reconcile@1.0.0') {
        const report = {
          rows: [{ invoice_number: 'INV-1', vendor: 'NORTHWIND PAPER CO.', vendor_normalized: 'northwind paper', po_number: 'PO-1', amount_cents: 54000, amount: '$540.00', status_code: 0, status: 'MATCHED', invoice_date: '2026-04-02', memo: '' }],
          exceptions: [],
          exceptionsCsv: 'invoice_number,vendor,po_number,amount,status,invoice_date,memo\n',
          checksumSha256: 'abc123',
          invariants: { allPassed: true, checksPassed: 4, checksTotal: 4, note: '4/4 invariants verified' },
          summary: { processed: 1, cntExact: 1, cntVarOk: 0, cntVarFlag: 0, cntSplit: 0, cntDup: 0, cntUnmatched: 0, cntDateFlag: 0, totalInvoiceCents: 54000 },
          engine: 'wasm',
        };
        return { outputs: { report, exceptions: [], 'exceptions-csv': report.exceptionsCsv }, telemetry: { agentforgeEngine: 'wasm', wasmVerified: true, invariantsPassed: true, dataEgressBytes: 0, assetDownloads: [{ source: 'same-origin', kind: 'wasm', path: '/experiments/agentforge/wasm/reconcile_core.wasm', bytes: 895, verified: true }] } };
      }
      if (cap.id === 'wt/agentforge.exception-report@1.0.0') {
        return { outputs: { report: { schema: 'wasmtastic.flow-exception-report/v0.1', count: 0, totalExceptionCents: 0, byStatus: {}, rows: [], csv: 'invoice_number,vendor,po_number,amount,status,invoice_date,memo\n' } }, telemetry: { exceptions: 0, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/localaudit.sql-report@1.0.0') {
        return { outputs: { table: { schema: 'wasmtastic.flow-analysis-table/v0.1', sql: ctx.params.sql, columns: [{ name: 'vendor_normalized', type: 'Utf8' }, { name: 'total_cents', type: 'Decimal' }], rows: [{ vendor_normalized: 'northwind paper', total_cents: 54000 }], rowCount: 1, sourceRowCount: 1 } }, telemetry: { duckdbVersion: 'test', rows: 1, dataEgressBytes: 0, assetDownloads: [{ source: 'same-origin', kind: 'wasm', path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: 100, verified: false }] } };
      }
      if (cap.id === 'wt/pixelfoundry.preprocess-images@1.0.0') {
        return { outputs: { documents: ctx.inputs.documents.map((d) => ({ ...d, bytes: new Uint8Array([9, 8, 7]), mime: 'image/png', format: 'png' })) }, telemetry: { images: ctx.inputs.documents.length, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/flow.export-records@1.0.0') {
        return { outputs: { bundle: { schema: 'wasmtastic.flow-export-records/v0.1', workflowId: ctx.runContext.workflowId, recordCount: ctx.inputs.records.length, records: ctx.inputs.records, files: [{ name: 'approved-records.csv', mime: 'text/csv', text: 'id,category\n' }] } }, telemetry: { records: ctx.inputs.records.length, files: 1, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/flow.export-consolidated@1.0.0') {
        return { outputs: { bundle: { schema: 'wasmtastic.flow-consolidated/v0.1', workflowId: ctx.runContext.workflowId, label: ctx.params.bundleLabel, reconciliation: ctx.inputs.reconciliation, exceptions: ctx.inputs.exceptions, analysis: ctx.inputs.analysis, files: [{ name: 'a.json', mime: 'application/json', text: '{}' }] } }, telemetry: { files: 1, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/flow.spatial-input@1.0.0') {
        return { outputs: { dataset: { schema: 'wasmtastic.terrascope-spatial-dataset/v0.1', datasetId: ctx.params.dataset, synthetic: true, layers: { points: { features: [] }, zones: { features: [] } }, counts: { points: 0, zones: 0 } } }, telemetry: { points: 0, zones: 0, dataEgressBytes: 0, assetDownloads: [] } };
      }
      if (cap.id === 'wt/terrascope.classify-points@1.0.0') {
        return { outputs: { table: { schema: 'wasmtastic.flow-analysis-table/v0.1', kind: 'spatial-classification', columns: [{ name: 'feature_id', type: 'VARCHAR' }, { name: 'zone_id', type: 'VARCHAR' }, { name: 'zone_name', type: 'VARCHAR' }, { name: 'match_status', type: 'VARCHAR' }, { name: 'overlap_count', type: 'INTEGER' }, { name: 'metric_value', type: 'DOUBLE' }], rows: [{ feature_id: 'P-1', zone_id: 'Z-1', zone_name: 'Zone 1', match_status: 'matched', overlap_count: 1, metric_value: 10 }], rowCount: 1, sourceRowCount: 1, summary: { matchedCount: 1, unmatchedCount: 0 } } }, telemetry: { rows: 1, matchedCount: 1, unmatchedCount: 0, dataEgressBytes: 0, assetDownloads: [{ source: 'same-origin', kind: 'spatial-extension', path: '/assets/lib/terrascope/spatial.duckdb_extension.wasm', bytes: 100, verified: true }] } };
      }
      if (cap.id === 'wt/localaudit.sql-query@1.0.0') {
        return { outputs: { table: { schema: 'wasmtastic.flow-analysis-table/v0.1', kind: 'spatial-sql-summary', sql: ctx.params.sql, columns: [{ name: 'zone_name', type: 'VARCHAR' }, { name: 'point_count', type: 'BIGINT' }, { name: 'total_value', type: 'DOUBLE' }], rows: [{ zone_name: 'Zone 1', point_count: 1, total_value: 10 }], rowCount: 1, sourceRowCount: 1 } }, telemetry: { rows: 1, dataEgressBytes: 0, assetDownloads: [{ source: 'same-origin', kind: 'wasm', path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: 100, verified: false }] } };
      }
      if (cap.id === 'wt/flow.export-analysis@1.0.0') {
        return { outputs: { bundle: { schema: 'wasmtastic.flow-export-analysis/v0.1', workflowId: ctx.runContext.workflowId, label: ctx.params.bundleLabel, rows: ctx.inputs.table.rows, files: [{ name: 'analysis.json', mime: 'application/json', text: '{}' }, { name: 'analysis.csv', mime: 'text/csv', text: 'a' }] } }, telemetry: { rows: ctx.inputs.table.rows.length, files: 2, dataEgressBytes: 0, assetDownloads: [] } };
      }
      throw new Error(`No default mock for ${cap.id}`);
    };
  }
  return runners;
}

function mockApproval(records) {
  return async () => ({ approved: true, records: records || [{ id: 'doc-1', category: 'invoice', fields: { vendor: 'NORTHWIND PAPER CO.', total: '540.00' } }], approvedAt: '2026-01-01T00:00:00.000Z' });
}

test('Flow Foundry capability contracts are versioned, typed, bounded and digest-backed', () => {
  assert.equal(CAPABILITIES.length, 14);
  assert.equal(new Set(CAPABILITY_IDS).size, CAPABILITY_IDS.length);
  for (const cap of CAPABILITIES) {
    assert.ok(cap.id.endsWith('@1.0.0'));
    assert.equal(cap.version, '1.0.0');
    assert.ok(CATEGORY_META[cap.category], `category for ${cap.id}`);
    assert.ok(cap.title && cap.shortTitle && cap.sourceLab && cap.description);
    assert.ok(Array.isArray(cap.inputs) && Array.isArray(cap.outputs) && cap.params.length >= 0);
    for (const port of [...cap.inputs, ...cap.outputs]) {
      assert.ok(PORT_TYPES[port.type], `known port type ${port.type} on ${cap.id}`);
      assert.ok(port.label);
    }
    assert.equal(cap.runtime.deterministic, true);
    assert.equal(typeof cap.runtime.kind, 'string');
    assert.ok(cap.limits.maxDurationMs >= 1000 && cap.limits.maxInputBytes > 0 && cap.limits.maxOutputBytes > 0);
    assert.equal(cap.network.workflowDataEgress, false);
    assert.deepEqual(cap.network.externalHosts, []);
    for (const asset of cap.network.initializationAssets) {
      assert.ok(asset.path.startsWith('/assets/') || asset.path.startsWith('/experiments/'), `same-origin init asset ${asset.path}`);
      assert.ok(asset.bytes >= 0 && typeof asset.reason === 'string');
    }
    assert.match(cap.integrity.digest, /^sha256-[0-9a-f]{64}$/);
    assert.ok(cap.integrity.artifactCount >= 1);
    assert.equal(cap.integrity.artifactCount, cap.artifacts.length);
    assert.deepEqual(cap.artifacts, ARTIFACT_GROUPS[cap.id].artifacts);
    const defaults = defaultParams(cap.id);
    assert.deepEqual(validateParams(cap, defaults), { ok: true, errors: [], value: defaults });
  }
  assert.equal(getCapability('missing'), null);
  assert.ok(getPort(getCapability('wt/papersignal.extract-documents@1.0.0'), 'output', 'documents'));
  assert.equal(getPort(getCapability('wt/papersignal.extract-documents@1.0.0'), 'input', 'documents').type, 'document-batch');
  assert.equal(portsCompatible('document-batch', 'document-batch'), true);
  assert.equal(portsCompatible('document-batch', 'reconciliation-report'), false);
  assert.equal(portsCompatible('unknown', 'unknown'), false);
});

test('Flow Foundry parameter validation rejects out-of-range, unknown and unsafe values', () => {
  const reconcile = getCapability('wt/agentforge.reconcile@1.0.0');
  assert.equal(validateParams(reconcile, { toleranceCents: 200, dateWindowDays: 30, allowSplitPo: true, neutralizeCsvFormulas: true, maxRows: 1000 }).ok, true);
  const badTol = validateParams(reconcile, { ...defaultParams(reconcile.id), toleranceCents: 999999 });
  assert.equal(badTol.ok, false);
  assert.ok(badTol.errors.some((e) => e.includes('toleranceCents')));
  assert.equal(validateParams(reconcile, { ...defaultParams(reconcile.id), extra: 1 }).ok, false);
  assert.equal(validateParams(reconcile, { toleranceCents: 200 }).ok, false);
  const sqlCap = getCapability('wt/localaudit.sql-report@1.0.0');
  assert.equal(validateParams(sqlCap, { sql: 'SELECT 1' }).ok, true);
  for (const bad of ['DELETE FROM reconciliation', 'SELECT * FROM read_csv_auto(\'/etc/passwd\')', 'COPY reconciliation TO \'x.csv\'', 'SELECT 1; DROP TABLE reconciliation', 'SELECT * FROM http://example.invalid/x.csv', 'SELECT * FROM reconciliation WHERE note = \'delete\'']) {
    const res = validateParams(sqlCap, { sql: bad });
    assert.equal(res.ok, false, `SQL must be rejected: ${bad}`);
  }
  const alias = getCapability('wt/agentforge.normalize-records@1.0.0');
  assert.equal(validateParams(alias, { aliasMap: { 'acme supplies co': 'acme supplies' }, strict: true }).ok, true);
  assert.equal(validateParams(alias, { aliasMap: 'not-an-object', strict: true }).ok, false);
  assert.equal(validateParams(alias, { aliasMap: { x: 123 }, strict: true }).ok, false);
  const pixel = getCapability('wt/pixelfoundry.preprocess-images@1.0.0');
  assert.equal(validateParams(pixel, { ...defaultParams(pixel.id), rotate: 45 }).ok, false);
  assert.equal(validateParams(pixel, { ...defaultParams(pixel.id), brightness: 101 }).ok, false);
  const approval = getCapability('wt/flow.human-approval@1.0.0');
  assert.equal(validateParams(approval, { ...defaultParams(approval.id), note: 'ok', requireConfirmation: 'yes' }).ok, false);
});

test('Flow Foundry templates validate, export portable definitions without document contents, and cover all labs', () => {
  const ap = createApWorkflow();
  const apRes = validateWorkflow(ap);
  assert.equal(apRes.ok, true, apRes.errors.join(' '));
  assert.equal(ap.nodes.length, 8);
  assert.equal(ap.edges.length, 10);
  assert.deepEqual(apRes.order, ['input-docs', 'extract', 'approval', 'normalize', 'reconcile', 'exceptions', 'sql', 'export']);
  const capIds = new Set(ap.nodes.map((n) => n.capability));
  for (const token of ['papersignal', 'agentforge', 'localaudit', 'pixelfoundry']) {
    if (token === 'pixelfoundry') continue;
    assert.ok(Array.from(capIds).some((id) => id.includes(token)), `flagship uses ${token}`);
  }
  const scan = createScanWorkflow();
  const scanRes = validateWorkflow(scan);
  assert.equal(scanRes.ok, true, scanRes.errors.join(' '));
  assert.ok(scan.nodes.some((n) => n.capability.includes('pixelfoundry')));
  assert.ok(scan.nodes.some((n) => n.capability.includes('papersignal')));
  const spatial = createSpatialAnalysisWorkflow();
  const spatialRes = validateWorkflow(spatial);
  assert.equal(spatialRes.ok, true, spatialRes.errors.join(' '));
  assert.equal(spatial.nodes.length, 4);
  assert.equal(spatial.edges.length, 3);
  assert.deepEqual(spatialRes.order, ['spatial-input', 'classify', 'audit-sql', 'export']);
  assert.ok(spatial.nodes.some((n) => n.capability === 'wt/terrascope.classify-points@1.0.0'));
  assert.ok(spatial.nodes.some((n) => n.capability === 'wt/localaudit.sql-query@1.0.0'));
  assert.equal(PORT_TYPES['spatial-dataset'].label, 'Spatial dataset');
  const spatialExport = exportWorkflow(spatial);
  assert.equal(validateWorkflow(spatialExport).ok, true);
  assert.equal(spatialExport.requiredInputs.length, 0);
  assert.equal(spatialExport.capabilities.length, 4);
  const spatialText = JSON.stringify(spatialExport);
  for (const leak of ['C-001', 'T-NORTH', 'North District', '122.', 'features', 'coordinates']) {
    assert.equal(spatialText.includes(leak), false, `portable spatial export leaked ${leak}`);
  }
  const spatialSql = getCapability('wt/localaudit.sql-query@1.0.0');
  assert.equal(validateParams(spatialSql, defaultParams(spatialSql.id)).ok, true);
  for (const bad of ['DELETE FROM spatial_rows', 'SELECT * FROM read_csv_auto(\'/etc/passwd\')', 'SELECT * FROM http://example.invalid/x.csv', 'SELECT 1; DROP TABLE spatial_rows', 'LOAD spatial']) {
    assert.equal(validateParams(spatialSql, { sql: bad }).ok, false, `spatial SQL must reject ${bad}`);
  }
  assert.equal(getPort(spatialSql, 'input', 'table').type, 'analysis-table');
  assert.equal(getPort(getCapability('wt/flow.spatial-input@1.0.0'), 'output', 'dataset').type, 'spatial-dataset');
  assert.equal(WORKFLOW_TEMPLATES.length, 3);
  assert.ok(WORKFLOW_TEMPLATES.every((t) => t.id && t.fixtureId && t.create));
  assert.equal(workflowStats(ap).nodeCount, 8);

  const exported = exportWorkflow(ap, { sampleFixtures: { 'input-docs': 'ap-2026-q2' } });
  const text = JSON.stringify(exported);
  assert.equal(exported.schema, WORKFLOW_SCHEMA);
  assert.equal(exported.requiredInputs.length, 1);
  assert.equal(exported.requiredInputs[0].nodeId, 'input-docs');
  assert.equal(exported.requiredInputs[0].sampleFixtureId, 'ap-2026-q2');
  assert.equal(exported.capabilities.length, 8);
  for (const dep of exported.capabilities) {
    assert.ok(dep.id && dep.version === '1.0.0' && /^sha256-[0-9a-f]{64}$/.test(dep.integrity));
  }
  assert.equal(validateWorkflow(exported).ok, true);
  for (const leak of ['NORTHWIND', 'INV-2026', 'PO-2026', '%PDF', 'HARBOR HARDWARE', 'base64']) {
    assert.equal(text.includes(leak), false, `portable export leaked ${leak}`);
  }
  assert.equal(text.includes('bytes'), false);
  const withoutFixture = exportWorkflow(ap);
  assert.equal(withoutFixture.requiredInputs[0].sampleFixtureId, undefined);
  assert.deepEqual(derivedRequiredInputs(ap, { sampleFixtures: { 'input-docs': 'ap-2026-q2' } })[0].sampleFixtureId, 'ap-2026-q2');
});

test('Flow Foundry DAG validation rejects cycles, incompatible types, missing capabilities and bad parameters', () => {
  const ap = createApWorkflow();
  const missingCap = cloneWorkflow(ap);
  missingCap.nodes[1].capability = 'wt/missing@1.0.0';
  assert.equal(validateWorkflow(missingCap).ok, false);

  const badSchema = cloneWorkflow(ap);
  badSchema.schema = 'wrong';
  assert.equal(validateWorkflow(badSchema).ok, false);

  const unknownTop = cloneWorkflow(ap);
  unknownTop.code = 'process.exit()';
  assert.equal(validateWorkflow(unknownTop).ok, false);

  const badParam = cloneWorkflow(ap);
  badParam.nodes.find((n) => n.id === 'sql').params.sql = 'DROP TABLE reconciliation';
  const badParamRes = validateWorkflow(badParam);
  assert.equal(badParamRes.ok, false);
  assert.ok(badParamRes.errors.some((e) => e.includes('sql')));

  const incompatible = cloneWorkflow(ap);
  incompatible.edges.push({ id: 'e-bad', from: { node: 'approval', port: 'records' }, to: { node: 'sql', port: 'report' } });
  const incRes = validateWorkflow(incompatible);
  assert.equal(incRes.ok, false);
  assert.ok(incRes.errors.some((e) => e.includes('Incompatible connection')) || incRes.errors.some((e) => e.includes('already has an incoming')));

  const selfCycle = cloneWorkflow(createScanWorkflow());
  selfCycle.edges.push({ id: 'e-self', from: { node: 'preprocess', port: 'documents' }, to: { node: 'preprocess', port: 'documents' } });
  const selfRes = validateWorkflow(selfCycle);
  assert.equal(selfRes.ok, false);
  assert.ok(selfRes.errors.some((e) => e.toLowerCase().includes('cycle')));

  const cycle = cloneWorkflow(createScanWorkflow());
  cycle.edges = [
    { id: 'e-a', from: { node: 'input-scan', port: 'documents' }, to: { node: 'preprocess', port: 'documents' } },
    { id: 'e-b', from: { node: 'preprocess', port: 'documents' }, to: { node: 'extract', port: 'documents' } },
    { id: 'e-c', from: { node: 'extract', port: 'documents' }, to: { node: 'preprocess', port: 'documents' } },
  ];
  const cycRes = validateWorkflow(cycle);
  assert.equal(cycRes.ok, false);
  assert.ok(cycRes.errors.some((e) => e.toLowerCase().includes('cycle')));

  const missingInput = cloneWorkflow(ap);
  missingInput.edges = missingInput.edges.filter((e) => !(e.to.node === 'extract' && e.to.port === 'documents'));
  const miRes = validateWorkflow(missingInput);
  assert.equal(miRes.ok, false);
  assert.ok(miRes.errors.some((e) => e.includes('Required input "extract.documents"')));

  const dupNode = cloneWorkflow(ap);
  dupNode.nodes.push(cloneWorkflow(dupNode.nodes[0]));
  assert.equal(validateWorkflow(dupNode).ok, false);

  const duplicateEdge = cloneWorkflow(ap);
  duplicateEdge.edges.push({ ...duplicateEdge.edges[0] });
  assert.equal(validateWorkflow(duplicateEdge).ok, false);

  const badSettings = cloneWorkflow(ap);
  badSettings.settings.maxDurationMs = 99999999;
  assert.equal(validateWorkflow(badSettings).ok, false);

  const badIntegrity = exportWorkflow(ap);
  badIntegrity.capabilities[0].integrity = 'sha256-' + '0'.repeat(64);
  assert.equal(validateWorkflow(badIntegrity).ok, false);

  const badRequired = exportWorkflow(ap);
  badRequired.requiredInputs[0].nodeId = 'missing-node';
  assert.equal(validateWorkflow(badRequired).ok, false);

  // canConnect direct checks
  const twoInputs = cloneWorkflow(ap);
  twoInputs.nodes.push(createNode('wt/pixelfoundry.preprocess-images@1.0.0', { id: 'p1', position: { x: 10, y: 10 } }));
  twoInputs.nodes.push(createNode('wt/pixelfoundry.preprocess-images@1.0.0', { id: 'p2', position: { x: 200, y: 10 } }));
  assert.equal(canConnect(twoInputs, { node: 'approval', port: 'records' }, { node: 'p1', port: 'documents' }).ok, false);
  assert.equal(canConnect(twoInputs, { node: 'p1', port: 'documents' }, { node: 'p2', port: 'documents' }).ok, true);
  twoInputs.edges.push({ id: 'e-p1-p2', from: { node: 'p1', port: 'documents' }, to: { node: 'p2', port: 'documents' } });
  const cyc = canConnect(twoInputs, { node: 'p2', port: 'documents' }, { node: 'p1', port: 'documents' });
  assert.equal(cyc.ok, false);
  assert.ok(cyc.errors.some((e) => e.toLowerCase().includes('cycle')));
  assert.equal(canConnect(twoInputs, { node: 'p1', port: 'documents' }, { node: 'p2', port: 'documents' }).ok, false, 'duplicate/occupied input');
  assert.equal(canConnect(twoInputs, { node: 'p1', port: 'nope' }, { node: 'p2', port: 'documents' }).ok, false);
});

test('Flow Foundry AI candidate helpers validate strictly and fill only envelope metadata', () => {
  assert.equal(slugifyWorkflowName('AI Receipt / Intake!'), 'ai-receipt-intake');
  assert.equal(slugifyWorkflowName(''), 'ai-workflow');
  const prompt = buildAiWorkflowSystemPrompt();
  for (const id of CAPABILITY_IDS) assert.ok(prompt.includes(id), `prompt includes ${id}`);
  const schema = buildAiWorkflowResponseSchema();
  assert.equal(schema.name, 'flow_foundry_workflow_candidate');
  assert.equal(schema.schema.additionalProperties, false);
  assert.deepEqual(schema.schema.required, ['name', 'description', 'workflow']);

  const candidate = {
    name: 'AI receipt intake',
    description: 'Extract, approve and export receipts.',
    workflow: {
      schema: WORKFLOW_SCHEMA,
      id: 'ai-receipt-intake',
      name: 'AI receipt intake',
      nodes: [
        createNode('wt/flow.documents-input@1.0.0', { id: 'input-docs', position: { x: 10, y: 10 } }),
        createNode('wt/papersignal.extract-documents@1.0.0', { id: 'extract', position: { x: 220, y: 10 } }),
        createNode('wt/flow.human-approval@1.0.0', { id: 'approval', position: { x: 430, y: 10 } }),
        createNode('wt/flow.export-records@1.0.0', { id: 'export', position: { x: 640, y: 10 } }),
      ],
      edges: [
        { id: 'e1', from: { node: 'input-docs', port: 'documents' }, to: { node: 'extract', port: 'documents' } },
        { id: 'e2', from: { node: 'extract', port: 'documents' }, to: { node: 'approval', port: 'documents' } },
        { id: 'e3', from: { node: 'approval', port: 'records' }, to: { node: 'export', port: 'records' } },
      ],
      settings: { maxDurationMs: 30000, failurePolicy: 'fail-fast' },
    },
  };
  const ok = validateAiWorkflowCandidate(candidate, { model: 'test/model' });
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.equal(ok.workflow.createdWith.mode, 'ai-assisted');
  assert.equal(ok.workflow.createdWith.model, 'test/model');
  assert.equal(ok.workflow.requiredInputs, undefined);
  assert.equal(workflowContainsInputNode(ok.workflow), true);

  const missingCap = cloneWorkflow(candidate);
  missingCap.workflow.nodes[1].capability = 'wt/unknown@1.0.0';
  assert.equal(validateAiWorkflowCandidate(missingCap).ok, false);
  const wrongType = cloneWorkflow(candidate);
  wrongType.workflow.edges[2] = { id: 'e3', from: { node: 'approval', port: 'records' }, to: { node: 'extract', port: 'documents' } };
  assert.equal(validateAiWorkflowCandidate(wrongType).ok, false);
  const noWorkflow = { name: 'x', description: 'y' };
  assert.equal(validateAiWorkflowCandidate(noWorkflow).ok, false);
  const badParam = cloneWorkflow(candidate);
  badParam.workflow.nodes[1].params.minConfidence = 2;
  assert.equal(validateAiWorkflowCandidate(badParam).ok, false);
  const embedded = cloneWorkflow(candidate);
  embedded.workflow.requiredInputs = [{ nodeId: 'input-docs', portId: 'documents', type: 'document-batch', multiple: true, accept: ['.pdf'], sampleFixtureId: 'ap-2026-q2' }];
  const cleaned = validateAiWorkflowCandidate(embedded);
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.workflow.requiredInputs, undefined, 'AI runtime-owned input metadata is stripped');
});

test('Flow Foundry engine executes flagship DAG with pause/resume, transfers, telemetry and deterministic replay signature', async () => {
  const workflow = createApWorkflow();
  const runners = mockRunners();
  const inputBindings = { 'input-docs': { files: [{ name: 'doc.pdf', mime: 'application/pdf', format: 'pdf', bytes: new Uint8Array([1, 2, 3]) }] } };
  const events = [];
  let approvedCalls = 0;
  const result = await executeWorkflowGraph({
    workflow,
    runners,
    inputBindings,
    approve: async (request) => {
      approvedCalls += 1;
      assert.equal(request.documents.length, 1);
      assert.equal(request.requireConfirmation, true);
      return mockApproval()();
    },
    onEvent: (ev) => events.push(ev.type),
  });
  const receipt = result.receipt;
  assert.equal(receipt.schema, RECEIPT_SCHEMA);
  assert.equal(receipt.status, 'succeeded');
  assert.equal(approvedCalls, 1);
  assert.equal(receipt.nodes.length, 8);
  assert.ok(receipt.nodes.every((n) => n.status === 'succeeded'));
  assert.equal(receipt.transfers.length, 10);
  assert.equal(receipt.approvals.length, 1);
  assert.equal(receipt.approvals[0].documentsApproved, 1);
  assert.equal(receipt.approvals[0].operator, 'unit-test');
  assert.equal(receipt.network.workflowDataEgressBytes, 0);
  assert.equal(receipt.inference.calls, 0);
  assert.equal(receipt.inference.costMicros, 0);
  assert.ok(receipt.network.initializationAssetDownloads.length >= 3);
  assert.ok(receipt.network.initializationAssetDownloads.every((a) => a.source === 'same-origin'));
  assert.equal(receipt.nodes.find((n) => n.nodeId === 'approval').waitMs >= 0, true);
  assert.ok(receipt.nodes.every((n) => typeof n.durationMs === 'number' && n.capabilityVersion === '1.0.0' && /^sha256-/.test(n.integrity)));
  assert.ok(events.includes('run-start') && events.includes('approval-request') && events.includes('run-complete'));
  assert.match(receipt.provenance.replaySignature, /^sha256-[0-9a-f]{64}$/);
  assert.equal(receipt.workflow.sha256.length, 64);
  assert.ok(result.artifacts.get('export').bundle.files.length >= 1);
  assert.equal(result.outputs.export.terminal, true);
  assert.equal(result.outputs.extract.terminal, false);
  assert.equal(topologicalOrder(workflow.nodes, workflow.edges).cycleNodes.length, 0);

  // Deterministic replay: same inputs/workflow/approval decision -> same replay signature and output hashes.
  const result2 = await executeWorkflowGraph({ workflow, runners: mockRunners(), inputBindings, approve: mockApproval() });
  assert.equal(result2.receipt.provenance.replaySignature, receipt.provenance.replaySignature);
  assert.deepEqual(result2.receipt.transfers.map((t) => t.artifact.sha256), receipt.transfers.map((t) => t.artifact.sha256));
  assert.equal(result2.receipt.nodes.find((n) => n.nodeId === 'extract').outputs.documents.sha256, receipt.nodes.find((n) => n.nodeId === 'extract').outputs.documents.sha256);
});

test('Flow Foundry spatial template runs classification + Local Audit SQL reporting with typed transfers and zero egress', async () => {
  const workflow = createSpatialAnalysisWorkflow();
  const result = await executeWorkflowGraph({ workflow, runners: mockRunners() });
  const receipt = result.receipt;
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.nodes.length, 4);
  assert.deepEqual(receipt.transfers.map((t) => t.type), ['spatial-dataset', 'analysis-table', 'analysis-table']);
  assert.equal(receipt.approvals.length, 0);
  assert.equal(receipt.network.workflowDataEgressBytes, 0);
  assert.equal(receipt.inference.calls, 0);
  assert.equal(result.artifacts.get('classify').table.kind, 'spatial-classification');
  assert.equal(result.artifacts.get('audit-sql').table.kind, 'spatial-sql-summary');
  const bundle = result.artifacts.get('export').bundle;
  assert.equal(bundle.schema, 'wasmtastic.flow-export-analysis/v0.1');
  assert.equal(bundle.files.length, 2);
  assert.equal(result.outputs.export.terminal, true);
  assert.ok(receipt.network.initializationAssetDownloads.some((a) => a.path === '/assets/lib/terrascope/spatial.duckdb_extension.wasm'));
  const replay = await executeWorkflowGraph({ workflow, runners: mockRunners() });
  assert.equal(replay.receipt.provenance.replaySignature, receipt.provenance.replaySignature);
});

test('Flow Foundry engine propagates approval rejection, cancellation, timeout, failure policy and egress violations', async () => {
  const workflow = createApWorkflow();
  const inputBindings = { 'input-docs': { files: [{ name: 'doc.pdf', mime: 'application/pdf', format: 'pdf', bytes: new Uint8Array([1, 2, 3]) }] } };

  // Approval rejection blocks all downstream nodes.
  const rejected = await executeWorkflowGraph({ workflow, runners: mockRunners(), inputBindings, approve: async () => ({ approved: false }) });
  assert.equal(rejected.receipt.status, 'failed');
  assert.equal(rejected.receipt.error.code, 'APPROVAL_REJECTED');
  assert.equal(rejected.receipt.error.nodeId, 'approval');
  const statuses = Object.fromEntries(rejected.receipt.nodes.map((n) => [n.nodeId, n.status]));
  assert.equal(statuses.approval, 'failed');
  for (const id of ['normalize', 'reconcile', 'exceptions', 'sql', 'export']) assert.equal(statuses[id], 'blocked');
  assert.equal(rejected.receipt.approvals.length, 0);

  // Missing approval handler fails cleanly.
  const noApproval = await executeWorkflowGraph({ workflow, runners: mockRunners(), inputBindings });
  assert.equal(noApproval.receipt.status, 'failed');
  assert.equal(noApproval.receipt.error.code, 'NO_APPROVAL_HANDLER');

  // Cancellation while paused at approval -> approval node cancelled, rest skipped.
  const ac = new AbortController();
  const pendingRun = executeWorkflowGraph({
    workflow,
    runners: mockRunners(),
    inputBindings,
    signal: ac.signal,
    approve: (request, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted by test')), { once: true });
        setTimeout(() => ac.abort(new Error('test cancel')), 10);
      }),
  });
  const cancelled = await pendingRun;
  assert.equal(cancelled.receipt.status, 'cancelled');
  assert.equal(cancelled.receipt.error.code, 'CANCELLED');
  assert.equal(cancelled.receipt.nodes.find((n) => n.nodeId === 'approval').status, 'cancelled');
  assert.equal(cancelled.receipt.nodes.find((n) => n.nodeId === 'normalize').status, 'skipped');
  assert.equal(cancelled.receipt.nodes.find((n) => n.nodeId === 'export').status, 'skipped');

  // Failure propagation fail-fast: extract fails -> approval and everything else blocked/skipped, downstream never run.
  let downstreamRan = false;
  const failingRunners = mockRunners({
    'wt/papersignal.extract-documents@1.0.0': async () => { throw new Error('simulated OCR failure'); },
    'wt/flow.human-approval@1.0.0': async () => { downstreamRan = true; throw new Error('should not run'); },
  });
  const failed = await executeWorkflowGraph({ workflow, runners: failingRunners, inputBindings, approve: mockApproval() });
  assert.equal(failed.receipt.status, 'failed');
  assert.equal(failed.receipt.error.nodeId, 'extract');
  assert.equal(failed.receipt.error.code, 'CAPABILITY_ERROR');
  const failStatuses = Object.fromEntries(failed.receipt.nodes.map((n) => [n.nodeId, n.status]));
  assert.equal(failStatuses.extract, 'failed');
  assert.equal(failStatuses.approval, 'blocked');
  assert.equal(failStatuses.normalize, 'blocked');
  assert.equal(failStatuses.export, 'blocked');
  assert.equal(downstreamRan, false);

  // Independent branches with continue-independent: failed pixel branch doesn't block unrelated extract branch -> partial-failure.
  const branchWf = {
    schema: WORKFLOW_SCHEMA,
    id: 'branch-test',
    name: 'Branch failure test',
    version: '1.0.0',
    nodes: [
      createNode('wt/flow.documents-input@1.0.0', { id: 'in-a', position: { x: 10, y: 10 } }),
      createNode('wt/flow.documents-input@1.0.0', { id: 'in-b', position: { x: 10, y: 200 } }),
      createNode('wt/pixelfoundry.preprocess-images@1.0.0', { id: 'pixel', position: { x: 240, y: 10 } }),
      createNode('wt/papersignal.extract-documents@1.0.0', { id: 'extract', position: { x: 240, y: 200 } }),
    ],
    edges: [
      { id: 'e-a', from: { node: 'in-a', port: 'documents' }, to: { node: 'pixel', port: 'documents' } },
      { id: 'e-b', from: { node: 'in-b', port: 'documents' }, to: { node: 'extract', port: 'documents' } },
    ],
    settings: { maxDurationMs: 30000, failurePolicy: 'continue-independent' },
  };
  const branchRunners = mockRunners({
    'wt/pixelfoundry.preprocess-images@1.0.0': async () => { throw new Error('image branch failure'); },
  });
  const partial = await executeWorkflowGraph({
    workflow: branchWf,
    runners: branchRunners,
    inputBindings: { 'in-a': { files: [{ name: 'a.png', mime: 'image/png', bytes: new Uint8Array([1]) }] }, 'in-b': { files: [{ name: 'b.pdf', mime: 'application/pdf', bytes: new Uint8Array([1]) }] } },
  });
  assert.equal(partial.receipt.status, 'partial-failure');
  const bStatuses = Object.fromEntries(partial.receipt.nodes.map((n) => [n.nodeId, n.status]));
  assert.equal(bStatuses.pixel, 'failed');
  assert.equal(bStatuses.inputs || bStatuses['in-a'], 'succeeded');
  assert.equal(bStatuses.extract, 'succeeded');
  assert.equal(bStatuses['in-b'], 'succeeded');

  // Node timeout with bounded duration override.
  const fastCapabilities = {
    ...CAPABILITY_MAP,
    'wt/papersignal.extract-documents@1.0.0': { ...CAPABILITY_MAP['wt/papersignal.extract-documents@1.0.0'], limits: { ...CAPABILITY_MAP['wt/papersignal.extract-documents@1.0.0'].limits, maxDurationMs: 30 } },
  };
  const timeoutRunners = mockRunners({
    'wt/papersignal.extract-documents@1.0.0': (ctx) => new Promise((resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  const timedOut = await executeWorkflowGraph({ workflow, capabilities: fastCapabilities, runners: timeoutRunners, inputBindings, approve: mockApproval() });
  assert.equal(timedOut.receipt.status, 'failed');
  assert.equal(timedOut.receipt.error.nodeId, 'extract');
  assert.equal(timedOut.receipt.error.code, 'NODE_TIMEOUT');

  // Approval wait timeout with shortened contract parameter bound.
  const approvalCap = CAPABILITY_MAP['wt/flow.human-approval@1.0.0'];
  const quickApproval = {
    ...approvalCap,
    params: approvalCap.params.map((p) => (p.key === 'maxWaitMs' ? { ...p, min: 1 } : p)),
  };
  const quickCaps = { ...CAPABILITY_MAP, 'wt/flow.human-approval@1.0.0': quickApproval };
  const quickWf = cloneWorkflow(workflow);
  quickWf.nodes.find((n) => n.id === 'approval').params.maxWaitMs = 20;
  const waitTimeout = await executeWorkflowGraph({ workflow: quickWf, capabilities: quickCaps, runners: mockRunners(), inputBindings, approve: () => new Promise(() => {}) });
  assert.equal(waitTimeout.receipt.status, 'failed');
  assert.equal(waitTimeout.receipt.error.nodeId, 'approval');
  assert.equal(waitTimeout.receipt.error.code, 'APPROVAL_TIMEOUT');

  // Workflow data egress and external initialization assets are forbidden.
  const egressRunners = mockRunners({
    'wt/flow.documents-input@1.0.0': async () => ({ outputs: { documents: [{ id: 'in-1', name: 'x', mime: 'application/pdf', bytes: new Uint8Array([1]) }] }, telemetry: { dataEgressBytes: 42 } }),
  });
  const egressRes = await executeWorkflowGraph({ workflow, runners: egressRunners, inputBindings, approve: mockApproval() });
  assert.equal(egressRes.receipt.status, 'failed');
  assert.equal(egressRes.receipt.error.code, 'EGRESS_VIOLATION');
  const externalAsset = mockRunners({
    'wt/flow.documents-input@1.0.0': async () => ({ outputs: { documents: [{ id: 'in-1', name: 'x', mime: 'application/pdf', bytes: new Uint8Array([1]) }] }, telemetry: { dataEgressBytes: 0, assetDownloads: [{ source: 'external', kind: 'js', bytes: 1 }] } }),
  });
  const extRes = await executeWorkflowGraph({ workflow, runners: externalAsset, inputBindings, approve: mockApproval() });
  assert.equal(extRes.receipt.status, 'failed');
  assert.equal(extRes.receipt.error.code, 'EGRESS_VIOLATION');

  // Invalid workflows / unavailable runners are rejected before execution.
  await assert.rejects(() => executeWorkflowGraph({ workflow: { ...workflow, edges: [...workflow.edges, { id: 'bad', from: { node: 'approval', port: 'records' }, to: { node: 'extract', port: 'documents' } }] }, runners: mockRunners(), inputBindings }), (err) => err instanceof FlowRunError && err.code === 'INVALID_WORKFLOW');
  const missingRunnerMap = mockRunners();
  delete missingRunnerMap['wt/localaudit.sql-report@1.0.0'];
  await assert.rejects(() => executeWorkflowGraph({ workflow, runners: missingRunnerMap, inputBindings, approve: mockApproval() }), (err) => err instanceof FlowRunError && err.code === 'UNAVAILABLE_CAPABILITY');
});

test('Flow Foundry artifact fingerprints/summaries and sweep digests are consistent', async () => {
  const s1 = await summarizeArtifact('hello', 'text/csv');
  const s2 = await summarizeArtifact('hello', 'text/csv');
  assert.equal(s1.sha256, s2.sha256);
  assert.equal(s1.bytes, 5);
  assert.equal(s1.type, 'text/csv');
  const docs = [{ id: 'a', name: 'x', mime: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) }];
  const ds = await summarizeArtifact(docs, 'document-batch');
  assert.equal(ds.itemCount, 1);
  assert.equal(ds.bytes, 3);
  assert.equal(ds.sha256, sha256(Buffer.from([1, 2, 3])));
  assert.match(ds.summary, /1 document/);
  assert.equal(await sha256Text('abc'), sha256(Buffer.from('abc')));

  // Every generated artifact digest matches the actual repository file.
  assert.ok(Object.keys(ARTIFACT_DIGESTS).length >= 30);
  for (const [rel, expected] of Object.entries(ARTIFACT_DIGESTS)) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `missing artifact ${rel}`);
    assert.equal(sha256(fs.readFileSync(full)), expected, `digest drift for ${rel} (run tools/build-flow-foundry-digests.mjs)`);
  }
  for (const cap of CAPABILITIES) {
    assert.equal(cap.integrity.digest, ARTIFACT_GROUPS[cap.id].digest);
  }
});

test('Flow Foundry synthetic fixtures include independent ground truth for flagship, scan and fresh replay', () => {
  const demo = path.join(ROOT, 'experiments', 'flow-foundry', 'demo');
  const apGt = JSON.parse(fs.readFileSync(path.join(demo, 'ap-2026-q2', 'ground_truth.json'), 'utf8'));
  assert.equal(apGt.synthetic, true);
  assert.equal(apGt.documents.length, 5);
  for (const doc of apGt.documents) {
    const p = path.join(demo, 'ap-2026-q2', doc.name);
    assert.ok(fs.existsSync(p));
    assert.equal(fs.readFileSync(p).subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(doc.fields.vendor && doc.fields.total);
    assert.equal(doc.category === 'invoice' || doc.category === 'purchase_order', true);
  }
  assert.equal(apGt.reconciliation.expectedRows.length, 3);
  assert.deepEqual(apGt.reconciliation.expectedExceptionInvoices, ['INV-2026-1002', 'INV-2026-1003']);
  assert.equal(apGt.reconciliation.expectedCounts.cntExact, 1);
  assert.equal(apGt.reconciliation.expectedCounts.cntVarFlag, 1);
  assert.equal(apGt.reconciliation.expectedCounts.cntUnmatched, 1);
  assert.equal(apGt.reconciliation.expectedCounts.totalInvoiceCents, 92960);
  assert.equal(apGt.sql.expectedRowCount, 3);
  assert.equal(apGt.sql.expectedTotalInvoiceCents, 92960);
  const scanGt = JSON.parse(fs.readFileSync(path.join(demo, 'scan-invoice', 'ground_truth.json'), 'utf8'));
  assert.equal(scanGt.documents.length, 1);
  assert.equal(scanGt.documents[0].fields.vendor, 'ORCHARD TIN WORKS');
  assert.ok(fs.existsSync(path.join(demo, 'scan-invoice', 'scan-invoice.png')));
  const freshGt = JSON.parse(fs.readFileSync(path.join(demo, 'fresh-2026-q3', 'ground_truth.json'), 'utf8'));
  assert.equal(freshGt.documents.length, 2);
  assert.equal(freshGt.reconciliation.expectedRows.length, 1);
  assert.equal(freshGt.reconciliation.expectedExceptions, 0);
  assert.equal(freshGt.reconciliation.expectedRows[0].status, 'MATCHED');
  // All fixture emails use reserved .example domains.
  for (const fixture of [apGt, scanGt, freshGt]) {
    const text = JSON.stringify(fixture);
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g) || [];
    for (const email of emails) assert.match(email, /@[a-z0-9.-]+\.example$/i);
  }
});
