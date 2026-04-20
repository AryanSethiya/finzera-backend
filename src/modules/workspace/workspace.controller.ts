import { Response } from 'express';
import { WorkspaceService } from './workspace.service.js';
import { AuthRequest } from '../../core/middleware/auth.js';
import {
  createWorkspaceSchema,
  updateWorkspaceSchema,
  inviteMemberSchema,
  updateMemberRoleSchema,
} from './workspace.schema.js';
import { asyncHandler } from '../../utils/async-handler.js';

const workspaceService = new WorkspaceService();

export const listWorkspaces = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const workspaces = await workspaceService.getUserWorkspaces(req.user.userId);
  res.status(200).json({ workspaces });
});

export const getWorkspace = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const workspace = await workspaceService.getWorkspace(id, req.user.userId);
  res.status(200).json({ workspace });
});

export const getWorkspaceWithMembers = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const result = await workspaceService.getWorkspaceWithMembers(id, req.user.userId);
  res.status(200).json(result);
});

export const createWorkspace = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = createWorkspaceSchema.parse(req.body);
  const result = await workspaceService.createWorkspace(req.user.userId, input);
  res.status(201).json(result);
});

export const updateWorkspace = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const input = updateWorkspaceSchema.parse(req.body);
  const result = await workspaceService.updateWorkspace(id, req.user.userId, input);
  res.status(200).json(result);
});

export const deleteWorkspace = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  await workspaceService.deleteWorkspace(id, req.user.userId);
  res.status(200).json({ message: 'Workspace deleted successfully' });
});

export const getMembers = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const result = await workspaceService.getMembers(id, req.user.userId);
  res.status(200).json(result);
});

export const inviteMember = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const input = inviteMemberSchema.parse(req.body);
  await workspaceService.inviteMember(id, req.user.userId, input);
  res.status(200).json({ message: 'Invitation sent successfully' });
});

export const acceptInvite = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const result = await workspaceService.acceptInvite(id, req.user.userId);
  res.status(200).json(result);
});

export const updateMemberRole = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id: workspaceId, userId: targetUserId } = req.params;
  const input = updateMemberRoleSchema.parse(req.body);
  await workspaceService.updateMemberRole(workspaceId, req.user.userId, targetUserId, input);
  res.status(200).json({ message: 'Member role updated successfully' });
});

export const removeMember = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id: workspaceId, userId: targetUserId } = req.params;
  await workspaceService.removeMember(workspaceId, req.user.userId, targetUserId);
  res.status(200).json({ message: 'Member removed successfully' });
});
