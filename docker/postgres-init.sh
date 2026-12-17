#!/usr/bin/env bash
# Runs once when the PostgreSQL container first creates its data directory.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -v dbname=ucmaqs -f /bootstrap/bootstrap.sql
