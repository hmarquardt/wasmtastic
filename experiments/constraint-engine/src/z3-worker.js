/**
 * Classic Z3 solver worker (bundled as IIFE at build time).
 * Loads self-hosted z3-built.js + z3-api.js, decompresses the gzip WASM asset
 * and runs scheduling solves locally. Requires COOP/COEP cross-origin isolation
 * for Emscripten pthreads / SharedArrayBuffer.
 */
import { solveWithZ3 } from './z3-solve.js';
import { LIMITS } from './model.js';

const Z3_DIR = '/assets/lib/z3/';
let api = null;
let initPromise = null;
let initInfo = null;

function decompressGzip(buffer) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser does not support DecompressionStream("gzip"), required to load the compressed Z3 WASM asset.');
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function ensureInit() {
  if (api) return initInfo;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated) {
      throw new Error('Z3 WASM requires cross-origin isolation (COOP/COEP) and SharedArrayBuffer. Open the Constraint Engine route from the WASMtastic Worker or a COI-enabled server.');
    }
    const t0 = performance.now();
    self.global = self;
    importScripts(`${Z3_DIR}z3-built.js`);
    importScripts(`${Z3_DIR}z3-api.js`);
    if (!self.Z3Solver || typeof self.Z3Solver.init !== 'function') {
      throw new Error('Z3 API bundle did not expose Z3Solver.init.');
    }
    const tFetch = performance.now();
    const res = await fetch(`${Z3_DIR}z3-built.wasm.gz`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Failed to fetch Z3 WASM asset (HTTP ${res.status}).`);
    const gzBytes = await res.arrayBuffer();
    const fetchMs = performance.now() - tFetch;
    const tDecomp = performance.now();
    const wasmBytes = await decompressGzip(gzBytes);
    const decompressMs = performance.now() - tDecomp;
    const tInit = performance.now();
    const mainScriptUrlOrBlob = new URL(`${Z3_DIR}z3-built.js`, self.location.href).href;
    const z3 = await self.Z3Solver.init({
      wasmBinary: wasmBytes,
      mainScriptUrlOrBlob,
      locateFile: (file) => new URL(`${Z3_DIR}${file}`, self.location.href).href,
      print: () => {},
      printErr: () => {},
    });
    const initMs = performance.now() - tInit;
    api = z3;
    initInfo = {
      initMs,
      totalMs: performance.now() - t0,
      fetchMs,
      decompressMs,
      wasmDecodedBytes: wasmBytes.byteLength,
      wasmCompressedBytes: gzBytes.byteLength,
      crossOriginIsolated: self.crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    };
    return initInfo;
  })().catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      const info = await ensureInit();
      self.postMessage({ id: msg.id, type: 'init-result', ok: true, ...info });
      return;
    }
    if (msg.type === 'solve') {
      await ensureInit();
      const result = await solveWithZ3(api, msg.rules, msg.weekly, {
        timeoutMs: Number(msg.timeoutMs) || LIMITS.defaultTimeoutMs,
      });
      self.postMessage({ id: msg.id, type: 'solve-result', ok: true, result });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown worker message type: ${msg.type}` });
  } catch (err) {
    self.postMessage({
      id: msg.id,
      type: 'error',
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
