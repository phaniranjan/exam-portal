-- Rollback: 016_mock_start_resume_hardening_rollback.sql
-- Restores public.start_or_resume_attempt_tx() to its Migration 014 definition and
-- drops public.resume_existing_attempt_tx(). Safe/non-destructive (no table drops).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.resume_existing_attempt_tx(UUID, TEXT, UUID);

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
  v_pres RECORD;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user ID is required' USING ERRCODE = 'P0401';
  END IF;

  v_session_token := NULLIF(btrim(p_new_session_token), '');
  IF v_session_token IS NULL THEN
    RAISE EXCEPTION 'active_session_token must be non-null and non-empty' USING ERRCODE = 'P0400';
  END IF;

  IF p_paper_identifier ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT tp.id, tp.duration_minutes, tp.total_marks
    INTO v_paper
    FROM public.test_papers tp
    WHERE tp.id = p_paper_identifier::uuid
      AND tp.is_published = true
      AND tp.is_student_visible = true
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
      AND tp.is_student_visible = true
    ORDER BY tp.created_at DESC
    LIMIT 1;
    v_paper_found := FOUND;
  END IF;

  IF NOT v_paper_found THEN
    RAISE EXCEPTION 'Published paper "%" not found', p_paper_identifier USING ERRCODE = 'P0404';
  END IF;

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

  v_db_now := clock_timestamp();

  IF FOUND THEN
    IF v_existing.status = 'CREATED' THEN
      v_expires_at := v_db_now + make_interval(mins => GREATEST(v_paper.duration_minutes, 1));
      SELECT * INTO v_pres
      FROM public.build_attempt_question_presentation_snapshot(v_paper.id);

      UPDATE public.user_attempts
      SET
        status = 'IN_PROGRESS',
        started_at = v_db_now,
        expires_at = v_expires_at,
        active_session_token = v_session_token,
        question_order = COALESCE(question_order, v_pres.question_order),
        question_option_orders = COALESCE(question_option_orders, v_pres.question_option_orders)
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
  SELECT * INTO v_pres
  FROM public.build_attempt_question_presentation_snapshot(v_paper.id);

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
    question_order,
    question_option_orders,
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
    v_pres.question_order,
    v_pres.question_option_orders,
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

REVOKE ALL ON FUNCTION public.start_or_resume_attempt_tx(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_or_resume_attempt_tx(UUID, TEXT, UUID, TEXT) TO service_role;

COMMIT;
