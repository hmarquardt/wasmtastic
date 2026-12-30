#!/usr/bin/env node
/**
 * Build WASMtastic static output into dist-preview/ (preview) or dist/ (future production).
 * Enforces strict build hygiene: zero markdown, docs, research, prototypes, secrets, or review PDFs.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRegistry } from './build-registry.mjs';
import { compileAgentForgeWasm } from './build-wasm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function getArg(flag, fallback = null) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const envMode = getArg('--env', 'preview');
if (envMode !== 'preview') {
  console.error(`Refusing to build non-preview environment "${envMode}" before production release approval.`);
  process.exit(1);
}

const outDir = path.join(ROOT, getArg('--out', 'dist-preview'));
let commit = getArg('--commit', process.env.GITHUB_SHA || null);
if (!commit) {
  try {
    commit = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    commit = 'unknown';
  }
}

// 1. Validate & build registry.json
const { registry, errors } = buildRegistry();
if (errors.length > 0) {
  for (const e of errors) console.error(`Registry error: ${e}`);
  process.exit(1);
}
fs.writeFileSync(path.join(ROOT, 'registry.json'), JSON.stringify(registry, null, 2) + '\n', 'utf8');

// 2. Clean target dir
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 3. Copy site/ files
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
copyDir(path.join(ROOT, 'site'), outDir);

// 3b. Pre-render catalog cards into index.html for zero-flash progressive enhancement
function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
const ssrCards = registry.experiments.length > 0
  ? registry.experiments.map((e) => `
      <article class="cat-card">
        <div class="cat-top mono">
          <span class="cat-no">${esc(e.catalogNo)}</span>
          <span class="cat-status">${esc(e.status.replace(/-/g, ' '))}</span>
        </div>
        <h3>${esc(e.title)}</h3>
        <p>${esc(e.tagline)}</p>
        <div class="cat-sides">
          <div><strong>SIDE A &middot; ENGINE</strong><span>${esc(e.sideA)}</span></div>
          <div><strong>SIDE B &middot; AI AUTHORING</strong><span>${esc(e.sideB)}</span></div>
          <div><strong>EGRESS</strong><span>${esc(e.privacy?.executionEgress || 'unspecified')}</span></div>
        </div>
        ${e.status !== 'planned' ? `<a class="filter-btn cat-open-link" href="${esc(e.path)}">Open Lab &rarr;</a>` : ''}
      </article>`).join('\n')
  : '<p class="catalog-empty">No laboratories published yet.</p>';

const indexHtmlPath = path.join(outDir, 'index.html');
if (fs.existsSync(indexHtmlPath)) {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  if (html.includes('<!-- WASMTASTIC_CATALOG_SSR -->')) {
    fs.writeFileSync(indexHtmlPath, html.replace('<!-- WASMTASTIC_CATALOG_SSR -->', ssrCards), 'utf8');
  }
}

// 4. Copy minimal self-hosted WOFF2 fonts
const FONTS = [
  ['@fontsource/syne/files/syne-latin-700-normal.woff2', 'syne-700.woff2'],
  ['@fontsource/syne/files/syne-latin-800-normal.woff2', 'syne-800.woff2'],
  ['@fontsource/archivo/files/archivo-latin-400-normal.woff2', 'archivo-400.woff2'],
  ['@fontsource/archivo/files/archivo-latin-500-normal.woff2', 'archivo-500.woff2'],
  ['@fontsource/archivo/files/archivo-latin-600-normal.woff2', 'archivo-600.woff2'],
  ['@fontsource/archivo/files/archivo-latin-700-normal.woff2', 'archivo-700.woff2'],
  ['@fontsource/space-mono/files/space-mono-latin-400-normal.woff2', 'space-mono-400.woff2'],
  ['@fontsource/space-mono/files/space-mono-latin-700-normal.woff2', 'space-mono-700.woff2'],
];
const fontsOut = path.join(outDir, 'assets', 'fonts');
fs.mkdirSync(fontsOut, { recursive: true });
for (const [relSrc, dstName] of FONTS) {
  const src = path.join(ROOT, 'node_modules', relSrc);
  if (!fs.existsSync(src)) {
    console.error(`Missing font asset: ${src}`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(fontsOut, dstName));
}

// 5. Copy shared client-side runtime primitives (shell-bar + telemetry + ai-runtime)
const libOut = path.join(outDir, 'assets', 'lib');
fs.mkdirSync(libOut, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'packages/shell-bar/src/index.js'), path.join(libOut, 'shell-bar.js'));
fs.copyFileSync(path.join(ROOT, 'packages/shell-bar/src/shell-bar.css'), path.join(libOut, 'shell-bar.css'));
fs.copyFileSync(path.join(ROOT, 'packages/telemetry/src/index.js'), path.join(libOut, 'telemetry.js'));
copyDir(path.join(ROOT, 'packages/ai-runtime/src'), path.join(libOut, 'ai-runtime'));

// 5b. Compile AgentForge WASM kernel and copy experiment static bundle
await compileAgentForgeWasm();
const afOut = path.join(outDir, 'experiments', 'agentforge');
copyDir(path.join(ROOT, 'experiments', 'agentforge'), afOut);
// Remove WAT source from deployed static output (ship binary + runtime JS only)
fs.rmSync(path.join(afOut, 'wasm', 'reconcile_core.wat'), { force: true });

// 6. Emit registry.json, robots.txt (preview: Disallow all), and version.json
fs.writeFileSync(path.join(outDir, 'registry.json'), JSON.stringify(registry, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(outDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n', 'utf8');

const version = {
  name: 'wasmtastic',
  environment: 'preview',
  worker: 'wasmtastic-preview',
  commit,
  shortCommit: commit.slice(0, 12),
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(version, null, 2) + '\n', 'utf8');

// 7. Build hygiene assertion
const FORBIDDEN_EXT = new Set(['.md', '.pdf', '.env', '.pem', '.key']);
function checkHygiene(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('.env') || entry.name === 'AGENTS.md' || entry.name === '.git') {
      throw new Error(`Forbidden file leaked into build output: ${full}`);
    }
    if (entry.isDirectory()) {
      checkHygiene(full);
    } else if (FORBIDDEN_EXT.has(path.extname(entry.name).toLowerCase())) {
      throw new Error(`Forbidden file type leaked into build output: ${full}`);
    }
  }
}
checkHygiene(outDir);

console.log(`Built ${path.relative(ROOT, outDir)}/ for preview (commit ${version.shortCommit})`);
