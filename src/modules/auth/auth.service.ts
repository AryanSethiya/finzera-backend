import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { config } from '../../config/index.js';
import { AuthRepository } from './auth.repository.js';
import { RegisterInput, LoginInput, AuthResponse } from './auth.types.js';
import { registerSchema } from './auth.schema.js';
import { errors } from '../../utils/http-error.js';
import { db } from '../../db/connection.js';
import { users, workspaceMembers, workspaces } from '../../db/schema/core.js';
import { emailQueue } from '../../queues/email-queue.js';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { TransactionsService } from '../transactions/transactions.service.js';

export class AuthService {
  private repository: AuthRepository;
  private transactionsService: TransactionsService;

  constructor() {
    this.repository = new AuthRepository(db);
    this.transactionsService = new TransactionsService();
  }

  async register(rawInput: RegisterInput): Promise<AuthResponse> {
    // Enforce the password policy here too, not only in the HTTP controller,
    // so other callers (scripts, queues, future routes) cannot skip it.
    const input = registerSchema.parse(rawInput);

    // Check if user already exists
    const existingUser = await this.repository.findByEmail(input.email);
    if (existingUser) {
      throw errors.conflict('Email already registered', 'EMAIL_EXISTS');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(input.password, config.security.bcryptRounds);

    // Create user with default workspace
    const result = await this.repository.createWithWorkspace(
      {
        email: input.email,
        passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
      },
      {
        name: `${input.firstName}'s Workspace`,
        slug: this.generateSlug(input.email),
      }
    );

    // Seed default categories for the new workspace
    await this.transactionsService.seedWorkspaceCategories(result.workspace.id);

    // Soft-launch: send email verification (non-blocking if queue is down)
    await this.sendVerificationEmail(result.user.id, result.user.email).catch((err) => {
      // eslint-disable-next-line no-console
      console.warn('Failed to queue verification email', err);
    });

    // Generate tokens (including the new workspace)
    const tokens = await this.generateTokens(result.user, result.workspace.id);

    return {
      user: this.sanitizeUser(result.user),
      tokens,
    };
  }

  async login(input: LoginInput): Promise<AuthResponse> {
    // Find user
    const user = await this.repository.findByEmail(input.email);
    if (!user) {
      throw errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    // Verify password
    const isValid = await bcrypt.compare(input.password, user.passwordHash);
    if (!isValid) {
      throw errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    // Check if user is active
    if (!user.isActive) {
      throw errors.forbidden('Account is deactivated', 'ACCOUNT_INACTIVE');
    }

    // Generate tokens (include workspaceId if found)
    const tokens = await this.generateTokens(user, await this.findTokenWorkspaceId(user.id));

    return {
      user: this.sanitizeUser(user),
      tokens,
    };
  }

  /**
   * Workspace to scope the token to: one the user has actually joined (not a
   * pending invite) and that is still active, earliest joined first. Without
   * these filters the token could land on another tenant's workspace the user
   * was only invited to, or on a deleted one.
   */
  private async findTokenWorkspaceId(userId: string): Promise<string | undefined> {
    const [member] = await db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.userId, userId),
          isNotNull(workspaceMembers.joinedAt),
          eq(workspaces.isActive, true)
        )
      )
      .orderBy(asc(workspaceMembers.joinedAt))
      .limit(1);
    return member?.workspaceId;
  }

  async refreshToken(token: string): Promise<{ accessToken: string; refreshToken: string }> {
    try {
      // Verify refresh token
      const payload = jwt.verify(token, config.jwt.secret) as {
        userId: string;
        type: 'refresh';
      };

      if (payload.type !== 'refresh') {
        throw errors.unauthorized('Invalid token type', 'INVALID_TOKEN_TYPE');
      }

      // Verify user still exists and is active
      const user = await this.repository.findById(payload.userId);
      if (!user) {
        throw errors.unauthorized('User not found', 'USER_NOT_FOUND');
      }

      if (!user.isActive) {
        throw errors.forbidden('Account is deactivated', 'ACCOUNT_INACTIVE');
      }

      // Generate new tokens
      return this.generateTokens(user, await this.findTokenWorkspaceId(user.id));
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
        throw errors.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }
      throw error;
    }
  }

  async logout(_userId: string): Promise<void> {
    // For stateless JWT, logout is handled by:
    // 1. Client deleting tokens
    // 2. Token expiration
    // Optional: Implement token blacklist in Redis for immediate invalidation
  }

  async forgotPassword(email: string): Promise<void> {
    // Check if user exists
    const user = await this.repository.findByEmail(email);
    if (!user) {
      // Don't reveal if email exists - always return success
      return;
    }

    // Generate reset token
    const resetToken = jwt.sign(
      { userId: user.id, type: 'reset' },
      config.jwt.secret,
      { expiresIn: '1h' }
    );

    // Send password reset email via queue
    await emailQueue.sendPasswordReset(user.email, resetToken);
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    try {
      // Verify reset token
      const payload = jwt.verify(token, config.jwt.secret) as {
        userId: string;
        type: 'reset';
      };

      if (payload.type !== 'reset') {
        throw errors.unauthorized('Invalid token type', 'INVALID_TOKEN_TYPE');
      }

      // Hash new password
      const passwordHash = await bcrypt.hash(newPassword, config.security.bcryptRounds);

      // Update password
      await this.repository.updatePassword(payload.userId, passwordHash);
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
        throw errors.unauthorized('Invalid or expired reset token', 'INVALID_RESET_TOKEN');
      }
      throw error;
    }
  }

  async getCurrentUser(userId: string): Promise<Omit<typeof users.$inferSelect, 'passwordHash'>> {
    // Note: Caching is handled by the new NL2SQL cache layer
    // This method now just fetches from database
    const user = await this.repository.findById(userId);
    if (!user) {
      throw errors.notFound('User not found', 'USER_NOT_FOUND');
    }
    return this.sanitizeUser(user);
  }

  async sendVerificationEmail(userId: string, email: string): Promise<void> {
    const token = jwt.sign(
      { userId, type: 'email_verify' },
      config.jwt.secret,
      { expiresIn: '24h' }
    );
    await emailQueue.sendEmailVerification(email, token);
  }

  async resendVerification(userId: string): Promise<void> {
    const user = await this.repository.findById(userId);
    if (!user) {
      throw errors.notFound('User not found', 'USER_NOT_FOUND');
    }
    if (user.isEmailVerified) {
      return;
    }
    await this.sendVerificationEmail(user.id, user.email);
  }

  async verifyEmail(token: string): Promise<void> {
    try {
      const payload = jwt.verify(token, config.jwt.secret) as {
        userId: string;
        type: string;
      };
      if (payload.type !== 'email_verify') {
        throw errors.unauthorized('Invalid token type', 'INVALID_TOKEN_TYPE');
      }
      await this.repository.updateEmailVerified(payload.userId);
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
        throw errors.unauthorized('Invalid or expired verification token', 'INVALID_VERIFY_TOKEN');
      }
      throw error;
    }
  }

  // Private helpers

  private async generateTokens(user: typeof users.$inferSelect, workspaceId?: string): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        workspaceId: workspaceId,
        type: 'access',
      },
      config.jwt.secret,
      { expiresIn: config.jwt.expiresIn } as jwt.SignOptions
    );

    const refreshToken = jwt.sign(
      {
        userId: user.id,
        type: 'refresh',
      },
      config.jwt.secret,
      { expiresIn: config.jwt.refreshTokenExpiresIn } as jwt.SignOptions
    );

    return { accessToken, refreshToken };
  }

  private sanitizeUser(user: typeof users.$inferSelect): Omit<typeof users.$inferSelect, 'passwordHash'> {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { passwordHash, ...safeUser } = user;
    return safeUser;
  }

  private generateSlug(email: string): string {
    const base = email.split('@')[0].toLowerCase();
    const slug = base.replace(/[^a-z0-9]/g, '-');
    return `${slug}-${Math.random().toString(36).substring(2, 6)}`;
  }
}
