/**
 * Soft-launch plan quotas (Gemini free-tier protection).
 * Counts NL2SQL analytics rows for the UTC day.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '@db/connection.js';
import { nl2sqlAnalytics, workspaces } from '@db/schema/core.js';
import { HttpError } from '@utils/http-error.js';
import { config } from '@config/index.js';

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
