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
  rm -f /tmp/lock_publish_stale_ready /tmp/lock_publish_activate_ready /tmp/lock_pub_s1.log
}
trap cleanup EXIT
cleanup

echo "=== Phase 2.9 Concurrent Version Transition vs Historical Paper Publication Lock Tests ==="

CM_ID="f1200000-0000-0000-0000-000000000001"
REV_ID="f1200000-0000-0000-0000-000000000002"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-lock-012-cm', 'Lock CM 012', 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-lock-012-rev', 'Lock Rev 012', 'active')
ON CONFLICT (id) DO NOTHING;
"

# --- Scenario 1: Concurrent v2 publish leaves v1 key stale -> blocked publish must re-check & reject ---
QV1_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Geometry', 'medium', 'Concurrent stale-key race v1',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'A', 3, 0,
  'Explanation A', NULL, 2019
) qv;
" | tail -n 1)

QUESTION_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV1_ID'::uuid;")

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved lock v1'
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV1_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null

QV2_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_version_tx(
  '$CM_ID'::uuid, 'content_manager', '$QUESTION_ID'::uuid, '$QV1_ID'::uuid, 1,
  '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Geometry', 'medium', 'Concurrent stale-key race v2',
  '{\"A\":\"1\",\"B\":\"5\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'B', 3, 0,
  'Explanation B', NULL, 2019
) qv;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV2_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV2_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved lock v2'
);
" >/dev/null

PAPER_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT p.id::text
FROM public.admin_create_historical_paper_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6,
  'AISSEE 2019 Lock Race Paper', 2019, 'Annual', 'Set Lock', 'en',
  'NTA Archive', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
) p;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT public.admin_link_question_to_historical_paper_tx(
  '$CM_ID'::uuid, 'content_manager', '$PAPER_ID'::uuid, '$QUESTION_ID'::uuid, 1
);
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved paper for lock race'
);
" >/dev/null

# Session 1 updates v2 to published WITHOUT activating k2 (leaving k1 stale) and holds lock before COMMIT
psql_cmd <<SQL >/tmp/lock_pub_s1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
UPDATE public.question_versions
SET lifecycle_status = 'published', published_by = '$REV_ID'::uuid, published_at = clock_timestamp()
WHERE id = '$QV2_ID'::uuid;
\! touch /tmp/lock_publish_stale_ready
SELECT pg_sleep(1.2);
COMMIT;
SQL
S1_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/lock_publish_stale_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_publish_stale_ready ]; then
  cat /tmp/lock_pub_s1.log || true
  wait "$S1_PID" || true
  echo "Session 1 did not acquire question_versions lock in time"
  exit 1
fi

set +e
pub_err=$(psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" 2>&1)
pub_exit=$?
set -e

wait "$S1_PID"

if [ "$pub_exit" -eq 0 ]; then
  echo "Expected paper publication to serialize behind v2 lock and reject stale k1"
  exit 1
fi
echo "$pub_err" | grep -q "lacks an active current answer key"

post_state=$(psql_cmd -tAc "SELECT lifecycle_status || '|' || is_published::text FROM public.test_papers WHERE id = '$PAPER_ID'::uuid;")
if [ "$post_state" != "approved|false" ]; then
  echo "Expected paper $PAPER_ID to stay approved|false after rejected publish, got $post_state"
  exit 1
fi

pub_audit_cnt=$(psql_cmd -tAc "SELECT COUNT(*) FROM public.admin_audit_logs WHERE target_id = '$PAPER_ID' AND action = 'HISTORICAL_PAPER_LIFECYCLE_PUBLISH';")
if [ "$pub_audit_cnt" != "0" ]; then
  echo "Expected 0 publish audit log entries after rejected concurrent publish, got $pub_audit_cnt"
  exit 1
fi

# --- Scenario 2: Concurrent question publish activates exact key -> paper publish waits and succeeds ---
Q2V_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Algebra', 'easy', 'Concurrent activation race q2',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'C', 3, 0,
  'Explanation C', NULL, 2018
) qv;
" | tail -n 1)

Q2_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$Q2V_ID'::uuid;")

PAPER2_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT p.id::text
FROM public.admin_create_historical_paper_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6,
  'AISSEE 2018 Lock Race Paper', 2018, 'Annual', 'Set Lock', 'en',
  'NTA Archive', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
) p;
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved lock q2'
);
" >/dev/null

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT public.admin_link_question_to_historical_paper_tx(
  '$CM_ID'::uuid, 'content_manager', '$PAPER2_ID'::uuid, '$Q2_ID'::uuid, 1
);
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER2_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER2_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved paper2 for lock race'
);
" >/dev/null

psql_cmd <<SQL >/tmp/lock_pub_s1.log 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$Q2V_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
\! touch /tmp/lock_publish_activate_ready
SELECT pg_sleep(1.0);
COMMIT;
SQL
S2_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/lock_publish_activate_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_publish_activate_ready ]; then
  cat /tmp/lock_pub_s1.log || true
  wait "$S2_PID" || true
  echo "Session 1 did not acquire activation lock in time"
  exit 1
fi

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_historical_paper_lifecycle_tx(
  '$PAPER2_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
" >/dev/null

wait "$S2_PID"

post_state_2=$(psql_cmd -tAc "SELECT lifecycle_status || '|' || is_published::text FROM public.test_papers WHERE id = '$PAPER2_ID'::uuid;")
if [ "$post_state_2" != "published|true" ]; then
  echo "Expected paper $PAPER2_ID to wait for key activation and publish cleanly, got $post_state_2"
  exit 1
fi

echo "PASSED: both concurrent stale-key rejection and concurrent key-activation serialization tests passed."
