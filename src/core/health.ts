import Redis from 'ioredis';
import amqplib from 'amqplib';
import { checkDbConnection } from '../db/connection.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

export type ServiceStatus = 'up' | 'down';

export interface HealthReport {
  status: 'ok' | 'degraded';
  timestamp: string;
  services: {
    postgres: ServiceStatus;
    redis: ServiceStatus;
    rabbitmq: ServiceStatus;
  };
}

async function checkRedis(): Promise<boolean> {
  const client = new Redis(config.redis.url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    lazyConnect: true,
  });

  try {
    await client.connect();
    const pong = await client.ping();
    return pong === 'PONG';
  } catch (error) {
    logger.warn({ err: error }, 'Redis health check failed');
    return false;
  } finally {
    client.disconnect();
  }
}

async function checkRabbitMq(): Promise<boolean> {
  try {
    const conn = await amqplib.connect(config.queue.url);
    await conn.close();
    return true;
  } catch (error) {
    logger.warn({ err: error }, 'RabbitMQ health check failed');
    return false;
  }
}

export async function getHealthReport(): Promise<HealthReport> {
  const [postgres, redis, rabbitmq] = await Promise.all([
    checkDbConnection(),
    checkRedis(),
    checkRabbitMq(),
  ]);

  const services = {
    postgres: postgres ? 'up' as const : 'down' as const,
    redis: redis ? 'up' as const : 'down' as const,
    rabbitmq: rabbitmq ? 'up' as const : 'down' as const,
  };

  const allUp = postgres && redis && rabbitmq;

  return {
    status: allUp ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    services,
  };
}
