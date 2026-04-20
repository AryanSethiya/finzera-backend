/**
 * Example Retriever for Few-Shot NL2SQL
 *
 * Retrieves relevant NL->SQL example pairs using vector similarity search
 */

import { db } from '@db/connection.js';
import { sql } from 'drizzle-orm';
import { nl2sqlExamples } from '@db/schema/core.js';
import { EmbeddingsClient } from './embeddings.js';
import { logger } from '@utils/logger.js';

export interface NL2SQLExample {
  id: string;
  naturalQuery: string;
  generatedSql: string;
  explanation?: string | null;
  successCount: number;
  isVerified: boolean;
}

export class ExampleRetriever {
  private embeddings: EmbeddingsClient;
  private readonly DEFAULT_TOP_K = 3;
  private readonly SIMILARITY_THRESHOLD = 0.92;

  constructor() {
    this.embeddings = new EmbeddingsClient();
  }

  /**
   * Retrieve relevant examples for few-shot prompting
   */
  async retrieveExamples(
    query: string,
    workspaceId: string,
    topK: number = this.DEFAULT_TOP_K
  ): Promise<NL2SQLExample[]> {
    try {
      // Generate embedding for the query
      const queryEmbedding = await this.embeddings.embedQuery(query);
      const embeddingLiteral = `[${queryEmbedding.join(',')}]`;

      // Search for similar examples using pgvector
      // Filter by workspace_id (global examples have NULL workspace_id)
      const results = (await db.execute(sql`
        SELECT id, natural_query, generated_sql, explanation, success_count, is_verified,
               1 - (embedding::vector <=> ${embeddingLiteral}::vector) as similarity
        FROM nl2sql_examples
        WHERE workspace_id IS NULL OR workspace_id = ${workspaceId}
        ORDER BY embedding::vector <=> ${embeddingLiteral}::vector
        LIMIT ${topK}
      `)) as unknown as Array<{ id: string; natural_query: string; generated_sql: string; explanation: string | null; success_count: number; is_verified: boolean; similarity: number }>;

      return results
        .filter((row) => row.similarity >= this.SIMILARITY_THRESHOLD)
        .map((row) => ({
          id: row.id,
          naturalQuery: row.natural_query,
          generatedSql: row.generated_sql,
          explanation: row.explanation,
          successCount: row.success_count,
          isVerified: row.is_verified,
        }));
    } catch (error) {
      logger.error({ err: error }, 'Error retrieving example embeddings');
      return [];
    }
  }

  /**
   * Format examples for prompt injection
   */
  formatExamplesForPrompt(examples: NL2SQLExample[]): string {
    if (examples.length === 0) {
      return '// No relevant examples available for few-shot prompting';
    }

    return examples
      .map((ex, i) => `
// Example ${i + 1}${ex.isVerified ? ' (Verified)' : ''}:
// User: "${ex.naturalQuery}"
// SQL: ${ex.generatedSql}
// Explanation: ${ex.explanation || 'N/A'}
`.trim())
      .join('\n\n');
  }

  /**
   * Get global examples (shared across all workspaces)
   */
  async getGlobalExamples(topK: number = 10): Promise<NL2SQLExample[]> {
    try {
      const results = await db
        .select({
          id: nl2sqlExamples.id,
          naturalQuery: nl2sqlExamples.naturalQuery,
          generatedSql: nl2sqlExamples.generatedSql,
          explanation: nl2sqlExamples.explanation,
          successCount: nl2sqlExamples.successCount,
          isVerified: nl2sqlExamples.isVerified,
        })
        .from(nl2sqlExamples)
        .where(sql`${nl2sqlExamples.workspaceId} IS NULL`)
        .orderBy(sql`${nl2sqlExamples.successCount} DESC`)
        .limit(topK);

      return results.map((row) => ({
        id: row.id,
        naturalQuery: row.naturalQuery,
        generatedSql: row.generatedSql,
        explanation: row.explanation ?? undefined,
        successCount: row.successCount ?? 0,
        isVerified: row.isVerified ?? false,
      }));
    } catch (error) {
      logger.error({ err: error }, 'Error fetching global examples');
      return [];
    }
  }

  /**
   * Record example usage for effectiveness tracking
   */
  async recordExampleUsage(exampleId: string, wasSuccessful: boolean): Promise<void> {
    try {
      if (wasSuccessful) {
        await db.execute(sql`
          UPDATE nl2sql_examples
          SET success_count = success_count + 1
          WHERE id = ${exampleId}
        `);
      } else {
        await db.execute(sql`
          UPDATE nl2sql_examples
          SET failure_count = failure_count + 1
          WHERE id = ${exampleId}
        `);
      }
    } catch (error) {
      logger.error({ err: error }, 'Error recording example usage');
    }
  }

  /**
   * Add a new example to the store
   */
  async addExample(
    workspaceId: string | null,
    naturalQuery: string,
    generatedSql: string,
    explanation?: string,
    isVerified: boolean = false
  ): Promise<string> {
    try {
      // Generate embedding for the natural query
      const embedding = await this.embeddings.embedQuery(naturalQuery);
      const embeddingLiteral = `[${embedding.join(',')}]`;

      const result = await db.execute(sql`
        INSERT INTO nl2sql_examples (
          workspace_id,
          natural_query,
          generated_sql,
          explanation,
          embedding,
          is_verified
        )
        VALUES (
          ${workspaceId},
          ${naturalQuery},
          ${generatedSql},
          ${explanation || null},
          ${embeddingLiteral}::vector,
          ${isVerified}
        )
        RETURNING id
      `);

      const resultRows = result as unknown as Array<{ id: string }>;
      return resultRows[0].id;
    } catch (error) {
      logger.error({ err: error }, 'Error adding example');
      throw error;
    }
  }
}
