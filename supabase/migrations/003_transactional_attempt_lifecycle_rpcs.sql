-- Migration: 003_transactional_attempt_lifecycle_rpcs.sql
-- Description: Transactional RPCs for concurrency-safe attempt start/resume,
--   monotonic versioned response synchronization, and atomic submission + evaluation persistence.
--   All timestamps and deadline evaluations use PostgreSQL authoritative clock_timestamp().
--   Preserves Stage A compatibility (Stage B RLS lockdown remains deferred).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Concurrency-safe start/resume active attempt transaction (DB clock)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.start_or_resume_attempt_tx(
  p_user_id UUID,
  p_paper_identifier TEXT,
  p_new_attempt_id UUID,
  p_new_session_token TEXT
)
RETURNS TABLE (
  attempt_id UUID,
  paper_id UUID,
  status TEXT,
  started_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  duration_minutes INT,
  active_session_token TEXT,
  responses JSONB,
  palette_status JSONB,
  last_sync_version INT,
  resumed BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_paper RECORD;
  v_paper_found BOOLEAN := false;
  v_existing public.user_attempts%ROWTYPE;
  v_expires_at TIMESTAMPTZ;
  v_session_token TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user ID is required' USING ERRCODE = 'P0401';
  END IF;

  v_session_token := NULLIF(btrim(p_new_session_token), '');
  IF v_session_token IS NULL THEN
    RAISE EXCEPTION 'active_session_token must be non-null and non-empty' USING ERRCODE = 'P0400';
  END IF;

  -- Resolve published test_paper either by UUID or via exam slug
  IF p_paper_identifier ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT tp.id, tp.duration_minutes, tp.total_marks
    INTO v_paper
    FROM public.test_papers tp
    WHERE tp.id = p_paper_identifier::uuid
      AND tp.is_published = true
    LIMIT 1;
    v_paper_found := FOUND;
  END IF;

  IF NOT v_paper_found THEN
    SELECT tp.id, tp.duration_minutes, tp.total_marks
    INTO v_paper
    FROM public.exams e
    JOIN public.test_papers tp ON tp.exam_id = e.id
    WHERE e.slug = btrim(p_paper_identifier)
      AND tp.is_published = true
    ORDER BY tp.created_at DESC
    LIMIT 1;
    v_paper_found := FOUND;
  END IF;

  IF NOT v_paper_found THEN
    RAISE EXCEPTION 'Published paper "%" not found', p_paper_identifier USING ERRCODE = 'P0404';
  END IF;

  -- Serialize concurrent start requests for the same (user_id, paper_id)
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':' || v_paper.id::text, 0)
  );

  SELECT ua.*
  INTO v_existing
  FROM public.user_attempts ua
  WHERE ua.user_id = p_user_id
    AND ua.paper_id = v_paper.id
    AND ua.status IN ('CREATED', 'IN_PROGRESS')
  ORDER BY ua.created_at DESC
  LIMIT 1
  FOR UPDATE;

  -- Sample authoritative DB clock ONLY AFTER advisory + row locks are held
  v_db_now := clock_timestamp();

  IF FOUND THEN
    IF v_existing.status = 'CREATED' THEN
      v_expires_at := v_db_now + make_interval(mins => GREATEST(v_paper.duration_minutes, 1));
      UPDATE public.user_attempts
      SET
        status = 'IN_PROGRESS',
        started_at = v_db_now,
        expires_at = v_expires_at,
        active_session_token = v_session_token
      WHERE id = v_existing.id
      RETURNING * INTO v_existing;
    END IF;

    RETURN QUERY SELECT
      v_existing.id,
      v_existing.paper_id,
      v_existing.status,
      v_existing.started_at,
      v_existing.expires_at,
      v_paper.duration_minutes,
      v_existing.active_session_token,
      v_existing.responses,
      v_existing.palette_status,
      v_existing.last_sync_version,
      true;
    RETURN;
  END IF;

  v_expires_at := v_db_now + make_interval(mins => GREATEST(v_paper.duration_minutes, 1));

  INSERT INTO public.user_attempts (
    id,
    user_id,
    paper_id,
    status,
    started_at,
    expires_at,
    active_session_token,
    responses,
    palette_status,
    last_sync_version,
    score,
    max_score,
    is_submitted,
    created_at
  )
  VALUES (
    COALESCE(p_new_attempt_id, gen_random_uuid()),
    p_user_id,
    v_paper.id,
    'IN_PROGRESS',
    v_db_now,
    v_expires_at,
    v_session_token,
    '{}'::jsonb,
    '{}'::jsonb,
    0,
    0,
    v_paper.total_marks,
    false,
    v_db_now
  )
  RETURNING * INTO v_existing;

  RETURN QUERY SELECT
    v_existing.id,
    v_existing.paper_id,
    v_existing.status,
    v_existing.started_at,
    v_existing.expires_at,
    v_paper.duration_minutes,
    v_existing.active_session_token,
    v_existing.responses,
    v_existing.palette_status,
    v_existing.last_sync_version,
    false;
END;
$$;

-- ============================================================================
-- 2. Monotonic versioned & DB-deadline-enforced response synchronization
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_attempt_responses_tx(
  p_attempt_id UUID,
  p_user_id UUID,
  p_session_token TEXT,
  p_expected_sync_version INT,
  p_responses JSONB,
  p_palette_status JSONB
)
RETURNS TABLE (
  attempt_id UUID,
  last_sync_version INT,
  synced_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_attempt public.user_attempts%ROWTYPE;
  v_caller_token TEXT := NULLIF(btrim(p_session_token), '');
BEGIN
  SELECT * INTO v_attempt
  FROM public.user_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found', p_attempt_id USING ERRCODE = 'P0404';
  END IF;

  -- Sample authoritative DB clock ONLY AFTER row lock is acquired
  v_db_now := clock_timestamp();

  IF v_attempt.user_id IS NULL OR v_attempt.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Attempt ownership verification failed' USING ERRCODE = 'P0403';
  END IF;

  IF v_attempt.status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Cannot sync responses when attempt status is %', v_attempt.status
      USING ERRCODE = 'P0409';
  END IF;

  IF v_attempt.expires_at IS NULL OR v_db_now >= v_attempt.expires_at THEN
    RAISE EXCEPTION 'Attempt deadline has expired' USING ERRCODE = 'P0422';
  END IF;

  IF NULLIF(btrim(v_attempt.active_session_token), '') IS NULL THEN
    RAISE EXCEPTION 'Attempt has no active session token' USING ERRCODE = 'P0409';
  END IF;

  IF v_caller_token IS NULL OR v_attempt.active_session_token IS DISTINCT FROM v_caller_token THEN
    RAISE EXCEPTION 'Attempt session token mismatch' USING ERRCODE = 'P0409';
  END IF;

  IF p_expected_sync_version IS NULL
     OR p_expected_sync_version < 0
     OR v_attempt.last_sync_version IS DISTINCT FROM p_expected_sync_version THEN
    RAISE EXCEPTION 'Sync version conflict (expected %, current %)',
      p_expected_sync_version, v_attempt.last_sync_version
      USING ERRCODE = 'P0409';
  END IF;

  UPDATE public.user_attempts
  SET
    responses = COALESCE(p_responses, '{}'::jsonb),
    palette_status = COALESCE(p_palette_status, '{}'::jsonb),
    last_sync_version = v_attempt.last_sync_version + 1
  WHERE id = p_attempt_id
  RETURNING * INTO v_attempt;

  RETURN QUERY SELECT
    v_attempt.id,
    v_attempt.last_sync_version,
    v_db_now,
    v_attempt.expires_at;
END;
$$;

-- ============================================================================
-- 3. Atomic submission, evaluation, items & attempt finalization RPC (DB clock)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.finalize_attempt_submission_and_evaluation_tx(
  p_attempt_id UUID,
  p_actor_user_id UUID,
  p_session_token TEXT,
  p_idempotency_key TEXT,
  p_request_hash TEXT,
  p_submission_reason TEXT,
  p_responses JSONB,
  p_palette_status JSONB,
  p_total_score NUMERIC,
  p_raw_score NUMERIC,
  p_max_score NUMERIC,
  p_percentage NUMERIC,
  p_accuracy NUMERIC,
  p_correct_count INT,
  p_incorrect_count INT,
  p_unanswered_count INT,
  p_section_breakdown JSONB,
  p_evaluation_items JSONB
)
RETURNS TABLE (
  outcome TEXT,
  evaluation_id UUID,
  attempt_id UUID,
  status TEXT,
  started_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  evaluated_at TIMESTAMPTZ,
  submission_reason TEXT,
  score NUMERIC,
  max_score NUMERIC
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_attempt public.user_attempts%ROWTYPE;
  v_caller_token TEXT := NULLIF(btrim(p_session_token), '');
  v_eval_id UUID;
  v_effective_responses JSONB;
  v_effective_palette JSONB;
  v_eval_at TIMESTAMPTZ;
BEGIN
  IF NULLIF(btrim(p_idempotency_key), '') IS NULL OR NULLIF(btrim(p_request_hash), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_key and request_hash are required' USING ERRCODE = 'P0400';
  END IF;

  IF p_submission_reason IS NULL OR p_submission_reason NOT IN ('USER_SUBMITTED', 'TIME_EXPIRED') THEN
    RAISE EXCEPTION 'Invalid submission_reason: %', p_submission_reason USING ERRCODE = 'P0400';
  END IF;

  SELECT * INTO v_attempt
  FROM public.user_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found', p_attempt_id USING ERRCODE = 'P0404';
  END IF;

  -- Sample authoritative DB clock ONLY AFTER row lock is acquired
  v_db_now := clock_timestamp();

  IF v_attempt.user_id IS NULL OR v_attempt.user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Attempt ownership verification failed' USING ERRCODE = 'P0403';
  END IF;

  -- Reject reusing an existing user idempotency key on another attempt
  IF EXISTS (
    SELECT 1 FROM public.user_attempts ua
    WHERE ua.user_id = p_actor_user_id
      AND ua.submit_idempotency_key = p_idempotency_key
      AND ua.id <> p_attempt_id
  ) THEN
    RAISE EXCEPTION 'Idempotency key already used on a different attempt' USING ERRCODE = 'P0409';
  END IF;

  -- Replay or conflict when already EVALUATED
  IF v_attempt.status = 'EVALUATED' THEN
    IF v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted and evaluated' USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload' USING ERRCODE = 'P0409';
    END IF;

    SELECT ae.id INTO v_eval_id
    FROM public.attempt_evaluations ae
    WHERE ae.attempt_id = p_attempt_id AND ae.is_current = true
    LIMIT 1;

    RETURN QUERY SELECT
      'REPLAY_EVALUATED'::text,
      v_eval_id,
      v_attempt.id,
      v_attempt.status,
      v_attempt.started_at,
      v_attempt.expires_at,
      v_attempt.submitted_at,
      v_attempt.evaluated_at,
      v_attempt.submission_reason,
      v_attempt.score,
      v_attempt.max_score;
    RETURN;
  END IF;

  -- Validate and execute IN_PROGRESS -> SUBMITTED inside the locked transaction
  IF v_attempt.status = 'IN_PROGRESS' THEN
    IF v_attempt.expires_at IS NULL THEN
      RAISE EXCEPTION 'Attempt expires_at is missing' USING ERRCODE = 'P0422';
    END IF;

    IF p_submission_reason = 'USER_SUBMITTED' THEN
      IF NOT (v_db_now < v_attempt.expires_at) THEN
        RAISE EXCEPTION 'Manual submission rejected at or after authoritative database deadline'
          USING ERRCODE = 'P0422';
      END IF;

      IF NULLIF(btrim(v_attempt.active_session_token), '') IS NULL THEN
        RAISE EXCEPTION 'Attempt has no active session token' USING ERRCODE = 'P0409';
      END IF;

      IF v_caller_token IS NULL OR v_attempt.active_session_token IS DISTINCT FROM v_caller_token THEN
        RAISE EXCEPTION 'Session token mismatch' USING ERRCODE = 'P0409';
      END IF;

      v_effective_responses := COALESCE(p_responses, '{}'::jsonb);
      v_effective_palette := COALESCE(p_palette_status, '{}'::jsonb);
    ELSE
      IF NOT (v_db_now >= v_attempt.expires_at) THEN
        RAISE EXCEPTION 'Expiry submission rejected before authoritative database deadline'
          USING ERRCODE = 'P0422';
      END IF;

      -- Zero grace period: evaluate strictly the last server-acknowledged response snapshot
      v_effective_responses := COALESCE(v_attempt.responses, '{}'::jsonb);
      v_effective_palette := COALESCE(v_attempt.palette_status, '{}'::jsonb);
    END IF;

    UPDATE public.user_attempts
    SET
      status = 'SUBMITTED',
      submitted_at = v_db_now,
      submission_reason = p_submission_reason,
      submit_idempotency_key = p_idempotency_key,
      submit_request_hash = p_request_hash,
      responses = v_effective_responses,
      palette_status = v_effective_palette,
      is_submitted = true,
      completed_at = v_db_now
    WHERE id = p_attempt_id
    RETURNING * INTO v_attempt;
  ELSIF v_attempt.status = 'SUBMITTED' THEN
    IF v_attempt.submit_idempotency_key IS NOT NULL
       AND v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted with different idempotency key'
        USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS NOT NULL
       AND v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload'
        USING ERRCODE = 'P0409';
    END IF;
  ELSE
    RAISE EXCEPTION 'Cannot submit attempt from status %', v_attempt.status
      USING ERRCODE = 'P0422';
  END IF;

  v_eval_at := GREATEST(clock_timestamp(), v_attempt.submitted_at);

  -- Persist evaluation revision 1 + all evaluation items + final attempt status atomically.
  -- Any failure rolls back the entire transaction cleanly.
  INSERT INTO public.attempt_evaluations (
    attempt_id,
    evaluation_revision,
    is_current,
    evaluation_reason,
    scoring_algorithm_version,
    total_score,
    raw_score,
    max_score,
    percentage,
    accuracy,
    correct_count,
    incorrect_count,
    unanswered_count,
    section_breakdown,
    triggered_by,
    evaluated_at
  )
  VALUES (
    p_attempt_id,
    1,
    true,
    'INITIAL_SUBMISSION',
    'assessment-v1',
    p_total_score,
    p_raw_score,
    p_max_score,
    p_percentage,
    p_accuracy,
    p_correct_count,
    p_incorrect_count,
    p_unanswered_count,
    COALESCE(p_section_breakdown, '[]'::jsonb),
    p_actor_user_id,
    v_eval_at
  )
  RETURNING id INTO v_eval_id;

  INSERT INTO public.attempt_evaluation_items (
    evaluation_id,
    question_id,
    answer_key_id,
    answer_key_revision,
    selected_option,
    status,
    is_correct,
    marks_awarded,
    max_marks
  )
  SELECT
    v_eval_id,
    x.question_id,
    x.answer_key_id,
    x.answer_key_revision,
    x.selected_option,
    x.status,
    x.is_correct,
    x.marks_awarded,
    x.max_marks
  FROM jsonb_to_recordset(COALESCE(p_evaluation_items, '[]'::jsonb)) AS x(
    question_id UUID,
    answer_key_id UUID,
    answer_key_revision INT,
    selected_option VARCHAR(10),
    status TEXT,
    is_correct BOOLEAN,
    marks_awarded NUMERIC,
    max_marks NUMERIC
  );

  UPDATE public.user_attempts
  SET
    status = 'EVALUATED',
    score = p_total_score,
    max_score = p_max_score,
    evaluated_at = v_eval_at
  WHERE id = p_attempt_id
  RETURNING * INTO v_attempt;

  RETURN QUERY SELECT
    'EVALUATED'::text,
    v_eval_id,
    v_attempt.id,
    v_attempt.status,
    v_attempt.started_at,
    v_attempt.expires_at,
    v_attempt.submitted_at,
    v_attempt.evaluated_at,
    v_attempt.submission_reason,
    v_attempt.score,
    v_attempt.max_score;
END;
$$;

-- Restrict RPC execution strictly to server-side service_role
REVOKE ALL ON FUNCTION public.start_or_resume_attempt_tx(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_or_resume_attempt_tx(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sync_attempt_responses_tx(UUID, UUID, TEXT, INT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_attempt_responses_tx(UUID, UUID, TEXT, INT, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_attempt_submission_and_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB,
  NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_attempt_submission_and_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB,
  NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB, JSONB
) TO service_role;

COMMIT;
