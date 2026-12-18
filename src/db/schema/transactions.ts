import { pgTable, uuid, timestamp, text, numeric, date, pgEnum, index, varchar, boolean, AnyPgColumn } from 'drizzle-orm/pg-core';
import { workspaces } from './core';

/**
 * Transaction-related tables
 *
 * CRITICAL: Every table MUST have workspace_id for tenant isolation
 */

// Enums
export const transactionTypeEnum = pgEnum('transaction_type', ['income', 'expense']);
export const accountTypeEnum = pgEnum('account_type', ['checking', 'savings', 'credit_card', 'cash', 'investment', 'other']);

// Categories for transactions
export const categories = pgTable('categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: varchar('color', { length: 7 }).default('#6B7280'), // Hex color
  icon: text('icon').default('tag'), // Icon name
  parentId: uuid('parent_id').references((): AnyPgColumn => categories.id), // For subcategories
  isSystem: boolean('is_system').default(false), // System categories can't be deleted
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (table) => ({
  workspaceIdx: index('categories_workspace_idx').on(table.workspaceId),
  parentIdx: index('categories_parent_idx').on(table.parentId),
}));

// Bank accounts
export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: accountTypeEnum('type').notNull(),
  currency: text('currency').default('USD').notNull(),
  balance: numeric('balance', { precision: 15, scale: 2 }).default('0').notNull(), // Store as string for precision
  institution: text('institution'), // Bank name
  lastFourDigits: varchar('last_four_digits', { length: 4 }), // For display
  isActive: boolean('is_active').default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (table) => ({
  workspaceIdx: index('accounts_workspace_idx').on(table.workspaceId),
  typeIdx: index('accounts_type_idx').on(table.type),
}));

// Transactions (core financial data)
export const transactions = pgTable('transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
  categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),

  // Amount details
  amount: numeric('amount', { precision: 15, scale: 2 }).notNull(), // Store as string for precision
  currency: text('currency').default('USD').notNull(),
  type: transactionTypeEnum('type').notNull(),

  // Transaction info
  description: text('description').notNull(),
  merchant: text('merchant'), // Vendor/merchant name
  date: date('date').notNull(),

  // Metadata
  notes: text('notes'),
  tags: text('tags').$type<string[]>(), // JSON array of tags
  receiptUrl: text('receipt_url'), // URL to receipt image

  // Status
  isPending: boolean('is_pending').default(false),
  isRecurring: boolean('is_recurring').default(false),

  // Timestamps
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (table) => ({
  workspaceIdx: index('transactions_workspace_idx').on(table.workspaceId),
  accountIdx: index('transactions_account_idx').on(table.accountId),
  categoryIdx: index('transactions_category_idx').on(table.categoryId),
  dateIdx: index('transactions_date_idx').on(table.date),
  typeIdx: index('transactions_type_idx').on(table.type),
  pendingIdx: index('transactions_pending_idx').on(table.isPending),
  workspaceDateIdx: index('transactions_workspace_date_idx').on(table.workspaceId, table.date),
}));

// Type exports
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
