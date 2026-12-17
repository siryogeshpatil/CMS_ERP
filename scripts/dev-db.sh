#!/usr/bin/env bash
# Creates the roles and database (needs a PostgreSQL superuser), then runs migrations.
# Usage: PGSUPER_URL=postgres://postgres@localhost:5432/postgres scripts/dev-db.sh [dbname]
set -euo pipefail
DB="${1:-ucmaqs}"
SUPER="${PGSUPER_URL:-postgres://postgres@localhost:5432/postgres}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
psql "$SUPER" -v dbname="$DB" -f "$HERE/packages/db/bootstrap.sql"
DATABASE_OWNER_URL="postgres://ucmaqs_owner:ucmaqs_owner_dev@${PGHOST_PORT:-localhost:5432}/$DB" \
  node "$HERE/packages/db/src/migrate.ts"
