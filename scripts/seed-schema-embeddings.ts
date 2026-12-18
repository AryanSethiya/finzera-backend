/**
 * Seed Script: Schema Embeddings
 *
 * Populates schema_embeddings for a real workspace (FK required).
 *
 * Usage:
 *   npx tsx scripts/seed-schema-embeddings.ts <workspaceUuid>
 *   WORKSPACE_ID=<uuid> npx tsx scripts/seed-schema-embeddings.ts
 *   SEED_EMAIL=nahatajay5@gmail.com npx tsx scripts/seed-schema-embeddings.ts
 */

import { db, closeDbConnection } from '../src/db/connection.js';
import { eq, sql } from 'drizzle-orm';
import { schemaEmbeddings, users, workspaceMembers } from '../src/db/schema/core.js';
import { embeddings } from '../src/modules/nl2sql/ai/embeddings.js';
import { logger } from '../src/utils/logger.js';

/** Matches actual Drizzle schema (income/expense, merchant, etc.) */
const SCHEMA_DEFINITIONS = [
  {
    tableName: 'transactions',
    columns: [
      { name: 'id', description: 'Primary key UUID for the transaction' },
      { name: 'workspace_id', description: 'Foreign key to workspaces - ALWAYS filter by this for tenant isolation' },
      { name: 'account_id', description: 'Foreign key to accounts table linking transaction to account' },
      { name: 'category_id', description: 'Foreign key to categories table for spending classification' },
      { name: 'amount', description: 'Transaction amount as positive decimal string; use type to know income vs expense' },
      { name: 'currency', description: 'Three letter ISO currency code like USD EUR INR' },
      { name: 'type', description: 'Transaction type enum: expense means spending outflow, income means money in' },
      { name: 'description', description: 'Transaction description or notes for additional context' },
      { name: 'merchant', description: 'Merchant or store name where money was spent' },
      { name: 'date', description: 'Transaction date YYYY-MM-DD when it occurred, use for time range filtering' },
      { name: 'notes', description: 'Optional free-form notes on the transaction' },
      { name: 'tags', description: 'Optional array of custom tags for flexible categorization' },
      { name: 'is_pending', description: 'Boolean flag indicating if transaction is still pending' },
      { name: 'is_recurring', description: 'Boolean flag indicating if this is a recurring transaction' },
    ],
  },
  {
    tableName: 'accounts',
    columns: [
      { name: 'id', description: 'Primary key UUID for the account' },
      { name: 'workspace_id', description: 'Foreign key to workspaces for tenant isolation' },
      { name: 'name', description: 'Human readable account name like Cash or Checking' },
      { name: 'type', description: 'Account type: checking savings credit_card investment cash other' },
      { name: 'currency', description: 'Three letter ISO currency code for the account' },
      { name: 'balance', description: 'Current account balance as decimal' },
      { name: 'institution', description: 'Optional financial institution name' },
      { name: 'last_four_digits', description: 'Optional last four digits of card or account number' },
      { name: 'is_active', description: 'Boolean whether the account is active' },
    ],
  },
  {
    tableName: 'categories',
    columns: [
      { name: 'id', description: 'Primary key UUID for the category' },
      { name: 'workspace_id', description: 'Foreign key to workspaces for tenant isolation' },
      { name: 'name', description: 'Category name like Food & Dining Groceries Transportation Salary' },
      { name: 'color', description: 'Hex color code for UI display' },
      { name: 'icon', description: 'Icon identifier for UI display' },
      { name: 'parent_id', description: 'Parent category ID for hierarchical nested categories' },
      { name: 'is_system', description: 'Boolean flag for default system categories vs user created' },
    ],
  },
];

async function resolveWorkspaceId(): Promise<string> {
  const fromArg = process.argv[2]?.trim();
  const fromEnv = process.env.WORKSPACE_ID?.trim();
  if (fromArg) return fromArg;
  if (fromEnv) return fromEnv;

  const email = (process.env.SEED_EMAIL || 'nahatajay5@gmail.com').trim().toLowerCase();
  const [row] = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
      email: users.email,
    })
    .from(users)
    .innerJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
    .where(eq(users.email, email))
    .limit(1);

  if (!row?.workspaceId) {
    throw new Error(`No workspace found for email ${email}. Pass a workspace UUID as argv.`);
  }
  logger.info({ email: row.email, workspaceId: row.workspaceId }, 'Resolved workspace from email');
  return row.workspaceId;
}

async function seedSchemaEmbeddings() {
  const workspaceId = await resolveWorkspaceId();
  logger.info({ workspaceId }, 'Starting schema embeddings seed...');

  // Replace prior seed rows for this workspace (idempotent re-run)
  await db.delete(schemaEmbeddings).where(eq(schemaEmbeddings.workspaceId, workspaceId));

  let inserted = 0;
  let failed = 0;

  for (const table of SCHEMA_DEFINITIONS) {
    logger.info({ table: table.tableName }, 'Processing table');

    for (const column of table.columns) {
      try {
        const embeddingText = `${table.tableName}.${column.name}: ${column.description}`;
        const embedding = await embeddings.embedQuery(embeddingText);

        await db.insert(schemaEmbeddings).values({
          workspaceId,
          tableName: table.tableName,
          columnName: column.name,
          description: column.description,
          embedding: `[${embedding.join(',')}]`,
          metadata: {
            seeded: true,
            seededAt: new Date().toISOString(),
            sourceEmail: process.env.SEED_EMAIL || 'nahatajay5@gmail.com',
          },
        });

        inserted++;
        logger.debug({ table: table.tableName, column: column.name }, 'Inserted embedding');
      } catch (error: unknown) {
        failed++;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn({ table: table.tableName, column: column.name, error: message }, 'Failed to insert embedding');
      }
    }
  }

  const result = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(schemaEmbeddings)
    .where(eq(schemaEmbeddings.workspaceId, workspaceId));

  logger.info(
    { inserted, failed, totalForWorkspace: result[0]?.count, workspaceId },
    'Schema embeddings seed completed'
  );
}

seedSchemaEmbeddings()
  .then(async () => {
    logger.info('Seed script finished successfully');
    await closeDbConnection();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error({ error }, 'Seed script failed');
    try {
      await closeDbConnection();
    } catch {
      // ignore
    }
    process.exit(1);
  });
