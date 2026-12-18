import { Response } from 'express';
import { TransactionsService } from './transactions.service.js';
import { AuthRequest } from '../../core/middleware/auth.js';
import {
  createCategorySchema,
  updateCategorySchema,
  createAccountSchema,
  updateAccountSchema,
  createTransactionSchema,
  updateTransactionSchema,
  getTransactionsQuerySchema,
  importCsvSchema,
  bulkCreateTransactionsSchema,
} from './transactions.schema.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { NL2SQLCacheManager } from '../nl2sql/cache/cache-manager.js';

const transactionsService = new TransactionsService();

// ==================== Categories ====================

export const getCategories = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const categories = await transactionsService.getCategories(req.user.workspaceId);
  res.status(200).json({ categories });
});

export const getCategoryTree = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const categories = await transactionsService.getCategoryTree(req.user.workspaceId);
  res.status(200).json({ categories });
});

export const getCategory = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const category = await transactionsService.getCategory(id, req.user.workspaceId);
  res.status(200).json({ category });
});

export const createCategory = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = createCategorySchema.parse(req.body);
  const category = await transactionsService.createCategory(req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(201).json({ category });
});

export const updateCategory = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const input = updateCategorySchema.parse(req.body);
  const category = await transactionsService.updateCategory(id, req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ category });
});

export const deleteCategory = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  await transactionsService.deleteCategory(id, req.user.workspaceId, req.user.userId);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ message: 'Category deleted successfully' });
});

// ==================== Accounts ====================

export const getAccounts = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const accounts = await transactionsService.getAccounts(req.user.workspaceId);
  res.status(200).json({ accounts });
});

export const getAccount = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const account = await transactionsService.getAccount(id, req.user.workspaceId);
  res.status(200).json({ account });
});

export const createAccount = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = createAccountSchema.parse(req.body);
  const account = await transactionsService.createAccount(req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(201).json({ account });
});

export const updateAccount = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const input = updateAccountSchema.parse(req.body);
  const account = await transactionsService.updateAccount(id, req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ account });
});

export const deleteAccount = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  await transactionsService.deleteAccount(id, req.user.workspaceId, req.user.userId);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ message: 'Account deleted successfully' });
});

// ==================== Transactions ====================

export const getTransactions = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const query = getTransactionsQuerySchema.parse(req.query);
  const result = await transactionsService.getTransactions(req.user.workspaceId, query);
  res.status(200).json(result);
});

export const getTransaction = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const transaction = await transactionsService.getTransaction(id, req.user.workspaceId);
  res.status(200).json({ transaction });
});

export const createTransaction = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = createTransactionSchema.parse(req.body);
  const transaction = await transactionsService.createTransaction(req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(201).json({ transaction });
});

export const updateTransaction = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  const input = updateTransactionSchema.parse(req.body);
  const transaction = await transactionsService.updateTransaction(id, req.user.workspaceId, req.user.userId, input);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ transaction });
});

export const deleteTransaction = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { id } = req.params;
  await transactionsService.deleteTransaction(id, req.user.workspaceId, req.user.userId);
  
  // Invalidate AI cache
  await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  
  res.status(200).json({ message: 'Transaction deleted successfully' });
});

// ==================== Import / Bulk ====================

export const importCsv = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = importCsvSchema.parse(req.body);
  const result = await transactionsService.importCsv(req.user.workspaceId, req.user.userId, input);

  if (result.imported > 0) {
    await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  }

  res.status(result.skipped ? 200 : 201).json(result);
});

export const bulkCreateTransactions = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const input = bulkCreateTransactionsSchema.parse(req.body);
  const result = await transactionsService.bulkCreateTransactions(
    req.user.workspaceId,
    req.user.userId,
    input.transactions,
    { skipDuplicates: input.skipDuplicates }
  );

  if (result.created.length > 0) {
    await NL2SQLCacheManager.purgeWorkspace(req.user.workspaceId);
  }

  res.status(207).json({
    created: result.created,
    errors: result.errors,
    duplicates: result.duplicates,
    imported: result.created.length,
    failed: result.errors.length,
  });
});

// ==================== Summary/Analytics ====================

export const getTransactionSummary = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) {
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'startDate and endDate are required' } });
    return;
  }

  const summary = await transactionsService.getTransactionSummary(req.user.workspaceId, startDate as string, endDate as string);
  res.status(200).json({ summary });
});

export const getCategorySummary = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.user?.workspaceId) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } });
    return;
  }

  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) {
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'startDate and endDate are required' } });
    return;
  }

  const summary = await transactionsService.getCategorySummary(req.user.workspaceId, startDate as string, endDate as string);
  res.status(200).json({ summary });
});
