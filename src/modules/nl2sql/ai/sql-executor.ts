/**
 * SQL Executor for NL2SQL
 * 
 * Safely executes AI-generated PostgreSQL queries and returns structured data.
 */

import { db } from '../../../db/connection.js';
import { sql } from 'drizzle-orm';
import { logger } from '../../../utils/logger.js';

export interface SQLExecutionResult {
  data: Record<string, unknown>[];
  rowCount: number;
  success: boolean;
  error?: string;
  latencyMs: number;
}

export class SQLExecutor {
  /**
   * Execute a raw SQL query safely
   */
  async execute(query: string, workspaceId: string): Promise<SQLExecutionResult> {
    const startTime = Date.now();

    try {
      // Basic Safety Check: Ensure no dangerous keywords
      const dangerousKeywords = ['DROP', 'DELETE', 'UPDATE', 'INSERT', 'ALTER', 'TRUNCATE', 'GRANT', 'REVOKE'];
      const upperQuery = query.toUpperCase();
      
      if (dangerousKeywords.some(keyword => upperQuery.includes(keyword))) {
        throw new Error('Dangerous SQL operation detected and blocked.');
      }

      // Ensure workspace isolation is present in the query string
      if (!query.includes(workspaceId)) {
        throw new Error('Workspace isolation violation: query must contain workspace_id filtering.');
      }

      // Execute query
      const result = await db.execute(sql.raw(query));
      
      // Handle different return formats from db.execute
      const data = (Array.isArray(result) ? result : []) as Record<string, unknown>[];

      return {
        data,
        rowCount: data.length,
        success: true,
        latencyMs: Date.now() - startTime
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ query, workspaceId, error: err.message }, 'SQL execution failed');
      return {
        data: [],
        rowCount: 0,
        success: false,
        error: err.message,
        latencyMs: Date.now() - startTime
      };
    }
  }
}
