# Change log

Every change made on the `jay` branch, newest first. Each entry says what the
code did **before**, what **changed**, and **why** (the benefit). Commit hashes
point at the commit that introduced the change.

---

## 2026-12-19 — Read-only database role for NL2SQL, and a daily quota that counts

### 1. Model SQL runs as a read-only role with row-level security

| | |
|---|---|
| **Before** | Free-form SQL from the model ran as the app's own database user, `postgres`, a superuser. The only things keeping a query inside its workspace were regex checks in `SQLValidator` and `SQLExecutor` (keyword blocklists, "the workspace UUID must appear in the text", a `workspace_id = '…'` filter spliced into the SQL). A query that slipped past the regex could read any table, including `users`, or other workspaces' rows. The `EXPLAIN` syntax check ran the same way. |
| **Change** | New migration `drizzle/0004_nl2sql_readonly_role.sql` creates the role `finzera_nl2sql_ro`. It can only `SELECT` from `transactions`, `categories` and `accounts`. Row-level security on those three tables limits that role to rows whose `workspace_id` matches the transaction-local setting `app.workspace_id`. New `ai/readonly-runner.ts` runs every NL2SQL query (free-form SQL, its `EXPLAIN` check and the template SQL) in a transaction that is `READ ONLY`, has a `statement_timeout` (5 s by default), sets `app.workspace_id` and switches to the role with `SET LOCAL ROLE`. It also rejects multiple statements and calls to `set_config`, `current_setting`, `pg_*`, `dblink` and `lo_*`. The migration takes `EXECUTE` on `set_config` away from everyone except the app user, because a `SELECT set_config('role', …)` could otherwise switch back to the superuser. Other roles keep their full access through a permissive `app_all` policy, so the rest of the app behaves exactly as before. New settings: `NL2SQL_READONLY_ROLE` (an empty value turns the role off, for local use only) and `NL2SQL_STATEMENT_TIMEOUT_MS`. |
| **Why** | Isolation between workspaces is now enforced by Postgres itself, not only by regex. Even SQL that forgets, removes or fakes the workspace filter sees only the caller's rows, cannot write, cannot read users, password hashes or other tables, and cannot run for long. Tests against the real database prove each of these. |

> **Deploying:** run `npm run db:migrate` (or apply `0004` with `psql`) on every database before deploying this code. Without the role, NL2SQL queries fail with `role "finzera_nl2sql_ro" does not exist`. Revoking `set_config` needs a superuser. On a managed database without one, the migration only logs a warning, and the app-side checks still block `set_config`.
>
> The local `finzera` and `finzera_test` databases were created with `db:push`, so their `drizzle.__drizzle_migrations` table is empty and `db:migrate` tries to re-run `0000`. I applied `0004` to both of them directly with `psql`.

### 2. The daily NL2SQL quota really counts

| | |
|---|---|
| **Before** | The quota counted today's rows in `nl2sql_analytics`. Only the RabbitMQ consumer writes those rows, and nothing starts that consumer or gives the API's event publisher a channel. So the count was always 0 and the free plan's 20 questions a day was never enforced. Two parallel requests could also both pass a "count, then run" check. |
| **Change** | New `billing/quota-counter.ts` keeps an atomic Redis counter per workspace per UTC day (`nl2sql:quota:<workspace>:<YYYY-MM-DD>`, expires after 2 days). `reserveNl2sqlQuota()` takes one unit before the question runs and returns 429 `QUOTA_EXCEEDED` once the plan's limit is used. Cache hits give their unit back, as before. Failed questions still count, because the model work was already spent. If Redis is down, it falls back to the old analytics count instead of blocking everyone. |
| **Why** | The free and pro limits now actually protect model cost, they stay correct under parallel requests, and they no longer depend on a queue worker that isn't running. |

### 3. The NL2SQL event buffer no longer grows forever

| | |
|---|---|
| **Before** | Because no publisher ever received a RabbitMQ channel, every NL2SQL request added events to an in-memory buffer that was never emptied: a slow memory leak in the API process. |
| **Change** | The buffer keeps the newest 1,000 events. |
| **Why** | Memory stays flat no matter how long the server runs. (The analytics and history pipeline itself still needs the consumer wired up. That is listed as follow-up work.) |

### 4. Template path: "what is my account balance?"

| | |
|---|---|
| **Before** | If the model attached an account the question never mentioned, the template path handed the question to free-form SQL, including for plain "what is my balance?" questions. |
| **Change** | For balance questions, a guessed account is dropped and all accounts are shown. Other question types still hand off. |
| **Why** | A common question gets a correct, cheap answer. The eval set now scores 30 of 30 against the local database. |

---

## 2026-12-19 — Bug fixes and a green test suite (`6f39f12`)

### 5. Boolean env flags

| | |
|---|---|
| **Before** | Flags used `z.coerce.boolean()`, which treats every non-empty string as true, so `NL2SQL_ENABLE_ANALYST=false` still turned the analyst on. |
| **Change** | New `envBool()` helper: `true/1/yes/on` mean true, `false/0/no/off` mean false, blank uses the default, and anything else is rejected at startup. |
| **Why** | Flags do what they say. Locally this switched off the analyst, the suggestions and LangSmith tracing, which had been running on every question and slowing answers. |

### 6. Soft-deleted rows stayed visible

| | |
|---|---|
| **Before** | Deleted transactions still appeared in `GET /transactions/:id`, in income, expense and category summaries, and in balance math. Deleted accounts were still listed. A category or account could not be deleted if anything under it had ever been deleted. |
| **Change** | Every transaction, account and category query in the repository filters `deleted_at IS NULL`. |
| **Why** | Totals and lists match what the user sees, and deletes work. |

### 7. Pending invites already granted their role

| | |
|---|---|
| **Before** | An invited user who had not yet accepted could already act with their role. An invited admin could change roles and remove members. Login also put any membership into the token, which could be a pending invite to another tenant's workspace or a deleted workspace. |
| **Change** | Permission checks only count members who have joined. Login and refresh pick a workspace the user has joined that is still active. |
| **Why** | Closes a privilege and tenant-scoping hole. |

### 8. Smaller fixes

| Before | Change | Why |
|---|---|---|
| `AuthService.register` relied on the HTTP controller to check password strength. | The service enforces the password policy itself. | Scripts and other callers can't create weak passwords. |
| `GET /transactions` returned `total` as a string (Postgres `bigint`). | Counts are cast to `int`. | Clients get a number. |
| The full test run aborted with a bcrypt `Napi::Error`, and parallel `beforeAll` hooks sent requests before the auth token existed. | Vitest runs in child processes (`pool: 'forks'`) with sequential hooks. Stale E2E tests were updated to the current API. | `npx vitest run` passes end to end, so regressions show up. |

---

## 2026-12-19 — Template-based NL2SQL for the local 3B model (`8129f3d`)

### 9. Intent + slots instead of free-form SQL

| | |
|---|---|
| **Before** | Every question went to the model to write complete SQL (joins, dates, filters), then through regex validation and up to 3 retries. The local `qwen2.5-coder:3b` model often wrote wrong SQL, and dates like "last month" had to be patched afterwards. |
| **Change** | New `ai/templates/`. The model only picks an intent (total, count, average, top N, trend, compare, list, balance) and fills a few slots as JSON. Ollama's `format` restricts that JSON to a schema, and Zod checks it at temperature 0. Category and account names are limited to the workspace's real names. Dates are resolved in code. Code builds parameterized, workspace-scoped SQL. The free-form SQL path stays as the fallback whenever the template path is unsure. Controlled by `NL2SQL_TEMPLATES_ENABLED` and `NL2SQL_TEMPLATE_ATTEMPTS`. `scripts/eval-nl2sql-templates.ts` scores the path on a fixed set of questions. |
| **Why** | A small model is far more reliable at choosing from a menu than at writing SQL. The eval scores 29 of 30 at about 2 seconds per question, and the generated SQL can't be injected or point at another workspace. |
