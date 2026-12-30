/**
 * Deterministic vendor name normalization & optional alias mapping.
 * Artifact hashed directly by wt/normalize-vendor@1.0.0.
 */

export function normalizeVendorName(raw, aliasMap = {}) {
  const original = String(raw ?? '').trim().toLowerCase();
  const cleaned = original
    .replace(/[.,]/g, ' ')
    .replace(/\b(?:llc|inc|incorporated|co|company|corp|corporation|ltd|limited)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const mapped = aliasMap?.[cleaned] ?? aliasMap?.[original];
  return typeof mapped === 'string' && mapped.trim() ? mapped.trim().toLowerCase() : cleaned;
}
