/** Deterministic text feature extractor matching tools/train-papersignal-classifier.py. */
export const FEATURE_VERSION = 'papersignal-text-features/1';
export const TOKEN_BUCKETS = 96;
export const EXTRA_FEATURES = 12;
export const FEATURE_DIM = TOKEN_BUCKETS + EXTRA_FEATURES;

export function fnv1a(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function extractTextFeatures(text) {
  const s = String(text || '');
  const vec = new Float32Array(FEATURE_DIM);
  const low = s.toLowerCase();
  const tokens = low.match(/[a-z0-9]+/g) || [];
  const counts = new Map();
  for (const tok of tokens) {
    const b = fnv1a(tok) % TOKEN_BUCKETS;
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  for (const [b, c] of counts) vec[b] = Math.log1p(c);
  const lines = s.split(/\r?\n/).filter((ln) => ln.trim());
  const lineCount = Math.max(1, lines.length);
  const totalChars = Math.max(1, s.length);
  let digits = 0, letters = 0, upper = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch >= '0' && ch <= '9') digits += 1;
    if (/[A-Za-z]/.test(ch)) {
      letters += 1;
      if (ch >= 'A' && ch <= 'Z') upper += 1;
    }
  }
  const money = (s.match(/\d[\d,]*\.\d{2}/g) || []).length;
  const colonLines = lines.filter((ln) => ln.includes(':')).length;
  const tokenSet = new Set(tokens);
  const extra = [
    Math.min(3.0, s.length / 1000),
    Math.min(3.0, lineCount / 20),
    (digits / totalChars) * 5,
    Math.min(3.0, money / 5),
    colonLines / lineCount,
    upper / Math.max(1, letters),
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s) ? 1 : 0,
    /\b20\d{2}-\d{2}-\d{2}\b/.test(s) ? 1 : 0,
    tokenSet.has('invoice') ? 1 : 0,
    low.includes('purchase order') ? 1 : 0,
    tokenSet.has('receipt') ? 1 : 0,
    tokenSet.has('statement') ? 1 : 0,
  ];
  for (let i = 0; i < extra.length; i += 1) vec[TOKEN_BUCKETS + i] = extra[i];
  return vec;
}
