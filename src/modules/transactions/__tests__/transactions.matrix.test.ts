/**
 * Transactions — whitebox + blackbox side by side
 * Covers categories, accounts, transactions, summary, CSV import, bulk
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../../app.js';
import { closeDbConnection } from '../../../db/connection.js';
import {
  createTransactionSchema,
  createAccountSchema,
  importCsvSchema,
} from '../transactions.schema.js';
import { parseTransactionCsv } from '../csv-import.js';
import { TransactionsService } from '../transactions.service.js';
import { cleanupUser, registerTestUser, authHeader } from '../../../test/helpers.js';

describe('Transactions', () => {
  let app: Express;
  const createdUserIds: string[] = [];

  beforeAll(() => {
    app = createApp();
  });

  afterAll(async () => {
    for (const id of createdUserIds) {
      await cleanupUser(id);
    }
    await closeDbConnection();
  });

  describe('Categories', () => {
    describe('Whitebox', () => {
      it('service returns seeded default categories after register', async () => {
        const user = await registerTestUser(app, 'wb_cat');
        createdUserIds.push(user.userId);
        const service = new TransactionsService();
        const cats = await service.getCategories(user.workspaceId);
        expect(cats.length).toBeGreaterThan(0);
      });
    });

    describe('Blackbox', () => {
      it('GET /transactions/categories and /tree return lists', async () => {
        const user = await registerTestUser(app, 'bb_cat');
        createdUserIds.push(user.userId);

        const list = await request(app)
          .get('/api/v1/transactions/categories')
          .set(authHeader(user.accessToken))
          .expect(200);
        expect(Array.isArray(list.body.categories)).toBe(true);

        const tree = await request(app)
          .get('/api/v1/transactions/categories/tree')
          .set(authHeader(user.accessToken))
          .expect(200);
        expect(Array.isArray(tree.body.categories)).toBe(true);
      });
    });
  });

  describe('Accounts', () => {
    describe('Whitebox', () => {
      it('schema rejects invalid account type', () => {
        expect(createAccountSchema.safeParse({
          name: 'X',
          type: 'paypal',
        }).success).toBe(false);
        expect(createAccountSchema.safeParse({
          name: 'Checking',
          type: 'checking',
          balance: '100.00',
        }).success).toBe(true);
      });
    });

    describe('Blackbox', () => {
      it('POST/GET /transactions/accounts round-trips', async () => {
        const user = await registerTestUser(app, 'bb_acc');
        createdUserIds.push(user.userId);

        const created = await request(app)
          .post('/api/v1/transactions/accounts')
          .set(authHeader(user.accessToken))
          .send({ name: 'Cash', type: 'cash', currency: 'USD', balance: '50.00' })
          .expect(201);

        expect(created.body.account.name).toBe('Cash');

        const list = await request(app)
          .get('/api/v1/transactions/accounts')
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(list.body.accounts.some((a: { id: string }) => a.id === created.body.account.id)).toBe(true);
      });
    });
  });

  describe('Create / list transactions', () => {
    describe('Whitebox', () => {
      it('schema requires date YYYY-MM-DD and income|expense', () => {
        expect(createTransactionSchema.safeParse({
          amount: '10.00',
          currency: 'USD',
          type: 'expense',
          description: 'Coffee',
          date: '03-15-2026',
        }).success).toBe(false);

        expect(createTransactionSchema.safeParse({
          amount: '10.00',
          currency: 'USD',
          type: 'expense',
          description: 'Coffee',
          date: '2026-03-15',
        }).success).toBe(true);
      });

      it('service createTransaction persists and returns id', async () => {
        const user = await registerTestUser(app, 'wb_tx');
        createdUserIds.push(user.userId);
        const service = new TransactionsService();
        const tx = await service.createTransaction(user.workspaceId, user.userId, {
          amount: '12.34',
          currency: 'USD',
          type: 'expense',
          description: 'Whitebox spend',
          date: '2026-03-10',
        });
        expect(tx.id).toBeTruthy();
        expect(tx.workspaceId).toBe(user.workspaceId);
      });
    });

    describe('Blackbox', () => {
      it('POST /transactions then GET list includes the row', async () => {
        const user = await registerTestUser(app, 'bb_tx');
        createdUserIds.push(user.userId);

        const created = await request(app)
          .post('/api/v1/transactions')
          .set(authHeader(user.accessToken))
          .send({
            amount: '25.00',
            currency: 'USD',
            type: 'expense',
            description: 'Blackbox lunch',
            date: '2026-03-11',
          })
          .expect(201);

        expect(created.body.transaction.description).toBe('Blackbox lunch');

        const list = await request(app)
          .get('/api/v1/transactions')
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(list.body.transactions.some((t: { id: string }) => t.id === created.body.transaction.id)).toBe(true);
      });
    });
  });

  describe('Summary', () => {
    describe('Whitebox', () => {
      it('service summary returns income/expense aggregates', async () => {
        const user = await registerTestUser(app, 'wb_sum');
        createdUserIds.push(user.userId);
        const service = new TransactionsService();
        await service.createTransaction(user.workspaceId, user.userId, {
          amount: '100.00',
          currency: 'USD',
          type: 'income',
          description: 'Pay',
          date: '2026-03-01',
        });
        await service.createTransaction(user.workspaceId, user.userId, {
          amount: '40.00',
          currency: 'USD',
          type: 'expense',
          description: 'Food',
          date: '2026-03-02',
        });

        const summary = await service.getTransactionSummary(
          user.workspaceId,
          '2026-03-01',
          '2026-03-31'
        );
        expect(summary.totalIncome).toBeDefined();
        expect(summary.totalExpense).toBeDefined();
        expect(summary.netAmount).toBeDefined();
      });
    });

    describe('Blackbox', () => {
      it('GET /transactions/summary is reachable (not captured as :id)', async () => {
        const user = await registerTestUser(app, 'bb_sum');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .get('/api/v1/transactions/summary')
          .query({ startDate: '2026-01-01', endDate: '2026-12-31' })
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(res.body.summary).toBeDefined();
      });

      it('GET /transactions/summary/categories returns array', async () => {
        const user = await registerTestUser(app, 'bb_sum_cat');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .get('/api/v1/transactions/summary/categories')
          .query({ startDate: '2026-01-01', endDate: '2026-12-31' })
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(Array.isArray(res.body.summary)).toBe(true);
      });
    });
  });

  describe('CSV import / bulk', () => {
    describe('Whitebox', () => {
      it('parser accepts valid rows and rejects bad type', () => {
        const ok = parseTransactionCsv(
          'date,amount,type,description\n2026-03-01,10.00,expense,A\n'
        );
        expect(ok.rows).toHaveLength(1);

        const bad = parseTransactionCsv(
          'date,amount,type,description\n2026-03-01,10.00,xfer,A\n'
        );
        expect(bad.errors.length).toBeGreaterThan(0);
      });

      it('importCsvSchema requires csv string', () => {
        expect(importCsvSchema.safeParse({ csv: '' }).success).toBe(false);
        expect(importCsvSchema.safeParse({
          csv: 'date,amount,type,description\n2026-03-01,1.00,expense,X\n',
        }).success).toBe(true);
      });
    });

    describe('Blackbox', () => {
      it('POST /transactions/import creates rows from CSV', async () => {
        const user = await registerTestUser(app, 'bb_import');
        createdUserIds.push(user.userId);

        const csv = [
          'date,amount,type,description,merchant',
          '2026-03-05,15.00,expense,Taxi,Uber',
          '2026-03-06,2000.00,income,Paycheck,',
        ].join('\n');

        const res = await request(app)
          .post('/api/v1/transactions/import')
          .set(authHeader(user.accessToken))
          .send({ csv, skipIfUnchanged: false })
          .expect(201);

        expect(res.body.imported).toBe(2);
        expect(res.body.failed).toBe(0);
        expect(res.body.unmapped).toEqual([]);
      });

      it('POST /transactions/import returns unmapped rows for unknown categories', async () => {
        const user = await registerTestUser(app, 'bb_import_unmap');
        createdUserIds.push(user.userId);

        const csv = [
          'date,amount,type,description,merchant,category',
          '2026-03-05,15.00,expense,Taxi,Uber,Not A Real Category',
          '2026-03-06,9.00,expense,Snack,,Tea & Snacks',
        ].join('\n');

        const res = await request(app)
          .post('/api/v1/transactions/import')
          .set(authHeader(user.accessToken))
          .send({ csv, skipIfUnchanged: false })
          .expect(201);

        expect(res.body.imported).toBe(1);
        expect(res.body.unmapped).toHaveLength(1);
        expect(res.body.unmapped[0].categoryName).toBe('Not A Real Category');

        const cats = await request(app)
          .get('/api/v1/transactions/categories')
          .set(authHeader(user.accessToken))
          .expect(200);
        const fuel = (cats.body.categories as { id: string; name: string }[]).find(
          (c) => c.name === 'Fuel'
        );
        expect(fuel).toBeTruthy();

        const mapped = await request(app)
          .post('/api/v1/transactions/import')
          .set(authHeader(user.accessToken))
          .send({
            csv,
            skipIfUnchanged: false,
            categoryMappings: { 'Not A Real Category': fuel?.id ?? '' },
          })
          .expect(201);

        // Known row may duplicate on rematch; unmapped should clear when mapped
        expect(mapped.body.unmapped).toEqual([]);
        expect(mapped.body.imported).toBeGreaterThanOrEqual(1);
      });

      it('POST /transactions/bulk returns created + errors', async () => {
        const user = await registerTestUser(app, 'bb_bulk');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .post('/api/v1/transactions/bulk')
          .set(authHeader(user.accessToken))
          .send({
            transactions: [
              {
                amount: '9.99',
                currency: 'USD',
                type: 'expense',
                description: 'Bulk A',
                date: '2026-03-07',
              },
            ],
          });

        expect([200, 201, 207]).toContain(res.status);
        expect(res.body.imported || res.body.created?.length).toBeTruthy();
      });
    });
  });
});
