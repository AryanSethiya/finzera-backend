import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.js';
import { errors } from '../../utils/http-error.js';

/**
 * CRITICAL: Multi-tenancy enforcement middleware
 *
 * This middleware ensures that every request has a workspace_id
 * and extracts it for use in controllers/repositories.
 *
 * NEVER bypass this middleware for workspace-scoped operations.
 */
export function workspaceEnforcer(
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): void {
  // Skip for auth endpoints that don't require workspace
  const skipPaths = [
    '/auth/register',
    '/auth/login',
    '/auth/refresh',
    '/auth/forgot',
    '/auth/reset',
    '/workspaces', // POST to create workspace
  ];

  if (skipPaths.some(path => req.path.includes(path))) {
    return next();
  }

  // For workspace-specific routes, extract workspace_id from params
  if (req.params.workspaceId) {
    // Verify user has access to this workspace (done in service layer)
    req.workspaceId = req.params.workspaceId;
    return next();
  }

  // Fall back to workspace from JWT (for default workspace)
  if (req.user?.workspaceId) {
    req.workspaceId = req.user.workspaceId;
    return next();
  }

  // No workspace context - reject the request
  next(
    errors.forbidden(
      'Workspace context required. Please select a workspace first.',
      'WORKSPACE_REQUIRED'
    )
  );
}

// Extend AuthRequest to include workspaceId
declare module './auth.js' {
  interface AuthRequest {
    workspaceId?: string;
  }
}
