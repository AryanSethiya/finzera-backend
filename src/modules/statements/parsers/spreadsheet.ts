/**
 * Excel (.xlsx, .xls) and CSV statements, read with SheetJS. Every sheet is
 * tried until one has a recognisable transaction header.
 */

import * as XLSX from 'xlsx';
import { findHeader, gridToRows, type TableResult } from './table.js';
import { UnreadableFileError } from './pdf.js';
import type { DateOrder } from './values.js';

const pad = (n: number) => String(n).padStart(2, '0');

/** Real date cells become YYYY-MM-DD so day/month order is never guessed for them. */
function cellText(c: unknown): string {
  if (c instanceof Date) {
    if (Number.isNaN(c.getTime())) return '';
    return `${c.getFullYear()}-${pad(c.getMonth() + 1)}-${pad(c.getDate())}`;
  }
  if (typeof c === 'number') return Number.isInteger(c) ? String(c) : c.toFixed(2);
  return String(c ?? '');
}

export function readSpreadsheet(data: Buffer, options: { dateOrder?: DateOrder; isCsv?: boolean } = {}): TableResult & { sheet?: string } {
  let workbook: XLSX.WorkBook;
  try {
    workbook = options.isCsv
      ? XLSX.read(data.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true, dense: true })
      : XLSX.read(data, { type: 'buffer', cellDates: true, dense: true });
  } catch (err) {
    throw new UnreadableFileError(`Could not read this spreadsheet (${(err as Error).message})`);
  }

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: true,
      defval: '',
      blankrows: false,
    }).map((row) => row.map(cellText));
    const header = findHeader(grid);
    if (!header) continue;
    const result = gridToRows(grid, header.map, header.rowIndex + 1, { dateOrder: options.dateOrder });
    if (result.rows.length > 0) return { ...result, sheet: name };
  }
  return { rows: [], warnings: ['No transaction table was found. The file needs a header row with a date, a description and an amount column.'] };
}
