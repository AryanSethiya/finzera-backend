/**
 * Semantic Cache (Tier 2)
 *
 * Uses pgvector for similarity search.
 * Cache hit if cosine similarity > 0.92 (configurable)
 * TTL: 15 minutes (configurable)
 *
 * Catches paraphrased queries like:
 * - "How much did I spend on food?" vs "Show my food spending"
 */

import { db } from '../../../db/connection.js';
import { sql } from 'drizzle-orm';
import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';
import { embeddings } from '../ai/embeddings.js';

export interface NL2SQLSemanticCachedResult {
  sql: string;
  explanation: string;
  data: unknown[];
  cachedAt: string;
  cacheType: 'semantic';
  similarity: number;
}

interface CachedQueryRow {
  id: string;
  query: string;
  result: unknown;
  embedding: number[] | null;
  similarity_score: number | null;
}

export class SemanticCache {
  private readonly ttlSeconds: number;
  private readonly similarityThreshold: number;

  constructor() {
    this.ttlSeconds = config.nl2sql.semanticCacheTtlSeconds;
    this.similarityThreshold = config.nl2sql.similarityThreshold;
  }

  /**
   * Check semantic cache for similar queries
   */
  async get(workspaceId: string, query: string): Promise<NL2SQLSemanticCachedResult | null> {
    try {
      // Generate embedding for the query
      const queryEmbedding = await embeddings.embedQuery(query);

      if (!queryEmbedding || queryEmbedding.length === 0) {
        logger.warn({ query }, 'Failed to generate query embedding for semantic cache');
        return null;
      }

      // Convert embedding to pgvector format
      const embeddingStr = `[${queryEmbedding.join(',')}]`;

      // Search for similar cached queries using pgvector
      // The <=> operator is the distance operator (1 - similarity)
      // Search for similar cached queries using pgvector
      // The <=> operator is the distance operator (1 - similarity)
      const results = (await db.execute(sql`
        SELECT
          id,
          query,
          result,
          embedding::text,
          1 - (embedding::vector <=> ${embeddingStr}::vector) as similarity_score
        FROM nl2sql_cached_queries
        WHERE workspace_id = ${workspaceId}
          AND expires_at > NOW()
          AND embedding::vector <=> ${embeddingStr}::vector < ${1 - this.similarityThreshold}
        ORDER BY embedding::vector <=> ${embeddingStr}::vector
        LIMIT 1
      `)) as unknown as CachedQueryRow[];

      if (results.length === 0) {
        logger.debug({ workspaceId, query, cacheType: 'semantic' }, 'Semantic cache miss');
        return null;
      }

      const row = results[0];
      const similarity = row.similarity_score ?? 0;

      if (similarity < this.similarityThreshold) {
        logger.debug({ workspaceId, query, similarity, cacheType: 'semantic' }, 'Semantic cache miss (below threshold)');
        return null;
      }

      const resultData = row.result as { sql: string; explanation: string; data: unknown[] };

      logger.info(
        { workspaceId, query, similarity, cachedQuery: row.query, cacheType: 'semantic' },
        'Semantic cache hit'
      );

      return {
        sql: resultData.sql,
        explanation: resultData.explanation,
        data: resultData.data,
        cachedAt: new Date().toISOString(),
        cacheType: 'semantic',
        similarity,
      };
    } catch (error) {
      logger.warn({ err: error, workspaceId, query }, 'Semantic cache get failed');
      return null;
    }
  }

  /**
   * Cache a result with embedding
   */
  async set(workspaceId: string, query: string, result: Omit<NL2SQLSemanticCachedResult, 'cachedAt' | 'cacheType' | 'similarity'>): Promise<void> {
    try {
      // Generate embedding for the query
      const queryEmbedding = await embeddings.embedQuery(query);

      if (!queryEmbedding || queryEmbedding.length === 0) {
        logger.warn({ query }, 'Failed to generate query embedding for semantic cache set');
        return;
      }

      const embeddingStr = `[${queryEmbedding.join(',')}]`;

      // Insert or update cached query
      await db.execute(sql`
        INSERT INTO nl2sql_cached_queries (workspace_id, query, result, embedding, expires_at)
        VALUES (
          ${workspaceId},
          ${query},
          ${JSON.stringify({
            sql: result.sql,
            explanation: result.explanation,
            data: result.data,
          })}::jsonb,
          ${embeddingStr}::vector,
          NOW() + interval '15 minutes'
        )
      `);

      logger.debug({ workspaceId, query, ttl: this.ttlSeconds, cacheType: 'semantic' }, 'Semantic cache set');
    } catch (error) {
      logger.warn({ err: error, workspaceId, query }, 'Semantic cache set failed');
    }
  }

  /**
   * Invalidate all semantic cache for a workspace
   */
  async invalidateWorkspace(workspaceId: string): Promise<void> {
    try {
      await db.execute(sql`
        DELETE FROM nl2sql_cached_queries
        WHERE workspace_id = ${workspaceId}
      `);

      logger.info({ workspaceId, cacheType: 'semantic' }, 'Workspace semantic cache invalidated');
    } catch (error) {
      logger.warn({ err: error, workspaceId }, 'Workspace semantic cache invalidate failed');
    }
  }

  /**
   * Get cache statistics
   */
  async getStats(workspaceId?: string): Promise<{ count: number; avgHitCount: number }> {
    try {
      const whereClause = workspaceId ? `WHERE workspace_id = '${workspaceId}'` : '';

      const result = await db.execute(sql`
        SELECT
          COUNT(*) as count,
          COALESCE(AVG(hit_count), 0) as avg_hit_count
        FROM nl2sql_cached_queries
        ${sql.raw(whereClause)}
        AND expires_at > NOW()
      `);

      return {
        count: Number(result[0]?.count ?? 0),
        avgHitCount: Number(result[0]?.avg_hit_count ?? 0),
      };
    } catch (error) {
      logger.warn({ err: error }, 'Failed to get semantic cache stats');
      return { count: 0, avgHitCount: 0 };
    }
  }
}

// Singleton instance
export const semanticCache = new SemanticCache();
