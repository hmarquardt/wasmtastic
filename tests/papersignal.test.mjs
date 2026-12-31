import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  EXTRACT_SCHEMA,
  FIELD_TYPES,
  RECIPE_SCHEMA,
  defaultValueRecipe,
  parseRecipe,
  slugify,
} from '../experiments/papersignal/src/recipe.js';
import {
  FEATURE_DIM,
  TOKEN_BUCKETS,
  extractTextFeatures,
  fnv1a,
} from '../experiments/papersignal/src/features.js';
import {
  approveField,
  classifyByRules,
  effectiveExportFields,
  extractFields,
  normalizeFieldValue,
  parseMoney,
  resolveClassification,
  validateExtraction,
} from '../experiments/papersignal/src/extract.js';
import {
  clampRect,
  detectSensitiveRegions,
  normalizeDragRect,
  redactionStats,
  selectedRedactionBoxes,
} from '../experiments/papersignal/src/redaction.js';
import {
  buildFlattenedPdf,
  bytesToBase64,
  base64ToBytes,
  stripJpegMetadata,
  stripPngMetadata,
  verifyFlattenedPdf,
} from '../experiments/papersignal/src/pdf-writer.js';
import {
  characterErrorRate,
  evaluateCorpus,
  levenshtein,
  wordErrorRate,
} from '../experiments/papersignal/src/metrics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PS = path.join(ROOT, 'experiments', 'papersignal');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const defaultRecipe = () => {
  const parsed = parseRecipe(defaultValueRecipe());
  assert.equal(parsed.ok, true, parsed.errors.join(' '));
  return parsed.recipe;
};
const line = (text, page = 1, y = 0.1, confidence = 1) => ({
  id: `p${page}-l-${y}`,
  page,
  text,
  confidence,
  bbox: { x: 0.08, y, w: 0.8, h: 0.03 },
  source: 'ocr',
});

test('Paper Signal recipe schema validates default and rejects unsafe or unknown fields', () => {
  const recipe = defaultRecipe();
  assert.equal(recipe.schema, RECIPE_SCHEMA);
  assert.equal(recipe.outputSchema, EXTRACT_SCHEMA);
  assert.ok(recipe.fields.length >= 8);
  assert.ok(recipe.redaction.patterns.length >= 6);
  assert.ok(recipe.fields.every((f) => FIELD_TYPES.includes(f.type)));

  const wrongSchema = defaultValueRecipe();
  wrongSchema.schema = 'wasmtastic.papersignal-recipe/v9';
  assert.equal(parseRecipe(wrongSchema).ok, false);

  const extraTop = defaultValueRecipe();
  extraTop.executable = 'process.exit()';
  const extraRes = parseRecipe(extraTop);
  assert.equal(extraRes.ok, false);
  assert.ok(extraRes.errors.some((e) => e.includes('unknown field')));

  const nested = defaultValueRecipe();
  nested.fields[1].patterns[0].regex = '(a+)+b';
  const nestedRes = parseRecipe(nested);
  assert.equal(nestedRes.ok, false);
  assert.ok(nestedRes.errors.some((e) => e.includes('nested quantifiers')));

  const badFlags = defaultValueRecipe();
  badFlags.fields[1].patterns[0].flags = 'g';
  assert.equal(parseRecipe(badFlags).ok, false);

  const badRedaction = defaultValueRecipe();
  badRedaction.redaction.patterns[0].regex = '[unterminated';
  assert.equal(parseRecipe(badRedaction).ok, false);

  const emptyRules = defaultValueRecipe();
  emptyRules.classification.rules = [];
  assert.equal(parseRecipe(emptyRules).ok, false);

  const firstHeaderMoney = defaultValueRecipe();
  firstHeaderMoney.fields[0] = { id: 'vendor', label: 'Vendor', type: 'money', strategy: 'firstHeader', patterns: [] };
  assert.equal(parseRecipe(firstHeaderMoney).ok, false);

  const badCategory = defaultValueRecipe();
  badCategory.classification.rules[0].category = 'memo';
  assert.equal(parseRecipe(badCategory).ok, false);

  assert.equal(slugify('Invoice #42 / Draft!'), 'invoice-42-draft');
});

test('Paper Signal feature extractor matches the Python training spec', () => {
  assert.equal(FEATURE_DIM, 108);
  assert.equal(TOKEN_BUCKETS, 96);
  assert.equal(fnv1a('invoice'), 1519411472);
  const sample = 'INVOICE\nInvoice No: INV-2026-0142\nSubtotal: 1250.00\nTax: 100.00\nTotal: 1350.00\nCurrency: USD\nbilling@northwind-paper.example';
  const vec = extractTextFeatures(sample);
  const expected = [0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.693147, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.098612, 0.0, 0.0, 0.0, 0.0, 0.0, 1.386294, 0.0, 0.0, 1.098612, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.098612, 0.693147, 1.098612, 0.0, 0.0, 0.0, 0.0, 0.0, 0.124, 0.35, 1.008065, 0.6, 0.714286, 0.256757, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0];
  assert.equal(vec.length, expected.length);
  for (let i = 0; i < expected.length; i += 1) assert.ok(Math.abs(vec[i] - expected[i]) < 1e-5, `feature ${i}: ${vec[i]} vs ${expected[i]}`);
  const empty = Array.from(extractTextFeatures(''));
  assert.equal(empty.length, 108);
  assert.deepEqual(empty.slice(0, 97), new Array(97).fill(0));
  assert.ok(Math.abs(empty[97] - 0.05) < 1e-6, 'empty text keeps the Python line-count feature (1/20)');
  assert.deepEqual(empty.slice(98), new Array(10).fill(0));
});

test('Paper Signal classification exposes rules, model and honest hybrid uncertainty', () => {
  const recipe = defaultRecipe();
  const invoiceText = 'NORTHWIND PAPER CO.\nINVOICE\nInvoice No: INV-2026-0142\nInvoice Date: 2026-03-14\nBill To: Cascade Coffee Roasters\nSubtotal: 1250.00\nTax: 100.00\nTotal: 1350.00';
  const rules = classifyByRules(invoiceText, recipe.classification);
  assert.equal(rules.label, 'invoice');
  assert.ok(rules.confidence > 0.5);

  const uninit = resolveClassification({ model: null, rules, classification: recipe.classification });
  assert.equal(uninit.category, 'invoice');
  assert.equal(uninit.source, 'rules');
  assert.equal(uninit.modelDecision, null);
  assert.match(uninit.note, /not initialized/i);

  const modelUninit = resolveClassification({ model: null, rules, classification: { ...recipe.classification, mode: 'model' } });
  assert.equal(modelUninit.category, 'unknown');
  assert.equal(modelUninit.source, 'uninitialized');

  const agree = resolveClassification({
    model: { label: 'invoice', confidence: 0.94 },
    rules,
    classification: recipe.classification,
  });
  assert.equal(agree.category, 'invoice');
  assert.equal(agree.source, 'hybrid-model');
  assert.equal(agree.modelDecision.label, 'invoice');
  assert.equal(agree.uncertain, false);

  const disagreeLowModel = resolveClassification({
    model: { label: 'general_document', confidence: 0.44 },
    rules,
    classification: recipe.classification,
  });
  assert.equal(disagreeLowModel.category, 'invoice');
  assert.equal(disagreeLowModel.source, 'hybrid-rules');
  assert.match(disagreeLowModel.note, /rule cues supported/);

  const wrongHighModel = resolveClassification({
    model: { label: 'statement', confidence: 0.9 },
    rules,
    classification: recipe.classification,
  });
  assert.equal(wrongHighModel.category, 'statement');
  assert.equal(wrongHighModel.source, 'hybrid-model');

  const belowThreshold = resolveClassification({
    model: { label: 'invoice', confidence: 0.4 },
    rules: { label: 'unknown', confidence: 0, margin: 0, matched: [], scores: [] },
    classification: { ...recipe.classification, mode: 'model' },
  });
  assert.equal(belowThreshold.category, 'unknown');
  assert.equal(belowThreshold.uncertain, true);
  assert.equal(belowThreshold.modelDecision.label, 'unknown');
});

test('Paper Signal extraction never invents missing fields and flags conflicts/mismatches', () => {
  const recipe = defaultRecipe();
  const lines = [
    line('NORTHWIND PAPER CO.', 1, 0.05),
    line('INVOICE', 1, 0.1),
    line('Invoice No: INV-2026-0142', 1, 0.15),
    line('Invoice Date: 2026-03-14', 1, 0.2),
    line('Subtotal: 200.00', 1, 0.5),
    line('Tax: 20.00', 1, 0.55),
    line('Total: 250.00', 1, 0.6),
    line('Currency: USD', 1, 0.65),
  ];
  const fields = extractFields(lines, recipe);
  assert.equal(fields.vendor.value, 'NORTHWIND PAPER CO.');
  assert.equal(fields.invoice_number.value, 'INV-2026-0142');
  assert.equal(fields.document_date.value, '2026-03-14');
  assert.equal(fields.po_number.status, 'missing');
  assert.equal(fields.po_number.value, null);
  assert.equal(fields.po_number.candidates.length, 0);
  assert.equal(fields.subtotal.value, '200.00');
  assert.equal(fields.total.value, '250.00');
  assert.equal(fields.total.source.page, 1);
  assert.ok(fields.total.source.bbox.w > 0);
  assert.match(fields.total.source.sourceText, /Total: 250\.00/);

  let validation = validateExtraction(fields, recipe);
  assert.equal(validation.conflicts.length, 1);
  assert.equal(validation.conflicts[0].code, 'total_mismatch');
  assert.deepEqual(validation.unresolvedConflictFields.sort(), ['subtotal', 'tax', 'total']);

  for (const f of Object.values(fields)) {
    f.inputValue = f.value ?? '';
    f.sourceValue = f.inputValue;
  }
  fields.subtotal.approved = true;
  fields.subtotal.approvedValue = '200.00';
  fields.total.approved = true;
  fields.total.approvedValue = '250.00';
  validation = validateExtraction(fields, recipe);
  assert.equal(fields.subtotal.approved, false, 'conflict auto-unapproves blocked fields');
  assert.equal(fields.total.approved, false);
  assert.equal(approveField(fields.po_number, recipe), false, 'missing/empty field cannot be approved');

  // Manual correction resolves the total mismatch and allows approval.
  fields.total.inputValue = '220.00';
  fields.total.edited = true;
  validation = validateExtraction(fields, recipe);
  assert.equal(validation.conflicts.length, 0);
  assert.equal(approveField(fields.total, recipe), true);
  assert.equal(fields.total.approved, true);
  assert.equal(fields.total.approvedValue, '220.00');

  const exportFields = effectiveExportFields(fields, recipe);
  assert.equal(exportFields.po_number.value, null);
  assert.equal(exportFields.po_number.approved, false);
  assert.equal(exportFields.total.approved, true);
  assert.equal(exportFields.total.source, 'manual_edit');

  // Multiple distinct candidates are a conflict and not silently chosen.
  const conflictLines = [
    line('INVOICE', 1, 0.05),
    line('Invoice No: INV-2026-0001', 1, 0.1),
    line('Invoice No: INV-2026-0002', 1, 0.15),
  ];
  const conflicted = extractFields(conflictLines, recipe);
  assert.equal(conflicted.invoice_number.status, 'conflict');
  assert.equal(conflicted.invoice_number.value, null);
  assert.equal(conflicted.invoice_number.candidates.length, 2);
  const cVal = validateExtraction(conflicted, recipe);
  assert.ok(cVal.conflicts.some((c) => c.code === 'field_candidates_conflict'));
});

test('Paper Signal money/date/currency normalization handles OCR comma decimals', () => {
  assert.equal(normalizeFieldValue('310,00', 'money'), '310.00');
  assert.equal(normalizeFieldValue('1,250.00', 'money'), '1250.00');
  assert.equal(normalizeFieldValue('  usd ', 'currency'), 'USD');
  assert.equal(normalizeFieldValue('inv-9', 'code'), 'INV-9');
  assert.equal(parseMoney('310,00'), 310);
  assert.equal(parseMoney('$1,250.00'), 1250);
  assert.equal(parseMoney('n/a'), null);
  const recipe = defaultRecipe();
  const fields = extractFields([line('Subtotal: 310,00', 2, 0.9), line('Tax: 24.80', 2, 0.92), line('Total: 334.80', 2, 0.94)], recipe);
  assert.equal(fields.subtotal.value, '310.00');
  assert.equal(validateExtraction(fields, recipe).totalCheck.ok, true);
});

test('Paper Signal redaction detection covers sensitive types and suppresses nested card/IBAN duplicate', () => {
  const recipe = defaultRecipe();
  const lines = [
    line('Email: billing@northwind-paper.example', 1, 0.1),
    line('Phone: (555) 010-0142', 1, 0.15),
    line('Customer SSN: 123-45-6789', 1, 0.2),
    line('Card: 4111 1111 1111 1111', 1, 0.25),
    line('IBAN: GB82 WEST 1234 5698 7654 32', 1, 0.3),
    line('Tax ID: 12-3456789', 1, 0.35),
  ];
  const regions = detectSensitiveRegions(lines, recipe);
  const types = regions.map((r) => r.type);
  assert.equal(types.filter((t) => t === 'email').length, 1);
  assert.equal(types.filter((t) => t === 'phone').length, 1);
  assert.equal(types.filter((t) => t === 'ssn').length, 1);
  assert.equal(types.filter((t) => t === 'card').length, 1, 'card tail inside IBAN must not duplicate');
  assert.equal(types.filter((t) => t === 'iban').length, 1);
  assert.equal(types.filter((t) => t === 'tax_id').length, 1);
  const ibanRegion = regions.find((r) => r.type === 'iban');
  assert.match(ibanRegion.text, /^GB82/);
  assert.ok(ibanRegion.bbox.x >= 0 && ibanRegion.bbox.x + ibanRegion.bbox.w <= 1.000001);
  assert.ok(ibanRegion.bbox.y >= 0 && ibanRegion.bbox.y + ibanRegion.bbox.h <= 1.000001);
  assert.ok(regions.every((r) => r.selected));

  const stats = redactionStats(regions, [{ id: 'manual-1', page: 1, bbox: { x: 0.1, y: 0.8, w: 0.2, h: 0.05 } }]);
  assert.equal(stats.detected, regions.length);
  assert.equal(stats.manual, 1);
  assert.equal(selectedRedactionBoxes(regions, [{ id: 'manual-1', page: 1, bbox: { x: 0.1, y: 0.8, w: 0.2, h: 0.05 } }], 1).length, regions.length + 1);
  regions[0].selected = false;
  assert.equal(selectedRedactionBoxes(regions, [], 1).length, regions.length - 1);

  assert.deepEqual(normalizeDragRect(0.8, 0.9, 0.2, 0.1), { x: 0.2, y: 0.1, w: 0.6, h: 0.8 });
  assert.deepEqual(clampRect({ x: -1, y: 2, w: 4, h: -3 }), { x: 0, y: 1, w: 1, h: 0.001 });
});

test('Paper Signal flattened PDF writer emits image-only pages with no text/font/metadata', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);
  const pdf = buildFlattenedPdf([
    { jpeg: fakeJpeg, width: 1000, height: 1400 },
    { jpeg: fakeJpeg, width: 800, height: 600 },
  ]);
  const head = new TextDecoder('latin1').decode(pdf.subarray(0, 64));
  assert.match(head, /^%PDF-1\.4/);
  const verify = verifyFlattenedPdf(pdf);
  assert.equal(verify.pages, 2);
  assert.equal(verify.images, 2);
  assert.equal(verify.imageRequests, 2);
  assert.equal(verify.noFonts, true);
  assert.equal(verify.noTextOperators, true);
  assert.equal(verify.noAnnotations, true);
  assert.equal(verify.noInfo, true);
  assert.equal(verify.noMetadata, true);
  assert.equal(verify.noXmp, true);
  assert.equal(verify.noJavaScript, true);
  assert.equal(verify.noEmbeddedFiles, true);
  assert.equal(verify.imageOnlyPages, true);
  const raw = new TextDecoder('latin1').decode(pdf);
  assert.equal(raw.includes('/Font'), false);
  assert.equal(raw.includes('/Info'), false);
  assert.equal(raw.includes('/Metadata'), false);

  // Detecting a text operator/font in a content stream is reported honestly.
  const tampered = new TextDecoder('latin1').decode(pdf).replace('Q', 'BT /Font /F1 12 Tf (secret) Tj ET Q');
  const bad = verifyFlattenedPdf(new TextEncoder().encode(tampered));
  assert.equal(bad.noFonts, false);
  assert.equal(bad.noTextOperators, false);
  assert.equal(bad.imageOnlyPages, false);
});

test('Paper Signal JPEG and PNG metadata scrubbers remove hidden metadata chunks', () => {
  const seg = (code, data) => Buffer.from([0xff, code, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data]);
  const jpeg = new Uint8Array(Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01', 'latin1')),
    seg(0xe1, Buffer.from('Exif\0\0AB', 'latin1')),
    seg(0xdb, Buffer.from([0x11, 0x22])),
    seg(0xda, Buffer.from([0x33, 0x44])),
    Buffer.from([0x99, 0x88, 0xff, 0xd9]),
  ]));
  const stripped = stripJpegMetadata(jpeg);
  const text = Buffer.from(stripped).toString('latin1');
  assert.equal(text.includes('Exif'), false);
  assert.equal(text.includes('JFIF'), true);
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  assert.equal(stripped[stripped.length - 2], 0xff);
  assert.equal(stripped[stripped.length - 1], 0xd9);

  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), Buffer.from(data), Buffer.alloc(4)]);
  };
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    chunk('tEXt', Buffer.from('Comment\0secret location data')),
    chunk('eXIf', Buffer.from('Exif\0\0gps')),
    chunk('IDAT', [1, 2, 3]),
    chunk('IEND', []),
  ]);
  const clean = Buffer.from(stripPngMetadata(png));
  assert.equal(clean.includes(Buffer.from('tEXt')), false);
  assert.equal(clean.includes(Buffer.from('eXIf')), false);
  assert.equal(clean.includes(Buffer.from('secret location')), false);
  assert.equal(clean.includes(Buffer.from('IDAT')), true);
  assert.equal(clean.includes(Buffer.from('IEND')), true);

  const b64 = bytesToBase64(new Uint8Array([0, 1, 2, 250, 255]));
  assert.deepEqual(Array.from(base64ToBytes(b64)), [0, 1, 2, 250, 255]);
});

test('Paper Signal metrics compute CER/WER, field accuracy, classification and redaction rates', () => {
  assert.equal(levenshtein('kitten', 'sitting'), 3);
  assert.equal(characterErrorRate('Total: 100.00', 'Total: 100.00'), 0);
  assert.ok(characterErrorRate('Total: 100.00', 'Total: 1O0.00') > 0);
  assert.equal(wordErrorRate('total 100 00', 'total 100 00'), 0);
  assert.ok(wordErrorRate('total 100 00', 'total one') > 0);

  const recipe = defaultRecipe();
  const truth = {
    documents: [
      {
        id: 'doc-1', category: 'invoice', rotationFixCw: 0, ocrText: 'Invoice No: INV-1\nSubtotal: 10.00\nTax: 1.00\nTotal: 11.00',
        fields: { invoice_number: 'INV-1', subtotal: '10.00', tax: '1.00', total: '11.00', po_number: null },
        sensitive: [{ type: 'email', value: 'a@b.example' }],
      },
    ],
  };
  const fields = {
    invoice_number: { value: 'INV-1', inputValue: 'INV-1', approved: false, status: 'candidate', source: { page: 1, confidence: 1 } },
    subtotal: { value: '10.00', inputValue: '10.00', approved: true, approvedValue: '10.00', status: 'candidate', source: { page: 1, confidence: 1 } },
    tax: { value: '1.00', inputValue: '1.00', approved: false, status: 'candidate', source: { page: 1, confidence: 1 } },
    total: { value: '11.00', inputValue: '11.00', approved: false, status: 'candidate', source: { page: 1, confidence: 1 } },
    po_number: { value: null, inputValue: '', approved: false, status: 'missing', candidates: [] },
  };
  const ev = evaluateCorpus(
    [
      {
        id: 'doc-1', status: 'done',
        ocrText: 'Invoice No: INV-1\nSubtotal: 10.00\nTax: 1.00\nTotal: 11.00',
        fields,
        classification: {
          category: 'invoice', source: 'hybrid-model', uncertain: false,
          model: { label: 'invoice', confidence: 0.9 }, modelDecision: { label: 'invoice' },
          rules: { label: 'invoice', confidence: 0.75 },
        },
        sensitiveRegions: [{ id: 'r1', type: 'email', text: 'a@b.example', page: 1, bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.03 }, selected: true }],
        rotationCw: 0,
      },
    ],
    truth,
    recipe,
  );
  assert.equal(ev.docsEvaluated, 1);
  assert.equal(ev.ocr.meanCer, 0);
  assert.equal(ev.ocr.meanWer, 0);
  assert.equal(ev.fields.accuracyPct, 100);
  assert.equal(ev.classification.modelTop1Pct, 100);
  assert.equal(ev.classification.modelThresholdedPct, 100);
  assert.equal(ev.classification.rulesPct, 100);
  assert.equal(ev.classification.finalPct, 100);
  assert.equal(ev.redaction.recallPct, 100);
  assert.equal(ev.redaction.precisionPct, 100);
  assert.match(ev.limitation, /Synthetic corpus only/);
});

test('Paper Signal vendored models, runtime manifests and synthetic corpus are intact', () => {
  const modelManifest = JSON.parse(fs.readFileSync(path.join(PS, 'models', 'MODEL_MANIFEST.json'), 'utf8'));
  assert.equal(modelManifest.schema, 'wasmtastic.papersignal-models/v0.1');
  for (const m of modelManifest.models) {
    const p = path.join(PS, 'models', m.file);
    assert.ok(fs.existsSync(p), `missing model asset ${m.file}`);
    const buf = fs.readFileSync(p);
    assert.equal(buf.length, m.bytes, `${m.file} bytes`);
    assert.equal(sha256(buf), m.sha256, `${m.file} sha256`);
    assert.ok(m.license && m.source, `${m.file} provenance`);
  }
  const licenseText = fs.readFileSync(path.join(PS, 'models', 'MODEL_LICENSE_APACHE2.txt'), 'utf8');
  assert.match(licenseText, /Apache License/);
  const provenance = fs.readFileSync(path.join(PS, 'models', 'MODEL_PROVENANCE.md'), 'utf8');
  assert.match(provenance, /PP-OCRv5/);
  const charset = JSON.parse(fs.readFileSync(path.join(PS, 'models', 'rec_en_charset.json'), 'utf8'));
  assert.equal(charset.characters.length, 438);
  assert.equal(charset.characters[0], '');
  assert.equal(charset.characters[437], ' ');
  const classifierMeta = JSON.parse(fs.readFileSync(path.join(PS, 'models', 'text_classifier.meta.json'), 'utf8'));
  assert.deepEqual(classifierMeta.labels, ['invoice', 'purchase_order', 'receipt', 'statement', 'general_document']);

  const runtime = JSON.parse(fs.readFileSync(path.join(PS, 'RUNTIME_MANIFEST.json'), 'utf8'));
  const ortWasm = runtime.assets.find((a) => a.file === 'ort-wasm-simd-threaded.jsep.wasm');
  assert.ok(ortWasm.bytes < 25 * 1024 * 1024, 'Cloudflare Workers 25 MiB per-asset limit');
  assert.equal(ortWasm.package, 'onnxruntime-web');
  assert.equal(ortWasm.version, '1.22.0');
  assert.equal(ortWasm.license, 'MIT');
  for (const a of runtime.assets) {
    const src = path.join(ROOT, a.source);
    assert.ok(fs.existsSync(src), `missing runtime source ${a.source}`);
    const buf = fs.readFileSync(src);
    assert.equal(buf.length, a.bytes, `${a.file} bytes`);
    assert.equal(sha256(buf), a.sha256, `${a.file} sha256`);
    assert.ok(a.bytes < 25 * 1024 * 1024, `${a.file} under workers limit`);
  }
  const pdf = runtime.assets.find((a) => a.file === 'pdf.min.mjs');
  assert.equal(pdf.version, '4.10.38');
  assert.equal(pdf.license, 'Apache-2.0');

  const truth = JSON.parse(fs.readFileSync(path.join(PS, 'corpus', 'ground_truth.json'), 'utf8'));
  assert.equal(truth.documents.length, 11);
  const kinds = new Set(truth.documents.map((d) => d.kind));
  assert.deepEqual(Array.from(kinds).sort(), ['image', 'native_pdf', 'scanned_pdf']);
  for (const doc of truth.documents) {
    assert.ok(fs.existsSync(path.join(PS, 'corpus', doc.file)), `missing corpus file ${doc.file}`);
    assert.ok(fs.existsSync(path.join(PS, 'corpus', doc.thumbnail)), `missing thumbnail ${doc.thumbnail}`);
    assert.ok(doc.fields && typeof doc.fields === 'object');
    assert.ok(Array.isArray(doc.sensitive));
    assert.ok(typeof doc.ocrText === 'string' && doc.ocrText.length > 0);
  }
  const rotated = truth.documents.find((d) => d.id === 'rotated-invoice');
  assert.equal(rotated.rotationFixCw, 90);
  assert.match(rotated.notes, /counter-clockwise/i);
  const scanned = truth.documents.find((d) => d.id === 'scanned-purchase-order');
  assert.equal(scanned.kind, 'scanned_pdf');
  const missing = truth.documents.find((d) => d.id === 'missing-fields-invoice');
  assert.deepEqual(missing.missingFields.sort(), ['subtotal', 'tax', 'total']);
  const conflicting = truth.documents.find((d) => d.id === 'conflicting-totals-invoice');
  assert.deepEqual(conflicting.conflicts, ['total_conflict']);
  // All corpus emails use reserved .example, cards are public test range 4111, phones are 555.
  for (const doc of truth.documents) {
    for (const s of doc.sensitive) {
      if (s.type === 'email') assert.match(s.value, /@[a-z0-9.-]+\.example$/);
      if (s.type === 'phone') assert.match(s.value, /^\(?555\)?[- ]/);
      if (s.type === 'card') assert.match(s.value, /^4111 /);
    }
  }
  // Rotated JPEG should be landscape 1400x1000 (original 1000x1400 rotated 90° CCW).
  const jpg = fs.readFileSync(path.join(PS, 'corpus', rotated.file));
  let dims = null;
  for (let i = 2; i < jpg.length - 9; i += 1) {
    if (jpg[i] === 0xff && [0xc0, 0xc2].includes(jpg[i + 1])) {
      dims = { height: jpg.readUInt16BE(i + 5), width: jpg.readUInt16BE(i + 7) };
      break;
    }
  }
  assert.deepEqual(dims, { width: 1400, height: 1000 });
});
