-- Enable pgvector extension for vector similarity search
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================
-- SCHEMA EMBEDDINGS TABLE
-- For RAG retrieval of table/column metadata
-- ============================================
CREATE TABLE IF NOT EXISTS "schema_embeddings" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "table_name" TEXT NOT NULL,
  "column_name" TEXT,
  "description" TEXT,
  "embedding" vector(768), -- Google text-embedding-004 dimension
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ DEFAULT NOW()
);

-- Index for fast similarity search
CREATE INDEX IF NOT EXISTS "idx_schema_embeddings_embedding"
ON "schema_embeddings" USING ivfflat ("embedding" vector_cosine_ops)
WITH (lists = 100);

-- Index for workspace filtering
CREATE INDEX IF NOT EXISTS "idx_schema_embeddings_workspace"
ON "schema_embeddings"("workspace_id", "table_name");

-- ============================================
-- NL2SQL EXAMPLES TABLE (Few-Shot Retrieval)
-- ============================================
CREATE TABLE IF NOT EXISTS "nl2sql_examples" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" UUID REFERENCES "workspaces"("id") ON DELETE SET NULL,
  "natural_query" TEXT NOT NULL,
  "generated_sql" TEXT NOT NULL,
  "explanation" TEXT,
  "embedding" vector(768),
  "success_count" INTEGER DEFAULT 0,
  "failure_count" INTEGER DEFAULT 0,
  "is_verified" BOOLEAN DEFAULT false,
  "created_at" TIMESTAMPTZ DEFAULT NOW()
);

-- Index for similarity search on examples
CREATE INDEX IF NOT EXISTS "idx_nl2sql_examples_embedding"
ON "nl2sql_examples" USING ivfflat ("embedding" vector_cosine_ops)
WITH (lists = 100);

-- Index for workspace filtering
CREATE INDEX IF NOT EXISTS "idx_nl2sql_examples_workspace"
ON "nl2sql_examples"("workspace_id") WHERE "workspace_id" IS NOT NULL;

-- ============================================
-- CACHED QUERY RESULTS (Semantic Cache)
-- ============================================
CREATE TABLE IF NOT EXISTS "nl2sql_cached_queries" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "query" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "embedding" vector(768),
  "similarity_score" DOUBLE PRECISION,
  "hit_count" INTEGER DEFAULT 1,
  "created_at" TIMESTAMPTZ DEFAULT NOW(),
  "expires_at" TIMESTAMPTZ DEFAULT NOW() + INTERVAL '15 minutes',
  UNIQUE("workspace_id", "query")
);

-- Index for similarity search on cached queries
CREATE INDEX IF NOT EXISTS "idx_nl2sql_cached_queries_embedding"
ON "nl2sql_cached_queries" USING ivfflat ("embedding" vector_cosine_ops)
WITH (lists = 100);

-- Index for expiration cleanup
CREATE INDEX IF NOT EXISTS "idx_nl2sql_cached_queries_expires"
ON "nl2sql_cached_queries"("expires_at");

-- ============================================
-- NL2SQL ANALYTICS TABLE
-- For tracking query performance and optimization
-- ============================================
CREATE TABLE IF NOT EXISTS "nl2sql_analytics" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "trace_id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "natural_query" TEXT NOT NULL,
  "generated_sql" TEXT,
  "execution_success" BOOLEAN,
  "latency_ms" INTEGER,
  "token_count" INTEGER,
  "llm_model" TEXT,
  "fallback_used" BOOLEAN DEFAULT false,
  "cache_hit" BOOLEAN DEFAULT false,
  "cache_type" TEXT, -- 'exact' | 'semantic' | null
  "attempt_count" INTEGER DEFAULT 1,
  "error_message" TEXT,
  "created_at" TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for analytics queries
CREATE INDEX IF NOT EXISTS "idx_nl2sql_analytics_trace_id" ON "nl2sql_analytics"("trace_id");
CREATE INDEX IF NOT EXISTS "idx_nl2sql_analytics_workspace_id" ON "nl2sql_analytics"("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_nl2sql_analytics_created_at" ON "nl2sql_analytics"("created_at");
CREATE INDEX IF NOT EXISTS "idx_nl2sql_analytics_user_id" ON "nl2sql_analytics"("user_id");

-- Composite index for dashboard queries
CREATE INDEX IF NOT EXISTS "idx_nl2sql_analytics_workspace_date"
ON "nl2sql_analytics"("workspace_id", "created_at");

-- ============================================
-- WORKSPACE SYNC HASH TABLE
-- For cache freshness validation
-- ============================================
CREATE TABLE IF NOT EXISTS "workspace_sync_hashes" (
  "workspace_id" UUID PRIMARY KEY,
  "sync_hash" TEXT NOT NULL,
  "last_transaction_id" UUID,
  "last_transaction_count" INTEGER,
  "updated_at" TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================
-- FUNCTION: Update sync hash when transactions change
-- ============================================
CREATE OR REPLACE FUNCTION update_workspace_sync_hash()
RETURNS TRIGGER AS $$
BEGIN
  -- Update the sync hash for the affected workspace
  INSERT INTO "workspace_sync_hashes" ("workspace_id", "sync_hash", "last_transaction_count", "updated_at")
  VALUES (
    COALESCE(NEW."workspace_id", OLD."workspace_id"),
    MD5(RANDOM()::TEXT || NOW()::TEXT),
    (SELECT COUNT(*) FROM "transactions" WHERE "workspace_id" = COALESCE(NEW."workspace_id", OLD."workspace_id")),
    NOW()
  )
  ON CONFLICT ("workspace_id") DO UPDATE SET
    "sync_hash" = MD5(RANDOM()::TEXT || NOW()::TEXT),
    "last_transaction_count" = (SELECT COUNT(*) FROM "transactions" WHERE "workspace_id" = EXCLUDED."workspace_id"),
    "updated_at" = NOW();

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

-- ============================================
-- TRIGGER: Auto-update sync hash on transaction changes
-- ============================================
DROP TRIGGER IF EXISTS "trg_update_workspace_sync_hash" ON "transactions";
CREATE TRIGGER "trg_update_workspace_sync_hash"
AFTER INSERT OR UPDATE OR DELETE ON "transactions"
FOR EACH STATEMENT
EXECUTE FUNCTION update_workspace_sync_hash();

-- ============================================
-- FUNCTION: Cleanup expired cache entries
-- ============================================
CREATE OR REPLACE FUNCTION cleanup_expired_nl2sql_cache()
RETURNS void AS $$
BEGIN
  DELETE FROM "nl2sql_cached_queries"
  WHERE "expires_at" < NOW();

  -- Also clean up old analytics (keep last 90 days)
  DELETE FROM "nl2sql_analytics"
  WHERE "created_at" < NOW() - INTERVAL '90 days';
END;
$$ LANGUAGE plpgsql;

-- ============================================
-- SEED: Core schema embeddings (workspace-agnostic)
-- These will be copied to each workspace on creation
-- ============================================
INSERT INTO "schema_embeddings" ("workspace_id", "table_name", "column_name", "description", "metadata")
VALUES
  -- Transactions table
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'id', 'Primary key UUID', '{"type": "uuid", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'workspace_id', 'Foreign key to workspaces table - ALWAYS filter by this', '{"type": "uuid", "nullable": false, "critical": true}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'account_id', 'Foreign key to accounts table', '{"type": "uuid", "nullable": true}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'category_id', 'Foreign key to categories table', '{"type": "uuid", "nullable": true}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'amount', 'Transaction amount (always positive)', '{"type": "numeric", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'type', 'Transaction type: debit (spending) or credit (income)', '{"type": "text", "nullable": false, "values": ["debit", "credit"]}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'date', 'Transaction date', '{"type": "timestamptz", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'merchant_name', 'Merchant or store name', '{"type": "text", "nullable": true}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'description', 'Transaction description or notes', '{"type": "text", "nullable": true}'),
  ('00000000-0000-0000-0000-000000000000', 'transactions', 'created_at', 'Record creation timestamp', '{"type": "timestamptz", "nullable": false}'),

  -- Accounts table
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'id', 'Primary key UUID', '{"type": "uuid", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'workspace_id', 'Foreign key to workspaces table', '{"type": "uuid", "nullable": false, "critical": true}'),
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'name', 'Account name (e.g., "Chase Checking")', '{"type": "text", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'type', 'Account type', '{"type": "text", "nullable": false, "values": ["checking", "savings", "credit_card", "investment", "cash", "loan"]}'),
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'balance', 'Current balance', '{"type": "numeric", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'accounts', 'currency', 'Currency code (e.g., "USD")', '{"type": "text", "nullable": false, "default": "USD"}'),

  -- Categories table
  ('00000000-0000-0000-0000-000000000000', 'categories', 'id', 'Primary key UUID', '{"type": "uuid", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'categories', 'workspace_id', 'Foreign key to workspaces table', '{"type": "uuid", "nullable": false, "critical": true}'),
  ('00000000-0000-0000-0000-000000000000', 'categories', 'name', 'Category name (e.g., "Food", "Transport")', '{"type": "text", "nullable": false}'),
  ('00000000-0000-0000-0000-000000000000', 'categories', 'parent_id', 'Parent category for hierarchical categories', '{"type": "uuid", "nullable": true}'),
  ('00000000-0000-0000-0000-000000000000', 'categories', 'icon', 'Icon identifier for UI', '{"type": "text", "nullable": true}');

-- Note: Embeddings will be generated and populated separately
