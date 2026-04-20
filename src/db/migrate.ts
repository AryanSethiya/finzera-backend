import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';

async function runMigrations(): Promise<void> {
  const client = postgres(env.DATABASE_URL, { max: 1 });
  const db = drizzle(client);

  logger.info('Starting database migrations...');

  await migrate(db, { migrationsFolder: './drizzle' });

  logger.info('Migrations completed successfully');

  await client.end();
  process.exit(0);
}

runMigrations().catch((err) => {
  logger.error({ err }, 'Migration failed');
  process.exit(1);
});
