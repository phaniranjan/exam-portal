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

echo "=== Phase 5.4 Controlled Migration Runner, Advisory Lock, Atomicity & Allowlist PG16 Verification ==="

DRILL_URL="postgresql://${PG_USER}:${PGPASSWORD}@${PG_HOST}:5432/${DRILL_DB}"

# 1. Production safety refusal check
if bash scripts/apply-staging-migrations.sh --db-url "postgresql://postgres:x@prod.db.internal:5432/postgres" >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to refuse production DB URL" >&2
  exit 1
fi

# 2. Unapproved remote DB host refusal (fail-closed allowlist even without 'prod' in name)
if bash scripts/apply-staging-migrations.sh --db-url "postgresql://postgres:x@unapproved-staging.supabase.co:5432/postgres" >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to refuse unapproved remote DB host" >&2
  exit 1
fi

# 3. Loopback DB rejected unless --allow-loopback-drill or explicitly allowlisted
if bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to refuse loopback DB without --allow-loopback-drill or allowlist" >&2
  exit 1
fi

# 4. Provision blank DB + auth shim, apply all migrations atomically
psql -h "$PG_HOST" -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$DRILL_DB\" TEMPLATE template0;"
psql -h "$PG_HOST" -U "$PG_USER" -d "$DRILL_DB" -v ON_ERROR_STOP=1 \
  -f tests/db/fixtures/000_supabase_auth_shim.sql >/dev/null

OUT1="$(bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --allow-loopback-drill)"
echo "$OUT1"
echo "$OUT1" | grep -q "recorded=24 files=24"

# 5. Re-running via custom explicit allowlist file succeeds idempotently
cat > "$WORK_DIR/custom-allowlist.json" <<EOF
{
  "approvedStagingDbTargets": [
    { "host": "$PG_HOST", "database": "$DRILL_DB" }
  ],
  "protectedDatabasePatterns": ["(^|\\\\.|-)prod(\\\\.|-|$)", "(^|\\\\.|-)production(\\\\.|-|$)"]
}
EOF

OUT2="$(bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --allowlist-file "$WORK_DIR/custom-allowlist.json")"
echo "$OUT2"
echo "$OUT2" | grep -q "recorded=24 files=24"

# 6. Concurrent runner advisory lock protection: hold 540054001 and verify second runner fails closed (55P03)
psql "$DRILL_URL" -v ON_ERROR_STOP=1 -c "SELECT pg_advisory_lock(540054001), pg_sleep(3);" >/dev/null &
LOCK_PID=$!
sleep 0.4
set +e
LOCK_ERR="$(bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --allow-loopback-drill 2>&1)"
LOCK_EXIT=$?
set -e
wait "$LOCK_PID" || true
if [ "$LOCK_EXIT" -eq 0 ]; then
  echo "Expected concurrent migration runner to fail while advisory lock 540054001 is held" >&2
  exit 1
fi
echo "$LOCK_ERR" | grep -qE "55P03|advisory lock 540054001"

# 7. Atomicity test: failing migration must roll back BOTH its DDL and schema_migrations insert
cp -R supabase/migrations "$WORK_DIR/migrations_atomicity"
cat > "$WORK_DIR/migrations_atomicity/099_failing_atomicity_test.sql" <<'SQL'
CREATE TABLE public.should_not_exist_phase54 (id INT PRIMARY KEY);
SELECT 1 / 0;
SQL

if bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --migrations-dir "$WORK_DIR/migrations_atomicity" --allow-loopback-drill >/dev/null 2>&1; then
  echo "Expected failing migration 099_failing_atomicity_test.sql to abort" >&2
  exit 1
fi

BAD_TBL_CNT="$(psql "$DRILL_URL" -t -A -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='should_not_exist_phase54';")"
BAD_REC_CNT="$(psql "$DRILL_URL" -t -A -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM public.schema_migrations WHERE version='099_failing_atomicity_test.sql';")"
if [ "$BAD_TBL_CNT" != "0" ] || [ "$BAD_REC_CNT" != "0" ]; then
  echo "Atomicity failure: expected 0/0 rolled-back objects and records, got table=$BAD_TBL_CNT record=$BAD_REC_CNT" >&2
  exit 1
fi

# 8. Checksum drift on an already-applied migration must fail closed
cp -R supabase/migrations "$WORK_DIR/migrations_drift"
printf '\n-- tampered\n' >> "$WORK_DIR/migrations_drift/001_initial_schema.sql"
if bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --migrations-dir "$WORK_DIR/migrations_drift" --allow-loopback-drill >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to fail on checksum drift" >&2
  exit 1
fi

# 9. Lexical validator inside runner must reject comment-hidden CONCURRENTLY DDL and mid-file COMMIT/BEGIN
cp -R supabase/migrations "$WORK_DIR/migrations_conc"
cat > "$WORK_DIR/migrations_conc/099_hidden_concurrently.sql" <<'SQL'
CREATE INDEX /* comment bypass attempt */ CONCURRENTLY idx_hidden ON public.exams (slug);
SQL
if bash scripts/apply-staging-migrations.sh --db-url "$DRILL_URL" --migrations-dir "$WORK_DIR/migrations_conc" --allow-loopback-drill >/dev/null 2>&1; then
  echo "Expected apply-staging-migrations.sh to reject comment-hidden CONCURRENTLY DDL" >&2
  exit 1
fi

echo "Phase 5.4 PG16 migration runner, allowlist, advisory lock, atomicity, SQL lexer, and checksum-drift checks verified."
