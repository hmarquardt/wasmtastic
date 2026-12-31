#!/usr/bin/env node
/**
 * Reproducible SHA-256 digests for the existing-lab artifacts reused by
 * WT-007 Flow Foundry capability adapters. Writes
 * experiments/flow-foundry/src/artifact-digests.generated.js.
 * These digests detect drift/tampering; they are not publisher signatures.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'experiments', 'flow-foundry', 'src', 'artifact-digests.generated.js');

const GROUPS = {
  'wt/flow.documents-input@1.0.0': [
    'experiments/flow-foundry/src/runners/flow.js',
  ],
  'wt/papersignal.extract-documents@1.0.0': [
    'experiments/flow-foundry/src/runners/paper-signal.js',
    'experiments/papersignal/src/recipe.js',
    'experiments/papersignal/src/features.js',
    'experiments/papersignal/src/extract.js',
    'experiments/papersignal/src/redaction.js',
    'experiments/papersignal/src/pdf-worker.js',
    'experiments/papersignal/src/preprocess-worker.js',
    'experiments/papersignal/src/ocr-worker.js',
    'experiments/papersignal/models/det_ppocrv5_mobile.onnx',
    'experiments/papersignal/models/rec_en_ppocrv5_mobile.onnx',
    'experiments/papersignal/models/text_classifier.onnx',
    'experiments/papersignal/models/rec_en_charset.json',
    'experiments/papersignal/models/text_classifier.meta.json',
    'experiments/papersignal/RUNTIME_MANIFEST.json',
    'experiments/papersignal/models/MODEL_MANIFEST.json',
  ],
  'wt/flow.human-approval@1.0.0': [
    'experiments/flow-foundry/src/runners/flow.js',
  ],
  'wt/agentforge.normalize-records@1.0.0': [
    'experiments/flow-foundry/src/runners/agentforge.js',
    'experiments/agentforge/src/vendor.js',
    'experiments/agentforge/src/csv.js',
  ],
  'wt/agentforge.reconcile@1.0.0': [
    'experiments/flow-foundry/src/runners/agentforge.js',
    'experiments/flow-foundry/src/workers/reconcile-worker.js',
    'experiments/agentforge/wasm/reconcile_core.wasm',
    'experiments/agentforge/src/engine.js',
    'experiments/agentforge/src/js-reconcile-core.js',
    'experiments/agentforge/src/csv.js',
    'experiments/agentforge/src/report.js',
    'experiments/agentforge/src/workflow.js',
    'experiments/agentforge/src/capabilities.js',
    'experiments/agentforge/src/capability-digests.generated.js',
    'experiments/agentforge/src/vendor.js',
  ],
  'wt/agentforge.exception-report@1.0.0': [
    'experiments/flow-foundry/src/runners/agentforge.js',
    'experiments/agentforge/src/report.js',
    'experiments/agentforge/src/csv.js',
  ],
  'wt/localaudit.sql-report@1.0.0': [
    'experiments/flow-foundry/src/runners/localaudit.js',
    'experiments/local-audit-desk/src/duckdb-engine.js',
    'experiments/local-audit-desk/src/duckdb-sandbox-worker.js',
    'experiments/local-audit-desk/src/workflow.js',
    'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm',
    'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js',
    'vendor/duckdb-extensions/parquet.duckdb_extension.wasm.gz',
    'vendor/duckdb-extensions/json.duckdb_extension.wasm.gz',
  ],
  'wt/pixelfoundry.preprocess-images@1.0.0': [
    'experiments/flow-foundry/src/runners/pixelfoundry.js',
    'experiments/pixel-foundry/src/image-worker.js',
    'experiments/pixel-foundry/src/recipe.js',
    'experiments/pixel-foundry/src/image-info.js',
    'node_modules/@silvia-odwyer/photon/photon_rs.js',
    'node_modules/@silvia-odwyer/photon/photon_rs_bg.wasm',
  ],
  'wt/flow.export-records@1.0.0': [
    'experiments/flow-foundry/src/runners/flow.js',
  ],
  'wt/flow.export-consolidated@1.0.0': [
    'experiments/flow-foundry/src/runners/flow.js',
  ],
  'wt/flow.spatial-input@1.0.0': [
    'experiments/flow-foundry/src/runners/terrascope.js',
    'experiments/terrascope/demo/service-territory/territories.geojson',
    'experiments/terrascope/demo/service-territory/customers.csv',
    'experiments/terrascope/demo/delivery-demand/territories.geojson',
    'experiments/terrascope/demo/delivery-demand/orders.csv',
  ],
  'wt/terrascope.classify-points@1.0.0': [
    'experiments/flow-foundry/src/runners/terrascope.js',
    'experiments/terrascope/src/spatial-engine.js',
    'experiments/terrascope/src/geo.js',
    'experiments/terrascope/src/duckdb-sandbox-worker.js',
    'vendor/duckdb-extensions/spatial.duckdb_extension.wasm.gz',
  ],
  'wt/localaudit.sql-query@1.0.0': [
    'experiments/flow-foundry/src/runners/localaudit.js',
    'experiments/local-audit-desk/src/duckdb-engine.js',
    'experiments/local-audit-desk/src/duckdb-sandbox-worker.js',
    'experiments/local-audit-desk/src/workflow.js',
    'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm',
    'node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js',
    'vendor/duckdb-extensions/parquet.duckdb_extension.wasm.gz',
    'vendor/duckdb-extensions/json.duckdb_extension.wasm.gz',
  ],
  'wt/flow.export-analysis@1.0.0': [
    'experiments/flow-foundry/src/runners/flow.js',
  ],
  '__shared': [
    'experiments/flow-foundry/src/workflow.js',
    'experiments/flow-foundry/src/engine.js',
    'experiments/flow-foundry/src/ai.js',
  ],
};

const sha256File = (rel) => {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) throw new Error(`Missing artifact for digest: ${rel}`);
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
};

const artifacts = {};
const groups = {};
for (const [groupId, rels] of Object.entries(GROUPS)) {
  const entries = [];
  for (const rel of rels.sort()) {
    const sha = sha256File(rel);
    artifacts[rel] = sha;
    entries.push({ path: rel, sha256: sha });
  }
  const digest = crypto.createHash('sha256').update(entries.map((e) => `${e.path}:${e.sha256}`).join('\n')).digest('hex');
  groups[groupId] = { digest: `sha256-${digest}`, artifacts: entries };
}
const body = `// AUTO-GENERATED by tools/build-flow-foundry-digests.mjs — DO NOT EDIT MANUALLY.\n// Reproducible SHA-256 digests over reused WASMtastic lab artifacts and Flow Foundry adapters.\n\nexport const ARTIFACT_DIGESTS = Object.freeze(${JSON.stringify(artifacts, null, 2)});\n\nexport const ARTIFACT_GROUPS = Object.freeze(${JSON.stringify(groups, null, 2)});\n`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, body, 'utf8');
console.log(`Wrote ${path.relative(ROOT, OUT)} (${Object.keys(artifacts).length} artifacts, ${Object.keys(groups).length} groups)`);
