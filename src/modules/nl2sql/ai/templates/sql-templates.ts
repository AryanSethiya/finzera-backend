/**
 * Build parameterized, workspace-scoped SQL from validated slots.
 *
 * Every user-derived value (workspace id, dates, ids, merchant text, amounts,
 * labels) goes in as a bound parameter. The only raw SQL fragments are picked
 * from fixed whitelists below (date_trunc unit, sort direction, group column).
 * Every table read is filtered by workspace_id and deleted_at IS NULL.
 */

import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Granularity, GroupBy, SortOrder, TemplateIntent, TransactionType } from './slot-schema.js';

export interface DateWindow {
  start: string;
  end: string;
  label: string;
}

export interface TemplateParams {
  workspaceId: string;
  intent: Exclude<TemplateIntent, 'unsupported'>;
  transactionType: TransactionType;
  groupBy: GroupBy;
  granularity: Granularity;
  limit: number | null;
  order: SortOrder;
  categoryIds?: string[];
  categoryLabel?: string;
  accountIds?: string[];
  accountLabel?: string;
  merchant?: string;
  minAmount?: number;
  maxAmount?: number;
  /** Primary window (all intents except compare) */
  window?: DateWindow;
  /** Exactly two windows for compare */
  periods?: [DateWindow, DateWindow];
}

export interface BuiltQuery {
  query: SQL;
  /** Postgres text with $n placeholders */
  text: string;
  params: unknown[];
  /** Readable SQL with values inlined, for display only (never executed) */
  display: string;
  explanation: string;
}

const dialect = new PgDialect();

const TRUNC: Record<Granularity, string> = { day: 'day', week: 'week', month: 'month', year: 'year' };
const DIRECTION: Record<SortOrder, string> = { desc: 'DESC', asc: 'ASC' };
const MAX_TOP = 50;
const MAX_LIST = 100;
const DEFAULT_TOP = 5;
const DEFAULT_LIST = 20;

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function clampLimit(limit: number | null, fallback: number, max: number): number {
  if (limit === null || !Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(limit)));
}

/** Transaction filters shared by every transaction template (alias t). */
function transactionFilters(p: TemplateParams, window?: DateWindow): SQL {
  const parts: SQL[] = [sql`t.workspace_id = ${p.workspaceId}`, sql`t.deleted_at IS NULL`];

  if (p.transactionType !== 'all') parts.push(sql`t.type = ${p.transactionType}`);
  if (window) parts.push(sql`t.date >= ${window.start}`, sql`t.date <= ${window.end}`);
  if (p.categoryIds?.length) parts.push(sql`t.category_id IN ${p.categoryIds}`);
  if (p.accountIds?.length) parts.push(sql`t.account_id IN ${p.accountIds}`);
  if (p.merchant) {
    const pattern = `%${escapeLike(p.merchant)}%`;
    parts.push(sql`(t.merchant ILIKE ${pattern} OR t.description ILIKE ${pattern})`);
  }
  if (p.minAmount !== undefined) parts.push(sql`t.amount::numeric >= ${p.minAmount}`);
  if (p.maxAmount !== undefined) parts.push(sql`t.amount::numeric <= ${p.maxAmount}`);

  return sql.join(parts, sql` AND `);
}

/** Joins whose rows are also scoped to the workspace. */
function joins(p: TemplateParams): SQL {
  return sql`LEFT JOIN categories c ON c.id = t.category_id AND c.workspace_id = ${p.workspaceId} AND c.deleted_at IS NULL
LEFT JOIN accounts a ON a.id = t.account_id AND a.workspace_id = ${p.workspaceId} AND a.deleted_at IS NULL`;
}

function describe(p: TemplateParams): string {
  const what = p.transactionType === 'income' ? 'income' : p.transactionType === 'expense' ? 'spending' : 'transactions';
  const bits = [what];
  if (p.categoryLabel) bits.push(`in ${p.categoryLabel}`);
  if (p.accountLabel) bits.push(`from ${p.accountLabel}`);
  if (p.merchant) bits.push(`matching "${p.merchant}"`);
  if (p.minAmount !== undefined) bits.push(`of at least ${p.minAmount}`);
  if (p.maxAmount !== undefined) bits.push(`of at most ${p.maxAmount}`);
  if (p.window) bits.push(`for ${p.window.label} (${p.window.start} to ${p.window.end})`);
  return bits.join(' ');
}

function build(p: TemplateParams): { query: SQL; explanation: string } {
  const where = transactionFilters(p, p.window);
  const desc = describe(p);

  switch (p.intent) {
    case 'total':
      return {
        query: sql`SELECT COALESCE(SUM(t.amount::numeric), 0) AS total, COUNT(*) AS transaction_count
FROM transactions t
WHERE ${where}`,
        explanation: `Total ${desc}.`,
      };

    case 'count':
      return {
        query: sql`SELECT COUNT(*) AS transaction_count
FROM transactions t
WHERE ${where}`,
        explanation: `Number of ${desc}.`,
      };

    case 'average':
      return {
        query: sql`SELECT COALESCE(ROUND(AVG(t.amount::numeric), 2), 0) AS average, COUNT(*) AS transaction_count
FROM transactions t
WHERE ${where}`,
        explanation: `Average ${desc}.`,
      };

    case 'top_n': {
      const n = clampLimit(p.limit, DEFAULT_TOP, MAX_TOP);
      const dir = sql.raw(DIRECTION[p.order]);
      if (p.groupBy === 'none') {
        return {
          query: sql`SELECT t.date, t.description, t.merchant, t.amount::numeric AS amount, t.type,
  c.name AS category, a.name AS account
FROM transactions t
${joins(p)}
WHERE ${where}
ORDER BY t.amount::numeric ${dir}, t.date DESC
LIMIT ${n}`,
          explanation: `${p.order === 'asc' ? 'Smallest' : 'Largest'} ${n} ${desc}.`,
        };
      }
      const label =
        p.groupBy === 'category'
          ? sql.raw(`COALESCE(c.name, 'Uncategorized')`)
          : p.groupBy === 'account'
            ? sql.raw(`COALESCE(a.name, 'No account')`)
            : sql.raw(`COALESCE(NULLIF(TRIM(t.merchant), ''), t.description)`);
      return {
        query: sql`SELECT ${label} AS ${sql.raw(p.groupBy)}, SUM(t.amount::numeric) AS total, COUNT(*) AS transaction_count
FROM transactions t
${joins(p)}
WHERE ${where}
GROUP BY 1
ORDER BY total ${dir}
LIMIT ${n}`,
        explanation: `Top ${n} ${p.groupBy === 'category' ? 'categories' : `${p.groupBy}s`} by ${desc}.`,
      };
    }

    case 'trend': {
      const unit = sql.raw(`'${TRUNC[p.granularity]}'`);
      return {
        query: sql`SELECT date_trunc(${unit}, t.date)::date AS period, SUM(t.amount::numeric) AS total, COUNT(*) AS transaction_count
FROM transactions t
WHERE ${where}
GROUP BY 1
ORDER BY 1 ASC
LIMIT 400`,
        explanation: `${desc[0].toUpperCase()}${desc.slice(1)}, by ${p.granularity}.`,
      };
    }

    case 'compare': {
      if (!p.periods) throw new Error('compare needs two periods');
      const [a, b] = p.periods;
      const row = (w: DateWindow, ord: number) => sql`SELECT ${ord}::int AS ord, ${w.label}::text AS period, ${w.start}::date AS start_date, ${w.end}::date AS end_date,
  COALESCE(SUM(t.amount::numeric), 0) AS total, COUNT(*) AS transaction_count
FROM transactions t
WHERE ${transactionFilters(p, w)}`;
      const base = describe({ ...p, window: undefined });
      return {
        query: sql`SELECT period, start_date, end_date, total, transaction_count FROM (
${row(a, 1)}
UNION ALL
${row(b, 2)}
) periods
ORDER BY ord`,
        explanation: `Compare ${base}: ${a.label} vs ${b.label}.`,
      };
    }

    case 'list': {
      const n = clampLimit(p.limit, DEFAULT_LIST, MAX_LIST);
      return {
        query: sql`SELECT t.date, t.description, t.merchant, t.amount::numeric AS amount, t.type,
  c.name AS category, a.name AS account
FROM transactions t
${joins(p)}
WHERE ${where}
ORDER BY t.date DESC, t.created_at DESC
LIMIT ${n}`,
        explanation: `Latest ${n} ${desc}.`,
      };
    }

    case 'balance': {
      const parts: SQL[] = [sql`a.workspace_id = ${p.workspaceId}`, sql`a.deleted_at IS NULL`];
      if (p.accountIds?.length) parts.push(sql`a.id IN ${p.accountIds}`);
      return {
        query: sql`SELECT a.name AS account, a.type, a.balance::numeric AS balance, a.currency
FROM accounts a
WHERE ${sql.join(parts, sql` AND `)}
ORDER BY a.balance::numeric DESC
LIMIT 100`,
        explanation: p.accountLabel ? `Current balance of ${p.accountLabel}.` : 'Current balance of each account.',
      };
    }
  }
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Inline params into the text for showing the user. Never executed. */
export function toDisplaySql(text: string, params: unknown[]): string {
  return text.replace(/\$(\d+)/g, (_, i: string) => literal(params[Number(i) - 1]));
}

export function buildTemplateQuery(p: TemplateParams): BuiltQuery {
  const { query, explanation } = build(p);
  const { sql: text, params } = dialect.sqlToQuery(query);
  return { query, text, params, display: toDisplaySql(text, params), explanation };
}
