import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@db/connection.js', () => ({
  db: {
    execute: vi.fn().mockResolvedValue([]),
    transaction: vi.fn(async (fn: (tx: { execute: () => Promise<unknown[]> }) => unknown) =>
      fn({ execute: vi.fn().mockResolvedValue([]) })
    ),
  },
}));

vi.mock('../../../../queues/nl2sql-publisher.js', () => ({
  NL2SQLEventPublisher: class {
    logSecurityViolation = vi.fn().mockResolvedValue(undefined);
  },
}));

import { SQLValidator } from '../sql-validator.js';

const WORKSPACE_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-2222-2222-222222222222';

describe('SQLValidator', () => {
  let validator: SQLValidator;

  beforeEach(() => {
    validator = new SQLValidator();
  });

  it('rejects DELETE statements', async () => {
    const result = await validator.validate(
      `DELETE FROM transactions WHERE workspace_id = '${WORKSPACE_ID}'`,
      WORKSPACE_ID
    );
    expect(result.isValid).toBe(false);
    expect(result.error).toMatch(/Security violation|Only SELECT/i);
  });

  it('rejects DROP statements', async () => {
    const result = await validator.validate('DROP TABLE transactions', WORKSPACE_ID);
    expect(result.isValid).toBe(false);
  });

  it('rejects information_schema probes', async () => {
    const result = await validator.validate(
      'SELECT * FROM information_schema.tables',
      WORKSPACE_ID
    );
    expect(result.isValid).toBe(false);
    expect(result.error).toMatch(/Security violation/i);
  });

  it('injects workspace_id when missing', async () => {
    const result = await validator.validate(
      'SELECT amount FROM transactions WHERE type = \'expense\'',
      WORKSPACE_ID
    );
    expect(result.isValid).toBe(true);
    expect(result.validatedSql).toContain(`workspace_id = '${WORKSPACE_ID}'`);
    expect(result.validatedSql).toMatch(/\bLIMIT\s+100\b/i);
  });

  it('keeps existing matching workspace filter', async () => {
    const sql = `SELECT amount FROM transactions WHERE workspace_id = '${WORKSPACE_ID}' AND type = 'expense' LIMIT 10`;
    const result = await validator.validate(sql, WORKSPACE_ID);
    expect(result.isValid).toBe(true);
    expect(result.validatedSql).toContain(WORKSPACE_ID);
  });

  it('rejects cross-tenant workspace filters', async () => {
    const result = await validator.validate(
      `SELECT * FROM transactions WHERE workspace_id = '${OTHER_WORKSPACE}'`,
      WORKSPACE_ID
    );
    expect(result.isValid).toBe(false);
    expect(result.error).toMatch(/Cross-tenant/i);
  });
});
