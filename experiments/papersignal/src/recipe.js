/**
 * WT-006 Paper Signal — declarative workflow recipe schema, validation and
 * default business document recipe. Pure JS; no DOM or model dependency.
 */
export const RECIPE_SCHEMA = 'wasmtastic.papersignal-recipe/v0.1';
export const EXTRACT_SCHEMA = 'wasmtastic.papersignal-extract/v0.1';
export const ENGINE_VERSION = 'wasmtastic-papersignal/0.1.0';
export const CATEGORIES = ['invoice', 'purchase_order', 'receipt', 'statement', 'general_document', 'unknown'];
export const FIELD_TYPES = ['text', 'code', 'date', 'money', 'currency'];
export const FIELD_STRATEGIES = ['regex', 'firstHeader'];
export const CLASSIFIER_MODEL = 'papersignal_text_classifier';
export const OCR_MODELS = {
  det: 'det_ppocrv5_mobile.onnx',
  rec: 'rec_en_ppocrv5_mobile.onnx',
  charset: 'rec_en_charset.json',
  classifier: 'text_classifier.onnx',
  classifierMeta: 'text_classifier.meta.json',
};

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

function compileRegex(source, flags, label, errors) {
  if (typeof source !== 'string' || source.length === 0 || source.length > 240) {
    errors.push(`${label}: regex must be 1..240 characters.`);
    return null;
  }
  if (typeof flags !== 'string' || !/^[im]*$/.test(flags)) {
    errors.push(`${label}: flags may only contain i and m.`);
    return null;
  }
  if (/\((?:[^()\\]|\\.)*[+*][^()]*\)[+*{]/.test(source)) {
    errors.push(`${label}: nested quantifiers are not allowed (ReDoS safety).`);
    return null;
  }
  try {
    return new RegExp(source, flags);
  } catch {
    errors.push(`${label}: invalid regular expression.`);
    return null;
  }
}

export function defaultValueRecipe() {
  return {
    schema: RECIPE_SCHEMA,
    id: 'default-document-workflow',
    name: 'Document intake workflow',
    description: 'Synthetic SMB accounts-payable document pipeline: OCR/native PDF text, model + rule classification, candidate field extraction with total validation, and sensitive-text redaction patterns.',
    preprocessing: {
      cleanup: 'auto',
      minLineConfidence: 0.35,
    },
    classification: {
      mode: 'hybrid',
      confidenceThreshold: 0.55,
      rules: [
        { category: 'invoice', keywords: ['invoice', 'bill to', 'invoice no', 'invoice date'], exclude: ['purchase order'] },
        { category: 'purchase_order', keywords: ['purchase order', 'po number', 'po no', 'ship to'], exclude: [] },
        { category: 'receipt', keywords: ['receipt', 'cashier', 'paid with card', 'receipt no'], exclude: [] },
        { category: 'statement', keywords: ['statement', 'opening balance', 'closing balance', 'account statement'], exclude: [] },
        { category: 'general_document', keywords: ['memo', 'notice', 'subject:', 'team,'], exclude: [] },
      ],
    },
    fields: [
      { id: 'vendor', label: 'Vendor', type: 'text', strategy: 'firstHeader', patterns: [] },
      {
        id: 'invoice_number', label: 'Invoice / receipt number', type: 'code', strategy: 'regex',
        patterns: [{ regex: '(?:Invoice|Receipt)\\s*(?:No\\.?|Number|#)\\s*:?\\s*([A-Z0-9][A-Z0-9-]{2,})', flags: 'i', group: 1 }],
      },
      {
        id: 'po_number', label: 'PO number', type: 'code', strategy: 'regex',
        patterns: [{ regex: '(?:Purchase\\s*Order|PO\\s*Number|PO\\s*No\\.?)\\s*:?\\s*([A-Z0-9][A-Z0-9-]{2,})', flags: 'i', group: 1 }],
      },
      {
        id: 'document_date', label: 'Document date', type: 'date', strategy: 'regex',
        patterns: [{ regex: '(?:Invoice Date|Order Date|Statement Date|Date)\\s*:?\\s*(20\\d{2}-\\d{2}-\\d{2})', flags: 'i', group: 1 }],
      },
      {
        id: 'subtotal', label: 'Subtotal', type: 'money', strategy: 'regex',
        patterns: [{ regex: 'Subtotal\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))', flags: 'i', group: 1 }],
      },
      {
        id: 'tax', label: 'Tax', type: 'money', strategy: 'regex',
        patterns: [{ regex: '\\bTax\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))', flags: 'i', group: 1 }],
      },
      {
        id: 'total', label: 'Total', type: 'money', strategy: 'regex',
        patterns: [{ regex: '\\bTotal\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))', flags: 'i', group: 1 }],
      },
      {
        id: 'currency', label: 'Currency', type: 'currency', strategy: 'regex',
        patterns: [{ regex: 'Currency\\s*:?\\s*([A-Z]{3})\\b', flags: 'i', group: 1 }],
      },
    ],
    validation: {
      totalTolerance: 0.01,
      checkTotalRelation: true,
    },
    redaction: {
      patterns: [
        { id: 'email', label: 'Email address', regex: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}' },
        { id: 'phone', label: 'Phone number', regex: '(?:\\+?1[\\s.-]?)?(?:\\(\\d{3}\\)|\\d{3})[\\s.-]?\\d{3}[\\s.-]?\\d{4}\\b' },
        { id: 'ssn', label: 'National ID / SSN-like', regex: '\\b\\d{3}-\\d{2}-\\d{4}\\b' },
        { id: 'card', label: 'Payment card number', regex: '\\b(?:\\d[ -]?){13,19}\\b' },
        { id: 'iban', label: 'IBAN-like account', regex: '\\b[A-Z]{2}\\d{2}(?:[ ]?[A-Z0-9]){10,30}\\b' },
        { id: 'tax_id', label: 'Tax identifier', regex: '\\b\\d{2}-\\d{7}\\b' },
      ],
    },
    outputSchema: EXTRACT_SCHEMA,
    createdWith: { mode: 'example', model: null },
  };
}

export function parseRecipe(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, recipe: null, errors: ['Recipe must be a JSON object.'] };
  const allowedTop = ['schema', 'id', 'name', 'description', 'preprocessing', 'classification', 'fields', 'validation', 'redaction', 'outputSchema', 'createdWith', 'createdAt'];
  for (const key of Object.keys(raw)) if (!allowedTop.includes(key)) errors.push(`Recipe has unknown field "${key}".`);
  if (raw.schema !== RECIPE_SCHEMA) errors.push(`Unsupported recipe schema ${JSON.stringify(raw.schema)} (expected ${RECIPE_SCHEMA}).`);
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) errors.push('Recipe.id must be lowercase letters, numbers, hyphens or underscores (max 64).');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push('Recipe.name must be 1..120 characters.');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 700)) errors.push('Recipe.description must be a string (max 700 chars).');
  if (raw.outputSchema !== undefined && raw.outputSchema !== EXTRACT_SCHEMA) errors.push(`Recipe.outputSchema must be ${EXTRACT_SCHEMA}.`);
  if (raw.createdWith !== undefined) {
    if (!raw.createdWith || typeof raw.createdWith !== 'object' || Array.isArray(raw.createdWith)) errors.push('Recipe.createdWith must be an object.');
    else {
      for (const key of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(key)) errors.push(`Recipe.createdWith has unknown field "${key}".`);
      if (!['manual', 'ai-assisted', 'example', 'imported'].includes(raw.createdWith.mode)) errors.push('Recipe.createdWith.mode is invalid.');
    }
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('Recipe.createdAt must be an ISO timestamp.');

  // preprocessing
  const preprocessing = raw.preprocessing === undefined ? { cleanup: 'auto', minLineConfidence: 0.35 } : raw.preprocessing;
  if (!preprocessing || typeof preprocessing !== 'object' || Array.isArray(preprocessing)) errors.push('Recipe.preprocessing must be an object.');
  else {
    for (const key of Object.keys(preprocessing)) if (!['cleanup', 'minLineConfidence'].includes(key)) errors.push(`Recipe.preprocessing has unknown field "${key}".`);
    if (!['auto', 'none', 'enhance'].includes(preprocessing.cleanup)) errors.push('preprocessing.cleanup must be auto, none or enhance.');
    if (!isNum(preprocessing.minLineConfidence) || preprocessing.minLineConfidence < 0 || preprocessing.minLineConfidence > 1) errors.push('preprocessing.minLineConfidence must be 0..1.');
  }

  // classification
  const classification = raw.classification;
  let parsedClass = null;
  if (!classification || typeof classification !== 'object' || Array.isArray(classification)) errors.push('Recipe.classification must be an object.');
  else {
    for (const key of Object.keys(classification)) if (!['mode', 'confidenceThreshold', 'rules'].includes(key)) errors.push(`Recipe.classification has unknown field "${key}".`);
    if (!['model', 'rules', 'hybrid'].includes(classification.mode)) errors.push('classification.mode must be model, rules or hybrid.');
    if (!isNum(classification.confidenceThreshold) || classification.confidenceThreshold < 0 || classification.confidenceThreshold > 1) errors.push('classification.confidenceThreshold must be 0..1.');
    if (!Array.isArray(classification.rules) || classification.rules.length === 0 || classification.rules.length > 12) errors.push('classification.rules must be a non-empty array (max 12).');
    else {
      const rules = [];
      classification.rules.forEach((rule, idx) => {
        const rl = `classification.rules[${idx}]`;
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) { errors.push(`${rl} must be an object.`); return; }
        for (const key of Object.keys(rule)) if (!['category', 'keywords', 'exclude'].includes(key)) errors.push(`${rl} has unknown field "${key}".`);
        if (!CATEGORIES.includes(rule.category) || rule.category === 'unknown') errors.push(`${rl}.category must be a supported category.`);
        if (!Array.isArray(rule.keywords) || !rule.keywords.length || rule.keywords.length > 30 || rule.keywords.some((k) => typeof k !== 'string' || !k.trim() || k.length > 60)) errors.push(`${rl}.keywords must be 1..30 non-empty strings (max 60 chars).`);
        const exclude = rule.exclude === undefined ? [] : rule.exclude;
        if (!Array.isArray(exclude) || exclude.some((k) => typeof k !== 'string' || !k.trim() || k.length > 60)) errors.push(`${rl}.exclude must be an array of strings.`);
        rules.push({ category: rule.category, keywords: (rule.keywords || []).map((k) => String(k).toLowerCase()), exclude: (exclude || []).map((k) => String(k).toLowerCase()) });
      });
      parsedClass = { mode: classification.mode, confidenceThreshold: classification.confidenceThreshold, rules };
    }
  }

  // fields
  const fields = [];
  if (!Array.isArray(raw.fields) || raw.fields.length === 0 || raw.fields.length > 20) errors.push('Recipe.fields must be a non-empty array (max 20).');
  else {
    const ids = new Set();
    raw.fields.forEach((f, idx) => {
      const fl = `fields[${idx}]`;
      if (!f || typeof f !== 'object' || Array.isArray(f)) { errors.push(`${fl} must be an object.`); return; }
      for (const key of Object.keys(f)) if (!['id', 'label', 'type', 'strategy', 'patterns', 'required'].includes(key)) errors.push(`${fl} has unknown field "${key}".`);
      if (typeof f.id !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(f.id)) errors.push(`${fl}.id must be lowercase identifier (2..32).`);
      else if (ids.has(f.id)) errors.push(`${fl}.id "${f.id}" is duplicated.`);
      if (typeof f.label !== 'string' || !f.label.trim() || f.label.length > 60) errors.push(`${fl}.label must be 1..60 chars.`);
      if (!FIELD_TYPES.includes(f.type)) errors.push(`${fl}.type must be one of ${FIELD_TYPES.join(', ')}.`);
      if (!FIELD_STRATEGIES.includes(f.strategy)) errors.push(`${fl}.strategy must be regex or firstHeader.`);
      if (f.required !== undefined && typeof f.required !== 'boolean') errors.push(`${fl}.required must be boolean.`);
      const patterns = [];
      const rawPatterns = f.patterns === undefined ? [] : f.patterns;
      if (!Array.isArray(rawPatterns) || rawPatterns.length > 4) errors.push(`${fl}.patterns must be an array (max 4).`);
      else {
        rawPatterns.forEach((p, pi) => {
          const pl = `${fl}.patterns[${pi}]`;
          if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${pl} must be an object.`); return; }
          for (const key of Object.keys(p)) if (!['regex', 'flags', 'group'].includes(key)) errors.push(`${pl} has unknown field "${key}".`);
          const re = compileRegex(p.regex, p.flags === undefined ? '' : p.flags, pl, errors);
          const group = p.group === undefined ? 1 : p.group;
          if (!isInt(group) || group < 0 || group > 4) errors.push(`${pl}.group must be integer 0..4.`);
          if (re) patterns.push({ regex: p.regex, flags: p.flags === undefined ? '' : p.flags, group });
        });
      }
      if (f.strategy === 'regex' && (!Array.isArray(rawPatterns) || rawPatterns.length === 0)) errors.push(`${fl}: regex strategy requires at least one pattern.`);
      if (f.strategy === 'firstHeader' && f.type !== 'text') errors.push(`${fl}: firstHeader strategy is only valid for text fields.`);
      if (typeof f.id === 'string') ids.add(f.id);
      fields.push({ id: f.id, label: typeof f.label === 'string' ? f.label.trim() : f.label, type: f.type, strategy: f.strategy, patterns, required: f.required === true });
    });
  }

  // validation
  const val = raw.validation === undefined ? { totalTolerance: 0.01, checkTotalRelation: true } : raw.validation;
  if (!val || typeof val !== 'object' || Array.isArray(val)) errors.push('Recipe.validation must be an object.');
  else {
    for (const key of Object.keys(val)) if (!['totalTolerance', 'checkTotalRelation'].includes(key)) errors.push(`Recipe.validation has unknown field "${key}".`);
    if (!isNum(val.totalTolerance) || val.totalTolerance < 0.001 || val.totalTolerance > 100) errors.push('validation.totalTolerance must be 0.001..100.');
    if (typeof val.checkTotalRelation !== 'boolean') errors.push('validation.checkTotalRelation must be boolean.');
  }

  // redaction
  let redaction = null;
  if (!raw.redaction || typeof raw.redaction !== 'object' || Array.isArray(raw.redaction)) errors.push('Recipe.redaction must be an object.');
  else {
    for (const key of Object.keys(raw.redaction)) if (!['patterns'].includes(key)) errors.push(`Recipe.redaction has unknown field "${key}".`);
    if (!Array.isArray(raw.redaction.patterns) || raw.redaction.patterns.length === 0 || raw.redaction.patterns.length > 20) errors.push('redaction.patterns must be a non-empty array (max 20).');
    else {
      const pats = [];
      const ids = new Set();
      raw.redaction.patterns.forEach((p, idx) => {
        const pl = `redaction.patterns[${idx}]`;
        if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${pl} must be an object.`); return; }
        for (const key of Object.keys(p)) if (!['id', 'label', 'regex'].includes(key)) errors.push(`${pl} has unknown field "${key}".`);
        if (typeof p.id !== 'string' || !/^[a-z][a-z0-9_-]{1,31}$/.test(p.id)) errors.push(`${pl}.id must be lowercase identifier.`);
        else if (ids.has(p.id)) errors.push(`${pl}.id duplicated.`);
        if (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 60) errors.push(`${pl}.label must be 1..60 chars.`);
        const re = compileRegex(p.regex, '', pl, errors);
        if (typeof p.id === 'string') ids.add(p.id);
        if (re) pats.push({ id: p.id, label: p.label.trim(), regex: p.regex });
      });
      redaction = { patterns: pats };
    }
  }
  if (errors.length) return { ok: false, recipe: null, errors };
  const recipe = {
    schema: RECIPE_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    preprocessing: { cleanup: preprocessing.cleanup, minLineConfidence: preprocessing.minLineConfidence },
    classification: parsedClass,
    fields,
    validation: { totalTolerance: val.totalTolerance, checkTotalRelation: val.checkTotalRelation },
    redaction,
    outputSchema: EXTRACT_SCHEMA,
  };
  if (raw.createdWith) recipe.createdWith = { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null };
  if (raw.createdAt) recipe.createdAt = raw.createdAt;
  return { ok: true, recipe, errors: [] };
}

export function slugify(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `recipe-${Date.now()}`;
}

export function makeRecipe(raw) {
  const out = parseRecipe(raw);
  if (!out.ok) throw new Error(out.errors.join(' '));
  return out.recipe;
}
