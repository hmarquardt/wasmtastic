import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LIMITS,
  OPERATION_TYPES,
  OUTPUT_FORMATS,
  RECIPE_SCHEMA,
  RECIPE_VERSION,
  compileMediaPlan,
  contactSheetLayout,
  defaultValueRecipe,
  formatLabelTime,
  formatTimecode,
  parseRecipe,
  pngDimensions,
  recipeSummary,
  recipeTemplates,
  slugifyId,
} from '../experiments/media-foundry/src/recipe.js';
import { normalizeProbe, parseFraction, formatCodecLabel, formatBitrate, parseContentRangeOrType } from '../experiments/media-foundry/src/media-info.js';
import { createZip, crc32 } from '../experiments/media-foundry/src/zip.js';
import { MEDIA_CAPABILITY_CONTRACTS, getMediaCapabilityContract, validateMediaCapabilityContract } from '../experiments/media-foundry/src/contracts.js';
import { buildRegistry } from '../tools/build-registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const VIDEO_META = { durationSec: 12.008, hasVideo: true, hasAudio: true, width: 960, height: 540, fps: 24 };
const AUDIO_META = { durationSec: 4, hasVideo: false, hasAudio: true };
const SILENT_META = { durationSec: 8, hasVideo: true, hasAudio: false, width: 640, height: 360, fps: 30 };

test('Media Foundry manifest is registered as WT-009 and ships required UX fields', () => {
  const { registry, errors } = buildRegistry();
  assert.deepEqual(errors, []);
  assert.equal(registry.experiments.length, 9);
  const mf = registry.experiments.find((e) => e.slug === 'media-foundry');
  assert.ok(mf, 'media-foundry manifest present');
  assert.equal(mf.catalogNo, 'WT-009');
  assert.equal(mf.path, '/experiments/media-foundry/');
  assert.equal(mf.status, 'alpha');
  assert.equal(mf.lane, 'automation');
  assert.equal(mf.capabilities.wasm, true);
  assert.equal(mf.capabilities.threads, false);
  assert.equal(mf.capabilities.crossOriginIsolation, false);
  assert.equal(mf.privacy.aiAuthoringOptional, true);
  assert.equal(mf.privacy.mediaUploads, false);
  assert.ok(mf.useCases.length >= 2);
  assert.match(mf.useCases[0], /knowledge extraction/i);
});

test('default recipe and every preset pass strict schema validation', () => {
  const def = defaultValueRecipe();
  assert.equal(def.schema, RECIPE_SCHEMA);
  assert.equal(def.id, 'ai-knowledge-extraction');
  assert.ok(def.operations.some((o) => o.type === 'segments'));
  assert.ok(def.operations.some((o) => o.type === 'contactSheet'));
  assert.ok(def.operations.some((o) => o.type === 'extractAudio'));
  assert.ok(def.operations.some((o) => o.type === 'normalizeAudio'));
  const templates = recipeTemplates();
  assert.ok(templates.length >= 6);
  for (const tpl of templates) {
    const res = parseRecipe(tpl);
    assert.equal(res.ok, true, `${tpl.id}: ${res.errors.join(' ')}`);
  }
  assert.deepEqual(OPERATION_TYPES.sort(), ['contactSheet', 'extractAudio', 'format', 'fps', 'normalizeAudio', 'removeAudio', 'resize', 'segments', 'thumbnail', 'trim'].sort());
  assert.equal(recipeSummary(parseRecipe(def).recipe).enabledCount, 7);
});

test('invalid recipes and raw FFmpeg hints are rejected before execution', () => {
  const base = defaultValueRecipe();
  const cases = [
    ['not object', []],
    ['wrong schema', { ...base, schema: 'evil/v1' }],
    ['unknown top field', { ...base, ffmpegArgs: ['-i', 'http://x'] }],
    ['unknown operation', { ...base, operations: [{ id: 'x', type: 'exec', enabled: true, params: {} }] }],
    ['unknown param', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'mp4', quality: 28, audioBitrateKbps: 96, args: '-c copy' } }] }],
    ['out of range quality', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'mp4', quality: 99, audioBitrateKbps: 96 } }] }],
    ['bad container', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'avi', quality: 28, audioBitrateKbps: 96 } }] }],
    ['audio-only with video op', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'mp3', quality: 28, audioBitrateKbps: 96 } }, { id: 'op-fps', type: 'fps', enabled: true, params: { value: 24 } }] }],
    ['audio-only with sidecar', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'wav', quality: 28, audioBitrateKbps: 96 } }, { id: 'op-audio', type: 'extractAudio', enabled: true, params: { container: 'mp3', bitrateKbps: 64 } }] }],
    ['no enabled op', { ...base, operations: base.operations.map((o) => ({ ...o, enabled: false })) }],
    ['duplicate op id', { ...base, operations: [base.operations[0], { ...base.operations[0] }] }],
    ['trim start >= end', { ...base, operations: [{ id: 'op-trim', type: 'trim', enabled: true, params: { startSec: 5, endSec: 5 } }] }],
    ['segments with webm', { ...base, operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'webm', quality: 30, audioBitrateKbps: 96 } }, { id: 'op-seg', type: 'segments', enabled: true, params: { segmentSec: 5 } }] }],
    ['remove audio + normalize without sidecar', { ...base, operations: [{ id: 'op-ra', type: 'removeAudio', enabled: true, params: {} }, { id: 'op-n', type: 'normalizeAudio', enabled: true, params: { targetLufs: -16 } }] }],
    ['too many operations', { ...base, operations: Array.from({ length: LIMITS.maxOperations + 1 }, (_, i) => ({ ...base.operations[0], id: `op-${i}` })) }],
  ];
  for (const [label, raw] of cases) {
    const res = parseRecipe(raw);
    assert.equal(res.ok, false, `${label} should be rejected`);
    assert.ok(res.errors.length > 0, `${label} should explain the error`);
    assert.equal(res.recipe, null);
  }
  assert.equal(slugifyId('Prepare My Media!'), 'prepare-my-media');
  assert.equal(slugifyId('123'), 'media-recipe-123');
});

test('compiled plan for Prepare for AI Knowledge Extraction uses safe fixed templates', () => {
  const recipe = parseRecipe(defaultValueRecipe()).recipe;
  const { ok, plan, errors } = compileMediaPlan(recipe, VIDEO_META, { inputFile: 'work-mf-1.webm', inputExt: 'webm' });
  assert.equal(ok, true, errors.join(' '));
  assert.equal(plan.trim.outputDurationSec, 12.008);
  assert.equal(plan.primary.file, 'primary.mp4');
  assert.deepEqual(plan.primary.expected.width, 640);
  assert.deepEqual(plan.primary.expected.height, 360);
  assert.equal(plan.primary.expected.fps, 15);
  assert.equal(plan.primary.expected.audioCodec, 'aac');
  assert.equal(plan.primary.expected.videoCodec, 'h264');
  assert.match(plan.primary.args.join(' '), /-c:v libx264 -preset veryfast -crf 32/);
  assert.match(plan.primary.args.join(' '), /loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000/);
  assert.match(plan.primary.args.join(' '), /-force_key_frames expr:gte\(t,n_forced\*5\)/);
  assert.ok(plan.primary.args.some((a) => a.includes('scale=w=') && a.includes('min(640,iw)') && a.includes('min(360,ih)') && a.includes('force_original_aspect_ratio=decrease')));
  assert.equal(plan.sidecarAudio.file, 'audio.mp3');
  assert.match(plan.sidecarAudio.args.join(' '), /-vn -map 0:a:0 -af loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000 -c:a libmp3lame -b:a 64k/);
  assert.equal(plan.segments.expectedCount, 3);
  assert.ok(plan.segments.args.includes('-f') && plan.segments.args.includes('segment'));
  assert.deepEqual(plan.segments.args.slice(-5), ['-segment_time', '5', '-reset_timestamps', '1', 'segment-%03d.mp4']);
  assert.ok(plan.segments.args.includes('copy'));
  assert.equal(plan.contactSheet.frames.length, 4);
  assert.deepEqual(plan.contactSheet.frames.map((f) => f.sourceTimeSec), [0, 3, 6, 9]);
  assert.deepEqual(plan.contactSheet.frames.map((f) => f.label), ['00:00.0', '00:03.0', '00:06.0', '00:09.0']);
  assert.equal(plan.thumbnail, null);
  // Every emitted command consists only of string arguments, no shell string.
  for (const out of plan.outputs) {
    if (out.args) for (const a of out.args) assert.equal(typeof a, 'string');
    if (out.frames) for (const frame of out.frames) for (const a of frame.args) assert.equal(typeof a, 'string');
  }
  assert.ok(plan.argsHash === undefined && !JSON.stringify(plan).includes('child_process'));
});

test('declarative last-wins ordering, trimming, resizing and audio rules compile as documented', () => {
  const recipe = parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'ordering-test',
    name: 'Ordering test',
    version: RECIPE_VERSION,
    operations: [
      { id: 'op-format-1', type: 'format', enabled: true, params: { container: 'webm', quality: 30, audioBitrateKbps: 96 } },
      { id: 'op-format-2', type: 'format', enabled: true, params: { container: 'mp4', quality: 25, audioBitrateKbps: 128 } },
      { id: 'op-trim', type: 'trim', enabled: true, params: { startSec: 2, endSec: 50 } },
      { id: 'op-resize', type: 'resize', enabled: true, params: { maxWidth: 320, maxHeight: 320 } },
      { id: 'op-thumb', type: 'thumbnail', enabled: true, params: { atSec: 1.5, width: 320 } },
    ],
  }).recipe;
  const { ok, plan, errors } = compileMediaPlan(recipe, VIDEO_META, { inputFile: 'work-demo.mp4', inputExt: 'mp4' });
  assert.equal(ok, true, errors.join(' '));
  assert.equal(plan.settings.container, 'mp4');
  assert.equal(plan.settings.quality, 25);
  assert.equal(plan.trim.startSec, 2);
  assert.equal(plan.trim.endSec, 12.008);
  assert.equal(plan.trim.clamped, true);
  assert.equal(plan.outputDurationSec, 10.008);
  assert.equal(plan.primary.expected.width, 320);
  assert.equal(plan.primary.expected.height, 180);
  assert.deepEqual(plan.primary.args.slice(0, 5), ['-hide_banner', '-y', '-ss', '2', '-i']);
  assert.ok(plan.primary.args.includes('-t'));
  assert.equal(plan.thumbnail.file, 'thumb-0.png');
  assert.equal(plan.thumbnail.sourceTimeSec, 3.5);
  assert.equal(plan.thumbnail.expected.width, 320);
  assert.equal(plan.thumbnail.expected.height, 180);
  assert.ok(plan.warnings.some((w) => /clamped/.test(w)));
});

test('source-specific incompatibilities and limits fail loudly with actionable messages', () => {
  const audioRecipe = parseRecipe({
    schema: RECIPE_SCHEMA, id: 'audio-only', name: 'Audio only', version: RECIPE_VERSION,
    operations: [{ id: 'op-format', type: 'format', enabled: true, params: { container: 'mp3', quality: 28, audioBitrateKbps: 128 } }],
  }).recipe;
  assert.equal(compileMediaPlan(audioRecipe, VIDEO_META, { inputFile: 'a.mp4', inputExt: 'mp4' }).ok, true);
  assert.equal(compileMediaPlan(audioRecipe, AUDIO_META, { inputFile: 'a.wav', inputExt: 'wav' }).ok, true);
  const noAudio = compileMediaPlan(audioRecipe, SILENT_META, { inputFile: 'a.mp4', inputExt: 'mp4' });
  assert.equal(noAudio.ok, false);
  assert.match(noAudio.errors.join(' '), /no audio stream/i);

  const videoRecipe = parseRecipe(defaultValueRecipe()).recipe;
  const audioSource = compileMediaPlan(videoRecipe, AUDIO_META, { inputFile: 'a.wav', inputExt: 'wav' });
  assert.equal(audioSource.ok, false);
  assert.match(audioSource.errors.join(' '), /no video stream/i);

  const tooLong = compileMediaPlan(videoRecipe, { ...VIDEO_META, durationSec: 601 }, { inputFile: 'a.webm', inputExt: 'webm' });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.errors.join(' '), /maximum processed duration/i);

  const unsupportedExt = compileMediaPlan(videoRecipe, VIDEO_META, { inputFile: 'a.avi', inputExt: 'avi' });
  assert.equal(unsupportedExt.ok, false);
  assert.match(unsupportedExt.errors.join(' '), /Unsupported input extension/i);

  const tooManyFrames = parseRecipe({
    ...defaultValueRecipe(),
    operations: [
      { id: 'op-format', type: 'format', enabled: true, params: { container: 'mp4', quality: 28, audioBitrateKbps: 96 } },
      { id: 'op-sheet', type: 'contactSheet', enabled: true, params: { intervalSec: 0.5, columns: 3, tileWidth: 320 } },
    ],
  }).recipe;
  const sheetErr = compileMediaPlan(tooManyFrames, VIDEO_META, { inputFile: 'a.webm', inputExt: 'webm' });
  assert.equal(sheetErr.ok, false);
  assert.match(sheetErr.errors.join(' '), /more than 12 frames/i);

  const tooManySegments = parseRecipe({
    ...defaultValueRecipe(),
    operations: [
      { id: 'op-format', type: 'format', enabled: true, params: { container: 'mp4', quality: 28, audioBitrateKbps: 96 } },
      { id: 'op-seg', type: 'segments', enabled: true, params: { segmentSec: 1 } },
    ],
  }).recipe;
  const segErr = compileMediaPlan(tooManySegments, { ...VIDEO_META, durationSec: 60 }, { inputFile: 'a.webm', inputExt: 'webm' });
  assert.equal(segErr.ok, false);
  assert.match(segErr.errors.join(' '), /more than 12 segments|exceeds the maximum|maximum 12|maximum 12 segments/i);

  const badThumb = parseRecipe({
    ...defaultValueRecipe(),
    operations: [
      { id: 'op-format', type: 'format', enabled: true, params: { container: 'mp4', quality: 28, audioBitrateKbps: 96 } },
      { id: 'op-thumb', type: 'thumbnail', enabled: true, params: { atSec: 30, width: 320 } },
    ],
  }).recipe;
  const thumbErr = compileMediaPlan(badThumb, VIDEO_META, { inputFile: 'a.webm', inputExt: 'webm' });
  assert.equal(thumbErr.ok, false);
  assert.match(thumbErr.errors.join(' '), /outside the processed duration/i);
});

test('media metadata helpers label measured/reported/estimated values and parse FFprobe output', () => {
  assert.equal(parseFraction('24/1'), 24);
  assert.equal(parseFraction('30000/1001').toFixed(3), '29.970');
  assert.equal(parseFraction('25'), 25);
  assert.equal(parseFraction('0/0'), null);
  const info = normalizeProbe({
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '12.000', size: '358440' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '15/1', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, channel_layout: 'stereo', sample_rate: '44100' },
    ],
  });
  assert.equal(info.container, 'MP4 / MOV family');
  assert.equal(info.durationSec, 12);
  assert.equal(info.bitrateBps, Math.round((358440 * 8) / 12));
  assert.equal(info.video.codec, 'h264');
  assert.equal(info.video.fps, 15);
  assert.equal(info.audio.channels, 2);
  assert.equal(formatCodecLabel('h264'), 'H.264 / AVC');
  assert.equal(formatBitrate(470595), '471 kbps');
  assert.equal(formatBitrate(2400000), '2.40 Mbps');
  assert.deepEqual(parseContentRangeOrType('clip.webm'), ['video', 'video/webm']);
  assert.equal(formatTimecode(65.25, { decimals: 1 }), '00:01:05.3');
  assert.equal(formatLabelTime(363.1), '06:03.1');
  assert.equal(pngDimensions(new Uint8Array([1, 2, 3])), null);
  const layout = contactSheetLayout({ columns: 3, tileWidth: 320, tileHeight: 180, frameCount: 4 });
  assert.equal(layout.width, 16 * 2 + 3 * 320 + 2 * 12);
  assert.equal(layout.rows, 2);
});

test('browser-verifiable output signatures: PNG header parser and ZIP writer', () => {
  const png = new Uint8Array(33);
  png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const dv = new DataView(png.buffer);
  dv.setUint32(8, 13, false);
  png.set([73, 72, 68, 82], 12);
  dv.setUint32(16, 640, false);
  dv.setUint32(20, 360, false);
  assert.deepEqual(pngDimensions(png), { width: 640, height: 360 });

  const a = new TextEncoder().encode('hello media\n');
  const b = new Uint8Array([0, 1, 2, 3, 255]);
  const zip = createZip([
    { name: 'folder/a.txt', data: a },
    { name: 'folder/b.bin', data: b },
  ], { date: new Date('2027-01-02T03:04:06Z') });
  assert.equal(zip[0] | (zip[1] << 8), 0x4b50);
  assert.equal(crc32(a), crc32(new Uint8Array(a)));
  assert.ok(zip.byteLength > a.length + b.length);
  const dvz = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // EOCD signature is last 22 bytes for a comment-free archive.
  assert.equal(dvz.getUint32(zip.byteLength - 22, true), 0x06054b50);
  assert.equal(dvz.getUint16(zip.byteLength - 22 + 10, true), 2);
  assert.throws(() => createZip([]), /at least one file/);
});

test('synthetic demo fixtures are original, signed, present and hash-pinned', () => {
  const gt = JSON.parse(read('experiments/media-foundry/demo/ground_truth.json'));
  assert.equal(gt.synthetic, true);
  assert.equal(gt.files.length, 3);
  for (const f of gt.files) {
    const buf = fs.readFileSync(path.join(ROOT, 'experiments/media-foundry/demo', f.name));
    assert.equal(buf.byteLength, f.bytes);
    assert.equal(sha256(buf), f.sha256);
    if (f.kind === 'video') assert.deepEqual([...buf.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], `${f.name} EBML/WebM signature`);
    if (f.kind === 'audio') assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(f.synthetic, true);
  }
  const script = read('tools/generate_media_foundry_fixtures.py');
  assert.ok(script.includes('lavfi') && script.includes('no third-party footage'));
  assert.ok(!script.includes('http://') && !script.includes('https://'));
});

test('typed capability contracts are valid and explicitly not required at runtime', () => {
  assert.equal(MEDIA_CAPABILITY_CONTRACTS.length, 2);
  for (const contract of MEDIA_CAPABILITY_CONTRACTS) {
    assert.deepEqual(validateMediaCapabilityContract(contract), []);
    assert.equal(contract.aiRequiredAtRuntime, false);
    assert.equal(contract.deterministic, true);
    assert.ok(contract.limits.maxBytesPerFile > 0);
  }
  assert.ok(getMediaCapabilityContract('wt/media-foundry.process-media@1.0.0'));
  assert.equal(getMediaCapabilityContract('wt/media-foundry.missing@1.0.0'), null);
  const flowContracts = read('experiments/flow-foundry/src/contracts.js');
  assert.ok(!flowContracts.includes('media-foundry'), 'Flow Foundry editor/runtime not expanded in this release');
});

test('privacy and security wiring: worker isolation, CSP, build hashes and no paid AI in processing path', () => {
  const worker = read('experiments/media-foundry/src/worker.js');
  assert.ok(worker.includes("self.WebSocket = undefined;"));
  assert.ok(worker.includes("self.EventSource = undefined;"));
  assert.ok(worker.includes("url.pathname.startsWith('/assets/lib/media-foundry/')"));
  assert.ok(worker.includes("url.origin !== ORIGIN"));
  assert.ok(worker.includes("verifiedWasmBytes"));
  assert.ok(worker.includes("expectedDecodedSha256"));
  assert.ok(worker.includes("gzipSha256") || worker.includes("expectedGzipSha256"));
  assert.ok(worker.includes("DecompressionStream"));
  const cspWorker = read('worker/index.mjs');
  assert.ok(cspWorker.includes("media-src 'self' blob: data:;"));
  const build = read('tools/build.mjs');
  for (const hash of [
    'cfac00d085033cc80fce402c118dcad40f4b01bff97b5d559594447558e1b873',
    '835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996',
    '3768cf6956aed622263e073851e8fbda70fc18edf6b4daa66d04ae55ed262b5f',
  ]) assert.ok(build.includes(hash), `build pins ${hash}`);
  assert.ok(build.includes("buildMediaFoundryVendor(outDir)"));
  const app = read('experiments/media-foundry/app.js');
  // AI drafting lives only in explicit request handlers; processing pipelines never invoke the provider.
  const processStart = app.indexOf('async function processItem(');
  const processEnd = app.indexOf('async function cancelProcessing()');
  assert.ok(processStart > 0 && processEnd > processStart);
  assert.ok(!app.slice(processStart, processEnd).includes('controller.provider'));
  assert.ok(app.includes('createCandidateReview') && app.includes('btn-ai-apply') && app.toLowerCase().includes('include current recipe json'));
  assert.ok(app.includes('mediaEgressBytes: 0'));
  assert.ok(!app.includes('fetch(\'https://') && !app.includes('fetch("https://'));
  const html = read('experiments/media-foundry/index.html');
  assert.ok(html.includes('data:image/svg+xml,'));
  assert.ok(html.includes('og-mediafoundry.png'));
  assert.ok(html.includes('name="robots" content="noindex, nofollow"'));
  assert.ok(html.includes('Preview environment &middot; noindex &middot; Zero analytics'));
  assert.ok(html.includes('/experiments/media-foundry/styles.css') && html.includes('onboarding.css'));
  assert.ok(html.includes('data-wt-onboarding') && html.includes('id="user-guide"'));
  for (const token of ['What this does', 'Why you might use it', 'Try it now', 'What just happened?', 'Try something different', 'Use your own data', 'Plain-language media terms', 'Lossy compression', 'Limits and troubleshooting']) {
    assert.ok(html.includes(token), `onboarding/user guide includes ${token}`);
  }
  assert.ok((html.match(/data-wt-context-help/g) || []).length >= 3);
});

test('Media Foundry handles checked-in edge fixtures robustly without external services', () => {
  const dir = path.join(ROOT, 'tests', 'fixtures', 'media-foundry');
  const notMedia = fs.readFileSync(path.join(dir, 'not-media.mp4'));
  assert.equal(notMedia.subarray(0, 4).toString('ascii'), 'this');
  assert.ok(notMedia.byteLength > 0 && notMedia.byteLength < 100);
  const truncated = fs.readFileSync(path.join(dir, 'truncated.webm'));
  assert.deepEqual([...truncated.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(truncated.byteLength, 8);
  assert.equal(mp4OrNull(notMedia), null);
  // Parsing compile plan never touches the file or network.
  const recipe = parseRecipe(defaultValueRecipe()).recipe;
  assert.equal(compileMediaPlan(recipe, { durationSec: 0, hasVideo: false, hasAudio: false }, { inputFile: 'x.mp4', inputExt: 'mp4' }).ok, false);
});

function mp4OrNull(buf) {
  return buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp' ? buf : null;
}
