import { WorkspaceRepository } from './workspace.repository.js';
import { CreateWorkspaceInput, UpdateWorkspaceInput, InviteMemberInput, UpdateMemberRoleInput } from './workspace.types.js';
import { errors } from '../../utils/http-error.js';
import { db } from '../../db/connection.js';
import { emailQueue } from '../../queues/email-queue.js';
import { AuthRepository } from '../auth/auth.repository.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { TransactionsService } from '../transactions/transactions.service.js';
import { Workspace, WorkspaceMember, User } from '../../db/schema/core.js';

type MemberWithUser = WorkspaceMember & { user: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'> };

export class WorkspaceService {
  private repository: WorkspaceRepository;
  private authRepository: AuthRepository;
  private audit: AuditService;
  private transactionsService: TransactionsService;

  constructor() {
    this.repository = new WorkspaceRepository(db);
    this.authRepository = new AuthRepository(db);
    this.audit = new AuditService(db);
    this.transactionsService = new TransactionsService();
  }

  async getUserWorkspaces(userId: string): Promise<Workspace[]> {
    return this.repository.findByUserId(userId);
  }

  async getWorkspace(workspaceId: string, userId: string): Promise<Workspace> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    const workspace = await this.repository.findById(workspaceId);
    if (!workspace) {
      throw errors.notFound('Workspace not found', 'WORKSPACE_NOT_FOUND');
    }

    return workspace;
  }

  async getWorkspaceWithMembers(workspaceId: string, userId: string): Promise<{ workspace: Workspace & { members: MemberWithUser[] } }> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    const workspace = await this.repository.findById(workspaceId);
    if (!workspace) {
      throw errors.notFound('Workspace not found', 'WORKSPACE_NOT_FOUND');
    }

    const members = await this.repository.getMembersWithUsers(workspaceId);

    return {
      workspace: {
        ...workspace,
        members,
      },
    };
  }

  async createWorkspace(userId: string, input: CreateWorkspaceInput): Promise<{ workspace: Workspace }> {
    const workspace = await this.repository.create(userId, {
      name: input.name,
      slug: this.generateSlug(input.name),
    });

    // Seed default categories
    await this.transactionsService.seedWorkspaceCategories(workspace.id);

    await this.audit.logAction(workspace.id, userId, 'CREATE', 'WORKSPACE', workspace.id);

    return { workspace };
  }

  async updateWorkspace(workspaceId: string, userId: string, input: UpdateWorkspaceInput): Promise<{ workspace: Workspace }> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    // Only owners and admins can update workspace
    if (member.role !== 'owner' && member.role !== 'admin') {
      throw errors.forbidden('Only owners and admins can update workspace', 'INSUFFICIENT_PERMISSIONS');
    }

    const workspace = await this.repository.update(workspaceId, input);
    if (!workspace) {
      throw errors.notFound('Workspace not found', 'WORKSPACE_NOT_FOUND');
    }

    await this.audit.logAction(workspaceId, userId, 'UPDATE', 'WORKSPACE', workspaceId);

    return { workspace };
  }

  async deleteWorkspace(workspaceId: string, userId: string): Promise<void> {
    // Only owners can delete workspace
    const isOwner = await this.repository.isOwner(workspaceId, userId);
    if (!isOwner) {
      throw errors.forbidden('Only workspace owners can delete workspace', 'INSUFFICIENT_PERMISSIONS');
    }

    await this.repository.delete(workspaceId);
    await this.audit.logAction(workspaceId, userId, 'DELETE', 'WORKSPACE', workspaceId);
  }

  async acceptInvite(workspaceId: string, userId: string): Promise<{ member: WorkspaceMember }> {
    const member = await this.repository.acceptInvite(workspaceId, userId);
    if (!member) {
      throw errors.notFound('Invitation not found', 'INVITATION_NOT_FOUND');
    }

    await this.audit.logAction(workspaceId, userId, 'ACCEPT_INVITE', 'WORKSPACE', workspaceId);

    return { member };
  }

  async inviteMember(workspaceId: string, invitedByUserId: string, input: InviteMemberInput): Promise<void> {
    // Verify inviter is a member
    const inviter = await this.repository.findMember(workspaceId, invitedByUserId);
    if (!inviter) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    // Only owners and admins can invite
    if (inviter.role !== 'owner' && inviter.role !== 'admin') {
      throw errors.forbidden('Only owners and admins can invite members', 'INSUFFICIENT_PERMISSIONS');
    }

    // Find user by email
    const existingMember = await this.repository.findMemberByEmail(workspaceId, input.email);
    if (existingMember) {
      throw errors.conflict('User is already a member of this workspace', 'MEMBER_ALREADY_EXISTS');
    }

    // Find user by email in the system
    const user = await this.authRepository.findByEmail(input.email);
    if (!user) {
      throw errors.notFound('User with this email not found', 'USER_NOT_FOUND');
    }

    // Get workspace details for email
    const workspace = await this.repository.findById(workspaceId);
    if (!workspace) {
      throw errors.notFound('Workspace not found', 'WORKSPACE_NOT_FOUND');
    }

    // Get inviter's name for email
    const inviterUser = await this.authRepository.findById(invitedByUserId);

    // Add member to workspace (Pending)
    await this.repository.addMember(workspaceId, user.id, input.role, invitedByUserId);

    // Audit log
    await this.audit.logAction(workspaceId, invitedByUserId, 'INVITE_MEMBER', 'USER', user.id);

    // Send invitation email
    await emailQueue.sendWorkspaceInvitation(
      input.email,
      workspace.name,
      inviterUser?.firstName || inviterUser?.email || 'A team member',
      workspaceId
    );
  }

  async updateMemberRole(workspaceId: string, userId: string, targetUserId: string, input: UpdateMemberRoleInput): Promise<void> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    // Only owners and admins can update roles
    if (member.role !== 'owner' && member.role !== 'admin') {
      throw errors.forbidden('Only owners and admins can update member roles', 'INSUFFICIENT_PERMISSIONS');
    }

    // Cannot change owner role
    const isTargetOwner = await this.repository.isOwner(workspaceId, targetUserId);
    if (isTargetOwner) {
      throw errors.forbidden('Cannot change owner role', 'CANNOT_CHANGE_OWNER');
    }

    await this.repository.updateMemberRole(workspaceId, targetUserId, input.role);
    await this.audit.logAction(workspaceId, userId, 'UPDATE_MEMBER_ROLE', 'USER', targetUserId);
  }

  async removeMember(workspaceId: string, userId: string, targetUserId: string): Promise<void> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    // Only owners and admins can remove members
    if (member.role !== 'owner' && member.role !== 'admin') {
      throw errors.forbidden('Only owners and admins can remove members', 'INSUFFICIENT_PERMISSIONS');
    }

    // Cannot remove owner
    const isTargetOwner = await this.repository.isOwner(workspaceId, targetUserId);
    if (isTargetOwner) {
      throw errors.forbidden('Cannot remove workspace owner', 'CANNOT_REMOVE_OWNER');
    }

    // Cannot remove yourself
    if (targetUserId === userId) {
      throw errors.badRequest('Cannot remove yourself from workspace', 'CANNOT_REMOVE_SELF');
    }

    await this.repository.removeMember(workspaceId, targetUserId);
    await this.audit.logAction(workspaceId, userId, 'REMOVE_MEMBER', 'USER', targetUserId);
  }

  async getMembers(workspaceId: string, userId: string): Promise<{ members: MemberWithUser[] }> {
    // Verify user is a member
    const member = await this.repository.findMember(workspaceId, userId);
    if (!member) {
      throw errors.forbidden('You are not a member of this workspace', 'NOT_WORKSPACE_MEMBER');
    }

    const members = await this.repository.getMembersWithUsers(workspaceId);
    return { members };
  }

  // Private helpers

  private generateSlug(name: string): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]/g, '-');
    return `${base}-${Math.random().toString(36).substring(2, 6)}`;
  }
}
