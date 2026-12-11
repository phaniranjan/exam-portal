-- Non-destructive rollback for 007_student_auth_and_pin_rpcs.sql
-- Refuses rollback if persisted auth_rate_limits rows or migration-007
-- PIN setup / PIN reset / UNLOCK audit events in account_recovery_events exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.auth_rate_limits) THEN
    RAISE EXCEPTION 'Refusing destructive rollback of migration 007: auth_rate_limits state exists.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.account_recovery_events arev
    WHERE arev.event_type = 'UNLOCK'
       OR (
         arev.event_type = 'PIN_RESET'
         AND (
           arev.verification_context = 'guardian_authenticated'
           OR arev.metadata_json->>'action' IN ('initial_setup', 'pin_reset')
         )
       )
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback of migration 007: PIN setup, PIN reset, or UNLOCK audit events exist in account_recovery_events.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.revoke_student_session_by_hash_tx(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rotate_student_session_tx(TEXT, TEXT, INT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.validate_student_session_by_hash_tx(TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.issue_student_session_tx(UUID, TEXT, TEXT, INT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.record_student_login_outcome_tx(UUID, BOOLEAN, INT, INT);
DROP FUNCTION IF EXISTS public.guardian_unlock_student_tx(UUID, UUID);
DROP FUNCTION IF EXISTS public.set_student_credentials_tx(UUID, UUID, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.consume_auth_rate_limit_tx(TEXT, INT, INT, INT);

DROP TABLE IF EXISTS public.auth_rate_limits;

COMMIT;
