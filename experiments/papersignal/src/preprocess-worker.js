/**
 * WT-006 Paper Signal — isolated image/scan preprocessing and redaction
 * rasterization worker (OffscreenCanvas). Never loads models; never network.
 */
import { stripJpegMetadata, stripPngMetadata } from './pdf-writer.js';

function rotateDims(w, h, rotationCw) {
  const r = ((rotationCw % 360) + 360) % 360;
  return r === 90 || r === 270 ? { w: h, h: w } : { w, h };
}

function drawRotated(ctx, source, outW, outH, rotationCw, srcW, srcH) {
  const r = ((rotationCw % 360) + 360) % 360;
  ctx.save();
  if (r === 90) { ctx.translate(outW, 0); ctx.rotate(Math.PI / 2); }
  else if (r === 180) { ctx.translate(outW, outH); ctx.rotate(Math.PI); }
  else if (r === 270) { ctx.translate(0, outH); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, srcW, srcH);
  ctx.restore();
}

function enhancePixels(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const hist = new Uint32Array(256);
  const lum = new Uint8Array(w * h);
  let n = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      lum[n++] = l; hist[l] += 1;
    }
  }
  let total = n;
  let acc = 0;
  let lo = 0, hi = 255;
  for (let i = 0; i < 256; i += 1) { acc += hist[i]; if (acc >= total * 0.02) { lo = i; break; } }
  acc = 0;
  for (let i = 0; i < 256; i += 1) { acc += hist[i]; if (acc >= total * 0.98) { hi = i; break; } }
  if (hi - lo < 24) { lo = 0; hi = 255; }
  const span = Math.max(1, hi - lo);
  for (let p = 0; p < n; p += 1) {
    let v = Math.round(((lum[p] - lo) * 255) / span);
    if (v < 0) v = 0; else if (v > 255) v = 255;
    const i = p * 4;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

async function encodeCanvas(canvas, type, quality) {
  const blob = await canvas.convertToBlob({ type, quality });
  return new Uint8Array(await blob.arrayBuffer());
}

async function preprocess(msg) {
  const t0 = performance.now();
  const tDecode = performance.now();
  const bmp = await createImageBitmap(new Blob([msg.bytes], { type: msg.mime || 'image/jpeg' }));
  const sw = bmp.width, sh = bmp.height;
  if (!sw || !sh || sw > 12000 || sh > 12000) throw new Error(`Unsupported image dimensions: ${sw}x${sh}`);
  const decodeMs = performance.now() - tDecode;
  const rotationCw = ((Number(msg.rotationCw) || 0) % 360 + 360) % 360;
  const { w, h } = rotateDims(sw, sh, rotationCw);
  // Preview (rotated, original color, flattened on white).
  const previewCanvas = new OffscreenCanvas(w, h);
  const pctx = previewCanvas.getContext('2d');
  pctx.fillStyle = '#ffffff';
  pctx.fillRect(0, 0, w, h);
  pctx.imageSmoothingQuality = 'high';
  drawRotated(pctx, bmp, w, h, rotationCw, sw, sh);
  const previewBytes = await encodeCanvas(previewCanvas, 'image/jpeg', 0.88);
  // OCR cleanup (rotated + optional grayscale contrast stretch).
  // `auto` only applies contrast stretching when the scan has a compressed
  // luminance range; clean high-contrast scans are passed through unchanged.
  const cleanup = msg.cleanup || 'auto';
  let ocrBytes;
  let cleanupApplied = false;
  let ocrMime = msg.mime || 'image/png';
  if (cleanup === 'none') {
    ocrBytes = previewBytes;
    ocrMime = 'image/jpeg';
    cleanupApplied = false;
  } else {
    let shouldEnhance = cleanup === 'enhance';
    if (cleanup === 'auto') {
      const sample = pctx.getImageData(0, 0, w, h).data;
      const hist = new Uint32Array(256);
      let n = 0;
      for (let i = 0; i < sample.length; i += 16) {
        const lum = Math.round(0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2]);
        hist[lum] += 1;
        n += 1;
      }
      let acc = 0, lo = 0, hi = 255;
      for (let i = 0; i < 256; i += 1) { acc += hist[i]; if (acc >= n * 0.02) { lo = i; break; } }
      acc = 0;
      for (let i = 0; i < 256; i += 1) { acc += hist[i]; if (acc >= n * 0.98) { hi = i; break; } }
      shouldEnhance = hi - lo < 140;
    }
    if (!shouldEnhance) {
      if (rotationCw === 0) {
        // Preserve the original encoded pixels for OCR (no preview JPEG recompression).
        ocrBytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
        cleanupApplied = false;
      } else {
        const ocrCanvas = new OffscreenCanvas(w, h);
        const octx = ocrCanvas.getContext('2d');
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, w, h);
        drawRotated(octx, bmp, w, h, rotationCw, sw, sh);
        ocrBytes = await encodeCanvas(ocrCanvas, 'image/png');
        cleanupApplied = false;
      }
    } else {
      const ocrCanvas = new OffscreenCanvas(w, h);
      const octx = ocrCanvas.getContext('2d', { willReadFrequently: true });
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, w, h);
      drawRotated(octx, bmp, w, h, rotationCw, sw, sh);
      enhancePixels(octx, w, h);
      ocrBytes = await encodeCanvas(ocrCanvas, 'image/png');
      cleanupApplied = true;
    }
  }
  bmp.close?.();
  if (cleanup !== 'none') ocrMime = cleanupApplied || rotationCw !== 0 ? 'image/png' : ocrMime;
  return {
    previewBytes, previewMime: 'image/jpeg', ocrBytes, ocrMime,
    width: w, height: h, rotationCw, cleanup, cleanupApplied, timings: { decodeMs, totalMs: performance.now() - t0 },
  };
}

async function flattenPages(msg) {
  const t0 = performance.now();
  const out = [];
  for (const page of msg.pages || []) {
    const bmp = await createImageBitmap(new Blob([page.bytes], { type: page.mime || 'image/jpeg' }));
    const w = bmp.width, h = bmp.height;
    if (!w || !h || w > 12000 || h > 12000) throw new Error(`Unsupported page dimensions: ${w}x${h}`);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    for (const box of page.boxes || []) {
      const x = Math.max(0, Math.floor(box.x * w));
      const y = Math.max(0, Math.floor(box.y * h));
      const bw = Math.max(1, Math.ceil(box.w * w));
      const bh = Math.max(1, Math.ceil(box.h * h));
      ctx.fillStyle = '#000000';
      ctx.fillRect(x, y, bw, bh);
    }
    let jpegBytes = await encodeCanvas(canvas, 'image/jpeg', 0.9);
    jpegBytes = stripJpegMetadata(jpegBytes);
    let pngBytes = await encodeCanvas(canvas, 'image/png');
    pngBytes = stripPngMetadata(pngBytes);
    out.push({ jpegBytes, pngBytes, width: w, height: h });
  }
  return { pages: out, totalMs: performance.now() - t0 };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'preprocess') {
      const r = await preprocess(msg);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result: r }, [r.previewBytes.buffer, r.ocrBytes.buffer]);
      return;
    }
    if (msg.type === 'flatten-pages') {
      const r = await flattenPages(msg);
      const transfer = [];
      for (const p of r.pages) transfer.push(p.jpegBytes.buffer, p.pngBytes.buffer);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result: r }, transfer);
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown preprocess message: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err && err.message ? err.message : String(err) });
  }
};
