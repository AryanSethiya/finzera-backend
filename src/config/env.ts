import { z } from 'zod';
import dotenv from 'dotenv';

// Load .env file
dotenv.config();

/** Treat empty strings as undefined so optional env vars can be left blank in .env */
const emptyToUndefined = (value: unknown): unknown =>
  value === '' || value === undefined ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());

/**
 * Boolean env flag. z.coerce.boolean() uses Boolean(value), which turns the
 * string "false" into true, so flags set to "false" could never be switched off.
 * Accepts true/false, 1/0, yes/no, on/off (any case); blank uses the default.
 */
const TRUE_WORDS = new Set(['true', '1', 'yes', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'off']);
export const envBool = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === '') return defaultValue;
    if (typeof value === 'boolean') return value;
    const word = String(value).trim().toLowerCase();
    if (TRUE_WORDS.has(word)) return true;
    if (FALSE_WORDS.has(word)) return false;
    return value; // fails z.boolean() with a clear error
  }, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  API_PREFIX: z.string().default('/api/v1'),

  // Database
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: optionalUrl,

  // Redis
  REDIS_URL: z.string().url().default('redis://localhost:6379'),

  // RabbitMQ
  RABBITMQ_URL: z.string().url(),

  // Email (SMTP)
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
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
  ENABLE_NL2SQL: envBool(false),
  ENABLE_NL2SQL_AI: envBool(false),
  ENABLE_AUDIT_LOGGING: envBool(true),

  // LangChain / LangSmith
  LANGCHAIN_API_KEY: optionalString,
  LANGCHAIN_PROJECT: z.string().default('finzera-nl2sql'),
  LANGCHAIN_TRACING_V2: envBool(false),
  LANGCHAIN_ENDPOINT: z.string().url().default('https://api.smith.langchain.com'),

  // Google Vertex AI (Embeddings)
  GOOGLE_APPLICATION_CREDENTIALS: optionalString,
  GOOGLE_CLOUD_PROJECT: optionalString,
  GOOGLE_CLOUD_LOCATION: z.string().default('us-central1'),

  // Anthropic Claude (LLM) — optional; soft launch uses Gemini
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: z.string().default('claude-3-5-sonnet-20240620'),
  ANTHROPIC_MAX_TOKENS: z.coerce.number().default(2000),

  // Google Generative AI (Gemini)
  GEMINI_API_KEY: optionalString,
  GOOGLE_AI_MODEL: z.string().default('gemini-1.5-pro'),

  // Local / cloud LLM provider for NL2SQL
  LLM_PROVIDER: z.enum(['ollama', 'gemini']).default('ollama'),
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_CHAT_MODEL: z.string().default('qwen2.5-coder:3b'),
  OLLAMA_EMBED_MODEL: z.string().default('nomic-embed-text'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),

  // CORS
  CORS_ORIGIN: z.string().default('*'),

  // NL2SQL Configuration
  NL2SQL_FALLBACK_ENABLED: envBool(true),
  NL2SQL_TOP_K_EXAMPLES: z.coerce.number().default(3),
  NL2SQL_TOP_K_SCHEMA: z.coerce.number().default(5),
  NL2SQL_MAX_RETRIES: z.coerce.number().default(3),
  NL2SQL_SIMILARITY_THRESHOLD: z.coerce.number().default(0.92),
  NL2SQL_CACHE_TTL_SECONDS: z.coerce.number().default(300),
  NL2SQL_SEMANTIC_CACHE_TTL_SECONDS: z.coerce.number().default(900),
  NL2SQL_CONVERSATION_TTL_SECONDS: z.coerce.number().default(1800),
  NL2SQL_MAX_HISTORY: z.coerce.number().default(10),
  NL2SQL_ENABLE_ANALYST: envBool(false),
  NL2SQL_ENABLE_SUGGESTIONS: envBool(false),
  // Template path: model fills intent + slots as JSON, code builds parameterized SQL.
  NL2SQL_TEMPLATES_ENABLED: envBool(true),
  NL2SQL_TEMPLATE_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
  // Postgres role that model SQL runs as (migration 0004). Empty = disabled (not for production).
  NL2SQL_READONLY_ROLE: z.string().regex(/^([a-z_][a-z0-9_]{0,62})?$/).default('finzera_nl2sql_ro'),
  NL2SQL_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),

  // Bank statement import
  // Rows whose category confidence is below this go to the review screen (0..1).
  STATEMENT_REVIEW_THRESHOLD: z.coerce.number().min(0).max(1).default(0.8),
  STATEMENT_AI_ENABLED: envBool(true),
  STATEMENT_MAX_UPLOAD_MB: z.coerce.number().positive().max(50).default(15),
  STATEMENT_MAX_ROWS: z.coerce.number().int().positive().default(3000),

  // Alerting
  SLACK_WEBHOOK_URL: optionalUrl,
  PAGERDUTY_ROUTING_KEY: optionalString,

  // Soft-launch billing / quotas
  FREE_NL2SQL_PER_DAY: z.coerce.number().int().positive().default(20),
  PRO_NL2SQL_PER_DAY: z.coerce.number().int().positive().default(500),
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  STRIPE_PRICE_PRO: optionalString,
  BILLING_SUCCESS_URL: z.string().default('http://localhost:3000/billing/success'),
  BILLING_CANCEL_URL: z.string().default('http://localhost:3000/billing/cancel'),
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
