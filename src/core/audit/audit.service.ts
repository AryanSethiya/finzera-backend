import { Database } from '../../db/connection.js';
import { auditLogs } from '../../db/schema/core.js';
import { logger } from '../../utils/logger.js';

export class AuditService {
  constructor(private db: Database) {}

  /**
   * Log an action performed by a user in a workspace.
   * This is used for compliance, security monitoring, and debugging.
   */
  async log(data: {
    workspaceId: string;
    userId: string;
    action: string;
    resource: string;
    resourceId?: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    try {
      await this.db.insert(auditLogs).values({
        ...data,
        createdAt: new Date(),
      });
    } catch (err) {
      // We don't want audit logging failure to crash the main request,
      // but we MUST log the failure for investigation.
      logger.error({ err, auditData: data }, 'Failed to write audit log');
    }
  }

  /**
   * Helper to log common resource actions
   */
  async logAction(
    workspaceId: string, 
    userId: string, 
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'LOGIN' | 'EXPORT' | 'INVITE_MEMBER' | 'ACCEPT_INVITE' | 'REMOVE_MEMBER' | 'UPDATE_MEMBER_ROLE',
    resource: string,
    resourceId?: string,
    details?: Record<string, unknown>
  ): Promise<void> {
    return this.log({
      workspaceId,
      userId,
      action,
      resource,
      resourceId,
      details
    });
  }
}
