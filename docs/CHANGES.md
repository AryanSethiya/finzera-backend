# Change log

Every change made on the `jay` branch, newest first. Each entry says what the
code did **before**, what **changed**, and **why** (the benefit). Commit hashes
point at the commit that introduced the change.

---

## 2026-12-19 — Statement PDFs no longer lose rows

### 1. Narration centred around the date stays with its own row

| | |
|---|---|
| **Before** | The PDF table reader glued every undated line onto the transaction *above* it. Banks like ICICI centre each cell vertically, so a long remark wraps over three or four lines with the date and amounts on the middle line. The first line of every remark was glued onto the previous transaction (each narration ended with the start of the next payee's remark), and the header, split over three lines (`Value` / `Date`, `Withdrawal Amount` / `(INR )`, with `Transaction Remarks` between them), was only read when it fitted on two. A 20-row statement imported as 14 rows, with no warning. |
| **Change** | `parsers/layout.ts`: the header may span up to three lines. Body lines are split into blocks wherever the gap is wider than the normal line spacing (the padding between table rows); a block with one dated line is one transaction, whether its narration starts above or below the date. In a block with several dated lines (no row padding), wrapped lines go to the nearest dated line when the block starts with narration (centred cells), and to the line above otherwise (HDFC/SBI style). Footer lines are never attached. A time printed under the date (`10:55 AM`) no longer stops the line from being read as narration. |
| **Why** | Every transaction on the statement is imported, with its own narration, so merchants and categories are right. Tested with a new ICICI-style fixture (`centered-statement.pdf`: 20 rows, 6 credits, two pages, footer), with and without row padding; the existing statements read exactly as before. |

### 2. A row that cannot be read is reported, not dropped

| | |
|---|---|
| **Before** | `gridToRows` skipped any dated line whose amount it could not read, without saying so. |
| **Change** | Such lines are counted and the import shows "N dated line(s) had no amount we could read and were left out". Lines whose money columns are all `0.00` are still skipped quietly. |
| **Why** | A missing row is now visible in the app before importing, instead of discovered later in the totals. |

### 3. Three-decimal amounts and payment-app statements

| | |
|---|---|
| **Before** | Amounts with three decimals (Indian Bank's Excel export prints balances like `20097.260 CR`) did not parse, so the running balance check was off. Google Pay style statements (`Date & time`, `Paid to …` / `Received from …`, `₹80` with no decimals) read as a single row. |
| **Change** | `parseAmount` accepts up to three decimals and rounds to two. The header `Date & time` is a date column; when a row has no debit/credit column, sign or balance, `Received from` / `Refund` / `Cashback` mean money in and `Paid to` / `Sent to` money out. `extractMerchant` takes the name after `Paid to` / `Received from`. |
| **Why** | Indian Bank exports read with every balance checked, and a month of Google Pay history reads every payment, matching the statement's own totals (self transfers aside). |

---

## 2026-12-19 — Import any bank statement, with review of unsure categories

### 1. Upload the statement the bank gives you

| | |
|---|---|
| **Before** | The only import was `POST /transactions/import`: a CSV with exactly the columns `date, amount, type, description` (dates as `YYYY-MM-DD`, type spelled `income`/`expense`). Users had to rebuild their bank's export by hand in that format. PDFs, Excel files and scans could not be imported at all. |
| **Change** | New module `src/modules/statements` and endpoint `POST /api/v1/statements` (multipart upload). It reads: **PDFs** from their text layer with positions (pdf.js), rebuilding the table from the header line (`Date`, `Narration`, `Withdrawal Amt.`, `Closing Balance` and their many variants), including narrations that wrap onto a second line and tables split over pages; **password-protected PDFs** (the app is told `PASSWORD_REQUIRED` / `PASSWORD_INCORRECT` and asks the user); **scanned PDFs and photos** with OCR (tesseract.js, runs inside Node, no system install), using the same table reader on the OCR words; **Excel (.xlsx, .xls) and any-layout CSV** (SheetJS), finding the header below bank preambles. Dates in every common form (`01/11/26`, `01-Nov-2026`, `2026-11-01`, Excel dates), Indian digit grouping, `Dr`/`Cr` marks, separate debit/credit columns or one signed amount column. The running balance is used to decide money in or out when the file does not say, and to flag rows whose numbers do not add up (OCR misreads). Reading and categorising run in the background; the app polls `GET /statements/:id`. |
| **Why** | Users can upload the file they already have from their bank, in any of the formats Indian banks send, instead of reformatting it. |

### 2. Categories: rules first, then the local model, with a real confidence

| | |
|---|---|
| **Before** | Imported rows only got a category if the CSV already named one that existed. |
| **Change** | Each row gets a suggested category and a confidence (`classify/classifier.ts`): (1) **learned** rules from the user's own past corrections (0.92–0.99); (2) about 25 built-in **keyword rules** for Indian merchants and narrations, such as Swiggy, Zomato, BigBasket, Uber, IRCTC, BESCOM, Zerodha, salary NEFTs, ATM withdrawals (0.9, or 0.45 when the direction is wrong, like a refund from Amazon); (3) the **local Ollama model** (`qwen2.5-coder:3b`) for what is left, asked once per distinct merchant, in batches of 10, with the answer restricted to the workspace's category names by a JSON schema. The model's confidence is its own token probability for the category it wrote (Ollama `logprobs`), not a number it makes up, scaled by 0.9, so only answers it is about 90% sure of pass the default 0.8 threshold. Rows below `STATEMENT_REVIEW_THRESHOLD` (default 0.8, the user can pick 70/80/90% per upload), rows with no guess, possible duplicates and rows where the balance did not add up are marked `needsReview`. If Ollama is down the import still works, and those rows go to review. The bank narration is turned into a merchant (`UPI-SWIGGY-SWIGGY8@YBL-…` gives `Swiggy`), which becomes the transaction's description; the full narration and reference go into its notes. |
| **Why** | Most rows are filed automatically and correctly; the user only checks the few the system is unsure of. A 3B model is often confidently wrong in its own words, so its token probabilities are a much better signal, and they cost nothing extra. On the 30-row sample statement, 29 rows are placed by rules and 1 goes to review. |

### 3. Import with duplicate checks, and learn from corrections

| | |
|---|---|
| **Before** | The bulk endpoint created every row it was sent, so importing the same statement twice doubled every transaction. |
| **Change** | New `transactions/duplicates.ts`: a row is an **exact** duplicate when a live transaction has the same type, amount and date and the same description or merchant, and a **possible** duplicate when type and amount match and the date is the same, or within 2 days with a matching merchant. Each saved transaction matches at most one row, so two real ₹60 teas on one day are not both flagged. Exact duplicates are skipped unless the user includes them; possible ones go to review. `POST /statements/:id/import` imports through the existing `bulkCreateTransactions` (so account balances, audit log and NL2SQL cache invalidation work as before), and claims the import atomically so a double tap cannot import twice. `POST /transactions/bulk` also accepts `skipDuplicates: true`. After import, every merchant the user re-filed, or confirmed in review, is saved in the new `category_rules` table (`merchant_key` + direction → category, with a hit count). Next time that merchant is filed the user's way at 0.92+ confidence, and the rules are also shown to the model as examples. Untouched confident suggestions teach nothing, so the model's guesses never reinforce themselves. `GET/DELETE /statements/rules` lists and removes what was learned. |
| **Why** | Re-uploading a statement, or one that overlaps the last, is safe. Corrections stick, so each statement needs less review than the one before. |

### 4. The uploaded file is never stored

| | |
|---|---|
| **Before** | Nothing to compare with: there was no file upload. |
| **Change** | The upload uses multer's memory storage: the file is never written to disk, and its buffer is dropped once rows are read. The PDF password is only used to open the file. Staged rows (`statement_import_rows`) are deleted as soon as the import is committed or discarded, and imports nobody finished are deleted after 7 days. An import interrupted by a server restart is marked failed after 20 minutes so the app stops waiting. |
| **Why** | Bank statements carry account numbers and the user's whole financial history. Keeping them only as long as needed limits the damage of any leak. |

### 5. Database and settings

| | |
|---|---|
| **Before** | — |
| **Change** | Migration `drizzle/0005_statement_imports.sql`: tables `statement_imports`, `statement_import_rows`, `category_rules`, and an index on `transactions (workspace_id, date)` for the duplicate lookups. New settings `STATEMENT_REVIEW_THRESHOLD`, `STATEMENT_AI_ENABLED`, `STATEMENT_MAX_UPLOAD_MB` (15), `STATEMENT_MAX_ROWS` (3000), and optional `OCR_CACHE_DIR` / `OCR_LANG_PATH`. New dependencies: `pdfjs-dist` 5.6 (pinned below 5.7, which needs Node 22; the Dockerfile uses Node 20), `@napi-rs/canvas` 0.1 (must stay on the same version pdf.js uses, or rendering scans crashes the process), `tesseract.js`, `xlsx` (SheetJS from its own CDN, as npm's copy is outdated), `multer`. The OCR model (`eng.traineddata`, 5 MB) is downloaded on first use into `.cache/tesseract` (now in `.gitignore`). |
| **Why** | Storage for the review step and the learning, and limits that keep one upload from tying up the server. |

> **Deploying:** apply `0005` before deploying (`npm run db:migrate`, or `psql` as for `0004`; I applied it to the local `finzera` and `finzera_test` databases). The server needs to reach `cdn.jsdelivr.net` once to fetch the OCR model, or set `OCR_LANG_PATH` to a folder holding `eng.traineddata`.

**Tests:** `src/modules/statements/__tests__/` covers dates, amounts, header mapping, balance logic, merchant extraction, rules, the classifier with a fake model, log-prob confidence, duplicate matching, and every sample statement (two-page text PDF, password PDF, scanned PDF via OCR, CSV, XLSX, XLS). The API test runs upload → review → correct → import → learn → re-upload (11 of 12 rows flagged as already imported, the learned merchant filed the user's way) against the test database. Sample statements are made by `scripts/make-statement-fixtures.py` (made-up data). The full suite passes: 254 tests.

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
