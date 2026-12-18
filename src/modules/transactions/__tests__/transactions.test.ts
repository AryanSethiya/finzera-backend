/**
 * Transactions module E2E against the current API:
 * account types checking/savings/..., amounts and balances as decimal strings,
 * dates as YYYY-MM-DD, soft deletes, PATCH for transaction updates.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../../app.js';
import { db, closeDbConnection } from '../../../db/connection.js';
import { accounts, transactions } from '../../../db/schema/transactions.js';
import { eq } from 'drizzle-orm';
import { registerTestUser, cleanupUser, type TestUser } from '../../../test/helpers.js';

const today = (offsetDays = 0): string => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
};

describe('Transactions Module (E2E)', () => {
  let app: Express;
  let user: TestUser;
  const auth = (): { Authorization: string } => ({ Authorization: `Bearer ${user.accessToken}` });

  beforeAll(async () => {
    app = createApp();
    user = await registerTestUser(app, 'transactions_e2e');
  });

  afterAll(async () => {
    if (user?.userId) await cleanupUser(user.userId);
    await closeDbConnection();
  });

  // ==================== Categories ====================

  describe('Categories', () => {
    let categoryId: string;
    let childCategoryId: string;

    it('creates a category', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/categories')
        .set(auth())
        .send({ name: 'E2E Category', icon: 'shopping' })
        .expect(201);

      expect(res.body.category.name).toBe('E2E Category');
      expect(res.body.category.parentId).toBeNull();
      expect(res.body.category.workspaceId).toBe(user.workspaceId);
      categoryId = res.body.category.id;
    });

    it('creates a child category', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/categories')
        .set(auth())
        .send({ name: 'E2E Child', parentId: categoryId, icon: 'food' })
        .expect(201);

      expect(res.body.category.parentId).toBe(categoryId);
      childCategoryId = res.body.category.id;
    });

    it('rejects a category with no name', async () => {
      await request(app).post('/api/v1/transactions/categories').set(auth()).send({ icon: 'x' }).expect(400);
    });

    it('rejects a category with a bad color', async () => {
      await request(app)
        .post('/api/v1/transactions/categories')
        .set(auth())
        .send({ name: 'Bad Color', color: 'red' })
        .expect(400);
    });

    it('lists categories for the workspace', async () => {
      const res = await request(app).get('/api/v1/transactions/categories').set(auth()).expect(200);
      const ids = res.body.categories.map((c: { id: string }) => c.id);
      expect(ids).toEqual(expect.arrayContaining([categoryId, childCategoryId]));
    });

    it('returns categories as a tree', async () => {
      const res = await request(app).get('/api/v1/transactions/categories/tree').set(auth()).expect(200);
      expect(Array.isArray(res.body.categories)).toBe(true);
    });

    it('updates a category', async () => {
      const res = await request(app)
        .put(`/api/v1/transactions/categories/${categoryId}`)
        .set(auth())
        .send({ name: 'E2E Category Updated', icon: 'updated-icon' })
        .expect(200);
      expect(res.body.category.name).toBe('E2E Category Updated');
    });

    it('deletes categories', async () => {
      await request(app).delete(`/api/v1/transactions/categories/${childCategoryId}`).set(auth()).expect(200);
      await request(app).delete(`/api/v1/transactions/categories/${categoryId}`).set(auth()).expect(200);
      await request(app).get(`/api/v1/transactions/categories/${categoryId}`).set(auth()).expect(404);
    });
  });

  // ==================== Accounts ====================

  describe('Accounts', () => {
    let accountId: string;

    it('creates an account', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'E2E Checking', type: 'checking', balance: '10000', currency: 'USD' })
        .expect(201);

      expect(res.body.account.name).toBe('E2E Checking');
      expect(res.body.account.type).toBe('checking');
      expect(Number(res.body.account.balance)).toBe(10000);
      accountId = res.body.account.id;
    });

    it('defaults balance to zero', async () => {
      const res = await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'E2E Cash', type: 'cash', currency: 'USD' })
        .expect(201);
      expect(Number(res.body.account.balance)).toBe(0);
    });

    it('rejects an account with no name', async () => {
      await request(app).post('/api/v1/transactions/accounts').set(auth()).send({ type: 'checking' }).expect(400);
    });

    it('rejects an invalid account type', async () => {
      await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'Bad Type', type: 'bank' })
        .expect(400);
    });

    it('rejects a negative balance', async () => {
      await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'Negative', type: 'checking', balance: '-100' })
        .expect(400);
    });

    it('lists accounts for the workspace', async () => {
      const res = await request(app).get('/api/v1/transactions/accounts').set(auth()).expect(200);
      expect(res.body.accounts.map((a: { id: string }) => a.id)).toContain(accountId);
    });

    it('updates an account', async () => {
      const res = await request(app)
        .put(`/api/v1/transactions/accounts/${accountId}`)
        .set(auth())
        .send({ name: 'E2E Checking Updated', balance: '15000' })
        .expect(200);
      expect(res.body.account.name).toBe('E2E Checking Updated');
      expect(Number(res.body.account.balance)).toBe(15000);
    });

    it('soft-deletes an account', async () => {
      await request(app).delete(`/api/v1/transactions/accounts/${accountId}`).set(auth()).expect(200);
      await request(app).get(`/api/v1/transactions/accounts/${accountId}`).set(auth()).expect(404);
      const [row] = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
      expect(row.deletedAt).not.toBeNull();
    });
  });

  // ==================== Transactions ====================

  describe('Transactions', () => {
    let categoryId: string;
    let accountId: string;
    let transactionId: string;

    beforeAll(async () => {
      const cat = await request(app)
        .post('/api/v1/transactions/categories')
        .set(auth())
        .send({ name: 'E2E Txn Category', icon: 'test' })
        .expect(201);
      categoryId = cat.body.category.id;

      const acc = await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'E2E Txn Account', type: 'checking', balance: '50000', currency: 'USD' })
        .expect(201);
      accountId = acc.body.account.id;
    });

    it('creates an expense', async () => {
      const res = await request(app)
        .post('/api/v1/transactions')
        .set(auth())
        .send({
          accountId,
          categoryId,
          amount: '5000',
          type: 'expense',
          description: 'E2E expense',
          date: today(),
        })
        .expect(201);

      expect(Number(res.body.transaction.amount)).toBe(5000);
      expect(res.body.transaction.accountId).toBe(accountId);
      expect(res.body.transaction.categoryId).toBe(categoryId);
      transactionId = res.body.transaction.id;
    });

    it('reduces the account balance by the expense', async () => {
      const res = await request(app).get(`/api/v1/transactions/accounts/${accountId}`).set(auth()).expect(200);
      expect(Number(res.body.account.balance)).toBe(45000);
    });

    it('creates an income', async () => {
      const res = await request(app)
        .post('/api/v1/transactions')
        .set(auth())
        .send({ accountId, amount: '10000', type: 'income', description: 'Salary', date: today() })
        .expect(201);
      expect(res.body.transaction.type).toBe('income');
    });

    it('rejects a transaction with no amount', async () => {
      await request(app)
        .post('/api/v1/transactions')
        .set(auth())
        .send({ accountId, type: 'expense', description: 'x', date: today() })
        .expect(400);
    });

    it('rejects a negative amount', async () => {
      await request(app)
        .post('/api/v1/transactions')
        .set(auth())
        .send({ accountId, amount: '-100', type: 'expense', description: 'x', date: today() })
        .expect(400);
    });

    it('rejects a date that is not YYYY-MM-DD', async () => {
      await request(app)
        .post('/api/v1/transactions')
        .set(auth())
        .send({ accountId, amount: '1', type: 'expense', description: 'x', date: new Date().toISOString() })
        .expect(400);
    });

    it('lists transactions for the workspace', async () => {
      const res = await request(app).get('/api/v1/transactions').set(auth()).expect(200);
      expect(res.body.transactions.length).toBeGreaterThanOrEqual(2);
      expect(res.body.total).toBeGreaterThanOrEqual(2);
    });

    it('filters by type', async () => {
      const res = await request(app).get('/api/v1/transactions').set(auth()).query({ type: 'expense' }).expect(200);
      expect(res.body.transactions.length).toBeGreaterThan(0);
      for (const t of res.body.transactions) expect(t.type).toBe('expense');
    });

    it('pages with limit and offset', async () => {
      const res = await request(app).get('/api/v1/transactions').set(auth()).query({ limit: 1, offset: 0 }).expect(200);
      expect(res.body.transactions).toHaveLength(1);
    });

    it('updates a transaction', async () => {
      const res = await request(app)
        .patch(`/api/v1/transactions/${transactionId}`)
        .set(auth())
        .send({ amount: '7500', description: 'E2E expense updated' })
        .expect(200);
      expect(Number(res.body.transaction.amount)).toBe(7500);
      expect(res.body.transaction.description).toBe('E2E expense updated');
    });

    it('soft-deletes a transaction', async () => {
      await request(app).delete(`/api/v1/transactions/${transactionId}`).set(auth()).expect(200);
      await request(app).get(`/api/v1/transactions/${transactionId}`).set(auth()).expect(404);
      const [row] = await db.select().from(transactions).where(eq(transactions.id, transactionId)).limit(1);
      expect(row.deletedAt).not.toBeNull();
    });
  });

  // ==================== Summary ====================

  describe('Summary', () => {
    beforeAll(async () => {
      const cat = await request(app)
        .post('/api/v1/transactions/categories')
        .set(auth())
        .send({ name: 'E2E Summary Category' })
        .expect(201);
      const acc = await request(app)
        .post('/api/v1/transactions/accounts')
        .set(auth())
        .send({ name: 'E2E Summary Account', type: 'savings', balance: '100000' })
        .expect(201);
      const base = { accountId: acc.body.account.id, categoryId: cat.body.category.id };

      for (const t of [
        { amount: '1000', type: 'expense', date: today() },
        { amount: '2000', type: 'expense', date: today(-1) },
        { amount: '5000', type: 'income', date: today() },
      ]) {
        await request(app)
          .post('/api/v1/transactions')
          .set(auth())
          .send({ ...base, ...t, description: `E2E summary ${t.type}` })
          .expect(201);
      }
    });

    it('returns income, expense and net for a date range', async () => {
      const res = await request(app)
        .get('/api/v1/transactions/summary')
        .set(auth())
        .query({ startDate: today(-7), endDate: today() })
        .expect(200);

      expect(Number(res.body.summary.totalIncome)).toBeGreaterThanOrEqual(5000);
      expect(Number(res.body.summary.totalExpense)).toBeGreaterThanOrEqual(3000);
      expect(res.body.summary.netAmount).toBeDefined();
    });

    it('requires a date range', async () => {
      await request(app).get('/api/v1/transactions/summary').set(auth()).expect(400);
    });

    it('returns a per-category summary', async () => {
      const res = await request(app)
        .get('/api/v1/transactions/summary/categories')
        .set(auth())
        .query({ startDate: today(-7), endDate: today() })
        .expect(200);
      expect(Array.isArray(res.body.summary)).toBe(true);
      expect(res.body.summary.some((s: { categoryName: string }) => s.categoryName === 'E2E Summary Category')).toBe(true);
    });

    it('per-category summary requires a date range', async () => {
      await request(app).get('/api/v1/transactions/summary/categories').set(auth()).expect(400);
    });
  });
});
