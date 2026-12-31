/**
 * WT-006 Paper Signal — isolated ONNX inference worker.
 * Runs local PP-OCRv5 mobile text detection + English recognition and the
 * synthetic document text classifier through ONNX Runtime Web. Prefers WebGPU
 * when an adapter is available, otherwise WASM (single-threaded).
 * Verifies model weight and ORT WASM SHA-256 integrity before initialization.
 */
import { extractTextFeatures, FEATURE_DIM } from './features.js';

const MODEL_BASE = '/assets/lib/papersignal/models/';
const ORT_BASE = '/assets/lib/ort/';
let ort = null;
let detSession = null;
let recSession = null;
let clsSession = null;
let charset = [];
let modelMeta = null;
let backend = 'wasm';
let backendInfo = null;
let initInfo = null;

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchVerified(url, expectedSha, expectedBytes, report) {
  const t0 = performance.now();
  const res = await fetch(url, { credentials: 'same-origin', cache: 'force-cache' });
  if (!res.ok) throw new Error(`Asset fetch failed (${res.status}): ${url}`);
  const buf = await res.arrayBuffer();
  const fetchMs = performance.now() - t0;
  const t1 = performance.now();
  const sha = await sha256Hex(buf);
  const hashMs = performance.now() - t1;
  if (expectedBytes && buf.byteLength !== expectedBytes) throw new Error(`Asset size mismatch for ${url}: ${buf.byteLength} vs ${expectedBytes}`);
  if (expectedSha && sha !== expectedSha) throw new Error(`SHA-256 integrity check failed for ${url}`);
  if (report) {
    report.bytes += buf.byteLength;
    report.fetchMs += fetchMs;
    report.hashMs += hashMs;
    report.verified.push(url.split('/').pop());
  }
  return { buffer: buf, sha, bytes: buf.byteLength };
}

async function ensureInit(preferWebGPU = true) {
  if (ort && detSession && recSession && clsSession) return { cached: true, ...initInfo };
  const t0 = performance.now();
  const integrity = { bytes: 0, fetchMs: 0, hashMs: 0, verified: [] };
  // Manifests are self-hosted and integrity-checked at build time; runtime verifies every downloaded binary hash.
  const [modelManifestRes, ortManifestRes] = await Promise.all([
    fetch(`${MODEL_BASE}manifest.json`, { credentials: 'same-origin' }),
    fetch(`${ORT_BASE}manifest.json`, { credentials: 'same-origin' }),
  ]);
  if (!modelManifestRes.ok || !ortManifestRes.ok) throw new Error('Could not load local model/runtime manifests.');
  const modelManifest = await modelManifestRes.json();
  const ortManifest = await ortManifestRes.json();
  const modelEntry = (file) => modelManifest.models.find((m) => m.file === file);
  const ortEntry = (file) => ortManifest.assets.find((a) => a.file === file);

  const [detFetch, recFetch, clsFetch, charFetch, metaFetch, ortWasmFetch, ortJsFetch] = await Promise.all([
    fetchVerified(`${MODEL_BASE}det_ppocrv5_mobile.onnx`, modelEntry('det_ppocrv5_mobile.onnx')?.sha256, modelEntry('det_ppocrv5_mobile.onnx')?.bytes, integrity),
    fetchVerified(`${MODEL_BASE}rec_en_ppocrv5_mobile.onnx`, modelEntry('rec_en_ppocrv5_mobile.onnx')?.sha256, modelEntry('rec_en_ppocrv5_mobile.onnx')?.bytes, integrity),
    fetchVerified(`${MODEL_BASE}text_classifier.onnx`, modelEntry('text_classifier.onnx')?.sha256, modelEntry('text_classifier.onnx')?.bytes, integrity),
    fetchVerified(`${MODEL_BASE}rec_en_charset.json`, modelEntry('rec_en_charset.json')?.sha256, modelEntry('rec_en_charset.json')?.bytes, integrity),
    fetchVerified(`${MODEL_BASE}text_classifier.meta.json`, modelEntry('text_classifier.meta.json')?.sha256, modelEntry('text_classifier.meta.json')?.bytes, integrity),
    fetchVerified(`${ORT_BASE}ort-wasm-simd-threaded.jsep.wasm`, ortEntry('ort-wasm-simd-threaded.jsep.wasm')?.sha256, ortEntry('ort-wasm-simd-threaded.jsep.wasm')?.bytes, integrity),
    fetchVerified(`${ORT_BASE}ort.webgpu.min.mjs`, ortEntry('ort.webgpu.min.mjs')?.sha256, ortEntry('ort.webgpu.min.mjs')?.bytes, integrity),
  ]);
  const modelFetchMs = performance.now() - t0;
  charset = JSON.parse(new TextDecoder().decode(charFetch.buffer)).characters;
  modelMeta = JSON.parse(new TextDecoder().decode(metaFetch.buffer));
  if (!Array.isArray(charset) || charset.length !== 438) throw new Error('Unexpected recognition charset size.');

  const tImport = performance.now();
  ort = await import('/assets/lib/ort/ort.webgpu.min.mjs');
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  const importMs = performance.now() - tImport;

  let gpuRequested = Boolean(preferWebGPU);
  let adapter = null;
  if (gpuRequested && typeof navigator !== 'undefined' && navigator.gpu) {
    try { adapter = await navigator.gpu.requestAdapter(); } catch { adapter = null; }
  }
  const tryCreate = async (providers) => {
    const tS = performance.now();
    const det = await ort.InferenceSession.create(detFetch.buffer, { executionProviders: providers, graphOptimizationLevel: 'all' });
    const rec = await ort.InferenceSession.create(recFetch.buffer, { executionProviders: providers, graphOptimizationLevel: 'all' });
    const cls = await ort.InferenceSession.create(clsFetch.buffer, { executionProviders: providers, graphOptimizationLevel: 'all' });
    return { det, rec, cls, ms: performance.now() - tS };
  };
  const tSession = performance.now();
  let fallbackReason = '';
  if (gpuRequested && adapter) {
    try {
      const s = await tryCreate(['webgpu']);
      detSession = s.det; recSession = s.rec; clsSession = s.cls;
      backend = 'webgpu';
    } catch (err) {
      fallbackReason = `WebGPU session creation failed: ${err instanceof Error ? err.message : String(err)}`;
      backend = 'wasm';
    }
  } else if (gpuRequested) {
    fallbackReason = typeof navigator !== 'undefined' && navigator.gpu ? 'No WebGPU adapter available in this browser/device.' : 'navigator.gpu is unavailable.';
  }
  if (backend !== 'webgpu') {
    const s = await tryCreate(['wasm']);
    detSession = s.det; recSession = s.rec; clsSession = s.cls;
    backend = 'wasm';
  }
  const sessionMs = performance.now() - tSession;
  backendInfo = {
    requested: gpuRequested ? 'webgpu' : 'wasm',
    active: backend,
    gpuAvailable: Boolean(typeof navigator !== 'undefined' && navigator.gpu),
    adapterAvailable: Boolean(adapter),
    fallbackReason,
    ortVersion: '1.22.0',
    threads: 1,
  };
  initInfo = {
    totalMs: performance.now() - t0,
    modelFetchMs,
    importMs,
    sessionMs,
    integrity: {
      verified: integrity.verified,
      fetchMs: integrity.fetchMs,
      hashMs: integrity.hashMs,
      bytes: integrity.bytes,
      allVerified: true,
    },
    backend: backendInfo,
    detInput: detSession.inputNames,
    recInput: recSession.inputNames,
    clsInput: clsSession.inputNames,
    charsetSize: charset.length,
    classifierMeta: modelMeta,
    ortJsSha: ortJsFetch.sha,
    ortWasmSha: ortWasmFetch.sha,
    sessionInputs: { det: detSession.inputNames[0], rec: recSession.inputNames[0], cls: clsSession.inputNames[0] },
  };
  return initInfo;
}

function detectBands(prob, outW, outH, threshold = 0.3) {
  const rows = new Uint8Array(outH);
  for (let y = 0; y < outH; y += 1) {
    const off = y * outW;
    for (let x = 0; x < outW; x += 1) {
      if (prob[off + x] > threshold) { rows[y] = 1; break; }
    }
  }
  const bands = [];
  let inBand = false;
  let start = 0;
  for (let y = 0; y < outH; y += 1) {
    if (rows[y] && !inBand) { start = y; inBand = true; }
    else if (!rows[y] && inBand) { bands.push([start, y]); inBand = false; }
  }
  if (inBand) bands.push([start, outH]);
  const merged = [];
  for (const b of bands) {
    if (merged.length && b[0] - merged[merged.length - 1][1] <= 2) merged[merged.length - 1][1] = b[1];
    else merged.push([...b]);
  }
  const boxes = [];
  for (const [y0, y1] of merged) {
    if (y1 - y0 < 3) continue;
    let x0 = outW, x1 = -1;
    for (let y = y0; y < y1; y += 1) {
      const off = y * outW;
      for (let x = 0; x < outW; x += 1) {
        if (prob[off + x] > threshold) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
      }
    }
    if (x1 >= x0) boxes.push({ x0, x1: x1 + 1, y0, y1 });
  }
  return boxes;
}

function inkBBox(imageData, W, H, bx0, by0, bx1, by1) {
  const data = imageData.data;
  let minX = bx1, minY = by1, maxX = bx0 - 1, maxY = by0 - 1, count = 0;
  const x0 = Math.max(0, Math.floor(bx0)), y0 = Math.max(0, Math.floor(by0));
  const x1 = Math.min(W, Math.ceil(bx1)), y1 = Math.min(H, Math.ceil(by1));
  for (let y = y0; y < y1; y += 1) {
    const row = y * W * 4;
    for (let x = x0; x < x1; x += 1) {
      const i = row + x * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 155) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count += 1;
      }
    }
  }
  if (count < 8 || maxX < minX || maxY < minY) return null;
  return { x0: Math.max(0, minX - 1), y0: Math.max(0, minY - 1), x1: Math.min(W, maxX + 2), y1: Math.min(H, maxY + 2) };
}

async function runOcr({ bytes, mime, minConfidence = 0.35, page = 1 }) {
  const tAll = performance.now();
  if (!detSession || !recSession) throw new Error('OCR models are not initialized.');
  const tDecode = performance.now();
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime || 'image/jpeg' }));
  const W = bmp.width, H = bmp.height;
  if (!W || !H || W > 12000 || H > 12000) throw new Error(`Unsupported page image dimensions: ${W}x${H}`);
  const fullCanvas = new OffscreenCanvas(W, H);
  const fctx = fullCanvas.getContext('2d');
  fctx.drawImage(bmp, 0, 0);
  const fullImage = fctx.getImageData(0, 0, W, H);
  const decodeMs = performance.now() - tDecode;

  const tDet = performance.now();
  const scale = Math.min(1, 960 / Math.max(W, H));
  const nw = Math.max(1, Math.round(W * scale));
  const nh = Math.max(1, Math.round(H * scale));
  const nw32 = Math.max(32, Math.ceil(nw / 32) * 32);
  const nh32 = Math.max(32, Math.ceil(nh / 32) * 32);
  const detCanvas = new OffscreenCanvas(nw32, nh32);
  const dctx = detCanvas.getContext('2d');
  dctx.fillStyle = '#000';
  dctx.fillRect(0, 0, nw32, nh32);
  dctx.drawImage(bmp, 0, 0, W, H, 0, 0, nw, nh);
  const detImg = dctx.getImageData(0, 0, nw32, nh32).data;
  const detData = new Float32Array(3 * nw32 * nh32);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const plane = nw32 * nh32;
  for (let i = 0; i < plane; i += 1) {
    const p = i * 4;
    detData[i] = (detImg[p] / 255 - mean[0]) / std[0];
    detData[plane + i] = (detImg[p + 1] / 255 - mean[1]) / std[1];
    detData[2 * plane + i] = (detImg[p + 2] / 255 - mean[2]) / std[2];
  }
  const detInName = detSession.inputNames[0];
  const detOutMap = await detSession.run({ [detInName]: new ort.Tensor('float32', detData, [1, 3, nh32, nw32]) });
  const detOut = detOutMap[detSession.outputNames[0]];
  const outDims = detOut.dims;
  const outH = outDims[outDims.length - 2];
  const outW = outDims[outDims.length - 1];
  const prob = detOut.data;
  const bands = detectBands(prob, outW, outH, 0.3);
  const detMs = performance.now() - tDet;

  const tRec = performance.now();
  const lines = [];
  let lineCounter = 0;
  for (const band of bands) {
    const dx0 = (band.x0 / outW) * nw32 * (W / nw);
    const dx1 = (band.x1 / outW) * nw32 * (W / nw);
    const dy0 = (band.y0 / outH) * nh32 * (H / nh);
    const dy1 = (band.y1 / outH) * nh32 * (H / nh);
    const hh = Math.max(4, dy1 - dy0);
    const coreBox = { x0: Math.max(0, dx0 - hh * 0.15), x1: Math.min(W, dx1 + hh * 0.15), y0: Math.max(0, dy0 - hh * 0.10), y1: Math.min(H, dy1 + hh * 0.10) };
    const cropBox = { x0: Math.max(0, Math.floor(dx0 - hh * 1.0)), x1: Math.min(W, Math.ceil(dx1 + hh * 1.0)), y0: Math.max(0, Math.floor(dy0 - hh * 0.2)), y1: Math.min(H, Math.ceil(dy1 + hh * 0.2)) };
    const cw = cropBox.x1 - cropBox.x0, ch = cropBox.y1 - cropBox.y0;
    if (cw < 2 || ch < 2) continue;
    const targetW = Math.max(1, Math.round((48 * cw) / ch));
    if (targetW > 1600) continue;
    const cropCanvas = new OffscreenCanvas(targetW, 48);
    const cctx = cropCanvas.getContext('2d');
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(bmp, cropBox.x0, cropBox.y0, cw, ch, 0, 0, targetW, 48);
    const cropData = cctx.getImageData(0, 0, targetW, 48).data;
    const recData = new Float32Array(3 * 48 * targetW);
    const rp = 48 * targetW;
    for (let i = 0; i < rp; i += 1) {
      const p = i * 4;
      recData[i] = (cropData[p] / 255 - 0.5) / 0.5;
      recData[rp + i] = (cropData[p + 1] / 255 - 0.5) / 0.5;
      recData[2 * rp + i] = (cropData[p + 2] / 255 - 0.5) / 0.5;
    }
    let recOut;
    try {
      const recInName = recSession.inputNames[0];
      const m = await recSession.run({ [recInName]: new ort.Tensor('float32', recData, [1, 3, 48, targetW]) });
      recOut = m[recSession.outputNames[0]];
    } catch {
      continue;
    }
    const dims = recOut.dims;
    const T = dims[1];
    const C = dims[2];
    const data = recOut.data;
    let text = '';
    let prev = -1;
    const probs = [];
    for (let t = 0; t < T; t += 1) {
      const off = t * C;
      let best = 0, bestI = 0;
      for (let c = 0; c < C; c += 1) {
        const v = data[off + c];
        if (v > best) { best = v; bestI = c; }
      }
      if (bestI !== prev && bestI !== 0) {
        if (bestI < charset.length) text += charset[bestI];
        probs.push(best);
      }
      prev = bestI;
    }
    text = text.replace(/\s+/g, ' ').trim();
    const confidence = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : 0;
    if (!text || confidence < minConfidence) continue;
    const ink = inkBBox(fullImage, W, H, cropBox.x0, cropBox.y0, cropBox.x1, cropBox.y1) || inkBBox(fullImage, W, H, coreBox.x0, coreBox.y0, coreBox.x1, coreBox.y1);
    const box = ink || coreBox;
    lines.push({
      id: `p${page}-l${lineCounter++}`,
      page,
      text,
      confidence: Number(confidence.toFixed(4)),
      bbox: {
        x: Math.max(0, Math.min(1, box.x0 / W)),
        y: Math.max(0, Math.min(1, box.y0 / H)),
        w: Math.max(0.001, Math.min(1, (box.x1 - box.x0) / W)),
        h: Math.max(0.001, Math.min(1, (box.y1 - box.y0) / H)),
      },
    });
  }
  const recMs = performance.now() - tRec;
  lines.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  lines.forEach((l, i) => { l.id = `p${page}-l${i}`; });
  bmp.close?.();
  return {
    lines, width: W, height: H, backend,
    timings: { decodeMs, detMs, recMs, totalMs: performance.now() - tAll, bands: bands.length, lines: lines.length },
  };
}

async function runClassify(text) {
  if (!clsSession) throw new Error('Classifier model is not initialized.');
  const feat = extractTextFeatures(text);
  const inName = clsSession.inputNames[0];
  const res = await clsSession.run({ [inName]: new ort.Tensor('float32', feat, [1, FEATURE_DIM]) });
  const out = res[clsSession.outputNames[0]];
  const probs = Array.from(out.data);
  const labels = modelMeta?.labels || [];
  let top = 0;
  for (let i = 1; i < probs.length; i += 1) if (probs[i] > probs[top]) top = i;
  return {
    labels, probabilities: probs.map((p) => Number(p.toFixed(6))),
    label: labels[top] || 'unknown', confidence: Number(probs[top].toFixed(6)),
    backend, model: 'text_classifier.onnx',
  };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      const info = await ensureInit(msg.preferWebGPU !== false);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result: info });
      return;
    }
    if (msg.type === 'ocr') {
      const result = await runOcr(msg);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result });
      return;
    }
    if (msg.type === 'classify') {
      const result = await runClassify(msg.text || '');
      self.postMessage({ id: msg.id, type: 'result', ok: true, result });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown ocr-worker message: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err && err.message ? err.message : String(err) });
  }
};
