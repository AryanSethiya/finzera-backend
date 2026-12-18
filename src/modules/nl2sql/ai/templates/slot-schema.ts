/**
 * Intent + slot contract between the model and the SQL templates.
 *
 * The same shape exists twice: as a JSON schema handed to Ollama's `format`
 * (so decoding can only produce these fields), and as a Zod schema that
 * re-checks whatever comes back. Dates are deliberately absent: they are
 * resolved in code (see date-resolver.ts).
 */

import { z } from 'zod';

export const INTENTS = [
  'total',
  'count',
  'average',
  'top_n',
  'trend',
  'compare',
  'list',
  'balance',
  'unsupported',
] as const;

export const TRANSACTION_TYPES = ['expense', 'income', 'all'] as const;
export const GROUP_BY = ['category', 'merchant', 'account', 'none'] as const;
export const GRANULARITY = ['day', 'week', 'month', 'year'] as const;
export const ORDER = ['desc', 'asc'] as const;

export type TemplateIntent = (typeof INTENTS)[number];
export type TransactionType = (typeof TRANSACTION_TYPES)[number];
export type GroupBy = (typeof GROUP_BY)[number];
export type Granularity = (typeof GRANULARITY)[number];
export type SortOrder = (typeof ORDER)[number];

const amount = z.number().finite().nonnegative().max(1e12).nullable();

export const slotSchema = z
  .object({
    intent: z.enum(INTENTS),
    transaction_type: z.enum(TRANSACTION_TYPES),
    group_by: z.enum(GROUP_BY),
    granularity: z.enum(GRANULARITY),
    limit: z.number().int().min(1).max(100).nullable(),
    order: z.enum(ORDER),
    category: z.string().trim().min(1).max(120).nullable(),
    account: z.string().trim().min(1).max(120).nullable(),
    merchant: z.string().trim().min(1).max(120).nullable(),
    min_amount: amount,
    max_amount: amount,
  })
  .strict()
  .refine((s) => s.min_amount === null || s.max_amount === null || s.min_amount <= s.max_amount, {
    message: 'min_amount must be <= max_amount',
    path: ['min_amount'],
  });

export type Slots = z.infer<typeof slotSchema>;

const MAX_ENUM_NAMES = 60;

function nameField(names: string[]): Record<string, unknown> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, MAX_ENUM_NAMES);
  // Constrain to real names when we have them; null always allowed.
  return unique.length > 0 ? { enum: [...unique, null] } : { type: 'null' };
}

/**
 * JSON schema for Ollama structured output. Category/account are constrained
 * to the workspace's real names so the model cannot invent one.
 */
export function buildSlotJsonSchema(categoryNames: string[], accountNames: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      intent: { type: 'string', enum: [...INTENTS] },
      transaction_type: { type: 'string', enum: [...TRANSACTION_TYPES] },
      group_by: { type: 'string', enum: [...GROUP_BY] },
      granularity: { type: 'string', enum: [...GRANULARITY] },
      limit: { type: ['integer', 'null'] },
      order: { type: 'string', enum: [...ORDER] },
      category: nameField(categoryNames),
      account: nameField(accountNames),
      merchant: { type: ['string', 'null'] },
      min_amount: { type: ['number', 'null'] },
      max_amount: { type: ['number', 'null'] },
    },
    required: [
      'intent',
      'transaction_type',
      'group_by',
      'granularity',
      'limit',
      'order',
      'category',
      'account',
      'merchant',
      'min_amount',
      'max_amount',
    ],
    additionalProperties: false,
  };
}
