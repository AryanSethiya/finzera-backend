import { Workspace, WorkspaceMember, User } from '../../db/schema/core.js';

export interface WorkspaceWithMembers extends Workspace {
  members: (WorkspaceMember & { user: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'> })[];
}

export interface CreateWorkspaceInput {
  name: string;
}

export interface UpdateWorkspaceInput {
  name?: string;
}

export interface InviteMemberInput {
  email: string;
  role: 'admin' | 'member' | 'viewer';
}

export interface UpdateMemberRoleInput {
  role: 'admin' | 'member' | 'viewer';
}

export interface WorkspaceResponse {
  workspace: Workspace;
}

export interface WorkspaceWithMembersResponse {
  workspace: WorkspaceWithMembers;
}

export interface WorkspaceListResponse {
  workspaces: Workspace[];
}

export interface MemberResponse {
  member: WorkspaceMember;
}

export interface MemberListResponse {
  members: (WorkspaceMember & { user: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'> })[];
}
