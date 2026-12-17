import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../app.js';
import { Express } from 'express';
import { db, closeDbConnection } from '../../../db/connection.js';
import { users } from '../../../db/schema/core.js';
import { categories, accounts, transactions } from '../../../db/schema/transactions.js';
import { eq } from 'drizzle-orm';

describe('Transactions Module (E2E)', () => {
  let app: Express;
  let authToken: string;
  let userId: string;

  beforeAll(async () => {
    app = createApp();

    // Create test user and get auth token
    const email = `transactions_test_${Date.now()}@example.com`;
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'TestPass123!',
        firstName: 'Transactions',
        lastName: 'Test',
      });

    authToken = res.body.tokens.accessToken;
    userId = res.body.user.id;

    // Get default workspace
    await request(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${authToken}`);
  });

  afterAll(async () => {
    // Cleanup: Delete test user (cascades to workspace, categories, accounts, transactions)
    if (userId) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await closeDbConnection();
  });

  // ==================== Categories ====================

  describe('Categories', () => {
    let categoryId: string;
    let childCategoryId: string;

    it('should create a category', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Test Category',
          type: 'expense',
          icon: 'shopping',
        })
        .expect(201);

      expect(res.body.category).toBeDefined();
      expect(res.body.category.name).toBe('Test Category');
      expect(res.body.category.type).toBe('expense');
      expect(res.body.category.parentId).toBeNull();

      categoryId = res.body.category.id;
    });

    it('should create a child category', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Child Category',
          type: 'expense',
          parentId: categoryId,
          icon: 'food',
        })
        .expect(201);

      expect(res.body.category.parentId).toBe(categoryId);
      childCategoryId = res.body.category.id;
    });

    it('should reject category with missing name', async () => {
      await request(app)
        .post('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          type: 'expense',
        })
        .expect(400);
    });

    it('should reject category with invalid type', async () => {
      await request(app)
        .post('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Invalid Type Category',
          type: 'invalid',
        })
        .expect(400);
    });

    it('should get all categories for workspace', async () => {
      const res = await request(app)
        .get('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.categories).toBeDefined();
      expect(Array.isArray(res.body.categories)).toBe(true);
      expect(res.body.categories.length).toBeGreaterThanOrEqual(2);
    });

    it('should get categories as tree structure', async () => {
      const res = await request(app)
        .get('/api/v1/transactions/categories/tree')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.categories).toBeDefined();
      expect(Array.isArray(res.body.categories)).toBe(true);
    });

    it('should update a category', async () => {
      const res = await request(app)
        .put(`/api/v1/transactions/categories/${categoryId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Updated Category',
          icon: 'updated-icon',
        })
        .expect(200);

      expect(res.body.category.name).toBe('Updated Category');
    });

    it('should delete categories', async () => {
      // Delete child first
      await request(app)
        .delete(`/api/v1/transactions/categories/${childCategoryId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Delete parent
      await request(app)
        .delete(`/api/v1/transactions/categories/${categoryId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);
    });
  });

  // ==================== Accounts ====================

  describe('Accounts', () => {
    let accountId: string;

    it('should create an account', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Test Bank Account',
          type: 'bank',
          balance: 10000,
          currency: 'USD',
        })
        .expect(201);

      expect(res.body.account).toBeDefined();
      expect(res.body.account.name).toBe('Test Bank Account');
      expect(res.body.account.type).toBe('bank');
      expect(res.body.account.balance).toBe(10000);

      accountId = res.body.account.id;
    });

    it('should create account with zero balance', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Zero Balance Account',
          type: 'cash',
          currency: 'USD',
        })
        .expect(201);

      expect(res.body.account.balance).toBe(0);

      // Cleanup
      await db.delete(accounts).where(eq(accounts.id, res.body.account.id));
    });

    it('should reject account with missing name', async () => {
      await request(app)
        .post('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          type: 'bank',
        })
        .expect(400);
    });

    it('should reject account with invalid type', async () => {
      await request(app)
        .post('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Invalid Type',
          type: 'invalid',
        })
        .expect(400);
    });

    it('should reject account with negative balance', async () => {
      await request(app)
        .post('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Negative Balance',
          type: 'bank',
          balance: -100,
        })
        .expect(400);
    });

    it('should get all accounts for workspace', async () => {
      const res = await request(app)
        .get('/api/v1/transactions/accounts')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.accounts).toBeDefined();
      expect(Array.isArray(res.body.accounts)).toBe(true);
    });

    it('should update an account', async () => {
      const res = await request(app)
        .put(`/api/v1/transactions/accounts/${accountId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Updated Bank Account',
          balance: 15000,
        })
        .expect(200);

      expect(res.body.account.name).toBe('Updated Bank Account');
      expect(res.body.account.balance).toBe(15000);
    });

    it('should delete an account', async () => {
      await request(app)
        .delete(`/api/v1/transactions/accounts/${accountId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Verify deletion
      const deletedAccount = await db
        .select()
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .limit(1);
      expect(deletedAccount.length).toBe(0);
    });
  });

  // ==================== Transactions ====================

  let transactionCategoryId: string;
  let transactionAccountId: string;
  let transactionId: string;

  beforeAll(async () => {
    // Create category for transactions
    const catRes = await request(app)
      .post('/api/v1/transactions/categories')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        name: 'Transaction Test Category',
        type: 'expense',
        icon: 'test',
      });
    transactionCategoryId = catRes.body.category.id;

    // Create account for transactions
    const accRes = await request(app)
      .post('/api/v1/transactions/accounts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        name: 'Transaction Test Account',
        type: 'bank',
        balance: 50000,
        currency: 'USD',
      });
    transactionAccountId = accRes.body.account.id;
  });

  describe('Transactions', () => {
    it('should create a transaction', async () => {
      const res = await request(app)
        .post('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          accountId: transactionAccountId,
          categoryId: transactionCategoryId,
          amount: 5000,
          type: 'expense',
          description: 'Test transaction',
          date: new Date().toISOString(),
        })
        .expect(201);

      expect(res.body.transaction).toBeDefined();
      expect(res.body.transaction.amount).toBe(5000);
      expect(res.body.transaction.accountId).toBe(transactionAccountId);
      expect(res.body.transaction.categoryId).toBe(transactionCategoryId);

      transactionId = res.body.transaction.id;
    });

    it('should update account balance after transaction', async () => {
      const accountRes = await request(app)
        .get(`/api/v1/transactions/accounts/${transactionAccountId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Balance should be reduced by transaction amount
      expect(accountRes.body.account.balance).toBe(45000);
    });

    it('should create an income transaction', async () => {
      // Create income category
      const incomeCatRes = await request(app)
        .post('/api/v1/transactions/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Income Category',
          type: 'income',
          icon: 'salary',
        });

      const res = await request(app)
        .post('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          accountId: transactionAccountId,
          categoryId: incomeCatRes.body.category.id,
          amount: 10000,
          type: 'income',
          description: 'Salary',
          date: new Date().toISOString(),
        })
        .expect(201);

      expect(res.body.transaction.type).toBe('income');

      // Cleanup income transaction and category
      await db.delete(transactions).where(eq(transactions.id, res.body.transaction.id));
      await db.delete(categories).where(eq(categories.id, incomeCatRes.body.category.id));
    });

    it('should reject transaction with missing amount', async () => {
      await request(app)
        .post('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          accountId: transactionAccountId,
          categoryId: transactionCategoryId,
          type: 'expense',
        })
        .expect(400);
    });

    it('should reject transaction with negative amount', async () => {
      await request(app)
        .post('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          accountId: transactionAccountId,
          categoryId: transactionCategoryId,
          amount: -100,
          type: 'expense',
        })
        .expect(400);
    });

    it('should get all transactions for workspace', async () => {
      const res = await request(app)
        .get('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.transactions).toBeDefined();
      expect(Array.isArray(res.body.transactions)).toBe(true);
    });

    it('should filter transactions by type', async () => {
      const res = await request(app)
        .get('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ type: 'expense' })
        .expect(200);

      expect(res.body.transactions).toBeDefined();
      res.body.transactions.forEach((t: { type: string }) => {
        expect(t.type).toBe('expense');
      });
    });

    it('should paginate transactions', async () => {
      const res = await request(app)
        .get('/api/v1/transactions')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ page: 1, limit: 10 })
        .expect(200);

      expect(res.body.transactions).toBeDefined();
      expect(res.body.pagination).toBeDefined();
      expect(res.body.pagination.page).toBe(1);
      expect(res.body.pagination.limit).toBe(10);
    });

    it('should update a transaction', async () => {
      const res = await request(app)
        .put(`/api/v1/transactions/${transactionId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          amount: 7500,
          description: 'Updated transaction',
        })
        .expect(200);

      expect(res.body.transaction.amount).toBe(7500);
      expect(res.body.transaction.description).toBe('Updated transaction');
    });

    it('should delete a transaction', async () => {
      await request(app)
        .delete(`/api/v1/transactions/${transactionId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Verify deletion
      const deletedTransaction = await db
        .select()
        .from(transactions)
        .where(eq(transactions.id, transactionId))
        .limit(1);
      expect(deletedTransaction.length).toBe(0);
    });

    afterAll(async () => {
      // Cleanup
      if (transactionCategoryId) {
        await db.delete(categories).where(eq(categories.id, transactionCategoryId));
      }
      if (transactionAccountId) {
        await db.delete(accounts).where(eq(accounts.id, transactionAccountId));
      }
    });
  });

  // ==================== Summary/Analytics ====================

  let summaryCategoryId: string;
  let summaryAccountId: string;

  beforeAll(async () => {
    // Create test data for summary
    const catRes = await request(app)
      .post('/api/v1/transactions/categories')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        name: 'Summary Test Category',
        type: 'expense',
      });
    summaryCategoryId = catRes.body.category.id;

    const accRes = await request(app)
      .post('/api/v1/transactions/accounts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        name: 'Summary Test Account',
        type: 'bank',
        balance: 100000,
      });
    summaryAccountId = accRes.body.account.id;

    // Create some transactions
    const today = new Date().toISOString();
    const yesterday = new Date(Date.now() - 86400000).toISOString();

    await request(app)
      .post('/api/v1/transactions')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        accountId: summaryAccountId,
        categoryId: summaryCategoryId,
        amount: 1000,
        type: 'expense',
        date: today,
      });

    await request(app)
      .post('/api/v1/transactions')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        accountId: summaryAccountId,
        categoryId: summaryCategoryId,
        amount: 2000,
        type: 'expense',
        date: yesterday,
      });

    await request(app)
      .post('/api/v1/transactions')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        accountId: summaryAccountId,
        categoryId: summaryCategoryId,
        amount: 5000,
        type: 'income',
        date: today,
      });
  });

  describe('Summary', () => {
    it('should get transaction summary', async () => {
      const startDate = new Date(Date.now() - 86400000 * 7).toISOString();
      const endDate = new Date().toISOString();

      const res = await request(app)
        .get('/api/v1/transactions/summary')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ startDate, endDate })
        .expect(200);

      expect(res.body.summary).toBeDefined();
      expect(res.body.summary.totalIncome).toBeDefined();
      expect(res.body.summary.totalExpense ?? res.body.summary.totalExpenses).toBeDefined();
      expect(res.body.summary.netAmount).toBeDefined();
    });

    it('should reject summary without date range', async () => {
      await request(app)
        .get('/api/v1/transactions/summary')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(400);
    });

    it('should get category summary', async () => {
      const startDate = new Date(Date.now() - 86400000 * 7).toISOString();
      const endDate = new Date().toISOString();

      const res = await request(app)
        .get('/api/v1/transactions/summary/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ startDate, endDate })
        .expect(200);

      expect(res.body.summary).toBeDefined();
      expect(Array.isArray(res.body.summary)).toBe(true);
    });

    it('should reject category summary without date range', async () => {
      await request(app)
        .get('/api/v1/transactions/summary/categories')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(400);
    });
  });

  afterAll(async () => {
    // Cleanup summary test data
    if (summaryCategoryId) {
      await db.delete(categories).where(eq(categories.id, summaryCategoryId));
    }
    if (summaryAccountId) {
      await db.delete(accounts).where(eq(accounts.id, summaryAccountId));
    }
  });
});
