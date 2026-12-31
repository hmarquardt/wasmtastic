/**
 * OCR CER/WER, field extraction accuracy, classification accuracy and
 * redaction recall/precision against the synthetic corpus ground truth.
 * These are synthetic-benchmark metrics, not real-world performance claims.
 */
import { parseMoney, normalizeFieldValue } from './extract.js';

export function levenshtein(a, b) {
  const s = String(a);
  const t = String(b);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = new Uint32Array(t.length + 1);
  let cur = new Uint32Array(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j;
  for (let i = 1; i <= s.length; i += 1) {
    cur[0] = i;
    const ca = s.charCodeAt(i - 1);
    for (let j = 1; j <= t.length; j += 1) {
      const cost = ca === t.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[t.length];
}

export function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function characterErrorRate(ref, hyp) {
  const a = normalizeText(ref);
  const b = normalizeText(hyp);
  if (!a.length) return b.length ? 1 : 0;
  return levenshtein(a, b) / a.length;
}

export function wordErrorRate(ref, hyp) {
  const a = normalizeText(ref).split(' ').filter(Boolean);
  const b = normalizeText(hyp).split(' ').filter(Boolean);
  if (!a.length) return b.length ? 1 : 0;
  return levenshtein(a, b) / a.length;
}

export function compactValue(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function compareFieldValue(def, expected, actual) {
  const expMissing = expected === null || expected === undefined || String(expected).trim() === '';
  const actMissing = actual === null || actual === undefined || String(actual).trim() === '';
  if (expMissing && actMissing) return true;
  if (expMissing !== actMissing) return false;
  if (def.type === 'money') {
    const a = parseMoney(expected);
    const b = parseMoney(actual);
    return a !== null && b !== null && Math.abs(a - b) < 0.005;
  }
  const norm = (v) => String(normalizeFieldValue(v, def.type) ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return norm(expected) === norm(actual);
}

export function effectiveFieldValue(field) {
  if (!field) return null;
  if (field.approved && field.approvedValue !== null && field.approvedValue !== undefined) return field.approvedValue;
  const v = String(field.inputValue ?? field.value ?? '').trim();
  return v || null;
}

export function evaluateCorpus(results, groundTruth, recipe) {
  const byId = new Map((results || []).map((r) => [r.id, r]));
  const perDoc = [];
  const cers = [], wers = [];
  let fieldTotal = 0, fieldCorrect = 0, exactDocs = 0, docsWithFields = 0;
  let modelTopCorrect = 0, modelThresholdCorrect = 0, rulesCorrect = 0, finalCorrect = 0, classTotal = 0, uncertainCount = 0;
  let redTruthTotal = 0, redMatched = 0, redDetectedTotal = 0, redPrecisionMatched = 0;
  for (const truthDoc of groundTruth.documents || []) {
    const res = byId.get(truthDoc.id);
    if (!res || res.status !== 'done') {
      perDoc.push({ id: truthDoc.id, evaluated: false, reason: 'not processed' });
      continue;
    }
    const ocrRef = truthDoc.ocrText;
    const ocrHyp = res.ocrText || '';
    const cerV = characterErrorRate(ocrRef, ocrHyp);
    const werV = wordErrorRate(ocrRef, ocrHyp);
    cers.push(cerV); wers.push(werV);
    // fields
    let fieldsCorrect = 0, fieldsTotal = 0;
    const fieldDetails = {};
    for (const def of recipe.fields) {
      if (!(def.id in (truthDoc.fields || {}))) continue;
      fieldsTotal += 1;
      const field = res.fields?.[def.id];
      const actual = effectiveFieldValue(field);
      const ok = compareFieldValue(def, truthDoc.fields[def.id], actual);
      if (ok) fieldsCorrect += 1;
      fieldDetails[def.id] = { expected: truthDoc.fields[def.id], actual, ok };
    }
    fieldTotal += fieldsTotal; fieldCorrect += fieldsCorrect; docsWithFields += 1;
    if (fieldsTotal > 0 && fieldsCorrect === fieldsTotal) exactDocs += 1;
    // classification
    const cls = res.classification;
    let mTop = null, mThresh = null, rLab = null, finalLab = null;
    if (cls) {
      classTotal += 1;
      mTop = cls.model?.label ?? null;
      mThresh = cls.modelDecision?.label ?? mTop;
      rLab = cls.rules?.label ?? null;
      finalLab = cls.category ?? 'unknown';
      if (mTop === truthDoc.category) modelTopCorrect += 1;
      if (mThresh === truthDoc.category) modelThresholdCorrect += 1;
      if (rLab === truthDoc.category) rulesCorrect += 1;
      if (finalLab === truthDoc.category) finalCorrect += 1;
      if (cls.uncertain) uncertainCount += 1;
    }
    // redaction
    const regions = res.sensitiveRegions || [];
    redDetectedTotal += regions.length;
    const used = new Set();
    let docMatched = 0;
    for (const item of truthDoc.sensitive || []) {
      redTruthTotal += 1;
      const target = compactValue(item.value);
      const found = regions.find((r) => !used.has(r.id) && r.type === item.type && (compactValue(r.text) === target || compactValue(r.text).includes(target) || target.includes(compactValue(r.text))));
      if (found) { used.add(found.id); redMatched += 1; docMatched += 1; }
    }
    // Precision: detected regions that correspond to a truth item (same type + overlapping text compact)
    for (const r of regions) {
      const matchTruth = (truthDoc.sensitive || []).some((item) => item.type === r.type && (compactValue(r.text) === compactValue(item.value) || compactValue(item.value).includes(compactValue(r.text))));
      if (matchTruth) redPrecisionMatched += 1;
    }
    perDoc.push({
      id: truthDoc.id, evaluated: true,
      cer: Number(cerV.toFixed(4)), wer: Number(werV.toFixed(4)),
      fieldsCorrect, fieldsTotal, exactFields: fieldsCorrect === fieldsTotal, fieldDetails,
      classification: { truth: truthDoc.category, modelTop: mTop, modelThresholded: mThresh, rules: rLab, final: finalLab, uncertain: Boolean(cls?.uncertain) },
      redaction: { truth: (truthDoc.sensitive || []).length, detected: regions.length, matched: docMatched },
      rotationApplied: res.rotationCw === truthDoc.rotationFixCw,
      notes: truthDoc.notes,
    });
  }
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  return {
    docsEvaluated: perDoc.filter((d) => d.evaluated).length,
    docsTotal: (groundTruth.documents || []).length,
    ocr: {
      meanCer: cers.length ? Number((mean(cers) * 100).toFixed(2)) : null,
      meanWer: wers.length ? Number((mean(wers) * 100).toFixed(2)) : null,
      perDoc: perDoc.filter((d) => d.evaluated).map((d) => ({ id: d.id, cerPct: Number((d.cer * 100).toFixed(2)), werPct: Number((d.wer * 100).toFixed(2)) })),
    },
    fields: {
      accuracyPct: fieldTotal ? Number(((fieldCorrect / fieldTotal) * 100).toFixed(2)) : null,
      correct: fieldCorrect, total: fieldTotal,
      exactDocumentPct: docsWithFields ? Number(((exactDocs / docsWithFields) * 100).toFixed(2)) : null,
    },
    classification: {
      total: classTotal,
      modelTop1Pct: classTotal ? Number(((modelTopCorrect / classTotal) * 100).toFixed(2)) : null,
      modelThresholdedPct: classTotal ? Number(((modelThresholdCorrect / classTotal) * 100).toFixed(2)) : null,
      rulesPct: classTotal ? Number(((rulesCorrect / classTotal) * 100).toFixed(2)) : null,
      finalPct: classTotal ? Number(((finalCorrect / classTotal) * 100).toFixed(2)) : null,
      uncertainCount,
    },
    redaction: {
      recallPct: redTruthTotal ? Number(((redMatched / redTruthTotal) * 100).toFixed(2)) : null,
      precisionPct: redDetectedTotal ? Number(((redPrecisionMatched / redDetectedTotal) * 100).toFixed(2)) : null,
      matched: redMatched, truthTotal: redTruthTotal, detectedTotal: redDetectedTotal,
    },
    perDoc,
    limitation: 'Synthetic corpus only; templates, fonts and degradation are generated. Metrics do not represent real-world OCR or extraction accuracy.',
  };
}
