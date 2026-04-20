import { Router } from 'express';
import { authMiddleware } from '../../core/middleware/auth.js';
import {
  listWorkspaces,
  getWorkspace,
  getWorkspaceWithMembers,
  createWorkspace,
  updateWorkspace,
  deleteWorkspace,
  getMembers,
  inviteMember,
  acceptInvite,
  updateMemberRole,
  removeMember,
} from './workspace.controller.js';

export const workspaceRoutes = Router();

// All workspace routes require authentication
workspaceRoutes.use(authMiddleware);

// Workspace CRUD
workspaceRoutes.get('/', listWorkspaces);
workspaceRoutes.post('/', createWorkspace);
workspaceRoutes.get('/:id', getWorkspace);
workspaceRoutes.get('/:id/members', getWorkspaceWithMembers);
workspaceRoutes.put('/:id', updateWorkspace);
workspaceRoutes.delete('/:id', deleteWorkspace);

// Member management
workspaceRoutes.get('/:id/members', getMembers);
workspaceRoutes.post('/:id/invite', inviteMember);
workspaceRoutes.post('/:id/accept-invite', acceptInvite);
workspaceRoutes.put('/:id/members/:userId', updateMemberRole);
workspaceRoutes.delete('/:id/members/:userId', removeMember);
