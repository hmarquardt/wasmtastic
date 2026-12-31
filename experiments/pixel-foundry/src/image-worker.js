/**
 * Pixel Foundry isolated image-processing Worker.
 * Native browser APIs decode/encode/geometry; Photon (Rust/WASM) performs
 * brightness, contrast, saturation and sharpening pixel filters.
 */
import init, * as photon from '/assets/lib/photon/photon_rs.js';
import {
  MAX_FILE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  getEffectiveFormat,
} from './recipe.js';
import {
  listMetadataKinds,
  parseImageInfo,
  stripJpegMetadata,
  stripMetadataBytes,
} from './image-info.js';

let photonInit = null;
let coldInitMs = null;

async function ensurePhoton() {
  if (!photonInit) {
    const t0 = performance.now();
    photonInit = init({ module_or_path: '/assets/lib/photon/photon_rs_bg.wasm' }).then(() => {
      coldInitMs = performance.now() - t0;
      return coldInitMs;
    });
  }
  return photonInit;
}

function makeCanvas(width, height) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

function parseAspect(ratio) {
  if (ratio === '1:1') return 1;
  if (ratio === '4:5') return 4 / 5;
  if (ratio === '3:2') return 3 / 2;
  if (ratio === '16:9') return 16 / 9;
  return null;
}

function anchorOffsets(anchor, freeX, freeY) {
  let x = freeX / 2;
  let y = freeY / 2;
  if (anchor === 'top') { x = freeX / 2; y = 0; }
  else if (anchor === 'bottom') { x = freeX / 2; y = freeY; }
  else if (anchor === 'left') { x = 0; y = freeY / 2; }
  else if (anchor === 'right') { x = freeX; y = freeY / 2; }
  else if (anchor === 'top-left') { x = 0; y = 0; }
  else if (anchor === 'top-right') { x = freeX; y = 0; }
  else if (anchor === 'bottom-left') { x = 0; y = freeY; }
  else if (anchor === 'bottom-right') { x = freeX; y = freeY; }
  return { x, y };
}

function applyOrientationTransform(source, orientation) {
  const w = source.width;
  const h = source.height;
  const swap = orientation >= 5 && orientation <= 8;
  const outW = swap ? h : w;
  const outH = swap ? w : h;
  const { canvas, ctx } = makeCanvas(outW, outH);
  ctx.save();
  switch (orientation) {
    case 2: ctx.translate(w, 0); ctx.scale(-1, 1); break;
    case 3: ctx.translate(w, h); ctx.rotate(Math.PI); break;
    case 4: ctx.translate(0, h); ctx.scale(1, -1); break;
    case 5: ctx.rotate(Math.PI / 2); ctx.scale(1, -1); break;
    case 6: ctx.translate(outW, 0); ctx.rotate(Math.PI / 2); break;
    case 7: ctx.translate(outW, outH); ctx.rotate(-Math.PI / 2); ctx.scale(-1, 1); break;
    case 8: ctx.translate(0, outH); ctx.rotate(-Math.PI / 2); break;
    default: break;
  }
  ctx.drawImage(source, 0, 0);
  ctx.restore();
  return canvas;
}

function rotateCanvas(source, degrees, flipH, flipV) {
  const w = source.width;
  const h = source.height;
  const deg = ((Number(degrees) % 360) + 360) % 360;
  const swap = deg === 90 || deg === 270;
  const outW = swap ? h : w;
  const outH = swap ? w : h;
  const { canvas, ctx } = makeCanvas(outW, outH);
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(source, -w / 2, -h / 2);
  ctx.restore();
  return canvas;
}

function cropCanvas(source, params) {
  const w = source.width;
  const h = source.height;
  let cropW;
  let cropH;
  const ratio = parseAspect(params.aspectRatio);
  if (ratio) {
    const sourceRatio = w / h;
    if (sourceRatio > ratio) {
      cropH = h;
      cropW = Math.max(1, Math.round(h * ratio));
    } else {
      cropW = w;
      cropH = Math.max(1, Math.round(w / ratio));
    }
  } else {
    cropW = Math.min(w, Math.max(1, Math.round(params.width)));
    cropH = Math.min(h, Math.max(1, Math.round(params.height)));
  }
  const offset = anchorOffsets(params.anchor, w - cropW, h - cropH);
  const { canvas, ctx } = makeCanvas(cropW, cropH);
  ctx.drawImage(source, Math.round(offset.x), Math.round(offset.y), cropW, cropH, 0, 0, cropW, cropH);
  return canvas;
}

function resizeCanvas(source, params) {
  const w = source.width;
  const h = source.height;
  let targetW;
  let targetH;
  if (params.preserveAspect) {
    let scale = Math.min(params.width / w, params.height / h);
    if (params.maxOnly) scale = Math.min(scale, 1);
    targetW = Math.max(1, Math.round(w * scale));
    targetH = Math.max(1, Math.round(h * scale));
  } else {
    targetW = Math.round(params.width);
    targetH = Math.round(params.height);
  }
  const { canvas, ctx } = makeCanvas(targetW, targetH);
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas;
}

function fitCanvas(source, params) {
  const tw = Math.round(params.width);
  const th = Math.round(params.height);
  const { canvas, ctx } = makeCanvas(tw, th);
  ctx.fillStyle = params.background;
  ctx.fillRect(0, 0, tw, th);
  const w = source.width;
  const h = source.height;
  if (params.mode === 'cover') {
    const scale = Math.max(tw / w, th / h);
    const sw = Math.min(w, tw / scale);
    const sh = Math.min(h, th / scale);
    const sx = (w - sw) / 2;
    const sy = (h - sh) / 2;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, tw, th);
  } else {
    const scale = Math.min(tw / w, th / h);
    const dw = Math.max(1, Math.round(w * scale));
    const dh = Math.max(1, Math.round(h * scale));
    const dx = Math.round((tw - dw) / 2);
    const dy = Math.round((th - dh) / 2);
    ctx.drawImage(source, dx, dy, dw, dh);
  }
  return canvas;
}

function padCanvas(source, amount, color) {
  const a = Math.round(amount);
  const { canvas, ctx } = makeCanvas(source.width + a * 2, source.height + a * 2);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, a, a);
  return canvas;
}

function applyPhotonOp(canvas, op) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imageData = ctx.getImageData(0, 0, w, h);
  const pimg = new photon.PhotonImage(new Uint8Array(imageData.data.buffer), w, h);
  try {
    if (op.type === 'brightness') photon.adjust_brightness(pimg, Math.round(op.params.value * 2.55));
    else if (op.type === 'contrast') photon.adjust_contrast(pimg, op.params.value * 2.55);
    else if (op.type === 'saturation') {
      const level = Math.min(1, Math.abs(op.params.value) / 100);
      if (op.params.value >= 0) photon.saturate_hsl(pimg, level);
      else photon.desaturate_hsl(pimg, level);
    } else if (op.type === 'sharpen') {
      const passes = Math.min(3, Math.max(1, Math.ceil(op.params.amount / 34)));
      for (let i = 0; i < passes; i += 1) photon.sharpen(pimg);
    }
    const raw = pimg.get_raw_pixels();
    ctx.putImageData(new ImageData(new Uint8ClampedArray(raw), w, h), 0, 0);
  } finally {
    pimg.free();
  }
}

function drawTextWatermark(canvas, params) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const fontSize = Math.round(params.fontSize);
  ctx.save();
  ctx.globalAlpha = params.opacity;
  ctx.fillStyle = params.color;
  ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
  ctx.textBaseline = 'alphabetic';
  const metrics = ctx.measureText(params.text);
  const tw = metrics.width;
  const th = fontSize;
  const m = Math.round(params.margin);
  const pos = params.position;
  let x = Math.round((canvas.width - tw) / 2);
  let y = Math.round((canvas.height + th) / 2);
  if (pos.includes('left')) x = m;
  if (pos.includes('right')) x = canvas.width - tw - m;
  if (pos.includes('top')) y = m + th;
  if (pos.includes('bottom')) y = canvas.height - m;
  if (pos === 'center') { x = Math.round((canvas.width - tw) / 2); y = Math.round((canvas.height + th) / 2); }
  ctx.fillText(params.text, x, y);
  ctx.restore();
}

function dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const mimeMatch = /data:([^;]+);base64/.exec(head || '');
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function drawImageWatermark(canvas, params, cache) {
  if (!params.imageDataUrl) throw new Error('Image watermark is enabled but no watermark image is attached to the recipe.');
  let bmp = cache.get(params.imageDataUrl);
  if (!bmp) {
    const blob = dataUrlToBlob(params.imageDataUrl);
    bmp = await createImageBitmap(blob);
    cache.set(params.imageDataUrl, bmp);
  }
  const targetW = Math.max(1, Math.round((canvas.width * params.widthPercent) / 100));
  const targetH = Math.max(1, Math.round((bmp.height * targetW) / bmp.width));
  const m = Math.round(params.margin);
  const pos = params.position;
  let x = Math.round((canvas.width - targetW) / 2);
  let y = Math.round((canvas.height - targetH) / 2);
  if (pos.includes('left')) x = m;
  if (pos.includes('right')) x = canvas.width - targetW - m;
  if (pos.includes('top')) y = m;
  if (pos.includes('bottom')) y = canvas.height - targetH - m;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.save();
  ctx.globalAlpha = params.opacity;
  ctx.drawImage(bmp, x, y, targetW, targetH);
  ctx.restore();
}

async function processImage({ bytes, recipe, name }) {
  const totalStart = performance.now();
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error(`File exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MiB limit.`);
  const info = parseImageInfo(bytes);
  if (info.width > MAX_IMAGE_DIMENSION || info.height > MAX_IMAGE_DIMENSION || info.width * info.height > MAX_IMAGE_PIXELS) {
    throw new Error(`Image dimensions ${info.width}×${info.height} exceed safe limits (max ${MAX_IMAGE_DIMENSION}px side / ${MAX_IMAGE_PIXELS / 1e6}MP).`);
  }
  const ops = recipe.operations.filter((o) => o.enabled);
  const exifEnabled = ops.some((o) => o.type === 'exifOrientation');

  const decodeStart = performance.now();
  let decodeBytes = bytes;
  if (!exifEnabled && info.format === 'jpeg' && info.orientation !== 1) {
    decodeBytes = stripJpegMetadata(bytes);
  }
  const blob = new Blob([decodeBytes], { type: info.mime });
  let bmp;
  try {
    bmp = await createImageBitmap(blob);
  } catch (err) {
    throw new Error(`Image decode failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  let current;
  if (exifEnabled && info.orientation >= 5 && info.orientation <= 8 && info.width !== info.height &&
      bmp.width === info.width && bmp.height === info.height) {
    current = applyOrientationTransform(bmp, info.orientation);
  } else {
    const c = makeCanvas(bmp.width, bmp.height);
    c.ctx.drawImage(bmp, 0, 0);
    current = c.canvas;
  }
  bmp.close?.();
  const decodeMs = performance.now() - decodeStart;
  let nativeMs = 0;
  let photonMs = 0;
  let nativeOps = 0;
  let photonOps = 0;
  const watermarkCache = new Map();

  for (const op of ops) {
    if (op.type === 'exifOrientation' || op.type === 'format' || op.type === 'metadata') continue;
    if (['brightness', 'contrast', 'saturation', 'sharpen'].includes(op.type)) {
      const t = performance.now();
      applyPhotonOp(current, op);
      photonMs += performance.now() - t;
      photonOps += 1;
      continue;
    }
    const t = performance.now();
    if (op.type === 'rotate') current = rotateCanvas(current, op.params.degrees, op.params.flipH, op.params.flipV);
    else if (op.type === 'crop') current = cropCanvas(current, op.params);
    else if (op.type === 'resize') current = resizeCanvas(current, op.params);
    else if (op.type === 'canvas') current = fitCanvas(current, op.params);
    else if (op.type === 'pad') current = padCanvas(current, op.params.amount, op.params.color);
    else if (op.type === 'watermarkText') drawTextWatermark(current, op.params);
    else if (op.type === 'watermarkImage') await drawImageWatermark(current, op.params, watermarkCache);
    nativeMs += performance.now() - t;
    nativeOps += 1;
  }

  const encodeStart = performance.now();
  const fmt = getEffectiveFormat(recipe, info.mime);
  let encodeCanvas = current;
  if (fmt.mime === 'image/jpeg') {
    const flattened = makeCanvas(current.width, current.height);
    flattened.ctx.fillStyle = fmt.background;
    flattened.ctx.fillRect(0, 0, current.width, current.height);
    flattened.ctx.drawImage(current, 0, 0);
    encodeCanvas = flattened.canvas;
  }
  let outBlob;
  try {
    outBlob = await encodeCanvas.convertToBlob({ type: fmt.mime, quality: fmt.quality / 100 });
  } catch (err) {
    throw new Error(`Output encoding failed for ${fmt.mime}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let outBytes = new Uint8Array(await outBlob.arrayBuffer());
  outBytes = stripMetadataBytes(outBytes, fmt.mime);
  const remainingMeta = listMetadataKinds(outBytes);
  const encodeMs = performance.now() - encodeStart;

  return {
    ok: true,
    outputBytes: outBytes,
    mime: fmt.mime,
    width: encodeCanvas.width,
    height: encodeCanvas.height,
    original: {
      width: info.width,
      height: info.height,
      format: info.format,
      mime: info.mime,
      bytes: bytes.byteLength,
      orientation: info.orientation,
      hasAlpha: info.hasAlpha,
      metadataKinds: info.metadataKinds,
    },
    output: {
      bytes: outBytes.byteLength,
      format: fmt.format === 'original' ? info.format : fmt.format,
      mime: fmt.mime,
      width: encodeCanvas.width,
      height: encodeCanvas.height,
      quality: fmt.quality,
      metadataKinds: remainingMeta,
    },
    timings: {
      decodeMs,
      nativeMs,
      photonMs,
      encodeMs,
      totalMs: performance.now() - totalStart,
      nativeOps,
      photonOps,
    },
    initMs: coldInitMs,
  };
}

async function benchmark({ bytes, mime }) {
  const start = performance.now();
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const base = makeCanvas(bmp.width, bmp.height);
  base.ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const sourceData = base.ctx.getImageData(0, 0, base.canvas.width, base.canvas.height);
  const iterations = 3;

  const photonTone = [];
  for (let i = 0; i < iterations; i += 1) {
    const t = performance.now();
    const pimg = new photon.PhotonImage(new Uint8Array(new Uint8Array(sourceData.data).buffer), sourceData.width, sourceData.height);
    photon.adjust_brightness(pimg, 31);
    photon.adjust_contrast(pimg, 25);
    photon.saturate_hsl(pimg, 0.15);
    const raw = pimg.get_raw_pixels();
    pimg.free();
    void raw.byteLength;
    photonTone.push(performance.now() - t);
  }

  const nativeTone = [];
  let nativeToneSupported = true;
  const target = makeCanvas(base.canvas.width, base.canvas.height);
  for (let i = 0; i < iterations; i += 1) {
    const t = performance.now();
    try {
      target.ctx.filter = 'brightness(1.12) contrast(1.10) saturate(1.15)';
      target.ctx.clearRect(0, 0, target.canvas.width, target.canvas.height);
      target.ctx.drawImage(base.canvas, 0, 0);
      target.ctx.filter = 'none';
      target.ctx.getImageData(0, 0, 1, 1);
      nativeTone.push(performance.now() - t);
    } catch {
      nativeToneSupported = false;
      break;
    }
  }

  const targetW = Math.max(1, Math.round(base.canvas.width / 2));
  const targetH = Math.max(1, Math.round(base.canvas.height / 2));
  const nativeResize = [];
  const resizeTarget = makeCanvas(targetW, targetH);
  for (let i = 0; i < iterations; i += 1) {
    const t = performance.now();
    resizeTarget.ctx.clearRect(0, 0, targetW, targetH);
    resizeTarget.ctx.drawImage(base.canvas, 0, 0, targetW, targetH);
    resizeTarget.ctx.getImageData(0, 0, 1, 1);
    nativeResize.push(performance.now() - t);
  }
  const photonResize = [];
  for (let i = 0; i < iterations; i += 1) {
    const t = performance.now();
    const pimg = new photon.PhotonImage(new Uint8Array(new Uint8Array(sourceData.data).buffer), sourceData.width, sourceData.height);
    const resized = photon.resize(pimg, targetW, targetH, photon.SamplingFilter.Lanczos3);
    const raw = resized.get_raw_pixels();
    pimg.free();
    resized.free();
    void raw.byteLength;
    photonResize.push(performance.now() - t);
  }
  const med = (arr) => {
    const a = [...arr].sort((x, y) => x - y);
    return a.length ? a[Math.floor(a.length / 2)] : null;
  };
  return {
    ok: true,
    width: base.canvas.width,
    height: base.canvas.height,
    iterations,
    photonToneMs: med(photonTone),
    nativeToneMs: nativeToneSupported ? med(nativeTone) : null,
    nativeToneSupported,
    photonResizeMs: med(photonResize),
    nativeResizeMs: med(nativeResize),
    target: { width: targetW, height: targetH },
    totalMs: performance.now() - start,
    note: 'Photon timings include JS↔WASM RGBA copy + wasm-bindgen wrapper overhead; native tone uses CanvasRenderingContext2D.filter; native resize uses drawImage with high-quality smoothing; Photon resize uses Lanczos3.',
  };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      const t = await ensurePhoton();
      self.postMessage({ id: msg.id, type: 'init-result', ok: true, initMs: t });
      return;
    }
    if (msg.type === 'process') {
      await ensurePhoton();
      const result = await processImage(msg);
      self.postMessage({ id: msg.id, type: 'process-result', ...result }, [result.outputBytes.buffer]);
      return;
    }
    if (msg.type === 'benchmark') {
      await ensurePhoton();
      const result = await benchmark(msg);
      self.postMessage({ id: msg.id, type: 'benchmark-result', ...result });
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown worker message type: ${msg.type}` });
  } catch (err) {
    self.postMessage({
      id: msg.id,
      type: 'error',
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
