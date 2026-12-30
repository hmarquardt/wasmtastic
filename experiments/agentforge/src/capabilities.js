/**
 * Closed-set capability registry for AgentForge MVP.
 * Arbitrary AI-generated code (eval, new Function, remote WASM) is strictly forbidden.
 *
 * Note on digests: integrity hashes verify content identity against tampering/drift;
 * they are NOT publisher digital signatures (see docs/11-workflow-integrity-and-portability.md).
 */

export const CAPABILITY_REGISTRY = Object.freeze({
  'wt/csv-parse@1.0.0': {
    id: 'wt/csv-parse@1.0.0',
    title: 'CSV Parse & Integer-Cent Normalization',
    integrity: 'sha256-4f8c2a19d70b91a4e6c2b5d8f0e1a3c5b7d9e2f4a6c8b0d1e3f5a7c9b1d3e5f7',
    permissions: ['input:csv'],
    deterministic: true,
    runtime: 'js-pure',
  },
  'wt/normalize-vendor@1.0.0': {
    id: 'wt/normalize-vendor@1.0.0',
    title: 'Vendor Alias & Suffix Normalizer',
    integrity: 'sha256-8a1d3e5f7b9c0d2e4f6a8b1c3d5e7f9a0b2c4d6e8f1a3b5c7d9e0f2a4b6c8d1e',
    permissions: ['param:aliasMap'],
    deterministic: true,
    runtime: 'js-pure',
  },
  'wt/duplicate-guard@1.0.0': {
    id: 'wt/duplicate-guard@1.0.0',
    title: 'Duplicate Invoice Guard',
    integrity: 'sha256-2b4d6f8a0c2e4a6c8e0a2c4e6a8c0e2a4c6e8a0c2e4a6c8e0a2c4e6a8c0e2a4c',
    permissions: ['memory:linear'],
    deterministic: true,
    runtime: 'wasm',
  },
  'wt/po-match@1.0.0': {
    id: 'wt/po-match@1.0.0',
    title: 'Exact & Split-PO Reconciliation Core',
    integrity: 'sha256-9c3e5a7b1d9f3a5c7e1b9d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c',
    permissions: ['memory:linear', 'param:toleranceCents'],
    deterministic: true,
    runtime: 'wasm',
  },
  'wt/anomaly-rules@1.0.0': {
    id: 'wt/anomaly-rules@1.0.0',
    title: 'Variance & Exception Classification',
    integrity: 'sha256-6e0a2c4e8a0c2e4a6c8e0a2c4e6a8c0e2a4c6e8a0c2e4a6c8e0a2c4e6a8c0e2a',
    permissions: ['param:toleranceCents', 'param:dateWindowDays'],
    deterministic: true,
    runtime: 'wasm',
  },
  'wt/reconcile-report@1.0.0': {
    id: 'wt/reconcile-report@1.0.0',
    title: 'Balanced Proof & Formula-Safe CSV Export',
    integrity: 'sha256-1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a',
    permissions: ['output:json', 'output:csv-neutralized'],
    deterministic: true,
    runtime: 'js-pure',
  },
});

export function getCapability(id) {
  return CAPABILITY_REGISTRY[id] ?? null;
}

export function listCapabilities() {
  return Object.values(CAPABILITY_REGISTRY);
}
