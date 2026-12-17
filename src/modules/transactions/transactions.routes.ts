import { Router } from 'express';
import { authMiddleware } from '../../core/middleware/auth.js';
import * as controller from './transactions.controller.js';

const router = Router();

// All routes require authentication
router.use(authMiddleware);

// ==================== Categories ====================
router.get('/categories', controller.getCategories);
router.get('/categories/tree', controller.getCategoryTree);
router.get('/categories/:id', controller.getCategory);
router.post('/categories', controller.createCategory);
router.put('/categories/:id', controller.updateCategory);
router.delete('/categories/:id', controller.deleteCategory);

// ==================== Accounts ====================
router.get('/accounts', controller.getAccounts);
router.get('/accounts/:id', controller.getAccount);
router.post('/accounts', controller.createAccount);
router.put('/accounts/:id', controller.updateAccount);
router.delete('/accounts/:id', controller.deleteAccount);

// ==================== Summary/Analytics ====================
// Must be registered before /:id so "summary" is not captured as an id
router.get('/summary', controller.getTransactionSummary);
router.get('/summary/general', controller.getTransactionSummary);
router.get('/summary/categories', controller.getCategorySummary);

// ==================== Import / Bulk ====================
router.post('/import', controller.importCsv);
router.post('/bulk', controller.bulkCreateTransactions);

// ==================== Transactions ====================
// These are currently mounted under /transactions in app.ts,
// so these paths are relative to that.
router.get('/', controller.getTransactions);
router.get('/:id', controller.getTransaction);
router.post('/', controller.createTransaction);
router.patch('/:id', controller.updateTransaction);
router.delete('/:id', controller.deleteTransaction);

export default router;
