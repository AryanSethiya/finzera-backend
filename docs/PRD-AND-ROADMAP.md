# Finzera — Product Requirements Document & Roadmap

**Document type:** Backend-focused PRD + engineering roadmap  
**Repo:** `finzera-backend`  
**Product version:** `0.0.1`  
**Last updated:** 2026-07-14  
**Scope:** This document covers the backend platform inferred from the codebase and README. Frontend, mobile, and go-to-market appear only as out-of-scope notes.

---

## 1. Product overview

### Problem

Households and small groups accumulate raw bank and card transactions that are hard to interpret. Spreadsheets and basic ledgers answer “what happened,” but not “what does this mean?” or “what should I do next?” in natural language.

### Vision

Finzera is a **financial behavior intelligence platform**: an AI-powered spending analysis and insights engine that turns transaction data into actionable intelligence via:

- Natural-language questions answered with SQL-backed results (NL2SQL)
- Multi-tenant workspaces (family / workgroup isolation)
- Proactive insights and recommendations
- Semantic caching for fast repeated queries
- Event-driven async work (email, NL2SQL analytics events)

### What exists today (snapshot)

| Signal | Value |
|--------|--------|
| Version | `0.0.1` |
| Approximate size | ~72 TypeScript source files, ~10k LOC under `src/` |
| Largest module | NL2SQL (~4k LOC including AI pipeline) |
| Test suites | Auth, workspace, transactions (~64 `it` cases); **no** NL2SQL suite |
| CI | None (no `.github/` workflows) |
| Product docs before this file | README only |

### Tech stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js 20+, TypeScript 5.3 (strict) |
| HTTP | Express 4 |
| DB / ORM | PostgreSQL 15 + Drizzle ORM + **pgvector** (NL2SQL) |
| Cache | Redis (ioredis) |
| Queue | RabbitMQ (amqplib) |
| Auth | JWT (access + refresh), bcrypt |
| Validation | Zod |
| AI | LangChain, Anthropic Claude, Google Vertex / Gemini embeddings |
| Email | Nodemailer via RabbitMQ worker |
| Tests | Vitest + Supertest |
| Containers | Docker Compose (dev + prod) |

---

## 2. Goals and non-goals

### Goals (backend MVP)

1. Secure multi-tenant finance data API (users, workspaces, accounts, categories, transactions).
2. Conversational analytics: ask questions in plain language, get workspace-scoped answers and insights.
3. Reliable async side effects (password reset, invites, NL2SQL event pipeline).
4. Observability and safety rails suitable for an early production soft launch.

### Non-goals (current phase)

- Enforced billing / subscription checkout (plan enum exists; no payment processor).
- Bank aggregator sync (Plaid / similar) as a day-one dependency.
- Native mobile or frontend apps (consume the API later).
- Marketing site, SEO, or GTM playbooks.
- Bank-grade regulatory compliance claims (PCI depth, SOC2, etc.) before product-market fit.

---

## 3. Personas and jobs-to-be-done

| Persona | Primary jobs |
|---------|----------------|
| **Household member** | Track income/expenses; categorize spend; see summaries; ask “how much did I spend on food last month?” |
| **Workspace admin** | Create/manage workspace; invite members; set roles (`owner` / `admin` / `member` / `viewer`) |
| **Power user** | Conversational analytics, feedback on AI answers, iterative follow-up questions |
| **Engineer / operator** (internal) | Run infra locally/prod; seed embeddings/examples; monitor NL2SQL cost and failures |

---

## 4. Completion status — how much is done?

### Maturity summary

| Area | Approx. complete | Notes |
|------|------------------|--------|
| Foundation, auth, tenancy, finance CRUD | **~85–90%** | Tested E2E; production-hardening still needed |
| NL2SQL intelligence **core** (pipeline code) | **~70%** | Large built module; gated off by default |
| NL2SQL **productization** (flags, history, tests, trust) | **~40%** | Missing history API, tests, default-on story |
| Differentiation (behavior detection, scheduled insights, import) | **~10–20%** | Marketing stronger than shipped product surface |
| **Overall MVP backend** | **~55–60%** | Strong skeleton; not yet launch-ready |

### Functional requirements matrix

| Area | Status | Evidence / notes |
|------|--------|------------------|
| Auth — register, login, refresh, forgot/reset, me, logout | **Done** | `src/modules/auth/` + service/controller tests |
| Workspaces — CRUD, members, invite/accept, roles | **Done** | `src/modules/workspace/` + tests |
| Categories (incl. tree), accounts, transactions CRUD | **Done** | `src/modules/transactions/` + tests; default categories seeded on register |
| Summaries — general + by category | **Mostly done** | Routes exist (`/summary/general`, `/summary/categories`) but are registered **after** `GET /:id`, so Express may treat `summary` as an id |
| NL2SQL pipeline (classify → enrich → RAG → SQL → validate → execute → analyst/proactive agents) | **Built, gated** | `src/modules/nl2sql/ai/`; `ENABLE_NL2SQL` / `ENABLE_NL2SQL_AI` default **false** |
| NL2SQL HTTP API | **Partial** | Only `POST /query` and `POST /feedback` |
| Exact + semantic cache, Redis conversation | **Done** | `src/modules/nl2sql/cache/`, `conversation/` |
| Email queue (reset, invite) | **Done** | `src/queues/`; falls back to console log without SMTP |
| Query history API | **Missing** | README claims `GET .../nl2sql/history`; not in routes |
| Banking import / CSV / Plaid | **Missing** | Manual CRUD only |
| Billing / plan enforcement | **Schema only** | `plan`: `free` \| `pro` \| `enterprise` on workspaces; no Stripe/usage limits |
| Token blacklist on logout | **Missing** | Comment in `auth.service.ts`; logout is client-side for JWT |
| Email verification product flow | **Partial** | `isEmailVerified` flag; not a full verify/send/consume flow |
| Workspace enforcer middleware | **Unused** | `workspace-enforcer.ts` exists; **not** mounted in `app.ts` |
| CI/CD | **Missing** | No GitHub Actions (or other CI) |
| NL2SQL automated tests | **Missing** | No dedicated NL2SQL test suite |
| API docs accuracy | **Partial** | README drifts (paths, methods, history, health “service status”) |
| Prod Docker + pgvector | **Gap** | Dev uses `pgvector/pgvector:pg15`; prod compose uses `postgres:15-alpine` (NL2SQL migrations need vector) |
| Health check | **Shallow** | `{ status, timestamp }` only — no DB/Redis/RabbitMQ probes |
| Audit logging | **Partial** | Service + `audit_logs` table; feature flag `ENABLE_AUDIT_LOGGING` |
| Decorators / core events (README) | **Missing** | README lists `core/decorators/` and `core/events/` — directories do not exist |

### Implemented API surface (source of truth: code)

Base prefix: `/api/v1` (plus unauthenticated `GET /health`).

| Module | Endpoints |
|--------|-----------|
| Auth | `POST /auth/register`, `/login`, `/refresh`, `/forgot`, `/reset`; `GET /auth/me`; `POST /auth/logout` |
| Workspaces | `GET/POST /workspaces`; `GET/PUT/DELETE /workspaces/:id`; members list/invite/accept; member role update/remove |
| Transactions | Categories, accounts, transactions CRUD; `GET .../summary/general`, `.../summary/categories` |
| NL2SQL | `POST /nl2sql/query`, `POST /nl2sql/feedback` (both require auth + feature flag) |

---

## 5. Non-functional requirements

### Required / partially met

| Requirement | Status |
|-------------|--------|
| Workspace-scoped data access (`workspace_id`) | Met in repositories; enforcer middleware unused |
| Input validation (Zod) | Met per module |
| Auth rate limits + API rate limits | Met (`authLimiter`, `apiLimiter`) |
| Security headers (Helmet), CORS | Met; `CORS_ORIGIN` used in app but not documented in `.env.example` schema fully |
| Structured logging (Pino) | Met |
| Optional LangSmith / Slack / PagerDuty hooks | Env-ready |
| Dockerized local infra | Met (Postgres on host port **5433** in dev compose — easy to mismatch `.env.example` on 5432) |

### Gaps

- No CI gate on lint / typecheck / tests  
- Shallow `/health`  
- JWT logout without server-side revocation  
- Prod image missing pgvector while schema expects it  
- README is not a trustworthy API contract  

---

## 6. Architecture

```mermaid
flowchart LR
  Client --> Express
  Express --> Auth
  Express --> Workspaces
  Express --> Transactions
  Express --> NL2SQL
  Auth --> Postgres
  Workspaces --> Postgres
  Transactions --> Postgres
  NL2SQL --> Postgres
  NL2SQL --> Redis
  NL2SQL --> Claude
  Express --> RabbitMQ
  RabbitMQ --> Workers
```

### Module map

| Path | Responsibility |
|------|----------------|
| `src/modules/auth/` | JWT auth, password reset |
| `src/modules/workspace/` | Multi-tenancy, roles, invites |
| `src/modules/transactions/` | Categories, accounts, transactions, summaries |
| `src/modules/nl2sql/` | NL query orchestration, cache, conversation, AI agents |
| `src/queues/` | Email worker + NL2SQL event consumers/publishers |
| `src/core/` | Middleware (auth, rate limit, errors, request-id), audit |
| `src/db/` | Connection, migrate, Drizzle schemas |

### Data model highlights

- **Core:** `users`, `workspaces`, `workspace_members`, `audit_logs`
- **Finance:** `categories`, `accounts`, `transactions`
- **NL2SQL:** `schema_embeddings`, `nl2sql_examples`, `nl2sql_cached_queries`, `nl2sql_analytics`
- **Import scaffolding:** `workspace_sync_hashes` (present; not yet wired to an import product)

---

## 7. Roadmap — remaining work and what to build next

### Build next (recommended sequence)

1. **Phase 0 — Stabilize** (trust the API and ship baseline quality)  
2. **Phase 1 — Productize NL2SQL** (the differentiating feature is already largely coded)  
3. Then data intake → insights → monetization → hardening  

### Phase 0 — Stabilize (1–2 weeks)

- Align README with real routes (plural `/workspaces`, PATCH transactions, summary paths, remove nonexistent history/folders).
- Fix transaction route order: register `/summary/*` **before** `/:id`.
- Mount `workspaceEnforcer` where appropriate, or remove if superseded by repository filters — decide explicitly.
- Switch prod compose Postgres image to pgvector-compatible image.
- Expand `/health` to check Postgres, Redis, and RabbitMQ.
- Add GitHub Actions: lint, typecheck, test (with `scripts/setup-tests.sh` or service containers).
- Document `CORS_ORIGIN` and Docker port `5433` in env docs.

**Exit criteria:** green CI on main; README matches `app.ts` routes; summaries reachable; prod migrate works with vector extension.

### Phase 1 — Productize NL2SQL (2–4 weeks)

- Implement `GET /nl2sql/history` (and optionally conversation continuity endpoints) backed by analytics/cache tables or conversation store.
- Harden tenancy on generated SQL (workspace filter guarantees, deny non-SELECT / DDL, regression tests for probe intents).
- Add NL2SQL unit/integration tests (validator, orchestrator happy path + cache hit, feedback).
- Clarify feature-flag story for staging vs production (`ENABLE_NL2SQL`, `ENABLE_NL2SQL_AI`).
- Make seed scripts (`scripts/seed-schema-embeddings.ts`, `seed-nl2sql-examples.ts`) part of documented onboarding.

**Exit criteria:** NL2SQL can be enabled in staging with tests, history for clients, and documented ops path for embeddings/examples.

### Phase 2 — Data intake (3–5 weeks)

- CSV / statement import API (bulk create transactions).
- Wire `workspace_sync_hashes` for idempotent re-imports.
- Bulk transaction endpoints and validation/error reporting for partial failures.
- Optional later: Plaid (or similar) bank sync — treat as a sub-phase once CSV proves workflow.

**Exit criteria:** A workspace can go from empty → hundreds of transactions without manual single-row POST.

### Phase 3 — Insights product (3–4 weeks)

- Move beyond per-query `AnalystAgent` / `ProactiveAgent`: scheduled insight jobs on RabbitMQ.
- First-class endpoints or push channels for anomalies, recurring spend, budget drift.
- Weekly/monthly report emails using the existing email queue.

**Exit criteria:** Users receive at least one proactive insight without asking a question that day.

### Phase 4 — Monetization and soft launch (2–3 weeks)

- Enforce `free` / `pro` / `enterprise` (query quotas, seats, AI enabled).
- Integrate Stripe (or equivalent) for plan upgrades.
- Complete email verification flow tied to `isEmailVerified`.
- Soft-launch checklist: rate limits tuned, cost alerts (Slack/PagerDuty), backup/restore runbook.

**Exit criteria:** Paying path exists; free tier cannot unbounded-spend on Claude.

### Phase 5 — Hardening and scale (ongoing)

- Redis JWT blacklist (or short-lived access + rotating refresh) for logout.
- Richer audit coverage and admin queries.
- OpenAPI/Swagger generated from Zod/routes; retire README-as-contract.
- SLOs: p95 latency for CRUD and NL2SQL; cache hit rate dashboards.
- Performance work for large workspaces (indexes, pagination audits, query timeouts).

---

## 8. Success metrics

| Metric | Why it matters | Suggested early target |
|--------|----------------|------------------------|
| Time-to-first-insight | Value of NL2SQL + seed data | &lt; 5 minutes from register with sample/import data |
| NL2SQL feedback “helpful” rate | Answer quality | Track via `/feedback`; improve generation/RAG |
| Cache hit rate | Cost and latency | Rising trend after warm period |
| Invite acceptance rate | Multi-tenant product fit | Measure invite → accept funnel |
| API 5xx rate | Reliability | Near-zero on non-AI paths; AI failures classified |
| Test coverage on NL2SQL | Ship confidence | Cover validator + orchestrator critical paths |
| Cost per successful NL2SQL query | Unit economics | Dashboards via LangSmith / analytics table |

---

## 9. Risks and assumptions

| Risk / assumption | Impact | Mitigation |
|-------------------|--------|------------|
| README overstates APIs and folders | Clients build against wrong contract | Phase 0 docs + OpenAPI later |
| No frontend in this repo | “Done” backend ≠ usable product | Treat API consumers as separate track |
| AI cost and latency | Unbounded spend; poor UX | Flags, quotas, cache, Phase 4 limits |
| Tenancy bugs in dynamic SQL | Cross-workspace data leak | SQL validator + Phase 1 security tests |
| Prod without pgvector | NL2SQL break in “prod” compose | Fix image in Phase 0 |
| Sync/import table unused | Dead schema until Phase 2 | Explicitly wire or document as reserved |
| Compliance not designed in | Blockers for later bank sync | Revisit before Plaid/live balances |

---

## 10. Out of scope (for this document)

- Frontend UX, design system, mobile apps  
- Marketing site, pricing pages, SEO  
- Legal / privacy policy drafting (product still needs them before public launch)  
- Choosing a specific bank aggregator vendor beyond “optional after CSV”  

---

## Appendix A — Suggested epic backlog (next 90 days)

1. CI pipeline + health checks + README/API alignment  
2. Fix summary route ordering + workspace isolation review  
3. NL2SQL history + test suite + staging enablement  
4. CSV import MVP + sync hashes  
5. First scheduled insight job + email report  
6. Plan enforcement scaffolding (even before Stripe)  

---

## Appendix B — Source of truth for this PRD

- `README.md`, `package.json`, `src/app.ts`  
- `src/modules/{auth,workspace,transactions,nl2sql}/`  
- `src/db/schema/`, `drizzle/` migrations  
- `src/queues/`, `docker-compose.yml`, `docker-compose.prod.yml`  
- Module `__tests__/` under auth, workspace, transactions  
- Feature flags in `src/config/env.ts` (`ENABLE_NL2SQL`, `ENABLE_NL2SQL_AI`, `ENABLE_AUDIT_LOGGING`)  

This document should be updated when a phase exits or when product scope (e.g. Plaid-first) changes.
