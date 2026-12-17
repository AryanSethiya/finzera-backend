import { describe, expect, it } from 'vitest';
import { parseTransactionCsv } from '../csv-import.js';

describe('parseTransactionCsv', () => {
  it('parses a valid CSV', () => {
    const csv = [
      'date,amount,type,description,merchant,category',
      '2026-03-01,42.50,expense,Lunch,Cafe,Food',
      '2026-03-02,3000.00,income,Salary,,',
    ].join('\n');

    const result = parseTransactionCsv(csv);
    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      type: 'expense',
      amount: '42.50',
      merchant: 'Cafe',
      categoryName: 'Food',
    });
    expect(result.rows[1].type).toBe('income');
  });

  it('reports row-level validation errors', () => {
    const csv = [
      'date,amount,type,description',
      'bad-date,10,expense,X',
      '2026-03-01,10,transfer,Y',
    ].join('\n');

    const result = parseTransactionCsv(csv);
    expect(result.rows).toHaveLength(0);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('requires header columns', () => {
    const result = parseTransactionCsv('foo,bar\n1,2');
    expect(result.rows).toHaveLength(0);
    expect(result.errors[0].message).toMatch(/Missing required column/i);
  });
});
