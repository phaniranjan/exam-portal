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
  rm -f /tmp/r022_s1_ready /tmp/r022_s1.log /tmp/r022_s2.log /tmp/r022_p1_ready /tmp/r022_p1.log /tmp/r022_p2.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 4.1.2 Concurrent Review, Approval & Promotion Lock Tests ==="

CM_ID="f2200000-0000-0000-0000-000000000001"
REV1_ID="f2200000-0000-0000-0000-000000000002"
REV2_ID="f2200000-0000-0000-0000-000000000003"
EXAM_ID="a0000000-0000-0000-0000-000000000001"
BATCH_ID="c2200000-0000-0000-0000-000000000099"
SHA_RACE=$(printf 'e%.0s' {1..64})

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

DRAFT_ID=$(psql_cmd -tAc "
DO \$\$
DECLARE
  v_res JSONB;
  v_job_id UUID;
BEGIN
  INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
  VALUES
    ('$CM_ID', 'staff', 'supabase_auth', 'sub-lock-022-cm', 'Lock CM 022', 'active'),
    ('$REV1_ID', 'staff', 'supabase_auth', 'sub-lock-022-rev1', 'Lock Rev1 022', 'active'),
    ('$REV2_ID', 'staff', 'supabase_auth', 'sub-lock-022-rev2', 'Lock Rev2 022', 'active')
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE service_role;
  v_res := public.ingestion_create_batch_document_and_job_tx(
    '$CM_ID'::uuid, 'content_manager', '$BATCH_ID'::uuid, 'Lock Race Batch 022', 1,
    '$EXAM_ID'::uuid, 6, 2024, 'en', NULL, 'race022.pdf', 'exam-source-pdfs', 'pdfs/race022.pdf',
    2048, '$SHA_RACE', 1, 'DIGITAL', 'NTA', NULL, true, 'Verified', 'UNIQUE', true
  );
  v_job_id := (v_res -> 'job' ->> 'id')::uuid;

  UPDATE public.ingestion_jobs
  SET status = 'PROCESSING',
      worker_id = 'lock-worker-022',
      lease_expires_at = clock_timestamp() + interval '5 minutes'
  WHERE id = v_job_id;

  PERFORM public.ingestion_complete_job_tx(
    v_job_id,
    'lock-worker-022',
    2,
    'DIGITAL',
    jsonb_build_array(
      jsonb_build_object(
        'sourcePage', 1, 'questionNumber', 1,
        'questionText', 'Concurrency test draft \$2+2\$',
        'options', jsonb_build_object('A', '3', 'B', '4', 'C', '5', 'D', '6'),
        'suggestedCorrectOption', 'B', 'confidenceScore', 0.96
      )
    ),
    jsonb_build_object('pageCount', 2)
  );
END \$\$;
SET LOCAL ROLE service_role;
SELECT eq.id::text
FROM public.extracted_questions eq
JOIN public.source_documents sd ON sd.id = eq.source_document_id
WHERE sd.batch_id = '$BATCH_ID'::uuid
LIMIT 1;
" | tail -n 1)

# --- Scenario 1: Concurrent approve by REV1 and REV2 -> exactly 1 approval ---
psql_cmd <<SQL >/tmp/r022_s1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_review_extracted_question_tx(
  '$REV1_ID'::uuid, 'reviewer', '$DRAFT_ID'::uuid, 'approve', NULL, 'REV1 concurrent approve'
);
\! touch /tmp/r022_s1_ready
SELECT pg_sleep(0.4);
COMMIT;
SQL
S1_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/r022_s1_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/r022_s1_ready ]; then
  cat /tmp/r022_s1.log || true
  wait "$S1_PID" || true
  echo "Session 1 failed to acquire approval lock"
  exit 1
fi

set +e
psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_review_extracted_question_tx(
  '$REV2_ID'::uuid, 'reviewer', '$DRAFT_ID'::uuid, 'approve', NULL, 'REV2 concurrent approve'
);
" >/tmp/r022_s2.log 2>&1
S2_EXIT=$?
set -e

wait "$S1_PID"

if [ "$S2_EXIT" -eq 0 ]; then
  echo "Expected concurrent second approval to fail once first approval committed"
  exit 1
fi

APPROVE_CNT=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.content_review_history WHERE extracted_question_id = '$DRAFT_ID'::uuid AND action = 'APPROVED';")
if [ "$APPROVE_CNT" != "1" ]; then
  echo "Expected exactly 1 APPROVED history row, got $APPROVE_CNT"
  exit 1
fi

# --- Scenario 2: Concurrent promote by REV1 and REV2 -> exactly 1 question_version created ---
psql_cmd <<SQL >/tmp/r022_p1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_promote_extracted_question_tx(
  '$REV1_ID'::uuid, 'reviewer', '$DRAFT_ID'::uuid, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid, 'Arithmetic', 'easy'
);
\! touch /tmp/r022_p1_ready
SELECT pg_sleep(0.4);
COMMIT;
SQL
P1_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/r022_p1_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/r022_p1_ready ]; then
  cat /tmp/r022_p1.log || true
  wait "$P1_PID" || true
  echo "Session 1 failed to acquire promotion lock"
  exit 1
fi

set +e
psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_promote_extracted_question_tx(
  '$REV2_ID'::uuid, 'reviewer', '$DRAFT_ID'::uuid, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid, 'Arithmetic', 'easy'
);
" >/tmp/r022_p2.log 2>&1
P2_EXIT=$?
set -e

wait "$P1_PID"

if [ "$P2_EXIT" -eq 0 ]; then
  echo "Expected concurrent second promotion to fail once first promotion committed"
  exit 1
fi

PROMOTE_CNT=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.content_review_history WHERE extracted_question_id = '$DRAFT_ID'::uuid AND action = 'PROMOTED';")
if [ "$PROMOTE_CNT" != "1" ]; then
  echo "Expected exactly 1 PROMOTED history row, got $PROMOTE_CNT"
  exit 1
fi

echo "PASSED: Concurrent approval and promotion locks serialized deterministically with single-execution guarantees."
