-- Migration: 007_student_auth_and_pin_rpcs.sql
-- Description: Phase 2.3a Student Username + PIN Authentication Core:
--   - HMAC-keyed server-only auth_rate_limits table (never storing raw usernames or IPs)
--   - Transactional RPCs for guardian credential setup/PIN reset/unlock (without altering active attempts)
--   - Transactional student login failure/lockout, session issuance, revalidation, atomic rotation & revocation
-- Security: RLS enabled + all client privileges revoked; SECURITY DEFINER with locked search_path;
--   service_role execution only after app-layer authentication, RBAC, and ownership verification.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. public.auth_rate_limits (Server-side HMAC digests ONLY; zero raw PII/IP)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key TEXT PRIMARY KEY CHECK (bucket_key ~ '^(ip|acct|pair):[0-9a-f]{64}$'),
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at
  ON public.auth_rate_limits (updated_at);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.auth_rate_limits TO service_role;

-- ============================================================================
-- 2. consume_auth_rate_limit_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.consume_auth_rate_limit_tx(
  p_bucket_key TEXT,
  p_max_attempts INT,
  p_window_seconds INT,
  p_block_seconds INT
)
RETURNS TABLE (
  allowed BOOLEAN,
  remaining_attempts INT,
  retry_after_seconds INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_row public.auth_rate_limits%ROWTYPE;
  v_next_count INT;
  v_blocked_until TIMESTAMPTZ;
BEGIN
  IF p_bucket_key IS NULL OR p_bucket_key !~ '^(ip|acct|pair):[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Rate-limit bucket_key must be an HMAC digest prefixed with ip:, acct:, or pair:' USING ERRCODE = 'P0400';
  END IF;
  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_block_seconds IS NULL OR p_block_seconds < 1 THEN
    RAISE EXCEPTION 'Invalid rate-limit window parameters' USING ERRCODE = 'P0400';
  END IF;

  INSERT INTO public.auth_rate_limits (bucket_key, attempt_count, window_started_at, blocked_until, updated_at)
  VALUES (p_bucket_key, 0, clock_timestamp(), NULL, clock_timestamp())
  ON CONFLICT ON CONSTRAINT auth_rate_limits_pkey DO NOTHING;

  SELECT rl.* INTO v_row
  FROM public.auth_rate_limits rl
  WHERE rl.bucket_key = p_bucket_key
  FOR UPDATE;

  v_db_now := clock_timestamp();

  IF v_row.blocked_until IS NOT NULL AND v_db_now < v_row.blocked_until THEN
    RETURN QUERY
    SELECT
      false,
      0,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.blocked_until - v_db_now)))::INT);
    RETURN;
  END IF;

  IF v_row.blocked_until IS NOT NULL AND v_db_now >= v_row.blocked_until THEN
    v_row.attempt_count := 0;
    v_row.window_started_at := v_db_now;
    v_row.blocked_until := NULL;
  ELSIF v_db_now >= v_row.window_started_at + make_interval(secs => p_window_seconds) THEN
    v_row.attempt_count := 0;
    v_row.window_started_at := v_db_now;
    v_row.blocked_until := NULL;
  END IF;

  v_next_count := v_row.attempt_count + 1;
  IF v_next_count > p_max_attempts THEN
    v_blocked_until := v_db_now + make_interval(secs => p_block_seconds);
    UPDATE public.auth_rate_limits rl
    SET attempt_count = v_next_count,
        window_started_at = v_row.window_started_at,
        blocked_until = v_blocked_until,
        updated_at = v_db_now
    WHERE rl.bucket_key = p_bucket_key;

    RETURN QUERY SELECT false, 0, p_block_seconds;
    RETURN;
  END IF;

  UPDATE public.auth_rate_limits rl
  SET attempt_count = v_next_count,
      window_started_at = v_row.window_started_at,
      blocked_until = NULL,
      updated_at = v_db_now
  WHERE rl.bucket_key = p_bucket_key;

  RETURN QUERY SELECT true, GREATEST(0, p_max_attempts - v_next_count), 0;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_auth_rate_limit_tx(TEXT, INT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_auth_rate_limit_tx(TEXT, INT, INT, INT) TO service_role;

-- ============================================================================
-- 3. set_student_credentials_tx (Guardian provisioning & PIN reset + session revoke)
--    Never alters active user_attempts deadlines or lifecycle states.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_student_credentials_tx(
  p_guardian_user_id UUID,
  p_student_user_id UUID,
  p_username TEXT,
  p_pin_hash TEXT,
  p_pin_reset_required BOOLEAN DEFAULT false,
  p_activate_if_eligible BOOLEAN DEFAULT false,
  p_allow_provisional BOOLEAN DEFAULT false
)
RETURNS TABLE (
  student_user_id UUID,
  username TEXT,
  pin_updated_at TIMESTAMPTZ,
  pin_reset_required BOOLEAN,
  failed_pin_attempts INT,
  locked_until TIMESTAMPTZ,
  revoked_session_count INT,
  student_account_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_username TEXT;
  v_link public.guardian_student_links%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_consent public.consent_records%ROWTYPE;
  v_cred_exists BOOLEAN := false;
  v_cred public.student_credentials%ROWTYPE;
  v_revoked_count INT := 0;
  v_consent_ok BOOLEAN := false;
BEGIN
  IF p_guardian_user_id IS NULL OR p_student_user_id IS NULL THEN
    RAISE EXCEPTION 'Guardian and student IDs are required' USING ERRCODE = 'P0400';
  END IF;

  v_username := LOWER(btrim(COALESCE(p_username, '')));
  IF v_username = '' THEN
    RAISE EXCEPTION 'Normalized username is required' USING ERRCODE = 'P0400';
  END IF;

  IF p_pin_hash IS NULL OR p_pin_hash !~ '^\$argon2id\$.+' THEN
    RAISE EXCEPTION 'Student credential requires a valid Argon2id PHC hash' USING ERRCODE = 'P0400';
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
    RAISE EXCEPTION 'Guardian is not authorized to manage credentials for this student' USING ERRCODE = 'P0403';
  END IF;

  SELECT p.* INTO v_student
  FROM public.profiles p
  WHERE p.id = p_student_user_id
    AND p.account_type = 'student'
  FOR UPDATE;

  IF NOT FOUND OR v_student.account_status IN ('deactivated', 'erased', 'suspended') THEN
    RAISE EXCEPTION 'Student profile is inactive or unavailable' USING ERRCODE = 'P0403';
  END IF;

  v_db_now := clock_timestamp();

  SELECT c.* INTO v_consent
  FROM public.consent_records c
  WHERE c.student_user_id = p_student_user_id
    AND c.guardian_user_id = p_guardian_user_id
  ORDER BY c.granted_at DESC
  LIMIT 1;

  IF FOUND AND v_consent.consent_status = 'granted' AND (
    v_consent.legal_assurance_level = 'statutory_dpdp_verified'
    OR (p_allow_provisional AND v_consent.legal_assurance_level = 'provisional_non_statutory')
  ) THEN
    v_consent_ok := true;
  END IF;

  IF p_activate_if_eligible AND NOT v_consent_ok THEN
    RAISE EXCEPTION 'Eligible parental consent is required before activating student credentials' USING ERRCODE = 'P0403';
  END IF;

  IF p_activate_if_eligible AND v_consent_ok AND v_student.account_status = 'pending_consent' THEN
    UPDATE public.profiles p
    SET account_status = 'active',
        updated_at = v_db_now
    WHERE p.id = p_student_user_id
    RETURNING p.* INTO v_student;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.student_credentials sc WHERE sc.student_user_id = p_student_user_id
  ) INTO v_cred_exists;

  IF v_cred_exists THEN
    UPDATE public.student_credentials sc
    SET username = v_username,
        pin_hash = p_pin_hash,
        pin_updated_at = v_db_now,
        pin_reset_required = COALESCE(p_pin_reset_required, false),
        failed_pin_attempts = 0,
        last_failed_at = NULL,
        locked_until = NULL,
        updated_at = v_db_now
    WHERE sc.student_user_id = p_student_user_id
    RETURNING sc.* INTO v_cred;

    UPDATE public.auth_sessions s
    SET revoked_at = v_db_now,
        revoked_reason = 'PIN_RESET'
    WHERE s.user_id = p_student_user_id
      AND s.revoked_at IS NULL;

    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;
  ELSE
    INSERT INTO public.student_credentials (
      student_user_id,
      username,
      pin_hash,
      pin_updated_at,
      pin_reset_required,
      failed_pin_attempts,
      last_failed_at,
      locked_until,
      created_at,
      updated_at
    ) VALUES (
      p_student_user_id,
      v_username,
      p_pin_hash,
      v_db_now,
      COALESCE(p_pin_reset_required, false),
      0,
      NULL,
      NULL,
      v_db_now,
      v_db_now
    )
    RETURNING * INTO v_cred;
  END IF;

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
    'PIN_RESET',
    'guardian_authenticated',
    jsonb_build_object(
      'action', CASE WHEN v_cred_exists THEN 'pin_reset' ELSE 'initial_setup' END,
      'revokedSessions', v_revoked_count
    ),
    v_db_now
  );

  RETURN QUERY
  SELECT
    v_cred.student_user_id,
    v_cred.username,
    v_cred.pin_updated_at,
    v_cred.pin_reset_required,
    v_cred.failed_pin_attempts,
    v_cred.locked_until,
    v_revoked_count,
    v_student.account_status;
END;
$$;

REVOKE ALL ON FUNCTION public.set_student_credentials_tx(UUID, UUID, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_student_credentials_tx(UUID, UUID, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN) TO service_role;

-- ============================================================================
-- 4. guardian_unlock_student_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guardian_unlock_student_tx(
  p_guardian_user_id UUID,
  p_student_user_id UUID
)
RETURNS TABLE (
  student_user_id UUID,
  username TEXT,
  pin_updated_at TIMESTAMPTZ,
  pin_reset_required BOOLEAN,
  failed_pin_attempts INT,
  locked_until TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_link public.guardian_student_links%ROWTYPE;
  v_cred public.student_credentials%ROWTYPE;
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
    RAISE EXCEPTION 'Guardian is not authorized to unlock this student account' USING ERRCODE = 'P0403';
  END IF;

  v_db_now := clock_timestamp();

  UPDATE public.student_credentials sc
  SET failed_pin_attempts = 0,
      last_failed_at = NULL,
      locked_until = NULL,
      updated_at = v_db_now
  WHERE sc.student_user_id = p_student_user_id
  RETURNING sc.* INTO v_cred;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student credentials not found' USING ERRCODE = 'P0404';
  END IF;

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
    'UNLOCK',
    'guardian_authenticated',
    '{}'::jsonb,
    v_db_now
  );

  RETURN QUERY
  SELECT
    v_cred.student_user_id,
    v_cred.username,
    v_cred.pin_updated_at,
    v_cred.pin_reset_required,
    v_cred.failed_pin_attempts,
    v_cred.locked_until;
END;
$$;

REVOKE ALL ON FUNCTION public.guardian_unlock_student_tx(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guardian_unlock_student_tx(UUID, UUID) TO service_role;

-- ============================================================================
-- 5. record_student_login_outcome_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_student_login_outcome_tx(
  p_student_user_id UUID,
  p_success BOOLEAN,
  p_max_failed_attempts INT DEFAULT 5,
  p_lockout_minutes INT DEFAULT 15
)
RETURNS TABLE (
  failed_pin_attempts INT,
  locked_until TIMESTAMPTZ,
  is_locked BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_cred public.student_credentials%ROWTYPE;
  v_next_failures INT;
  v_next_locked_until TIMESTAMPTZ;
BEGIN
  SELECT sc.* INTO v_cred
  FROM public.student_credentials sc
  WHERE sc.student_user_id = p_student_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student credentials not found' USING ERRCODE = 'P0404';
  END IF;

  v_db_now := clock_timestamp();

  IF p_success THEN
    UPDATE public.student_credentials sc
    SET failed_pin_attempts = 0,
        last_failed_at = NULL,
        locked_until = NULL,
        updated_at = v_db_now
    WHERE sc.student_user_id = p_student_user_id;

    RETURN QUERY SELECT 0, NULL::TIMESTAMPTZ, false;
    RETURN;
  END IF;

  IF v_cred.locked_until IS NOT NULL AND v_db_now < v_cred.locked_until THEN
    UPDATE public.student_credentials sc
    SET last_failed_at = v_db_now,
        updated_at = v_db_now
    WHERE sc.student_user_id = p_student_user_id;

    RETURN QUERY SELECT v_cred.failed_pin_attempts, v_cred.locked_until, true;
    RETURN;
  END IF;

  IF v_cred.locked_until IS NOT NULL AND v_db_now >= v_cred.locked_until THEN
    v_next_failures := 1;
  ELSE
    v_next_failures := v_cred.failed_pin_attempts + 1;
  END IF;

  IF v_next_failures >= p_max_failed_attempts THEN
    v_next_locked_until := v_db_now + make_interval(mins => p_lockout_minutes);
  ELSE
    v_next_locked_until := NULL;
  END IF;

  UPDATE public.student_credentials sc
  SET failed_pin_attempts = v_next_failures,
      last_failed_at = v_db_now,
      locked_until = v_next_locked_until,
      updated_at = v_db_now
  WHERE sc.student_user_id = p_student_user_id;

  RETURN QUERY SELECT v_next_failures, v_next_locked_until, (v_next_locked_until IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.record_student_login_outcome_tx(UUID, BOOLEAN, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_student_login_outcome_tx(UUID, BOOLEAN, INT, INT) TO service_role;

-- ============================================================================
-- 6. issue_student_session_tx (Revalidates account_status, role, and consent)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.issue_student_session_tx(
  p_student_user_id UUID,
  p_session_kind TEXT,
  p_token_hash TEXT,
  p_ttl_minutes INT,
  p_device_label TEXT DEFAULT NULL,
  p_allow_provisional BOOLEAN DEFAULT false
)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  account_type TEXT,
  session_kind TEXT,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  device_label TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_student public.profiles%ROWTYPE;
  v_has_role BOOLEAN := false;
  v_consent public.consent_records%ROWTYPE;
  v_session public.auth_sessions%ROWTYPE;
BEGIN
  IF p_session_kind NOT IN ('student_web', 'student_mobile_future') THEN
    RAISE EXCEPTION 'Invalid student session_kind %', p_session_kind USING ERRCODE = 'P0400';
  END IF;
  IF p_ttl_minutes IS NULL OR p_ttl_minutes < 1 THEN
    RAISE EXCEPTION 'Session ttl_minutes must be positive' USING ERRCODE = 'P0400';
  END IF;

  SELECT p.* INTO v_student
  FROM public.profiles p
  WHERE p.id = p_student_user_id
  FOR SHARE;

  IF NOT FOUND OR v_student.account_type IS DISTINCT FROM 'student' OR v_student.account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Active student profile required to issue session' USING ERRCODE = 'P0403';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p_student_user_id AND ur.role = 'student'
  ) INTO v_has_role;
  IF NOT v_has_role THEN
    RAISE EXCEPTION 'Student role assignment required' USING ERRCODE = 'P0403';
  END IF;

  SELECT c.* INTO v_consent
  FROM public.consent_records c
  WHERE c.student_user_id = p_student_user_id
  ORDER BY c.granted_at DESC
  LIMIT 1;

  IF NOT FOUND OR v_consent.consent_status IS DISTINCT FROM 'granted' OR NOT (
    v_consent.legal_assurance_level = 'statutory_dpdp_verified'
    OR (p_allow_provisional AND v_consent.legal_assurance_level = 'provisional_non_statutory')
  ) THEN
    RAISE EXCEPTION 'Valid active parental consent required' USING ERRCODE = 'P0403';
  END IF;

  v_db_now := clock_timestamp();

  UPDATE public.student_credentials sc
  SET failed_pin_attempts = 0,
      last_failed_at = NULL,
      locked_until = NULL,
      updated_at = v_db_now
  WHERE sc.student_user_id = p_student_user_id;

  INSERT INTO public.auth_sessions (
    user_id,
    session_kind,
    token_hash,
    issued_at,
    expires_at,
    last_seen_at,
    device_label,
    created_at
  ) VALUES (
    p_student_user_id,
    p_session_kind,
    p_token_hash,
    v_db_now,
    v_db_now + make_interval(mins => p_ttl_minutes),
    v_db_now,
    NULLIF(btrim(p_device_label), ''),
    v_db_now
  )
  RETURNING * INTO v_session;

  RETURN QUERY
  SELECT
    v_session.id,
    v_session.user_id,
    v_student.account_type,
    v_session.session_kind,
    v_session.issued_at,
    v_session.expires_at,
    v_session.last_seen_at,
    v_session.device_label;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_student_session_tx(UUID, TEXT, TEXT, INT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_student_session_tx(UUID, TEXT, TEXT, INT, TEXT, BOOLEAN) TO service_role;

-- ============================================================================
-- 7. validate_student_session_by_hash_tx (Revalidates session, account, role & consent)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.validate_student_session_by_hash_tx(
  p_token_hash TEXT,
  p_allow_provisional BOOLEAN DEFAULT false
)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  account_type TEXT,
  session_kind TEXT,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  device_label TEXT,
  display_name TEXT,
  target_class INT,
  account_status TEXT,
  consent_status TEXT,
  legal_assurance_level TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_session public.auth_sessions%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_has_role BOOLEAN := false;
  v_consent public.consent_records%ROWTYPE;
BEGIN
  SELECT s.* INTO v_session
  FROM public.auth_sessions s
  WHERE s.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student authentication session not found' USING ERRCODE = 'P0401';
  END IF;

  v_db_now := clock_timestamp();

  IF v_session.session_kind NOT IN ('student_web', 'student_mobile_future') THEN
    RAISE EXCEPTION 'Session is not a student authentication session' USING ERRCODE = 'P0403';
  END IF;

  IF v_session.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Student authentication session has been revoked' USING ERRCODE = 'P0401';
  END IF;

  IF v_db_now >= v_session.expires_at THEN
    RAISE EXCEPTION 'Student authentication session has expired' USING ERRCODE = 'P0401';
  END IF;

  SELECT p.* INTO v_student
  FROM public.profiles p
  WHERE p.id = v_session.user_id
  FOR SHARE;

  IF NOT FOUND OR v_student.account_type IS DISTINCT FROM 'student' OR v_student.account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Student account is inactive or unavailable' USING ERRCODE = 'P0403';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_student.id AND ur.role = 'student'
  ) INTO v_has_role;
  IF NOT v_has_role THEN
    RAISE EXCEPTION 'Student role is required' USING ERRCODE = 'P0403';
  END IF;

  SELECT c.* INTO v_consent
  FROM public.consent_records c
  WHERE c.student_user_id = v_student.id
  ORDER BY c.granted_at DESC
  LIMIT 1;

  IF NOT FOUND OR v_consent.consent_status IS DISTINCT FROM 'granted' OR NOT (
    v_consent.legal_assurance_level = 'statutory_dpdp_verified'
    OR (p_allow_provisional AND v_consent.legal_assurance_level = 'provisional_non_statutory')
  ) THEN
    RAISE EXCEPTION 'Active eligible parental consent is required' USING ERRCODE = 'P0403';
  END IF;

  UPDATE public.auth_sessions s
  SET last_seen_at = v_db_now
  WHERE s.id = v_session.id
  RETURNING s.* INTO v_session;

  RETURN QUERY
  SELECT
    v_session.id,
    v_session.user_id,
    v_student.account_type,
    v_session.session_kind,
    v_session.issued_at,
    v_session.expires_at,
    v_session.last_seen_at,
    v_session.device_label,
    v_student.display_name,
    v_student.target_class,
    v_student.account_status,
    v_consent.consent_status,
    v_consent.legal_assurance_level;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_student_session_by_hash_tx(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_student_session_by_hash_tx(TEXT, BOOLEAN) TO service_role;

-- ============================================================================
-- 8. rotate_student_session_tx (Atomic FOR UPDATE rotation + concurrent race protection)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rotate_student_session_tx(
  p_old_token_hash TEXT,
  p_new_token_hash TEXT,
  p_ttl_minutes INT,
  p_device_label TEXT DEFAULT NULL,
  p_allow_provisional BOOLEAN DEFAULT false
)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  account_type TEXT,
  session_kind TEXT,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  device_label TEXT,
  display_name TEXT,
  target_class INT,
  account_status TEXT,
  consent_status TEXT,
  legal_assurance_level TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_old public.auth_sessions%ROWTYPE;
  v_new public.auth_sessions%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_has_role BOOLEAN := false;
  v_consent public.consent_records%ROWTYPE;
BEGIN
  IF p_ttl_minutes IS NULL OR p_ttl_minutes < 1 THEN
    RAISE EXCEPTION 'Session ttl_minutes must be positive' USING ERRCODE = 'P0400';
  END IF;
  IF p_new_token_hash IS NULL OR p_new_token_hash = p_old_token_hash THEN
    RAISE EXCEPTION 'Rotated token hash must be distinct and non-null' USING ERRCODE = 'P0400';
  END IF;

  SELECT s.* INTO v_old
  FROM public.auth_sessions s
  WHERE s.token_hash = p_old_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found for rotation' USING ERRCODE = 'P0401';
  END IF;

  v_db_now := clock_timestamp();

  IF v_old.session_kind NOT IN ('student_web', 'student_mobile_future') THEN
    RAISE EXCEPTION 'Only student sessions can be rotated via student rotation' USING ERRCODE = 'P0403';
  END IF;

  IF v_old.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Session has already been revoked or rotated' USING ERRCODE = 'P0401';
  END IF;

  IF v_db_now >= v_old.expires_at THEN
    RAISE EXCEPTION 'Expired session cannot be rotated' USING ERRCODE = 'P0401';
  END IF;

  SELECT p.* INTO v_student
  FROM public.profiles p
  WHERE p.id = v_old.user_id
  FOR SHARE;

  IF NOT FOUND OR v_student.account_type IS DISTINCT FROM 'student' OR v_student.account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Student account is inactive' USING ERRCODE = 'P0403';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_student.id AND ur.role = 'student'
  ) INTO v_has_role;
  IF NOT v_has_role THEN
    RAISE EXCEPTION 'Student role is required' USING ERRCODE = 'P0403';
  END IF;

  SELECT c.* INTO v_consent
  FROM public.consent_records c
  WHERE c.student_user_id = v_student.id
  ORDER BY c.granted_at DESC
  LIMIT 1;

  IF NOT FOUND OR v_consent.consent_status IS DISTINCT FROM 'granted' OR NOT (
    v_consent.legal_assurance_level = 'statutory_dpdp_verified'
    OR (p_allow_provisional AND v_consent.legal_assurance_level = 'provisional_non_statutory')
  ) THEN
    RAISE EXCEPTION 'Active eligible parental consent required for session rotation' USING ERRCODE = 'P0403';
  END IF;

  UPDATE public.auth_sessions s
  SET revoked_at = v_db_now,
      revoked_reason = 'DEVICE_REVOKED'
  WHERE s.id = v_old.id;

  INSERT INTO public.auth_sessions (
    user_id,
    session_kind,
    token_hash,
    issued_at,
    expires_at,
    last_seen_at,
    device_label,
    created_at
  ) VALUES (
    v_old.user_id,
    v_old.session_kind,
    p_new_token_hash,
    v_db_now,
    v_db_now + make_interval(mins => p_ttl_minutes),
    v_db_now,
    COALESCE(NULLIF(btrim(p_device_label), ''), v_old.device_label),
    v_db_now
  )
  RETURNING * INTO v_new;

  RETURN QUERY
  SELECT
    v_new.id,
    v_new.user_id,
    v_student.account_type,
    v_new.session_kind,
    v_new.issued_at,
    v_new.expires_at,
    v_new.last_seen_at,
    v_new.device_label,
    v_student.display_name,
    v_student.target_class,
    v_student.account_status,
    v_consent.consent_status,
    v_consent.legal_assurance_level;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_student_session_tx(TEXT, TEXT, INT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_student_session_tx(TEXT, TEXT, INT, TEXT, BOOLEAN) TO service_role;

-- ============================================================================
-- 9. revoke_student_session_by_hash_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.revoke_student_session_by_hash_tx(
  p_token_hash TEXT,
  p_reason TEXT DEFAULT 'LOGOUT'
)
RETURNS TABLE (
  session_revoked BOOLEAN,
  already_expired_or_revoked BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_sess public.auth_sessions%ROWTYPE;
BEGIN
  IF p_reason NOT IN ('LOGOUT', 'PIN_RESET', 'CONSENT_WITHDRAWN', 'DEACTIVATED', 'DEVICE_REVOKED', 'ADMIN_ACTION', 'EXPIRED') THEN
    RAISE EXCEPTION 'Invalid revocation reason %', p_reason USING ERRCODE = 'P0400';
  END IF;

  SELECT s.* INTO v_sess
  FROM public.auth_sessions s
  WHERE s.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  v_db_now := clock_timestamp();

  IF v_sess.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, true;
    RETURN;
  END IF;

  IF v_db_now >= v_sess.expires_at THEN
    UPDATE public.auth_sessions s
    SET revoked_at = v_db_now,
        revoked_reason = 'EXPIRED'
    WHERE s.id = v_sess.id;
    RETURN QUERY SELECT false, true;
    RETURN;
  END IF;

  UPDATE public.auth_sessions s
  SET revoked_at = v_db_now,
      revoked_reason = p_reason
  WHERE s.id = v_sess.id;

  RETURN QUERY SELECT true, false;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_student_session_by_hash_tx(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_student_session_by_hash_tx(TEXT, TEXT) TO service_role;

COMMIT;
