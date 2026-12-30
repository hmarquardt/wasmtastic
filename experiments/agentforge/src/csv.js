/**
 * RFC 4180 CSV parser, exact integer-cent currency parser (BigInt-validated),
 * strict ISO-8601 date parser, and CSV formula-injection neutralization.
 * Artifact hashed directly by wt/csv-parse@1.0.0.
 */

export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 20_000;
/**
 * Maximum single-row absolute amount in cents: $1,000,000,000.00 (1e11 cents).
 * Guarantees 20,000 rows * MAX_ROW_CENTS = 2e15 < Number.MAX_SAFE_INTEGER (9.007e15)
 * and vastly within signed 64-bit integer range (9.223e18).
 */
export const MAX_ROW_CENTS = 100_000_000_000;
export const DATE_MISSING = -2147483648;
const MAX_ROW_CENTS_BIG = BigInt(MAX_ROW_CENTS);
const MS_PER_DAY = 86_400_000;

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
 * Exact integer-cent currency parser using BigInt validation. Zero floating-point arithmetic.
 * Accepts "$1,240.50", "1240.5", "1240", "-42.05", "(42.05)".
 * Rejects amounts with > 2 decimal digits or |cents| > MAX_ROW_CENTS ($1,000,000,000.00).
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
  const absBig = BigInt(dollars) * 100n + BigInt(frac.padEnd(2, '0'));
  if (absBig > MAX_ROW_CENTS_BIG) {
    throw new Error(`Currency amount exceeds validated bound ($1,000,000,000.00): "${raw}"`);
  }
  const cents = Number(absBig);
  if (!Number.isSafeInteger(cents)) throw new Error(`Currency amount overflow: "${raw}"`);
  return neg && cents !== 0 ? -cents : cents;
}

/**
 * Strict ISO-8601 date parser returning integer UTC epoch day.
 * Empty/whitespace returns DATE_MISSING sentinel. Rejects invalid calendar dates (e.g., 2026-02-30).
 */
export function parseIsoDateToEpochDay(raw) {
  if (raw == null) return DATE_MISSING;
  const s = String(raw).trim();
  if (!s) return DATE_MISSING;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`Malformed ISO date "${raw}" (expected YYYY-MM-DD).`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${raw}".`);
  }
  const epochDay = Math.floor(ms / MS_PER_DAY);
  if (epochDay === DATE_MISSING || epochDay < -2147483647 || epochDay > 2147483647) {
    throw new Error(`Date out of supported range: "${raw}"`);
  }
  return epochDay;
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
