import { describe, expect, it } from 'vitest';
import { buildTemplateQuery, escapeLike, type TemplateParams } from '../sql-templates.js';

const WS = '11111111-1111-1111-1111-111111111111';

const base: TemplateParams = {
  workspaceId: WS,
  intent: 'total',
  transactionType: 'expense',
  groupBy: 'none',
  granularity: 'month',
  limit: null,
  order: 'desc',
};

const DEC = { start: '2026-12-01', end: '2026-12-31', label: 'this month' };
const NOV = { start: '2026-11-01', end: '2026-11-30', label: 'last month' };

describe('sql-templates', () => {
  it('total: scoped to workspace, all values bound as params', () => {
    const q = buildTemplateQuery({ ...base, window: DEC, categoryIds: ['c1', 'c2'], categoryLabel: 'Food' });
    expect(q.text).toContain('t.workspace_id = $1');
    expect(q.text).toContain('t.deleted_at IS NULL');
    expect(q.text).toContain('t.category_id IN ($5, $6)');
    expect(q.text).not.toContain(WS);
    expect(q.text).not.toContain('2026-12-01');
    expect(q.params).toEqual([WS, 'expense', '2026-12-01', '2026-12-31', 'c1', 'c2']);
    expect(q.display).toContain(`t.workspace_id = '${WS}'`);
    expect(q.explanation).toContain('Food');
  });

  it('keeps hostile merchant text inside a parameter', () => {
    const evil = "x' OR 1=1; DROP TABLE transactions; --";
    const q = buildTemplateQuery({ ...base, intent: 'list', merchant: evil });
    expect(q.text).not.toContain('DROP');
    expect(q.text).toMatch(/t\.merchant ILIKE \$\d+ OR t\.description ILIKE \$\d+/);
    expect(q.params).toContain(`%${evil}%`);
    expect(q.display).toContain("x'' OR 1=1"); // quotes doubled in display
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLike('100%_off\\')).toBe('100\\%\\_off\\\\');
  });

  it('top_n by category joins categories within the workspace and clamps the limit', () => {
    const q = buildTemplateQuery({ ...base, intent: 'top_n', groupBy: 'category', limit: 500 });
    expect(q.text).toMatch(/LEFT JOIN categories c ON c.id = t.category_id AND c.workspace_id = \$\d+/);
    expect(q.text).toMatch(/LEFT JOIN accounts a ON a.id = t.account_id AND a.workspace_id = \$\d+/);
    expect(q.text).toContain('GROUP BY 1');
    expect(q.text).toContain('ORDER BY total DESC');
    expect(q.params.at(-1)).toBe(50);
    expect(q.params.filter((p) => p === WS)).toHaveLength(3);
  });

  it('top_n with no grouping returns largest single transactions, asc when asked', () => {
    const q = buildTemplateQuery({ ...base, intent: 'top_n', limit: 3, order: 'asc' });
    expect(q.text).toContain('ORDER BY t.amount::numeric ASC');
    expect(q.params.at(-1)).toBe(3);
    expect(q.explanation).toMatch(/^Smallest 3/);
  });

  it('trend uses a whitelisted date_trunc unit', () => {
    const q = buildTemplateQuery({ ...base, intent: 'trend', granularity: 'week', window: DEC });
    expect(q.text).toContain("date_trunc('week', t.date)::date AS period");
    expect(q.text).toContain('ORDER BY 1 ASC');
  });

  it('compare builds two workspace-scoped rows in order', () => {
    const q = buildTemplateQuery({ ...base, intent: 'compare', periods: [DEC, NOV] });
    expect(q.text).toContain('UNION ALL');
    expect(q.text.match(/t\.workspace_id = \$\d+/g)).toHaveLength(2);
    expect(q.params).toContain('this month');
    expect(q.params).toContain('2026-11-30');
    expect(q.explanation).toContain('this month vs last month');
  });

  it('compare without periods throws', () => {
    expect(() => buildTemplateQuery({ ...base, intent: 'compare' })).toThrow();
  });

  it('balance reads accounts for this workspace only', () => {
    const q = buildTemplateQuery({ ...base, intent: 'balance', accountIds: ['a1'], accountLabel: 'Checking' });
    expect(q.text).toContain('FROM accounts a');
    expect(q.text).toContain('a.workspace_id = $1');
    expect(q.text).toContain('a.id IN ($2)');
    expect(q.text).not.toContain('transactions');
  });

  it('amount bounds and income type are bound', () => {
    const q = buildTemplateQuery({ ...base, intent: 'count', transactionType: 'income', minAmount: 10, maxAmount: 99.5 });
    expect(q.text).toContain('t.amount::numeric >= $3');
    expect(q.text).toContain('t.amount::numeric <= $4');
    expect(q.params).toEqual([WS, 'income', 10, 99.5]);
  });

  it('all transaction filter omits the type predicate', () => {
    const q = buildTemplateQuery({ ...base, transactionType: 'all' });
    expect(q.text).not.toContain('t.type =');
  });
});
