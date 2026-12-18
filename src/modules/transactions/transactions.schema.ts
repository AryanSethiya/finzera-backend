import { z } from 'zod';

// Common schemas
const currencySchema = z.string().length(3, 'Currency must be 3 characters').default('USD');
const amountSchema = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Amount must be a valid decimal with up to 2 decimal places');

// Category schemas
export const createCategorySchema = z.object({
  name: z.string().min(1, 'Category name is required').max(100, 'Category name must be less than 100 characters'),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a valid hex color').default('#6B7280'),
  icon: z.string().default('tag'),
  parentId: z.string().uuid('Invalid parent category ID').optional(),
  isSystem: z.boolean().default(false),
});

export const updateCategorySchema = z.object({
  name: z.string().min(1, 'Category name is required').max(100, 'Category name must be less than 100 characters').optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a valid hex color').optional(),
  icon: z.string().optional(),
  parentId: z.string().uuid('Invalid parent category ID').optional().nullable(),
  isSystem: z.boolean().optional(),
});

// Account schemas
export const createAccountSchema = z.object({
  name: z.string().min(1, 'Account name is required').max(100, 'Account name must be less than 100 characters'),
  type: z.enum(['checking', 'savings', 'credit_card', 'cash', 'investment', 'other'], {
    errorMap: () => ({ message: 'Invalid account type' }),
  }),
  currency: currencySchema,
  balance: amountSchema.default('0'),
  institution: z.string().max(100, 'Institution name must be less than 100 characters').optional(),
  lastFourDigits: z.string().length(4, 'Last four digits must be 4 characters').optional(),
  isActive: z.boolean().default(true),
});

export const updateAccountSchema = z.object({
  name: z.string().min(1, 'Account name is required').max(100, 'Account name must be less than 100 characters').optional(),
  type: z.enum(['checking', 'savings', 'credit_card', 'cash', 'investment', 'other']).optional(),
  currency: currencySchema.optional(),
  balance: amountSchema.optional(),
  institution: z.string().max(100, 'Institution name must be less than 100 characters').optional().nullable(),
  lastFourDigits: z.string().length(4, 'Last four digits must be 4 characters').optional().nullable(),
  isActive: z.boolean().optional(),
});

// Transaction schemas
export const createTransactionSchema = z.object({
  accountId: z.string().uuid('Invalid account ID').optional(),
  categoryId: z.string().uuid('Invalid category ID').optional(),
  amount: amountSchema,
  currency: currencySchema,
  type: z.enum(['income', 'expense'], {
    errorMap: () => ({ message: 'Transaction type must be income or expense' }),
  }),
  description: z.string().min(1, 'Description is required').max(500, 'Description must be less than 500 characters'),
  merchant: z.string().max(100, 'Merchant name must be less than 100 characters').optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format'),
  notes: z.string().max(1000, 'Notes must be less than 1000 characters').optional(),
  tags: z.array(z.string()).optional(),
  receiptUrl: z.string().url('Invalid URL format').optional(),
  isPending: z.boolean().default(false),
  isRecurring: z.boolean().default(false),
});

export const updateTransactionSchema = z.object({
  accountId: z.string().uuid('Invalid account ID').optional().nullable(),
  categoryId: z.string().uuid('Invalid category ID').optional().nullable(),
  amount: amountSchema.optional(),
  currency: currencySchema.optional(),
  type: z.enum(['income', 'expense']).optional(),
  description: z.string().min(1, 'Description is required').max(500, 'Description must be less than 500 characters').optional(),
  merchant: z.string().max(100, 'Merchant name must be less than 100 characters').optional().nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format').optional(),
  notes: z.string().max(1000, 'Notes must be less than 1000 characters').optional().nullable(),
  tags: z.array(z.string()).optional().nullable(),
  receiptUrl: z.string().url('Invalid URL format').optional().nullable(),
  isPending: z.boolean().optional(),
  isRecurring: z.boolean().optional(),
});

// Query parameter schemas
export const getTransactionsQuerySchema = z.object({
  accountId: z.string().uuid('Invalid account ID').optional(),
  categoryId: z.string().uuid('Invalid category ID').optional(),
  type: z.enum(['income', 'expense']).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be in YYYY-MM-DD format').optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'End date must be in YYYY-MM-DD format').optional(),
  isPending: z.boolean().optional(),
  limit: z.coerce.number().int().positive().max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const importCsvSchema = z.object({
  csv: z.string().min(1, 'CSV content is required').max(5_000_000, 'CSV too large'),
  accountId: z.string().uuid('Invalid account ID').optional(),
  currency: currencySchema.optional(),
  skipIfUnchanged: z.boolean().default(true),
  /** Map unknown CSV category labels → existing category UUID or known category name */
  categoryMappings: z.record(z.string(), z.string().min(1)).optional(),
});

export const bulkCreateTransactionsSchema = z.object({
  transactions: z.array(createTransactionSchema).min(1).max(500),
  /** Skip rows that already exist (same date, amount, type and description). */
  skipDuplicates: z.boolean().default(false),
});

// Type exports
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;
export type GetTransactionsQuery = z.infer<typeof getTransactionsQuerySchema>;
