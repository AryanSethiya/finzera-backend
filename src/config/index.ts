import { env } from './env.js';

export const config = {
  app: {
    port: env.PORT,
    apiPrefix: env.API_PREFIX,
    nodeEnv: env.NODE_ENV,
    baseUrl: env.NODE_ENV === 'production' ? 'https://finzera.com' : 'http://localhost:3000',
    corsOrigin: env.CORS_ORIGIN,
  },
  jwt: {
    secret: env.JWT_SECRET,
    expiresIn: env.JWT_EXPIRES_IN,
    refreshTokenExpiresIn: env.REFRESH_TOKEN_EXPIRES_IN,
  },
  security: {
    bcryptRounds: env.BCRYPT_ROUNDS,
    rateLimit: {
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      maxRequests: env.RATE_LIMIT_MAX_REQUESTS,
    },
  },
  redis: {
    url: env.REDIS_URL,
  },
  queue: {
    url: env.RABBITMQ_URL,
  },
  features: {
    nl2sql: env.ENABLE_NL2SQL,
    nl2sqlAi: env.ENABLE_NL2SQL_AI,
    auditLogging: env.ENABLE_AUDIT_LOGGING,
  },
  email: {
    smtp: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
      from: env.SMTP_FROM,
    },
  },
  langchain: {
    apiKey: env.LANGCHAIN_API_KEY,
    project: env.LANGCHAIN_PROJECT,
    tracingV2: env.LANGCHAIN_TRACING_V2,
    endpoint: env.LANGCHAIN_ENDPOINT,
  },
  google: {
    applicationCredentials: env.GOOGLE_APPLICATION_CREDENTIALS,
    cloudProject: env.GOOGLE_CLOUD_PROJECT,
    location: env.GOOGLE_CLOUD_LOCATION,
  },
  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.ANTHROPIC_MODEL,
    maxTokens: env.ANTHROPIC_MAX_TOKENS,
  },
  gemini: {
    apiKey: env.GEMINI_API_KEY,
    model: env.GOOGLE_AI_MODEL,
  },
  llm: {
    provider: env.LLM_PROVIDER,
  },
  ollama: {
    baseUrl: env.OLLAMA_BASE_URL,
    chatModel: env.OLLAMA_CHAT_MODEL,
    embedModel: env.OLLAMA_EMBED_MODEL,
  },
  embeddings: {
    dimensions: env.EMBEDDING_DIMENSIONS,
  },
  nl2sql: {
    fallbackEnabled: env.NL2SQL_FALLBACK_ENABLED,
    topKExamples: env.NL2SQL_TOP_K_EXAMPLES,
    topKSchema: env.NL2SQL_TOP_K_SCHEMA,
    maxRetries: env.NL2SQL_MAX_RETRIES,
    similarityThreshold: env.NL2SQL_SIMILARITY_THRESHOLD,
    cacheTtlSeconds: env.NL2SQL_CACHE_TTL_SECONDS,
    semanticCacheTtlSeconds: env.NL2SQL_SEMANTIC_CACHE_TTL_SECONDS,
    conversationTtlSeconds: env.NL2SQL_CONVERSATION_TTL_SECONDS,
    maxHistory: env.NL2SQL_MAX_HISTORY,
    enableAnalyst: env.NL2SQL_ENABLE_ANALYST,
    enableSuggestions: env.NL2SQL_ENABLE_SUGGESTIONS,
    templatesEnabled: env.NL2SQL_TEMPLATES_ENABLED,
    templateAttempts: env.NL2SQL_TEMPLATE_ATTEMPTS,
    readonlyRole: env.NL2SQL_READONLY_ROLE,
    statementTimeoutMs: env.NL2SQL_STATEMENT_TIMEOUT_MS,
  },
  statements: {
    reviewThreshold: env.STATEMENT_REVIEW_THRESHOLD,
    aiEnabled: env.STATEMENT_AI_ENABLED,
    maxUploadBytes: Math.round(env.STATEMENT_MAX_UPLOAD_MB * 1024 * 1024),
    maxRows: env.STATEMENT_MAX_ROWS,
  },
  alerting: {
    slackWebhookUrl: env.SLACK_WEBHOOK_URL,
    pagerdutyRoutingKey: env.PAGERDUTY_ROUTING_KEY,
  },
  billing: {
    freeNl2sqlPerDay: env.FREE_NL2SQL_PER_DAY,
    proNl2sqlPerDay: env.PRO_NL2SQL_PER_DAY,
    stripeSecretKey: env.STRIPE_SECRET_KEY,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
    stripePricePro: env.STRIPE_PRICE_PRO,
    successUrl: env.BILLING_SUCCESS_URL,
    cancelUrl: env.BILLING_CANCEL_URL,
  },
} as const;
