import { Request, Response } from 'express';
import { nl2sqlRequestSchema, nl2sqlFeedbackSchema, nl2sqlHistoryQuerySchema } from './nl2sql.schema.js';
import { asyncHandler } from '@utils/async-handler.js';
import { config } from '@config/index.js';
import { HttpError } from '@utils/http-error.js';
import { OrchestratorAgent } from './ai/orchestrator.js';
import { logger } from '@utils/logger.js';
import { db } from '@db/connection.js';
import { desc, eq, sql } from 'drizzle-orm';
import { nl2sqlAnalytics } from '@db/schema/core.js';
import { NL2SQLEventPublisher } from '../../queues/nl2sql-publisher.js';
import { AuthRequest } from '../../core/middleware/auth.js';
import { reserveNl2sqlQuota } from '../billing/plan-quotas.js';

export class NL2SQLController {
  private orchestrator: OrchestratorAgent | null = null;
  private eventPublisher: NL2SQLEventPublisher | null = null;

  private getOrchestrator(): OrchestratorAgent {
    if (!this.orchestrator) {
      this.orchestrator = new OrchestratorAgent();
    }
    return this.orchestrator;
  }

  private getEventPublisher(): NL2SQLEventPublisher {
    if (!this.eventPublisher) {
      this.eventPublisher = new NL2SQLEventPublisher();
    }
    return this.eventPublisher;
  }

  /**
   * POST /api/v1/nl2sql/query
   * Convert natural language to SQL and execute (AI-powered)
   */
  query = asyncHandler(async (req: Request, res: Response) => {
    // Check if feature is enabled
    if (!config.features.nl2sql) {
      throw new HttpError(503, 'FEATURE_DISABLED', 'NL2SQL feature is disabled');
    }

    // Validate input
    const validationResult = nl2sqlRequestSchema.safeParse(req.body);
    if (!validationResult.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', validationResult.error.errors[0].message);
    }

    const { query } = validationResult.data;
    const authReq = req as AuthRequest;
    const workspaceId = authReq.user?.workspaceId;
    const userId = authReq.user?.userId;

    if (!workspaceId) {
      throw new HttpError(401, 'MISSING_WORKSPACE', 'Workspace ID not found in token');
    }

    // Counts this request now (atomically), so parallel requests cannot all pass.
    const quota = await reserveNl2sqlQuota(workspaceId);

    logger.info({ workspaceId, userId, query, quota: { plan: quota.plan, used: quota.used, limit: quota.limit } }, 'Processing AI NL2SQL query');

    // Execute through Orchestrator (handles Cache, Intent, RAG, and AI generation).
    // A failed query still counts: the model work was already spent.
    const result = await this.getOrchestrator().execute({
      query,
      workspaceId,
      userId: userId || 'anonymous',
    });

    // Cached answers are free, so they do not use up quota.
    if (result.cacheHit) {
      await quota.refund();
    }

    res.json({
      success: true,
      data: result.data,
      sql: result.sql,
      explanation: result.explanation,
      suggestions: result.suggestions,
      metadata: {
        cacheHit: result.cacheHit,
        cacheType: result.cacheType,
        latencyMs: result.latencyMs,
        fallbackUsed: result.fallbackUsed,
        tokenCount: result.tokenCount,
        quota: {
          plan: quota.plan,
          used: quota.used - (result.cacheHit ? 1 : 0),
          limit: quota.limit,
        },
      }
    });
  });

  /**
   * GET /api/v1/nl2sql/history
   * List recent NL2SQL queries for the caller's workspace
   */
  history = asyncHandler(async (req: Request, res: Response) => {
    if (!config.features.nl2sql) {
      throw new HttpError(503, 'FEATURE_DISABLED', 'NL2SQL feature is disabled');
    }

    const validationResult = nl2sqlHistoryQuerySchema.safeParse(req.query);
    if (!validationResult.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', validationResult.error.errors[0].message);
    }

    const { limit, offset } = validationResult.data;
    const authReq = req as AuthRequest;
    const workspaceId = authReq.user?.workspaceId;

    if (!workspaceId) {
      throw new HttpError(401, 'MISSING_WORKSPACE', 'Workspace ID not found in token');
    }

    const rows = await db
      .select({
        traceId: nl2sqlAnalytics.traceId,
        naturalQuery: nl2sqlAnalytics.naturalQuery,
        generatedSql: nl2sqlAnalytics.generatedSql,
        executionSuccess: nl2sqlAnalytics.executionSuccess,
        latencyMs: nl2sqlAnalytics.latencyMs,
        cacheHit: nl2sqlAnalytics.cacheHit,
        cacheType: nl2sqlAnalytics.cacheType,
        fallbackUsed: nl2sqlAnalytics.fallbackUsed,
        errorMessage: nl2sqlAnalytics.errorMessage,
        createdAt: nl2sqlAnalytics.createdAt,
      })
      .from(nl2sqlAnalytics)
      .where(eq(nl2sqlAnalytics.workspaceId, workspaceId))
      .orderBy(desc(nl2sqlAnalytics.createdAt))
      .limit(limit)
      .offset(offset);

    res.json({
      success: true,
      data: rows,
      pagination: { limit, offset, count: rows.length },
    });
  });

  /**
   * POST /api/v1/nl2sql/feedback
   * Submit feedback for a query result (thumbs up/down)
   */
  submitFeedback = asyncHandler(async (req: Request, res: Response) => {
    if (!config.features.nl2sql) {
      throw new HttpError(503, 'FEATURE_DISABLED', 'NL2SQL feature is disabled');
    }

    const validationResult = nl2sqlFeedbackSchema.safeParse(req.body);
    if (!validationResult.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', validationResult.error.errors[0].message);
    }

    const { traceId, helpful, correction, feedbackType } = validationResult.data;
    const authReq = req as AuthRequest;
    const workspaceId = authReq.user?.workspaceId;
    const userId = authReq.user?.userId;

    logger.info({ traceId, workspaceId, userId, helpful, correction }, 'Received NL2SQL feedback');

    if (!workspaceId) {
      throw new HttpError(401, 'MISSING_WORKSPACE', 'Workspace ID not found in token');
    }

    // Publish feedback event to RabbitMQ for processing
    await this.getEventPublisher().logFeedback(workspaceId, userId || 'anonymous', traceId, {
      helpful,
      correction,
      feedbackType: feedbackType || (helpful ? 'thumbs_up' : 'thumbs_down'),
    });

    // If thumbs up and we have the original query, add to examples
    if (helpful) {
      try {
        // Fetch the original query from analytics
        const analyticsResult = await db.execute(sql`
          SELECT natural_query, generated_sql
          FROM nl2sql_analytics
          WHERE trace_id = ${traceId}
          LIMIT 1
        `);

        const row = analyticsResult[0] as { natural_query: string; generated_sql: string } | undefined;
        if (row && row.natural_query && row.generated_sql) {
          // Use ExampleRetriever to ensure embeddings are generated
          const { ExampleRetriever } = await import('./ai/example-retriever.js');
          const exampleRetriever = new ExampleRetriever();
          
          await exampleRetriever.addExample(
            null, // Global example
            row.natural_query,
            row.generated_sql,
            'Automatically added via positive user feedback',
            false // Not verified yet
          );

          logger.info({ traceId }, 'Positive feedback added to examples with embeddings');
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn({ traceId, error: err.message }, 'Failed to add example from feedback');
      }
    }

    res.json({
      success: true,
      message: 'Feedback recorded successfully',
    });
  });
}

export const nl2sqlController = new NL2SQLController();
