import { pgTable, uuid, timestamp, text, boolean, index, pgEnum, integer, doublePrecision, jsonb } from 'drizzle-orm/pg-core';

// Custom vector type for pgvector (768 dimensions)
// Drizzle doesn't have native vector support yet, so we use text storage
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const vector = (_name: string, { dimensions: _dimensions }: { dimensions: number }) => {
  return text(_name); // Store as comma-separated string: "[0.1,0.2,...]"
};

/**
 * Core multi-tenant tables
 *
 * CRITICAL: Every table MUST have workspace_id for tenant isolation
 * Exception: users table (global, users belong to workspaces via workspaceMembers)
 */

// Enums for type safety
export const planEnum = pgEnum('plan', ['free', 'pro', 'enterprise']);
export const roleEnum = pgEnum('role', ['owner', 'admin', 'member', 'viewer']);

// Users table - global (not workspace-scoped)
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  isActive: boolean('is_active').default(true),
  isEmailVerified: boolean('is_email_verified').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (table) => ({
  emailIdx: index('users_email_idx').on(table.email),
}));

// Workspaces (tenants)
export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  plan: planEnum('plan').default('free').notNull(),
  isActive: boolean('is_active').default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  slugIdx: index('workspaces_slug_idx').on(table.slug),
  ownerIdx: index('workspaces_owner_idx').on(table.ownerId),
}));

// Workspace members (many-to-many)
export const workspaceMembers = pgTable('workspace_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: roleEnum('role').notNull(),
  invitedAt: timestamp('invited_at', { withTimezone: true }).defaultNow().notNull(),
  joinedAt: timestamp('joined_at', { withTimezone: true }),
  invitedBy: uuid('invited_by').references(() => users.id),
}, (table) => ({
  workspaceIdx: index('workspace_members_workspace_idx').on(table.workspaceId),
  userIdx: index('workspace_members_user_idx').on(table.userId),
  uniqueMember: index('workspace_members_unique').on(table.workspaceId, table.userId),
}));

// Audit logs (for compliance & debugging)
export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  action: text('action').notNull(),
  resource: text('resource').notNull(),
  resourceId: uuid('resource_id'),
  details: text('details').$type<Record<string, unknown>>(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  workspaceIdx: index('audit_logs_workspace_idx').on(table.workspaceId),
  userIdx: index('audit_logs_user_idx').on(table.userId),
  createdAtIdx: index('audit_logs_created_at_idx').on(table.createdAt),
  resourceIdx: index('audit_logs_resource_idx').on(table.resource),
}));

// ============================================
// NL2SQL Tables (for AI-powered queries)
// ============================================

// Schema embeddings for RAG retrieval
export const schemaEmbeddings = pgTable('schema_embeddings', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  tableName: text('table_name').notNull(),
  columnName: text('column_name'),
  description: text('description'),
  embedding: vector('embedding', { dimensions: 3072 }),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => ({
  workspaceIdx: index('idx_schema_embeddings_workspace').on(table.workspaceId, table.tableName),
}));

// NL2SQL examples for few-shot retrieval
export const nl2sqlExamples = pgTable('nl2sql_examples', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
  naturalQuery: text('natural_query').notNull(),
  generatedSql: text('generated_sql').notNull(),
  explanation: text('explanation'),
  embedding: vector('embedding', { dimensions: 3072 }),
  successCount: integer('success_count').default(0),
  failureCount: integer('failure_count').default(0),
  isVerified: boolean('is_verified').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => ({
  workspaceIdx: index('idx_nl2sql_examples_workspace').on(table.workspaceId),
}));

// Cached query results (semantic cache)
export const nl2sqlCachedQueries = pgTable('nl2sql_cached_queries', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  query: text('query').notNull(),
  result: jsonb('result').notNull(),
  embedding: vector('embedding', { dimensions: 3072 }),
  similarityScore: doublePrecision('similarity_score'),
  hitCount: integer('hit_count').default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).defaultNow().$defaultFn(() => new Date(Date.now() + 15 * 60 * 1000)),
}, (table) => ({
  uniqueQuery: index('nl2sql_cached_queries_unique').on(table.workspaceId, table.query),
  expiresIdx: index('idx_nl2sql_cached_queries_expires').on(table.expiresAt),
}));

// NL2SQL analytics tracking
export const nl2sqlAnalytics = pgTable('nl2sql_analytics', {
  id: uuid('id').primaryKey().defaultRandom(),
  traceId: uuid('trace_id').notNull(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id').notNull(),
  naturalQuery: text('natural_query').notNull(),
  generatedSql: text('generated_sql'),
  executionSuccess: boolean('execution_success'),
  latencyMs: integer('latency_ms'),
  tokenCount: integer('token_count'),
  llmModel: text('llm_model'),
  fallbackUsed: boolean('fallback_used').default(false),
  cacheHit: boolean('cache_hit').default(false),
  cacheType: text('cache_type'),
  attemptCount: integer('attempt_count').default(1),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => ({
  traceIdIdx: index('idx_nl2sql_analytics_trace_id').on(table.traceId),
  workspaceIdx: index('idx_nl2sql_analytics_workspace_id').on(table.workspaceId),
  createdAtIdx: index('idx_nl2sql_analytics_created_at').on(table.createdAt),
  userIdIdx: index('idx_nl2sql_analytics_user_id').on(table.userId),
  workspaceDateIdx: index('idx_nl2sql_analytics_workspace_date').on(table.workspaceId, table.createdAt),
}));

// Workspace sync hashes (for cache freshness)
export const workspaceSyncHashes = pgTable('workspace_sync_hashes', {
  workspaceId: uuid('workspace_id').primaryKey(),
  syncHash: text('sync_hash').notNull(),
  lastTransactionId: uuid('last_transaction_id'),
  lastTransactionCount: integer('last_transaction_count'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Type exports
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type NewWorkspaceMember = typeof workspaceMembers.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;

// NL2SQL type exports
export type SchemaEmbedding = typeof schemaEmbeddings.$inferSelect;
export type NewSchemaEmbedding = typeof schemaEmbeddings.$inferInsert;
export type NL2SQLExample = typeof nl2sqlExamples.$inferSelect;
export type NewNL2SQLExample = typeof nl2sqlExamples.$inferInsert;
export type NL2SQLCachedQuery = typeof nl2sqlCachedQueries.$inferSelect;
export type NewNL2SQLCachedQuery = typeof nl2sqlCachedQueries.$inferInsert;
export type NL2SQLAnalytics = typeof nl2sqlAnalytics.$inferSelect;
export type NewNL2SQLAnalytics = typeof nl2sqlAnalytics.$inferInsert;
export type WorkspaceSyncHash = typeof workspaceSyncHashes.$inferSelect;
export type NewWorkspaceSyncHash = typeof workspaceSyncHashes.$inferInsert;
