/**
 * Seed Script: NL2SQL Examples
 *
 * Populates the nl2sql_examples table with high-quality NL→SQL pairs for few-shot retrieval.
 * Run this after migrations to enable example-based prompting.
 *
 * Usage: pnpm tsx scripts/seed-nl2sql-examples.ts
 */

import { db } from '../src/db/connection.js';
import { sql } from 'drizzle-orm';
import { nl2sqlExamples } from '../src/db/schema/core.js';
import { embeddings } from '../src/modules/nl2sql/ai/embeddings.js';
import { logger } from '../src/utils/logger.js';

// High-quality NL2SQL example pairs for few-shot learning
const EXAMPLES: Array<{
  naturalQuery: string;
  generatedSql: string;
  explanation: string;
  isVerified: boolean;
}> = [
  {
    naturalQuery: "How much did I spend this month?",
    generatedSql: "SELECT SUM(amount) as total_spent, COUNT(*) as transaction_count FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND date >= DATE_TRUNC('month', NOW()) AND date < (DATE_TRUNC('month', NOW()) + INTERVAL '1 month')",
    explanation: "Total spending for current month using debit transactions",
    isVerified: true,
  },
  {
    naturalQuery: "Show my spending by category",
    generatedSql: "SELECT c.name as category_name, SUM(t.amount) as total_amount, COUNT(*) as transaction_count FROM transactions t LEFT JOIN categories c ON t.category_id = c.id WHERE t.workspace_id = '{workspace_id}' AND t.type = 'debit' GROUP BY c.id, c.name ORDER BY total_amount DESC",
    explanation: "Spending breakdown grouped by category with totals",
    isVerified: true,
  },
  {
    naturalQuery: "What is my account balance?",
    generatedSql: "SELECT id, name, type, balance, currency FROM accounts WHERE workspace_id = '{workspace_id}' ORDER BY type, name",
    explanation: "Current balances for all accounts in workspace",
    isVerified: true,
  },
  {
    naturalQuery: "Show transactions at Starbucks",
    generatedSql: "SELECT * FROM transactions WHERE workspace_id = '{workspace_id}' AND merchant_name ILIKE '%starbucks%' ORDER BY date DESC LIMIT 100",
    explanation: "All transactions at Starbucks merchant",
    isVerified: true,
  },
  {
    naturalQuery: "How much did I spend on food last month?",
    generatedSql: "SELECT SUM(t.amount) as total_spent, COUNT(*) as transaction_count FROM transactions t JOIN categories c ON t.category_id = c.id WHERE t.workspace_id = '{workspace_id}' AND t.type = 'debit' AND c.name ILIKE '%food%' AND t.date >= DATE_TRUNC('month', NOW() - INTERVAL '1 month') AND t.date < DATE_TRUNC('month', NOW())",
    explanation: "Food category spending for last month",
    isVerified: true,
  },
  {
    naturalQuery: "Show my top 10 merchants by spending",
    generatedSql: "SELECT merchant_name, SUM(amount) as total_spent, COUNT(*) as transaction_count FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND merchant_name IS NOT NULL GROUP BY merchant_name ORDER BY total_spent DESC LIMIT 10",
    explanation: "Top 10 merchants ranked by total spending",
    isVerified: true,
  },
  {
    naturalQuery: "What was my spending trend over the past 30 days?",
    generatedSql: "SELECT DATE(date) as transaction_date, SUM(amount) as daily_total, COUNT(*) as daily_count FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND date >= NOW() - INTERVAL '30 days' GROUP BY DATE(date) ORDER BY transaction_date",
    explanation: "Daily spending totals for trend analysis over 30 days",
    isVerified: true,
  },
  {
    naturalQuery: "Compare my spending this month vs last month",
    generatedSql: "SELECT TO_CHAR(date, 'YYYY-MM') as month, SUM(amount) as total_spent, COUNT(*) as transaction_count FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND date >= DATE_TRUNC('month', NOW() - INTERVAL '1 month') GROUP BY TO_CHAR(date, 'YYYY-MM') ORDER BY month",
    explanation: "Monthly spending comparison for current and previous month",
    isVerified: true,
  },
  {
    naturalQuery: "Show me all transactions over $100",
    generatedSql: "SELECT * FROM transactions WHERE workspace_id = '{workspace_id}' AND amount >= 100 ORDER BY amount DESC LIMIT 100",
    explanation: "Transactions with amount greater than or equal to $100",
    isVerified: true,
  },
  {
    naturalQuery: "What is my total income this year?",
    generatedSql: "SELECT SUM(amount) as total_income, COUNT(*) as transaction_count FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'credit' AND date >= DATE_TRUNC('year', NOW())",
    explanation: "Total income (credit transactions) for current year",
    isVerified: true,
  },
  {
    naturalQuery: "Show pending transactions",
    generatedSql: "SELECT * FROM transactions WHERE workspace_id = '{workspace_id}' AND is_pending = true ORDER BY date DESC LIMIT 100",
    explanation: "All pending transactions not yet posted",
    isVerified: true,
  },
  {
    naturalQuery: "How many transactions did I have this week?",
    generatedSql: "SELECT COUNT(*) as transaction_count, SUM(amount) as total_amount FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND date >= DATE_TRUNC('week', NOW())",
    explanation: "Transaction count and total for current week",
    isVerified: true,
  },
  {
    naturalQuery: "What are my recurring transactions?",
    generatedSql: "SELECT * FROM transactions WHERE workspace_id = '{workspace_id}' AND is_recurring = true ORDER BY date DESC LIMIT 100",
    explanation: "All transactions marked as recurring",
    isVerified: true,
  },
  {
    naturalQuery: "Show spending breakdown by account",
    generatedSql: "SELECT a.name as account_name, a.type as account_type, SUM(t.amount) as total_spent, COUNT(*) as transaction_count FROM transactions t JOIN accounts a ON t.account_id = a.id WHERE t.workspace_id = '{workspace_id}' AND t.type = 'debit' GROUP BY a.id, a.name, a.type ORDER BY total_spent DESC",
    explanation: "Spending breakdown grouped by account",
    isVerified: true,
  },
  {
    naturalQuery: "What was my average transaction amount this month?",
    generatedSql: "SELECT AVG(amount) as average_amount, MIN(amount) as min_amount, MAX(amount) as max_amount FROM transactions WHERE workspace_id = '{workspace_id}' AND type = 'debit' AND date >= DATE_TRUNC('month', NOW())",
    explanation: "Average, minimum, and maximum transaction amounts for current month",
    isVerified: true,
  },
];

async function seedNL2SQLExamples() {
  logger.info('Starting NL2SQL examples seed...');

  let inserted = 0;
  let failed = 0;

  for (const example of EXAMPLES) {
    try {
      // Generate embedding for the natural language query
      const embedding = await embeddings.embedQuery(example.naturalQuery);

      // Insert into database
      await db.insert(nl2sqlExamples).values({
        workspaceId: null, // Global examples shared across workspaces
        naturalQuery: example.naturalQuery,
        generatedSql: example.generatedSql,
        explanation: example.explanation,
        embedding: `[${embedding.join(',')}]`,
        isVerified: example.isVerified,
        successCount: 0,
        failureCount: 0,
      });

      inserted++;
      logger.debug({ query: example.naturalQuery.substring(0, 50) }, 'Inserted example');
    } catch (error: any) {
      failed++;
      logger.warn({ query: example.naturalQuery.substring(0, 50), error: error.message }, 'Failed to insert example');
    }
  }

  logger.info({ inserted, failed }, 'NL2SQL examples seed completed');

  // Verify the seed
  const result = await db.select({ count: sql<number>`COUNT(*)` }).from(nl2sqlExamples);
  logger.info({ totalInDb: result[0]?.count }, 'Verification complete');
}

// Run the seed
seedNL2SQLExamples()
  .then(() => {
    logger.info('Seed script finished successfully');
    process.exit(0);
  })
  .catch((error) => {
    logger.error({ error }, 'Seed script failed');
    process.exit(1);
  });
