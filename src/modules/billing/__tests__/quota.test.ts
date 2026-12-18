/**
 * Daily NL2SQL quota: the counter logic with an in-memory store, then the
 * real Redis store and the plan lookup against the test database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../../app.js';
import { closeDbConnection } from '../../../db/connection.js';
import { cleanupUser, registerTestUser, type TestUser } from '../../../test/helpers.js';
import { config } from '../../../config/index.js';
import { quotaKey, reserve, RedisQuotaStore, type QuotaStore } from '../quota-counter.js';
import { reserveNl2sqlQuota } from '../plan-quotas.js';

class MemoryStore implements QuotaStore {
  values = new Map<string, number>();
  async increment(key: string): Promise<number> {
    const v = (this.values.get(key) ?? 0) + 1;
    this.values.set(key, v);
    return v;
  }
  async decrement(key: string): Promise<number> {
    const v = (this.values.get(key) ?? 0) - 1;
    this.values.set(key, v);
    return v;
  }
  async get(key: string): Promise<number> {
    return this.values.get(key) ?? 0;
  }
}

const WS = '33333333-3333-3333-3333-333333333333';
const NOW = new Date('2026-12-18T23:30:00Z');

describe('quota counter', () => {
  it('keys by workspace and UTC day', () => {
    expect(quotaKey(WS, NOW)).toBe(`nl2sql:quota:${WS}:2026-12-18`);
    expect(quotaKey(WS, new Date('2026-12-19T00:00:01Z'))).toBe(`nl2sql:quota:${WS}:2026-12-19`);
  });

  it('allows up to the limit, then refuses without counting the refused request', async () => {
    const store = new MemoryStore();
    for (let i = 1; i <= 3; i++) {
      expect((await reserve(store, WS, 3, NOW))?.used).toBe(i);
    }
    expect(await reserve(store, WS, 3, NOW)).toBeNull();
    expect(await store.get(quotaKey(WS, NOW))).toBe(3);
  });

  it('is atomic under parallel requests', async () => {
    const store = new MemoryStore();
    const results = await Promise.all(Array.from({ length: 10 }, () => reserve(store, WS, 4, NOW)));
    expect(results.filter(Boolean)).toHaveLength(4);
  });

  it('refund gives the unit back once', async () => {
    const store = new MemoryStore();
    const r = await reserve(store, WS, 5, NOW);
    await r?.refund();
    await r?.refund();
    expect(await store.get(quotaKey(WS, NOW))).toBe(0);
  });

  it('unlimited plans still count usage', async () => {
    const store = new MemoryStore();
    expect((await reserve(store, WS, null, NOW))?.used).toBe(1);
  });
});

describe('reserveNl2sqlQuota (Redis + database)', () => {
  let app: Express;
  let user: TestUser;
  const store = new RedisQuotaStore();

  beforeAll(async () => {
    app = createApp();
    user = await registerTestUser(app, 'quota');
  });

  afterAll(async () => {
    if (user?.userId) await cleanupUser(user.userId);
    await closeDbConnection();
  });

  it('blocks the free plan after its daily limit with 429', async () => {
    const limit = config.billing.freeNl2sqlPerDay;
    for (let i = 1; i <= limit; i++) {
      const q = await reserveNl2sqlQuota(user.workspaceId, store);
      expect(q).toMatchObject({ plan: 'free', used: i, limit });
    }
    await expect(reserveNl2sqlQuota(user.workspaceId, store)).rejects.toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
    });
  });

  it('a refund (cache hit) frees one slot again', async () => {
    const limit = config.billing.freeNl2sqlPerDay;
    const key = quotaKey(user.workspaceId);
    expect(await store.get(key)).toBe(limit);
    await store.decrement(key); // as if the last answer had been a cache hit
    const q = await reserveNl2sqlQuota(user.workspaceId, store);
    expect(q.used).toBe(limit);
  });
});
