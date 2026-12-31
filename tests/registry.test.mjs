import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRegistry, validateManifest } from '../tools/build-registry.mjs';

test('repository experiment manifests pass schema validation', () => {
  const { registry, errors } = buildRegistry();
  assert.deepEqual(errors, []);
  assert.equal(registry.schema, 'wasmtastic.registry/v0.1');
  assert.ok(registry.experiments.length >= 1);
  const af = registry.experiments.find((e) => e.slug === 'agentforge');
  assert.ok(af, 'agentforge manifest must exist');
  assert.equal(af.catalogNo, 'WT-001');
  assert.equal(af.path, '/experiments/agentforge/');
  assert.equal(af.status, 'alpha');
  const lad = registry.experiments.find((e) => e.slug === 'local-audit-desk');
  assert.ok(lad, 'local-audit-desk manifest must exist');
  assert.equal(lad.catalogNo, 'WT-002');
  assert.equal(lad.path, '/experiments/local-audit-desk/');
  assert.equal(lad.status, 'alpha');
  const pf = registry.experiments.find((e) => e.slug === 'pixel-foundry');
  assert.ok(pf, 'pixel-foundry manifest must exist');
  assert.equal(pf.catalogNo, 'WT-003');
  assert.equal(pf.path, '/experiments/pixel-foundry/');
  assert.equal(pf.status, 'alpha');
  assert.equal(pf.capabilities.wasm, true);
  assert.equal(pf.privacy.aiAuthoringOptional, true);
  const ce = registry.experiments.find((e) => e.slug === 'constraint-engine');
  assert.ok(ce, 'constraint-engine manifest must exist');
  assert.equal(ce.catalogNo, 'WT-004');
  assert.equal(ce.path, '/experiments/constraint-engine/');
  assert.equal(ce.status, 'alpha');
  assert.equal(ce.capabilities.wasm, true);
  assert.equal(ce.capabilities.threads, true);
  assert.equal(ce.capabilities.crossOriginIsolation, true);
  assert.equal(ce.privacy.aiAuthoringOptional, true);
  const em = registry.experiments.find((e) => e.slug === 'emergence-lab');
  assert.ok(em, 'emergence-lab manifest must exist');
  assert.equal(em.catalogNo, 'WT-005');
  assert.equal(em.lane, 'curiosity');
  assert.equal(em.path, '/experiments/emergence-lab/');
  assert.equal(em.status, 'alpha');
  assert.equal(em.capabilities.wasm, true);
  assert.equal(em.capabilities.crossOriginIsolation, false);
  assert.equal(em.privacy.aiAuthoringOptional, true);
  const ps = registry.experiments.find((e) => e.slug === 'papersignal');
  assert.ok(ps, 'papersignal manifest must exist');
  assert.equal(ps.catalogNo, 'WT-006');
  assert.equal(ps.lane, 'automation');
  assert.equal(ps.path, '/experiments/papersignal/');
  assert.equal(ps.status, 'alpha');
  assert.equal(ps.capabilities.wasm, true);
  assert.equal(ps.capabilities.webgpu, true);
  assert.equal(ps.capabilities.crossOriginIsolation, false);
  assert.equal(ps.privacy.aiAuthoringOptional, true);
});

test('validateManifest rejects mismatched path and missing fields', () => {
  const errs = validateManifest({ slug: 'bad', path: '/wrong/' }, 'test');
  assert.ok(errs.length > 0);
});

test('wrangler.preview.json enforces strict preview isolation', () => {
  const cfg = JSON.parse(fs.readFileSync(path.resolve('wrangler.preview.json'), 'utf8'));
  assert.equal(cfg.name, 'wasmtastic-preview');
  assert.equal(cfg.vars?.DEPLOYMENT_ENVIRONMENT, 'preview');
  assert.equal(cfg.assets?.directory, './dist-preview');
  assert.equal(cfg.routes, undefined);
  assert.equal(cfg.custom_domains, undefined);
  assert.equal(cfg.account_id, undefined);
});

test('wrangler.json enforces production isolation without embedded routes or domains', () => {
  const cfg = JSON.parse(fs.readFileSync(path.resolve('wrangler.json'), 'utf8'));
  assert.equal(cfg.name, 'wasmtastic');
  assert.equal(cfg.vars?.DEPLOYMENT_ENVIRONMENT, 'production');
  assert.equal(cfg.assets?.directory, './dist');
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.routes, undefined);
  assert.equal(cfg.custom_domains, undefined);
  assert.equal(cfg.account_id, undefined);
});
