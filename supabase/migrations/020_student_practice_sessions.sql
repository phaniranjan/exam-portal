-- Migration: 020_student_practice_sessions.sql
-- Description: Phase 3.3.3.3 Subject-Specific Practice Sessions & Server-Authoritative Evaluation.
--
-- Locking & Security Architecture:
--   1. Dedicated public.student_practice_sessions & public.student_practice_session_items tables
--      isolate subject practice drills from formal timed user_attempts / attempt_evaluations.
--   2. Transaction serialization:
--      - start_or_resume_practice_session_tx acquires pg_advisory_xact_lock(user:exam:class:subject),
--        locks public.subjects FOR SHARE, locks existing active session FOR UPDATE, and samples
--        v_db_now := clock_timestamp() strictly AFTER lock acquisition.
--      - sync_practice_session_responses_tx locks session FOR UPDATE, samples clock_timestamp() post-lock,
--        enforces ownership, session token, monotonic expectedSyncVersion, and v_db_now < expires_at.
--      - finalize_practice_session_evaluation_tx locks session FOR UPDATE, samples clock_timestamp()
--        post-lock, enforces idempotency (submit_idempotency_key + submit_request_hash), validates
--        deadline semantics (USER_SUBMITTED strictly before expires_at; TIME_EXPIRED at/after
--        expires_at evaluating persisted server snapshot only), and atomically writes all evaluated
--        item records before transitioning to EVALUATED.
--   3. All RPCs are SECURITY INVOKER with fixed search_path = public, pg_temp, restricted solely to
--      service_role (called strictly after authenticated Next.js route + CSRF + actor ownership checks).
--   4. Updates get_student_learning_plan_subject_context to count evaluated practice exposure toward
--      freshness and adds get_student_learning_plan_practice_summary so completed practice updates
--      future learning-plan priorities.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. public.student_practice_sessions
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_practice_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE RESTRICT,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  subject_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS', 'SUBMITTED', 'EVALUATED')),
  submission_reason TEXT NULL CHECK (
    submission_reason IS NULL OR submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')
  ),
  question_count INT NOT NULL CHECK (question_count >= 1 AND question_count <= 30),
  duration_minutes INT NOT NULL CHECK (duration_minutes >= 1 AND duration_minutes <= 90),
  started_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ NULL,
  evaluated_at TIMESTAMPTZ NULL,
  active_session_token TEXT NOT NULL CHECK (btrim(active_session_token) <> ''),
  question_order JSONB NOT NULL CHECK (jsonb_typeof(question_order) = 'array'),
  question_option_orders JSONB NOT NULL CHECK (jsonb_typeof(question_option_orders) = 'object'),
  responses JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(responses) = 'object'),
  last_sync_version INT NOT NULL DEFAULT 0 CHECK (last_sync_version >= 0),
  submit_idempotency_key TEXT NULL,
  submit_request_hash TEXT NULL,
  total_score NUMERIC NOT NULL DEFAULT 0,
  raw_score NUMERIC NOT NULL DEFAULT 0,
  max_score NUMERIC NOT NULL DEFAULT 0 CHECK (max_score >= 0),
  percentage NUMERIC NOT NULL DEFAULT 0,
  accuracy NUMERIC NOT NULL DEFAULT 0,
  correct_count INT NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  incorrect_count INT NOT NULL DEFAULT 0 CHECK (incorrect_count >= 0),
  unanswered_count INT NOT NULL DEFAULT 0 CHECK (unanswered_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_sps_subject_exam_class
    FOREIGN KEY (subject_id, exam_id, target_class)
    REFERENCES public.subjects (id, exam_id, target_class)
    ON DELETE RESTRICT,
  CONSTRAINT chk_sps_lifecycle_state CHECK (
    (
      status = 'IN_PROGRESS'
      AND expires_at > started_at
      AND submitted_at IS NULL
      AND evaluated_at IS NULL
      AND submission_reason IS NULL
    ) OR (
      status = 'SUBMITTED'
      AND expires_at > started_at
      AND submitted_at IS NOT NULL
      AND submitted_at >= started_at
      AND submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')
      AND evaluated_at IS NULL
    ) OR (
      status = 'EVALUATED'
      AND expires_at > started_at
      AND submitted_at IS NOT NULL
      AND submitted_at >= started_at
      AND submission_reason IN ('USER_SUBMITTED', 'TIME_EXPIRED')
      AND evaluated_at IS NOT NULL
      AND evaluated_at >= submitted_at
    )
  ),
  CONSTRAINT chk_sps_submit_idem_pair CHECK (
    (submit_idempotency_key IS NULL) = (submit_request_hash IS NULL)
    AND (
      submit_idempotency_key IS NULL
      OR (btrim(submit_idempotency_key) <> '' AND btrim(submit_request_hash) <> '')
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sps_active_per_student_subject
  ON public.student_practice_sessions (user_id, exam_id, target_class, subject_id)
  WHERE status IN ('IN_PROGRESS', 'SUBMITTED');

CREATE INDEX IF NOT EXISTS idx_sps_user_subject_evaluated
  ON public.student_practice_sessions (user_id, exam_id, target_class, subject_id, evaluated_at DESC)
  WHERE status = 'EVALUATED';

-- ============================================================================
-- 2. public.student_practice_session_items (Pinned Version Snapshot)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_practice_session_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.student_practice_sessions(id) ON DELETE CASCADE,
  question_id UUID NOT NULL,
  question_version_id UUID NOT NULL,
  position INT NOT NULL CHECK (position >= 1),
  selected_option VARCHAR(10) NULL,
  answer_key_id UUID NULL REFERENCES public.question_answer_keys(id) ON DELETE RESTRICT,
  answer_key_revision INT NULL CHECK (answer_key_revision IS NULL OR answer_key_revision >= 1),
  status TEXT NULL CHECK (status IS NULL OR status IN ('correct', 'incorrect', 'unanswered')),
  is_correct BOOLEAN NULL,
  marks_awarded NUMERIC NOT NULL DEFAULT 0,
  max_marks NUMERIC NOT NULL DEFAULT 0 CHECK (max_marks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_spsi_question_version_pair
    FOREIGN KEY (question_version_id, question_id)
    REFERENCES public.question_versions (id, question_id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_spsi_session_question UNIQUE (session_id, question_id),
  CONSTRAINT uq_spsi_session_position UNIQUE (session_id, position)
);

CREATE INDEX IF NOT EXISTS idx_spsi_question_session
  ON public.student_practice_session_items (question_id, session_id);

CREATE INDEX IF NOT EXISTS idx_spsi_session_position
  ON public.student_practice_session_items (session_id, position);

-- ============================================================================
-- 3. Ownership & Immutability Triggers + Least-Privilege Access
-- ============================================================================
CREATE OR REPLACE FUNCTION public.verify_sps_student_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account_type TEXT;
BEGIN
  SELECT account_type INTO v_account_type
  FROM public.profiles
  WHERE id = NEW.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing student profile % for practice session', NEW.user_id USING ERRCODE = '23503';
  END IF;

  IF v_account_type IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Practice session user_id % must reference a student profile', NEW.user_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_sps_student_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sps_verify_student ON public.student_practice_sessions;
CREATE TRIGGER trg_sps_verify_student
  AFTER INSERT OR UPDATE OF user_id ON public.student_practice_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.verify_sps_student_profile();

CREATE OR REPLACE FUNCTION public.guard_sps_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'student_practice_sessions cannot be deleted directly' USING ERRCODE = '22023';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.exam_id IS DISTINCT FROM OLD.exam_id
     OR NEW.target_class IS DISTINCT FROM OLD.target_class
     OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
     OR NEW.question_count IS DISTINCT FROM OLD.question_count
     OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.question_order IS DISTINCT FROM OLD.question_order
     OR NEW.question_option_orders IS DISTINCT FROM OLD.question_option_orders
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot mutate immutable practice session identity or question/option snapshot'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status = 'EVALUATED' THEN
    RAISE EXCEPTION 'Evaluated practice sessions are immutable' USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_sps_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sps_immutable ON public.student_practice_sessions;
CREATE TRIGGER trg_sps_immutable
  BEFORE UPDATE OR DELETE ON public.student_practice_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_sps_immutable();

ALTER TABLE public.student_practice_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_practice_session_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.student_practice_sessions, public.student_practice_session_items
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.student_practice_sessions, public.student_practice_session_items
  TO service_role;

-- ============================================================================
-- 4. RPC: start_or_resume_practice_session_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.start_or_resume_practice_session_tx(
  p_user_id UUID,
  p_exam_slug TEXT,
  p_target_class INT,
  p_subject_id UUID,
  p_requested_count INT,
  p_new_session_id UUID,
  p_new_session_token TEXT
)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  exam_id UUID,
  exam_slug TEXT,
  exam_name TEXT,
  target_class INT,
  subject_id UUID,
  subject_slug TEXT,
  subject_name TEXT,
  status TEXT,
  question_count INT,
  duration_minutes INT,
  started_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  active_session_token TEXT,
  question_order JSONB,
  question_option_orders JSONB,
  responses JSONB,
  last_sync_version INT,
  max_score NUMERIC,
  resumed BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_exam RECORD;
  v_subject RECORD;
  v_existing public.student_practice_sessions%ROWTYPE;
  v_session_token TEXT := NULLIF(btrim(p_new_session_token), '');
  v_exam_slug TEXT := NULLIF(lower(btrim(p_exam_slug)), '');
  v_req_count INT := COALESCE(p_requested_count, 10);
  v_selected_ids UUID[];
  v_selected_qv_ids UUID[];
  v_selected_marks NUMERIC[];
  v_q_order JSONB := '[]'::jsonb;
  v_opt_orders JSONB := '{}'::jsonb;
  v_total_max_score NUMERIC := 0;
  v_duration_minutes INT;
  v_expires_at TIMESTAMPTZ;
  v_sess_id UUID;
  v_rec RECORD;
  v_shuffled_opts JSONB;
  v_pos INT := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated student ID is required' USING ERRCODE = 'P0401';
  END IF;
  IF v_session_token IS NULL THEN
    RAISE EXCEPTION 'active_session_token must be non-empty' USING ERRCODE = 'P0400';
  END IF;
  IF p_target_class IS NULL OR p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class must be 6 or 9' USING ERRCODE = 'P0400';
  END IF;
  IF v_exam_slug IS NULL OR v_exam_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Valid examSlug is required' USING ERRCODE = 'P0400';
  END IF;
  IF p_subject_id IS NULL THEN
    RAISE EXCEPTION 'subjectId is required' USING ERRCODE = 'P0400';
  END IF;
  IF v_req_count < 1 OR v_req_count > 30 THEN
    RAISE EXCEPTION 'questionCount must be between 1 and 30' USING ERRCODE = 'P0400';
  END IF;
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Cross-student practice session start is forbidden' USING ERRCODE = 'P0403';
  END IF;

  SELECT e.id, e.slug, e.name, e.target_classes
  INTO v_exam
  FROM public.exams e
  WHERE lower(e.slug) = v_exam_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supported exam "%" not found', v_exam_slug USING ERRCODE = 'P0404';
  END IF;
  IF NOT (p_target_class = ANY(v_exam.target_classes)) THEN
    RAISE EXCEPTION 'Exam "%" does not support Class %', v_exam.slug, p_target_class USING ERRCODE = 'P0422';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      p_user_id::text || ':practice:' || v_exam.id::text || ':' || p_target_class::text || ':' || p_subject_id::text,
      0
    )
  );

  SELECT s.id, s.slug, s.name
  INTO v_subject
  FROM public.subjects s
  WHERE s.id = p_subject_id
    AND s.exam_id = v_exam.id
    AND s.target_class = p_target_class
    AND s.is_active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active curriculum subject "%" not found for exam "%" and Class %',
      p_subject_id, v_exam.slug, p_target_class
      USING ERRCODE = 'P0404';
  END IF;

  SELECT sps.*
  INTO v_existing
  FROM public.student_practice_sessions sps
  WHERE sps.user_id = p_user_id
    AND sps.exam_id = v_exam.id
    AND sps.target_class = p_target_class
    AND sps.subject_id = v_subject.id
    AND sps.status IN ('IN_PROGRESS', 'SUBMITTED')
  LIMIT 1
  FOR UPDATE;

  -- Sample authoritative DB clock strictly AFTER advisory + FOR SHARE + FOR UPDATE locks.
  v_db_now := clock_timestamp();

  IF FOUND THEN
    IF v_existing.status = 'SUBMITTED' OR v_db_now >= v_existing.expires_at THEN
      RAISE EXCEPTION 'Practice session "%" has expired at % (db_now=%)',
        v_existing.id, v_existing.expires_at, v_db_now
        USING ERRCODE = 'P0422';
    END IF;

    RETURN QUERY SELECT
      v_existing.id,
      v_existing.user_id,
      v_existing.exam_id,
      v_exam.slug,
      v_exam.name,
      v_existing.target_class,
      v_existing.subject_id,
      v_subject.slug,
      v_subject.name,
      v_existing.status,
      v_existing.question_count,
      v_existing.duration_minutes,
      v_existing.started_at,
      v_existing.expires_at,
      v_existing.active_session_token,
      v_existing.question_order,
      v_existing.question_option_orders,
      v_existing.responses,
      v_existing.last_sync_version,
      v_existing.max_score,
      true;
    RETURN;
  END IF;

  -- Select up to p_requested_count eligible published current question versions for this subject,
  -- prioritizing fresh (never-seen) -> previously missed/unanswered -> oldest seen correct.
  WITH seen_history AS (
    SELECT
      seen.question_id,
      MAX(seen.is_correct_flag) AS ever_correct,
      MAX(seen.seen_at) AS last_seen_at
    FROM (
      SELECT
        aei.question_id,
        CASE WHEN aei.status = 'correct' THEN 1 ELSE 0 END AS is_correct_flag,
        ae.evaluated_at AS seen_at
      FROM public.user_attempts ua
      JOIN public.attempt_evaluations ae
        ON ae.attempt_id = ua.id
       AND ae.is_current = true
      JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = ae.id
      WHERE ua.user_id = p_user_id
        AND ua.status = 'EVALUATED'

      UNION ALL

      SELECT
        spsi.question_id,
        CASE WHEN spsi.status = 'correct' THEN 1 ELSE 0 END AS is_correct_flag,
        sps.evaluated_at AS seen_at
      FROM public.student_practice_sessions sps
      JOIN public.student_practice_session_items spsi ON spsi.session_id = sps.id
      WHERE sps.user_id = p_user_id
        AND sps.status = 'EVALUATED'
    ) seen
    GROUP BY seen.question_id
  ),
  ranked_candidates AS (
    SELECT
      qv.question_id,
      qv.id AS question_version_id,
      qak.marks,
      CASE
        WHEN sh.question_id IS NULL THEN 0
        WHEN sh.ever_correct = 0 THEN 1
        ELSE 2
      END AS exposure_tier,
      COALESCE(sh.last_seen_at, '1970-01-01T00:00:00Z'::timestamptz) AS sort_seen_at
    FROM public.question_versions qv
    JOIN public.question_answer_keys qak
      ON qak.question_version_id = qv.id
     AND qak.question_id = qv.question_id
     AND qak.is_current = true
    LEFT JOIN public.exam_sections es
      ON es.id = qv.section_id
     AND es.exam_id = qv.exam_id
     AND es.target_class = qv.target_class
    LEFT JOIN seen_history sh ON sh.question_id = qv.question_id
    WHERE qv.exam_id = v_exam.id
      AND qv.target_class = p_target_class
      AND qv.lifecycle_status = 'published'
      AND qv.is_mock_eligible = true
      AND COALESCE(qv.subject_id, es.subject_id) = v_subject.id
    ORDER BY
      exposure_tier ASC,
      sort_seen_at ASC,
      gen_random_uuid()
    LIMIT v_req_count
  )
  SELECT
    COALESCE(array_agg(rc.question_id), ARRAY[]::UUID[]),
    COALESCE(array_agg(rc.question_version_id), ARRAY[]::UUID[])
  INTO v_selected_ids, v_selected_qv_ids
  FROM ranked_candidates rc;

  IF COALESCE(array_length(v_selected_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'No eligible published questions are available for practice in "%"', v_subject.name
      USING ERRCODE = 'P0422';
  END IF;

  -- Lock selected question_versions rows FOR SHARE deterministically and re-verify eligibility
  v_pos := 0;
  FOR v_rec IN
    SELECT qv.id AS qv_id, qv.question_id, qv.options, qak.marks
    FROM public.question_versions qv
    JOIN public.question_answer_keys qak
      ON qak.question_version_id = qv.id
     AND qak.question_id = qv.question_id
     AND qak.is_current = true
    WHERE qv.id = ANY(v_selected_qv_ids)
      AND qv.lifecycle_status = 'published'
      AND qv.is_mock_eligible = true
    ORDER BY qv.id
    FOR SHARE OF qv
  LOOP
    v_pos := v_pos + 1;
    v_selected_ids[v_pos] := v_rec.question_id;
    v_selected_qv_ids[v_pos] := v_rec.qv_id;
    v_selected_marks[v_pos] := COALESCE(v_rec.marks, 1);
    v_total_max_score := v_total_max_score + COALESCE(v_rec.marks, 1);
  END LOOP;

  IF v_pos = 0 THEN
    RAISE EXCEPTION 'Selected practice questions became ineligible before session creation'
      USING ERRCODE = 'P0409';
  END IF;

  -- Preserve randomized question order & freeze per-question option orders
  FOR v_rec IN
    SELECT
      u.q_id,
      u.qv_id,
      u.q_marks,
      qv.options,
      gen_random_uuid() AS sort_rnd
    FROM unnest(
      v_selected_ids[1:v_pos],
      v_selected_qv_ids[1:v_pos],
      v_selected_marks[1:v_pos]
    ) AS u(q_id, qv_id, q_marks)
    JOIN public.question_versions qv ON qv.id = u.qv_id
    ORDER BY sort_rnd
  LOOP
    v_q_order := v_q_order || to_jsonb(v_rec.q_id::text);

    SELECT COALESCE(jsonb_agg(k ORDER BY gen_random_uuid()), '[]'::jsonb)
    INTO v_shuffled_opts
    FROM jsonb_object_keys(v_rec.options) AS k;

    v_opt_orders := v_opt_orders || jsonb_build_object(v_rec.q_id::text, v_shuffled_opts);
  END LOOP;

  v_sess_id := COALESCE(p_new_session_id, gen_random_uuid());
  v_duration_minutes := GREATEST(10, LEAST(60, v_pos * 2));
  v_expires_at := v_db_now + make_interval(mins => v_duration_minutes);

  INSERT INTO public.student_practice_sessions (
    id,
    user_id,
    exam_id,
    target_class,
    subject_id,
    status,
    question_count,
    duration_minutes,
    started_at,
    expires_at,
    active_session_token,
    question_order,
    question_option_orders,
    responses,
    last_sync_version,
    max_score,
    created_at
  )
  VALUES (
    v_sess_id,
    p_user_id,
    v_exam.id,
    p_target_class,
    v_subject.id,
    'IN_PROGRESS',
    v_pos,
    v_duration_minutes,
    v_db_now,
    v_expires_at,
    v_session_token,
    v_q_order,
    v_opt_orders,
    '{}'::jsonb,
    0,
    v_total_max_score,
    v_db_now
  )
  RETURNING * INTO v_existing;

  INSERT INTO public.student_practice_session_items (
    session_id,
    question_id,
    question_version_id,
    position,
    max_marks
  )
  SELECT
    v_sess_id,
    ord.q_id::uuid,
    m.qv_id,
    ord.pos::int,
    m.q_marks
  FROM jsonb_array_elements_text(v_q_order) WITH ORDINALITY AS ord(q_id, pos)
  JOIN unnest(
    v_selected_ids[1:v_pos],
    v_selected_qv_ids[1:v_pos],
    v_selected_marks[1:v_pos]
  ) AS m(q_id, qv_id, q_marks)
    ON m.q_id::text = ord.q_id;

  RETURN QUERY SELECT
    v_existing.id,
    v_existing.user_id,
    v_existing.exam_id,
    v_exam.slug,
    v_exam.name,
    v_existing.target_class,
    v_existing.subject_id,
    v_subject.slug,
    v_subject.name,
    v_existing.status,
    v_existing.question_count,
    v_existing.duration_minutes,
    v_existing.started_at,
    v_existing.expires_at,
    v_existing.active_session_token,
    v_existing.question_order,
    v_existing.question_option_orders,
    v_existing.responses,
    v_existing.last_sync_version,
    v_existing.max_score,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.start_or_resume_practice_session_tx(UUID, TEXT, INT, UUID, INT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_or_resume_practice_session_tx(UUID, TEXT, INT, UUID, INT, UUID, TEXT)
  TO service_role;

-- ============================================================================
-- 5. RPC: sync_practice_session_responses_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_practice_session_responses_tx(
  p_session_id UUID,
  p_user_id UUID,
  p_session_token TEXT,
  p_expected_sync_version INT,
  p_responses JSONB
)
RETURNS TABLE (
  session_id UUID,
  last_sync_version INT,
  synced_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_sess public.student_practice_sessions%ROWTYPE;
  v_caller_token TEXT := NULLIF(btrim(p_session_token), '');
  v_invalid_q INT;
BEGIN
  SELECT * INTO v_sess
  FROM public.student_practice_sessions sps
  WHERE sps.id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Practice session % not found', p_session_id USING ERRCODE = 'P0404';
  END IF;

  -- Sample authoritative DB clock strictly AFTER row lock is acquired.
  v_db_now := clock_timestamp();

  IF v_sess.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Practice session ownership verification failed' USING ERRCODE = 'P0403';
  END IF;

  IF v_sess.status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'Cannot sync responses when practice session status is %', v_sess.status
      USING ERRCODE = 'P0409';
  END IF;

  IF v_db_now >= v_sess.expires_at THEN
    RAISE EXCEPTION 'Practice session deadline has expired' USING ERRCODE = 'P0422';
  END IF;

  IF v_caller_token IS NULL OR v_sess.active_session_token IS DISTINCT FROM v_caller_token THEN
    RAISE EXCEPTION 'Practice session token mismatch' USING ERRCODE = 'P0409';
  END IF;

  IF p_expected_sync_version IS NULL
     OR p_expected_sync_version < 0
     OR v_sess.last_sync_version IS DISTINCT FROM p_expected_sync_version THEN
    RAISE EXCEPTION 'Practice sync version conflict (expected %, current %)',
      p_expected_sync_version, v_sess.last_sync_version
      USING ERRCODE = 'P0409';
  END IF;

  SELECT COUNT(*) INTO v_invalid_q
  FROM jsonb_object_keys(COALESCE(p_responses, '{}'::jsonb)) AS rk(q_id)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.student_practice_session_items spsi
    WHERE spsi.session_id = p_session_id
      AND spsi.question_id::text = rk.q_id
  );
  IF v_invalid_q > 0 THEN
    RAISE EXCEPTION 'Responses reference question(s) not pinned to this practice session'
      USING ERRCODE = 'P0400';
  END IF;

  UPDATE public.student_practice_sessions
  SET
    responses = COALESCE(p_responses, '{}'::jsonb),
    last_sync_version = v_sess.last_sync_version + 1
  WHERE id = p_session_id
  RETURNING * INTO v_sess;

  RETURN QUERY SELECT
    v_sess.id,
    v_sess.last_sync_version,
    v_db_now,
    v_sess.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_practice_session_responses_tx(UUID, UUID, TEXT, INT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_practice_session_responses_tx(UUID, UUID, TEXT, INT, JSONB)
  TO service_role;

-- ============================================================================
-- 6. RPC: finalize_practice_session_evaluation_tx
-- ============================================================================
CREATE OR REPLACE FUNCTION public.finalize_practice_session_evaluation_tx(
  p_session_id UUID,
  p_actor_user_id UUID,
  p_session_token TEXT,
  p_idempotency_key TEXT,
  p_request_hash TEXT,
  p_submission_reason TEXT,
  p_responses JSONB,
  p_total_score NUMERIC,
  p_raw_score NUMERIC,
  p_max_score NUMERIC,
  p_percentage NUMERIC,
  p_accuracy NUMERIC,
  p_correct_count INT,
  p_incorrect_count INT,
  p_unanswered_count INT,
  p_evaluated_items JSONB
)
RETURNS TABLE (
  outcome TEXT,
  session_id UUID,
  status TEXT,
  submission_reason TEXT,
  submitted_at TIMESTAMPTZ,
  evaluated_at TIMESTAMPTZ,
  total_score NUMERIC,
  raw_score NUMERIC,
  max_score NUMERIC,
  percentage NUMERIC,
  accuracy NUMERIC,
  correct_count INT,
  incorrect_count INT,
  unanswered_count INT,
  effective_responses JSONB
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_db_now TIMESTAMPTZ;
  v_eval_now TIMESTAMPTZ;
  v_sess public.student_practice_sessions%ROWTYPE;
  v_caller_token TEXT := NULLIF(btrim(p_session_token), '');
  v_idem_key TEXT := NULLIF(btrim(p_idempotency_key), '');
  v_req_hash TEXT := NULLIF(btrim(p_request_hash), '');
  v_effective_responses JSONB;
  v_pinned_count INT;
  v_payload_count INT;
  v_distinct_payload_count INT;
  v_null_q_count INT;
  v_unknown_q_count INT;
  v_updated_count INT;
BEGIN
  IF v_idem_key IS NULL OR v_req_hash IS NULL THEN
    RAISE EXCEPTION 'idempotencyKey and requestHash are required' USING ERRCODE = 'P0400';
  END IF;

  IF p_submission_reason NOT IN ('USER_SUBMITTED', 'TIME_EXPIRED') THEN
    RAISE EXCEPTION 'Invalid submission reason %', p_submission_reason USING ERRCODE = 'P0400';
  END IF;

  SELECT * INTO v_sess
  FROM public.student_practice_sessions sps
  WHERE sps.id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Practice session % not found', p_session_id USING ERRCODE = 'P0404';
  END IF;

  -- Sample authoritative DB clock strictly AFTER FOR UPDATE lock acquisition.
  v_db_now := clock_timestamp();

  IF v_sess.user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Practice session ownership verification failed' USING ERRCODE = 'P0403';
  END IF;

  IF v_sess.status = 'EVALUATED' THEN
    IF v_sess.submit_idempotency_key = v_idem_key AND v_sess.submit_request_hash = v_req_hash THEN
      RETURN QUERY SELECT
        'IDEMPOTENT_REPLAY'::TEXT,
        v_sess.id,
        v_sess.status,
        v_sess.submission_reason,
        v_sess.submitted_at,
        v_sess.evaluated_at,
        v_sess.total_score,
        v_sess.raw_score,
        v_sess.max_score,
        v_sess.percentage,
        v_sess.accuracy,
        v_sess.correct_count,
        v_sess.incorrect_count,
        v_sess.unanswered_count,
        v_sess.responses;
      RETURN;
    END IF;

    IF v_sess.submit_idempotency_key = v_idem_key THEN
      RAISE EXCEPTION 'Idempotency key reused with a different payload' USING ERRCODE = 'P0409';
    END IF;
    RAISE EXCEPTION 'Practice session already evaluated with a different idempotency key'
      USING ERRCODE = 'P0409';
  END IF;

  IF p_submission_reason = 'USER_SUBMITTED' THEN
    IF v_db_now >= v_sess.expires_at THEN
      RAISE EXCEPTION 'Manual practice submission rejected at or after deadline' USING ERRCODE = 'P0422';
    END IF;
    IF v_caller_token IS NULL OR v_sess.active_session_token IS DISTINCT FROM v_caller_token THEN
      RAISE EXCEPTION 'Practice session token mismatch' USING ERRCODE = 'P0409';
    END IF;
    v_effective_responses := COALESCE(p_responses, v_sess.responses, '{}'::jsonb);
  ELSE
    IF v_db_now < v_sess.expires_at THEN
      RAISE EXCEPTION 'Expiry submission rejected before practice session deadline' USING ERRCODE = 'P0422';
    END IF;
    -- At expiry, evaluate strictly last server-acknowledged snapshot.
    v_effective_responses := COALESCE(v_sess.responses, '{}'::jsonb);
  END IF;

  -- Validate complete, duplicate-free, pinned-only evaluation item coverage
  IF jsonb_typeof(p_evaluated_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'p_evaluated_items must be a JSON array' USING ERRCODE = 'P0400';
  END IF;

  SELECT COUNT(*)::INT INTO v_pinned_count
  FROM public.student_practice_session_items spsi
  WHERE spsi.session_id = p_session_id;

  WITH payload AS (
    SELECT x.question_id
    FROM jsonb_to_recordset(p_evaluated_items) AS x(
      question_id UUID,
      answer_key_id UUID,
      answer_key_revision INT,
      selected_option VARCHAR(10),
      status TEXT,
      is_correct BOOLEAN,
      marks_awarded NUMERIC,
      max_marks NUMERIC
    )
  )
  SELECT
    COUNT(*)::INT,
    COUNT(DISTINCT p.question_id)::INT,
    COUNT(*) FILTER (WHERE p.question_id IS NULL)::INT,
    COUNT(*) FILTER (
      WHERE p.question_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM public.student_practice_session_items spsi
        WHERE spsi.session_id = p_session_id
          AND spsi.question_id = p.question_id
      )
    )::INT
  INTO
    v_payload_count,
    v_distinct_payload_count,
    v_null_q_count,
    v_unknown_q_count
  FROM payload p;

  IF v_null_q_count > 0 THEN
    RAISE EXCEPTION 'Evaluation payload contains item(s) without question_id' USING ERRCODE = 'P0400';
  END IF;

  IF v_payload_count <> v_distinct_payload_count THEN
    RAISE EXCEPTION 'Evaluation payload contains duplicate question_id entries' USING ERRCODE = 'P0400';
  END IF;

  IF v_unknown_q_count > 0 THEN
    RAISE EXCEPTION 'Evaluation payload references unknown question(s) not pinned to this practice session'
      USING ERRCODE = 'P0400';
  END IF;

  IF v_distinct_payload_count <> v_pinned_count THEN
    RAISE EXCEPTION 'Evaluation payload must cover all % pinned session questions (got %)',
      v_pinned_count, v_distinct_payload_count
      USING ERRCODE = 'P0400';
  END IF;

  v_eval_now := GREATEST(clock_timestamp(), v_db_now);

  UPDATE public.student_practice_session_items spsi
  SET
    selected_option = x.selected_option,
    answer_key_id = x.answer_key_id,
    answer_key_revision = x.answer_key_revision,
    status = x.status,
    is_correct = x.is_correct,
    marks_awarded = x.marks_awarded,
    max_marks = x.max_marks
  FROM jsonb_to_recordset(p_evaluated_items) AS x(
    question_id UUID,
    answer_key_id UUID,
    answer_key_revision INT,
    selected_option VARCHAR(10),
    status TEXT,
    is_correct BOOLEAN,
    marks_awarded NUMERIC,
    max_marks NUMERIC
  )
  WHERE spsi.session_id = p_session_id
    AND spsi.question_id = x.question_id;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;
  IF v_updated_count <> v_pinned_count THEN
    RAISE EXCEPTION 'Expected to update % practice evaluation items, updated %',
      v_pinned_count, v_updated_count
      USING ERRCODE = 'P0400';
  END IF;

  UPDATE public.student_practice_sessions
  SET
    status = 'EVALUATED',
    submission_reason = p_submission_reason,
    submitted_at = v_db_now,
    evaluated_at = v_eval_now,
    submit_idempotency_key = v_idem_key,
    submit_request_hash = v_req_hash,
    responses = v_effective_responses,
    total_score = p_total_score,
    raw_score = p_raw_score,
    max_score = p_max_score,
    percentage = p_percentage,
    accuracy = p_accuracy,
    correct_count = p_correct_count,
    incorrect_count = p_incorrect_count,
    unanswered_count = p_unanswered_count
  WHERE id = p_session_id
  RETURNING * INTO v_sess;

  RETURN QUERY SELECT
    'EVALUATED'::TEXT,
    v_sess.id,
    v_sess.status,
    v_sess.submission_reason,
    v_sess.submitted_at,
    v_sess.evaluated_at,
    v_sess.total_score,
    v_sess.raw_score,
    v_sess.max_score,
    v_sess.percentage,
    v_sess.accuracy,
    v_sess.correct_count,
    v_sess.incorrect_count,
    v_sess.unanswered_count,
    v_sess.responses;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_practice_session_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_practice_session_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB
) TO service_role;

-- ============================================================================
-- 7. Update 019 Subject Context (Freshness) + Add Practice Priority Summary RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_student_learning_plan_subject_context(
  p_student_user_id UUID,
  p_exam_slug TEXT,
  p_target_class INT
)
RETURNS TABLE (
  subject_id UUID,
  subject_slug TEXT,
  subject_name TEXT,
  display_order INT,
  eligible_published_questions_count INT,
  fresh_questions_count INT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
  v_exam RECORD;
BEGIN
  IF p_student_user_id IS NULL THEN
    RAISE EXCEPTION 'Student user ID is required' USING ERRCODE = 'P0401';
  END IF;

  IF p_target_class IS NULL OR p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class must be 6 or 9' USING ERRCODE = 'P0400';
  END IF;

  v_exam_slug := NULLIF(lower(btrim(p_exam_slug)), '');
  IF v_exam_slug IS NULL OR v_exam_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Valid examSlug is required' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student learning plan access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  SELECT e.id, e.slug, e.target_classes
  INTO v_exam
  FROM public.exams e
  WHERE lower(e.slug) = v_exam_slug;

  IF NOT FOUND OR NOT (p_target_class = ANY(v_exam.target_classes)) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH active_subjects AS (
    SELECT s.id, s.slug, s.name, s.display_order
    FROM public.subjects s
    WHERE s.exam_id = v_exam.id
      AND s.target_class = p_target_class
      AND s.is_active = true
  ),
  eligible_questions AS (
    SELECT
      qv.question_id,
      COALESCE(qv.subject_id, es.subject_id) AS resolved_subject_id
    FROM public.question_versions qv
    JOIN public.question_answer_keys qak
      ON qak.question_version_id = qv.id
     AND qak.question_id = qv.question_id
     AND qak.is_current = true
    LEFT JOIN public.exam_sections es
      ON es.id = qv.section_id
     AND es.exam_id = qv.exam_id
     AND es.target_class = qv.target_class
    WHERE qv.exam_id = v_exam.id
      AND qv.target_class = p_target_class
      AND qv.lifecycle_status = 'published'
      AND qv.is_mock_eligible = true
  ),
  attributed_eligible AS (
    SELECT eq.question_id, asubj.id AS subject_id
    FROM eligible_questions eq
    JOIN active_subjects asubj ON asubj.id = eq.resolved_subject_id
  ),
  student_seen_questions AS (
    SELECT aei.question_id
    FROM public.user_attempts ua
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = ae.id
    WHERE ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'

    UNION

    SELECT spsi.question_id
    FROM public.student_practice_sessions sps
    JOIN public.student_practice_session_items spsi ON spsi.session_id = sps.id
    WHERE sps.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR sps.user_id = auth.uid())
      AND sps.status = 'EVALUATED'
  )
  SELECT
    asubj.id AS subject_id,
    asubj.slug AS subject_slug,
    asubj.name AS subject_name,
    asubj.display_order::INT AS display_order,
    COUNT(ae_q.question_id)::INT AS eligible_published_questions_count,
    COUNT(ae_q.question_id) FILTER (WHERE ssq.question_id IS NULL)::INT AS fresh_questions_count
  FROM active_subjects asubj
  LEFT JOIN attributed_eligible ae_q ON ae_q.subject_id = asubj.id
  LEFT JOIN student_seen_questions ssq ON ssq.question_id = ae_q.question_id
  GROUP BY asubj.id, asubj.slug, asubj.name, asubj.display_order
  ORDER BY asubj.display_order ASC, asubj.slug ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_student_learning_plan_practice_summary(
  p_student_user_id UUID,
  p_exam_slug TEXT,
  p_target_class INT
)
RETURNS TABLE (
  subject_id UUID,
  completed_sessions_count INT,
  answered_questions INT,
  correct_count INT,
  incorrect_count INT,
  unanswered_count INT,
  marks_obtained NUMERIC,
  total_marks_available NUMERIC,
  score_percentage_sum NUMERIC
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
  v_exam_id UUID;
BEGIN
  IF p_student_user_id IS NULL THEN
    RAISE EXCEPTION 'Student user ID is required' USING ERRCODE = 'P0401';
  END IF;
  IF p_target_class IS NULL OR p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class must be 6 or 9' USING ERRCODE = 'P0400';
  END IF;
  v_exam_slug := NULLIF(lower(btrim(p_exam_slug)), '');
  IF v_exam_slug IS NULL OR v_exam_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Valid examSlug is required' USING ERRCODE = 'P0400';
  END IF;
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student practice summary access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  SELECT e.id INTO v_exam_id
  FROM public.exams e
  WHERE lower(e.slug) = v_exam_slug
    AND p_target_class = ANY(e.target_classes);

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    sps.subject_id,
    COUNT(*)::INT AS completed_sessions_count,
    COALESCE(SUM(sps.correct_count + sps.incorrect_count), 0)::INT AS answered_questions,
    COALESCE(SUM(sps.correct_count), 0)::INT AS correct_count,
    COALESCE(SUM(sps.incorrect_count), 0)::INT AS incorrect_count,
    COALESCE(SUM(sps.unanswered_count), 0)::INT AS unanswered_count,
    COALESCE(SUM(sps.total_score), 0)::NUMERIC AS marks_obtained,
    COALESCE(SUM(sps.max_score), 0)::NUMERIC AS total_marks_available,
    COALESCE(SUM(sps.percentage), 0)::NUMERIC AS score_percentage_sum
  FROM public.student_practice_sessions sps
  WHERE sps.user_id = p_student_user_id
    AND (auth.uid() IS NULL OR sps.user_id = auth.uid())
    AND sps.exam_id = v_exam_id
    AND sps.target_class = p_target_class
    AND sps.status = 'EVALUATED'
  GROUP BY sps.subject_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_learning_plan_practice_summary(UUID, TEXT, INT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_student_learning_plan_practice_summary(UUID, TEXT, INT)
  TO service_role;

COMMIT;
