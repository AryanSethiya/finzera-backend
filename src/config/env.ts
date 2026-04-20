import { z } from 'zod';
import dotenv from 'dotenv';

// Load .env file
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  API_PREFIX: z.string().default('/api/v1'),

  // Database
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: z.string().url().optional(),

  // Redis
  REDIS_URL: z.string().url().default('redis://localhost:6379'),

  // RabbitMQ
  RABBITMQ_URL: z.string().url(),

  // Email (SMTP)
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default('Finzera <noreply@finzera.com>'),

  // JWT
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default('7d'),
  REFRESH_TOKEN_EXPIRES_IN: z.string().default('30d'),

  // Security
  BCRYPT_ROUNDS: z.coerce.number().default(12),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().default(100),

  // Logging
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('debug'),

  // Feature Flags
  ENABLE_NL2SQL: z.coerce.boolean().default(false),
  ENABLE_NL2SQL_AI: z.coerce.boolean().default(false),
  ENABLE_AUDIT_LOGGING: z.coerce.boolean().default(true),

  // LangChain / LangSmith
  LANGCHAIN_API_KEY: z.string().optional(),
  LANGCHAIN_PROJECT: z.string().default('finzera-nl2sql'),
  LANGCHAIN_TRACING_V2: z.coerce.boolean().default(false),
  LANGCHAIN_ENDPOINT: z.string().url().default('https://api.smith.langchain.com'),

  // Google Vertex AI (Embeddings)
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  GOOGLE_CLOUD_PROJECT: z.string().optional(),
  GOOGLE_CLOUD_LOCATION: z.string().default('us-central1'),

  // Anthropic Claude (LLM)
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().default('claude-3-5-sonnet-20240620'),
  ANTHROPIC_MAX_TOKENS: z.coerce.number().default(2000),

  // Google Generative AI (Gemini)
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_AI_MODEL: z.string().default('gemini-1.5-pro'),

  // NL2SQL Configuration
  NL2SQL_FALLBACK_ENABLED: z.coerce.boolean().default(true),
  NL2SQL_TOP_K_EXAMPLES: z.coerce.number().default(3),
  NL2SQL_TOP_K_SCHEMA: z.coerce.number().default(5),
  NL2SQL_MAX_RETRIES: z.coerce.number().default(3),
  NL2SQL_SIMILARITY_THRESHOLD: z.coerce.number().default(0.92),
  NL2SQL_CACHE_TTL_SECONDS: z.coerce.number().default(300),
  NL2SQL_SEMANTIC_CACHE_TTL_SECONDS: z.coerce.number().default(900),
  NL2SQL_CONVERSATION_TTL_SECONDS: z.coerce.number().default(1800),
  NL2SQL_MAX_HISTORY: z.coerce.number().default(10),

  // Alerting
  SLACK_WEBHOOK_URL: z.string().url().optional(),
  PAGERDUTY_ROUTING_KEY: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // eslint-disable-next-line no-console
    console.error('❌ Invalid environment variables:');
    // eslint-disable-next-line no-console
    console.error(result.error.format());
    process.exit(1);
  }

  return result.data;
}

export const env = loadEnv();
