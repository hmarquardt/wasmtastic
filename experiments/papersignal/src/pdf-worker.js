/**
 * WT-006 Paper Signal — isolated PDF ingestion worker.
 * Uses self-hosted pdf.js 4.10.38 inside a module worker (no DOM on main
 * thread). Extracts the native PDF text layer with line geometry and
 * rasterizes each page for scanned-document OCR or preview.
 */
import '/assets/lib/pdfjs/pdf.min.mjs';
import * as pdfjsWorker from '/assets/lib/pdfjs/pdf.worker.min.mjs';

globalThis.pdfjsWorker = pdfjsWorker;
const pdfjsLib = globalThis.pdfjsLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = '/assets/lib/pdfjs/pdf.worker.min.mjs';

class WorkerStandardFontDataFactory {
  constructor({ baseUrl = null } = {}) { this.baseUrl = baseUrl; }
  async fetch({ filename } = {}) {
    if (!this.baseUrl || !filename) throw new Error('Standard font data URL/filename missing.');
    const url = `${this.baseUrl}${filename}`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Unable to load font data at ${url}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

const MAX_PAGES = 12;
const RENDER_LIMIT = 2400;

function linesFromTextContent(content, viewport) {
  const items = [];
  for (const item of content.items || []) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str.replace(/\s+/g, ' ');
    if (!str.trim()) continue;
    const tr = pdfjsLib.Util.transform(viewport.transform, item.transform);
    // tr[4] = x device, tr[5] = baseline y device; scale 1 => top origin.
    const fontH = Math.max(4, Math.hypot(tr[2], tr[3]) || item.height || 10);
    const width = Math.max(1, (item.width || str.length * fontH * 0.5) * viewport.scale);
    const x = Math.max(0, tr[4]);
    const yTop = Math.max(0, tr[5] - fontH);
    items.push({
      str,
      x,
      y: yTop,
      w: Math.min(viewport.width - x, width),
      h: fontH,
      baseline: tr[5],
    });
  }
  if (!items.length) return { lines: [], text: '' };
  // Group items into visual lines: same baseline within half a font height.
  items.sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows = [];
  for (const it of items) {
    const tol = Math.max(3, it.h * 0.6);
    let row = rows.find((r) => Math.abs(r.baseline - it.baseline) <= tol);
    if (!row) { row = { baseline: it.baseline, items: [] }; rows.push(row); }
    row.items.push(it);
  }
  const lines = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let text = '';
    let lastEnd = null;
    for (const it of row.items) {
      if (lastEnd !== null && it.x - lastEnd > it.h * 0.35 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      text += it.str;
      lastEnd = it.x + it.w;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const minX = Math.min(...row.items.map((i) => i.x));
    const minY = Math.min(...row.items.map((i) => i.y));
    const maxX = Math.max(...row.items.map((i) => i.x + i.w));
    const maxY = Math.max(...row.items.map((i) => i.y + i.h));
    lines.push({
      text,
      confidence: 1.0,
      source: 'native_text',
      bbox: {
        x: Math.max(0, minX / viewport.width),
        y: Math.max(0, minY / viewport.height),
        w: Math.min(1, Math.max(0.001, (maxX - minX) / viewport.width)),
        h: Math.min(1, Math.max(0.001, (maxY - minY) / viewport.height)),
      },
    });
  }
  lines.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  const text = lines.map((l) => l.text).join('\n');
  return { lines, text };
}

async function ingestPdf({ bytes, maxPages = MAX_PAGES }) {
  const t0 = performance.now();
  const task = pdfjsLib.getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    useOffscreenCanvas: true,
    standardFontDataUrl: '/assets/lib/pdfjs/standard_fonts/',
    StandardFontDataFactory: WorkerStandardFontDataFactory,
  });
  const doc = await task.promise;
  const pageCount = Math.min(doc.numPages, maxPages);
  if (doc.numPages > MAX_PAGES) {
    await doc.destroy();
    throw new Error(`PDF has ${doc.numPages} pages; the local intake limit is ${MAX_PAGES} pages per document.`);
  }
  const pages = [];
  const tRender = performance.now();
  for (let n = 1; n <= pageCount; n += 1) {
    const page = await doc.getPage(n);
    const baseViewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent();
    const native = linesFromTextContent(textContent, baseViewport);
    const scale = Math.min(2, RENDER_LIMIT / Math.max(baseViewport.width, baseViewport.height));
    const viewport = page.getViewport({ scale });
    const w = Math.max(1, Math.round(viewport.width));
    const h = Math.max(1, Math.round(viewport.height));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    const imageBytes = new Uint8Array(await blob.arrayBuffer());
    const pageLines = native.lines.map((l, i) => ({ id: `p${n}-l${i}`, page: n, ...l }));
    pages.push({
      page: n,
      width: w,
      height: h,
      imageBytes,
      imageMime: 'image/jpeg',
      nativeLines: pageLines,
      nativeText: native.text,
      hasNativeText: native.text.replace(/\s+/g, '').length >= 12,
    });
    page.cleanup();
  }
  const info = doc.getMetadata().catch(() => ({ info: {} }));
  const meta = await info;
  await doc.destroy();
  return {
    pages,
    pageCount: doc.numPages ?? pageCount,
    encrypted: false,
    metadataTitle: meta?.info?.Title ? String(meta.info.Title).slice(0, 120) : null,
    timings: { totalMs: performance.now() - t0, renderMs: performance.now() - tRender, pages: pageCount },
  };
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'ingest') {
      const result = await ingestPdf(msg);
      const transfer = result.pages.map((p) => p.imageBytes.buffer);
      self.postMessage({ id: msg.id, type: 'result', ok: true, result }, transfer);
      return;
    }
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: `Unknown pdf-worker message: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id: msg.id, type: 'error', ok: false, error: err && err.message ? err.message : String(err) });
  }
};
