/**
 * Template NL2SQL path: resolve dates in code, match entities against the
 * workspace, let the model pick an intent and fill slots, then build and run
 * parameterized SQL.
 *
 * Returns `{ status: 'fallback', reason }` whenever it is not confident, so the
 * orchestrator can hand the question to the free-form SQL generator.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '@db/connection.js';
import { logger } from '@utils/logger.js';
import { defaultTrendRange, resolveDates, type ResolvedRange } from './date-resolver.js';
import {
  findMentions,
  loadWorkspaceEntities,
  resolveName,
  withDescendants,
  type NamedEntity,
  type WorkspaceEntities,
} from './entity-matcher.js';
import { SlotExtractionError, SlotExtractor } from './slot-extractor.js';
import type { Slots } from './slot-schema.js';
import { buildTemplateQuery, type BuiltQuery, type DateWindow, type TemplateParams } from './sql-templates.js';

export type TemplateOutcome =
  | {
      status: 'ok';
      sql: string;
      explanation: string;
      data: Record<string, unknown>[];
      slots: Slots;
      attempts: number;
    }
  | { status: 'fallback'; reason: string; slots?: Slots; attempts?: number };

export interface TemplateDeps {
  loadEntities: (workspaceId: string) => Promise<WorkspaceEntities>;
  extractor: Pick<SlotExtractor, 'extract'>;
  run: (query: SQL) => Promise<Record<string, unknown>[]>;
  now: () => Date;
}

/** Read-only transaction with a statement timeout. */
export async function runReadOnly(query: SQL): Promise<Record<string, unknown>[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    await tx.execute(sql`SET LOCAL statement_timeout = 5000`);
    const rows = await tx.execute(query);
    return (Array.isArray(rows) ? rows : []) as Record<string, unknown>[];
  });
}

// Follow-ups lean on the previous turn, which templates cannot see.
const FOLLOW_UP = /^\s*(what about|how about|and\b|same\b|now\b|instead\b|also\b|what if)/i;

function groupFromWords(query: string): Slots['group_by'] | null {
  if (/\bcategor(?:y|ies)\b/i.test(query)) return 'category';
  if (/\b(?:merchants?|stores?|shops?|vendors?|payees?)\b/i.test(query)) return 'merchant';
  if (/\baccounts?\b/i.test(query)) return 'account';
  return null;
}

function toWindow(r: ResolvedRange): DateWindow {
  return { start: r.start, end: r.end, label: r.label };
}

export class TemplatePipeline {
  private readonly deps: TemplateDeps;

  constructor(deps: Partial<TemplateDeps> = {}) {
    this.deps = {
      loadEntities: deps.loadEntities ?? loadWorkspaceEntities,
      extractor: deps.extractor ?? new SlotExtractor(),
      run: deps.run ?? runReadOnly,
      now: deps.now ?? (() => new Date()),
    };
  }

  /** Steps up to (not including) execution. Exposed for tests and evals. */
  async plan(
    query: string,
    workspaceId: string
  ): Promise<{ status: 'ok'; built: BuiltQuery; slots: Slots; attempts: number } | Extract<TemplateOutcome, { status: 'fallback' }>> {
    if (FOLLOW_UP.test(query)) return { status: 'fallback', reason: 'follow-up question needs conversation context' };

    const now = this.deps.now();
    const { ranges } = resolveDates(query, now);
    const entities = await this.deps.loadEntities(workspaceId);
    // Low threshold: these are only hints to the model (and exact ones may fill an empty slot).
    const catMentions = findMentions(query, entities.categories, 0.6).slice(0, 5);
    const acctMentions = findMentions(query, entities.accounts, 0.6).slice(0, 3);

    let slots: Slots;
    let attempts: number;
    try {
      const result = await this.deps.extractor.extract(query, {
        categoryNames: entities.categories.map((c) => c.name),
        accountNames: entities.accounts.map((a) => a.name),
        mentionedCategories: catMentions.map((m) => m.entity.name),
        mentionedAccounts: acctMentions.map((m) => m.entity.name),
      });
      slots = result.slots;
      attempts = result.attempts;
    } catch (error) {
      const reason = error instanceof SlotExtractionError ? error.message : `extractor error: ${String(error)}`;
      return { status: 'fallback', reason };
    }

    const fallback = (reason: string) => ({ status: 'fallback' as const, reason, slots, attempts });

    // Small models sometimes drop the grouping on "top N categories"; the words say it.
    if (slots.intent === 'top_n' && slots.group_by === 'none') {
      const grouped = groupFromWords(query);
      if (grouped) slots = { ...slots, group_by: grouped };
    }

    if (slots.intent === 'unsupported') return fallback('model marked question unsupported');

    // Category: model choice must map to a real one. If the model left it empty
    // but exactly one category is named verbatim in the question, use that.
    let category: NamedEntity | null = null;
    if (slots.category) {
      category = resolveName(slots.category, entities.categories);
      if (!category) return fallback(`unknown category "${slots.category}"`);
    } else {
      const exact = catMentions.filter((m) => m.score === 1);
      if (exact.length === 1 && slots.intent !== 'balance') category = exact[0].entity;
    }

    let account: NamedEntity | null = null;
    if (slots.account) {
      account = resolveName(slots.account, entities.accounts);
      if (!account) return fallback(`unknown account "${slots.account}"`);
      // Accounts are named by the user, so the question must mention it. This stops
      // the model mapping "HDFC Savings" onto whatever account happens to exist.
      const chosen = account;
      if (!acctMentions.some((m) => m.entity.id === chosen.id)) {
        return fallback(`account "${account.name}" is not mentioned in the question`);
      }
    } else {
      const exact = acctMentions.filter((m) => m.score === 1);
      if (exact.length === 1) account = exact[0].entity;
    }

    // A merchant the model invented that the user never wrote is ignored.
    let merchant = slots.merchant ?? undefined;
    if (merchant && !query.toLowerCase().includes(merchant.toLowerCase())) merchant = undefined;
    // A "merchant" that is really the chosen category is not a merchant filter.
    if (merchant && category && merchant.toLowerCase() === category.name.toLowerCase()) merchant = undefined;

    const params: TemplateParams = {
      workspaceId,
      intent: slots.intent,
      transactionType: slots.transaction_type,
      groupBy: slots.group_by,
      granularity: slots.granularity,
      limit: slots.limit,
      order: slots.order,
      categoryIds: category ? withDescendants(category.id, entities.categories) : undefined,
      categoryLabel: category?.name,
      accountIds: account ? [account.id] : undefined,
      accountLabel: account?.name,
      merchant,
      minAmount: slots.min_amount ?? undefined,
      maxAmount: slots.max_amount ?? undefined,
    };

    if (slots.intent === 'compare') {
      if (ranges.length !== 2) return fallback(`compare needs two time periods, found ${ranges.length}`);
      params.periods = [toWindow(ranges[0]), toWindow(ranges[1])];
    } else {
      if (ranges.length > 1) return fallback(`found ${ranges.length} time periods for a ${slots.intent} question`);
      if (ranges.length === 1) params.window = toWindow(ranges[0]);
      else if (slots.intent === 'trend') params.window = toWindow(defaultTrendRange(slots.granularity, now));
    }

    return { status: 'ok', built: buildTemplateQuery(params), slots, attempts };
  }

  async run(query: string, workspaceId: string): Promise<TemplateOutcome> {
    const planned = await this.plan(query, workspaceId);
    if (planned.status !== 'ok') {
      logger.info({ workspaceId, reason: planned.reason, slots: planned.slots }, 'Template path fell back');
      return planned;
    }

    try {
      const data = await this.deps.run(planned.built.query);
      return {
        status: 'ok',
        sql: planned.built.display,
        explanation: planned.built.explanation,
        data,
        slots: planned.slots,
        attempts: planned.attempts,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ workspaceId, error: message, sql: planned.built.text }, 'Template SQL failed');
      return { status: 'fallback', reason: `template SQL failed: ${message}`, slots: planned.slots, attempts: planned.attempts };
    }
  }
}
