import amqplib, { Channel } from 'amqplib';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { QueueName, EmailType, EmailMessage } from './queue-types.js';
import nodemailer from 'nodemailer';

const QUEUE_CONFIG: Record<QueueName, { prefetch: number }> = {
  [QueueName.EMAIL]: {
    prefetch: 10, // Process 10 emails at a time
  },
};

export class QueueWorker {
  private channel: Channel | null = null;
  private connected = false;
  private isShuttingDown = false;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 10;
  private readonly reconnectDelay = 5000;
  private transporter: nodemailer.Transporter | null = null;

  constructor() {
    this.initTransporter();
  }

  private initTransporter(): void {
    const { host, port, user, pass } = config.email.smtp;

    if (host && user && pass) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465, // true for 465, false for other ports
        auth: {
          user,
          pass,
        },
      });
      logger.info(`Email transporter initialized (via ${host})`);
    } else {
      logger.warn('Email SMTP config missing - running in Development Mode (console log only)');
    }
  }

  async connect(): Promise<void> {
    try {
      const conn = await amqplib.connect(config.queue.url);
      const ch = await conn.createChannel();

      // Set prefetch for rate limiting
      for (const [queue, cfg] of Object.entries(QUEUE_CONFIG)) {
        await ch.prefetch(cfg.prefetch);
        await ch.assertQueue(queue as QueueName, { durable: true });
      }

      this.channel = ch;
      this.connected = true;
      this.reconnectAttempts = 0;

      conn.on('error', (err) => {
        logger.error('RabbitMQ connection error:', err);
        this.connected = false;
      });

      conn.on('close', () => {
        if (!this.isShuttingDown) {
          logger.warn('RabbitMQ connection closed, attempting reconnect...');
          this.connected = false;
          this.attemptReconnect();
        }
      });

      logger.info('RabbitMQ worker connected successfully');
    } catch (error) {
      logger.error('Failed to connect to RabbitMQ:', error);
      this.attemptReconnect();
    }
  }

  private async attemptReconnect(): Promise<void> {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logger.error('Max RabbitMQ reconnect attempts reached');
      return;
    }

    this.reconnectAttempts++;
    logger.info(`Reconnecting to RabbitMQ (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);

    setTimeout(async () => {
      await this.connect();
    }, this.reconnectDelay);
  }

  async startConsuming(): Promise<void> {
    if (!this.channel) {
      logger.error('Cannot start consuming: channel not initialized');
      return;
    }

    // Email queue consumer
    await this.channel.consume(
      QueueName.EMAIL,
      async (msg) => {
        if (!msg) return;

        try {
          const data = JSON.parse(msg.content.toString()) as { payload: EmailMessage };
          await this.processEmail(data.payload);
          this.channel?.ack(msg);
        } catch (error) {
          logger.error('Error processing email message:', error);
          // Reject and requeue for retry
          this.channel?.nack(msg, false, true);
        }
      },
      { noAck: false }
    );

    logger.info('Email queue consumer started');
  }

  private async processEmail(payload: EmailMessage): Promise<void> {
    logger.info(`Processing email: ${payload.type} to ${payload.to}`);

    switch (payload.type) {
      case EmailType.PASSWORD_RESET:
        await this.handlePasswordResetEmail(payload);
        break;
      case EmailType.WORKSPACE_INVITATION:
        await this.handleWorkspaceInvitationEmail(payload);
        break;
      case EmailType.EMAIL_VERIFICATION:
        await this.handleEmailVerificationEmail(payload);
        break;
      default:
        logger.warn(`Unknown email type: ${(payload as { type: string }).type}`);
    }
  }

  private async handleEmailVerificationEmail(payload: { to: string; token: string }): Promise<void> {
    const verifyUrl = `${config.app.baseUrl}/verify-email?token=${payload.token}`;

    if (!this.transporter) {
      this.logDevEmail('EMAIL VERIFICATION', payload.to, `Verify URL: ${verifyUrl}`);
      return;
    }

    try {
      await this.transporter.sendMail({
        from: config.email.smtp.from,
        to: payload.to,
        subject: 'Verify your Finzera email',
        html: `
          <h1>Verify your email</h1>
          <p>Welcome to Finzera. Confirm your address:</p>
          <a href="${verifyUrl}">${verifyUrl}</a>
          <p>This link expires in 24 hours.</p>
        `,
      });
      logger.info(`Verification email sent to ${payload.to}`);
    } catch (error) {
      logger.error(`Failed to send verification email to ${payload.to}:`, error);
      throw error;
    }
  }

  private async handlePasswordResetEmail(payload: { to: string; token: string }): Promise<void> {
    const resetUrl = `${config.app.baseUrl}/reset-password?token=${payload.token}`;

    if (!this.transporter) {
      this.logDevEmail('PASSWORD RESET', payload.to, `Reset URL: ${resetUrl}`);
      return;
    }

    try {
      await this.transporter.sendMail({
        from: config.email.smtp.from,
        to: payload.to,
        subject: 'Reset your Finzera password',
        html: `
          <h1>Password Reset Request</h1>
          <p>You requested to reset your password. Click the link below to set a new one:</p>
          <a href="${resetUrl}">${resetUrl}</a>
          <p>This link will expire in 1 hour.</p>
          <p>If you did not request this, please ignore this email.</p>
        `,
      });
      logger.info(`Password reset email sent to ${payload.to}`);
    } catch (error) {
      logger.error(`Failed to send password reset email to ${payload.to}:`, error);
      throw error; // Let the queue retry
    }
  }

  private async handleWorkspaceInvitationEmail(payload: {
    to: string;
    workspaceName: string;
    invitedBy: string;
    workspaceId: string;
  }): Promise<void> {
    const acceptUrl = `${config.app.baseUrl}/workspaces/accept-invite?workspace=${payload.workspaceId}`;

    if (!this.transporter) {
      this.logDevEmail('WORKSPACE INVITATION', payload.to, `Workspace: ${payload.workspaceName}\nInvited by: ${payload.invitedBy}\nAccept URL: ${acceptUrl}`);
      return;
    }

    try {
      await this.transporter.sendMail({
        from: config.email.smtp.from,
        to: payload.to,
        subject: `You've been invited to ${payload.workspaceName} on Finzera`,
        html: `
          <h1>Workspace Invitation</h1>
          <p>${payload.invitedBy} has invited you to join the <strong>${payload.workspaceName}</strong> workspace on Finzera.</p>
          <p>Click the link below to accept the invitation:</p>
          <a href="${acceptUrl}">${acceptUrl}</a>
        `,
      });
      logger.info(`Workspace invitation email sent to ${payload.to}`);
    } catch (error) {
      logger.error(`Failed to send workspace invitation email to ${payload.to}:`, error);
      throw error;
    }
  }

  private logDevEmail(type: string, to: string, content: string): void {
    logger.info({ type, to, content }, 'Email (Development Mode)');
  }

  async close(): Promise<void> {
    this.isShuttingDown = true;

    try {
      // Wait for in-flight messages to complete
      await new Promise((resolve) => setTimeout(resolve, 2000));

      await this.channel?.close();
      this.connected = false;
      logger.info('RabbitMQ worker shut down gracefully');
    } catch (error) {
      logger.error('Error closing RabbitMQ connection:', error);
    }
  }

  isConnected(): boolean {
    return this.connected;
  }
}

// Start worker if run directly
const isDirectRun = import.meta.url.includes(process.argv[1].replace(/\\/g, '/'));
if (isDirectRun || process.env.NODE_ENV === 'development') {
  const worker = new QueueWorker();

  process.on('SIGINT', async () => {
    logger.info('Shutting down worker...');
    await worker.close();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    logger.info('Shutting down worker...');
    await worker.close();
    process.exit(0);
  });

  // Start worker
  (async (): Promise<void> => {
    try {
      await worker.connect();
      await worker.startConsuming();
      logger.info('Worker is running. Press Ctrl+C to stop.');
    } catch (err) {
      logger.error('Failed to start worker:', err);
      process.exit(1);
    }
  })();
}

export const queueWorker = new QueueWorker();
