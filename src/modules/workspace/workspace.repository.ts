import { eq, and, isNotNull } from 'drizzle-orm';
import { Database } from '../../db/connection.js';
import { workspaces, workspaceMembers, users, NewWorkspace } from '../../db/schema/core.js';
import type { Workspace, WorkspaceMember, User } from '../../db/schema/core.js';

export class WorkspaceRepository {
  constructor(private db: Database) {}

  async findById(id: string): Promise<Workspace | null> {
    const [workspace] = await this.db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.id, id), eq(workspaces.isActive, true)))
      .limit(1);

    return workspace ?? null;
  }

  async findByUserId(userId: string): Promise<Workspace[]> {
    const results = await this.db
      .select({
        workspace: workspaces,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          eq(workspaces.isActive, true)
        )
      );

    return results.map((r) => r.workspace);
  }

  async create(userId: string, workspaceData: Omit<NewWorkspace, 'ownerId'>): Promise<Workspace> {
    return this.db.transaction(async (tx) => {
      const [workspace] = await tx
        .insert(workspaces)
        .values({
          ...workspaceData,
          ownerId: userId,
        })
        .returning();

      // Create owner membership
      await tx.insert(workspaceMembers).values({
        workspaceId: workspace.id,
        userId,
        role: 'owner',
        joinedAt: new Date(),
      });

      return workspace;
    });
  }

  async update(id: string, updates: Partial<NewWorkspace>): Promise<Workspace | null> {
    const [workspace] = await this.db
      .update(workspaces)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(workspaces.id, id))
      .returning();

    return workspace ?? null;
  }

  async delete(id: string): Promise<void> {
    await this.db
      .update(workspaces)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(workspaces.id, id));
  }

  /**
   * A member who has joined the workspace. Pending invites (joinedAt null) are
   * excluded: an invited user must accept before their role grants anything.
   */
  async findMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const [member] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          isNotNull(workspaceMembers.joinedAt)
        )
      )
      .limit(1);

    return member ?? null;
  }

  async findMemberByEmail(workspaceId: string, email: string): Promise<WorkspaceMember | null> {
    const [member] = await this.db
      .select({
        member: workspaceMembers,
        user: users,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(users.email, email)
        )
      )
      .limit(1);

    return member?.member ?? null;
  }

  async addMember(workspaceId: string, userId: string, role: 'admin' | 'member' | 'viewer', invitedBy?: string): Promise<WorkspaceMember> {
    const [member] = await this.db
      .insert(workspaceMembers)
      .values({
        workspaceId,
        userId,
        role,
        invitedBy,
        joinedAt: null, // Ensure it starts as pending
      })
      .returning();

    return member;
  }

  async acceptInvite(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const [member] = await this.db
      .update(workspaceMembers)
      .set({ joinedAt: new Date() })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId)
        )
      )
      .returning();

    return member ?? null;
  }

  async updateMemberRole(workspaceId: string, userId: string, role: 'admin' | 'member' | 'viewer'): Promise<void> {
    await this.db
      .update(workspaceMembers)
      .set({ role })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId)
        )
      );
  }

  async removeMember(workspaceId: string, userId: string): Promise<void> {
    await this.db
      .delete(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId)
        )
      );
  }

  async getMembersWithUsers(workspaceId: string): Promise<(WorkspaceMember & { user: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'> })[]> {
    const results = await this.db
      .select({
        member: workspaceMembers,
        user: {
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
        },
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId));

    return results.map((r) => ({
      ...r.member,
      user: r.user,
    }));
  }

  async isOwner(workspaceId: string, userId: string): Promise<boolean> {
    const [workspace] = await this.db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)))
      .limit(1);

    return !!workspace;
  }
}
