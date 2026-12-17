/**
 * Minimal CSV parser for transaction imports (no external deps).
 * Expected headers (case-insensitive): date, amount, type, description
 * Optional: merchant, category, currency, notes, accountId
 */

export interface ParsedCsvRow {
  rowNumber: number;
  date: string;
  amount: string;
  type: 'income' | 'expense';
  description: string;
  merchant?: string;
  categoryName?: string;
  currency?: string;
  notes?: string;
  accountId?: string;
}

export interface CsvParseError {
  row: number;
  message: string;
}

export interface CsvParseResult {
  rows: ParsedCsvRow[];
  errors: CsvParseError[];
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/\s+/g, '_');
}

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseTransactionCsv(csv: string): CsvParseResult {
  const lines = csv
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return { rows: [], errors: [{ row: 0, message: 'CSV must include a header row and at least one data row' }] };
  }

  const headers = splitCsvLine(lines[0]).map(normalizeHeader);
  const required = ['date', 'amount', 'type', 'description'];
  for (const key of required) {
    if (!headers.includes(key)) {
      return {
        rows: [],
        errors: [{ row: 0, message: `Missing required column: ${key}` }],
      };
    }
  }

  const rows: ParsedCsvRow[] = [];
  const errors: CsvParseError[] = [];

  for (let i = 1; i < lines.length; i++) {
    const rowNumber = i + 1;
    const cells = splitCsvLine(lines[i]);
    const record: Record<string, string> = {};
    headers.forEach((header, idx) => {
      record[header] = cells[idx] ?? '';
    });

    const date = record.date;
    const amount = record.amount.replace(/^[+$]/, '');
    const typeRaw = record.type.toLowerCase();
    const description = record.description;

    if (!DATE_RE.test(date)) {
      errors.push({ row: rowNumber, message: 'date must be YYYY-MM-DD' });
      continue;
    }
    if (!AMOUNT_RE.test(amount)) {
      errors.push({ row: rowNumber, message: 'amount must be a decimal with up to 2 places' });
      continue;
    }
    if (typeRaw !== 'income' && typeRaw !== 'expense') {
      errors.push({ row: rowNumber, message: 'type must be income or expense' });
      continue;
    }
    if (!description) {
      errors.push({ row: rowNumber, message: 'description is required' });
      continue;
    }

    rows.push({
      rowNumber,
      date,
      amount,
      type: typeRaw,
      description,
      merchant: record.merchant || undefined,
      categoryName: record.category || record.category_name || undefined,
      currency: record.currency || undefined,
      notes: record.notes || undefined,
      accountId: record.account_id || record.accountid || undefined,
    });
  }

  return { rows, errors };
}
