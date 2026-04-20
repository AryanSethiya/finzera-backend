/**
 * NL2SQL - Natural Language to SQL conversion types
 */

export interface NL2SQLRequest {
  query: string; // Natural language query
  workspaceId: string;
}

export interface NL2SQLResponse {
  sql: string;
  explanation: string;
  data: unknown[];
}

export interface NL2SQLError {
  error: string;
  message: string;
}

// Supported query types for NL2SQL
export enum QueryType {
  SPENDING_SUMMARY = 'spending_summary',
  CATEGORY_BREAKDOWN = 'category_breakdown',
  ACCOUNT_BALANCE = 'account_balance',
  TRANSACTION_HISTORY = 'transaction_history',
  SPENDING_TREND = 'spending_trend',
  TOP_MERCHANTS = 'top_merchants',
  MONTHLY_COMPARISON = 'monthly_comparison',
}

export interface ParsedQuery {
  type: QueryType;
  filters: QueryFilters;
  timeRange?: TimeRange;
}

export interface QueryFilters {
  categoryId?: string;
  accountId?: string;
  minAmount?: number;
  maxAmount?: number;
  merchantName?: string;
}

export interface TimeRange {
  startDate: string;
  endDate: string;
}
