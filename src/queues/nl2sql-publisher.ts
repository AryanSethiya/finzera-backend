/**
 * NL2SQL Event Publisher
 *
 * Publishes events to RabbitMQ for observability, analytics, and alerting
 */

import { Channel } from 'amqplib';
import { logger } from '../utils/logger.js';
import { NL2SQLQueue, NL2SQLEvent, NL2SQL_QUEUE_CONFIG } from './nl2sql-queue.js';

export class NL2SQLEventPublisher {
  private channel: Channel | null = null;
  private connected = false;
  private queueBuffer: Array<{ queue: string; message: Buffer }> = [];
  /**
   * Nothing gives the API's publishers a channel yet, so without a cap every
   * NL2SQL request grew this buffer forever (a slow memory leak). Keep only
   * the newest events.
   */
  private static readonly MAX_BUFFER = 1000;

  /**
   * Initialize publisher with channel
   */
  setChannel(channel: Channel): void {
    this.channel = channel;
    this.connected = true;

    // Flush any buffered messages
    this.flushBuffer();
  }

  /**
   * Publish event to appropriate queue
   */
  private async publish(event: NL2SQLEvent): Promise<void> {
    if (!this.channel || !this.connected) {
      // Buffer message for later delivery
      this.queueBuffer.push({
        queue: event.eventType,
        message: Buffer.from(JSON.stringify(event)),
      });
      if (this.queueBuffer.length > NL2SQLEventPublisher.MAX_BUFFER) {
        this.queueBuffer.splice(0, this.queueBuffer.length - NL2SQLEventPublisher.MAX_BUFFER);
      }
      return;
    }

    try {
      this.channel.sendToQueue(
        event.eventType,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: NL2SQL_QUEUE_CONFIG[event.eventType].durable,
          timestamp: Date.now(),
        }
      );
    } catch (error) {
      logger.warn({ err: error, eventType: event.eventType }, 'Failed to publish NL2SQL event');
    }
  }

  /**
   * Flush buffered messages
   */
  private async flushBuffer(): Promise<void> {
    if (!this.channel || this.queueBuffer.length === 0) {
      return;
    }

    logger.info({ count: this.queueBuffer.length }, 'Flushing buffered NL2SQL events');

    for (const { queue, message } of this.queueBuffer) {
      try {
        this.channel.sendToQueue(queue, message, { persistent: true });
      } catch (error) {
        logger.warn({ err: error, queue }, 'Failed to flush buffered event');
      }
    }

    this.queueBuffer = [];
  }

  /**
   * Log query received
   */
  async logQueryReceived(
    workspaceId: string,
    userId: string,
    query: string,
    traceId: string
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.QUERY_RECEIVED,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query },
      metadata: {
        latencyMs: 0,
        attemptCount: 0,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Log cache hit
   */
  async logCacheHit(
    workspaceId: string,
    userId: string,
    query: string,
    traceId: string,
    latencyMs: number,
    cacheType: 'exact' | 'semantic',
    similarityScore?: number
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.CACHE_HIT,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query, cacheType },
      metadata: {
        latencyMs,
        attemptCount: 0,
        cacheHit: true,
        cacheType,
        fallbackUsed: false,
        model: '',
        similarityScore,
      },
    });
  }

  /**
   * Log cache miss
   */
  async logCacheMiss(
    workspaceId: string,
    userId: string,
    query: string,
    traceId: string
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.CACHE_MISS,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query },
      metadata: {
        latencyMs: 0,
        attemptCount: 0,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Log SQL generation
   */
  async logSQLGenerated(
    workspaceId: string,
    userId: string,
    sql: string,
    traceId: string,
    tokenCount: number,
    model: string,
    latencyMs: number
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.SQL_GENERATED,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { sql },
      metadata: {
        latencyMs,
        attemptCount: 1,
        cacheHit: false,
        fallbackUsed: false,
        model,
        tokenCount,
      },
    });
  }

  /**
   * Log SQL execution
   */
  async logSQLExecuted(
    workspaceId: string,
    userId: string,
    sql: string,
    traceId: string,
    latencyMs: number,
    rowCount?: number,
    error?: string
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.SQL_EXECUTED,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { sql, rowCount, error },
      metadata: {
        latencyMs,
        attemptCount: 1,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Log error
   */
  async logError(
    workspaceId: string,
    userId: string,
    query: string,
    error: Error,
    traceId: string,
    attempt: number
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.ERROR,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query, error: error.message, stack: error.stack },
      metadata: {
        latencyMs: 0,
        attemptCount: attempt,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Log fallback triggered
   */
  async logFallbackTriggered(
    workspaceId: string,
    userId: string,
    query: string,
    traceId: string,
    reason?: string
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.FALLBACK_TRIGGERED,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query, reason },
      metadata: {
        latencyMs: 0,
        attemptCount: 3, // Fallback happens after max retries
        cacheHit: false,
        fallbackUsed: true,
        model: '',
      },
    });
  }

  /**
   * Log security violation
   */
  async logSecurityViolation(
    workspaceId: string,
    userId: string,
    query: string,
    violationType: string,
    traceId: string
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.SECURITY_VIOLATION,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { query, violationType },
      metadata: {
        latencyMs: 0,
        attemptCount: 0,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Log feedback received
   */
  async logFeedback(
    workspaceId: string,
    userId: string,
    traceId: string,
    feedback: { helpful: boolean; correction?: string; feedbackType: string }
  ): Promise<void> {
    await this.publish({
      traceId,
      eventType: NL2SQLQueue.FEEDBACK_RECEIVED,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: feedback,
      metadata: {
        latencyMs: 0,
        attemptCount: 0,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Request workspace cache purge
   */
  async logCachePurge(
    workspaceId: string,
    userId: string
  ): Promise<void> {
    await this.publish({
      traceId: `purge-${workspaceId}-${Date.now()}`,
      eventType: NL2SQLQueue.CACHE_PURGE,
      workspaceId,
      userId,
      timestamp: new Date().toISOString(),
      data: { action: 'purge_all' },
      metadata: {
        latencyMs: 0,
        attemptCount: 0,
        cacheHit: false,
        fallbackUsed: false,
        model: '',
      },
    });
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Close publisher
   */
  async close(): Promise<void> {
    this.connected = false;
    // Don't close channel - it's managed by the worker
  }
}

// Singleton instance
export const nl2sqlPublisher = new NL2SQLEventPublisher();
