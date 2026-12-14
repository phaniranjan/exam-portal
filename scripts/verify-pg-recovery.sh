#!/usr/bin/env bash
set -euo pipefail

# Logical pg_dump / pg_restore recovery verification drill against a non-production Postgres instance.
# Verifies backup integrity, full schema + data restore, RLS policy count, trigger count,
# and active RLS enforcement on the restored database. Does NOT measure cloud managed PITR RPO/RTO.

PG_HOST="${PG_HOST:-${PGHOST:-127.0.0.1}}"
PG_USER="${PG_USER:-${PGUSER:-postgres}}"
SOURCE_DB="${PGDATABASE:-exam_portal_test}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --host)
      PG_HOST="$2"
      shift 2
      ;;
    --user)
      PG_USER="$2"
      shift 2
      ;;
    --database)
      SOURCE_DB="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

case "$SOURCE_DB" in
  *prod*|*production*)
    echo "Refusing to run logical restore drill against production database name: $SOURCE_DB" >&2
    exit 1
    ;;
esac

TARGET_DB="${SOURCE_DB}_restore_drill_$$"
WORK_DIR="$(mktemp -d)"
DUMP_FILE="$WORK_DIR/${SOURCE_DB}.dump"

cleanup() {
  psql -h "$PG_HOST" -U "$PG_USER" -d postgres -v ON_ERROR_STOP=0 \
    -c "DROP DATABASE IF EXISTS \"$TARGET_DB\";" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

collect_metrics() {
  local db="$1"
  psql -h "$PG_HOST" -U "$PG_USER" -d "$db" -t -A -v ON_ERROR_STOP=1 <<'SQL'
SELECT string_agg(metric_name || '=' || metric_val::text, '|' ORDER BY metric_name)
FROM (
  SELECT 'exams' AS metric_name, COUNT(*)::bigint AS metric_val FROM public.exams
  UNION ALL
  SELECT 'test_papers', COUNT(*)::bigint FROM public.test_papers
  UNION ALL
  SELECT 'questions', COUNT(*)::bigint FROM public.questions
  UNION ALL
  SELECT 'question_answer_keys', COUNT(*)::bigint FROM public.question_answer_keys
  UNION ALL
  SELECT 'user_attempts', COUNT(*)::bigint FROM public.user_attempts
  UNION ALL
  SELECT 'attempt_evaluations', COUNT(*)::bigint FROM public.attempt_evaluations
  UNION ALL
  SELECT 'rls_policies', COUNT(*)::bigint FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  SELECT 'public_triggers', COUNT(*)::bigint
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND NOT t.tgisinternal
) m;
SQL
}

START_EPOCH="$(date +%s)"
BEFORE_METRICS="$(collect_metrics "$SOURCE_DB")"

pg_dump -h "$PG_HOST" -U "$PG_USER" --format=custom --file="$DUMP_FILE" "$SOURCE_DB"
DUMP_BYTES="$(wc -c < "$DUMP_FILE")"
if [ "$DUMP_BYTES" -le 0 ]; then
  echo "Logical pg_dump produced empty dump file" >&2
  exit 1
fi

RESTORE_SQL="$WORK_DIR/${SOURCE_DB}_restore.sql"
pg_restore --no-owner -f "$RESTORE_SQL" "$DUMP_FILE"

SERVER_VERSION_NUM="$(psql -h "$PG_HOST" -U "$PG_USER" -d postgres -t -A -v ON_ERROR_STOP=1 -c "SHOW server_version_num;")"
if [ "${SERVER_VERSION_NUM:-0}" -lt 170000 ]; then
  grep -v '^SET transaction_timeout = ' "$RESTORE_SQL" > "${RESTORE_SQL}.filtered"
  mv "${RESTORE_SQL}.filtered" "$RESTORE_SQL"
fi

psql -h "$PG_HOST" -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$TARGET_DB\" TEMPLATE template0;"

psql -h "$PG_HOST" -U "$PG_USER" -d "$TARGET_DB" -v ON_ERROR_STOP=1 -f "$RESTORE_SQL" >/dev/null

AFTER_METRICS="$(collect_metrics "$TARGET_DB")"

if [ "$BEFORE_METRICS" != "$AFTER_METRICS" ]; then
  echo "Restore verification mismatch!" >&2
  echo "Before: $BEFORE_METRICS" >&2
  echo "After:  $AFTER_METRICS" >&2
  exit 1
fi

# Verify restored database enforces real multi-student RLS & immutability triggers
psql -h "$PG_HOST" -U "$PG_USER" -d "$TARGET_DB" -v ON_ERROR_STOP=1 \
  -f tests/db/test_phase5_3_rls_and_integrity.sql

END_EPOCH="$(date +%s)"
ELAPSED_SECONDS="$((END_EPOCH - START_EPOCH))"

echo "Phase 5.3 PG16 logical backup/restore verification passed in ${ELAPSED_SECONDS}s (${DUMP_BYTES} bytes)."
echo "Verified metrics: $AFTER_METRICS"
