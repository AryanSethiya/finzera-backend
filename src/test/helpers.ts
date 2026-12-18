import request from 'supertest';
import type { Express } from 'express';
import { db } from '../db/connection.js';
import { users, workspaces, workspaceMembers, auditLogs, nl2sqlAnalytics, workspaceSyncHashes } from '../db/schema/core.js';
import { transactions, accounts, categories } from '../db/schema/transactions.js';
import { statementImports, categoryRules } from '../db/schema/statements.js';
import { eq } from 'drizzle-orm';

export interface TestUser {
  email: string;
  password: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
  workspaceId: string;
}

export async function registerTestUser(
  app: Express,
  prefix = 'user'
): Promise<TestUser> {
  const email = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = 'TestPass123!';

  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({
      email,
      password,
      firstName: 'Test',
      lastName: 'User',
    });

  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  }

  const workspacesRes = await request(app)
    .get('/api/v1/workspaces')
    .set('Authorization', `Bearer ${res.body.tokens.accessToken}`);

  return {
    email,
    password,
    userId: res.body.user.id,
    accessToken: res.body.tokens.accessToken,
    refreshToken: res.body.tokens.refreshToken,
    workspaceId: workspacesRes.body.workspaces[0].id,
  };
}

/** Best-effort cleanup respecting FK order */
export async function cleanupUser(userId: string): Promise<void> {
  if (!userId) return;

  const owned = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.ownerId, userId));

  const ownedIds = owned.map((w) => w.id);

  for (const workspaceId of ownedIds) {
    await db.delete(nl2sqlAnalytics).where(eq(nl2sqlAnalytics.workspaceId, workspaceId));
    await db.delete(workspaceSyncHashes).where(eq(workspaceSyncHashes.workspaceId, workspaceId));
    await db.delete(statementImports).where(eq(statementImports.workspaceId, workspaceId));
    await db.delete(categoryRules).where(eq(categoryRules.workspaceId, workspaceId));
    await db.delete(transactions).where(eq(transactions.workspaceId, workspaceId));
    await db.delete(accounts).where(eq(accounts.workspaceId, workspaceId));
    await db.delete(categories).where(eq(categories.workspaceId, workspaceId));
    await db.delete(auditLogs).where(eq(auditLogs.workspaceId, workspaceId));
    await db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  }

  await db.delete(auditLogs).where(eq(auditLogs.userId, userId));
  await db.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
}

export function authHeader(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}
