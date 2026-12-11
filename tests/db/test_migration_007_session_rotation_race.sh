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
  rm -f /tmp/rot_res_a /tmp/rot_res_b /tmp/rot_exit_a /tmp/rot_exit_b
}
trap cleanup EXIT
cleanup

echo "=== Concurrent student session rotation race test ==="
GUARD_ID="d7000000-0000-0000-0000-000000000001"
OLD_TOK=$(printf '9%.0s' {1..64})
NEW_TOK_A=$(printf 'a%.0s' {1..64})
NEW_TOK_B=$(printf 'b%.0s' {1..64})

STU_ID=$(psql_cmd -tAc "
SET LOCAL ROLE service_role;
SELECT * FROM public.ensure_guardian_profile_tx('$GUARD_ID'::uuid, 'sub-rot-guard', 'Rot Guard', false);
SELECT student_id FROM public.provision_guardian_student_tx(
  '$GUARD_ID'::uuid, 'Rot Student', 6, 2015, 'parent', 'v1.0',
  'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
);
" | tail -n 1)

psql_cmd -c "
SET LOCAL ROLE service_role;
SELECT * FROM public.set_student_credentials_tx(
  '$GUARD_ID'::uuid, '$STU_ID'::uuid, 'rot.student',
  '\$argon2id\$v=19\$m=19456,t=2,p=1\$c2FsdHNhbHQ\$aGFzaGhhc2hoYXNo',
  false, true, true
);
SELECT * FROM public.issue_student_session_tx(
  '$STU_ID'::uuid, 'student_web', '$OLD_TOK', 60, 'Browser', true
);
" >/dev/null

# Launch two concurrent rotation transactions racing on the identical old token hash
(
  set +e
  psql_cmd -c "SET LOCAL ROLE service_role; SELECT session_id FROM public.rotate_student_session_tx('$OLD_TOK', '$NEW_TOK_A', 60, NULL, true);" >/tmp/rot_res_a 2>&1
  echo $? >/tmp/rot_exit_a
) &
PID_A=$!

(
  set +e
  psql_cmd -c "SET LOCAL ROLE service_role; SELECT session_id FROM public.rotate_student_session_tx('$OLD_TOK', '$NEW_TOK_B', 60, NULL, true);" >/tmp/rot_res_b 2>&1
  echo $? >/tmp/rot_exit_b
) &
PID_B=$!

wait "$PID_A"
wait "$PID_B"

EXIT_A=$(cat /tmp/rot_exit_a)
EXIT_B=$(cat /tmp/rot_exit_b)

# Exactly one must succeed (exit 0) and the concurrent loser must fail (exit != 0 with P0401 revoked)
if [ "$((EXIT_A == 0 ? 1 : 0))+$((EXIT_B == 0 ? 1 : 0))" != "1+0" ] && [ "$((EXIT_A == 0 ? 1 : 0))+$((EXIT_B == 0 ? 1 : 0))" != "0+1" ]; then
  echo "Expected exactly one concurrent rotation winner, got exitA=$EXIT_A exitB=$EXIT_B"
  cat /tmp/rot_res_a /tmp/rot_res_b
  exit 1
fi

ACTIVE_ROT_COUNT=$(psql_cmd -tAc "
SELECT COUNT(*) FROM public.auth_sessions
WHERE user_id = '$STU_ID'::uuid AND revoked_at IS NULL;
")
if [ "$ACTIVE_ROT_COUNT" != "1" ]; then
  echo "Expected exactly 1 active session after concurrent rotation, got $ACTIVE_ROT_COUNT"
  exit 1
fi

echo "Concurrent rotation winner + loser verified cleanly with 1 active session."
