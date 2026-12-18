/**
 * Idempotently seed DEFAULT_CATEGORIES into every workspace.
 *
 * Usage: npx tsx scripts/seed-default-categories.ts
 */

import { db, closeDbConnection } from '../src/db/connection.js';
import { workspaces } from '../src/db/schema/core.js';
import { TransactionsService } from '../src/modules/transactions/transactions.service.js';
import { DEFAULT_CATEGORIES } from '../src/modules/transactions/transactions.constants.js';
import { logger } from '../src/utils/logger.js';

async function main() {
  const service = new TransactionsService();
  const rows = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces);

  logger.info(
    { workspaces: rows.length, catalogSize: DEFAULT_CATEGORIES.length },
    'Seeding default categories'
  );

  for (const ws of rows) {
    await service.seedWorkspaceCategories(ws.id);
    logger.info({ workspaceId: ws.id, name: ws.name }, 'Categories seeded');
  }

  await closeDbConnection();
  logger.info('Done');
}

main().catch(async (error) => {
  logger.error({ error }, 'seed-default-categories failed');
  try {
    await closeDbConnection();
  } catch {
    // ignore
  }
  process.exit(1);
});
