/**
 * Auth — whitebox + blackbox side by side
 *
 * Whitebox: Zod schemas + AuthService internals (DB side effects)
 * Blackbox: HTTP contract only (status + response shape)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';
import { createApp } from '../../../app.js';
import { closeDbConnection } from '../../../db/connection.js';
import { AuthService } from '../auth.service.js';
import { registerSchema, loginSchema } from '../auth.schema.js';
import { config } from '../../../config/index.js';
import { cleanupUser, registerTestUser } from '../../../test/helpers.js';

describe('Auth', () => {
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

  describe('Register', () => {
    describe('Whitebox', () => {
      it('schema rejects weak password and invalid email', () => {
        expect(registerSchema.safeParse({
          email: 'bad',
          password: 'short',
          firstName: 'A',
          lastName: 'B',
        }).success).toBe(false);

        expect(registerSchema.safeParse({
          email: 'ok@example.com',
          password: 'TestPass123',
          firstName: 'A',
          lastName: 'B',
        }).success).toBe(true);
      });

      it('service creates user, workspace membership, and JWT with workspaceId', async () => {
        const service = new AuthService();
        const email = `wb_reg_${Date.now()}@example.com`;
        const result = await service.register({
          email,
          password: 'TestPass123!',
          firstName: 'White',
          lastName: 'Box',
        });
        createdUserIds.push(result.user.id);

        expect(result.user.email).toBe(email);
        expect((result.user as { passwordHash?: string }).passwordHash).toBeUndefined();

        const payload = jwt.verify(result.tokens.accessToken, config.jwt.secret) as {
          userId: string;
          workspaceId?: string;
        };
        expect(payload.userId).toBe(result.user.id);
        expect(payload.workspaceId).toBeTruthy();
      });
    });

    describe('Blackbox', () => {
      it('POST /auth/register returns 201 with user + tokens, no password hash', async () => {
        const email = `bb_reg_${Date.now()}@example.com`;
        const res = await request(app)
          .post('/api/v1/auth/register')
          .send({
            email,
            password: 'TestPass123!',
            firstName: 'Black',
            lastName: 'Box',
          })
          .expect(201);

        createdUserIds.push(res.body.user.id);
        expect(res.body.user.email).toBe(email);
        expect(res.body.user.passwordHash).toBeUndefined();
        expect(res.body.tokens.accessToken).toBeTruthy();
        expect(res.body.tokens.refreshToken).toBeTruthy();
      });

      it('POST /auth/register returns 400 for invalid payload', async () => {
        await request(app)
          .post('/api/v1/auth/register')
          .send({ email: 'nope', password: 'x', firstName: '', lastName: '' })
          .expect(400);
      });
    });
  });

  describe('Login', () => {
    describe('Whitebox', () => {
      it('schema requires email + password', () => {
        expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
        expect(loginSchema.safeParse({ email: 'a@b.com' }).success).toBe(false);
      });

      it('service rejects wrong password', async () => {
        const service = new AuthService();
        const email = `wb_login_${Date.now()}@example.com`;
        const created = await service.register({
          email,
          password: 'TestPass123!',
          firstName: 'L',
          lastName: 'U',
        });
        createdUserIds.push(created.user.id);

        await expect(
          service.login({ email, password: 'WrongPass1' })
        ).rejects.toThrow(/Invalid email or password/i);
      });
    });

    describe('Blackbox', () => {
      it('POST /auth/login returns tokens for valid credentials', async () => {
        const user = await registerTestUser(app, 'bb_login');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .post('/api/v1/auth/login')
          .send({ email: user.email, password: user.password })
          .expect(200);

        expect(res.body.tokens.accessToken).toBeTruthy();
      });

      it('POST /auth/login returns 401 for bad password', async () => {
        const user = await registerTestUser(app, 'bb_login_bad');
        createdUserIds.push(user.userId);

        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: user.email, password: 'WrongPass1' })
          .expect(401);
      });
    });
  });

  describe('Me / Refresh / Logout', () => {
    describe('Whitebox', () => {
      it('refreshToken rotates tokens for a valid refresh JWT', async () => {
        const service = new AuthService();
        const email = `wb_refresh_${Date.now()}@example.com`;
        const created = await service.register({
          email,
          password: 'TestPass123!',
          firstName: 'R',
          lastName: 'T',
        });
        createdUserIds.push(created.user.id);

        const refreshed = await service.refreshToken(created.tokens.refreshToken);
        expect(refreshed.accessToken).toBeTruthy();
        expect(refreshed.refreshToken).toBeTruthy();
      });
    });

    describe('Blackbox', () => {
      it('GET /auth/me requires Bearer token and returns profile', async () => {
        const user = await registerTestUser(app, 'bb_me');
        createdUserIds.push(user.userId);

        await request(app).get('/api/v1/auth/me').expect(401);

        const res = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', `Bearer ${user.accessToken}`)
          .expect(200);

        expect(res.body.user.id).toBe(user.userId);
        expect(res.body.user.email).toBe(user.email);
      });

      it('POST /auth/refresh and /auth/logout succeed with valid tokens', async () => {
        const user = await registerTestUser(app, 'bb_refresh');
        createdUserIds.push(user.userId);

        const refreshed = await request(app)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken: user.refreshToken })
          .expect(200);

        expect(refreshed.body.accessToken).toBeTruthy();
        expect(refreshed.body.refreshToken).toBeTruthy();

        await request(app)
          .post('/api/v1/auth/logout')
          .set('Authorization', `Bearer ${user.accessToken}`)
          .expect(200);
      });
    });
  });
});
