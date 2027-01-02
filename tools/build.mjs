#!/usr/bin/env node
/**
 * Build WASMtastic static output into dist-preview/ (preview) or dist/ (production).
 * Enforces strict build hygiene: zero markdown, docs, research, prototypes, secrets, or review PDFs.
 *
 * Preview: noindex everywhere, zero analytics, Disallow-all robots.txt, no sitemap.
 * Production: indexable public pages, self-hosted CFLab Analytics tag (requires a
 * valid registered as_... Site ID), Allow robots + sitemap.xml, noindex retained
 * on /runtime/ai-config/ and /404.html.
 */
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { buildRegistry } from './build-registry.mjs';
import { compileAgentForgeWasm } from './build-wasm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function getArg(flag, fallback = null) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const envMode = getArg('--env', 'preview');
if (envMode !== 'preview' && envMode !== 'production') {
  console.error(`Unsupported build environment "${envMode}" (expected preview or production).`);
  process.exit(1);
}
const isProduction = envMode === 'production';
const PRODUCTION_ORIGIN = 'https://wasmtastic.elasticbanana.com';
const SITE_ID_RE = /^as_[A-Za-z0-9]{8,64}$/;

let analyticsSiteId = null;
if (isProduction) {
  analyticsSiteId = getArg('--analytics-site-id', process.env.CFLAB_ANALYTICS_SITE_ID || null);
  if (!analyticsSiteId || !SITE_ID_RE.test(analyticsSiteId)) {
    console.error(
      'Production build requires a registered CFLab Analytics Site ID (as_...) via --analytics-site-id or CFLAB_ANALYTICS_SITE_ID.',
    );
    process.exit(1);
  }
}

const outDir = path.join(ROOT, getArg('--out', isProduction ? 'dist' : 'dist-preview'));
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


const WORKERS_ASSET_LIMIT_BYTES = 25 * 1024 * 1024;

async function buildPixelFoundryVendor(outDir) {
  const photonDir = path.join(ROOT, 'node_modules', '@silvia-odwyer', 'photon');
  const pkg = JSON.parse(fs.readFileSync(path.join(photonDir, 'package.json'), 'utf8'));
  const vendorOut = path.join(outDir, 'assets', 'lib', 'photon');
  fs.mkdirSync(vendorOut, { recursive: true });
  const jsOut = path.join(vendorOut, 'photon_rs.js');
  const wasmOut = path.join(vendorOut, 'photon_rs_bg.wasm');
  fs.copyFileSync(path.join(photonDir, 'photon_rs.js'), jsOut);
  fs.copyFileSync(path.join(photonDir, 'photon_rs_bg.wasm'), wasmOut);
  const manifest = {
    package: '@silvia-odwyer/photon',
    version: pkg.version,
    license: pkg.license,
    assets: {
      'photon_rs.js': fs.statSync(jsOut).size,
      'photon_rs_bg.wasm': fs.statSync(wasmOut).size,
    },
    wasmBytes: fs.statSync(wasmOut).size,
  };
  fs.writeFileSync(path.join(vendorOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  for (const file of [jsOut, wasmOut]) {
    const size = fs.statSync(file).size;
    if (size > WORKERS_ASSET_LIMIT_BYTES) {
      throw new Error(`Pixel Foundry vendor asset exceeds Cloudflare Workers 25 MiB limit: ${path.basename(file)} (${size} bytes)`);
    }
  }
  console.log(`Photon ${pkg.version} vendored: js ${fs.statSync(jsOut).size} B, wasm ${fs.statSync(wasmOut).size} B`);
}

async function buildConstraintEngineVendor(outDir) {
  const z3Dir = path.join(ROOT, 'node_modules', 'z3-solver');
  const pkg = JSON.parse(fs.readFileSync(path.join(z3Dir, 'package.json'), 'utf8'));
  const vendorOut = path.join(outDir, 'assets', 'lib', 'z3');
  fs.mkdirSync(vendorOut, { recursive: true });
  const builtJs = path.join(vendorOut, 'z3-built.js');
  fs.copyFileSync(path.join(z3Dir, 'build', 'z3-built.js'), builtJs);
  const rawWasm = fs.readFileSync(path.join(z3Dir, 'build', 'z3-built.wasm'));
  const gzWasm = zlib.gzipSync(rawWasm, { level: 9 });
  const gzOut = path.join(vendorOut, 'z3-built.wasm.gz');
  fs.writeFileSync(gzOut, gzWasm);
  const apiOut = path.join(vendorOut, 'z3-api.js');
  await esbuild({
    entryPoints: [path.join(z3Dir, 'build', 'browser.js')],
    bundle: true,
    format: 'iife',
    globalName: 'Z3Solver',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    legalComments: 'none',
    outfile: apiOut,
    logLevel: 'silent',
  });
  const manifest = {
    package: 'z3-solver',
    version: pkg.version,
    license: pkg.license,
    upstream: 'Z3Prover/z3 (WASM build with pthreads)',
    threading: {
      requiresSharedArrayBuffer: true,
      requiresCrossOriginIsolation: true,
      headers: ['Cross-Origin-Opener-Policy: same-origin', 'Cross-Origin-Embedder-Policy: require-corp'],
      routePrefixes: ['/experiments/constraint-engine/'],
    },
    assets: {
      'z3-built.js': fs.statSync(builtJs).size,
      'z3-api.js': fs.statSync(apiOut).size,
      'z3-built.wasm.gz': gzWasm.byteLength,
    },
    wasmDecodedBytes: rawWasm.byteLength,
    wasmCompressedBytes: gzWasm.byteLength,
    wasmSha256: crypto.createHash('sha256').update(rawWasm).digest('hex'),
    compression: 'gzip',
  };
  fs.writeFileSync(path.join(vendorOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  for (const file of [builtJs, apiOut, gzOut]) {
    const size = fs.statSync(file).size;
    if (size > WORKERS_ASSET_LIMIT_BYTES) {
      throw new Error(`Constraint Engine vendor asset exceeds Cloudflare Workers 25 MiB limit: ${path.basename(file)} (${size} bytes)`);
    }
  }
  console.log(
    `Z3 ${pkg.version} vendored: js ${fs.statSync(builtJs).size} B, api ${fs.statSync(apiOut).size} B, wasm ${rawWasm.byteLength} B decoded / ${gzWasm.byteLength} B gzip`,
  );
}

async function buildEmergenceVendor(outDir) {
  const srcDir = path.join(ROOT, 'experiments', 'emergence-lab');
  const wasmSrc = path.join(srcDir, 'emergence_core.wasm');
  if (!fs.existsSync(wasmSrc)) {
    throw new Error('Missing experiments/emergence-lab/emergence_core.wasm. Run: source ~/.cargo/env && node tools/build-emergence-wasm.mjs');
  }
  const outDirLib = path.join(outDir, 'assets', 'lib', 'emergence');
  fs.mkdirSync(outDirLib, { recursive: true });
  const wasmOut = path.join(outDirLib, 'emergence_core.wasm');
  fs.copyFileSync(wasmSrc, wasmOut);
  const bytes = fs.readFileSync(wasmOut);
  if (bytes.byteLength > WORKERS_ASSET_LIMIT_BYTES) {
    throw new Error(`Emergence WASM asset exceeds Cloudflare Workers 25 MiB limit (${bytes.byteLength} bytes)`);
  }
  const manifest = {
    engine: 'wasmtastic-emergence-wasm/0.1.0',
    abiVersion: 1,
    source: 'experiments/emergence-lab/rust/src/lib.rs',
    license: 'MITNC-1.0 (project source)',
    wasmBytes: bytes.byteLength,
    wasmSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    assets: { 'emergence_core.wasm': bytes.byteLength },
  };
  fs.writeFileSync(path.join(outDirLib, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Emergence core vendored: wasm ${bytes.byteLength} B (sha256 ${manifest.wasmSha256.slice(0, 16)}…)`);
}

async function buildPaperSignalVendor(outDir) {
  const psDir = path.join(ROOT, 'experiments', 'papersignal');
  const rtManifest = JSON.parse(fs.readFileSync(path.join(psDir, 'RUNTIME_MANIFEST.json'), 'utf8'));
  const libBase = path.join(outDir, 'assets', 'lib');
  for (const asset of rtManifest.assets) {
    const src = path.join(ROOT, asset.source);
    if (!fs.existsSync(src)) throw new Error(`Missing Paper Signal runtime asset: ${asset.source}`);
    const bytes = fs.readFileSync(src);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (bytes.byteLength !== asset.bytes || sha !== asset.sha256) {
      throw new Error(`Paper Signal runtime asset integrity mismatch for ${asset.file}`);
    }
    if (bytes.byteLength > WORKERS_ASSET_LIMIT_BYTES) {
      throw new Error(`Paper Signal runtime asset exceeds 25 MiB limit: ${asset.file}`);
    }
    const groupDir = asset.group === 'pdfjs-std'
      ? path.join(libBase, 'pdfjs', 'standard_fonts')
      : path.join(libBase, asset.group);
    fs.mkdirSync(groupDir, { recursive: true });
    fs.copyFileSync(src, path.join(groupDir, asset.file));
  }
  fs.writeFileSync(
    path.join(libBase, 'ort', 'manifest.json'),
    JSON.stringify({ schema: 'wasmtastic.ort-runtime/v0.1', assets: rtManifest.assets.filter((a) => a.group === 'ort') }, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(libBase, 'pdfjs', 'manifest.json'),
    JSON.stringify({ schema: 'wasmtastic.pdfjs-runtime/v0.1', assets: rtManifest.assets.filter((a) => a.group === 'pdfjs' || a.group === 'pdfjs-std') }, null, 2) + '\n',
    'utf8',
  );
  const modelManifest = JSON.parse(fs.readFileSync(path.join(psDir, 'models', 'MODEL_MANIFEST.json'), 'utf8'));
  const modelsOut = path.join(libBase, 'papersignal', 'models');
  fs.mkdirSync(modelsOut, { recursive: true });
  for (const m of modelManifest.models) {
    const src = path.join(psDir, 'models', m.file);
    if (!fs.existsSync(src)) throw new Error(`Missing Paper Signal model asset: ${m.file}`);
    const bytes = fs.readFileSync(src);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (bytes.byteLength !== m.bytes || sha !== m.sha256) {
      throw new Error(`Paper Signal model integrity mismatch for ${m.file}`);
    }
    if (bytes.byteLength > WORKERS_ASSET_LIMIT_BYTES) {
      throw new Error(`Paper Signal model exceeds 25 MiB limit: ${m.file}`);
    }
    fs.copyFileSync(src, path.join(modelsOut, m.file));
  }
  for (const extra of ['MODEL_LICENSE_APACHE2.txt']) {
    const src = path.join(psDir, 'models', extra);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(modelsOut, extra));
  }
  fs.writeFileSync(path.join(modelsOut, 'manifest.json'), JSON.stringify(modelManifest, null, 2) + '\n', 'utf8');
  const totalModelBytes = modelManifest.models.reduce((a, m) => a + m.bytes, 0);
  console.log(`Paper Signal vendored: ORT 1.22.0 jsep wasm ${rtManifest.assets.find((a) => a.file.endsWith('.jsep.wasm')).bytes} B, pdf.js 4.10.38, models ${modelManifest.models.length} files ${totalModelBytes} B`);
}

async function buildLocalAuditVendor(outDir) {
  const duckDir = path.join(ROOT, 'node_modules', '@duckdb', 'duckdb-wasm', 'dist');
  const vendorOut = path.join(outDir, 'assets', 'lib', 'duckdb');
  fs.mkdirSync(vendorOut, { recursive: true });
  const bundleOut = path.join(vendorOut, 'duckdb-browser.mjs');
  await esbuild({
    entryPoints: [path.join(duckDir, 'duckdb-browser.mjs')],
    bundle: true,
    format: 'esm',
    minify: true,
    platform: 'browser',
    target: ['es2020'],
    legalComments: 'none',
    outfile: bundleOut,
    logLevel: 'silent',
  });
  const workerOut = path.join(vendorOut, 'duckdb-browser-eh.worker.js');
  fs.copyFileSync(path.join(duckDir, 'duckdb-browser-eh.worker.js'), workerOut);
  const wasm = fs.readFileSync(path.join(duckDir, 'duckdb-eh.wasm'));
  const wasmGz = zlib.gzipSync(wasm, { level: 9 });
  const gzOut = path.join(vendorOut, 'duckdb-eh.wasm.gz');
  fs.writeFileSync(gzOut, wasmGz);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@duckdb', 'duckdb-wasm', 'package.json'), 'utf8'));
  const extensions = [
    {
      name: 'parquet',
      source: 'vendor/duckdb-extensions/parquet.duckdb_extension.wasm.gz',
      sha256: 'e24fb2953c6a80e32d17fa3921f90f1f05ccbfa40f382e77702c1e6af9b79479',
    },
    {
      name: 'json',
      source: 'vendor/duckdb-extensions/json.duckdb_extension.wasm.gz',
      sha256: '84958e8b52814ff0035dfcb208dbac80d99d30e582c668090879d3b814c571e4',
    },
  ];
  const extOut = path.join(vendorOut, 'extensions');
  fs.mkdirSync(extOut, { recursive: true });
  const extensionManifest = {};
  for (const ext of extensions) {
    const compressed = fs.readFileSync(path.join(ROOT, ext.source));
    const raw = zlib.gunzipSync(compressed);
    const digest = crypto.createHash('sha256').update(raw).digest('hex');
    if (digest !== ext.sha256) {
      throw new Error(`DuckDB extension checksum mismatch for ${ext.name}: ${digest}`);
    }
    const extFile = path.join(extOut, `${ext.name}.duckdb_extension.wasm`);
    fs.writeFileSync(extFile, raw);
    extensionManifest[ext.name] = { bytes: raw.byteLength, sha256: digest, license: 'MIT' };
  }
  const manifest = {
    package: '@duckdb/duckdb-wasm',
    version: pkg.version,
    license: pkg.license,
    assets: {
      'duckdb-browser.mjs': fs.statSync(bundleOut).size,
      'duckdb-browser-eh.worker.js': fs.statSync(workerOut).size,
      'duckdb-eh.wasm.gz': wasmGz.byteLength,
    },
    wasmDecodedBytes: wasm.byteLength,
    wasmCompressedBytes: wasmGz.byteLength,
    compression: 'gzip',
    extensions: extensionManifest,
  };
  fs.writeFileSync(path.join(vendorOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  for (const file of [bundleOut, workerOut, gzOut, path.join(extOut, 'parquet.duckdb_extension.wasm'), path.join(extOut, 'json.duckdb_extension.wasm')]) {
    const size = fs.statSync(file).size;
    if (size > WORKERS_ASSET_LIMIT_BYTES) {
      throw new Error(`Local Audit Desk vendor asset exceeds Cloudflare Workers 25 MiB limit: ${path.basename(file)} (${size} bytes)`);
    }
  }
  console.log(
    `DuckDB-Wasm ${pkg.version} vendored: wasm ${wasm.byteLength} B decoded / ${wasmGz.byteLength} B gzip, worker ${fs.statSync(workerOut).size} B, browser bundle ${fs.statSync(bundleOut).size} B`,
  );
}

async function buildTerraScopeVendor(outDir) {
  const spatialGzPath = path.join(ROOT, 'vendor', 'duckdb-extensions', 'spatial.duckdb_extension.wasm.gz');
  if (!fs.existsSync(spatialGzPath)) throw new Error('Missing pinned DuckDB spatial extension archive.');
  const compressed = fs.readFileSync(spatialGzPath);
  const raw = zlib.gunzipSync(compressed);
  const expectedSha = '1d5f88e12cba094f1f75ec35aa75429fe0bf431f759b36358af0615b6836103d';
  const rawSha = crypto.createHash('sha256').update(raw).digest('hex');
  if (rawSha !== expectedSha) throw new Error(`DuckDB spatial extension SHA-256 mismatch: ${rawSha}`);
  if (raw.byteLength > WORKERS_ASSET_LIMIT_BYTES) throw new Error(`DuckDB spatial extension exceeds 25 MiB Workers asset limit: ${raw.byteLength}`);
  const terOut = path.join(outDir, 'assets', 'lib', 'terrascope');
  fs.mkdirSync(terOut, { recursive: true });
  const spatialOut = path.join(terOut, 'spatial.duckdb_extension.wasm');
  fs.writeFileSync(spatialOut, raw);
  const duckDir = path.join(outDir, 'assets', 'lib', 'duckdb');
  const assetInfo = (role, rel, verified) => {
    const abs = path.join(outDir, rel);
    const bytes = fs.readFileSync(abs);
    return { role, path: `/${rel.split(path.sep).join('/')}`, bytes: bytes.byteLength, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), verified };
  };
  const manifest = {
    schema: 'wasmtastic.terrascope-runtime/v0.1',
    engine: {
      name: 'DuckDB Spatial (DuckDB-Wasm)',
      duckdbVersion: '1.1.1',
      package: '@duckdb/duckdb-wasm',
      packageVersion: '1.29.0',
      license: 'MIT',
      spatialExtensionVersion: 'v1.1.1 (wasm_eh)',
      spatialExtensionLicense: 'MIT (bundles GEOS LGPL-2.1, GDAL MIT, PROJ MIT, Expat MIT, OpenSSL Apache-2.0)',
    },
    vendorEvaluation: {
      chosen: 'DuckDB Spatial extension v1.1.1 with existing DuckDB-Wasm 1.29.0',
      rejected: [
        { name: 'GDAL-WASM (gdal3.js 2.8.1)', reason: '27 MB WASM + 11 MB data exceeds Cloudflare 25 MiB per-asset limit; 42 MB unpacked; heavy driver surface', license: 'LGPL-2.1-or-later' },
        { name: 'GEOS-WASM 4.2.0', reason: '1.9 MB WASM / 2.4 MB JS, geometry operations only; no SQL engine or GDAL/Shapefile reader; LGPL-3.0-or-later', license: 'LGPL-3.0-or-later' },
      ],
    },
    assets: [
      assetInfo('spatial-extension', path.join('assets', 'lib', 'terrascope', 'spatial.duckdb_extension.wasm'), true),
      assetInfo('duckdb-core-wasm-gz', path.join('assets', 'lib', 'duckdb', 'duckdb-eh.wasm.gz'), false),
      assetInfo('duckdb-worker', path.join('assets', 'lib', 'duckdb', 'duckdb-browser-eh.worker.js'), false),
      assetInfo('duckdb-browser', path.join('assets', 'lib', 'duckdb', 'duckdb-browser.mjs'), false),
    ],
    spatialExtensionArchive: {
      source: 'vendor/duckdb-extensions/spatial.duckdb_extension.wasm.gz',
      compressedBytes: compressed.byteLength,
      decompressedBytes: raw.byteLength,
      decodedSha256: rawSha,
      upstream: 'https://extensions.duckdb.org/v1.1.1/wasm_eh/spatial.duckdb_extension.wasm',
    },
    licenses: {
      spatialExtension: 'third_party/licenses/duckdb-spatial-LICENSE.txt',
      geos: 'third_party/licenses/geos-COPYING.txt',
      gdal: 'third_party/licenses/gdal-LICENSE.txt',
      proj: 'third_party/licenses/proj-COPYING.txt',
      expat: 'third_party/licenses/expat-COPYING.txt',
      openssl: 'third_party/licenses/openssl-LICENSE.txt',
    },
  };
  fs.writeFileSync(path.join(terOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`TerraScope vendored: DuckDB spatial ${raw.byteLength} B (sha256 ${rawSha.slice(0, 16)}…), compressed ${compressed.byteLength} B; manifest assets ${manifest.assets.length}`);
}


async function buildMediaFoundryVendor(outDir) {
  const pkgPath = path.join(ROOT, 'node_modules', 'ffmpeg-core-placeholder');
  void pkgPath;
  const coreDir = path.join(ROOT, 'node_modules', '@ffmpeg', 'core');
  const pkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8'));
  if (pkg.version !== '0.13.0') throw new Error(`Unexpected @ffmpeg/core version ${pkg.version}; expected pinned 0.13.0`);
  const gzSrc = path.join(ROOT, 'vendor', 'media-foundry', 'ffmpeg-core.wasm.gz');
  if (!fs.existsSync(gzSrc)) throw new Error('Missing pinned Media Foundry FFmpeg core archive vendor/media-foundry/ffmpeg-core.wasm.gz');
  const compressed = fs.readFileSync(gzSrc);
  const expectedGzipSha = 'cfac00d085033cc80fce402c118dcad40f4b01bff97b5d559594447558e1b873';
  const gzipSha = crypto.createHash('sha256').update(compressed).digest('hex');
  if (gzipSha !== expectedGzipSha) throw new Error(`Media Foundry FFmpeg archive SHA-256 mismatch: ${gzipSha}`);
  const raw = zlib.gunzipSync(compressed);
  const rawSha = crypto.createHash('sha256').update(raw).digest('hex');
  const expectedRawSha = '835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996';
  if (rawSha !== expectedRawSha) throw new Error(`Media Foundry FFmpeg WASM SHA-256 mismatch: ${rawSha}`);
  const coreJsSrc = path.join(coreDir, 'dist', 'esm', 'ffmpeg-core.js');
  const coreJs = fs.readFileSync(coreJsSrc);
  const coreJsSha = crypto.createHash('sha256').update(coreJs).digest('hex');
  const expectedJsSha = '3768cf6956aed622263e073851e8fbda70fc18edf6b4daa66d04ae55ed262b5f';
  if (coreJsSha !== expectedJsSha) throw new Error(`Media Foundry FFmpeg core JS SHA-256 mismatch: ${coreJsSha}`);
  if (compressed.byteLength > WORKERS_ASSET_LIMIT_BYTES) throw new Error(`Media Foundry FFmpeg gzip archive exceeds 25 MiB Workers asset limit: ${compressed.byteLength}`);
  const mfOut = path.join(outDir, 'assets', 'lib', 'media-foundry');
  fs.mkdirSync(mfOut, { recursive: true });
  const gzOut = path.join(mfOut, 'ffmpeg-core.wasm.gz');
  const jsOut = path.join(mfOut, 'ffmpeg-core.js');
  fs.writeFileSync(gzOut, compressed);
  fs.writeFileSync(jsOut, coreJs);
  const manifest = {
    schema: 'wasmtastic.mediafoundry-runtime/v0.1',
    engine: {
      name: 'FFmpeg.wasm (single-thread WASM)',
      ffmpegVersion: '9.0.2',
      emscriptenVersion: '6.0.10',
      corePackage: '@ffmpeg/core',
      corePackageVersion: pkg.version,
      license: pkg.license,
      licenseNote: 'Package metadata declares GPL-2.0-or-later. The compiled core is a GPL build (--enable-gpl) with libx264, libvpx, libmp3lame, libvorbis, libopus, libwebp, libfreetype, libfribidi, libharfbuzz, libass, libzimg and libdav1d; --disable-network. The MIT license of the @ffmpeg/ffmpeg wrapper does not apply to the core.',
      coreBuild: 'FFmpeg 9.0.2 with Emscripten 6.0.10; --target-os=none --arch=wasm32 --enable-cross-compile --disable-programs --disable-doc --disable-runtime-cpudetect --disable-autodetect --disable-network --enable-gpl --enable-libx264 --enable-libvpx --enable-libmp3lame --enable-libtheora --enable-libvorbis --enable-libopus --enable-zlib --enable-libwebp --enable-libfreetype --enable-libfribidi --enable-libharfbuzz --enable-libass --enable-libzimg --enable-libdav1d',
      upstream: 'https://www.npmjs.com/package/@ffmpeg/core/v/0.13.0',
      sourceOffer: 'Corresponding source for the pinned GPL FFmpeg.wasm core is available from the @ffmpeg/core 0.13.0 npm package and the ffmpeg.wasm upstream repository (https://github.com/ffmpegwasm/ffmpeg.wasm). License texts and attribution are preserved in third_party/licenses/ and THIRD-PARTY-NOTICES.md.'
    },
    ffmpeg: {
      coreWasmSha256: rawSha,
      coreWasmBytes: raw.byteLength,
      coreWasmGzipSha256: gzipSha,
      coreWasmGzipBytes: compressed.byteLength,
      coreJsSha256: coreJsSha,
      coreJsBytes: coreJs.byteLength,
      compression: 'gzip',
    },
    assets: [
      { role: 'ffmpeg-core-wasm-gz', path: '/assets/lib/media-foundry/ffmpeg-core.wasm.gz', bytes: compressed.byteLength, decodedBytes: raw.byteLength, sha256: gzipSha, decodedSha256: rawSha, runtimeVerified: true },
      { role: 'ffmpeg-core-js', path: '/assets/lib/media-foundry/ffmpeg-core.js', bytes: coreJs.byteLength, sha256: coreJsSha, runtimeVerified: false },
    ],
    licenses: {
      ffmpegPackageLicense: 'third_party/licenses/ffmpeg-core-package-LICENSE.txt',
      gplv2: 'third_party/licenses/ffmpeg-COPYING.GPLv2.txt',
      lgplv21: 'third_party/licenses/ffmpeg-COPYING.LGPLv2.1.txt',
      x264: 'third_party/licenses/x264-COPYING.txt',
      libvpx: 'third_party/licenses/libvpx-LICENSE.txt',
      lame: 'third_party/licenses/lame-COPYING.txt',
      opus: 'third_party/licenses/opus-COPYING.txt',
      libwebp: 'third_party/licenses/libwebp-COPYING.txt',
      dav1d: 'third_party/licenses/dav1d-COPYING.txt',
    },
  };
  fs.writeFileSync(path.join(mfOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Media Foundry vendored: FFmpeg ${pkg.version} core wasm ${raw.byteLength} B decoded / ${compressed.byteLength} B gzip (sha256 ${rawSha.slice(0, 16)}…), JS ${coreJs.byteLength} B`);
}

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
        <p class="cat-purpose">${esc(e.plainPurpose)}</p>
        <dl class="cat-outcomes">
          <div><dt>Who it is for</dt><dd>${esc(e.whoItHelps)}</dd></div>
          <div><dt>What you will learn</dt><dd>${esc(e.youWillLearn)}</dd></div>
        </dl>
        <p class="cat-usecase"><strong>Example:</strong> ${esc((e.useCases || [])[0] || '')}</p>
        ${e.status !== 'planned' ? `<div class="cat-actions"><a class="filter-btn cat-open-link" href="${esc(e.path)}">Open lab &rarr;</a><a class="cat-walkthrough-link" href="${esc(e.path)}#first-run">One-minute walkthrough</a></div>` : ''}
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
  ['@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff2', 'playfair-display-700.woff2'],
  ['@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2', 'barlow-condensed-600.woff2'],
  ['@fontsource/barlow-condensed/files/barlow-condensed-latin-700-normal.woff2', 'barlow-condensed-700.woff2'],
  ['@fontsource/cormorant-garamond/files/cormorant-garamond-latin-600-normal.woff2', 'cormorant-garamond-600.woff2'],
  ['@fontsource/cormorant-garamond/files/cormorant-garamond-latin-700-normal.woff2', 'cormorant-garamond-700.woff2'],
  ['@fontsource/cormorant-garamond/files/cormorant-garamond-latin-600-italic.woff2', 'cormorant-garamond-600-italic.woff2'],
  ['@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2', 'ibm-plex-sans-400.woff2'],
  ['@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2', 'ibm-plex-sans-500.woff2'],
  ['@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2', 'ibm-plex-sans-600.woff2'],
  ['@fontsource/archivo/files/archivo-latin-400-normal.woff2', 'archivo-400.woff2'],
  ['@fontsource/archivo/files/archivo-latin-500-normal.woff2', 'archivo-500.woff2'],
  ['@fontsource/archivo/files/archivo-latin-600-normal.woff2', 'archivo-600.woff2'],
  ['@fontsource/archivo/files/archivo-latin-700-normal.woff2', 'archivo-700.woff2'],
  ['@fontsource/space-mono/files/space-mono-latin-400-normal.woff2', 'space-mono-400.woff2'],
  ['@fontsource/space-mono/files/space-mono-latin-700-normal.woff2', 'space-mono-700.woff2'],
  ['@fontsource/source-serif-4/files/source-serif-4-latin-400-normal.woff2', 'source-serif-4-400.woff2'],
  ['@fontsource/source-serif-4/files/source-serif-4-latin-600-normal.woff2', 'source-serif-4-600.woff2'],
  ['@fontsource/source-serif-4/files/source-serif-4-latin-700-normal.woff2', 'source-serif-4-700.woff2'],
  ['@fontsource/libre-franklin/files/libre-franklin-latin-400-normal.woff2', 'libre-franklin-400.woff2'],
  ['@fontsource/libre-franklin/files/libre-franklin-latin-500-normal.woff2', 'libre-franklin-500.woff2'],
  ['@fontsource/libre-franklin/files/libre-franklin-latin-600-normal.woff2', 'libre-franklin-600.woff2'],
  ['@fontsource/libre-franklin/files/libre-franklin-latin-700-normal.woff2', 'libre-franklin-700.woff2'],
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
copyDir(path.join(ROOT, 'packages/workbench-kit/src'), path.join(libOut, 'workbench-kit'));
await buildLocalAuditVendor(outDir);
await buildPixelFoundryVendor(outDir);
await buildConstraintEngineVendor(outDir);
await buildEmergenceVendor(outDir);
await buildPaperSignalVendor(outDir);
await buildTerraScopeVendor(outDir);
await buildMediaFoundryVendor(outDir);

// 5b. Compile AgentForge WASM kernel and copy experiment static bundle
await compileAgentForgeWasm();
const afOut = path.join(outDir, 'experiments', 'agentforge');
copyDir(path.join(ROOT, 'experiments', 'agentforge'), afOut);
// Remove WAT source from deployed static output (ship binary + runtime JS only)
fs.rmSync(path.join(afOut, 'wasm', 'reconcile_core.wat'), { force: true });

const ladSrc = path.join(ROOT, 'experiments', 'local-audit-desk');
if (fs.existsSync(ladSrc)) {
  copyDir(ladSrc, path.join(outDir, 'experiments', 'local-audit-desk'));
}
const pfSrc = path.join(ROOT, 'experiments', 'pixel-foundry');
if (fs.existsSync(pfSrc)) {
  copyDir(pfSrc, path.join(outDir, 'experiments', 'pixel-foundry'));
}
const ceSrc = path.join(ROOT, 'experiments', 'constraint-engine');
if (fs.existsSync(ceSrc)) {
  copyDir(ceSrc, path.join(outDir, 'experiments', 'constraint-engine'));
  // Bundle the classic Z3 solver worker (ESM helpers -> IIFE) after copying static assets.
  await esbuild({
    entryPoints: [path.join(ceSrc, 'src', 'z3-worker.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: false,
    legalComments: 'none',
    outfile: path.join(outDir, 'experiments', 'constraint-engine', 'src', 'z3-worker.js'),
    logLevel: 'silent',
  });
}
const emSrc = path.join(ROOT, 'experiments', 'emergence-lab');
if (fs.existsSync(emSrc)) {
  copyDir(emSrc, path.join(outDir, 'experiments', 'emergence-lab'));
  // Do not ship Rust build artifacts; the compiled wasm lives at assets/lib/emergence/.
  fs.rmSync(path.join(outDir, 'experiments', 'emergence-lab', 'rust', 'target'), { recursive: true, force: true });
}
const psSrc = path.join(ROOT, 'experiments', 'papersignal');
if (fs.existsSync(psSrc)) {
  copyDir(psSrc, path.join(outDir, 'experiments', 'papersignal'));
  // Models are served from /assets/lib/papersignal/models; avoid duplicate copies.
  fs.rmSync(path.join(outDir, 'experiments', 'papersignal', 'models'), { recursive: true, force: true });
}
const ffSrc = path.join(ROOT, 'experiments', 'flow-foundry');
if (fs.existsSync(ffSrc)) {
  copyDir(ffSrc, path.join(outDir, 'experiments', 'flow-foundry'));
}
const tsSrc = path.join(ROOT, 'experiments', 'terrascope');
if (fs.existsSync(tsSrc)) {
  copyDir(tsSrc, path.join(outDir, 'experiments', 'terrascope'));
}
const mfSrc = path.join(ROOT, 'experiments', 'media-foundry');
if (fs.existsSync(mfSrc)) {
  copyDir(mfSrc, path.join(outDir, 'experiments', 'media-foundry'));
}

// 5c. Environment-specific HTML, analytics, robots, sitemap
const ANALYTICS_TAG = (siteId) =>
  `  <script defer src="/assets/analytics.js" data-site="${siteId}"></script>\n`;

function stripNoindexMeta(html) {
  return html.replace(/\s*<meta name="robots" content="noindex, nofollow" \/>\r?\n?/g, '\n');
}

function injectAnalytics(html, siteId) {
  if (html.includes('/assets/analytics.js')) return html;
  return html.replace('</head>', `${ANALYTICS_TAG(siteId)}</head>`);
}

if (isProduction) {
  const htmlFiles = [
    'index.html',
    'experiments/agentforge/index.html',
    'experiments/local-audit-desk/index.html',
    'experiments/pixel-foundry/index.html',
    'experiments/constraint-engine/index.html',
    'experiments/emergence-lab/index.html',
    'experiments/papersignal/index.html',
    'experiments/flow-foundry/index.html',
    'experiments/terrascope/index.html',
    'experiments/media-foundry/index.html',
    'guide/index.html',
    'docs/index.html',
    'vision/index.html',
    'reference/index.html',
    'runtime/ai-config/index.html',
  ];
  for (const rel of htmlFiles) {
    const full = path.join(outDir, rel);
    if (!fs.existsSync(full)) continue;
    let html = fs.readFileSync(full, 'utf8');
    const indexable = rel === 'index.html' || rel.startsWith('experiments/') || rel === 'guide/index.html' || rel === 'docs/index.html' || rel === 'vision/index.html' || rel === 'reference/index.html';
    if (indexable) {
      html = stripNoindexMeta(html);
      html = html.replace(
        'Preview environment &middot; noindex &middot; Zero analytics',
        'Public alpha &middot; Production &middot; CFLab Analytics',
      );
    }
    html = injectAnalytics(html, analyticsSiteId);
    fs.writeFileSync(full, html, 'utf8');
  }
  // 404 remains noindex with zero analytics.
  const robots = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /runtime/',
    '',
    `Sitemap: ${PRODUCTION_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'robots.txt'), robots, 'utf8');

  const sitemapUrls = [
    `${PRODUCTION_ORIGIN}/`,
    `${PRODUCTION_ORIGIN}/guide/`,
    `${PRODUCTION_ORIGIN}/docs/`,
    `${PRODUCTION_ORIGIN}/vision/`,
    `${PRODUCTION_ORIGIN}/reference/`,
    ...registry.experiments
      .filter((e) => e.status !== 'planned' && typeof e.path === 'string' && e.path.startsWith('/'))
      .map((e) => `${PRODUCTION_ORIGIN}${e.path}`),
  ];
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapUrls.map((url) => `  <url><loc>${esc(url)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), sitemap, 'utf8');
} else {
  // Preview intentionally ships zero analytics code/assets and no sitemap.
  fs.rmSync(path.join(outDir, 'assets', 'analytics.js'), { force: true });
  fs.rmSync(path.join(outDir, 'sitemap.xml'), { force: true });
  fs.writeFileSync(path.join(outDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n', 'utf8');
}

// 6. Emit registry.json and version.json
fs.writeFileSync(path.join(outDir, 'registry.json'), JSON.stringify(registry, null, 2) + '\n', 'utf8');

const version = {
  name: 'wasmtastic',
  environment: isProduction ? 'production' : 'preview',
  worker: isProduction ? 'wasmtastic' : 'wasmtastic-preview',
  commit,
  shortCommit: commit.slice(0, 12),
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(version, null, 2) + '\n', 'utf8');

// 7. Build hygiene assertion
const FORBIDDEN_EXT = new Set(['.md', '.pdf', '.env', '.pem', '.key']);
function isAllowedSyntheticCorpusPdf(full) {
  const rel = path.relative(outDir, full).split(path.sep).join('/');
  return (rel.startsWith('experiments/papersignal/corpus/') || rel.startsWith('experiments/flow-foundry/demo/')) && rel.endsWith('.pdf');
}
function checkHygiene(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('.env') || entry.name === 'AGENTS.md' || entry.name === '.git') {
      throw new Error(`Forbidden file leaked into build output: ${full}`);
    }
    if (entry.isDirectory()) {
      checkHygiene(full);
    } else {
      const ext = path.extname(entry.name).toLowerCase();
      if (FORBIDDEN_EXT.has(ext)) {
        if (ext === '.pdf' && isAllowedSyntheticCorpusPdf(full)) continue;
        throw new Error(`Forbidden file type leaked into build output: ${full}`);
      }
    }
  }
}
checkHygiene(outDir);

console.log(
  `Built ${path.relative(ROOT, outDir)}/ for ${envMode} (commit ${version.shortCommit}${
    isProduction ? `, analytics site ${analyticsSiteId}` : ''
  })`,
);
