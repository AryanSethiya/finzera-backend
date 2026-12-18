import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { TransactionsRepository } from './transactions.repository.js';
import {
  CreateCategoryInput,
  UpdateCategoryInput,
  CreateAccountInput,
  UpdateAccountInput,
  CreateTransactionInput,
  UpdateTransactionInput,
  GetTransactionsQuery,
} from './transactions.types.js';
import { errors } from '../../utils/http-error.js';
import { db } from '../../db/connection.js';
import type { Category, Account, Transaction } from '../../db/schema/transactions.js';
import { workspaceSyncHashes } from '../../db/schema/core.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { DEFAULT_CATEGORIES } from './transactions.constants.js';
import { parseTransactionCsv } from './csv-import.js';
import { invalidateWorkspaceSyncHash } from '../nl2sql/cache/sync-hash.js';
import { findDuplicates, normalizeText } from './duplicates.js';

const merchantKeyOf = (merchant: string): string => normalizeText(merchant).split(' ').slice(0, 3).join(' ');

export class TransactionsService {
  private repository: TransactionsRepository;
  private audit: AuditService;

  constructor() {
    this.repository = new TransactionsRepository(db);
    this.audit = new AuditService(db);
  }

  // ==================== Categories ====================

  async getCategories(workspaceId: string): Promise<Category[]> {
    return this.repository.findCategoriesByWorkspaceId(workspaceId);
  }

  async getCategoryTree(workspaceId: string): Promise<(Category & { children: Category[] })[]> {
    const categories = await this.repository.findCategoriesByWorkspaceId(workspaceId);
    return this.buildCategoryTree(categories);
  }

  async getCategory(categoryId: string, workspaceId: string): Promise<Category> {
    const category = await this.repository.findCategoryById(categoryId, workspaceId);
    if (!category) {
      throw errors.notFound('Category not found', 'CATEGORY_NOT_FOUND');
    }
    return category;
  }

  async createCategory(workspaceId: string, userId: string, input: CreateCategoryInput): Promise<Category> {
    if (input.parentId) {
      const parent = await this.repository.findCategoryById(input.parentId, workspaceId);
      if (!parent) {
        throw errors.notFound('Parent category not found', 'PARENT_CATEGORY_NOT_FOUND');
      }
    }

    const existingName = await this.repository.findCategoryByName(input.name, workspaceId);
    if (existingName) {
      throw errors.conflict(`Category with name "${input.name}" already exists`, 'DUPLICATE_CATEGORY_NAME');
    }

    const category = await this.repository.createCategory(workspaceId, {
      name: input.name,
      color: input.color ?? '#6B7280',
      icon: input.icon ?? 'tag',
      parentId: input.parentId ?? null,
      isSystem: input.isSystem ?? false,
    });

    await this.audit.logAction(workspaceId, userId, 'CREATE', 'CATEGORY', category.id);
    return category;
  }

  async updateCategory(categoryId: string, workspaceId: string, userId: string, input: UpdateCategoryInput): Promise<Category> {
    const existing = await this.repository.findCategoryById(categoryId, workspaceId);
    if (!existing) {
      throw errors.notFound('Category not found', 'CATEGORY_NOT_FOUND');
    }

    if (existing.isSystem && (input.isSystem === false || input.name)) {
      throw errors.forbidden('Cannot modify system category or its system status', 'SYSTEM_CATEGORY_IMMUTABLE');
    }

    if (input.parentId === categoryId) {
      throw errors.badRequest('Category cannot be its own parent', 'CIRCULAR_REFERENCE');
    }

    if (input.isSystem !== undefined && input.isSystem !== existing.isSystem) {
      throw errors.forbidden('The system status of a category cannot be changed via API', 'SYSTEM_FLAG_IMMUTABLE');
    }

    if (input.name && input.name !== existing.name) {
      const existingName = await this.repository.findCategoryByName(input.name, workspaceId);
      if (existingName && existingName.id !== categoryId) {
        throw errors.conflict(`A category with name "${input.name}" already exists`, 'DUPLICATE_CATEGORY_NAME');
      }
    }

    const category = await this.repository.updateCategory(categoryId, workspaceId, {
      ...(input.name && { name: input.name }),
      ...(input.color && { color: input.color }),
      ...(input.icon && { icon: input.icon }),
      ...(input.parentId !== undefined && { parentId: input.parentId }),
    });

    if (!category) {
      throw errors.notFound('Category not found', 'CATEGORY_NOT_FOUND');
    }

    await this.audit.logAction(workspaceId, userId, 'UPDATE', 'CATEGORY', category.id);
    return category;
  }

  async deleteCategory(categoryId: string, workspaceId: string, userId: string): Promise<void> {
    const category = await this.repository.findCategoryById(categoryId, workspaceId);
    if (!category) {
      throw errors.notFound('Category not found', 'CATEGORY_NOT_FOUND');
    }

    if (category.isSystem) {
      throw errors.forbidden('Cannot delete system category', 'SYSTEM_CATEGORY_IMMUTABLE');
    }

    const children = await this.repository.findCategoriesByParentId(categoryId, workspaceId);
    if (children.length > 0) {
      throw errors.badRequest('Cannot delete category with subcategories', 'CATEGORY_HAS_CHILDREN');
    }

    const transactions = await this.repository.findTransactionsByCategoryId(categoryId, workspaceId);
    if (transactions.length > 0) {
      throw errors.badRequest('Cannot delete category used by transactions', 'CATEGORY_IN_USE');
    }

    await this.repository.deleteCategory(categoryId, workspaceId);
    await this.audit.logAction(workspaceId, userId, 'DELETE', 'CATEGORY', categoryId);
  }

  /**
   * Idempotent seed: creates any missing DEFAULT_CATEGORIES for the workspace.
   * Existing categories (matched by name) are left untouched.
   */
  async seedWorkspaceCategories(workspaceId: string): Promise<void> {
    const parentMap = new Map<string, string>();
    const existing = await this.repository.findCategoriesByWorkspaceId(workspaceId);
    for (const cat of existing) {
      parentMap.set(cat.name, cat.id);
    }

    const rootCategories = DEFAULT_CATEGORIES.filter((c) => !c.parentName);
    for (const cat of rootCategories) {
      if (parentMap.has(cat.name)) continue;
      const created = await this.repository.createCategory(workspaceId, {
        name: cat.name,
        icon: cat.icon,
        color: cat.color,
        isSystem: true,
      });
      parentMap.set(cat.name, created.id);
    }

    const childCategories = DEFAULT_CATEGORIES.filter((c) => c.parentName);
    for (const cat of childCategories) {
      if (parentMap.has(cat.name)) continue;
      const parentName = cat.parentName;
      if (!parentName) continue;
      const parentId = parentMap.get(parentName);
      if (!parentId) continue;
      const created = await this.repository.createCategory(workspaceId, {
        name: cat.name,
        icon: cat.icon,
        color: cat.color,
        parentId,
        isSystem: true,
      });
      parentMap.set(cat.name, created.id);
    }
  }

  // ==================== Accounts ====================

  async getAccounts(workspaceId: string): Promise<Account[]> {
    return this.repository.findAccountsByWorkspaceId(workspaceId);
  }

  async getAccount(accountId: string, workspaceId: string): Promise<Account> {
    const account = await this.repository.findAccountById(accountId, workspaceId);
    if (!account) {
      throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
    }
    return account;
  }

  async createAccount(workspaceId: string, userId: string, input: CreateAccountInput): Promise<Account> {
    const account = await this.repository.createAccount(workspaceId, {
      name: input.name,
      type: input.type,
      currency: input.currency ?? 'USD',
      balance: input.balance ?? '0',
      institution: input.institution ?? null,
      lastFourDigits: input.lastFourDigits ?? null,
      isActive: input.isActive ?? true,
    });

    await this.audit.logAction(workspaceId, userId, 'CREATE', 'ACCOUNT', account.id);
    return account;
  }

  async updateAccount(accountId: string, workspaceId: string, userId: string, input: UpdateAccountInput): Promise<Account> {
    const existing = await this.repository.findAccountById(accountId, workspaceId);
    if (!existing) {
      throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
    }

    const account = await this.repository.updateAccount(accountId, workspaceId, {
      ...(input.name && { name: input.name }),
      ...(input.type && { type: input.type }),
      ...(input.currency && { currency: input.currency }),
      ...(input.balance && { balance: input.balance }),
      ...(input.institution !== undefined && { institution: input.institution }),
      ...(input.lastFourDigits !== undefined && { lastFourDigits: input.lastFourDigits }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    });

    if (!account) {
      throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
    }

    await this.audit.logAction(workspaceId, userId, 'UPDATE', 'ACCOUNT', account.id);
    return account;
  }

  async deleteAccount(accountId: string, workspaceId: string, userId: string): Promise<void> {
    const account = await this.repository.findAccountById(accountId, workspaceId);
    if (!account) {
      throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
    }

    const transactions = await this.repository.findTransactionsByAccountId(accountId, workspaceId);
    if (transactions.length > 0) {
      throw errors.badRequest('Cannot delete account with transactions', 'ACCOUNT_IN_USE');
    }

    await this.repository.deleteAccount(accountId, workspaceId);
    await this.audit.logAction(workspaceId, userId, 'DELETE', 'ACCOUNT', accountId);
  }

  // ==================== Transactions ====================

  async getTransactions(workspaceId: string, query: GetTransactionsQuery): Promise<{ transactions: Transaction[]; total: number }> {
    return this.repository.findTransactionsByWorkspaceId(workspaceId, query);
  }

  async getTransaction(transactionId: string, workspaceId: string): Promise<Transaction> {
    const transaction = await this.repository.findTransactionById(transactionId, workspaceId);
    if (!transaction) {
      throw errors.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
    }
    return transaction;
  }

  async createTransaction(workspaceId: string, userId: string, input: CreateTransactionInput): Promise<Transaction> {
    if (input.accountId) {
      const account = await this.repository.findAccountById(input.accountId, workspaceId);
      if (!account) {
        throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
      }
    }

    if (input.categoryId) {
      const category = await this.repository.findCategoryById(input.categoryId, workspaceId);
      if (!category) {
        throw errors.notFound('Category not found', 'CATEGORY_NOT_FOUND');
      }
    }

    const transaction = await this.repository.createTransaction(workspaceId, {
      accountId: input.accountId ?? null,
      categoryId: input.categoryId ?? null,
      amount: input.amount,
      currency: input.currency ?? 'USD',
      type: input.type,
      description: input.description,
      merchant: input.merchant ?? null,
      date: input.date,
      notes: input.notes ?? null,
      tags: input.tags ?? null,
      receiptUrl: input.receiptUrl ?? null,
      isPending: input.isPending ?? false,
      isRecurring: input.isRecurring ?? false,
    });

    // Senior Logic: Update balance only for completed transactions
    if (transaction.accountId && !transaction.isPending) {
      await this.applyBalanceImpact(transaction.accountId, workspaceId, transaction.amount, transaction.type);
    }

    await this.audit.logAction(workspaceId, userId, 'CREATE', 'TRANSACTION', transaction.id, {
      amount: transaction.amount,
      type: transaction.type
    });

    return transaction;
  }

  async updateTransaction(transactionId: string, workspaceId: string, userId: string, input: UpdateTransactionInput): Promise<Transaction> {
    const existing = await this.repository.findTransactionById(transactionId, workspaceId);
    if (!existing) {
      throw errors.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
    }

    // Senior Logic: Undo old balance effect if it wasn't pending
    if (existing.accountId && !existing.isPending) {
      await this.undoBalanceImpact(existing.accountId, workspaceId, existing.amount, existing.type);
    }

    const updated = await this.repository.updateTransaction(transactionId, workspaceId, {
      ...(input.accountId !== undefined && { accountId: input.accountId }),
      ...(input.categoryId !== undefined && { categoryId: input.categoryId }),
      ...(input.amount && { amount: input.amount }),
      ...(input.currency && { currency: input.currency }),
      ...(input.type && { type: input.type }),
      ...(input.description && { description: input.description }),
      ...(input.merchant !== undefined && { merchant: input.merchant }),
      ...(input.date && { date: input.date }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.tags !== undefined && { tags: input.tags }),
      ...(input.receiptUrl !== undefined && { receiptUrl: input.receiptUrl }),
      ...(input.isPending !== undefined && { isPending: input.isPending }),
      ...(input.isRecurring !== undefined && { isRecurring: input.isRecurring }),
    });

    if (!updated) {
      throw errors.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
    }

    // Senior Logic: Apply new balance effect if not pending
    if (updated.accountId && !updated.isPending) {
      await this.applyBalanceImpact(updated.accountId, workspaceId, updated.amount, updated.type);
    }

    await this.audit.logAction(workspaceId, userId, 'UPDATE', 'TRANSACTION', updated.id);
    return updated;
  }

  async deleteTransaction(transactionId: string, workspaceId: string, userId: string): Promise<void> {
    const transaction = await this.repository.findTransactionById(transactionId, workspaceId);
    if (!transaction) {
      throw errors.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
    }

    // If transaction wasn't pending, reverse its effect before deleting
    if (transaction.accountId && !transaction.isPending) {
      await this.undoBalanceImpact(transaction.accountId, workspaceId, transaction.amount, transaction.type);
    }

    await this.repository.deleteTransaction(transactionId, workspaceId);
    await this.audit.logAction(workspaceId, userId, 'DELETE', 'TRANSACTION', transactionId);
  }

  // ==================== Import / Bulk ====================

  async importCsv(
    workspaceId: string,
    userId: string,
    input: {
      csv: string;
      accountId?: string;
      currency?: string;
      skipIfUnchanged?: boolean;
      categoryMappings?: Record<string, string>;
    }
  ): Promise<{
    imported: number;
    failed: number;
    skipped: boolean;
    contentHash: string;
    errors: { row: number; message: string }[];
    unmapped: Array<{
      row: number;
      categoryName: string;
      date: string;
      amount: string;
      type: 'income' | 'expense';
      description: string;
      merchant?: string;
      currency?: string;
      notes?: string;
      accountId?: string;
    }>;
    transactionIds: string[];
  }> {
    const contentHash = crypto.createHash('sha256').update(input.csv).digest('hex');
    const skipIfUnchanged = input.skipIfUnchanged !== false;

    if (skipIfUnchanged) {
      const existing = await db
        .select()
        .from(workspaceSyncHashes)
        .where(eq(workspaceSyncHashes.workspaceId, workspaceId))
        .limit(1);
      if (existing[0]?.syncHash === `import:${contentHash}`) {
        return {
          imported: 0,
          failed: 0,
          skipped: true,
          contentHash,
          errors: [],
          unmapped: [],
          transactionIds: [],
        };
      }
    }

    if (input.accountId) {
      const account = await this.repository.findAccountById(input.accountId, workspaceId);
      if (!account) {
        throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
      }
    }

    const parsed = parseTransactionCsv(input.csv);
    const categories = await this.repository.findCategoriesByWorkspaceId(workspaceId);
    const categoryByName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]));
    const categoryById = new Map(categories.map((c) => [c.id, c.id]));

    const resolveCategoryId = (rawName: string | undefined): string | undefined => {
      if (!rawName) return undefined;
      const direct = categoryByName.get(rawName.toLowerCase());
      if (direct) return direct;

      const mapped =
        input.categoryMappings?.[rawName] ??
        input.categoryMappings?.[rawName.toLowerCase()];
      if (!mapped) return undefined;

      if (categoryById.has(mapped)) return mapped;
      return categoryByName.get(mapped.toLowerCase());
    };

    const rowErrors = [...parsed.errors];
    const unmapped: Array<{
      row: number;
      categoryName: string;
      date: string;
      amount: string;
      type: 'income' | 'expense';
      description: string;
      merchant?: string;
      currency?: string;
      notes?: string;
      accountId?: string;
    }> = [];
    const transactionIds: string[] = [];

    for (const row of parsed.rows) {
      try {
        const categoryId = resolveCategoryId(row.categoryName);
        if (row.categoryName && !categoryId) {
          unmapped.push({
            row: row.rowNumber,
            categoryName: row.categoryName,
            date: row.date,
            amount: row.amount,
            type: row.type,
            description: row.description,
            merchant: row.merchant,
            currency: row.currency,
            notes: row.notes,
            accountId: row.accountId || input.accountId,
          });
          continue;
        }

        const accountId = row.accountId || input.accountId;
        const created = await this.createTransaction(workspaceId, userId, {
          accountId,
          categoryId,
          amount: row.amount,
          currency: row.currency || input.currency || 'USD',
          type: row.type,
          description: row.description,
          merchant: row.merchant,
          date: row.date,
          notes: row.notes,
        });
        transactionIds.push(created.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        rowErrors.push({ row: row.rowNumber, message });
      }
    }

    // Only stamp idempotency hash when nothing is left for the user to map
    if (transactionIds.length > 0 && unmapped.length === 0) {
      await db
        .insert(workspaceSyncHashes)
        .values({
          workspaceId,
          syncHash: `import:${contentHash}`,
          lastTransactionCount: transactionIds.length,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: workspaceSyncHashes.workspaceId,
          set: {
            syncHash: `import:${contentHash}`,
            lastTransactionCount: transactionIds.length,
            updatedAt: new Date(),
          },
        });
    }

    return {
      imported: transactionIds.length,
      failed: rowErrors.length + unmapped.length,
      skipped: false,
      contentHash,
      errors: rowErrors,
      unmapped,
      transactionIds,
    };
  }

  async bulkCreateTransactions(
    workspaceId: string,
    userId: string,
    items: CreateTransactionInput[],
    options: { skipDuplicates?: boolean } = {}
  ): Promise<{
    created: Transaction[];
    errors: { index: number; message: string }[];
    duplicates: { index: number; duplicateOfId: string; kind: 'exact' | 'possible' }[];
  }> {
    const created: Transaction[] = [];
    const errors: { index: number; message: string }[] = [];
    const duplicates: { index: number; duplicateOfId: string; kind: 'exact' | 'possible' }[] = [];

    // Only exact duplicates are skipped; "possible" ones are still created.
    const matches = options.skipDuplicates
      ? await findDuplicates(
          workspaceId,
          items.map((t) => ({ date: t.date, amount: t.amount, type: t.type, description: t.description, merchantKey: t.merchant ? merchantKeyOf(t.merchant) : null }))
        )
      : [];

    for (let i = 0; i < items.length; i++) {
      const dup = matches[i];
      if (dup && dup.kind === 'exact') {
        duplicates.push({ index: i, duplicateOfId: dup.transactionId, kind: dup.kind });
        continue;
      }
      try {
        const tx = await this.createTransaction(workspaceId, userId, items[i]);
        created.push(tx);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ index: i, message });
      }
    }

    if (created.length > 0) {
      await invalidateWorkspaceSyncHash(workspaceId);
    }

    return { created, errors, duplicates };
  }

  // ==================== Summary/Analytics ====================

  async getTransactionSummary(workspaceId: string, startDate: string, endDate: string): Promise<{ totalIncome: string; totalExpense: string; netAmount: string; transactionCount: number }> {
    return this.repository.getTransactionSummary(workspaceId, startDate, endDate);
  }

  async getCategorySummary(workspaceId: string, startDate: string, endDate: string): Promise<{ categoryId: string; categoryName: string; totalAmount: string; transactionCount: number }[]> {
    return this.repository.getCategorySummary(workspaceId, startDate, endDate);
  }

  // ==================== Private Helpers ====================

  private async applyBalanceImpact(
    accountId: string,
    workspaceId: string,
    amount: string,
    type: 'income' | 'expense'
  ): Promise<void> {
    const operation = type === 'income' ? 'add' : 'subtract';
    await this.repository.updateAccountBalance(accountId, workspaceId, amount, operation);
  }

  private async undoBalanceImpact(
    accountId: string,
    workspaceId: string,
    amount: string,
    type: 'income' | 'expense'
  ): Promise<void> {
    const operation = type === 'income' ? 'subtract' : 'add';
    await this.repository.updateAccountBalance(accountId, workspaceId, amount, operation);
  }

  private buildCategoryTree(categories: Category[]): (Category & { children: Category[] })[] {
    const categoryMap = new Map<string, Category & { children: Category[] }>();
    const rootCategories: (Category & { children: Category[] })[] = [];

    categories.forEach((cat) => {
      categoryMap.set(cat.id, { ...cat, children: [] });
    });

    categories.forEach((cat) => {
      const category = categoryMap.get(cat.id);
      if (category) {
        if (cat.parentId) {
          const parent = categoryMap.get(cat.parentId);
          if (parent) {
            parent.children.push(category);
          } else {
            rootCategories.push(category);
          }
        } else {
          rootCategories.push(category);
        }
      }
    });

    return rootCategories;
  }
}
