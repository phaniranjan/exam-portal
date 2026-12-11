-- Migration: 005_identity_and_consent_foundation.sql
-- Description: Phase 2.1 Identity, Guardian-Child Relationships, Consent Gating,
--   Server-Only Student Credentials (Username + Salted Memory-Hard PIN Hash),
--   Opaque Authentication Sessions, and Append-Only Account Recovery Audit Events.
-- Security: Least-privilege grants (RLS enabled, all access revoked from PUBLIC/anon/authenticated,
--   server-only service_role access). Does not weaken or modify Phase 1 migrations 001-004.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 0. Shared Pure SQL Helper: Recursive JSONB Secret-Key Guard
-- ============================================================================
CREATE OR REPLACE FUNCTION public.jsonb_contains_sensitive_metadata_key(p_payload JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_stack JSONB[];
  v_curr JSONB;
  v_type TEXT;
  v_key TEXT;
  v_val JSONB;
  v_elem JSONB;
  v_spaced TEXT;
  v_tokens TEXT[];
  v_collapsed TEXT;
BEGIN
  IF p_payload IS NULL THEN
    RETURN false;
  END IF;

  v_stack := ARRAY[p_payload];

  WHILE COALESCE(array_length(v_stack, 1), 0) > 0 LOOP
    v_curr := v_stack[array_length(v_stack, 1)];
    v_stack := v_stack[1:array_length(v_stack, 1) - 1];
    v_type := jsonb_typeof(v_curr);

    IF v_type = 'object' THEN
      FOR v_key, v_val IN SELECT key, value FROM jsonb_each(v_curr) LOOP
        -- Normalize camelCase, PascalCase, snake_case, kebab-case, and mixed case without matching benign substrings like "opinion".
        v_spaced := regexp_replace(v_key, '([a-z0-9])([A-Z])', '\1 \2', 'g');
        v_spaced := regexp_replace(v_spaced, '([A-Z]+)([A-Z][a-z])', '\1 \2', 'g');
        v_spaced := lower(btrim(regexp_replace(v_spaced, '[^a-zA-Z0-9]+', ' ', 'g')));

        IF v_spaced <> '' THEN
          v_tokens := regexp_split_to_array(v_spaced, '\s+');
          v_collapsed := replace(v_spaced, ' ', '');

          IF v_tokens && ARRAY[
            'pin', 'pins', 'passcode', 'password', 'passwords', 'pwd', 'passwd',
            'otp', 'otps', 'totp', 'secret', 'secrets', 'token', 'tokens',
            'jwt', 'bearer', 'apikey'
          ]
          OR v_collapsed = ANY (ARRAY[
            'pinhash', 'pincode', 'pinvalue', 'rawpin',
            'passwordhash', 'credentialhash', 'credentialhashes',
            'sessiontoken', 'accesstoken', 'refreshtoken', 'rawtoken', 'recoverytoken',
            'apikey', 'privatekey', 'secretkey'
          ])
          OR (
            v_tokens && ARRAY['credential', 'credentials', 'auth', 'secret']
            AND v_tokens && ARRAY['hash', 'hashes', 'material', 'key', 'digest']
          ) THEN
            RETURN true;
          END IF;
        END IF;

        IF jsonb_typeof(v_val) IN ('object', 'array') THEN
          v_stack := array_append(v_stack, v_val);
        END IF;
      END LOOP;
    ELSIF v_type = 'array' THEN
      FOR v_elem IN SELECT value FROM jsonb_array_elements(v_curr) LOOP
        IF jsonb_typeof(v_elem) IN ('object', 'array') THEN
          v_stack := array_append(v_stack, v_elem);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.jsonb_contains_sensitive_metadata_key(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jsonb_contains_sensitive_metadata_key(JSONB) TO service_role;

-- ============================================================================
-- 1. public.profiles (Provider-independent domain accounts; no required student PII)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type TEXT NOT NULL CHECK (account_type IN ('guardian', 'student', 'staff')),
  auth_provider TEXT NOT NULL CHECK (auth_provider IN ('supabase_auth', 'local_pin', 'future_school_sso')),
  external_subject_id TEXT CHECK (external_subject_id IS NULL OR btrim(external_subject_id) <> ''),
  display_name TEXT NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 100),
  target_class INT CHECK (target_class IS NULL OR target_class IN (6, 9)),
  birth_year INT CHECK (birth_year IS NULL OR (birth_year >= 1900 AND birth_year <= 2100)),
  account_status TEXT NOT NULL DEFAULT 'pending_consent' CHECK (
    account_status IN ('pending_consent', 'active', 'suspended', 'deactivated', 'erased')
  ),
  deactivated_at TIMESTAMPTZ,
  deactivated_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_profiles_deactivated_consistency CHECK (
    account_status <> 'deactivated' OR deactivated_at IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_provider_subject
  ON public.profiles (auth_provider, external_subject_id)
  WHERE external_subject_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_account_type_status
  ON public.profiles (account_type, account_status);

CREATE OR REPLACE FUNCTION public.prevent_profile_account_type_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.account_type IS DISTINCT FROM OLD.account_type THEN
    RAISE EXCEPTION 'Cannot change account_type on existing profile %', OLD.id
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_profile_account_type_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_profiles_account_type_immutable ON public.profiles;
CREATE TRIGGER trg_profiles_account_type_immutable
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_account_type_change();

-- ============================================================================
-- 2. public.user_roles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('student', 'guardian', 'admin', 'content_manager', 'reviewer')),
  granted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_roles_user_role UNIQUE (user_id, role)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_user_id
  ON public.user_roles (user_id);

-- ============================================================================
-- 3. public.guardian_student_links (1 Guardian -> N Students)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.guardian_student_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guardian_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  student_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  relationship_label TEXT NOT NULL CHECK (relationship_label IN ('parent', 'legal_guardian')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unlinked', 'revoked')),
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_guardian_student_distinct CHECK (guardian_user_id <> student_user_id),
  CONSTRAINT chk_guardian_link_status_timestamps CHECK (
    (status = 'active' AND revoked_at IS NULL)
    OR (status IN ('unlinked', 'revoked') AND revoked_at IS NOT NULL AND revoked_at >= linked_at)
  ),
  CONSTRAINT uq_guardian_student_pair UNIQUE (guardian_user_id, student_user_id)
);

CREATE INDEX IF NOT EXISTS idx_guardian_links_guardian_status
  ON public.guardian_student_links (guardian_user_id, status);

CREATE INDEX IF NOT EXISTS idx_guardian_links_student_status
  ON public.guardian_student_links (student_user_id, status);

CREATE OR REPLACE FUNCTION public.guard_guardian_student_links_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.guardian_user_id IS DISTINCT FROM OLD.guardian_user_id
     OR NEW.student_user_id IS DISTINCT FROM OLD.student_user_id
     OR NEW.linked_at IS DISTINCT FROM OLD.linked_at THEN
    RAISE EXCEPTION 'Cannot mutate guardian_user_id, student_user_id, or linked_at on guardian_student_links'
      USING ERRCODE = '22023';
  END IF;
  IF OLD.status <> 'active' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Cannot transition non-active guardian_student_links status from %', OLD.status
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_guardian_student_links_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guardian_student_links_immutability ON public.guardian_student_links;
CREATE TRIGGER trg_guardian_student_links_immutability
  BEFORE UPDATE ON public.guardian_student_links
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_guardian_student_links_immutability();

-- Runs AFTER INSERT OR UPDATE so FK violations (23503) fire first and NOT FOUND never silently passes.
CREATE OR REPLACE FUNCTION public.verify_guardian_student_link_profiles()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_guardian_type TEXT;
  v_student_type TEXT;
BEGIN
  SELECT account_type INTO v_guardian_type FROM public.profiles WHERE id = NEW.guardian_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing guardian profile % for guardian_student_links', NEW.guardian_user_id
      USING ERRCODE = '23503';
  END IF;
  IF v_guardian_type IS DISTINCT FROM 'guardian' THEN
    RAISE EXCEPTION 'guardian_user_id % must reference a guardian profile (got %)', NEW.guardian_user_id, v_guardian_type
      USING ERRCODE = '23514';
  END IF;

  SELECT account_type INTO v_student_type FROM public.profiles WHERE id = NEW.student_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing student profile % for guardian_student_links', NEW.student_user_id
      USING ERRCODE = '23503';
  END IF;
  IF v_student_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'student_user_id % must reference a student profile (got %)', NEW.student_user_id, v_student_type
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_guardian_student_link_profiles() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guardian_student_links_profiles ON public.guardian_student_links;
CREATE TRIGGER trg_guardian_student_links_profiles
  AFTER INSERT OR UPDATE ON public.guardian_student_links
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_guardian_student_link_profiles();

-- ============================================================================
-- 4. public.consent_records (Provisional vs Statutory DPDP Verification)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.consent_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  guardian_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  consent_version TEXT NOT NULL CHECK (char_length(btrim(consent_version)) > 0),
  verification_method TEXT NOT NULL CHECK (
    verification_method IN (
      'email_possession_attestation',
      'statutory_dpdp_pending',
      'statutory_dpdp_verified'
    )
  ),
  legal_assurance_level TEXT NOT NULL DEFAULT 'provisional_non_statutory' CHECK (
    legal_assurance_level IN ('provisional_non_statutory', 'statutory_dpdp_verified')
  ),
  consent_status TEXT NOT NULL DEFAULT 'granted' CHECK (consent_status IN ('granted', 'withdrawn')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at TIMESTAMPTZ,
  withdrawal_reason TEXT,
  evidence_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_consent_distinct_parties CHECK (student_user_id <> guardian_user_id),
  CONSTRAINT chk_consent_method_assurance_pairing CHECK (
    (verification_method = 'statutory_dpdp_verified' AND legal_assurance_level = 'statutory_dpdp_verified')
    OR (
      verification_method IN ('email_possession_attestation', 'statutory_dpdp_pending')
      AND legal_assurance_level = 'provisional_non_statutory'
    )
  ),
  CONSTRAINT chk_consent_status_timestamps CHECK (
    (consent_status = 'granted' AND withdrawn_at IS NULL)
    OR (consent_status = 'withdrawn' AND withdrawn_at IS NOT NULL AND withdrawn_at >= granted_at)
  ),
  CONSTRAINT chk_consent_records_safe_metadata CHECK (
    jsonb_typeof(evidence_metadata_json) = 'object'
    AND NOT public.jsonb_contains_sensitive_metadata_key(evidence_metadata_json)
  )
);

CREATE INDEX IF NOT EXISTS idx_consent_records_student_status
  ON public.consent_records (student_user_id, consent_status, granted_at DESC);

CREATE OR REPLACE FUNCTION public.guard_consent_records_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.student_user_id IS DISTINCT FROM OLD.student_user_id
     OR NEW.guardian_user_id IS DISTINCT FROM OLD.guardian_user_id
     OR NEW.consent_version IS DISTINCT FROM OLD.consent_version
     OR NEW.verification_method IS DISTINCT FROM OLD.verification_method
     OR NEW.legal_assurance_level IS DISTINCT FROM OLD.legal_assurance_level
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at THEN
    RAISE EXCEPTION 'Cannot mutate provenance or verification method on existing consent_records'
      USING ERRCODE = '22023';
  END IF;
  IF OLD.consent_status = 'withdrawn' AND NEW.consent_status IS DISTINCT FROM 'withdrawn' THEN
    RAISE EXCEPTION 'Withdrawn consent cannot transition back to granted; insert a new consent record'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_consent_records_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_consent_records_immutability ON public.consent_records;
CREATE TRIGGER trg_consent_records_immutability
  BEFORE UPDATE ON public.consent_records
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_consent_records_immutability();

CREATE OR REPLACE FUNCTION public.verify_consent_record_profiles()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_guardian_type TEXT;
  v_student_type TEXT;
BEGIN
  SELECT account_type INTO v_guardian_type FROM public.profiles WHERE id = NEW.guardian_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing guardian profile % for consent_records', NEW.guardian_user_id
      USING ERRCODE = '23503';
  END IF;
  IF v_guardian_type IS DISTINCT FROM 'guardian' THEN
    RAISE EXCEPTION 'consent guardian_user_id % must reference a guardian profile (got %)', NEW.guardian_user_id, v_guardian_type
      USING ERRCODE = '23514';
  END IF;

  SELECT account_type INTO v_student_type FROM public.profiles WHERE id = NEW.student_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing student profile % for consent_records', NEW.student_user_id
      USING ERRCODE = '23503';
  END IF;
  IF v_student_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'consent student_user_id % must reference a student profile (got %)', NEW.student_user_id, v_student_type
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_consent_record_profiles() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_consent_records_profiles ON public.consent_records;
CREATE TRIGGER trg_consent_records_profiles
  AFTER INSERT OR UPDATE ON public.consent_records
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_consent_record_profiles();

-- ============================================================================
-- 5. public.student_credentials (Server-only salted memory-hard PIN hash)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_credentials (
  student_user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE RESTRICT,
  username TEXT NOT NULL CHECK (
    username = LOWER(btrim(username))
    AND username ~ '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$'
    AND username !~ '(\.\.|__|-{2})'
  ),
  pin_hash TEXT NOT NULL CHECK (pin_hash ~ '^\$(argon2id|scrypt)\$.+'),
  pin_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  pin_reset_required BOOLEAN NOT NULL DEFAULT false,
  failed_pin_attempts INT NOT NULL DEFAULT 0 CHECK (failed_pin_attempts >= 0),
  last_failed_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_credentials_username UNIQUE (username)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_student_credentials_username_lower
  ON public.student_credentials (LOWER(username));

CREATE OR REPLACE FUNCTION public.guard_student_credentials_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.student_user_id IS DISTINCT FROM OLD.student_user_id THEN
    RAISE EXCEPTION 'Cannot reassign student_user_id on student_credentials'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_student_credentials_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_student_credentials_immutability ON public.student_credentials;
CREATE TRIGGER trg_student_credentials_immutability
  BEFORE UPDATE ON public.student_credentials
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_student_credentials_immutability();

CREATE OR REPLACE FUNCTION public.verify_student_credential_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account_type TEXT;
BEGIN
  SELECT account_type INTO v_account_type FROM public.profiles WHERE id = NEW.student_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing student profile % for student_credentials', NEW.student_user_id
      USING ERRCODE = '23503';
  END IF;
  IF v_account_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'student_credentials.student_user_id % must reference a student profile (got %)', NEW.student_user_id, v_account_type
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_student_credential_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_student_credentials_profile ON public.student_credentials;
CREATE TRIGGER trg_student_credentials_profile
  AFTER INSERT OR UPDATE ON public.student_credentials
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_student_credential_profile();

-- ============================================================================
-- 6. public.auth_sessions (Opaque session digests separated from attempt tokens)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  session_kind TEXT NOT NULL CHECK (
    session_kind IN ('guardian_web', 'student_web', 'student_mobile_future')
  ),
  token_hash TEXT NOT NULL UNIQUE CHECK (
    char_length(btrim(token_hash)) >= 32
    AND token_hash = btrim(token_hash)
  ),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > issued_at),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT CHECK (
    revoked_reason IS NULL
    OR revoked_reason IN (
      'LOGOUT',
      'PIN_RESET',
      'CONSENT_WITHDRAWN',
      'DEACTIVATED',
      'DEVICE_REVOKED',
      'ADMIN_ACTION',
      'EXPIRED'
    )
  ),
  device_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_auth_sessions_revocation_consistency CHECK (
    (revoked_at IS NULL AND revoked_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_reason IS NOT NULL AND revoked_at >= issued_at)
  )
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_active
  ON public.auth_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE OR REPLACE FUNCTION public.guard_auth_sessions_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.session_kind IS DISTINCT FROM OLD.session_kind
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'Cannot mutate immutable session identity fields on auth_sessions'
      USING ERRCODE = '22023';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot modify or un-revoke an already revoked auth_sessions row'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_auth_sessions_immutability() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auth_sessions_immutability ON public.auth_sessions;
CREATE TRIGGER trg_auth_sessions_immutability
  BEFORE UPDATE ON public.auth_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_auth_sessions_immutability();

CREATE OR REPLACE FUNCTION public.verify_auth_session_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account_type TEXT;
BEGIN
  SELECT account_type INTO v_account_type FROM public.profiles WHERE id = NEW.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing profile % for auth_sessions', NEW.user_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.session_kind = 'guardian_web' AND v_account_type IS DISTINCT FROM 'guardian' THEN
    RAISE EXCEPTION 'guardian_web session requires a guardian profile (got %)', v_account_type
      USING ERRCODE = '23514';
  END IF;
  IF NEW.session_kind IN ('student_web', 'student_mobile_future') AND v_account_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION '% session requires a student profile (got %)', NEW.session_kind, v_account_type
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_auth_session_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auth_sessions_profile ON public.auth_sessions;
CREATE TRIGGER trg_auth_sessions_profile
  AFTER INSERT OR UPDATE ON public.auth_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_auth_session_profile();

-- ============================================================================
-- 7. public.account_recovery_events (Append-only security audit log)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.account_recovery_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'PIN_RESET',
      'UNLOCK',
      'DEACTIVATED',
      'REACTIVATED',
      'CONSENT_GRANTED',
      'CONSENT_WITHDRAWN',
      'ERASURE_REQUESTED',
      'ERASURE_COMPLETED'
    )
  ),
  verification_context TEXT NOT NULL DEFAULT 'none' CHECK (char_length(btrim(verification_context)) > 0),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_account_recovery_safe_metadata CHECK (
    jsonb_typeof(metadata_json) = 'object'
    AND NOT public.jsonb_contains_sensitive_metadata_key(metadata_json)
  )
);

CREATE INDEX IF NOT EXISTS idx_account_recovery_events_target
  ON public.account_recovery_events (target_user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_account_recovery_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'account_recovery_events is append-only; updates and deletes are prohibited'
    USING ERRCODE = '55000';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_account_recovery_event_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_account_recovery_events_append_only ON public.account_recovery_events;
CREATE TRIGGER trg_account_recovery_events_append_only
  BEFORE UPDATE OR DELETE ON public.account_recovery_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_account_recovery_event_mutation();

-- ============================================================================
-- 8. Least-Privilege Security: Enable RLS + Revoke All Client Access
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guardian_student_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_recovery_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.user_roles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.guardian_student_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.consent_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.student_credentials FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.auth_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.account_recovery_events FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.profiles TO service_role;
GRANT ALL ON public.user_roles TO service_role;
GRANT ALL ON public.guardian_student_links TO service_role;
GRANT ALL ON public.consent_records TO service_role;
GRANT ALL ON public.student_credentials TO service_role;
GRANT ALL ON public.auth_sessions TO service_role;
GRANT ALL ON public.account_recovery_events TO service_role;

COMMIT;
