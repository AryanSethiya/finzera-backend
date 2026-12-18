import { describe, expect, it } from 'vitest';
import { defaultTrendRange, resolveDates } from '../date-resolver.js';

// Friday 18 Dec 2026, local time
const NOW = new Date(2026, 11, 18, 14, 30);

const one = (q: string) => {
  const { ranges } = resolveDates(q, NOW);
  expect(ranges).toHaveLength(1);
  return { start: ranges[0].start, end: ranges[0].end };
};

describe('date-resolver', () => {
  it.each([
    ['How much did I spend today?', '2026-12-18', '2026-12-18'],
    ['spending yesterday', '2026-12-17', '2026-12-17'],
    ['this week', '2026-12-14', '2026-12-20'],
    ['last week', '2026-12-07', '2026-12-13'],
    ['this month', '2026-12-01', '2026-12-31'],
    ['last month', '2026-11-01', '2026-11-30'],
    ['previous month', '2026-11-01', '2026-11-30'],
    ['this quarter', '2026-10-01', '2026-12-31'],
    ['last quarter', '2026-07-01', '2026-09-30'],
    ['this year', '2026-01-01', '2026-12-18'],
    ['spend ytd', '2026-01-01', '2026-12-18'],
    ['last year', '2025-01-01', '2025-12-31'],
    ['last 30 days', '2026-11-19', '2026-12-18'],
    ['past 2 weeks', '2026-12-05', '2026-12-18'],
    ['past three months', '2026-09-19', '2026-12-18'],
    ['March 2025', '2025-03-01', '2025-03-31'],
    ['spent in march', '2026-03-01', '2026-03-31'],
    ['spent in january', '2026-01-01', '2026-01-31'],
    ['income in 2025', '2025-01-01', '2025-12-31'],
  ])('%s', (q, start, end) => {
    expect(one(q)).toEqual({ start, end });
  });

  it('resolves a month name that is still ahead this year to last year', () => {
    const { ranges } = resolveDates('spending in march', new Date(2026, 1, 10));
    expect(ranges[0]).toMatchObject({ start: '2025-03-01', end: '2025-03-31' });
  });

  it('handles last quarter across a year boundary', () => {
    const { ranges } = resolveDates('last quarter', new Date(2026, 1, 10));
    expect(ranges[0]).toMatchObject({ start: '2025-10-01', end: '2025-12-31' });
  });

  it('returns two periods in the order they are written', () => {
    const { ranges } = resolveDates('compare this month vs last month', NOW);
    expect(ranges.map((r) => r.label)).toEqual(['this month', 'last month']);

    const years = resolveDates('compare 2025 and 2024', NOW).ranges;
    expect(years.map((r) => r.start)).toEqual(['2025-01-01', '2024-01-01']);
  });

  it('ignores "may" the verb, amounts, and questions with no period', () => {
    expect(resolveDates('may I see my top merchants', NOW).ranges).toHaveLength(0);
    expect(resolveDates('transactions over 2000', NOW).ranges).toHaveLength(0);
    expect(resolveDates('how much on groceries', NOW).ranges).toHaveLength(0);
  });

  it('does not double-count "in March 2025"', () => {
    const { ranges } = resolveDates('spent in March 2025', NOW);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].label).toBe('March 2025');
  });

  it('gives sensible default trend windows', () => {
    expect(defaultTrendRange('month', NOW)).toMatchObject({ start: '2026-01-01', end: '2026-12-18' });
    expect(defaultTrendRange('day', NOW)).toMatchObject({ start: '2026-11-19', end: '2026-12-18' });
  });
});
