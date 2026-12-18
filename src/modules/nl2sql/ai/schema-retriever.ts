/**
 * Schema Retriever for RAG-based NL2SQL
 *
 * Retrieves relevant schema metadata using pgvector similarity search
 */

import { db } from '@db/connection.js';
import { sql } from 'drizzle-orm';
import { EmbeddingsClient } from './embeddings.js';
import { logger } from '@utils/logger.js';

export interface SchemaMetadata {
  tableName: string;
  columnName?: string | null;
  description?: string | null;
  metadata?: Record<string, unknown> | null;
}

export class SchemaRetriever {
  private embeddings: EmbeddingsClient;
  private readonly DEFAULT_TOP_K = 5;

  constructor() {
    this.embeddings = new EmbeddingsClient();
  }

  /**
   * Get static core schema - always included in prompts
   * These are the primary tables for transaction queries
   */
  getCoreSchema(): string {
    return `
-- Core Tables for Financial Analytics

-- transactions: Main transaction records
-- Columns: id, workspace_id, account_id, category_id, amount, currency, type (income/expense),
--          description, merchant, date, notes, tags, is_pending, is_recurring

-- accounts: Bank accounts and payment methods
-- Columns: id, workspace_id, name, type (checking/savings/credit_card/cash/investment/other),
--          currency, balance, institution, last_four_digits

-- categories: Transaction categories for classification
-- Columns: id, workspace_id, name, color, icon, parent_id, is_system

-- Key Relationships:
-- transactions.account_id -> accounts.id
-- transactions.category_id -> categories.id
-- transactions.workspace_id -> workspaces.id (ALWAYS filter by this)
`.trim();
  }

  /**
   * Retrieve relevant schema metadata using vector similarity
   */
  async retrieveRelevantSchema(
    query: string,
    workspaceId: string,
    topK: number = this.DEFAULT_TOP_K
  ): Promise<SchemaMetadata[]> {
    try {
      // Generate embedding for the query
      const queryEmbedding = await this.embeddings.embedQuery(query);
      const embeddingLiteral = `[${queryEmbedding.join(',')}]`;

      // Search for similar schema embeddings using pgvector
      const results = await db.execute(sql`
        SELECT table_name, column_name, description, metadata
        FROM schema_embeddings
        WHERE workspace_id = ${workspaceId}
        ORDER BY embedding::vector <=> ${embeddingLiteral}::vector
        LIMIT ${topK}
      `) as unknown as { table_name: string; column_name: string | null; description: string | null; metadata: Record<string, unknown> | null }[];

      return results.map((row) => ({
        tableName: row.table_name,
        columnName: row.column_name,
        description: row.description,
        metadata: row.metadata,
      }));
    } catch (error) {
      logger.error({ err: error }, 'Error retrieving schema embeddings');
      return [];
    }
  }

  /**
   * Get temporal context for query grounding
   */
  getTemporalContext(): string {
    const now = new Date();
    const ymd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thisMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);

    return `
-- Current Temporal Context
-- Current Date: ${ymd(now)}
-- Timezone: local server calendar

-- Relative Date References (use YYYY-MM-DD literals only):
-- "this month": ${ymd(thisMonthStart)} to ${ymd(thisMonthEnd)}
-- "last month": ${ymd(lastMonthStart)} to ${ymd(lastMonthEnd)}
-- "this week": ${ymd(weekStart)} to ${ymd(weekEnd)}
`.trim();
  }

  /**
   * Build the complete schema context for prompt injection
   */
  async buildSchemaContext(
    query: string,
    workspaceId: string,
    includeCoreSchema: boolean = true,
    includeTemporalContext: boolean = true
  ): Promise<string> {
    const sections: string[] = [];

    // Always include core schema
    if (includeCoreSchema) {
      sections.push('## Core Schema\n' + this.getCoreSchema());
    }

    // Retrieve relevant metadata
    const relevantSchema = await this.retrieveRelevantSchema(query, workspaceId);
    if (relevantSchema.length > 0) {
      const schemaText = relevantSchema
        .map((s) => {
          const parts = [`Table: ${s.tableName}`];
          if (s.columnName) parts.push(`Column: ${s.columnName}`);
          if (s.description) parts.push(`Description: ${s.description}`);
          return parts.join('\n');
        })
        .join('\n\n');
      sections.push('## Relevant Schema Metadata\n' + schemaText);
    }

    // Add temporal context
    if (includeTemporalContext) {
      sections.push('## Temporal Context\n' + this.getTemporalContext());
    }

    return sections.join('\n\n');
  }
}
