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
  rm -f /tmp/lock_publish_retire_ready
}
trap cleanup EXIT
cleanup

echo "=== Phase 2.9 Concurrent Version Retirement vs Historical Paper Publication Test ==="

CM_ID="f1200000-0000-0000-0000-000000000001"
REV_ID="f1200000-0000-0000-0000-000000000002"
ADMIN_ID="f1200000-0000-0000-0000-000000000003"
EXAM_ID="a0000000-0000-0000-0000-000000000001"

SUBJ_ID=$(psql_cmd -tAc "SELECT id FROM public.subjects WHERE exam_id = '$EXAM_ID' AND target_class = 6 LIMIT 1;")
SEC_ID=$(psql_cmd -tAc "SELECT id FROM public.exam_sections WHERE exam_id = '$EXAM_ID' AND target_class = 6 AND subject_id = '$SUBJ_ID' LIMIT 1;")

psql_cmd -c "
INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
VALUES
  ('$CM_ID', 'staff', 'supabase_auth', 'sub-lock-012-cm', 'Lock CM 012', 'active'),
  ('$REV_ID', 'staff', 'supabase_auth', 'sub-lock-012-rev', 'Lock Rev 012', 'active'),
  ('$ADMIN_ID', 'staff', 'supabase_auth', 'sub-lock-012-adm', 'Lock Adm 012', 'active')
ON CONFLICT (id) DO NOTHING;
"

QV_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT qv.id::text
FROM public.admin_author_create_question_tx(
  '$CM_ID'::uuid, 'content_manager', '$EXAM_ID'::uuid, 6, '$SUBJ_ID'::uuid, '$SEC_ID'::uuid,
  'Geometry', 'medium', 'Concurrent retire race question',
  '{\"A\":\"1\",\"B\":\"2\",\"C\":\"3\",\"D\":\"4\"}'::jsonb, 'A', 3, 0,
  'Explanation A', NULL, 2019
) qv;
" | tail -n 1)

QUESTION_ID=$(psql_cmd -tAc "SELECT question_id::text FROM public.question_versions WHERE id = '$QV_ID'::uuid;")

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'draft', 'submit_for_review', '$CM_ID'::uuid, 'content_manager', NULL
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'in_review', 'approve', '$REV_ID'::uuid, 'reviewer', 'Approved lock test qv'
);
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'approved', 'publish', '$REV_ID'::uuid, 'reviewer', NULL
);
"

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
"

# Session 1 retires the linked question version and holds its lock before committing
psql_cmd <<SQL >/dev/null 2>&1 &
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.admin_transition_question_version_lifecycle_tx(
  '$QV_ID'::uuid, 'published', 'retire', '$ADMIN_ID'::uuid, 'admin', 'Concurrent retirement'
);
\! touch /tmp/lock_publish_retire_ready
SELECT pg_sleep(1.2);
COMMIT;
SQL
RETIRER_PID=$!

for _ in $(seq 1 60); do
  if [ -f /tmp/lock_publish_retire_ready ]; then
    break
  fi
  sleep 0.05
done
if [ ! -f /tmp/lock_publish_retire_ready ]; then
  wait "$RETIRER_PID" || true
  echo "Session 1 did not acquire version retirement lock in time"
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

wait "$RETIRER_PID"

if [ "$pub_exit" -eq 0 ]; then
  echo "Expected concurrent historical paper publication to fail after version retirement committed"
  exit 1
fi
echo "$pub_err" | grep -q "has no published question version"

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

echo "PASSED: concurrent version retirement serialized behind FOR SHARE locks and blocked stale paper publication."
