/**
 * Run NL2SQL queries as the read-only, row-level-secured database role.
 *
 * Every query (free-form SQL, its EXPLAIN check, and template SQL) runs inside
 * a transaction that is:
 *   - READ ONLY, so nothing can be written even if a check upstream misses it
 *   - limited by statement_timeout
 *   - switched to the finzera_nl2sql_ro role (SET LOCAL ROLE), which can only
 *     SELECT from transactions, categories and accounts
 *   - scoped by app.workspace_id, which the RLS policies compare against every
 *     row's workspace_id (see drizzle/0004_nl2sql_readonly_role.sql)
 *
 * So even SQL that forgets or fakes a workspace filter only sees the caller's
 * own workspace. All settings are transaction-local and vanish on commit or
 * rollback, so pooled connections are never left in the restricted state.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '@db/connection.js';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export class ReadOnlyGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadOnlyGuardError';
  }
}

// Functions that change session state or reach outside the database. The
// migration also revokes set_config from the role; this is the second lock.
const FORBIDDEN_CALLS = /\b(set_config|current_setting|dblink\w*|lo_\w+|pg_\w+)\s*\(/i;
const FORBIDDEN_WORDS = /\b(set\s+role|reset\s+role|set\s+session|reset\s+all|set\s+local)\b/i;

/**
 * Checks for raw model SQL before it reaches the database: one statement only,
 * no session-changing calls. Returns the SQL with any trailing semicolon removed.
 */
export function assertSafeSingleStatement(rawSql: string): string {
  const trimmed = rawSql.trim().replace(/;\s*$/, '');
  if (!trimmed) throw new ReadOnlyGuardError('Empty SQL');
  if (trimmed.includes(';')) throw new ReadOnlyGuardError('Only a single SQL statement is allowed');
  if (FORBIDDEN_CALLS.test(trimmed)) throw new ReadOnlyGuardError('SQL calls a function that is not allowed');
  if (FORBIDDEN_WORDS.test(trimmed)) throw new ReadOnlyGuardError('SQL changes session settings');
  return trimmed;
}

let warnedDisabled = false;

export interface ReadOnlyOptions {
  timeoutMs?: number;
}

export async function runReadOnlyAsTenant(
  workspaceId: string,
  query: SQL,
  options: ReadOnlyOptions = {}
): Promise<Record<string, unknown>[]> {
  if (!UUID.test(workspaceId)) throw new ReadOnlyGuardError('Invalid workspace id');

  const role = config.nl2sql.readonlyRole;
  if (role && !ROLE_NAME.test(role)) throw new ReadOnlyGuardError('Invalid NL2SQL_READONLY_ROLE');
  if (!role && !warnedDisabled) {
    warnedDisabled = true;
    logger.warn('NL2SQL_READONLY_ROLE is empty: NL2SQL queries run without the read-only role and RLS');
  }

  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? config.nl2sql.statementTimeoutMs, 60_000));

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    await tx.execute(
      sql`SELECT set_config('app.workspace_id', ${workspaceId}, true), set_config('statement_timeout', ${String(timeoutMs)}, true)`
    );
    if (role) {
      // Identifier cannot be a bound parameter; it is checked against ROLE_NAME above.
      await tx.execute(sql.raw(`SET LOCAL ROLE "${role}"`));
    }
    const rows = await tx.execute(query);
    return (Array.isArray(rows) ? rows : []) as Record<string, unknown>[];
  });
}
