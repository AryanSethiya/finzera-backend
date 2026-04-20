import { db } from '@db/connection.js';
import { transactions, accounts, categories } from '@db/schema/transactions.js';
import { eq, and, gte, lte, sql } from 'drizzle-orm';
import { QueryType, QueryFilters, TimeRange, NL2SQLResponse, ParsedQuery } from './nl2sql.types.js';
import { HttpError } from '@utils/http-error.js';

/**
 * NL2SQL Service - Converts natural language queries to SQL and executes them
 *
 * Supported queries:
 * - "How much did I spend this month?"
 * - "Show my spending by category"
 * - "What's my account balance?"
 * - "Show transactions at Starbucks"
 * - "Compare spending this month vs last month"
 */
export class NL2SQLService {
  private workspaceId: string;

  constructor(workspaceId: string) {
    this.workspaceId = workspaceId;
  }

  /**
   * Parse natural language query and execute
   */
  async executeQuery(naturalQuery: string): Promise<NL2SQLResponse> {
    const lowerQuery = naturalQuery.toLowerCase();

    // Parse the query type and filters
    const parsed = this.parseQuery(lowerQuery);

    // Generate and execute SQL based on query type
    switch (parsed.type) {
      case QueryType.SPENDING_SUMMARY:
        return this.getSpendingSummary(parsed.filters, parsed.timeRange);

      case QueryType.CATEGORY_BREAKDOWN:
        return this.getCategoryBreakdown(parsed.filters, parsed.timeRange);

      case QueryType.ACCOUNT_BALANCE:
        return this.getAccountBalance(parsed.filters);

      case QueryType.TRANSACTION_HISTORY:
        return this.getTransactionHistory(parsed.filters, parsed.timeRange);

      case QueryType.SPENDING_TREND:
        return this.getSpendingTrend(parsed.timeRange);

      case QueryType.TOP_MERCHANTS:
        return this.getTopMerchants(parsed.filters, parsed.timeRange);

      case QueryType.MONTHLY_COMPARISON:
        return this.getMonthlyComparison(parsed.timeRange);

      default:
        throw new HttpError(400, 'NL2SQL_PARSE_ERROR', 'Could not understand query. Try asking about spending, categories, accounts, or transactions');
    }
  }

  /**
   * Parse natural language into structured query
   */
  private parseQuery(query: string): ParsedQuery {
    const filters: QueryFilters = {};

    // Detect time range
    const timeRange = this.detectTimeRange(query);

    // Detect category filter
    const categoryMatch = query.match(/(?:category|spent on|at)\s+["']?([^"']+)["']?/i);
    if (categoryMatch) {
      // Category filtering would require joining with categories table
      // For now, we'll handle this in the query execution
    }

    // Detect merchant filter
    const merchantMatch = query.match(/(?:at|from|merchant|store)\s+["']?([^"']+)["']?/i);
    if (merchantMatch) {
      filters.merchantName = merchantMatch[1];
    }

    // Detect amount filters
    const minAmountMatch = query.match(/(?:more than|above|over)\s+\$?(\d+)/i);
    if (minAmountMatch) {
      filters.minAmount = parseFloat(minAmountMatch[1]);
    }

    const maxAmountMatch = query.match(/(?:less than|below|under)\s+\$?(\d+)/i);
    if (maxAmountMatch) {
      filters.maxAmount = parseFloat(maxAmountMatch[1]);
    }

    // Determine query type
    let type = QueryType.SPENDING_SUMMARY;

    if (query.includes('category') || query.includes('breakdown') || query.includes('by type')) {
      type = QueryType.CATEGORY_BREAKDOWN;
    } else if (query.includes('balance') || query.includes('account')) {
      type = QueryType.ACCOUNT_BALANCE;
    } else if (query.includes('transaction') || query.includes('purchases') || query.includes('bought')) {
      type = QueryType.TRANSACTION_HISTORY;
    } else if (query.includes('trend') || query.includes('pattern')) {
      type = QueryType.SPENDING_TREND;
    } else if (query.includes('merchant') || query.includes('store') || query.includes('where did i spend')) {
      type = QueryType.TOP_MERCHANTS;
    } else if (query.includes('compare') || query.includes('vs') || query.includes('comparison')) {
      type = QueryType.MONTHLY_COMPARISON;
    }

    return { type, filters, timeRange };
  }

  /**
   * Detect time range from query
   */
  private detectTimeRange(query: string): TimeRange | undefined {
    const now = new Date();
    const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);

    if (query.includes('this month') || query.includes('this month')) {
      return {
        startDate: firstDayOfMonth.toISOString(),
        endDate: lastDayOfMonth.toISOString(),
      };
    }

    if (query.includes('last month') || query.includes('previous month')) {
      const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      return {
        startDate: lastMonth.toISOString(),
        endDate: new Date(now.getFullYear(), now.getMonth(), 0).toISOString(),
      };
    }

    if (query.includes('this week') || query.includes('past week')) {
      const weekAgo = new Date(now);
      weekAgo.setDate(weekAgo.getDate() - 7);
      return {
        startDate: weekAgo.toISOString(),
        endDate: now.toISOString(),
      };
    }

    if (query.includes('this year') || query.includes('ytd')) {
      const yearStart = new Date(now.getFullYear(), 0, 1);
      return {
        startDate: yearStart.toISOString(),
        endDate: now.toISOString(),
      };
    }

    // Default: last 30 days
    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    return {
      startDate: thirtyDaysAgo.toISOString(),
      endDate: now.toISOString(),
    };
  }

  /**
   * Get total spending summary
   */
  private async getSpendingSummary(filters: QueryFilters, timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const baseConditions = [
      eq(transactions.workspaceId, this.workspaceId),
      eq(transactions.type, 'expense'),
    ];

    const timeConditions = timeRange ? [
      gte(transactions.date, timeRange.startDate),
      lte(transactions.date, timeRange.endDate),
    ] : [];

    const allConditions = [...baseConditions, ...timeConditions];

    const result = await db
      .select({
        totalSpent: sql<number>`SUM(${transactions.amount})`,
        transactionCount: sql<number>`COUNT(*)`,
        averageTransaction: sql<number>`AVG(${transactions.amount})`,
      })
      .from(transactions)
      .where(and(...allConditions));

    return {
      sql: this.buildSQLQuery('spending_summary', filters, timeRange),
      explanation: `Total spending for the selected period${timeRange ? ` (${timeRange.startDate} to ${timeRange.endDate})` : ''}`,
      data: result,
    };
  }

  /**
   * Get spending breakdown by category
   */
  private async getCategoryBreakdown(filters: QueryFilters, timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const baseConditions = [
      eq(transactions.workspaceId, this.workspaceId),
      eq(transactions.type, 'expense'),
    ];

    const timeConditions = timeRange ? [
      gte(transactions.date, timeRange.startDate),
      lte(transactions.date, timeRange.endDate),
    ] : [];

    const allConditions = [...baseConditions, ...timeConditions];

    const result = await db
      .select({
        categoryId: categories.id,
        categoryName: categories.name,
        totalAmount: sql<number>`SUM(${transactions.amount})`,
        transactionCount: sql<number>`COUNT(*)`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(...allConditions))
      .groupBy(categories.id, categories.name)
      .orderBy(sql`SUM(${transactions.amount}) DESC`);

    return {
      sql: this.buildSQLQuery('category_breakdown', filters, timeRange),
      explanation: 'Spending breakdown grouped by category',
      data: result,
    };
  }

  /**
   * Get account balances
   */
  private async getAccountBalance(filters: QueryFilters): Promise<NL2SQLResponse> {
    let query = db
      .select()
      .from(accounts)
      .where(eq(accounts.workspaceId, this.workspaceId));

    if (filters.accountId) {
      query = db
        .select()
        .from(accounts)
        .where(and(
          eq(accounts.workspaceId, this.workspaceId),
          eq(accounts.id, filters.accountId)
        ));
    }

    const result = await query;

    return {
      sql: this.buildSQLQuery('account_balance', filters),
      explanation: 'Current account balances',
      data: result,
    };
  }

  /**
   * Get transaction history
   */
  private async getTransactionHistory(filters: QueryFilters, timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const conditions = [
      eq(transactions.workspaceId, this.workspaceId),
    ];

    if (timeRange) {
      conditions.push(
        gte(transactions.date, timeRange.startDate),
        lte(transactions.date, timeRange.endDate)
      );
    }

    if (filters.minAmount) {
      conditions.push(gte(transactions.amount, filters.minAmount.toString()));
    }

    if (filters.maxAmount) {
      conditions.push(lte(transactions.amount, filters.maxAmount.toString()));
    }

    const result = await db
      .select()
      .from(transactions)
      .where(and(...conditions))
      .orderBy(transactions.date)
      .limit(100);

    return {
      sql: this.buildSQLQuery('transaction_history', filters, timeRange),
      explanation: `Transaction history${filters.minAmount ? ` over $${filters.minAmount}` : ''}${filters.maxAmount ? ` under $${filters.maxAmount}` : ''}`,
      data: result,
    };
  }

  /**
   * Get spending trend over time
   */
  private async getSpendingTrend(timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const startDate = timeRange?.startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const endDate = timeRange?.endDate || new Date().toISOString();

    const result = await db
      .select({
        date: sql<string>`DATE(${transactions.date})`,
        totalAmount: sql<number>`SUM(${transactions.amount})`,
        transactionCount: sql<number>`COUNT(*)`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.workspaceId, this.workspaceId),
          eq(transactions.type, 'expense'),
          gte(transactions.date, startDate),
          lte(transactions.date, endDate)
        )
      )
      .groupBy(sql`DATE(${transactions.date})`)
      .orderBy(sql`DATE(${transactions.date})`);

    return {
      sql: this.buildSQLQuery('spending_trend', {}, timeRange),
      explanation: 'Spending trend over time (daily aggregation)',
      data: result,
    };
  }

  /**
   * Get top merchants by spending
   */
  private async getTopMerchants(filters: QueryFilters, timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const baseConditions = [
      eq(transactions.workspaceId, this.workspaceId),
      eq(transactions.type, 'expense'),
    ];

    const timeConditions = timeRange ? [
      gte(transactions.date, timeRange.startDate),
      lte(transactions.date, timeRange.endDate),
    ] : [];

    const allConditions = [...baseConditions, ...timeConditions];

    const result = await db
      .select({
        merchant: transactions.merchant,
        totalAmount: sql<number>`SUM(${transactions.amount})`,
        transactionCount: sql<number>`COUNT(*)`,
      })
      .from(transactions)
      .where(and(...allConditions))
      .groupBy(transactions.merchant)
      .orderBy(sql`SUM(${transactions.amount}) DESC`)
      .limit(10);

    return {
      sql: this.buildSQLQuery('top_merchants', filters, timeRange),
      explanation: 'Top merchants by total spending',
      data: result,
    };
  }

  /**
   * Compare monthly spending
   */
  private async getMonthlyComparison(_timeRange?: TimeRange): Promise<NL2SQLResponse> {
    const now = new Date();
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString();
    const thisMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString();

    const conditions = [
      eq(transactions.workspaceId, this.workspaceId),
      eq(transactions.type, 'expense'),
      gte(transactions.date, lastMonthStart),
      lte(transactions.date, thisMonthEnd),
    ];

    const result = await db
      .select({
        month: sql<string>`TO_CHAR(${transactions.date}, 'YYYY-MM')`,
        totalAmount: sql<number>`SUM(${transactions.amount})`,
        transactionCount: sql<number>`COUNT(*)`,
      })
      .from(transactions)
      .where(and(...conditions))
      .groupBy(sql`TO_CHAR(${transactions.date}, 'YYYY-MM')`)
      .orderBy(sql`TO_CHAR(${transactions.date}, 'YYYY-MM')`);

    return {
      sql: this.buildSQLQuery('monthly_comparison', {}, _timeRange),
      explanation: 'Monthly spending comparison (last month vs this month)',
      data: result,
    };
  }

  /**
   * Build a human-readable SQL representation
   */
  private buildSQLQuery(_type: string, filters: QueryFilters, timeRange?: TimeRange): string {
    let query = `SELECT * FROM transactions WHERE workspace_id = '${this.workspaceId}'`;

    if (timeRange) {
      query += ` AND date BETWEEN '${timeRange.startDate}' AND '${timeRange.endDate}'`;
    }

    if (filters.minAmount) {
      query += ` AND amount >= ${filters.minAmount}`;
    }

    if (filters.maxAmount) {
      query += ` AND amount <= ${filters.maxAmount}`;
    }

    if (filters.merchantName) {
      query += ` AND merchant_name LIKE '%${filters.merchantName}%'`;
    }

    return query;
  }
}

export const nl2sqlService = NL2SQLService;
