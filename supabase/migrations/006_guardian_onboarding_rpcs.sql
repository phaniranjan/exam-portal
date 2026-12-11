-- Migration: 006_guardian_onboarding_rpcs.sql
-- Description: Phase 2.2 Transactional RPCs for guardian profile & role creation,
--   multi-child provisioning, provisional consent capture, and consent withdrawal.
-- Security: SECURITY DEFINER with locked search_path; REVOKE ALL from PUBLIC/anon/authenticated;
--   GRANT EXECUTE exclusively to service_role after app-layer guardian auth & ownership verification.
--   Enforces provisional_non_statutory assurance only (public onboarding stays gated by OD-PRD-01).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Idempotent Guardian Profile & Role Creation / Lookup
-- ============================================================================
CREATE OR REPLACE FUNCTION public.ensure_guardian_profile_tx(
  p_preferred_profile_id UUID,
  p_external_subject_id TEXT,
  p_display_name TEXT,
  p_update_display_name BOOLEAN DEFAULT false
)
RETURNS TABLE (
  profile_id UUID,
  account_type TEXT,
  auth_provider TEXT,
  external_subject_id TEXT,
  display_name TEXT,
  account_status TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  roles TEXT[],
  created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_subject TEXT;
  v_name TEXT;
  v_profile public.profiles%ROWTYPE;
  v_created BOOLEAN := false;
  v_roles TEXT[];
BEGIN
  v_subject := NULLIF(btrim(p_external_subject_id), '');
  IF v_subject IS NULL THEN
    RAISE EXCEPTION 'external_subject_id is required for guardian onboarding' USING ERRCODE = 'P0400';
  END IF;

  v_name := NULLIF(btrim(p_display_name), '');
  IF v_name IS NULL THEN
    v_name := 'Guardian';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('guardian:' || v_subject, 0));
  v_db_now := clock_timestamp();

  SELECT p.*
  INTO v_profile
  FROM public.profiles p
  WHERE (p.auth_provider = 'supabase_auth' AND p.external_subject_id = v_subject)
     OR (p_preferred_profile_id IS NOT NULL AND p.id = p_preferred_profile_id)
  ORDER BY (p.external_subject_id = v_subject) DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_profile.account_type IS DISTINCT FROM 'guardian' THEN
      RAISE EXCEPTION 'Existing non-guardian account cannot onboard as guardian' USING ERRCODE = 'P0403';
    END IF;
    IF v_profile.account_status IN ('deactivated', 'erased') THEN
      RAISE EXCEPTION 'Deactivated or erased guardian account cannot be accessed' USING ERRCODE = 'P0403';
    END IF;

    IF p_update_display_name THEN
      UPDATE public.profiles p
      SET display_name = v_name,
          external_subject_id = COALESCE(p.external_subject_id, v_subject),
          updated_at = v_db_now
      WHERE p.id = v_profile.id
      RETURNING p.* INTO v_profile;
    END IF;
  ELSE
    INSERT INTO public.profiles (
      id,
      account_type,
      auth_provider,
      external_subject_id,
      display_name,
      account_status,
      created_at,
      updated_at
    ) VALUES (
      COALESCE(p_preferred_profile_id, gen_random_uuid()),
      'guardian',
      'supabase_auth',
      v_subject,
      v_name,
      'active',
      v_db_now,
      v_db_now
    )
    RETURNING * INTO v_profile;
    v_created := true;
  END IF;

  INSERT INTO public.user_roles (user_id, role, granted_by, created_at)
  VALUES (v_profile.id, 'guardian', v_profile.id, v_db_now)
  ON CONFLICT ON CONSTRAINT uq_user_roles_user_role DO NOTHING;

  SELECT ARRAY_AGG(ur.role ORDER BY ur.role)
  INTO v_roles
  FROM public.user_roles ur
  WHERE ur.user_id = v_profile.id;

  RETURN QUERY
  SELECT
    v_profile.id,
    v_profile.account_type,
    v_profile.auth_provider,
    v_profile.external_subject_id,
    v_profile.display_name,
    v_profile.account_status,
    v_profile.created_at,
    v_profile.updated_at,
    COALESCE(v_roles, ARRAY[]::TEXT[]),
    v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_guardian_profile_tx(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_guardian_profile_tx(UUID, TEXT, TEXT, BOOLEAN) TO service_role;

-- ============================================================================
-- 2. Atomic Guardian-to-Student Provisioning (Provisional Assurance Only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.provision_guardian_student_tx(
  p_guardian_user_id UUID,
  p_display_name TEXT,
  p_target_class INT,
  p_birth_year INT,
  p_relationship_label TEXT,
  p_consent_version TEXT,
  p_verification_method TEXT,
  p_legal_assurance_level TEXT DEFAULT 'provisional_non_statutory',
  p_evidence_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  student_id UUID,
  display_name TEXT,
  target_class INT,
  birth_year INT,
  account_status TEXT,
  relationship_label TEXT,
  link_status TEXT,
  consent_id UUID,
  consent_version TEXT,
  verification_method TEXT,
  legal_assurance_level TEXT,
  consent_status TEXT,
  granted_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,
  withdrawal_reason TEXT,
  evidence_metadata_json JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_guardian public.profiles%ROWTYPE;
  v_has_role BOOLEAN := false;
  v_student public.profiles%ROWTYPE;
  v_link public.guardian_student_links%ROWTYPE;
  v_consent public.consent_records%ROWTYPE;
BEGIN
  IF p_guardian_user_id IS NULL THEN
    RAISE EXCEPTION 'Guardian account ID is required' USING ERRCODE = 'P0401';
  END IF;

  IF p_legal_assurance_level IS DISTINCT FROM 'provisional_non_statutory'
     OR p_verification_method NOT IN ('email_possession_attestation', 'statutory_dpdp_pending') THEN
    RAISE EXCEPTION 'Phase 2.2 consent capture supports provisional_non_statutory assurance only' USING ERRCODE = 'P0403';
  END IF;

  SELECT p.* INTO v_guardian
  FROM public.profiles p
  WHERE p.id = p_guardian_user_id
  FOR SHARE;

  IF NOT FOUND OR v_guardian.account_type IS DISTINCT FROM 'guardian' OR v_guardian.account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Verified active guardian account is required' USING ERRCODE = 'P0403';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_guardian_user_id AND ur.role = 'guardian'
  ) INTO v_has_role;

  IF NOT v_has_role THEN
    RAISE EXCEPTION 'Guardian role assignment is required' USING ERRCODE = 'P0403';
  END IF;

  v_db_now := clock_timestamp();

  INSERT INTO public.profiles (
    account_type,
    auth_provider,
    external_subject_id,
    display_name,
    target_class,
    birth_year,
    account_status,
    created_at,
    updated_at
  ) VALUES (
    'student',
    'local_pin',
    NULL,
    btrim(p_display_name),
    p_target_class,
    p_birth_year,
    'pending_consent',
    v_db_now,
    v_db_now
  )
  RETURNING * INTO v_student;

  INSERT INTO public.user_roles (user_id, role, granted_by, created_at)
  VALUES (v_student.id, 'student', p_guardian_user_id, v_db_now);

  INSERT INTO public.guardian_student_links (
    guardian_user_id,
    student_user_id,
    relationship_label,
    status,
    linked_at,
    created_at,
    updated_at
  ) VALUES (
    p_guardian_user_id,
    v_student.id,
    p_relationship_label,
    'active',
    v_db_now,
    v_db_now,
    v_db_now
  )
  RETURNING * INTO v_link;

  INSERT INTO public.consent_records (
    student_user_id,
    guardian_user_id,
    consent_version,
    verification_method,
    legal_assurance_level,
    consent_status,
    granted_at,
    evidence_metadata_json,
    created_at
  ) VALUES (
    v_student.id,
    p_guardian_user_id,
    btrim(p_consent_version),
    p_verification_method,
    'provisional_non_statutory',
    'granted',
    v_db_now,
    COALESCE(p_evidence_metadata, '{}'::jsonb),
    v_db_now
  )
  RETURNING * INTO v_consent;

  INSERT INTO public.account_recovery_events (
    target_user_id,
    actor_user_id,
    event_type,
    verification_context,
    metadata_json,
    created_at
  ) VALUES (
    v_student.id,
    p_guardian_user_id,
    'CONSENT_GRANTED',
    p_verification_method,
    COALESCE(p_evidence_metadata, '{}'::jsonb),
    v_db_now
  );

  RETURN QUERY
  SELECT
    v_student.id,
    v_student.display_name,
    v_student.target_class,
    v_student.birth_year,
    v_student.account_status,
    v_link.relationship_label,
    v_link.status,
    v_consent.id,
    v_consent.consent_version,
    v_consent.verification_method,
    v_consent.legal_assurance_level,
    v_consent.consent_status,
    v_consent.granted_at,
    v_consent.withdrawn_at,
    v_consent.withdrawal_reason,
    v_consent.evidence_metadata_json;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_guardian_student_tx(UUID, TEXT, INT, INT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_guardian_student_tx(UUID, TEXT, INT, INT, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;

-- ============================================================================
-- 3. Capture Additional Provisional Consent for Linked Child
-- ============================================================================
CREATE OR REPLACE FUNCTION public.capture_provisional_consent_tx(
  p_guardian_user_id UUID,
  p_student_user_id UUID,
  p_consent_version TEXT,
  p_verification_method TEXT,
  p_legal_assurance_level TEXT DEFAULT 'provisional_non_statutory',
  p_evidence_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  consent_id UUID,
  student_user_id UUID,
  guardian_user_id UUID,
  consent_version TEXT,
  verification_method TEXT,
  legal_assurance_level TEXT,
  consent_status TEXT,
  granted_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,
  withdrawal_reason TEXT,
  evidence_metadata_json JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_link public.guardian_student_links%ROWTYPE;
  v_consent public.consent_records%ROWTYPE;
BEGIN
  IF p_legal_assurance_level IS DISTINCT FROM 'provisional_non_statutory'
     OR p_verification_method NOT IN ('email_possession_attestation', 'statutory_dpdp_pending') THEN
    RAISE EXCEPTION 'Phase 2.2 consent capture supports provisional_non_statutory assurance only' USING ERRCODE = 'P0403';
  END IF;

  SELECT l.* INTO v_link
  FROM public.guardian_student_links l
  JOIN public.profiles g ON g.id = l.guardian_user_id
  JOIN public.user_roles ur ON ur.user_id = g.id AND ur.role = 'guardian'
  WHERE l.guardian_user_id = p_guardian_user_id
    AND l.student_user_id = p_student_user_id
    AND l.status = 'active'
    AND g.account_type = 'guardian'
    AND g.account_status = 'active'
  FOR SHARE OF l;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guardian is not authorized to manage consent for this student' USING ERRCODE = 'P0403';
  END IF;

  v_db_now := clock_timestamp();

  INSERT INTO public.consent_records (
    student_user_id,
    guardian_user_id,
    consent_version,
    verification_method,
    legal_assurance_level,
    consent_status,
    granted_at,
    evidence_metadata_json,
    created_at
  ) VALUES (
    p_student_user_id,
    p_guardian_user_id,
    btrim(p_consent_version),
    p_verification_method,
    'provisional_non_statutory',
    'granted',
    v_db_now,
    COALESCE(p_evidence_metadata, '{}'::jsonb),
    v_db_now
  )
  RETURNING * INTO v_consent;

  INSERT INTO public.account_recovery_events (
    target_user_id,
    actor_user_id,
    event_type,
    verification_context,
    metadata_json,
    created_at
  ) VALUES (
    p_student_user_id,
    p_guardian_user_id,
    'CONSENT_GRANTED',
    p_verification_method,
    COALESCE(p_evidence_metadata, '{}'::jsonb),
    v_db_now
  );

  RETURN QUERY
  SELECT
    v_consent.id,
    v_consent.student_user_id,
    v_consent.guardian_user_id,
    v_consent.consent_version,
    v_consent.verification_method,
    v_consent.legal_assurance_level,
    v_consent.consent_status,
    v_consent.granted_at,
    v_consent.withdrawn_at,
    v_consent.withdrawal_reason,
    v_consent.evidence_metadata_json;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_provisional_consent_tx(UUID, UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.capture_provisional_consent_tx(UUID, UUID, TEXT, TEXT, TEXT, JSONB) TO service_role;

-- ============================================================================
-- 4. Withdraw Consent & Revoke Active Student Sessions Atomically
-- ============================================================================
CREATE OR REPLACE FUNCTION public.withdraw_child_consent_tx(
  p_guardian_user_id UUID,
  p_student_user_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  consent_id UUID,
  student_user_id UUID,
  guardian_user_id UUID,
  consent_version TEXT,
  verification_method TEXT,
  legal_assurance_level TEXT,
  consent_status TEXT,
  granted_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,
  withdrawal_reason TEXT,
  evidence_metadata_json JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_link public.guardian_student_links%ROWTYPE;
  v_target public.consent_records%ROWTYPE;
  v_updated public.consent_records%ROWTYPE;
  v_reason TEXT;
BEGIN
  SELECT l.* INTO v_link
  FROM public.guardian_student_links l
  JOIN public.profiles g ON g.id = l.guardian_user_id
  JOIN public.user_roles ur ON ur.user_id = g.id AND ur.role = 'guardian'
  WHERE l.guardian_user_id = p_guardian_user_id
    AND l.student_user_id = p_student_user_id
    AND l.status = 'active'
    AND g.account_type = 'guardian'
    AND g.account_status = 'active'
  FOR SHARE OF l;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guardian is not authorized to withdraw consent for this student' USING ERRCODE = 'P0403';
  END IF;

  SELECT c.* INTO v_target
  FROM public.consent_records c
  WHERE c.guardian_user_id = p_guardian_user_id
    AND c.student_user_id = p_student_user_id
    AND c.consent_status = 'granted'
  ORDER BY c.granted_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active granted consent record found for this student' USING ERRCODE = 'P0404';
  END IF;

  v_db_now := clock_timestamp();
  v_reason := NULLIF(btrim(p_reason), '');

  UPDATE public.consent_records c
  SET consent_status = 'withdrawn',
      withdrawn_at = v_db_now,
      withdrawal_reason = v_reason
  WHERE c.id = v_target.id
  RETURNING c.* INTO v_updated;

  -- Immediately revoke all active student auth sessions without altering exam deadlines.
  UPDATE public.auth_sessions s
  SET revoked_at = v_db_now,
      revoked_reason = 'CONSENT_WITHDRAWN'
  WHERE s.user_id = p_student_user_id
    AND s.revoked_at IS NULL;

  INSERT INTO public.account_recovery_events (
    target_user_id,
    actor_user_id,
    event_type,
    verification_context,
    metadata_json,
    created_at
  ) VALUES (
    p_student_user_id,
    p_guardian_user_id,
    'CONSENT_WITHDRAWN',
    'guardian_authenticated',
    CASE
      WHEN v_reason IS NOT NULL THEN jsonb_build_object('reason', v_reason)
      ELSE '{}'::jsonb
    END,
    v_db_now
  );

  RETURN QUERY
  SELECT
    v_updated.id,
    v_updated.student_user_id,
    v_updated.guardian_user_id,
    v_updated.consent_version,
    v_updated.verification_method,
    v_updated.legal_assurance_level,
    v_updated.consent_status,
    v_updated.granted_at,
    v_updated.withdrawn_at,
    v_updated.withdrawal_reason,
    v_updated.evidence_metadata_json;
END;
$$;

REVOKE ALL ON FUNCTION public.withdraw_child_consent_tx(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_child_consent_tx(UUID, UUID, TEXT) TO service_role;

COMMIT;
