# Soft-launch runbook

## Prerequisites

- Docker Compose up (Postgres+pgvector :5433, Redis, RabbitMQ)
- Node 20 LTS
- `GEMINI_API_KEY` from Google AI Studio (free tier) if NL2SQL is enabled
- Optional Stripe keys for paid upgrades

## Feature flags

```env
ENABLE_NL2SQL=true
ENABLE_NL2SQL_AI=true
GEMINI_API_KEY=...
FREE_NL2SQL_PER_DAY=20
PRO_NL2SQL_PER_DAY=500
```

## Seed NL2SQL RAG

```bash
npx tsx scripts/seed-schema-embeddings.ts
npx tsx scripts/seed-nl2sql-examples.ts
```

## Quotas

| Plan | NL2SQL / UTC day | Notes |
|------|------------------|--------|
| free | `FREE_NL2SQL_PER_DAY` (default 20) | Soft-launch default |
| pro | `PRO_NL2SQL_PER_DAY` (default 500) | Via Stripe or manual (non-prod) |
| enterprise | unlimited | Manual only |

Exceeded quota → HTTP `429` `QUOTA_EXCEEDED`.

## Billing

- `GET /api/v1/billing/plan`
- `POST /api/v1/billing/checkout` `{ "workspaceId": "..." }` → Stripe Checkout URL
- `POST /api/v1/billing/webhook` (Stripe signature; raw body)
- `POST /api/v1/billing/plan/manual` — **dev only** when Stripe not configured in production

```env
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
STRIPE_PRICE_PRO=
BILLING_SUCCESS_URL=http://localhost:3000/billing/success
BILLING_CANCEL_URL=http://localhost:3000/billing/cancel
```

## Email verification

- Sent on register (`EMAIL_VERIFICATION` queue)
- `POST /api/v1/auth/verify-email` `{ "token": "..." }`
- `POST /api/v1/auth/resend-verification` (auth required)

Without SMTP, worker logs the verify URL to console.

## Alerts

Set optional hooks for NL2SQL failures:

```env
SLACK_WEBHOOK_URL=
PAGERDUTY_ROUTING_KEY=
```

## Categories

Default taxonomy is in `src/modules/transactions/transactions.constants.ts`.

Re-seed missing categories for existing workspaces:

```bash
npx tsx scripts/seed-default-categories.ts
```

## Health

`GET /health` → Postgres, Redis, RabbitMQ. Expect `200` / `status: ok` before opening traffic.

## Backup / restore (minimal)

```bash
# Backup
docker compose exec -T postgres pg_dump -U postgres finzera > backup.sql

# Restore
docker compose exec -T postgres psql -U postgres -c "DROP DATABASE IF EXISTS finzera WITH (FORCE);"
docker compose exec -T postgres psql -U postgres -c "CREATE DATABASE finzera;"
docker compose exec -T postgres psql -U postgres finzera < backup.sql
```

## Smoke checklist

1. `curl /health` → ok  
2. Register → verify email (console link)  
3. CSV import → list transactions  
4. Enable NL2SQL → one query succeeds; burn free quota → 429  
5. Checkout or manual plan → pro  
6. Worker running: `npm run queue:dev`
