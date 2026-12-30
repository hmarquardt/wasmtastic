/**
 * RFC 4180 CSV parser, exact integer-cent currency parser,
 * and CSV formula-injection neutralization for safe spreadsheet export.
 */

export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 20_000;

export function parseCsv(raw, { maxBytes = MAX_CSV_BYTES, maxRows = MAX_CSV_ROWS } = {}) {
  if (typeof raw !== 'string') throw new Error('CSV input must be text.');
  if (raw.length > maxBytes) throw new Error(`CSV exceeds ${maxBytes}-byte resource limit.`);
  const text = raw.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      if (rows.length > maxRows + 1) throw new Error(`CSV exceeds ${maxRows}-row resource limit.`);
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('Malformed CSV: unterminated quoted field.');
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  if (rows.length > maxRows + 1) throw new Error(`CSV exceeds ${maxRows}-row resource limit.`);
  if (rows.length === 0) return { headers: [], records: [] };

  const headers = rows[0].map((h) => h.trim());
  const records = [];
  for (let r = 1; r < rows.length; r += 1) {
    const vals = rows[r];
    if (vals.length !== headers.length) {
      throw new Error(`Malformed CSV row ${r + 1}: expected ${headers.length} columns, got ${vals.length}.`);
    }
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) obj[headers[c]] = vals[c];
    records.push(obj);
  }
  return { headers, records };
}

/**
 * Exact integer-cent currency parser. Zero floating-point arithmetic.
 * Accepts "$1,240.50", "1240.5", "1240", "-42.05", "(42.05)".
 */
export function parseMoneyToCents(raw) {
  if (typeof raw !== 'string') throw new Error(`Invalid currency value: ${String(raw)}`);
  let s = raw.trim();
  if (!s) throw new Error('Missing currency amount.');
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[$,\s]/g, '');
  if (s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) {
    throw new Error(`Malformed currency amount: "${raw}"`);
  }
  const [dollars, frac = ''] = s.split('.');
  const cents = Number(dollars) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error(`Currency amount overflow: "${raw}"`);
  return neg ? -cents : cents;
}

export function formatCents(cents) {
  const n = Math.trunc(Number(cents) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const d = Math.floor(abs / 100).toLocaleString('en-US');
  const c = String(abs % 100).padStart(2, '0');
  return `${sign}$${d}.${c}`;
}

/**
 * Neutralize CSV formula injection (CWE-1236) on export.
 * Prefixes cells starting with =, +, -, @, \t, or \r with a single apostrophe.
 */
export function neutralizeCsvCell(value) {
  const s = value == null ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function toSafeCsv(headers, rows) {
  const lines = [headers.map(neutralizeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => neutralizeCsvCell(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}
