# Finzera Backend

**Financial behavior intelligence platform** — AI-powered spending analysis and insights engine.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.3-blue)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-green)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-Private-red)]()

---

## Overview

Finzera is a backend platform that transforms raw financial transaction data into actionable intelligence. It combines natural language querying (NL2SQL) with behavioral pattern detection to deliver personalized financial insights.

### Key Features

- **Natural Language to SQL** — Ask questions in plain English, get SQL-backed answers powered by Claude AI
- **Spending Behavior Analysis** — Detect patterns, categorize habits, identify anomalies
- **Multi-Tenant Architecture** — Secure family/workgroup workspaces with strict data isolation
- **AI-Powered Insights** — Proactive financial recommendations via LangChain agents
- **Semantic Caching** — Sub-second response times for repeated queries
- **Event-Driven Processing** — Async email notifications, report generation via RabbitMQ

---

## Tech Stack

| Category | Technology |
|----------|------------|
| **Runtime** | Node.js 20+, TypeScript 5.3 (strict mode) |
| **Framework** | Express.js |
| **Database** | PostgreSQL 15+ with Drizzle ORM |
| **Caching** | Redis (ioredis) |
| **Message Queue** | RabbitMQ (amqplib) |
| **AI/LLM** | LangChain, Anthropic Claude, Google Vertex AI |
| **Auth** | JWT (access + refresh tokens), bcrypt |
| **Validation** | Zod |
| **Testing** | Vitest |

---

## Architecture

For the full system architecture, every API flow, NL2SQL pipeline, and “why this exists” rationale, see **[docs/ARCHITECTURE-AND-API-FLOWS.md](docs/ARCHITECTURE-AND-API-FLOWS.md)**.

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│   Client    │────▶│  Express.js  │────▶│  Controller │
└─────────────┘     └──────────────┘     └─────────────┘
                                                │
                                                ▼
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│  PostgreSQL │◀────│  Repository  │◀────│   Service   │
└─────────────┘     └──────────────┘     └─────────────┘
       │                                       │
       │                                       ▼
       │                              ┌─────────────┐
       │                              │   RabbitMQ  │
       │                              └─────────────┘
       │                                       │
       ▼                                       ▼
┌─────────────┐                        ┌─────────────┐
│   Redis     │                        │   Worker    │
│  (Cache)    │                        │  (Queue)    │
└─────────────┘                        └─────────────┘
```

### Layer Responsibilities

| Layer | Responsibility |
|-------|----------------|
| **Routes** | HTTP method, path, middleware chain |
| **Controllers** | Request/response handling, status codes |
| **Services** | Business logic, orchestration |
| **Repositories** | Data access, workspace filtering |
| **Queues** | Async jobs (emails, NL2SQL processing) |

---

## Project Structure

```
src/
├── app.ts                    # Express app setup
├── server.ts                 # HTTP server entry point
├── config/                   # Environment, constants
├── core/                     # Cross-cutting concerns
│   ├── middleware/           # Auth, error handler, rate limiter
│   ├── decorators/           # Audit logging, caching
│   └── events/               # Event definitions
├── db/
│   ├── schema/               # Drizzle ORM table definitions
│   ├── connection.ts         # Database connection pool
│   └── migrate.ts            # Migration runner
├── modules/                  # Feature modules
│   ├── auth/                 # JWT authentication
│   ├── workspace/            # Multi-tenancy
│   ├── transactions/         # Financial transactions
│   └── nl2sql/               # Natural language querying
├── queues/                   # RabbitMQ consumers/producers
└── utils/                    # Shared utilities (logger, cache)
```

---

## Quick Start

### Prerequisites

- **Node.js 20 LTS** (recommended; bcrypt native builds can fail on Node 24+)
- Docker & Docker Compose (recommended) OR
- PostgreSQL 15+ with **pgvector**, Redis, RabbitMQ installed locally

### Setup with Docker (Recommended)

```bash
# Clone and install
git clone <repository-url>
cd finzera-backend
npm install

# Start infrastructure (PostgreSQL on host :5433, Redis :6379, RabbitMQ :5672)
docker compose up -d

# Wait for services
sleep 10

# Configure environment
cp .env.example .env
# Set JWT_SECRET (>= 32 chars). Leave optional AI/SMTP keys blank or commented.

# Run migrations (or: npm run db:push)
npm run db:migrate

# Start development server
npm run dev
```

Server runs on `http://localhost:3000`. Health: `GET /health` (Postgres, Redis, RabbitMQ).

---

## API Endpoints

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/auth/register` | Register new user |
| `POST` | `/api/v1/auth/login` | Login (returns access + refresh tokens) |
| `POST` | `/api/v1/auth/refresh` | Refresh access token |
| `POST` | `/api/v1/auth/forgot` | Request password reset email |
| `POST` | `/api/v1/auth/reset` | Reset password with token |
| `GET`  | `/api/v1/auth/me` | Get current user profile |
| `POST` | `/api/v1/auth/logout` | Invalidate refresh token |

### Workspaces

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET`  | `/api/v1/workspaces` | List workspaces for current user |
| `POST` | `/api/v1/workspaces` | Create new workspace |
| `GET`  | `/api/v1/workspaces/:id` | Get workspace details |
| `PUT`  | `/api/v1/workspaces/:id` | Update workspace |
| `DELETE` | `/api/v1/workspaces/:id` | Delete workspace |
| `POST` | `/api/v1/workspaces/:id/invite` | Invite user to workspace |
| `POST` | `/api/v1/workspaces/:id/accept-invite` | Accept invite |

### Transactions

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET`  | `/api/v1/transactions` | List transactions (filtered by workspace) |
| `POST` | `/api/v1/transactions` | Create transaction |
| `PATCH` | `/api/v1/transactions/:id` | Update transaction |
| `DELETE` | `/api/v1/transactions/:id` | Delete transaction |
| `GET`  | `/api/v1/transactions/summary` | Spending summary (`startDate` / `endDate`) |
| `GET`  | `/api/v1/transactions/summary/categories` | Category breakdown |
| `POST` | `/api/v1/transactions/import` | CSV import (`{ csv, accountId? }`) |
| `POST` | `/api/v1/transactions/bulk` | Bulk create (up to 500 rows) |
| `GET/POST/...` | `/api/v1/transactions/categories` | Category CRUD (+ `/tree`) |
| `GET/POST/...` | `/api/v1/transactions/accounts` | Account CRUD |

### NL2SQL (Natural Language Queries)

Requires `ENABLE_NL2SQL=true` and a Gemini API key for soft launch.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/nl2sql/query` | Ask a question in natural language |
| `GET`  | `/api/v1/nl2sql/history` | Recent NL2SQL queries for the workspace |
| `POST` | `/api/v1/nl2sql/feedback` | Provide feedback on generated SQL |

### Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Status of API + Postgres, Redis, RabbitMQ |

---

## NL2SQL Feature

The NL2SQL module converts natural language questions into SQL queries:

```
User: "What were my top 5 expenses last month?"
→ AI generates and executes SQL
→ Returns formatted answer with data
```

### How It Works

1. **Intent Classification** — Determines query type and required tables
2. **Schema Retrieval** — Fetches relevant table structures
3. **Example Retrieval** — Finds similar past queries (RAG)
4. **SQL Generation** — Gemini generates SQL with chain-of-thought
5. **Validation** — Syntax check, safety validation
6. **Execution** — Run query, cache results
7. **Response** — Natural language answer with data

### Configuration (soft launch = Gemini free tier)

```env
ENABLE_NL2SQL=true
ENABLE_NL2SQL_AI=true
GEMINI_API_KEY=...   # from Google AI Studio
```

Then seed embeddings/examples so RAG works:

```bash
# Requires GEMINI_API_KEY for real embeddings (hash fallback works without it)
npx tsx scripts/seed-schema-embeddings.ts
npx tsx scripts/seed-nl2sql-examples.ts
```

| Flag | Local / soft launch |
|------|---------------------|
| `ENABLE_NL2SQL` | `true` to expose query/history/feedback |
| `ENABLE_NL2SQL_AI` | `true` when using Gemini for generation |
| `GEMINI_API_KEY` | Google AI Studio free-tier key |

---

## Security

- **JWT Authentication** — 7-day access tokens, 30-day refresh tokens
- **Password Hashing** — bcrypt with cost factor 12
- **Multi-Tenancy** — Every query filtered by `workspace_id`
- **Input Validation** — Zod schemas on all endpoints
- **Rate Limiting** — 100 requests per 15 minutes per IP
- **Security Headers** — Helmet.js middleware

---

## Testing

```bash
# Ensure Docker services are up, then create/migrate test DB once:
# docker compose exec postgres psql -U postgres -c "CREATE DATABASE finzera_test TEMPLATE finzera;"
# (or: npm run test:setup)

# Run all tests
npm run test

# Matrix suites only (whitebox + blackbox side by side)
npx vitest run src/**/*.matrix.test.ts

# Watch mode
npm run test:watch

# With coverage
npm run test:coverage
```

### Test Architecture

| Style | What it proves | Location |
|-------|----------------|----------|
| **Whitebox** | Schemas, services, parsers, validators (internals) | `describe('Whitebox')` in `*.matrix.test.ts` + unit files |
| **Blackbox** | HTTP status + response contract only | `describe('Blackbox')` in `*.matrix.test.ts` |

Matrix files (one per feature):

- `src/modules/auth/__tests__/auth.matrix.test.ts`
- `src/modules/workspace/__tests__/workspace.matrix.test.ts`
- `src/modules/transactions/__tests__/transactions.matrix.test.ts`
- `src/modules/nl2sql/__tests__/nl2sql.matrix.test.ts`
- `src/core/__tests__/health.matrix.test.ts`

Also: integration suites under `__tests__/` (legacy E2E), SQL validator + CSV parser unit tests. Tests use `TEST_DATABASE_URL` / `finzera_test` when `NODE_ENV=test`.

---

## Available Scripts

```bash
npm run dev           # Hot reload with tsx
npm run build         # Compile to dist/
npm run start         # Production server
npm run lint          # ESLint
npm run typecheck     # TypeScript check
npm run db:generate   # Create migration
npm run db:migrate    # Run migrations
npm run db:push       # Push schema (dev only)
npm run db:studio     # Drizzle Studio GUI
npm run queue:dev     # Start queue worker
npm run dev:all       # Start all services
```

---

## Environment Variables

See `.env.example` for full list. Key variables:

```env
# Database (Compose publishes Postgres on 5433)
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/finzera?sslmode=disable

# Redis / RabbitMQ
REDIS_URL=redis://localhost:6379
RABBITMQ_URL=amqp://guest:guest@localhost:5672

# JWT (>= 32 chars)
JWT_SECRET=your-secret-key-at-least-32-characters

# Soft-launch NL2SQL (optional)
GEMINI_API_KEY=
CORS_ORIGIN=*
```

---

## Performance

- **Semantic Caching** — 900s TTL for similar queries
- **Connection Pooling** — PostgreSQL via `postgres` driver
- **Batch Operations** — Drizzle `.with()` for joins
- **Indexed Foreign Keys** — All `workspace_id` columns indexed

---

## Docker

### Development

```bash
docker-compose up -d
```

### Production

```bash
docker-compose -f docker-compose.prod.yml up -d --build
```

---

## License

Private — All rights reserved
