import { describe, expect, it } from 'vitest';
import { repairSqlDateRange, toDateOnlyString } from '../sql-enrichment.js';

describe('sql-enrichment', () => {
  it('normalizes ISO timestamps to YYYY-MM-DD', () => {
    expect(toDateOnlyString('2026-12-01T00:00:00.000Z').startsWith('2026-12')).toBe(true);
    expect(toDateOnlyString('2026-12-18')).toBe('2026-12-18');
  });

  it('repairs wrong this-month window on chai/tea style SQL', () => {
    const bad = `
SELECT SUM(t.amount) AS total_spent
FROM transactions t
JOIN categories c ON t.category_id = c.id
WHERE t.workspace_id = 'f0b58504-b772-4066-ba80-8575a3e0150f'
AND t.type = 'expense'
AND (t.merchant LIKE '%chai%' OR t.merchant LIKE '%tea%')
AND t.date >= '2026-11-01T00:00:00.000Z'
AND t.date <= '2026-12-31T23:59:59.999Z'
LIMIT 100`.trim();

    const { sql, repaired } = repairSqlDateRange(bad, '2026-12-01', '2026-12-31');
    expect(repaired).toBe(true);
    expect(sql).toContain("t.date >= '2026-12-01'");
    expect(sql).toContain("t.date <= '2026-12-31'");
    expect(sql).not.toContain('2026-11-01');
  });
});
