-- Bank statement import: staged rows for review, and categories learned from
-- the user's corrections. The uploaded file itself is never stored.
CREATE TABLE IF NOT EXISTS "statement_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"user_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"file_name" text NOT NULL,
	"file_kind" text NOT NULL,
	"method" text,
	"status" text DEFAULT 'processing' NOT NULL,
	"stage" text,
	"error" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"account_id" uuid REFERENCES "accounts"("id") ON DELETE set null,
	"currency" text DEFAULT 'INR' NOT NULL,
	"threshold" double precision NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"classified_rows" integer DEFAULT 0 NOT NULL,
	"review_rows" integer DEFAULT 0 NOT NULL,
	"duplicate_rows" integer DEFAULT 0 NOT NULL,
	"imported_rows" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_workspace_idx" ON "statement_imports" ("workspace_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "statement_import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL REFERENCES "statement_imports"("id") ON DELETE cascade,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"row_index" integer NOT NULL,
	"date" date NOT NULL,
	"description" text NOT NULL,
	"merchant" text,
	"merchant_key" text,
	"amount" numeric(15, 2) NOT NULL,
	"type" text NOT NULL,
	"balance" numeric(15, 2),
	"reference" text,
	"balance_ok" boolean,
	"suggested_category_id" uuid REFERENCES "categories"("id") ON DELETE set null,
	"confidence" double precision DEFAULT 0 NOT NULL,
	"source" text DEFAULT 'none' NOT NULL,
	"needs_review" boolean DEFAULT true NOT NULL,
	"duplicate_of_id" uuid REFERENCES "transactions"("id") ON DELETE set null,
	"duplicate_kind" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_import_rows_import_idx" ON "statement_import_rows" ("import_id","row_index");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "category_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"merchant_key" text NOT NULL,
	"type" text NOT NULL,
	"category_id" uuid NOT NULL REFERENCES "categories"("id") ON DELETE cascade,
	"hits" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "category_rules_workspace_key_type_uq" ON "category_rules" ("workspace_id","merchant_key","type");
--> statement-breakpoint
-- Duplicate checks look transactions up by workspace and date.
CREATE INDEX IF NOT EXISTS "transactions_workspace_date_idx" ON "transactions" ("workspace_id","date");
