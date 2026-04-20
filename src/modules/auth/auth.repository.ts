import { eq, and, isNull } from 'drizzle-orm';
import { Database } from '../../db/connection.js';
import { users, workspaces, workspaceMembers, NewUser, NewWorkspace } from '../../db/schema/core.js';
import { User } from '../../db/schema/core.js';

export class AuthRepository {
  constructor(private db: Database) {}

  async findByEmail(email: string): Promise<User | null> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deletedAt)))
      .limit(1);

    return user ?? null;
  }

  async findById(id: string): Promise<User | null> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, id), isNull(users.deletedAt)))
      .limit(1);

    return user ?? null;
  }

  async create(userData: NewUser): Promise<User> {
    const [user] = await this.db.insert(users).values(userData).returning();
    return user;
  }

  async createWithWorkspace(userData: NewUser, workspaceData: Omit<NewWorkspace, 'ownerId'>): Promise<{
    user: User;
    workspace: typeof workspaces.$inferSelect;
    membership: typeof workspaceMembers.$inferSelect;
  }> {
    return this.db.transaction(async (tx) => {
      // Create user
      const [user] = await tx.insert(users).values(userData).returning();

      // Create workspace
      const [workspace] = await tx
        .insert(workspaces)
        .values({ ...workspaceData, ownerId: user.id })
        .returning();

      // Create membership (user as owner)
      const [membership] = await tx
        .insert(workspaceMembers)
        .values({
          workspaceId: workspace.id,
          userId: user.id,
          role: 'owner',
          joinedAt: new Date(),
        })
        .returning();

      return { user, workspace, membership };
    });
  }

  async updateEmailVerified(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ isEmailVerified: true, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  async markDeleted(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, userId));
  }
}
