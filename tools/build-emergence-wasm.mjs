#!/usr/bin/env node
/**
 * Build WT-005 Emergence Lab's Rust simulation core to wasm32-unknown-unknown
 * and copy the artifact to experiments/emergence-lab/emergence_core.wasm.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE = path.join(ROOT, 'experiments', 'emergence-lab', 'rust');
const OUT = path.join(ROOT, 'experiments', 'emergence-lab', 'emergence_core.wasm');
const env = { ...process.env };
if (!String(env.PATH || '').includes('.cargo/bin')) env.PATH = `${env.HOME}/.cargo/bin:${env.PATH || ''}`;
const res = spawnSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', path.join(CRATE, 'Cargo.toml')], { env, stdio: 'inherit' });
if (res.status !== 0) process.exit(res.status ?? 1);
const built = path.join(CRATE, 'target', 'wasm32-unknown-unknown', 'release', 'emergence_core.wasm');
if (!fs.existsSync(built)) {
  console.error('Compiled wasm not found at', built);
  process.exit(1);
}
fs.copyFileSync(built, OUT);
const bytes = fs.readFileSync(OUT);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
console.log(`Built ${path.relative(ROOT, OUT)} (${bytes.byteLength} bytes, sha256 ${sha.slice(0, 16)}…)`);
