#!/bin/sh
# ============================================================================
# entrypoint.sh — API container entrypoint
# ============================================================================
# Role (first argument, default "api"):
#   api    1. wait for PostgreSQL  2. run Prisma migrations  3. start the API
#   worker 1. wait for PostgreSQL  2. generate Prisma Client  3. start the
#          assistant worker (node dist/worker.js). Migrations are owned by the
#          api role so two containers never race on them. See docs/worker.md.
# ============================================================================

set -e

ROLE="${1:-api}"
case "$ROLE" in
    api|worker) ;;
    *)
        echo "[entrypoint] FATAL: unknown role '$ROLE' (expected api or worker)" >&2
        exit 64
        ;;
esac

# ---------------------------------------------------------------------------
# Wait for PostgreSQL (optional, best-effort)
# ---------------------------------------------------------------------------
if [ -n "$DATABASE_URL" ]; then
    # Extract host from DATABASE_URL
    # Expected format: postgresql://user:pass@host:port/db?...
    DB_HOST=$(echo "$DATABASE_URL" | sed -n 's/.*@\([^:/]*\).*/\1/p')
    DB_PORT=$(echo "$DATABASE_URL" | sed -n 's/.*@[^:]*:\([0-9]*\).*/\1/p')
    DB_PORT="${DB_PORT:-5432}"

    echo "[entrypoint] Waiting for PostgreSQL at ${DB_HOST}:${DB_PORT}..."

    # Wait up to 30 seconds for PostgreSQL to accept connections
    for i in $(seq 1 30); do
        if nc -z "$DB_HOST" "$DB_PORT" 2>/dev/null; then
            echo "[entrypoint] PostgreSQL is ready."
            break
        fi
        if [ "$i" -eq 30 ]; then
            echo "[entrypoint] WARNING: PostgreSQL did not become ready in time. Continuing anyway..."
        else
            sleep 1
        fi
    done
else
    echo "[entrypoint] DATABASE_URL not set — skipping PostgreSQL wait."
fi

# ---------------------------------------------------------------------------
# Worker role: no migrations (the api container applies them), just start.
# ---------------------------------------------------------------------------
if [ "$ROLE" = "worker" ]; then
    echo "[entrypoint] Generating Prisma Client..."
    cd /app/packages/db
    npx prisma generate
    echo "[entrypoint] Starting assistant worker..."
    cd /app/apps/api
    exec node dist/worker.js
fi

# ---------------------------------------------------------------------------
# Apply versioned migrations (prisma migrate deploy)
# ---------------------------------------------------------------------------
# Migration history lives in packages/db/prisma/migrations/. `migrate deploy`
# applies pending migrations in order and NEVER resets data (safe for prod).
#
# Adoption of an existing db-push DB: a DB created with the old `db push` has
# tables but no `_prisma_migrations` history, so `migrate deploy` aborts with
# P3005 ("database schema is not empty"). We detect that one-time case and
# baseline it (mark 0_init as already applied), then deploy continues normally.
# A real migration error still aborts the boot (regla #5: nunca silenciar fallas).
echo "[entrypoint] Running database migrations (prisma migrate deploy)..."
cd /app/packages/db

if ! npx prisma migrate deploy 2>/tmp/migrate_err.log; then
    if grep -q "P3005" /tmp/migrate_err.log; then
        echo "[entrypoint] Existing non-empty DB detected — baselining migration history (0_init)..."
        npx prisma migrate resolve --applied 0_init
        echo "[entrypoint] Re-running prisma migrate deploy after baseline..."
        npx prisma migrate deploy
    elif grep -q "P3018\|P3009" /tmp/migrate_err.log; then
        echo "[entrypoint] Detected partially failed initial migration (0_init) on an existing DB — repairing migration history..."
        npx prisma migrate resolve --rolled-back 0_init
        npx prisma migrate resolve --applied 0_init
        echo "[entrypoint] Re-running prisma migrate deploy after repairing migration history..."
        npx prisma migrate deploy
    else
        echo "[entrypoint] FATAL: migration failed:" >&2
        cat /tmp/migrate_err.log >&2
        exit 1
    fi
fi

echo "[entrypoint] Generating Prisma Client..."
npx prisma generate

# ---------------------------------------------------------------------------
# Start the API server
# ---------------------------------------------------------------------------
echo "[entrypoint] Starting API server..."
cd /app/apps/api
exec node dist/index.js
