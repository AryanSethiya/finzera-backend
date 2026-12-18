import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import pinoHttp from 'pino-http';
import { v4 as uuidv4 } from 'uuid';

import { config } from './config/index.js';
import { logger } from './utils/logger.js';
import { errorHandler } from './core/middleware/error-handler.js';
import { apiLimiter } from './core/middleware/rate-limiter.js';
import { requestId } from './core/middleware/request-id.js';
import { getHealthReport } from './core/health.js';

// Route imports
import { authRoutes } from './modules/auth/auth.routes.js';
import { workspaceRoutes } from './modules/workspace/workspace.routes.js';
import transactionsRouter from './modules/transactions/transactions.routes.js';
import { nl2sqlRoutes } from './modules/nl2sql/nl2sql.routes.js';
import { billingRoutes } from './modules/billing/billing.routes.js';
import { statementRoutes } from './modules/statements/statements.routes.js';
import { stripeWebhook } from './modules/billing/billing.controller.js';

export function createApp(): Express {
  const app = express();

  // Security middleware
  app.use(helmet());
  app.use(cors({
    origin: config.app.corsOrigin,
    credentials: true,
  }));

  // Trace ID tracking
  app.use(requestId);

  // Stripe webhook needs raw body (must be before express.json)
  app.post(
    `${config.app.apiPrefix}/billing/webhook`,
    express.raw({ type: 'application/json' }),
    stripeWebhook
  );

  // Request parsing
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Compression
  app.use(compression());

  // Request logging
  app.use(pinoHttp({ 
    logger,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    genReqId: (req) => (req as any).id || uuidv4(),
  }));

  // Health check endpoint (no auth required) — probes Postgres, Redis, RabbitMQ
  app.get('/health', async (_req, res) => {
    const report = await getHealthReport();
    res.status(report.status === 'ok' ? 200 : 503).json(report);
  });

  // API routes
  app.use(config.app.apiPrefix, apiLimiter);

  // Register module routes
  app.use(`${config.app.apiPrefix}/auth`, authRoutes);
  app.use(`${config.app.apiPrefix}/workspaces`, workspaceRoutes);
  app.use(`${config.app.apiPrefix}/transactions`, transactionsRouter);
  app.use(`${config.app.apiPrefix}/nl2sql`, nl2sqlRoutes);
  app.use(`${config.app.apiPrefix}/billing`, billingRoutes);
  app.use(`${config.app.apiPrefix}/statements`, statementRoutes);

  // 404 handler
  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.path} not found`,
      },
    });
  });

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
}
