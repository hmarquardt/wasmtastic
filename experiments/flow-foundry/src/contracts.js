/**
 * WT-007 Flow Foundry — shared, versioned capability contracts.
 *
 * Each capability is an independently owned deterministic execution unit
 * extracted as a narrow adapter from an existing WASMtastic lab (or Flow
 * Foundry's orchestration layer). Contracts declare typed ports, parameter
 * schemas, runtime/resource limits, network boundaries and artifact integrity
 * digests. No capability accepts executable code, arbitrary URLs or unbounded
 * loops.
 */
import { validateSqlPolicy } from '../../local-audit-desk/src/workflow.js';
import { ARTIFACT_GROUPS } from './artifact-digests.generated.js';

export const WORKFLOW_SCHEMA = 'wasmtastic.flow-workflow/v0.1';
export const RECEIPT_SCHEMA = 'wasmtastic.flow-receipt/v0.1';
export const CONTRACT_VERSION = '1.0.0';
export const FLOW_ENGINE_VERSION = 'wasmtastic-flow-foundry/0.1.0';

export const CATEGORY_META = Object.freeze({
  input: { label: 'Input', color: '#7fa9c9', ink: '#0b1a28' },
  extract: { label: 'Extraction', color: '#64b9a8', ink: '#071c17' },
  review: { label: 'Human review', color: '#e2a84b', ink: '#221604' },
  normalize: { label: 'Normalize', color: '#c7b184', ink: '#211b0c' },
  reconcile: { label: 'Reconcile', color: '#dd8068', ink: '#2a0d07' },
  analysis: { label: 'Analysis', color: '#77bdd8', ink: '#081c26' },
  image: { label: 'Image', color: '#8fbc7c', ink: '#0d1d08' },
  export: { label: 'Export', color: '#b8a5d6', ink: '#1a1128' },
  logic: { label: 'Branch', color: '#a9b6c6', ink: '#121a24' },
});

export const PORT_TYPES = Object.freeze({
  'document-batch': { label: 'Document batch', note: 'PDF/image file artifacts with bytes and verified metadata' },
  'extracted-documents': { label: 'Extracted documents', note: 'Paper Signal field candidates, source evidence and validation' },
  'approved-records': { label: 'Approved records', note: 'Human-reviewed field values and approval provenance' },
  'text/csv': { label: 'CSV table', note: 'RFC 4180 comma-separated text with headers' },
  'reconciliation-report': { label: 'Reconciliation report', note: 'AgentForge exact-cent reconcile rows, summary, invariants and checksum' },
  'exception-list': { label: 'Exception list', note: 'Invoice rows whose AgentForge status is not exact MATCHED' },
  'exception-report': { label: 'Exception report', note: 'Aggregated exception rows, counts and safe CSV' },
  'analysis-table': { label: 'SQL analysis table', note: 'DuckDB-Wasm query result columns, rows and engine telemetry' },
  'export-bundle': { label: 'Export bundle', note: 'Consolidated downloadable outputs and provenance metadata' },
  'spatial-dataset': { label: 'Spatial dataset', note: 'Local/synthetic point and polygon layers for deterministic spatial analysis (never embedded in portable workflow JSON)' },
});

const DEFAULT_SPATIAL_SQL = `SELECT zone_name,
       COUNT(*) AS point_count,
       CAST(COALESCE(SUM(metric_value), 0) AS DOUBLE) AS total_value
FROM spatial_rows
GROUP BY zone_name
ORDER BY total_value DESC`;

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => isNum(v) && Number.isInteger(v);

function requireGroup(id) {
  const group = ARTIFACT_GROUPS[id];
  if (!group) throw new Error(`Missing artifact digest group for capability ${id}. Run tools/build-flow-foundry-digests.mjs.`);
  return group;
}

function defineCapability(def) {
  const group = requireGroup(def.id);
  const params = (def.params || []).map((p, index) => ({
    ...p,
    order: index,
    default: clone(p.default),
  }));
  return Object.freeze({
    ...def,
    version: def.version || CONTRACT_VERSION,
    params,
    inputs: Object.freeze(def.inputs.map((p) => ({ required: true, ...p }))),
    outputs: Object.freeze(def.outputs.map((p, i) => ({ order: i, ...p }))),
    artifacts: group.artifacts,
    integrity: {
      algorithm: 'sha256',
      digest: group.digest,
      artifactCount: group.artifacts.length,
    },
    runtime: {
      kind: 'browser-main',
      deterministic: true,
      crossOriginIsolationRequired: false,
      threads: 1,
      ...def.runtime,
    },
    network: {
      workflowDataEgress: false,
      externalHosts: [],
      initializationAssets: [],
      ...def.network,
    },
  });
}

const DEFAULT_SQL = `SELECT vendor_normalized,
       COUNT(*) AS invoice_count,
       SUM(amount_cents) AS total_cents,
       SUM(CASE WHEN status_code = 0 THEN 1 ELSE 0 END) AS matched_count
FROM reconciliation
GROUP BY vendor_normalized
ORDER BY total_cents DESC`;

const CAPABILITY_LIST = [
  defineCapability({
    id: 'wt/flow.documents-input@1.0.0',
    title: 'Documents Input',
    shortTitle: 'Documents',
    category: 'input',
    sourceLab: 'Flow Foundry (WT-007)',
    description: 'Binds user-selected PDF/image files or bundled synthetic fixtures as a typed document batch. File bytes never enter exported workflow JSON.',
    runtime: { kind: 'browser-main', label: 'Browser main thread (already-decoded local file handles)' },
    limits: { maxDurationMs: 10000, maxInputBytes: 64 * 1024 * 1024, maxItems: 12, maxOutputBytes: 64 * 1024 * 1024 },
    inputs: [],
    outputs: [{ id: 'documents', label: 'Documents', type: 'document-batch', description: 'Bound local PDF/image documents' }],
    params: [],
    network: { initializationAssets: [], note: 'No network at execution time; files are already in this browser tab.' },
  }),
  defineCapability({
    id: 'wt/papersignal.extract-documents@1.0.0',
    title: 'Extract Document Fields',
    shortTitle: 'Paper Signal',
    category: 'extract',
    sourceLab: 'Paper Signal (WT-006)',
    description: 'Reuses Paper Signal PDF.js native text extraction and local PP-OCRv5 ONNX OCR workers, plus the pure recipe/extraction/classification modules. Extracts vendor, invoice/PO number, date, subtotal, tax, total and currency with page/bbox evidence; never invents missing values.',
    runtime: { kind: 'workers', label: 'Isolated PDF.js + preprocessing + ONNX Runtime Web workers', requires: ['ES module workers', 'OffscreenCanvas', 'WebAssembly', 'WebGPU preferred / WASM fallback for scans'] },
    limits: { maxDurationMs: 150000, maxInputBytes: 64 * 1024 * 1024, maxItems: 8, maxPagesPerPdf: 12, maxOutputBytes: 16 * 1024 * 1024 },
    inputs: [{ id: 'documents', label: 'Documents', type: 'document-batch', description: 'PDFs and/or images to read locally' }],
    outputs: [{ id: 'documents', label: 'Extracted documents', type: 'extracted-documents', description: 'Field candidates, classification, validation and source evidence' }],
    params: [
      { key: 'cleanup', label: 'Scan cleanup', type: 'enum', default: 'auto', options: ['auto', 'enhance', 'none'], description: 'Paper Signal preprocessing cleanup for image scans.' },
      { key: 'minConfidence', label: 'Min OCR line confidence', type: 'number', default: 0.35, min: 0, max: 1, step: 0.01 },
      { key: 'maxDocuments', label: 'Max documents', type: 'integer', default: 8, min: 1, max: 12 },
    ],
    network: {
      initializationAssets: [
        { path: '/assets/lib/ort/ort-wasm-simd-threaded.jsep.wasm', bytes: 21872216, reason: 'ONNX Runtime Web WASM (loaded only when scan OCR/classifier is needed)' },
        { path: '/assets/lib/ort/ort.webgpu.min.mjs', bytes: 358000, reason: 'ONNX Runtime Web module (WebGPU-capable)' },
        { path: '/assets/lib/papersignal/models/det_ppocrv5_mobile.onnx', bytes: 4819576, reason: 'PP-OCRv5 text detection weights (scans only)' },
        { path: '/assets/lib/papersignal/models/rec_en_ppocrv5_mobile.onnx', bytes: 7872351, reason: 'PP-OCRv5 English recognition weights (scans only)' },
        { path: '/assets/lib/papersignal/models/text_classifier.onnx', bytes: 2456, reason: 'Project text classifier (scans only; native PDFs use rules)' },
        { path: '/assets/lib/pdfjs/pdf.min.mjs', bytes: 352000, reason: 'PDF.js parser (PDF input only)' },
        { path: '/assets/lib/pdfjs/pdf.worker.min.mjs', bytes: 1300000, reason: 'PDF.js worker (PDF input only)' },
      ],
      note: 'Same-origin asset downloads only; zero document data is uploaded. Native PDF text uses PDF.js without model weights; scan OCR lazily initializes local ONNX models and verifies SHA-256.',
    },
  }),
  defineCapability({
    id: 'wt/flow.human-approval@1.0.0',
    title: 'Human Verification Gate',
    shortTitle: 'Human Approval',
    category: 'review',
    sourceLab: 'Flow Foundry (WT-007)',
    description: 'Pauses graph execution until a human reviews extracted values. Values remain editable; approval emits approved-records with explicit confirmation and edit provenance. Rejection or cancellation propagates failure and blocks downstream nodes.',
    runtime: { kind: 'browser-main', requiresHuman: true, label: 'Human review pause (bounded wait)' },
    limits: { maxDurationMs: 10000, maxWaitMs: 600000, maxInputBytes: 16 * 1024 * 1024, maxOutputBytes: 16 * 1024 * 1024, maxItems: 12 },
    inputs: [{ id: 'documents', label: 'Extracted documents', type: 'extracted-documents', description: 'Candidates to inspect and approve' }],
    outputs: [{ id: 'records', label: 'Approved records', type: 'approved-records', description: 'Approved values ready for deterministic downstream capabilities' }],
    params: [
      { key: 'note', label: 'Reviewer instruction', type: 'string', default: 'Verify extracted values against the source documents before continuing.', maxLength: 240 },
      { key: 'requireConfirmation', label: 'Require explicit confirmation checkbox', type: 'boolean', default: true },
      { key: 'maxWaitMs', label: 'Max approval wait (ms)', type: 'integer', default: 600000, min: 1000, max: 3600000 },
    ],
    network: { initializationAssets: [], note: 'No network. Approval pauses execution; human wait time is tracked separately from compute time.' },
  }),
  defineCapability({
    id: 'wt/agentforge.normalize-records@1.0.0',
    title: 'Normalize Approved Records',
    shortTitle: 'AgentForge Normalize',
    category: 'normalize',
    sourceLab: 'AgentForge (WT-001) + Flow Foundry',
    description: 'Converts human-approved invoice/PO records into AgentForge-compatible CSV tables using AgentForge vendor normalization. Missing required identifiers fail explicitly instead of being invented.',
    runtime: { kind: 'browser-main', label: 'Browser main thread (pure JS reuse of AgentForge vendor/CSV helpers)' },
    limits: { maxDurationMs: 10000, maxInputBytes: 16 * 1024 * 1024, maxItems: 12, maxOutputBytes: 2 * 1024 * 1024 },
    inputs: [{ id: 'records', label: 'Approved records', type: 'approved-records', description: 'Approved invoice/PO records' }],
    outputs: [
      { id: 'invoices-csv', label: 'Invoices CSV', type: 'text/csv', description: 'AgentForge invoices CSV' },
      { id: 'purchase-orders-csv', label: 'Purchase orders CSV', type: 'text/csv', description: 'AgentForge purchase orders CSV' },
      { id: 'normalized', label: 'Normalized records', type: 'approved-records', description: 'Normalized vendor rows and counts (same type family as approved records, for inspection)' },
    ],
    params: [
      { key: 'aliasMap', label: 'Vendor alias map (JSON object)', type: 'json', default: {}, description: 'Alias map passed to AgentForge normalizeVendorName (lowercase alias -> canonical vendor).' },
      { key: 'strict', label: 'Require identifiers and amounts', type: 'boolean', default: true },
    ],
    network: { initializationAssets: [], note: 'No network.' },
  }),
  defineCapability({
    id: 'wt/agentforge.reconcile@1.0.0',
    title: 'Reconcile Invoices vs POs',
    shortTitle: 'AgentForge Reconcile',
    category: 'reconcile',
    sourceLab: 'AgentForge (WT-001)',
    description: 'Reuses AgentForge executeWorkflow (parse → normalize → reconcile → report) and its SHA-verified i64 WASM reconcile core in a narrow isolated adapter worker. Exact integer cents, split-PO support, date window, variance tolerance, four independent invariants and deterministic checksum.',
    runtime: { kind: 'wasm-worker', label: 'Isolated module worker + i64 WASM core', requires: ['WebAssembly'] },
    limits: { maxDurationMs: 15000, maxInputBytes: 4 * 1024 * 1024, maxRows: 20000, maxMemoryMb: 32, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [
      { id: 'invoices-csv', label: 'Invoices CSV', type: 'text/csv', required: true },
      { id: 'purchase-orders-csv', label: 'Purchase orders CSV', type: 'text/csv', required: true },
    ],
    outputs: [
      { id: 'report', label: 'Reconciliation report', type: 'reconciliation-report', description: 'Rows, summary, invariants, checksum, exceptions CSV' },
      { id: 'exceptions', label: 'Exceptions', type: 'exception-list', description: 'Rows with status other than exact MATCHED' },
      { id: 'exceptions-csv', label: 'Exceptions CSV', type: 'text/csv', description: 'Formula-safe exceptions CSV from AgentForge report stage' },
    ],
    params: [
      { key: 'toleranceCents', label: 'Variance tolerance (cents)', type: 'integer', default: 200, min: 0, max: 100000 },
      { key: 'dateWindowDays', label: 'Invoice date window (days after PO)', type: 'integer', default: 30, min: 1, max: 365 },
      { key: 'allowSplitPo', label: 'Allow split PO shipments', type: 'boolean', default: true },
      { key: 'neutralizeCsvFormulas', label: 'Neutralize spreadsheet formulas in CSV', type: 'boolean', default: true },
      { key: 'maxRows', label: 'Max CSV rows per table', type: 'integer', default: 1000, min: 1, max: 20000 },
    ],
    network: {
      initializationAssets: [{ path: '/experiments/agentforge/wasm/reconcile_core.wasm', bytes: 895, reason: 'AgentForge i64 reconcile WASM core (SHA-256 verified before instantiation)' }],
      note: 'Same-origin WASM only; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/agentforge.exception-report@1.0.0',
    title: 'Exception Report Branch',
    shortTitle: 'Exception Report',
    category: 'analysis',
    sourceLab: 'AgentForge (WT-001) + Flow Foundry',
    description: 'Summarizes non-exact reconciliation rows (duplicates, unmatched invoices, variance flags, date-window flags) into counts, total exception value and formula-safe CSV.',
    runtime: { kind: 'browser-main', label: 'Browser main thread (pure JS reuse of AgentForge CSV safety helpers)' },
    limits: { maxDurationMs: 10000, maxInputBytes: 4 * 1024 * 1024, maxItems: 20000, maxOutputBytes: 4 * 1024 * 1024 },
    inputs: [{ id: 'exceptions', label: 'Exceptions', type: 'exception-list', description: 'Non-MATCHED reconciliation rows' }],
    outputs: [{ id: 'report', label: 'Exception report', type: 'exception-report', description: 'Aggregated exceptions with CSV' }],
    params: [
      { key: 'neutralizeCsvFormulas', label: 'Neutralize spreadsheet formulas in CSV', type: 'boolean', default: true },
      { key: 'includeSummary', label: 'Include status summary', type: 'boolean', default: true },
    ],
    network: { initializationAssets: [], note: 'No network.' },
  }),
  defineCapability({
    id: 'wt/localaudit.sql-report@1.0.0',
    title: 'SQL Analysis Branch',
    shortTitle: 'Local Audit SQL',
    category: 'analysis',
    sourceLab: 'Local Audit Desk (WT-002)',
    description: 'Reuses Local Audit Desk DuckDB-Wasm AuditEngine in its sandboxed worker: loads reconciliation rows into a local table and runs a read-only SQL query validated by the existing SQL policy before execution.',
    runtime: { kind: 'worker-wasm', label: 'Local Audit Desk sandboxed DuckDB-Wasm worker', requires: ['WebAssembly', 'DecompressionStream'] },
    limits: { maxDurationMs: 60000, maxInputBytes: 4 * 1024 * 1024, maxRows: 20000, maxOutputBytes: 4 * 1024 * 1024 },
    inputs: [{ id: 'report', label: 'Reconciliation report', type: 'reconciliation-report', description: 'Rows loaded into local table reconciliation' }],
    outputs: [{ id: 'table', label: 'Analysis table', type: 'analysis-table', description: 'SQL columns, rows, SQL text and DuckDB telemetry' }],
    params: [
      { key: 'sql', label: 'Read-only analytical SQL', type: 'string', default: DEFAULT_SQL, multiline: true, maxLength: 2000, validate: validateSqlPolicy, description: 'Single SELECT/WITH query over the local reconciliation table.' },
    ],
    network: {
      initializationAssets: [
        { path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: 7033686, reason: 'DuckDB-Wasm core (compressed; decompressed in sandbox worker)' },
        { path: '/assets/lib/duckdb/duckdb-browser.mjs', bytes: 225361, reason: 'DuckDB-Wasm browser API' },
        { path: '/assets/lib/duckdb/duckdb-browser-eh.worker.js', bytes: 760530, reason: 'DuckDB-Wasm worker engine' },
        { path: '/assets/lib/duckdb/extensions/parquet.duckdb_extension.wasm', bytes: 0, reason: 'Self-hosted signed extension (approx. size recorded in runtime manifest)' },
        { path: '/assets/lib/duckdb/extensions/json.duckdb_extension.wasm', bytes: 0, reason: 'Self-hosted signed extension (approx. size recorded in runtime manifest)' },
      ],
      note: 'Same-origin DuckDB runtime only; sandbox worker blocks external network, URLs and write SQL; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/pixelfoundry.preprocess-images@1.0.0',
    title: 'Preprocess Image Documents',
    shortTitle: 'Pixel Foundry Prep',
    category: 'image',
    sourceLab: 'Pixel Foundry (WT-003)',
    description: 'Reuses Pixel Foundry isolated image worker + Photon WASM tone filters to preprocess image documents (rotation, brightness/contrast/sharpen, metadata-stripped PNG/JPEG output) before OCR.',
    runtime: { kind: 'worker-wasm', label: 'Isolated Pixel Foundry worker + Photon WASM' },
    limits: { maxDurationMs: 60000, maxInputBytes: 40 * 1024 * 1024, maxItems: 8, maxOutputBytes: 40 * 1024 * 1024 },
    inputs: [{ id: 'documents', label: 'Image documents', type: 'document-batch', description: 'Image files (PNG/JPEG/WebP) to preprocess' }],
    outputs: [{ id: 'documents', label: 'Preprocessed images', type: 'document-batch', description: 'Metadata-stripped processed image documents' }],
    params: [
      { key: 'brightness', label: 'Brightness (−100..100)', type: 'number', default: 8, min: -100, max: 100, step: 1 },
      { key: 'contrast', label: 'Contrast (−100..100)', type: 'number', default: 12, min: -100, max: 100, step: 1 },
      { key: 'sharpen', label: 'Sharpen (0..100)', type: 'number', default: 0, min: 0, max: 100, step: 1 },
      { key: 'rotate', label: 'Rotate degrees', type: 'enum', default: 0, options: [0, 90, 180, 270] },
      { key: 'format', label: 'Output format', type: 'enum', default: 'png', options: ['png', 'jpeg', 'original'] },
      { key: 'quality', label: 'JPEG/WebP quality', type: 'integer', default: 90, min: 1, max: 100 },
    ],
    network: {
      initializationAssets: [
        { path: '/assets/lib/photon/photon_rs.js', bytes: 139647, reason: 'Photon JS wrapper' },
        { path: '/assets/lib/photon/photon_rs_bg.wasm', bytes: 1880773, reason: 'Photon Rust/WASM image filters' },
      ],
      note: 'Same-origin Photon WASM only; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/flow.export-records@1.0.0',
    title: 'Export Approved Records',
    shortTitle: 'Export Records',
    category: 'export',
    sourceLab: 'Flow Foundry (WT-007)',
    description: 'Packages approved records into a deterministic JSON and CSV export bundle for inspection or download without including raw source document bytes.',
    runtime: { kind: 'browser-main', label: 'Browser main thread' },
    limits: { maxDurationMs: 10000, maxInputBytes: 8 * 1024 * 1024, maxItems: 12, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [{ id: 'records', label: 'Approved records', type: 'approved-records', description: 'Approved records to export' }],
    outputs: [{ id: 'bundle', label: 'Export bundle', type: 'export-bundle', description: 'JSON/CSV bundle with provenance' }],
    params: [{ key: 'includeCsv', label: 'Include CSV file', type: 'boolean', default: true }],
    network: { initializationAssets: [], note: 'No network.' },
  }),
  defineCapability({
    id: 'wt/flow.export-consolidated@1.0.0',
    title: 'Export Consolidated Results',
    shortTitle: 'Consolidated Export',
    category: 'export',
    sourceLab: 'Flow Foundry (WT-007)',
    description: 'Merges the reconciliation report, exception-report branch and SQL analysis branch into one consolidated JSON bundle plus downloadable CSV/JSON files with output provenance and hashes.',
    runtime: { kind: 'browser-main', label: 'Browser main thread' },
    limits: { maxDurationMs: 10000, maxInputBytes: 8 * 1024 * 1024, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [
      { id: 'reconciliation', label: 'Reconciliation report', type: 'reconciliation-report', required: true },
      { id: 'exceptions', label: 'Exception report', type: 'exception-report', required: true },
      { id: 'analysis', label: 'SQL analysis table', type: 'analysis-table', required: true },
    ],
    outputs: [{ id: 'bundle', label: 'Consolidated bundle', type: 'export-bundle', description: 'Consolidated files, summaries and provenance' }],
    params: [
      { key: 'bundleLabel', label: 'Bundle label', type: 'string', default: 'accounts-payable', maxLength: 60 },
      { key: 'includeCsv', label: 'Include CSV attachments', type: 'boolean', default: true },
    ],
    network: { initializationAssets: [], note: 'No network. Output files are generated locally and downloaded only on user action.' },
  }),
  defineCapability({
    id: 'wt/flow.spatial-input@1.0.0',
    title: 'Spatial Packet Input',
    shortTitle: 'Spatial Input',
    category: 'input',
    sourceLab: 'TerraScope (WT-008) + Flow Foundry',
    description: 'Binds a bundled synthetic TerraScope spatial packet (zones + point observations) as a typed spatial dataset. Fixtures are same-origin demo assets fetched at execution; dataset contents never enter portable workflow JSON.',
    runtime: { kind: 'browser-main', label: 'Browser main thread (same-origin synthetic fixture fetch)' },
    limits: { maxDurationMs: 10000, maxInputBytes: 4 * 1024 * 1024, maxItems: 2, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [],
    outputs: [{ id: 'dataset', label: 'Spatial dataset', type: 'spatial-dataset', description: 'Point layer and polygon zone layer from a named synthetic packet' }],
    params: [
      { key: 'dataset', label: 'Synthetic spatial packet', type: 'enum', default: 'service-territory', options: ['service-territory', 'delivery-demand'], description: 'Bundled synthetic TerraScope scenario to load locally.' },
    ],
    network: {
      initializationAssets: [
        { path: '/experiments/terrascope/demo/service-territory/territories.geojson', bytes: 2988, reason: 'Synthetic service-territory polygons (same-origin demo fixture)' },
        { path: '/experiments/terrascope/demo/service-territory/customers.csv', bytes: 1314, reason: 'Synthetic customer points (same-origin demo fixture)' },
        { path: '/experiments/terrascope/demo/delivery-demand/territories.geojson', bytes: 2988, reason: 'Synthetic delivery-zone polygons (same-origin demo fixture)' },
        { path: '/experiments/terrascope/demo/delivery-demand/orders.csv', bytes: 878, reason: 'Synthetic delivery-order points (same-origin demo fixture)' },
      ],
      note: 'Only selected same-origin synthetic fixture files are fetched at execution; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/terrascope.classify-points@1.0.0',
    title: 'TerraScope Classify Points',
    shortTitle: 'TerraScope Classify',
    category: 'analysis',
    sourceLab: 'TerraScope (WT-008)',
    description: 'Reuses the TerraScope DuckDB Spatial WASM engine in its isolated sandbox worker to classify points into polygon zones with ST_Intersects, compute per-zone counts and value totals, and emit a deterministic analysis table with unmatched feature reporting.',
    runtime: { kind: 'worker-wasm', label: 'Isolated TerraScope DuckDB Spatial worker + verified spatial extension', requires: ['WebAssembly', 'DecompressionStream', 'ES module workers'] },
    limits: { maxDurationMs: 90000, maxInputBytes: 8 * 1024 * 1024, maxRows: 12000, maxItems: 12000, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [{ id: 'dataset', label: 'Spatial dataset', type: 'spatial-dataset', description: 'Point layer plus polygon zone layer' }],
    outputs: [{ id: 'table', label: 'Classification table', type: 'analysis-table', description: 'One row per point with zone assignment, match status and metric value, plus summary metadata' }],
    params: [
      { key: 'valueField', label: 'Numeric value attribute', type: 'enum', default: 'monthly_value', options: ['monthly_value', 'order_value'], description: 'Point attribute summed per zone.' },
      { key: 'labelField', label: 'Zone label attribute', type: 'enum', default: 'zone_name', options: ['zone_name'], description: 'Zone polygon attribute used as the human-readable label.' },
      { key: 'outputName', label: 'Output label', type: 'string', default: 'spatial-classification', maxLength: 60 },
    ],
    network: {
      initializationAssets: [
        { path: '/assets/lib/terrascope/manifest.json', bytes: 2600, reason: 'TerraScope runtime manifest listing pinned assets and hashes' },
        { path: '/assets/lib/terrascope/spatial.duckdb_extension.wasm', bytes: 22808679, reason: 'Pinned DuckDB Spatial v1.1.1 extension (SHA-256 verified at runtime)' },
        { path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: 7033686, reason: 'DuckDB-Wasm core (gzip, decompressed in sandbox worker)' },
        { path: '/assets/lib/duckdb/duckdb-browser-eh.worker.js', bytes: 760530, reason: 'DuckDB-Wasm worker engine' },
        { path: '/assets/lib/duckdb/duckdb-browser.mjs', bytes: 225361, reason: 'DuckDB-Wasm browser API module' },
      ],
      note: 'Same-origin self-hosted DuckDB context only; TerraScope sandbox worker allows only the pinned spatial extension; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/localaudit.sql-query@1.0.0',
    title: 'Local Audit SQL over Analysis Tables',
    shortTitle: 'Local Audit SQL Query',
    category: 'analysis',
    sourceLab: 'Local Audit Desk (WT-002)',
    description: 'Reuses the Local Audit Desk DuckDB-Wasm AuditEngine and SQL policy to load an upstream analysis table into local table spatial_rows and run one validated read-only analytical query (for example zone counts and totals) with no external network.',
    runtime: { kind: 'worker-wasm', label: 'Local Audit Desk sandboxed DuckDB-Wasm worker', requires: ['WebAssembly', 'DecompressionStream'] },
    limits: { maxDurationMs: 60000, maxInputBytes: 4 * 1024 * 1024, maxRows: 12000, maxOutputBytes: 4 * 1024 * 1024 },
    inputs: [{ id: 'table', label: 'Analysis table', type: 'analysis-table', description: 'Rows loaded into local table spatial_rows' }],
    outputs: [{ id: 'table', label: 'Analysis table', type: 'analysis-table', description: 'Validated SQL result columns, rows and DuckDB telemetry' }],
    params: [
      { key: 'sql', label: 'Read-only analytical SQL', type: 'string', default: DEFAULT_SPATIAL_SQL, multiline: true, maxLength: 2000, validate: validateSqlPolicy, description: 'Single SELECT/WITH query over local table spatial_rows.' },
    ],
    network: {
      initializationAssets: [
        { path: '/assets/lib/duckdb/duckdb-eh.wasm.gz', bytes: 7033686, reason: 'DuckDB-Wasm core (compressed; decompressed in sandbox worker)' },
        { path: '/assets/lib/duckdb/duckdb-browser.mjs', bytes: 225361, reason: 'DuckDB-Wasm browser API' },
        { path: '/assets/lib/duckdb/duckdb-browser-eh.worker.js', bytes: 760530, reason: 'DuckDB-Wasm worker engine' },
        { path: '/assets/lib/duckdb/extensions/parquet.duckdb_extension.wasm', bytes: 0, reason: 'Self-hosted signed extension (approx. size recorded in runtime manifest)' },
        { path: '/assets/lib/duckdb/extensions/json.duckdb_extension.wasm', bytes: 0, reason: 'Self-hosted signed extension (approx. size recorded in runtime manifest)' },
      ],
      note: 'Same-origin DuckDB runtime only; sandbox worker blocks external network, URLs and write SQL; zero workflow data egress.',
    },
  }),
  defineCapability({
    id: 'wt/flow.export-analysis@1.0.0',
    title: 'Export Analysis Table',
    shortTitle: 'Export Analysis',
    category: 'export',
    sourceLab: 'Flow Foundry (WT-007)',
    description: 'Packages a final analysis table (for example TerraScope classification summarized through Local Audit Desk SQL) into a portable JSON and formula-safe CSV export bundle with query, column, provenance and telemetry metadata.',
    runtime: { kind: 'browser-main', label: 'Browser main thread' },
    limits: { maxDurationMs: 10000, maxInputBytes: 8 * 1024 * 1024, maxRows: 12000, maxOutputBytes: 8 * 1024 * 1024 },
    inputs: [{ id: 'table', label: 'Analysis table', type: 'analysis-table', description: 'Final table to export' }],
    outputs: [{ id: 'bundle', label: 'Export bundle', type: 'export-bundle', description: 'JSON/CSV bundle with query and provenance metadata' }],
    params: [
      { key: 'bundleLabel', label: 'Bundle label', type: 'string', default: 'spatial-analysis', maxLength: 60 },
      { key: 'includeCsv', label: 'Include CSV file', type: 'boolean', default: true },
    ],
    network: { initializationAssets: [], note: 'No network. Files are generated locally and downloaded only on user action.' },
  }),
];

export const CAPABILITIES = Object.freeze(CAPABILITY_LIST);
export const CAPABILITY_MAP = Object.freeze(Object.fromEntries(CAPABILITY_LIST.map((c) => [c.id, c])));
export const CAPABILITY_IDS = Object.freeze(CAPABILITY_LIST.map((c) => c.id));
export const MAX_NODES = 24;
export const MAX_EDGES = 64;
export const MAX_PARAM_BYTES = 32 * 1024;

export function getCapability(id) {
  return CAPABILITY_MAP[id] || null;
}

export function listCapabilities() {
  return CAPABILITY_LIST;
}

export function defaultParams(capabilityId) {
  const cap = getCapability(capabilityId);
  if (!cap) return null;
  return Object.fromEntries(cap.params.map((p) => [p.key, clone(p.default)]));
}

export function getPort(contract, direction, portId) {
  const list = direction === 'input' ? contract.inputs : contract.outputs;
  return list.find((p) => p.id === portId) || null;
}

export function portsCompatible(sourceType, targetType) {
  return typeof sourceType === 'string' && typeof targetType === 'string' && sourceType === targetType && Object.prototype.hasOwnProperty.call(PORT_TYPES, sourceType);
}

export function validateParamValue(spec, value) {
  const errors = [];
  const key = spec.key;
  if (spec.type === 'number' || spec.type === 'integer') {
    if (!isNum(value)) errors.push(`${key} must be a finite number.`);
    else {
      if (spec.type === 'integer' && !isInt(value)) errors.push(`${key} must be an integer.`);
      if (spec.min !== undefined && value < spec.min) errors.push(`${key} must be ≥ ${spec.min}.`);
      if (spec.max !== undefined && value > spec.max) errors.push(`${key} must be ≤ ${spec.max}.`);
    }
  } else if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${key} must be a boolean.`);
  } else if (spec.type === 'enum') {
    if (!spec.options.includes(value)) errors.push(`${key} must be one of ${spec.options.map((o) => JSON.stringify(o)).join(', ')}.`);
  } else if (spec.type === 'string') {
    if (typeof value !== 'string') errors.push(`${key} must be a string.`);
    else {
      if (spec.maxLength && value.length > spec.maxLength) errors.push(`${key} exceeds ${spec.maxLength} characters.`);
      if (!spec.multiline && /[\r\n]/.test(value) && spec.key !== 'sql') errors.push(`${key} must be single-line.`);
      if (typeof spec.validate === 'function') {
        const res = spec.validate(value);
        if (res && res.ok === false) {
          for (const e of res.errors || ['Invalid value.']) errors.push(`${key}: ${e}`);
        }
      }
    }
  } else if (spec.type === 'json') {
    if (spec.key === 'aliasMap') {
      if (!isPlainObj(value)) errors.push('aliasMap must be a JSON object of string aliases.');
      else {
        const entries = Object.entries(value);
        if (entries.length > 200) errors.push('aliasMap supports at most 200 entries.');
        let total = 0;
        for (const [k, v] of entries) {
          if (typeof k !== 'string' || !k.trim() || k.length > 80) errors.push('aliasMap keys must be non-empty strings ≤ 80 chars.');
          if (typeof v !== 'string' || !v.trim() || v.length > 120) errors.push('aliasMap values must be non-empty strings ≤ 120 chars.');
          total += k.length + (typeof v === 'string' ? v.length : 0);
        }
        if (total > 12000) errors.push('aliasMap is too large (max ~12,000 characters).');
      }
    } else if (JSON.stringify(value).length > 8000) {
      errors.push(`${key} JSON value exceeds 8,000 characters.`);
    }
  }
  return errors;
}

export function validateParams(contract, rawParams) {
  const errors = [];
  if (!isPlainObj(rawParams)) return { ok: false, errors: ['Parameters must be a JSON object.'], value: null };
  const allowed = new Set(contract.params.map((p) => p.key));
  for (const key of Object.keys(rawParams)) {
    if (!allowed.has(key)) errors.push(`Unknown parameter "${key}" for ${contract.id}.`);
  }
  const value = {};
  for (const spec of contract.params) {
    if (!(spec.key in rawParams)) errors.push(`Missing required parameter "${spec.key}".`);
    else {
      const errs = validateParamValue(spec, rawParams[spec.key]);
      if (errs.length) errors.push(...errs.map((e) => (e.startsWith(`${spec.key}`) ? e : `${spec.key}: ${e}`)));
      else value[spec.key] = clone(rawParams[spec.key]);
    }
  }
  try {
    if (new TextEncoder().encode(JSON.stringify(rawParams)).length > MAX_PARAM_BYTES) errors.push('Parameters exceed 32 KiB limit.');
  } catch {
    errors.push('Parameters are not JSON-serializable.');
  }
  return { ok: errors.length === 0, errors, value: errors.length ? null : value };
}

export function contractSummary(contract) {
  return {
    id: contract.id,
    title: contract.title,
    version: contract.version,
    category: contract.category,
    sourceLab: contract.sourceLab,
    runtime: contract.runtime,
    limits: contract.limits,
    network: contract.network,
    integrity: contract.integrity,
    deterministic: contract.runtime.deterministic,
  };
}
