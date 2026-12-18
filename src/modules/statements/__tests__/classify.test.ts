import { describe, expect, it } from 'vitest';
import { extractMerchant, merchantKey } from '../classify/merchant.js';
import { matchKeywordRule } from '../classify/rules.js';
import { classifyRows, categoryKind, LLM_CONFIDENCE_SCALE, type CategoryInfo } from '../classify/classifier.js';
import { buildSchema, categoryProbabilities, type CategoryLlm } from '../classify/llm-classifier.js';
import { matchDuplicates } from '../../transactions/duplicates.js';
import { DEFAULT_CATEGORIES } from '../../transactions/transactions.constants.js';

const CATS: CategoryInfo[] = DEFAULT_CATEGORIES.map((c) => ({ id: `id-${c.name}`, name: c.name, parentId: c.parentName ? `id-${c.parentName}` : null }));
const id = (name: string): string => `id-${name}`;

describe('merchant extraction', () => {
  it.each([
    ['UPI-SWIGGY-SWIGGY8@YBL-YESB0YBLUPI-431234567890-PAYMENT FROM PHONE', 'SWIGGY'],
    ['UPI/DR/412345678901/ZOMATO/YESB/zomato@hdfc/Order', 'ZOMATO'],
    ['NEFT CR-ICIC0000001-ACME TECHNOLOGIES PVT LTD-SALARY NOV 2026', 'ACME TECHNOLOGIES PVT LTD'],
    ['POS 416021XXXXXX1234 HP PETROL PUMP KORAMANGALA', 'HP PETROL PUMP KORAMANGALA'],
    ['IMPS-431322223333-RAHUL SHARMA-SBIN0001234-XXXXXXX9876-DINNER SPLIT', 'RAHUL SHARMA'],
  ])('%s -> %s', (narration, merchant) => {
    expect(extractMerchant(narration)).toBe(merchant);
  });

  it('makes stable keys', () => {
    expect(merchantKey('SWIGGY')).toBe('swiggy');
    expect(merchantKey('Swiggy Ltd')).toBe('swiggy');
    expect(merchantKey('ACME TECHNOLOGIES PVT LTD')).toBe('acme technologies');
    expect(merchantKey('MR K VENKATESH')).toBe('venkatesh');
  });
});

describe('keyword rules', () => {
  it('matches specific before general and knows directions', () => {
    expect(matchKeywordRule('SWIGGY INSTAMART grocery', 'expense')?.category).toBe('Groceries');
    expect(matchKeywordRule('SWIGGY order', 'expense')?.category).toBe('Restaurants');
    expect(matchKeywordRule('ACME SALARY NOV', 'income')).toEqual({ category: 'Salary', typeMatches: true });
    expect(matchKeywordRule('AMAZON REFUND', 'income')).toEqual({ category: 'Shopping', typeMatches: false });
    expect(matchKeywordRule('RANDOM PERSON', 'expense')).toBeNull();
  });
});

describe('classifier', () => {
  it('knows which categories are income, expense or either', () => {
    const byId = new Map(CATS.map((c) => [c.id, c]));
    expect(categoryKind(byId.get(id('Salary'))!, byId)).toBe('income');
    expect(categoryKind(byId.get(id('Groceries'))!, byId)).toBe('expense');
    expect(categoryKind(byId.get(id('Transfers'))!, byId)).toBe('any');
    expect(categoryKind(byId.get(id('Loans'))!, byId)).toBe('any');
  });

  it('uses learned rules first, then keyword rules, then the model, and asks the model once per merchant', async () => {
    const calls: string[][] = [];
    const llm: CategoryLlm = {
      async classify(items) {
        calls.push(items.map((x) => x.merchant));
        return items.map((x) => ({ i: x.i, category: x.merchant === 'CULT FIT' ? 'Health & Medical' : 'Unknown', confidence: 0.99 }));
      },
    };
    const rows = [
      { description: 'UPI-SWIGGY-SWIGGY8@YBL-123456789-PAY', type: 'expense' as const, amount: '100.00' },
      { description: 'UPI-RAMESH KUMAR-9876@YBL-123456789-UPI', type: 'expense' as const, amount: '500.00' },
      { description: 'UPI-CULT FIT-CULT@ICICI-123456789-GYM', type: 'expense' as const, amount: '999.00' },
      { description: 'UPI-CULT FIT-CULT@ICICI-987654321-GYM', type: 'expense' as const, amount: '999.00' },
      { description: 'UPI-WHO KNOWS-X@YBL-123456789-UPI', type: 'expense' as const, amount: '10.00' },
      { description: 'AMAZON REFUND', type: 'income' as const, amount: '10.00' },
    ];
    const learned = [{ merchantKey: 'ramesh kumar', type: 'expense' as const, categoryId: id('Loans'), hits: 2 }];
    const { suggestions } = await classifyRows(rows, CATS, learned, { llm });

    expect(suggestions[0]).toMatchObject({ categoryId: id('Restaurants'), source: 'rule', confidence: 0.9 });
    expect(suggestions[1]).toMatchObject({ categoryId: id('Loans'), source: 'learned' });
    expect(suggestions[1].confidence).toBeCloseTo(0.94);
    expect(suggestions[2]).toMatchObject({ categoryId: id('Health & Medical'), source: 'llm' });
    expect(suggestions[2].confidence).toBeCloseTo(0.99 * LLM_CONFIDENCE_SCALE);
    expect(suggestions[3].categoryId).toBe(id('Health & Medical'));
    expect(suggestions[4]).toMatchObject({ categoryId: null, source: 'none', confidence: 0 });
    // Refund into a shopping category: kept, but too unsure to skip review.
    expect(suggestions[5]).toMatchObject({ categoryId: id('Shopping'), source: 'rule', confidence: 0.45 });
    expect(calls).toEqual([['CULT FIT', 'WHO KNOWS']]);
  });

  it('scales model confidence down, halves it for a wrong-direction category, and survives a dead model', async () => {
    const llm: CategoryLlm = {
      async classify(items) {
        return items.map((x) => ({ i: x.i, category: 'Groceries', confidence: 0.8 }));
      },
    };
    const rows = [
      { description: 'UPI-LICIOUS-L@ICICI-123456789-ORDER', type: 'expense' as const, amount: '650.00' },
      { description: 'NEFT CR-XYZ CORP-PAYMENT', type: 'income' as const, amount: '650.00' },
    ];
    const { suggestions } = await classifyRows(rows, CATS, [], { llm });
    expect(suggestions[0].confidence).toBeCloseTo(0.8 * LLM_CONFIDENCE_SCALE);
    expect(suggestions[1].confidence).toBeCloseTo(0.8 * LLM_CONFIDENCE_SCALE * 0.5);

    const dead: CategoryLlm = { classify: async () => { throw new Error('connection refused'); } };
    const r = await classifyRows(rows, CATS, [], { llm: dead });
    expect(r.suggestions.every((s) => s.categoryId === null)).toBe(true);
    expect(r.warnings[0]).toMatch(/could not be reached/);
  });

  it('turns token log-probs into a probability per category value', () => {
    const content = '{"results":[{"i":1,"category":"Fuel"},{"i":2,"category":"Unknown"}]}';
    const tokens = ['{"results":[{"i":1,"category":"', 'Fu', 'el', '"},{"i":2,"category":"', 'Unknown', '"}]}'];
    const logprobs = tokens.map((token, k) => ({ token, logprob: k === 1 ? Math.log(0.5) : k === 2 ? Math.log(0.8) : k === 4 ? Math.log(0.01) : 0 }));
    const probs = categoryProbabilities(content, logprobs)!;
    expect(probs[0]).toBeCloseTo(0.4);
    expect(probs[1]).toBeCloseTo(0.01);
    expect(categoryProbabilities(content, undefined)).toBeNull();
  });

  it('limits the model to real category names', () => {
    const schema = buildSchema([{ name: 'Fuel', kind: 'expense' }]) as { properties: { results: { items: { properties: { category: { enum: string[] } } } } } };
    expect(schema.properties.results.items.properties.category.enum).toEqual(['Fuel', 'Unknown']);
  });
});

describe('duplicate matching', () => {
  const existing = [
    { id: 't1', date: '2026-11-01', amount: '452.00', type: 'expense' as const, description: 'UPI-SWIGGY-SWIGGY8@YBL-431234567890-PAYMENT', merchant: 'SWIGGY' },
    { id: 't2', date: '2026-11-05', amount: '60.00', type: 'expense' as const, description: 'Tea', merchant: null },
    { id: 't3', date: '2026-11-09', amount: '2599.00', type: 'expense' as const, description: 'Amazon order', merchant: null },
  ];

  it('finds exact and possible duplicates, and uses each saved transaction once', () => {
    const result = matchDuplicates(
      [
        { date: '2026-11-01', amount: '452.00', type: 'expense', description: 'UPI-SWIGGY-SWIGGY8@YBL-431234567890-PAYMENT', merchantKey: 'swiggy' },
        { date: '2026-11-05', amount: '60.00', type: 'expense', description: 'UPI-CHAI POINT', merchantKey: 'chai point' },
        { date: '2026-11-05', amount: '60.00', type: 'expense', description: 'UPI-CHAI POINT', merchantKey: 'chai point' },
        { date: '2026-11-10', amount: '2599.00', type: 'expense', description: 'UPI-AMAZON PAY', merchantKey: 'amazon pay' },
        { date: '2026-11-01', amount: '452.00', type: 'income', description: 'refund', merchantKey: 'refund' },
      ],
      existing
    );
    expect(result[0]).toEqual({ transactionId: 't1', kind: 'exact' });
    expect(result[1]).toEqual({ transactionId: 't2', kind: 'possible' });
    expect(result[2]).toBeNull();
    expect(result[3]).toEqual({ transactionId: 't3', kind: 'possible' });
    expect(result[4]).toBeNull();
  });
});
