-- Read-only role for NL2SQL with row-level security by workspace.
--
-- Model-generated SQL runs as this role (SET LOCAL ROLE inside a read-only
-- transaction). It can only SELECT from transactions, categories and
-- accounts, and RLS limits every row to the workspace in the transaction-local
-- setting app.workspace_id. Other roles (the app's own user) are unaffected:
-- the permissive "app_all" policy keeps their access exactly as before, and the
-- restrictive policy only applies to finzera_nl2sql_ro.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finzera_nl2sql_ro') THEN
    CREATE ROLE finzera_nl2sql_ro NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;
--> statement-breakpoint
-- The app's database user must be able to SET ROLE to it.
GRANT finzera_nl2sql_ro TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO finzera_nl2sql_ro;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM finzera_nl2sql_ro;
--> statement-breakpoint
GRANT SELECT ON "transactions", "categories", "accounts" TO finzera_nl2sql_ro;
--> statement-breakpoint
ALTER TABLE "transactions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "categories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS app_all ON "transactions";
--> statement-breakpoint
DROP POLICY IF EXISTS app_all ON "categories";
--> statement-breakpoint
DROP POLICY IF EXISTS app_all ON "accounts";
--> statement-breakpoint
CREATE POLICY app_all ON "transactions" AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY app_all ON "categories" AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY app_all ON "accounts" AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
--> statement-breakpoint
DROP POLICY IF EXISTS nl2sql_workspace_only ON "transactions";
--> statement-breakpoint
DROP POLICY IF EXISTS nl2sql_workspace_only ON "categories";
--> statement-breakpoint
DROP POLICY IF EXISTS nl2sql_workspace_only ON "accounts";
--> statement-breakpoint
CREATE POLICY nl2sql_workspace_only ON "transactions" AS RESTRICTIVE FOR SELECT TO finzera_nl2sql_ro
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY nl2sql_workspace_only ON "categories" AS RESTRICTIVE FOR SELECT TO finzera_nl2sql_ro
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY nl2sql_workspace_only ON "accounts" AS RESTRICTIVE FOR SELECT TO finzera_nl2sql_ro
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
-- set_config() is how SQL inside a SELECT could change settings: it could
-- switch the role back to the session user, or point app.workspace_id at
-- another tenant. Take EXECUTE away from everyone but the migrating (app) user.
-- Needs a superuser; on managed databases without one this only warns, and
-- the application-side checks in sql-guard.ts still block it.
DO $$
BEGIN
  EXECUTE 'REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC';
  EXECUTE format('GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO %I', current_user);
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'Could not revoke set_config from PUBLIC (needs superuser); relying on application checks';
END
$$;
