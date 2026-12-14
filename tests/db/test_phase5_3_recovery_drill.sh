#!/usr/bin/env bash
set -euo pipefail

PG_HOST="${PG_HOST:-${PGHOST:-127.0.0.1}}"
PG_USER="${PG_USER:-${PGUSER:-postgres}}"
PG_DATABASE="${PGDATABASE:-exam_portal_test}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

bash scripts/verify-pg-recovery.sh --host "$PG_HOST" --user "$PG_USER" --database "$PG_DATABASE"
