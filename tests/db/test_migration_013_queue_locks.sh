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
  rm -f /tmp/q13_w1_claimed /tmp/q13_w1_job /tmp/q13_w2_job /tmp/q13_w1.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 3.0 Concurrent Worker SKIP LOCKED Queue Claim Test ==="

CM_ID="f1300000-0000-0000-0000-000000000001"
EXAM_ID="a0000000-0000-0000-0000-000000000001"
BATCH_ID="c1300000-0000-0000-0000-000000000099"
SHA_A=$(printf '1%.0s' {1..64})
SHA_B=$(printf '2%.0s' {1..64})

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
VALUES ('$CM_ID', 'staff', 'supabase_auth', 'sub-q13-cm', 'Queue CM 013', 'active')
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE service_role;
SELECT public.ingestion_create_batch_document_and_job_tx(
  '$CM_ID'::uuid, 'content_manager', '$BATCH_ID'::uuid, 'Queue Lock Batch', 2,
  '$EXAM_ID'::uuid, 6, 2017, 'en', NULL, 'q17.pdf', 'exam-source-pdfs', 'pdfs/q17.pdf',
  1024, '$SHA_A', 1, 'DIGITAL', 'NTA', NULL, true, 'Clear', 'UNIQUE', true
);
SELECT public.ingestion_create_batch_document_and_job_tx(
  '$CM_ID'::uuid, 'content_manager', '$BATCH_ID'::uuid, 'Queue Lock Batch', 2,
  '$EXAM_ID'::uuid, 6, 2018, 'en', NULL, 'q18.pdf', 'exam-source-pdfs', 'pdfs/q18.pdf',
  1024, '$SHA_B', 1, 'DIGITAL', 'NTA', NULL, true, 'Clear', 'UNIQUE', true
);
" >/dev/null

# Worker 1 claims first job inside an open transaction and holds it for 1.0s
psql_cmd <<SQL >/tmp/q13_w1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
\copy (SELECT (public.ingestion_claim_next_job_tx('worker-alpha', 300) -> 'job' ->> 'id')) TO '/tmp/q13_w1_job'
\! touch /tmp/q13_w1_claimed
SELECT pg_sleep(1.0);
COMMIT;
SQL
W1_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/q13_w1_claimed ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/q13_w1_claimed ]; then
  cat /tmp/q13_w1.log || true
  wait "$W1_PID" || true
  echo "Worker 1 failed to claim first job cleanly"
  exit 1
fi

# Worker 2 claims concurrently while Worker 1 transaction is still open -> SKIP LOCKED grabs second job immediately
W2_JOB=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT COALESCE(public.ingestion_claim_next_job_tx('worker-beta', 300) -> 'job' ->> 'id', '');
" | tail -n 1)

wait "$W1_PID"
W1_JOB=$(tr -d '[:space:]' </tmp/q13_w1_job)

if [ -z "$W1_JOB" ] || [ -z "$W2_JOB" ] || [ "$W1_JOB" = "$W2_JOB" ]; then
  echo "Expected distinct jobs claimed by SKIP LOCKED workers, got W1='$W1_JOB', W2='$W2_JOB'"
  exit 1
fi

echo "PASSED: SKIP LOCKED claimed distinct jobs ($W1_JOB and $W2_JOB) across concurrent workers."
