-- Non-destructive rollback for 005_identity_and_consent_foundation.sql
-- Refuses rollback if any persisted identity, relationship, consent, credential,
-- session, or audit rows exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_recovery_events)
     OR EXISTS (SELECT 1 FROM public.auth_sessions)
     OR EXISTS (SELECT 1 FROM public.student_credentials)
     OR EXISTS (SELECT 1 FROM public.consent_records)
     OR EXISTS (SELECT 1 FROM public.guardian_student_links)
     OR EXISTS (SELECT 1 FROM public.user_roles)
     OR EXISTS (SELECT 1 FROM public.profiles) THEN
    RAISE EXCEPTION 'Refusing destructive rollback of migration 005: identity, consent, credential, session, or audit data exists.';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_account_recovery_events_append_only ON public.account_recovery_events;
DROP FUNCTION IF EXISTS public.prevent_account_recovery_event_mutation();
DROP TABLE IF EXISTS public.account_recovery_events;

DROP TRIGGER IF EXISTS trg_auth_sessions_profile ON public.auth_sessions;
DROP FUNCTION IF EXISTS public.verify_auth_session_profile();
DROP TRIGGER IF EXISTS trg_auth_sessions_immutability ON public.auth_sessions;
DROP FUNCTION IF EXISTS public.guard_auth_sessions_immutability();
DROP TABLE IF EXISTS public.auth_sessions;

DROP TRIGGER IF EXISTS trg_student_credentials_profile ON public.student_credentials;
DROP FUNCTION IF EXISTS public.verify_student_credential_profile();
DROP TRIGGER IF EXISTS trg_student_credentials_immutability ON public.student_credentials;
DROP FUNCTION IF EXISTS public.guard_student_credentials_immutability();
DROP TABLE IF EXISTS public.student_credentials;

DROP TRIGGER IF EXISTS trg_consent_records_profiles ON public.consent_records;
DROP FUNCTION IF EXISTS public.verify_consent_record_profiles();
DROP TRIGGER IF EXISTS trg_consent_records_immutability ON public.consent_records;
DROP FUNCTION IF EXISTS public.guard_consent_records_immutability();
DROP TABLE IF EXISTS public.consent_records;

DROP TRIGGER IF EXISTS trg_guardian_student_links_profiles ON public.guardian_student_links;
DROP FUNCTION IF EXISTS public.verify_guardian_student_link_profiles();
DROP TRIGGER IF EXISTS trg_guardian_student_links_immutability ON public.guardian_student_links;
DROP FUNCTION IF EXISTS public.guard_guardian_student_links_immutability();
DROP TABLE IF EXISTS public.guardian_student_links;

DROP TABLE IF EXISTS public.user_roles;
DROP TRIGGER IF EXISTS trg_profiles_account_type_immutable ON public.profiles;
DROP FUNCTION IF EXISTS public.prevent_profile_account_type_change();
DROP TABLE IF EXISTS public.profiles;

DROP FUNCTION IF EXISTS public.jsonb_contains_sensitive_metadata_key(JSONB);

COMMIT;
