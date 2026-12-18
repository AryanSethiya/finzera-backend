-- Migrate NL2SQL embedding columns to vector(768) for Ollama nomic-embed-text.
-- Old Gemini embeddings (3072-d / text storage) are incompatible and must be cleared.

CREATE EXTENSION IF NOT EXISTS vector;

TRUNCATE TABLE "schema_embeddings";
TRUNCATE TABLE "nl2sql_cached_queries";
UPDATE "nl2sql_examples" SET "embedding" = NULL;

-- Drop vector indexes if they exist (safe when columns were text / never indexed)
DROP INDEX IF EXISTS "idx_schema_embeddings_embedding";
DROP INDEX IF EXISTS "idx_nl2sql_examples_embedding";
DROP INDEX IF EXISTS "idx_nl2sql_cached_queries_embedding";

ALTER TABLE "schema_embeddings"
  ALTER COLUMN "embedding" TYPE vector(768)
  USING NULL;

ALTER TABLE "nl2sql_examples"
  ALTER COLUMN "embedding" TYPE vector(768)
  USING NULL;

ALTER TABLE "nl2sql_cached_queries"
  ALTER COLUMN "embedding" TYPE vector(768)
  USING NULL;

-- HNSW works better than IVFFlat for small soft-launch corpora
CREATE INDEX IF NOT EXISTS "idx_schema_embeddings_embedding"
  ON "schema_embeddings" USING hnsw ("embedding" vector_cosine_ops);

CREATE INDEX IF NOT EXISTS "idx_nl2sql_examples_embedding"
  ON "nl2sql_examples" USING hnsw ("embedding" vector_cosine_ops);

CREATE INDEX IF NOT EXISTS "idx_nl2sql_cached_queries_embedding"
  ON "nl2sql_cached_queries" USING hnsw ("embedding" vector_cosine_ops);
