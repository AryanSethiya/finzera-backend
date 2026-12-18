# Finzera Backend — Architecture & API Flows

**Document type:** Deep-dive architecture + full API flow reference  
**Repo:** `finzera-backend`  
**Audience:** Engineers onboarding to the codebase  
**Companion docs:** [PRD & Roadmap](./PRD-AND-ROADMAP.md) (product intent), [README](../README.md) (setup)  
**Source of truth:** Code under `src/` as of the current tree

This document explains **what the system does**, **how every request flows**, and **why each piece exists**. After reading it you should be able to navigate the backend without guessing.

---

## Table of contents

1. [Product purpose](#1-product-purpose)
2. [System architecture](#2-system-architecture)
3. [Tech stack and why](#3-tech-stack-and-why)
4. [Domain model](#4-domain-model)
5. [Cross-cutting concerns](#5-cross-cutting-concerns)
6. [API catalog](#6-api-catalog)
7. [NL2SQL deep dive](#7-nl2sql-deep-dive)
8. [Background jobs](#8-background-jobs)
9. [End-to-end user journeys](#9-end-to-end-user-journeys)
10. [Known implementation gaps](#10-known-implementation-gaps)

---

## 1. Product purpose

### Problem

Households and small groups accumulate bank/card transactions that are easy to store but hard to interpret. Spreadsheets answer “what happened”; they do not answer “what does this mean?” or “what should I do next?” in natural language.

### Solution

Finzera is a **financial behavior intelligence** backend:

- Store multi-tenant ledger data (workspaces → accounts → categories → transactions).
- Let users ask questions in plain English and get SQL-backed answers (**NL2SQL**).
- Isolate tenants strictly by `workspace_id`.
- Run async side effects (email) off the request path.
- Cap AI cost with rate limits and plan quotas.

### Why these capabilities exist

| Capability | Why it is present |
|---|---|
| Multi-tenant workspaces | Families/teams share one ledger without mixing data |
| Categories + accounts | Taxonomy and balance sources for both UI and NL2SQL |
| Transaction CRUD + CSV import | Manual entry and bank-export onboarding without Plaid day-one |
| NL2SQL + caches | Core product: conversational analytics with cost/latency control |
| JWT auth + bcrypt | Stateless API auth suitable for soft launch |
| RabbitMQ email worker | Keep SMTP latency/retries out of HTTP handlers |
| Stripe billing + plan quotas | Cap LLM spend; paid upgrade path |
| Audit logs | Soft accountability for workspace and ledger mutations |
| Health probes | Readiness gate before opening traffic |

---

## 2. System architecture

### 2.1 High-level topology

```mermaid
flowchart TB
  Client[HTTP Client]
  API[API Process server.ts]
  Worker[Email Worker queues/worker.ts]
  PG[(PostgreSQL + pgvector)]
  Redis[(Redis)]
  RMQ[(RabbitMQ)]
  LLM[Ollama or Gemini]
  Stripe[Stripe]

  Client -->|REST /api/v1| API
  Client -->|Checkout redirect| Stripe
  Stripe -->|webhook raw body| API
  API --> PG
  API --> Redis
  API -->|email queue| RMQ
  API -->|NL2SQL prompts| LLM
  RMQ --> Worker
  Worker -->|SMTP or console log| Mail[Email delivery]
```

**Processes**

| Process | Entry | Role |
|---|---|---|
| API | [`src/server.ts`](../src/server.ts) → [`createApp()`](../src/app.ts) | HTTP API, NL2SQL orchestration, Stripe webhook |
| Email worker | [`src/queues/worker.ts`](../src/queues/worker.ts) (`npm run queue:dev`) | Consumes `email` queue; Nodemailer or console fallback |
| Migrations | [`src/db/migrate.ts`](../src/db/migrate.ts) | Applies Drizzle SQL migrations |

Docker Compose (dev) typically runs Postgres/pgvector, Redis, and RabbitMQ only; the API and worker run on the host. Prod compose can include the API image; the email worker is not always co-deployed.

### 2.2 Layered module layout

Each feature module follows **routes → controller → service → repository**, plus Zod `schema` and TypeScript `types`.

```mermaid
flowchart LR
  Routes --> Controller --> Service --> Repository --> PG[(Postgres)]
  Service --> Queues[RabbitMQ publishers]
  Service --> Cache[Redis / pgvector caches]
  Controller --> Zod[Zod validation]
```

| Module | Path | Responsibility |
|---|---|---|
| Auth | [`src/modules/auth/`](../src/modules/auth/) | Register, login, tokens, password reset, email verify |
| Workspace | [`src/modules/workspace/`](../src/modules/workspace/) | Tenants, invites, roles |
| Transactions | [`src/modules/transactions/`](../src/modules/transactions/) | Categories, accounts, ledger, CSV/bulk, summaries |
| NL2SQL | [`src/modules/nl2sql/`](../src/modules/nl2sql/) | Ask pipeline, caches, conversation, RAG |
| Billing | [`src/modules/billing/`](../src/modules/billing/) | Plans, quotas, Stripe checkout/webhook |

Path aliases (`@db`, `@modules`, …) exist in `tsconfig` / Vitest; production `tsc` output may need a resolver depending on how you run `dist/`.

### 2.3 Request lifecycle

Order in [`src/app.ts`](../src/app.ts):

```mermaid
flowchart TD
  In[Incoming request] --> Helmet[helmet]
  Helmet --> CORS[cors]
  CORS --> RID[requestId]
  RID --> StripeQ{POST billing/webhook?}
  StripeQ -->|yes| Raw[express.raw + Stripe handler]
  StripeQ -->|no| JSON[express.json / urlencoded 10mb]
  JSON --> Comp[compression]
  Comp --> Pino[pino-http]
  Pino --> Health{GET /health?}
  Health -->|yes| Probes[PG + Redis + RMQ probes]
  Health -->|no| Limiter[apiLimiter on /api/v1]
  Limiter --> Routers[auth / workspaces / transactions / nl2sql / billing]
  Routers --> AuthMW[authMiddleware where mounted]
  AuthMW --> Handler[Controller + Service]
  Handler --> NotFound[404 handler]
  Handler --> Err[errorHandler]
```

**Why this order:** Stripe signature verification needs the **raw** body, so the webhook is registered **before** `express.json`. Health sits outside the API limiter so load balancers can probe freely. Global errors always end at `errorHandler`.

### 2.4 Multi-tenancy model

```mermaid
flowchart LR
  User[users] -->|owns / joins| WM[workspace_members]
  WM --> WS[workspaces]
  WS --> Cat[categories]
  WS --> Acc[accounts]
  WS --> Tx[transactions]
  WS --> NL[nl2sql_* tables]
```

- **Tenant key:** `workspace_id` on every finance / NL2SQL row.
- **Identity:** JWT access token carries `{ userId, email, workspaceId?, type: 'access' }`.
- **Ledger/NL2SQL routes** use `req.user.workspaceId` from the token (not a header).
- **Workspace/billing routes** take workspace id from path/body/query and check membership in the service.

**Why:** Shared-schema multi-tenancy keeps one Postgres, cascade deletes, and simple ops. Application-level filters (not Postgres RLS) enforce isolation today.

### 2.5 Async paths

```mermaid
flowchart LR
  subgraph emailPath [Email path - wired]
    AuthSvc[Auth / Workspace service] -->|publish| EmailQ[(queue: email)]
    EmailQ --> Worker[QueueWorker]
    Worker --> SMTP[Nodemailer or console]
  end

  subgraph nl2sqlPath [NL2SQL events - designed]
    Orch[Orchestrator / Validator / Controller] -->|publish| EvQ[(nl2sql.* queues)]
    EvQ --> Consumer[NL2SQLEventConsumer]
    Consumer --> Analytics[(nl2sql_analytics)]
    Consumer --> Slack[Slack alerts]
    Consumer --> Examples[(nl2sql_examples)]
  end
```

Email is connected via `emailQueue.connect()` from the API and a separate worker process. NL2SQL event queues are **designed** (publisher + consumer + analytics) but **not fully wired** in process bootstrap today — see [§8](#8-background-jobs) and [§10](#10-known-implementation-gaps).

---

## 3. Tech stack and why

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 20+, TypeScript strict | Typed API surface; ecosystem fit for Express + LangChain |
| HTTP | Express 4 | Familiar, easy Supertest coverage, thin routing |
| Validation | Zod | Shared request + env schemas; fail-fast config |
| ORM | Drizzle + postgres.js | SQL-first, light runtime, typed queries |
| DB | PostgreSQL 15 + **pgvector** | Ledger + embeddings in one place; HNSW for RAG/cache |
| Cache | Redis (ioredis) | Exact NL2SQL cache, conversation history, intent cache |
| Queue | RabbitMQ (amqplib) | Durable email offload; designed NL2SQL analytics bus |
| Auth | JWT + bcrypt | Stateless sessions; password hashing |
| AI | LangChain + **Ollama or Gemini** | Local free-tier dev (Ollama) or cloud (Gemini); temperature-0 SQL gen |
| Payments | Stripe Checkout + webhook | Soft-launch Pro upgrades |
| Tests | Vitest + Supertest | Matrix tests for auth, workspace, transactions, NL2SQL |
| Containers | Docker Compose | Local PG/Redis/RMQ with pgvector image |

**Note:** README still mentions Claude / Vertex in places; runtime LLM factory in [`src/modules/nl2sql/ai/llm.ts`](../src/modules/nl2sql/ai/llm.ts) builds **Ollama** or **Gemini** only. Anthropic/Vertex env vars are largely unused.

---

## 4. Domain model

Schemas: [`src/db/schema/core.ts`](../src/db/schema/core.ts), [`src/db/schema/transactions.ts`](../src/db/schema/transactions.ts). Migrations: `drizzle/0000` … `0003`.

### 4.1 ER overview

```mermaid
erDiagram
  users ||--o{ workspaces : owns
  users ||--o{ workspace_members : joins
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ categories : has
  workspaces ||--o{ accounts : has
  workspaces ||--o{ transactions : has
  workspaces ||--o{ audit_logs : has
  categories ||--o{ categories : parent
  accounts ||--o{ transactions : optional
  categories ||--o{ transactions : optional
  workspaces ||--o| workspace_sync_hashes : freshness
  workspaces ||--o{ schema_embeddings : rag
  workspaces ||--o{ nl2sql_cached_queries : semantic_cache
  workspaces ||--o{ nl2sql_analytics : events
  nl2sql_examples }o--o| workspaces : nullable_global
```

### 4.2 Core tables

| Table | Purpose | Why |
|---|---|---|
| `users` | Global identity (email, password hash, flags) | Auth is cross-tenant; membership joins tenants |
| `workspaces` | Tenant; `plan` enum; `isActive` soft teardown | Billing and data boundary |
| `workspace_members` | Role + invite state (`joinedAt` null = pending) | Collaboration without separate invite table |
| `audit_logs` | Mutation trail | Soft accountability for workspace/ledger changes |

**Roles:** `owner` | `admin` | `member` | `viewer`  
**Plans:** `free` | `pro` | `enterprise`

### 4.3 Finance tables

| Table | Key fields | Why |
|---|---|---|
| `categories` | name, color, icon, `parent_id`, `is_system`, soft delete | Taxonomy for UI + NL2SQL; system rows seeded per workspace |
| `accounts` | type, currency, **running `balance`**, institution | Balance source for “what’s in my checking?” queries |
| `transactions` | amount (always ≥ 0), `type` income/expense, date, merchant, tags, pending/recurring, soft delete | Ledger of record; sign from `type`, not negative amounts |

Default categories (~36) live in [`transactions.constants.ts`](../src/modules/transactions/transactions.constants.ts) and are seeded on register / workspace create.

### 4.4 NL2SQL support tables

| Table | Purpose |
|---|---|
| `schema_embeddings` | Column/table descriptions for schema RAG (`vector(768)`) |
| `nl2sql_examples` | Few-shot NL→SQL examples (global if `workspace_id` null) |
| `nl2sql_cached_queries` | Semantic cache of prior Q&A |
| `nl2sql_analytics` | Query/event telemetry + **daily quota counting** |
| `workspace_sync_hashes` | Exact-cache freshness key; also reused for CSV import idempotency (`import:<hash>`) |

**Migrations of note**

- `0002`: enables pgvector, creates NL2SQL tables, sync-hash trigger on `transactions`, cache cleanup function.
- `0003`: truncates embedding tables and converts to `vector(768)` for Ollama `nomic-embed-text`; rebuilds HNSW indexes. Re-seed after this migration.

Drizzle schema types embedding columns as text; real DB type is `vector(768)` from hand-written SQL.

---

## 5. Cross-cutting concerns

### 5.1 Auth middleware

[`src/core/middleware/auth.ts`](../src/core/middleware/auth.ts)

- Expects `Authorization: Bearer <JWT>`.
- Verifies with `JWT_SECRET`, sets `req.user = { userId, email, workspaceId? }`.
- Does **not** currently assert `type === 'access'` (see gaps).
- Does **not** re-check live membership or `isActive` on every request.

**Tokens**

| Token | Payload highlights | Default TTL | Use |
|---|---|---|---|
| Access | `userId`, `email`, `workspaceId`, `type: access` | 7d | API auth |
| Refresh | `userId`, `type: refresh` | 30d | Issue new pair |
| Reset | `userId`, `type: reset` | 1h | Password reset |
| Email verify | `userId`, `type: email_verify` | 24h | Mark verified |

### 5.2 Rate limiting

[`src/core/middleware/rate-limiter.ts`](../src/core/middleware/rate-limiter.ts) (in-memory; skipped in `NODE_ENV=test`)

| Limiter | Default | Applied to |
|---|---|---|
| `apiLimiter` | 100 / 15 min | All `/api/v1` |
| `authLimiter` | 10 / 15 min | Public auth + resend-verification |
| `nl2sqlLimiter` | 10 / min | `POST /nl2sql/query` |
| `strictLimiter` | 5 / hour | Defined, unused |

**Why:** Protect auth against brute force; protect Gemini/Ollama free tiers on Ask.

### 5.3 Errors

[`src/core/middleware/error-handler.ts`](../src/core/middleware/error-handler.ts)

```json
{ "error": { "code": "SOME_CODE", "message": "...", "details": {} } }
```

- `HttpError` → its status/code
- `ZodError` → 400 `VALIDATION_ERROR` with field details
- Else → 500 `INTERNAL_ERROR`

### 5.4 Audit logging

[`src/core/audit/audit.service.ts`](../src/core/audit/audit.service.ts)

- Writes to `audit_logs`; failures are swallowed so requests never fail on audit.
- Used heavily by workspace + transactions mutations.
- `ENABLE_AUDIT_LOGGING` exists in config but is not gated in the service today.
- Login/billing/export events are largely not recorded yet.

### 5.5 Feature flags & quotas

| Flag / limit | Effect |
|---|---|
| `ENABLE_NL2SQL` | NL2SQL routes return 503 when false |
| `ENABLE_NL2SQL_AI` | Parsed; not read by orchestrator today |
| Plan quotas | free/pro daily NL2SQL counts via `nl2sql_analytics` ([`plan-quotas.ts`](../src/modules/billing/plan-quotas.ts)) |
| `NL2SQL_ENABLE_ANALYST` / `SUGGESTIONS` | Extra LLM calls after SQL (off by default) |

**Plan limits (defaults):** free 20 Ask/day + 3 seats; pro 500/day + 25 seats; enterprise unlimited. Seat caps are defined but **not enforced** on invite.

### 5.6 Workspace enforcer

[`workspace-enforcer.ts`](../src/core/middleware/workspace-enforcer.ts) exists to re-validate membership but is **not mounted**.

---

## 6. API catalog

Base prefix: `/api/v1` (configurable via `API_PREFIX`).  
Unless noted, responses are JSON. Auth means Bearer access JWT.

---

### 6.1 Health

#### `GET /health`

| | |
|---|---|
| **Auth** | None |
| **Chain** | `app.ts` → [`getHealthReport()`](../src/core/health.ts) |
| **Response** | `{ status: ok\|degraded, timestamp, services: { postgres, redis, rabbitmq } }` — 200 or 503 |
| **Why** | Readiness/smoke gate before traffic ([SOFT-LAUNCH](../SOFT-LAUNCH.md)) |

---

### 6.2 Auth — `/api/v1/auth`

Files: [`auth.routes.ts`](../src/modules/auth/auth.routes.ts) → controller → [`AuthService`](../src/modules/auth/auth.service.ts) → [`AuthRepository`](../src/modules/auth/auth.repository.ts).

Password rule (register/reset): ≥8 chars, upper + lower + digit.

#### `POST /auth/register`

| | |
|---|---|
| **Auth** | Public + `authLimiter` |
| **Body** | `{ email, password, firstName, lastName }` |
| **Flow** | Email unique → bcrypt hash → TX create user + workspace + owner membership → seed default categories → queue verification email → issue tokens |
| **Response** | 201 `{ user, tokens: { accessToken, refreshToken } }` |
| **Why** | Self-serve onboarding with a personal workspace ready for ledger + Ask |

#### `POST /auth/login`

| | |
|---|---|
| **Auth** | Public + `authLimiter` |
| **Body** | `{ email, password }` |
| **Flow** | Find user → bcrypt compare → reject inactive → load first membership → tokens |
| **Response** | 200 `{ user, tokens }` |
| **Why** | Session establishment; workspace baked into access token |

#### `POST /auth/refresh`

| | |
|---|---|
| **Auth** | Refresh token in body |
| **Body** | `{ refreshToken }` |
| **Flow** | Verify `type===refresh` → load user → first membership → new pair |
| **Why** | Renew session without re-entering password; re-evaluates `isActive` |

#### `POST /auth/forgot`

| | |
|---|---|
| **Auth** | Public |
| **Body** | `{ email }` |
| **Flow** | Always same success message; if user exists, queue reset email with 1h JWT |
| **Why** | Account recovery without email enumeration |

#### `POST /auth/reset`

| | |
|---|---|
| **Body** | `{ token, password }` |
| **Flow** | Verify reset JWT → hash → update password |
| **Why** | Completes recovery (token not single-use today) |

#### `POST /auth/verify-email`

| | |
|---|---|
| **Body** | `{ token }` |
| **Flow** | Verify email JWT → set `isEmailVerified` |
| **Why** | Soft-launch email ownership check (features are not gated on verification) |

#### `POST /auth/resend-verification`

| | |
|---|---|
| **Auth** | JWT |
| **Flow** | If unverified, queue another verification email |
| **Why** | Recover lost/expired verify links |

#### `GET /auth/me`

| | |
|---|---|
| **Auth** | JWT |
| **Response** | `{ user, tokenPayload }` |
| **Why** | Client bootstrap; exposes active `workspaceId` from token |

#### `POST /auth/logout`

| | |
|---|---|
| **Auth** | JWT |
| **Flow** | No-op server-side (stateless JWT) |
| **Why** | API contract for client discard; blacklist is future work |

---

### 6.3 Workspaces — `/api/v1/workspaces`

All routes: `authMiddleware`. Membership/role checks in [`WorkspaceService`](../src/modules/workspace/workspace.service.ts).

| Method | Path | Roles | Flow summary | Why |
|---|---|---|---|---|
| `GET` | `/` | Any member | List active workspaces for user | Workspace switcher UI |
| `POST` | `/` | Authenticated | Create workspace + owner row + seed categories + audit | Multi-workspace ownership |
| `GET` | `/:id` | Member | Load workspace if member | Detail view |
| `GET` | `/:id/members` | Member | Workspace + members with user fields | Team page *(registered twice; first handler wins)* |
| `PUT` | `/:id` | Owner/admin | Rename | Admin rename |
| `DELETE` | `/:id` | Owner (`ownerId`) | Soft delete `isActive=false` | Tenant teardown |
| `POST` | `/:id/invite` | Owner/admin | Existing user only → pending membership + email | Collaboration |
| `POST` | `/:id/accept-invite` | Invitee | Set `joinedAt` | Accept invite |
| `PUT` | `/:id/members/:userId` | Owner/admin | Change role (not owner) | Role admin |
| `DELETE` | `/:id/members/:userId` | Owner/admin | Hard-remove member (not owner/self) | Offboarding |

**Invite body:** `{ email, role: admin\|member\|viewer }`  
**Side effects:** audit logs; invitation email via RabbitMQ.

---

### 6.4 Transactions module — `/api/v1/transactions`

All routes: JWT + **token `workspaceId` required** (401 if missing). Repositories filter by `workspaceId`. **No role checks** (viewer can mutate today). Mutations purge NL2SQL caches via [`NL2SQLCacheManager.purgeWorkspace`](../src/modules/nl2sql/cache/cache-manager.ts).

#### Categories

| Method | Path | Notes | Why |
|---|---|---|---|
| `GET` | `/categories` | Flat list | Pickers |
| `GET` | `/categories/tree` | In-memory parent/children | Hierarchical UI |
| `GET` | `/categories/:id` | Workspace-scoped | Detail |
| `POST` | `/categories` | Unique name; optional parent | Custom taxonomy |
| `PUT` | `/categories/:id` | System name/`isSystem` protected | Edit |
| `DELETE` | `/categories/:id` | Soft delete; blocks system/children/in-use | Safe removal |

#### Accounts

| Method | Path | Notes | Why |
|---|---|---|---|
| `GET` | `/accounts` | List | Wallets/cards |
| `GET` | `/accounts/:id` | Detail | |
| `POST` | `/accounts` | Types: checking, savings, credit_card, cash, investment, other | Balance source for Ask |
| `PUT` | `/accounts/:id` | May set balance directly | Edit |
| `DELETE` | `/accounts/:id` | Soft delete; blocked if transactions exist | Prevent orphans |

#### Transactions

| Method | Path | Notes | Why |
|---|---|---|---|
| `GET` | `/` | Filters + pagination (`limit`≤100) | Ledger list |
| `GET` | `/:id` | Detail | |
| `POST` | `/` | Validates account/category; adjusts balance if not pending | Core data entry |
| `PATCH` | `/:id` | Undo old balance impact → update → apply new | Edit |
| `DELETE` | `/:id` | Reverse balance → soft delete | Remove |

Balance impact: income adds, expense subtracts on the linked account (separate SQL statements, not one DB transaction).

#### Summaries

| Method | Path | Response gist | Why |
|---|---|---|---|
| `GET` | `/summary` | `{ totalIncome, totalExpense, netAmount, transactionCount }` for required date range | Dashboard KPIs |
| `GET` | `/summary/general` | Alias of `/summary` | Compatibility |
| `GET` | `/summary/categories` | Expense totals by category | Breakdown chart |

#### Import & bulk

##### `POST /transactions/import`

| | |
|---|---|
| **Body** | `{ csv, accountId?, currency?, skipIfUnchanged?, categoryMappings? }` |
| **Flow** | SHA-256 CSV → optional skip if sync hash matches `import:<hash>` → parse rows → resolve categories → `createTransaction` per row → upsert sync hash when clean import |
| **Response** | 201 with `{ imported, failed, skipped, unmapped, errors, transactionIds }` or 200 if skipped |
| **Why** | Bank CSV onboarding without aggregator; unmapped list drives UI remapping |

CSV required columns: `date`, `amount`, `type`, `description`. Optional: merchant, category, currency, notes, account_id.

##### `POST /transactions/bulk`

| | |
|---|---|
| **Body** | `{ transactions: CreateTransaction[] }` (1–500) |
| **Response** | Always 207 `{ created, errors, imported, failed }` |
| **Why** | Batch ingest from client-parsed sources; rotates sync hash + purges NL2SQL cache |

---

### 6.5 NL2SQL — `/api/v1/nl2sql`

Requires JWT + workspace. Feature flag `ENABLE_NL2SQL`.

#### `POST /nl2sql/query`

| | |
|---|---|
| **Limiter** | `nl2sqlLimiter` (10/min) |
| **Body** | `{ query: string (1–500) }` |
| **Flow** | Feature check → Zod → `assertNl2sqlQuota` → [`OrchestratorAgent.execute`](../src/modules/nl2sql/ai/orchestrator.ts) |
| **Response** | `{ success, data, sql, explanation, suggestions, metadata: { cacheHit, cacheType, latencyMs, fallbackUsed, tokenCount, quota } }` |
| **Why** | **Core product:** natural-language finance Q&A |

Quota: atomic Redis counter per workspace per UTC day ([`billing/quota-counter.ts`](../src/modules/billing/quota-counter.ts)); cache hits are refunded; falls back to counting `nl2sql_analytics` if Redis is down.

#### `GET /nl2sql/history`

| | |
|---|---|
| **Query** | `limit`, `offset` |
| **Flow** | Select from `nl2sql_analytics` for workspace |
| **Why** | Recent questions UI + `traceId` for feedback |

#### `POST /nl2sql/feedback`

| | |
|---|---|
| **Body** | `{ traceId, helpful, correction?, feedbackType? }` |
| **Flow** | Publish feedback event; thumbs-up may add a global few-shot example |
| **Why** | Human-in-the-loop RAG improvement |

Deep pipeline: [§7](#7-nl2sql-deep-dive).

---

### 6.6 Billing — `/api/v1/billing`

Files: [`billing.routes.ts`](../src/modules/billing/billing.routes.ts), [`billing.service.ts`](../src/modules/billing/billing.service.ts), [`plan-quotas.ts`](../src/modules/billing/plan-quotas.ts).

#### `GET /billing/plan`

| | |
|---|---|
| **Auth** | JWT + membership |
| **Response** | `{ plan, limits: { nl2sqlQueriesPerDay, maxSeats, aiEnabled } }` |
| **Why** | Pricing UI + quota display |

#### `POST /billing/checkout`

| | |
|---|---|
| **Auth** | Owner/admin |
| **Body** | `{ workspaceId }` |
| **Flow** | Create Stripe Checkout Session (subscription) with metadata |
| **Response** | `{ url }` |
| **Why** | Paid upgrade to Pro |

#### `POST /billing/plan/manual`

| | |
|---|---|
| **Auth** | Owner |
| **Body** | `{ workspaceId, plan }` |
| **Flow** | Set `workspaces.plan` when not (production ∧ Stripe configured) |
| **Why** | Dev/soft-launch plan helper without Stripe |

#### `POST /billing/webhook`

| | |
|---|---|
| **Auth** | Stripe signature (raw body) |
| **Flow** | Verify event → on `checkout.session.completed` set plan `pro` |
| **Why** | Turn payment into entitlement |

No subscription-deleted / payment-failed downgrade handler today.

### 6.7 Bank statements — `/api/v1/statements`

Files: [`statements.routes.ts`](../src/modules/statements/statements.routes.ts), [`statements.service.ts`](../src/modules/statements/statements.service.ts), [`parsers/`](../src/modules/statements/parsers), [`classify/`](../src/modules/statements/classify), [`transactions/duplicates.ts`](../src/modules/transactions/duplicates.ts). Tables: `statement_imports`, `statement_import_rows`, `category_rules` (migration `0005`).

Flow: upload → read rows (PDF text layer, OCR for scans and photos, Excel/CSV) → flag duplicates → suggest a category per row (learned rule → keyword rule → local model with its token probability) → rows below the threshold wait for the user → import through `TransactionsService.bulkCreateTransactions` → remember the user's choices in `category_rules`. The file is only held in memory; staged rows are deleted on import or discard, abandoned imports after 7 days.

#### `POST /statements`

| | |
|---|---|
| **Auth** | JWT |
| **Body** | `multipart/form-data`: `file` (PDF, XLSX, XLS, CSV, JPG, PNG; up to `STATEMENT_MAX_UPLOAD_MB`), optional `password`, `accountId`, `currency`, `threshold` (0.5–1), `dateOrder` (`dmy`/`mdy`) |
| **Response** | `202 { import }` with `status: "processing"`. Reading and categorising continue in the background. |
| **Errors** | `415 UNSUPPORTED_FILE`, `413 FILE_TOO_LARGE`, `422 PASSWORD_REQUIRED` / `PASSWORD_INCORRECT` / `UNREADABLE_FILE`, `409 IMPORT_IN_PROGRESS` (one statement at a time per workspace) |

#### `GET /statements/:id`

| | |
|---|---|
| **Response** | `{ import, rows }`. Poll while `import.status` is `processing` (`stage` is `reading` or `categorising`, progress in `classifiedRows`/`totalRows`). In `review`, `rows` has each row's `suggestedCategoryId`, `confidence`, `source` (`learned`/`rule`/`llm`/`none`), `needsReview`, `duplicateKind` (`exact`/`possible`) and `balanceOk`. |

#### `POST /statements/:id/import`

| | |
|---|---|
| **Body** | `{ accountId?, rows: [{ id, include?, categoryId?, type?, description? }] }`. Rows not listed keep their suggestion; exact duplicates are skipped unless `include: true`. |
| **Response** | `201 { imported, skipped, failed, errors, learned, transactionIds }`. `409` when the import is not in review (double tap, already imported). |

#### Other

`GET /statements` (last 20 imports), `DELETE /statements/:id` (discard), `GET /statements/config` (threshold, limits), `GET /statements/rules`, `DELETE /statements/rules/:id` (what was learned from the user's corrections).

`POST /transactions/bulk` also takes `skipDuplicates: true` now: exact duplicates are skipped and listed in `duplicates`.

---

## 7. NL2SQL deep dive

### 7.1 Pipeline overview

```mermaid
sequenceDiagram
  participant C as Client
  participant Ctrl as nl2sql.controller
  participant O as OrchestratorAgent
  participant Exact as ExactCache Redis
  participant Sem as SemanticCache pgvector
  participant Intent as IntentClassifier
  participant Tpl as TemplatePipeline
  participant Gen as SQLGenerator
  participant Val as SQLValidator
  participant Ex as SQLExecutor
  participant FB as NL2SQLService fallback

  C->>Ctrl: POST /query
  Ctrl->>Ctrl: flag + quota
  Ctrl->>O: execute
  O->>Exact: lookup by syncHash + query hash
  alt exact hit
    Exact-->>O: cached answer
  else miss
    O->>Sem: cosine similarity
    alt semantic hit
      Sem-->>O: cached answer
    else miss
      O->>Intent: classify
      Intent-->>O: nl2sql / chat / security / unsupported
      O->>Tpl: template path (dates in code, slots as JSON)
      alt template answered
        Tpl-->>O: rows from parameterized SQL
      else fell back
      O->>Gen: enrich + schema RAG + examples + history
      loop retries
        Gen->>Val: validate
        Val->>Ex: execute
      end
      alt all retries fail
        O->>FB: rule-based Drizzle queries
      end
      end
    end
  end
  O-->>Ctrl: result + metadata
  Ctrl-->>C: JSON
```

### 7.2 Stage-by-stage justification

| Stage | Files | Why |
|---|---|---|
| Exact cache | [`cache/exact-cache.ts`](../src/modules/nl2sql/cache/exact-cache.ts) | Free repeats; key includes sync hash so data changes miss automatically |
| Semantic cache | [`cache/semantic-cache.ts`](../src/modules/nl2sql/cache/semantic-cache.ts) | Paraphrases (“food spend” ≈ “spent on food”) |
| Sync hash | [`cache/sync-hash.ts`](../src/modules/nl2sql/cache/sync-hash.ts) + DB trigger | Freshness without trusting TTL alone |
| Intent / Guardian | [`ai/intent-classifier.ts`](../src/modules/nl2sql/ai/intent-classifier.ts) | Block injection/abuse before tokens; cheap chat replies |
| Query enricher | [`ai/query-enricher.ts`](../src/modules/nl2sql/ai/query-enricher.ts) | Deterministic dates/entities for small local models |
| Schema RAG | [`ai/schema-retriever.ts`](../src/modules/nl2sql/ai/schema-retriever.ts) | Ground model on real columns |
| Example RAG | [`ai/example-retriever.ts`](../src/modules/nl2sql/ai/example-retriever.ts) | Few-shot accuracy; feedback grows pool |
| Template path | [`ai/templates/`](../src/modules/nl2sql/ai/templates/) | Model only picks an intent and fills slots as JSON (Ollama `format` + Zod); dates resolved and names matched in code; code builds parameterized, workspace-scoped SQL in a read-only transaction. Falls back to free-form SQL when unsure. Ollama only; `NL2SQL_TEMPLATES_ENABLED` |
| SQL generator | [`ai/sql-generator.ts`](../src/modules/nl2sql/ai/sql-generator.ts) | Core NL→SQL with retry context |
| Validator | [`ai/sql-validator.ts`](../src/modules/nl2sql/ai/sql-validator.ts) | SELECT-only, blocklists, EXPLAIN, LIMIT 100, inject workspace filter |
| Executor | [`ai/sql-executor.ts`](../src/modules/nl2sql/ai/sql-executor.ts) | Second keyword guard + require workspace UUID in SQL text |
| Conversation | [`conversation/conversation-store.ts`](../src/modules/nl2sql/conversation/conversation-store.ts) | Multi-turn follow-ups in Redis |
| Analyst / Proactive | [`ai/analyst-agent.ts`](../src/modules/nl2sql/ai/analyst-agent.ts), [`proactive-agent.ts`](../src/modules/nl2sql/ai/proactive-agent.ts) | Narrative insight + suggestions (optional cost) |
| Fallback | [`nl2sql.service.ts`](../src/modules/nl2sql/nl2sql.service.ts) | Deterministic regex→Drizzle when LLM path fails |

### 7.3 Safety rails (defense in depth)

1. **Input bounds** — 500-char query, rate limit, auth, quota.
2. **Guardian** — prompt-injection / PII / cross-tenant phrasing patterns before generation.
3. **Prompt constraints** — SELECT only, always filter workspace, LIMIT 100.
4. **SQLValidator** — keyword/pattern blocklists, SELECT/WITH start, EXPLAIN, force LIMIT, inject/check `workspace_id`.
5. **SQLExecutor** — keyword re-check; refuse if tenant UUID string absent.
6. **Read-only role + RLS** — [`ai/readonly-runner.ts`](../src/modules/nl2sql/ai/readonly-runner.ts) runs all NL2SQL SQL (and the EXPLAIN check) in a `READ ONLY` transaction with `statement_timeout`, as `finzera_nl2sql_ro` (`SET LOCAL ROLE`). That role can only SELECT `transactions`, `categories`, `accounts`, and RLS limits rows to `app.workspace_id`. Single statement only; `set_config`/`pg_*`/`dblink` blocked (and `set_config` EXECUTE revoked in migration `0004`).

Isolation is enforced by **Postgres** (role grants + RLS) on top of the application checks. Apply migration `0004` before deploying. See [CHANGES.md](./CHANGES.md).

### 7.4 Seed scripts

| Script | Purpose |
|---|---|
| [`scripts/seed-nl2sql-examples.ts`](../scripts/seed-nl2sql-examples.ts) | Global verified few-shot examples with embeddings |
| [`scripts/seed-schema-embeddings.ts`](../scripts/seed-schema-embeddings.ts) | Per-workspace schema embeddings for RAG |
| [`scripts/eval-nl2sql-templates.ts`](../scripts/eval-nl2sql-templates.ts) | Scores the template path on a fixed question set with the local model; run before and after prompt/model changes |

Required after migration `0003` (vectors truncated/reset).

### 7.5 LLM providers

| Provider | When | Models (defaults) |
|---|---|---|
| Ollama | `LLM_PROVIDER=ollama` | Chat `qwen2.5-coder:3b`; embed `nomic-embed-text` (768d) |
| Gemini | `LLM_PROVIDER=gemini` | Chat via `GOOGLE_AI_MODEL`; embed `gemini-embedding-001` (padded/truncated to 768) |

---

## 8. Background jobs

### 8.1 Email queue (wired)

| | |
|---|---|
| **Queue** | `email` (durable) |
| **Publisher** | [`src/queues/email-queue.ts`](../src/queues/email-queue.ts) from auth/workspace |
| **Types** | `password_reset`, `workspace_invitation`, `email_verification` |
| **Consumer** | [`src/queues/worker.ts`](../src/queues/worker.ts) — Nodemailer if SMTP set, else logs link |
| **Why** | Keep SMTP latency and retries off the HTTP path |

If RabbitMQ is down at publish time, the producer may log and drop (no durable in-memory fallback).

### 8.2 NL2SQL event bus (designed)

| Event queues (names ≈ types) | Intended consumer effects |
|---|---|
| `query.received`, `cache.hit/miss`, `sql.executed`, `error`, `fallback.triggered` | Insert `nl2sql_analytics` |
| `security.violation`, critical errors | Slack webhook |
| `feedback.received` | Analytics + correction examples |
| `cache.purge` | Purge Redis exact + semantic rows |

**Current wiring:** publishers/consumers require `setChannel()`; the API/worker bootstrap does **not** assert NL2SQL queues or inject a shared channel. Consequence: analytics/history/quota counting and async feedback learning may not persist until wired. **In-process** `purgeWorkspace` still deletes Redis/Postgres cache rows on ledger mutations.

---

## 9. End-to-end user journeys

### 9.1 Register → ready workspace

```mermaid
sequenceDiagram
  participant U as User
  participant API
  participant DB
  participant Q as RabbitMQ
  U->>API: POST /auth/register
  API->>DB: user + workspace + owner
  API->>DB: seed DEFAULT_CATEGORIES
  API->>Q: email_verification
  API-->>U: tokens with workspaceId
```

**Why:** One call creates identity, tenant, taxonomy, and session.

### 9.2 Invite member

1. Owner/admin `POST /workspaces/:id/invite` with existing user email.
2. Pending `workspace_members` row + invitation email.
3. Invitee `POST .../accept-invite` sets `joinedAt`.

**Why:** Team collaboration without a separate identity provider.

### 9.3 Create transaction → cache purge

1. `POST /transactions` validates account/category, inserts row, updates balance, audits.
2. Controller calls `NL2SQLCacheManager.purgeWorkspace`.
3. DB trigger also rotates sync hash so exact-cache keys miss.

**Why:** Ledger correctness + Ask answers never serve stale aggregates after writes.

### 9.4 CSV import

1. Client posts CSV (+ optional `categoryMappings`).
2. Idempotent skip if same content hash already imported.
3. Unmapped categories returned for a remap UI loop.
4. Successful imports purge NL2SQL caches.

**Why:** Fast onboarding from bank exports without Plaid.

### 9.5 Ask (NL2SQL)

1. `POST /nl2sql/query` with natural language.
2. Quota + rate limit → orchestrator caches → LLM SQL → validate → execute.
3. Return rows + explanation (+ optional suggestions).

**Why:** Product differentiator — meaning from the ledger in plain English.

### 9.6 Upgrade to Pro

1. Owner/admin `POST /billing/checkout` → Stripe URL.
2. User pays.
3. Webhook sets `workspaces.plan = pro` → higher daily Ask quota.

**Why:** Monetize and fund LLM cost.

---

## 10. Known implementation gaps

Documented so this file matches **reality**, not aspirational README/PRD text. Not a prioritized bug backlog.

| Area | Gap |
|---|---|
| NL2SQL events | Publisher/consumer channel not bootstrapped → analytics/history/quota inserts may not run |
| Auth middleware | Does not require `type === 'access'`; no live membership re-check |
| Workspace switch | JWT holds first membership only; no switch endpoint/header |
| Roles on ledger | Viewer can mutate transactions/categories/accounts/NL2SQL |
| Pending invites | `joinedAt` null still passes `findMember` |
| Logout / reset | No token revocation; reset tokens reusable until expiry |
| Billing | No Stripe downgrade path; `maxSeats` unused |
| Summaries | Soft-deleted transactions may still count |
| Balance updates | Not wrapped with insert in one DB transaction |
| Docs drift | README still cites Claude/Vertex; PRD partially stale vs billing/CI/health |
| Dead code | `workspaceEnforcer` unmounted; `strictLimiter` unused; some Redis helpers unused |

---

## Quick reference — endpoint index

| Method | Path |
|---|---|
| GET | `/health` |
| POST | `/api/v1/auth/register` |
| POST | `/api/v1/auth/login` |
| POST | `/api/v1/auth/refresh` |
| POST | `/api/v1/auth/forgot` |
| POST | `/api/v1/auth/reset` |
| POST | `/api/v1/auth/verify-email` |
| POST | `/api/v1/auth/resend-verification` |
| GET | `/api/v1/auth/me` |
| POST | `/api/v1/auth/logout` |
| GET/POST | `/api/v1/workspaces` |
| GET/PUT/DELETE | `/api/v1/workspaces/:id` |
| GET | `/api/v1/workspaces/:id/members` |
| POST | `/api/v1/workspaces/:id/invite` |
| POST | `/api/v1/workspaces/:id/accept-invite` |
| PUT/DELETE | `/api/v1/workspaces/:id/members/:userId` |
| CRUD | `/api/v1/transactions/categories[...]` |
| CRUD | `/api/v1/transactions/accounts[...]` |
| GET | `/api/v1/transactions/summary[...]` |
| POST | `/api/v1/transactions/import` |
| POST | `/api/v1/transactions/bulk` |
| CRUD | `/api/v1/transactions[...]` |
| POST | `/api/v1/nl2sql/query` |
| GET | `/api/v1/nl2sql/history` |
| POST | `/api/v1/nl2sql/feedback` |
| GET | `/api/v1/billing/plan` |
| POST | `/api/v1/billing/checkout` |
| POST | `/api/v1/billing/plan/manual` |
| POST | `/api/v1/billing/webhook` |

---

*Generated from the codebase for in-depth onboarding. Prefer this file for architecture and flows; prefer the PRD for product roadmap; prefer the README for setup commands.*
