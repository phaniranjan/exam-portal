-- Rollback: 020_student_practice_sessions_rollback.sql
-- Removes Phase 3.3.3.3 practice session tables & RPCs and restores 019 get_student_learning_plan_subject_context.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.student_practice_sessions') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.student_practice_sessions LIMIT 1) THEN
      RAISE EXCEPTION 'Cannot rollback migration 020 while persisted student_practice_sessions exist'
        USING ERRCODE = '22023';
    END IF;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.get_student_learning_plan_practice_summary(UUID, TEXT, INT);
DROP FUNCTION IF EXISTS public.finalize_practice_session_evaluation_tx(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, INT, INT, JSONB
);
DROP FUNCTION IF EXISTS public.sync_practice_session_responses_tx(UUID, UUID, TEXT, INT, JSONB);
DROP FUNCTION IF EXISTS public.start_or_resume_practice_session_tx(UUID, TEXT, INT, UUID, INT, UUID, TEXT);

DROP TABLE IF EXISTS public.student_practice_session_items;
DROP TABLE IF EXISTS public.student_practice_sessions;

DROP FUNCTION IF EXISTS public.guard_sps_immutable();
DROP FUNCTION IF EXISTS public.verify_sps_student_profile();

-- Restore 019 definition of get_student_learning_plan_subject_context (without practice union)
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
    SELECT DISTINCT aei.question_id
    FROM public.user_attempts ua
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = ae.id
    WHERE ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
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

COMMIT;
