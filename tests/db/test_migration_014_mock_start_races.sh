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
  rm -f /tmp/mock_start_race_ready /tmp/mock_start_s1.log /tmp/mock_start_s2.log /tmp/mock_start_row1.txt /tmp/mock_start_row2.txt
}
trap cleanup EXIT
cleanup

echo "=== Phase 3.2.3 Concurrent Student Mock Start Race Tests ==="

CM_ID="f3230000-0000-0000-0000-000000000001"
REV_ID="f3230000-0000-0000-0000-000000000002"
STU_ID="f3230000-0000-0000-0000-000000000003"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-race-323-cm', 'Race CM 323', NULL, 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-race-323-rev', 'Race Rev 323', NULL, 'active'),
  ('$STU_ID', 'student', 'local_pin', 'stu-race-323-pin', 'Race Student 323', 6, 'active')
ON CONFLICT (id) DO NOTHING;
"

BP_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT id::text
FROM public.admin_upsert_mock_blueprint_tx(
  '$CM_ID'::uuid, 'content_manager', NULL, '$EXAM_ID'::uuid, 6,
  'Mock Start Race Blueprint 323', 'Concurrent two-tab start test', 'active',
  2, 3, 20, 6, 0, false, 'en', true, true, 0, false, false,
  jsonb_build_array(jsonb_build_object('sectionName', 'Mathematics', 'questionCount', 2)),
  '[]'::jsonb,
  '{\"easy\":2,\"medium\":0,\"difficult\":0}'::jsonb
);
" | tail -n 1)

QV1_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Numbers', 'easy', 'Concurrent mock start Q1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'A', 3, 0,
  'Explanation Q1', NULL, 2025
) qv;
" | tail -n 1)

QV2_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Algebra', 'easy', 'Concurrent mock start Q2',
  '{\"A\":\"5\",\"B\":\"6\",\"C\":\"7\",\"D\":\"8\"}'::jsonb, 'B', 3, 0,
  'Explanation Q2', NULL, 2025
) qv;
" | tail -n 1)

Q1_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV1_ID'::uuid;")
Q2_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV2_ID'::uuid;")

for QVID in "$QV1_ID" "$QV2_ID"; do
  psql_cmd -c "
  SET LOCAL ROLE service_role;
  SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
    '$QVID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
  );
  SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
    '$QVID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved for concurrent start test'
  );
  SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
    '$QVID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
  );
  " >/dev/null
done

MP_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT (res -> 'paper' ->> 'id')::text
FROM public.admin_create_generated_mock_tx(
  '$CM_ID'::uuid, 'content_manager', '$BP_ID'::uuid, 'AISSEE Concurrent Start Mock', 2026, 'seed-concurrent-start-323',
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
    ),
    jsonb_build_object(
      'question_id', '$Q2_ID'::uuid,
      'question_version_id', '$QV2_ID'::uuid,
      'question_number', 2,
      'section_id', '$SEC_ID'::uuid,
      'section_name', 'Mathematics',
      'subject_id', '$SUBJ_ID'::uuid,
      'topic_label', 'Algebra',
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
  '$CM_ID'::uuid, 'content_manager', '$MP_ID'::uuid, 'draft', 'submit_for_review', 'Submit for review'
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_ID'::uuid, 'in_review', 'approve', 'Approve mock'
);
SELECT id FROM public.admin_transition_generated_mock_lifecycle_tx(
  '$REV_ID'::uuid, 'reviewer', '$MP_ID'::uuid, 'approved', 'publish', 'Publish visible mock'
);
" >/dev/null

# Two concurrent sessions invoke start_or_resume_attempt_tx simultaneously
ATTEMPT_1="e3230000-0000-0000-0000-000000000001"
ATTEMPT_2="e3230000-0000-0000-0000-000000000002"

psql_cmd -tA <<SQL >/tmp/mock_start_s1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT attempt_id::text || '|' || resumed::text
FROM public.start_or_resume_attempt_tx('$STU_ID'::uuid, '$MP_ID', '$ATTEMPT_1'::uuid, 'tok-tab-1');
\! touch /tmp/mock_start_race_ready
SELECT pg_sleep(1.0);
COMMIT;
SQL
S1_PID=$!

for _ in $(seq 1 50); do
  if [ -f /tmp/mock_start_race_ready ]; then
    break
  fi
  sleep 0.1
done

if [ ! -f /tmp/mock_start_race_ready ]; then
  echo "Session 1 did not reach lock point in time"
  cat /tmp/mock_start_s1.log || true
  exit 1
fi

psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT attempt_id::text || '|' || resumed::text
FROM public.start_or_resume_attempt_tx('$STU_ID'::uuid, '$MP_ID', '$ATTEMPT_2'::uuid, 'tok-tab-2');
" >/tmp/mock_start_s2.log 2>&1 &
S2_PID=$!

wait "$S1_PID"
wait "$S2_PID"

S1_OUT=$(grep -E '\|false$|\|true$' /tmp/mock_start_s1.log | head -n 1)
S2_OUT=$(grep -E '\|false$|\|true$' /tmp/mock_start_s2.log | head -n 1)

S1_ID="${S1_OUT%|*}"
S1_RESUMED="${S1_OUT#*|}"
S2_ID="${S2_OUT%|*}"
S2_RESUMED="${S2_OUT#*|}"

if [ -z "$S1_ID" ] || [ "$S1_ID" != "$S2_ID" ]; then
  echo "Expected both concurrent tabs to receive identical attempt_id, got s1=$S1_OUT s2=$S2_OUT"
  exit 1
fi

if [ "$S1_RESUMED" != "false" ] || [ "$S2_RESUMED" != "true" ]; then
  echo "Expected first session resumed=false and second resumed=true, got s1=$S1_OUT s2=$S2_OUT"
  exit 1
fi

ATTEMPT_COUNT=$(psql_cmd -tAc "
SELECT COUNT(*) FROM public.user_attempts
WHERE user_id = '$STU_ID'::uuid AND paper_id = '$MP_ID'::uuid;
")

if [ "$ATTEMPT_COUNT" != "1" ]; then
  echo "Expected exactly 1 user_attempts row for concurrent start, got $ATTEMPT_COUNT"
  exit 1
fi

FROZEN_COUNT=$(psql_cmd -tAc "
SELECT CASE
  WHEN question_order IS NOT NULL
   AND jsonb_array_length(question_order) = 2
   AND question_option_orders ? '$Q1_ID'
   AND question_option_orders ? '$Q2_ID'
  THEN 1 ELSE 0
END
FROM public.user_attempts
WHERE id = '$S1_ID'::uuid;
")

if [ "$FROZEN_COUNT" != "1" ]; then
  echo "Expected frozen 2-question order and option orders on created mock attempt"
  exit 1
fi

echo "Concurrent mock start test passed cleanly: attempt_id=$S1_ID (1 row created, frozen order intact)"
