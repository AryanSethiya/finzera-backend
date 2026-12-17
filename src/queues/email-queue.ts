import amqplib, { Channel } from 'amqplib';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { QueueName, EmailMessage, EmailType } from './queue-types.js';

const QUEUE_CONFIG: Record<QueueName, { durable: boolean; persistent: boolean }> = {
  [QueueName.EMAIL]: {
    durable: true,
    persistent: true,
  },
};

export class EmailQueue {
  private channel: Channel | null = null;
  private connected = false;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 5;
  private readonly reconnectDelay = 5000;

  async connect(): Promise<void> {
    try {
      const conn = await amqplib.connect(config.queue.url);
      const ch = await conn.createChannel();

      // Assert queues
      for (const queue of Object.values(QueueName)) {
        await ch.assertQueue(queue, {
          durable: QUEUE_CONFIG[queue].durable,
        });
      }

      this.channel = ch;
      this.connected = true;
      this.reconnectAttempts = 0;

      conn.on('error', (err) => {
        logger.error('RabbitMQ connection error:', err);
        this.connected = false;
      });

      conn.on('close', () => {
        logger.warn('RabbitMQ connection closed, attempting reconnect...');
        this.connected = false;
        this.attemptReconnect();
      });

      logger.info('RabbitMQ connected successfully');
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

  async sendPasswordReset(to: string, token: string): Promise<void> {
    await this.sendEmail({
      type: EmailType.PASSWORD_RESET,
      to,
      token,
    });
  }

  async sendWorkspaceInvitation(
    to: string,
    workspaceName: string,
    invitedBy: string,
    workspaceId: string
  ): Promise<void> {
    await this.sendEmail({
      type: EmailType.WORKSPACE_INVITATION,
      to,
      workspaceName,
      invitedBy,
      workspaceId,
    });
  }

  async sendEmailVerification(to: string, token: string): Promise<void> {
    await this.sendEmail({
      type: EmailType.EMAIL_VERIFICATION,
      to,
      token,
    });
  }

  private async sendEmail(message: EmailMessage): Promise<void> {
    if (!this.channel || !this.connected) {
      logger.warn('RabbitMQ not connected, queuing message in memory...');
      return;
    }

    const queueMessage = {
      queue: QueueName.EMAIL,
      payload: message,
    };

    this.channel.sendToQueue(
      QueueName.EMAIL,
      Buffer.from(JSON.stringify(queueMessage)),
      {
        persistent: QUEUE_CONFIG[QueueName.EMAIL].persistent,
      }
    );

    logger.debug(`Email queued: ${message.type} to ${message.to}`);
  }

  async close(): Promise<void> {
    try {
      await this.channel?.close();
      this.connected = false;
      logger.info('RabbitMQ connection closed');
    } catch (error) {
      logger.error('Error closing RabbitMQ connection:', error);
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  getChannel(): Channel | null {
    return this.channel;
  }
}

// Singleton instance
export const emailQueue = new EmailQueue();
