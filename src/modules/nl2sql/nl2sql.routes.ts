import { Router } from 'express';
import { nl2sqlController } from './nl2sql.controller.js';
import { authMiddleware } from '@core/middleware/auth.js';
import { nl2sqlLimiter } from '@core/middleware/rate-limiter.js';

const router = Router();

/**
 * NL2SQL Routes
 * Natural Language to SQL conversion for transaction analytics
 */

// All routes require authentication
router.use(authMiddleware);

// POST /api/v1/nl2sql/query - Execute natural language query
router.post('/query', nl2sqlLimiter, nl2sqlController.query);

// GET /api/v1/nl2sql/history - Recent queries for the workspace
router.get('/history', nl2sqlController.history);

// POST /api/v1/nl2sql/feedback - Submit feedback for query result
router.post('/feedback', nl2sqlController.submitFeedback);

export const nl2sqlRoutes = router;
