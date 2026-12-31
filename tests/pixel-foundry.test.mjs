import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXAMPLE_RECIPES,
  RECIPE_SCHEMA,
  buildAiRecipeJsonSchema,
  cloneRecipe,
  getEffectiveFormat,
  parseRecipe,
  recipeWarnings,
  uniqueArchiveNames,
  uniqueOutputNames,
  validateRecipe,
} from '../experiments/pixel-foundry/src/recipe.js';
import {
  detectImageFormat,
  parseImageInfo,
  stripJpegMetadata,
  stripMetadataBytes,
  stripPngMetadata,
  stripWebpMetadata,
} from '../experiments/pixel-foundry/src/image-info.js';
import { createZip, crc32 } from '../experiments/pixel-foundry/src/zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = path.join(ROOT, 'experiments', 'pixel-foundry', 'demo-images');
const demo = (name) => new Uint8Array(fs.readFileSync(path.join(DEMO, name)));

test('example recipes are valid declarative JSON and cover required workflows', () => {
  assert.equal(EXAMPLE_RECIPES.length, 4);
  const byId = Object.fromEntries(EXAMPLE_RECIPES.map((r) => [r.id, r]));
  for (const id of ['ecommerce-ready', 'website-performance', 'social-publishing', 'privacy-cleanup']) {
    assert.ok(byId[id], `missing example ${id}`);
    assert.deepEqual(validateRecipe(byId[id]), []);
    assert.equal(byId[id].schema, RECIPE_SCHEMA);
  }
  assert.ok(byId['ecommerce-ready'].operations.some((o) => o.type === 'canvas' && o.params.width === 1200));
  assert.ok(byId['website-performance'].operations.some((o) => o.type === 'resize' && o.params.width === 1600));
  assert.ok(byId['social-publishing'].operations.some((o) => o.type === 'watermarkText'));
  assert.ok(byId['privacy-cleanup'].operations.some((o) => o.type === 'metadata' && o.params.strip));
  assert.ok(byId['privacy-cleanup'].operations.some((o) => o.type === 'exifOrientation'));
});

test('recipe validation rejects executable/unknown fields and out-of-range params', () => {
  const base = cloneRecipe(EXAMPLE_RECIPES[0]);
  assert.equal(validateRecipe(base).length, 0);
  assert.ok(validateRecipe({ ...base, code: 'alert(1)' }).some((e) => /Unknown recipe field/.test(e)));
  assert.ok(validateRecipe({ ...base, schema: 'other/v1' }).some((e) => /Unsupported recipe schema/.test(e)));
  assert.ok(validateRecipe({ ...base, id: 'Bad ID!' }).length > 0);
  assert.ok(validateRecipe({ ...base, operations: [] }).length > 0);
  const badOp = cloneRecipe(base);
  badOp.operations[0] = { id: 'x', type: 'eval', enabled: true, params: {} };
  assert.ok(validateRecipe(badOp).some((e) => /unsupported operation type/.test(e)));
  const badParam = cloneRecipe(base);
  badParam.operations.push({ id: 'b', type: 'brightness', enabled: true, params: { value: 500 } });
  assert.ok(validateRecipe(badParam).some((e) => /brightness/.test(e)));
  const extraParam = cloneRecipe(base);
  extraParam.operations.push({ id: 'b', type: 'brightness', enabled: true, params: { value: 10, script: 'x' } });
  assert.ok(validateRecipe(extraParam).some((e) => /unknown parameter/.test(e)));
  const badColor = cloneRecipe(base);
  badColor.operations.find((o) => o.type === 'canvas').params.background = 'white; url(javascript:alert(1))';
  assert.ok(validateRecipe(badColor).some((e) => /background must be/.test(e)));
  const dataUrlBad = cloneRecipe(base);
  dataUrlBad.operations.push({ id: 'wm', type: 'watermarkImage', enabled: true, params: { imageDataUrl: 'https://evil.example/x.png', position: 'center', widthPercent: 20, opacity: 0.5, margin: 10 } });
  assert.ok(validateRecipe(dataUrlBad).some((e) => /imageDataUrl/.test(e)));
  assert.ok(validateRecipe({ ...base, operations: Array.from({ length: 25 }, (_, i) => ({ id: `op-${i}`, type: 'brightness', enabled: true, params: { value: 1 } })) }).some((e) => /Too many operations/.test(e)));
});

test('recipe parsing applies defaults, preserves disabled ops, and clones', () => {
  const raw = {
    schema: RECIPE_SCHEMA,
    id: 'partial',
    name: 'Partial recipe',
    operations: [{ type: 'format', enabled: false, params: { format: 'webp' } }, { type: 'metadata', params: { strip: true } }],
  };
  const res = parseRecipe(raw);
  assert.equal(res.ok, true);
  assert.equal(res.recipe.operations[0].enabled, false);
  assert.equal(res.recipe.operations[0].params.quality, 85);
  assert.equal(res.recipe.operations[0].id, 'op-format');
  assert.equal(res.recipe.operations[1].id, 'op-metadata');
  const copy = cloneRecipe(res.recipe);
  copy.operations[0].params.quality = 10;
  assert.equal(res.recipe.operations[0].params.quality, 85);
  const camel = parseRecipe({
    schema: RECIPE_SCHEMA,
    id: 'camel-defaults',
    name: 'Camel defaults',
    operations: [{ type: 'watermarkImage', enabled: true, params: {} }],
  });
  assert.equal(camel.ok, true, camel.errors.join(' '));
  assert.equal(camel.recipe.operations[0].id, 'op-watermark-image');
  assert.equal(camel.recipe.operations[0].params.position, 'bottom-right');
});

test('effective format and warnings reflect lossy/alpha/strip tradeoffs', () => {
  const ecom = EXAMPLE_RECIPES[0];
  assert.equal(getEffectiveFormat(ecom, 'image/jpeg').mime, 'image/webp');
  assert.equal(getEffectiveFormat(ecom, 'image/png').quality, 82);
  assert.equal(getEffectiveFormat(EXAMPLE_RECIPES[3], 'image/png').mime, 'image/png');
  const warnings = recipeWarnings(EXAMPLE_RECIPES[2], { mime: 'image/png', hasAlpha: true });
  const texts = warnings.map((w) => w.text).join(' | ');
  assert.match(texts, /JPEG has no transparency/);
  assert.match(texts, /Watermarks are baked/);
  assert.match(texts, /Crop removes pixels/);
  assert.match(recipeWarnings(ecom, { mime: 'image/png', hasAlpha: true }).map((w) => w.text).join(' '), /Metadata .* stripped/);
});

test('output and archive names resolve filename collisions deterministically', () => {
  const names = uniqueOutputNames([
    { name: 'photo.jpg', mime: 'image/webp' },
    { name: 'photo.png', mime: 'image/webp' },
    { name: 'photo.webp', mime: 'image/webp' },
    { name: 'odd name?.JPEG', mime: 'image/jpeg' },
  ]);
  assert.deepEqual(names, ['photo.webp', 'photo-2.webp', 'photo-3.webp', 'odd name_.jpg']);
  assert.deepEqual(uniqueArchiveNames(['photo.jpg', 'photo.jpg', 'photo.png', 'a/b.jpg']), ['photo.jpg', 'photo-2.jpg', 'photo.png', 'a_b.jpg']);
  assert.deepEqual(uniqueArchiveNames(['.hidden', '.hidden']), ['hidden', 'hidden-2']);
});

test('AI recipe schema is strict and enum-constrained', () => {
  const schema = buildAiRecipeJsonSchema();
  assert.equal(schema.name, 'pixel_foundry_recipe');
  assert.equal(schema.schema.additionalProperties, false);
  assert.equal(schema.schema.properties.operations.items.properties.type.enum.includes('watermarkText'), true);
  assert.equal(schema.schema.properties.operations.items.additionalProperties, false);
});

test('image header parser reads dimensions/format/EXIF/alpha for demo formats', () => {
  const studio = parseImageInfo(demo('studio-product.jpg'));
  assert.deepEqual([studio.format, studio.width, studio.height, studio.orientation, studio.hasAlpha], ['jpeg', 1200, 900, 1, false]);
  const gallery = parseImageInfo(demo('gallery-landscape.jpg'));
  assert.deepEqual([gallery.width, gallery.height, gallery.metadataKinds.length], [1600, 1067, 0]);
  const portrait = parseImageInfo(demo('portrait-card.png'));
  assert.deepEqual([portrait.format, portrait.width, portrait.height, portrait.hasAlpha], ['png', 900, 1200, true]);
  const lifestyle = parseImageInfo(demo('square-lifestyle.webp'));
  assert.deepEqual([lifestyle.format, lifestyle.width, lifestyle.height], ['webp', 800, 800]);
  const rotated = parseImageInfo(demo('exif-rotated.jpg'));
  assert.deepEqual([rotated.width, rotated.height, rotated.orientation], [640, 420, 6]);
  assert.ok(rotated.metadataKinds.includes('EXIF'));
});

test('malformed or unsupported headers are rejected', () => {
  assert.equal(detectImageFormat(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), null);
  assert.throws(() => parseImageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), /Malformed JPEG|missing frame/);
  assert.throws(() => parseImageInfo(new TextEncoder().encode('not an image at all')), /Unsupported or malformed/);
  const truncatedPng = new Uint8Array(demo('portrait-card.png').slice(0, 20));
  assert.throws(() => parseImageInfo(truncatedPng), /Malformed PNG/);
});

test('metadata scrubbers remove EXIF/XMP/text chunks while preserving image bytes', () => {
  const original = demo('exif-rotated.jpg');
  assert.ok(parseImageInfo(original).metadataKinds.includes('EXIF'));
  const stripped = stripMetadataBytes(original, 'image/jpeg');
  assert.equal(detectImageFormat(stripped).format, 'jpeg');
  assert.equal(parseImageInfo(stripped).orientation, 1);
  assert.deepEqual(parseImageInfo(stripped).metadataKinds, []);
  assert.ok(stripped.length < original.length);
  // Output still decodable: SOI + EOI markers preserved
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  const png = demo('portrait-card.png');
  assert.equal(stripPngMetadata(png).length > 0, true);
  const webp = demo('square-lifestyle.webp');
  const strippedWebp = stripWebpMetadata(webp);
  const info = parseImageInfo(strippedWebp);
  assert.deepEqual([info.width, info.height, info.format], [800, 800, 'webp']);
  assert.equal(strippedWebp[0], 0x52);
  assert.equal(strippedWebp[8], 0x57);
});

test('ZIP writer emits stored entries with valid CRC and central directory', () => {
  const a = new TextEncoder().encode('hello pixel foundry');
  const b = new Uint8Array([0, 1, 2, 3, 255]);
  const zip = createZip([{ name: 'processed/a.txt', data: a }, { name: 'originals/b.bin', data: b }], { date: new Date('2026-01-02T03:04:06Z') });
  assert.equal(crc32(a), 0xa758a461);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 2); // entries
  const text = Buffer.from(zip).toString('latin1');
  assert.ok(text.includes('processed/a.txt'));
  assert.ok(text.includes('originals/b.bin'));
});
