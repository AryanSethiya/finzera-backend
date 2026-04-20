import Redis from 'ioredis';
import { config } from '../config/index.js';
import { logger } from './logger.js';

const CACHE_TTL = 5 * 60; // 5 minutes in seconds

class CacheService {
  private client: Redis | null = null;
  private connected = false;

  constructor() {
    this.init();
  }

  private async init(): Promise<void> {
    try {
      const redisUrl = config.app.nodeEnv === 'test' ? undefined : (process.env.REDIS_URL || 'redis://localhost:6379');
      this.client = redisUrl ? new Redis(redisUrl) : new Redis();

      this.client.on('connect', () => {
        this.connected = true;
        logger.debug('Redis connected');
      });

      this.client.on('error', (err) => {
        this.connected = false;
        logger.warn({ err }, 'Redis connection error - caching disabled');
      });

      this.client.on('close', () => {
        this.connected = false;
      });
    } catch (error) {
      logger.warn({ err: error }, 'Failed to initialize Redis - caching disabled');
      this.connected = false;
    }
  }

  async get<T>(key: string): Promise<T | null> {
    if (!this.client || !this.connected) {
      return null;
    }

    try {
      const data = await this.client.get(key);
      if (!data) {
        return null;
      }
      return JSON.parse(data) as T;
    } catch (error) {
      logger.warn({ err: error, key }, 'Cache get failed');
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number = CACHE_TTL): Promise<void> {
    if (!this.client || !this.connected) {
      return;
    }

    try {
      await this.client.setex(key, ttlSeconds, JSON.stringify(value));
    } catch (error) {
      logger.warn({ err: error, key }, 'Cache set failed');
    }
  }

  async del(key: string): Promise<void> {
    if (!this.client || !this.connected) {
      return;
    }

    try {
      await this.client.del(key);
    } catch (error) {
      logger.warn({ err: error, key }, 'Cache delete failed');
    }
  }

  async invalidatePattern(pattern: string): Promise<void> {
    if (!this.client || !this.connected) {
      return;
    }

    try {
      const keys = await this.client.keys(pattern);
      if (keys.length > 0) {
        await this.client.del(...keys);
      }
    } catch (error) {
      logger.warn({ err: error, pattern }, 'Cache pattern invalidation failed');
    }
  }

  // Cache keys
  static userKey(userId: string): string {
    return `user:${userId}`;
  }

  static workspaceKey(workspaceId: string): string {
    return `workspace:${workspaceId}`;
  }

  static userWorkspacesKey(userId: string): string {
    return `user:${userId}:workspaces`;
  }

  static workspaceMembersKey(workspaceId: string): string {
    return `workspace:${workspaceId}:members`;
  }

  // Helper to invalidate user-related cache
  async invalidateUser(userId: string): Promise<void> {
    await this.del(CacheService.userKey(userId));
    await this.invalidatePattern(`user:${userId}:*`);
  }

  // Helper to invalidate workspace-related cache
  async invalidateWorkspace(workspaceId: string): Promise<void> {
    await this.del(CacheService.workspaceKey(workspaceId));
    await this.del(CacheService.workspaceMembersKey(workspaceId));
  }

  isConnected(): boolean {
    return this.connected;
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.quit();
      this.connected = false;
    }
  }
}

// Singleton instance
export const cache = new CacheService();
