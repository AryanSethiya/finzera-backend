import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { detectDateOrder, parseAmount, parseStatementDate } from '../parsers/values.js';
import { findHeader, gridToRows, linesToRows, mapHeader } from '../parsers/table.js';
import { detectFileKind, extractStatement } from '../parsers/extract.js';
import { PdfPasswordError } from '../parsers/pdf.js';

const fixture = (name: string): Buffer => fs.readFileSync(path.join(__dirname, 'fixtures', name));

describe('statement values', () => {
  it('parses the date styles banks use', () => {
    expect(parseStatementDate('01/11/26')).toBe('2026-11-01');
    expect(parseStatementDate('01-11-2026')).toBe('2026-11-01');
    expect(parseStatementDate('2026-11-01')).toBe('2026-11-01');
    expect(parseStatementDate('01 Nov 2026')).toBe('2026-11-01');
    expect(parseStatementDate('1-Nov-26')).toBe('2026-11-01');
    expect(parseStatementDate('Nov 1, 2026')).toBe('2026-11-01');
    expect(parseStatementDate('01/11/2026 10:32:11')).toBe('2026-11-01');
    expect(parseStatementDate('11/01/2026', 'mdy')).toBe('2026-11-01');
    expect(parseStatementDate('31/02/2026')).toBeNull();
    expect(parseStatementDate('Narration')).toBeNull();
    expect(parseStatementDate('431234567890')).toBeNull();
  });

  it('works out day/month order from the dates it sees', () => {
    expect(detectDateOrder(['01/11/2026', '25/11/2026'])).toBe('dmy');
    expect(detectDateOrder(['11/01/2026', '11/25/2026'])).toBe('mdy');
    expect(detectDateOrder(['01/02/2026'])).toBe('dmy');
  });

  it('parses amounts with grouping, currency and Dr/Cr marks', () => {
    expect(parseAmount('1,23,456.70')).toEqual({ value: '123456.70', sign: 0 });
    expect(parseAmount('₹ 452.00')).toEqual({ value: '452.00', sign: 0 });
    expect(parseAmount('Rs. 99')).toEqual({ value: '99.00', sign: 0 });
    expect(parseAmount('1,200.00 Cr')).toEqual({ value: '1200.00', sign: 1 });
    expect(parseAmount('500.00 Dr')).toEqual({ value: '500.00', sign: -1 });
    expect(parseAmount('(75.25)')).toEqual({ value: '75.25', sign: -1 });
    expect(parseAmount('-10')).toEqual({ value: '10.00', sign: -1 });
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('-')).toBeNull();
    expect(parseAmount('UPI-123')).toBeNull();
  });
});

describe('statement tables', () => {
  it('maps common header names', () => {
    expect(mapHeader(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'])).toEqual({
      date: 0, description: 1, reference: 2, valueDate: 3, debit: 4, credit: 5, balance: 6,
    });
    expect(mapHeader(['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'])).toMatchObject({
      date: 0, valueDate: 1, description: 2, debit: 4, credit: 5, balance: 6,
    });
    expect(mapHeader(['Account Name', 'A N OTHER'])).toBeNull();
  });

  it('reads debit/credit columns, wrapped narrations, and skips opening balance and footers', () => {
    const grid = [
      ['Statement for A N OTHER'],
      ['Date', 'Particulars', 'Debit', 'Credit', 'Balance'],
      ['01/11/2026', 'Opening Balance', '', '', '1,000.00'],
      ['02/11/2026', 'UPI-SWIGGY-', '200.00', '', '800.00'],
      ['', 'SWIGGY8@YBL-PAYMENT', '', '', ''],
      ['03/11/2026', 'NEFT CR SALARY', '', '5,000.00', '5,800.00'],
      ['', 'Page 1 of 2', '', '', ''],
      ['', 'Closing Balance', '', '', '5,800.00'],
    ];
    const header = findHeader(grid);
    expect(header?.rowIndex).toBe(1);
    const { rows, warnings } = gridToRows(grid, header!.map, 2);
    expect(warnings).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: '2026-11-02', type: 'expense', amount: '200.00', description: 'UPI-SWIGGY-SWIGGY8@YBL-PAYMENT', balanceOk: true });
    expect(rows[1]).toMatchObject({ type: 'income', amount: '5000.00' });
  });

  it('uses the running balance for a single unsigned amount column, and flags rows that do not add up', () => {
    const grid = [
      ['Date', 'Description', 'Amount', 'Balance'],
      ['01/11/2026', 'Opening balance', '', '1000.00'],
      ['02/11/2026', 'Coffee', '100.00', '900.00'],
      ['03/11/2026', 'Refund', '50.00', '950.00'],
      ['04/11/2026', 'Typo row', '10.00', '700.00'],
    ];
    const { rows, warnings } = gridToRows(grid, mapHeader(grid[0])!, 1);
    expect(rows.map((r) => r.type)).toEqual(['expense', 'income', 'expense']);
    expect(rows[2].balanceOk).toBe(false); // neither direction adds up
    expect(warnings[0]).toMatch(/1 row/);

    const marked = [
      ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
      ['01/11/2026', 'A', '100.00', '', '900.00'],
      ['02/11/2026', 'B', '10.00', '', '700.00'],
    ];
    const r2 = gridToRows(marked, mapHeader(marked[0])!, 1);
    expect(r2.rows[1].balanceOk).toBe(false);
    expect(r2.warnings[0]).toMatch(/did not match/);
  });

  it('falls back to date-led lines when there is no header', () => {
    const { rows } = linesToRows([
      'SOME BANK',
      '02/11/2026 UPI SWIGGY ORDER 452.00 51,548.00',
      '03/11/2026 SALARY ACME 85,000.00 1,36,548.00',
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ type: 'income', amount: '85000.00' });
  });
});

describe('statement files', () => {
  it('detects file kinds from their bytes', () => {
    expect(detectFileKind(fixture('text-statement.pdf'))).toBe('pdf');
    expect(detectFileKind(fixture('sheet-statement.xlsx'))).toBe('xlsx');
    expect(detectFileKind(fixture('sheet-statement.xls'))).toBe('xls');
    expect(detectFileKind(fixture('sheet-statement.csv'), 'x.csv')).toBe('csv');
    expect(detectFileKind(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8]), 'a.bin')).toBeNull();
  });

  it('reads every row of a two-page text PDF, with wrapped narrations and balances that add up', async () => {
    const r = await extractStatement(fixture('text-statement.pdf'), 'pdf');
    expect(r.method).toBe('pdf-text');
    expect(r.warnings).toEqual([]);
    expect(r.rows).toHaveLength(30);
    expect(r.rows[0]).toMatchObject({
      date: '2026-11-01', type: 'expense', amount: '452.00', balance: '51548.00',
      description: 'UPI-SWIGGY-SWIGGY8@YBL-YESB0YBLUPI-431234567890-PAYMENT FROM PHONE',
    });
    expect(r.rows[1]).toMatchObject({ type: 'income', amount: '85000.00' });
    expect(r.rows.filter((x) => x.type === 'income')).toHaveLength(4);
    expect(r.rows.every((x) => x.balanceOk !== false)).toBe(true);
    expect(r.rows[29]).toMatchObject({ date: '2026-11-28', amount: '712.00', balance: '92905.42' });
  });

  it('asks for the password of a locked PDF, rejects a wrong one, and reads it with the right one', async () => {
    await expect(extractStatement(fixture('locked-statement.pdf'), 'pdf')).rejects.toMatchObject({ name: 'PdfPasswordError', reason: 'required' });
    await expect(extractStatement(fixture('locked-statement.pdf'), 'pdf', { password: 'nope' })).rejects.toBeInstanceOf(PdfPasswordError);
    const r = await extractStatement(fixture('locked-statement.pdf'), 'pdf', { password: '1234' });
    expect(r.rows).toHaveLength(30);
  });

  it.each(['sheet-statement.csv', 'sheet-statement.xlsx', 'sheet-statement.xls'])('reads %s with a preamble above the header', async (name) => {
    const buf = fixture(name);
    const r = await extractStatement(buf, detectFileKind(buf, name)!);
    expect(r.rows).toHaveLength(12);
    expect(r.rows[1]).toMatchObject({ date: '2026-11-01', type: 'income', amount: '85000.00' });
    expect(r.rows[11]).toMatchObject({ date: '2026-11-10', type: 'expense', amount: '25000.00' });
  });

  it('reads a scanned PDF with OCR', async () => {
    const r = await extractStatement(fixture('scanned-statement.pdf'), 'pdf');
    expect(r.method).toBe('pdf-ocr');
    expect(r.rows.length).toBe(8);
    expect(r.rows[1]).toMatchObject({ date: '2026-11-01', type: 'income', amount: '85000.00' });
    expect(r.rows.map((x) => x.amount)).toEqual(['452.00', '85000.00', '2300.00', '689.50', '649.00', '1874.25', '5000.00', '312.00']);
    expect(r.warnings.some((w) => /OCR/.test(w))).toBe(true);
  }, 180_000);
});
