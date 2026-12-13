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
  rm -f /tmp/mock_lock_retire_ready /tmp/mock_lock_supersede_ready /tmp/mock_lock_s1.log /tmp/mock_lock_s2.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 3.1 Concurrent Question Retirement & Key Supersession vs Mock Lifecycle Lock Tests ==="

CM_ID="f1400000-0000-0000-0000-000000000001"
REV_ID="f1400000-0000-0000-0000-000000000002"
ADMIN_ID="f1400000-0000-0000-0000-000000000003"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-lock-014-cm', 'Mock Lock CM 014', 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-lock-014-rev', 'Mock Lock Rev 014', 'active'),
  ('$ADMIN_ID', 'staff', 'supabase_auth', 'sub-lock-014-admin', 'Mock Lock Admin 014', 'active')
ON CONFLICT (id) DO NOTHING;
"

BP_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT id::text
FROM public.admin_upsert_mock_blueprint_tx(
  '$CM_ID'::uuid, 'content_manager', NULL, '$EXAM_ID'::uuid, 6,
  'Mock Lock Race Blueprint 014', 'Concurrency lock race verification', 'active',
  1, 3, 15, 3, 0, false, 'en', true, true, 0, false, false,
  jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 1)),
  '[]'::jsonb,
  '{\"easy\":1,\"medium\":0,\"difficult\":0}'::jsonb
);
" | tail -n 1)

# --- Scenario 1: Concurrent question retirement vs mock publication ('publish') ---
QV1_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Numbers', 'easy', 'Concurrent retirement race mock Q1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'A', 3, 0,
  'Explanation A', NULL, 2025
) qv;
" | tail -n 1)

Q1_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV1_ID'::uuid;")

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved mock Q1'
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null

MP1_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT (res -> 'paper' ->> 'id')::text
FROM public.admin_create_generated_mock_tx(
  '$CM_ID'::uuid, 'content_manager', '$BP_ID'::uuid, 'AISSEE Retire Race Mock', 2026, 'seed-lock-retire',
  jsonb_build_array(
    jsonb_build_object(
      'question_id', '$Q1_ID'::uuid,
      'question_version_id', '$QV1_ID'::uuid,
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
  '$CM_ID'::uuid, 'content_manager', '$MP1_ID'::uuid, 'draft', 'submit_for_review', 'Ready for review'
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP1_ID'::uuid, 'in_review', 'approve', 'Approved before retire race'
);
" >/dev/null

# Session 1 retires QV1 inside a transaction holding the version/key locks before COMMIT
psql_cmd <<SQL >/tmp/mock_lock_s1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'published', 'retire', '$ADMIN_ID'::uuid, 'admin', 'Retiring question mid-publish'
);
\! touch /tmp/mock_lock_retire_ready
SELECT pg_sleep(1.2);
COMMIT;
SQL
S1_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/mock_lock_retire_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/mock_lock_retire_ready ]; then
  cat /tmp/mock_lock_s1.log || true
  wait "$S1_PID" || true
  echo "Session 1 did not acquire retire lock in time"
  exit 1
fi

set +e
pub_err=$(psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP1_ID'::uuid, 'approved', 'publish', NULL
);
" 2>&1)
pub_exit=$?
set -e

wait "$S1_PID"

if [ "$pub_exit" -eq 0 ]; then
  echo "Expected mock publish to serialize behind concurrent retire lock and reject retired question"
  exit 1
fi
echo "$pub_err" | grep -q "not published and mock-eligible"

post_state_1=$(psql_cmd -tAc "SELECT lifecycle_status || '|' || is_published::text FROM public.test_papers WHERE id = '$MP1_ID'::uuid;")
if [ "$post_state_1" != "approved|false" ]; then
  echo "Expected MP1 ($MP1_ID) to stay approved|false after rejected concurrent publish, got $post_state_1"
  exit 1
fi

pub_audit_cnt=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.admin_audit_logs WHERE target_id = '$MP1_ID' AND action = 'GENERATED_MOCK_LIFECYCLE_PUBLISH';")
if [ "$pub_audit_cnt" != "0" ]; then
  echo "Expected 0 publish audit log entries after rejected concurrent mock publish, got $pub_audit_cnt"
  exit 1
fi

# --- Scenario 2: Concurrent answer-key supersession (v2 publish) vs mock approval ('approve') ---
Q2V1_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Fractions', 'easy', 'Concurrent key supersession race v1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'B', 3, 0,
  'Explanation B', NULL, 2025
) qv;
" | tail -n 1)

Q2_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$Q2V1_ID'::uuid;")

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V1_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V1_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved Q2 v1'
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V1_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null

MP2_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT (res -> 'paper' ->> 'id')::text
FROM public.admin_create_generated_mock_tx(
  '$CM_ID'::uuid, 'content_manager', '$BP_ID'::uuid, 'AISSEE Key Supersede Race Mock', 2026, 'seed-lock-supersede',
  jsonb_build_array(
    jsonb_build_object(
      'question_id', '$Q2_ID'::uuid,
      'question_version_id', '$Q2V1_ID'::uuid,
      'question_number', 1,
      'section_id', '$SEC_ID'::uuid,
      'section_name', 'Mathematics',
      'subject_id', '$SUBJ_ID'::uuid,
      'topic_label', 'Fractions',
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
  '$CM_ID'::uuid, 'content_manager', '$MP2_ID'::uuid, 'draft', 'submit_for_review', 'Ready for approve race'
);
" >/dev/null

Q2V2_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_version_tx(
  '$CM_ID'::uuid, 'content_manager', '$Q2_ID'::uuid, '$Q2V1_ID'::uuid, 1,
  '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Fractions', 'easy', 'Concurrent key supersession race v2',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"5\"}'::jsonb, 'C', 3, 0,
  'Explanation C', NULL, 2025
) qv;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V2_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V2_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved Q2 v2'
);
" >/dev/null

# Session 1 publishes Q2 v2 (which marks v1 answer key is_current = false) and holds locks before COMMIT
psql_cmd <<SQL >/tmp/mock_lock_s2.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V2_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
\! touch /tmp/mock_lock_supersede_ready
SELECT pg_sleep(1.2);
COMMIT;
SQL
S2_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/mock_lock_supersede_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/mock_lock_supersede_ready ]; then
  cat /tmp/mock_lock_s2.log || true
  wait "$S2_PID" || true
  echo "Session 1 did not acquire key supersession lock in time"
  exit 1
fi

set +e
app_err=$(psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP2_ID'::uuid, 'in_review', 'approve', 'Attempt concurrent approve'
);
" 2>&1)
app_exit=$?
set -e

wait "$S2_PID"

if [ "$app_exit" -eq 0 ]; then
  echo "Expected mock approve to serialize behind concurrent v2 publish and reject superseded v1 key"
  exit 1
fi
echo "$app_err" | grep -q "lacks an active approved current answer key"

post_state_2=$(psql_cmd -tAc "SELECT lifecycle_status || '|' || is_published::text FROM public.test_papers WHERE id = '$MP2_ID'::uuid;")
if [ "$post_state_2" != "in_review|false" ]; then
  echo "Expected MP2 ($MP2_ID) to stay in_review|false after rejected concurrent approve, got $post_state_2"
  exit 1
fi

app_audit_cnt=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.admin_audit_logs WHERE target_id = '$MP2_ID' AND action = 'GENERATED_MOCK_LIFECYCLE_APPROVE';")
if [ "$app_audit_cnt" != "0" ]; then
  echo "Expected 0 approve audit log entries after rejected concurrent mock approve, got $app_audit_cnt"
  exit 1
fi

echo "PASSED: concurrent question retirement vs mock publish and answer-key supersession vs mock approve serialized and rejected stale mocks."
