/**
 * Atomic daily NL2SQL usage counter in Redis.
 *
 * One key per workspace per UTC day: nl2sql:quota:<workspaceId>:<YYYY-MM-DD>.
 * INCR is atomic, so parallel requests cannot all slip under the limit the way
 * "count rows, then run" could. Keys expire after two days.
 */

import { Redis } from 'ioredis';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';

export interface QuotaStore {
  /** Increment and return the new value; sets expiry on the key. */
  increment(key: string, ttlSeconds: number): Promise<number>;
  decrement(key: string): Promise<number>;
  get(key: string): Promise<number>;
}

const TTL_SECONDS = 2 * 24 * 60 * 60;

export function quotaKey(workspaceId: string, now: Date = new Date()): string {
  return `nl2sql:quota:${workspaceId}:${now.toISOString().slice(0, 10)}`;
}

export class RedisQuotaStore implements QuotaStore {
  private client: Redis | null = null;

  private redis(): Redis {
    if (!this.client) {
      // Fail fast when Redis is down instead of retrying a command for long.
      this.client = new Redis(config.redis.url, {
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
      });
      this.client.on('error', (err) => logger.warn({ err: err.message }, 'Quota Redis error'));
    }
    return this.client;
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const result = await this.redis().multi().incr(key).expire(key, ttlSeconds).exec();
    const [err, value] = result?.[0] ?? [new Error('empty MULTI result'), null];
    if (err) throw err;
    return Number(value);
  }

  async decrement(key: string): Promise<number> {
    return this.redis().decr(key);
  }

  async get(key: string): Promise<number> {
    return Number((await this.redis().get(key)) ?? 0);
  }
}

export interface Reservation {
  /** Usage today including this request */
  used: number;
  /** Give the unit back (e.g. the answer came from cache and cost nothing). */
  refund: () => Promise<void>;
}

/**
 * Take one unit of today's quota. Returns null when the limit is already
 * reached (and leaves the counter unchanged).
 */
export async function reserve(
  store: QuotaStore,
  workspaceId: string,
  limit: number | null,
  now: Date = new Date()
): Promise<Reservation | null> {
  const key = quotaKey(workspaceId, now);
  const used = await store.increment(key, TTL_SECONDS);

  if (limit !== null && used > limit) {
    await store.decrement(key);
    return null;
  }

  let refunded = false;
  return {
    used,
    refund: async () => {
      if (refunded) return;
      refunded = true;
      try {
        await store.decrement(key);
      } catch (err) {
        logger.warn({ err, workspaceId }, 'Quota refund failed');
      }
    },
  };
}

export const quotaStore: QuotaStore = new RedisQuotaStore();

export const QUOTA_TTL_SECONDS = TTL_SECONDS;
