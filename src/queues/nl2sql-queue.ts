/**
 * NL2SQL RabbitMQ Queue Definitions
 *
 * Event types for observability, analytics, and alerting
 */

export enum NL2SQLQueue {
  /** Log every incoming query (for volume tracking) */
  QUERY_RECEIVED = 'nl2sql.query.received',

  /** Cache hit events (for cache optimization) */
  CACHE_HIT = 'nl2sql.cache.hit',

  /** Cache miss events (for LLM cost tracking) */
  CACHE_MISS = 'nl2sql.cache.miss',

  /** Successful SQL generation (for LangSmith streaming) */
  SQL_GENERATED = 'nl2sql.sql.generated',

  /** Query execution result (for analytics) */
  SQL_EXECUTED = 'nl2sql.sql.executed',

  /** Any error in pipeline (for alerting) */
  ERROR = 'nl2sql.error',

  /** Fallback to rule-based (for quality tracking) */
  FALLBACK_TRIGGERED = 'nl2sql.fallback.triggered',

  /** Security policy violations (for compliance) */
  SECURITY_VIOLATION = 'nl2sql.security.violation',

  /** User feedback for query results (for improvement) */
  FEEDBACK_RECEIVED = 'nl2sql.feedback.received',
  
  /** Workspace cache invalidation (for consistency) */
  CACHE_PURGE = 'nl2sql.cache.purge',
}

export interface NL2SQLEvent {
  /** Unique trace ID for LangSmith correlation */
  traceId: string;

  /** Event type */
  eventType: NL2SQLQueue;

  /** Workspace ID (multi-tenancy) */
  workspaceId: string;

  /** User ID (for analytics) */
  userId: string;

  /** Event timestamp (ISO 8601) */
  timestamp: string;

  /** Event-specific data */
  data: Record<string, unknown>;

  /** Metadata for filtering and analytics */
  metadata: {
    /** Total latency in ms */
    latencyMs: number;

    /** Retry attempt count (0 = first try) */
    attemptCount: number;

    /** Was this a cache hit? */
    cacheHit: boolean;

    /** Cache type if hit */
    cacheType?: 'exact' | 'semantic';

    /** Was fallback used? */
    fallbackUsed: boolean;

    /** LLM model used (if applicable) */
    model: string;

    /** Token count (if applicable) */
    tokenCount?: number;

    /** Similarity score (for semantic cache) */
    similarityScore?: number;
  };
}

/**
 * Queue configuration for NL2SQL queues
 */
export const NL2SQL_QUEUE_CONFIG: Record<NL2SQLQueue, { durable: boolean; prefetch?: number }> = {
  [NL2SQLQueue.QUERY_RECEIVED]: { durable: true },
  [NL2SQLQueue.CACHE_HIT]: { durable: true },
  [NL2SQLQueue.CACHE_MISS]: { durable: true },
  [NL2SQLQueue.SQL_GENERATED]: { durable: true },
  [NL2SQLQueue.SQL_EXECUTED]: { durable: true },
  [NL2SQLQueue.ERROR]: { durable: true },
  [NL2SQLQueue.FALLBACK_TRIGGERED]: { durable: true },
  [NL2SQLQueue.SECURITY_VIOLATION]: { durable: true },
  [NL2SQLQueue.FEEDBACK_RECEIVED]: { durable: true },
  [NL2SQLQueue.CACHE_PURGE]: { durable: true },
};
