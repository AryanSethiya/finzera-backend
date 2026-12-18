/**
 * Ask the local model (Ollama, qwen2.5-coder:3b by default) to pick a category
 * for transactions the rules could not place.
 *
 * The answer is constrained to the workspace's category names with a JSON
 * schema (Ollama `format`), and the confidence is the model's own probability
 * for the category it wrote, read from the token log-probabilities. A small
 * model's self-reported "confidence" is not reliable; its token probabilities
 * are a much better signal, and they cost nothing extra.
 */

import { config } from '../../../config/index.js';
import { logger } from '../../../utils/logger.js';

export interface LlmItem {
  /** Caller's id for the row (index into its list). */
  i: number;
  type: 'income' | 'expense';
  amount: string;
  merchant: string;
  description: string;
}

export interface LlmCategoryOption {
  name: string;
  kind: 'income' | 'expense' | 'any';
}

export interface LlmExample {
  merchant: string;
  category: string;
}

export interface LlmAnswer {
  i: number;
  category: string | null;
  /** 0..1 */
  confidence: number;
}

export interface CategoryLlm {
  classify(items: LlmItem[], categories: LlmCategoryOption[], examples: LlmExample[]): Promise<LlmAnswer[]>;
}

const UNKNOWN = 'Unknown';

interface OllamaLogprob {
  token: string;
  logprob: number;
}

export function buildPrompt(items: LlmItem[], categories: LlmCategoryOption[], examples: LlmExample[]): { system: string; user: string } {
  const names = (kind: LlmCategoryOption['kind']) => categories.filter((c) => c.kind === kind).map((c) => c.name).join(', ') || '(none)';
  const system = [
    'You sort bank transactions into budget categories for a person in India.',
    'For each numbered transaction pick exactly one category name from the lists.',
    `Expense categories: ${names('expense')}.`,
    `Income categories: ${names('income')}.`,
    `Either direction: ${names('any')}.`,
    'Income rows take an income category or an either-direction one; expense rows take an expense or either-direction one.',
    'A payment to a person\'s name (not a shop) with no other clue is usually Friends & Splits or Transfers if those exist.',
    `Answer "${UNKNOWN}" when the transaction gives no real clue. Never invent a category.`,
  ].join('\n');

  const lines: string[] = [];
  if (examples.length) {
    lines.push('This person filed these merchants before:');
    for (const e of examples) lines.push(`- ${e.merchant} -> ${e.category}`);
    lines.push('');
  }
  lines.push('Transactions:');
  for (const item of items) {
    const narration = item.description.length > 90 ? `${item.description.slice(0, 90)}…` : item.description;
    lines.push(`${item.i}. ${item.type} ${item.amount} | merchant: ${item.merchant || '?'} | narration: ${narration}`);
  }
  return { system, user: lines.join('\n') };
}

export function buildSchema(categories: LlmCategoryOption[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            i: { type: 'integer' },
            category: { type: 'string', enum: [...categories.map((c) => c.name), UNKNOWN] },
          },
          required: ['i', 'category'],
        },
      },
    },
    required: ['results'],
  };
}

/**
 * Probability of each "category" value in the reply, from token log-probs.
 * Returns one probability per category value, in reply order.
 */
export function categoryProbabilities(content: string, logprobs: OllamaLogprob[] | undefined): number[] | null {
  if (!logprobs || logprobs.length === 0) return null;
  // Token start offsets in the reply text.
  const starts: number[] = [];
  let text = '';
  for (const lp of logprobs) {
    starts.push(text.length);
    text += lp.token;
  }
  if (text !== content) {
    // Token stream does not line up with the content (should not happen); give up.
    return null;
  }
  const probs: number[] = [];
  const re = /"category"\s*:\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const valueStart = m.index + m[0].length - m[1].length - 1;
    const valueEnd = valueStart + m[1].length;
    let sum = 0;
    for (let t = 0; t < logprobs.length; t++) {
      const s = starts[t];
      const e = s + logprobs[t].token.length;
      if (e > valueStart && s < valueEnd) sum += logprobs[t].logprob;
    }
    probs.push(Math.exp(sum));
  }
  return probs;
}

export class OllamaCategoryLlm implements CategoryLlm {
  constructor(
    private readonly baseUrl = config.ollama.baseUrl,
    private readonly model = config.ollama.chatModel,
    private readonly timeoutMs = 120_000
  ) {}

  async classify(items: LlmItem[], categories: LlmCategoryOption[], examples: LlmExample[]): Promise<LlmAnswer[]> {
    if (items.length === 0) return [];
    const { system, user } = buildPrompt(items, categories, examples);
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: buildSchema(categories),
        logprobs: true,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        options: { temperature: 0, seed: 0, num_ctx: 4096 },
        keep_alive: '10m',
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Ollama responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const body = (await res.json()) as { message?: { content?: string }; logprobs?: OllamaLogprob[] };
    const content = body.message?.content ?? '';
    let parsed: { results?: Array<{ i?: unknown; category?: unknown }> };
    try {
      parsed = JSON.parse(content);
    } catch {
      logger.warn({ content: content.slice(0, 300) }, 'statement classifier: model reply was not JSON');
      return [];
    }
    const probs = categoryProbabilities(content, body.logprobs);
    const known = new Set(categories.map((c) => c.name));
    const wanted = new Set(items.map((x) => x.i));
    const answers: LlmAnswer[] = [];
    (parsed.results ?? []).forEach((r, idx) => {
      const i = typeof r.i === 'number' ? r.i : Number(r.i);
      if (!wanted.has(i)) return;
      const category = typeof r.category === 'string' && known.has(r.category) ? r.category : null;
      // Without log-probs we cannot tell how sure the model is: stay below any sane threshold.
      const p = probs?.[idx] ?? 0.5;
      answers.push({ i, category, confidence: category ? p : 0 });
    });
    return answers;
  }
}
