import { createServer, Server } from 'http';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';
import { config } from './config/index.js';
import { checkDbConnection, closeDbConnection } from './db/connection.js';
import { emailQueue } from './queues/email-queue.js';

let server: Server | null = null;

export async function startServer(): Promise<void> {
  try {
    // Verify database connection before starting
    const dbHealthy = await checkDbConnection();
    if (!dbHealthy) {
      logger.error('Database connection failed - refusing to start');
      process.exit(1);
    }

    const app = createApp();
    server = createServer(app);

    // Connect to RabbitMQ (non-blocking - continues even if it fails)
    emailQueue.connect().catch((err) => {
      logger.warn({ err }, 'Failed to connect to RabbitMQ - email features disabled');
    });

    // Graceful shutdown handlers
    const shutdown = async (signal: string): Promise<void> => {
      logger.info({ signal }, 'Shutdown signal received');

      if (server) {
        server.close(async () => {
          logger.info('HTTP server closed');

          // Close RabbitMQ connection
          await emailQueue.close();
          logger.info('RabbitMQ connection closed');

          await closeDbConnection();
          logger.info('Database connections closed');
          process.exit(0);
        });

        // Force close after timeout
        setTimeout(() => {
          logger.error('Forced shutdown due to timeout');
          process.exit(1);
        }, 30000);
      }
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    server.listen(config.app.port, () => {
      logger.info({ port: config.app.port }, `Server started on port ${config.app.port}`);
    });

  } catch (error) {
    logger.error({ err: error }, 'Failed to start server');
    process.exit(1);
  }
}

// Start if run directly
const isDirectRun = import.meta.url.includes(process.argv[1].replace(/\\/g, '/'));
if (isDirectRun || process.env.NODE_ENV === 'development') {
  startServer();
}
