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
    /tmp/m020_tab1.log \
    /tmp/m020_tab2.log \
    /tmp/m020_sync_lock_ready \
    /tmp/m020_sync_locker.log \
    /tmp/m020_sync_waiter.log \
    /tmp/m020_sub_lock_ready \
    /tmp/m020_sub_locker.log \
    /tmp/m020_sub_waiter.log \
    /tmp/m020_fin_1.log \
    /tmp/m020_fin_2.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 3.3.3.3 Migration 020 Concurrent Practice Session & DB-Clock Expiry Race Tests ==="

CM_ID="f3330000-0000-0000-0000-000000000001"
REV_ID="f3330000-0000-0000-0000-000000000002"
STU_RACE_ID="f3330000-0000-0000-0000-000000000003"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-020-race-cm', 'Race CM 020', NULL, 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-020-race-rev', 'Race Rev 020', NULL, 'active'),
  ('$STU_RACE_ID', 'student', 'local_pin', 'stu-020-race-pin', 'Race Student 020', 6, 'active')
ON CONFLICT (id) DO NOTHING;
"

SUBJ_ID=$(psql_cmd -tAc "
INSERT INTO public.subjects (exam_id, target_class, slug, name, display_order, is_active)
VALUES ('$EXAM_ID'::uuid, 6, 'race-math-020', 'Race Math 020', 290, true)
ON CONFLICT (exam_id, target_class, slug) DO UPDATE SET name = EXCLUDED.name
RETURNING id::text;
" | tail -n 1)

SEC_ID=$(psql_cmd -tAc "
INSERT INTO public.exam_sections (exam_id, target_class, subject_id, slug, name, display_order, is_active)
VALUES ('$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, 'race-math-020', 'Race Math 020', 1, true)
ON CONFLICT DO NOTHING
RETURNING id::text;
" | tail -n 1)
if [ -z "$SEC_ID" ]; then
  SEC_ID=$(psql_cmd -tAc "SELECT id::text FROM public.exam_sections WHERE exam_id = '$EXAM_ID'::uuid AND target_class = 6 AND subject_id = '$SUBJ_ID'::uuid LIMIT 1;" | tail -n 1)
fi

QV_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'RaceTopic', 'easy', 'Migration 020 Race Q1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'B', 3, 0,
  'Race Exp Q1', NULL, 2025
) qv;
" | tail -n 1)
Q_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV_ID'::uuid;" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null
AK_ID=$(psql_cmd -tAc "SELECT id::text FROM public.question_answer_keys WHERE question_version_id = '$QV_ID'::uuid AND is_current = true;" | tail -n 1)

# -----------------------------------------------------------------------------
# Scenario 1: Concurrent two-tab start/resume serializes cleanly to 1 session
# -----------------------------------------------------------------------------
SESS_TAB_1="a0200000-0000-0000-0000-000000000001"
SESS_TAB_2="a0200000-0000-0000-0000-000000000002"

psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT session_id::text FROM public.start_or_resume_practice_session_tx(
  '$STU_RACE_ID'::uuid, 'aissee', 6, '$SUBJ_ID'::uuid, 1, '$SESS_TAB_1'::uuid, 'tok-tab-1'
);
" > /tmp/m020_tab1.log 2>&1 &
PID_T1=$!

psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT session_id::text FROM public.start_or_resume_practice_session_tx(
  '$STU_RACE_ID'::uuid, 'aissee', 6, '$SUBJ_ID'::uuid, 1, '$SESS_TAB_2'::uuid, 'tok-tab-2'
);
" > /tmp/m020_tab2.log 2>&1 &
PID_T2=$!

wait "$PID_T1" "$PID_T2"
OUT_T1=$(tail -n 1 /tmp/m020_tab1.log | tr -d '[:space:]')
OUT_T2=$(tail -n 1 /tmp/m020_tab2.log | tr -d '[:space:]')

if [ -z "$OUT_T1" ] || [ "$OUT_T1" != "$OUT_T2" ]; then
  echo "Scenario 1 failed: concurrent start returned mismatched IDs ($OUT_T1 vs $OUT_T2)"
  cat /tmp/m020_tab1.log /tmp/m020_tab2.log
  exit 1
fi
ACTIVE_CNT=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.student_practice_sessions WHERE user_id = '$STU_RACE_ID'::uuid AND subject_id = '$SUBJ_ID'::uuid AND status = 'IN_PROGRESS';" | tail -n 1)
if [ "$ACTIVE_CNT" != "1" ]; then
  echo "Scenario 1 failed: expected exactly 1 IN_PROGRESS practice session, found $ACTIVE_CNT"
  exit 1
fi
echo "Scenario 1 PASSED: concurrent start/resume converged on single session $OUT_T1"

# -----------------------------------------------------------------------------
# Scenario 2: Post-lock clock_timestamp() rejects sync held across expiry (P0422)
# -----------------------------------------------------------------------------
# Force a known short expiry window (started_at = clock_timestamp() - 2m, expires_at = +1.5s)
psql_cmd -c "
ALTER TABLE public.student_practice_sessions DISABLE TRIGGER trg_sps_immutable;
UPDATE public.student_practice_sessions
SET started_at = clock_timestamp() - interval '2 minutes',
    expires_at = clock_timestamp() + interval '1.5 seconds'
WHERE id = '$OUT_T1'::uuid;
ALTER TABLE public.student_practice_sessions ENABLE TRIGGER trg_sps_immutable;
" >/dev/null

# Hold row lock FOR UPDATE for 3s (spanning across expires_at)
psql_cmd -c "
BEGIN;
SELECT id FROM public.student_practice_sessions WHERE id = '$OUT_T1'::uuid FOR UPDATE;
SELECT pg_sleep(0.1);
\\! touch /tmp/m020_sync_lock_ready
SELECT pg_sleep(2.5);
COMMIT;
" > /tmp/m020_sync_locker.log 2>&1 &
PID_SL=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/m020_sync_lock_ready ]; then break; fi
  sleep 0.05
done
[ -f /tmp/m020_sync_lock_ready ]

# Launch sync while expires_at has NOT yet elapsed (must wait on row lock and reject after lock acquired)
set +e
psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.sync_practice_session_responses_tx(
  '$OUT_T1'::uuid, '$STU_RACE_ID'::uuid,
  (SELECT active_session_token FROM public.student_practice_sessions WHERE id = '$OUT_T1'::uuid),
  0, jsonb_build_object('$Q_ID', 'B')
);
" > /tmp/m020_sync_waiter.log 2>&1 &
PID_SW=$!
set -e

wait "$PID_SL"
set +e
wait "$PID_SW"
SW_EXIT=$?
set -e

if [ "$SW_EXIT" -eq 0 ] || ! grep -qi "expired" /tmp/m020_sync_waiter.log; then
  echo "Scenario 2 failed: expected sync held across expiry to fail with expired error"
  cat /tmp/m020_sync_waiter.log
  exit 1
fi
SYNC_VER_AFTER=$(psql_cmd -tAc "SELECT last_sync_version FROM public.student_practice_sessions WHERE id = '$OUT_T1'::uuid;" | tail -n 1)
if [ "$SYNC_VER_AFTER" != "0" ]; then
  echo "Scenario 2 failed: expected last_sync_version=0 after rejected sync, got $SYNC_VER_AFTER"
  exit 1
fi
echo "Scenario 2 PASSED: post-lock clock_timestamp() rejected late sync after lock release"

# -----------------------------------------------------------------------------
# Scenario 3: Manual USER_SUBMITTED starting before expiry fails if lock held past expiry
# -----------------------------------------------------------------------------
SESS_SUB="a0200000-0000-0000-0000-000000000003"
psql_cmd -c "
INSERT INTO public.student_practice_sessions (
  id, user_id, exam_id, target_class, subject_id, status, question_count, duration_minutes,
  started_at, expires_at, active_session_token, question_order, question_option_orders,
  responses, last_sync_version, max_score
) VALUES (
  '$SESS_SUB'::uuid, '$STU_RACE_ID'::uuid, '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, 'IN_PROGRESS', 1, 10,
  clock_timestamp() - interval '2 minutes',
  clock_timestamp() + interval '1.5 seconds',
  'tok-sub-race',
  jsonb_build_array('$Q_ID'::uuid),
  jsonb_build_object('$Q_ID', '[\"A\",\"B\",\"C\",\"D\"]'::jsonb),
  jsonb_build_object('$Q_ID', 'B'),
  1, 3
);
INSERT INTO public.student_practice_session_items (session_id, question_id, question_version_id, position, max_marks)
VALUES ('$SESS_SUB'::uuid, '$Q_ID'::uuid, '$QV_ID'::uuid, 1, 3);
" >/dev/null

# Wait wait — first mark $OUT_T1 expired so unique partial index doesn't block $SESS_SUB insert!
echo "Re-ordering: finalize $OUT_T1 under TIME_EXPIRED first using concurrent Scenario 4!"

# Wait - Scenario 4 runs on $OUT_T1 BEFORE inserting $SESS_SUB because uq_sps_active_per_student_subject permits only 1 IN_PROGRESS per student+subject!
rm -f /tmp/m020_sub_lock_ready
psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT outcome FROM public.finalize_practice_session_evaluation_tx(
  '$OUT_T1'::uuid, '$STU_RACE_ID'::uuid, '', 'race-exp-key', 'race-exp-hash',
  'TIME_EXPIRED', '{}'::jsonb, 0, 0, 3, 0, 0, 0, 0, 1,
  jsonb_build_array(jsonb_build_object(
    'question_id', '$Q_ID'::uuid, 'answer_key_id', '$AK_ID'::uuid, 'answer_key_revision', 1,
    'selected_option', NULL, 'status', 'unanswered', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
  ))
);
" > /tmp/m020_fin_1.log 2>&1 &
PID_F1=$!

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT outcome FROM public.finalize_practice_session_evaluation_tx(
  '$OUT_T1'::uuid, '$STU_RACE_ID'::uuid, '', 'race-exp-key', 'race-exp-hash',
  'TIME_EXPIRED', '{}'::jsonb, 0, 0, 3, 0, 0, 0, 0, 1,
  jsonb_build_array(jsonb_build_object(
    'question_id', '$Q_ID'::uuid, 'answer_key_id', '$AK_ID'::uuid, 'answer_key_revision', 1,
    'selected_option', NULL, 'status', 'unanswered', 'is_correct', false, 'marks_awarded', 0, 'max_marks', 3
  ))
);
" > /tmp/m020_fin_2.log 2>&1 &
PID_F2=$!

wait "$PID_F1" "$PID_F2"
F_OUT1=$(grep -E 'EVALUATED|IDEMPOTENT_REPLAY' /tmp/m020_fin_1.log | tr -d '[:space:]')
F_OUT2=$(grep -E 'EVALUATED|IDEMPOTENT_REPLAY' /tmp/m020_fin_2.log | tr -d '[:space:]')
if [ -z "$F_OUT1" ] || [ -z "$F_OUT2" ] || [ "$F_OUT1" = "$F_OUT2" ]; then
  echo "Scenario 4 failed: expected one EVALUATED and one IDEMPOTENT_REPLAY, got ($F_OUT1, $F_OUT2)"
  cat /tmp/m020_fin_1.log /tmp/m020_fin_2.log
  exit 1
fi
echo "Scenario 4 PASSED: concurrent finalize produced ($F_OUT1, $F_OUT2)"

# Now run Scenario 3 safely on $SESS_SUB!
psql_cmd -c "
INSERT INTO public.student_practice_sessions (
  id, user_id, exam_id, target_class, subject_id, status, question_count, duration_minutes,
  started_at, expires_at, active_session_token, question_order, question_option_orders,
  responses, last_sync_version, max_score
) VALUES (
  '$SESS_SUB'::uuid, '$STU_RACE_ID'::uuid, '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, 'IN_PROGRESS', 1, 10,
  clock_timestamp() - interval '2 minutes',
  clock_timestamp() + interval '1.5 seconds',
  'tok-sub-race',
  jsonb_build_array('$Q_ID'::uuid),
  jsonb_build_object('$Q_ID', '[\"A\",\"B\",\"C\",\"D\"]'::jsonb),
  jsonb_build_object('$Q_ID', 'B'),
  1, 3
);
INSERT INTO public.student_practice_session_items (session_id, question_id, question_version_id, position, max_marks)
VALUES ('$SESS_SUB'::uuid, '$Q_ID'::uuid, '$QV_ID'::uuid, 1, 3);
" >/dev/null

psql_cmd -c "
BEGIN;
SELECT id FROM public.student_practice_sessions WHERE id = '$SESS_SUB'::uuid FOR UPDATE;
SELECT pg_sleep(0.1);
\\! touch /tmp/m020_sub_lock_ready
SELECT pg_sleep(2.5);
COMMIT;
" > /tmp/m020_sub_locker.log 2>&1 &
PID_UBL=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/m020_sub_lock_ready ]; then break; fi
  sleep 0.05
done
[ -f /tmp/m020_sub_lock_ready ]

set +e
psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT outcome FROM public.finalize_practice_session_evaluation_tx(
  '$SESS_SUB'::uuid, '$STU_RACE_ID'::uuid, 'tok-sub-race', 'race-man-key', 'race-man-hash',
  'USER_SUBMITTED', jsonb_build_object('$Q_ID', 'B'), 3, 3, 3, 100, 100, 1, 0, 0,
  jsonb_build_array(jsonb_build_object(
    'question_id', '$Q_ID'::uuid, 'answer_key_id', '$AK_ID'::uuid, 'answer_key_revision', 1,
    'selected_option', 'B', 'status', 'correct', 'is_correct', true, 'marks_awarded', 3, 'max_marks', 3
  ))
);
" > /tmp/m020_sub_waiter.log 2>&1 &
PID_UBW=$!
set -e

wait "$PID_UBL"
set +e
wait "$PID_UBW"
UBW_EXIT=$?
set -e

if [ "$UBW_EXIT" -eq 0 ] || ! grep -qi "Manual practice submission rejected at or after deadline" /tmp/m020_sub_waiter.log; then
  echo "Scenario 3 failed: expected USER_SUBMITTED held across expiry to fail with deadline error"
  cat /tmp/m020_sub_waiter.log
  exit 1
fi
SUB_STATUS=$(psql_cmd -tAc "SELECT status FROM public.student_practice_sessions WHERE id = '$SESS_SUB'::uuid;" | tail -n 1)
if [ "$SUB_STATUS" != "IN_PROGRESS" ]; then
  echo "Scenario 3 failed: expected IN_PROGRESS status after rejected manual submit, got $SUB_STATUS"
  exit 1
fi
echo "Scenario 3 PASSED: post-lock clock_timestamp() rejected late USER_SUBMITTED after lock release"
echo "All Migration 020 practice race tests PASSED."
