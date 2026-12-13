-- Migration: 017_student_performance_summary.sql
-- Description: Phase 3.3.1 Student Performance Summary database-side aggregation RPC
--   and supporting indexes without mutating existing table schemas.
--
-- Security & Data Integrity:
--   1. Declared explicitly as SECURITY INVOKER with fixed search_path = public, pg_temp
--      so caller privileges and RLS (user_attempts, attempt_evaluations,
--      attempt_evaluation_items) apply automatically for authenticated sessions.
--   2. Rejects cross-student queries when auth.uid() is present and differs from
--      p_student_user_id; revokes EXECUTE from PUBLIC and anon.
--   3. Derives all metrics strictly from persisted user_attempts, finalized current
--      attempt_evaluations (is_current = true), and immutable attempt_evaluation_items
--      without recalculating against mutable current question_versions or exposing keys.
--   4. Safely handles zero attempts, zero completed attempts (excluding unfinalized/
--      missing evaluations), duplicate/superseded evaluation revisions, and zero-question
--      / zero-max-score edge cases without division by zero.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Targeted Additive Indexes for Summary Aggregation & Exam/Class Isolation
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_user_attempts_user_status_submitted
  ON public.user_attempts (user_id, status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_attempt_evaluation_items_eval_status
  ON public.attempt_evaluation_items (evaluation_id, status);

CREATE INDEX IF NOT EXISTS idx_exams_slug_lower
  ON public.exams (LOWER(slug));

CREATE INDEX IF NOT EXISTS idx_test_papers_target_class_id
  ON public.test_papers (target_class, id);

-- ============================================================================
-- 2. DB-Side Aggregation RPC: public.get_student_performance_summary()
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_student_performance_summary(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL
)
RETURNS TABLE (
  total_attempts INT,
  completed_attempts INT,
  average_score NUMERIC,
  average_percentage NUMERIC,
  best_score NUMERIC,
  best_percentage NUMERIC,
  latest_score NUMERIC,
  latest_percentage NUMERIC,
  accuracy NUMERIC,
  completion_rate NUMERIC,
  total_questions_evaluated INT,
  total_correct INT,
  total_incorrect INT,
  total_unanswered INT,
  latest_attempt_id UUID,
  latest_paper_id UUID,
  latest_paper_title TEXT,
  latest_exam_slug TEXT,
  latest_exam_name TEXT,
  latest_target_class INT,
  latest_total_score NUMERIC,
  latest_max_score NUMERIC,
  latest_accuracy NUMERIC,
  latest_submitted_at TIMESTAMPTZ,
  latest_evaluated_at TIMESTAMPTZ,
  best_attempt_id UUID,
  best_paper_id UUID,
  best_paper_title TEXT,
  best_exam_slug TEXT,
  best_exam_name TEXT,
  best_target_class INT,
  best_total_score NUMERIC,
  best_max_score NUMERIC,
  best_accuracy NUMERIC,
  best_submitted_at TIMESTAMPTZ,
  best_evaluated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
BEGIN
  IF p_student_user_id IS NULL THEN
    RAISE EXCEPTION 'Student user ID is required' USING ERRCODE = 'P0401';
  END IF;

  IF p_target_class IS NOT NULL AND p_target_class NOT IN (6, 9) THEN
    RAISE EXCEPTION 'target_class filter must be 6 or 9' USING ERRCODE = 'P0400';
  END IF;

  v_exam_slug := NULLIF(lower(btrim(p_exam_slug)), '');
  IF v_exam_slug IS NOT NULL AND v_exam_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'Invalid examSlug filter' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student performance summary access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH scoped_attempts AS (
    SELECT
      ua.id AS attempt_id,
      ua.paper_id,
      ua.status,
      ua.submitted_at,
      ua.evaluated_at AS attempt_evaluated_at,
      tp.title AS paper_title,
      tp.target_class,
      e.slug AS exam_slug,
      e.name AS exam_name
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    WHERE ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
  ),
  current_evals AS (
    SELECT DISTINCT ON (sa.attempt_id)
      sa.attempt_id,
      sa.paper_id,
      sa.paper_title,
      sa.target_class,
      sa.exam_slug,
      sa.exam_name,
      sa.submitted_at,
      ae.id AS evaluation_id,
      ae.total_score,
      ae.max_score,
      ae.percentage,
      ae.accuracy AS eval_accuracy,
      ae.correct_count AS eval_correct_count,
      ae.incorrect_count AS eval_incorrect_count,
      ae.unanswered_count AS eval_unanswered_count,
      ae.evaluated_at
    FROM scoped_attempts sa
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = sa.attempt_id
    WHERE sa.status = 'EVALUATED'
      AND ae.is_current = true
    ORDER BY
      sa.attempt_id,
      ae.evaluation_revision DESC,
      ae.evaluated_at DESC
  ),
  eval_items_agg AS (
    SELECT
      aei.evaluation_id,
      COUNT(*)::int AS item_count,
      COUNT(*) FILTER (WHERE aei.status = 'correct')::int AS item_correct,
      COUNT(*) FILTER (WHERE aei.status = 'incorrect')::int AS item_incorrect,
      COUNT(*) FILTER (WHERE aei.status = 'unanswered')::int AS item_unanswered
    FROM current_evals ce
    JOIN public.attempt_evaluation_items aei
      ON aei.evaluation_id = ce.evaluation_id
    GROUP BY aei.evaluation_id
  ),
  enriched_evals AS (
    SELECT
      ce.attempt_id,
      ce.paper_id,
      ce.paper_title,
      ce.exam_slug,
      ce.exam_name,
      ce.target_class,
      COALESCE(ce.total_score, 0)::numeric AS total_score,
      COALESCE(ce.max_score, 0)::numeric AS max_score,
      CASE
        WHEN COALESCE(ce.max_score, 0) > 0
          THEN ROUND(COALESCE(ce.percentage, (ce.total_score / ce.max_score) * 100), 2)
        ELSE 0::numeric
      END AS eff_percentage,
      CASE
        WHEN COALESCE(eia.item_count, 0) > 0 THEN eia.item_correct
        ELSE COALESCE(ce.eval_correct_count, 0)
      END AS eff_correct,
      CASE
        WHEN COALESCE(eia.item_count, 0) > 0 THEN eia.item_incorrect
        ELSE COALESCE(ce.eval_incorrect_count, 0)
      END AS eff_incorrect,
      CASE
        WHEN COALESCE(eia.item_count, 0) > 0 THEN eia.item_unanswered
        ELSE COALESCE(ce.eval_unanswered_count, 0)
      END AS eff_unanswered,
      CASE
        WHEN COALESCE(eia.item_count, 0) > 0 THEN eia.item_count
        ELSE (
          COALESCE(ce.eval_correct_count, 0) +
          COALESCE(ce.eval_incorrect_count, 0) +
          COALESCE(ce.eval_unanswered_count, 0)
        )
      END AS eff_questions,
      CASE
        WHEN COALESCE(eia.item_count, 0) > 0 THEN
          CASE
            WHEN (eia.item_correct + eia.item_incorrect) > 0
              THEN ROUND((eia.item_correct::numeric / (eia.item_correct + eia.item_incorrect)::numeric) * 100, 2)
            ELSE 0::numeric
          END
        ELSE ROUND(COALESCE(ce.eval_accuracy, 0), 2)
      END AS eff_accuracy,
      ce.submitted_at,
      ce.evaluated_at
    FROM current_evals ce
    LEFT JOIN eval_items_agg eia
      ON eia.evaluation_id = ce.evaluation_id
  ),
  attempt_totals AS (
    SELECT COUNT(*)::int AS total_attempts
    FROM scoped_attempts
  ),
  eval_totals AS (
    SELECT
      COUNT(*)::int AS completed_attempts,
      COALESCE(ROUND(AVG(ee.total_score), 2), 0::numeric) AS avg_score,
      COALESCE(ROUND(AVG(ee.eff_percentage), 2), 0::numeric) AS avg_percentage,
      COALESCE(MAX(ee.total_score), 0::numeric) AS max_score_val,
      COALESCE(MAX(ee.eff_percentage), 0::numeric) AS max_percentage,
      COALESCE(SUM(ee.eff_questions), 0)::int AS sum_questions,
      COALESCE(SUM(ee.eff_correct), 0)::int AS sum_correct,
      COALESCE(SUM(ee.eff_incorrect), 0)::int AS sum_incorrect,
      COALESCE(SUM(ee.eff_unanswered), 0)::int AS sum_unanswered
    FROM enriched_evals ee
  ),
  latest_eval AS (
    SELECT
      ee.attempt_id,
      ee.paper_id,
      ee.paper_title,
      ee.exam_slug,
      ee.exam_name,
      ee.target_class,
      ee.total_score,
      ee.max_score,
      ee.eff_percentage,
      ee.eff_accuracy,
      ee.submitted_at,
      ee.evaluated_at
    FROM enriched_evals ee
    ORDER BY
      COALESCE(ee.submitted_at, ee.evaluated_at) DESC,
      ee.evaluated_at DESC,
      ee.attempt_id DESC
    LIMIT 1
  ),
  best_eval AS (
    SELECT
      ee.attempt_id,
      ee.paper_id,
      ee.paper_title,
      ee.exam_slug,
      ee.exam_name,
      ee.target_class,
      ee.total_score,
      ee.max_score,
      ee.eff_percentage,
      ee.eff_accuracy,
      ee.submitted_at,
      ee.evaluated_at
    FROM enriched_evals ee
    ORDER BY
      ee.eff_percentage DESC,
      ee.total_score DESC,
      COALESCE(ee.submitted_at, ee.evaluated_at) DESC,
      ee.attempt_id ASC
    LIMIT 1
  )
  SELECT
    atots.total_attempts,
    etots.completed_attempts,
    etots.avg_score,
    etots.avg_percentage,
    COALESCE(ROUND(etots.max_score_val, 2), 0::numeric),
    COALESCE(ROUND(etots.max_percentage, 2), 0::numeric),
    COALESCE(ROUND(le.total_score, 2), 0::numeric),
    COALESCE(ROUND(le.eff_percentage, 2), 0::numeric),
    CASE
      WHEN (etots.sum_correct + etots.sum_incorrect) > 0
        THEN ROUND((etots.sum_correct::numeric / (etots.sum_correct + etots.sum_incorrect)::numeric) * 100, 2)
      ELSE 0::numeric
    END,
    CASE
      WHEN atots.total_attempts > 0
        THEN ROUND((etots.completed_attempts::numeric / atots.total_attempts::numeric) * 100, 2)
      ELSE 0::numeric
    END,
    etots.sum_questions,
    etots.sum_correct,
    etots.sum_incorrect,
    etots.sum_unanswered,
    le.attempt_id,
    le.paper_id,
    le.paper_title,
    le.exam_slug,
    le.exam_name,
    le.target_class,
    CASE WHEN le.attempt_id IS NOT NULL THEN ROUND(le.total_score, 2) ELSE NULL::numeric END,
    CASE WHEN le.attempt_id IS NOT NULL THEN ROUND(le.max_score, 2) ELSE NULL::numeric END,
    CASE WHEN le.attempt_id IS NOT NULL THEN ROUND(le.eff_accuracy, 2) ELSE NULL::numeric END,
    le.submitted_at,
    le.evaluated_at,
    be.attempt_id,
    be.paper_id,
    be.paper_title,
    be.exam_slug,
    be.exam_name,
    be.target_class,
    CASE WHEN be.attempt_id IS NOT NULL THEN ROUND(be.total_score, 2) ELSE NULL::numeric END,
    CASE WHEN be.attempt_id IS NOT NULL THEN ROUND(be.max_score, 2) ELSE NULL::numeric END,
    CASE WHEN be.attempt_id IS NOT NULL THEN ROUND(be.eff_accuracy, 2) ELSE NULL::numeric END,
    be.submitted_at,
    be.evaluated_at
  FROM attempt_totals atots
  CROSS JOIN eval_totals etots
  LEFT JOIN latest_eval le ON true
  LEFT JOIN best_eval be ON true;
END;
$$;

COMMENT ON FUNCTION public.get_student_performance_summary(UUID, TEXT, INT) IS
  'SECURITY INVOKER database-side performance summary aggregation over persisted user_attempts, current attempt_evaluations, and attempt_evaluation_items.';

REVOKE ALL ON FUNCTION public.get_student_performance_summary(UUID, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_performance_summary(UUID, TEXT, INT) TO authenticated, service_role;

COMMIT;
