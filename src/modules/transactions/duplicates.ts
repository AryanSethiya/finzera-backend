/**
 * Duplicate detection for imports: does a transaction about to be created
 * already exist in the workspace?
 *
 *  exact    same type, amount and date, and the same description or merchant
 *           (the same statement row imported twice).
 *  possible same type and amount, and either the same date, or a date up to
 *           two days away with a matching description or merchant (the user
 *           typed it in by hand, or the bank posted it a day later).
 *
 * One existing transaction is matched to at most one candidate, so two real
 * ₹60 teas on the same day are not both flagged against a single saved one.
 */

import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { db } from '../../db/connection.js';
import { transactions } from '../../db/schema/transactions.js';

export interface DuplicateCandidate {
  date: string;
  amount: string;
  type: 'income' | 'expense';
  description: string;
  merchantKey?: string | null;
}

export interface ExistingTransaction {
  id: string;
  date: string | Date;
  amount: string;
  type: 'income' | 'expense';
  description: string;
  merchant: string | null;
}

export interface DuplicateMatch {
  transactionId: string;
  kind: 'exact' | 'possible';
}

/**
 * The Postgres driver hands `date` columns back as Date objects at UTC
 * midnight, not as strings. Turn either form into YYYY-MM-DD.
 */
export function isoDate(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[^a-z]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const dayMs = 24 * 60 * 60 * 1000;
const daysApart = (a: string | Date, b: string | Date): number =>
  Math.abs(Date.parse(`${isoDate(a)}T00:00:00Z`) - Date.parse(`${isoDate(b)}T00:00:00Z`)) / dayMs;

function textMatches(c: DuplicateCandidate, e: ExistingTransaction): boolean {
  const cd = normalizeText(c.description);
  const ed = normalizeText(e.description);
  if (cd && cd === ed) return true;
  const key = c.merchantKey?.trim();
  if (key && key.length >= 3) {
    const hay = ` ${ed} ${normalizeText(e.merchant ?? '')} `;
    if (hay.includes(` ${key} `) || hay.includes(` ${key.split(' ')[0]} `)) return true;
  }
  return false;
}

export function matchDuplicates(candidates: DuplicateCandidate[], existing: ExistingTransaction[]): Array<DuplicateMatch | null> {
  const used = new Set<string>();
  const byAmount = new Map<string, ExistingTransaction[]>();
  for (const e of existing) {
    const k = `${e.type}|${Number(e.amount).toFixed(2)}`;
    const list = byAmount.get(k) ?? [];
    list.push(e);
    byAmount.set(k, list);
  }

  const result: Array<DuplicateMatch | null> = candidates.map(() => null);
  // Exact matches first, so a looser match cannot take the row an exact one needs.
  for (const pass of ['exact', 'possible'] as const) {
    candidates.forEach((c, idx) => {
      if (result[idx]) return;
      const pool = byAmount.get(`${c.type}|${Number(c.amount).toFixed(2)}`) ?? [];
      for (const e of pool) {
        if (used.has(e.id)) continue;
        const gap = daysApart(c.date, e.date);
        const text = textMatches(c, e);
        const ok = pass === 'exact' ? gap === 0 && text : gap === 0 || (gap <= 2 && text);
        if (ok) {
          used.add(e.id);
          result[idx] = { transactionId: e.id, kind: pass };
          return;
        }
      }
    });
  }
  return result;
}

/** Look up the workspace's live transactions around the candidates' dates and match them. */
export async function findDuplicates(workspaceId: string, candidates: DuplicateCandidate[]): Promise<Array<DuplicateMatch | null>> {
  if (candidates.length === 0) return [];
  const dates = candidates.map((c) => c.date).sort();
  const shift = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      type: transactions.type,
      description: transactions.description,
      merchant: transactions.merchant,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        isNull(transactions.deletedAt),
        gte(transactions.date, shift(dates[0], -2)),
        lte(transactions.date, shift(dates[dates.length - 1], 2))
      )
    );
  return matchDuplicates(candidates, rows);
}
