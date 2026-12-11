#!/usr/bin/env bash
set -euo pipefail

PGHOST="${PGHOST:-127.0.0.1}"
PGUSER="${PGUSER:-postgres}"
PGDATABASE="${PGDATABASE:-exam_portal_test}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

psql_cmd() {
  psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 "$@"
}

cleanup() {
  rm -f /tmp/lock_sync_ready /tmp/lock_submit_ready /tmp/lock_start_ready
}
trap cleanup EXIT
cleanup

echo "=== 1. Sync row-lock expiry race test ==="
ATT_SYNC="e2000000-0000-0000-0000-000000000001"
USER_SYNC="77777777-7777-7777-7777-777777777781"
PAPER_ID="b0000000-0000-0000-0000-000000000001"
Q1_ID="d0000000-0000-0000-0000-000000000001"

psql_cmd -c "
INSERT INTO public.user_attempts (
  id, user_id, paper_id, status, started_at, expires_at, active_session_token,
  responses, palette_status, last_sync_version, score, max_score, is_submitted
) VALUES (
  '$ATT_SYNC',
  '$USER_SYNC',
  '$PAPER_ID',
  'IN_PROGRESS',
  clock_timestamp() - interval '24 minutes',
  clock_timestamp() + interval '2.0 seconds',
  'lock-sync-tok',
  '{}'::jsonb,
  '{}'::jsonb,
  0, 0, 12, false
);
"

# Session 1 locks row before expiry and holds it past expires_at (2.8s > 2.0s)
psql_cmd <<SQL >/dev/null 2>&1 &
BEGIN;
SELECT id FROM public.user_attempts WHERE id = '$ATT_SYNC' FOR UPDATE;
\! touch /tmp/lock_sync_ready
SELECT pg_sleep(2.8);
COMMIT;
SQL
LOCKER_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/lock_sync_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_sync_ready ]; then
  echo "Session 1 did not acquire row lock for sync race test"
  exit 1
fi

pre_sync_check=$(psql_cmd -tAc "SELECT (clock_timestamp() < expires_at)::text FROM public.user_attempts WHERE id = '$ATT_SYNC';")
if [ "$pre_sync_check" != "true" ]; then
  wait "$LOCKER_PID" || true
  echo "Expected sync invocation to begin strictly before expires_at, got: $pre_sync_check"
  exit 1
fi

set +e
sync_err=$(psql_cmd -c "
SELECT * FROM public.sync_attempt_responses_tx(
  '$ATT_SYNC'::uuid,
  '$USER_SYNC'::uuid,
  'lock-sync-tok',
  0,
  jsonb_build_object('$Q1_ID', 'A'),
  jsonb_build_object('$Q1_ID', 'answered')
);
" 2>&1)
sync_exit=$?
set -e

wait "$LOCKER_PID"
echo "$sync_err"

if [ "$sync_exit" -eq 0 ]; then
  echo "Expected sync waiting across expiry to be rejected"
  exit 1
fi
echo "$sync_err" | grep -q "Attempt deadline has expired"

sync_row_check=$(psql_cmd -tAc "
SELECT status || '|' || last_sync_version || '|' || responses::text
FROM public.user_attempts WHERE id = '$ATT_SYNC';
")
if [ "$sync_row_check" != "IN_PROGRESS|0|{}" ]; then
  echo "Expected attempt unchanged after rejected sync, got: $sync_row_check"
  exit 1
fi

echo "=== 2. Manual submit row-lock expiry race test ==="
ATT_SUB="e2000000-0000-0000-0000-000000000002"
USER_SUB="77777777-7777-7777-7777-777777777782"

psql_cmd -c "
INSERT INTO public.user_attempts (
  id, user_id, paper_id, status, started_at, expires_at, active_session_token,
  responses, palette_status, last_sync_version, score, max_score, is_submitted
) VALUES (
  '$ATT_SUB',
  '$USER_SUB',
  '$PAPER_ID',
  'IN_PROGRESS',
  clock_timestamp() - interval '24 minutes',
  clock_timestamp() + interval '2.0 seconds',
  'lock-submit-tok',
  jsonb_build_object('$Q1_ID', 'A'),
  jsonb_build_object('$Q1_ID', 'answered'),
  1, 0, 12, false
);
"

psql_cmd <<SQL >/dev/null 2>&1 &
BEGIN;
SELECT id FROM public.user_attempts WHERE id = '$ATT_SUB' FOR UPDATE;
\! touch /tmp/lock_submit_ready
SELECT pg_sleep(2.8);
COMMIT;
SQL
LOCKER_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/lock_submit_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_submit_ready ]; then
  echo "Session 1 did not acquire row lock for manual submit race test"
  exit 1
fi

pre_sub_check=$(psql_cmd -tAc "SELECT (clock_timestamp() < expires_at)::text FROM public.user_attempts WHERE id = '$ATT_SUB';")
if [ "$pre_sub_check" != "true" ]; then
  wait "$LOCKER_PID" || true
  echo "Expected manual submit invocation to begin strictly before expires_at, got: $pre_sub_check"
  exit 1
fi

set +e
sub_err=$(psql_cmd -c "
SELECT * FROM public.finalize_attempt_submission_and_evaluation_tx(
  '$ATT_SUB'::uuid,
  '$USER_SUB'::uuid,
  'lock-submit-tok',
  'idem-lock-sub-race',
  'hash-lock-sub-race',
  'USER_SUBMITTED',
  jsonb_build_object('$Q1_ID', 'A'),
  jsonb_build_object('$Q1_ID', 'answered'),
  3, 3, 12, 25, 100, 1, 0, 4,
  '[]'::jsonb,
  '[]'::jsonb
);
" 2>&1)
sub_exit=$?
set -e

wait "$LOCKER_PID"
echo "$sub_err"

if [ "$sub_exit" -eq 0 ]; then
  echo "Expected manual USER_SUBMITTED waiting across expiry to be rejected"
  exit 1
fi
echo "$sub_err" | grep -q "Manual submission rejected at or after authoritative database deadline"

sub_row_check=$(psql_cmd -tAc "
SELECT status || '|' || COALESCE(submitted_at::text, 'NULL') || '|' || COALESCE(submit_idempotency_key, 'NULL') || '|' || (SELECT COUNT(*) FROM public.attempt_evaluations WHERE attempt_id = '$ATT_SUB')
FROM public.user_attempts WHERE id = '$ATT_SUB';
")
if [ "$sub_row_check" != "IN_PROGRESS|NULL|NULL|0" ]; then
  echo "Expected attempt unchanged with 0 evaluations after rejected manual submit, got: $sub_row_check"
  exit 1
fi

echo "=== 3. Start advisory-lock post-lock clock sampling test ==="
ATT_START="e2000000-0000-0000-0000-000000000003"
USER_START="77777777-7777-7777-7777-777777777783"

psql_cmd <<SQL >/dev/null 2>&1 &
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('$USER_START:$PAPER_ID', 0));
\! touch /tmp/lock_start_ready
SELECT pg_sleep(1.5);
COMMIT;
SQL
LOCKER_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/lock_start_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_start_ready ]; then
  echo "Session 1 did not acquire advisory lock for start timestamp test"
  exit 1
fi

t_call=$(psql_cmd -tAc "SELECT clock_timestamp()::text;")

elapsed_check=$(psql_cmd -tAc "
WITH started AS (
  SELECT * FROM public.start_or_resume_attempt_tx(
    '$USER_START'::uuid,
    '$PAPER_ID',
    '$ATT_START'::uuid,
    'lock-start-tok'
  )
)
SELECT CASE
  WHEN s.started_at >= '$t_call'::timestamptz + interval '1.0 seconds'
   AND s.expires_at = s.started_at + make_interval(mins => s.duration_minutes)
  THEN 'OK'
  ELSE 'STALE_CLOCK:' || '$t_call' || '->' || s.started_at::text
END
FROM started s;
")

wait "$LOCKER_PID"
echo "Start clock check: $elapsed_check"
if [ "$elapsed_check" != "OK" ]; then
  echo "Expected started_at to be sampled after advisory lock release (~1.5s delay), got: $elapsed_check"
  exit 1
fi

echo "All migration 003 concurrent lock race tests passed!"
