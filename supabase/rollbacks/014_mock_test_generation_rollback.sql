-- Rollback: 014_mock_test_generation_rollback.sql
-- Guarded non-destructive rollback for Phase 3.1 Mock Test Generation Engine.
-- Refuses to drop schema if persisted mock blueprints, generated runs, mock papers,
-- attempt ordering snapshots, or version-pinned evaluation items exist.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.mock_test_blueprints) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted mock_test_blueprints records exist. Archive or export before rolling back.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.generated_paper_runs) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted generated_paper_runs records exist.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.test_paper_questions) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: persisted test_paper_questions records exist.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.test_papers WHERE paper_origin = 'GENERATED_MOCK') THEN
    RAISE EXCEPTION 'Refusing destructive rollback: GENERATED_MOCK test_papers exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_attempts
    WHERE question_order IS NOT NULL OR question_option_orders IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: user_attempts option-order snapshots exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.attempt_evaluation_items
    WHERE question_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: attempt_evaluation_items question_version_id links exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_logs
    WHERE action LIKE 'MOCK_BLUEPRINT_%' OR action LIKE 'GENERATED_MOCK_%'
  ) THEN
    RAISE EXCEPTION 'Refusing destructive rollback: mock generation audit logs exist in admin_audit_logs.';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.admin_transition_generated_mock_lifecycle_tx(UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.admin_record_mock_shortfall_run_tx(UUID, TEXT, UUID, TEXT, INT, JSONB, UUID[]);
DROP FUNCTION IF EXISTS public.admin_create_generated_mock_tx(UUID, TEXT, UUID, TEXT, INT, TEXT, JSONB, UUID[], JSONB);
DROP FUNCTION IF EXISTS public.admin_upsert_mock_blueprint_tx(
  UUID, TEXT, UUID, UUID, INT, TEXT, TEXT, TEXT, INT, NUMERIC, INT, NUMERIC, NUMERIC, BOOLEAN, TEXT, BOOLEAN, BOOLEAN, INT, BOOLEAN, BOOLEAN, JSONB, JSONB, JSONB
);
DROP FUNCTION IF EXISTS public.get_published_paper_questions(UUID);
DROP FUNCTION IF EXISTS public.build_attempt_question_presentation_snapshot(UUID);

-- Restore 008 list_published_paper_summaries()
CREATE OR REPLACE FUNCTION public.list_published_paper_summaries()
RETURNS TABLE (
  id UUID,
  exam_id UUID,
  exam_slug TEXT,
  exam_name TEXT,
  title TEXT,
  year INT,
  target_class INT,
  duration_minutes INT,
  total_marks NUMERIC,
  sections TEXT[],
  is_published BOOLEAN,
  question_count INT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT
    tp.id,
    tp.exam_id,
    e.slug AS exam_slug,
    e.name AS exam_name,
    tp.title,
    tp.year,
    tp.target_class,
    tp.duration_minutes,
    tp.total_marks,
    tp.sections,
    tp.is_published,
    COUNT(q.id)::INT AS question_count
  FROM public.test_papers tp
  LEFT JOIN public.exams e ON e.id = tp.exam_id
  LEFT JOIN public.questions q ON q.paper_id = tp.id
  WHERE tp.is_published = true
  GROUP BY
    tp.id,
    tp.exam_id,
    e.slug,
    e.name,
    tp.title,
    tp.year,
    tp.target_class,
    tp.duration_minutes,
    tp.total_marks,
    tp.sections,
    tp.is_published
  ORDER BY tp.year DESC, tp.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.list_published_paper_summaries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_published_paper_summaries() TO anon, authenticated, service_role;

-- Restore 003 start_or_resume_attempt_tx / finalize_attempt_submission_and_evaluation_tx behavior cleanly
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
    id, user_id, paper_id, status, started_at, expires_at, active_session_token,
    responses, palette_status, last_sync_version, score, max_score, is_submitted, created_at
  )
  VALUES (
    COALESCE(p_new_attempt_id, gen_random_uuid()),
    p_user_id, v_paper.id, 'IN_PROGRESS', v_db_now, v_expires_at, v_session_token,
    '{}'::jsonb, '{}'::jsonb, 0, 0, v_paper.total_marks, false, v_db_now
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

-- Restore 003 finalize_attempt_submission_and_evaluation_tx (without test_paper_questions join)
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

  SELECT * INTO v_attempt FROM public.user_attempts WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found', p_attempt_id USING ERRCODE = 'P0404';
  END IF;
  v_db_now := clock_timestamp();
  IF v_attempt.user_id IS NULL OR v_attempt.user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Attempt ownership verification failed' USING ERRCODE = 'P0403';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.user_attempts ua
    WHERE ua.user_id = p_actor_user_id AND ua.submit_idempotency_key = p_idempotency_key AND ua.id <> p_attempt_id
  ) THEN
    RAISE EXCEPTION 'Idempotency key already used on a different attempt' USING ERRCODE = 'P0409';
  END IF;
  IF v_attempt.status = 'EVALUATED' THEN
    IF v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted and evaluated' USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload' USING ERRCODE = 'P0409';
    END IF;
    SELECT ae.id INTO v_eval_id FROM public.attempt_evaluations ae WHERE ae.attempt_id = p_attempt_id AND ae.is_current = true LIMIT 1;
    RETURN QUERY SELECT 'REPLAY_EVALUATED'::text, v_eval_id, v_attempt.id, v_attempt.status, v_attempt.started_at, v_attempt.expires_at, v_attempt.submitted_at, v_attempt.evaluated_at, v_attempt.submission_reason, v_attempt.score, v_attempt.max_score;
    RETURN;
  END IF;
  IF v_attempt.status = 'IN_PROGRESS' THEN
    IF v_attempt.expires_at IS NULL THEN
      RAISE EXCEPTION 'Attempt expires_at is missing' USING ERRCODE = 'P0422';
    END IF;
    IF p_submission_reason = 'USER_SUBMITTED' THEN
      IF NOT (v_db_now < v_attempt.expires_at) THEN
        RAISE EXCEPTION 'Manual submission rejected at or after authoritative database deadline' USING ERRCODE = 'P0422';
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
        RAISE EXCEPTION 'Expiry submission rejected before authoritative database deadline' USING ERRCODE = 'P0422';
      END IF;
      v_effective_responses := COALESCE(v_attempt.responses, '{}'::jsonb);
      v_effective_palette := COALESCE(v_attempt.palette_status, '{}'::jsonb);
    END IF;
    UPDATE public.user_attempts SET status = 'SUBMITTED', submitted_at = v_db_now, submission_reason = p_submission_reason, submit_idempotency_key = p_idempotency_key, submit_request_hash = p_request_hash, responses = v_effective_responses, palette_status = v_effective_palette, is_submitted = true, completed_at = v_db_now WHERE id = p_attempt_id RETURNING * INTO v_attempt;
  ELSIF v_attempt.status = 'SUBMITTED' THEN
    IF v_attempt.submit_idempotency_key IS NOT NULL AND v_attempt.submit_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Attempt already submitted with different idempotency key' USING ERRCODE = 'P0409';
    END IF;
    IF v_attempt.submit_request_hash IS NOT NULL AND v_attempt.submit_request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload' USING ERRCODE = 'P0409';
    END IF;
  ELSE
    RAISE EXCEPTION 'Cannot submit attempt from status %', v_attempt.status USING ERRCODE = 'P0422';
  END IF;
  v_eval_at := GREATEST(clock_timestamp(), v_attempt.submitted_at);
  INSERT INTO public.attempt_evaluations (attempt_id, evaluation_revision, is_current, evaluation_reason, scoring_algorithm_version, total_score, raw_score, max_score, percentage, accuracy, correct_count, incorrect_count, unanswered_count, section_breakdown, triggered_by, evaluated_at)
  VALUES (p_attempt_id, 1, true, 'INITIAL_SUBMISSION', 'assessment-v1', p_total_score, p_raw_score, p_max_score, p_percentage, p_accuracy, p_correct_count, p_incorrect_count, p_unanswered_count, COALESCE(p_section_breakdown, '[]'::jsonb), p_actor_user_id, v_eval_at)
  RETURNING id INTO v_eval_id;
  INSERT INTO public.attempt_evaluation_items (evaluation_id, question_id, answer_key_id, answer_key_revision, selected_option, status, is_correct, marks_awarded, max_marks)
  SELECT v_eval_id, x.question_id, x.answer_key_id, x.answer_key_revision, x.selected_option, x.status, x.is_correct, x.marks_awarded, x.max_marks
  FROM jsonb_to_recordset(COALESCE(p_evaluation_items, '[]'::jsonb)) AS x(question_id UUID, answer_key_id UUID, answer_key_revision INT, selected_option VARCHAR(10), status TEXT, is_correct BOOLEAN, marks_awarded NUMERIC, max_marks NUMERIC);
  UPDATE public.user_attempts SET status = 'EVALUATED', score = p_total_score, max_score = p_max_score, evaluated_at = v_eval_at WHERE id = p_attempt_id RETURNING * INTO v_attempt;
  RETURN QUERY SELECT 'EVALUATED'::text, v_eval_id, v_attempt.id, v_attempt.status, v_attempt.started_at, v_attempt.expires_at, v_attempt.submitted_at, v_attempt.evaluated_at, v_attempt.submission_reason, v_attempt.score, v_attempt.max_score;
END;
$$;

-- Restore 002 guard_user_attempts_lifecycle and 012 guard_test_papers_lifecycle
CREATE OR REPLACE FUNCTION public.guard_user_attempts_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.paper_id IS DISTINCT FROM OLD.paper_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Attempt identity and ownership columns are immutable';
  END IF;
  IF OLD.status <> 'CREATED' AND (NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at) THEN
    RAISE EXCEPTION 'Attempt started_at and expires_at cannot be altered once started';
  END IF;
  IF OLD.status = 'CREATED' AND NEW.status NOT IN ('CREATED', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'Invalid attempt transition from CREATED to %', NEW.status;
  ELSIF OLD.status = 'IN_PROGRESS' AND NEW.status NOT IN ('IN_PROGRESS', 'SUBMITTED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from IN_PROGRESS to %', NEW.status;
  ELSIF OLD.status = 'SUBMITTED' AND NEW.status NOT IN ('SUBMITTED', 'EVALUATED') THEN
    RAISE EXCEPTION 'Invalid attempt transition from SUBMITTED to %', NEW.status;
  ELSIF OLD.status = 'EVALUATED' AND NEW.status <> 'EVALUATED' THEN
    RAISE EXCEPTION 'Invalid attempt transition from EVALUATED to %', NEW.status;
  END IF;
  IF NOT (OLD.status = 'SUBMITTED' AND NEW.status = 'EVALUATED') THEN
    IF NEW.score IS DISTINCT FROM OLD.score OR NEW.max_score IS DISTINCT FROM OLD.max_score OR NEW.evaluated_at IS DISTINCT FROM OLD.evaluated_at THEN
      RAISE EXCEPTION 'Result columns cannot be modified before SUBMITTED -> EVALUATED';
    END IF;
  END IF;
  IF NOT (OLD.status = 'IN_PROGRESS' AND NEW.status = 'SUBMITTED') THEN
    IF NEW.is_submitted IS DISTINCT FROM OLD.is_submitted OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      RAISE EXCEPTION 'Completion fields cannot be modified outside IN_PROGRESS -> SUBMITTED';
    END IF;
  END IF;
  IF OLD.status IN ('SUBMITTED', 'EVALUATED') AND (
    NEW.responses IS DISTINCT FROM OLD.responses OR NEW.palette_status IS DISTINCT FROM OLD.palette_status OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at OR NEW.submission_reason IS DISTINCT FROM OLD.submission_reason OR NEW.last_sync_version IS DISTINCT FROM OLD.last_sync_version OR NEW.submit_idempotency_key IS DISTINCT FROM OLD.submit_idempotency_key OR NEW.submit_request_hash IS DISTINCT FROM OLD.submit_request_hash OR NEW.active_session_token IS DISTINCT FROM OLD.active_session_token
  ) THEN
    RAISE EXCEPTION 'Submitted attempt responses and submission metadata are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_test_papers_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.paper_origin = 'HISTORICAL_OFFICIAL' THEN
      RAISE EXCEPTION 'Historical test_papers cannot be deleted directly' USING ERRCODE = '22023';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot mutate test_papers identity or creation timestamp' USING ERRCODE = '22023';
  END IF;
  IF NEW.paper_origin IS DISTINCT FROM OLD.paper_origin THEN
    RAISE EXCEPTION 'Cannot mutate test_papers paper_origin once created' USING ERRCODE = '22023';
  END IF;
  IF OLD.paper_origin = 'HISTORICAL_OFFICIAL' THEN
    IF OLD.lifecycle_status = 'archived' AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
      RAISE EXCEPTION 'Archived historical papers are terminal and cannot transition' USING ERRCODE = '22023';
    END IF;
    IF OLD.lifecycle_status IN ('approved', 'published', 'archived') THEN
      IF NEW.exam_id IS DISTINCT FROM OLD.exam_id OR NEW.target_class IS DISTINCT FROM OLD.target_class OR NEW.title IS DISTINCT FROM OLD.title OR NEW.year IS DISTINCT FROM OLD.year OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes OR NEW.total_marks IS DISTINCT FROM OLD.total_marks OR NEW.sections IS DISTINCT FROM OLD.sections OR NEW.session_label IS DISTINCT FROM OLD.session_label OR NEW.paper_set_code IS DISTINCT FROM OLD.paper_set_code OR NEW.language_code IS DISTINCT FROM OLD.language_code OR NEW.official_source IS DISTINCT FROM OLD.official_source OR NEW.official_source_url IS DISTINCT FROM OLD.official_source_url OR NEW.provenance_notes IS DISTINCT FROM OLD.provenance_notes OR NEW.origin_provenance_type IS DISTINCT FROM OLD.origin_provenance_type OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR (OLD.source_checksum_sha256 IS NOT NULL AND NEW.source_checksum_sha256 IS DISTINCT FROM OLD.source_checksum_sha256) THEN
        RAISE EXCEPTION 'Cannot mutate metadata once historical paper is %', OLD.lifecycle_status USING ERRCODE = '22023';
      END IF;
    END IF;
    IF NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
      IF NOT ((OLD.lifecycle_status = 'draft' AND NEW.lifecycle_status = 'in_review') OR (OLD.lifecycle_status = 'in_review' AND NEW.lifecycle_status IN ('approved', 'rejected')) OR (OLD.lifecycle_status = 'rejected' AND NEW.lifecycle_status = 'draft') OR (OLD.lifecycle_status = 'approved' AND NEW.lifecycle_status = 'published') OR (OLD.lifecycle_status = 'published' AND NEW.lifecycle_status = 'archived')) THEN
        RAISE EXCEPTION 'Disallowed paper lifecycle transition from % to %', OLD.lifecycle_status, NEW.lifecycle_status USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_generated_paper_runs_immutable ON public.generated_paper_runs;
DROP FUNCTION IF EXISTS public.prevent_generated_paper_runs_mutation();

DROP TRIGGER IF EXISTS trg_test_paper_questions_immutable ON public.test_paper_questions;
DROP FUNCTION IF EXISTS public.guard_test_paper_questions_immutable();

DROP POLICY IF EXISTS "Allow read access to published paper questions" ON public.test_paper_questions;

ALTER TABLE public.attempt_evaluation_items
  DROP CONSTRAINT IF EXISTS fk_attempt_eval_items_qv_q,
  DROP COLUMN IF EXISTS question_version_id;

ALTER TABLE public.user_attempts
  DROP COLUMN IF EXISTS question_option_orders,
  DROP COLUMN IF EXISTS question_order;

DROP TABLE IF EXISTS public.generated_paper_runs;
DROP TABLE IF EXISTS public.test_paper_questions;

ALTER TABLE public.test_papers
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_approval_meta,
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_four_eyes,
  DROP CONSTRAINT IF EXISTS chk_test_papers_generated_mock_published_sync,
  DROP CONSTRAINT IF EXISTS chk_test_papers_historical_no_shuffle,
  DROP COLUMN IF EXISTS is_student_visible,
  DROP COLUMN IF EXISTS negative_marking_enabled,
  DROP COLUMN IF EXISTS shuffle_options,
  DROP COLUMN IF EXISTS shuffle_questions,
  DROP COLUMN IF EXISTS blueprint_version,
  DROP COLUMN IF EXISTS blueprint_id;

DROP TRIGGER IF EXISTS trg_mock_test_blueprints_versioning ON public.mock_test_blueprints;
DROP TRIGGER IF EXISTS trg_mock_test_blueprints_exam_class_guard ON public.mock_test_blueprints;
DROP FUNCTION IF EXISTS public.guard_mock_test_blueprints_versioning();
DROP TABLE IF EXISTS public.mock_test_blueprints;

DROP INDEX IF EXISTS idx_question_versions_mock_candidates;
ALTER TABLE public.question_versions
  DROP COLUMN IF EXISTS is_mock_eligible;

COMMIT;
