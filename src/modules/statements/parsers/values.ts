/**
 * Parsing of the dates and amounts found in bank statements.
 *
 * Statements write dates in many ways (01/11/26, 01-Nov-2026, 2026-11-01,
 * 1 Nov 26) and amounts with currency marks, Indian digit grouping
 * (1,23,456.00), trailing Dr/Cr and parentheses for negatives.
 */

export type DateOrder = 'dmy' | 'mdy';

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const NUMERIC_DATE = /^(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{2,4})$/;
const NAMED_DATE = /^(\d{1,2})[\s\-/.,]*([A-Za-z]{3,9})[\s\-/.,']*(\d{2,4})$/;
const NAMED_DATE_MDY = /^([A-Za-z]{3,9})[\s\-/.]*(\d{1,2})[\s,\-/.]+(\d{2,4})$/;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function fullYear(y: number): number {
  if (y >= 100) return y;
  return y >= 70 ? 1900 + y : 2000 + y;
}

function valid(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1970 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31/02
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Strip a trailing time ("01/11/2026 10:32:11") and surrounding noise. */
function cleanDateText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AaPp][Mm])?$/, '')
    .replace(/^[^\dA-Za-z]+|[^\dA-Za-z]+$/g, '');
}

/** Which order (day/month or month/day) a list of numeric dates must be in. */
export function detectDateOrder(samples: string[], fallback: DateOrder = 'dmy'): DateOrder {
  for (const s of samples) {
    const m = cleanDateText(s).match(NUMERIC_DATE);
    if (!m || m[1].length === 4) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return 'dmy';
    if (b > 12 && a <= 12) return 'mdy';
  }
  return fallback;
}

/** Parse a statement date to YYYY-MM-DD, or null when the text is not a date. */
export function parseStatementDate(raw: string, order: DateOrder = 'dmy'): string | null {
  if (!raw) return null;
  const s = cleanDateText(raw);
  if (s.length < 6 || s.length > 24) return null;

  let m = s.match(NUMERIC_DATE);
  if (m) {
    if (m[1].length === 4) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
    if (m[3].length === 3) return null;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = fullYear(Number(m[3]));
    return order === 'mdy' ? valid(y, a, b) : valid(y, b, a);
  }

  m = s.match(NAMED_DATE);
  if (m) {
    const month = MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (!month) return null;
    return valid(fullYear(Number(m[3])), month, Number(m[1]));
  }

  m = s.match(NAMED_DATE_MDY);
  if (m) {
    const month = MONTHS[m[1].toLowerCase().slice(0, 3)];
    if (!month) return null;
    return valid(fullYear(Number(m[3])), month, Number(m[2]));
  }

  return null;
}

export interface ParsedAmount {
  /** Absolute value with two decimals, e.g. "1874.25". */
  value: string;
  /** -1 when the text marks a debit (minus, parentheses, Dr), 1 for Cr or plus, 0 when unmarked. */
  sign: -1 | 0 | 1;
}

// Some banks (Indian Bank exports) print three decimals: "20097.260 CR".
const AMOUNT_BODY = /^\d{1,3}(,\d{2,3})*(\.\d{1,3})?$|^\d+(\.\d{1,3})?$/;

/** Parse a money cell. Returns null for empty cells, dashes, and anything that is not an amount. */
export function parseAmount(raw: string): ParsedAmount | null {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s || /^[-–—.]+$/.test(s)) return null;

  let sign: -1 | 0 | 1 = 0;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1).trim();
  }
  const suffix = s.match(/\s*\(?\b(dr|cr)\b\.?\)?$/i);
  if (suffix) {
    sign = suffix[1].toLowerCase() === 'dr' ? -1 : 1;
    s = s.slice(0, suffix.index).trim();
  }
  s = s.replace(/^(₹|rs\.?|inr|\$|usd|€|£)\s*/i, '').replace(/\s*(₹|inr)$/i, '').trim();
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    sign = 1;
    s = s.slice(1).trim();
  }
  s = s.replace(/^(₹|rs\.?|inr|\$)\s*/i, '');
  if (!AMOUNT_BODY.test(s)) return null;

  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return { value: n.toFixed(2), sign };
}

/** True when a cell looks like an amount (used to spot amount columns and footers). */
export function isAmount(raw: string): boolean {
  return parseAmount(raw) !== null;
}
