#!/usr/bin/env node
/**
 * Validate experiments/<slug>/experiment.manifest.json and emit deterministic registry.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXP_DIR = path.join(ROOT, 'experiments');
const OUT_FILE = path.join(ROOT, 'registry.json');

const VALID_LANES = new Set(['automation', 'curiosity', 'hybrid']);
const VALID_STATUS = new Set(['planned', 'in-development', 'alpha', 'stable', 'archived']);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CAT_RE = /^WT-[0-9]{3}$/;
const PATH_RE = /^\/experiments\/[a-z0-9-]+\/$/;

export function validateManifest(manifest, sourceLabel) {
  const errors = [];
  const required = [
    'slug', 'catalogNo', 'title', 'tagline', 'lane', 'status',
    'path', 'sideA', 'sideB', 'capabilities', 'privacy', 'identity',
  ];
  const uxRequired = ['plainPurpose', 'whoItHelps', 'youWillLearn', 'useCases'];
  for (const field of [...required, ...uxRequired]) {
    if (!(field in manifest)) errors.push(`${sourceLabel}: missing required field "${field}"`);
  }
  for (const field of ['plainPurpose', 'whoItHelps', 'youWillLearn']) {
    if (typeof manifest[field] !== 'string' || manifest[field].trim().length < 16) {
      errors.push(`${sourceLabel}: ${field} must be a plain-language sentence (at least 16 characters)`);
    }
  }
  if (!Array.isArray(manifest.useCases) || manifest.useCases.length < 2 || manifest.useCases.length > 4 || manifest.useCases.some((u) => typeof u !== 'string' || u.trim().length < 12)) {
    errors.push(`${sourceLabel}: useCases must contain 2-4 concrete plain-language use cases`);
  }
  if (typeof manifest.slug !== 'string' || !SLUG_RE.test(manifest.slug)) {
    errors.push(`${sourceLabel}: invalid slug "${manifest.slug}"`);
  }
  if (typeof manifest.catalogNo !== 'string' || !CAT_RE.test(manifest.catalogNo)) {
    errors.push(`${sourceLabel}: invalid catalogNo "${manifest.catalogNo}"`);
  }
  if (!VALID_LANES.has(manifest.lane)) errors.push(`${sourceLabel}: invalid lane "${manifest.lane}"`);
  if (!VALID_STATUS.has(manifest.status)) errors.push(`${sourceLabel}: invalid status "${manifest.status}"`);
  if (typeof manifest.path !== 'string' || !PATH_RE.test(manifest.path)) {
    errors.push(`${sourceLabel}: invalid path "${manifest.path}"`);
  } else if (manifest.path !== `/experiments/${manifest.slug}/`) {
    errors.push(`${sourceLabel}: path "${manifest.path}" must match "/experiments/${manifest.slug}/"`);
  }
  for (const cap of ['wasm', 'simd', 'threads', 'webgpu', 'crossOriginIsolation']) {
    if (typeof manifest.capabilities?.[cap] !== 'boolean') {
      errors.push(`${sourceLabel}: capabilities.${cap} must be boolean`);
    }
  }
  if (typeof manifest.privacy?.executionEgress !== 'string' || typeof manifest.privacy?.aiAuthoringOptional !== 'boolean') {
    errors.push(`${sourceLabel}: privacy must declare executionEgress (string) and aiAuthoringOptional (boolean)`);
  }
  if (typeof manifest.identity?.themeSummary !== 'string') {
    errors.push(`${sourceLabel}: identity.themeSummary must be string`);
  }
  return errors;
}

export function buildRegistry(experimentsDir = EXP_DIR) {
  const experiments = [];
  const errors = [];
  const seenSlugs = new Set();
  const seenCatalog = new Set();

  if (fs.existsSync(experimentsDir)) {
    const entries = fs.readdirSync(experimentsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const dirName of entries) {
      const manifestPath = path.join(experimentsDir, dirName, 'experiment.manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      const rel = path.relative(ROOT, manifestPath);
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        errors.push(`${rel}: invalid JSON (${err.message})`);
        continue;
      }
      errors.push(...validateManifest(manifest, rel));
      if (manifest.slug && manifest.slug !== dirName) {
        errors.push(`${rel}: slug "${manifest.slug}" must match directory "${dirName}"`);
      }
      if (seenSlugs.has(manifest.slug)) errors.push(`${rel}: duplicate slug "${manifest.slug}"`);
      if (seenCatalog.has(manifest.catalogNo)) errors.push(`${rel}: duplicate catalogNo "${manifest.catalogNo}"`);
      seenSlugs.add(manifest.slug);
      seenCatalog.add(manifest.catalogNo);
      experiments.push(manifest);
    }
  }

  experiments.sort((a, b) => a.catalogNo.localeCompare(b.catalogNo));
  return {
    registry: {
      schema: 'wasmtastic.registry/v0.1',
      experiments,
    },
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { registry, errors } = buildRegistry();
  if (errors.length > 0) {
    for (const e of errors) console.error(`ERROR: ${e}`);
    process.exit(1);
  }
  fs.writeFileSync(OUT_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUT_FILE} (${registry.experiments.length} experiment(s))`);
}
