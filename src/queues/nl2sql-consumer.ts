/**
 * NL2SQL Event Consumer
 *
 * Consumes events from RabbitMQ queues for:
 * - Analytics aggregation
 * - LangSmith trace streaming
 * - Error alerting
 * - Training data collection
 */

import { Channel, ConsumeMessage } from 'amqplib';
import { db } from '@db/connection.js';
import { nl2sqlAnalytics, nl2sqlExamples } from '@db/schema/core.js';
import { logger } from '@utils/logger.js';
import { exactCache } from '../modules/nl2sql/cache/exact-cache.js';
import { semanticCache } from '../modules/nl2sql/cache/semantic-cache.js';
import { NL2SQLQueue, NL2SQLEvent } from './nl2sql-queue.js';
import { config } from '@config/index.js';
import { sql } from 'drizzle-orm';

export class NL2SQLEventConsumer {
  private channel: Channel | null = null;
  private connected = false;

  /**
   * Initialize consumer with channel
   */
  async setChannel(channel: Channel): Promise<void> {
    this.channel = channel;
    this.connected = true;

    // Start consuming from all queues
    await this.startConsuming();
  }

  /**
   * Start consuming from all NL2SQL queues
   */
  private async startConsuming(): Promise<void> {
    if (!this.channel) {
      logger.error('Cannot start NL2SQL consumer: channel not initialized');
      return;
    }

    const queues = Object.values(NL2SQLQueue);

    for (const queue of queues) {
      await this.channel.consume(
        queue,
        async (msg: ConsumeMessage | null) => {
          if (!msg) return;

          try {
            const event = JSON.parse(msg.content.toString()) as NL2SQLEvent;
            await this.handleEvent(event);
            this.channel?.ack(msg);
          } catch (error) {
            logger.error({ err: error, queue }, 'Failed to process NL2SQL event');
            // Don't nack - just log the error to avoid infinite requeue loops
            this.channel?.ack(msg);
          }
        },
        { noAck: false }
      );

      logger.info({ queue }, 'NL2SQL consumer started');
    }
  }

  /**
   * Handle incoming event
   */
  private async handleEvent(event: NL2SQLEvent): Promise<void> {
    switch (event.eventType) {
      case NL2SQLQueue.SQL_EXECUTED:
        await this.handleSQLExecuted(event);
        break;

      case NL2SQLQueue.SQL_GENERATED:
        await this.handleSQLGenerated(event);
        break;

      case NL2SQLQueue.ERROR:
        await this.handleError(event);
        break;

      case NL2SQLQueue.FALLBACK_TRIGGERED:
        await this.handleFallbackTriggered(event);
        break;

      case NL2SQLQueue.SECURITY_VIOLATION:
        await this.handleSecurityViolation(event);
        break;

      case NL2SQLQueue.FEEDBACK_RECEIVED:
        await this.handleFeedback(event);
        break;

      case NL2SQLQueue.CACHE_PURGE:
        await this.handleCachePurge(event);
        break;

      default:
        // For other events, just log to analytics
        await this.logToAnalytics(event);
    }
  }

  /**
   * Handle feedback event
   */
  private async handleFeedback(event: NL2SQLEvent): Promise<void> {
    const data = event.data as { helpful?: boolean; correction?: string; feedbackType?: string };

    await this.logToAnalytics(event);

    logger.info(
      {
        traceId: event.traceId,
        workspaceId: event.workspaceId,
        helpful: data.helpful,
        correction: data.correction,
      },
      'NL2SQL feedback received'
    );

    // If correction provided, update the example
    if (data.correction) {
      await this.processCorrection(event, data.correction);
    }
  }

  /**
   * Process user correction for training
   */
  private async processCorrection(event: NL2SQLEvent, correction: string): Promise<void> {
    try {
      // Fetch original query from analytics
      const analyticsResult = await db.execute(sql`
        SELECT natural_query, generated_sql
        FROM nl2sql_analytics
        WHERE trace_id = ${event.traceId}
        LIMIT 1
      `);

      const row = analyticsResult[0] as { natural_query: string; generated_sql: string } | undefined;
      if (row && row.natural_query) {
        // Add corrected example to the database
        await db.insert(nl2sqlExamples).values({
          workspaceId: event.workspaceId,
          naturalQuery: row.natural_query,
          generatedSql: correction,
          explanation: 'User-corrected query',
          isVerified: false,
          successCount: 0,
        });

        logger.info({ traceId: event.traceId }, 'User correction saved as example');
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn({ traceId: event.traceId, error: err.message }, 'Failed to process correction');
    }
  }

  /**
   * Handle cache purge event
   */
  private async handleCachePurge(event: NL2SQLEvent): Promise<void> {
    logger.info({ workspaceId: event.workspaceId }, 'Worker: Purging workspace cache');
    
    await Promise.allSettled([
      exactCache.invalidateWorkspace(event.workspaceId),
      semanticCache.invalidateWorkspace(event.workspaceId)
    ]);
  }

  /**
   * Handle SQL executed event
   */
  private async handleSQLExecuted(event: NL2SQLEvent): Promise<void> {
    const data = event.data as { sql?: string; rowCount?: number; error?: string };

    await this.logToAnalytics(event);

    // Log success/failure
    if (data.error) {
      logger.warn(
        {
          traceId: event.traceId,
          workspaceId: event.workspaceId,
          sql: data.sql,
          error: data.error,
        },
        'NL2SQL query execution failed'
      );
    } else {
      logger.debug(
        {
          traceId: event.traceId,
          workspaceId: event.workspaceId,
          rowCount: data.rowCount,
        },
        'NL2SQL query executed successfully'
      );
    }
  }

  /**
   * Handle SQL generated event - stream to LangSmith
   */
  private async handleSQLGenerated(event: NL2SQLEvent): Promise<void> {
    await this.logToAnalytics(event);

    // Stream to LangSmith if configured
    if (config.langchain.apiKey && config.langchain.tracingV2) {
      try {
        // Note: LangSmith streaming would happen here via their SDK
        // For now, just log that we would stream
        logger.debug(
          {
            traceId: event.traceId,
            tokenCount: event.metadata.tokenCount,
          },
          'NL2SQL event would be streamed to LangSmith'
        );
      } catch (error) {
        logger.warn({ err: error }, 'Failed to stream to LangSmith');
      }
    }
  }

  /**
   * Handle error event - check for alerting
   */
  private async handleError(event: NL2SQLEvent): Promise<void> {
    await this.logToAnalytics(event);

    const data = event.data as { error?: string };

    // Alert if this is a critical error (after all retries)
    if (event.metadata.attemptCount >= 3) {
      logger.error(
        {
          traceId: event.traceId,
          workspaceId: event.workspaceId,
          userId: event.userId,
          error: data.error,
          attemptCount: event.metadata.attemptCount,
        },
        'NL2SQL critical error after all retries'
      );

      // Send to Slack if configured
      if (config.alerting.slackWebhookUrl) {
        await this.sendSlackAlert(event);
      }
    }
  }

  /**
   * Handle fallback triggered event - collect for training
   */
  private async handleFallbackTriggered(event: NL2SQLEvent): Promise<void> {
    await this.logToAnalytics(event);

    const data = event.data as { query?: string; reason?: string };

    logger.info(
      {
        traceId: event.traceId,
        workspaceId: event.workspaceId,
        query: data.query,
        reason: data.reason,
      },
      'NL2SQL fallback triggered - collecting for training'
    );

    // Collect for training data
    await this.collectForTraining(event);
  }

  /**
   * Handle security violation event
   */
  private async handleSecurityViolation(event: NL2SQLEvent): Promise<void> {
    const data = event.data as { query?: string; violationType?: string };

    logger.warn(
      {
        traceId: event.traceId,
        workspaceId: event.workspaceId,
        userId: event.userId,
        violationType: data.violationType,
        query: data.query,
      },
      'NL2SQL security violation detected'
    );

    // Always alert on security violations
    if (config.alerting.slackWebhookUrl) {
      await this.sendSlackAlert(event, true);
    }
  }

  /**
   * Log event to analytics table
   */
  private async logToAnalytics(event: NL2SQLEvent): Promise<void> {
    try {
      await db.insert(nl2sqlAnalytics).values({
        traceId: event.traceId,
        workspaceId: event.workspaceId,
        userId: event.userId,
        naturalQuery: (event.data.query as string) ?? '',
        generatedSql: (event.data.sql as string) ?? null,
        executionSuccess: event.eventType === NL2SQLQueue.SQL_EXECUTED && !(event.data as { error?: string }).error,
        latencyMs: event.metadata.latencyMs,
        tokenCount: event.metadata.tokenCount ?? null,
        llmModel: event.metadata.model || null,
        fallbackUsed: event.metadata.fallbackUsed,
        cacheHit: event.metadata.cacheHit,
        cacheType: event.metadata.cacheType ?? null,
        attemptCount: event.metadata.attemptCount,
        errorMessage: (event.data.error as string) ?? null,
        createdAt: new Date(event.timestamp),
      });
    } catch (error) {
      logger.warn({ err: error }, 'Failed to log NL2SQL event to analytics');
    }
  }

  /**
   * Collect failed query for training data
   */
  private async collectForTraining(event: NL2SQLEvent): Promise<void> {
    // This would insert into a training_data table for later fine-tuning
    // For now, just log
    logger.debug({ traceId: event.traceId }, 'Collected query for training data');
  }

  /**
   * Send Slack alert
   */
  private async sendSlackAlert(event: NL2SQLEvent, isSecurity = false): Promise<void> {
    const data = event.data as Record<string, unknown>;

    const payload = {
      text: isSecurity
        ? `🚨 NL2SQL Security Violation`
        : `⚠️ NL2SQL Critical Error`,
      attachments: [
        {
          color: isSecurity ? 'danger' : 'warning',
          fields: [
            { title: 'Workspace', value: event.workspaceId, short: true },
            { title: 'User', value: event.userId, short: true },
            { title: 'Query', value: String(data.query ?? 'N/A'), short: false },
            { title: 'Error/Type', value: String(data.error ?? data.violationType ?? 'Unknown'), short: false },
            { title: 'Trace ID', value: event.traceId, short: false },
          ],
        },
      ],
    };

    try {
      if (config.alerting.slackWebhookUrl) {
        await fetch(config.alerting.slackWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });

        logger.info({ traceId: event.traceId }, 'Slack alert sent');
      }
    } catch (error) {
      logger.warn({ err: error }, 'Failed to send Slack alert');
    }
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Close consumer
   */
  async close(): Promise<void> {
    this.connected = false;
    // Don't close channel - it's managed by the worker
  }
}

// Singleton instance
export const nl2sqlConsumer = new NL2SQLEventConsumer();
