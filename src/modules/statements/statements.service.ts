/**
 * Bank statement import: upload -> read rows -> suggest categories ->
 * user reviews the unsure ones -> import through the bulk path -> remember
 * the user's corrections for next time.
 *
 * Reading and categorising run in the background after the upload returns
 * (OCR and the local model can take a while); the client polls the import.
 * The uploaded file is only held in memory for that step. Staged rows are
 * deleted as soon as the import is committed or discarded, and abandoned
 * imports are removed after 7 days.
 */

import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../../db/connection.js';
import { categories as categoriesTable } from '../../db/schema/transactions.js';
import {
  categoryRules,
  statementImportRows,
  statementImports,
  type NewStatementImportRow,
  type StatementImport,
  type StatementImportRow,
} from '../../db/schema/statements.js';
import { config } from '../../config/index.js';
import { HttpError, errors } from '../../utils/http-error.js';
import { logger } from '../../utils/logger.js';
import { TransactionsService } from '../transactions/transactions.service.js';
import { findDuplicates, isoDate } from '../transactions/duplicates.js';
import { detectFileKind, extractStatement, type StatementFileKind } from './parsers/extract.js';
import { openPdf, PdfPasswordError, UnreadableFileError } from './parsers/pdf.js';
import { classifyRows, type CategoryInfo, type LearnedRule } from './classify/classifier.js';
import { extractMerchant, merchantKey } from './classify/merchant.js';
import { OllamaCategoryLlm, type CategoryLlm } from './classify/llm-classifier.js';
import type { CommitStatementInput, UploadStatementInput } from './statements.schema.js';
import type { CreateTransactionInput } from '../transactions/transactions.schema.js';

const STALE_DAYS = 7;
const PROCESSING_TIMEOUT_MIN = 20;

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

export interface ImportView extends StatementImport {
  rows?: StatementImportRow[];
}

export class StatementsService {
  private readonly transactions = new TransactionsService();

  constructor(private readonly llmFactory: () => CategoryLlm | null = defaultLlm) {}

  // ==================== Upload ====================

  async startImport(workspaceId: string, userId: string, file: UploadedFile, input: UploadStatementInput): Promise<StatementImport> {
    const kind = detectFileKind(file.buffer, file.originalname);
    if (!kind) {
      throw new HttpError(415, 'UNSUPPORTED_FILE', 'Upload a PDF, Excel (.xlsx/.xls), CSV or a photo (JPG/PNG) of your statement.');
    }

    if (kind === 'pdf') {
      // Check the password now, so the app can ask for it straight away.
      try {
        const doc = await openPdf(file.buffer, input.password);
        await doc.destroy();
      } catch (err) {
        throw toHttpError(err);
      }
    }

    let currency = input.currency ?? 'INR';
    if (input.accountId) {
      const account = await this.transactions.getAccount(input.accountId, workspaceId).catch(() => null);
      if (!account) throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
      currency = account.currency || currency;
    }

    await this.cleanupStale();

    const busy = await db
      .select({ id: statementImports.id })
      .from(statementImports)
      .where(and(eq(statementImports.workspaceId, workspaceId), eq(statementImports.status, 'processing')))
      .limit(1);
    if (busy.length > 0) {
      throw errors.conflict('Another statement is still being read. Wait for it to finish, then upload again.', 'IMPORT_IN_PROGRESS');
    }

    const [created] = await db
      .insert(statementImports)
      .values({
        workspaceId,
        userId,
        fileName: sanitizeFileName(file.originalname),
        fileKind: kind,
        status: 'processing',
        stage: 'reading',
        accountId: input.accountId ?? null,
        currency,
        threshold: input.threshold ?? config.statements.reviewThreshold,
      })
      .returning();

    // Background work. The buffer is only referenced by this call.
    void this.process(created, file.buffer, kind, input).catch(async (err) => {
      logger.error({ err, importId: created.id }, 'statement import failed');
      const message = err instanceof HttpError || err instanceof UnreadableFileError ? err.message : 'Something went wrong while reading this statement.';
      await this.update(created.id, { status: 'failed', stage: null, error: message }).catch(() => undefined);
    });

    return created;
  }

  /** Read rows, flag duplicates, suggest categories. Exposed for tests (awaitable). */
  async process(imp: StatementImport, buffer: Buffer, kind: StatementFileKind, input: UploadStatementInput): Promise<void> {
    let extraction;
    try {
      extraction = await extractStatement(buffer, kind, { password: input.password, dateOrder: input.dateOrder });
    } catch (err) {
      throw toHttpError(err);
    }

    let rows = extraction.rows;
    const warnings = [...extraction.warnings];
    if (rows.length === 0) {
      await this.update(imp.id, {
        status: 'failed',
        stage: null,
        method: extraction.method,
        error: warnings[0] ?? 'No transactions were found in this file.',
        warnings,
      });
      return;
    }
    if (rows.length > config.statements.maxRows) {
      warnings.push(`Only the first ${config.statements.maxRows} transactions were read.`);
      rows = rows.slice(0, config.statements.maxRows);
    }

    const prepared = rows.map((r) => {
      const merchant = extractMerchant(r.description);
      return { ...r, merchant, merchantKey: merchantKey(merchant || r.description) };
    });

    const duplicates = await findDuplicates(
      imp.workspaceId,
      prepared.map((r) => ({ date: r.date, amount: r.amount, type: r.type, description: r.description, merchantKey: r.merchantKey }))
    );

    const values: NewStatementImportRow[] = prepared.map((r, i) => ({
      importId: imp.id,
      workspaceId: imp.workspaceId,
      rowIndex: i,
      date: r.date,
      description: r.description.slice(0, 500),
      merchant: r.merchant ? r.merchant.slice(0, 100) : null,
      merchantKey: r.merchantKey || null,
      amount: r.amount,
      type: r.type,
      balance: r.balance ?? null,
      reference: r.reference ? r.reference.slice(0, 100) : null,
      balanceOk: r.balanceOk ?? null,
      duplicateOfId: duplicates[i]?.transactionId ?? null,
      duplicateKind: duplicates[i]?.kind ?? null,
    }));
    const inserted: StatementImportRow[] = [];
    for (let i = 0; i < values.length; i += 500) {
      inserted.push(...(await db.insert(statementImportRows).values(values.slice(i, i + 500)).returning()));
    }
    inserted.sort((a, b) => a.rowIndex - b.rowIndex);

    await this.update(imp.id, {
      stage: 'categorising',
      method: extraction.method,
      totalRows: inserted.length,
      warnings,
    });

    const [cats, learned] = await Promise.all([this.loadCategories(imp.workspaceId), this.loadRules(imp.workspaceId)]);
    const llm = config.statements.aiEnabled ? this.llmFactory() : null;
    const result = await classifyRows(
      inserted.map((r) => ({ description: r.description, type: r.type as 'income' | 'expense', amount: r.amount })),
      cats,
      learned,
      {
        llm,
        onProgress: async (done, total) => {
          await this.update(imp.id, { classifiedRows: Math.round((done / Math.max(1, total)) * inserted.length) });
        },
      }
    );

    let reviewRows = 0;
    let duplicateRows = 0;
    for (let i = 0; i < inserted.length; i++) {
      const row = inserted[i];
      const s = result.suggestions[i];
      const exactDuplicate = row.duplicateKind === 'exact';
      const needsReview =
        !exactDuplicate &&
        (!s.categoryId || s.confidence < imp.threshold || row.balanceOk === false || row.duplicateKind === 'possible');
      if (needsReview) reviewRows++;
      if (row.duplicateKind) duplicateRows++;
      await db
        .update(statementImportRows)
        .set({ suggestedCategoryId: s.categoryId, confidence: s.confidence, source: s.source, needsReview })
        .where(eq(statementImportRows.id, row.id));
    }

    await this.update(imp.id, {
      status: 'review',
      stage: null,
      classifiedRows: inserted.length,
      reviewRows,
      duplicateRows,
      warnings: [...warnings, ...result.warnings],
    });
  }

  // ==================== Read ====================

  async list(workspaceId: string): Promise<StatementImport[]> {
    await this.failInterrupted(workspaceId);
    return db
      .select()
      .from(statementImports)
      .where(eq(statementImports.workspaceId, workspaceId))
      .orderBy(desc(statementImports.createdAt))
      .limit(20);
  }

  async get(workspaceId: string, id: string): Promise<ImportView> {
    await this.failInterrupted(workspaceId);
    const imp = await this.find(workspaceId, id);
    if (imp.status !== 'review') return imp;
    const rows = await db
      .select()
      .from(statementImportRows)
      .where(eq(statementImportRows.importId, id))
      .orderBy(asc(statementImportRows.rowIndex));
    return { ...imp, rows: rows.map((r) => ({ ...r, date: isoDate(r.date as string | Date) })) };
  }

  // ==================== Commit / discard ====================

  async commit(workspaceId: string, userId: string, id: string, input: CommitStatementInput) {
    await this.find(workspaceId, id);
    // Claim the import, so a double tap cannot import it twice.
    const [claimed] = await db
      .update(statementImports)
      .set({ status: 'importing', updatedAt: new Date() })
      .where(and(eq(statementImports.id, id), eq(statementImports.workspaceId, workspaceId), eq(statementImports.status, 'review')))
      .returning();
    if (!claimed) {
      throw errors.conflict('This statement is not waiting for review (already imported or discarded).', 'IMPORT_NOT_IN_REVIEW');
    }

    try {
      const accountId = input.accountId === undefined ? claimed.accountId : input.accountId;
      let currency = claimed.currency;
      if (accountId) {
        const account = await this.transactions.getAccount(accountId, workspaceId).catch(() => null);
        if (!account) throw errors.notFound('Account not found', 'ACCOUNT_NOT_FOUND');
        currency = account.currency || currency;
      }

      const rows = await db
        .select()
        .from(statementImportRows)
        .where(eq(statementImportRows.importId, id))
        .orderBy(asc(statementImportRows.rowIndex));
      const overrides = new Map(input.rows.map((r) => [r.id, r]));

      const validCategories = new Set((await this.loadCategories(workspaceId)).map((c) => c.id));
      const chosen: Array<{ row: StatementImportRow; categoryId: string | null; type: 'income' | 'expense' }> = [];
      const items: CreateTransactionInput[] = [];
      let skipped = 0;

      for (const row of rows) {
        const o = overrides.get(row.id);
        const include = o?.include ?? row.duplicateKind !== 'exact';
        if (!include) {
          skipped++;
          continue;
        }
        let categoryId = o && o.categoryId !== undefined ? o.categoryId : row.suggestedCategoryId;
        if (categoryId && !validCategories.has(categoryId)) categoryId = null;
        const type = o?.type ?? (row.type as 'income' | 'expense');
        chosen.push({ row, categoryId, type });
        items.push({
          accountId: accountId ?? undefined,
          categoryId: categoryId ?? undefined,
          amount: row.amount,
          currency,
          type,
          // A readable name ("Swiggy Instamart") as the description; the bank's
          // full narration and reference stay in the notes.
          description: (o?.description ?? (row.merchant ? displayName(row.merchant) : row.description)).slice(0, 500),
          merchant: row.merchant ? displayName(row.merchant).slice(0, 100) : undefined,
          date: isoDate(row.date as string | Date),
          notes: [row.description, row.reference ? `Ref ${row.reference}` : ''].filter(Boolean).join(' · ').slice(0, 1000),
          isPending: false,
          isRecurring: false,
        });
      }

      const result = items.length
        ? await this.transactions.bulkCreateTransactions(workspaceId, userId, items)
        : { created: [], errors: [], duplicates: [] };

      const failedIdx = new Set(result.errors.map((e) => e.index));
      const learned = await this.learn(
        workspaceId,
        chosen.filter((_, idx) => !failedIdx.has(idx))
      );

      await db.delete(statementImportRows).where(eq(statementImportRows.importId, id));
      await this.update(id, {
        status: 'imported',
        importedRows: result.created.length,
        completedAt: new Date(),
        accountId: accountId ?? null,
      });

      return {
        imported: result.created.length,
        skipped,
        failed: result.errors.length,
        errors: result.errors.map((e) => ({ rowIndex: chosen[e.index]?.row.rowIndex ?? e.index, message: e.message })),
        learned,
        transactionIds: result.created.map((t) => t.id),
      };
    } catch (err) {
      // Nothing was committed if we failed before the bulk insert; let the user try again.
      await this.update(id, { status: 'review' }).catch(() => undefined);
      throw err;
    }
  }

  async discard(workspaceId: string, id: string): Promise<void> {
    const imp = await this.find(workspaceId, id);
    if (imp.status === 'importing') {
      throw errors.conflict('This statement is being imported right now.', 'IMPORT_BUSY');
    }
    await db.delete(statementImportRows).where(eq(statementImportRows.importId, id));
    if (imp.status !== 'imported') {
      await this.update(id, { status: 'discarded', stage: null, completedAt: new Date() });
    }
  }

  // ==================== Learning ====================

  /**
   * Remember merchant -> category when the user decided it: they changed the
   * suggestion, or confirmed a row that was sent to review, or kept a rule
   * they had taught before. Untouched confident suggestions teach nothing,
   * so the model's own guesses never reinforce themselves.
   */
  private async learn(
    workspaceId: string,
    chosen: Array<{ row: StatementImportRow; categoryId: string | null; type: 'income' | 'expense' }>
  ): Promise<number> {
    const decisions = new Map<string, { categoryId: string; type: 'income' | 'expense'; merchantKey: string }>();
    for (const { row, categoryId, type } of chosen) {
      if (!categoryId || !row.merchantKey) continue;
      const changed = categoryId !== row.suggestedCategoryId;
      if (!changed && !row.needsReview && row.source !== 'learned') continue;
      decisions.set(`${row.merchantKey}|${type}`, { categoryId, type, merchantKey: row.merchantKey });
    }
    for (const d of decisions.values()) {
      await db
        .insert(categoryRules)
        .values({ workspaceId, merchantKey: d.merchantKey, type: d.type, categoryId: d.categoryId, hits: 1 })
        .onConflictDoUpdate({
          target: [categoryRules.workspaceId, categoryRules.merchantKey, categoryRules.type],
          set: {
            // Same category again: one more confirmation. A new category: start over.
            hits: sql`CASE WHEN ${categoryRules.categoryId} = ${d.categoryId} THEN ${categoryRules.hits} + 1 ELSE 1 END`,
            categoryId: d.categoryId,
            updatedAt: new Date(),
          },
        });
    }
    return decisions.size;
  }

  async listRules(workspaceId: string) {
    return db
      .select({
        id: categoryRules.id,
        merchantKey: categoryRules.merchantKey,
        type: categoryRules.type,
        categoryId: categoryRules.categoryId,
        hits: categoryRules.hits,
        updatedAt: categoryRules.updatedAt,
      })
      .from(categoryRules)
      .where(eq(categoryRules.workspaceId, workspaceId))
      .orderBy(desc(categoryRules.updatedAt))
      .limit(500);
  }

  async deleteRule(workspaceId: string, ruleId: string): Promise<void> {
    const deleted = await db
      .delete(categoryRules)
      .where(and(eq(categoryRules.id, ruleId), eq(categoryRules.workspaceId, workspaceId)))
      .returning({ id: categoryRules.id });
    if (deleted.length === 0) throw errors.notFound('Rule not found', 'RULE_NOT_FOUND');
  }

  // ==================== Helpers ====================

  private async find(workspaceId: string, id: string): Promise<StatementImport> {
    const [imp] = await db
      .select()
      .from(statementImports)
      .where(and(eq(statementImports.id, id), eq(statementImports.workspaceId, workspaceId)))
      .limit(1);
    if (!imp) throw errors.notFound('Statement import not found', 'IMPORT_NOT_FOUND');
    return imp;
  }

  private async update(id: string, values: Partial<typeof statementImports.$inferInsert>): Promise<void> {
    await db.update(statementImports).set({ ...values, updatedAt: new Date() }).where(eq(statementImports.id, id));
  }

  private async loadCategories(workspaceId: string): Promise<CategoryInfo[]> {
    const cats = await this.transactions.getCategories(workspaceId);
    return cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId }));
  }

  private async loadRules(workspaceId: string): Promise<LearnedRule[]> {
    const rows = await db
      .select({ merchantKey: categoryRules.merchantKey, type: categoryRules.type, categoryId: categoryRules.categoryId, hits: categoryRules.hits })
      .from(categoryRules)
      .innerJoin(categoriesTable, eq(categoriesTable.id, categoryRules.categoryId))
      .where(and(eq(categoryRules.workspaceId, workspaceId), sql`${categoriesTable.deletedAt} IS NULL`));
    return rows.map((r) => ({ ...r, type: r.type as 'income' | 'expense' }));
  }

  /** A server restart loses background work: mark such imports failed so the app stops waiting. */
  private async failInterrupted(workspaceId: string): Promise<void> {
    const cutoff = new Date(Date.now() - PROCESSING_TIMEOUT_MIN * 60_000);
    await db
      .update(statementImports)
      .set({ status: 'failed', stage: null, error: 'Reading this statement was interrupted. Upload it again.', updatedAt: new Date() })
      .where(
        and(
          eq(statementImports.workspaceId, workspaceId),
          inArray(statementImports.status, ['processing', 'importing']),
          lt(statementImports.updatedAt, cutoff)
        )
      );
  }

  /** Delete imports nobody finished within a week (their rows go with them). */
  private async cleanupStale(): Promise<void> {
    const cutoff = new Date(Date.now() - STALE_DAYS * 24 * 60 * 60_000);
    await db
      .delete(statementImports)
      .where(and(inArray(statementImports.status, ['processing', 'review', 'failed', 'discarded']), lt(statementImports.updatedAt, cutoff)));
  }
}

function defaultLlm(): CategoryLlm | null {
  return config.llm.provider === 'ollama' ? new OllamaCategoryLlm() : null;
}

/** "SWIGGY INSTAMART" -> "Swiggy Instamart"; short tokens like "HP" stay upper case. */
export function displayName(merchant: string): string {
  return merchant
    .split(' ')
    .map((w) => (w.length <= 2 || /\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}

function sanitizeFileName(name: string): string {
  const base = (name || 'statement').split(/[\\/]/).pop() ?? 'statement';
  return base.replace(/[^\w.\- ()]+/g, '_').slice(0, 120) || 'statement';
}

function toHttpError(err: unknown): Error {
  if (err instanceof PdfPasswordError) {
    return err.reason === 'required'
      ? new HttpError(422, 'PASSWORD_REQUIRED', 'This PDF is password protected. Enter its password.')
      : new HttpError(422, 'PASSWORD_INCORRECT', 'That password did not open the PDF. Try again.');
  }
  if (err instanceof UnreadableFileError) return new HttpError(422, 'UNREADABLE_FILE', err.message);
  return err as Error;
}
