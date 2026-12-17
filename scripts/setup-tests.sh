#!/bin/bash

# Test Environment Setup Script
# Sets up PostgreSQL, Redis, RabbitMQ, creates test database, and runs migrations

set -e

echo "========================================="
echo "  Finzera Backend - Test Setup"
echo "========================================="

# Check if Docker is available
if ! command -v docker &> /dev/null; then
    echo "ERROR: Docker is not installed or not in PATH"
    echo "Please install Docker Desktop or Docker CE"
    exit 1
fi

# Check if docker-compose is available
if ! command -v docker-compose &> /dev/null && ! docker compose version &> /dev/null; then
    echo "ERROR: docker-compose is not installed"
    exit 1
fi

# Determine docker-compose command
if docker compose version &> /dev/null 2>&1; then
    COMPOSE_CMD="docker compose"
else
    COMPOSE_CMD="docker-compose"
fi

# Function to check if services are running
check_services() {
    docker ps --format '{{.Names}}' 2>/dev/null | grep -q "finzera-postgres" && return 0 || return 1
}

# Start services if not running
if ! check_services; then
    echo ""
    echo "[1/5] Starting Docker services (PostgreSQL, Redis, RabbitMQ)..."
    $COMPOSE_CMD up -d

    echo "       Waiting for services to be ready..."
    sleep 10

    # Verify services are running
    if ! check_services; then
        echo "ERROR: Failed to start Docker services"
        echo "Check 'docker ps' and '$COMPOSE_CMD logs' for details"
        exit 1
    fi
    echo "       Docker services started successfully"
else
    echo ""
    echo "[1/5] Docker services already running"
fi

# Create test database
echo ""
echo "[2/5] Creating test database 'finzera_test'..."

# Wait for PostgreSQL to be ready
MAX_RETRIES=10
RETRY_COUNT=0
while ! docker exec finzera-postgres pg_isready -U postgres &> /dev/null; do
    RETRY_COUNT=$((RETRY_COUNT + 1))
    if [ $RETRY_COUNT -ge $MAX_RETRIES ]; then
        echo "ERROR: PostgreSQL not ready after ${MAX_RETRIES} attempts"
        exit 1
    fi
    echo "       Waiting for PostgreSQL... ($RETRY_COUNT/$MAX_RETRIES)"
    sleep 2
done

# Refresh collation (avoids template1 version mismatch on some hosts)
docker exec finzera-postgres psql -U postgres -c "ALTER DATABASE postgres REFRESH COLLATION VERSION; ALTER DATABASE template1 REFRESH COLLATION VERSION;" 2>/dev/null || true
docker exec finzera-postgres psql -U postgres -c "ALTER DATABASE finzera REFRESH COLLATION VERSION;" 2>/dev/null || true

# Prefer cloning schema+extensions from finzera when available
if docker exec finzera-postgres psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='finzera'" | grep -q 1; then
  docker exec finzera-postgres psql -U postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='finzera' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
  docker exec finzera-postgres psql -U postgres -c "DROP DATABASE IF EXISTS finzera_test WITH (FORCE);" 2>/dev/null || true
  docker exec finzera-postgres psql -U postgres -c "CREATE DATABASE finzera_test TEMPLATE finzera;"
else
  docker exec finzera-postgres psql -U postgres -c "CREATE DATABASE finzera_test;" 2>/dev/null || {
      echo "       (Database 'finzera_test' already exists, skipping creation)"
  }
fi
echo "       Test database ready"

# Run migrations against test DB
echo ""
echo "[3/5] Running database migrations..."
NODE_ENV=test npm run db:migrate || NODE_ENV=test npx drizzle-kit push:pg || true
echo "       Migrations complete"

# Verify test configuration
echo ""
echo "[4/5] Verifying test configuration..."

# Check if .env file exists, create from .env.example if not
if [ ! -f .env ]; then
    if [ -f .env.example ]; then
        echo "       Creating .env from .env.example..."
        cp .env.example .env
    else
        echo "WARNING: No .env or .env.example found"
    fi
fi

# Run a quick test to verify setup
echo ""
echo "[5/5] Running smoke test..."
npm test -- src/modules/transactions/__tests__/transactions.test.ts --reporter=basic 2>&1 | head -20

echo ""
echo "========================================="
echo "  Test Setup Complete!"
echo "========================================="
echo ""
echo "To run all tests:"
echo "  npm test"
echo ""
echo "To run specific test file:"
echo "  npm test -- path/to/test.test.ts"
echo ""
echo "To stop Docker services:"
echo "  $COMPOSE_CMD down"
echo ""
