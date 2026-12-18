/**
 * Deterministic date resolution for the template NL2SQL path.
 *
 * Every time phrase is turned into an exact [start, end] range here, in code,
 * so the model never has to produce or reason about dates. Ranges are returned
 * in the order they appear in the question, which is what `compare` relies on
 * ("this month vs last month" => [this month, last month]).
 *
 * Weeks start on Monday. All dates are local calendar days (YYYY-MM-DD).
 */

import { toDateOnly } from '../sql-enrichment.js';

export interface ResolvedRange {
  start: string;
  end: string;
  /** Human label, e.g. "last month" or "March 2026" */
  label: string;
  /** The exact text that matched */
  phrase: string;
  /** Character offset of the phrase in the question */
  index: number;
}

export interface DateResolution {
  ranges: ResolvedRange[];
}

const MONTHS: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sept: 8, sep: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// Words that must precede a bare month name or year for it to count as a date.
// Keeps "may" (the verb) and amounts like "over 2000" out.
const DATE_LEAD = '(?:in|for|during|since|of|vs\\.?|versus|and|or|to|from|compare|between|than)';

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

function day(y: number, m: number, d: number): string {
  return toDateOnly(new Date(y, m, d));
}

function startOfWeek(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const offset = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - offset);
  return d;
}

function addDays(d: Date, n: number): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

function monthRange(year: number, month: number): { start: string; end: string } {
  return { start: day(year, month, 1), end: day(year, month + 1, 0) };
}

function parseCount(raw: string): number | null {
  const n = Number.parseInt(raw, 10);
  if (Number.isFinite(n)) return n;
  return NUMBER_WORDS[raw.toLowerCase()] ?? null;
}

type Resolver = (m: RegExpExecArray, now: Date) => { start: string; end: string; label: string } | null;

interface Rule {
  pattern: RegExp;
  resolve: Resolver;
}

const RULES: Rule[] = [
  {
    pattern: /\btoday\b/gi,
    resolve: (_m, now) => {
      const d = toDateOnly(now);
      return { start: d, end: d, label: 'today' };
    },
  },
  {
    pattern: /\byesterday\b/gi,
    resolve: (_m, now) => {
      const d = toDateOnly(addDays(now, -1));
      return { start: d, end: d, label: 'yesterday' };
    },
  },
  {
    pattern: /\b(?:this|current)\s+week\b/gi,
    resolve: (_m, now) => {
      const s = startOfWeek(now);
      return { start: toDateOnly(s), end: toDateOnly(addDays(s, 6)), label: 'this week' };
    },
  },
  {
    pattern: /\b(?:last|previous|prior)\s+week\b/gi,
    resolve: (_m, now) => {
      const s = addDays(startOfWeek(now), -7);
      return { start: toDateOnly(s), end: toDateOnly(addDays(s, 6)), label: 'last week' };
    },
  },
  {
    pattern: /\b(?:this|current)\s+month\b/gi,
    resolve: (_m, now) => ({ ...monthRange(now.getFullYear(), now.getMonth()), label: 'this month' }),
  },
  {
    pattern: /\b(?:last|previous|prior)\s+month\b/gi,
    resolve: (_m, now) => ({ ...monthRange(now.getFullYear(), now.getMonth() - 1), label: 'last month' }),
  },
  {
    pattern: /\b(?:this|current)\s+quarter\b/gi,
    resolve: (_m, now) => {
      const q = Math.floor(now.getMonth() / 3);
      return { start: day(now.getFullYear(), q * 3, 1), end: day(now.getFullYear(), q * 3 + 3, 0), label: 'this quarter' };
    },
  },
  {
    pattern: /\b(?:last|previous|prior)\s+quarter\b/gi,
    resolve: (_m, now) => {
      const q = Math.floor(now.getMonth() / 3) - 1;
      return { start: day(now.getFullYear(), q * 3, 1), end: day(now.getFullYear(), q * 3 + 3, 0), label: 'last quarter' };
    },
  },
  {
    pattern: /\b(?:this|current)\s+year\b|\bytd\b|\byear\s+to\s+date\b/gi,
    resolve: (_m, now) => ({ start: day(now.getFullYear(), 0, 1), end: toDateOnly(now), label: 'this year' }),
  },
  {
    pattern: /\b(?:last|previous|prior)\s+year\b/gi,
    resolve: (_m, now) => ({
      start: day(now.getFullYear() - 1, 0, 1),
      end: day(now.getFullYear() - 1, 11, 31),
      label: 'last year',
    }),
  },
  {
    // "last 30 days", "past 3 months", "previous two weeks"
    pattern: /\b(?:last|past|previous)\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(days?|weeks?|months?|years?)\b/gi,
    resolve: (m, now) => {
      const n = parseCount(m[1]);
      if (!n || n <= 0) return null;
      const unit = m[2].toLowerCase();
      let start: Date;
      if (unit.startsWith('day')) start = addDays(now, -(n - 1));
      else if (unit.startsWith('week')) start = addDays(now, -(n * 7 - 1));
      else if (unit.startsWith('month')) start = new Date(now.getFullYear(), now.getMonth() - n, now.getDate() + 1);
      else start = new Date(now.getFullYear() - n, now.getMonth(), now.getDate() + 1);
      return { start: toDateOnly(start), end: toDateOnly(now), label: `last ${n} ${unit}` };
    },
  },
  {
    // "March 2026", "mar 2025"
    pattern: /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.?\s+((?:19|20)\d{2})\b/gi,
    resolve: (m) => {
      const month = MONTHS[m[1].toLowerCase()];
      const year = Number.parseInt(m[2], 10);
      return { ...monthRange(year, month), label: `${MONTH_NAMES[month]} ${year}` };
    },
  },
  {
    // "in March", "vs February" (no year: most recent such month that is not in the future)
    pattern: new RegExp(
      `\\b${DATE_LEAD}\\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\b(?!\\.?\\s+(?:19|20)\\d{2})`,
      'gi'
    ),
    resolve: (m, now) => {
      const month = MONTHS[m[1].toLowerCase()];
      const year = month > now.getMonth() ? now.getFullYear() - 1 : now.getFullYear();
      return { ...monthRange(year, month), label: `${MONTH_NAMES[month]} ${year}` };
    },
  },
  {
    // "in 2025", "2024 vs 2025" (bare year needs a lead word, see DATE_LEAD)
    pattern: new RegExp(`(?:\\b${DATE_LEAD}\\s+|^)((?:19|20)\\d{2})\\b`, 'gi'),
    resolve: (m) => {
      const year = Number.parseInt(m[1], 10);
      return { start: day(year, 0, 1), end: day(year, 11, 31), label: String(year) };
    },
  },
];

/**
 * Find every time phrase in the question and resolve it to exact dates.
 * Overlapping matches keep the earliest, longest one.
 */
export function resolveDates(query: string, now: Date = new Date()): DateResolution {
  const found: ResolvedRange[] = [];

  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(query)) !== null) {
      const resolved = rule.resolve(m, now);
      if (resolved) {
        found.push({ ...resolved, phrase: m[0].trim(), index: m.index });
      }
      if (m[0].length === 0) rule.pattern.lastIndex++;
    }
  }

  found.sort((a, b) => a.index - b.index || b.phrase.length - a.phrase.length);

  const ranges: ResolvedRange[] = [];
  let coveredUntil = -1;
  for (const r of found) {
    if (r.index < coveredUntil) continue; // overlaps a phrase we already took
    ranges.push(r);
    coveredUntil = r.index + r.phrase.length;
  }

  return { ranges };
}

/** Default window for a trend question that names no period. */
export function defaultTrendRange(
  granularity: 'day' | 'week' | 'month' | 'year',
  now: Date = new Date()
): ResolvedRange {
  let start: Date;
  let label: string;
  switch (granularity) {
    case 'day':
      start = addDays(now, -29);
      label = 'last 30 days';
      break;
    case 'week':
      start = addDays(startOfWeek(now), -7 * 11);
      label = 'last 12 weeks';
      break;
    case 'year':
      start = new Date(now.getFullYear() - 4, 0, 1);
      label = 'last 5 years';
      break;
    default:
      start = new Date(now.getFullYear(), now.getMonth() - 11, 1);
      label = 'last 12 months';
  }
  return { start: toDateOnly(start), end: toDateOnly(now), label, phrase: '', index: -1 };
}
