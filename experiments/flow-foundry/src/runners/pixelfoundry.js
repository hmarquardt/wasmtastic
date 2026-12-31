/**
 * Flow Foundry narrow Pixel Foundry (WT-003) adapter:
 * translates flat capability parameters into a validated Pixel Foundry recipe
 * and executes the existing isolated Pixel Foundry image worker (Photon WASM
 * tone filters + native canvas geometry/encoding/metadata stripping).
 */
import { parseRecipe, RECIPE_SCHEMA } from '../../../pixel-foundry/src/recipe.js';
import { createWorkerSupervisor } from '/assets/lib/workbench-kit/index.js';
import { FlowRunError } from '../engine.js';

const WORKER_URL = '/experiments/pixel-foundry/src/image-worker.js';
const PHOTON_JS_BYTES = 139647;
const PHOTON_WASM_BYTES = 1880773;

function buildRecipe(params) {
  const operations = [];
  if (params.rotate) operations.push({ type: 'rotate', enabled: true, params: { degrees: params.rotate, flipH: false, flipV: false } });
  if (params.brightness !== 0) operations.push({ type: 'brightness', enabled: true, params: { value: params.brightness } });
  if (params.contrast !== 0) operations.push({ type: 'contrast', enabled: true, params: { value: params.contrast } });
  if (params.sharpen > 0) operations.push({ type: 'sharpen', enabled: true, params: { amount: params.sharpen } });
  operations.push({ type: 'format', enabled: true, params: { format: params.format, quality: params.quality, background: '#ffffff' } });
  operations.push({ type: 'metadata', enabled: true, params: { strip: true } });
  const parsed = parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'flow-foundry-scan-prep',
    name: 'Flow Foundry scan preparation',
    description: 'Generated from validated Flow Foundry capability parameters.',
    operations,
  });
  if (!parsed.ok) throw new Error(`Pixel Foundry recipe validation failed: ${parsed.errors.join(' ')}`);
  return parsed.recipe;
}

function extForMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'bin';
}

export async function runPreprocessImages(ctx) {
  const docs = ctx.inputs.documents;
  if (!Array.isArray(docs) || docs.length === 0) throw new FlowRunError('Pixel Foundry preprocessing received no documents.', 'INVALID_INPUT', ctx.node.id);
  if (docs.length > 8) throw new FlowRunError(`Pixel Foundry preprocessing supports at most 8 images per batch (got ${docs.length}).`, 'INPUT_LIMIT', ctx.node.id);
  const recipe = buildRecipe(ctx.params);
  const supervisor = createWorkerSupervisor({ url: WORKER_URL, workerOptions: { type: 'module' }, name: 'pixelfoundry-adapter' });
  const onAbort = () => supervisor.terminate('Workflow cancelled or timed out.');
  ctx.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (ctx.signal?.aborted) onAbort();
  const outDocs = [];
  let inputBytes = 0;
  let outputBytes = 0;
  let photonMs = 0;
  let nativeMs = 0;
  let decodeMs = 0;
  let encodeMs = 0;
  let photonInitMs = null;
  try {
    for (const doc of docs) {
      if (!doc || !(doc.bytes instanceof Uint8Array)) throw new FlowRunError('Pixel Foundry received a document without bytes.', 'INVALID_INPUT', ctx.node.id);
      if (!/^image\/(png|jpeg|webp)$/.test(doc.mime)) {
        throw new FlowRunError(`Pixel Foundry preprocessing only accepts image documents (PNG/JPEG/WebP); received "${doc.mime}" for ${doc.id}. Use PDFs without Pixel Foundry or bind image fixtures.`, 'UNSUPPORTED_IMAGE', ctx.node.id);
      }
      if (doc.bytes.byteLength > 40 * 1024 * 1024) throw new FlowRunError(`Image ${doc.id} exceeds Pixel Foundry 40 MiB limit.`, 'INPUT_LIMIT', ctx.node.id);
      if (ctx.signal?.aborted) throw new FlowRunError('Pixel Foundry preprocessing cancelled.', 'CANCELLED', ctx.node.id);
      const resp = await supervisor.request(
        { type: 'process', bytes: doc.bytes.slice(), recipe, name: doc.name },
        { timeoutMs: 30000 },
      );
      if (!resp || !resp.ok || !(resp.outputBytes instanceof Uint8Array)) {
        throw new FlowRunError(resp?.error || 'Pixel Foundry worker returned no output image.', 'PIXEL_FAILED', ctx.node.id);
      }
      if (photonInitMs === null && typeof resp.initMs === 'number') photonInitMs = resp.initMs;
      inputBytes += doc.bytes.byteLength;
      outputBytes += resp.outputBytes.byteLength;
      photonMs += resp.timings?.photonMs || 0;
      nativeMs += resp.timings?.nativeMs || 0;
      decodeMs += resp.timings?.decodeMs || 0;
      encodeMs += resp.timings?.encodeMs || 0;
      const ext = extForMime(resp.mime);
      outDocs.push({
        id: doc.id,
        name: `${String(doc.name || doc.id).replace(/\.[^.]+$/, '')}-processed.${ext}`,
        mime: resp.mime,
        format: ext,
        bytes: resp.outputBytes,
        source: 'pixel-foundry-processed',
        processedFrom: doc.id,
        width: resp.width,
        height: resp.height,
      });
    }
    return {
      outputs: { documents: outDocs },
      telemetry: {
        images: outDocs.length,
        inputBytes,
        outputBytes,
        photonInitMs: photonInitMs === null ? null : Number(photonInitMs.toFixed(2)),
        decodeMs: Number(decodeMs.toFixed(2)),
        photonMs: Number(photonMs.toFixed(2)),
        nativeMs: Number(nativeMs.toFixed(2)),
        encodeMs: Number(encodeMs.toFixed(2)),
        operations: ['rotate', 'brightness', 'contrast', 'sharpen', 'format', 'metadata'].filter((op) => recipe.operations.some((o) => o.type === op && o.enabled)),
        dataEgressBytes: 0,
        assetDownloads: [
          { source: 'same-origin', kind: 'js', path: '/assets/lib/photon/photon_rs.js', bytes: PHOTON_JS_BYTES, verified: false },
          { source: 'same-origin', kind: 'wasm', path: '/assets/lib/photon/photon_rs_bg.wasm', bytes: PHOTON_WASM_BYTES, verified: false, note: 'Photon Rust/WASM filters loaded lazily on first image' },
        ],
      },
    };
  } finally {
    ctx.signal?.removeEventListener?.('abort', onAbort);
    supervisor.dispose();
  }
}

export const PIXELFOUNDRY_RUNNERS = {
  'wt/pixelfoundry.preprocess-images@1.0.0': runPreprocessImages,
};
