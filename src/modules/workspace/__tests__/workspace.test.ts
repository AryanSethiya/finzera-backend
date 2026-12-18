import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../app.js';
import { Express } from 'express';
import { db, closeDbConnection } from '../../../db/connection.js';
import { cleanupUser } from '../../../test/helpers.js';

describe('Workspace Module (E2E)', () => {
  let app: Express;
  let authToken: string;
  let workspaceId: string;
  let userId: string;

  beforeAll(async () => {
    app = createApp();

    // Create test user and get auth token
    const email = `workspace_test_${Date.now()}@example.com`;
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'TestPass123!',
        firstName: 'Workspace',
        lastName: 'Test',
      });

    authToken = res.body.tokens.accessToken;
    userId = res.body.user.id;

    // Get default workspace
    const workspacesRes = await request(app)
      .get('/api/v1/workspaces')
      .set('Authorization', `Bearer ${authToken}`);

    workspaceId = workspacesRes.body.workspaces[0].id;
  });

  afterAll(async () => {
    // Cleanup: Delete test user (cascades to workspace and members)
    if (userId) {
      await cleanupUser(userId);
    }
    await closeDbConnection();
  });

  describe('GET /api/v1/workspaces', () => {
    it('should list user workspaces', async () => {
      const res = await request(app)
        .get('/api/v1/workspaces')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.workspaces).toBeDefined();
      expect(Array.isArray(res.body.workspaces)).toBe(true);
      expect(res.body.workspaces.length).toBeGreaterThanOrEqual(1);
    });

    it('should reject unauthenticated request', async () => {
      await request(app)
        .get('/api/v1/workspaces')
        .expect(401);
    });
  });

  describe('GET /api/v1/workspaces/:id', () => {
    it('should get a workspace by id', async () => {
      const res = await request(app)
        .get(`/api/v1/workspaces/${workspaceId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.workspace).toBeDefined();
      expect(res.body.workspace.id).toBe(workspaceId);
    });

    it('should reject access to workspace user is not a member of', async () => {
      // Create another user and workspace
      const otherEmail = `other_${Date.now()}@example.com`;
      const otherRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: otherEmail,
          password: 'TestPass123!',
          firstName: 'Other',
          lastName: 'User',
        });

      const otherWorkspacesRes = await request(app)
        .get('/api/v1/workspaces')
        .set('Authorization', `Bearer ${otherRes.body.tokens.accessToken}`);

      const otherWorkspaceId = otherWorkspacesRes.body.workspaces[0].id;

      // Try to access other user's workspace
      await request(app)
        .get(`/api/v1/workspaces/${otherWorkspaceId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(403);

      // Cleanup
      const otherUser = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.email, otherEmail) });
      if (otherUser) {
        await cleanupUser(otherUser.id);
      }
    });
  });

  describe('GET /api/v1/workspaces/:id/members', () => {
    it('should get workspace with members', async () => {
      const res = await request(app)
        .get(`/api/v1/workspaces/${workspaceId}/members`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.workspace).toBeDefined();
      expect(res.body.workspace.members).toBeDefined();
      expect(Array.isArray(res.body.workspace.members)).toBe(true);
      expect(res.body.workspace.members.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('POST /api/v1/workspaces', () => {
    it('should create a new workspace', async () => {
      const res = await request(app)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: `Test Workspace ${Date.now()}`,
          description: 'Test description',
        })
        .expect(201);

      expect(res.body.workspace).toBeDefined();
      expect(res.body.workspace.name).toContain('Test Workspace');
      expect(res.body.workspace.id).toBeDefined();
    });

    it('should reject workspace with missing name', async () => {
      await request(app)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          description: 'Missing name',
        })
        .expect(400);
    });

    // The created workspace is owned by the test user, so the top-level
    // cleanupUser() removes it along with its audit logs and members.
  });

  describe('PUT /api/v1/workspaces/:id', () => {
    it('should update a workspace', async () => {
      const newName = `Updated Workspace ${Date.now()}`;

      const res = await request(app)
        .put(`/api/v1/workspaces/${workspaceId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: newName,
          description: 'Updated description',
        })
        .expect(200);

      expect(res.body.workspace.name).toBe(newName);
    });

    it('should reject update by non-owner', async () => {
      // Create a member user
      const memberEmail = `member_${Date.now()}@example.com`;
      const memberRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: memberEmail,
          password: 'TestPass123!',
          firstName: 'Member',
          lastName: 'User',
        });

      const memberUserId = memberRes.body.user.id;
      const memberToken = memberRes.body.tokens.accessToken;

      // Add as member with viewer role
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: memberEmail,
          role: 'viewer',
        });

      // Try to update workspace as viewer
      await request(app)
        .put(`/api/v1/workspaces/${workspaceId}`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          name: 'Unauthorized Update',
        })
        .expect(403);

      // Cleanup
      await cleanupUser(memberUserId);
    });
  });

  describe('POST /api/v1/workspaces/:id/invite', () => {
    let invitedUserId: string;

    it('should invite a member to workspace', async () => {
      const inviteEmail = `invitee_${Date.now()}@example.com`;

      // First register the user (in real scenario, they would register after receiving invite)
      await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: inviteEmail,
          password: 'TestPass123!',
          firstName: 'Invitee',
          lastName: 'User',
        });

      const res = await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: inviteEmail,
          role: 'member',
        })
        .expect(200);

      expect(res.body.message).toBe('Invitation sent successfully');

      // Verify membership was created
      const invitedUser = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.email, inviteEmail) });
      if (invitedUser) {
        invitedUserId = invitedUser.id;
        const membership = await db.query.workspaceMembers.findFirst({
          where: (m, { and, eq }) =>
            and(eq(m.workspaceId, workspaceId), eq(m.userId, invitedUser.id)),
        });
        expect(membership).toBeDefined();
        expect(membership?.role).toBe('member');
      }
    });

    it('should reject inviting non-existent user', async () => {
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: 'nonexistent@example.com',
          role: 'member',
        })
        .expect(404);
    });

    it('should reject inviting with invalid role', async () => {
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: 'test@example.com',
          role: 'superadmin',
        })
        .expect(400);
    });

    afterAll(async () => {
      if (invitedUserId) {
        await cleanupUser(invitedUserId);
      }
    });
  });

  describe('PUT /api/v1/workspaces/:id/members/:userId', () => {
    let memberUserId: string;

    beforeAll(async () => {
      // Create a member for role update tests
      const memberEmail = `roleupdate_${Date.now()}@example.com`;
      const memberRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: memberEmail,
          password: 'TestPass123!',
          firstName: 'Role',
          lastName: 'Update',
        });

      memberUserId = memberRes.body.user.id;

      // Add as member
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: memberEmail,
          role: 'viewer',
        });
    });

    it('should update member role', async () => {
      const res = await request(app)
        .put(`/api/v1/workspaces/${workspaceId}/members/${memberUserId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          role: 'admin',
        })
        .expect(200);

      expect(res.body.message).toBe('Member role updated successfully');

      // Verify role was updated
      const membership = await db.query.workspaceMembers.findFirst({
        where: (m, { and, eq }) =>
          and(eq(m.workspaceId, workspaceId), eq(m.userId, memberUserId)),
      });
      expect(membership?.role).toBe('admin');
    });

    it('should reject role changes from an admin who has not accepted the invite', async () => {
      // Create admin user
      const adminEmail = `admin_${Date.now()}@example.com`;
      const adminRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: adminEmail,
          password: 'TestPass123!',
          firstName: 'Admin',
          lastName: 'User',
        });

      const adminUserId = adminRes.body.user.id;
      const adminToken = adminRes.body.tokens.accessToken;

      // Add as admin
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: adminEmail,
          role: 'admin',
        });

      // Try to update another member's role as admin
      await request(app)
        .put(`/api/v1/workspaces/${workspaceId}/members/${memberUserId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          role: 'member',
        })
        .expect(403);

      // Cleanup
      await cleanupUser(adminUserId);
    });

    afterAll(async () => {
      if (memberUserId) {
        await cleanupUser(memberUserId);
      }
    });
  });

  describe('DELETE /api/v1/workspaces/:id/members/:userId', () => {
    let memberUserId: string;

    beforeAll(async () => {
      // Create a member for removal test
      const memberEmail = `remove_${Date.now()}@example.com`;
      const memberRes = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: memberEmail,
          password: 'TestPass123!',
          firstName: 'Remove',
          lastName: 'Test',
        });

      memberUserId = memberRes.body.user.id;

      // Add as member
      await request(app)
        .post(`/api/v1/workspaces/${workspaceId}/invite`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          email: memberEmail,
          role: 'member',
        });
    });

    it('should remove a member from workspace', async () => {
      await request(app)
        .delete(`/api/v1/workspaces/${workspaceId}/members/${memberUserId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Verify membership was removed
      const membership = await db.query.workspaceMembers.findFirst({
        where: (m, { and, eq }) =>
          and(eq(m.workspaceId, workspaceId), eq(m.userId, memberUserId)),
      });
      expect(membership).toBeUndefined();
    });

    it('should reject removing owner from workspace', async () => {
      const res = await request(app)
        .delete(`/api/v1/workspaces/${workspaceId}/members/${userId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(403);
      expect(res.body.error.code).toBe('CANNOT_REMOVE_OWNER');
    });

    afterAll(async () => {
      if (memberUserId) {
        await cleanupUser(memberUserId);
      }
    });
  });

  describe('DELETE /api/v1/workspaces/:id', () => {
    let deletableWorkspaceId: string;

    beforeAll(async () => {
      // Create a workspace to delete
      const res = await request(app)
        .post('/api/v1/workspaces')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: `To Delete ${Date.now()}`,
          description: 'This workspace will be deleted',
        });

      deletableWorkspaceId = res.body.workspace.id;
    });

    it('should delete a workspace', async () => {
      await request(app)
        .delete(`/api/v1/workspaces/${deletableWorkspaceId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // Workspaces are soft-deleted: the row stays but is inactive and unreachable
      const workspace = await db.query.workspaces.findFirst({
        where: (w, { eq }) => eq(w.id, deletableWorkspaceId),
      });
      expect(workspace?.isActive).toBe(false);
      await request(app)
        .get(`/api/v1/workspaces/${deletableWorkspaceId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);
    });

    it('should reject deleting workspace user is not owner of', async () => {
      const stranger = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: `stranger_${Date.now()}@example.com`,
          password: 'TestPass123!',
          firstName: 'Stranger',
          lastName: 'User',
        })
        .expect(201);

      await request(app)
        .delete(`/api/v1/workspaces/${workspaceId}`)
        .set('Authorization', `Bearer ${stranger.body.tokens.accessToken}`)
        .expect(403);

      await cleanupUser(stranger.body.user.id);
    });
  });
});
