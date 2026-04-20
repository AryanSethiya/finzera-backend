/**
 * Conversation Store
 *
 * Stores conversation history in Redis for context-aware queries.
 * TTL: 30 minutes (sliding window, refreshed on each interaction)
 * Max history: 10 exchanges (configurable)
 *
 * Example use case:
 * User: "How much did I spend last month?"
 * AI:   "You spent $1,234 in March 2026"
 * User: "What about this month?"  ← Context: "this month" refers to April 2026
 */

import { Redis } from 'ioredis';
import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';

export interface ConversationExchange {
  timestamp: string;
  userQuery: string;
  aiResponse: {
    sql?: string;
    explanation?: string;
    error?: string;
  };
  executionResult?: {
    success: boolean;
    rowCount?: number;
    error?: string;
  };
  metadata?: {
    latencyMs?: number;
    tokenCount?: number;
    cacheHit?: boolean;
  };
}

export class ConversationStore {
  private redis: Redis | null = null;
  private connected = false;
  private readonly ttlSeconds: number;
  private readonly maxHistory: number;

  constructor() {
    this.ttlSeconds = config.nl2sql.conversationTtlSeconds;
    this.maxHistory = config.nl2sql.maxHistory;
    this.init();
  }

  private async init(): Promise<void> {
    try {
      const redisUrl = config.app.nodeEnv === 'test' ? undefined : (process.env.REDIS_URL || 'redis://localhost:6379');
      this.redis = redisUrl ? new Redis(redisUrl) : new Redis();

      this.redis.on('connect', () => {
        this.connected = true;
        logger.debug('Redis conversation store connected');
      });

      this.redis.on('error', (err) => {
        this.connected = false;
        logger.warn({ err }, 'Redis conversation store connection error');
      });

      this.redis.on('close', () => {
        this.connected = false;
      });
    } catch (error) {
      logger.warn({ err: error }, 'Failed to initialize Redis conversation store');
      this.connected = false;
    }
  }

  /**
   * Get Redis key for user's conversation history
   */
  private getKey(userId: string): string {
    return `conversation:${userId}:history`;
  }

  /**
   * Add exchange to conversation history
   */
  async addToHistory(userId: string, exchange: ConversationExchange): Promise<void> {
    if (!this.redis || !this.connected) {
      logger.warn({ userId }, 'Cannot add to history - Redis not connected');
      return;
    }

    try {
      const key = this.getKey(userId);

      // Push to Redis list (left push = newest first)
      await this.redis.lpush(key, JSON.stringify(exchange));

      // Trim to max history (keep only the most recent N exchanges)
      await this.redis.ltrim(key, 0, this.maxHistory - 1);

      // Refresh TTL on every interaction (sliding window)
      await this.redis.expire(key, this.ttlSeconds);

      logger.debug({ userId, maxHistory: this.maxHistory, ttl: this.ttlSeconds }, 'Conversation history updated');
    } catch (error) {
      logger.warn({ err: error, userId }, 'Failed to add to conversation history');
    }
  }

  /**
   * Get conversation history
   */
  async getHistory(userId: string, limit?: number): Promise<ConversationExchange[]> {
    if (!this.redis || !this.connected) {
      return [];
    }

    try {
      const key = this.getKey(userId);
      const effectiveLimit = limit ?? this.maxHistory;

      const raw = await this.redis.lrange(key, 0, effectiveLimit - 1);

      return raw.map(r => {
        try {
          return JSON.parse(r) as ConversationExchange;
        } catch {
          return null;
        }
      }).filter((ex): ex is ConversationExchange => ex !== null);
    } catch (error) {
      logger.warn({ err: error, userId }, 'Failed to get conversation history');
      return [];
    }
  }

  /**
   * Get formatted context for prompt injection
   * Returns a string suitable for including in LLM prompts
   */
  async getContextForPrompt(userId: string, limit: number = 3): Promise<string> {
    const history = await this.getHistory(userId, limit);

    if (history.length === 0) {
      return '';
    }

    const formatted = history.map((ex, i) => {
      const turnNumber = limit - i; // Show oldest as Turn 1, newest as Turn N
      const aiResponse = ex.aiResponse.sql
        ? `SQL: ${ex.aiResponse.sql}\nExplanation: ${ex.aiResponse.explanation}`
        : ex.aiResponse.error
        ? `Error: ${ex.aiResponse.error}`
        : 'No response';

      return `Turn ${turnNumber}:
User: ${ex.userQuery}
Assistant: ${aiResponse}`;
    }).reverse().join('\n\n');

    return `Previous conversation:
${formatted}
`;
  }

  /**
   * Get the last user query (for context resolution)
   */
  async getLastUserQuery(userId: string): Promise<string | null> {
    const history = await this.getHistory(userId, 1);

    if (history.length === 0) {
      return null;
    }

    return history[0].userQuery;
  }

  /**
   * Clear conversation history for a user
   */
  async clearHistory(userId: string): Promise<void> {
    if (!this.redis || !this.connected) {
      return;
    }

    try {
      const key = this.getKey(userId);
      await this.redis.del(key);
      logger.debug({ userId }, 'Conversation history cleared');
    } catch (error) {
      logger.warn({ err: error, userId }, 'Failed to clear conversation history');
    }
  }

  /**
   * Get conversation count (for analytics)
   */
  async getConversationCount(userId: string): Promise<number> {
    if (!this.redis || !this.connected) {
      return 0;
    }

    try {
      const key = this.getKey(userId);
      return await this.redis.llen(key);
    } catch (error) {
      logger.warn({ err: error, userId }, 'Failed to get conversation count');
      return 0;
    }
  }

  /**
   * Check if connected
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
export const conversationStore = new ConversationStore();
