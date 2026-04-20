/**
 * Exact Match Cache (Tier 1)
 *
 * Key pattern: nl2sql:exact:{workspaceId}:{syncHash}:{queryHash}
 * TTL: 5 minutes (configurable)
 *
 * Uses SHA256 hash of normalized query for exact matching.
 * Includes workspace sync hash to prevent stale data.
 */

import { Redis } from 'ioredis';
import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';
import crypto from 'crypto';
import { getWorkspaceSyncHash } from './sync-hash.js';

export interface NL2SQLCachedResult {
  sql: string;
  explanation: string;
  data: unknown[];
  cachedAt: string;
  cacheType: 'exact';
}

export class ExactCache {
  private redis: Redis | null = null;
  private connected = false;
  private readonly ttlSeconds: number;

  constructor() {
    this.ttlSeconds = config.nl2sql.cacheTtlSeconds;
    this.init();
  }

  private async init(): Promise<void> {
    try {
      const redisUrl = config.app.nodeEnv === 'test' ? undefined : (process.env.REDIS_URL || 'redis://localhost:6379');
      this.redis = redisUrl ? new Redis(redisUrl) : new Redis();

      this.redis.on('connect', () => {
        this.connected = true;
        logger.debug('Redis exact cache connected');
      });

      this.redis.on('error', (err) => {
        this.connected = false;
        logger.warn({ err }, 'Redis exact cache connection error');
      });

      this.redis.on('close', () => {
        this.connected = false;
      });
    } catch (error) {
      logger.warn({ err: error }, 'Failed to initialize Redis exact cache');
      this.connected = false;
    }
  }

  /**
   * Normalize query for consistent hashing
   */
  private normalizeQuery(query: string): string {
    return query
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[^\w\s?]/g, ''); // Remove punctuation except spaces and ?
  }

  /**
   * Generate cache key with sync hash
   */
  private async getCacheKey(workspaceId: string, query: string): Promise<string> {
    const normalized = this.normalizeQuery(query);
    const queryHash = crypto.createHash('sha256').update(normalized).digest('hex');
    const syncHash = await getWorkspaceSyncHash(workspaceId);

    return `nl2sql:exact:${workspaceId}:${syncHash}:${queryHash}`;
  }

  /**
   * Get cached result
   */
  async get(workspaceId: string, query: string): Promise<NL2SQLCachedResult | null> {
    if (!this.redis || !this.connected) {
      return null;
    }

    try {
      const key = await this.getCacheKey(workspaceId, query);
      const cached = await this.redis.get(key);

      if (!cached) {
        return null;
      }

      const result = JSON.parse(cached) as NL2SQLCachedResult;
      logger.debug({ workspaceId, query, cacheType: 'exact' }, 'Exact cache hit');

      return result;
    } catch (error) {
      logger.warn({ err: error, workspaceId, query }, 'Exact cache get failed');
      return null;
    }
  }

  /**
   * Cache a result
   */
  async set(workspaceId: string, query: string, result: Omit<NL2SQLCachedResult, 'cachedAt' | 'cacheType'>): Promise<void> {
    if (!this.redis || !this.connected) {
      return;
    }

    try {
      const key = await this.getCacheKey(workspaceId, query);
      const cachedResult: NL2SQLCachedResult = {
        ...result,
        cachedAt: new Date().toISOString(),
        cacheType: 'exact',
      };

      await this.redis.setex(key, this.ttlSeconds, JSON.stringify(cachedResult));
      logger.debug({ workspaceId, query, ttl: this.ttlSeconds, cacheType: 'exact' }, 'Exact cache set');
    } catch (error) {
      logger.warn({ err: error, workspaceId, query }, 'Exact cache set failed');
    }
  }

  /**
   * Invalidate cache for a specific query
   */
  async invalidate(workspaceId: string, query: string): Promise<void> {
    if (!this.redis || !this.connected) {
      return;
    }

    try {
      const key = await this.getCacheKey(workspaceId, query);
      await this.redis.del(key);
      logger.debug({ workspaceId, query, cacheType: 'exact' }, 'Exact cache invalidated');
    } catch (error) {
      logger.warn({ err: error, workspaceId, query }, 'Exact cache invalidate failed');
    }
  }

  /**
   * Invalidate all exact cache for a workspace (on sync hash change)
   * Note: This happens automatically when sync hash changes
   */
  async invalidateWorkspace(workspaceId: string): Promise<void> {
    if (!this.redis || !this.connected) {
      return;
    }

    try {
      const pattern = `nl2sql:exact:${workspaceId}:*`;
      const keys = await this.redis.keys(pattern);

      if (keys.length > 0) {
        await this.redis.del(...keys);
        logger.info({ workspaceId, count: keys.length, cacheType: 'exact' }, 'Workspace exact cache invalidated');
      }
    } catch (error) {
      logger.warn({ err: error, workspaceId }, 'Workspace exact cache invalidate failed');
    }
  }

  /**
   * Check if cache is connected
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Close Redis connection
   */
  async close(): Promise<void> {
    if (this.redis) {
      await this.redis.quit();
      this.connected = false;
    }
  }
}

// Singleton instance
export const exactCache = new ExactCache();
