/**
 * Flow Foundry native runners: input binding, human approval gate and local
 * export packagers. These contain no lab engine code; lab capabilities live in
 * their own adapters.
 */
import { toSafeCsv, neutralizeCsvCell } from '../../../agentforge/src/csv.js';
import { FlowRunError } from '../engine.js';

const MAX_DOCS = 12;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const ALLOWED_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_CATEGORIES = new Set(['invoice', 'purchase_order']);

function bytesOf(doc) {
  return doc?.bytes instanceof Uint8Array ? doc.bytes.byteLength : 0;
}

function sanitizeText(v, max = 240) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return s.length > max ? s.slice(0, max) : s;
}

export async function runDocumentsInput(ctx) {
  const binding = ctx.inputBindings?.[ctx.node.id];
  const files = Array.isArray(binding) ? binding : binding?.files || [];
  if (!files.length) {
    throw new FlowRunError(`Input node "${ctx.node.id}" has no bound documents. Load a synthetic fixture or choose local files before running.`, 'INPUT_MISSING', ctx.node.id);
  }
  if (files.length > MAX_DOCS) throw new FlowRunError(`Input batch has ${files.length} documents; max is ${MAX_DOCS}.`, 'INPUT_LIMIT', ctx.node.id);
  let total = 0;
  const docs = files.map((f, i) => {
    if (!f || !(f.bytes instanceof Uint8Array)) throw new FlowRunError(`Input file #${i + 1} is missing bytes.`, 'INPUT_INVALID', ctx.node.id);
    if (f.bytes.byteLength === 0) throw new FlowRunError(`Input file #${i + 1} is empty.`, 'INPUT_INVALID', ctx.node.id);
    if (f.bytes.byteLength > 20 * 1024 * 1024) throw new FlowRunError(`Input file #${i + 1} exceeds 20 MiB per-file limit.`, 'INPUT_LIMIT', ctx.node.id);
    if (!ALLOWED_MIMES.has(f.mime)) throw new FlowRunError(`Input file #${i + 1} has unsupported MIME type "${f.mime}". Use PDF, PNG, JPEG or WebP.`, 'INPUT_INVALID', ctx.node.id);
    total += f.bytes.byteLength;
    return {
      id: `in-${i + 1}`,
      name: sanitizeText(f.name || `document-${i + 1}`, 120),
      mime: f.mime,
      format: f.format || f.mime.split('/').pop().replace('jpeg', 'jpg'),
      bytes: f.bytes,
      source: binding?.fixtureId ? 'synthetic-fixture' : 'local-user-file',
    };
  });
  if (total > MAX_TOTAL_BYTES) throw new FlowRunError(`Input batch is ${total} bytes; limit is ${MAX_TOTAL_BYTES} bytes.`, 'INPUT_LIMIT', ctx.node.id);
  const mimeCounts = {};
  for (const d of docs) mimeCounts[d.mime] = (mimeCounts[d.mime] || 0) + 1;
  return {
    outputs: { documents: docs },
    telemetry: {
      documents: docs.length,
      inputBytes: total,
      mimeTypes: mimeCounts,
      bindingSource: binding?.fixtureId ? 'synthetic_fixture' : 'local_user_files',
      fixtureId: binding?.fixtureId || null,
      dataEgressBytes: 0,
      assetDownloads: [],
      note: 'Files were already in the browser tab; execution performs no network requests.',
    },
  };
}

export async function runHumanApproval(ctx) {
  const docs = ctx.inputs.documents;
  if (!Array.isArray(docs) || docs.length === 0) throw new FlowRunError('Approval gate received no extracted documents.', 'INVALID_INPUT', ctx.node.id);
  const request = {
    nodeId: ctx.node.id,
    note: ctx.params.note,
    requireConfirmation: Boolean(ctx.params.requireConfirmation),
    maxWaitMs: ctx.params.maxWaitMs,
    documents: docs.map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      classification: d.classification,
      kind: d.kind,
      textSource: d.textSource,
      fields: d.fields,
      validation: d.validation,
      warnings: d.warnings || [],
    })),
  };
  const decision = await ctx.requestApproval(request);
  if (!decision || decision.approved !== true) throw new FlowRunError('Human reviewer rejected the approval checkpoint.', 'APPROVAL_REJECTED', ctx.node.id);
  const incomingRecords = Array.isArray(decision.records) ? decision.records : [];
  if (incomingRecords.length !== docs.length) {
    throw new FlowRunError(`Approval decision returned ${incomingRecords.length} record(s) for ${docs.length} document(s).`, 'APPROVAL_INVALID', ctx.node.id);
  }
  const seen = new Set();
  const records = incomingRecords.map((rec, i) => {
    if (!rec || typeof rec !== 'object') throw new FlowRunError(`Approved record #${i + 1} is invalid.`, 'APPROVAL_INVALID', ctx.node.id);
    const id = String(rec.id || docs[i].id);
    if (seen.has(id)) throw new FlowRunError(`Duplicate approved record id "${id}".`, 'APPROVAL_INVALID', ctx.node.id);
    seen.add(id);
    const category = String(rec.category || '');
    if (!ALLOWED_CATEGORIES.has(category)) {
      throw new FlowRunError(`Approved record "${id}" category "${category}" is not invoice or purchase_order.`, 'APPROVAL_INVALID', ctx.node.id);
    }
    if (!rec.fields || typeof rec.fields !== 'object' || Array.isArray(rec.fields)) throw new FlowRunError(`Approved record "${id}" is missing fields.`, 'APPROVAL_INVALID', ctx.node.id);
    const fields = {};
    for (const [key, value] of Object.entries(rec.fields)) {
      if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) throw new FlowRunError(`Approved record "${id}" has invalid field key "${key}".`, 'APPROVAL_INVALID', ctx.node.id);
      if (value !== null && typeof value !== 'string') throw new FlowRunError(`Approved record "${id}" field "${key}" must be text or null.`, 'APPROVAL_INVALID', ctx.node.id);
      if (typeof value === 'string' && value.length > 240) throw new FlowRunError(`Approved record "${id}" field "${key}" exceeds 240 characters.`, 'APPROVAL_INVALID', ctx.node.id);
      fields[key] = value === null ? null : value.trim();
    }
    return {
      id,
      category,
      fields,
      approved: true,
      approvedAt: decision.approvedAt || new Date().toISOString(),
      edited: Boolean(rec.edited),
    };
  });
  const editedFields = records.reduce((a, r) => a + (r.edited ? 1 : 0), 0);
  const approvedAt = decision.approvedAt || new Date().toISOString();
  const approvalRecord = {
    nodeId: ctx.node.id,
    approved: true,
    operator: 'local-reviewer',
    documentsApproved: records.length,
    editedFields,
    documentIds: records.map((r) => r.id),
    approvedAt,
    note: sanitizeText(ctx.params.note, 160),
  };
  return {
    outputs: { records: records.map((r) => ({ id: r.id, category: r.category, fields: r.fields, approved: true })) },
    telemetry: {
      approval: approvalRecord,
      documentsApproved: records.length,
      editedFields,
      confirmationRequired: Boolean(ctx.params.requireConfirmation),
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

function safeCsvForRecords(records) {
  const headers = ['id', 'category', 'vendor', 'invoice_number', 'po_number', 'document_date', 'subtotal', 'tax', 'total', 'currency'];
  const rows = records.map((r) => ({
    id: neutralizeCsvCell(r.id),
    category: neutralizeCsvCell(r.category),
    vendor: neutralizeCsvCell(r.fields?.vendor || ''),
    invoice_number: neutralizeCsvCell(r.fields?.invoice_number || ''),
    po_number: neutralizeCsvCell(r.fields?.po_number || ''),
    document_date: neutralizeCsvCell(r.fields?.document_date || ''),
    subtotal: neutralizeCsvCell(r.fields?.subtotal || ''),
    tax: neutralizeCsvCell(r.fields?.tax || ''),
    total: neutralizeCsvCell(r.fields?.total || ''),
    currency: neutralizeCsvCell(r.fields?.currency || ''),
  }));
  return toSafeCsv(headers, rows);
}

export async function runExportRecords(ctx) {
  const records = ctx.inputs.records;
  if (!Array.isArray(records) || records.length === 0) throw new FlowRunError('No approved records to export.', 'INVALID_INPUT', ctx.node.id);
  const csv = safeCsvForRecords(records);
  const bundle = {
    schema: 'wasmtastic.flow-export-records/v0.1',
    workflowId: ctx.runContext.workflowId,
    recordCount: records.length,
    records,
    ...(ctx.params.includeCsv ? { files: [{ name: 'approved-records.csv', mime: 'text/csv', text: csv }] } : {}),
  };
  return {
    outputs: { bundle },
    telemetry: {
      records: records.length,
      files: ctx.params.includeCsv ? 1 : 0,
      exportBytes: JSON.stringify(bundle).length + (ctx.params.includeCsv ? csv.length : 0),
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

export async function runExportConsolidated(ctx) {
  const report = ctx.inputs.reconciliation;
  const exceptionReport = ctx.inputs.exceptions;
  const analysis = ctx.inputs.analysis;
  if (!report || !exceptionReport || !analysis) throw new FlowRunError('Consolidated export requires reconciliation, exception-report and SQL analysis inputs.', 'INVALID_INPUT', ctx.node.id);
  const label = String(ctx.params.bundleLabel || 'accounts-payable').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60) || 'accounts-payable';
  const reconSummary = {
    checksumSha256: report.checksumSha256,
    summary: report.summary,
    invariants: report.invariants,
    rows: report.rows,
    exceptionsCsv: report.exceptionsCsv,
  };
  const sqlCsv = analysis.columns?.length
    ? toSafeCsv(
        analysis.columns.map((c) => c.name),
        analysis.rows.map((row) => Object.fromEntries(analysis.columns.map((c) => [c.name, neutralizeCsvCell(row[c.name] ?? '')]))),
      )
    : '';
  const files = [
    { name: `${label}-reconciliation.json`, mime: 'application/json', text: JSON.stringify(reconSummary, null, 2) },
    { name: `${label}-exceptions.json`, mime: 'application/json', text: JSON.stringify(exceptionReport, null, 2) },
    ...(ctx.params.includeCsv ? [{ name: `${label}-exceptions.csv`, mime: 'text/csv', text: exceptionReport.csv || report.exceptionsCsv || '' }] : []),
    { name: `${label}-sql-analysis.json`, mime: 'application/json', text: JSON.stringify(analysis, null, 2) },
    ...(ctx.params.includeCsv && sqlCsv ? [{ name: `${label}-sql-analysis.csv`, mime: 'text/csv', text: sqlCsv }] : []),
  ];
  const bundle = {
    schema: 'wasmtastic.flow-consolidated/v0.1',
    workflowId: ctx.runContext.workflowId,
    label,
    reconciliation: reconSummary,
    exceptions: exceptionReport,
    analysis,
    files,
  };
  const exportBytes = JSON.stringify(bundle).length + files.reduce((a, f) => a + f.text.length, 0);
  return {
    outputs: { bundle },
    telemetry: {
      files: files.length,
      reconciliationRows: report.rows?.length || 0,
      exceptionCount: exceptionReport.count || 0,
      sqlRows: analysis.rows?.length || 0,
      exportBytes,
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

export async function runExportAnalysis(ctx) {
  const table = ctx.inputs.table;
  if (!table || !Array.isArray(table.rows) || !Array.isArray(table.columns) || !table.columns.length) {
    throw new FlowRunError('Export analysis requires an analysis-table artifact with columns and rows.', 'INVALID_INPUT', ctx.node.id);
  }
  if (table.rows.length > 12000) throw new FlowRunError(`Analysis table has ${table.rows.length} rows; max is 12000.`, 'INPUT_LIMIT', ctx.node.id);
  const label = String(ctx.params.bundleLabel || 'spatial-analysis').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60) || 'spatial-analysis';
  const headers = table.columns.map((c) => String(c.name));
  const rows = table.rows.map((row) => Object.fromEntries(headers.map((name) => [name, neutralizeCsvCell(row[name] ?? '')])));
  const csv = toSafeCsv(headers, rows);
  const files = [
    { name: `${label}-analysis.json`, mime: 'application/json', text: JSON.stringify(table, null, 2) },
    ...(ctx.params.includeCsv ? [{ name: `${label}-analysis.csv`, mime: 'text/csv', text: csv }] : []),
  ];
  const bundle = {
    schema: 'wasmtastic.flow-export-analysis/v0.1',
    workflowId: ctx.runContext.workflowId,
    label,
    tableKind: table.kind || 'analysis-table',
    sql: table.sql || null,
    columns: table.columns,
    rows: table.rows,
    rowCount: table.rows.length,
    sourceRowCount: table.sourceRowCount ?? null,
    summary: table.summary || null,
    engine: table.engine || null,
    source: table.source || null,
    files,
  };
  const exportBytes = JSON.stringify(bundle).length + files.reduce((a, f) => a + f.text.length, 0);
  return {
    outputs: { bundle },
    telemetry: {
      rows: table.rows.length,
      files: files.length,
      exportBytes,
      dataEgressBytes: 0,
      assetDownloads: [],
    },
  };
}

export const FLOW_RUNNERS = {
  'wt/flow.documents-input@1.0.0': runDocumentsInput,
  'wt/flow.human-approval@1.0.0': runHumanApproval,
  'wt/flow.export-records@1.0.0': runExportRecords,
  'wt/flow.export-consolidated@1.0.0': runExportConsolidated,
  'wt/flow.export-analysis@1.0.0': runExportAnalysis,
};
