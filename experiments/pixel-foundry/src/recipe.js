/**
 * Pure recipe model, validation, warnings, and output naming for Pixel Foundry.
 * A recipe is declarative JSON only — never executable code.
 */
export const RECIPE_SCHEMA = 'wasmtastic.pixelfoundry-recipe/v0.1';
export const MAX_OPERATIONS = 20;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 10000;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_BATCH_FILES = 300;
export const MAX_WATERMARK_DATA_URL_CHARS = 700_000;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const POSITIONS = ['center', 'top', 'left', 'right', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];

export const OPERATION_TYPES = [
  'exifOrientation',
  'rotate',
  'crop',
  'resize',
  'canvas',
  'pad',
  'brightness',
  'contrast',
  'saturation',
  'sharpen',
  'watermarkText',
  'watermarkImage',
  'format',
  'metadata',
];

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isHex = (v) => typeof v === 'string' && COLOR_RE.test(v);

export const OPERATION_DEFS = {
  exifOrientation: {
    label: 'EXIF orientation normalization',
    engine: 'native',
    defaults: {},
    validate: () => null,
  },
  rotate: {
    label: 'Rotate / flip',
    engine: 'native',
    defaults: { degrees: 0, flipH: false, flipV: false },
    validate: (p) => {
      if (![0, 90, 180, 270].includes(p.degrees)) return 'degrees must be 0, 90, 180 or 270';
      if (typeof p.flipH !== 'boolean' || typeof p.flipV !== 'boolean') return 'flipH and flipV must be booleans';
      return null;
    },
  },
  crop: {
    label: 'Crop to aspect / dimensions',
    engine: 'native',
    defaults: { aspectRatio: 'free', width: 1000, height: 1000, anchor: 'center' },
    validate: (p) => {
      if (!['free', '1:1', '4:5', '3:2', '16:9'].includes(p.aspectRatio)) return 'aspectRatio must be free, 1:1, 4:5, 3:2 or 16:9';
      if (p.aspectRatio === 'free') {
        if (!isInt(p.width) || p.width < 1 || p.width > MAX_IMAGE_DIMENSION) return `width must be integer 1..${MAX_IMAGE_DIMENSION}`;
        if (!isInt(p.height) || p.height < 1 || p.height > MAX_IMAGE_DIMENSION) return `height must be integer 1..${MAX_IMAGE_DIMENSION}`;
      }
      if (!POSITIONS.includes(p.anchor)) return 'anchor is invalid';
      return null;
    },
  },
  resize: {
    label: 'Resize',
    engine: 'native',
    defaults: { width: 1600, height: 1600, preserveAspect: true, maxOnly: true },
    validate: (p) => {
      if (!isInt(p.width) || p.width < 1 || p.width > MAX_IMAGE_DIMENSION) return `width must be integer 1..${MAX_IMAGE_DIMENSION}`;
      if (!isInt(p.height) || p.height < 1 || p.height > MAX_IMAGE_DIMENSION) return `height must be integer 1..${MAX_IMAGE_DIMENSION}`;
      if (typeof p.preserveAspect !== 'boolean' || typeof p.maxOnly !== 'boolean') return 'preserveAspect/maxOnly must be booleans';
      return null;
    },
  },
  canvas: {
    label: 'Fit / pad canvas',
    engine: 'native',
    defaults: { width: 1200, height: 1200, mode: 'contain', background: '#ffffff' },
    validate: (p) => {
      if (!isInt(p.width) || p.width < 1 || p.width > MAX_IMAGE_DIMENSION) return `width must be integer 1..${MAX_IMAGE_DIMENSION}`;
      if (!isInt(p.height) || p.height < 1 || p.height > MAX_IMAGE_DIMENSION) return `height must be integer 1..${MAX_IMAGE_DIMENSION}`;
      if (!['contain', 'cover'].includes(p.mode)) return 'mode must be contain or cover';
      if (!isHex(p.background)) return 'background must be #RRGGBB';
      return null;
    },
  },
  pad: {
    label: 'Uniform background padding',
    engine: 'native',
    defaults: { amount: 32, color: '#ffffff' },
    validate: (p) => {
      if (!isInt(p.amount) || p.amount < 0 || p.amount > 2000) return 'amount must be integer 0..2000';
      if (!isHex(p.color)) return 'color must be #RRGGBB';
      return null;
    },
  },
  brightness: {
    label: 'Brightness (Photon WASM)',
    engine: 'photon',
    defaults: { value: 0 },
    validate: (p) => (isNum(p.value) && p.value >= -100 && p.value <= 100 ? null : 'value must be number -100..100'),
  },
  contrast: {
    label: 'Contrast (Photon WASM)',
    engine: 'photon',
    defaults: { value: 0 },
    validate: (p) => (isNum(p.value) && p.value >= -100 && p.value <= 100 ? null : 'value must be number -100..100'),
  },
  saturation: {
    label: 'Saturation (Photon WASM)',
    engine: 'photon',
    defaults: { value: 0 },
    validate: (p) => (isNum(p.value) && p.value >= -100 && p.value <= 100 ? null : 'value must be number -100..100'),
  },
  sharpen: {
    label: 'Sharpen (Photon WASM)',
    engine: 'photon',
    defaults: { amount: 0 },
    validate: (p) => (isNum(p.amount) && p.amount >= 0 && p.amount <= 100 ? null : 'amount must be number 0..100'),
  },
  watermarkText: {
    label: 'Text watermark',
    engine: 'native',
    defaults: { text: 'PIXEL FOUNDRY', position: 'bottom-right', fontSize: 32, color: '#ffffff', opacity: 0.8, margin: 24 },
    validate: (p) => {
      if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 80) return 'text must be 1..80 characters';
      if (!POSITIONS.includes(p.position)) return 'position is invalid';
      if (!isInt(p.fontSize) || p.fontSize < 10 || p.fontSize > 200) return 'fontSize must be integer 10..200';
      if (!isHex(p.color)) return 'color must be #RRGGBB';
      if (!isNum(p.opacity) || p.opacity < 0 || p.opacity > 1) return 'opacity must be 0..1';
      if (!isInt(p.margin) || p.margin < 0 || p.margin > 500) return 'margin must be integer 0..500';
      return null;
    },
  },
  watermarkImage: {
    label: 'Image watermark',
    engine: 'native',
    defaults: { imageDataUrl: null, position: 'bottom-right', widthPercent: 18, opacity: 0.75, margin: 20 },
    validate: (p) => {
      if (p.imageDataUrl !== null && p.imageDataUrl !== undefined) {
        if (typeof p.imageDataUrl !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(p.imageDataUrl)) {
          return 'imageDataUrl must be a PNG/JPEG/WebP data URL';
        }
        if (p.imageDataUrl.length > MAX_WATERMARK_DATA_URL_CHARS) return 'watermark image is too large (max ~512 KiB)';
      }
      if (!POSITIONS.includes(p.position)) return 'position is invalid';
      if (!isNum(p.widthPercent) || p.widthPercent < 5 || p.widthPercent > 100) return 'widthPercent must be 5..100';
      if (!isNum(p.opacity) || p.opacity < 0 || p.opacity > 1) return 'opacity must be 0..1';
      if (!isInt(p.margin) || p.margin < 0 || p.margin > 500) return 'margin must be integer 0..500';
      return null;
    },
  },
  format: {
    label: 'Output format & compression',
    engine: 'native',
    defaults: { format: 'original', quality: 85, background: '#ffffff' },
    validate: (p) => {
      if (!['original', 'jpeg', 'png', 'webp'].includes(p.format)) return 'format must be original, jpeg, png or webp';
      if (!isInt(p.quality) || p.quality < 1 || p.quality > 100) return 'quality must be integer 1..100';
      if (!isHex(p.background)) return 'background must be #RRGGBB';
      return null;
    },
  },
  metadata: {
    label: 'Metadata stripping',
    engine: 'native',
    defaults: { strip: true },
    validate: (p) => (typeof p.strip === 'boolean' ? null : 'strip must be boolean'),
  },
};

export function opIdBase(type) {
  return `op-${String(type).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`;
}

function newOpId(type, existing) {
  let base = opIdBase(type);
  if (!existing.has(base)) return base;
  let n = 2;
  while (existing.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

export function parseRecipe(raw, { fillDefaults = true } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, recipe: null, errors: ['Recipe must be a JSON object.'] };
  const allowedTop = new Set(['schema', 'id', 'name', 'description', 'operations', 'createdWith', 'createdAt']);
  for (const key of Object.keys(raw)) if (!allowedTop.has(key)) errors.push(`Unknown recipe field "${key}".`);
  if (raw.schema !== RECIPE_SCHEMA) errors.push(`Unsupported recipe schema "${raw.schema}" (expected ${RECIPE_SCHEMA}).`);
  if (typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.id)) errors.push('Recipe id must be lowercase letters, numbers and hyphens (max 64).');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push('Recipe name must be 1..120 characters.');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 500)) errors.push('Description must be a string (max 500 characters).');
  if (!Array.isArray(raw.operations) || raw.operations.length === 0) {
    errors.push('operations must be a non-empty array.');
  } else if (raw.operations.length > MAX_OPERATIONS) {
    errors.push(`Too many operations (max ${MAX_OPERATIONS}).`);
  }
  const operations = [];
  const seenIds = new Set();
  if (Array.isArray(raw.operations)) {
    raw.operations.forEach((op, idx) => {
      if (!op || typeof op !== 'object' || Array.isArray(op)) {
        errors.push(`operations[${idx}] must be an object.`);
        return;
      }
      for (const key of Object.keys(op)) if (!['id', 'type', 'enabled', 'params'].includes(key)) errors.push(`operations[${idx}]: unknown field "${key}".`);
      if (!OPERATION_TYPES.includes(op.type)) {
        errors.push(`operations[${idx}]: unsupported operation type "${op.type}".`);
        return;
      }
      const def = OPERATION_DEFS[op.type];
      if (op.enabled !== undefined && typeof op.enabled !== 'boolean') errors.push(`operations[${idx}].enabled must be boolean.`);
      const enabled = op.enabled !== false;
      if (!op.params || typeof op.params !== 'object' || Array.isArray(op.params)) {
        errors.push(`operations[${idx}].params must be an object.`);
        return;
      }
      for (const key of Object.keys(op.params)) {
        if (!(key in def.defaults) && !(op.type === 'watermarkImage' && key === 'imageDataUrl')) {
          errors.push(`operations[${idx}].params: unknown parameter "${key}" for ${op.type}.`);
        }
      }
      const params = { ...def.defaults };
      for (const [k, v] of Object.entries(op.params)) {
        if (v !== undefined) params[k] = v;
      }
      const paramError = def.validate(params);
      if (paramError) errors.push(`operations[${idx}] (${op.type}): ${paramError}`);
      let id = op.id;
      if (id !== undefined) {
        if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
          errors.push(`operations[${idx}].id is invalid.`);
        } else if (seenIds.has(id)) {
          errors.push(`operations[${idx}].id "${id}" is duplicated.`);
        }
      } else {
        id = newOpId(op.type, seenIds);
      }
      if (id) seenIds.add(id);
      operations.push({ id: id || `op-${idx}`, type: op.type, enabled, params });
    });
  }
  if (raw.createdWith !== undefined) {
    if (!raw.createdWith || typeof raw.createdWith !== 'object' || Array.isArray(raw.createdWith)) errors.push('createdWith must be an object.');
    else {
      for (const key of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(key)) errors.push(`createdWith: unknown field "${key}".`);
      if (!['manual', 'ai-assisted', 'example', 'imported'].includes(raw.createdWith.mode)) errors.push('createdWith.mode is invalid.');
    }
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('createdAt must be an ISO timestamp.');
  if (errors.length) return { ok: false, recipe: null, errors };
  const recipe = {
    schema: RECIPE_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    operations,
  };
  if (raw.createdWith) recipe.createdWith = { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null };
  if (raw.createdAt) recipe.createdAt = raw.createdAt;
  return { ok: true, recipe, errors: [] };
}

export function validateRecipe(raw) {
  const res = parseRecipe(raw);
  return res.ok ? [] : res.errors;
}

export function cloneRecipe(recipe) {
  return JSON.parse(JSON.stringify(recipe));
}

export function makeRecipe({ id, name, description = '', operations, createdWith = { mode: 'manual', model: null } }) {
  const res = parseRecipe({
    schema: RECIPE_SCHEMA,
    id: id || slugify(name),
    name,
    description,
    operations,
    createdWith,
    createdAt: new Date().toISOString(),
  });
  if (!res.ok) throw new Error(res.errors.join(' '));
  return res.recipe;
}

export function slugify(value) {
  return (
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || `recipe-${Date.now()}`
  );
}

export function op(id, type, enabled, params = {}) {
  return { id, type, enabled, params };
}

export const EXAMPLE_RECIPES = [
  parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'ecommerce-ready',
    name: 'E-commerce ready',
    description: 'Square 1200px canvas with white padding, orientation fixed, WebP optimization and metadata removed.',
    operations: [
      op('exif', 'exifOrientation', true),
      op('canvas', 'canvas', true, { width: 1200, height: 1200, mode: 'contain', background: '#ffffff' }),
      op('format', 'format', true, { format: 'webp', quality: 82, background: '#ffffff' }),
      op('metadata', 'metadata', true, { strip: true }),
    ],
    createdWith: { mode: 'example', model: null },
  }).recipe,
  parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'website-performance',
    name: 'Website performance',
    description: 'Maximum 1600px width, compressed WebP output, metadata removed.',
    operations: [
      op('exif', 'exifOrientation', true),
      op('resize', 'resize', true, { width: 1600, height: 1600, preserveAspect: true, maxOnly: true }),
      op('format', 'format', true, { format: 'webp', quality: 75, background: '#ffffff' }),
      op('metadata', 'metadata', true, { strip: true }),
    ],
    createdWith: { mode: 'example', model: null },
  }).recipe,
  parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'social-publishing',
    name: 'Social publishing',
    description: '4:5 crop, 1080×1350 padded canvas, optional text watermark, JPEG output.',
    operations: [
      op('exif', 'exifOrientation', true),
      op('crop', 'crop', true, { aspectRatio: '4:5', width: 1080, height: 1350, anchor: 'center' }),
      op('canvas', 'canvas', true, { width: 1080, height: 1350, mode: 'contain', background: '#1a1714' }),
      op('wtext', 'watermarkText', true, { text: 'PIXEL FOUNDRY', position: 'bottom-right', fontSize: 34, color: '#f1e9da', opacity: 0.78, margin: 32 }),
      op('format', 'format', true, { format: 'jpeg', quality: 85, background: '#1a1714' }),
      op('metadata', 'metadata', true, { strip: true }),
    ],
    createdWith: { mode: 'example', model: null },
  }).recipe,
  parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'privacy-cleanup',
    name: 'Privacy cleanup',
    description: 'Normalize EXIF orientation, retain original proportions, keep original format, remove metadata.',
    operations: [
      op('exif', 'exifOrientation', true),
      op('format', 'format', true, { format: 'original', quality: 92, background: '#ffffff' }),
      op('metadata', 'metadata', true, { strip: true }),
    ],
    createdWith: { mode: 'example', model: null },
  }).recipe,
];

export function enabledOps(recipe) {
  return recipe.operations.filter((o) => o.enabled);
}

export function getEffectiveFormat(recipe, sourceMime) {
  const formatOps = enabledOps(recipe).filter((o) => o.type === 'format');
  const fmt = formatOps.length ? formatOps[formatOps.length - 1].params : { format: 'original', quality: 85, background: '#ffffff' };
  let mime = sourceMime;
  if (fmt.format === 'jpeg') mime = 'image/jpeg';
  else if (fmt.format === 'png') mime = 'image/png';
  else if (fmt.format === 'webp') mime = 'image/webp';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) mime = 'image/png';
  return { ...fmt, mime };
}

export function recipeWarnings(recipe, sourceInfo = {}) {
  const warnings = [];
  const ops = enabledOps(recipe);
  const fmt = getEffectiveFormat(recipe, sourceInfo.mime || 'image/jpeg');
  for (const o of ops) {
    if (o.type === 'crop') warnings.push({ level: 'caution', text: 'Crop removes pixels outside the selected region (destructive).' });
    if (o.type === 'resize' && !o.params.preserveAspect) warnings.push({ level: 'caution', text: 'Resize without aspect-ratio preservation distorts proportions.' });
    if (o.type === 'canvas' && o.params.mode === 'cover') warnings.push({ level: 'caution', text: 'Cover fit crops edges to fill the target canvas.' });
    if (o.type === 'sharpen' && o.params.amount > 0) warnings.push({ level: 'note', text: 'Sharpening is baked into output pixels.' });
    if (o.type === 'watermarkText' || o.type === 'watermarkImage') warnings.push({ level: 'caution', text: 'Watermarks are baked into output pixels and cannot be removed later.' });
    if (o.type === 'metadata' && o.params.strip) warnings.push({ level: 'note', text: 'Metadata (EXIF/XMP/comments) will be stripped from output.' });
    if (o.type === 'metadata' && !o.params.strip) warnings.push({ level: 'caution', text: 'Browser canvas re-encoding does not preserve source metadata; strip=false cannot retain original EXIF/XMP.' });
    if (o.type === 'watermarkImage' && !o.params.imageDataUrl) warnings.push({ level: 'caution', text: 'Image watermark is enabled but no watermark image is attached; processing will fail until one is added.' });
  }
  if (sourceInfo.hasAlpha && fmt.mime === 'image/jpeg') warnings.push({ level: 'caution', text: 'JPEG has no transparency; transparent pixels will be flattened onto the output background color.' });
  if (fmt.mime === 'image/jpeg' || fmt.mime === 'image/webp') {
    if (fmt.quality < 100) warnings.push({ level: 'note', text: `${fmt.mime.split('/')[1].toUpperCase()} quality ${fmt.quality} is lossy compression.` });
  }
  if (sourceInfo.mime === 'image/png' && fmt.mime !== 'image/png' && fmt.mime !== 'image/webp') warnings.push({ level: 'caution', text: 'PNG transparency cannot be preserved in JPEG output.' });
  return warnings;
}

export function uniqueOutputNames(items) {
  // items: [{ name, mime }] -> array of unique output names in same order.
  const used = new Set();
  const extFor = (mime, originalName) => {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/png') return 'png';
    if (mime === 'image/webp') return 'webp';
    const m = /\.([a-z0-9]{1,5})$/i.exec(originalName || '');
    return (m ? m[1] : 'png').toLowerCase();
  };
  return items.map((item) => {
    const base = String(item.name || 'image').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'image';
    const ext = extFor(item.mime, item.name);
    let candidate = `${base}.${ext}`;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${n}.${ext}`;
      n += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function uniqueArchiveNames(names) {
  const used = new Set();
  return names.map((rawName) => {
    const safe = String(rawName || 'file')
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_')
      .replace(/^\.+/, '')
      .trim() || 'file';
    const dot = safe.lastIndexOf('.');
    const base = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : '';
    let candidate = `${base}${ext}`;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${n}${ext}`;
      n += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function buildAiRecipeJsonSchema() {
  const allParams = {};
  for (const def of Object.values(OPERATION_DEFS)) {
    for (const [k, v] of Object.entries(def.defaults)) {
      if (allParams[k]) continue;
      if (typeof v === 'boolean') allParams[k] = { type: 'boolean' };
      else if (typeof v === 'number') allParams[k] = { type: 'number' };
      else if (v === null) allParams[k] = { type: ['string', 'null'] };
      else allParams[k] = { type: 'string' };
    }
  }
  return {
    name: 'pixel_foundry_recipe',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description', 'operations'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 120 },
        description: { type: 'string', minLength: 5, maxLength: 500 },
        operations: {
          type: 'array',
          minItems: 1,
          maxItems: 14,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'enabled', 'params'],
            properties: {
              type: { type: 'string', enum: OPERATION_TYPES },
              enabled: { type: 'boolean' },
              params: {
                type: 'object',
                additionalProperties: false,
                properties: allParams,
              },
            },
          },
        },
      },
    },
  };
}
