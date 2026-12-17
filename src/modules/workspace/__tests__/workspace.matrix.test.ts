/**
 * Workspace — whitebox + blackbox side by side
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../../app.js';
import { closeDbConnection } from '../../../db/connection.js';
import { createWorkspaceSchema, inviteMemberSchema } from '../workspace.schema.js';
import { WorkspaceService } from '../workspace.service.js';
import { cleanupUser, registerTestUser, authHeader } from '../../../test/helpers.js';

describe('Workspace', () => {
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

  describe('Create workspace', () => {
    describe('Whitebox', () => {
      it('schema requires non-empty name', () => {
        expect(createWorkspaceSchema.safeParse({ name: '' }).success).toBe(false);
        expect(createWorkspaceSchema.safeParse({ name: 'Family' }).success).toBe(true);
      });

      it('service creates workspace owned by caller', async () => {
        const user = await registerTestUser(app, 'wb_ws');
        createdUserIds.push(user.userId);

        const service = new WorkspaceService();
        const { workspace } = await service.createWorkspace(user.userId, { name: 'Side Project' });
        expect(workspace.name).toBe('Side Project');
        expect(workspace.ownerId).toBe(user.userId);
      });
    });

    describe('Blackbox', () => {
      it('POST /workspaces creates and returns workspace', async () => {
        const user = await registerTestUser(app, 'bb_ws');
        createdUserIds.push(user.userId);

        const res = await request(app)
          .post('/api/v1/workspaces')
          .set(authHeader(user.accessToken))
          .send({ name: 'API Workspace' })
          .expect(201);

        expect(res.body.workspace.name).toBe('API Workspace');
      });

      it('POST /workspaces without auth returns 401', async () => {
        await request(app)
          .post('/api/v1/workspaces')
          .send({ name: 'Nope' })
          .expect(401);
      });
    });
  });

  describe('List and get workspace', () => {
    describe('Whitebox', () => {
      it('service lists only memberships for the user', async () => {
        const user = await registerTestUser(app, 'wb_list');
        createdUserIds.push(user.userId);
        const service = new WorkspaceService();
        const list = await service.getUserWorkspaces(user.userId);
        expect(list.length).toBeGreaterThanOrEqual(1);
        expect(list.every((w) => w.id)).toBe(true);
      });
    });

    describe('Blackbox', () => {
      it('GET /workspaces returns array; GET /:id returns detail', async () => {
        const user = await registerTestUser(app, 'bb_list');
        createdUserIds.push(user.userId);

        const list = await request(app)
          .get('/api/v1/workspaces')
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(Array.isArray(list.body.workspaces)).toBe(true);
        const id = list.body.workspaces[0].id;

        const detail = await request(app)
          .get(`/api/v1/workspaces/${id}`)
          .set(authHeader(user.accessToken))
          .expect(200);

        expect(detail.body.workspace.id).toBe(id);
      });

      it('GET /workspaces/:id returns 403/404 for foreign workspace', async () => {
        const owner = await registerTestUser(app, 'bb_owner');
        const other = await registerTestUser(app, 'bb_other');
        createdUserIds.push(owner.userId, other.userId);

        const res = await request(app)
          .get(`/api/v1/workspaces/${owner.workspaceId}`)
          .set(authHeader(other.accessToken));

        expect([403, 404]).toContain(res.status);
      });
    });
  });

  describe('Invite member', () => {
    describe('Whitebox', () => {
      it('schema accepts admin|member|viewer only', () => {
        expect(inviteMemberSchema.safeParse({
          email: 'a@b.com',
          role: 'owner',
        }).success).toBe(false);
        expect(inviteMemberSchema.safeParse({
          email: 'a@b.com',
          role: 'member',
        }).success).toBe(true);
      });
    });

    describe('Blackbox', () => {
      it('POST /workspaces/:id/invite returns success when invitee exists', async () => {
        const owner = await registerTestUser(app, 'bb_invite_owner');
        const invitee = await registerTestUser(app, 'bb_invitee');
        createdUserIds.push(owner.userId, invitee.userId);

        const res = await request(app)
          .post(`/api/v1/workspaces/${owner.workspaceId}/invite`)
          .set(authHeader(owner.accessToken))
          .send({ email: invitee.email, role: 'member' });

        expect([200, 201]).toContain(res.status);
      });

      it('POST /workspaces/:id/invite returns 404 when invitee email unknown', async () => {
        const owner = await registerTestUser(app, 'bb_invite_missing');
        createdUserIds.push(owner.userId);

        await request(app)
          .post(`/api/v1/workspaces/${owner.workspaceId}/invite`)
          .set(authHeader(owner.accessToken))
          .send({ email: `missing_${Date.now()}@example.com`, role: 'member' })
          .expect(404);
      });
    });
  });
});
