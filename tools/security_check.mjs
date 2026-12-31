#!/usr/bin/env node
/**
 * Secret-hygiene and build-output leakage scanner for WASMtastic.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.wrangler', 'review-package', 'prototypes/screenshots']);
const SECRET_PATTERNS = [
  { name: 'OpenRouter key', re: /\bsk-or-v1-[A-Za-z0-9]{10,}\b/g },
  { name: 'GitHub OAuth token', re: /\bgho_[A-Za-z0-9]{16,}\b/g },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private key block', re: /BEGIN [A-Z ]*PRIVATE KEY/g },
  { name: 'Hardcoded Bearer token', re: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{16,}/gi },
];

const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.html', '.css', '.json', '.yml', '.yaml', '.md', '.py', '.txt']);

const findings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (SKIP_DIRS.has(entry.name) || SKIP_DIRS.has(rel)) continue;
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (entry.name.startsWith('.env') && entry.name !== '.env.example') {
      findings.push(`Unexpected env file: ${rel}`);
      continue;
    }
    if (!TEXT_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const { name, re } of SECRET_PATTERNS) {
      if (re.test(text)) findings.push(`${rel}: matched ${name}`);
      re.lastIndex = 0;
    }
  }
}

walk(ROOT);

// Also enforce strict preview artifact hygiene if dist-preview exists
const previewDir = path.join(ROOT, 'dist-preview');
if (fs.existsSync(previewDir)) {
  const checkDist = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      const r = path.relative(previewDir, f);
      if (e.name === 'AGENTS.md' || e.name.startsWith('.env') || e.name === '.git') {
        findings.push(`dist-preview leak: ${r}`);
      } else if (e.isDirectory()) {
        checkDist(f);
      } else if (['.md', '.pdf'].includes(path.extname(e.name).toLowerCase())) {
        const rel = String(r).split(path.sep).join('/');
        const allowedCorpusPdf = path.extname(e.name).toLowerCase() === '.pdf' && (rel.startsWith('experiments/papersignal/corpus/') || rel.startsWith('experiments/flow-foundry/demo/'));
        if (!allowedCorpusPdf) findings.push(`dist-preview leak (${path.extname(e.name)}): ${r}`);
      }
    }
  };
  checkDist(previewDir);
}

if (findings.length > 0) {
  console.error('SECURITY CHECK FAILED:');
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('SECURITY CHECK PASSED: zero credential patterns and clean dist hygiene.');
