/**
 * WT-009 Media Foundry — declarative media recipes and safe FFmpeg command compiler.
 * Recipes are pure JSON data. No shell strings, raw FFmpeg arguments or executable
 * code are accepted; every command is constructed from validated parameters and
 * fixed templates in this module.
 */
export const RECIPE_SCHEMA = 'wasmtastic.mediafoundry-recipe/v0.1';
export const RECIPE_VERSION = '1.0.0';
export const MANIFEST_SCHEMA = 'wasmtastic.mediafoundry-manifest/v0.1';
export const ENGINE_VERSION = 'wasmtastic-mediafoundry/0.1.0';

export const LIMITS = Object.freeze({
  maxOperations: 12,
  maxFiles: 6,
  maxFileBytes: 100 * 1024 * 1024,
  maxTotalBatchBytes: 180 * 1024 * 1024,
  maxDurationSec: 600,
  maxSegments: 12,
  maxContactFrames: 12,
  maxCombineClips: 4,
  maxCommandTimeoutMs: 90000,
  maxCommandsPerFile: 24,
  maxRecipeBytes: 24 * 1024,
});

export const OUTPUT_FORMATS = Object.freeze({
  mp4: { ext: 'mp4', container: 'mp4', kind: 'video', label: 'MP4 (H.264 + AAC)', mime: 'video/mp4', videoCodec: 'h264', audioCodec: 'aac' },
  webm: { ext: 'webm', container: 'webm', kind: 'video', label: 'WebM (VP8 + Opus)', mime: 'video/webm', videoCodec: 'vp8', audioCodec: 'opus' },
  mp3: { ext: 'mp3', container: 'mp3', kind: 'audio', label: 'MP3 (LAME)', mime: 'audio/mpeg', audioCodec: 'mp3' },
  wav: { ext: 'wav', container: 'wav', kind: 'audio', label: 'WAV (16-bit PCM)', mime: 'audio/wav', audioCodec: 'pcm_s16le' },
  ogg: { ext: 'ogg', container: 'ogg', kind: 'audio', label: 'OGG (Opus)', mime: 'audio/ogg', audioCodec: 'opus' },
});
export const VIDEO_CONTAINERS = ['mp4', 'webm'];
export const AUDIO_CONTAINERS = ['mp3', 'wav', 'ogg'];
export const ACCEPTED_INPUT_EXTENSIONS = Object.freeze(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac']);
export const ACCEPTED_INPUT_ACCEPT = '.mp4,.m4v,.mov,.webm,.mkv,.mp3,.wav,.ogg,.oga,.opus,.flac,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/ogg,audio/flac';

export const OPERATION_DEFS = Object.freeze({
  trim: {
    label: 'Trim timeline',
    hint: 'Keeps from the start time to the end time (seconds). Trim re-encodes, so cuts are frame-accurate rather than keyframe-limited.',
    defaults: { startSec: 0, endSec: null },
  },
  resize: {
    label: 'Resize (preserve aspect)',
    hint: 'Fits inside the maximum width and height without stretching and without upscaling. Dimensions are rounded to even numbers for video codecs.',
    defaults: { maxWidth: 1280, maxHeight: 720 },
  },
  fps: {
    label: 'Frame rate',
    hint: 'Output frames per second for video outputs. Re-encoded video can be lower or higher than the source; raising fps duplicates frames and does not create new detail.',
    defaults: { value: 24 },
  },
  format: {
    label: 'Output format & quality',
    hint: 'MP4 is H.264 video + AAC audio (fast, widely playable). WebM is VP8 + Opus (slower, open format). MP3, WAV and OGG produce audio-only output. Lower CRF quality numbers mean higher fidelity and larger files.',
    defaults: { container: 'mp4', quality: 28, audioBitrateKbps: 96 },
  },
  removeAudio: {
    label: 'Remove audio from video',
    hint: 'Drops the audio track from the primary video output. An extracted audio sidecar (if requested) is still produced separately.',
    defaults: {},
  },
  extractAudio: {
    label: 'Extract audio sidecar',
    hint: 'Adds a separate audio file beside a video primary output, using the trimmed timeline and audio normalization if enabled.',
    defaults: { container: 'mp3', bitrateKbps: 96 },
  },
  normalizeAudio: {
    label: 'Normalize audio levels',
    hint: 'Applies a single-pass EBU R128 loudness normalization toward the target level and resamples to 48 kHz for the primary audio and/or extracted audio sidecar. It does not fix clipping or restore damaged audio.',
    defaults: { targetLufs: -16 },
  },
  thumbnail: {
    label: 'Thumbnail image',
    hint: 'Extracts one PNG frame from the processed video at a time measured from the start of the trimmed result. The manifest records the source-relative timestamp.',
    defaults: { atSec: 1, width: 480 },
  },
  contactSheet: {
    label: 'Timestamped contact sheet',
    hint: 'Extracts evenly spaced frames from the processed video and composes a labelled PNG grid. Labels show source-relative timestamps; maximum 12 frames.',
    defaults: { intervalSec: 3, columns: 3, tileWidth: 320 },
  },
  segments: {
    label: 'Split into bounded segments',
    hint: 'Splits the primary MP4 video at regular keyframe boundaries using stream copy, producing numbered parts. Keyframes are forced at segment boundaries during encoding; no frames are re-encoded a second time.',
    defaults: { segmentSec: 5 },
  },
});
export const OPERATION_TYPES = Object.keys(OPERATION_DEFS);

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const RECIPE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => isNum(v) && Number.isInteger(v);
const isStr = (v) => typeof v === 'string';
const round3 = (v) => Math.round(v * 1000) / 1000;
const evenFloor = (v) => Math.max(2, Math.floor(v / 2) * 2);

function op(id, type, enabled, params = {}) {
  return { id, type, enabled, params: { ...OPERATION_DEFS[type].defaults, ...params } };
}
function baseRecipe(id, name, description, operations) {
  return {
    schema: RECIPE_SCHEMA,
    id,
    name,
    description,
    version: RECIPE_VERSION,
    createdWith: { mode: 'example', model: null },
    operations,
  };
}

export function defaultValueRecipe() {
  return baseRecipe(
    'ai-knowledge-extraction',
    'Prepare for AI Knowledge Extraction',
    'Prepare short recordings for local or offline knowledge extraction: compact 640×360 MP4 at 15 fps, normalized MP3 audio, 5-second timestamped segments, a labelled contact sheet and a manifest with source-relative timestamps.',
    [
      op('op-format', 'format', true, { container: 'mp4', quality: 32, audioBitrateKbps: 64 }),
      op('op-resize', 'resize', true, { maxWidth: 640, maxHeight: 360 }),
      op('op-fps', 'fps', true, { value: 15 }),
      op('op-normalize', 'normalizeAudio', true, { targetLufs: -16 }),
      op('op-audio', 'extractAudio', true, { container: 'mp3', bitrateKbps: 64 }),
      op('op-segments', 'segments', true, { segmentSec: 5 }),
      op('op-sheet', 'contactSheet', true, { intervalSec: 3, columns: 3, tileWidth: 320 }),
    ],
  );
}

export function recipeTemplates() {
  return [
    defaultValueRecipe(),
    baseRecipe(
      'web-video-compact',
      'Compact web video',
      'A higher-fidelity 720p-class MP4 for web playback: keeps aspect ratio, caps at 1280×720, 24 fps, CRF 26 and a 640px thumbnail. No audio sidecar or segments.',
      [
        op('op-format', 'format', true, { container: 'mp4', quality: 26, audioBitrateKbps: 128 }),
        op('op-resize', 'resize', true, { maxWidth: 1280, maxHeight: 720 }),
        op('op-fps', 'fps', true, { value: 24 }),
        op('op-thumb', 'thumbnail', true, { atSec: 1, width: 640 }),
      ],
    ),
    baseRecipe(
      'product-highlight',
      'Product highlight clip (first 6 s)',
      'Keeps the first six seconds, fits inside a 1080×1080 square without cropping, exports a high-quality MP4 at CRF 24 and extracts a 480px thumbnail.',
      [
        op('op-trim', 'trim', true, { startSec: 0, endSec: 6 }),
        op('op-format', 'format', true, { container: 'mp4', quality: 24, audioBitrateKbps: 128 }),
        op('op-resize', 'resize', true, { maxWidth: 1080, maxHeight: 1080 }),
        op('op-thumb', 'thumbnail', true, { atSec: 1, width: 480 }),
      ],
    ),
    baseRecipe(
      'instructional-clip',
      'Instructional clip (720p, contact sheet)',
      'Keeps the full recording, caps resolution at 1280×720, sets 30 fps, exports CRF 25 MP4 and builds a timestamped contact sheet every 6 seconds.',
      [
        op('op-format', 'format', true, { container: 'mp4', quality: 25, audioBitrateKbps: 128 }),
        op('op-resize', 'resize', true, { maxWidth: 1280, maxHeight: 720 }),
        op('op-fps', 'fps', true, { value: 30 }),
        op('op-sheet', 'contactSheet', true, { intervalSec: 6, columns: 3, tileWidth: 320 }),
      ],
    ),
    baseRecipe(
      'audio-extract',
      'Extract normalized MP3 audio',
      'Discards video and writes a normalized 160 kbps MP3 from the audio track. Useful for interviews, voice memos and recordings.',
      [
        op('op-format', 'format', true, { container: 'mp3', quality: 28, audioBitrateKbps: 160 }),
        op('op-normalize', 'normalizeAudio', true, { targetLufs: -16 }),
      ],
    ),
    baseRecipe(
      'webm-open',
      'Open-format WebM video (VP8 + Opus)',
      'Transcodes a video to WebM using the royalty-free VP8 video codec and Opus audio, capped at 960×540 and 24 fps. Slower than MP4/H.264 in WASM.',
      [
        op('op-format', 'format', true, { container: 'webm', quality: 30, audioBitrateKbps: 96 }),
        op('op-resize', 'resize', true, { maxWidth: 960, maxHeight: 540 }),
        op('op-fps', 'fps', true, { value: 24 }),
      ],
    ),
  ];
}

export function slugifyId(name, fallback = 'media-recipe') {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56);
  return s && /^[a-z]/.test(s) ? s : `${fallback}${s ? `-${s}` : ''}`;
}

function validateOperationParams(type, p, label, errors) {
  const allowed = Object.keys(OPERATION_DEFS[type].defaults);
  if (!isObj(p)) {
    errors.push(`${label}.params must be an object.`);
    return;
  }
  for (const key of Object.keys(p)) if (!allowed.includes(key)) errors.push(`${label}.params: unknown parameter "${key}" for ${type}.`);
  const num = (key, min, max, integer = false) => {
    const v = p[key];
    if (integer ? !isInt(v) : !isNum(v)) errors.push(`${label}.params.${key} must be ${integer ? 'an integer' : 'a finite number'}.`);
    else if (v < min || v > max) errors.push(`${label}.params.${key} must be between ${min} and ${max}.`);
  };
  if (type === 'trim') {
    num('startSec', 0, 86400);
    if (p.endSec !== null && p.endSec !== undefined) num('endSec', 0.05, 86400);
    if (isNum(p.startSec) && isNum(p.endSec) && p.endSec <= p.startSec) errors.push(`${label}.params.endSec must be greater than startSec.`);
  } else if (type === 'resize') {
    num('maxWidth', 64, 3840, true);
    num('maxHeight', 64, 2160, true);
  } else if (type === 'fps') {
    num('value', 1, 60);
  } else if (type === 'format') {
    if (!OUTPUT_FORMATS[p.container]) errors.push(`${label}.params.container must be one of ${Object.keys(OUTPUT_FORMATS).join(', ')}.`);
    num('quality', 18, 35, true);
    num('audioBitrateKbps', 32, 320, true);
  } else if (type === 'extractAudio') {
    if (!AUDIO_CONTAINERS.includes(p.container)) errors.push(`${label}.params.container must be mp3, wav or ogg.`);
    num('bitrateKbps', 32, 320, true);
  } else if (type === 'normalizeAudio') {
    num('targetLufs', -24, -12);
  } else if (type === 'thumbnail') {
    num('atSec', 0, 86400);
    num('width', 120, 1280, true);
  } else if (type === 'contactSheet') {
    num('intervalSec', 0.5, 600);
    num('columns', 1, 5, true);
    num('tileWidth', 160, 640, true);
  } else if (type === 'segments') {
    num('segmentSec', 1, 600);
  }
}

export function parseRecipe(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, recipe: null, errors: ['Recipe must be a JSON object.'] };
  const allowedTop = ['schema', 'id', 'name', 'description', 'version', 'createdWith', 'createdAt', 'operations'];
  for (const key of Object.keys(raw)) if (!allowedTop.includes(key)) errors.push(`Recipe has unknown field "${key}".`);
  if (raw.schema !== RECIPE_SCHEMA) errors.push(`Unsupported recipe schema ${JSON.stringify(raw.schema)} (expected ${RECIPE_SCHEMA}).`);
  if (!isStr(raw.id) || !RECIPE_ID_RE.test(raw.id)) errors.push('Recipe.id must be lowercase letters/numbers/hyphens (max 64).');
  if (!isStr(raw.name) || !raw.name.trim() || raw.name.length > 120) errors.push('Recipe.name must be 1..120 characters.');
  if (raw.description !== undefined && (!isStr(raw.description) || raw.description.length > 800)) errors.push('Recipe.description must be a string (max 800 characters).');
  if (raw.version !== undefined && (!isStr(raw.version) || !/^\d+\.\d+\.\d+$/.test(raw.version))) errors.push('Recipe.version must be semver x.y.z.');
  if (raw.createdWith !== undefined) {
    if (!isObj(raw.createdWith)) errors.push('createdWith must be an object.');
    else {
      for (const key of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(key)) errors.push(`createdWith: unknown field "${key}".`);
      if (!['manual', 'example', 'ai-assisted', 'imported'].includes(raw.createdWith.mode)) errors.push('createdWith.mode is invalid.');
      if (raw.createdWith.model !== null && raw.createdWith.model !== undefined && !isStr(raw.createdWith.model)) errors.push('createdWith.model must be a string or null.');
    }
  }
  if (raw.createdAt !== undefined && (!isStr(raw.createdAt) || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('createdAt must be an ISO timestamp.');

  const operations = [];
  const seenIds = new Set();
  if (!Array.isArray(raw.operations) || raw.operations.length === 0 || raw.operations.length > LIMITS.maxOperations) {
    errors.push(`Recipe.operations must contain 1..${LIMITS.maxOperations} operations.`);
  } else {
    raw.operations.forEach((step, index) => {
      const label = `operations[${index}]`;
      if (!isObj(step)) { errors.push(`${label} must be an object.`); return; }
      for (const key of Object.keys(step)) if (!['id', 'type', 'enabled', 'params'].includes(key)) errors.push(`${label}: unknown field "${key}".`);
      if (!isStr(step.id) || !ID_RE.test(step.id)) errors.push(`${label}.id must be lowercase identifier (max 32).`);
      else if (seenIds.has(step.id)) errors.push(`${label}.id "${step.id}" is duplicated.`);
      if (isStr(step.id)) seenIds.add(step.id);
      if (!isStr(step.type) || !OPERATION_DEFS[step.type]) { errors.push(`${label}.type is not a supported Media Foundry operation.`); return; }
      if (step.enabled !== undefined && typeof step.enabled !== 'boolean') errors.push(`${label}.enabled must be boolean.`);
      validateOperationParams(step.type, step.params, label, errors);
      operations.push({ id: step.id, type: step.type, enabled: step.enabled !== false, params: clone(step.params || {}) });
    });
  }

  // Static cross-operation constraints that do not depend on source media.
  const enabled = operations.filter((o) => o.enabled);
  if (!enabled.length) errors.push('Recipe must leave at least one operation enabled.');
  const last = (type) => [...enabled].reverse().find((o) => o.type === type) || null;
  const formatOp = last('format');
  const container = formatOp?.params?.container || 'mp4';
  const outputDef = OUTPUT_FORMATS[container];
  if (outputDef) {
    if (outputDef.kind === 'audio') {
      for (const type of ['resize', 'fps', 'thumbnail', 'contactSheet', 'segments', 'removeAudio']) {
        if (last(type)) errors.push(`Operation "${OPERATION_DEFS[type].label}" needs video output; choose MP4 or WebM as the output format (audio containers produce audio only).`);
      }
      if (last('extractAudio')) errors.push('Output format is already audio-only; remove the "Extract audio sidecar" operation or choose MP4/WebM as primary format.');
    } else {
      if (last('segments') && last('segments').params.segmentSec && last('segments').params.segmentSec > 600) errors.push('Segment length is too large.');
      if (last('segments') && container !== 'mp4') errors.push('Segment splitting is verified only with MP4 output; choose MP4 format or remove segments.');
    }
  }
  if (last('removeAudio') && last('normalizeAudio') && !last('extractAudio')) {
    errors.push('Normalize audio has no target when audio is removed and no audio sidecar is extracted.');
  }
  try {
    if (new TextEncoder().encode(JSON.stringify(raw)).byteLength > LIMITS.maxRecipeBytes) errors.push(`Recipe exceeds ${LIMITS.maxRecipeBytes} bytes.`);
  } catch { errors.push('Recipe is not JSON-serializable.'); }

  if (errors.length) return { ok: false, recipe: null, errors };
  const recipe = {
    schema: RECIPE_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    version: raw.version || RECIPE_VERSION,
    createdWith: raw.createdWith ? { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null } : { mode: 'manual', model: null },
    operations,
  };
  if (raw.createdAt) recipe.createdAt = raw.createdAt;
  return { ok: true, recipe, errors: [] };
}

export function makeRecipe(raw) {
  const res = parseRecipe(raw);
  if (!res.ok) throw new Error(res.errors.join(' '));
  return res.recipe;
}

export function recipeSummary(recipe) {
  return {
    id: recipe.id,
    name: recipe.name,
    operations: recipe.operations.filter((o) => o.enabled).map((o) => o.type).join(' → '),
    enabledCount: recipe.operations.filter((o) => o.enabled).length,
  };
}

export function formatTimecode(sec, { decimals = 1, hours = true } = {}) {
  if (!Number.isFinite(sec) || sec < 0) return '—';
  const whole = Math.floor(sec + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const frac = decimals > 0 ? (sec - whole).toFixed(decimals).slice(1) : '';
  if (hours) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${frac}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${frac}`;
}

export function formatLabelTime(sec) {
  return formatTimecode(sec, { decimals: 1, hours: false });
}

export function makeAiRecipeJsonSchema() {
  return {
    name: 'media_foundry_recipe_candidate',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description', 'recipe'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 120 },
        description: { type: 'string', minLength: 5, maxLength: 600 },
        recipe: { type: 'object', additionalProperties: true },
      },
    },
  };
}

/**
 * Compile a validated recipe + probed source metadata into a closed set of
 * safe FFmpeg commands and expected output descriptors.
 *
 * Order semantics: operations are declarative. For the same operation type,
 * the later enabled operation in the list wins. Output-affecting settings are
 * combined into a single re-encoded pass; derived artifacts (sidecar audio,
 * segments, thumbnail, contact sheet) run afterwards.
 */
export function compileMediaPlan(recipe, sourceMeta, { inputFile = 'source.bin', inputExt = 'bin' } = {}) {
  const errors = [];
  const disabled = [];
  const enabled = recipe.operations.filter((o) => o.enabled);
  const last = (type) => [...enabled].reverse().find((o) => o.type === type) || null;
  const srcDuration = Number(sourceMeta?.durationSec);
  const srcHasVideo = Boolean(sourceMeta?.hasVideo);
  const srcHasAudio = Boolean(sourceMeta?.hasAudio);
  if (!Number.isFinite(srcDuration) || srcDuration <= 0) errors.push('Source duration is missing or invalid.');
  else if (srcDuration > LIMITS.maxDurationSec + 0.5) errors.push(`Source is ${srcDuration.toFixed(1)} s; maximum processed duration is ${LIMITS.maxDurationSec} s.`);
  if (!inputFile || !/^[a-z0-9_.-]+$/i.test(inputFile)) errors.push('Invalid working input filename.');
  if (!inputExt || !ACCEPTED_INPUT_EXTENSIONS.includes(String(inputExt).toLowerCase())) errors.push(`Unsupported input extension ".${inputExt}".`);

  const formatOp = last('format');
  const container = formatOp?.params?.container || 'mp4';
  const outputDef = OUTPUT_FORMATS[container];
  const quality = formatOp?.params?.quality ?? 28;
  const audioBitrate = formatOp?.params?.audioBitrateKbps ?? 96;
  const trimOp = last('trim');
  const resizeOp = last('resize');
  const fpsOp = last('fps');
  const removeAudio = Boolean(last('removeAudio'));
  const extractAudio = last('extractAudio');
  const normalizeOp = last('normalizeAudio');
  const thumbOp = last('thumbnail');
  const sheetOp = last('contactSheet');
  const segmentsOp = last('segments');
  const isVideoOutput = outputDef.kind === 'video';

  if (!srcHasVideo && isVideoOutput) errors.push('Source has no video stream; choose MP3, WAV or OGG output format for audio-only media.');
  if (srcHasVideo && !isVideoOutput) {
    // Valid audio-only export from video; static validation already rejected video operations.
  }
  if (!srcHasAudio && (extractAudio || normalizeOp)) errors.push('Source has no audio stream for audio extraction/normalization.');
  if (!srcHasVideo && (thumbOp || sheetOp || segmentsOp || resizeOp || fpsOp || removeAudio)) {
    errors.push('This recipe includes video operations, but the source has no video stream.');
  }
  if (!srcHasVideo && !srcHasAudio) errors.push('Source contains neither a video nor an audio stream.');

  const startSec = trimOp ? Math.max(0, trimOp.params.startSec) : 0;
  const requestedEnd = trimOp && trimOp.params.endSec != null ? trimOp.params.endSec : srcDuration;
  const endSec = Math.min(requestedEnd, srcDuration);
  const trimmedDuration = round3(endSec - startSec);
  if (Number.isFinite(srcDuration) && srcDuration > 0) {
    if (startSec >= srcDuration - 0.01) errors.push(`Trim start ${startSec}s is at or beyond the source duration (${srcDuration.toFixed(2)}s).`);
    if (trimmedDuration <= 0.04) errors.push('Trimmed duration is empty or too short.');
  }
  if (errors.length) return { ok: false, errors, plan: null };

  const trim = { startSec, endSec: round3(endSec), outputDurationSec: trimmedDuration, clamped: requestedEnd > srcDuration + 0.001 };
  const inputSeekArgs = startSec > 0 ? ['-ss', String(round3(startSec))] : [];
  const outputDurationArgs = (startSec > 0 || (trimOp && trimOp.params.endSec != null) || trim.clamped) ? ['-t', String(trimmedDuration)] : [];
  const basePrefix = ['-hide_banner', '-y', ...inputSeekArgs, '-i', inputFile, ...outputDurationArgs];
  const metadataArgs = ['-map_metadata', '-1'];
  const loudnormFilter = normalizeOp ? `loudnorm=I=${normalizeOp.params.targetLufs}:TP=-1.5:LRA=11,aresample=48000` : null;
  const warnings = [];
  if (trim.clamped) warnings.push(`Trim end was clamped to the source duration (${srcDuration.toFixed(2)} s).`);

  const outputs = [];
  // Primary output
  if (isVideoOutput) {
    let targetW = Number(sourceMeta.width) || 0;
    let targetH = Number(sourceMeta.height) || 0;
    if (!(targetW > 0) || !(targetH > 0)) {
      errors.push('Video dimensions were not reported for the source; cannot plan video resize.');
      return { ok: false, errors, plan: null };
    }
    if (resizeOp) {
      const factor = Math.min(1, resizeOp.params.maxWidth / targetW, resizeOp.params.maxHeight / targetH);
      targetW = evenFloor(targetW * factor);
      targetH = evenFloor(targetH * factor);
    } else {
      targetW = evenFloor(targetW);
      targetH = evenFloor(targetH);
    }
    const expectedFps = fpsOp ? fpsOp.params.value : (Number.isFinite(sourceMeta.fps) && sourceMeta.fps > 0 ? sourceMeta.fps : null);
    const vf = [];
    if (resizeOp) vf.push(`scale=w='min(${resizeOp.params.maxWidth},iw)':h='min(${resizeOp.params.maxHeight},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`);
    if (fpsOp) vf.push(`fps=${fpsOp.params.value}`);
    const args = [...basePrefix, '-map', '0:v:0'];
    if (srcHasAudio) args.push('-map', '0:a:0');
    const outName = `primary.${outputDef.ext}`;
    if (vf.length) args.push('-vf', vf.join(','));
    if (container === 'mp4') {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(quality), '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
      if (segmentsOp) args.push('-force_key_frames', `expr:gte(t,n_forced*${segmentsOp.params.segmentSec})`);
    } else {
      args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '5', '-crf', String(quality), '-b:v', '0', '-pix_fmt', 'yuv420p', '-g', String(Math.max(1, Math.round((expectedFps || 24) * 2))));
    }
    if (removeAudio) {
      args.push('-an');
    } else if (srcHasAudio) {
      if (container === 'mp4') args.push('-c:a', 'aac', '-b:a', `${audioBitrate}k`);
      else args.push('-c:a', 'libopus', '-b:a', `${audioBitrate}k`, '-ar', '48000');
      if (loudnormFilter) args.push('-af', loudnormFilter);
    }
    args.push(...metadataArgs, outName);
    outputs.push({
      role: 'primary',
      file: outName,
      downloadName: `output.${outputDef.ext}`,
      mime: outputDef.mime,
      kind: 'video',
      container,
      expected: {
        kind: 'video',
        container,
        videoCodec: outputDef.videoCodec,
        audioCodec: srcHasAudio && !removeAudio ? outputDef.audioCodec : null,
        hasAudio: srcHasAudio && !removeAudio,
        width: targetW,
        height: targetH,
        fps: fpsOp ? fpsOp.params.value : null,
        durationSec: trimmedDuration,
        durationToleranceSec: 0.45,
      },
      args,
      sourceStartSec: startSec,
      sourceEndSec: round3(endSec),
    });
  } else {
    if (!srcHasAudio) { errors.push('Source has no audio stream.'); return { ok: false, errors, plan: null }; }
    const outName = `primary.${outputDef.ext}`;
    const args = [...basePrefix, '-vn', '-map', '0:a:0'];
    const codecArgs = audioCodecArgs(container, audioBitrate);
    if (loudnormFilter) args.push('-af', loudnormFilter);
    args.push(...codecArgs, ...metadataArgs, outName);
    outputs.push({
      role: 'primary',
      file: outName,
      downloadName: `output.${outputDef.ext}`,
      mime: outputDef.mime,
      kind: 'audio',
      container,
      expected: {
        kind: 'audio',
        container,
        audioCodec: outputDef.audioCodec,
        hasAudio: true,
        hasVideo: false,
        durationSec: trimmedDuration,
        durationToleranceSec: 0.45,
      },
      args,
      sourceStartSec: startSec,
      sourceEndSec: round3(endSec),
    });
  }

  // Audio sidecar for video outputs
  if (extractAudio) {
    const aDef = OUTPUT_FORMATS[extractAudio.params.container];
    const outName = `audio.${aDef.ext}`;
    const args = [...basePrefix, '-vn', '-map', '0:a:0'];
    if (loudnormFilter) args.push('-af', loudnormFilter);
    args.push(...audioCodecArgs(extractAudio.params.container, extractAudio.params.bitrateKbps), ...metadataArgs, outName);
    outputs.push({
      role: 'audio',
      file: outName,
      downloadName: `audio.${aDef.ext}`,
      mime: aDef.mime,
      kind: 'audio',
      container: extractAudio.params.container,
      expected: {
        kind: 'audio',
        container: extractAudio.params.container,
        audioCodec: aDef.audioCodec,
        hasAudio: true,
        hasVideo: false,
        durationSec: trimmedDuration,
        durationToleranceSec: 0.6,
      },
      args,
      sourceStartSec: startSec,
      sourceEndSec: round3(endSec),
    });
  }

  if (errors.length) return { ok: false, errors, plan: null };

  const primaryFile = outputs[0].file;
  const primaryExpected = outputs[0].expected;
  const outVideoW = primaryExpected.width || evenFloor(Number(sourceMeta.width) || 0);
  const outVideoH = primaryExpected.height || evenFloor(Number(sourceMeta.height) || 0);

  // Thumbnail
  if (thumbOp) {
    const atSec = thumbOp.params.atSec;
    if (atSec >= trimmedDuration - 0.01) { errors.push(`Thumbnail time ${atSec}s is outside the processed duration (${trimmedDuration.toFixed(2)}s).`); }
    else {
      const thumbH = evenFloor(thumbOp.params.width * (outVideoH / outVideoW));
      const file = 'thumb-0.png';
      outputs.push({
        role: 'thumbnail',
        file,
        downloadName: `thumbnail.png`,
        mime: 'image/png',
        kind: 'image',
        container: 'png',
        expected: { kind: 'image', format: 'png', width: thumbOp.params.width, height: thumbH, sourceTimeSec: round3(startSec + atSec), outputTimeSec: round3(atSec) },
        args: ['-hide_banner', '-y', '-ss', String(round3(atSec)), '-i', primaryFile, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${thumbOp.params.width}:-2`, '-update', '1', '-an', file],
        sourceTimeSec: round3(startSec + atSec),
      });
    }
  }

  // Contact sheet frames
  if (sheetOp) {
    const { intervalSec, columns, tileWidth } = sheetOp.params;
    const frameTimes = [];
    for (let t = 0; t < trimmedDuration - 0.05 && frameTimes.length <= LIMITS.maxContactFrames; t += intervalSec) {
      frameTimes.push(round3(t));
    }
    if (frameTimes.length === 0) frameTimes.push(0);
    if (frameTimes.length > LIMITS.maxContactFrames) {
      errors.push(`Contact sheet interval ${intervalSec}s would create more than ${LIMITS.maxContactFrames} frames for ${trimmedDuration.toFixed(1)}s of media; increase the interval.`);
    } else {
      const tileHeight = evenFloor(tileWidth * (outVideoH / outVideoW));
      const frames = frameTimes.map((outputSec, index) => {
        const sourceSec = round3(startSec + outputSec);
        return {
          index,
          outputTimeSec: outputSec,
          sourceTimeSec: sourceSec,
          label: formatLabelTime(sourceSec),
          pngFile: `frame-${String(index).padStart(2, '0')}.png`,
          args: ['-hide_banner', '-y', '-ss', String(outputSec), '-i', primaryFile, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${tileWidth}:-2`, '-update', '1', '-an', `frame-${String(index).padStart(2, '0')}.png`],
        };
      });
      outputs.push({
        role: 'contactSheet',
        file: 'contact-sheet.png',
        downloadName: 'contact-sheet.png',
        mime: 'image/png',
        kind: 'image',
        container: 'png',
        expected: { kind: 'contactSheet', columns, tileWidth, tileHeight, frames, outputDurationSec: trimmedDuration, sourceStartSec: startSec },
        frames,
      });
    }
  }

  // Segments
  if (segmentsOp) {
    const segmentSec = segmentsOp.params.segmentSec;
    const expectedCount = Math.max(1, Math.ceil((trimmedDuration - 0.05) / segmentSec));
    if (expectedCount > LIMITS.maxSegments) {
      errors.push(`Segment length ${segmentSec}s would produce ${expectedCount} segments (maximum ${LIMITS.maxSegments}); increase segment length.`);
    } else if (container !== 'mp4') {
      errors.push('Segment splitting is verified only for MP4 output.');
    } else {
      outputs.push({
        role: 'segments',
        filePattern: 'segment-%03d.mp4',
        downloadPattern: 'part-%03d.mp4',
        mime: 'video/mp4',
        kind: 'video',
        container: 'mp4',
        segmentSec,
        expectedCount,
        expected: { kind: 'video', container: 'mp4', videoCodec: 'h264', audioCodec: srcHasAudio && !removeAudio ? 'aac' : null, hasAudio: srcHasAudio && !removeAudio, durationToleranceSec: 0.45, sourceStartSec: startSec },
        args: ['-hide_banner', '-y', '-i', primaryFile, '-c', 'copy', '-map', '0', '-f', 'segment', '-segment_time', String(segmentSec), '-reset_timestamps', '1', 'segment-%03d.mp4'],
      });
    }
  }

  if (errors.length) return { ok: false, errors, plan: null };
  return {
    ok: true,
    errors: [],
    plan: {
      recipeId: recipe.id,
      recipeName: recipe.name,
      recipeHashInput: JSON.stringify({ ...recipe, operations: recipe.operations.map((o) => ({ ...o })) }),
      inputFile,
      outputDurationSec: trimmedDuration,
      trim,
      primary: outputs[0],
      sidecarAudio: outputs.find((o) => o.role === 'audio') || null,
      thumbnail: outputs.find((o) => o.role === 'thumbnail') || null,
      contactSheet: outputs.find((o) => o.role === 'contactSheet') || null,
      segments: outputs.find((o) => o.role === 'segments') || null,
      outputs,
      warnings,
      settings: {
        container,
        quality,
        audioBitrateKbps: audioBitrate,
        resize: resizeOp ? clone(resizeOp.params) : null,
        fps: fpsOp ? fpsOp.params.value : null,
        trim: clone(trim),
        removeAudio,
        normalizeAudio: normalizeOp ? clone(normalizeOp.params) : null,
        extractAudio: extractAudio ? clone(extractAudio.params) : null,
        deleted: disabled,
      },
    },
  };
}

function audioCodecArgs(container, bitrateKbps) {
  if (container === 'mp3') return ['-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`];
  if (container === 'wav') return ['-c:a', 'pcm_s16le'];
  if (container === 'ogg') return ['-c:a', 'libopus', '-b:a', `${bitrateKbps}k`, '-ar', '48000'];
  throw new Error(`Unsupported audio container ${container}`);
}

/** Expected simplified contact-sheet canvas dimensions; mirrored by app Canvas composer. */
export function contactSheetLayout({ columns, tileWidth, tileHeight, frameCount }) {
  const pad = 16;
  const gap = 12;
  const header = 34;
  const label = 24;
  const rows = Math.max(1, Math.ceil(frameCount / columns));
  const width = pad * 2 + columns * tileWidth + (columns - 1) * gap;
  const height = pad * 2 + header + rows * (tileHeight + label) + (rows - 1) * gap;
  return { width, height, pad, gap, header, label, rows };
}

/** Media signature checks independent of FFmpeg exit status. */
export function pngDimensions(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (u8.length < 24 || sig.some((b, i) => u8[i] !== b)) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (String.fromCharCode(u8[12], u8[13], u8[14], u8[15]) !== 'IHDR') return null;
  return { width: dv.getUint32(16, false), height: dv.getUint32(20, false) };
}

export function zipSafeName(name) {
  const base = String(name || 'file').replace(/^.*[\\/]/, '');
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'file';
}
export { round3 as roundSeconds };
