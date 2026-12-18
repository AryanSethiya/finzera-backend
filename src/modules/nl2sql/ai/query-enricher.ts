/**
 * Query Enricher Agent for NL2SQL
 *
 * Extracts entities, resolves relative dates, and maps natural language
 * to column names for better SQL generation.
 */

import { logger } from '@utils/logger.js';
import { toDateOnly } from './sql-enrichment.js';

export interface EnrichedQuery {
  originalQuery: string;
  normalizedQuery: string;
  entities: {
    dates?: DateRange;
    categories?: string[];
    merchants?: string[];
    /** Free-text terms (e.g. tea, chai) to search merchant/description/category */
    searchTerms?: string[];
    amounts?: AmountRange;
    accounts?: string[];
  };
  intent: string;
  columnMappings: Record<string, string>;
  temporalResolution: {
    startDate?: string;
    endDate?: string;
    resolvedPhrases: Record<string, string>;
  };
}

export interface DateRange {
  startDate: string;
  endDate: string;
}

export interface AmountRange {
  min?: number;
  max?: number;
}

export class QueryEnricher {
  /**
   * Enrich natural language query with structured metadata
   */
  async enrich(query: string, workspaceId: string): Promise<EnrichedQuery> {
    const normalizedQuery = this.normalizeQuery(query);

    // Extract all entities in parallel
    const [dates, categories, merchants, searchTerms, amounts, accounts] = await Promise.all([
      this.extractDateRange(query),
      this.extractCategories(query),
      this.extractMerchants(query),
      Promise.resolve(this.extractSearchTerms(query)),
      this.extractAmounts(query),
      this.extractAccounts(query),
    ]);

    // Map natural language to column names
    const columnMappings = this.mapColumns(query);

    // Resolve temporal references (only when a relative phrase was present)
    const temporalResolution = this.resolveTemporalReferences(query, dates);

    logger.debug(
      { workspaceId, entities: { dates, categories, merchants, searchTerms, amounts, accounts } },
      'Query enriched'
    );

    return {
      originalQuery: query,
      normalizedQuery,
      entities: {
        dates,
        categories,
        merchants,
        searchTerms,
        amounts,
        accounts,
      },
      intent: this.detectIntent(query),
      columnMappings,
      temporalResolution,
    };
  }

  /**
   * Normalize query for consistent processing
   */
  private normalizeQuery(query: string): string {
    return query
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[^\w\s?$]/g, ''); // Keep letters, numbers, spaces, ?, $
  }

  /**
   * Detect query intent from keywords
   */
  private detectIntent(query: string): string {
    const lowerQuery = query.toLowerCase();

    const intentPatterns: Record<string, RegExp> = {
      spending_summary: /\b(how much|total|spent|spending|sum)\b/i,
      category_breakdown: /\b(breakdown|by category|category|type)\b/i,
      account_balance: /\b(balance|account|available)\b/i,
      transaction_history: /\b(transaction|purchase|bought|payment|show)\b/i,
      spending_trend: /\b(trend|pattern|over time|monthly|weekly|daily)\b/i,
      top_merchants: /\b(top|merchant|store|where.*spent)\b/i,
      monthly_comparison: /\b(compare|vs|versus|comparison)\b/i,
      income_query: /\b(income|earn|salary|deposit)\b/i,
      expense_query: /\b(expense|cost|spend|payment)\b/i,
    };

    for (const [intent, pattern] of Object.entries(intentPatterns)) {
      if (pattern.test(lowerQuery)) {
        return intent;
      }
    }

    return 'general_query';
  }

  /**
   * Extract date range from query
   */
  private async extractDateRange(query: string): Promise<DateRange | undefined> {
    const now = new Date();
    const datePatterns: Array<{ pattern: RegExp; resolver: () => DateRange }> = [
      {
        pattern: /\bthis month\b/i,
        resolver: () => ({
          startDate: toDateOnly(new Date(now.getFullYear(), now.getMonth(), 1)),
          endDate: toDateOnly(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
        }),
      },
      {
        pattern: /\blast month\b/i,
        resolver: () => ({
          startDate: toDateOnly(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
          endDate: toDateOnly(new Date(now.getFullYear(), now.getMonth(), 0)),
        }),
      },
      {
        pattern: /\bthis week\b/i,
        resolver: (): DateRange => {
          const startOfWeek = new Date(now);
          startOfWeek.setDate(now.getDate() - now.getDay());
          const endOfWeek = new Date(startOfWeek);
          endOfWeek.setDate(startOfWeek.getDate() + 6);
          return {
            startDate: toDateOnly(startOfWeek),
            endDate: toDateOnly(endOfWeek),
          };
        },
      },
      {
        pattern: /\blast week\b/i,
        resolver: (): DateRange => {
          const startOfWeek = new Date(now);
          startOfWeek.setDate(now.getDate() - now.getDay() - 7);
          const endOfWeek = new Date(startOfWeek);
          endOfWeek.setDate(startOfWeek.getDate() + 6);
          return {
            startDate: toDateOnly(startOfWeek),
            endDate: toDateOnly(endOfWeek),
          };
        },
      },
      {
        pattern: /\bthis year\b|\bytd\b/i,
        resolver: () => ({
          startDate: toDateOnly(new Date(now.getFullYear(), 0, 1)),
          endDate: toDateOnly(now),
        }),
      },
      {
        pattern: /\blast year\b/i,
        resolver: () => ({
          startDate: toDateOnly(new Date(now.getFullYear() - 1, 0, 1)),
          endDate: toDateOnly(new Date(now.getFullYear() - 1, 11, 31)),
        }),
      },
      {
        pattern: /\btoday\b/i,
        resolver: () => ({
          startDate: toDateOnly(new Date(now.getFullYear(), now.getMonth(), now.getDate())),
          endDate: toDateOnly(new Date(now.getFullYear(), now.getMonth(), now.getDate())),
        }),
      },
      {
        pattern: /\byesterday\b/i,
        resolver: (): DateRange => {
          const yesterday = new Date(now);
          yesterday.setDate(yesterday.getDate() - 1);
          const day = toDateOnly(yesterday);
          return { startDate: day, endDate: day };
        },
      },
      {
        pattern: /\blast\s+30\s+days\b|\bpast\s+30\s+days\b/i,
        resolver: (): DateRange => {
          const start = new Date(now);
          start.setDate(start.getDate() - 30);
          return { startDate: toDateOnly(start), endDate: toDateOnly(now) };
        },
      },
      {
        pattern: /\bpast\s+(\d+)\s+(days?|weeks?|months?)\b/i,
        resolver: (): DateRange => {
          const match = query.match(/\bpast\s+(\d+)\s+(days?|weeks?|months?)\b/i);
          if (!match) throw new Error('No match');
          const amount = parseInt(match[1], 10);
          const unit = match[2].toLowerCase();
          const days = unit.startsWith('week') ? amount * 7 : unit.startsWith('month') ? amount * 30 : amount;
          const startDate = new Date(now);
          startDate.setDate(startDate.getDate() - days);
          return {
            startDate: toDateOnly(startDate),
            endDate: toDateOnly(now),
          };
        },
      },
    ];

    for (const { pattern, resolver } of datePatterns) {
      if (pattern.test(query)) {
        try {
          return resolver();
        } catch {
          continue;
        }
      }
    }

    // No relative phrase — leave dates unset so the LLM is not forced to a window
    return undefined;
  }

  /**
   * Extract category names from query
   */
  private async extractCategories(query: string): Promise<string[] | undefined> {
    const categories: string[] = [];

    // "spent on X" / "on X" / "for X"
    const onMatch = query.match(/\b(?:spent\s+on|on|for)\s+["']?([a-z0-9][\w/-]*(?:\s+[a-z0-9][\w/-]*){0,2})["']?/i);
    if (onMatch?.[1]) {
      const raw = onMatch[1].trim();
      const stop = new Set(['much', 'many', 'long', 'often', 'the', 'a', 'an', 'my', 'this', 'that', 'me']);
      for (const part of raw.split(/[/,]+/).map((p) => p.trim()).filter(Boolean)) {
        if (!stop.has(part.toLowerCase())) {
          categories.push(part.toLowerCase());
        }
      }
    }

    const knownCategories = [
      'food', 'groceries', 'transport', 'entertainment', 'utilities', 'shopping', 'travel',
      'health', 'education', 'restaurant', 'coffee', 'tea', 'chai', 'gas', 'parking',
    ];
    for (const cat of knownCategories) {
      if (new RegExp(`\\b${cat}\\b`, 'i').test(query)) {
        categories.push(cat);
      }
    }

    const unique = [...new Set(categories)];
    return unique.length > 0 ? unique : undefined;
  }

  /**
   * Free-text terms for merchant / description / category ILIKE search
   */
  private extractSearchTerms(query: string): string[] | undefined {
    const terms = new Set<string>();
    const stop = new Set([
      'how', 'much', 'did', 'i', 'spend', 'spent', 'this', 'last', 'month', 'week', 'year',
      'on', 'for', 'the', 'a', 'an', 'my', 'me', 'show', 'what', 'is', 'are', 'total',
      'top', 'days', 'past', 'and', 'or', 'of', 'in', 'at', 'to', 'from',
    ]);

    // Slash compounds: chai/tea
    for (const m of query.matchAll(/\b([a-z]{2,})\/([a-z]{2,})\b/gi)) {
      terms.add(m[1].toLowerCase());
      terms.add(m[2].toLowerCase());
    }

    // after "on" / "for" / "spent on"
    const afterOn = query.match(/\b(?:spent\s+on|on|for)\s+["']?([^?"']+)["']?/i);
    if (afterOn?.[1]) {
      for (const part of afterOn[1].split(/[\s/,]+/)) {
        const t = part.toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (t.length >= 2 && !stop.has(t)) {
          terms.add(t);
        }
      }
    }

    return terms.size > 0 ? [...terms] : undefined;
  }

  /**
   * Extract merchant names from query
   */
  private async extractMerchants(query: string): Promise<string[] | undefined> {
    const merchantPatterns = [
      /(?:at|from|merchant|store|shop|restaurant|cafe)\s+["']?([^"'\s]+(?:\s+[^"'\s]+)*)["']?/i,
    ];

    const merchants: string[] = [];

    for (const pattern of merchantPatterns) {
      const match = query.match(pattern);
      if (match && match[1]) {
        const merchant = match[1].trim();
        // Exclude common false positives
        if (!['the', 'a', 'an', 'this', 'that', 'much', 'many'].includes(merchant.toLowerCase())) {
          merchants.push(merchant);
        }
      }
    }

    return merchants.length > 0 ? merchants : undefined;
  }

  /**
   * Extract amount ranges from query
   */
  private async extractAmounts(query: string): Promise<AmountRange | undefined> {
    const amountRange: AmountRange = {};

    // Min amount: "more than $X", "over $X", "above $X"
    const minMatch = query.match(/(?:more than|over|above|greater than)\s*\$?(\d+(?:,\d{3})*(?:\.\d{2})?)/i);
    if (minMatch) {
      amountRange.min = parseFloat(minMatch[1].replace(/,/g, ''));
    }

    // Max amount: "less than $X", "under $X", "below $X"
    const maxMatch = query.match(/(?:less than|under|below|max|maximum)\s*\$?(\d+(?:,\d{3})*(?:\.\d{2})?)/i);
    if (maxMatch) {
      amountRange.max = parseFloat(maxMatch[1].replace(/,/g, ''));
    }

    return (amountRange.min !== undefined || amountRange.max !== undefined) ? amountRange : undefined;
  }

  /**
   * Extract account references from query
   */
  private async extractAccounts(query: string): Promise<string[] | undefined> {
    const accountPatterns = [
      /(?:account|from account|in account|on card)\s+["']?([^"'\s]+(?:\s+[^"'\s]+)*)["']?/i,
      /\b(checking|savings|credit card|credit|debit|investment|cash|loan)\b/i,
    ];

    const accounts: string[] = [];

    for (const pattern of accountPatterns) {
      const match = query.match(pattern);
      if (match && match[1]) {
        accounts.push(match[1].trim());
      }
    }

    return accounts.length > 0 ? accounts : undefined;
  }

  /**
   * Map natural language terms to column names
   */
  private mapColumns(query: string): Record<string, string> {
    const columnMappings: Record<string, string> = {
      // Amount related
      'spent': 'amount',
      'spending': 'amount',
      'total': 'SUM(amount)',
      'average': 'AVG(amount)',
      'cost': 'amount',
      'price': 'amount',
      'paid': 'amount',

      // Date related
      'when': 'date',
      'date': 'date',
      'time': 'date',
      'month': 'DATE_TRUNC(\'month\', date)',
      'day': 'DATE_TRUNC(\'day\', date)',

      // Merchant related
      'merchant': 'merchant_name',
      'store': 'merchant_name',
      'shop': 'merchant_name',
      'restaurant': 'merchant_name',
      'where': 'merchant_name',

      // Category related
      'category': 'category_id',
      'type': 'category_id',
      'kind': 'category_id',

      // Account related
      'account': 'account_id',
      'card': 'account_id',
      'balance': 'balance',

      // Count related
      'how many': 'COUNT(*)',
      'count': 'COUNT(*)',
      'number of': 'COUNT(*)',
    };

    const result: Record<string, string> = {};
    const lowerQuery = query.toLowerCase();

    for (const [term, column] of Object.entries(columnMappings)) {
      if (lowerQuery.includes(term)) {
        result[term] = column as string;
      }
    }

    return result;
  }

  /**
   * Resolve temporal references with detailed tracking
   */
  private resolveTemporalReferences(query: string, dateRange?: DateRange): {
    startDate?: string;
    endDate?: string;
    resolvedPhrases: Record<string, string>;
  } {
    const resolvedPhrases: Record<string, string> = {};

    const phrasePatterns: Array<{ pattern: RegExp; phrase: string }> = [
      { pattern: /\bthis month\b/i, phrase: 'this month' },
      { pattern: /\blast month\b/i, phrase: 'last month' },
      { pattern: /\bthis week\b/i, phrase: 'this week' },
      { pattern: /\blast week\b/i, phrase: 'last week' },
      { pattern: /\btoday\b/i, phrase: 'today' },
      { pattern: /\byesterday\b/i, phrase: 'yesterday' },
      { pattern: /\bytd\b|\bthis year\b/i, phrase: 'YTD' },
      { pattern: /\blast\s+30\s+days\b|\bpast\s+30\s+days\b/i, phrase: 'last 30 days' },
      { pattern: /\bpast\s+\d+\s+(days?|weeks?|months?)\b/i, phrase: 'past N period' },
    ];

    for (const { pattern, phrase } of phrasePatterns) {
      if (pattern.test(query)) {
        resolvedPhrases[phrase] = dateRange
          ? `${dateRange.startDate} → ${dateRange.endDate}`
          : 'resolved';
      }
    }

    return {
      startDate: dateRange?.startDate,
      endDate: dateRange?.endDate,
      resolvedPhrases,
    };
  }
}
