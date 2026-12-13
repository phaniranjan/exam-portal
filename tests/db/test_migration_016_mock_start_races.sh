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
  rm -f \
    /tmp/m016_revoke_ready \
    /tmp/m016_revoke_admin.log \
    /tmp/m016_revoke_stu.log \
    /tmp/m016_exp_lock_ready \
    /tmp/m016_exp_locker.log \
    /tmp/m016_exp_start.log \
    /tmp/m016_exp_resume.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 3.2.3 Migration 016 Concurrent Publication Revocation & DB-Clock Expiry Race Tests ==="

CM_ID="f3250000-0000-0000-0000-000000000001"
REV_ID="f3250000-0000-0000-0000-000000000002"
STU_ID="f3250000-0000-0000-0000-000000000003"
ADMIN_ID="f3250000-0000-0000-0000-000000000004"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-016-race-cm', 'Race CM 016', NULL, 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-016-race-rev', 'Race Rev 016', NULL, 'active'),
  ('$ADMIN_ID', 'staff', 'supabase_auth', 'sub-016-race-admin', 'Race Admin 016', NULL, 'active'),
  ('$STU_ID', 'student', 'local_pin', 'stu-016-race-pin', 'Race Student 016', 6, 'active')
ON CONFLICT (id) DO NOTHING;
"

BP_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT id::text
FROM public.admin_upsert_mock_blueprint_tx(
  '$CM_ID'::uuid, 'content_manager', NULL, '$EXAM_ID'::uuid, 6,
  'Race Blueprint 016', 'Publication revocation & expiry lock tests', 'active',
  1, 3, 10, 3, 0, false, 'en', true, true, 0, false, false,
  jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 1)),
  '[]'::jsonb,
  '{\"easy\":1,\"medium\":0,\"difficult\":0}'::jsonb
);
" | tail -n 1)

QV_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Numbers', 'easy', 'Migration 016 Race Q1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'A', 3, 0,
  'Exp Q1', NULL, 2025
) qv;
" | tail -n 1)
Q_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV_ID'::uuid;")

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approve'
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null

# Helper creates a published visible mock for Scenario 1 (concurrent hide/unpublish vs start)
MP_REV=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT (res -> 'paper' ->> 'id')::text
FROM public.admin_create_generated_mock_tx(
  '$CM_ID'::uuid, 'content_manager', '$BP_ID'::uuid, 'AISSEE 016 Revoke Race Mock', 2026, 'seed-016-rev',
  jsonb_build_array(
    jsonb_build_object(
      'question_id', '$Q_ID'::uuid,
      'question_version_id', '$QV_ID'::uuid,
      'question_number', 1,
      'section_id', '$SEC_ID'::uuid,
      'section_name', 'Mathematics',
      'subject_id', '$SUBJ_ID'::uuid,
      'topic_label', 'Numbers',
      'difficulty', 'easy',
      'marks', 3,
      'negative_marks', 0
    )
  ),
  '{}'::UUID[],
  '{}'::jsonb
) AS res;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$CM_ID'::uuid, 'content_manager', '$MP_REV'::uuid, 'draft', 'submit_for_review', NULL
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_REV'::uuid, 'in_review', 'approve', NULL
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_REV'::uuid, 'approved', 'publish', NULL
);
" >/dev/null

# --- Scenario 1: Concurrent publication revocation (admin archive) blocks start_or_resume_attempt_tx ---
psql_cmd <<SQL >/tmp/m016_revoke_admin.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$ADMIN_ID'::uuid, 'admin', '$MP_REV'::uuid, 'published', 'archive', 'Revoked concurrently before commit'
);
\! touch /tmp/m016_revoke_ready
SELECT pg_sleep(1.0);
COMMIT;
SQL
ADMIN_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/m016_revoke_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/m016_revoke_ready ]; then
  cat /tmp/m016_revoke_admin.log || true
  exit 1
fi

set +e
psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT * FROM public.start_or_resume_attempt_tx(
  '$STU_ID'::uuid,
  '$MP_REV',
  'e3250000-0000-0000-0000-000000000010'::uuid,
  'tok-revoke-race'
);
" >/tmp/m016_revoke_stu.log 2>&1
STU_EXIT=$?
set -e

wait "$ADMIN_PID"

if [ "$STU_EXIT" -eq 0 ]; then
  echo "Expected start_or_resume_attempt_tx to reject after concurrent visibility revocation"
  cat /tmp/m016_revoke_stu.log
  exit 1
fi

REV_CNT=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.user_attempts WHERE paper_id = '$MP_REV'::uuid;")
if [ "$REV_CNT" != "0" ]; then
  echo "Expected 0 user_attempts after visibility revocation race, got $REV_CNT"
  exit 1
fi

# --- Scenario 2: Advisory-lock wait across expires_at enforces DB clock expiry on start & resume ---
MP_EXP=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT (res -> 'paper' ->> 'id')::text
FROM public.admin_create_generated_mock_tx(
  '$CM_ID'::uuid, 'content_manager', '$BP_ID'::uuid, 'AISSEE 016 Expiry Race Mock', 2026, 'seed-016-exp',
  jsonb_build_array(
    jsonb_build_object(
      'question_id', '$Q_ID'::uuid,
      'question_version_id', '$QV_ID'::uuid,
      'question_number', 1,
      'section_id', '$SEC_ID'::uuid,
      'section_name', 'Mathematics',
      'subject_id', '$SUBJ_ID'::uuid,
      'topic_label', 'Numbers',
      'difficulty', 'easy',
      'marks', 3,
      'negative_marks', 0
    )
  ),
  '{}'::UUID[],
  '{}'::jsonb
) AS res;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$CM_ID'::uuid, 'content_manager', '$MP_EXP'::uuid, 'draft', 'submit_for_review', NULL
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_EXP'::uuid, 'in_review', 'approve', NULL
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_EXP'::uuid, 'approved', 'publish', NULL
);
" >/dev/null

EXP_ATT_ID="e3250000-0000-0000-0000-000000000020"
psql_cmd -c "
INSERT INTO public.user_attempts (
  id, user_id, paper_id, status, started_at, expires_at, active_session_token,
  responses, palette_status, last_sync_version, score, max_score, is_submitted
) VALUES (
  '$EXP_ATT_ID'::uuid,
  '$STU_ID'::uuid,
  '$MP_EXP'::uuid,
  'IN_PROGRESS',
  clock_timestamp() - interval '9 minutes',
  clock_timestamp() + interval '1.2 seconds',
  'tok-exp-race',
  '{}'::jsonb,
  '{}'::jsonb,
  0, 0, 3, false
);
" >/dev/null

# Locker acquires the (user, paper) advisory lock BEFORE expires_at and holds past expiry (1.8s > 1.2s)
psql_cmd <<SQL >/tmp/m016_exp_locker.log 2>&1 &
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('$STU_ID' || ':' || '$MP_EXP', 0));
\! touch /tmp/m016_exp_lock_ready
SELECT pg_sleep(1.8);
COMMIT;
SQL
LOCKER_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/m016_exp_lock_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/m016_exp_lock_ready ]; then
  cat /tmp/m016_exp_locker.log || true
  exit 1
fi

PRE_CALL_OK=$(psql_cmd -tAc "
SELECT CASE WHEN clock_timestamp() < expires_at THEN 'BEFORE_EXPIRY' ELSE 'ALREADY_EXPIRED' END
FROM public.user_attempts WHERE id = '$EXP_ATT_ID'::uuid;
")
if [ "$PRE_CALL_OK" != "BEFORE_EXPIRY" ]; then
  echo "Expected waiting calls to begin strictly BEFORE expires_at, got $PRE_CALL_OK"
  exit 1
fi

set +e
psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT * FROM public.start_or_resume_attempt_tx(
  '$STU_ID'::uuid,
  '$MP_EXP',
  'e3250000-0000-0000-0000-000000000021'::uuid,
  'tok-exp-wait-1'
);
" >/tmp/m016_exp_start.log 2>&1 &
START_WAIT_PID=$!

psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT * FROM public.resume_existing_attempt_tx(
  '$STU_ID'::uuid,
  '$MP_EXP',
  '$EXP_ATT_ID'::uuid
);
" >/tmp/m016_exp_resume.log 2>&1 &
RESUME_WAIT_PID=$!

wait "$LOCKER_PID"
wait "$START_WAIT_PID"
START_WAIT_EXIT=$?
wait "$RESUME_WAIT_PID"
RESUME_WAIT_EXIT=$?
set -e

if [ "$START_WAIT_EXIT" -eq 0 ]; then
  echo "Expected start_or_resume_attempt_tx blocked across expiry to fail with P0422"
  cat /tmp/m016_exp_start.log
  exit 1
fi
if [ "$RESUME_WAIT_EXIT" -eq 0 ]; then
  echo "Expected resume_existing_attempt_tx blocked across expiry to fail with P0422"
  cat /tmp/m016_exp_resume.log
  exit 1
fi

grep -qi "expired" /tmp/m016_exp_start.log
grep -qi "expired" /tmp/m016_exp_resume.log

echo "PASSED: concurrent publication revocation rejected (0 rows) and post-lock DB clock expiry rejected both start and resume after lock release."
