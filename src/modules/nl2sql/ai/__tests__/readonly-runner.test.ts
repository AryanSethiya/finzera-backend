/**
 * Read-only NL2SQL role + row-level security, against the real test database.
 * Needs migration 0004 (npm run db:migrate) on TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Express } from 'express';
import { createApp } from '../../../../app.js';
import { db, closeDbConnection } from '../../../../db/connection.js';
import { transactions } from '../../../../db/schema/transactions.js';
import { cleanupUser, registerTestUser, type TestUser } from '../../../../test/helpers.js';
import { assertSafeSingleStatement, runReadOnlyAsTenant, ReadOnlyGuardError } from '../readonly-runner.js';

describe('assertSafeSingleStatement', () => {
  it('allows one SELECT and strips a trailing semicolon', () => {
    expect(assertSafeSingleStatement('SELECT 1;  ')).toBe('SELECT 1');
  });

  it.each([
    ['SELECT 1; DROP TABLE users'],
    ["SELECT set_config('role', 'postgres', true)"],
    ["SELECT set_config ('app.workspace_id', 'x', true)"],
    ["SELECT current_setting('app.workspace_id')"],
    ['SELECT pg_sleep(10)'],
    ["SELECT * FROM dblink('host=evil', 'select 1')"],
    ['SET ROLE postgres'],
    [''],
  ])('rejects %s', (q) => {
    expect(() => assertSafeSingleStatement(q)).toThrow(ReadOnlyGuardError);
  });
});

describe('runReadOnlyAsTenant (database)', () => {
  let app: Express;
  let a: TestUser;
  let b: TestUser;

  beforeAll(async () => {
    app = createApp();
    a = await registerTestUser(app, 'ro_a');
    b = await registerTestUser(app, 'ro_b');
    const row = { amount: '10.00', type: 'expense' as const, description: 'ro test', date: '2026-12-01' };
    await db.insert(transactions).values([
      { ...row, workspaceId: a.workspaceId },
      { ...row, workspaceId: a.workspaceId },
      { ...row, workspaceId: b.workspaceId },
    ]);
  });

  afterAll(async () => {
    if (a?.userId) await cleanupUser(a.userId);
    if (b?.userId) await cleanupUser(b.userId);
    await closeDbConnection();
  });

  it('only sees the caller workspace, even with no workspace filter in the SQL', async () => {
    const rows = await runReadOnlyAsTenant(a.workspaceId, sql.raw('SELECT workspace_id FROM transactions'));
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.workspace_id))).toEqual(new Set([a.workspaceId]));
  });

  it('a filter naming another workspace returns nothing', async () => {
    const rows = await runReadOnlyAsTenant(
      a.workspaceId,
      sql.raw(`SELECT * FROM transactions WHERE workspace_id = '${b.workspaceId}'`)
    );
    expect(rows).toHaveLength(0);
  });

  it('cannot read tables outside transactions, categories and accounts', async () => {
    await expect(runReadOnlyAsTenant(a.workspaceId, sql.raw('SELECT email FROM users'))).rejects.toThrow(
      /permission denied/
    );
  });

  it('cannot switch back to the app role with set_config', async () => {
    await expect(
      runReadOnlyAsTenant(a.workspaceId, sql.raw(`SELECT set_config('role', current_user, true)`))
    ).rejects.toThrow(/permission denied/);
  });

  it('cannot write', async () => {
    await expect(
      runReadOnlyAsTenant(a.workspaceId, sql.raw(`UPDATE transactions SET amount = 0`))
    ).rejects.toThrow(/read-only transaction|permission denied/);
  });

  it('stops long queries at the statement timeout', async () => {
    await expect(
      runReadOnlyAsTenant(a.workspaceId, sql.raw('SELECT count(*) FROM generate_series(1, 300000000)'), { timeoutMs: 200 })
    ).rejects.toThrow(/statement timeout/);
  });

  it('leaves the pooled connection unrestricted afterwards', async () => {
    const [row] = (await db.execute(sql`SELECT current_user AS who, count(*)::int AS n FROM transactions`)) as unknown as {
      who: string;
      n: number;
    }[];
    expect(row.who).not.toBe('finzera_nl2sql_ro');
    expect(row.n).toBeGreaterThanOrEqual(3);
  });

  it('rejects a workspace id that is not a uuid', async () => {
    await expect(runReadOnlyAsTenant("x' OR 1=1", sql.raw('SELECT 1'))).rejects.toThrow(ReadOnlyGuardError);
  });
});
