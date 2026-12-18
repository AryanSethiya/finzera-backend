import { eq, and, asc, desc, SQL, sql, isNull } from 'drizzle-orm';
import { Database } from '../../db/connection.js';
import { transactions, accounts, categories, NewTransaction, NewAccount, NewCategory } from '../../db/schema/transactions.js';
import type { Transaction, Account, Category } from '../../db/schema/transactions.js';
import type { GetTransactionsQuery } from './transactions.types.js';

export class TransactionsRepository {
  constructor(private db: Database) {}

  // ==================== Categories ====================

  async findCategoryById(id: string, workspaceId: string): Promise<Category | null> {
    const [category] = await this.db
      .select()
      .from(categories)
      .where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId), isNull(categories.deletedAt)))
      .limit(1);

    return category ?? null;
  }

  async findCategoryByName(name: string, workspaceId: string): Promise<Category | null> {
    const [category] = await this.db
      .select()
      .from(categories)
      .where(and(eq(categories.name, name), eq(categories.workspaceId, workspaceId), isNull(categories.deletedAt)))
      .limit(1);

    return category ?? null;
  }

  async findCategoriesByWorkspaceId(workspaceId: string): Promise<Category[]> {
    return this.db
      .select()
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), isNull(categories.deletedAt)))
      .orderBy(asc(categories.name));
  }

  async findCategoriesByParentId(parentId: string | null, workspaceId: string): Promise<Category[]> {
    const conditions: SQL[] = [eq(categories.workspaceId, workspaceId), isNull(categories.deletedAt)];
    if (parentId === null) {
      conditions.push(isNull(categories.parentId));
    } else {
      conditions.push(eq(categories.parentId, parentId));
    }
    return this.db
      .select()
      .from(categories)
      .where(and(...conditions))
      .orderBy(asc(categories.name));
  }

  async createCategory(workspaceId: string, data: Omit<NewCategory, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>): Promise<Category> {
    const [category] = await this.db
      .insert(categories)
      .values({ ...data, workspaceId })
      .returning();

    return category;
  }

  async updateCategory(id: string, workspaceId: string, updates: Partial<NewCategory>): Promise<Category | null> {
    const [category] = await this.db
      .update(categories)
      .set({ ...updates, updatedAt: new Date() })
      .where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId)))
      .returning();

    return category ?? null;
  }

  async deleteCategory(id: string, workspaceId: string): Promise<void> {
    await this.db
      .update(categories)
      .set({ deletedAt: new Date() })
      .where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId)));
  }

  async findSystemCategories(workspaceId: string): Promise<Category[]> {
    return this.db
      .select()
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), eq(categories.isSystem, true)));
  }

  // ==================== Accounts ====================

  async findAccountById(id: string, workspaceId: string): Promise<Account | null> {
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspaceId), isNull(accounts.deletedAt)))
      .limit(1);

    return account ?? null;
  }

  async findAccountsByWorkspaceId(workspaceId: string): Promise<Account[]> {
    return this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), isNull(accounts.deletedAt)))
      .orderBy(asc(accounts.name));
  }

  async createAccount(workspaceId: string, data: Omit<NewAccount, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>): Promise<Account> {
    const [account] = await this.db
      .insert(accounts)
      .values({ ...data, workspaceId })
      .returning();

    return account;
  }

  async updateAccount(id: string, workspaceId: string, updates: Partial<NewAccount>): Promise<Account | null> {
    const [account] = await this.db
      .update(accounts)
      .set({ ...updates, updatedAt: new Date() })
      .where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspaceId)))
      .returning();

    return account ?? null;
  }

  async deleteAccount(id: string, workspaceId: string): Promise<void> {
    await this.db
      .update(accounts)
      .set({ deletedAt: new Date() })
      .where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspaceId)));
  }

  async updateAccountBalance(id: string, workspace_id: string, amount: string, operation: 'add' | 'subtract'): Promise<void> {
    const operator = operation === 'add' ? '+' : '-';
    await this.db
      .update(accounts)
      .set({
        balance: sql`${accounts.balance} ${sql.raw(operator)} ${amount}`,
        updatedAt: new Date(),
      })
      .where(and(eq(accounts.id, id), eq(accounts.workspaceId, workspace_id)));
  }

  async incrementAccountBalance(id: string, workspace_id: string, amount: string): Promise<void> {
    return this.updateAccountBalance(id, workspace_id, amount, 'add');
  }

  async decrementAccountBalance(id: string, workspace_id: string, amount: string): Promise<void> {
    return this.updateAccountBalance(id, workspace_id, amount, 'subtract');
  }

  // ==================== Transactions ====================

  async findTransactionById(id: string, workspaceId: string): Promise<Transaction | null> {
    const [transaction] = await this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)))
      .limit(1);

    return transaction ?? null;
  }

  async findTransactionsByWorkspaceId(
    workspaceId: string,
    query: GetTransactionsQuery
  ): Promise<{ transactions: Transaction[]; total: number }> {
    // Build where conditions
    const conditions: SQL[] = [eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)];

    if (query.accountId) {
      conditions.push(eq(transactions.accountId, query.accountId));
    }

    if (query.categoryId) {
      conditions.push(eq(transactions.categoryId, query.categoryId));
    }

    if (query.type) {
      conditions.push(eq(transactions.type, query.type));
    }

    if (query.startDate) {
      conditions.push(sql`${transactions.date} >= ${query.startDate}`);
    }

    if (query.endDate) {
      conditions.push(sql`${transactions.date} <= ${query.endDate}`);
    }

    if (query.isPending !== undefined) {
      conditions.push(eq(transactions.isPending, query.isPending));
    }

    // Get total count
    const countResult = await this.db
      // count(*) is bigint, which postgres-js returns as a string
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(and(...conditions));

    const total = countResult[0]?.count ?? 0;

    // Get transactions
    const result = await this.db
      .select()
      .from(transactions)
      .where(and(...conditions))
      .orderBy(desc(transactions.date))
      .limit(query.limit ?? 50)
      .offset(query.offset ?? 0);

    return { transactions: result, total };
  }

  async findTransactionsByAccountId(accountId: string, workspaceId: string): Promise<Transaction[]> {
    return this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, accountId), eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)))
      .orderBy(desc(transactions.date));
  }

  async findTransactionsByCategoryId(categoryId: string, workspaceId: string): Promise<Transaction[]> {
    return this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.categoryId, categoryId), eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)))
      .orderBy(desc(transactions.date));
  }

  async createTransaction(
    workspaceId: string,
    data: Omit<NewTransaction, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>
  ): Promise<Transaction> {
    const [transaction] = await this.db
      .insert(transactions)
      .values({ ...data, workspaceId })
      .returning();

    return transaction;
  }

  async updateTransaction(id: string, workspaceId: string, updates: Partial<NewTransaction>): Promise<Transaction | null> {
    const [transaction] = await this.db
      .update(transactions)
      .set({ ...updates, updatedAt: new Date() })
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)))
      .returning();

    return transaction ?? null;
  }

  async deleteTransaction(id: string, workspaceId: string): Promise<void> {
    await this.db
      .update(transactions)
      .set({ deletedAt: new Date() })
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)));
  }

  // ==================== Aggregations ====================

  async getAccountBalance(accountId: string, workspaceId: string): Promise<string> {
    const result = await this.db
      .select({
        totalIncome: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amount} ELSE 0 END), 0)`,
        totalExpense: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amount} ELSE 0 END), 0)`,
      })
      .from(transactions)
      .where(and(eq(transactions.accountId, accountId), eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)));

    const { totalIncome, totalExpense } = result[0];
    const balance = parseFloat(totalIncome) - parseFloat(totalExpense);
    return balance.toFixed(2);
  }

  async getCategorySummary(
    workspaceId: string,
    startDate: string,
    endDate: string
  ): Promise<{ categoryId: string; categoryName: string; totalAmount: string; transactionCount: number }[]> {
    const results = await this.db
      .select({
        categoryId: categories.id,
        categoryName: categories.name,
        totalAmount: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
        transactionCount: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .innerJoin(categories, eq(transactions.categoryId, categories.id))
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          isNull(transactions.deletedAt),
          eq(transactions.type, 'expense'),
          sql`${transactions.date} >= ${startDate}`,
          sql`${transactions.date} <= ${endDate}`
        )
      )
      .groupBy(categories.id, categories.name);

    return results.map((r) => ({
      categoryId: r.categoryId ?? '',
      categoryName: r.categoryName ?? 'Uncategorized',
      totalAmount: r.totalAmount,
      transactionCount: r.transactionCount,
    }));
  }

  async getTransactionSummary(
    workspaceId: string,
    startDate: string,
    endDate: string
  ): Promise<{ totalIncome: string; totalExpense: string; netAmount: string; transactionCount: number }> {
    const [result] = await this.db
      .select({
        totalIncome: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amount} ELSE 0 END), 0)`,
        totalExpense: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amount} ELSE 0 END), 0)`,
        transactionCount: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          isNull(transactions.deletedAt),
          sql`${transactions.date} >= ${startDate}`,
          sql`${transactions.date} <= ${endDate}`
        )
      );

    const totalIncome = parseFloat(result?.totalIncome ?? '0');
    const totalExpense = parseFloat(result?.totalExpense ?? '0');

    return {
      totalIncome: totalIncome.toFixed(2),
      totalExpense: totalExpense.toFixed(2),
      netAmount: (totalIncome - totalExpense).toFixed(2),
      transactionCount: result?.transactionCount ?? 0,
    };
  }
}
