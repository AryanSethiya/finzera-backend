import { pgTable, uuid, timestamp, text, numeric, date, index, integer, doublePrecision, boolean, jsonb, uniqueIndex } from 'drizzle-orm/pg-core';
import { workspaces, users } from './core';
import { accounts, categories, transactions } from './transactions';

/**
 * Bank statement imports.
 *
 * The uploaded file itself is never stored: it is read in memory and dropped.
 * Only the extracted rows are kept here while the user reviews them, and they
 * are deleted once the import is committed or discarded.
 */

// status: processing -> review -> importing -> imported | discarded | failed
export const statementImports = pgTable('statement_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  fileName: text('file_name').notNull(),
  fileKind: text('file_kind').notNull(), // pdf | xlsx | xls | csv | image
  method: text('method'), // pdf-text | pdf-ocr | image-ocr | spreadsheet | csv
  status: text('status').notNull().default('processing'),
  stage: text('stage'), // reading | categorising
  error: text('error'),
  warnings: jsonb('warnings').$type<string[]>().default([]).notNull(),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
  currency: text('currency').notNull().default('INR'),
  threshold: doublePrecision('threshold').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  classifiedRows: integer('classified_rows').notNull().default(0),
  reviewRows: integer('review_rows').notNull().default(0),
  duplicateRows: integer('duplicate_rows').notNull().default(0),
  importedRows: integer('imported_rows').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (table) => ({
  workspaceIdx: index('statement_imports_workspace_idx').on(table.workspaceId, table.createdAt),
}));

export const statementImportRows = pgTable('statement_import_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  importId: uuid('import_id').notNull().references(() => statementImports.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  rowIndex: integer('row_index').notNull(),
  date: date('date').notNull(),
  description: text('description').notNull(),
  merchant: text('merchant'),
  merchantKey: text('merchant_key'),
  amount: numeric('amount', { precision: 15, scale: 2 }).notNull(),
  type: text('type').notNull(), // income | expense
  balance: numeric('balance', { precision: 15, scale: 2 }),
  reference: text('reference'),
  balanceOk: boolean('balance_ok'),
  suggestedCategoryId: uuid('suggested_category_id').references(() => categories.id, { onDelete: 'set null' }),
  confidence: doublePrecision('confidence').notNull().default(0),
  source: text('source').notNull().default('none'), // learned | rule | llm | none
  needsReview: boolean('needs_review').notNull().default(true),
  duplicateOfId: uuid('duplicate_of_id').references(() => transactions.id, { onDelete: 'set null' }),
  duplicateKind: text('duplicate_kind'), // exact | possible
}, (table) => ({
  importIdx: index('statement_import_rows_import_idx').on(table.importId, table.rowIndex),
}));

/** What the user taught us: this merchant (and direction) goes to this category. */
export const categoryRules = pgTable('category_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  merchantKey: text('merchant_key').notNull(),
  type: text('type').notNull(), // income | expense
  categoryId: uuid('category_id').notNull().references(() => categories.id, { onDelete: 'cascade' }),
  hits: integer('hits').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  uniqueKey: uniqueIndex('category_rules_workspace_key_type_uq').on(table.workspaceId, table.merchantKey, table.type),
}));

export type StatementImport = typeof statementImports.$inferSelect;
export type StatementImportRow = typeof statementImportRows.$inferSelect;
export type NewStatementImportRow = typeof statementImportRows.$inferInsert;
export type CategoryRule = typeof categoryRules.$inferSelect;
