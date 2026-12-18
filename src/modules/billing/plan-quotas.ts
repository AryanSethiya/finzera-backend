/**
 * Soft-launch plan quotas.
 * Daily NL2SQL usage is counted atomically in Redis (quota-counter.ts). The
 * analytics-table count is only a fallback when Redis is unreachable: those
 * rows are written by a queue consumer that may not be running.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '@db/connection.js';
import { nl2sqlAnalytics, workspaces } from '@db/schema/core.js';
import { HttpError } from '@utils/http-error.js';
import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { quotaStore, reserve, type QuotaStore } from './quota-counter.js';

export type WorkspacePlan = 'free' | 'pro' | 'enterprise';

export interface PlanLimits {
  nl2sqlQueriesPerDay: number | null; // null = unlimited
  maxSeats: number | null;
  aiEnabled: boolean;
}

export const PLAN_LIMITS: Record<WorkspacePlan, PlanLimits> = {
  free: {
    nl2sqlQueriesPerDay: config.billing.freeNl2sqlPerDay,
    maxSeats: 3,
    aiEnabled: true,
  },
  pro: {
    nl2sqlQueriesPerDay: config.billing.proNl2sqlPerDay,
    maxSeats: 25,
    aiEnabled: true,
  },
  enterprise: {
    nl2sqlQueriesPerDay: null,
    maxSeats: null,
    aiEnabled: true,
  },
};

export async function getWorkspacePlan(workspaceId: string): Promise<WorkspacePlan> {
  const [row] = await db
    .select({ plan: workspaces.plan })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  return (row?.plan as WorkspacePlan) || 'free';
}

export async function countNl2sqlQueriesToday(workspaceId: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(nl2sqlAnalytics)
    .where(
      and(
        eq(nl2sqlAnalytics.workspaceId, workspaceId),
        gte(nl2sqlAnalytics.createdAt, startOfDay)
      )
    );

  return Number(row?.count ?? 0);
}

/** Throws HttpError if the workspace cannot run another NL2SQL query today */
export async function assertNl2sqlQuota(workspaceId: string): Promise<{
  plan: WorkspacePlan;
  used: number;
  limit: number | null;
}> {
  const plan = await getWorkspacePlan(workspaceId);
  const limits = PLAN_LIMITS[plan];

  if (!limits.aiEnabled) {
    throw new HttpError(403, 'AI_DISABLED', `AI features are disabled on the ${plan} plan`);
  }

  const used = await countNl2sqlQueriesToday(workspaceId);
  const limit = limits.nl2sqlQueriesPerDay;

  if (limit !== null && used >= limit) {
    throw new HttpError(
      429,
      'QUOTA_EXCEEDED',
      `Daily NL2SQL quota reached (${used}/${limit}) for ${plan} plan. Upgrade to continue.`
    );
  }

  return { plan, used, limit };
}

export interface NL2SQLQuotaReservation {
  plan: WorkspacePlan;
  /** Usage today including this request */
  used: number;
  limit: number | null;
  /** Return the unit, e.g. when the answer came from cache */
  refund: () => Promise<void>;
}

/**
 * Take one unit of today's NL2SQL quota, or throw 429 if it is used up.
 * Call refund() if the request turns out not to cost anything (cache hit).
 */
export async function reserveNl2sqlQuota(
  workspaceId: string,
  store: QuotaStore = quotaStore
): Promise<NL2SQLQuotaReservation> {
  const plan = await getWorkspacePlan(workspaceId);
  const limits = PLAN_LIMITS[plan];

  if (!limits.aiEnabled) {
    throw new HttpError(403, 'AI_DISABLED', `AI features are disabled on the ${plan} plan`);
  }

  const limit = limits.nl2sqlQueriesPerDay;

  let reservation;
  try {
    reservation = await reserve(store, workspaceId, limit);
  } catch (err) {
    // Redis down: fall back to the old best-effort check rather than blocking everyone.
    logger.warn({ err, workspaceId }, 'Quota counter unavailable, falling back to analytics count');
    const { used } = await assertNl2sqlQuota(workspaceId);
    return { plan, used: used + 1, limit, refund: async () => {} };
  }

  if (!reservation) {
    throw new HttpError(
      429,
      'QUOTA_EXCEEDED',
      `Daily NL2SQL quota reached (${limit}/${limit}) for ${plan} plan. Upgrade to continue.`
    );
  }

  return { plan, used: reservation.used, limit, refund: reservation.refund };
}
