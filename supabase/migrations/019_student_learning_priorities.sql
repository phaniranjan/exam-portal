-- Migration: 019_student_learning_priorities.sql
-- Description: Phase 3.3.3.1 Student Learning Priorities & Recommendations SQL RPCs.
--
-- Security Model:
--   1. Both RPCs are STABLE SECURITY INVOKER with fixed search_path = public, pg_temp.
--   2. get_student_learning_plan_subject_context() checks question_answer_keys.is_current = true
--      and reads persisted student exposure (user_attempts / attempt_evaluations /
--      attempt_evaluation_items) strictly as aggregate counts without exposing question IDs,
--      question content, options, or answer keys. Because question_answer_keys SELECT is revoked
--      from anon and authenticated under Stage B RLS, EXECUTE is granted strictly to service_role;
--      HTTP callers MUST authenticate the student and verify actor ownership before invoking via
--      createPrivilegedServiceRoleClient (which bypasses RLS with auth.uid() = NULL).
--   3. list_learning_plan_paper_actions() reads only published, student-visible papers mapped to
--      active curriculum subjects (excluding unpinned multi-version ambiguous legacy links) and
--      grants EXECUTE to authenticated and service_role.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS idx_test_paper_questions_paper_subj
  ON public.test_paper_questions (paper_id, subject_id, section_id);

-- ============================================================================
-- 1. RPC: public.get_student_learning_plan_subject_context(...)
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
    SELECT
      s.id,
      s.slug,
      s.name,
      s.display_order
    FROM public.subjects s
    WHERE s.exam_id = v_exam.id
      AND s.target_class = p_target_class
      AND s.is_active = true
  ),
  -- Joins directly on the unique active current answer key (uq_question_answer_keys_current
  -- enforces at most one is_current = true key/version per logical question_id), matching the
  -- authoritative current-version semantics used by mock generation.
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
    SELECT
      eq.question_id,
      asubj.id AS subject_id
    FROM eligible_questions eq
    JOIN active_subjects asubj ON asubj.id = eq.resolved_subject_id
  ),
  student_seen_questions AS (
    SELECT DISTINCT aei.question_id
    FROM public.user_attempts ua
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    JOIN public.attempt_evaluation_items aei
      ON aei.evaluation_id = ae.id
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

COMMENT ON FUNCTION public.get_student_learning_plan_subject_context(UUID, TEXT, INT) IS
  'SECURITY INVOKER service-role RPC returning active curriculum subjects with aggregate published eligible question counts and student-evaluation freshness counts.';

REVOKE ALL ON FUNCTION public.get_student_learning_plan_subject_context(UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_student_learning_plan_subject_context(UUID, TEXT, INT) TO service_role;

-- ============================================================================
-- 2. RPC: public.list_learning_plan_paper_actions(...)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_learning_plan_paper_actions(
  p_exam_slug TEXT,
  p_target_class INT
)
RETURNS TABLE (
  subject_id UUID,
  paper_id UUID,
  paper_title TEXT,
  paper_origin TEXT,
  subject_question_count INT,
  total_question_count INT,
  duration_minutes INT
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
  IF p_target_class IS NULL OR p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class must be 6 or 9' USING ERRCODE = 'P0400';
  END IF;

  v_exam_slug := NULLIF(lower(btrim(p_exam_slug)), '');
  IF v_exam_slug IS NULL OR v_exam_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Valid examSlug is required' USING ERRCODE = 'P0400';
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
    SELECT s.id, s.slug
    FROM public.subjects s
    WHERE s.exam_id = v_exam.id
      AND s.target_class = p_target_class
      AND s.is_active = true
  ),
  visible_papers AS (
    SELECT
      tp.id,
      tp.title,
      tp.paper_origin,
      tp.duration_minutes,
      COALESCE(tp.published_at, tp.created_at) AS sort_ts,
      EXISTS (
        SELECT 1 FROM public.test_paper_questions tpq_chk WHERE tpq_chk.paper_id = tp.id
      ) AS has_tpq
    FROM public.test_papers tp
    WHERE tp.exam_id = v_exam.id
      AND tp.target_class = p_target_class
      AND tp.is_published = true
      AND tp.is_student_visible = true
      AND tp.lifecycle_status = 'published'
      AND tp.paper_origin IN ('GENERATED_MOCK', 'HISTORICAL_OFFICIAL')
  ),
  tpq_paper_subjects AS (
    SELECT
      vp.id AS paper_id,
      asubj.id AS subject_id,
      COUNT(DISTINCT tpq.question_id)::INT AS subject_question_count
    FROM visible_papers vp
    JOIN public.test_paper_questions tpq ON tpq.paper_id = vp.id
    JOIN public.question_versions qv
      ON qv.id = tpq.question_version_id
     AND qv.question_id = tpq.question_id
     AND qv.lifecycle_status = 'published'
    LEFT JOIN public.exam_sections es
      ON es.id = COALESCE(tpq.section_id, qv.section_id)
     AND es.exam_id = v_exam.id
     AND es.target_class = p_target_class
    JOIN active_subjects asubj
      ON asubj.id = COALESCE(tpq.subject_id, qv.subject_id, es.subject_id)
    WHERE vp.has_tpq = true
    GROUP BY vp.id, asubj.id
  ),
  -- Legacy historical papers without test_paper_questions must still have authoritative
  -- subject/section provenance via version 1 FKs (never inferred from q.section string slugs)
  -- and must not span multiple conflicting versions.
  legacy_paper_subjects AS (
    SELECT
      vp.id AS paper_id,
      asubj.id AS subject_id,
      COUNT(DISTINCT q.id)::INT AS subject_question_count
    FROM visible_papers vp
    JOIN public.questions q ON q.paper_id = vp.id
    JOIN public.question_versions qv_v1
      ON qv_v1.question_id = q.id
     AND qv_v1.version_number = 1
     AND qv_v1.exam_id = v_exam.id
     AND qv_v1.target_class = p_target_class
     AND qv_v1.lifecycle_status = 'published'
    LEFT JOIN public.exam_sections es
      ON es.id = qv_v1.section_id
     AND es.exam_id = v_exam.id
     AND es.target_class = p_target_class
    JOIN active_subjects asubj
      ON asubj.id = COALESCE(qv_v1.subject_id, es.subject_id)
    WHERE vp.has_tpq = false
      AND (
        (
          qv_v1.origin_source = 'SEED_IMPORT'
          AND NOT EXISTS (
            SELECT 1
            FROM public.question_versions qv_conf
            WHERE qv_conf.question_id = q.id
              AND qv_conf.version_number <> 1
              AND qv_conf.subject_id IS DISTINCT FROM qv_v1.subject_id
          )
        )
        OR NOT EXISTS (
          SELECT 1
          FROM public.question_versions qv_other
          WHERE qv_other.question_id = q.id
            AND qv_other.version_number <> 1
        )
      )
    GROUP BY vp.id, asubj.id
  ),
  combined_paper_subjects AS (
    SELECT * FROM tpq_paper_subjects
    UNION ALL
    SELECT * FROM legacy_paper_subjects
  ),
  paper_totals AS (
    SELECT
      vp.id AS paper_id,
      CASE
        WHEN vp.has_tpq THEN (
          SELECT COUNT(DISTINCT tpq_t.question_id)::INT
          FROM public.test_paper_questions tpq_t
          JOIN public.question_versions qv_t
            ON qv_t.id = tpq_t.question_version_id
           AND qv_t.question_id = tpq_t.question_id
           AND qv_t.lifecycle_status = 'published'
          WHERE tpq_t.paper_id = vp.id
        )
        ELSE (
          SELECT COUNT(DISTINCT q_t.id)::INT
          FROM public.questions q_t
          WHERE q_t.paper_id = vp.id
        )
      END AS total_question_count
    FROM visible_papers vp
  )
  SELECT
    cps.subject_id,
    vp.id AS paper_id,
    vp.title AS paper_title,
    vp.paper_origin,
    cps.subject_question_count,
    pt.total_question_count,
    vp.duration_minutes
  FROM combined_paper_subjects cps
  JOIN visible_papers vp ON vp.id = cps.paper_id
  JOIN paper_totals pt ON pt.paper_id = vp.id
  WHERE cps.subject_question_count > 0
    AND pt.total_question_count > 0
  ORDER BY vp.sort_ts DESC, vp.paper_origin ASC, vp.id ASC;
END;
$$;

COMMENT ON FUNCTION public.list_learning_plan_paper_actions(TEXT, INT) IS
  'SECURITY INVOKER catalog RPC returning published student-visible mock and historical papers associated with active curriculum subjects.';

REVOKE ALL ON FUNCTION public.list_learning_plan_paper_actions(TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_learning_plan_paper_actions(TEXT, INT) TO authenticated, service_role;

COMMIT;
