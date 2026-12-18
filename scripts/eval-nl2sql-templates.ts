/**
 * Score the template NL2SQL path against a fixed question set using the real
 * local model (Ollama). No database needed: entities come from the default
 * category catalog and SQL is built but not run, unless --execute is passed
 * with --workspace <id> (then SQL runs read-only against DATABASE_URL).
 *
 * Usage:
 *   npx tsx scripts/eval-nl2sql-templates.ts
 *   npx tsx scripts/eval-nl2sql-templates.ts --execute --workspace <uuid>
 *
 * Add a question to CASES whenever you find one the path gets wrong, and run
 * this before and after any prompt, model or quantization change.
 */

import { DEFAULT_CATEGORIES } from '../src/modules/transactions/transactions.constants.js';
import { TemplatePipeline } from '../src/modules/nl2sql/ai/templates/template-pipeline.js';
import { loadWorkspaceEntities } from '../src/modules/nl2sql/ai/templates/entity-matcher.js';
import type { Slots } from '../src/modules/nl2sql/ai/templates/slot-schema.js';
import { closeDbConnection } from '../src/db/connection.js';

type Expect = Partial<Pick<Slots, 'intent' | 'transaction_type' | 'group_by' | 'granularity' | 'limit' | 'category' | 'account' | 'merchant' | 'order'>> & {
  fallback?: boolean;
};

const CASES: Array<[string, Expect]> = [
  ['How much did I spend last month?', { intent: 'total', transaction_type: 'expense' }],
  ['How much did I spend on groceries this month?', { intent: 'total', category: 'Groceries' }],
  ['Total spent on rent this year', { intent: 'total', category: 'Rent' }],
  ['What was my income last month?', { intent: 'total', transaction_type: 'income' }],
  ['How much did I earn in 2025?', { intent: 'total', transaction_type: 'income' }],
  ['How many transactions did I have this week?', { intent: 'count' }],
  ['How many times did I order cabs last month?', { intent: 'count', category: 'Cabs & Rides' }],
  ['Average restaurant bill this year', { intent: 'average', category: 'Restaurants' }],
  ['What is my average transaction amount?', { intent: 'average' }],
  ['Top 5 categories this month', { intent: 'top_n', group_by: 'category', limit: 5 }],
  ['Top 3 merchants last month', { intent: 'top_n', group_by: 'merchant', limit: 3 }],
  ['Where did I spend the most money this year?', { intent: 'top_n' }],
  ['What were my 10 biggest expenses last month?', { intent: 'top_n', group_by: 'none', limit: 10 }],
  ['Which account did I spend the most from?', { intent: 'top_n', group_by: 'account' }],
  ['Monthly spending trend', { intent: 'trend', granularity: 'month' }],
  ['Show my weekly spending for the last 3 months', { intent: 'trend', granularity: 'week' }],
  ['Daily spend on fuel this month', { intent: 'trend', granularity: 'day', category: 'Fuel' }],
  ['Compare my spending this month vs last month', { intent: 'compare' }],
  ['Compare income in 2025 and 2024', { intent: 'compare', transaction_type: 'income' }],
  ['Did I spend more on shopping this month than last month?', { intent: 'compare', category: 'Shopping' }],
  ['Show my last 10 transactions', { intent: 'list', limit: 10 }],
  ['List transactions at Swiggy this month', { intent: 'list', merchant: 'Swiggy' }],
  ['Show transactions over 5000 last month', { intent: 'list' }],
  ['Show pharmacy purchases this year', { intent: 'list', category: 'Pharmacy' }],
  ['What is my account balance?', { intent: 'balance' }],
  ['Balance in my HDFC Savings account', { intent: 'balance', account: 'HDFC Savings' }],
  ['How much did I spend on Amazon last month?', { intent: 'total', merchant: 'Amazon' }],
  ['Smallest 3 expenses this week', { intent: 'top_n', order: 'asc', limit: 3 }],
  ['Write me a poem about money', { fallback: true }],
  ['What about last month?', { fallback: true }],
];

const args = process.argv.slice(2);
const execute = args.includes('--execute');
const workspaceId = args[args.indexOf('--workspace') + 1] ?? '00000000-0000-0000-0000-000000000000';

const fixedEntities = {
  categories: DEFAULT_CATEGORIES.map((c, i) => ({ id: `cat-${i}`, name: c.name, parentId: null })),
  accounts: [
    { id: 'acc-1', name: 'HDFC Savings' },
    { id: 'acc-2', name: 'ICICI Credit Card' },
    { id: 'acc-3', name: 'Cash' },
  ],
};

async function main() {
  const pipeline = new TemplatePipeline(
    execute ? { loadEntities: loadWorkspaceEntities } : { loadEntities: async () => fixedEntities, run: async () => [] }
  );

  let pass = 0;
  const started = Date.now();
  for (const [question, want] of CASES) {
    const t0 = Date.now();
    const planned = await pipeline.plan(question, workspaceId);
    const ms = Date.now() - t0;
    const problems: string[] = [];

    if (want.fallback) {
      if (planned.status === 'ok') problems.push(`expected fallback, got ${planned.slots.intent}`);
    } else if (planned.status !== 'ok') {
      problems.push(`fell back: ${planned.reason}`);
    } else {
      for (const [k, v] of Object.entries(want)) {
        const got = planned.slots[k as keyof Slots];
        const same = typeof v === 'string' && typeof got === 'string' ? v.toLowerCase() === got.toLowerCase() : v === got;
        if (!same) problems.push(`${k}: want ${JSON.stringify(v)} got ${JSON.stringify(got)}`);
      }
      if (execute && problems.length === 0) {
        const out = await pipeline.run(question, workspaceId);
        if (out.status !== 'ok') problems.push(`run failed: ${out.reason}`);
      }
    }

    if (problems.length === 0) pass++;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${String(ms).padStart(5)}ms  ${question}${problems.length ? `\n        ${problems.join('; ')}` : ''}`);
  }

  console.log(`\n${pass}/${CASES.length} passed (${Math.round((pass / CASES.length) * 100)}%) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  await closeDbConnection();
}

main().catch(async (err) => {
  console.error(err);
  await closeDbConnection();
  process.exit(1);
});
