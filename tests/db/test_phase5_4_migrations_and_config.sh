#!/usr/bin/env bash
set -euo pipefail

PG_HOST="${PG_HOST:-${PGHOST:-127.0.0.1}}"
PG_USER="${PG_USER:-${PGUSER:-postgres}}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

DRILL_DB="exam_portal_phase54_mig_drill_$$"
WORK_DIR="$(mktemp -d)"

cleanup() {
  psql -h "$PG_HOST" -U "$PG_USER" -d postgres -v ON_ERROR_STOP=0 \
    -c "DROP DATABASE IF EXISTS \"$DRILL_DB\";" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "=== Phase 5.4 Controlled Migration Runner & Checksum Drift PG16 Verification ==="

# 1. Production safety refusal check
if bash scripts/apply-staging-migrations.sh --db-url "postgresql://postgres:x@prod.db.internal:5432/postgres" >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to refuse production DB URL" >&2
  exit 1
fi

# 2. Apply all numbered migrations from scratch against isolated blank DB
psql -h "$PG_HOST" -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$DRILL_DB\" TEMPLATE template0;"
psql -h "$PG_HOST" -U "$PG_USER" -d "$DRILL_DB" -v ON_ERROR_STOP=1 \
  -f tests/db/fixtures/000_supabase_auth_shim.sql >/dev/null

DRILL_URL="postgresql://${PG_USER}:${PGPASSWORD}@${PG_HOST}:5432/${DRILL_DB}"

OUT1="$(bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL")"
echo "$OUT1"
echo "$OUT1" | grep -q "skipped=0"

# 3. Re-running must be idempotent (applied=0)
OUT2="$(bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL")"
echo "$OUT2"
echo "$OUT2" | grep -q "applied=0"

# 4. Checksum drift on an already-applied migration must fail closed
cp -R supabase/migrations "$WORK_DIR/migrations"
printf '\n-- tampered\n' >> "$WORK_DIR/migrations/001_initial_schema.sql"
if bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --migrations-dir "$WORK_DIR/migrations" >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to fail on checksum drift" >&2
  exit 1
fi

echo "Phase 5.4 PG16 migration runner, idempotency, and checksum-drift guard verified."
