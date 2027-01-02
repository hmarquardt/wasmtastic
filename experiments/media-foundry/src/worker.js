/**
 * WT-009 Media Foundry — isolated FFmpeg.wasm worker.
 *
 * Security boundary:
 * - same-origin module worker; only the self-hosted compressed FFmpeg core may
 *   be fetched (computed single-thread core with --disable-network)
 * - WebSocket/EventSource disabled; fetch restricted to /assets/lib/media-foundry/
 * - the asset archive and decoded WASM are SHA-256 verified before instantiation
 * - core runs in MEMFS; only fixed safe file names and validated commands sent
 *   by the compiled recipe plan are accepted
 */
import createFFmpegCore from '/assets/lib/media-foundry/ffmpeg-core.js';

const nativeFetch = self.fetch.bind(self);
const ORIGIN = self.location.origin;
let verifiedWasmBytes = null;
self.WebSocket = undefined;
self.EventSource = undefined;
self.fetch = async function mediaFoundryFetch(input, init) {
  const raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
  let url;
  try { url = new URL(raw, self.location.href); } catch { throw new Error('Media Foundry worker blocked an invalid network request.'); }
  if (url.origin !== ORIGIN) throw new Error('Media Foundry worker blocked external network access.');
  if (!url.pathname.startsWith('/assets/lib/media-foundry/')) throw new Error('Media Foundry worker blocked an unauthorized same-origin request.');
  if (url.pathname === '/assets/lib/media-foundry/ffmpeg-core.wasm') {
    if (!verifiedWasmBytes) throw new Error('Media Foundry blocked an unverified FFmpeg core request.');
    // @ffmpeg/core 0.13.0 ESM ignores Module.wasmBinary and fetches its sibling
    // wasm path. Serve the already hash-verified, decompressed bytes from memory
    // so no 34 MB decompressed file is ever stored or transferred over the network.
    return new Response(verifiedWasmBytes.slice(), { status: 200, headers: { 'Content-Type': 'application/wasm' } });
  }
  return nativeFetch(input, init);
};

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256(bytes) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

let core = null;
let probeMode = false;
let probeStdout = [];
let logs = [];
let initInfo = null;

function resetLogs() { logs = []; }

async function loadCore(payload) {
  if (core) return { ...initInfo, alreadyLoaded: true };
  const started = performance.now();
  const gzUrl = String(payload.wasmGzUrl || '');
  if (gzUrl !== '/assets/lib/media-foundry/ffmpeg-core.wasm.gz') throw new Error('Unexpected FFmpeg archive path.');
  const fetchStart = performance.now();
  const res = await self.fetch(gzUrl, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Could not fetch self-hosted FFmpeg core archive (HTTP ${res.status}).`);
  const compressed = new Uint8Array(await res.arrayBuffer());
  const fetchMs = performance.now() - fetchStart;
  if (compressed.byteLength <= 0 || compressed.byteLength > 25 * 1024 * 1024) throw new Error('FFmpeg core archive size is outside the allowed bounds.');
  const gzipDigest = await sha256(compressed);
  if (payload.expectedGzipSha256 && gzipDigest !== payload.expectedGzipSha256) throw new Error('FFmpeg core archive SHA-256 mismatch — refusing to load.');
  if (typeof DecompressionStream !== 'function') throw new Error('This browser lacks DecompressionStream; cannot unpack the FFmpeg runtime.');
  const decompressStart = performance.now();
  const decompressed = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const decompressMs = performance.now() - decompressStart;
  const wasmBinary = new Uint8Array(decompressed);
  if (payload.expectedDecodedBytes && wasmBinary.byteLength !== payload.expectedDecodedBytes) throw new Error(`Decoded FFmpeg core size mismatch (${wasmBinary.byteLength}).`);
  const decodedDigest = await sha256(wasmBinary);
  if (payload.expectedDecodedSha256 && decodedDigest !== payload.expectedDecodedSha256) throw new Error('Decoded FFmpeg core SHA-256 mismatch — refusing to load.');
  verifiedWasmBytes = wasmBinary;
  const instantiateStart = performance.now();
  core = await createFFmpegCore({ wasmBinary });
  const instantiateMs = performance.now() - instantiateStart;
  core.setLogger((event) => {
    const message = typeof event === 'string' ? event : (event?.message ?? '');
    if (probeMode) {
      if (!event || event.type === 'stdout') probeStdout.push(String(message));
    } else {
      logs.push(String(message));
      if (logs.length > 240) logs.shift();
    }
  });
  core.setProgress((p) => {
    if (p && typeof p === 'object') self.postMessage({ type: 'ffmpeg-progress', data: { progress: p.progress, time: p.time } });
  });
  initInfo = {
    fetchMs: Number(fetchMs.toFixed(2)),
    decompressMs: Number(decompressMs.toFixed(2)),
    instantiateMs: Number(instantiateMs.toFixed(2)),
    initMs: Number((performance.now() - started).toFixed(2)),
    wasmGzBytes: compressed.byteLength,
    wasmDecodedBytes: wasmBinary.byteLength,
    gzipSha256: gzipDigest,
    decodedSha256: decodedDigest,
  };
  return initInfo;
}

function assertCore() {
  if (!core) throw new Error('FFmpeg core is not loaded.');
}

function safeFileName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(name) || name.includes('..')) throw new Error('Invalid working filename.');
  return name;
}

function validateArgs(args) {
  if (!Array.isArray(args) || args.length === 0 || args.length > 120) throw new Error('Invalid media command.');
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length > 800 || /[\0\r\n]/.test(arg)) throw new Error('Invalid command argument.');
  }
  return args;
}

async function probeFile(name) {
  assertCore();
  safeFileName(name);
  probeMode = true;
  probeStdout = [];
  resetLogs();
  let ret = -1;
  try {
    core.setTimeout(20000);
    core.ret = -1;
    await core.ffprobe('-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', name);
    ret = core.ret;
  } finally {
    const raw = probeStdout.join('\n').trim();
    probeMode = false;
    try { core.reset(); } catch { /* ignore */ }
    core.setTimeout(-1);
    if (ret !== 0) throw new Error(`FFprobe could not read ${name}.`);
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('FFprobe returned unreadable metadata.');
    }
  }
}

async function execCommand(args, timeoutMs) {
  assertCore();
  validateArgs(args);
  resetLogs();
  core.setTimeout(Math.max(1000, Math.min(120000, Number(timeoutMs) || 90000)));
  core.ret = -1;
  let error = null;
  let ret = -1;
  const started = performance.now();
  try {
    ret = await core.exec(...args);
  } catch (err) {
    error = err;
  } finally {
    try { core.reset(); } catch { /* ignore */ }
    core.setTimeout(-1);
  }
  const elapsedMs = Number((performance.now() - started).toFixed(2));
  const tail = logs.slice(-24).join('\n');
  if (error || ret !== 0) {
    throw new Error(`FFmpeg command failed (exit ${ret}). ${tail.slice(-700)}`);
  }
  return { ret, elapsedMs, logTail: tail.slice(-1200) };
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data || {};
  try {
    let result;
    if (type === 'load') result = await loadCore(payload || {});
    else if (type === 'probe') result = await probeFile(payload?.name);
    else if (type === 'writeFile') {
      assertCore();
      const name = safeFileName(payload?.name);
      const bytes = payload?.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload?.bytes || []);
      if (bytes.byteLength > 120 * 1024 * 1024) throw new Error('File exceeds worker memory input limit.');
      core.FS.writeFile(name, bytes);
      result = { name, bytes: bytes.byteLength };
    } else if (type === 'readFile') {
      assertCore();
      const name = safeFileName(payload?.name);
      const bytes = core.FS.readFile(name);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      self.postMessage({ id, ok: true, result: { name, bytes: copy } }, [copy.buffer]);
      return;
    } else if (type === 'deleteFile') {
      assertCore();
      const name = safeFileName(payload?.name);
      try { core.FS.unlink(name); } catch { /* absent file is fine */ }
      result = { name, deleted: true };
    } else if (type === 'listDir') {
      assertCore();
      const names = core.FS.readdir('/').filter((n) => n !== '.' && n !== '..').map(String);
      result = { names };
    } else if (type === 'exec') {
      result = await execCommand(payload?.args, payload?.timeoutMs);
    } else {
      throw new Error(`Unknown worker message type "${type}".`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
