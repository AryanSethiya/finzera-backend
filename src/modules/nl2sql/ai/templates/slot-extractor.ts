/**
 * Ask the model for intent + slots as JSON, constrained by a JSON schema
 * (Ollama `format`) and re-checked with Zod. Temperature 0.
 *
 * On a parse or validation failure the next attempt shows the model its
 * previous answer and the error, so a retry is not just the same call again.
 */

import { config } from '@config/index.js';
import { logger } from '@utils/logger.js';
import { buildSlotJsonSchema, slotSchema, type Slots } from './slot-schema.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Minimal client so tests can swap in a fake model. */
export interface StructuredChatClient {
  complete(messages: ChatMessage[], jsonSchema: Record<string, unknown>): Promise<string>;
}

export class OllamaStructuredClient implements StructuredChatClient {
  constructor(
    private readonly baseUrl = config.ollama.baseUrl,
    private readonly model = config.ollama.chatModel,
    private readonly timeoutMs = 30_000
  ) {}

  async complete(messages: ChatMessage[], jsonSchema: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages,
        format: jsonSchema,
        stream: false,
        options: { temperature: 0, seed: 0 },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Ollama responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const body = (await res.json()) as { message?: { content?: string } };
    return body.message?.content ?? '';
  }
}

export interface ExtractionContext {
  categoryNames: string[];
  accountNames: string[];
  /** Names the matcher already found in the question, as hints. */
  mentionedCategories: string[];
  mentionedAccounts: string[];
}

export interface ExtractionResult {
  slots: Slots;
  attempts: number;
  raw: string;
}

export class SlotExtractionError extends Error {
  constructor(message: string, public readonly attempts: number) {
    super(message);
    this.name = 'SlotExtractionError';
  }
}

const SYSTEM_PROMPT = `You turn a personal-finance question into JSON that selects a query template.
Intents:
- total: sum of money ("how much did I spend")
- count: number of transactions ("how many")
- average: average transaction amount
- top_n: biggest categories, merchants or accounts; or largest single transactions (group_by "none")
- trend: amounts over time (granularity day, week, month or year)
- compare: the same amount across two time periods
- list: show individual transactions
- balance: current account balances
- unsupported: anything else
Rules:
- Ignore dates and time periods. They are handled separately. Never put a date in any field.
- transaction_type: "expense" for spend, spent, paid, cost, bills; "income" for income, earned, salary; otherwise "all".
- category and account: only an exact name from the lists, otherwise null.
- merchant: a store or payee the user names that is not a category, otherwise null.
- limit: the number asked for in top or list questions, otherwise null.
- "daily", "weekly", "monthly", "per month" or "over time" means trend with that granularity.
- "show", "list" or "which transactions" means list, even with a category.
- "which category/merchant/account ... most" means top_n grouped by that.
- group_by: "none" unless the user wants a breakdown. granularity: "month" unless stated.
- order: "asc" only for smallest or least, otherwise "desc".`;

const EXAMPLES: Array<{ q: string; a: Partial<Slots> }> = [
  { q: 'How much did I spend on groceries last month?', a: { intent: 'total', transaction_type: 'expense', category: 'Groceries' } },
  { q: 'Top 5 merchants this year', a: { intent: 'top_n', transaction_type: 'expense', group_by: 'merchant', limit: 5 } },
  { q: 'Weekly restaurant spending', a: { intent: 'trend', transaction_type: 'expense', granularity: 'week', category: 'Restaurants' } },
  { q: 'Show my travel expenses', a: { intent: 'list', transaction_type: 'expense', category: 'Travel' } },
  { q: 'Compare income this month vs last month', a: { intent: 'compare', transaction_type: 'income' } },
  { q: 'List transactions at Starbucks over $20', a: { intent: 'list', merchant: 'Starbucks', min_amount: 20 } },
];

const DEFAULTS: Slots = {
  intent: 'unsupported',
  transaction_type: 'all',
  group_by: 'none',
  granularity: 'month',
  limit: null,
  order: 'desc',
  category: null,
  account: null,
  merchant: null,
  min_amount: null,
  max_amount: null,
};

export function buildMessages(query: string, ctx: ExtractionContext): ChatMessage[] {
  const list = (names: string[]) => (names.length ? names.slice(0, 60).join(', ') : '(none)');
  const system = [
    SYSTEM_PROMPT,
    `Categories: ${list(ctx.categoryNames)}`,
    `Accounts: ${list(ctx.accountNames)}`,
  ].join('\n');

  const messages: ChatMessage[] = [{ role: 'system', content: system }];
  for (const ex of EXAMPLES) {
    messages.push({ role: 'user', content: ex.q });
    messages.push({ role: 'assistant', content: JSON.stringify({ ...DEFAULTS, ...ex.a }) });
  }

  const hints: string[] = [];
  if (ctx.mentionedCategories.length) hints.push(`categories mentioned: ${ctx.mentionedCategories.join(', ')}`);
  if (ctx.mentionedAccounts.length) hints.push(`accounts mentioned: ${ctx.mentionedAccounts.join(', ')}`);
  messages.push({ role: 'user', content: hints.length ? `${query}\n(${hints.join('; ')})` : query });
  return messages;
}

export class SlotExtractor {
  constructor(
    private readonly client: StructuredChatClient = new OllamaStructuredClient(),
    private readonly maxAttempts = config.nl2sql.templateAttempts
  ) {}

  async extract(query: string, ctx: ExtractionContext): Promise<ExtractionResult> {
    const schema = buildSlotJsonSchema(ctx.categoryNames, ctx.accountNames);
    const messages = buildMessages(query, ctx);
    let lastError = 'no attempts made';

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let raw = '';
      try {
        raw = await this.client.complete(messages, schema);
        const parsed = slotSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          return { slots: parsed.data, attempts: attempt, raw };
        }
        lastError = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (!raw) {
          // Transport failure (Ollama down, timeout): retrying will not help.
          throw new SlotExtractionError(`Model call failed: ${lastError}`, attempt);
        }
      }

      logger.debug({ attempt, error: lastError }, 'Template slot extraction rejected');
      messages.push({ role: 'assistant', content: raw });
      messages.push({ role: 'user', content: `That JSON was invalid: ${lastError}. Reply with corrected JSON only.` });
    }

    throw new SlotExtractionError(`Invalid slots after ${this.maxAttempts} attempt(s): ${lastError}`, this.maxAttempts);
  }
}
