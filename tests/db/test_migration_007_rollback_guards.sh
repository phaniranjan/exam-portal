#!/usr/bin/env bash
set -euo pipefail

# Verifies PostgreSQL 16 rollback safety for 007_student_auth_and_pin_rpcs.sql:
#   1. Rollback refuses after PIN credential setup (account_recovery_events initial_setup)
#   2. Rollback refuses after PIN reset (account_recovery_events pin_reset)
#   3. Rollback refuses after guardian unlock (account_recovery_events UNLOCK)
#   4. Pre-live-data rollback & re-apply passes cleanly when no 007 rate-limit or PIN/UNLOCK audit data exists

PGHOST="${PGHOST:-127.0.0.1}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
export PGPASSWORD

setup_fresh_db() {
  local db_name="$1"
  psql -h "$PGHOST" -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$db_name\";" >/dev/null
  psql -h "$PGHOST" -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$db_name\";" >/dev/null
  psql -h "$PGHOST" -U "$PGUSER" -d "$db_name" -v ON_ERROR_STOP=1 \
    -f tests/db/fixtures/000_supabase_auth_shim.sql \
    -f supabase/migrations/001_initial_schema.sql \
    -f supabase/seed.sql \
    -f supabase/migrations/002_security_and_evaluation_hardening.sql \
    -f supabase/migrations/003_transactional_attempt_lifecycle_rpcs.sql \
    -f supabase/migrations/004_stage_b_privilege_lockdown.sql \
    -f supabase/migrations/005_identity_and_consent_foundation.sql \
    -f supabase/migrations/006_guardian_onboarding_rpcs.sql \
    -f supabase/migrations/007_student_auth_and_pin_rpcs.sql >/dev/null
}

assert_rollback_refused() {
  local db_name="$1"
  local label="$2"
  set +e
  local err_out
  err_out=$(psql -h "$PGHOST" -U "$PGUSER" -d "$db_name" -v ON_ERROR_STOP=1 \
    -f supabase/rollbacks/007_student_auth_and_pin_rpcs_rollback.sql 2>&1)
  local rc=$?
  set -e

  if [ "$rc" -eq 0 ]; then
    echo "FAIL ($label): expected 007 rollback to refuse, but it exited 0" >&2
    exit 1
  fi
  echo "$err_out" | grep -q "Refusing destructive rollback of migration 007"
  psql -h "$PGHOST" -U "$PGUSER" -d "$db_name" -tAc "SELECT to_regclass('public.auth_rate_limits')::text;" | grep -qx "auth_rate_limits"
  echo "PASS ($label): 007 rollback refused non-destructively"
}

# Case 1: Empty/pre-live-data (even with non-007 guardian/consent rows present) allows clean rollback & re-apply
DB_CLEAN="exam_portal_007_guard_clean"
setup_fresh_db "$DB_CLEAN"
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_CLEAN" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
BEGIN;
SET LOCAL ROLE service_role;
SELECT * FROM public.ensure_guardian_profile_tx('d7000000-0000-0000-0000-000000000001'::uuid, 'sub-007-g1', 'Guardian One', false);
SELECT * FROM public.provision_guardian_student_tx(
  'd7000000-0000-0000-0000-000000000001'::uuid,
  'Clean Student',
  6,
  2015,
  'parent',
  'v1.0',
  'email_possession_attestation',
  'provisional_non_statutory',
  '{}'::jsonb
);
COMMIT;
SQL
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_CLEAN" -v ON_ERROR_STOP=1 \
  -f supabase/rollbacks/007_student_auth_and_pin_rpcs_rollback.sql >/dev/null
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_CLEAN" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/007_student_auth_and_pin_rpcs.sql >/dev/null
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_CLEAN" -tAc "SELECT COUNT(*) FROM public.account_recovery_events WHERE event_type = 'CONSENT_GRANTED';" | grep -qx "1"
echo "PASS (clean pre-007-live-data): rollback & re-apply succeeded without altering 006 consent audit"

# Case 2: Refuses after PIN credential setup (only initial_setup audit event, zero auth_rate_limits)
DB_SETUP="exam_portal_007_guard_setup"
setup_fresh_db "$DB_SETUP"
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_SETUP" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DO $$
DECLARE
  v_guard UUID := 'd7000000-0000-0000-0000-000000000002';
  v_stu UUID;
  v_pin TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM * FROM public.ensure_guardian_profile_tx(v_guard, 'sub-007-g2', 'Guardian Two', false);
  SELECT student_id INTO v_stu
  FROM public.provision_guardian_student_tx(
    v_guard, 'Setup Student', 6, 2015, 'parent', 'v1.0',
    'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
  );
  PERFORM * FROM public.set_student_credentials_tx(
    v_guard, v_stu, 'setup.stu', v_pin, false, true, true
  );
END $$;
SQL
assert_rollback_refused "$DB_SETUP" "PIN credential setup"

# Case 3: Refuses after PIN reset (independent pin_reset event check without relying on initial_setup row)
DB_RESET="exam_portal_007_guard_reset"
setup_fresh_db "$DB_RESET"
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_RESET" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DO $$
DECLARE
  v_guard UUID := 'd7000000-0000-0000-0000-000000000003';
  v_stu UUID;
  v_pin1 TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
  v_pin2 TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQy$bmV3aGFzaG5ld2hhc2g';
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM * FROM public.ensure_guardian_profile_tx(v_guard, 'sub-007-g3', 'Guardian Three', false);
  SELECT student_id INTO v_stu
  FROM public.provision_guardian_student_tx(
    v_guard, 'Reset Student', 6, 2015, 'parent', 'v1.0',
    'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
  );
  INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
  VALUES (v_stu, 'reset.stu', v_pin1);
  PERFORM * FROM public.set_student_credentials_tx(
    v_guard, v_stu, 'reset.stu', v_pin2, true, true, true
  );
END $$;
SQL
assert_rollback_refused "$DB_RESET" "PIN reset"

# Case 4: Refuses after guardian unlock (independent UNLOCK event check, zero PIN_RESET or rate-limit rows)
DB_UNLOCK="exam_portal_007_guard_unlock"
setup_fresh_db "$DB_UNLOCK"
psql -h "$PGHOST" -U "$PGUSER" -d "$DB_UNLOCK" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DO $$
DECLARE
  v_guard UUID := 'd7000000-0000-0000-0000-000000000004';
  v_stu UUID;
  v_pin1 TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
BEGIN
  SET LOCAL ROLE service_role;
  PERFORM * FROM public.ensure_guardian_profile_tx(v_guard, 'sub-007-g4', 'Guardian Four', false);
  SELECT student_id INTO v_stu
  FROM public.provision_guardian_student_tx(
    v_guard, 'Unlock Student', 6, 2015, 'parent', 'v1.0',
    'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
  );
  INSERT INTO public.student_credentials (
    student_user_id, username, pin_hash, failed_pin_attempts, last_failed_at, locked_until
  ) VALUES (
    v_stu, 'unlock.stu', v_pin1, 5, now(), now() + interval '15 minutes'
  );
  PERFORM * FROM public.guardian_unlock_student_tx(v_guard, v_stu);
END $$;
SQL
assert_rollback_refused "$DB_UNLOCK" "guardian unlock"
