#!/usr/bin/env node
/**
 * Compile experiments/agentforge/wasm/reconcile_core.wat -> reconcile_core.wasm using wabt,
 * then regenerate reproducible SHA-256 capability digests tied to the real artifacts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import wabt from 'wabt';
import { writeCapabilityDigests } from './build-agentforge-digests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WAT_PATH = path.join(ROOT, 'experiments/agentforge/wasm/reconcile_core.wat');
const WASM_PATH = path.join(ROOT, 'experiments/agentforge/wasm/reconcile_core.wasm');

export async function compileAgentForgeWasm() {
  const wabtMod = await wabt();
  const watSrc = fs.readFileSync(WAT_PATH, 'utf8');
  const parsed = wabtMod.parseWat(WAT_PATH, watSrc);
  const { buffer } = parsed.toBinary({ write_debug_names: false });
  fs.writeFileSync(WASM_PATH, Buffer.from(buffer));
  parsed.destroy();
  const digests = writeCapabilityDigests(ROOT);
  return { path: WASM_PATH, bytes: buffer.byteLength, wasmSha256: digests.wasmSha256, digestsPath: digests.path };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await compileAgentForgeWasm();
  console.log(`Compiled ${path.relative(ROOT, res.path)} (${res.bytes} bytes, ${res.wasmSha256.slice(0, 22)}…)`);
}
