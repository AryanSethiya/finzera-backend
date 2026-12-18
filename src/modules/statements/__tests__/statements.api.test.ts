import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../../app.js';
import { db } from '../../../db/connection.js';
import { transactions } from '../../../db/schema/transactions.js';
import { categoryRules, statementImportRows } from '../../../db/schema/statements.js';
import { authHeader, cleanupUser, registerTestUser, type TestUser } from '../../../test/helpers.js';
import { statementsService } from '../statements.controller.js';
import type { CategoryLlm } from '../classify/llm-classifier.js';

const app = createApp();
const fixture = (name: string): Buffer => fs.readFileSync(path.join(__dirname, 'fixtures', name));

// A stand-in model: unsure about everything, so its rows go to review.
const fakeLlm: CategoryLlm = {
  async classify(items) {
    return items.map((x) => ({ i: x.i, category: 'Shopping', confidence: 0.5 }));
  },
};

interface ImportBody {
  import: { id: string; status: string; reviewRows: number; duplicateRows: number; totalRows: number; error: string | null; threshold: number };
  rows: Array<{ id: string; rowIndex: number; description: string; merchantKey: string; suggestedCategoryId: string | null; confidence: number; source: string; needsReview: boolean; duplicateKind: string | null; type: string }>;
}

async function waitForReview(user: TestUser, id: string): Promise<ImportBody> {
  for (let i = 0; i < 100; i++) {
    const res = await request(app).get(`/api/v1/statements/${id}`).set(authHeader(user.accessToken));
    if (res.body.import?.status !== 'processing') return res.body as ImportBody;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('import did not finish');
}

describe('Statement import API', () => {
  let user: TestUser;
  let categoryByName: Map<string, string>;

  beforeAll(async () => {
    (statementsService as unknown as { llmFactory: () => CategoryLlm }).llmFactory = () => fakeLlm;
    user = await registerTestUser(app, 'stmt');
    const cats = await request(app).get('/api/v1/transactions/categories').set(authHeader(user.accessToken));
    categoryByName = new Map(cats.body.categories.map((c: { id: string; name: string }) => [c.name, c.id]));
  });

  afterAll(async () => {
    await cleanupUser(user?.userId);
  });

  it('serves its settings', async () => {
    const res = await request(app).get('/api/v1/statements/config').set(authHeader(user.accessToken));
    expect(res.status).toBe(200);
    expect(res.body.reviewThreshold).toBe(0.8);
  });

  it('rejects files it cannot read and asks for PDF passwords', async () => {
    const bad = await request(app).post('/api/v1/statements').set(authHeader(user.accessToken)).attach('file', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 'x.bin');
    expect(bad.status).toBe(415);

    const none = await request(app).post('/api/v1/statements').set(authHeader(user.accessToken)).attach('file', fixture('locked-statement.pdf'), 'locked.pdf');
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('PASSWORD_REQUIRED');

    const wrong = await request(app)
      .post('/api/v1/statements')
      .set(authHeader(user.accessToken))
      .field('password', 'nope')
      .attach('file', fixture('locked-statement.pdf'), 'locked.pdf');
    expect(wrong.body.error.code).toBe('PASSWORD_INCORRECT');

    const missing = await request(app).post('/api/v1/statements').set(authHeader(user.accessToken));
    expect(missing.status).toBe(400);
  });

  it('reads, reviews, imports, learns, and spots the same statement next time', async () => {
    const up = await request(app)
      .post('/api/v1/statements')
      .set(authHeader(user.accessToken))
      .field('password', '1234')
      .attach('file', fixture('locked-statement.pdf'), 'locked-statement.pdf');
    expect(up.status).toBe(202);
    expect(up.body.import.status).toBe('processing');

    const body = await waitForReview(user, up.body.import.id);
    expect(body.import.status).toBe('review');
    expect(body.import.totalRows).toBe(30);
    expect(body.rows).toHaveLength(30);

    const swiggy = body.rows[0];
    expect(swiggy).toMatchObject({ source: 'rule', suggestedCategoryId: categoryByName.get('Restaurants'), needsReview: false });
    // Rules could not place this person; the fake model's 0.5 guess is below 0.8.
    const venkatesh = body.rows.find((r) => r.description.includes('VENKATESH'))!;
    expect(venkatesh).toMatchObject({ source: 'llm', needsReview: true });
    expect(body.import.reviewRows).toBe(body.rows.filter((r) => r.needsReview).length);

    // The user files Venkatesh under Loans, changes Swiggy to Tea & Snacks, and skips the ATM row.
    const atm = body.rows.find((r) => r.description.startsWith('ATW'))!;
    const commit = await request(app)
      .post(`/api/v1/statements/${body.import.id}/import`)
      .set(authHeader(user.accessToken))
      .send({
        rows: [
          { id: venkatesh.id, categoryId: categoryByName.get('Loans') },
          { id: swiggy.id, categoryId: categoryByName.get('Tea & Snacks') },
          { id: atm.id, include: false },
        ],
      });
    expect(commit.status).toBe(201);
    expect(commit.body).toMatchObject({ imported: 29, skipped: 1, failed: 0 });
    expect(commit.body.learned).toBeGreaterThanOrEqual(2);

    const saved = await db.select().from(transactions).where(eq(transactions.workspaceId, user.workspaceId));
    expect(saved).toHaveLength(29);
    const savedSwiggy = saved.find((t) => t.description === 'Swiggy')!;
    expect(savedSwiggy).toMatchObject({ categoryId: categoryByName.get('Tea & Snacks'), amount: '452.00', type: 'expense', currency: 'INR', merchant: 'Swiggy' });
    expect(savedSwiggy.notes).toBe('UPI-SWIGGY-SWIGGY8@YBL-YESB0YBLUPI-431234567890-PAYMENT FROM PHONE · Ref 0000431234567890');
    expect(new Date(savedSwiggy.date as unknown as string).toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(saved.filter((t) => t.type === 'income')).toHaveLength(4);

    // Staged rows are gone once imported.
    const left = await db.select().from(statementImportRows).where(eq(statementImportRows.importId, body.import.id));
    expect(left).toHaveLength(0);

    const rules = await db.select().from(categoryRules).where(eq(categoryRules.workspaceId, user.workspaceId));
    expect(rules.find((r) => r.merchantKey === 'venkatesh')?.categoryId).toBe(categoryByName.get('Loans'));
    expect(rules.find((r) => r.merchantKey === 'swiggy')?.categoryId).toBe(categoryByName.get('Tea & Snacks'));

    // Importing twice is refused.
    const again = await request(app).post(`/api/v1/statements/${body.import.id}/import`).set(authHeader(user.accessToken)).send({});
    expect(again.status).toBe(409);

    // Same statement again (as a spreadsheet this time): rows already saved are exact duplicates,
    // the skipped ATM row is not, and learned merchants are filed the user's way.
    const up2 = await request(app).post('/api/v1/statements').set(authHeader(user.accessToken)).attach('file', fixture('sheet-statement.xlsx'), 'sheet.xlsx');
    expect(up2.status).toBe(202);
    const body2 = await waitForReview(user, up2.body.import.id);
    expect(body2.import.status).toBe('review');
    expect(body2.rows).toHaveLength(12);
    const dupes = body2.rows.filter((r) => r.duplicateKind === 'exact');
    expect(dupes).toHaveLength(11);
    expect(body2.rows.find((r) => r.description.startsWith('ATW'))?.duplicateKind).toBeNull();
    expect(body2.rows[0]).toMatchObject({ source: 'learned', suggestedCategoryId: categoryByName.get('Tea & Snacks') });

    const commit2 = await request(app).post(`/api/v1/statements/${body2.import.id}/import`).set(authHeader(user.accessToken)).send({});
    expect(commit2.body).toMatchObject({ imported: 1, skipped: 11 });
    const atmSaved = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.workspaceId, user.workspaceId), eq(transactions.amount, '5000.00')));
    expect(atmSaved).toHaveLength(1);
  }, 60_000);

  it('can discard an import and lists past imports and learned rules', async () => {
    const up = await request(app).post('/api/v1/statements').set(authHeader(user.accessToken)).attach('file', fixture('sheet-statement.csv'), 'sheet.csv');
    const body = await waitForReview(user, up.body.import.id);
    const del = await request(app).delete(`/api/v1/statements/${body.import.id}`).set(authHeader(user.accessToken));
    expect(del.status).toBe(204);
    const after = await request(app).get(`/api/v1/statements/${body.import.id}`).set(authHeader(user.accessToken));
    expect(after.body.import.status).toBe('discarded');
    expect(after.body.rows).toEqual([]);

    const list = await request(app).get('/api/v1/statements').set(authHeader(user.accessToken));
    expect(list.body.imports.map((i: { status: string }) => i.status)).toEqual(['discarded', 'imported', 'imported']);

    const rules = await request(app).get('/api/v1/statements/rules').set(authHeader(user.accessToken));
    expect(rules.body.rules.length).toBeGreaterThan(0);
    const rm = await request(app).delete(`/api/v1/statements/rules/${rules.body.rules[0].id}`).set(authHeader(user.accessToken));
    expect(rm.status).toBe(204);
  });

  it('lets the bulk endpoint skip exact duplicates when asked', async () => {
    const tx = { amount: '452.00', type: 'expense', description: 'Swiggy order', merchant: 'Swiggy', date: '2026-11-01', currency: 'INR' };
    const res = await request(app)
      .post('/api/v1/transactions/bulk')
      .set(authHeader(user.accessToken))
      .send({ transactions: [tx, { ...tx, amount: '1.00', description: 'New one' }], skipDuplicates: true });
    expect(res.status).toBe(207);
    expect(res.body.imported).toBe(1);
    expect(res.body.duplicates).toHaveLength(1);
    expect(res.body.duplicates[0]).toMatchObject({ index: 0, kind: 'exact' });
  });

  it('keeps other workspaces out', async () => {
    const other = await registerTestUser(app, 'stmt_other');
    try {
      const list = await request(app).get('/api/v1/statements').set(authHeader(user.accessToken));
      const id = list.body.imports[0].id;
      const res = await request(app).get(`/api/v1/statements/${id}`).set(authHeader(other.accessToken));
      expect(res.status).toBe(404);
      const del = await request(app).delete(`/api/v1/statements/${id}`).set(authHeader(other.accessToken));
      expect(del.status).toBe(404);
    } finally {
      await cleanupUser(other.userId);
    }
  });
});
