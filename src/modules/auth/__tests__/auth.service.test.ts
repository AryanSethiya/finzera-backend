import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { AuthService } from '../auth.service.js';
import { db, closeDbConnection } from '../../../db/connection.js';


describe('AuthService', () => {
  let authService: AuthService;

  beforeAll(async () => {
    authService = new AuthService();
  });

  afterAll(async () => {
    await closeDbConnection();
  });

  describe('register', () => {
    it('should create a user with default workspace', async () => {
      const testEmail = `test_${Date.now()}@example.com`;

      const result = await authService.register({
        email: testEmail,
        password: 'TestPass123!',
        firstName: 'Test',
        lastName: 'User',
      });

      expect(result.user).toBeDefined();
      expect(result.user.email).toBe(testEmail);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((result.user as any).passwordHash).toBeUndefined();
      expect(result.tokens.accessToken).toBeDefined();
      expect(result.tokens.refreshToken).toBeDefined();

      // Verify user exists in database
      const dbUser = await db.query.users.findFirst({
        where: (users, { eq }) => eq(users.email, testEmail),
      });
      expect(dbUser).toBeDefined();

      // Verify workspace was created
      if (!dbUser) throw new Error('dbUser not found');
      const dbWorkspace = await db.query.workspaces.findFirst({
        where: (workspaces, { eq }) => eq(workspaces.ownerId, dbUser.id),
      });
      expect(dbWorkspace).toBeDefined();

      // Verify membership was created
      if (!dbWorkspace) throw new Error('dbWorkspace not found');
      const dbMembership = await db.query.workspaceMembers.findFirst({
        where: (workspaceMembers, { eq, and }) =>
          and(eq(workspaceMembers.userId, dbUser.id), eq(workspaceMembers.workspaceId, dbWorkspace.id)),
      });
      expect(dbMembership).toBeDefined();
      expect(dbMembership?.role).toBe('owner');
    });

    it('should reject duplicate email', async () => {
      const testEmail = `duplicate_${Date.now()}@example.com`;

      // First registration should succeed
      await authService.register({
        email: testEmail,
        password: 'TestPass123!',
        firstName: 'Test',
        lastName: 'User',
      });

      // Second registration should fail
      await expect(
        authService.register({
          email: testEmail,
          password: 'TestPass123!',
          firstName: 'Test',
          lastName: 'User',
        })
      ).rejects.toThrow('Email already registered');
    });

    it('should reject weak password', async () => {
      await expect(
        authService.register({
          email: `weak_${Date.now()}@example.com`,
          password: 'weak',
          firstName: 'Test',
          lastName: 'User',
        })
      ).rejects.toThrow();
    });
  });

  describe('login', () => {
    it('should return tokens for valid credentials', async () => {
      const testEmail = `login_${Date.now()}@example.com`;
      const password = 'TestPass123!';

      // Register first
      await authService.register({
        email: testEmail,
        password,
        firstName: 'Test',
        lastName: 'User',
      });

      // Login should succeed
      const result = await authService.login({
        email: testEmail,
        password,
      });

      expect(result.user.email).toBe(testEmail);
      expect(result.tokens.accessToken).toBeDefined();
    });

    it('should reject invalid credentials', async () => {
      const testEmail = `invalid_${Date.now()}@example.com`;

      await expect(
        authService.login({
          email: testEmail,
          password: 'wrongpassword',
        })
      ).rejects.toThrow('Invalid email or password');
    });
  });
});
