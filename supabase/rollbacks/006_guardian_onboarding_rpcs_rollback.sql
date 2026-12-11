-- Non-destructive rollback for 006_guardian_onboarding_rpcs.sql
-- Drops only the four transactional guardian RPCs introduced in migration 006.

BEGIN;

DROP FUNCTION IF EXISTS public.withdraw_child_consent_tx(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.capture_provisional_consent_tx(UUID, UUID, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.provision_guardian_student_tx(UUID, TEXT, INT, INT, TEXT, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.ensure_guardian_profile_tx(UUID, TEXT, TEXT, BOOLEAN);

COMMIT;
