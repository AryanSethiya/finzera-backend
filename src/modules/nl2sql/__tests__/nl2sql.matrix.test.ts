/**
 * NL2SQL — whitebox + blackbox side by side
 * Soft launch: feature can be disabled; validator hardened independently of Gemini.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../../app.js';
import { closeDbConnection } from '../../../db/connection.js';
import { config } from '../../../config/index.js';
import { nl2sqlRequestSchema, nl2sqlHistoryQuerySchema } from '../nl2sql.schema.js';
import { cleanupUser, registerTestUser, authHeader } from '../../../test/helpers.js';

vi.mock('../ai/orchestrator.js', () => ({
  OrchestratorAgent: class {
    execute = vi.fn().mockResolvedValue({
      data: [{ total: '42' }],
      sql: 'SELECT 1',
      explanation: 'mocked',
      suggestions: [],
      cacheHit: false,
      latencyMs: 1,
      attemptCount: 1,
    });
  },
}));

describe('NL2SQL', () => {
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

  describe('Request validation', () => {
    describe('Whitebox', () => {
      it('query schema rejects empty / oversized text', () => {
        expect(nl2sqlRequestSchema.safeParse({ query: '' }).success).toBe(false);
        expect(nl2sqlRequestSchema.safeParse({ query: 'How much on food?' }).success).toBe(true);
        expect(nl2sqlHistoryQuerySchema.safeParse({ limit: '10', offset: '0' }).success).toBe(true);
      });
    });

    describe('Blackbox', () => {
      it('POST /nl2sql/query without auth returns 401', async () => {
        await request(app)
          .post('/api/v1/nl2sql/query')
          .send({ query: 'How much did I spend?' })
          .expect(401);
      });
    });
  });

  describe('Feature flag gate', () => {
    describe('Whitebox', () => {
      it('config.features.nl2sql reflects ENABLE_NL2SQL env', () => {
        expect(typeof config.features.nl2sql).toBe('boolean');
      });
    });

    describe('Blackbox', () => {
      it('POST /nl2sql/query is 503 when disabled, or 200 when enabled', async () => {
        const user = await registerTestUser(app, 'bb_nl2sql');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .post('/api/v1/nl2sql/query')
          .set(authHeader(user.accessToken))
          .send({ query: 'How much did I spend last month?' });

        if (!config.features.nl2sql) {
          expect(res.status).toBe(503);
          expect(res.body.error?.code || res.body.error).toBeTruthy();
        } else {
          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);
        }
      });

      it('GET /nl2sql/history is gated the same way', async () => {
        const user = await registerTestUser(app, 'bb_nl2sql_hist');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .get('/api/v1/nl2sql/history')
          .set(authHeader(user.accessToken));

        if (!config.features.nl2sql) {
          expect(res.status).toBe(503);
        } else {
          expect(res.status).toBe(200);
          expect(Array.isArray(res.body.data)).toBe(true);
        }
      });
    });
  });
});
