/**
 * Turn a statement table (rows of cells, from a spreadsheet or rebuilt from a
 * PDF layout) into transactions.
 *
 * Steps: find the header row by its words, map columns (date, description,
 * debit, credit, amount, Dr/Cr, balance, reference), read every dated row,
 * glue undated text lines onto the row above (wrapped narrations), and use
 * running balances to decide or check whether a row is money in or out.
 */

import { detectDateOrder, parseAmount, parseStatementDate, type DateOrder } from './values.js';
import type { StatementRow } from './types.js';

export type ColumnRole = 'date' | 'valueDate' | 'description' | 'debit' | 'credit' | 'amount' | 'drcr' | 'balance' | 'reference';

const HEADER_PATTERNS: Array<[ColumnRole, RegExp]> = [
  ['valueDate', /^value\s*(date|dt)\.?$/i],
  ['date', /^((txn|tran|trans|transaction|posting|post|book|entry)\.?\s*)?(date|dt)\.?$|^date$|^date\s*(&|and|\/)\s*time$/i],
  ['balance', /balance|bal\.?$/i],
  ['debit', /withdraw|debit|^dr\.?$|^dr\.?\s*amount|paid\s*out|money\s*out|^outflow/i],
  ['credit', /deposit|credit|^cr\.?$|^cr\.?\s*amount|paid\s*in|money\s*in|^inflow/i],
  ['drcr', /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|txn\s*type|debit\s*\/\s*credit)\.?$/i],
  ['amount', /amount|amt\.?$/i],
  ['reference', /ref|chq|cheque|check|utr|instrument/i],
  ['description', /narration|description|particular|details|remark|transaction\s*info|^transaction$|memo|payee/i],
];

export function classifyHeaderCell(cell: string): ColumnRole | null {
  const text = cell.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 40) return null;
  for (const [role, re] of HEADER_PATTERNS) {
    if (re.test(text)) return role;
  }
  return null;
}

export type ColumnMap = Partial<Record<ColumnRole, number>>;

/** Map a header row to column positions, or null when it is not a usable header. */
export function mapHeader(cells: string[]): ColumnMap | null {
  const map: ColumnMap = {};
  cells.forEach((cell, idx) => {
    const role = classifyHeaderCell(cell);
    if (role && map[role] === undefined) map[role] = idx;
  });
  if (map.date === undefined && map.valueDate !== undefined) {
    map.date = map.valueDate;
  }
  const hasMoney = map.debit !== undefined || map.credit !== undefined || map.amount !== undefined;
  if (map.date === undefined || map.description === undefined || !hasMoney) return null;
  return map;
}

export function findHeader(grid: string[][], scanRows = 80): { rowIndex: number; map: ColumnMap } | null {
  for (let i = 0; i < Math.min(grid.length, scanRows); i++) {
    const map = mapHeader(grid[i]);
    if (map) return { rowIndex: i, map };
  }
  return null;
}

export const SKIP_DESCRIPTION = /^(opening|closing)\s+balance|^balance\s+(b\/?f|c\/?f|brought|carried)|^b\/?f$|^c\/?f$|brought\s+forward|carried\s+forward|^total/i;
export const FOOTER_TEXT = /page\s*\d+(\s*of\s*\d+)?|contd\.?|continued|end of statement|computer generated|this is a system|statement summary|generated on|^\*+/i;

const cell = (row: string[], idx: number | undefined): string =>
  idx === undefined ? '' : String(row[idx] ?? '').replace(/\s+/g, ' ').trim();

interface Draft {
  date: string;
  description: string[];
  debit: ReturnType<typeof parseAmount>;
  credit: ReturnType<typeof parseAmount>;
  amount: ReturnType<typeof parseAmount>;
  drcr: string;
  balance: ReturnType<typeof parseAmount>;
  reference: string;
}

/** Join wrapped narration lines: no space after a line that ended in - or /. */
export function joinDescription(parts: string[]): string {
  return parts
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .reduce((acc, part) => (acc && /[-/]$/.test(acc) ? acc + part : acc ? `${acc} ${part}` : part), '');
}

export interface TableResult {
  rows: StatementRow[];
  warnings: string[];
}

/** A row whose money columns are all present and zero (a real "no money" line). */
function bothZero(d: Draft): boolean {
  const vals = [d.debit, d.credit, d.amount].filter((v): v is NonNullable<typeof v> => v !== null);
  return vals.length > 0 && vals.every((v) => Number(v.value) === 0);
}

function signedBalance(b: NonNullable<ReturnType<typeof parseAmount>>): number {
  return Number(b.value) * (b.sign === -1 ? -1 : 1);
}

/**
 * Read transactions from a grid. `startRow` is the first row after the header.
 * `allowContinuation(i)` lets the PDF reader say which undated lines are close
 * enough to the row above to be part of its narration.
 */
export function gridToRows(
  grid: string[][],
  map: ColumnMap,
  startRow: number,
  options: { dateOrder?: DateOrder; allowContinuation?: (rowIndex: number) => boolean } = {}
): TableResult {
  const warnings: string[] = [];
  const dateSamples = grid.slice(startRow).map((r) => cell(r, map.date)).filter(Boolean);
  const order = options.dateOrder ?? detectDateOrder(dateSamples, 'dmy');

  const drafts: Draft[] = [];
  for (let i = startRow; i < grid.length; i++) {
    const row = grid[i];
    if (!row || row.every((c) => !String(c ?? '').trim())) continue;
    if (mapHeader(row)) continue; // header repeated on a later page

    const dateText = cell(row, map.date);
    const date = parseStatementDate(dateText, order);
    const description = cell(row, map.description);

    if (!date) {
      const prev = drafts[drafts.length - 1];
      const others = row.filter((_, idx) => idx !== map.description && idx !== map.reference).map((c) => String(c ?? '').trim()).filter(Boolean);
      const isContinuation =
        prev && description && others.length === 0 && !FOOTER_TEXT.test(description) && !SKIP_DESCRIPTION.test(description) &&
        (options.allowContinuation ? options.allowContinuation(i) : true);
      if (isContinuation) {
        prev.description.push(description);
        const ref = cell(row, map.reference);
        if (ref && !prev.reference) prev.reference = ref;
      }
      continue;
    }

    drafts.push({
      date,
      description: description ? [description] : [],
      debit: parseAmount(cell(row, map.debit)),
      credit: parseAmount(cell(row, map.credit)),
      amount: parseAmount(cell(row, map.amount)),
      drcr: cell(row, map.drcr).toLowerCase(),
      balance: parseAmount(cell(row, map.balance)),
      reference: cell(row, map.reference),
    });
  }

  const rows: StatementRow[] = [];
  let prevBalance: number | null = null;
  let mismatches = 0;
  let noAmount = 0;

  for (const d of drafts) {
    // Wrapped narrations: no space after a line that ended in - or /.
    const description = joinDescription(d.description);
    const balance = d.balance ? signedBalance(d.balance) : null;

    let value: string | null = null;
    let type: 'income' | 'expense' | null = null;

    const debit = d.debit && Number(d.debit.value) > 0 ? d.debit : null;
    const credit = d.credit && Number(d.credit.value) > 0 ? d.credit : null;
    if (debit && !credit) {
      value = debit.value;
      type = 'expense';
    } else if (credit && !debit) {
      value = credit.value;
      type = 'income';
    } else if (d.amount && Number(d.amount.value) > 0) {
      value = d.amount.value;
      if (/^(cr|c|credit|deposit)\b/.test(d.drcr)) type = 'income';
      else if (/^(dr|d|debit|withdrawal)\b/.test(d.drcr)) type = 'expense';
      else if (d.amount.sign === -1) type = 'expense';
      else if (d.amount.sign === 1) type = 'income';
      // Payment-app statements (Google Pay, PhonePe, Paytm) say it in words.
      else if (/^(received from|money received|refund|cashback)\b/i.test(description)) type = 'income';
      else if (/^(paid to|sent to|money sent|paid for)\b/i.test(description)) type = 'expense';
    }

    if (!value) {
      if (SKIP_DESCRIPTION.test(description)) {
        if (balance !== null) prevBalance = balance;
      } else if (!bothZero(d)) {
        // A dated line we could not read an amount from. Say so: a row that
        // disappears without a word is worse than one flagged for checking.
        noAmount++;
      }
      continue; // opening balance line, or a row with no money
    }
    if (SKIP_DESCRIPTION.test(description)) continue;

    // Running balance: decide an unmarked type, and check a marked one.
    let balanceOk: boolean | undefined;
    if (prevBalance !== null && balance !== null) {
      balanceOk = true;
      const delta = Math.round((balance - prevBalance) * 100) / 100;
      const v = Number(value);
      if (type === null) {
        if (Math.abs(delta + v) < 0.01) type = 'expense';
        else if (Math.abs(delta - v) < 0.01) type = 'income';
        else {
          mismatches++;
          balanceOk = false;
        }
      } else {
        const expected = type === 'income' ? v : -v;
        if (Math.abs(delta - expected) >= 0.01) {
          if (Math.abs(delta + expected) < 0.01) type = type === 'income' ? 'expense' : 'income';
          else {
            mismatches++;
            balanceOk = false;
          }
        }
      }
    }
    if (balance !== null) prevBalance = balance;

    rows.push({
      index: rows.length,
      date: d.date,
      description: description || '(no description)',
      amount: value,
      type: type ?? 'expense',
      balance: d.balance ? signedBalance(d.balance).toFixed(2) : undefined,
      reference: d.reference || undefined,
      balanceOk,
    });
  }

  if (mismatches > 0) {
    warnings.push(`${mismatches} row(s) did not match the running balance. Check their amounts.`);
  }
  if (noAmount > 0) {
    warnings.push(`${noAmount} dated line(s) had no amount we could read and were left out. Compare the row count with your statement.`);
  }
  return { rows, warnings };
}

/**
 * Last resort for text with no recognisable header (often OCR): a line that
 * starts with a date and ends in one or two amounts is a transaction.
 */
export function linesToRows(lines: string[], dateOrder?: DateOrder): TableResult {
  const DATE_AT_START = /^(\d{1,2}[/\-.](\d{1,2}|[A-Za-z]{3})[/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\s+/;
  const AMOUNT_TOKEN = /(\(?-?(?:₹|rs\.?\s?)?\d{1,3}(?:,\d{2,3})*\.\d{2}\)?(?:\s?(?:cr|dr))?)/gi;
  const grid: string[][] = [];
  const order = dateOrder ?? detectDateOrder(lines.map((l) => (l.match(DATE_AT_START)?.[1] ?? '')).filter(Boolean));

  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const m = line.match(DATE_AT_START);
    if (!m) {
      grid.push(['', line, '', '']);
      continue;
    }
    let rest = line.slice(m[0].length);
    // A second date (value date) right after the first.
    const second = rest.match(DATE_AT_START);
    if (second) rest = rest.slice(second[0].length);
    const amounts = rest.match(AMOUNT_TOKEN) ?? [];
    if (amounts.length === 0) {
      grid.push(['', line, '', '']);
      continue;
    }
    const firstAmountAt = rest.search(AMOUNT_TOKEN);
    const description = rest.slice(0, firstAmountAt).trim();
    const balance = amounts.length >= 2 ? amounts[amounts.length - 1] : '';
    const amount = (amounts.length >= 2 ? amounts[amounts.length - 2] : amounts[0]) ?? '';
    grid.push([m[1], description, amount, balance]);
  }
  return gridToRows(grid, { date: 0, description: 1, amount: 2, balance: 3 }, 0, { dateOrder: order });
}
