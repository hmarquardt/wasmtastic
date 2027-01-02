/**
 * Main-thread client for the isolated Media Foundry FFmpeg worker.
 * Handles request correlation, timeouts, cancellation by termination and
 * restart, progress events and lazy initialization telemetry.
 */
const WORKER_URL = '/experiments/media-foundry/src/worker.js';

export class MediaEngine {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.ready = false;
    this.closed = false;
    this.onProgress = null;
    this.onLog = null;
  }

  _spawn() {
    if (this.worker) return;
    this.worker = new Worker(WORKER_URL, { type: 'module' });
    this.worker.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'ffmpeg-progress') {
        this.onProgress?.(msg.data || {});
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || 'Media worker error'));
    };
    this.worker.onerror = (event) => {
      const err = new Error(event.message || 'Media worker crashed');
      this._rejectAll(err);
      this._terminate();
    };
  }

  _rejectAll(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  _terminate() {
    try { this.worker?.terminate(); } catch { /* ignore */ }
    this.worker = null;
    this.ready = false;
  }

  _request(type, payload = null, { timeoutMs = 30000 } = {}) {
    if (this.closed) return Promise.reject(new Error('Media engine is closed.'));
    this._spawn();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this._rejectAll(new Error('Media worker command timed out.'));
        this._terminate();
        this.closed = true;
        reject(new Error(`Media command timed out after ${Math.round(timeoutMs / 1000)} s. The worker was terminated; run again to reload it.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, type, payload });
    });
  }

  async init(manifest, onPhase = null) {
    if (this.ready) return this.initInfo;
    this.closed = false;
    const asset = manifest.assets.find((a) => a.role === 'ffmpeg-core-wasm-gz');
    if (!asset) throw new Error('Media runtime manifest is missing the FFmpeg core archive entry.');
    onPhase?.('Spawning isolated media worker and downloading the self-hosted FFmpeg core…');
    const info = await this._request('load', {
      wasmGzUrl: asset.path,
      expectedGzipSha256: asset.sha256,
      expectedDecodedSha256: manifest.ffmpeg.coreWasmSha256,
      expectedDecodedBytes: manifest.ffmpeg.coreWasmBytes,
    }, { timeoutMs: 90000 });
    this.ready = true;
    this.initInfo = {
      ...info,
      manifest,
      verifiedGzipSha256: asset.sha256,
      verifiedDecodedSha256: manifest.ffmpeg.coreWasmSha256,
    };
    return this.initInfo;
  }

  async writeFile(name, bytes) {
    return this._request('writeFile', { name, bytes }, { timeoutMs: 30000 });
  }

  async readFile(name) {
    const res = await this._request('readFile', { name }, { timeoutMs: 30000 });
    return res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes || []);
  }

  async deleteFile(name) {
    return this._request('deleteFile', { name }, { timeoutMs: 10000 });
  }

  async listDir() {
    const res = await this._request('listDir', {}, { timeoutMs: 10000 });
    return res.names || [];
  }

  async probe(name) {
    return this._request('probe', { name }, { timeoutMs: 25000 });
  }

  async exec(args, { timeoutMs = 90000 } = {}) {
    return this._request('exec', { args, timeoutMs }, { timeoutMs: timeoutMs + 8000 });
  }

  async close() {
    this.closed = true;
    this.ready = false;
    const err = new Error('Media worker terminated.');
    this._rejectAll(err);
    this._terminate();
  }
}
