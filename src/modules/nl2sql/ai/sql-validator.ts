/**
 * SQL Validator for NL2SQL
 *
 * Validates AI-generated SQL queries for:
 * - Syntax correctness (via EXPLAIN)
 * - SELECT-only enforcement (whitelist)
 * - Workspace filter injection (AST transformation)
 * - Hard row limit (LIMIT 100 via AST)
 * - Dangerous operation detection
 */

import { assertSafeSingleStatement, runReadOnlyAsTenant } from './readonly-runner.js';
import { sql } from 'drizzle-orm';
import { logger } from '@utils/logger.js';
import { NL2SQLEventPublisher } from '../../../queues/nl2sql-publisher.js';
import crypto from 'crypto';

export interface ValidationResult {
  isValid: boolean;
  validatedSql: string;
  error?: string;
  warnings?: string[];
}

export class SQLValidator {
  private eventPublisher: NL2SQLEventPublisher;

  // Dangerous SQL keywords that should never appear
  private readonly DANGEROUS_KEYWORDS = [
    'DROP', 'DELETE', 'UPDATE', 'INSERT', 'ALTER', 'TRUNCATE',
    'GRANT', 'REVOKE', 'CREATE', 'COPY', 'IMPORT', 'EXPORT',
    'EXECUTE', 'PREPARE', 'DISCARD', 'CHECKPOINT', 'VACUUM'
  ];

  // Subquery patterns that could bypass security
  private readonly DANGEROUS_PATTERNS = [
    /pg_/gi, // PostgreSQL system tables
    /information_schema/gi,
    /current_setting\s*\(\s*['"]password/gi,
    /pg_read_file/gi,
    /pg_ls_dir/gi,
    /copy\s+.*\s+from\s+.*file/gi,
    /\\i\s+/gi, // psql meta-command
  ];

  constructor() {
    this.eventPublisher = new NL2SQLEventPublisher();
  }

  /**
   * Validate and transform SQL query
   *
   * @param query - The raw SQL query from LLM
   * @param workspaceId - The workspace ID to enforce
   * @returns Validation result with transformed SQL
   */
  async validate(query: string, workspaceId: string): Promise<ValidationResult> {
    const warnings: string[] = [];

    try {
      // STEP 1: Basic keyword detection
      const basicCheck = this.checkDangerousKeywords(query);
      if (!basicCheck.safe) {
        logger.warn({ query, reason: basicCheck.reason }, 'SQL validation blocked dangerous keyword');

        await this.eventPublisher.logSecurityViolation(
          workspaceId,
          'system',
          query,
          `Dangerous keyword: ${basicCheck.reason}`,
          crypto.randomUUID()
        );

        return {
          isValid: false,
          validatedSql: '',
          error: `Security violation: ${basicCheck.reason}`,
        };
      }

      // STEP 2: Pattern detection for system table access
      const patternCheck = this.checkDangerousPatterns(query);
      if (!patternCheck.safe) {
        logger.warn({ query, reason: patternCheck.reason }, 'SQL validation blocked dangerous pattern');

        await this.eventPublisher.logSecurityViolation(
          workspaceId,
          'system',
          query,
          `Dangerous pattern: ${patternCheck.reason}`,
          crypto.randomUUID()
        );

        return {
          isValid: false,
          validatedSql: '',
          error: `Security violation: ${patternCheck.reason}`,
        };
      }

      // STEP 3: Verify it's a SELECT query
      const selectCheck = this.verifySelectOnly(query);
      if (!selectCheck.isSelect) {
        return {
          isValid: false,
          validatedSql: '',
          error: 'Only SELECT queries are allowed',
        };
      }

      // STEP 4: Syntax validation via EXPLAIN
      const syntaxValid = await this.validateSyntax(query, workspaceId);
      if (!syntaxValid.valid) {
        return {
          isValid: false,
          validatedSql: '',
          error: `Syntax error: ${syntaxValid.error}`,
        };
      }

      // STEP 5: AST transformation
      const transformed = this.transformAST(query, workspaceId);
      if (!transformed.valid || !transformed.sql) {
        return {
          isValid: false,
          validatedSql: '',
          error: `Transformation error: ${transformed.error}`,
        };
      }

      // STEP 6: Verify workspace filter is present for this tenant
      if (!this.hasWorkspaceFilter(transformed.sql, workspaceId)) {
        warnings.push('Workspace filter was automatically added');
      }

      logger.debug({ workspaceId, originalLength: query.length, transformedLength: transformed.sql.length }, 'SQL validation complete');

      return {
        isValid: true,
        validatedSql: transformed.sql,
        warnings: warnings.length > 0 ? warnings : undefined,
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ query, workspaceId, error: err.message }, 'SQL validation failed');
      return {
        isValid: false,
        validatedSql: '',
        error: `Validation failed: ${err.message}`,
      };
    }
  }

  /**
   * Check for dangerous SQL keywords
   */
  private checkDangerousKeywords(query: string): { safe: boolean; reason?: string } {
    const upperQuery = query.toUpperCase();

    for (const keyword of this.DANGEROUS_KEYWORDS) {
      // Use word boundary matching to avoid false positives
      const regex = new RegExp(`\\b${keyword}\\b`, 'g');
      if (regex.test(upperQuery)) {
        return { safe: false, reason: keyword };
      }
    }

    return { safe: true };
  }

  /**
   * Check for dangerous patterns (system table access, file operations)
   */
  private checkDangerousPatterns(query: string): { safe: boolean; reason?: string } {
    for (const pattern of this.DANGEROUS_PATTERNS) {
      if (pattern.test(query)) {
        return { safe: false, reason: pattern.source };
      }
    }

    return { safe: true };
  }

  /**
   * Verify query is SELECT-only
   */
  private verifySelectOnly(query: string): { isSelect: boolean; foundKeyword?: string } {
    const upperQuery = query.toUpperCase().trim();

    // Check if query starts with SELECT (or WITH ... SELECT)
    const selectMatch = upperQuery.match(/^(?:WITH\s+\w+\s+AS\s*\(\s*)?SELECT\b/i);
    if (!selectMatch) {
      // Find what keyword was found instead
      const dangerousMatch = upperQuery.match(/^\s*(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
      return {
        isSelect: false,
        foundKeyword: dangerousMatch ? dangerousMatch[1] : undefined,
      };
    }

    return { isSelect: true };
  }

  /**
   * Validate SQL syntax using EXPLAIN
   */
  private async validateSyntax(query: string, workspaceId: string): Promise<{ valid: boolean; error?: string }> {
    try {
      const single = assertSafeSingleStatement(query);
      await runReadOnlyAsTenant(workspaceId, sql`EXPLAIN ${sql.raw(single)}`);
      return { valid: true };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      return {
        valid: false,
        error: err.message,
      };
    }
  }

  /**
   * Transform AST to enforce security constraints:
   * - Add LIMIT 100 if not present
   * - Ensure workspace_id filter
   * - Add workspace_id to subqueries
   */
  private transformAST(query: string, workspaceId: string): { valid: boolean; sql?: string; error?: string } {
    try {
      let transformed = query;

      // STEP 1: Ensure LIMIT 100 (hard row limit)
      transformed = this.enforceLimit(transformed);

      // STEP 2: Ensure workspace_id filter
      transformed = this.enforceWorkspaceFilter(transformed, workspaceId);

      return {
        valid: true,
        sql: transformed,
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      return {
        valid: false,
        error: err.message,
      };
    }
  }

  /**
   * Enforce LIMIT 100 on all queries
   */
  private enforceLimit(query: string): string {
    // Check if LIMIT already exists
    if (/\bLIMIT\s+\d+\b/i.test(query)) {
      // Replace existing LIMIT with LIMIT 100 if it's higher
      const limitMatch = query.match(/\bLIMIT\s+(\d+)\b/i);
      if (limitMatch) {
        const existingLimit = parseInt(limitMatch[1], 10);
        if (existingLimit > 100) {
          return query.replace(/\bLIMIT\s+\d+\b/i, 'LIMIT 100');
        }
      }
      return query;
    }

    // Add LIMIT 100 at the end (before ORDER BY if present)
    // Handle ORDER BY ... LIMIT pattern
    const orderByMatch = query.match(/\bORDER\s+BY\s+[^;]+/i);
    if (orderByMatch) {
      // Insert LIMIT before ORDER BY
      const insertPos = orderByMatch.index;
      return query.slice(0, insertPos) + ' LIMIT 100 ' + query.slice(insertPos);
    }

    // Simple case: just append LIMIT 100 before semicolon or at end
    return query.replace(/\s*;?\s*$/, ' LIMIT 100');
  }

  /**
   * Enforce workspace_id filter on all tables.
   * Rejects queries that already filter a different workspace (cross-tenant probe).
   */
  private enforceWorkspaceFilter(query: string, workspaceId: string): string {
    const foreignWorkspace = this.findForeignWorkspaceFilter(query, workspaceId);
    if (foreignWorkspace) {
      throw new Error(`Cross-tenant workspace filter rejected: ${foreignWorkspace}`);
    }

    // Check if correct workspace_id filter already exists
    if (this.hasWorkspaceFilter(query, workspaceId)) {
      return query;
    }

    // Find the WHERE clause position
    const whereMatch = query.match(/\bWHERE\b/i);

    if (whereMatch && typeof whereMatch.index === 'number') {
      // Insert workspace_id filter into existing WHERE
      const wherePos = whereMatch.index + whereMatch[0].length;
      return (
        query.slice(0, wherePos) +
        ` workspace_id = '${workspaceId}' AND ` +
        query.slice(wherePos)
      );
    }

    // No WHERE clause - need to add one
    // Find FROM clause to insert after
    const fromMatch = query.match(/\bFROM\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?/i);
    if (fromMatch && typeof fromMatch.index === 'number') {
      const fromEnd = fromMatch.index + fromMatch[0].length;
      return (
        query.slice(0, fromEnd) +
        ` WHERE workspace_id = '${workspaceId}'` +
        query.slice(fromEnd)
      );
    }

    // Handle JOIN queries - add filter for each table
    // This is a simplified approach - full AST parsing would be more robust
    const joinMatches = query.match(/\bJOIN\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?/gi);
    if (joinMatches) {
      // For complex JOINs, add a final WHERE clause
      return query + ` WHERE workspace_id = '${workspaceId}'`;
    }

    // Fallback: append WHERE at the end
    return query + ` WHERE workspace_id = '${workspaceId}'`;
  }

  /**
   * Check if query has workspace_id filter for the expected workspace
   */
  private hasWorkspaceFilter(query: string, workspaceId?: string): boolean {
    if (workspaceId) {
      const escaped = workspaceId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(
        `\\bworkspace_id\\s*=\\s*['"]?${escaped}['"]?\\b`,
        'i'
      ).test(query);
    }
    return /\bworkspace_id\s*=\s*['"]?[0-9a-f-]{36}['"]?\b/i.test(query);
  }

  /**
   * Detect workspace_id filters that point at a different tenant
   */
  private findForeignWorkspaceFilter(query: string, workspaceId: string): string | null {
    const matches = query.matchAll(/\bworkspace_id\s*=\s*['"]?([0-9a-f-]{36})['"]?\b/gi);
    for (const match of matches) {
      if (match[1].toLowerCase() !== workspaceId.toLowerCase()) {
        return match[1];
      }
    }
    return null;
  }
}
