/**
 * Flow Foundry narrow Paper Signal (WT-006) adapter:
 * reuses the existing Paper Signal PDF.js worker, preprocessing worker, ONNX
 * OCR/model worker and pure recipe/extraction/classification modules. No UI or
 * Paper Signal application state is embedded; fields are produced with source
 * evidence and validation, and missing values are never invented.
 */
import { parseRecipe, defaultValueRecipe } from '../../../papersignal/src/recipe.js';
import { extractFields, classifyByRules, resolveClassification, validateExtraction } from '../../../papersignal/src/extract.js';
import { createWorkerSupervisor } from '/assets/lib/workbench-kit/index.js';
import { FlowRunError } from '../engine.js';

const PDF_WORKER_URL = '/experiments/papersignal/src/pdf-worker.js';
const PREPROCESS_WORKER_URL = '/experiments/papersignal/src/preprocess-worker.js';
const OCR_WORKER_URL = '/experiments/papersignal/src/ocr-worker.js';
const PDFJS_ASSET_BYTES = 2508789;

function initRecipe() {
  const parsed = parseRecipe(defaultValueRecipe());
  if (!parsed.ok) throw new Error(`Paper Signal default recipe invalid: ${parsed.errors.join(' ')}`);
  return parsed.recipe;
}

function nativeLinesForPage(page) {
  return (page.nativeLines || []).map((l, i) => ({
    id: l.id || `p${page.page}-l${i}`,
    page: page.page,
    text: l.text,
    confidence: typeof l.confidence === 'number' ? l.confidence : 1,
    bbox: l.bbox,
    source: 'native_text',
  }));
}

export async function runExtractDocuments(ctx) {
  const docs = ctx.inputs.documents;
  if (!Array.isArray(docs) || docs.length === 0) throw new FlowRunError('Paper Signal extraction received no documents.', 'INVALID_INPUT', ctx.node.id);
  if (docs.length > ctx.params.maxDocuments) {
    throw new FlowRunError(`Paper Signal extraction received ${docs.length} documents; parameter maxDocuments is ${ctx.params.maxDocuments}.`, 'INPUT_LIMIT', ctx.node.id);
  }
  const recipe = initRecipe();
  let pdfSup = null;
  let preSup = null;
  let ocrSup = null;
  let ocrInit = null;
  const supervisors = [];
  const onAbort = () => {
    for (const sup of supervisors) {
      try { sup.dispose(); } catch { /* ignore */ }
    }
  };
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();

  const getPdfSup = () => {
    if (!pdfSup) {
      pdfSup = createWorkerSupervisor({ url: PDF_WORKER_URL, workerOptions: { type: 'module' }, name: 'papersignal-pdf-adapter' });
      supervisors.push(pdfSup);
    }
    return pdfSup;
  };
  const getPreSup = () => {
    if (!preSup) {
      preSup = createWorkerSupervisor({ url: PREPROCESS_WORKER_URL, workerOptions: { type: 'module' }, name: 'papersignal-preprocess-adapter' });
      supervisors.push(preSup);
    }
    return preSup;
  };
  const getOcrSup = () => {
    if (!ocrSup) {
      ocrSup = createWorkerSupervisor({ url: OCR_WORKER_URL, workerOptions: { type: 'module' }, name: 'papersignal-ocr-adapter' });
      supervisors.push(ocrSup);
    }
    return ocrSup;
  };

  const ensureOcr = async () => {
    if (ocrInit) return ocrInit;
    const resp = await getOcrSup().request({ type: 'init', preferWebGPU: true }, { timeoutMs: 180000 });
    ocrInit = resp.result;
    return ocrInit;
  };

  const extracted = [];
  const perDoc = [];
  let pdfUsed = false;
  let ocrUsed = false;
  let totalIngestMs = 0;
  let totalPreprocessMs = 0;
  let totalOcrMs = 0;
  let totalClassifyMs = 0;

  try {
    for (let index = 0; index < docs.length; index += 1) {
      const doc = docs[index];
      if (ctx.signal?.aborted) throw new FlowRunError('Paper Signal extraction cancelled.', 'CANCELLED', ctx.node.id);
      if (!doc || !(doc.bytes instanceof Uint8Array)) throw new FlowRunError(`Document ${index + 1} has no bytes.`, 'INVALID_INPUT', ctx.node.id);
      if (doc.bytes.byteLength > 20 * 1024 * 1024) throw new FlowRunError(`Document ${doc.id || index + 1} exceeds 20 MiB limit.`, 'INPUT_LIMIT', ctx.node.id);
      const id = `doc-${index + 1}`;
      const origins = [];
      const isPdf = doc.mime === 'application/pdf';
      let kind = 'image';
      let timings = { ingestMs: 0, preprocessMs: 0, ocrMs: 0, classifyMs: 0 };
      try {
        if (isPdf) {
          pdfUsed = true;
          const t0 = performance.now();
          const resp = await getPdfSup().request({ type: 'ingest', bytes: doc.bytes, maxPages: 12 }, { timeoutMs: 45000 });
          timings.ingestMs = performance.now() - t0;
          const r = resp.result;
          const hasNative = r.pages.some((p) => p.hasNativeText);
          const allNative = r.pages.every((p) => p.hasNativeText);
          kind = allNative ? 'native_pdf' : hasNative ? 'mixed_pdf' : 'scanned_pdf';
          for (const p of r.pages) {
            if (p.hasNativeText) {
              origins.push({ page: p.page, lines: nativeLinesForPage(p), textSource: 'native_text' });
            } else {
              origins.push({ page: p.page, lines: null, textSource: null, ocrBytes: p.imageBytes, ocrMime: p.imageMime || 'image/jpeg' });
            }
          }
        } else if (/^image\/(png|jpeg|webp)$/.test(doc.mime)) {
          const t0 = performance.now();
          const resp = await getPreSup().request(
            { type: 'preprocess', bytes: doc.bytes, mime: doc.mime, rotationCw: 0, cleanup: ctx.params.cleanup },
            { timeoutMs: 30000 },
          );
          timings.preprocessMs = performance.now() - t0;
          const r = resp.result;
          origins.push({ page: 1, lines: null, textSource: null, ocrBytes: r.ocrBytes, ocrMime: r.ocrMime });
          kind = 'image';
        } else {
          throw new FlowRunError(`Unsupported document MIME type "${doc.mime}" for ${id}.`, 'UNSUPPORTED_DOCUMENT', ctx.node.id);
        }
        const needsOcr = origins.some((o) => !o.lines);
        let docModel = null;
        let backend = null;
        if (needsOcr) {
          ocrUsed = true;
          const init = await ensureOcr();
          backend = init.backend?.active || 'wasm';
          for (const origin of origins) {
            if (origin.lines) continue;
            const t0 = performance.now();
            const resp = await getOcrSup().request(
              { type: 'ocr', bytes: origin.ocrBytes, mime: origin.ocrMime, minConfidence: ctx.params.minConfidence, page: origin.page },
              { timeoutMs: 120000 },
            );
            timings.ocrMs += performance.now() - t0;
            const r = resp.result;
            origin.lines = r.lines.map((l) => ({ ...l, page: origin.page, source: 'ocr' }));
            origin.textSource = 'ocr';
            backend = r.backend || backend;
          }
        }
        const allLines = origins.flatMap((o) => o.lines || []).sort((a, b) => (a.page ?? 1) - (b.page ?? 1) || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
        const text = allLines.map((l) => l.text).join('\n');
        const rules = classifyByRules(text, recipe.classification);
        if (needsOcr) {
          const t0 = performance.now();
          const resp = await getOcrSup().request({ type: 'classify', text }, { timeoutMs: 30000 });
          docModel = resp.result;
          timings.classifyMs = performance.now() - t0;
        }
        const classification = resolveClassification({ model: docModel, rules, classification: recipe.classification });
        const fields = extractFields(allLines, recipe);
        for (const def of recipe.fields) {
          const f = fields[def.id];
          if (!f) continue;
          f.inputValue = f.status === 'conflict' ? '' : f.value ?? '';
          f.edited = false;
          f.approved = false;
          f.approvedValue = null;
        }
        const validation = validateExtraction(fields, recipe);
        const sources = Array.from(new Set(origins.map((o) => o.textSource).filter(Boolean)));
        const textSource = sources.length === 0 ? 'none' : sources.length === 1 ? sources[0] : 'mixed';
        const docOut = {
          id,
          name: doc.name || `${id}.${doc.format || 'bin'}`,
          kind,
          mime: doc.mime,
          format: doc.format || (isPdf ? 'pdf' : doc.mime.split('/').pop()),
          pageCount: origins.length,
          textSource,
          lineCount: allLines.length,
          fields,
          validation,
          classification,
          warnings: allLines.length === 0 ? ['No text detected in document.'] : [],
        };
        extracted.push(docOut);
      } catch (err) {
        if (ctx.signal?.aborted) throw new FlowRunError('Paper Signal extraction cancelled.', 'CANCELLED', ctx.node.id);
        const message = err instanceof Error ? err.message : String(err);
        const code = err instanceof FlowRunError ? err.code : 'EXTRACT_FAILED';
        throw new FlowRunError(`Paper Signal failed on ${id} (${doc.mime}): ${message}`, code, ctx.node.id);
      }
      totalIngestMs += timings.ingestMs;
      totalPreprocessMs += timings.preprocessMs;
      totalOcrMs += timings.ocrMs;
      totalClassifyMs += timings.classifyMs;
      const last = extracted[extracted.length - 1];
      perDoc.push({
        id: last.id,
        kind: last.kind,
        textSource: last.textSource,
        lines: last.lineCount,
        classification: last.classification.category,
        classificationSource: last.classification.source,
        ingestMs: Number(timings.ingestMs.toFixed(2)),
        preprocessMs: Number(timings.preprocessMs.toFixed(2)),
        ocrMs: Number(timings.ocrMs.toFixed(2)),
        classifyMs: Number(timings.classifyMs.toFixed(2)),
      });
    }
    const assetDownloads = [];
    if (pdfUsed) {
      assetDownloads.push({
        source: 'same-origin',
        kind: 'pdfjs-runtime',
        path: '/assets/lib/pdfjs/',
        bytes: PDFJS_ASSET_BYTES,
        verified: false,
        note: 'PDF.js parser/worker/standard fonts; build-time SHA-256 manifest verified',
      });
    }
    if (ocrUsed && ocrInit) {
      assetDownloads.push({
        source: 'same-origin',
        kind: 'ort+models',
        path: '/assets/lib/ort/ + /assets/lib/papersignal/models/',
        bytes: ocrInit.integrity?.bytes || 0,
        verified: Boolean(ocrInit.integrity?.allVerified),
        note: `${ocrInit.integrity?.verified?.length || 0} files SHA-256 verified before inference; backend ${ocrInit.backend?.active || 'wasm'}${ocrInit.backend?.fallbackReason ? ` (${ocrInit.backend.fallbackReason})` : ''}`,
      });
    }
    return {
      outputs: { documents: extracted },
      telemetry: {
        documents: extracted.length,
        perDocument: perDoc,
        pdfUsed,
        ocrUsed,
        ocrBackend: ocrInit?.backend?.active || null,
        ocrFallbackReason: ocrInit?.backend?.fallbackReason || null,
        classifierUsed: perDoc.some((d) => d.classificationSource === 'hybrid-model'),
        totalIngestMs: Number(totalIngestMs.toFixed(2)),
        totalPreprocessMs: Number(totalPreprocessMs.toFixed(2)),
        totalOcrMs: Number(totalOcrMs.toFixed(2)),
        totalClassifyMs: Number(totalClassifyMs.toFixed(2)),
        initMs: ocrInit ? Number(ocrInit.totalMs.toFixed(2)) : 0,
        dataEgressBytes: 0,
        assetDownloads,
      },
    };
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    for (const sup of supervisors) {
      try { sup.dispose(); } catch { /* ignore */ }
    }
  }
}

export const PAPERSIGNAL_RUNNERS = {
  'wt/papersignal.extract-documents@1.0.0': runExtractDocuments,
};
