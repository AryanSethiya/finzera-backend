import { exactCache } from './exact-cache.js';
import { semanticCache } from './semantic-cache.js';
import { logger } from '../../../utils/logger.js';
import { nl2sqlPublisher } from '../../../queues/nl2sql-publisher.js';

/**
 * Global Manager for NL2SQL Cache
 */
export const NL2SQLCacheManager = {
  /**
   * Purge all cache related to a workspace
   * Should be called when data in the workspace changes (transactions, categories, etc.)
   */
  async purgeWorkspace(workspaceId: string, userId: string = 'system'): Promise<void> {
    try {
      // Offload to background worker for performance
      logger.info({ workspaceId }, 'Queueing NL2SQL cache purge for workspace');
      
      await nl2sqlPublisher.logCachePurge(workspaceId, userId);
      
      // We still do a direct purge as a best effort synchronous step 
      // but the worker will ensure it's fully cleared across instances
      await Promise.allSettled([
        exactCache.invalidateWorkspace(workspaceId),
        semanticCache.invalidateWorkspace(workspaceId)
      ]);
    } catch (error) {
      logger.warn({ err: error, workspaceId }, 'Failed to initiate workspace cache purge');
    }
  }
};
