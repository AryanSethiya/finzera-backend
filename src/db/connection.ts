import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';
import * as schema from './schema/index.js';

// Connection configuration for production-scale
const connectionConfig = {
  max: 20, // Maximum connections in pool
  idle_timeout: 30, // Close idle connections after 30s
  connect_timeout: 10, // Fail fast if DB is unreachable
  ssl: env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
};

// Use test database when running tests
const databaseUrl = env.NODE_ENV === 'test' && env.TEST_DATABASE_URL
  ? env.TEST_DATABASE_URL
  : env.DATABASE_URL;

// Create connection pool
const client = postgres(databaseUrl, connectionConfig);

// Create Drizzle instance
export const db = drizzle(client, { schema });

// Health check function
export async function checkDbConnection(): Promise<boolean> {
  try {
    await client`SELECT 1`;
    return true;
  } catch (error) {
    logger.error({ err: error }, 'Database connection check failed');
    return false;
  }
}

// Graceful shutdown
export async function closeDbConnection(): Promise<void> {
  await client.end();
  logger.info('Database connections closed');
}

// Export types
export type Database = typeof db;
