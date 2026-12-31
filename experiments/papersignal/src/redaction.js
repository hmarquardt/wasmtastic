/** Sensitive-text pattern detection, region geometry and redaction helpers. */
import { extractTextFeatures } from './features.js';

export function detectSensitiveRegions(lines, recipe) {
  const regions = [];
  const seen = new Set();
  let counter = 1;
  const compiled = [];
  for (const p of recipe.redaction.patterns) {
    try { compiled.push({ ...p, re: new RegExp(p.regex, 'g') }); } catch { /* validated elsewhere */ }
  }
  const sorted = [...lines].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  for (const line of sorted) {
    const text = line.text || '';
    if (!text) continue;
    for (const pat of compiled) {
      pat.re.lastIndex = 0;
      let m;
      let guard = 0;
      while ((m = pat.re.exec(text)) !== null && guard < 30) {
        guard += 1;
        if (!m[0]) { pat.re.lastIndex += 1; continue; }
        const start = m.index;
        const len = m[0].length;
        const full = line.bbox || { x: 0.08, y: 0.05, w: 0.84, h: 0.05 };
        const cw = full.w / Math.max(1, text.length);
        const x = Math.max(0, full.x + start * cw - cw * 0.8);
        const w = Math.min(1 - x, Math.max(cw, len * cw + cw * 1.6));
        const bbox = { x, y: Math.max(0, full.y - 0.004), w, h: Math.min(1 - Math.max(0, full.y - 0.004), full.h + 0.008) };
        const key = `${line.page ?? 1}|${pat.id}|${m[0].trim().toLowerCase()}|${bbox.x.toFixed(3)}|${bbox.y.toFixed(3)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        regions.push({
          id: `red-${counter++}`,
          type: pat.id,
          label: pat.label,
          text: m[0].trim(),
          page: line.page ?? 1,
          bbox,
          lineText: text,
          lineId: line.id ?? null,
          selected: true,
          source: 'pattern',
        });
      }
    }
  }
  // Payment-card patterns can match the digit tail of an IBAN/account on the
  // same line; suppress that nested duplicate so precision stays honest.
  const ibanByLine = new Map();
  for (const region of regions) {
    if (region.type === 'iban') {
      const key = region.lineId ?? `${region.page}|${region.lineText}`;
      ibanByLine.set(key, `${ibanByLine.get(key) || ''} ${region.text}`.toLowerCase().replace(/[^a-z0-9]/g, ''));
    }
  }
  const filtered = regions.filter((region) => {
    if (region.type !== 'card') return true;
    const key = region.lineId ?? `${region.page}|${region.lineText}`;
    const iban = ibanByLine.get(key);
    if (!iban) return true;
    const card = region.text.toLowerCase().replace(/[^a-z0-9]/g, '');
    return !(iban.includes(card) && card.length >= 12);
  });
  return filtered;
}

const r6 = (v) => Number(v.toFixed(6));

export function clampRect(rect) {
  const x = Math.max(0, Math.min(1, rect.x));
  const y = Math.max(0, Math.min(1, rect.y));
  const w = Math.max(0.001, Math.min(1 - x, rect.w));
  const h = Math.max(0.001, Math.min(1 - y, rect.h));
  return { x: r6(x), y: r6(y), w: r6(w), h: r6(h) };
}

export function normalizeDragRect(x0, y0, x1, y1) {
  let x = Math.min(x0, x1), y = Math.min(y0, y1);
  let w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  x = Math.max(0, Math.min(1, x)); y = Math.max(0, Math.min(1, y));
  w = Math.max(0.002, Math.min(1 - x, w)); h = Math.max(0.002, Math.min(1 - y, h));
  return clampRect({ x, y, w, h });
}

export function selectedRedactionBoxes(regions, manualRects, page = 1) {
  const boxes = [];
  for (const r of regions || []) {
    if (r.page === page && r.selected) boxes.push({ ...r.bbox, source: 'pattern', id: r.id });
  }
  for (const m of manualRects || []) {
    if (m.page === page) boxes.push({ ...m.bbox, source: 'manual', id: m.id });
  }
  return boxes;
}

export function redactionStats(regions, manualRects) {
  const detected = regions || [];
  const selected = detected.filter((r) => r.selected).length + (manualRects?.length || 0);
  return { detected: detected.length, selected, manual: manualRects?.length || 0 };
}

// Keep a reference so tree-shaking does not flag the shared feature module as unused in bundled contexts.
export const _featureVersion = extractTextFeatures('').length;
