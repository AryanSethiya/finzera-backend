import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../app.js';
import { Express } from 'express';
import { db, closeDbConnection } from '../../../db/connection.js';
import { users } from '../../../db/schema/core.js';
import { eq } from 'drizzle-orm';

describe('Auth Controller (E2E)', () => {
  let app: Express;

  beforeAll(async () => {
    app = createApp();
  });

  afterAll(async () => {
    await closeDbConnection();
  });

  describe('POST /api/v1/auth/register', () => {
    it('should register a new user', async () => {
      const email = `e2e_register_${Date.now()}@example.com`;

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'TestPass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(201);

      expect(res.body.user).toBeDefined();
      expect(res.body.user.email).toBe(email);
      expect(res.body.user.passwordHash).toBeUndefined();
      expect(res.body.tokens.accessToken).toBeDefined();
      expect(res.body.tokens.refreshToken).toBeDefined();

      // Cleanup
      const user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.email, email) });
      if (user) {
        await db.delete(users).where(eq(users.id, user.id));
      }
    });

    it('should reject invalid email', async () => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'invalid-email',
          password: 'TestPass123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(400);

      expect(res.body.error).toBeDefined();
    });

    it('should reject missing password', async () => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: `test_${Date.now()}@example.com`,
          password: '',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(400);

      expect(res.body.error).toBeDefined();
    });
  });

  describe('POST /api/v1/auth/login', () => {
    const testEmail = `e2e_login_${Date.now()}@example.com`;
    const password = 'TestPass123!';

    beforeAll(async () => {
      // Create test user
      await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: testEmail,
          password,
          firstName: 'Login',
          lastName: 'Test',
        });
    });

    afterAll(async () => {
      // Cleanup
      const user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.email, testEmail) });
      if (user) {
        await db.delete(users).where(eq(users.id, user.id));
      }
    });

    it('should login with valid credentials', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: testEmail,
          password,
        })
        .expect(200);

      expect(res.body.user.email).toBe(testEmail);
      expect(res.body.tokens.accessToken).toBeDefined();
    });

    it('should reject invalid password', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: testEmail,
          password: 'wrongpassword',
        })
        .expect(401);

      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('should reject non-existent user', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'nonexistent@example.com',
          password: 'TestPass123!',
        })
        .expect(401);

      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('GET /api/v1/auth/me', () => {
    let authToken: string;
    let userId: string;

    beforeAll(async () => {
      const email = `e2e_me_${Date.now()}@example.com`;

      // Register and get token
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'TestPass123!',
          firstName: 'Me',
          lastName: 'Test',
        });

      authToken = res.body.tokens.accessToken;
      userId = res.body.user.id;
    });

    afterAll(async () => {
      if (userId) {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it('should return current user', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.email).toBeDefined();
      expect(res.body.passwordHash).toBeUndefined();
    });

    it('should reject unauthenticated request', async () => {
      await request(app)
        .get('/api/v1/auth/me')
        .expect(401);
    });

    it('should reject invalid token', async () => {
      await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer invalid-token')
        .expect(401);
    });
  });

  describe('POST /api/v1/auth/refresh', () => {
    let refreshToken: string;
    let userId: string;

    beforeAll(async () => {
      const email = `e2e_refresh_${Date.now()}@example.com`;

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'TestPass123!',
          firstName: 'Refresh',
          lastName: 'Test',
        });

      refreshToken = res.body.tokens.refreshToken;
      userId = res.body.user.id;
    });

    afterAll(async () => {
      if (userId) {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it('should refresh token', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken })
        .expect(200);

      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
    });

    it('should reject invalid refresh token', async () => {
      await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: 'invalid-refresh-token' })
        .expect(401);
    });
  });
});
