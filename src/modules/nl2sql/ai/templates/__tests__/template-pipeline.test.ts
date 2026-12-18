import { describe, expect, it, vi } from 'vitest';
import { TemplatePipeline } from '../template-pipeline.js';
import { SlotExtractionError } from '../slot-extractor.js';
import type { Slots } from '../slot-schema.js';

const WS = '22222222-2222-2222-2222-222222222222';
const NOW = new Date(2026, 11, 18, 12);

const entities = {
  categories: [
    { id: 'cat-food', name: 'Food', parentId: null },
    { id: 'cat-coffee', name: 'Coffee', parentId: 'cat-food' },
    { id: 'cat-travel', name: 'Travel', parentId: null },
  ],
  accounts: [{ id: 'acc-chk', name: 'Checking' }],
};

const blank: Slots = {
  intent: 'total',
  transaction_type: 'expense',
  group_by: 'none',
  granularity: 'month',
  limit: null,
  order: 'desc',
  category: null,
  account: null,
  merchant: null,
  min_amount: null,
  max_amount: null,
};

function pipeline(slots: Partial<Slots> | Error, rows: Record<string, unknown>[] = [{ total: '12.50' }]) {
  const extract = vi.fn(async () => {
    if (slots instanceof Error) throw slots;
    return { slots: { ...blank, ...slots }, attempts: 1, raw: '' };
  });
  const run = vi.fn(async () => rows);
  const p = new TemplatePipeline({
    loadEntities: async () => entities,
    extractor: { extract },
    run,
    now: () => NOW,
  });
  return { p, extract, run };
}

describe('TemplatePipeline', () => {
  it('answers a total with code-resolved dates and category subtree', async () => {
    const { p, run, extract } = pipeline({ category: 'Food' });
    const out = await p.run('How much did I spend on food last month?', WS);
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(out.data).toEqual([{ total: '12.50' }]);
    expect(out.sql).toContain("'2026-11-01'");
    expect(out.sql).toContain("'2026-11-30'");
    expect(out.sql).toContain(`t.workspace_id = '${WS}'`);
    expect(out.sql).toContain("IN ('cat-food', 'cat-coffee')");
    expect(run).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0][1].mentionedCategories).toEqual(['Food']);
  });

  it('fills in a category the model left empty when the question names it verbatim', async () => {
    const { p } = pipeline({ category: null });
    const planned = await p.plan('total travel spend this year', WS);
    expect(planned.status).toBe('ok');
    if (planned.status === 'ok') expect(planned.built.params).toContain('cat-travel');
  });

  it('falls back when the model names a category that does not exist', async () => {
    const { p, run } = pipeline({ category: 'Rent' });
    const out = await p.run('rent this month', WS);
    expect(out).toMatchObject({ status: 'fallback', reason: expect.stringContaining('unknown category') });
    expect(run).not.toHaveBeenCalled();
  });

  it('falls back on unsupported intent', async () => {
    const { p } = pipeline({ intent: 'unsupported' });
    expect((await p.run('which merchant raised prices the most', WS)).status).toBe('fallback');
  });

  it('falls back when slot extraction fails', async () => {
    const { p } = pipeline(new SlotExtractionError('bad json', 2));
    expect(await p.run('how much this month', WS)).toMatchObject({ status: 'fallback', reason: 'bad json' });
  });

  it('falls back on follow-up questions without calling the model', async () => {
    const { p, extract } = pipeline({});
    expect((await p.run('what about last month?', WS)).status).toBe('fallback');
    expect(extract).not.toHaveBeenCalled();
  });

  it('compare uses the two periods in written order', async () => {
    const { p } = pipeline({ intent: 'compare' });
    const planned = await p.plan('compare spending this month vs last month', WS);
    expect(planned.status).toBe('ok');
    if (planned.status !== 'ok') return;
    const labels = planned.built.params.filter((x) => x === 'this month' || x === 'last month');
    expect(labels).toEqual(['this month', 'last month']);
  });

  it('compare with one period falls back', async () => {
    const { p } = pipeline({ intent: 'compare' });
    expect((await p.plan('compare my spending this month', WS)).status).toBe('fallback');
  });

  it('two periods on a non-compare question falls back rather than guessing', async () => {
    const { p } = pipeline({ intent: 'total' });
    expect((await p.plan('spending this month and last month', WS)).status).toBe('fallback');
  });

  it('trend without a period gets the default window', async () => {
    const { p } = pipeline({ intent: 'trend', granularity: 'month' });
    const planned = await p.plan('monthly spending trend', WS);
    expect(planned.status).toBe('ok');
    if (planned.status === 'ok') expect(planned.built.params).toContain('2026-01-01');
  });

  it('drops a merchant the user never wrote', async () => {
    const { p } = pipeline({ intent: 'list', merchant: 'Amazon' });
    const planned = await p.plan('show my latest transactions', WS);
    expect(planned.status).toBe('ok');
    if (planned.status === 'ok') expect(planned.built.text).not.toContain('ILIKE');
  });

  it('keeps a merchant the user did write', async () => {
    const { p } = pipeline({ intent: 'list', merchant: 'Starbucks' });
    const planned = await p.plan('show transactions at Starbucks', WS);
    if (planned.status === 'ok') expect(planned.built.params).toContain('%Starbucks%');
    else throw new Error(planned.reason);
  });

  it('falls back if the SQL fails to run', async () => {
    const { p, run } = pipeline({});
    run.mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));
    expect(await p.run('how much this month', WS)).toMatchObject({ status: 'fallback', reason: expect.stringContaining('timeout') });
  });

  it('restores the grouping a small model dropped on "top N categories"', async () => {
    const { p } = pipeline({ intent: 'top_n', group_by: 'none', limit: 5 });
    const planned = await p.plan('Top 5 categories this month', WS);
    if (planned.status === 'ok') expect(planned.slots.group_by).toBe('category');
    else throw new Error(planned.reason);
  });

  it('falls back when the model picks an account the question never mentions', async () => {
    const { p } = pipeline({ intent: 'total', account: 'Checking' });
    const planned = await p.plan('how much did I spend from HDFC savings', WS);
    expect(planned).toMatchObject({ status: 'fallback', reason: expect.stringContaining('not mentioned') });
  });

  it('balance with a guessed account shows all accounts instead', async () => {
    const { p } = pipeline({ intent: 'balance', account: 'Checking' });
    const planned = await p.plan('what is my account balance?', WS);
    if (planned.status === 'ok') expect(planned.built.params).toEqual([WS]);
    else throw new Error(planned.reason);
  });

  it('resolves the account', async () => {
    const { p } = pipeline({ intent: 'balance', account: 'checking' });
    const planned = await p.plan('balance of my checking account', WS);
    if (planned.status === 'ok') expect(planned.built.params).toEqual([WS, 'acc-chk']);
    else throw new Error(planned.reason);
  });
});
