/**
 * Helpers to inject enriched entities into SQL prompts and repair
 * LLM date predicates that ignore "this month" / similar phrases.
 */

import type { EnrichedQuery } from './query-enricher.js';

/** Format Date as YYYY-MM-DD in local calendar (matches enricher). */
export function toDateOnly(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Normalize ISO or date strings to YYYY-MM-DD. */
export function toDateOnlyString(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value.slice(0, 10);
  }
  return toDateOnly(d);
}

export function buildEnrichmentPromptSection(enriched: EnrichedQuery): string {
  const lines: string[] = ['## Resolved Entities (MUST follow — do not invent different values)'];

  const start = enriched.temporalResolution.startDate ?? enriched.entities.dates?.startDate;
  const end = enriched.temporalResolution.endDate ?? enriched.entities.dates?.endDate;
  const phrases = Object.keys(enriched.temporalResolution.resolvedPhrases);

  if (start && end && phrases.length > 0) {
    const startDay = toDateOnlyString(start);
    const endDay = toDateOnlyString(end);
    lines.push(`- Date range for this query: t.date >= '${startDay}' AND t.date <= '${endDay}'`);
    lines.push(`- Relative phrases resolved: ${phrases.join(', ')}`);
    lines.push(`- Use ONLY these dates for relative time phrases. Never expand the window.`);
  }

  const searchTerms = enriched.entities.searchTerms ?? [];
  const merchants = enriched.entities.merchants ?? [];
  const categories = enriched.entities.categories ?? [];
  const terms = [...new Set([...searchTerms, ...merchants, ...categories])];

  if (terms.length > 0) {
    lines.push(`- Free-text search terms: ${terms.map((t) => `"${t}"`).join(', ')}`);
    lines.push(
      `- For each term, match with OR across: t.merchant ILIKE '%term%', t.description ILIKE '%term%', t.notes ILIKE '%term%', c.name ILIKE '%term%'`
    );
    lines.push(`- LEFT JOIN categories c ON t.category_id = c.id when using category name filters`);
  }

  if (enriched.entities.amounts) {
    const { min, max } = enriched.entities.amounts;
    if (min !== undefined) lines.push(`- Amount minimum: ${min}`);
    if (max !== undefined) lines.push(`- Amount maximum: ${max}`);
  }

  if (lines.length === 1) {
    return '';
  }

  return lines.join('\n');
}

/**
 * Replace or inject date predicates so they match the enricher's range.
 */
export function repairSqlDateRange(
  sql: string,
  startDate: string,
  endDate: string
): { sql: string; repaired: boolean } {
  const startDay = toDateOnlyString(startDate);
  const endDay = toDateOnlyString(endDate);

  let next = sql;
  let repaired = false;

  const betweenRe =
    /\b(\w+\.)?date\s+BETWEEN\s+'[^']+'\s+AND\s+'[^']+'/gi;
  if (betweenRe.test(sql)) {
    next = next.replace(
      /\b(\w+\.)?date\s+BETWEEN\s+'[^']+'\s+AND\s+'[^']+'/gi,
      (_m, alias?: string) =>
        `${alias ?? ''}date >= '${startDay}' AND ${alias ?? ''}date <= '${endDay}'`
    );
    repaired = true;
  }

  if (/\b(\w+\.)?date\s*>=\s*'[^']+'/i.test(next)) {
    next = next.replace(
      /\b(\w+\.)?date\s*>=\s*'[^']+'/gi,
      (_m, alias?: string) => `${alias ?? ''}date >= '${startDay}'`
    );
    repaired = true;
  }
  if (/\b(\w+\.)?date\s*<=\s*'[^']+'/i.test(next)) {
    next = next.replace(
      /\b(\w+\.)?date\s*<=\s*'[^']+'/gi,
      (_m, alias?: string) => `${alias ?? ''}date <= '${endDay}'`
    );
    repaired = true;
  } else if (/\b(\w+\.)?date\s*<\s*'[^']+'/i.test(next)) {
    next = next.replace(
      /\b(\w+\.)?date\s*<\s*'[^']+'/gi,
      (_m, alias?: string) => `${alias ?? ''}date <= '${endDay}'`
    );
    repaired = true;
  }

  // No date filter present — inject into WHERE
  if (!/\bdate\s*(>=|<=|<|>|BETWEEN)\b/i.test(next)) {
    const dateClause = `date >= '${startDay}' AND date <= '${endDay}'`;
    if (/\bWHERE\b/i.test(next)) {
      next = next.replace(/\bWHERE\b/i, `WHERE ${dateClause} AND`);
    } else if (/\bLIMIT\b/i.test(next)) {
      next = next.replace(/\bLIMIT\b/i, `WHERE ${dateClause} LIMIT`);
    } else {
      next = next.replace(/\s*;?\s*$/, ` WHERE ${dateClause}`);
    }
    repaired = true;
  }

  return { sql: next, repaired };
}
