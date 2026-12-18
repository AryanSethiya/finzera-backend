import { describe, expect, it, vi } from 'vitest';
import { SlotExtractionError, SlotExtractor, buildMessages, type StructuredChatClient } from '../slot-extractor.js';
import { buildSlotJsonSchema, slotSchema, type Slots } from '../slot-schema.js';

const valid: Slots = {
  intent: 'total',
  transaction_type: 'expense',
  group_by: 'none',
  granularity: 'month',
  limit: null,
  order: 'desc',
  category: 'Groceries',
  account: null,
  merchant: null,
  min_amount: null,
  max_amount: null,
};

const ctx = {
  categoryNames: ['Groceries', 'Travel'],
  accountNames: ['Checking'],
  mentionedCategories: ['Groceries'],
  mentionedAccounts: [],
};

function fakeClient(...replies: Array<string | Error>): StructuredChatClient & { complete: ReturnType<typeof vi.fn> } {
  const complete = vi.fn();
  for (const r of replies) {
    if (r instanceof Error) complete.mockRejectedValueOnce(r);
    else complete.mockResolvedValueOnce(r);
  }
  return { complete };
}

describe('slot schema', () => {
  it('accepts a complete answer and rejects extra or bad fields', () => {
    expect(slotSchema.safeParse(valid).success).toBe(true);
    expect(slotSchema.safeParse({ ...valid, sql: 'DROP TABLE x' }).success).toBe(false);
    expect(slotSchema.safeParse({ ...valid, intent: 'delete' }).success).toBe(false);
    expect(slotSchema.safeParse({ ...valid, limit: 0 }).success).toBe(false);
    expect(slotSchema.safeParse({ ...valid, min_amount: 50, max_amount: 10 }).success).toBe(false);
    const missing: Partial<Slots> = { ...valid };
    delete missing.category;
    expect(slotSchema.safeParse(missing).success).toBe(false);
  });

  it('JSON schema constrains names to the workspace lists', () => {
    const schema = buildSlotJsonSchema(['Groceries', 'Groceries', 'Travel'], []) as {
      properties: Record<string, { enum?: unknown[]; type?: unknown }>;
      required: string[];
    };
    expect(schema.properties.category.enum).toEqual(['Groceries', 'Travel', null]);
    expect(schema.properties.account).toEqual({ type: 'null' });
    expect(schema.required).toHaveLength(11);
  });
});

describe('SlotExtractor', () => {
  it('returns validated slots on the first good answer', async () => {
    const client = fakeClient(JSON.stringify(valid));
    const result = await new SlotExtractor(client, 2).extract('how much on groceries', ctx);
    expect(result.slots).toEqual(valid);
    expect(result.attempts).toBe(1);
    const [messages, schema] = client.complete.mock.calls[0];
    expect(messages.at(-1).content).toContain('categories mentioned: Groceries');
    expect(schema.properties.category.enum).toContain('Groceries');
  });

  it('retries with the validation error, then succeeds', async () => {
    const client = fakeClient(JSON.stringify({ ...valid, intent: 'sum' }), JSON.stringify(valid));
    const result = await new SlotExtractor(client, 2).extract('q', ctx);
    expect(result.attempts).toBe(2);
    const retryMessages = client.complete.mock.calls[1][0];
    expect(retryMessages.at(-1).content).toMatch(/invalid: intent/);
  });

  it('retries on unparseable JSON', async () => {
    const client = fakeClient('{"intent": ', JSON.stringify(valid));
    const result = await new SlotExtractor(client, 2).extract('q', ctx);
    expect(result.attempts).toBe(2);
  });

  it('gives up after max attempts', async () => {
    const client = fakeClient('{}', '{}');
    await expect(new SlotExtractor(client, 2).extract('q', ctx)).rejects.toBeInstanceOf(SlotExtractionError);
    expect(client.complete).toHaveBeenCalledTimes(2);
  });

  it('does not retry when the model is unreachable', async () => {
    const client = fakeClient(new Error('ECONNREFUSED'));
    await expect(new SlotExtractor(client, 3).extract('q', ctx)).rejects.toThrow(/Model call failed/);
    expect(client.complete).toHaveBeenCalledTimes(1);
  });

  it('prompt lists workspace names and few-shot examples', () => {
    const messages = buildMessages('top merchants', { ...ctx, mentionedCategories: [] });
    expect(messages[0].content).toContain('Categories: Groceries, Travel');
    expect(messages[0].content).toContain('Accounts: Checking');
    expect(messages.filter((m) => m.role === 'assistant').length).toBeGreaterThanOrEqual(3);
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'top merchants' });
  });
});
