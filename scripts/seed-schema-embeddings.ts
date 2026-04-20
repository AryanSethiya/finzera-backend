/**
 * Seed Script: Schema Embeddings
 *
 * Populates the schema_embeddings table with embeddings for all tables/columns.
 * Run this after migrations to enable RAG-based schema retrieval.
 *
 * Usage: pnpm tsx scripts/seed-schema-embeddings.ts
 */

import { db } from '../src/db/connection.js';
import { sql } from 'drizzle-orm';
import { schemaEmbeddings } from '../src/db/schema/core.js';
import { embeddings } from '../src/modules/nl2sql/ai/embeddings.js';
import { logger } from '../src/utils/logger.js';

// Core schema definitions for embedding generation
const SCHEMA_DEFINITIONS = [
  // Transactions table
  {
    tableName: 'transactions',
    columns: [
      { name: 'id', description: 'Primary key UUID for the transaction' },
      { name: 'workspace_id', description: 'Foreign key to workspaces - ALWAYS filter by this for tenant isolation' },
      { name: 'account_id', description: 'Foreign key to accounts table linking transaction to account' },
      { name: 'category_id', description: 'Foreign key to categories table for spending classification' },
      { name: 'amount', description: 'Transaction amount as positive number, use type field for debit/credit' },
      { name: 'currency', description: 'Three letter ISO currency code like USD EUR GBP' },
      { name: 'type', description: 'Transaction type: debit means spending expense, credit means income revenue' },
      { name: 'status', description: 'Transaction status: pending means not yet completed, posted means finalized' },
      { name: 'date', description: 'Transaction date when it occurred, use for time range filtering' },
      { name: 'merchant_name', description: 'Merchant or store name where money was spent' },
      { name: 'description', description: 'Transaction description or notes for additional context' },
      { name: 'tags', description: 'JSONB array of custom tags for flexible categorization' },
      { name: 'is_pending', description: 'Boolean flag indicating if transaction is still pending' },
      { name: 'is_recurring', description: 'Boolean flag indicating if this is a recurring transaction' },
    ],
  },
  // Accounts table
  {
    tableName: 'accounts',
    columns: [
      { name: 'id', description: 'Primary key UUID for the account' },
      { name: 'workspace_id', description: 'Foreign key to workspaces for tenant isolation' },
      { name: 'name', description: 'Human readable account name like Chase Checking or Amex Card' },
      { name: 'type', description: 'Account type: checking savings credit_card investment cash loan other' },
      { name: 'currency', description: 'Three letter ISO currency code for the account' },
      { name: 'balance', description: 'Current account balance, negative for credit card debt' },
      { name: 'institution', description: 'Financial institution name like Chase Wells Fargo American Express' },
      { name: 'last_four_digits', description: 'Last four digits of card or account number for identification' },
    ],
  },
  // Categories table
  {
    tableName: 'categories',
    columns: [
      { name: 'id', description: 'Primary key UUID for the category' },
      { name: 'workspace_id', description: 'Foreign key to workspaces for tenant isolation' },
      { name: 'name', description: 'Category name like Food Transport Entertainment Utilities' },
      { name: 'color', description: 'Hex color code for UI display like FF5733' },
      { name: 'icon', description: 'Icon identifier for UI display' },
      { name: 'parent_id', description: 'Parent category ID for hierarchical nested categories' },
      { name: 'is_system', description: 'Boolean flag for default system categories vs user created' },
    ],
  },
];

async function seedSchemaEmbeddings() {
  logger.info('Starting schema embeddings seed...');

  let inserted = 0;
  let failed = 0;

  for (const table of SCHEMA_DEFINITIONS) {
    logger.info({ table: table.tableName }, 'Processing table');

    for (const column of table.columns) {
      try {
        // Generate embedding for column description
        const embeddingText = `${table.tableName}.${column.name}: ${column.description}`;
        const embedding = await embeddings.embedQuery(embeddingText);

        // Insert into database
        await db.insert(schemaEmbeddings).values({
          workspaceId: '00000000-0000-0000-0000-000000000000', // Global template
          tableName: table.tableName,
          columnName: column.name,
          description: column.description,
          embedding: `[${embedding.join(',')}]`,
          metadata: {
            seeded: true,
            seededAt: new Date().toISOString(),
          },
        });

        inserted++;
        logger.debug({ table: table.tableName, column: column.name }, 'Inserted embedding');
      } catch (error: any) {
        failed++;
        logger.warn({ table: table.tableName, column: column.name, error: error.message }, 'Failed to insert embedding');
      }
    }
  }

  logger.info({ inserted, failed }, 'Schema embeddings seed completed');

  // Verify the seed
  const result = await db.select({ count: sql<number>`COUNT(*)` }).from(schemaEmbeddings);
  logger.info({ totalInDb: result[0]?.count }, 'Verification complete');
}

// Run the seed
seedSchemaEmbeddings()
  .then(() => {
    logger.info('Seed script finished successfully');
    process.exit(0);
  })
  .catch((error) => {
    logger.error({ error }, 'Seed script failed');
    process.exit(1);
  });
