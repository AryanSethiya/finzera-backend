/**
 * Health — whitebox + blackbox side by side
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { closeDbConnection } from '../../db/connection.js';
import { getHealthReport } from '../health.js';

describe('Health', () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();
  });

  afterAll(async () => {
    await closeDbConnection();
  });

  describe('Service probes', () => {
    describe('Whitebox', () => {
      it('getHealthReport returns status + postgres/redis/rabbitmq keys', async () => {
        const report = await getHealthReport();
        expect(['ok', 'degraded']).toContain(report.status);
        expect(report.services).toEqual(
          expect.objectContaining({
            postgres: expect.stringMatching(/up|down/),
            redis: expect.stringMatching(/up|down/),
            rabbitmq: expect.stringMatching(/up|down/),
          })
        );
        expect(report.timestamp).toBeTruthy();
      });
    });

    describe('Blackbox', () => {
      it('GET /health returns JSON with services map', async () => {
        const res = await request(app).get('/health');
        expect([200, 503]).toContain(res.status);
        expect(res.body.services.postgres).toBeTruthy();
        expect(res.body.services.redis).toBeTruthy();
        expect(res.body.services.rabbitmq).toBeTruthy();
      });
    });
  });
});
