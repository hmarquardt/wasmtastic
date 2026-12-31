/**
 * Pure classification, structured extraction, validation and synthetic
 * evaluation logic for Paper Signal. No DOM/model runtime dependency.
 */
import { extractTextFeatures } from './features.js';

export const MODEL_LABELS = ['invoice', 'purchase_order', 'receipt', 'statement', 'general_document'];

export function classifyByRules(text, classification) {
  const low = String(text || '').toLowerCase();
  const scored = [];
  for (const rule of classification.rules || []) {
    let hits = 0;
    const matched = [];
    for (const kw of rule.keywords) {
      if (low.includes(kw)) { hits += 1; matched.push(kw); }
    }
    let excluded = 0;
    for (const kw of rule.exclude || []) if (low.includes(kw)) excluded += 1;
    const score = Math.max(0, hits / Math.max(1, rule.keywords.length) - 0.35 * excluded);
    scored.push({ category: rule.category, score, matched, hits, excluded });
  }
  scored.sort((a, b) => b.score - a.score || a.category.localeCompare(b.category));
  const best = scored[0] || { category: 'unknown', score: 0, matched: [] };
  const second = scored[1] || { score: 0 };
  const confidence = Math.min(1, best.score);
  const label = confidence >= 0.25 ? best.category : 'unknown';
  return {
    label,
    confidence: label === 'unknown' ? 0 : confidence,
    margin: Math.max(0, best.score - second.score),
    matched: best.matched,
    scores: scored.map((s) => ({ category: s.category, score: Number(s.score.toFixed(3)), matched: s.matched })),
  };
}

export function resolveClassification({ model, rules, classification }) {
  const mode = classification.mode;
  const threshold = classification.confidenceThreshold;
  const modelConf = model?.confidence ?? 0;
  const modelLabel = model?.label ?? 'unknown';
  const ruleConf = rules?.confidence ?? 0;
  const ruleLabel = rules?.label ?? 'unknown';
  let chosen = 'unknown';
  let source = 'unknown';
  let confidence = 0;
  let uncertain = false;
  let note = '';
  if (!model && (mode === 'hybrid' || mode === 'model')) {
    const base = { mode, threshold, model: null, rules: rules || null };
    if (mode === 'model' || ruleLabel === 'unknown') {
      return {
        category: 'unknown', source: 'uninitialized', confidence: 0, uncertain: true,
        note: 'Local ONNX classifier not initialized. Initialize models to run model classification; no document data is uploaded.',
        modelDecision: null, ...base,
      };
    }
    return {
      category: ruleLabel, source: 'rules', confidence: Number(ruleConf.toFixed(4)),
      uncertain: ruleConf < 0.6,
      note: 'Rule-based classification fallback: the local ONNX classifier is not initialized yet.',
      modelDecision: null, ...base,
    };
  }
  if (mode === 'model') {
    const decision = modelLabel !== 'unknown' && modelConf >= threshold ? { label: modelLabel, confidence: modelConf } : { label: 'unknown', confidence: modelConf };
    if (decision.label !== 'unknown') { chosen = modelLabel; source = 'model'; confidence = modelConf; }
    else { chosen = 'unknown'; source = 'model'; confidence = modelConf; uncertain = true; note = modelLabel !== 'unknown' ? `Model top class “${modelLabel}” (${(modelConf * 100).toFixed(1)}%) is below the ${(threshold * 100).toFixed(0)}% confidence threshold.` : 'Model returned no confident class.'; }
    return { category: chosen, source, confidence: Number(confidence.toFixed(4)), uncertain, mode, threshold, model: model || null, modelDecision: decision, rules: rules || null, note };
  } else if (mode === 'rules') {
    chosen = ruleLabel; source = 'rules'; confidence = ruleConf; uncertain = ruleConf < 0.6;
    if (ruleLabel === 'unknown') note = 'No rule-based keyword cue exceeded the minimum score.';
    return { category: chosen, source, confidence: Number(confidence.toFixed(4)), uncertain, mode, threshold, model: null, modelDecision: null, rules: rules || null, note };
  }
  // hybrid: trust a confident agreeing model; when they disagree prefer high-confidence rules
  // unless the model is very confident; otherwise report uncertainty.
  const modelDecision = { label: modelLabel !== 'unknown' && modelConf >= threshold ? modelLabel : 'unknown', confidence: modelConf, rawLabel: modelLabel };
  if (modelLabel === ruleLabel && modelConf >= threshold) {
    chosen = modelLabel; source = 'hybrid-model'; confidence = Math.max(modelConf, ruleConf);
  } else if (ruleConf >= 0.5 && modelConf < 0.85) {
    chosen = ruleLabel; source = 'hybrid-rules'; confidence = ruleConf;
    if (modelLabel !== ruleLabel) note = `Model suggested “${modelLabel}” (${(modelConf * 100).toFixed(1)}%) but rule cues supported “${ruleLabel}” (${(ruleConf * 100).toFixed(1)}%); showing rule-based class and both signals.`;
    if (modelConf < threshold && modelLabel !== ruleLabel) uncertain = false;
  } else if (modelLabel !== 'unknown' && modelConf >= threshold) {
    chosen = modelLabel; source = 'hybrid-model'; confidence = modelConf;
    if (ruleLabel !== 'unknown' && modelLabel !== ruleLabel) note = `Model “${modelLabel}” disagreed with rule cues “${ruleLabel}”; model confidence ${(modelConf * 100).toFixed(1)}%.`;
  } else if (ruleLabel !== 'unknown') {
    chosen = ruleLabel; source = 'hybrid-rules'; confidence = ruleConf;
  } else {
    chosen = 'unknown'; source = 'hybrid'; confidence = Math.max(modelConf, ruleConf); uncertain = true;
    note = 'Neither model nor rule cues produced a confident classification.';
  }
  if (chosen !== 'unknown' && confidence < threshold) uncertain = true;
  return {
    category: chosen, source, confidence: Number(confidence.toFixed(4)), uncertain,
    mode, threshold,
    model: model || null,
    modelDecision,
    rules: rules || null,
    note,
  };
}

export function normalizeFieldValue(value, type) {
  if (value === null || value === undefined) return null;
  let v = String(value).trim();
  if (!v) return null;
  if (type === 'money') {
    // OCR occasionally reads a decimal point as a comma ("310,00"). Only treat
    // a lone comma followed by exactly two digits (and no dot) as a decimal
    // separator; otherwise commas are thousands separators.
    const cleaned = /^\d+,\d{2}$/.test(v) ? v.replace(',', '.') : v.replace(/,/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n.toFixed(2) : v;
  }
  if (type === 'currency') return v.toUpperCase();
  if (type === 'code') return v.toUpperCase();
  if (type === 'date') return v;
  return v;
}

function compileGlobal(pattern) {
  return new RegExp(pattern.regex, `${pattern.flags || ''}g`);
}

function matchBbox(line, match) {
  const full = line.bbox || { x: 0.08, y: 0.05, w: 0.84, h: 0.05 };
  const text = line.text || '';
  const len = Math.max(1, text.length);
  const cw = full.w / len;
  const start = Math.max(0, Math.min(len, match.index || 0));
  const mlen = Math.max(1, match[0] ? match[0].length : 1);
  const x = Math.max(0, full.x + start * cw - cw * 0.7);
  const w = Math.min(1 - x, Math.max(cw, mlen * cw + cw * 1.4));
  return { x, y: full.y, w, h: full.h };
}

const HEADER_IGNORE = /^(invoice|tax invoice|receipt|sales receipt|purchase order|monthly account statement|account statement|internal memo|team notice|subject|date|currency|subtotal|tax|total|bill to|ship to|payment|thank|please|team,|contact|email|phone|cashier)/i;

export function extractFields(lines, recipe) {
  const result = {};
  const sorted = [...lines].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  for (const def of recipe.fields) {
    const candidates = [];
    if (def.strategy === 'firstHeader') {
      for (const line of sorted) {
        const t = (line.text || '').trim();
        if (t.length < 3 || t.length > 64) continue;
        if (HEADER_IGNORE.test(t)) continue;
        if (/@/.test(t) || /\b\d{3}[-.)]/.test(t) || /(?:\.example\b)/i.test(t)) continue;
        if (!/[A-Za-z]{3}/.test(t)) continue;
        candidatePush(candidates, normalizeFieldValue(t, def.type), { page: line.page ?? 1, bbox: line.bbox, sourceText: line.text, confidence: line.confidence ?? 1 }, line);
        break;
      }
    } else {
      for (const line of sorted) {
        const text = line.text || '';
        for (const pat of def.patterns) {
          let re;
          try { re = compileGlobal(pat); } catch { continue; }
          let m;
          let guard = 0;
          while ((m = re.exec(text)) !== null && guard < 20) {
            guard += 1;
            if (m[0] === '') { re.lastIndex += 1; continue; }
            const raw = m[pat.group ?? 1] !== undefined ? m[pat.group ?? 1] : m[0];
            const val = normalizeFieldValue(raw, def.type);
            if (val) {
              candidatePush(candidates, val, {
                page: line.page ?? 1,
                bbox: matchBbox(line, m),
                sourceText: line.text,
                confidence: line.confidence ?? 1,
              }, line);
            }
          }
        }
      }
    }
    const distinct = new Map();
    for (const c of candidates) {
      const key = String(c.value).toLowerCase();
      if (!distinct.has(key)) distinct.set(key, c);
    }
    const unique = Array.from(distinct.values());
    let status = 'missing';
    let value = null;
    if (unique.length === 1) { status = 'candidate'; value = unique[0].value; }
    else if (unique.length > 1) { status = 'conflict'; value = null; }
    result[def.id] = {
      id: def.id, label: def.label, type: def.type, strategy: def.strategy, required: def.required,
      status, value, candidates: unique, source: unique[0] || null,
      inputValue: value ?? '', approved: false, approvedValue: null, edited: false,
      sourceValue: value ?? '',
    };
  }
  return result;
}

function candidatePush(list, value, meta, line) {
  if (!value) return;
  // Avoid exact duplicate candidate from different patterns on the same line.
  if (list.some((c) => c.value === value && c.page === meta.page && Math.abs(c.bbox.y - meta.bbox.y) < 0.004)) return;
  list.push({ value, ...meta, lineId: line.id ?? null });
}

export function parseMoney(value) {
  if (value === null || value === undefined) return null;
  let s = String(value).trim().replace(/[$\s]/g, '');
  if (/^-?\d+,\d{2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function effectiveValue(field) {
  const v = String(field.inputValue ?? '').trim();
  return v || null;
}

export function validateExtraction(fields, recipe) {
  const conflicts = [];
  const warnings = [];
  const missingFields = [];
  for (const def of recipe.fields) {
    const f = fields[def.id];
    if (!f) continue;
    if (effectiveValue(f) === null) {
      missingFields.push(def.id);
      warnings.push({ code: 'field_missing', field: def.id, message: `${def.label} was not found in the source text; no value is assumed.` });
    }
    if (f.status === 'conflict' && !f.edited) {
      conflicts.push({ code: 'field_candidates_conflict', fields: [def.id], message: `Multiple different values were extracted for ${def.label}: ${f.candidates.map((c) => c.value).join(' / ')}. Review and choose or edit a value.` });
    }
  }
  let totalCheck = null;
  if (recipe.validation.checkTotalRelation) {
    const sub = fields.subtotal ? parseMoney(effectiveValue(fields.subtotal)) : null;
    const tax = fields.tax ? parseMoney(effectiveValue(fields.tax)) : null;
    const total = fields.total ? parseMoney(effectiveValue(fields.total)) : null;
    if (sub !== null && tax !== null && total !== null) {
      const expected = sub + tax;
      const ok = Math.abs(expected - total) <= recipe.validation.totalTolerance + 1e-9;
      totalCheck = { subtotal: sub, tax, expected: Number(expected.toFixed(2)), actual: total, ok };
      if (!ok) {
        conflicts.push({
          code: 'total_mismatch', fields: ['subtotal', 'tax', 'total'],
          expected: Number(expected.toFixed(2)), actual: total,
          message: `Subtotal ${sub.toFixed(2)} + tax ${tax.toFixed(2)} = ${expected.toFixed(2)}, but the printed total is ${total.toFixed(2)}. Review and correct the values before approval.`,
        });
      }
    }
  }
  // A field with an active conflict must not be approved as printed.
  const conflictFields = new Set(conflicts.flatMap((c) => c.fields));
  for (const def of recipe.fields) {
    const f = fields[def.id];
    if (!f) continue;
    if (f.approved && effectiveValue(f) === null) { f.approved = false; f.approvedValue = null; }
    if (f.approved && conflictFields.has(def.id)) { f.approved = false; f.approvedValue = null; }
  }
  const approvedFields = recipe.fields.filter((d) => fields[d.id]?.approved).map((d) => d.id);
  return {
    conflicts, warnings, missingFields, totalCheck,
    approvedFields,
    allApproved: recipe.fields.every((d) => fields[d.id]?.approved || !fields[d.id]?.required),
    unresolvedConflictFields: Array.from(conflictFields),
  };
}

export function approveField(field, recipe) {
  if (!field || !field.edited && field.status === 'conflict') return false;
  const v = String(field.inputValue ?? '').trim();
  if (!v) return false;
  field.approved = true;
  field.approvedValue = normalizeFieldValue(v, field.type);
  return true;
}

export function effectiveExportFields(fields, recipe) {
  const out = {};
  for (const def of recipe.fields) {
    const f = fields[def.id];
    const val = f ? effectiveValue(f) : null;
    out[def.id] = {
      value: val,
      normalized: normalizeFieldValue(val, def.type),
      approved: Boolean(f?.approved),
      approvedValue: f?.approvedValue ?? null,
      source: f?.edited ? 'manual_edit' : (val ? 'extracted' : 'missing'),
      status: f?.approved ? 'approved' : (f?.status || 'missing'),
      confidence: f?.source?.confidence ?? null,
      page: f?.source?.page ?? null,
      bbox: f?.source?.bbox ?? null,
      sourceText: f?.source?.sourceText ?? null,
      candidates: f?.candidates?.map((c) => ({ value: c.value, page: c.page, confidence: c.confidence })) ?? [],
    };
  }
  return out;
}
